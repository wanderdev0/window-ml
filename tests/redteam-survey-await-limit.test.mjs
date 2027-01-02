"use strict";
// redteam-survey-await-limit.test.mjs — what a read-only `exec` survey may wait for: a survey waits at most its wait
// limit (SURVEY_WAIT_MS; a row passes a short `waitMs`) in all for values that never arrive, then ends as a WaitedOut
// refusal thrown from the driver (no `catch` or `finally` of the script runs, the checkpoint is restored once, no name
// is left). The time an `ml` call takes is not counted, and the clock pauses during a call and is never reset by it.
// Rows 1 to 4 of the await-limit plan (2027-01-02), in the page realm and the worker realm. Every row is raced against
// a real-time bound, so on main — where no survey has a wait limit — it fails with a reason instead of hanging.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import * as RO from "../src/readonly-exec.ts";
import * as LIMITS from "../src/readonly-exec/limits.ts";
import { evalReadonlyInWorker } from "../src/sw/sw-readonly.ts";
import { readonlyRefused } from "../src/agent/approval.ts";

const WAIT = 60;        // the short wait limit most rows pass in (ms)
const BOUND = 1200;     // how long a row waits for a survey that should have ended by its limit before calling it red

/**
 * A jsdom document in its own realm, carrying the page's own waiting shapes: a promise that never settles, a thenable
 * built by the page's own Function, and one timed promise per entry of `later` (`{ __p: 80 }`: resolved by the page's
 * own setTimeout 80 ms after this call).
 */
function pageDoc(later = {}) {
    const doc = new JSDOM("<!doctype html><body><p id='p'>hi</p></body>").window.document;
    const w = doc.defaultView;
    doc.__never = new w.Promise(() => {});
    doc.__then = w.Function("return { then() {} }")();
    for (const [name, ms] of Object.entries(later)) doc[name] = new w.Promise((r) => w.setTimeout(() => r(ms), ms));
    return doc;
}

/**
 * Race `p` (which settles to a plain object and never rejects) against `boundMs`. On main a survey has no wait limit,
 * so a row that expects one to end fails here, cleanly, instead of hanging the file.
 */
async function bounded(p, boundMs, waitMs) {
    let timer;
    const bound = new Promise((r) => { timer = setTimeout(() => r({ timedOut: true }), boundMs); });
    const out = await Promise.race([p, bound]);
    clearTimeout(timer);
    if (out.timedOut) assert.fail(`RED: the survey did not end within ${boundMs} ms although its wait limit was passed as ${waitMs} ms`);
    return out;
}

/** Run `src` in the page realm (or the worker realm with `realm: "worker"`, through evalReadonly directly) with `waitMs`. */
async function survey(src, { realm = "page", waitMs = WAIT, ml, doc, checkpoint, names, signal, onLog, boundMs = BOUND } = {}) {
    const d = realm === "page" ? (doc ?? pageDoc()) : null;
    const p = RO.evalReadonly(src, d, ml, undefined, { realm, waitMs, signal, checkpoint, names, onLog })
        .then((out) => ({ ok: true, ...out }), (error) => ({ ok: false, error }));
    return bounded(p, boundMs, waitMs);
}

/**
 * Run `src` in the worker realm through evalReadonlyInWorker, the entry a worker call takes, as it ships: its deps
 * carry no wait limit (ml-fs keeps `waitMs` on evalReadonly only), so this is for rows with no wait to bound. The
 * entry's refusal at its own limit is pinned in redteam-survey-await-limit-worker.test.mjs, over a shortened timer.
 */
async function workerSurvey(src, { ml, signal, names, boundMs = BOUND } = {}) {
    const p = evalReadonlyInWorker({ js: src }, { ml, signal, names })
        .then((out) => ({ ok: true, out }), (error) => ({ ok: false, error }));
    return bounded(p, boundMs, WAIT);
}

/**
 * The outcome a survey that used up its wait limit must have: a WaitedOut refusal thrown from the driver, read as a
 * refusal by any caller that does not know the class (so the call asks the person), and not a Stop.
 */
function assertWaited(r, { waitMs = WAIT, label = "" } = {}) {
    const at = label ? `${label}: ` : "";
    assert.equal(r.ok, false, `${at}expected a WaitedOut refusal, got ${JSON.stringify(r.ok ? (r.value ?? r.out) : null).slice(0, 300)}`);
    const e = r.error;
    assert.equal(typeof RO.WaitedOut, "function", `${at}WaitedOut is exported from src/readonly-exec.ts`);
    assert.ok(e instanceof RO.WaitedOut, `${at}threw ${e?.constructor?.name}: ${e?.message}`);
    assert.ok(e instanceof LIMITS.NotInDialect && readonlyRefused(e), `${at}WaitedOut is a refusal to any caller that does not know the class`);
    assert.ok(!(e instanceof LIMITS.Stopped), `${at}a survey that used up its wait limit is not the person's Stop`);
    assert.match(e.message, /wait/i, `${at}the refusal says the script waited`);
    assert.ok(e.message.includes(String(waitMs / 1000)), `${at}the refusal names the limit it waited (${waitMs / 1000} s): ${JSON.stringify(e.message)}`);
    return e;
}

// The worker-realm rows here drive evalReadonly with realm "worker" and a short waitMs: evalReadonlyInWorker's deps
// carry no wait limit (the worker call always uses SURVEY_WAIT_MS), so the entry's own refusal at its limit is pinned
// in redteam-survey-await-limit-worker.test.mjs, over a shortened timer taken before the module loads.

// --- the limit's names and class ---

test("the limit's names: SURVEY_WAIT_MS is 120 s in limits.ts and readonly-exec.ts, and WaitedOut is a NotInDialect refusal beside Stopped", () => {
    assert.equal(LIMITS.SURVEY_WAIT_MS, 120_000);
    assert.equal(RO.SURVEY_WAIT_MS, LIMITS.SURVEY_WAIT_MS);
    assert.equal(typeof LIMITS.WaitedOut, "function");
    assert.equal(RO.WaitedOut, LIMITS.WaitedOut);
    assert.ok(LIMITS.WaitedOut.prototype instanceof LIMITS.NotInDialect);
    assert.ok(!(LIMITS.WaitedOut.prototype instanceof LIMITS.Stopped), "WaitedOut is beside Stopped: never read as the person's Stop");
    assert.ok(readonlyRefused(new LIMITS.WaitedOut("x")));
});

// --- 1: a value the script waits for that never arrives ends the survey at the limit ---

const HANG = [
    // name, source, page realm?, worker realm?
    ["await on an own object whose then never calls back", `await { then: () => {} }; console.log("after"); return "answered"`, true, true],
    ["return of an own thenable", `return { then: () => {} }`, true, true],
    ["await Promise.all over an own thenable and a value", `await Promise.all([{ then: () => {} }, 1]); console.log("after"); return "answered"`, true, true],
    ["return Promise.all over an own thenable", `return Promise.all([{ then: () => {} }])`, true, true],
    ["await of a directly-invoked async arrow that hangs inside", `await (async () => { await { then: () => {} }; return 1 })(); console.log("after"); return "answered"`, true, true],
    ["return of a directly-invoked async arrow that hangs inside", `return (async () => { await { then: () => {} }; return 1 })()`, true, true],
    ["await Promise.all over a directly-invoked async arrow that hangs inside", `await Promise.all([(async () => { await { then: () => {} }; return 1 })()]); console.log("after"); return "answered"`, true, true],
    ["await of nested async arrows around a never-arriving await", `await (async () => { await (async () => { await { then: () => {} }; return 1 })(); return 2 })(); console.log("after"); return "answered"`, true, true],
    ["await on a page promise that never settles", `await document.__never; console.log("after"); return "answered"`, true, false],
    ["return of a page promise that never settles", `return document.__never`, true, false],
    ["await on a page thenable built by the page's own Function", `await document.__then; console.log("after"); return "answered"`, true, false],
    ["await Promise.all over a page promise that never settles", `await Promise.all([document.__never, 1]); console.log("after"); return "answered"`, true, false],
    ["await of an async arrow over a page promise that never settles", `await (async () => { await document.__never; return 1 })(); console.log("after"); return "answered"`, true, false],
    ["await Promise.all over async arrows over a page promise and a page thenable", `await Promise.all([(async () => { await document.__never; return 1 })(), (async () => { await document.__then; return 2 })()]); console.log("after"); return "answered"`, true, false],
];

for (const [name, src, page, worker] of HANG) {
    if (page) test(`1 page realm: ${name} is refused at the wait limit`, { timeout: 5000 }, async () => {
        const seen = [];
        const r = await survey(src, { realm: "page", onLog: (l) => seen.push(l) });
        assertWaited(r, { label: src });
        assert.deepEqual(seen, [], "nothing after the never-arriving value ran");
    });
    if (worker) test(`1 worker realm: ${name} is refused at the wait limit`, { timeout: 5000 }, async () => {
        const seen = [];
        const r = await survey(src, { realm: "worker", onLog: (l) => seen.push(l) });
        assertWaited(r, { label: src });
        assert.deepEqual(seen, [], "nothing after the never-arriving value ran");
    });
}

test("1 both realms: the script's catch and finally do not run at the limit, the checkpoint is restored once and no name is left", { timeout: 5000 }, async () => {
    const src = `let kept = 1; try { console.log("start"); await { then: () => {} }; } catch (e) { console.log("caught"); } finally { console.log("finally"); } return "answered"`;
    for (const realm of ["page", "worker"]) {
        let restored = 0;
        const seen = [];
        const names = { declared: ["kept"], given: new Map(), deletes: [] };
        const r = await survey(src, { realm, onLog: (l) => seen.push(l), checkpoint: () => () => { restored++; }, names });
        assertWaited(r, { label: realm });
        assert.deepEqual(seen, ["start"], `${realm}: no catch or finally ran`);
        assert.equal(restored, 1, `${realm}: the checkpoint is restored once`);
        assert.equal(names.left, undefined, `${realm}: a refused survey leaves no name`);
    }
});

// --- 2: a total, not a limit per await ---

test("2 page realm: two page waits, each under the limit, together over it, are refused at the total", { timeout: 5000 }, async () => {
    const waitMs = 200;
    // __p1 answers at 80 ms; __p2 at 260 ms from the start (180 ms of waiting, under the 200 ms limit on its own).
    const d = pageDoc({ __p1: 80, __p2: 260 });
    const seen = [];
    const r = await survey(`console.log("one"); await document.__p1; console.log("two"); await document.__p2; console.log("three"); return "answered"`,
        { realm: "page", doc: d, waitMs, onLog: (l) => seen.push(l), boundMs: 1500 });
    assertWaited(r, { waitMs, label: "two short waits" });
    assert.deepEqual(seen, ["one", "two"], "the first wait finished under the limit; the second was cut at what was left of the total");
});

test("2 page realm: a loop of page waits spends one total", { timeout: 5000 }, async () => {
    const waitMs = 300;
    // 100, 100 and 160 ms apart: each under the limit, 360 ms together.
    const d = pageDoc({ __a: 100, __b: 200, __c: 360 });
    const seen = [];
    const r = await survey(`await document.__a; console.log("a"); await document.__b; console.log("b"); await document.__c; console.log("c"); return "answered"`,
        { realm: "page", doc: d, waitMs, onLog: (l) => seen.push(l), boundMs: 1500 });
    assertWaited(r, { waitMs, label: "a loop of waits" });
    assert.deepEqual(seen, ["a", "b"], "two waits finished under the limit; the third was cut at what was left of the total");
});

// --- 3: the time an ml call takes is not counted, and a long call is still answered ---

test("3 worker realm: a call longer than the limit is still answered, directly and inside Promise.all of async arrows", { timeout: 5000 }, async () => {
    const waitMs = 80;
    const ps = () => new Promise((r) => { setTimeout(() => r("slow-answer"), 200); });
    const t0 = Date.now();
    const direct = await survey(`const r = await ml.ps(); return ["direct", r]`, { realm: "worker", waitMs, ml: { ps } });
    assert.equal(direct.ok, true, `direct: ${direct.error?.message}`);
    assert.deepEqual(direct.value, ["direct", "slow-answer"]);
    assert.ok(Date.now() - t0 >= 200, "the call really took longer than the limit");
    const all = await survey(`return await Promise.all([(async () => ml.ps())(), (async () => { const r = await ml.ps(); return r; })()])`, { realm: "worker", waitMs, ml: { ps } });
    assert.equal(all.ok, true, `Promise.all of async arrows: ${all.error?.message}`);
    assert.deepEqual(all.value, ["slow-answer", "slow-answer"]);
    const viaEntry = await workerSurvey(`const r = await ml.ps(); return r`, { ml: { ps } });
    assert.equal(viaEntry.out?.kind, "answered", `through evalReadonlyInWorker: ${JSON.stringify(viaEntry).slice(0, 300)}`);
    assert.ok(viaEntry.out.result.includes("slow-answer"), viaEntry.out.result);
});

test("3 page realm: a loop of calls each longer than the limit is answered", { timeout: 5000 }, async () => {
    const waitMs = 80;
    const ps = () => new Promise((r) => { setTimeout(() => r("slow-answer"), 120); });
    const loop = await survey(`for (const c of [1, 2, 3]) { await ml.ps(); } return "done"`, { realm: "page", waitMs, ml: { ps } });
    assert.equal(loop.ok, true, loop.error?.message);
    assert.equal(loop.value, "done");
});

test("3 both realms: a call the script does not await is still waited for by the dialect and not counted against the limit", { timeout: 5000 }, async () => {
    const waitMs = 80;
    const ps = () => new Promise((r) => { setTimeout(() => r(1), 150); });
    for (const realm of ["page", "worker"]) {
        const never = realm === "page" ? "document.__never" : "{ then: () => {} }";
        for (const [label, src] of [
            ["statement call", `ml.ps(); console.log("held"); await ${never}; return "answered"`],
            ["held result", `const p = ml.ps(); console.log("held"); await ${never}; return "answered"`],
        ]) {
            const seen = [];
            const r = await survey(src, { realm, waitMs, ml: { ps }, onLog: (l) => seen.push(l) });
            assertWaited(r, { waitMs, label: `${realm}, ${label}` });
            assert.deepEqual(seen, ["held"], `${realm}, ${label}: the call was answered (the dialect waits at the call) before the survey ended on the value that never arrived`);
        }
    }
});

test("3 both realms: a call that never answers holds the survey until the person's Stop, never WaitedOut", { timeout: 5000 }, async () => {
    const waitMs = 60;
    for (const realm of ["page", "worker"]) {
        const ctl = new AbortController();
        const ps = () => new Promise(() => {});
        const t0 = Date.now();
        const p = survey(`await ml.ps(); console.log("after"); return "answered"`, { realm, waitMs, ml: { ps }, signal: ctl.signal });
        setTimeout(() => ctl.abort(), 180);   // three times the limit
        const r = await p;
        assert.ok(Date.now() - t0 >= 150, `${realm}: the survey waited for the Stop, past the limit`);
        assert.equal(r.ok, false);
        assert.ok(r.error instanceof LIMITS.Stopped, `${realm}: Stop threw ${r.error?.constructor?.name}: ${r.error?.message}`);
        assert.ok(!(r.error?.constructor?.name === "WaitedOut" || (typeof RO.WaitedOut === "function" && r.error instanceof RO.WaitedOut)), `${realm}: a call's time is not the survey's wait`);
    }
});

// --- 4: the clock pauses during an ml call and is never reset by it ---

test("4 page realm: a loop of fast ml calls never resets the clock, it only stands still during them", { timeout: 5000 }, async () => {
    const waitMs = 600;
    // __d1 answers at 300 ms (half the limit spent); __d2 at 750 ms. Between them ten fast calls (~30 ms, all paused),
    // so the survey is refused at about 300 + 30 + 300 = 630 ms, 120 ms before __d2. An implementation that RESETS the
    // clock on a call would get a fresh 600 ms at about 330 ms and let __d2 arrive at 750 ms and answer.
    const d = pageDoc({ __d1: 300, __d2: 750 });
    const ps = () => new Promise((r) => { setTimeout(() => r(1), 2); });
    const seen = [];
    const r = await survey(`await document.__d1; console.log("first"); for (const c of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) { await ml.ps(); } console.log("loop done"); await document.__d2; console.log("after"); return "answered"`,
        { realm: "page", waitMs, doc: d, ml: { ps }, onLog: (l) => seen.push(l), boundMs: 2000 });
    assertWaited(r, { waitMs, label: "loop of fast ml calls" });
    assert.deepEqual(seen, ["first", "loop done"], "the loop finished under the paused clock, and the survey ended waiting on __d2, before __d2 answered");
});

test("4: Promise.all([a value that never arrives, a slow ml call]) ends after the call answers plus what is left of the limit", { timeout: 5000 }, async () => {
    const cases = [
        { realm: "page", waitMs: 200, pre: 0, slow: 320 },
        { realm: "page", waitMs: 300, pre: 120, slow: 350 },   // 120 ms of the limit already spent before the Promise.all
        { realm: "worker", waitMs: 200, pre: 0, slow: 320 },
    ];
    for (const { realm, waitMs, pre, slow } of cases) {
        const label = `${realm}, limit ${waitMs} ms${pre ? `, ${pre} ms already spent` : ""}`;
        let answeredAt = 0;
        const ps = () => new Promise((r) => { setTimeout(() => { answeredAt = Date.now(); r("slow-answer"); }, slow); });
        const never = realm === "page" ? "document.__never" : "{ then: () => {} }";
        const src = `${pre ? "await document.__d1; " : ""}return await Promise.all([${never}, ml.ps()])`;
        const d = realm === "page" ? pageDoc(pre ? { __d1: pre } : {}) : undefined;
        const r = await survey(src, { realm, waitMs, doc: d, ml: { ps }, boundMs: 2500 });
        const refusedAt = Date.now();
        assertWaited(r, { waitMs, label });
        const remaining = waitMs - pre;
        const after = refusedAt - answeredAt;
        assert.ok(answeredAt > 0 && refusedAt >= answeredAt, `${label}: the call answered (${answeredAt}) before the survey was refused (${refusedAt})`);
        assert.ok(after >= remaining * 0.5, `${label}: it waited on for the rest of the limit after the call answered (${after} ms, expected about ${remaining} ms)`);
        assert.ok(after <= remaining * 1.5, `${label}: after the call answered it was refused with what was left of the limit, not a fresh one (${after} ms, expected about ${remaining} ms)`);
    }
});
