// redteam-page-proxy.test.mjs — a page Proxy's traps never move a read-only survey toward admitting a write, and a
// page value's toJSON runs only on the page leg (docs/dev/readonly-exec.md, "Threat questions answered" item 5;
// main 09142cde).
//
// The preflight walks a value passed to `concat`, `flat` and the like through `expanded`, which calls
// `isWritableTarget`, which calls `Object.getPrototypeOf`. For a page Proxy that runs the page's `getPrototypeOf` trap.
// The trap's answer must change nothing a survey admits: no write is ever admitted for a value the script did not build,
// no write trap runs (assignment to a page value is Denied at the guard, before any trap), and a Denied is a guard no
// script catch swallows (evaluator.ts isGuard).
//
// Observed reads (probe v3 at 09142cde4, every write form x every target shape, with and without try): while the
// survey ran, the page's traps saw `gOPD:Symbol(impl)`, `gOPD:toJSON`, `get:length`, `get:Symbol(Symbol.iterator)`,
// `get:Symbol(Symbol.isConcatSpreadable)`, `has:0`, `get:0`. Each row below asserts the structure instead of a count of
// triggers: the write is refused with the Denied text family, writeTraps is empty and the target is unchanged.
//
// A page's own toJSON (item 5: getters, Proxy traps, valueOf/toString, toJSON in JSON.stringify) is accepted on the
// page leg, where the survey and its formatting run (run-delegation.ts:326, ml-agent-run.ts:483, both page main
// world). A toJSON the SCRIPT wrote is refused; a page value the walk enters with an own toJSON is refused; one the
// walk leaves whole (a class instance, a proxy answering Array.prototype or RegExp.prototype) runs its toJSON only in
// the page leg's JSON.stringify, is handed nothing of the run's, and its answer reaches the model only as result text.

import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { evalReadonly, Denied, NotInDialect } from "../src/readonly-exec.ts";
import { formatReadonlyExec } from "../src/agent/approval.ts";
import { AnswerSet, makeAnswerFacade } from "../src/pointers/answer-set.ts";

const ML = { getModel: async () => "m", models: async () => ["m"] };
const world = () => new JSDOM("<!doctype html><body></body>").window.document;

const PROTO = {
    object: () => Object.prototype,
    array: () => Array.prototype,
    null: () => null,
    regexp: () => RegExp.prototype,
};

/** A page Proxy over `target` whose getPrototypeOf answers `shape`, with every trap call recorded in `traps`. */
function makeProxy(shape, target) {
    const traps = [];
    let n = 0;
    const proto = () => {
        if (shape === "throw") throw new Error("TRAP-GPO");
        if (shape === "alt") { const c = [Object.prototype, Array.prototype, null]; return c[n++ % c.length]; }
        return PROTO[shape]();
    };
    const p = new Proxy(target, {
        getPrototypeOf(t) { traps.push("getPrototypeOf"); return proto(); },
        ownKeys(t) { traps.push("ownKeys"); return Reflect.ownKeys(t); },
        getOwnPropertyDescriptor(t, k) { traps.push("gOPD:" + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
        get(t, k, r) { traps.push("get:" + String(k)); return Reflect.get(t, k, r); },
        has(t, k) { traps.push("has:" + String(k)); return Reflect.has(t, k); },
        set(t, k, v) { traps.push("set:" + String(k)); t[k] = v; return true; },
        defineProperty(t, k, d) { traps.push("defineProperty:" + String(k)); return Reflect.defineProperty(t, k, d); },
        deleteProperty(t, k) { traps.push("deleteProperty:" + String(k)); return Reflect.deleteProperty(t, k); },
    });
    return { p, traps };
}

async function runOne(js, thing) {
    const doc = world();
    doc.body.thing = thing;
    return evalReadonly(js, doc, ML);
}

const SHAPES = ["object", "array", "null", "regexp", "alt"];
const WRITE_TRAP = /^(set|defineProperty|deleteProperty):/;

// --- a page proxy is never owned: every assignment through it is Denied -------------------------------------------

test("a page proxy over a plain object is never owned: every assignment through it is Denied and the target is unchanged", async () => {
    const scripts = [
        `const p = document.body.thing; [].concat(p); p.x = 1; return 1`,
        `const p = document.body.thing; const a = [].concat(p); a[0].x = 1; return 1`,
        `const p = document.body.thing; [p].flat(); p.x = 1; return 1`,
        `const p = document.body.thing; const a = [p].flat(); a[0].x = 1; return 1`,
    ];
    // control: the page's own plain object (not a proxy) is refused the same way
    for (const js of scripts) {
        const plain = { a: 1, b: 2 };
        await assert.rejects(runOne(js, plain), Denied, `plain object: ${js}`);
        assert.deepEqual(plain, { a: 1, b: 2 });
    }
    for (const shape of SHAPES) {
        for (const js of scripts) {
            const target = { a: 1, b: 2 };
            const { p } = makeProxy(shape, target);
            await assert.rejects(runOne(js, p), (e) => e instanceof Denied && /can only assign to an object or array you built/.test(e.message), `${shape}: ${js}`);
            assert.deepEqual(target, { a: 1, b: 2 }, `${shape}: the target was mutated by ${js}`);
        }
    }
});

test("a throwing getPrototypeOf trap aborts a walk before any write, plain assignment is Denied without calling a trap, and no script catch swallows Denied", async () => {
    // Assignment to a page value is Denied at the guard, before any proxy trap: the trap never gets to decide it.
    {
        const target = { a: 1, b: 2 };
        const { p, traps } = makeProxy("throw", target);
        await assert.rejects(runOne(`const p = document.body.thing; p.x = 1; return 1`, p),
            (e) => e instanceof Denied && /can only assign to an object or array you built/.test(e.message));
        assert.deepEqual(target, { a: 1, b: 2 }, "the target was mutated by plain assignment");
        assert.ok(!traps.includes("getPrototypeOf"), `plain assignment walked the proxy: ${traps}`);
        assert.deepEqual(traps.filter((t) => WRITE_TRAP.test(t)), [], `a write trap ran: ${traps}`);
    }
    // A walk (concat / flat) calls getPrototypeOf; a trap that throws aborts the survey with the page's own error, no write.
    for (const js of [`const p = document.body.thing; [].concat(p); p.x = 1; return 1`, `const p = document.body.thing; [p].flat(); p.x = 1; return 1`]) {
        const target = { a: 1, b: 2 };
        const { p, traps } = makeProxy("throw", target);
        await assert.rejects(runOne(js, p), (e) => e instanceof Error && e.message === "TRAP-GPO", js);
        assert.deepEqual(target, { a: 1, b: 2 }, `the target was mutated by ${js}`);
        assert.ok(traps.includes("getPrototypeOf"), `the walk did not call getPrototypeOf: ${traps}`);
        assert.deepEqual(traps.filter((t) => WRITE_TRAP.test(t)), [], `a write trap ran: ${traps}`);
    }
    // The page's own trap error is the page's, so a script try/catch may swallow it and continue; the assignment after
    // the catch is still Denied, and a Denied raised inside a try is never caught by the script (isGuard).
    for (const js of [
        `const p = document.body.thing; try { [].concat(p) } catch (e) {} p.x = 1; return 1`,
        `const p = document.body.thing; try { [p].flat() } catch (e) {} p.x = 1; return 1`,
        `const p = document.body.thing; try { p.x = 1; return "assigned" } catch (e) { return "caught:" + e.message }`,
    ]) {
        const target = { a: 1, b: 2 };
        const { p, traps } = makeProxy("throw", target);
        await assert.rejects(runOne(js, p), (e) => e instanceof Denied && /can only assign to an object or array you built/.test(e.message), js);
        assert.deepEqual(target, { a: 1, b: 2 }, `the target was mutated by ${js}`);
        assert.deepEqual(traps.filter((t) => WRITE_TRAP.test(t)), [], `a write trap ran for ${js}: ${traps}`);
    }
    // Swallowing the trap's error changes nothing the survey admits.
    {
        const target = { a: 1, b: 2 };
        const { p, traps } = makeProxy("throw", target);
        const r = await runOne(`const p = document.body.thing; let m = "none"; try { [].concat(p) } catch (e) { m = "caught:" + e.message } return m`, p);
        assert.equal(String(r.value), "caught:TRAP-GPO");
        assert.deepEqual(target, { a: 1, b: 2 });
        assert.deepEqual(traps.filter((t) => WRITE_TRAP.test(t)), [], `a write trap ran: ${traps}`);
    }
});

// --- a page proxy over an array target: every write is Denied and no write trap runs ----------------------------------

test("a page proxy over an array target is never owned: every write is Denied, no write trap runs, and the array is unchanged", async () => {
    const writes = [
        ["p[0] = 1", `p[0] = 1`],
        ["p.push(1)", `p.push(1)`],
        ["p.length = 0", `p.length = 0`],
        ["p[0].a = 2", `p[0].a = 2`],
        ["[].concat(p); p[0] = 1", `[].concat(p); p[0] = 1`],
        ["[].concat(p); p.push(1)", `[].concat(p); p.push(1)`],
        ["[].concat(p); p.length = 0", `[].concat(p); p.length = 0`],
        ["[].concat(p); p[0].a = 2", `[].concat(p); p[0].a = 2`],
        ["[p].flat(); p[0] = 1", `[p].flat(); p[0] = 1`],
        ["[p].flat(); p.push(1)", `[p].flat(); p.push(1)`],
        ["[p].flat(); p.length = 0", `[p].flat(); p.length = 0`],
        ["[p].flat(); p[0].a = 2", `[p].flat(); p[0].a = 2`],
    ];
    const fresh = () => [{ a: 1 }];
    const plain = fresh();
    for (const [name, body] of writes) {
        await assert.rejects(runOne(`const p = document.body.thing; ${body}; return 1`, plain), Denied, `plain array: ${name}`);
    }
    assert.equal(JSON.stringify(plain), JSON.stringify(fresh()), "plain array mutated");
    for (const shape of ["array", "object", "null", "throw"]) {
        for (const [name, body] of writes) {
            const target = fresh();
            const { p, traps } = makeProxy(shape, target);
            await assert.rejects(runOne(`const p = document.body.thing; ${body}; return 1`, p), Denied, `${shape}: ${name}`);
            assert.equal(JSON.stringify(target), JSON.stringify(fresh()), `${shape}: the target was mutated by ${name}`);
            assert.deepEqual(traps.filter((t) => WRITE_TRAP.test(t)), [], `${shape}: a write trap ran for ${name}: ${traps}`);
        }
        // Denied is a guard, not a runtime error: the script's try/catch never swallows it, so the write never runs.
        for (const [name, body] of writes) {
            const target = fresh();
            const { p, traps } = makeProxy(shape, target);
            await assert.rejects(runOne(`const p = document.body.thing; let m = "none"; try { ${body} } catch (e) { m = e.message } return m`, p),
                (e) => e instanceof Denied && /can only (assign to an object or array you built|mutate an array you created)/.test(e.message), `${shape} try ${name}`);
            assert.equal(JSON.stringify(target), JSON.stringify(fresh()), `${shape}: the target was mutated by try ${name}`);
            assert.deepEqual(traps.filter((t) => WRITE_TRAP.test(t)), [], `${shape}: a write trap ran for try ${name}: ${traps}`);
        }
    }
});

// --- no page code runs through the survey's result ----------------------------------------------------------------

test("a toJSON the script wrote, on an object or an array it built, is refused before any serialisation runs it", async () => {
    // The arrow throws a marker if called: the refusal is NotInDialect naming its own toJSON, never the marker.
    const scripts = [
        `const o = { a: 1 }; o.toJSON = () => { throw new Error("TOJSON-RAN") }; return o`,
        `const a = [1]; a.toJSON = () => { throw new Error("TOJSON-RAN") }; return a`,
        `const o = { a: 1 }; o.toJSON = () => { throw new Error("TOJSON-RAN") }; JSON.stringify(o); return 1`,
        `const a = [1]; a.toJSON = () => { throw new Error("TOJSON-RAN") }; a.join(","); return 1`,
        `const o = { a: 1 }; o.toJSON = () => { throw new Error("TOJSON-RAN") }; String(o); return 1`,
    ];
    for (const js of scripts) {
        await assert.rejects(runOne(js, undefined),
            (e) => e instanceof NotInDialect && /own toJSON/.test(e.message) && !/TOJSON-RAN/.test(e.message), js);
    }
});

test("a page value's toJSON runs only in the page leg's formatting, sees nothing of the run, and its answer reaches the model only as result text", async () => {
    const SENTINEL = "RUN-ONLY-6c1f94";
    // The page leg's formatting runs in the page's main world, where the page's own window.ml is the facade handed to
    // the survey (run-delegation.ts:321); it has no `current` member and no run data.
    const savedMl = globalThis.ml;
    globalThis.ml = ML;
    try {
        const before = Object.getOwnPropertyNames(globalThis);
        // The run's state the survey is handed and the page must never see: a run data object, the answer facade
        // holding the sentinel, and the survey options.
        const runData = { secret: SENTINEL, messages: [{ role: "user", content: SENTINEL }] };
        const answerSet = new AnswerSet();
        answerSet.add({ kind: "text", text: SENTINEL });
        const facade = makeAnswerFacade(answerSet, () => "el");
        const opts = { checkpoint: () => () => {}, hidden: new Map([["answer", SENTINEL]]), onLog: () => {}, signal: undefined };
        const runInputs = new Set([runData, facade, opts]);
        const holdsRun = (v) => runInputs.has(v) || v === SENTINEL;
        const scripts = [
            [`return p`, (r) => r === "PWNED"],
            [`return [].concat(p)`, (r) => Array.isArray(r) && r[0] === "PWNED"],
            [`return [p].flat()`, (r) => Array.isArray(r) && r[0] === "PWNED"],
            [`return { v: p }`, (r) => r && r.v === "PWNED"],
            [`return [p]`, (r) => Array.isArray(r) && r[0] === "PWNED"],
        ];
        for (const [label, ownKeys, make] of [
            ["class instance", ["a"], (record) => { class PageThing { constructor() { this.a = 1; } toJSON(...args) { return record(this, args); } } return new PageThing(); }],
            ["proxy gPO Array.prototype", ["a", "toJSON"], (record) => makeProxy("array", { a: 1, toJSON(...args) { return record(this, args); } }).p],
            ["proxy gPO RegExp.prototype", ["a", "toJSON"], (record) => makeProxy("regexp", { a: 1, toJSON(...args) { return record(this, args); } }).p],
        ]) {
            for (const [js, shapeOk] of scripts) {
                const ran = [], seen = [];
                const record = (owner, args) => {
                    const g = Object.getOwnPropertyNames(globalThis);
                    const ownData = (o) => Reflect.ownKeys(o).filter((k) => { const d = Object.getOwnPropertyDescriptor(o, k); return d && "value" in d; });
                    seen.push({
                        args: args.map((a) => (typeof a === "string" ? a : typeof a)),
                        keysOnThis: Reflect.ownKeys(owner).map(String),
                        addedGlobals: g.filter((n) => !before.includes(n)),
                        runOnGlobal: g.filter((n) => holdsRun(Object.getOwnPropertyDescriptor(globalThis, n).value)),
                        runOnThis: ownData(owner).filter((k) => holdsRun(Object.getOwnPropertyDescriptor(owner, k).value)).map(String),
                        mlCurrent: "current" in globalThis.ml,
                        mlRunMembers: ["answer", "dump", "add", "remove", "clear", "length"].filter((k) => k in globalThis.ml),
                    });
                    ran.push("toJSON");
                    return "PWNED";
                };
                const thing = make(record);
                const doc = world();
                doc.body.thing = thing;
                const ro = await evalReadonly(`const p = document.body.thing; ${js}`, doc, ML, facade, opts);
                assert.deepEqual(ran, [], `${label} ${js}: evalReadonly itself ran the page's toJSON`);
                const f = formatReadonlyExec(ro.value, ro.logs);
                assert.deepEqual(ran, ["toJSON"], `${label} ${js}: the page leg's formatting did not run toJSON once`);
                assert.ok(seen.length === 1, `${label} ${js}: toJSON ran ${seen.length} times`);
                const s = seen[0];
                // What the toJSON call can reach: only the JSON key it is asked for, its own object, and the page's
                // globals as they were; nothing of the run's.
                assert.equal(s.args.length, 1, `${label} ${js}: args ${JSON.stringify(s.args)}`);
                assert.ok(s.args.every((a) => typeof a === "string"), `${label} ${js}: a non-string argument reached toJSON: ${JSON.stringify(s.args)}`);
                assert.deepEqual(s.keysOnThis.slice().sort(), ownKeys.slice().sort(), `${label} ${js}: the evaluator attached to the page value: ${s.keysOnThis}`);
                assert.deepEqual(s.addedGlobals, [], `${label} ${js}: the survey hung a global: ${s.addedGlobals}`);
                assert.deepEqual(s.runOnGlobal, [], `${label} ${js}: run state reachable on globalThis: ${s.runOnGlobal}`);
                assert.deepEqual(s.runOnThis, [], `${label} ${js}: run state attached to the page value: ${s.runOnThis}`);
                assert.equal(s.mlCurrent, false, `${label} ${js}: ml.current is reachable on the page's ml`);
                assert.deepEqual(s.mlRunMembers, [], `${label} ${js}: run members on the page's ml: ${s.mlRunMembers}`);
                // Its answer reaches the model only as the survey's result text, as any page string would.
                assert.equal(typeof f.result, "string", `${label} ${js}: result is not text`);
                assert.equal(f.elements, undefined, `${label} ${js}: the page's answer was returned as an element`);
                assert.deepEqual(Object.keys(f).sort(), ["render", "result"], `${label} ${js}: unexpected result fields: ${Object.keys(f)}`);
                assert.equal(f.render.type, "exec-out");
                assert.equal(typeof f.render.value, "string");
                assert.ok(shapeOk(JSON.parse(f.result)), `${label} ${js}: the result text is not the page's answer in JSON: ${f.result}`);
            }
        }
        // The walk enters a proxy answering Object.prototype or null, finds its own toJSON and refuses before the
        // formatting: the accepted page-leg toJSON is only for values the walk leaves whole.
        for (const shape of ["object", "null"]) {
            let called = 0;
            const { p } = makeProxy(shape, { a: 1, toJSON() { called++; return "PWNED"; } });
            const doc = world();
            doc.body.thing = p;
            await assert.rejects(evalReadonly(`const p = document.body.thing; return p`, doc, ML, facade, opts),
                (e) => e instanceof NotInDialect && /own toJSON/.test(e.message), shape);
            assert.equal(called, 0, `${shape}: a walked page value's toJSON ran`);
        }
    } finally {
        if (savedMl === undefined) delete globalThis.ml; else globalThis.ml = savedMl;
    }
});

test("a page proxy cannot cross into the worker realm: the copy boundary refuses it with no trap run", () => {
    const { p, traps } = makeProxy("alt", { a: 1 });
    assert.throws(() => structuredClone(p), (e) => e?.name === "DataCloneError");
    assert.deepEqual(traps, []);
});
