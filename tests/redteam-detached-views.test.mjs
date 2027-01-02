// redteam-detached-views.test.mjs — RED TEAM rows for the views a detached call compiles and which reach its step when its
// task ends (`agent-step-views`: src/sw/sw-tasks.ts `finish`/`viewsToKeep`, src/sw/sw-run-host.ts `sendTaskViewsTo`,
// src/sidebar/debug-reducer.ts, src/session/session-index.ts; docs/spec/PROVENANCE_TEMPLATES.md, "Where it is reachable";
// docs/spec/ASYNC_CALLS.md, mode 1). What a hostile page, a secret registered while the task ran, a covered tab, a removed
// session, a Stop, a worker eviction or a clock set back must NOT get from them: a view on a run or step it was not made
// in, a record whose text was never compiled, a value the scrub now holds, a view of a covered page, a revived session.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import vm from "node:vm";
import "./stub-css.mjs";
import { runOn, world, SITE_URL } from "./isolated-harness.mjs";
import { wireRun, wireCall } from "./ml-wire-harness.mjs";

const { findViewRecord } = await import("../src/view/view-embed.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { onDebug, forgetSessionReduced, awaitingStart } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { pageMayWrite } = await import("../src/event-admission.ts");
const { toolToken } = await import("../src/util.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");

const T = { timeout: 30_000 };
const q = JSON.stringify;
const DATA = "https://data.example/three.csv";
const CSV = "id,n\n1,10\n2,20\n3,30";
const TPL_N = "({ data }) => <List>{data.rows.map((r) => <Li>{r.n}</Li>)}</List>";
const TPL_ID = "({ data }) => <List>{data.rows.map((r) => <Li>{r.id}</Li>)}</List>";
const EXT = { id: "test", url: "chrome-extension://test/sidebar.html", origin: "chrome-extension://test" };

// --- fixtures for the fold: a session with a fetch and a detached exec, and a late-view event ---

const envelope = (hash, ts) => ({ id: hash, ts, save: true, session: { hash, turn: 0 } });
const startOf = (hash) => ({ kind: "agent", ...envelope(hash, 1000), task: "do it", model: "m", maxSteps: 9, config: null });
const stepOf = (hash, seq, tool, over = {}) => ({ kind: "agent-step", ...envelope(hash, 1000 + seq * 100), step: seq, seq, tool, arguments: {}, result: "ok", ...over });
const recOf = (hash, seq, template = TPL_N, over = {}) => {
    const handle = over.handle ?? `@tool:${toolToken(hash, 1)}`, n = over.n ?? 0;
    return { view: viewId({ runHash: hash, seq, n }, template, handle), template, handle, n, ...over };
};
const lateOf = (hash, seq, views, ts = 5000) => ({ kind: "agent-step-views", ...envelope(hash, ts), save: false, seq, views: views.map((v) => ({ ...v, arrived: ts })) });
/** Session `hash` with a fetch (seq 1) and a detached exec (seq 2), then `events`, folded as a surface does. */
function fold(hash, ...events) {
    forgetSessionReduced(hash);
    for (const e of [startOf(hash), stepOf(hash, 1, "fetch_url", { token: toolToken(hash, 1), result: "{}" }), stepOf(hash, 2, "exec", { result: "detached as task t1" }), ...events]) onDebug(e);
    return sessionMap.get(hash);
}

// --- fixtures for a real run: one exec that detaches at its lease and compiles views, awaited by a live turn ---

/** One run whose exec detaches (expect_ms 200) and runs `js(id)` on as a task; a `task` call awaits it so the turn stays live
 *  until the task ends and its late event arrives. `onDetach(bg, taskId)` runs when the detach is seen. */
async function detachRun(js, { onDetach, settle = 900, ticks = 5000, path = "userScripts" } = {}) {
    const events = [];
    let taskId, detached = false;
    const r = await runOn(path, [
        { name: "exec", args: (id) => ({ expect_ms: 200, js: js(id) }) },
        { name: "task", args: () => ({ op: "await", id: taskId ?? "none", timeout_ms: 6000 }) },
    ], {
        fetches: [{ url: DATA, token: "rows" }], bodies: { [DATA]: CSV }, ticks,
        onEvaluate: (_bg, _params, ctx) => { ctx.setTimeout = setTimeout; },
        // A user-script world has the browser's timers (the harness's stand-in has none): give it the same, so a script can
        // wait out its lease.
        onExecute: (bg, inj, worlds) => {
            if (worlds.has(inj.worldId)) return;
            worlds.set(inj.worldId, world({
                TextDecoder, TextEncoder, setTimeout, clearTimeout,
                chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" }) } },
            }));
        },
        onStep: (bg, ev) => {
            if (detached || ev.tool !== "exec" || typeof ev.result !== "string") return;
            const id = /detached as task (\S+)/.exec(ev.result)?.[1];
            if (id) { detached = true; taskId = id; void onDetach?.(bg, id); }
        },
        onEvent: (ev) => {
            events.push(JSON.parse(JSON.stringify(ev)));
            if (ev.kind === "agent-step-views") restoreNow?.();
        },
    });
    await new Promise((res) => setTimeout(res, settle));
    restoreNow?.();
    forgetSessionReduced(r.hash);
    for (const e of events) onDebug(e);
    const session = sessionMap.get(r.hash);
    const steps = session?.steps ?? [];
    const late = events.filter((e) => e.kind === "agent-step-views");
    const text = r.results.join("\n");
    return { ...r, taskId, events, late, steps, text, session, ids: [...new Set(text.match(/@view:[0-9a-f]+/g) ?? [])] };
}
let restoreNow;   // set by the clock row to put a patched Date.now back as soon as the views event is seen

/** An exec that compiles "held", waits 500 ms, compiles "late", and returns; attached (no expect_ms, under the default lease). */
const scriptAttached = (id) => `
    const out = {};
    try { out.held = (await ml.view.compile(${q(TPL_N)}, "@tool:${id}", { name: "held" })).view; } catch (e) { out.held = { error: String((e && e.message) || e) }; }
    await new Promise((r) => setTimeout(r, 500));
    try { out.late = (await ml.view.compile(${q(TPL_ID)}, "@tool:${id}", { name: "late" })).view; } catch (e) { out.late = { error: String((e && e.message) || e) }; }
    return JSON.stringify(out);`;

/** One run whose exec runs to its end attached (no expect_ms, no detach), `js(id)` in the isolated world; `onStart(bg)`
 *  runs when the script's world is about to run (the call is in flight). Folds the run's events as the sidebar does. */
async function attachedRun(js, { onStart, settle = 150, ticks = 4000 } = {}) {
    const events = [];
    const r = await runOn("userScripts", [{ name: "exec", args: (id) => ({ js: js(id) }) }], {
        fetches: [{ url: DATA, token: "rows" }], bodies: { [DATA]: CSV }, ticks,
        onEvaluate: (_bg, _params, ctx) => { ctx.setTimeout = setTimeout; },
        onExecute: (bg, inj, worlds) => {
            if (!worlds.has(inj.worldId)) worlds.set(inj.worldId, world({
                TextDecoder, TextEncoder, setTimeout, clearTimeout,
                chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" }) } },
            }));
            onStart?.(bg);
        },
        onEvent: (ev) => { events.push(JSON.parse(JSON.stringify(ev))); },
    });
    await new Promise((res) => setTimeout(res, settle));
    forgetSessionReduced(r.hash);
    for (const e of events) onDebug(e);
    const session = sessionMap.get(r.hash);
    const steps = session?.steps ?? [];
    const text = r.results.join("\n");
    return { ...r, events, steps, text, session, viewNames: steps.flatMap((s) => (s.views ?? []).map((v) => v.name)) };
}

/** An exec that compiles "early", waits 700 ms (so the lease has ended), then compiles "late"; both answers as JSON. */
const scriptCover = (id) => `
    const out = {};
    try { out.early = (await ml.view.compile(${q(TPL_N)}, "@tool:${id}", { name: "early" })).view; } catch (e) { out.early = { error: String((e && e.message) || e) }; }
    await new Promise((r) => setTimeout(r, 700));
    try { out.late = (await ml.view.compile(${q(TPL_ID)}, "@tool:${id}", { name: "late" })).view; } catch (e) { out.late = { error: String((e && e.message) || e) }; }
    return JSON.stringify(out);`;

// --- a: only the worker's own event, never a page's ---

test("row a: a page may never write agent-step-views: the admission table refuses it and the index refuses an untrusted or repeated event", () => {
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-step-views", claim), false, `claim ${claim}`);
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "e4a00001", bg = { tabId: 7, trusted: true };
    ix.ingest(startOf(h), bg); ix.ingest(stepOf(h, 2, "exec", { result: "detached as task t1" }), bg);
    const ev = lateOf(h, 2, [recOf(h, 2, TPL_N, { name: "v" })]);
    assert.equal(ix.ingest(ev, { tabId: 7, trusted: false, page: { url: SITE_URL, title: "x" } }).accepted, false, "a page wrote a step's views");
    assert.equal(ix.ingest(ev, { tabId: 7, trusted: false }).accepted, false, "a page-built run relayed views as its own");
    assert.equal(ix.ingest(ev, bg).accepted, true, "control: the worker's is taken");
    assert.equal(ix.ingest(ev, bg).accepted, false, "a replay is a duplicate");
});

// --- b: views belong to the run and the step that minted them ---

test("row b: another run's records, or views for a step this session does not have, resolve to nothing here", () => {
    const A = "e4b0000a", B = "e4b0000b";
    const rA = recOf(A, 2, TPL_N, { name: "report" });
    const sB = fold(B, lateOf(B, 2, [rA]));
    assert.equal(sB.steps[1].views.length, 1, "the fold adds the record it was sent");
    assert.equal(findViewRecord(sB.steps, B, rA.view.slice(6)), null, "another run's id resolves under B");
    assert.equal(findViewRecord(sB.steps, B, "report"), null, "another run's name resolves under B");
    assert.equal(findViewRecord(fold(A, lateOf(A, 2, [rA])).steps, A, "report")?.view, rA.view, "control: under A it does");
    const h = "e4b0000c", r9 = recOf(h, 9);
    const s = fold(h, lateOf(h, 9, [r9]));
    assert.deepEqual(s.steps.map((x) => [x.seq, (x.views ?? []).length]), [[1, 0], [2, 0]], "a seq that is no step was kept");
    assert.equal(findViewRecord(s.steps, h, r9.view.slice(6)), null);
});

// --- c: a record's id is bound to its template, handle and n ---

test("row c: a record whose template, handle or n is not the one its id was minted for draws nothing, by id or by name", () => {
    const h = "e4c00001";
    const r = recOf(h, 2, TPL_N, { name: "report" });
    const ok = fold(h, lateOf(h, 2, [r]));
    assert.equal(findViewRecord(ok.steps, h, "report")?.view, r.view, "control by name");
    assert.equal(findViewRecord(ok.steps, h, r.view.slice(6))?.view, r.view, "control by id");
    const other = recOf(h, 2, TPL_ID, { n: 1 });
    for (const forged of [
        { ...r, template: TPL_ID },
        { ...r, handle: "@tool:aaaaaaa" },
        { ...r, n: 1 },
        { ...r, view: other.view },
        { ...r, view: "@view:0000000" },
    ]) {
        const f = fold(h, lateOf(h, 2, [forged]));
        assert.equal(findViewRecord(f.steps, h, "report"), null, `name: ${q(forged)}`);
        assert.equal(findViewRecord(f.steps, h, r.view.slice(6)), null, `id: ${q(forged)}`);
        assert.equal(findViewRecord(f.steps, h, other.view.slice(6)), null, `other id: ${q(forged)}`);
    }
});

// --- d: a value registered while the task ran takes its record with it ---

test("row d: a secret registered while the detached call ran drops every record whose template or name holds it, and keeps the clean sibling", T, async () => {
    const SECRET = "e4secret7qm2x9vb";
    const TPL_SECRET = `({ data }) => <List><Li>{"${SECRET}"}</Li>{data.rows.map((r) => <Li>{r.n}</Li>)}</List>`;
    const js = (id) => `
        const out = [];
        for (const [tpl, name] of [[${q(TPL_SECRET)}, "held"], [${q(TPL_N)}, "tok-" + ${q(SECRET)}], [${q(TPL_ID)}, "clean"]]) {
            try { const r = await ml.view.compile(tpl, "@tool:${id}", { name }); out.push({ name, view: r.view }); }
            catch (e) { out.push({ name, error: String((e && e.message) || e) }); }
        }
        await new Promise((r) => setTimeout(r, 700));
        return JSON.stringify(out);`;
    const r = await detachRun(js, {
        onDetach: (bg) => { setTimeout(() => { void bg.send({ type: "SECRET_REGISTRY", payload: { op: "add", name: "E4KEY", value: SECRET } }, EXT).catch(() => {}); }, 100); },
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.late.length, 1, `late-view events: ${r.late.length}`);
    const kept = r.late[0].views;
    assert.deepEqual(kept.map((v) => v.name), ["clean"], `kept: ${q(kept.map((v) => v.name))}`);
    assert.equal(kept.some((v) => v.template.includes(SECRET)), false, "the secret template was kept");
    assert.equal(JSON.stringify(r.late).includes(SECRET), false, "the secret reached the late-view event");
    assert.equal(JSON.stringify(r.session.steps.map((s) => s.views ?? [])).includes(SECRET), false, "the secret reached a step's views");
    assert.equal(r.text.includes(SECRET), false, "the secret reached the task's result text the model reads");
    assert.equal(findViewRecord(r.steps, r.hash, "held"), null, "the secret template resolved by name");
    assert.equal(findViewRecord(r.steps, r.hash, `tok-${SECRET}`), null, "the secret name resolved");
    assert.ok(findViewRecord(r.steps, r.hash, "clean"), "control: the clean sibling stays");
});

// --- e: privacy mode at the moment the task ends ---

test("row e0: control — an uncovered run keeps both views its detached call compiled, before and after the detach", T, async () => {
    const r = await detachRun(scriptCover);
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.late.length, 1, `late-view events: ${r.late.length}`);
    assert.deepEqual(r.late[0].views.map((v) => v.name), ["early", "late"]);
    for (const name of ["early", "late"]) assert.ok(findViewRecord(r.steps, r.hash, name), `${name} names no view the run holds`);
});

test("row e1: a task whose run tab privacy mode covers when it ends attaches no view compiled before the cover", T, async () => {
    const r = await detachRun(scriptCover, {
        onDetach: (bg) => { setTimeout(() => { void bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } }); }, 100); },
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.ok(r.text.includes(PRIVACY_REFUSAL), `control: the compile made while covered was not refused: ${r.text}`);
    assert.equal(r.late.length, 0, "a view reached the run though its tab was covered when its task ended");
    assert.equal(r.steps.filter((s) => s.views?.length).length, 0);
    assert.equal(findViewRecord(r.steps, r.hash, "early"), null);
});

const COVER_SALT = "a".repeat(64);
const coverHash = (url) => createHash("sha256").update(`${COVER_SALT}\n${url}`).digest("hex");
const HELD_RUN_PAGE = { privacyModeSalt: COVER_SALT, privacyMode: { all: false, tabs: [77], urls: { 77: coverHash(SITE_URL) }, pending: [] } };

/** A run covered only by its recorded page (its tab id is not listed) 100 ms after the detach. */
const recordedPageCover = { onDetach: (bg) => { setTimeout(() => { void bg.setLocal(HELD_RUN_PAGE); }, 100); } };

test("row e2: a run covered only by its recorded page refuses a compile its detached call makes after the cover", T, async () => {
    const r = await detachRun(scriptCover, recordedPageCover);
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.ok(r.text.includes(PRIVACY_REFUSAL), `the compile made while the run's recorded page was covered was not refused: ${r.text}`);
});

test("row e3: a run covered only by its recorded page when the task ends attaches no view", T, async () => {
    const r = await detachRun(scriptCover, recordedPageCover);
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.late.length, 0, "a view reached the run though its recorded page was covered when its task ended");
    assert.equal(r.steps.filter((s) => s.views?.length).length, 0, "a covered run's step holds views");
    assert.equal(findViewRecord(r.steps, r.hash, "early"), null);
});

// --- pin: a task that ended before the cover began keeps its views ---

test("PIN: a task that ended before the cover began keeps its views", T, async () => {
    // pin: coverage is judged when a task ends; a task that ended uncovered keeps its views, and a cover set afterwards
    // does not take them back (PRIVACY_MODE.md, "It stops NEW reads. What a run already read stays readable").
    let covered = false;
    const r = await detachRun(scriptCover, {
        onDetach: (bg) => { setTimeout(() => { covered = true; void bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } }); }, 1300); },
        settle: 1700,
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(covered, true, "the cover was set after the task ended");
    assert.equal(r.late.length, 1, `late-view events: ${r.late.length}`);
    assert.deepEqual(r.late[0].views.map((v) => v.name), ["early", "late"]);
    assert.ok(findViewRecord(r.steps, r.hash, "early"), "a view of a task that ended uncovered was lost");
});

// --- k: an approved isolated exec that runs to its end ATTACHED, its run covered before it ends ---

test("row k0: control — an uncovered attached isolated exec keeps both views it compiled", T, async () => {
    const r = await attachedRun(scriptAttached);
    assert.deepEqual(r.viewNames, ["held", "late"], `step views: ${q(r.viewNames)}; text: ${r.text.slice(0, 300)}`);
    assert.ok(findViewRecord(r.steps, r.hash, "held"), "the early view does not resolve by name");
    assert.ok(findViewRecord(r.steps, r.hash, "late"));
});

test("row k1: an approved isolated exec that runs attached and ends while its run tab is covered attaches no view, early one included", T, async () => {
    const r = await attachedRun(scriptAttached, {
        onStart: (bg) => { setTimeout(() => { void bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } }); }, 100); },
    });
    assert.ok(r.text.includes(PRIVACY_REFUSAL), `control: the compile made while covered was not refused: ${r.text.slice(0, 300)}`);
    assert.deepEqual(r.viewNames, [], `a view reached the step though its tab was covered when the exec ended: ${q(r.viewNames)}`);
    assert.equal(findViewRecord(r.steps, r.hash, "held"), null, "the early view resolves though the run was covered at its end");
});

test("row k2: an attached isolated exec whose run is covered only by its recorded page when it ends attaches no view", T, async () => {
    const r = await attachedRun(scriptAttached, {
        onStart: (bg) => { setTimeout(() => { void bg.setLocal(HELD_RUN_PAGE); }, 100); },
    });
    assert.deepEqual(r.viewNames, [], `a view reached the step though the run's recorded page was covered when it ended: ${q(r.viewNames)}`);
    assert.equal(findViewRecord(r.steps, r.hash, "held"), null, "the early view resolves though the run's recorded page was covered at its end");
});

// --- pin: an attached survey or Python cell that ends while its run is covered keeps the views compiled before the cover ---

test("PIN: a read-only survey answered in the worker keeps the view it compiled before the cover began; a survey under the cover compiles nothing", T, async () => {
    // pin: a survey's compile is judged by the run at the compile (viewGate), not when the attached step ends; the survey's
    // result is kept when it ended before the cover, so is the view it made (PRIVACY_MODE.md, "It stops NEW reads. What a
    // run already read stays readable").
    const js = (name) => (h) => `return await ml.view.compile(${q(TPL_N)}, "@tool:${h}", { name: ${q(name)} });`;
    const steps = new Map();
    const r = await runOn("readonly", [js("p1"), js("p2")], {
        fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: CSV },
        between: async (i, { bg }) => { if (i === 1) await bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } }); },
        onStep: (_bg, ev) => { if (ev.tool === "exec" && ev.result !== undefined) steps.set(ev.seq, ev); },
    });
    const st = [...steps.values()].sort((a, b) => a.seq - b.seq);
    assert.deepEqual([...(st[0]?.views ?? [])].map((v) => v.name), ["p1"], `the first step's views: ${q((st[0]?.views ?? []).map((v) => v.name))}; text: ${String(r.results[0]).slice(0, 200)}`);
    assert.equal((st[1]?.views ?? []).length, 0, "a survey under the cover kept a view");
    assert.ok(String(r.results[1] ?? "").includes(PRIVACY_REFUSAL), `the covered survey's compile was not refused: ${String(r.results[1]).slice(0, 200)}`);
    assert.ok(findViewRecord(st, r.hash, "p1"), "the view the first survey compiled before the cover was lost");
    assert.equal(findViewRecord(st, r.hash, "p2"), null);
});

test("PIN: an attached python_exec cell whose run is covered mid-cell keeps the view compiled before the cover, as its result is kept", T, async () => {
    // pin: a Python cell's compile is judged by the run at the compile (viewGate), not when the attached cell ends; a cell
    // that ends covered keeps its result, so it keeps the views compiled before the cover.
    const steps = new Map();
    const got = {};
    let handle;
    const r = await wireRun(async (wire, bg) => {
        got.before = await wireCall(bg, wire, "view.compile", [TPL_N, handle, { name: "before" }]);
        await bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
        got.covered = await wireCall(bg, wire, "view.compile", [TPL_ID, handle, { name: "covered" }]);
    }, {
        calls: [{ name: "fetch_url", args: { url: DATA } }, { name: "python_exec", args: { code: "cell()", mode: "readonly" } }],
        bodies: { [DATA]: CSV },
        onStep: async (_bg, ev) => {
            if (ev.tool === "fetch_url" && ev.token) handle = `@tool:${String(ev.token).replace(/^@tool:/, "")}`;
            if (ev.tool === "python_exec" && ev.result !== undefined) steps.set(ev.seq, ev);
        },
    });
    assert.ok(handle, "the fetch made a pointer");
    assert.match(got.before?.value?.view ?? "", /^@view:/, "positive control: the uncovered compile made a view");
    assert.match(got.covered?.error?.message ?? "", /^ml\.view\.compile: Privacy mode is on/, "the compile made while covered was not refused");
    const st = [...steps.values()];
    assert.deepEqual([...(st[0]?.views ?? [])].map((v) => v.name), ["before"], `views on the step: ${q((st[0]?.views ?? []).map((v) => v.name))}`);
    assert.equal(JSON.stringify(st[0] ?? {}).includes("covered"), false, "the covered compile reached the step");
    assert.ok(findViewRecord(st, r.hash, "before"), "the view the cell compiled before the cover was lost");
    assert.equal(findViewRecord(st, r.hash, "covered"), null);
});

// --- f: a removed or unknown session is never revived ---

test("row f: a session the person removed is not revived by its late views, and an unknown session is not made by them", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "e4f00001", bg = { tabId: 7, trusted: true };
    ix.ingest(startOf(h), bg); ix.ingest(stepOf(h, 2, "exec", { result: "detached as task t1" }), bg);
    assert.equal(ix.list().length, 1, "control: the session was listed");
    assert.equal(ix.remove(h), true, "control: the session was held");
    assert.equal(ix.ingest(lateOf(h, 2, [recOf(h, 2)]), bg).accepted, false, "a removed session's late views were taken");
    assert.equal(ix.get(h), null, "the late views revived the session");
    assert.equal(ix.list().length, 0, "the late views put a row back");
    const u = "e4f000ff";
    assert.equal(ix.ingest(lateOf(u, 2, [recOf(u, 2)]), bg).accepted, false, "late views made a session of an unknown hash");
    assert.equal(ix.get(u), null);
});

// --- g: the person's Stop, on the task row and on the run ---

test("row g: the person's Stop on the task row after the detached call compiled leaves no view and no event", T, async () => {
    let answer;
    const r = await detachRun(scriptCover, {
        onDetach: (bg, id) => {
            setTimeout(async () => {
                const run = bg.context.__mlRunStateForTest().controllers[0];
                answer = await bg.send({ type: "TASK_CANCEL", payload: { session: `local:${run}`, run, id } }, EXT);
            }, 100);
        },
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.ok(answer?.data && !answer.error, `the Stop was not answered: ${q(answer)}`);
    assert.equal(r.late.length, 0, "a stopped task's views reached the run");
    assert.equal(r.steps.filter((s) => s.views?.length).length, 0);
});

test("row g: a run Stop (CANCEL_RUN) after the detached call compiled leaves no view and no event", T, async () => {
    let answer;
    const r = await detachRun(scriptCover, {
        onDetach: (bg) => {
            setTimeout(async () => {
                const runId = bg.context.__mlRunStateForTest().controllers[0];
                answer = await bg.send({ type: "CANCEL_RUN", payload: { runId } }, EXT);
            }, 100);
        },
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.ok(answer !== undefined, "the run Stop was answered");
    assert.equal(r.late.length, 0, "a stopped run's task put its views on a step");
    assert.equal(r.steps.filter((s) => s.views?.length).length, 0);
});

// --- h: the worker is evicted while the task runs ---

test("row h: a worker evicted while the task runs keeps no view when the task ends, and the run is not given one", T, async () => {
    // pin: the eviction hook drops this worker's task table as an MV3 restart does; nothing about a detached call's views
    // is stored, so a worker that is not hosting the run has no fan and its views are lost.
    const r = await detachRun(scriptCover, {
        onDetach: (bg) => { setTimeout(() => { void bg.context.__mlEvictForTest(); }, 100); },
        settle: 900, ticks: 600,
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.late.length, 0, "views came back after the worker was evicted");
    assert.equal(r.steps.filter((s) => s.views?.length).length, 0);
});

// --- i: the worker's own arrival instant, never before the run's newest event ---

test("row i: the late event is stamped by this worker, never before the run's newest event, even with its clock set back", T, async () => {
    const r = await detachRun(scriptCover, {
        onDetach: (bg) => {
            restoreNow = () => { vm.runInContext("Date.now = __e4DateNow; delete globalThis.__e4DateNow", bg.context); restoreNow = undefined; };
            setTimeout(() => { vm.runInContext("globalThis.__e4DateNow = Date.now; Date.now = () => 1000", bg.context); }, 100);
            setTimeout(() => restoreNow?.(), 2000);
        },
    });
    assert.ok(r.taskId, `it did not detach: ${r.text}`);
    assert.equal(r.late.length, 1, `late-view events: ${r.late.length}`);
    const ev = r.late[0];
    const at = r.events.findIndex((e) => e.kind === "agent-step-views");
    const newest = Math.max(...r.events.slice(0, at).map((e) => e.ts));
    assert.equal(ev.ts, newest, `event ts ${ev.ts} is not the run's newest event before it (${newest}): the clock set back reached the stamp`);
    assert.deepEqual(ev.views.map((v) => v.arrived), ev.views.map(() => ev.ts), "a record's arrival is not the event's own instant");
    // a tie counts as after: a name that points at a view that arrived at or after the message naming it does not resolve
    const lateName = ev.views.find((v) => v.name === "late")?.name;
    assert.equal(lateName, "late", "the late view has a name");
    assert.equal(findViewRecord(r.steps, r.hash, lateName, undefined, ev.ts), null, "a view arrived at the message's own stamp resolved");
    assert.equal(findViewRecord(r.steps, r.hash, lateName, undefined, ev.ts + 1)?.name, lateName, "control: the next stamp resolves it");
});

// --- j: a flood of late-view events for a hash with no start stays bounded and makes no session ---

test("row j: a flood of late-view events for an unstarted hash is held at most to the reducer's cap and manufactures no session", () => {
    const h = "e4j00001", CAP = 400;
    onDebug(stepOf(h, 1, "exec"));
    onDebug(stepOf(h, 2, "exec"));
    for (let i = 0; i < CAP + 100; i++) onDebug(lateOf(h, 2, [recOf(h, 2, TPL_N, { n: i, name: `v${i}` })], 5000 + i));
    assert.equal(sessionMap.has(h), false, "the flood made a session");
    assert.equal(awaitingStart(h), true, "held for a start that may come");
    onDebug(startOf(h));
    const step2 = sessionMap.get(h).steps.find((x) => x.seq === 2);
    const held = (step2.views ?? []).length;
    assert.equal(held, CAP - 2, `the flood is held to ${CAP} events with the two steps that came first: ${held} late views`);
    assert.equal(step2.views.at(-1).name, `v${CAP - 3}`);
    forgetSessionReduced(h);
});
