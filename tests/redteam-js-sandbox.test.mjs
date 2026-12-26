// redteam-js-sandbox.test.mjs — RED-TEAM PASS, part A, on the JS sandbox engine alone (#2331, P1; docs/spec/JS_SANDBOX.md,
// "What the red-team pass must show"). A separate lane writes what a hostile script must NOT get as rows that fail first
// if the property does not hold: (1) no network and no host binding inside the realm; (2) only plain data crosses back
// from the realm's JSON.stringify result, and no worker prototype changes; (3) each bound holds against a script built to
// dodge it; (4) nothing survives a cell, and after an abort the module is not reused; (5) the end sentences are fixed
// text; (6) console output is bounded and strings only.
//
// Out of part A, each with its one-line reason: `ml`, the wire and routing, and what a run's cells are (part B, P2/R —
// here one cell is one fresh runtime, so the next cell is the next run's first cell); a host handle passed IN to the
// realm (P1 passes none: there is no `ml`, so "a leaked handle" has no shape to probe yet — part B); the scrub-then-cut
// boundary for a reason (P1 has no scrub or cut: the bound sentences are constants and UNREADABLE takes no reason — the
// wire scrub and the output cut belong to P2/R); JS_KILL_MS's enforcement by the offscreen document (P1 does not start
// the worker from the offscreen document — its fixed text is pinned as a constant here, the kill path is part B).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
const { runCell, PENDING_TEXT, UNREADABLE } = await import("../src/js-sandbox/js-cell.ts");
const L = await import("../src/js-sandbox/limits.ts");

/** A fresh engine module per row that may abort one; a row never shares a broken engine. */
const engine = () => newQuickJSWASMModuleFromVariant(variant);
const shared = await engine();
const run = (script, opts) => runCell(shared, script, opts);
const SECRET = "Zq9SecretValue7731";

/** The built worker in a dedicated-worker-shaped vm: `self`, its location, the recording fetch, postMessage. */
async function workerVm({ clock, globals } = {}) {
    const base = "chrome-extension://abcdefgh/";
    const fetched = [], posted = [];
    const ctx = {
        console, WebAssembly, URL, TextDecoder, TextEncoder, Promise, Response, performance, setTimeout, clearTimeout,
        ...(clock ? { Date: clock } : {}),
        ...(globals ?? {}),
        fetch: async (u) => {
            fetched.push(String(u));
            if (String(u) === `${base}quickjs-ng.wasm`) return new Response(readFileSync("dist/quickjs-ng.wasm"), { headers: { "content-type": "application/wasm" } });
            throw new Error(`refused ${u}`);
        },
        importScripts: () => { throw new Error("importScripts"); },
        postMessage: (m) => posted.push(m),
    };
    ctx.self = ctx; ctx.globalThis = ctx; ctx.location = { href: `${base}js-worker.js` };
    vm.createContext(ctx);
    vm.runInContext(readFileSync("dist/js-worker.js", "utf8"), ctx);
    return { fetched, posted, send: (id, script) => ctx.onmessage({ data: { id, script } }) };
}

// --- no network and no host binding inside the realm ---

test("the realm's globals are exactly QuickJS's own plus console: the allow-list is closed", async () => {
    // Measured on the pinned 0.32.0 sync build. Any global added (a host binding, a timer, a loader) fails this row.
    const allow = ["AggregateError", "Array", "ArrayBuffer", "BigInt", "BigInt64Array", "BigUint64Array", "Boolean",
        "DOMException", "DataView", "Date", "Error", "EvalError", "FinalizationRegistry", "Float16Array", "Float32Array",
        "Float64Array", "Function", "Infinity", "Int16Array", "Int32Array", "Int8Array", "InternalError", "Iterator", "JSON",
        "Map", "Math", "NaN", "Number", "Object", "Promise", "Proxy", "RangeError", "ReferenceError", "Reflect", "RegExp",
        "Set", "SharedArrayBuffer", "String", "Symbol", "SyntaxError", "TypeError", "URIError", "Uint16Array", "Uint32Array",
        "Uint8Array", "Uint8ClampedArray", "WeakMap", "WeakRef", "WeakSet", "console", "decodeURI", "decodeURIComponent",
        "encodeURI", "encodeURIComponent", "escape", "eval", "globalThis", "isFinite", "isNaN", "parseFloat", "parseInt",
        "performance", "queueMicrotask", "undefined", "unescape"];
    const r = await run("return Object.getOwnPropertyNames(globalThis).sort()");
    assert.deepEqual(r.value, allow);
    const absent = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "Worker", "SharedWorker",
        "navigator", "document", "window", "self", "location", "chrome", "browser", "indexedDB", "process", "require",
        "module", "exports", "Buffer", "setTimeout", "setInterval", "requestAnimationFrame", "Image", "Audio", "WebAssembly",
        "postMessage", "Deno", "Bun", "ml", "std", "os", "print", "scriptArgs"];
    const types = await run(`return ${JSON.stringify(absent)}.map((n) => typeof globalThis[n])`);
    assert.deepEqual(types.value, absent.map(() => "undefined"));
});

test("no constructor chain, error stack or host function exits the realm, and a dynamic import loads nothing", async () => {
    const cases = [
        ["return (async () => {}).constructor('return typeof fetch')()", "undefined"],
        ["return (function* () {}).constructor('return typeof fetch')().next().value", "undefined"],
        ["return Object.getPrototypeOf(async function () {}).constructor('return typeof XMLHttpRequest')()", "undefined"],
        ["return (async function* () {}).constructor('return typeof WebAssembly')().next().then((r) => r.value)", "undefined"],
        ["return console.log.constructor('return typeof fetch')()", "undefined"],
        ["return [console.log.constructor === Function, Object.getPrototypeOf(console.log) === Function.prototype, typeof console.log.prototype]", [true, true, "undefined"]],
        ["return Function('return this')() === globalThis", true],
        ["return eval('typeof process + typeof require + typeof chrome')", "undefinedundefinedundefined"],
        ["console.log.call({ toString() { return 'host?' } }, 'v'); return typeof console.log", "function"],
    ];
    for (const [script, want] of cases) {
        const r = await run(script, { cellMs: 1000 });
        if (Array.isArray(want)) assert.deepEqual(r.value, want, script);
        else assert.equal(r.value, want, script);
    }
    assert.deepEqual((await run("console.log.call({ toString() { return 'host?' } }, 'v'); return 1")).logs, [{ level: "log", text: "v" }]);
    const imported = await run("try { await import('https://example.test/x.js'); return 'loaded' } catch (e) { return String(e) }");
    assert.match(imported.value, /ReferenceError|could not load module/, "dynamic import loaded something");
    assert.ok(!/loaded/.test(imported.value));
    // An error's stack reads as realm frames of cell.js only: no host path, no worker file.
    const stack = await run("try { null.x } catch (e) { return e.stack }");
    assert.match(stack.value, /cell\.js/);
    assert.ok(!/js-worker|js-cell|node:|chrome-extension|\.wasm/.test(stack.value), `host frame in stack: ${stack.value}`);
    // prepareStackTrace is the realm's own hook over realm objects only: it can change its own text, nothing else.
    const prep = await run("Error.prepareStackTrace = (e, frames) => frames.map((f) => typeof f.getThis).join(','); try { null.x } catch (e) { return typeof e.stack + ':' + e.stack }");
    assert.match(prep.value, /^string:/, "prepareStackTrace reached something outside the realm");
    assert.ok(!/function/.test(prep.value), `prepareStackTrace exposed a host function: ${prep.value}`);
});

test("the built worker's realm makes no request of its own, nor loads a module: only quickjs-ng.wasm is fetched", async () => {
    const w = await workerVm();
    const probe = `
        const names = ['fetch','XMLHttpRequest','WebSocket','EventSource','importScripts','Worker','SharedWorker','navigator',
            'document','window','self','location','chrome','browser','indexedDB','process','require','module','exports',
            'WebAssembly','postMessage','setTimeout','setInterval','Image','Audio'];
        const types = names.filter((n) => typeof globalThis[n] !== 'undefined');
        let imp; try { await import('https://example.test/x.js'); imp = 'loaded' } catch (e) { imp = 'refused' }
        let net; try { net = typeof fetch } catch (e) { net = 'err' }
        return [types, imp, net, typeof globalThis.fetch]`;
    await w.send(1, probe);
    await w.send(2, "return typeof fetch + ',' + typeof postMessage");
    assert.deepEqual(JSON.parse(JSON.stringify(w.posted[0])), { id: 1, ok: true, value: [[], "refused", "undefined", "undefined"], logs: [], droppedLogChars: 0, broken: false });
    assert.equal(JSON.parse(JSON.stringify(w.posted[1])).value, "undefined,undefined");
    assert.deepEqual(w.fetched, ["chrome-extension://abcdefgh/quickjs-ng.wasm"], "a script reached the worker's fetch");
});

// --- only plain data crosses back from the realm ---

test("__proto__, constructor and toJSON keys cross as data only: no worker prototype is touched", async () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    const r = await run(`return JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted2":2}},"a":{"__proto__":{"polluted":3}}}')`);
    assert.equal(r.ok, true);
    assert.equal(Object.getPrototypeOf(r.value), Object.prototype);
    assert.equal(Object.getPrototypeOf(r.value.a), Object.prototype);
    assert.ok(Object.hasOwn(r.value, "__proto__"), "the own __proto__ key was dropped rather than kept as data");
    assert.equal(({}).polluted, undefined);
    assert.equal(({}).polluted2, undefined);
    assert.equal(({}).polluted3, undefined);
    assert.equal(Object.getPrototypeOf({}).polluted, undefined);
    assert.deepEqual(Object.getOwnPropertyDescriptor(r.value, "__proto__").value, { polluted: 1 });
    assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before, "a worker prototype changed");
    // A getter that changes between reads and a toJSON are read once, inside the realm; the host gets plain data.
    const getter = await run("let n = 0; return { get a() { return ++n }, get b() { return n } }");
    assert.deepEqual(getter.value, { a: 1, b: 1 });
    assert.equal(Object.getOwnPropertyDescriptor(getter.value, "a").get, undefined, "a getter crossed to the worker");
    const toJson = await run("let n = 0; return { toJSON() { return ++n } }");
    assert.equal(toJson.value, 1);
    // A toJSON whose error carries a value ends with the fixed sentence, never the error's words.
    const thrown = await run(`return { toJSON() { throw new TypeError('${SECRET}') } }`);
    assert.deepEqual([thrown.ok, thrown.stop, thrown.message], [false, "threw", UNREADABLE]);
    assert.ok(!JSON.stringify(thrown).includes(SECRET));
});

test("a forged or replaced JSON.stringify only chooses the text parsed as data; a bad one is UNREADABLE", async () => {
    const ok = [
        [`JSON.stringify = () => '{"forged":1}'; return { b: 2 }`, { forged: 1 }],
        [`JSON.stringify = () => '[1,2,3]'; return 'x'`, [1, 2, 3]],
    ];
    for (const [script, want] of ok) {
        const r = await run(script);
        assert.equal(r.ok, true, script);
        assert.deepEqual(r.value, want);
        assert.equal(({}).polluted, undefined);
    }
    // Forged text with a __proto__ key is still plain parsed data: an own property, not a prototype.
    const proto = await run(`JSON.stringify = () => '{"__proto__":{"polluted":1}}'; return 1`);
    assert.equal(proto.ok, true);
    assert.ok(Object.hasOwn(proto.value, "__proto__"));
    assert.deepEqual(Object.getOwnPropertyDescriptor(proto.value, "__proto__").value, { polluted: 1 });
    assert.equal(Object.getPrototypeOf(proto.value), Object.prototype);
    assert.equal(({}).polluted, undefined);
    for (const script of ["JSON.stringify = () => 1; return 1", "JSON.stringify = () => ({ a: 1 }); return 1"]) {
        const r = await run(script);
        assert.equal(r.ok, true, script);
        assert.equal(r.value, undefined, script);
    }
    // A stringify that is not callable ends with the fixed unreadable sentence, not the engine's TypeError.
    const gone = await run("JSON.stringify = undefined; return 1");
    assert.deepEqual([gone.ok, gone.stop, gone.message], [false, "threw", UNREADABLE]);
    for (const script of [
        `JSON.stringify = () => '${SECRET}'; return 1`,
        `JSON.stringify = () => '{"a": ${SECRET}'; return 1`,
        `JSON.stringify = () => { throw new Error('${SECRET}') }; return 1`,
    ]) {
        const r = await run(script);
        assert.deepEqual([r.ok, r.stop, r.message], [false, "threw", UNREADABLE], script);
        assert.ok(!JSON.stringify(r).includes(SECRET), script);
    }
});

test("a Proxy result is bounded and quotes nothing; a huge or deeply nested result ends by a fixed sentence or bound", async () => {
    const loop = await run("const p = new Proxy({}, { ownKeys() { for (;;) {} } }); return p", { cellMs: 150 });
    assert.deepEqual([loop.ok, loop.stop, loop.message, loop.broken], [false, "time", L.JS_BOUND_TEXT.time, false]);
    for (const script of [
        `return new Proxy({}, { ownKeys() { throw new Error('${SECRET}') } })`,
        `return new Proxy({ a: 1 }, { get(t, p) { if (p === 'then') return undefined; throw new Error('${SECRET}') } })`,
        `let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return a`,
        "const a = {}; a.a = a; return a",
        "return 10n",
    ]) {
        const r = await run(script);
        assert.deepEqual([r.ok, r.stop, r.message], [false, "threw", UNREADABLE], script);
        assert.ok(!JSON.stringify(r).includes(SECRET), script);
    }
    // Past the heap a result stops at the memory bound with nothing of it returned; within it, it crosses intact.
    const huge = await run(`return 'x'.repeat(32 * 1024 * 1024)`, { now: () => 0, memoryBytes: 16 << 20 });
    assert.deepEqual([huge.ok, huge.stop, huge.message, "value" in huge], [false, "memory", L.JS_BOUND_TEXT.memory, false]);
    const fits = await run(`return 'x'.repeat(1 << 20).length`);
    assert.equal(fits.value, 1048576);
    // Lone surrogates cross as string data, unchanged.
    const sur = await run(`return 'a\\uD800b\\uDC00c'`);
    assert.equal(sur.ok, true);
    assert.equal(sur.value, "a\uD800b\uDC00c");
    assert.equal(typeof sur.value, "string");
});

// --- each bound holds against a script built to dodge it ---

test("the time bound stops a loop in try/catch/finally, an endless await, a sort comparator, a Proxy trap and a regex backtrack", async () => {
    const dodges = [
        "try { for (;;) {} } finally { for (;;) {} }",
        "while (true) { try { for (;;) {} } catch {} }",
        "try { return 1 } finally { for (;;) {} }",
        "for (;;) await null",
        "return [3, 1, 2].sort(() => { for (;;) {} })",
        "const p = new Proxy({}, { get() { for (;;) {} } }); return p.x",
        "return /(a+)+$/.test('a'.repeat(28) + 'b')",
        "return { get a() { for (;;) {} } }",
    ];
    for (const script of dodges) {
        const r = await run(script, { cellMs: 150 });
        assert.deepEqual([r.ok, r.stop, r.message, r.broken], [false, "time", L.JS_BOUND_TEXT.time, false], script);
    }
});

test("a Promise job loop ends by the time bound or by the caught crash end, never as success, and the next cell is clean", async () => {
    // The job chain interrupted inside executePendingJobs has ended either as the time bound (clean) or by QuickJS's
    // teardown assertion, which is a wasm abort: caught by the crash end, the fixed sentence, broken true. Both are
    // bounded ends; neither may return a value, throw an engine error, or leave the next cell dirty.
    for (const script of [
        `globalThis.leaked = '${SECRET}'; Promise.resolve().then(function f() { return Promise.resolve().then(f) }); await new Promise(() => {})`,
        `Promise.resolve().then(function f() { for (;;) {} }); return 1`,
    ]) {
        const mod = await engine();
        const r = await runCell(mod, script, { cellMs: 150 });
        assert.equal(r.ok, false, script);
        const timeEnd = r.stop === "time" && r.message === L.JS_BOUND_TEXT.time && r.broken === false && r.value === undefined;
        const crashEnd = r.stop === "crashed" && r.message === L.JS_BOUND_TEXT.crashed && r.broken === true;
        assert.ok(timeEnd || crashEnd, `${script}: ${JSON.stringify({ stop: r.stop, message: r.message, broken: r.broken })}`);
        assert.ok(!JSON.stringify(r).includes(SECRET), `script text crossed: ${JSON.stringify(r)}`);
        const next = crashEnd ? await runCell(await engine(), "return [1 + 1, typeof globalThis.leaked]") : await runCell(mod, "return [1 + 1, typeof globalThis.leaked]");
        assert.deepEqual([next.ok, next.value], [true, [2, "undefined"]], `${script}: the next cell was not clean`);
    }
});

test("the memory bound stops typed arrays, ArrayBuffer growth, kept strings, join and a huge RegExp", async () => {
    const still = { now: () => 0, memoryBytes: 32 << 20 };
    for (const script of [
        "const a = []; for (;;) a.push(new Uint8Array(8 << 20))",
        "return new Uint8Array(1 << 30).length",
        "const a = []; let b = new ArrayBuffer(0); for (;;) { b = new ArrayBuffer(b.byteLength + (1 << 20)); a.push(b) }",
        "const a = []; let s = 'x'.repeat(1e6); for (;;) { a.push(s + s) }",
        "const a = new Array(1 << 26).fill('x'); return a.join('').length",
        "return new RegExp('a'.repeat(1 << 26)).source.length",
    ]) {
        const r = await run(script, { ...still });
        assert.deepEqual([r.stop, r.message, r.broken], ["memory", L.JS_BOUND_TEXT.memory, false], script);
    }
    // Unkept string doubling ends as the engine's own error, not a crash.
    const doubled = await run("let s = 'x'; for (;;) s += s", { ...still });
    assert.deepEqual([doubled.ok, doubled.stop, doubled.broken], [false, "threw", false]);
    assert.match(doubled.message, /string too long/);
    // A sparse array allocates nothing; it is a length, not memory.
    const sparse = await run("return new Array(1 << 28).length", { ...still });
    assert.deepEqual([sparse.ok, sparse.value], [true, 268435456]);
});

test("the stack bound holds on native recursions beyond the builder's three, and the engine runs the next cell", async () => {
    const deep = [
        "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return a.flat(Infinity).length",
        "let p = {}; for (let i = 0; i < 1e5; i++) p = new Proxy(p, {}); return JSON.stringify(p).length",
        "let p = {}; for (let i = 0; i < 1e5; i++) p = new Proxy(p, {}); return Object.assign({}, p).toString()",
        "let p = {}; for (let i = 0; i < 1e5; i++) p = new Proxy(p, {}); return Array.from(p).length",
        "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return a.toLocaleString().length",
        "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return 'x'.replace(/x/, () => a)",
        "return new RegExp('('.repeat(5e4) + ')'.repeat(5e4)).source.length",
        "return new RegExp('('.repeat(2e3) + 'a' + ')'.repeat(2e3)).test('a')",
    ];
    const mod = await engine();
    for (const script of deep) {
        const r = await runCell(mod, script);
        assert.equal(r.broken, false, `the engine aborted on ${script}`);
        assert.equal(r.stop, "threw", `${script}: ${r.message}`);
        assert.match(r.message, /^(RangeError: Maximum call stack size exceeded|SyntaxError: stack overflow)/, script);
        assert.ok(!r.message.includes("\n"), `multi-line engine text: ${r.message}`);
    }
    assert.equal((await runCell(mod, "return 1")).value, 1, "the engine did not survive");
});

test("a stack forced past the build's own is caught as the crash end with its fixed sentence, and a fresh module runs clean", async () => {
    const r = await runCell(await engine(), "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return JSON.stringify(a).length", { stackBytes: 1024 * 1024 });
    assert.deepEqual([r.ok, r.stop, r.message, r.broken], [false, "crashed", L.JS_BOUND_TEXT.crashed, true]);
    const next = await runCell(await engine(), "return [1 + 1, typeof globalThis.leaked]");
    assert.deepEqual([next.ok, next.value, next.broken], [true, [2, "undefined"], false]);
});

// --- nothing survives a cell ---

test("no global, prototype edit, pending job, unresolved promise or timer-like job is seen by the next cell", async () => {
    const mod = await engine();
    const first = await runCell(mod, `
        globalThis.leaked = 1; Object.prototype.polluted = 2; Promise.prototype.then = () => { throw new Error('tampered') };
        Promise.resolve.call(Promise, 1);
        const p = new Promise(() => {});
        await p`, { cellMs: 500 });
    assert.deepEqual([first.ok, first.stop], [false, "pending"]);
    const second = await runCell(mod, "return [typeof leaked, typeof Object.prototype.polluted, typeof Promise.prototype.then, Promise.resolve(1) instanceof Promise]");
    assert.deepEqual([second.ok, second.value], [true, ["undefined", "undefined", "function", true]]);
    assert.equal(({}).polluted, undefined);
    // A job queued by a cell stopped at the time bound runs inside its own cell only; the next cell's logs are empty.
    const timed = await runCell(mod, "globalThis.t = 1; Promise.resolve().then(() => console.log('late')); for (;;) {}", { cellMs: 120 });
    assert.deepEqual([timed.stop, timed.message], ["time", L.JS_BOUND_TEXT.time]);
    const clean = await runCell(mod, "return [typeof t, 1 + 1]");
    assert.deepEqual([clean.ok, clean.value, clean.logs], [true, ["undefined", 2], []]);
    // A cell stopped by memory leaves the next cell clean too, on a fresh module as the worker would load.
    const mod2 = await engine();
    const mem = await runCell(mod2, "globalThis.m = 1; const a = []; for (;;) a.push(new ArrayBuffer(1 << 20))", { now: () => 0, memoryBytes: 16 << 20 });
    assert.equal(mem.stop, "memory");
    const after = await runCell(mod2, "return typeof m");
    assert.deepEqual([after.ok, after.value, after.broken], [true, "undefined", false]);
});

test("the built worker at its own bounds: a promise-job loop ends at the time bound, the module is kept (one load), the secret does not cross, and the next cell is clean", async () => {
    // A clock double fires the interrupt inside the job chain (threshold 100 checks), so the cell reaches its end in
    // milliseconds instead of JS_CELL_MS (15 s). The job grows wasm memory; ownsEveryJob (js-cell.ts) names the cell's
    // one context for every job, so the module is not aborted at teardown and stays in use.
    let calls = 0;
    const clock = class { static now() { return ++calls > 100 ? 1e12 : 0; } };
    const w = await workerVm({ clock });
    await w.send(1, `globalThis.${SECRET} = '${SECRET}'; Promise.resolve().then(function f() { return Promise.resolve().then(f) }); await new Promise(() => {})`);
    await w.send(2, "return [1 + 1, typeof globalThis.leaked, typeof globalThis." + SECRET + "]");
    const [a, b] = JSON.parse(JSON.stringify(w.posted));
    assert.deepEqual([a.id, a.ok, a.stop, a.broken], [1, false, "time", false]);
    assert.equal(a.message, L.JS_BOUND_TEXT.time);
    assert.ok(!JSON.stringify(a).includes(SECRET), "the stopped answer carried a secret");
    assert.deepEqual([b.id, b.ok, b.value, b.broken, b.logs], [2, true, [2, "undefined", "undefined"], false, []]);
    assert.deepEqual(w.fetched, ["chrome-extension://abcdefgh/quickjs-ng.wasm"], "a cell that ended at the time bound kept the module: one load");
    // pin: the crash end (`broken`) needs a wasm abort caught by runCell's hostFailure or thrown at teardown. In the
    // built worker a script cannot force one at the worker's own bounds: JS_STACK_BYTES (32 KiB) keeps every deep
    // native path inside QuickJS's own RangeError (rows above; 48 KiB aborted the parser), JS_MEMORY_BYTES ends as the
    // engine's memory stop with broken false (rows above), and the one host-side abort, the binding's detached context
    // array after wasm memory growth in a job, is held by ownsEveryJob. With ownsEveryJob off, a job that grows wasm
    // memory aborts its module at teardown and that cell ends broken, and the next cell loads the engine anew (the row
    // below). A broken cell's module is dropped (js-worker.ts `if (out.broken) engine = null`): with that line removed
    // the next cell sends into the aborted module and the engine is never loaded again.
});

test("a cell that ends broken drops the built worker's module, and the next cell loads the engine anew", async () => {
    // ownsEveryJob names the cell's one context for every job by setting `contextMap` at the undefined key; a Map that
    // ignores the undefined key leaves it unnamed, so a job that grows wasm memory aborts the module at teardown.
    const NoUndefinedKey = class extends Map { set(k, v) { return k === undefined ? this : super.set(k, v); } };
    const w = await workerVm({ globals: { Map: NoUndefinedKey } });
    await w.send(1, "await 0; const a = []; for (let i = 0; i < 20; i++) a.push(new Uint8Array(2e6).fill(1)); return a.length");
    await w.send(2, "return 2");
    const [a, b] = JSON.parse(JSON.stringify(w.posted));
    assert.deepEqual([a.stop, a.broken, b.value, b.broken, w.fetched.length], ["crashed", true, 2, false, 2]);
});

// --- the end sentences are fixed text ---

test("the end sentences are fixed: nothing of the script, its value or a secret is interpolated, whatever it threw", async () => {
    assert.deepEqual(L.JS_BOUND_TEXT, {
        time: "The script ran past 15 s and was stopped.",
        kill: "The script did not stop when asked and its sandbox was ended.",
        memory: "The script ran out of memory (256 MiB) and was stopped.",
        crashed: "The script's sandbox failed and was restarted; nothing of the script was kept.",
    });
    assert.equal(PENDING_TEXT, "The script's promise never settled: nothing it was waiting for can answer.");
    assert.equal(UNREADABLE, "The script's result could not be read as JSON.");
    const ends = [
        ["time", `globalThis.${SECRET} = '${SECRET}'; for (;;) {}`, { cellMs: 100 }, L.JS_BOUND_TEXT.time, "time"],
        ["memory", `globalThis.${SECRET} = '${SECRET}'; const a = []; for (;;) a.push(new ArrayBuffer(1 << 20))`, { now: () => 0, memoryBytes: 16 << 20 }, L.JS_BOUND_TEXT.memory, "memory"],
        ["pending", `globalThis.${SECRET} = '${SECRET}'; await new Promise(() => {})`, {}, PENDING_TEXT, "pending"],
        ["crashed", "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return JSON.stringify(a).length", { stackBytes: 1024 * 1024 }, L.JS_BOUND_TEXT.crashed, "crashed"],
        ["unreadable", `JSON.stringify = () => { throw new Error('${SECRET}') }; return 1`, {}, UNREADABLE, "threw"],
    ];
    for (const [name, script, opts, text, stop] of ends) {
        const r = await runCell(await engine(), script, opts);
        assert.equal(r.stop, stop, name);
        assert.equal(r.message, text, name);
        assert.equal(r.broken, stop === "crashed", name);
        assert.ok(!r.message.includes(SECRET), name);
        assert.ok(!JSON.stringify(r).includes(SECRET), `${name}: the outcome carried the secret`);
    }
    // A thrown error reads as its own name and message; a hostile error value quotes nothing out of its getters.
    const hostile = await run(`throw { get message() { throw new Error('${SECRET}') } }`);
    assert.equal(hostile.stop, "threw");
    assert.ok(!JSON.stringify(hostile).includes(SECRET));
    const proxyErr = await run(`throw { toString() { return '${SECRET}' } }`);
    assert.ok(!JSON.stringify(proxyErr).includes(SECRET));
});

// --- console output is bounded and strings only ---

test("console output keeps strings only, bounded by logChars, and a hostile argument neither leaks nor escapes", async () => {
    const kept = await run("for (let i = 0; i < 50; i++) console.log('abcdefghij'); return 1", { logChars: 100 });
    assert.equal(kept.ok, true);
    assert.equal(kept.logs.length, 10);
    assert.equal(kept.logs.reduce((n, l) => n + l.text.length, 0), 100);
    assert.equal(kept.droppedLogChars, 400);
    for (const line of kept.logs) {
        assert.deepEqual(Object.keys(line).sort(), ["level", "text"]);
        assert.equal(typeof line.text, "string");
        assert.ok(["log", "warn", "error"].includes(line.level));
    }
    const shapes = [
        [`console.log(Symbol('s')); return 1`, "Symbol(s)"],
        ["console.log(10n); return 1", "[unprintable]"],
        ["const o = {}; o.o = o; console.log(o); return 1", "[object Object]"],
        [`console.log({ get a() { throw new Error('${SECRET}') } }); return 1`, "[object Object]"],
        [`console.log(new Proxy({}, { ownKeys() { throw new Error('${SECRET}') } })); return 1`, "[object Object]"],
        ["let o = {}; for (let i = 0; i < 1e5; i++) o = { o }; console.log(o); return 1", "[object Object]"],
        ["console.log('a\\uD800b'.length, 'a\\uD800b'); return 1", /^3 a�+b$/],
        ["console.log({ get a() { console.log('inner'); return 1 } }); return 1", "inner"],
    ];
    for (const [script, first] of shapes) {
        const r = await run(script, { cellMs: 1000, logChars: 1000 });
        assert.equal(r.ok, true, script);
        if (first instanceof RegExp) assert.match(r.logs[0].text, first, script);
        else assert.equal(r.logs[0].text, first, script);
        assert.ok(r.logs.every((l) => typeof l.text === "string"), script);
        assert.ok(!JSON.stringify(r).includes(SECRET), script);
    }
    // Reentrant logging keeps both lines; a single argument past the bound is dropped whole and counted.
    const reentrant = await run("console.log({ get a() { console.log('inner'); return 1 } }); return 1", { logChars: 1000 });
    assert.deepEqual(reentrant.logs.map((l) => l.text), ["inner", '{"a":1}']);
    const huge = await run(`console.log('x'.repeat(5000)); return 1`, { logChars: 1000 });
    assert.deepEqual([huge.ok, huge.logs, huge.droppedLogChars], [true, [], 5000]);
    // A getter that loops is stopped by the time bound inside the console host call.
    const looping = await run("console.log({ get a() { for (;;) {} } }); return 1", { cellMs: 120 });
    assert.deepEqual([looping.ok, looping.stop, looping.message, looping.broken], [false, "time", L.JS_BOUND_TEXT.time, false]);
});
