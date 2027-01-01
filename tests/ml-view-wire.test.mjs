// ml-view-wire.test.mjs — `ml.view.compile` over the wire: a python_exec cell of a run the worker built compiles a view as
// an exec does, in either realm, and what it made is on its step (src/sw/sw-ml-view.ts; docs/spec/PROVENANCE_TEMPLATES.md,
// "Where it is reachable").
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import "./stub-css.mjs";
import { wireRun, wireCall, plain, DATA_URL, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";
import { STEP_BUDGET, VIEW_COMPILE_STEPS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_SURVEY_CALLS } from "../src/readonly-exec/limits.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";
import { ISO_REFUSED } from "../src/sw/iso-channel.ts";

const { findViewRecord } = await import("../src/view/view-embed.ts");
const { onDebug, forgetSessionReduced } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");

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

/** A cell that detaches after its first compile, runs `during`, and compiles a second view; every event the run's surface got. */
async function detachedCell(during = async () => {}, { rest = 300, ...opts } = {}) {
    const answers = [], events = [];
    const r = await cellRun(async (compile, { handle, bg, wire, msg }) => {
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });   // never answered
        answers.push(await compile(TPL, handle, { name: "regions" }));
        await new Promise((res) => setTimeout(res, rest));
        await during({ bg, events });
        answers.push(await compile(TPL, handle));
    }, { args: { expect_ms: 20 }, ...opts, onEvent: (ev) => events.push(plain(ev)) });
    for (let i = 0; i < 100 && !events.some((e) => e.kind === "agent-step-views"); i++) await new Promise((res) => setTimeout(res, 10));
    return { ...r, events, ids: answers.map((a) => a.value?.view), late: events.filter((e) => e.kind === "agent-step-views") };
}

test("a cell that detached: both its views reach its own step once its task has ended, and an embed finds them", T, async () => {
    const r = await detachedCell();
    assert.match(String(r.steps[0]?.result), /detached as task/);
    assert.deepEqual(viewsOf(r), [], "the step was answered before the cell ended");
    assert.equal(r.late.length, 1, "one event, with the task's end");
    assert.deepEqual(r.late[0].views.map(({ arrived, ...v }) => v), [
        { view: r.ids[0], template: TPL, handle: r.handle, n: 0, name: "regions" },
        { view: r.ids[1], template: TPL, handle: r.handle, n: 1 },
    ]);
    assert.ok(r.late[0].views.every((v) => v.arrived === r.late[0].ts), "each says when it came");
    forgetSessionReduced(r.hash);
    for (const e of r.events) onDebug(e);
    const held = sessionMap.get(r.hash).steps;
    for (const id of r.ids) assert.ok(findViewRecord(held, r.hash, id.slice("@view:".length)), `${id} names no view the run holds`);
    assert.equal(held.filter((s) => s.views?.length).map((s) => s.tool).join(), "python_exec");
});

test("a worker clock set back while a detached cell ran: its views are stamped no earlier than the run's newest message", T, async () => {
    let back;
    const r = await detachedCell(({ bg }) => { back = vm.runInContext("(() => { const now = Date.now, at = now(); Date.now = () => now() - 3600000; return at - Date.now(); })()", bg.context); });   // the worker's own clock
    const newest = Math.max(...r.events.filter((e) => e.kind !== "agent-step-views" && e.kind !== "agent-tasks").map((e) => e.ts));
    assert.ok(back > 3_500_000, "control: the clock was set back");
    assert.equal(r.late.length, 1);
    assert.ok(r.late[0].views.every((v) => v.arrived >= newest), `${r.late[0].views[0].arrived} against ${newest}`);
});

test("a value registered while a detached cell ran: a view that holds it is not kept, the others are", T, async () => {
    const r = await detachedCell(({ bg }) => bg.setLocal({ ml_secret_registry: [{ name: "R", value: "regions" }] }));
    assert.equal(r.late.length, 1, "control: the other view arrives");
    assert.deepEqual(r.late[0].views.map((v) => v.view), [r.ids[1]]);
});

test("a run privacy mode covers when its detached cell ends gets none of the cell's views", T, async () => {
    const covers = { "every tab": { all: true, tabs: [], urls: {}, pending: [] }, "the run's tab": { all: false, tabs: [SITE.id], urls: {}, pending: [] }, "another tab": { all: false, tabs: [78], urls: {}, pending: [] } };
    for (const [what, privacyMode] of Object.entries(covers)) {
        const r = await detachedCell(({ bg }) => bg.setLocal({ privacyMode }));
        assert.match(String(r.steps[0]?.result), /detached as task/, what);
        assert.match(r.ids[0] ?? "", /^@view:/, `control, ${what}: the first compile was answered`);
        assert.equal(r.late.length, what === "another tab" ? 1 : 0, what);
        assert.deepEqual(viewsOf(r), [], what);
    }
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

// --- a cell that returned with work still running ---

test("a view compiled after the cell returned is on its step once that work ends, and the one from before is there once", T, async () => {
    let over, before, after, compileLate;
    const ended = new Promise((r) => { over = r; }), events = [];
    const r = await cellRun(async (compile, { handle, bg }) => {
        const rt = bg.context.chrome.runtime, real = rt.sendMessage.bind(rt);
        rt.sendMessage = (m, ...rest) => (m?.type === "PY_LEFT" ? ended : real(m, ...rest));
        before = await compile(TPL, handle);
        compileLate = () => compile(TPL, handle);
    }, { pyAnswer: () => ({ ok: true, value: 1, stdout: "", left: true }), onEvent: (e) => { events.push(plain(e)); } });
    assert.match(r.toolResults.at(-1), /Still running: work this cell started is task t[0-9a-f]{6}\./);
    assert.deepEqual(viewsOf(r).map((v) => v.view), [before.value.view]);
    after = await compileLate();
    assert.match(after.value?.view ?? "", /^@view:/, JSON.stringify(after));
    const late = () => events.filter((e) => e.kind === "agent-step-views").flatMap((e) => e.views.map((v) => v.view));
    assert.deepEqual(late(), [], "nothing before the work ends");
    over({ how: "done", waiting: 0, error: "", text: "", dropped: 0 });
    for (let i = 0; i < 200 && !late().length; i++) await new Promise((res) => setTimeout(res, 10));
    assert.deepEqual(late(), [after.value.view]);
});
