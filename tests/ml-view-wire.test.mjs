// ml-view-wire.test.mjs — `ml.view.compile` over the wire: a python_exec cell of a run the worker built compiles a view as
// an exec does, in either realm, and what it made is on its step (src/sw/sw-ml-view.ts; docs/spec/PROVENANCE_TEMPLATES.md,
// "Where it is reachable").
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun, wireCall, plain, DATA_URL, OFFSCREEN } from "./ml-wire-harness.mjs";
import { STEP_BUDGET, VIEW_COMPILE_STEPS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_SURVEY_CALLS } from "../src/readonly-exec/limits.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";
import { ISO_REFUSED } from "../src/sw/iso-channel.ts";

const { findViewRecord } = await import("../src/view/view-embed.ts");

const T = { timeout: 60_000 };
const TPL = "({ data }) => <List>{data.rows.map((r) => <Li>{r.region}</Li>)}</List>";
const PRIVACY = /^ml\.view\.compile: Privacy mode is on/;

/**
 * A run that fetches a table and runs one cell, which plays `cell(compile, { handle, bg, wire, msg })`: `compile(...args)`
 * is one `ml.view.compile` over the wire. Gives the run and its finished python_exec steps.
 */
async function cellRun(cell, { inside = false, args = {}, ...opts } = {}) {
    const steps = new Map();
    const played = [];   // a detached cell plays on after the run's last answer
    let handle;
    const r = await wireRun((wire, bg, msg) => {
        played.push(cell((...a) => wireCall(bg, wire, "view.compile", a), { handle, bg, wire, msg }));
        return played.at(-1);
    }, {
        ...(inside ? { cellsInside: true } : {}),
        calls: [{ name: "fetch_url", args: { url: DATA_URL } }, { name: "python_exec", args: { code: "cell()", ...args } }],
        ...opts,
        onStep: async (bg, ev) => {
            if (ev.tool === "fetch_url" && ev.token) handle = `@tool:${String(ev.token).replace(/^@tool:/, "")}`;
            if (ev.tool === "python_exec" && ev.result !== undefined) steps.set(ev.seq, ev);
            await opts.onStep?.(bg, ev);
        },
    });
    await Promise.all(played);
    assert.ok(handle, "the fetch made a pointer");
    return { ...r, handle, steps: [...steps.values()] };
}
const viewsOf = (r) => plain(r.steps.flatMap((s) => s.views ?? []));

// --- what a cell gets, and what its step keeps ---

for (const inside of [true, false]) test(`a cell ${inside ? "inside the dialect" : "the person approved"} compiles a view: the answer is an exec's, and the step holds the record`, T, async () => {
    let a, b, bad;
    const r = await cellRun(async (compile, { handle }) => {
        a = await compile(TPL, handle, { name: "Regions" });
        b = await compile({ template: TPL, tokens: [handle] });
        bad = await compile("({ data }) => <Text>{data.nope}</Text>", handle);
    }, { inside });
    assert.match(a.value?.view ?? "", /^@view:[0-9a-f]{7}$/, JSON.stringify(a));
    assert.deepEqual([a.value.handle, a.value.name], [r.handle, "regions"]);
    assert.notEqual(b.value.view, a.value.view, "two calls of one cell are two views");
    assert.ok(bad.value.errors.length, "a template that does not compile answers its errors, and is no failed call");
    assert.deepEqual(viewsOf(r), [
        { view: a.value.view, template: TPL, handle: r.handle, n: 0, name: "regions" },
        { view: b.value.view, template: TPL, handle: r.handle, n: 1 },
    ]);
    assert.ok(findViewRecord(r.steps, r.hash, a.value.view.slice("@view:".length)), "an embed finds it");
});

test("a cell that falls out of the dialect leaves no view; the approved run after it makes the same id again", T, async () => {
    const ids = [];
    let tries = 0;
    const r = await cellRun(async (compile, { handle }) => { ids.push((await compile(TPL, handle, { name: "regions" })).value?.view); }, {
        inside: true,
        pyAnswer: () => tries++ ? { ok: true, value: "ran", stdout: "" } : { ok: true, notInDialect: "open: not in dialect", stdout: "" },
    });
    assert.equal(ids.length, 2, "the try, then the approved run");
    assert.equal(ids[0], ids[1]);
    assert.deepEqual(viewsOf(r).map((v) => [v.view, v.n, v.name]), [[ids[1], 0, "regions"]]);
});

test("a cell that detached: its compiles are answered, and its step keeps none, as a detached exec's does", T, async () => {
    let after;
    const r = await cellRun(async (compile, { handle, bg, wire, msg }) => {
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });   // never answered
        await compile(TPL, handle);
        await new Promise((res) => setTimeout(res, 300));
        after = await compile(TPL, handle);
    }, { args: { expect_ms: 20 } });
    assert.match(String(r.steps[0]?.result), /detached as task/);
    assert.match(after.value?.view ?? "", /^@view:/);
    assert.deepEqual(viewsOf(r), []);
});

// --- refusals, the count and the price ---

test("a call with no handle, two handles or no template is refused in an exec's own words", T, async () => {
    const got = [];
    const r = await cellRun(async (compile, { handle }) => {
        for (const a of [[TPL], [TPL, { rows: [] }], [TPL, [handle, handle]], [7, handle]]) got.push((await compile(...a)).error);
    });
    assert.deepEqual(got.map((e) => e?.message), [`ml.view.compile: ${ISO_REFUSED.viewHandle}`, `ml.view.compile: ${ISO_REFUSED.viewHandle}`, ISO_REFUSED.viewOneHandle, ISO_REFUSED.viewTemplate]);
    assert.deepEqual(viewsOf(r), []);
});

for (const [inside, code] of [[true, "Asks"], [false, "OverBudget"]]) test(`call ${VIEW_SURVEY_CALLS + 1} of a cell answers ${code}, refused calls counted`, T, async () => {
    const codes = [];
    await cellRun(async (compile) => { for (let i = 0; i <= VIEW_SURVEY_CALLS; i++) codes.push((await compile(7)).error?.code); }, { inside });
    assert.deepEqual([...new Set(codes.slice(0, VIEW_SURVEY_CALLS))], ["BadRequest"]);
    assert.equal(codes[VIEW_SURVEY_CALLS], code);
});

test("compiles draw on the cell's one budget, at a survey's price, a template that does not compile included", T, async () => {
    let n = 0, last, other;
    await cellRun(async (compile, { handle, bg, wire }) => {
        const long = "x".repeat(VIEW_MAX_CHARS);
        while (n < 50 && !(last = await compile(long, handle)).error) n++;
        // What is left pays for no more compiles of that size, and a read still draws on the same sum.
        other = await wireCall(bg, wire, "dereference", [handle, { pipe: "x".repeat(4_000_000) }]);
    });
    assert.equal(last.error?.code, "OverBudget");
    const price = VIEW_COMPILE_STEPS + VIEW_MAX_CHARS * VIEW_STEPS_PER_TEMPLATE_CHAR;
    assert.ok(n > 0 && n <= STEP_BUDGET / price, `${n} compiles at ${price} steps each`);
    assert.equal(other.error?.code, "OverBudget");
});

test("on a tab covered by privacy mode nothing is compiled", T, async () => {
    let a;
    const r = await cellRun(async (compile, { handle, bg }) => {
        await bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
        a = await compile(TPL, handle);
    });
    assert.match(a.error?.message ?? "", PRIVACY, JSON.stringify(a));
    assert.deepEqual(viewsOf(r), []);
});

// --- who has the member ---

test("a cell a page started has no member, whatever its message carries; an unknown call's answer names it to nobody", T, async () => {
    let own, page;
    await cellRun(async (_c, { bg, wire, handle, msg }) => {
        if (msg.wire.run === null) { page = await wireCall(bg, wire, "view.compile", [TPL, handle], { views: { calls: 0 }, realm: "full" }); return; }
        own = await wireCall(bg, wire, "nothing", []);
        await bg.send({ type: "PYTHON_EXEC", requestId: "own", payload: { code: "1", hardened: true } }, {});
    });
    assert.equal(page?.error?.code, "Absent");
    assert.equal(own.error?.code, "Absent");
    assert.match(own.error.message, /this code has ml\./);
    assert.doesNotMatch(own.error.message + page.error.message.replace("ml.view.compile is not available", ""), /view/);
});
