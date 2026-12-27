// redteam-view-wire.test.mjs — what a hostile page, a bench client, another run's caller, a stopped or covered cell and a
// secret-bearing template must NOT get from `ml.view.compile` over the wire (src/sw/sw-ml-view.ts; docs/spec/PROVENANCE_TEMPLATES.md,
// "Where it is reachable"). The worker runs as the real bundle (tests/ml-wire-harness.mjs): a worker-built run whose
// python_exec cell is a fake wire client, so "a view was made" is a record kept on its step event.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun, wireCall, plain, DATA_URL, SITE } from "./ml-wire-harness.mjs";
import { STEP_BUDGET, VIEW_COMPILE_STEPS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_SURVEY_CALLS } from "../src/readonly-exec/limits.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";
import { VIEW_NAME_EMPTY, VIEW_NAME_IS_ID, VIEW_NAME_NOT_KEPT, cleanViewName } from "../src/view/view-name.ts";

const { findViewRecord } = await import("../src/view/view-embed.ts");
const { viewId } = await import("../src/view/view-id.ts");

const T = { timeout: 60_000 };
const TPL = "({ data }) => <List>{data.rows.map((r) => <Li>{r.region}</Li>)}</List>";
const EXT = { id: "test", url: "chrome-extension://test/sidebar.html", origin: "chrome-extension://test" };
const hostilePage = () => ({ tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0, documentId: `doc-${SITE.id}`, origin: new URL(SITE.url).origin });

/**
 * A worker-built run that fetches a table and runs one cell, which plays `play(compile, { handle, bg, wire, msg })`:
 * `compile(...args)` is one `ml.view.compile` over the wire. Gives the run, its finished python_exec steps, the handle and
 * the run's own cell wire.
 */
async function cellRun(play, { inside = false, ...opts } = {}) {
    const steps = new Map();
    const played = [];
    let handle, ownWire;
    const r = await wireRun((wire, bg, msg) => {
        if (msg.wire.run !== null) ownWire = wire;
        const p = play((...a) => wireCall(bg, wire, "view.compile", a), { handle, bg, wire, msg });
        played.push(p);
        return p;
    }, {
        ...(inside ? { cellsInside: true } : {}),
        calls: [{ name: "fetch_url", args: { url: DATA_URL } }, { name: "python_exec", args: { code: "cell()" } }],
        ...opts,
        onStep: async (bg, ev) => {
            if (ev.tool === "fetch_url" && ev.token) handle = `@tool:${String(ev.token).replace(/^@tool:/, "")}`;
            if (ev.tool === "python_exec" && ev.result !== undefined) steps.set(ev.seq, ev);
            await opts.onStep?.(bg, ev);
        },
    });
    await Promise.all(played);
    assert.ok(handle, "the fetch made a pointer");
    return { ...r, handle, steps: [...steps.values()], ownWire };
}
const viewsOf = (r) => plain(r.steps.flatMap((s) => s.views ?? []));
/** The text of a compile's answer, whether it answered errors in its value or a refusal as an error. */
const said = (a) => JSON.stringify([a?.error ?? null, a?.value?.errors ?? null]);

// --- who has the member ---

test("a page-started cell and the bench have no ml.view.compile and their Absent lists do not name it; the run's own cell's list names it", T, async () => {
    const got = {};
    const wires = {};
    await cellRun(async (compile, { handle, bg, wire, msg }) => {
        if (msg.wire.run === null) {
            const who = msg.principal === "own" ? "bench" : "page";
            wires[who] = wire;
            got[`${who}Ans`] = await wireCall(bg, wire, "view.compile", [TPL, handle], { views: { calls: 0 }, realm: "full" });
            return;
        }
        got.own = await compile(TPL, handle);
        got.have = await wireCall(bg, wire, "no-such-member");
        got.pageCell = await bg.send({ type: "PYTHON_EXEC", requestId: "p1", payload: { code: "x", hardened: true } }, hostilePage());
        got.benchCell = await bg.send({ type: "PYTHON_EXEC", requestId: "b1", payload: { code: "x", hardened: true } }, EXT);
    }, { siteGate: false, local: { ml_site_schema: 2, ml_site_selfapprove: ["https://site.example"] } });
    assert.match(got.own?.value?.view ?? "", /^@view:/, "positive control: the run's own cell compiles");
    assert.ok(wires.page && wires.page.run === null, "a page's cell is bound to no run");
    assert.ok(wires.bench && wires.bench.run === null, "the bench is bound to no run");
    assert.ok(wires.page.client && wires.page.client !== wires.bench.client, "one client for both");
    for (const k of ["pageAns", "benchAns"]) {
        assert.equal(got[k].error?.code, "Absent", k);
        assert.match(got[k].error.message, /^ml\.view\.compile is not available here/, k);
    }
    assert.equal(got.have.error?.code, "Absent");
    assert.match(got.have.error.message, /ml\.config/, "positive control: an Absent list names the members a client has");
    const listOf = (m) => m.replace(/^ml\.(no-such-member|view\.compile) is not available here: /, "");
    assert.match(listOf(got.have.error.message), /ml\.view\.compile/, "the run's own cell's Absent list names ml.view.compile");
    for (const k of ["pageAns", "benchAns"]) assert.doesNotMatch(listOf(got[k].error.message), /view/i, `${k}: an Absent list of a cell with no views names ml.view.compile`);
});

test("another run's id and a views field in the request give nothing: the run is the client's, the views are the opener's, and a closed client has none", T, async () => {
    const got = {};
    const r = await cellRun(async (compile, { handle, bg, wire }) => {
        got.plain = await compile(TPL, handle);
        got.other = await wireCall(bg, wire, "view.compile", [TPL, handle, { name: "stolen" }], { run: "another-run" });
        got.null = await wireCall(bg, wire, "view.compile", [TPL, handle, { name: "stolen" }], { run: null });
        got.forged = await wireCall(bg, wire, "view.compile", [TPL, handle], { views: { calls: 0 }, realm: "full" });
    });
    assert.equal(got.other.error?.code, "Refused");
    assert.equal(got.null.error?.code, "Refused");
    assert.match(got.other.error.message, /cannot call ml for that run/);
    assert.match(got.plain?.value?.view ?? "", /^@view:/, "positive control");
    assert.match(got.forged?.value?.view ?? "", /^@view:/);
    const st = r.steps[0];
    // The refused calls made no record and took no place: the next own call is n 0, the one after it n 1.
    assert.deepEqual(viewsOf(r).map((v) => [v.view, v.n, v.name]), [[got.plain.value.view, 0, undefined], [got.forged.value.view, 1, undefined]]);
    assert.equal(got.plain.value.view, viewId({ runHash: r.hash, seq: st.seq, n: 0 }, TPL, r.handle));
    assert.equal(got.forged.value.view, viewId({ runHash: r.hash, seq: st.seq, n: 1 }, TPL, r.handle));
    assert.ok(!JSON.stringify(r.steps).includes("stolen"), "a refused call's name reached the step");
    // After the cell ends the client is closed: the same wire compiles nothing more, and the step's record is as it was.
    const late = await wireCall(r.bg, r.ownWire, "view.compile", [TPL, r.handle, { name: "zz-late-name" }]);
    assert.equal(late.error?.code, "Refused");
    assert.ok(!JSON.stringify(r.steps).includes("zz-late-name"));
    assert.equal(viewsOf(r).length, 2);
});

// --- handles and names stay data ---

test("handles and names stay data: another run's handle binds nothing, a label is no handle, a name is cleaned or refused, and an accessor never runs", T, async () => {
    let other;
    await cellRun(async (compile, { handle }) => { other = handle; await compile(TPL, handle); });
    let getterRan = false;
    const got = {};
    const r = await cellRun(async (compile, { handle }) => {
        got.other = await compile(TPL, other);
        got.label = await compile(TPL, "@tool:fetch_url");
        got.guess = await compile(TPL, "@tool:0000000");
        got.getterHandle = await compile(TPL, { get token() { getterRan = true; return handle; } });
        got.getterName = await compile(TPL, handle, { get name() { getterRan = true; return "x"; } });
        got.hexName = await compile(TPL, handle, { name: "deadbee" });
        got.emptyName = await compile(TPL, handle, { name: "../../" });
        got.clean = await compile(TPL, handle, { name: " Regions 2026 / Q4 " });
        got.proto = await compile(TPL, handle, { name: "__proto__" });
    });
    assert.equal(getterRan, false, "a getter ran");
    for (const k of ["other", "label", "guess", "getterHandle", "getterName", "hexName", "emptyName"]) assert.equal(got[k] && "view" in (got[k].value ?? {}), false, `${k} compiled a view`);
    assert.ok(said(got.other).includes(`unknown handle ${other}`), "another run's handle is unknown, not held");
    assert.ok(!said(got.other).includes("north"), "another run's value crossed");
    assert.ok(said(got.label).includes("a handle is one @tool:<id> string"), "a tool label is no handle to a cell");
    assert.ok(said(got.guess).includes("unknown handle @tool:0000000"), "a guessed id is unknown");
    for (const k of ["getterHandle", "getterName"]) {
        assert.equal(got[k].error?.code, "BadRequest", k);
        assert.match(got[k].error.message, /accessor cannot cross the wire/);
    }
    assert.ok(said(got.hexName).includes(VIEW_NAME_IS_ID), "a name with an id's shape is refused");
    assert.ok(said(got.emptyName).includes(VIEW_NAME_EMPTY), "a name with none of a name's characters is refused");
    assert.equal(got.clean.value?.name, cleanViewName(" Regions 2026 / Q4 "));
    assert.equal(got.clean.value.name, "regions-2026--q4");
    assert.equal(got.proto.value?.name, "__proto__");
    assert.equal(Object.prototype.name, undefined, "a name altered Object.prototype");
    // Only the two compiles that kept a name have a record.
    assert.deepEqual(viewsOf(r).map((v) => v.name), ["regions-2026--q4", "__proto__"]);
    assert.ok(viewsOf(r)[0].n < viewsOf(r)[1].n);
});

test("a registered secret in a template or a name never crosses, and its record is dropped where the step's own text would not show it", T, async () => {
    const SECRET = `sk_live_${"Zq8x".repeat(5)}`;
    const got = {};
    const r = await cellRun(async (compile, { handle }) => {
        got.inTpl = await compile(`({ data }) => <List>{data.rows.map((r) => <Li>${SECRET}</Li>)}</List>`, handle);
        got.plain = await compile(TPL, handle);
        got.inName = await compile(TPL, handle, { name: `view-${SECRET}` });
        got.value = await compile(TPL, handle);
    }, { body: `region,pay\nnorth,${SECRET}\n`, local: { ml_secret_registry: [{ name: "PAY", value: SECRET }] } });
    for (const k of ["inTpl", "plain", "inName", "value"]) assert.match(got[k].value?.view ?? "", /^@view:/, `${k} did not compile: ${JSON.stringify(got[k])}`);
    assert.ok(!JSON.stringify(got).includes(SECRET), "an answer carried the registered value");
    assert.equal(got.inName.value.name, undefined);
    assert.equal(got.inName.value.note, VIEW_NAME_NOT_KEPT);
    // The template holding the value and the name holding it are recorded nowhere; the plain ones stay.
    assert.deepEqual(viewsOf(r).map((v) => [v.view, v.n]), [[got.plain.value.view, 1], [got.value.value.view, 3]]);
    assert.ok(!JSON.stringify(r.steps).includes(SECRET), "the step carried the registered value");
    assert.ok(!JSON.stringify(r.steps).includes("view-sk_live"), "the dropped name reached the step");
    assert.ok(findViewRecord(r.steps, r.hash, got.plain.value.view.slice("@view:".length)), "an embed finds a kept record");
});

// --- a cell that fell out, one that was stopped, one on a covered tab ---

test("a cell that falls out of the dialect leaves no view and takes no name; the approved run after it keeps the record and the same id", T, async () => {
    const ids = [];
    let tries = 0;
    const r = await cellRun(async (compile, { handle }) => {
        ids.push((await compile(TPL, handle, { name: tries === 0 ? "dropped" : "kept" })).value?.view);
    }, { inside: true, pyAnswer: () => tries++ ? { ok: true, value: "ran", stdout: "" } : { ok: true, notInDialect: "open: not in dialect", stdout: "" } });
    assert.equal(ids.length, 2, "the try, then the approved run");
    assert.match(ids[0] ?? "", /^@view:/);
    assert.equal(ids[0], ids[1]);
    assert.deepEqual(viewsOf(r), [{ view: ids[1], template: TPL, handle: r.handle, n: 0, name: "kept" }]);
    assert.ok(!JSON.stringify(r.steps).includes("dropped"), "the dropped compile took or kept a name");
    assert.equal(findViewRecord(r.steps, r.hash, "kept")?.view, ids[1]);
    assert.equal(findViewRecord(r.steps, r.hash, "dropped"), null);
});

test("a cell that was stopped leaves no view and takes no name: its compile before the Stop is on no event, and nothing compiles after it", T, async () => {
    let a, after;
    const steps = [];
    const evs = [];
    const r = await cellRun(async (compile, { handle, bg }) => {
        a = await compile(TPL, handle, { name: "stopped-name" });
        const runId = bg.context.__mlRunStateForTest().controllers[0];
        await bg.send({ type: "CANCEL_RUN", payload: { runId } }, EXT);
        await new Promise((r) => setTimeout(r, 50));
        after = await compile(TPL, handle, { name: "later-name" });
    }, {
        onEvent: (e) => evs.push(e),
        onStep: async (_bg, ev) => { if (ev.tool === "python_exec" && ev.result !== undefined) steps.push(ev); },
    });
    assert.match(a?.value?.view ?? "", /^@view:/, "positive control: the compile before the Stop was answered");
    assert.equal(after?.error?.code, "Denied", "a compile after the Stop was answered");
    const result = evs.find((e) => e.kind === "agent-result");
    assert.equal(result?.cancelled, true, "the run was not marked cancelled");
    // Since #2962 a call Stop landed on ends once, marked `stoppedMidCall` and saying it was cancelled; it carries no
    // views: the compile before the Stop made a view, and that record must not reach the ended step.
    assert.equal(steps.length, 1, "the stopped cell's step does not end once");
    assert.equal(steps[0].stoppedMidCall, true, "the ended step does not say Stop landed on it");
    assert.equal(steps[0].views, undefined, "the stopped cell's compile reached the ended step's views");
    assert.deepEqual(viewsOf(r), [], "the stopped cell left a view on its step");
    for (const text of ["stopped-name", "later-name", a.value.view]) assert.ok(!JSON.stringify(evs).includes(text), `${text} reached the run's events`);
});

test("a tab covered by privacy mode compiles nothing: covered mid-cell is refused at once, and lifting it compiles again", T, async () => {
    const got = {};
    const r = await cellRun(async (compile, { handle, bg }) => {
        got.before = await compile(TPL, handle, { name: "before" });
        await bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
        got.covered = await compile(TPL, handle, { name: "covered" });
        await bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });
        got.after = await compile(TPL, handle, { name: "after" });
    });
    assert.match(got.before?.value?.view ?? "", /^@view:/);
    assert.match(got.covered?.error?.message ?? "", /^ml\.view\.compile: Privacy mode is on/);
    assert.match(got.after?.value?.view ?? "", /^@view:/);
    assert.deepEqual(viewsOf(r).map((v) => v.name), ["before", "after"]);
    assert.ok(!JSON.stringify(r.steps).includes("covered"), "the covered compile reached the step");
});

// --- the count, the price and the record's shape ---

for (const [inside, code] of [[true, "Asks"], [false, "OverBudget"]]) test(`call ${VIEW_SURVEY_CALLS + 1} is refused as ${code} and makes no view: refused calls count, and a valid compile after ${VIEW_SURVEY_CALLS} refused ones gets none`, T, async () => {
    const got = [];
    const r = await cellRun(async (compile, { handle }) => {
        for (let i = 0; i < VIEW_SURVEY_CALLS; i++) got.push((await compile(7)).error?.code);
        got.push((await compile(TPL, handle, { name: "too-late" })).error?.code);
        got.push((await compile(TPL, handle, { name: "after" })).error?.code);
    }, { inside });
    assert.deepEqual([...new Set(got.slice(0, VIEW_SURVEY_CALLS))], ["BadRequest"]);
    assert.equal(got[VIEW_SURVEY_CALLS], code);
    assert.equal(got[VIEW_SURVEY_CALLS + 1], code);
    assert.deepEqual(viewsOf(r), []);
    assert.ok(!JSON.stringify(r.steps).includes("too-late"));
});

for (const inside of [true, false]) test(`a compile past the cell's step budget ${inside ? "in the dialect" : "approved"} is refused OverBudget before it compiles: it makes no view and takes no name`, T, async () => {
    let last, n = 0;
    const long = "x".repeat(VIEW_MAX_CHARS);
    const r = await cellRun(async (compile, { handle }) => {
        await compile(TPL, handle, { name: "first" });
        while (n < 50 && !(last = await compile(long, handle, { name: "over" })).error) n++;
    }, { inside });
    assert.equal(last?.error?.code, "OverBudget");
    const price = VIEW_COMPILE_STEPS + VIEW_MAX_CHARS * VIEW_STEPS_PER_TEMPLATE_CHAR;
    assert.ok(n > 0 && n <= STEP_BUDGET / price, `${n} compiles at ${price} steps each`);
    assert.deepEqual(viewsOf(r).map((v) => v.name), ["first"]);
    assert.ok(!JSON.stringify(r.steps).includes("over"), "the over-budget compile took a name");
});

test("the record on the step is one plain record: the id is derived from the run, the step and the call's place, and the value never crosses", T, async () => {
    const r = await cellRun(async (compile, { handle }) => {
        await compile(TPL, handle, { name: "Regions 2026" });
        await compile(TPL, handle);
    });
    const st = r.steps[0];
    assert.equal(st.tool, "python_exec");
    assert.deepEqual(viewsOf(r), [
        { view: viewId({ runHash: r.hash, seq: st.seq, n: 0 }, TPL, r.handle), template: TPL, handle: r.handle, n: 0, name: "regions-2026" },
        { view: viewId({ runHash: r.hash, seq: st.seq, n: 1 }, TPL, r.handle), template: TPL, handle: r.handle, n: 1 },
    ]);
    for (const s of r.steps) for (const v of s.views ?? []) assert.deepEqual(Object.keys(v).sort(), ["handle", "n", "template", "view", ...(v.name ? ["name"] : [])].sort());
    assert.ok(!JSON.stringify(st).includes("north"), "a value the handle binds crossed in the step");
});
