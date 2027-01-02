// js-sandbox.test.mjs — the JS sandbox's engine alone (docs/spec/JS_SANDBOX.md, P1): one approved script in a fresh
// QuickJS-ng runtime, its value and console lines, each bound crossed with the words the model reads, nothing outliving
// a cell, the pins and the wasm shipped, and that no run can reach it yet. The red-team pass on the realm is its own
// (a separate lane's commits); these are the builder's rows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
const { runCell, wrapScript, PENDING_TEXT, UNREADABLE, START_FAILED } = await import("../src/js-sandbox/js-cell.ts");
const L = await import("../src/js-sandbox/limits.ts");

/** A fresh engine module: a row that may crash one never shares it. */
const engine = () => newQuickJSWASMModuleFromVariant(variant);
const shared = await engine();
const run = (script, opts) => runCell(shared, script, opts);

// --- a cell's value and its console ---

test("a cell's return is its value as plain data; a top-level await works; no return is undefined", async () => {
    assert.deepEqual(await run("return { a: 1, b: [2, 'x', null, true] }"), { ok: true, value: { a: 1, b: [2, "x", null, true] }, logs: [], droppedLogChars: 0, broken: false });
    assert.equal((await run("const x = await Promise.resolve(41); return x + 1")).value, 42);
    const none = await run("1 + 1");
    assert.equal(none.ok, true);
    assert.equal(none.value, undefined);
    assert.equal(wrapScript("return 1"), "(async () => {\nreturn 1\n})()");
});

test("console.log, warn and error write the cell's lines, each argument as text", async () => {
    const r = await run("console.log('hi', { a: 1 }, 2, undefined); console.warn('w'); console.error(new Error('e').message); return null");
    assert.deepEqual(r.logs, [{ level: "log", text: 'hi {"a":1} 2 undefined' }, { level: "warn", text: "w" }, { level: "error", text: "e" }]);
});

test("console has exactly log, warn and error of its own: a host function set on it is a member the allow-list of globals does not see", async () => {
    assert.deepEqual((await run("return Object.getOwnPropertyNames(console).sort()")).value, ["error", "log", "warn"]);
});

test("a script that throws, or does not parse, ends with its own error as it reads", async () => {
    assert.deepEqual(await run("throw new TypeError('bad')"), { ok: false, stop: "threw", message: "TypeError: bad", logs: [], droppedLogChars: 0, broken: false });
    const syntax = await run("return (");
    assert.equal(syntax.stop, "threw");
    assert.match(syntax.message, /^SyntaxError: /);
    assert.equal((await run("throw 'a string'")).message, "a string");
});

test("a result JSON cannot write ends with one fixed sentence, never an error's own words, which can quote the value", async () => {
    assert.equal(UNREADABLE, "The script's result could not be read as JSON.");
    const VALUE = "Zq9SecretValue7731";
    for (const script of [
        "const a = {}; a.a = a; return a",
        "return 10n",
        // A forged stringify whose text makes the host's parser quote it, with a value in it.
        `JSON.stringify = () => '{"a": ${VALUE}'; return 1`,
        `JSON.stringify = () => '${VALUE}'; return 1`,
        // A stringify that throws its own error carrying the value.
        `JSON.stringify = () => { throw new Error('${VALUE}') }; return 1`,
        `return { toJSON() { throw new TypeError('${VALUE}') } }`,
    ]) {
        const r = await run(script);
        assert.deepEqual([r.ok, r.stop, r.message], [false, "threw", UNREADABLE], script);
        assert.ok(!JSON.stringify(r).includes(VALUE.slice(0, 4)), `${script}: ${JSON.stringify(r)}`);
    }
    // The script may replace the realm's JSON: what it hands back is still only parsed here, as data.
    const proto = await run("JSON.stringify = () => '{\"__proto__\":{\"polluted\":1}}'; return 1");
    assert.equal(({}).polluted, undefined, "a parsed result reached the host's prototypes");
    assert.equal(Object.getPrototypeOf(proto.value), Object.prototype);
});

// --- the bounds, each crossed, with the words the model reads ---

test("the words for each bound are fixed", () => {
    assert.deepEqual(L.JS_BOUND_TEXT, {
        time: "The script ran past 15 s and was stopped.",
        kill: "The script did not stop when asked and its sandbox was ended.",
        memory: "The script ran out of memory (256 MiB) and was stopped.",
        crashed: "The script's sandbox failed and was restarted; nothing of the script was kept.",
    });
    assert.equal(PENDING_TEXT, "The script's promise never settled: nothing it was waiting for can answer.");
    assert.deepEqual([L.JS_CELL_MS, L.JS_KILL_MS, L.JS_MEMORY_BYTES, L.JS_STACK_BYTES], [15000, 1000, 256 * 1024 * 1024, 32 * 1024]);
});

test("the time bound stops a tight loop and an endless chain of awaits, by the clock it is given", async () => {
    for (const script of ["for (;;) {}", "for (;;) await null", "while (true) { try { for (;;) {} } catch {} }"]) {
        const r = await run(script, { cellMs: 150 });
        assert.deepEqual([r.ok, r.stop, r.message, r.broken], [false, "time", L.JS_BOUND_TEXT.time, false], script);
    }
    // The bound reads the injected clock, not the wall's: a clock already past the deadline stops the first check.
    let t = 0;
    const r = await run("let i = 0; for (;;) i++", { now: () => (t += 1000), cellMs: 5000 });
    assert.equal(r.stop, "time");
});

test("the memory bound stops an allocation loop and the cell says so", async () => {
    // The clock is held still, so the time bound can never end the cell first on a slow machine (CI ran the string loop
    // past 15 s once): what stops it is the memory bound alone. Buffers fill 32 MiB in milliseconds; the string loop is slow.
    const still = { now: () => 0, memoryBytes: 32 << 20 };
    for (const script of ["const a = []; for (;;) a.push(new ArrayBuffer(1 << 20))", "const a = []; for (;;) a.push('x'.repeat(1e5))"]) {
        const r = await run(script, still);
        assert.deepEqual([r.stop, r.message, r.broken], ["memory", L.JS_BOUND_TEXT.memory, false], script);
    }
});

test("a script that needs more memory after an await gets it, cell after cell in one engine, and past the bound it is still stopped for memory", async () => {
    const mod = await engine(), grow = "await 0; const a = []; for (let i = 0; i < 20; i++) a.push(new Uint8Array(2e6).fill(1)); return a.length";
    for (let i = 0; i < 2; i++) {
        const r = await runCell(mod, grow);
        assert.deepEqual([r.value, r.message, r.broken], [20, undefined, false]);
    }
    const over = await runCell(mod, "await 0; const a = []; for (;;) a.push(new Uint8Array(1e7).fill(1));");
    assert.deepEqual([over.stop, over.message, over.broken], ["memory", L.JS_BOUND_TEXT.memory, false]);
});

test("the stack bound: every deep native path ends in QuickJS's own RangeError and the engine survives it", async () => {
    // The measurement behind JS_STACK_BYTES: these are the paths that recurse in C, where an engine stack set past the wasm
    // build's own overruns it before QuickJS's check fires. At the bound none of them may crash the module.
    const deep = [
        "function f() { return f() + 1 } return f()",
        "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return JSON.stringify(a).length",
        "return JSON.parse('['.repeat(1e5) + ']'.repeat(1e5)).length",
        "let p = {}; for (let i = 0; i < 1e5; i++) p = new Proxy(p, {}); return p.x",
        "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return String(a).length",
        "function f(n) { return [2, 1].sort(() => (n > 0 ? (f(n - 1), 1) : 1)) } return f(1e5)",
        "let s = '1'; for (let i = 0; i < 1e4; i++) s = '(' + s + ')'; return eval(s)",
        `return ${"[".repeat(1e4)}${"]".repeat(1e4)}`,
    ];
    const mod = await engine();
    for (const script of deep) {
        const r = await runCell(mod, script);
        assert.equal(r.broken, false, `the engine crashed: ${script}`);
        assert.equal(r.stop, "threw", `${script}: ${r.message}`);
        assert.match(r.message, /^RangeError: Maximum call stack size exceeded/, script);
    }
    // What the model reads at the bound is QuickJS's own text: one line, and it names the stack.
    const words = (await runCell(mod, deep[0])).message;
    assert.equal(words, "RangeError: Maximum call stack size exceeded");
    assert.ok(!words.includes("\n") && /stack/.test(words), words);
    // A deep RESULT (one the script returns) is a value JSON cannot write, said so.
    const ret = await runCell(mod, "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return a");
    assert.equal(ret.message, UNREADABLE);
    assert.equal((await runCell(mod, "return 1")).value, 1, "the module still runs a cell");
});

test("an engine that aborts is reported as a crash, not as memory, and marked broken", async () => {
    // Forced by a stack set far past the build's own: the case JS_STACK_BYTES exists to prevent.
    const r = await runCell(await engine(), "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; return JSON.stringify(a).length", { stackBytes: 1024 * 1024 });
    assert.deepEqual([r.ok, r.stop, r.message, r.broken], [false, "crashed", L.JS_BOUND_TEXT.crashed, true]);
});

test("a promise nothing can settle ends the cell at once with its own words", async () => {
    const r = await run("await new Promise(() => {})");
    assert.deepEqual([r.stop, r.message], ["pending", PENDING_TEXT]);
});

test("console text past its bound is counted and dropped, not kept", async () => {
    const r = await run("for (let i = 0; i < 100; i++) console.log('x'.repeat(100)); return 1", { logChars: 1000 });
    assert.equal(r.logs.length, 10);
    assert.equal(r.droppedLogChars, 9000);
    assert.equal(r.value, 1);
});

// --- nothing outlives a cell ---

test("a second cell sees nothing the first left: not a global, not one set by breaking out of the wrap, not a late job", async () => {
    await run("globalThis.leaked = 1; Object.prototype.polluted = 2; Array.prototype.push = null; return 1");
    await run("})(); globalThis.escaped = 3; (async () => {");
    const late = await run("Promise.resolve().then(() => Promise.resolve()).then(() => console.log('late')); return 1");
    assert.deepEqual(late.logs, [{ level: "log", text: "late" }], "a job queued before the result runs inside its own cell");
    const r = await run("const a = []; a.push(1); return [typeof leaked, typeof escaped, ({}).polluted ?? null, a.length]");
    assert.deepEqual(r.value, ["undefined", "undefined", null, 1]);
    assert.deepEqual(r.logs, []);
});

// --- what a cell leaves running: its runtime is kept while an `ml` call is open ---

/** A cell whose `ml` calls are answered by hand: `answer(i, fields)` answers the i-th call made, in any order. */
function wired(script, opts = {}) {
    const calls = [], late = [], marks = [], control = {};
    let ended;
    const end = new Promise((r) => { ended = r; });
    const ml = (json) => new Promise((res) => { const q = JSON.parse(json); calls.push({ ...q, answer: (f) => res(JSON.stringify({ seq: q.seq, ...f })) }); });
    const ends = [];
    const out = run(script, { ml, keep: () => true, onLeftEnd: (e) => { ends.push(e); ended(e); }, onLateLine: (l) => late.push(l), onEngine: (s) => marks.push(s), control, ...opts });
    return { out, end, ends, calls, late, marks, control, answer: (i, f) => calls[i].answer(f) };
}
const turns = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test("a script that settles with an ml call open answers at once with its value, and what it left runs to its end, its lines told as written", async () => {
    const c = wired("ml.sh.run('a').then(async (v) => { console.log('got', v); console.log('then', await ml.sh.run('b')) }); console.log('first'); return 7");
    assert.deepEqual(await c.out, { ok: true, value: 7, logs: [{ level: "log", text: "first" }], droppedLogChars: 0, broken: false });
    assert.deepEqual([c.ends, c.late], [[], []], "nothing ended, nothing written yet");
    c.answer(0, { value: "A" });
    await turns();
    assert.deepEqual(c.late, [{ level: "log", text: "got A" }], "the first line, while the second call is open");
    assert.deepEqual(c.ends, []);
    assert.equal(c.calls[1].args[0], "b");
    c.answer(1, { value: "B" });
    const lines = [{ level: "log", text: "got A" }, { level: "log", text: "then B" }];
    assert.deepEqual(await c.end, { ok: true, answered: 2, failed: 0, logs: lines, droppedLogChars: 0, broken: false });
    await turns();
    assert.equal(c.ends.length, 1, "told once");
});

test("a script that throws with a call open keeps what it left as well, and its error is the cell's end", async () => {
    const c = wired("ml.sh.run('a').then(() => console.log('ran on')); throw new Error('bad')");
    const r = await c.out;
    assert.deepEqual([r.ok, r.stop, r.message, r.leftCancelled], [false, "threw", "Error: bad", undefined]);
    c.answer(0, { value: 1 });
    assert.deepEqual((await c.end).logs.map((l) => l.text), ["ran on"]);
});

test("the end counts the answers that were errors and names the first by member and code only, never by its message", async () => {
    const c = wired("for (const f of ['a', 'b', 'c']) ml.sh.run(f).catch(() => {}); return 1");
    await c.out;
    c.answer(1, { error: { code: "Denied", message: "SECRET-MESSAGE" } });
    c.answer(0, { value: 1 });
    c.answer(2, { error: { code: "Failed", message: "other" } });
    const e = await c.end;
    assert.deepEqual([e.ok, e.answered, e.failed, e.first], [true, 3, 2, { member: "sh.run", code: "Denied" }]);
    assert.ok(!JSON.stringify(e).includes("SECRET-MESSAGE"));
    // The script chooses the member's name: one that is no plain dotted name is not repeated.
    const odd = wired("ml['x y\\n\"<b>'](1).catch(() => {}); ml['q'.repeat(500)](1).catch(() => {}); return 1");
    await odd.out;
    odd.answer(0, { error: { code: "No <b>", message: "m" } });
    odd.answer(1, { value: 1 });
    assert.deepEqual((await odd.end).first, { member: "a call", code: "Failed" });
});

test("a cell with nothing open when its script settles is not kept: keep is not asked and nothing is told", async () => {
    let asked = 0;
    const c = wired("await ml.sh.run('a'); new Promise(() => {}); return 1", { keep: () => { asked++; return true; } });
    await turns();
    c.answer(0, { value: 1 });
    const r = await c.out;
    await turns();
    assert.deepEqual([r.value, r.leftCancelled, asked, c.ends], [1, undefined, 0, []]);
});

test("a cell its time bound stopped with an ml call open is not kept: keep is not asked", async () => {
    let asked = 0, t = 0;
    const c = wired("ml.sh.run('a'); for (;;) {}", { now: () => (t += 1), cellMs: 5000, keep: () => { asked++; return true; } });
    const r = await c.out;
    await turns();
    assert.deepEqual([r.ok, r.stop, asked, c.calls.length, c.ends], [false, "time", 0, 1, []]);
});

test("with no room to be kept, what the cell left ends at its return and the outcome says so", async () => {
    const c = wired("ml.sh.run('a').then(() => console.log('ran on')); return 1", { keep: () => false });
    const r = await c.out;
    assert.deepEqual([r.value, r.leftCancelled], [1, true]);
    c.answer(0, { value: 1 });
    await turns();
    assert.deepEqual([c.late, c.ends], [[], []], "no job of it ran after the return");
});

test("a kept cell spends what is left of its own running time, waiting is free, and the bound ends it with the bound's words", async () => {
    let t = 0;
    const c = wired("ml.sh.run('a').then(() => { for (;;) {} }); return 1", { now: () => (t += 1), cellMs: 5000 });
    await c.out;
    t += 1_000_000;   // a long wait
    c.answer(0, { value: 1 });
    const e = await c.end;
    assert.deepEqual([e.ok, e.stop, e.message], [false, "time", L.JS_BOUND_TEXT.time]);
    assert.ok(t > 1_004_000, `the wait was not charged to it: it ran on to ${t}`);
    assert.equal((await run("return 1")).value, 1, "the module runs the next cell");
});

test("a cancel ends a kept cell where it waits: an answer that arrived with it, or comes later, reaches no code", async () => {
    const c = wired("ml.sh.run('a').then(() => console.log('ran on')); ml.sh.run('b').then(() => console.log('ran on')); return 1");
    await c.out;
    c.answer(0, { value: 1 });
    c.control.cancel();
    const e = await c.end;
    c.answer(1, { value: 1 });
    await turns();
    assert.deepEqual([e.ok, e.stop, e.logs, c.late, c.ends.length], [false, "cancelled", [], [], 1]);
});

test("a cancel ends a cell whose script still waits, and it keeps nothing", async () => {
    const c = wired("ml.sh.run('b').then(() => console.log('left')); await ml.sh.run('a'); return 1");
    await turns();
    c.control.cancel();
    const r = await c.out;
    c.answer(0, { value: 1 }); c.answer(1, { value: 1 });
    await turns();
    assert.deepEqual([r.ok, r.stop, r.leftCancelled, c.ends, c.late], [false, "cancelled", undefined, [], []]);
});

test("kept cells and a later cell share no global, and each cell's answers and lines are its own", async () => {
    const a = wired("globalThis.mark = 'A'; Object.prototype.seen = 'A'; ml.sh.run('a').then((v) => console.log(mark, v)); return 1");
    const b = wired("globalThis.mark = 'B'; ml.sh.run('b').then((v) => console.log(mark, v, ({}).seen)); return typeof seen");
    assert.deepEqual([(await a.out).value, (await b.out).value], [1, "undefined"]);
    assert.deepEqual((await run("return [typeof mark, typeof ({}).seen]")).value, ["undefined", "undefined"]);
    b.answer(0, { value: "for B" }); a.answer(0, { value: "for A" });
    assert.deepEqual((await a.end).logs.map((l) => l.text), ["A for A"]);
    assert.deepEqual((await b.end).logs.map((l) => l.text), ["B for B undefined"]);
});

test("what a kept cell prints counts with what it printed before against one console bound", async () => {
    const c = wired("ml.sh.run('a').then(() => { console.log('12345'); console.log('x') }); console.log('1234567'); return 1", { logChars: 10 });
    assert.equal((await c.out).logs.length, 1);
    c.answer(0, { value: 1 });
    const e = await c.end;
    assert.deepEqual([e.logs.map((l) => l.text), e.droppedLogChars], [["x"], 5]);
});

// --- the dependency, the wasm shipped, and that no run reaches it yet ---

test("the two packages are pinned exactly, and the lockfile holds them with their integrity", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    assert.equal(pkg.dependencies["quickjs-emscripten-core"], "0.32.0");
    assert.equal(pkg.dependencies["@jitl/quickjs-ng-wasmfile-release-sync"], "0.32.0");
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
    const want = {
        "node_modules/quickjs-emscripten-core": "sha512-QFnPfjFey8EqknSrSxe1hZrf1/8z7/6s1QzGOmKo6++02r7QRRX7ZoyNaZh7JuVjWsVW87KnQrbZqnHkOAzUyg==",
        "node_modules/@jitl/quickjs-ng-wasmfile-release-sync": "sha512-XAX2jjZWWh3M0YaRqi82xMKNW/gkF6mo3MpW3UY2cmVxnQai1JuboVsJQVoLU629iEL4XWvHtO4h5lo7NRnAcg==",
        "node_modules/@jitl/quickjs-ffi-types": "sha512-v9T+GQpmk43VDJ7d72sf0Nexhk+ArvtUihW27dy7lqAl0zBObFKtSBBIm5RBjwIhE8VwsPPm9PNuvPvNqLWUEg==",
    };
    for (const [at, integrity] of Object.entries(want)) {
        assert.equal(lock[at]?.version, "0.32.0", at);
        assert.equal(lock[at]?.integrity, integrity, at);
    }
});

test("the build ships the engine's wasm beside the worker, under the name the worker asks for", () => {
    const build = readFileSync("build.mjs", "utf8");
    const worker = readFileSync("src/js-sandbox/js-worker.ts", "utf8");
    const name = /export const JS_WASM_FILE = "([^"]+)"/.exec(worker)?.[1];
    assert.equal(name, "quickjs-ng.wasm");
    assert.ok(build.includes(`"js-worker": "src/js-sandbox/js-worker.ts"`), "js-worker is a build entry");
    assert.ok(build.includes('cpSync("node_modules/@jitl/quickjs-ng-wasmfile-release-sync/dist/emscripten-module.wasm", `${BUILD_DIR}/' + name + "`)"), "copyQuickjs copies the wasm under that name");
    assert.equal(build.split("quickjs-ng-wasmfile-release-sync/dist/").length - 1, 1, "build.mjs copies from the engine package once, and nothing else of it");
    assert.equal(statSync("node_modules/@jitl/quickjs-ng-wasmfile-release-sync/dist/emscripten-module.wasm").size, 528551);
    assert.ok(!/https?:\/\//.test(worker.replace(/^\s*\/\/.*$/gm, "")), "the worker names no URL to fetch from");
});

test("the BUILT worker loads its engine from the one wasm file beside it, once, and fetches nothing else", async () => {
    // dist/js-worker.js in node:vm as a dedicated worker sees it: `self`, its own location, `fetch`. The only URL it may ask
    // for is quickjs-ng.wasm beside itself; anything else is refused and recorded.
    const vm = await import("node:vm");
    const base = "chrome-extension://abcdefgh/";
    const fetched = [], posted = [];
    const ctx = { console, WebAssembly, URL, TextDecoder, TextEncoder, Promise, Response, performance, setTimeout, clearTimeout,
        fetch: async (u) => {
            fetched.push(String(u));
            if (String(u) === `${base}quickjs-ng.wasm`) return new Response(readFileSync("dist/quickjs-ng.wasm"), { headers: { "content-type": "application/wasm" } });
            throw new Error(`refused ${u}`);
        },
        importScripts: () => { throw new Error("importScripts"); },
        postMessage: (m) => posted.push(m) };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    ctx.location = { href: `${base}js-worker.js` };
    vm.createContext(ctx);
    vm.runInContext(readFileSync("dist/js-worker.js", "utf8"), ctx);
    await ctx.onmessage({ data: { id: 1, script: "console.log('in'); return [1 + 1, typeof fetch, typeof XMLHttpRequest, typeof importScripts]" } });
    await ctx.onmessage({ data: { id: 2, script: "return 3" } });
    await ctx.onmessage({ data: { id: "3", script: "return 4" } });
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [
        { id: 1, ok: true, value: [2, "undefined", "undefined", "undefined"], logs: [{ level: "log", text: "in" }], droppedLogChars: 0, broken: false },
        { id: 2, ok: true, value: 3, logs: [], droppedLogChars: 0, broken: false },
    ], "a request without a numeric id is not answered");
    assert.deepEqual(fetched, [`${base}quickjs-ng.wasm`]);
});

test("the BUILT worker whose engine does not load ends the cell with one fixed sentence, never the loader's error", async () => {
    // The loader's error names whatever it was given (a URL, a path); the cell reads START_FAILED, and the next cell tries
    // the load again rather than keeping the failure.
    const vm = await import("node:vm");
    const base = "chrome-extension://abcdefgh/";
    const secret = "https://internal.example/key=SECRET-7f3a";
    const posted = [], errors = [];
    let failing = true;
    const ctx = { console: { ...console, error: (...a) => errors.push(a) }, WebAssembly, URL, TextDecoder, TextEncoder, Promise, Response, performance, setTimeout, clearTimeout,
        fetch: async (u) => {
            if (failing) throw new Error(`could not reach ${secret} for ${u}`);
            return new Response(readFileSync("dist/quickjs-ng.wasm"), { headers: { "content-type": "application/wasm" } });
        },
        postMessage: (m) => posted.push(m) };
    ctx.self = ctx;
    ctx.globalThis = ctx;
    ctx.location = { href: `${base}js-worker.js` };
    vm.createContext(ctx);
    vm.runInContext(readFileSync("dist/js-worker.js", "utf8"), ctx);
    await ctx.onmessage({ data: { id: 1, script: "return 1" } });
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ id: 1, ok: false, stop: "threw", message: START_FAILED, logs: [], droppedLogChars: 0, broken: true }]);
    assert.ok(!JSON.stringify(posted).includes("SECRET"), "the answer carries nothing of the loader's error");
    assert.equal(errors.filter((a) => a[0] === "js-worker: the engine did not load").length, 1, "control: the load failed, and the worker's own console has it");
    failing = false;
    await ctx.onmessage({ data: { id: 2, script: "return 2" } });
    assert.deepEqual(JSON.parse(JSON.stringify(posted[1])), { id: 2, ok: true, value: 2, logs: [], droppedLogChars: 0, broken: false }, "the next cell loads the engine anew");
});

test("only the sandbox's host and its sender import it, and only the run host's no-tab exec route calls the sender, once", () => {
    const hits = [];
    const walk = (dir) => {
        for (const name of readdirSync(dir)) {
            const p = join(dir, name);
            if (statSync(p).isDirectory()) { if (p !== join("src", "js-sandbox")) walk(p); continue; }
            if (!/\.(ts|tsx|mjs|js)$/.test(name)) continue;
            const text = readFileSync(p, "utf8");
            if (/(?:from|import)\s*\(?\s*["'`][^"'`]*js-sandbox\/|js-worker(\.js)?["'`]/.test(text)) hits.push(p);
        }
    };
    walk("src");
    // P2: the offscreen document hosts it (js-host.ts) and sw-js-run.ts sends it cells. P3: the run host reaches it only
    // through the sender (below), and imports nothing of the sandbox itself.
    assert.deepEqual(hits.sort(), [join("src", "offscreen.ts"), join("src", "sw", "sw-js-run.ts")], "a file outside the sandbox, its host and its sender names it");
    const senders = [], callers = [];
    const scan = (dir) => {
        for (const name of readdirSync(dir)) {
            const p = join(dir, name);
            if (statSync(p).isDirectory()) { scan(p); continue; }
            if (!/\.(ts|tsx|mjs|js)$/.test(name)) continue;
            const text = readFileSync(p, "utf8");
            if (p !== join("src", "offscreen.ts") && /["']JS_RUN["']/.test(text)) senders.push(p);
            if (/sw-js-run["']/.test(text)) callers.push(p);
        }
    };
    scan("src");
    assert.deepEqual(senders, [join("src", "sw", "sw-js-run.ts")], "only the sender sends a cell");
    assert.deepEqual(callers.sort(), [join("src", "sw", "sw-js-left.ts"), join("src", "sw", "sw-run-host.ts")], "only the run host and the kept cell's task import the sender");
    assert.match(readFileSync(join("src", "sw", "sw-js-left.ts"), "utf8"), /import type \{[^}]*\} from "\.\/sw-js-run"/, "and the task its types only");
    // In the run host, one call, inside the no-tab exec route (`noTabExec`): a second call site is a second route in.
    const host = readFileSync(join("src", "sw", "sw-run-host.ts"), "utf8");
    const calls = [...host.matchAll(/\brunJsCell\(/g)].map((m) => m.index);
    assert.equal(calls.length, 1, `runJsCell is called ${calls.length} times in the run host`);
    const route = host.indexOf("const noTabExec = async");
    assert.ok(route >= 0 && calls[0] > route && calls[0] < host.indexOf("\n        };\n", route), "the one call is inside noTabExec");
});
