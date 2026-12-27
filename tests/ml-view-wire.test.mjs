// ml-view-wire.test.mjs — `ml.view.compile` over the wire: a python_exec cell of a run the worker built compiles a view as
// an exec does, in either realm, and what it made is on its step (src/sw/sw-ml-view.ts; docs/spec/PROVENANCE_TEMPLATES.md,
// "Where it is reachable").
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun, wireCall, plain, DATA_URL, OFFSCREEN } from "./ml-wire-harness.mjs";
import { STEP_BUDGET, VIEW_COMPILE_STEPS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_SURVEY_CALLS } from "../src/readonly-exec/limits.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";
import { ISO_REFUSED } from "../src/sw/iso-channel.ts";
import { VIEW_CELL_REFUSED } from "../src/view/view-call.ts";
import { viewCallSteps } from "../src/readonly-exec/policy.ts";
import { viewMemberFor } from "../src/sw/sw-ml-view.ts";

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

test("a Stop in the middle of a cell's compiles: the step keeps none of its views, and a compile after it makes none", T, async () => {
    let hash, before, after, cut = false;
    const seen = [];
    const r = await cellRun(async (compile, { handle, bg }) => {
        before = await compile(TPL, handle);
        const racing = compile(TPL, handle, { name: "racing" });
        cut = true;
        await bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, { ...OFFSCREEN });
        await racing;
        after = await compile(TPL, handle, { name: "late" });
    }, { stopped: () => cut, onEvent: (e) => { hash ??= e?.id; if (e?.tool === "python_exec") seen.push(plain(e)); } });
    assert.match(before.value?.view ?? "", /^@view:/, "control: the first compile ran before the Stop");
    assert.ok(seen.length && !r.bg.context.__mlRunStateForTest().controllers.includes(hash), "the call was shown, and its turn ended");
    assert.deepEqual(seen.flatMap((e) => e.views ?? []), []);
    assert.equal(after.value, undefined, JSON.stringify(after));
});

// --- refusals, the count and the price ---

test("a call with no handle or no template is refused in Python's words, one with two handles in an exec's, the name in each once", T, async () => {
    const got = [];
    const r = await cellRun(async (compile, { handle }) => {
        for (const a of [[TPL], [TPL, { rows: [] }], [TPL, [handle, handle]], [7, handle]]) got.push((await compile(...a)).error);
    });
    assert.deepEqual(got.map((e) => e?.message), [VIEW_CELL_REFUSED.viewHandle, VIEW_CELL_REFUSED.viewHandle, ISO_REFUSED.viewOneHandle, VIEW_CELL_REFUSED.viewTemplate]);
    assert.deepEqual(got.map((e) => e?.code), ["BadRequest", "BadRequest", "BadRequest", "BadRequest"]);
    for (const e of got) assert.equal(e.message.split("ml.view.compile").length, 2, e.message);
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

test("a refused call is told to the host, in the shapes the Python facade sends: null for what is no text or no handle", async () => {
    const told = [], charged = [];
    const host = { compile: async (call) => { told.push(call); throw new Error("ml.view.compile: refused"); }, size: () => 0, refusals: ISO_REFUSED, notAwaited: "" };
    const views = { host, calls: 0 }, member = viewMemberFor({ run: "r", realm: "readonly", views }, (n) => charged.push(n));
    for (const args of [[null, "@tool:a1b2c3d"], [TPL, null], [TPL, [null]], [TPL, "@tool:a1b2c3d", { name: false }]]) await assert.rejects(member.run(...args));
    assert.deepEqual(plain(told), [{ refused: "viewTemplate" }, { args: [TPL, null] }, { args: [TPL, null] }, { args: [TPL, "@tool:a1b2c3d", false] }]);
    assert.deepEqual([views.calls, charged.length, charged.every((n) => n >= VIEW_COMPILE_STEPS)], [4, 4, true]);
});

test("a call the budget cannot pay for is never compiled, and a refused call costs a compile without its template", async () => {
    let compiles = 0;
    const host = { compile: async () => { compiles++; return {}; }, size: () => 0, refusals: ISO_REFUSED, notAwaited: "" };
    const call = (charge) => viewMemberFor({ run: "r", realm: "full", views: { host, calls: 0 } }, charge).run(TPL, "@tool:a1b2c3d");
    await assert.rejects(call(() => { throw new Error("no budget"); }), /no budget/);
    assert.equal(compiles, 0);
    await call(() => {});
    assert.equal(compiles, 1, "control: a paid call compiles");
    assert.equal(viewCallSteps({ refused: "viewTemplate" }, host), VIEW_COMPILE_STEPS);
});

// --- a failure the cell does not show ---

for (const inside of [true, false]) test(`a cell ${inside ? "inside the dialect" : "the person approved"} that drops a failed compile's answer is told in its result; one that prints it is not`, T, async () => {
    const bad = "({ data }) => <Text>{data.nope}</Text>";
    let error;
    const run = (value) => cellRun(async (compile, { handle }) => { error = (await compile(bad, handle)).value.errors[0].text; }, { inside, pyAnswer: () => ({ ok: true, value: value(), stdout: "" }) });
    const dropped = String((await run(() => "made it")).steps[0].result), line = dropped.split("\n").find((l) => l.startsWith("(An ml.view.compile call")) ?? "";
    assert.match(dropped, /made it/);
    assert.ok(line.startsWith("(An ml.view.compile call in this cell did not compile and made no view: L1:") && line.includes(error.replace(/\.$/, "")), line);
    assert.ok(line.endsWith(". End the cell with ml.view.compile(...) to see its answer.)"), line);
    assert.doesNotMatch(String((await run(() => `{'errors': [{'text': '${error}'}]}`)).steps[0].result), /made no view/);
});

// --- who has the member ---

test("a client that carries views but no run has no member", () => {
    const host = { compile: async () => ({}), size: () => 0, refusals: ISO_REFUSED, notAwaited: "" };
    assert.ok(viewMemberFor({ run: "r", realm: "full", views: { host, calls: 0 } }, () => {}), "control: with a run it has one");
    assert.ok(!viewMemberFor({ run: null, realm: "full", views: { host, calls: 0 } }, () => {}));
});

test("a cell a page started has no member, whatever its message carries; an unknown call's answer names it only to a cell that has it", T, async () => {
    let own, page;
    await cellRun(async (_c, { bg, wire, handle, msg }) => {
        if (msg.wire.run === null) { page = await wireCall(bg, wire, "view.compile", [TPL, handle], { views: { calls: 0 }, realm: "full" }); return; }
        own = await wireCall(bg, wire, "nothing", []);
        await bg.send({ type: "PYTHON_EXEC", requestId: "own", payload: { code: "1", hardened: true } }, {});
    });
    assert.equal(page?.error?.code, "Absent");
    assert.equal(own.error?.code, "Absent");
    assert.match(own.error.message, /this code has ml\..*\bml\.view\.compile\b/);
    assert.doesNotMatch(page.error.message.replace("ml.view.compile is not available", ""), /view/);
});
