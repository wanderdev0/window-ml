// ml-vars-readonly.test.mjs — `ml.vars` in the read-only dialect (src/readonly-exec/policy.ts `mlFacade`, evaluator.ts `onVars`) and the buffer its
// changes wait in (src/sw/sw-vars-door.ts `surveyVars`): what a survey does with it, and the adversarial probes the dialect's rule asks for
// (docs/dev/readonly-exec.md, "The rule for extending the dialect").

import { test } from "node:test";
import assert from "node:assert/strict";
import { evalReadonly, NotInDialect, Denied, NeedsPage } from "../src/readonly-exec.ts";
import { STEP_BUDGET, VARS_CALL_STEPS, HOST_CHARS_PER_STEP, ResourceStop } from "../src/readonly-exec/limits.ts";
import { runOn } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";

/** An `ml` whose `vars` is a plain map, recording every call that reached it. */
function host(start = {}) {
    const calls = [], kept = new Map(Object.entries(start));
    const vars = async (call, args, limits) => {
        calls.push([call, ...args]);
        if (call === "keys") return [...kept.keys()].sort();
        if (call === "set") return void kept.set(args[0], args[1]);
        if (call === "delete") return void kept.delete(args[0]);
        if (!kept.has(args[0])) throw Object.assign(new Error("no such name"), { code: "NotFound" });
        if (args[1]?.pipe) limits.onPattern(args[1].pipe);
        return structuredClone(kept.get(args[0]));
    };
    return { calls, kept, ml: { vars, range: (n) => Array.from({ length: n }, (_, i) => i) } };
}
const run = (js, h = host(), opts = { realm: "worker" }) => evalReadonly(js, null, h.ml, undefined, opts);
const asks = (e) => (e instanceof NotInDialect || e instanceof Denied) && !(e instanceof NeedsPage);

// --- what a survey does with it ---

test("a survey sets, lists, reads and deletes, and what it reads is its own to change", async () => {
    const h = host({ rows: [1, 2] });
    const r = await run(`const rows = await ml.vars.get("rows"); rows.push(3); await ml.vars.set("rows", rows); await ml.vars.set("x", { a: null });
        const names = await ml.vars.keys(); names.push("mine"); await ml.vars.delete("x"); return [await ml.vars.get("rows"), names, await ml.vars.keys()];`, h);
    assert.deepEqual(r.value, [[1, 2, 3], ["rows", "x", "mine"], ["rows"]]);
});

test("names are read together inside a callback, and an error is caught with its code", async () => {
    const h = host({ a: 1, b: 2 });
    assert.deepEqual((await run(`return await Promise.all(["a", "b"].map((n) => ml.vars.get(n)));`, h)).value, [1, 2]);
    assert.equal((await run(`try { await ml.vars.get("z") } catch (e) { return e.code }`, h)).value, "NotFound");
});

test("a String object, which is what a pointer reads as, is kept as its text", async () => {
    const h = host();
    await run(`await ml.vars.set("t", new String("text")); await ml.vars.set("in", [new String("a")]);`, h);
    assert.deepEqual([h.kept.get("t"), h.kept.get("in")], ["text", ["a"]]);
});

// --- what a hostile script does not get ---

test("the members are not replaced, extended, detached or called indirectly", async () => {
    for (const js of [`ml.vars.get = () => 1`, `ml.vars.x = 1`, `delete ml.vars.get`, `ml.vars = {}`, `Object.assign(ml.vars, { get: 1 })`,
        `const f = ml.vars.set; await f("a", 1)`, `const { set } = ml.vars; await set("a", 1)`, `const { vars: { set } } = ml; await set("a", 1)`,
        `await ml.vars.set.call(null, "a", 1)`, `await ml.vars.set.constructor("return 1")()`, `return ml.vars.constructor`, `return ml.vars.__proto__`,
        `await ["a"].map(ml.vars.get)`, `const o = { ...ml.vars }; await o.set("a", 1)`, `Object.values(ml.vars).map((f) => f("a", 1))`]) {
        const h = host();
        await assert.rejects(run(js, h), undefined, js);
        assert.equal(h.calls.length, 0, js);
    }
});

test("a member it does not have asks, whatever the spelling, and the page's realm has no ml.vars", async () => {
    for (const js of [`await ml.vars.clear()`, `await ml.vars["commit"]()`, `await ml.vars.toString()`]) await assert.rejects(run(js), asks, js);
    const h = host();
    await assert.rejects(run(`await ml.vars.keys()`, h, { realm: "page" }));
    assert.equal(h.calls.length, 0);
});

test("the exemption for set and delete is ml.vars' alone: a page value or the environment is still not written", async () => {
    const m = new Map([["a", 1]]);
    for (const js of [`page.set("a", 2)`, `page.delete("a")`, `ml.set("a", 1)`]) await assert.rejects(run(js, host(), { realm: "worker", globals: { page: m } }), undefined, js);
    assert.equal(m.get("a"), 1);
});

test("a value that is not plain data never reaches the host", async () => {
    for (const v of [`() => 1`, `[() => 1]`, `{ a: { b: () => 1 } }`, `undefined`, `[undefined]`, `NaN`, `new Map()`, `new Date()`, `/a/`, `ml`, `ml.vars.get`, `Promise.resolve(1)`,
        `cycle`, `deep`]) {
        const h = host();
        await assert.rejects(run(`const cycle = {}; cycle.o = cycle; let deep = 1; let i = 0; while (i < 100) { i++; deep = [deep]; } await ml.vars.set("a", ${v})`, h),
            (e) => e instanceof TypeError || (asks(e) && !/unexpected|expected/.test(e.message)), v);
        assert.equal(h.calls.length, 0, v);
    }
});

test("a name or a pipe that is not text never reaches the host as an object with behaviour", async () => {
    for (const js of [`await ml.vars.get(() => "a")`, `await ml.vars.get("a", { pipe: () => "x" })`, `await ml.vars.delete(new Map())`]) {
        const h = host({ a: 1 });
        await assert.rejects(run(js, h), undefined, js);
        assert.equal(h.calls.length, 0, js);
    }
});

test("a pipe's pattern that can run for hours goes to the person, and the script cannot catch that", async () => {
    await assert.rejects(run(`try { return await ml.vars.get("a", { pipe: "(a+)+" }) } catch (e) { return "caught" }`, host({ a: "x" })), Denied);
});

// --- halting ---

test("a loop of calls ends at the budget, and cannot catch its way past it", async () => {
    for (const js of [`let i = 0; while (i < 5000) { i++; await ml.vars.keys() }`, `let i = 0; while (i < 5000) { i++; try { await ml.vars.set("a", 1) } catch (e) {} }`,
        `await Promise.allSettled(ml.range(5000).map(() => ml.vars.get("a"))); return "past"`]) {
        const h = host({ a: 1 });
        await assert.rejects(run(js, h), ResourceStop, js);
        assert.ok(h.calls.length > 400 && h.calls.length <= STEP_BUDGET / VARS_CALL_STEPS, `${js}: ${h.calls.length} calls`);
    }
});

test("a value is charged for its size as it is copied, parts it shares counted each time", async () => {
    const h = host(), budget = VARS_CALL_STEPS + 3000;
    const big = Math.ceil(5000 * HOST_CHARS_PER_STEP);
    await assert.rejects(run(`await ml.vars.set("a", "x".repeat(${big}).split("b"));`, h, { realm: "worker", stepBudget: budget + big / HOST_CHARS_PER_STEP / 2 }), ResourceStop);
    await assert.rejects(run(`let d = ["x"]; let i = 0; while (i < 40) { i++; d = [d, d]; } await ml.vars.set("a", d);`, h), (e) => e instanceof ResourceStop || e instanceof RangeError);
    assert.equal(h.calls.length, 0);
});

test("a list read whole may be longer than one a script may build, and every loop over it still ends at a bound", { timeout: 60000 }, async () => {
    const ml = { vars: async () => Array(4_190_000).fill(1) };
    const evalIt = (js) => evalReadonly(js, null, ml, undefined, { realm: "worker" });
    assert.equal((await evalIt(`return (await ml.vars.get("a")).length`)).value, 4_190_000);
    const kinds = {
        steps: ["v.unshift(1)", "v.shift()", "v.splice(0, 1)", "v.splice(1, 0, 1)", "v.indexOf(9)", "v.includes(9)", "v.some((x) => x > 5)", "v.map((x) => x)", "[...v]", "v.sort((a, b) => a - b)"],
        collection: ["v.slice(1)", "v.concat([1])", "v.fill(2)", "v.reverse()", "v.flat()", "v.sort()", "Array.from(v)", "Object.keys(v)", "[...v.keys()]"],
        "steps-left": ["JSON.stringify(v)"],
    };
    for (const [kind, ops] of Object.entries(kinds)) for (const op of ops)
        await assert.rejects(evalIt(`const v = await ml.vars.get("a"); let i = 0; while (i < 200000) { i++; try { ${op}; } catch (e) {} } return "past";`), (e) => e instanceof ResourceStop && e.kind === kind, op);
});

// --- whole runs: the buffer ---

const HT = { timeout: Number(process.env.ML_VARS_T) || 60000 };
const runs = (scripts, over = {}, path = "readonly") => runOn(path, scripts.map((s) => () => s), { fetches: [], ...over });
/** The same worker with an isolated world for what is approved. */
const asking = (scripts, over = {}) => runs(scripts, { configExtra: { autoApproveReadonly: true, ...over.configExtra }, ...over }, "userScripts");
const valueOf = (r) => JSON.parse(r.split("\n\n(Ran in")[0]);
const via = (r) => r.log.map((x) => x.kind);

test("a free script's changes are read by the next one, and its own reads see them before that", HT, async () => {
    let cards = 0;
    const r = await runs([
        `await ml.vars.set("rows", [1, 2]); await ml.vars.set("old", 1); return [await ml.vars.keys(), await ml.vars.get("rows")];`,
        `await ml.vars.delete("old"); ml.vars.set("late", 1); return [await ml.vars.keys()];`,
        `return [await ml.vars.keys(), await ml.vars.get("rows", { pipe: ".[1]" })];`,
    ], { onApproval: () => { cards++; return true; } });
    assert.deepEqual(r.results.map(valueOf), [[["old", "rows"], [1, 2]], [["late", "rows"]], [["late", "rows"], "2"]]);
    assert.equal(cards, 0);
    assert.deepEqual(via(r), ["readonly-worker", "readonly-worker", "readonly-worker"]);
});

test("a script that throws, or runs out of steps, has ended, and keeps what it set", HT, async () => {
    const r = await runs([`await ml.vars.set("a", 1); const n = null; return n.gone();`, `await ml.vars.set("b", 1); let i = 0; while (i < 5000) { i++; await ml.vars.keys() }`, `return await ml.vars.keys();`]);
    assert.match(r.results[0], /^Error: /);
    assert.match(r.results[1], /^Error: /);
    assert.deepEqual(valueOf(r.results[2]), ["a", "b"]);
});

test("a script put to the person has changed nothing; declined it never does, approved it does so once", HT, async () => {
    const seen = [];
    const add = (name) => `const had = await ml.vars.keys(); await ml.vars.set("${name}", had.length); localStorage.getItem("x"); return had;`;
    const r = await asking([`await ml.vars.set("first", 0); return 1;`, add("no"), `return await ml.vars.keys();`, `const had = await ml.vars.keys(); await ml.vars.set("yes", had); setTimeout(() => {}, 0); return had;`, `return [await ml.vars.keys(), await ml.vars.get("yes")];`],
        { onApproval: (e) => { seen.push(e.seq); return seen.length > 1; } });
    assert.equal(seen.length, 2, r.results.join("\n---\n"));
    assert.deepEqual(valueOf(r.results[2]), ["first"], "the declined script left nothing");
    assert.deepEqual(valueOf(r.results[4]), [["first", "yes"], ["first"]], "the approved run did not see its own first attempt");
});

test("a script stopped after a program call is not run again, and its result names what it kept", HT, async () => {
    const native = fakeNativeHost({ done: () => ({ out: "a.txt\n", err: "", code: 0 }) });
    const r = await runs([`await ml.vars.set("a", 1); await ml.sh.run(["ls"]); return document.title;`, `return await ml.vars.keys();`],
        { onNative: native.onNative, configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] } });
    assert.match(r.results[0], /NOT run again.*\n\(These changes to ml\.vars were kept: set "a"\.\)/);
    assert.deepEqual(valueOf(r.results[1]), ["a"]);
});

test("a run the turn was stopped in keeps nothing of the script that was running", HT, async () => {
    const native = fakeNativeHost({ done: () => ({ out: "", err: "", code: 0 }) });
    let store;
    const r = await runs([`await ml.vars.set("kept", 1); return 1;`, `await ml.vars.set("a", 1); await ml.sh.run(["python3", "x.py"]); return 1;`],
        { onNative: native.onNative, configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
            onStep: async (bg, ev) => { if ((ev.asks ?? []).some((a) => a.state === "pending")) { store = bg; void bg.send({ type: "CANCEL_RUN", payload: { runId: ev.id } }, { url: "chrome-extension://test/popup.html" }); } } });
    assert.ok(store, "the script was waiting on the person when the turn was stopped");
    const { varsNames } = await namesIn(r.idb);
    assert.deepEqual(varsNames, ["kept"]);
});

test("a script the turn is stopped in while a program it started runs keeps nothing either", HT, async () => {
    let bg, id, stopped = 0;
    const native = fakeNativeHost({ done: () => { stopped++; void bg.send({ type: "CANCEL_RUN", payload: { runId: id } }, { url: "chrome-extension://test/popup.html" }); return { out: "", err: "", code: 0 }; }, doneDelayMs: 300 });
    const r = await runs([`await ml.vars.set("kept", 1); return 1;`, `await ml.vars.set("a", 1); await ml.sh.run(["ls"]); return 1;`],
        { onNative: native.onNative, configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] }, onStep: (b, ev) => { bg = b; id = ev.id; } });
    assert.equal(stopped, 1, "the turn was stopped while the program ran");
    assert.deepEqual((await namesIn(r.idb)).varsNames, ["kept"]);
});

/** The names a run's store holds, read from the database itself. */
async function namesIn(idb) {
    const dbs = await idb.databases();
    const out = [];
    for (const { name } of dbs) {
        const db = await new Promise((ok, no) => { const q = idb.open(name); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
        if (db.objectStoreNames.contains("names")) {
            const rows = await new Promise((ok, no) => { const q = db.transaction("names").objectStore("names").getAll(); q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error); });
            for (const row of rows) out.push(...Object.keys(row.names ?? {}), ...(typeof row.name === "string" ? [row.name] : []));
        }
        db.close();
    }
    return { varsNames: out.sort() };
}

test("a value registered after it was set is faked in what a free script reads", HT, async () => {
    const real = `["zebra","quartz","81","lamp"].join("-")`;
    const r = await runs([`await ml.vars.set("n", { v: ${real} }); return 1;`, `const got = await ml.vars.get("n"); return [got.v === ${real}, typeof got.v];`],
        { between: async (i, { bg }) => { if (i === 1) await bg.context.chrome.storage.local.set({ ml_secret_registry: [{ name: "ZOO_PASS", value: "zebra-quartz-81-lamp" }] }); } });
    assert.deepEqual(valueOf(r.results[1]), [false, "string"]);
});
