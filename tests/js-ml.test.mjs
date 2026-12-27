// js-ml.test.mjs — the script's `ml` in the JS sandbox (docs/spec/JS_SANDBOX.md, "Its `ml`", P2): the facade over a fake
// transport, in the real QuickJS-ng engine. What crosses (names, arguments, tags, bytes, pointers, errors), the engine
// clock stopped while a call waits, the run/wait marks, and that nothing the realm holds reaches the transport but a
// member call. The wire's server is ml-wire.test.mjs's; the offscreen relay is js-offscreen.test.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";

const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
const { runCell } = await import("../src/js-sandbox/js-cell.ts");
const L = await import("../src/js-sandbox/limits.ts");

const mod = await newQuickJSWASMModuleFromVariant(variant);

/** A transport answering each request with `reply(request)` (a wire answer object), after `delay` ms of real time. */
function transport(reply, delay = 0) {
    const sent = [];
    const ml = (json) => { const req = JSON.parse(json); sent.push(req); return new Promise((r) => setTimeout(() => r(JSON.stringify(reply(req))), delay)); };
    return { ml, sent };
}
const value = (v) => (req) => ({ seq: req.seq, value: v });

// --- what crosses ---

test("a member call sends its dotted name and its arguments, and the value comes back as plain data", async () => {
    const t = transport((req) => ({ seq: req.seq, value: { call: req.call, n: req.args.length } }));
    const r = await runCell(mod, "const a = await ml.config(); const b = await ml.sh.run('ls', { cwd: '/files' }); return [a, b]", { ml: t.ml });
    assert.deepEqual(r.value, [{ call: "config", n: 0 }, { call: "sh.run", n: 2 }]);
    assert.deepEqual(t.sent, [{ seq: 1, call: "config", args: [] }, { seq: 2, call: "sh.run", args: ["ls", { cwd: "/files" }] }]);
    assert.equal(r.broken, false);
});

test("an answer of 8 MiB, the most ml.vars keeps under a name, arrives whole", async () => {
    const t = transport(value("x".repeat(8 * 1024 * 1024 - 2)));
    const r = await runCell(mod, `return (await ml.vars.get("rows")).length`, { ml: t.ml });
    assert.equal(r.value, 8 * 1024 * 1024 - 2, r.message);
});

test("an error answer is a thrown MlError with its code: caught by the script, or ending the cell with its words", async () => {
    const t = transport((req) => ({ seq: req.seq, error: { code: "Denied", message: "no" } }));
    const caught = await runCell(mod, "try { await ml.sh.run('rm') } catch (e) { return [e instanceof MlError, e.code, e.message] }", { ml: t.ml });
    assert.deepEqual(caught.value, [true, "Denied", "Denied: no"]);
    const thrown = await runCell(mod, "await ml.sh.run('rm')", { ml: transport((req) => ({ seq: req.seq, error: { code: "Absent", message: "no such member" } })).ml });
    assert.deepEqual([thrown.stop, thrown.message], ["threw", "MlError: Absent: no such member"]);
});

test("tags: bytes cross as Uint8Array both ways, data shaped like a tag is wrapped, a secret is an opaque handle", async () => {
    const t = transport((req) => ({ seq: req.seq, value: req.call === "echo" ? req.args[0] : { $secret: "k1" } }));
    const r = await runCell(mod, `
        const bytes = await ml.echo(new Uint8Array([0, 1, 2, 250, 255]));
        const tagged = await ml.echo({ $bytes: "not bytes" });
        const s = await ml.secret();
        return [bytes instanceof Uint8Array, Array.from(bytes), tagged, JSON.stringify(s), Object.keys(s).length, Object.isFrozen(s)]`, { ml: t.ml });
    assert.deepEqual(r.value, [true, [0, 1, 2, 250, 255], { $bytes: "not bytes" }, "{}", 0, true]);
    assert.deepEqual(t.sent[0].args, [{ $bytes: "AAEC+v8=" }]);
    assert.deepEqual(t.sent[1].args, [{ $: { $bytes: "not bytes" } }], "data shaped like a tag is wrapped, never read as one");
    const back = transport((req) => ({ seq: req.seq, value: req.call === "secret" ? { $secret: "k1" } : req.args }));
    await runCell(mod, "const s = await ml.secret(); await ml.use(s)", { ml: back.ml });
    assert.deepEqual(back.sent[1].args, [{ $secret: "k1" }], "a secret goes back as it came");
});

test("a pointer answer is an MlPointer naming its token, and passes back as the token", async () => {
    const t = transport((req) => req.call === "big" ? { seq: req.seq, pointer: { token: "@tool:ab12", label: "rows", size: 9000 } } : { seq: req.seq, value: req.args[0] });
    const r = await runCell(mod, "const p = await ml.big(); const echoed = await ml.dereference(p); return [p instanceof MlPointer, String(p), p.size, echoed]", { ml: t.ml });
    assert.deepEqual(r.value, [true, "@tool:ab12", 9000, "@tool:ab12"]);
});

test("an answer for another seq, or unreadable, is MlError Failed; a transport that fails is MlError Failed", async () => {
    const wrong = await runCell(mod, "try { await ml.x() } catch (e) { return e.code + ' ' + e.message }", { ml: transport(() => ({ seq: 99, value: 1 })).ml });
    assert.equal(wrong.value, "Failed Failed: the answer was for another call");
    const broken = await runCell(mod, "try { await ml.x() } catch (e) { return e.code }", { ml: () => Promise.resolve("{not json") });
    assert.equal(broken.value, "Failed");
    const failing = await runCell(mod, "try { await ml.x() } catch (e) { return e.code + ' ' + e.message }", { ml: () => Promise.reject(new Error("offscreen gone")) });
    assert.equal(failing.value, "Failed Failed: offscreen gone");
});

test("ml.table answering bytes (a stored table, a /files/ file) is refused here as Absent; rows pass", async () => {
    const t = transport((req) => ({ seq: req.seq, value: req.args[0] === "bytes" ? { data: { kind: "arrow", buf: true } } : { rows: [[1]] } }));
    const r = await runCell(mod, "const rows = await ml.table('rows'); try { await ml.table('bytes') } catch (e) { return [rows, e.code] }", { ml: t.ml });
    assert.deepEqual(r.value, [{ rows: [[1]] }, "Absent"]);
});

test("a preview answer prints one line saying so", async () => {
    const r = await runCell(mod, "return await ml.dereference('@tool:a')", { ml: transport((req) => ({ seq: req.seq, value: "abc", truncated: true, size: 1200 })).ml });
    assert.equal(r.value, "abc");
    assert.deepEqual(r.logs, [{ level: "log", text: "[ml.dereference: this is a preview of 1200 chars, not the whole value]" }]);
});

test("calls made together all answer: Promise.all over several members", async () => {
    const t = transport((req) => ({ seq: req.seq, value: req.seq * 10 }), 5);
    const r = await runCell(mod, "return await Promise.all([ml.a(), ml.b(), ml.c()])", { ml: t.ml });
    assert.deepEqual(r.value, [10, 20, 30]);
});

// --- the realm's reach ---

test("the realm holds ml, MlError and MlPointer, never the transport: no global names it, and ml is read-only", async () => {
    const t = transport(value(1));
    const r = await runCell(mod, `
        const names = Object.getOwnPropertyNames(globalThis).filter((n) => /send|wire|host/i.test(n));
        const tries = [];
        for (const f of [() => { ml.x = 1 }, () => { delete ml.config }, () => { Object.defineProperty(ml, "y", { value: 1 }) }, () => { ml.sh.run = 1 }])
            try { f(); tries.push("allowed") } catch (e) { tries.push(e.name) }
        return [names, tries, ml._private === undefined, ml.then === undefined, ml.sh.run.deeper === undefined, typeof ml.config,
            [typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof EventSource]]`, { ml: t.ml });
    assert.deepEqual(r.value, [[], ["TypeError", "TypeError", "TypeError", "TypeError"], true, true, true, "function", ["undefined", "undefined", "undefined", "undefined"]]);
    assert.equal(t.sent.length, 0, "reading members sent nothing");
});

test("awaiting a member without calling it sends nothing: a member is not a thenable", async () => {
    const t = transport(value(1));
    const r = await runCell(mod, "const f = await ml.fetch; const g = await ml.sh.run; return [typeof f, typeof g]", { ml: t.ml });
    assert.deepEqual(r.value, ["function", "function"]);
    assert.deepEqual(t.sent, [], "no wire call, not fetch.then nor sh.run.then");
});

test("a script that replaces JSON, or Object.keys, before calling breaks nothing the facade does", async () => {
    const t = transport(value({ ok: 1, list: [2] }));
    const r = await runCell(mod, `
        const S = JSON.stringify, P = JSON.parse, K = Object.keys;
        JSON.stringify = () => '"forged"'; JSON.parse = () => "forged"; Object.keys = () => [];
        const v = await ml.config({ a: 1 });
        JSON.stringify = S; JSON.parse = P; Object.keys = K;
        return v`, { ml: t.ml });
    assert.deepEqual(r.value, { ok: 1, list: [2] }, "the answer was read by the JSON the facade captured");
    assert.deepEqual(t.sent, [{ seq: 1, call: "config", args: [{ a: 1 }] }], "and the request written by it");
});

test("with no transport the script has no ml", async () => {
    const r = await runCell(mod, "return [typeof ml, typeof MlError]");
    assert.deepEqual(r.value, ["undefined", "undefined"]);
});

// --- the engine's clock and its marks ---

test("time waiting on an ml answer is not the cell's: a wait past the bound runs on, and the marks bracket each wait", async () => {
    let t = 0;
    const marks = [];
    // The minute passes while the call is out (after the engine handed it over), as a person's answer does.
    const slow = (json) => { const req = JSON.parse(json); return new Promise((r) => setTimeout(() => { t += 60_000; r(JSON.stringify({ seq: req.seq, value: 1 })); }, 0)); };
    // Work after each wait, so the engine's interrupt check runs while the clock reads two minutes past the start.
    const spin = "for (let i = 0; i < 1e5; i++);";
    const r = await runCell(mod, `${spin} await ml.a(); ${spin} await ml.b(); ${spin} return 'done'`, { ml: slow, now: () => t, cellMs: 1000, onEngine: (s) => marks.push(s) });
    assert.equal(r.value, "done", "two minutes of waiting never stopped a cell with 1 s of running time");
    assert.deepEqual(marks, ["wait", "run", "wait", "run"]);
});

test("running time still sums across waits: a script that loops between calls is stopped by the time bound", async () => {
    let t = 0;
    const r = await runCell(mod, "for (;;) { for (let i = 0; i < 1e4; i++); await ml.tick() }", {
        ml: (json) => Promise.resolve(JSON.stringify({ seq: JSON.parse(json).seq, value: 0 })),
        now: () => (t += 1), cellMs: 5_000,
    });
    assert.deepEqual([r.stop, r.message], ["time", L.JS_BOUND_TEXT.time]);
});

test("an answer arriving after the cell ended reaches nothing, and the engine runs the next cell", async () => {
    let late;
    const ml = (json) => new Promise((r) => { late = () => r(JSON.stringify({ seq: JSON.parse(json).seq, value: 1 })); });
    const r = await runCell(mod, "ml.never(); return 'gone'", { ml });
    assert.deepEqual([r.value, r.broken], ["gone", false]);
    late();
    await new Promise((r) => setTimeout(r, 0));
    const next = await runCell(mod, "return 2");
    assert.equal(next.value, 2);
});

test("a hundred calls in one cell leave no handle behind: the cell ends clean and the engine is not broken", async () => {
    const r = await runCell(mod, "let s = 0; for (let i = 0; i < 100; i++) s += await ml.n(i); return s", { ml: transport((req) => ({ seq: req.seq, value: req.args[0] })).ml });
    assert.deepEqual([r.value, r.broken], [4950, false]);
});

test("the realm cannot post a mark: no worker scope reaches it, and a cell that makes no ml call is marked nothing", async () => {
    const marks = [];
    const r = await runCell(mod, `
        const names = ["postMessage", "self", "onEngine", "close", "importScripts", "Worker", "MessageChannel", "BroadcastChannel"];
        return names.filter((n) => typeof globalThis[n] !== "undefined")`, { ml: transport(value(1)).ml, onEngine: (s) => marks.push(s) });
    assert.deepEqual(r.value, [], "nothing of the worker's scope is in the realm");
    assert.deepEqual(marks, [], "the marks are the host's alone: a cell with no wait has none");
});

// --- ml.vars.set: what a value may be ---

test("ml.vars.set sends plain data, bytes and a pointer's token, and data shaped like a tag wrapped", async () => {
    const t = transport((req) => req.call === "big" ? { seq: req.seq, pointer: { token: "@tool:ab12", label: "rows", size: 9 } } : { seq: req.seq, value: null });
    const r = await runCell(mod, `const p = await ml.big(), shared = [1];
        await ml.vars.set("a", { rows: [shared, shared, null, "x", -1.5], p });
        await ml.vars.set("b", new Uint8Array([1, 2]));
        await ml.vars.set("c", { $bytes: "text" });
        await ml.vars.set("d", JSON.parse('{"__proto__": 1}'))`, { ml: t.ml });
    assert.equal(r.message, undefined);
    assert.deepEqual(t.sent.slice(1).map((s) => s.args), [["a", { rows: [[1], [1], null, "x", -1.5], p: "@tool:ab12" }], ["b", { $bytes: "AQI=" }], ["c", { $: { $bytes: "text" } }], ["d", JSON.parse('{"__proto__": 1}')]]);
});

test("ml.vars.set refuses by name and place what JSON would change without a word, runs no getter, and sends nothing", async () => {
    const t = transport(value(null));
    const said = async (v, before = "") => { const r = await runCell(mod, `${before}; try { await ml.vars.set("a", ${v}) } catch (e) { return e.name + ": " + e.message } return "sent"`, { ml: t.ml }); return r.value ?? r.message; };
    for (const [v, what] of [["undefined", "is undefined"], ["NaN", "is NaN"], ["[1, Infinity]", "Infinity at [1]"], ["{ a: { b: () => 1 } }", "a function at .a.b"], ["new Date(0)", "is a class instance"], ["new Map()", "is a class instance"],
        ["[1, , 2]", "a hole at [1]"], ["{ get a() { globalThis.ran = 1; return 1 } }", "a getter at .a"], ["10n", "is a bigint"]])
        assert.match(await said(v), new RegExp(`^TypeError: .*${what.replace(/[.[\]()]/g, "\\$&")}.*Nothing was set\\.$`), v);
    assert.match(await said("x", "const x = {}; x.x = x"), /a cycle at \.x/);
    assert.match(await said("x", "let x = []; for (let i = 0; i < 66; i++) x = [x]"), /more than 64 levels/);
    assert.match(await said("x", "let x = []; for (let i = 0; i < 200; i++) x = [x]"), /levels|call stack/, "far deeper may end at the engine's stack first");
    assert.match(await said("x", "let x = ['x'.repeat(1e4)]; for (let i = 0; i < 40; i++) x = [x, x]"), /RangeError.*past the/, "shared parts are counted as they are copied");
    assert.deepEqual(t.sent, []);
});
