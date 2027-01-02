// readonly-wait-limit.test.mjs — how long a read-only survey waits for values of its own, and what the time of an `ml` call is.

// A survey waits `SURVEY_WAIT_MS` in all for values of its own (docs/dev/readonly-exec.md, "Halting"): awaited, awaited in a
// list, or returned. The time an `ml` call takes is not counted. Past the limit the script is not resumed and the call asks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { evalReadonly, WaitedOut, ResourceStop, SURVEY_WAIT_MS, STEP_BUDGET } from "../src/readonly-exec.ts";
import { readonlyRefused } from "../src/agent/approval.ts";

const T = { timeout: 20000 };
/** The short limit of these rows. */
const WAIT = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const after = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

/** A page whose `never` is never answered and whose `slow` answers 60 ms after each read. */
function page() {
    const d = new JSDOM("<!doctype html><p>hi</p>").window.document;
    d.never = new Promise(() => {});
    Object.defineProperty(d, "slow", { get: () => after(60, 1) });
    Object.defineProperty(d, "busy", { get: () => { const t0 = performance.now(); while (performance.now() - t0 < 1.5 * WAIT); return 1; } });
    return d;
}

/** Evaluate `js` under a short limit: how it ended, how long it took, what it printed, and what it left behind. */
async function survey(js, { realm = "page", ml = {}, waitMs = WAIT, signal } = {}) {
    const names = { declared: ["kept"], given: new Map(), deletes: [] }, printed = [];
    let back = 0;
    const t0 = performance.now();
    const end = await evalReadonly(js, realm === "page" ? page() : null, ml, undefined,
        { realm, waitMs, names, signal, onLog: (l) => printed.push(l), checkpoint: () => () => { back++; } }).then((r) => ({ value: r.value }), (error) => ({ error }));
    return { ...end, ms: performance.now() - t0, printed, back, left: names.left };
}

// --- the limit, in both realms ---

const OWN = "{ then: (ok) => 1 }";
for (const [realm, value] of [["page", "document.never"], ["page", OWN], ["worker", OWN]])
    for (const [place, js] of [
        ["awaited", `await (${value})`],
        ["awaited in a list", `await Promise.all([1, ${value}])`],
        ["returned", `return ${value}`],
    ]) test(`${realm}: a value that never arrives, ${place}, ends the survey at the limit as a refusal, and nothing the script wrote runs after it`, T, async () => {
        const r = await survey(`const kept = 41; console.log("before"); try { ${js}; console.log("went on") } catch (e) { console.log("caught") } finally { console.log("finally") }`, { realm });
        assert.ok(r.error instanceof WaitedOut, String(r.error ?? r.value));
        assert.ok(readonlyRefused(r.error), "a caller reads it as a refusal: the call asks");
        assert.equal(r.error.message, `the script waited ${WAIT / 1000} s in all for values that did not arrive`);
        assert.deepEqual(r.printed, place === "returned" ? r.printed : ["before"]);
        assert.ok(!r.printed.includes("went on") && !r.printed.includes("caught"), r.printed.join());
        assert.deepEqual([r.back, r.left], [1, undefined], "what it changed is put back once, and no name is left");
    });

test("the limit that ships is two minutes, and its refusal says the figure of the constant", () => {
    assert.equal(SURVEY_WAIT_MS, 120_000);
    assert.match(new WaitedOut(SURVEY_WAIT_MS).message, /^the script waited 120 s in all /);
});

test("the limit is a total over the script's waits, not one for each", T, async () => {
    const r = await survey("let n = 0; for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) { await document.slow; n++; console.log(n) } return n");
    assert.ok(r.error instanceof WaitedOut, String(r.error ?? r.value));
    assert.ok(r.printed.length >= 1 && r.printed.length <= 4, `some of the waits fit: ${r.printed.length}`);
});

test("control: a survey whose waits fit in the limit answers", T, async () => {
    assert.equal((await survey("await document.slow; return document.slow")).value, 1);
});

test("the time a survey computes between its waits is not counted", T, async () => {
    const r = await survey("await document.slow; const n = document.busy; return [await document.slow, n]");
    assert.deepEqual([r.error, r.value], [undefined, [1, 1]]);
    assert.ok(r.ms > 1.5 * WAIT, `it took longer than the limit: ${r.ms}`);
});

test("a survey that answered leaves no timer behind", T, async () => {
    const timers = () => process.getActiveResourcesInfo().filter((x) => x === "Timeout").length, before = timers();
    assert.equal((await survey("await document.slow; return document.slow", { waitMs: 60_000 })).value, 1);
    assert.equal(timers(), before);
});

// --- the time an `ml` call takes ---

const SLOW_ML = () => ({ ps: () => after(3 * WAIT, "ps"), vars: () => after(3 * WAIT, "var") });   // `vars`: the worker's one host, called by member
for (const [what, js, answer] of [
    ["an `ml` call", "return ml.ps()", "ps"],
    ["an `ml` call waited for with `await`", "const v = await ml.vars.get('a'); return v", "var"],
    ["a returned `ml` call", "return ml.vars.get('a')", "var"],
    ["several at once", "const [a, b] = await Promise.all([ml.vars.get('a'), ml.vars.get('b')]); return a + b", "varvar"],
]) test(`${what} that takes longer than the limit is answered`, T, async () => {
    const r = await survey(js, { realm: "worker", ml: SLOW_ML() });
    assert.equal(r.value, answer, String(r.error));
});

test("a value that never arrives beside a slow `ml` call ends after the call answers, by what was left of the limit", T, async () => {
    const r = await survey(`return Promise.all([${OWN}, ml.vars.get("a")])`, { realm: "worker", ml: SLOW_ML() });
    assert.ok(r.error instanceof WaitedOut, String(r.error ?? r.value));
    assert.ok(r.ms >= 4 * WAIT - 20, `the call's own time is not counted: ${r.ms}`);
});

test("a call that fails gives the time back to the script's own waits", T, async () => {
    const r = await survey(`try { await ml.vars.get("a") } catch (e) { console.log("failed") } await ${OWN}`, { realm: "worker", ml: { vars: () => sleep(20).then(() => { throw new Error("no"); }) } });
    assert.ok(r.error instanceof WaitedOut, String(r.error ?? r.value));
});

test("`ml` calls between the script's own waits pause the limit and never give it back", T, async () => {
    const r = await survey("let n = 0; for (const i of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) { await document.slow; ml.ps(); n++; console.log(n) } return n", { ml: { ps: () => after(5, 0) } });
    assert.ok(r.error instanceof WaitedOut, String(r.error ?? r.value));
    assert.ok(r.printed.length <= 4, `${r.printed.length}`);
});

test("a run stopped while its survey waits ends at the Stop, not at the limit", T, async () => {
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 30);
    const r = await survey("await document.never", { signal: ctl.signal, waitMs: 5000 });
    assert.equal(r.error?.constructor.name, "Stopped");
    assert.ok(r.ms < 2000, String(r.ms));
});

// --- a step for every field ---

test("`Object.assign` spends a step for every field it copies, from every source", T, async () => {
    const js = "const o = {}; for (let i = 0; i < 5000; i++) o['k' + i] = i; const from = []; for (let i = 0; i < 2000; i++) from.push(o); Object.assign({}, ...from); return 1";
    const r = await survey(js);
    assert.ok(r.error instanceof ResourceStop, `${r.error ?? r.value} under ${STEP_BUDGET}`);
});
