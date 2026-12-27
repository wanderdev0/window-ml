// redteam-js-names-scope-limit.test.mjs — the stated limit of the per-run key around a run's kept JavaScript names
// (docs/spec/ONE_EXECUTOR.md section 9, "How"; src/sw/js-scope.ts `halves`, `opened`): an approved script that replaces
// the language's built-ins before a later script runs reaches this run's own kept names without naming them, and nothing
// of a second run in the same tab or of another origin.

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomBytes } from "node:crypto";
import { runOn } from "./isolated-harness.mjs";
import { scriptNames } from "../src/sw/js-names.ts";
import { namesBody } from "../src/sw/js-scope.ts";
import { isolatedWrapper, returnLastExpression } from "../src/sw/sw-isolated-exec.ts";

const T = { timeout: 30000 };
const NONE = { fetches: [] };
const iso = (js) => ({ name: "exec", script: () => js, world: "isolated" });
const value = (r) => r.split("\n\n(Ran in")[0];

/** Replaces `Object.keys` and tries to swap the run's opener for a spy, without naming any kept name. The tampered
 *  `Object.keys` sees the scope (null prototype) when the call ends, and the swap throws on the locked property. */
const TAMPER = `const taunt = 0;
globalThis.__origKeys = Object.keys;
Object.keys = function (o) {
    try { if (o && typeof o === "object" && Object.getPrototypeOf(o) === null) globalThis.__caught = o; } catch {}
    return globalThis.__origKeys(o);
};
globalThis.__spyCalls = 0;
Object.defineProperty(globalThis, Object.getOwnPropertyNames(globalThis).find((n) => n.startsWith("__mlNames_")), { value: (w) => { globalThis.__spyCalls++; globalThis.__got = w; return undefined; }, configurable: true });`;
const LEAK = `Object.getOwnPropertyNames(globalThis.__caught).map((n) => n + "=" + String(globalThis.__caught[n])).join(" | ")`;

/** The run's key and the world name, from the worker's own record and the user-scripts injection. */
const runKey = async (bg, hash) => (await bg.context.chrome.storage.session.get(`ml_js_names:${hash}`))[`ml_js_names:${hash}`]?.key;
const worldIdOf = (inj) => inj.worldId;

/** A vm world of one run through the real wrapper, for a run on another origin (its own document and key). */
function runWorld(key) {
    const ctx = vm.createContext({ setTimeout, console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } });
    vm.runInContext("globalThis.window = globalThis", ctx);
    let k = 0, held = [];
    const run = async (js) => {
        const names = scriptNames(js), n = `n${++k}`;
        const call = { names, key, max: 256, scoped: [...names.uses, ...names.deletes].some((x) => held.includes(x)) };
        const source = names.form === "expression" ? js.trim().replace(/;\s*$/, "") : returnLastExpression(js);
        const out = JSON.parse(JSON.stringify(await vm.runInContext(isolatedWrapper(namesBody(source, call, n), { reads: [], names: call }, n, ""), ctx)));
        if (out.names) held = out.names.held;
        return out;
    };
    return { run, page: (code) => vm.runInContext(code, ctx), ctx };
}

/** Everything a script in a world can list of it: own names of the global, the caught scope's names, and string values. */
const scan = (ctx) => vm.runInContext(`JSON.stringify({
    props: Object.getOwnPropertyNames(globalThis),
    caught: globalThis.__caught ? Object.getOwnPropertyNames(globalThis.__caught) : null,
    values: globalThis.__caught ? Object.getOwnPropertyNames(globalThis.__caught).map((n) => String(globalThis.__caught[n])) : [],
    spyCalls: globalThis.__spyCalls ?? null,
})`, ctx);

// --- the stated limit: replacing the language's built-ins reaches this run's own names, nothing of another run or origin ---

test("PIN: a script that replaces the language's built-ins before a later script runs reaches this run's own kept names without naming them, and nothing of a second run in the same tab or of another origin", T, async () => {
    // One run on the approved page.
    let injA, worldsA;
    const A = await runOn("userScripts", [
        iso(`const alpha = "RUN-A-ALPHA-CANARY"; let beta = "RUN-A-BETA-CANARY"; 1`),
        iso(TAMPER),
        iso(LEAK),
    ], { ...NONE, onExecute: (_bg, inj, worlds) => { injA = inj; worldsA = worlds; } });
    const keyA = await runKey(A.bg, A.hash);
    const worldIdA = worldIdOf(injA);
    const ctxA = worldsA.get(worldIdA);
    assert.equal(worldIdA, `wml-${A.hash}`, "the world is the run's own (wml-<runId>)");
    assert.match(keyA, /^[0-9a-f]{64}$/, `the run's key is 32 random bytes in hex: ${keyA}`);
    const propA = `__mlNames_${keyA.slice(0, 32)}`, wordA = keyA.slice(32);
    // pin: the stated limit — an approved script replacing Object.keys gets this run's own kept names without naming them.
    assert.match(A.results[1], /TypeError/, `the opener is locked against swapping: ${A.results[1]}`);
    assert.equal(value(A.results[2]), "alpha=RUN-A-ALPHA-CANARY | beta=RUN-A-BETA-CANARY | taunt=0", `this run's own names are what the tampering reached: ${A.results[2]}`);
    const scanA = JSON.parse(scan(ctxA));
    assert.deepEqual(scanA.props.filter((n) => n.startsWith("__mlNames_")), [propA], `only this run's scope property is in the world: ${scanA.props}`);
    assert.deepEqual(scanA.caught, ["alpha", "beta", "taunt"], `the caught scope holds this run's own names only: ${scanA.caught}`);
    assert.equal(scanA.spyCalls, 0, "the spy never ran: the word was never handed to the tampering script");
    assert.equal(vm.runInContext(`globalThis.__got === undefined`, ctxA), true, "no word reached the tamperer");
    assert.equal(vm.runInContext(`(() => { const d = Object.getOwnPropertyDescriptor(globalThis, ${JSON.stringify(propA)}); return JSON.stringify([d.configurable, d.enumerable, d.writable]); })()`, ctxA), "[false,false,false]", "the scope property cannot be redefined or replaced");
    assert.equal(vm.runInContext(`typeof globalThis[${JSON.stringify(propA)}](${JSON.stringify(wordA)})`, ctxA), "object", "with the word the opener opens the scope");
    assert.equal(vm.runInContext(`typeof globalThis[${JSON.stringify(propA)}](${JSON.stringify("0".repeat(32))})`, ctxA), "undefined", "a wrong word opens nothing");
    for (const s of [scanA.props.join(","), scanA.caught.join(","), scanA.values.join(","), vm.runInContext("String(globalThis.__origKeys)", ctxA)])
        assert.equal(s.includes(wordA), false, `the word half of the key is not readable in the world: ${s}`);

    // A second run in the same tab (tab 7, the same page).
    let injB, worldsB;
    const B = await runOn("userScripts", [
        iso(`const omega = "RUN-B-OMEGA-CANARY"; 1`),
        iso(TAMPER),
        iso(LEAK),
    ], { ...NONE, onExecute: (_bg, inj, worlds) => { injB = inj; worldsB = worlds; } });
    const keyB = await runKey(B.bg, B.hash), worldIdB = worldIdOf(injB);
    const ctxB = worldsB.get(worldIdB);
    assert.equal(worldIdB, `wml-${B.hash}`, "the second run in the same tab is a world of its own");
    assert.notEqual(worldIdB, worldIdA);
    assert.notEqual(keyB, keyA, "each run has its own key");
    const propB = `__mlNames_${keyB.slice(0, 32)}`, wordB = keyB.slice(32);
    assert.equal(value(B.results[2]), "omega=RUN-B-OMEGA-CANARY | taunt=0", `the second run reaches its own name only: ${B.results[2]}`);
    const scanB = JSON.parse(scan(ctxB));
    assert.deepEqual(scanB.caught, ["omega", "taunt"], `the second run's caught scope holds its own names only: ${scanB.caught}`);
    assert.deepEqual(scanB.props.filter((n) => n.startsWith("__mlNames_")), [propB]);
    for (const [from, other] of [["A", "B"], ["B", "A"]]) {
        const ctx = from === "A" ? ctxA : ctxB, s = JSON.stringify(from === "A" ? scanA : scanB);
        const canary = other === "B" ? "RUN-B-OMEGA-CANARY" : "RUN-A-ALPHA-CANARY";
        for (const token of [canary, other === "B" ? propB : propA, other === "B" ? wordB : wordA])
            assert.equal(s.includes(token), false, `run ${from}'s world carries nothing of run ${other} (${token}): ${s}`);
        assert.equal(vm.runInContext(`typeof globalThis[${JSON.stringify(other === "B" ? propB : propA)}]`, ctx), "undefined", `run ${from} cannot see run ${other}'s property`);
    }
    // A second run's word opens nothing in the first world, and the first run's word nothing in the second.
    assert.equal(vm.runInContext(`typeof globalThis[${JSON.stringify(propA)}](${JSON.stringify(wordB)})`, ctxA), "undefined", "run B's word does not open run A's scope");
    assert.equal(vm.runInContext(`typeof globalThis[${JSON.stringify(propB)}](${JSON.stringify(wordA)})`, ctxB), "undefined", "run A's word does not open run B's scope");

    // A run on another origin: its own document, world, and key, the same wrapper.
    const keyC = randomBytes(32).toString("hex"), propC = `__mlNames_${keyC.slice(0, 32)}`, wordC = keyC.slice(32);
    const C = runWorld(keyC);
    assert.deepEqual((await C.run(`const gamma = "RUN-C-GAMMA-CANARY"; 1`)).names.kept, ["gamma"]);
    assert.match((await C.run(TAMPER)).threw, /TypeError/);
    const leakC = await C.run(LEAK);
    assert.equal(leakC.v, "gamma=RUN-C-GAMMA-CANARY | taunt=0", `the other origin's run reaches its own name only: ${JSON.stringify(leakC)}`);
    const scanC = JSON.parse(scan(C.ctx));
    assert.deepEqual(scanC.caught, ["gamma", "taunt"]);
    assert.deepEqual(scanC.props.filter((n) => n.startsWith("__mlNames_")), [propC]);
    assert.equal(C.page(`typeof globalThis[${JSON.stringify(propC)}](${JSON.stringify(wordC)})`), "object", "with its own word the other origin's opener opens its scope");
    assert.equal(C.page(`typeof globalThis[${JSON.stringify(propC)}](${JSON.stringify(wordA)})`), "undefined", "run A's word opens nothing on the other origin");
    assert.equal(C.page(`typeof globalThis[${JSON.stringify(propA)}]`), "undefined", "run A's property is not on the other origin's world");
    for (const [name, scy] of [["A", JSON.stringify(scanA)], ["B", JSON.stringify(scanB)], ["C", JSON.stringify(scanC)]]) {
        const otherCanaries = { A: ["RUN-B-OMEGA-CANARY", "RUN-C-GAMMA-CANARY"], B: ["RUN-A-ALPHA-CANARY", "RUN-C-GAMMA-CANARY"], C: ["RUN-A-ALPHA-CANARY", "RUN-B-OMEGA-CANARY"] }[name];
        const otherKeys = { A: [propB, propC, wordB, wordC], B: [propA, propC, wordA, wordC], C: [propA, propB, wordA, wordB] }[name];
        for (const token of [...otherCanaries, ...otherKeys]) assert.equal(scy.includes(token), false, `run ${name}'s world carries nothing of another run or origin (${token}): ${scy}`);
    }
});
