// redteam-js-p2.test.mjs — what a hostile JS cell must NOT get from the JS sandbox's second half (docs/spec/JS_SANDBOX.md,
// P2; docs/spec/ML_WIRE.md): a stale Python wire-map entry after its cell ends, a tab's or another extension's ML_ANSWER,
// a JS_RUN/JS_END_RUN from anywhere but the service worker, engine marks forged or suppressed by a script, a secret's
// registered value through its `$secret` handle, a host function through the realm's `ml` Proxies, or a `/files/` read
// for `ml.table` bytes. The offscreen document is imported for real under a mocked `chrome` and a fake `Worker` (as
// tests/js-offscreen.test.mjs does); the real QuickJS-ng engine is used for the realm-facing rows.
//
// Fail-first on 3f29d410: the Python wire entry is never deleted at any end (the pipe-wire rows), and ML_ANSWER accepts
// any sender (the sender rows). The rest hold and are the regression guard.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

// --- fakes around the real offscreen document ---

const listeners = [];
const sentToWorker = [];
let sendReply = () => undefined;
const workers = [];
class FakeWorker {
    constructor(url, opts) { this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref?.(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentToWorker.push(m); return Promise.resolve(sendReply(m)); },
    },
};
await import("../src/offscreen.ts");
const L = await import("../src/js-sandbox/limits.ts");
const H = await import("../src/js-sandbox/js-host.ts");
const { runCell, START_FAILED } = await import("../src/js-sandbox/js-cell.ts");
const { JsHost } = await import("../src/js-sandbox/js-host.ts");
const { serveWireCall } = await import("../src/sw/ml-wire-serve.ts");
const { wireFake } = await import("../src/sw/sw-ml-wire.ts");

const SW = { id: "test" };
const send = (msg, sender = SW) => new Promise((resolve) => {
    let handled = false;
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
    if (!handled) resolve(undefined);
});
const tick = () => new Promise((r) => realSetTimeout(r, 0));
const jsWorkers = () => workers.filter((w) => w.url.endsWith("/js-worker.js"));
const pyWorkers = () => workers.filter((w) => w.url.endsWith("/python-worker.js"));
const done = (id, extra = {}) => ({ id, ok: true, value: null, logs: [], droppedLogChars: 0, broken: false, ...extra });
const mlCalls = () => sentToWorker.filter((m) => m.type === "ML_CALL");

async function jsCell(run, client, sender = SW) {
    const answer = send({ type: "JS_RUN", run, script: "return 1", ...(client ? { wire: { client } } : {}) }, sender);
    await tick();
    const w = jsWorkers().find((x) => x.posts.some((p) => p.script !== undefined && !p.answered && (p.answered = true)));
    return { answer, w, post: w?.posts.findLast((p) => p.script !== undefined) };
}
async function pyCell(run, client) {
    const posted = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = send({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: `run:${run}`, wire: { client, run } });
    await tick();
    const w = pyWorkers().find((x) => x.posts.length > (posted.get(x) ?? 0));
    return { answer, w, post: w.posts.at(-1) };
}
const settled = (p) => { let s = false; p.then(() => { s = true; }, () => { s = true; }); return () => s; };
async function cleanupJs(js) {
    if (!js || settled(js.answer)()) return;
    js.w.reply(done(js.post.id));
    await Promise.race([js.answer, new Promise((r) => realSetTimeout(r, 100))]);
}
async function cleanupPy(py) {
    if (!py || settled(py.answer)()) return;
    py.w.reply({ id: py.post.id, ok: true, stdout: "" });
    await Promise.race([py.answer, new Promise((r) => realSetTimeout(r, 100))]);
}
/** A per-client assertion: no late answer is answered, no worker is posted, and the handle can be bound afresh. */
async function expectGone(client, jsRun) {
    const counts = workers.map((w) => w.posts.length);
    assert.equal(await send({ type: "ML_ANSWER", client, answer: { seq: 1, value: "late" } }), undefined, "a late ML_ANSWER must find no entry");
    assert.deepEqual(workers.map((w) => w.posts.length), counts, "no worker was posted the late answer");
    const js = await jsCell(jsRun, client);
    try {
        assert.equal(js.post.wire, true, "the handle is free to bind again once the old cell ended");
    } finally { await cleanupJs(js); }
}

// --- a Python cell's wire entry is gone at every cell end (FAIL FIRST on 3f29d410) ---

test("RED TEAM: a Python cell's wire entry is gone after a normal return", async () => {
    const client = "rtpy-normal";
    const py = await pyCell("rtpy-normal-run", client);
    try {
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        assert.equal((await py.answer).ok, true);
        await expectGone(client, "rtpy-normal-js");
    } finally { await cleanupPy(py); }
});

test("RED TEAM: a Python cell's wire entry is gone after an error result", async () => {
    const client = "rtpy-error";
    const py = await pyCell("rtpy-error-run", client);
    try {
        py.w.reply({ id: py.post.id, ok: false, stdout: "", error: "boom" });
        assert.equal((await py.answer).ok, false);
        await expectGone(client, "rtpy-error-js");
    } finally { await cleanupPy(py); }
});

test("RED TEAM: a Python cell's wire entry is gone after its worker crashes", async () => {
    const client = "rtpy-crash";
    const py = await pyCell("rtpy-crash-run", client);
    try {
        py.w.onerror({ message: "boom" });
        const crashed = await py.answer;
        assert.equal(crashed.ok, false);
        assert.match(crashed.error ?? "", /stopped|crash/i, "the crash result says the worker stopped");
        await expectGone(client, "rtpy-crash-js");
    } finally { await cleanupPy(py); }
});

test("RED TEAM: a Python cell's wire entry is gone after its kill", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let py;
    try {
        py = await pyCell("rtpy-kill-run", "rtpy-kill");
        mock.timers.tick(120_001);
        const got = await Promise.race([py.answer, new Promise((r) => realSetTimeout(() => r("not answered"), 500))]);
        assert.equal(got?.ok, false, "the start timeout killed the cell");
        await expectGone("rtpy-kill", "rtpy-kill-js");
    } finally { mock.timers.reset(); await cleanupPy(py); }
});

test("RED TEAM: a late answer for a Python table call after the cell ended reads nothing and posts nothing", async () => {
    // The cell asked for a table and ended while the call was still held on an ask.
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, ask: {} } : undefined;
    const client = "rtpy-ask";
    const py = await pyCell("rtpy-ask-run", client);
    try {
        py.w.reply({ id: py.post.id, mlCall: { seq: 1, call: "table", args: ["s"] } });
        await tick();
        assert.ok(mlCalls().some((m) => m.client === client && m.seq === 1), "positive control: the call reached the wire");
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        await py.answer;
        const beforeMsgs = sentToWorker.length;
        const beforePosts = py.w.posts.length;
        const got = await send({ type: "ML_ANSWER", client, answer: { seq: 1, value: { data: { kind: "value", key: "tbl-1", label: "t" }, source: { label: "s" } } } });
        await tick(); await tick();
        assert.equal(got, undefined, "the stale entry must not accept the answer");
        const after = sentToWorker.slice(beforeMsgs).map((m) => m.type);
        assert.deepEqual(after.filter((t) => t === "FILES_SECRET_FORMS"), [], "a stale entry read the secret forms after the cell ended");
        assert.equal(py.w.posts.length, beforePosts, "a stale entry posted the late answer to the ended cell's worker");
    } finally { sendReply = () => undefined; await cleanupPy(py); }
});

test("a Python cell on a JS-held handle ending normally does not drop the JS cell's entry", async () => {
    const client = "rtpy-jsheld";
    const js = await jsCell("rtpy-jsheld-js", client);
    let py;
    try {
        assert.equal(js.post.wire, true);
        py = await pyCell("rtpy-jsheld-py", client);
        py.w.reply({ id: py.post.id, ok: true, stdout: "" });
        await py.answer;
        assert.deepEqual(await send({ type: "ML_ANSWER", client, answer: { seq: 3, value: "still-js" } }), { ok: true });
        assert.deepEqual(js.w.posts.at(-1).mlAnswer, { seq: 3, answer: { seq: 3, value: "still-js" } });
    } finally { await cleanupPy(py); await cleanupJs(js); }
});

// --- ML_ANSWER is the service worker's word only (FAIL FIRST on 3f29d410) ---

test("RED TEAM: ML_ANSWER from a tab, another extension or an empty sender is refused and posts nothing; the service worker's passes", async () => {
    sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, ask: {} } : undefined;
    const jsClient = "rtml-sender-js", pyClient = "rtml-sender-py";
    let js, py;
    try {
        js = await jsCell("rtml-sender-js-run", jsClient);
        js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "gated", args: [] } });
        await tick();
        py = await pyCell("rtml-sender-py-run", pyClient);
        py.w.reply({ id: py.post.id, mlCall: { seq: 1, call: "gated", args: [] } });
        await tick();
        const BAD = [
            ["an empty sender", {}],
            ["a tab's sender", { id: "test", tab: { id: 1 } }],
            ["another extension's sender", { id: "other" }],
            ["another extension's offscreen sender", { id: "other", url: "chrome-extension://other/offscreen.html", origin: "chrome-extension://other" }],
            ["a tab's sender from the same extension with a URL", { id: "test", tab: { id: 7 }, url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" }],
        ];
        for (const [client, w, name] of [[jsClient, js.w, "JS"], [pyClient, py.w, "Python"]]) {
            const counts = workers.map((x) => x.posts.length);
            for (const [label, sender] of BAD) {
                const got = await send({ type: "ML_ANSWER", client, answer: { seq: 1, value: "forged" } }, sender);
                assert.equal(got, undefined, `${name}: ML_ANSWER from ${label} was accepted`);
            }
            assert.deepEqual(workers.map((x) => x.posts.length), counts, `${name}: a refused ML_ANSWER was posted to a worker`);
            assert.deepEqual(await send({ type: "ML_ANSWER", client, answer: { seq: 1, value: "real" } }, SW), { ok: true }, `${name}: positive control, the service worker's answer passes`);
            assert.deepEqual(w.posts.at(-1).mlAnswer, { seq: 1, answer: { seq: 1, value: "real" } }, `${name}: positive control, the service worker's answer reaches the cell`);
        }
    } finally { sendReply = () => undefined; await cleanupJs(js); await cleanupPy(py); }
});

// --- JS_RUN and JS_END_RUN: the service worker's word only, and absent from the page's relay ---

test("JS_RUN and JS_END_RUN are absent from the page relay's maps, sets and control types", async () => {
    const R = await import("../src/page-relay.ts");
    for (const t of ["JS_RUN", "JS_END_RUN"]) {
        assert.equal(t in R.HANDLE_MAP, false, `${t} is a HANDLE_MAP key`);
        assert.ok(!JSON.stringify(R.HANDLE_MAP).includes(t), `${t} appears in a HANDLE_MAP entry`);
        assert.equal(R.PAGE_STARTED_TYPES.has(t), false, `${t} is in PAGE_STARTED_TYPES`);
        assert.equal(R.PAGE_UNGATED_TYPES.has(t), false, `${t} is in PAGE_UNGATED_TYPES`);
        assert.equal(R.RUN_CONTROL_TYPES.has(t), false, `${t} is in RUN_CONTROL_TYPES`);
        assert.equal(R.AGENT_LEVEL_TYPES.has(t), false, `${t} is in AGENT_LEVEL_TYPES`);
        assert.ok(!R.PAGE_RELAYED_EXTRA.includes(t), `${t} is in PAGE_RELAYED_EXTRA`);
    }
});

test("JS_RUN from a tab, another extension or an empty sender, or malformed, starts no cell", async () => {
    const jsBefore = jsWorkers().length;
    const BAD_SENDERS = [{}, { id: "test", tab: { id: 1 } }, { id: "other" }, { id: "other", tab: { id: 2 } }];
    for (const sender of BAD_SENDERS) {
        assert.equal(await send({ type: "JS_RUN", run: "rt-run-refused", script: "return 1" }, sender), undefined);
    }
    for (const msg of [
        { type: "JS_RUN", run: "", script: "return 1" },
        { type: "JS_RUN", run: 7, script: "return 1" },
        { type: "JS_RUN", run: "rt-run-bad", script: 7 },
        { type: "JS_RUN", run: "rt-run-bad" },
        { type: "JS_RUN", script: "return 1" },
    ]) {
        assert.equal(await send(msg, SW), undefined, `malformed JS_RUN was accepted: ${JSON.stringify(msg)}`);
    }
    assert.equal(jsWorkers().length, jsBefore, "no worker was created for a refused or malformed JS_RUN");
});

test("JS_END_RUN from a tab, another extension or an empty sender ends nothing; the service worker's ends the cell", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let js;
    try {
        js = await jsCell("rt-end-sender", "rt-end-sender-c");
        for (const sender of [{}, { id: "test", tab: { id: 1 } }, { id: "other" }, { id: "other", tab: { id: 2 } }]) {
            await send({ type: "JS_END_RUN", run: "rt-end-sender" }, sender);
        }
        await send({ type: "JS_END_RUN", run: "another-run" }, SW);
        await send({ type: "JS_END_RUN", run: 7 }, SW);
        await tick();
        assert.equal(js.w.terminated, false, "a refused JS_END_RUN ended the worker");
        assert.equal(settled(js.answer)(), false, "a refused JS_END_RUN answered the cell");
        await send({ type: "JS_END_RUN", run: "rt-end-sender" }, SW);
        const got = await Promise.race([js.answer, new Promise((r) => realSetTimeout(() => r("not answered"), 500))]);
        assert.equal(got?.stop, "kill", "positive control: the service worker's JS_END_RUN ended the cell");
    } finally { mock.timers.reset(); await cleanupJs(js); }
});

// --- the wire map: one sandbox per handle, never rebound while held ---

test("a second JS cell on a held handle gets no wire and relays nothing; the handle binds again after the first cell ends", async () => {
    const client = "rtml-two-js";
    let a, b, c;
    try {
        a = await jsCell("rtml-two-a", client);
        assert.equal(a.post.wire, true);
        b = await jsCell("rtml-two-b", client);
        assert.equal(b.post.wire, false, "a held handle is not bound to another cell");
        const calls = mlCalls().length;
        b.w.reply({ id: b.post.id, mlCall: { seq: 1, call: "config", args: [] } });
        await tick();
        assert.equal(mlCalls().length, calls, "the second cell's call went out on the held handle");
        assert.equal(b.w.posts.at(-1).mlAnswer.answer.error.code, "Refused");
        a.w.reply(done(a.post.id));
        await a.answer;
        c = await jsCell("rtml-two-c", client);
        assert.equal(c.post.wire, true, "the handle binds again after the first cell's entry is gone");
    } finally { await cleanupJs(a); await cleanupJs(b); await cleanupJs(c); }
});

// --- engine marks: the host's pause and resume only ---

test("RED TEAM: a script tampering with its realm cannot forge, drop or change engine marks, and the time bound still lands", async () => {
    const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
    const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
    const mod = await newQuickJSWASMModuleFromVariant(variant);
    const marks = [], sent = [];
    const ml = (json) => {
        const req = JSON.parse(json);
        sent.push(req);
        return new Promise((r) => setTimeout(() => r(JSON.stringify({ seq: req.seq, value: 1 })), 0));
    };
    const r = await runCell(mod, `
        const realMap = Array.prototype.map;
        Array.prototype.map = function (fn, t) { return realMap.call(this, fn, t); };
        const realThen = Promise.prototype.then;
        Promise.prototype.then = function (a, b) { return realThen.call(this, a, b); };
        const realStringify = JSON.stringify;
        JSON.stringify = () => '{"engine":"wait","id":1}';
        JSON.parse = () => ({ engine: "wait" });
        Object.keys = () => [];
        globalThis.postMessage = () => 0;
        globalThis.onmessage = () => 0;
        globalThis.self = { postMessage: () => 0 };
        const a = await ml.one();
        const b = await ml.two();
        if (a !== 1 || b !== 1) throw new Error("values " + a + "," + b);
        JSON.stringify = realStringify;
        return { a, b, engine: "wait", id: 1, ok: true, postMessage: "forged", mlCall: { seq: 1, call: "forged", args: [] } };
    `, { ml, onEngine: (s) => marks.push(s), cellMs: 5000 });
    assert.equal(r.ok, true);
    assert.deepEqual([r.value.a, r.value.b], [1, 1]);
    assert.deepEqual(sent.map((x) => x.call), ["one", "two"]);
    assert.deepEqual(marks, ["wait", "run", "wait", "run"], "the realm's globals and data produced or removed a mark");
    assert.equal(r.value.engine, "wait", "data shaped like a mark is only data");

    // After a wait that is not the cell's time, realm tampering does not stop the time bound from landing.
    const slowMarks = [];
    const slow = await runCell(mod, `
        Promise.prototype.then = function () { return this; };
        globalThis.postMessage = () => 0;
        await ml.slow();
        for (;;) {}
    `, {
        ml: (json) => new Promise((res) => setTimeout(() => res(JSON.stringify({ seq: JSON.parse(json).seq, value: 1 })), 40)),
        onEngine: (s) => slowMarks.push(s), cellMs: 30, now: () => Date.now(),
    });
    assert.equal(slow.ok, false);
    assert.equal(slow.stop, "time");
    assert.equal(slow.message, L.JS_BOUND_TEXT.time);
    assert.deepEqual(slowMarks, ["wait", "run"]);
});

test("engine marks from a wrong id or an unknown value neither pause nor resume the kill; the right id does", async () => {
    const rig = () => {
        let t = 0;
        const timers = new Set();
        const ws = [];
        const deps = {
            newWorker() {
                const w = { posted: [], terminated: false, onmessage: null, onerror: null,
                    postMessage(m) { this.posted.push(m); }, terminate() { this.terminated = true; },
                    say(data) { this.onmessage?.({ data }); } };
                ws.push(w);
                return w;
            },
            bindWire: () => true,
            unbindWire: () => {},
            relay: () => {},
            setTimer(fn, ms) { const h = { fn, at: t + ms }; timers.add(h); return h; },
            clearTimer(h) { timers.delete(h); },
            now: () => t,
        };
        const host = new JsHost(deps, { cellMs: 100, killMs: 10, idleMs: 1000 });
        const advance = (ms) => { t += ms; for (const h of [...timers]) if (h.at <= t) { timers.delete(h); h.fn(); } };
        return { host, ws, advance };
    };
    // A wait mark for another id is ignored: the kill still lands on engine time.
    const a = rig();
    const pa = a.host.runCell("A", "x");
    a.ws[0].say({ id: 2, engine: "wait" });
    a.advance(109);
    assert.equal(a.ws[0].terminated, false);
    a.advance(1);
    assert.equal(a.ws[0].terminated, true, "a wait mark with the wrong id paused the kill");
    assert.equal((await pa).stop, "kill");
    // An unknown engine value with the right id is not a pause either.
    const b = rig();
    const pb = b.host.runCell("B", "x");
    b.ws[0].say({ id: 1, engine: "nap" });
    b.advance(109);
    assert.equal(b.ws[0].terminated, false);
    b.advance(1);
    assert.equal(b.ws[0].terminated, true, "an unknown engine value paused the kill");
    assert.equal((await pb).stop, "kill");
    // A right-id wait pauses; a wrong-id run does not resume; a right-id run resumes with the time left.
    const c = rig();
    const pc = c.host.runCell("C", "x");
    c.advance(60);
    c.ws[0].say({ id: 1, engine: "wait" });
    c.advance(10_000);
    assert.equal(c.ws[0].terminated, false);
    c.ws[0].say({ id: 7, engine: "run" });
    c.advance(10_000);
    assert.equal(c.ws[0].terminated, false, "a run mark for another id resumed the clock");
    c.ws[0].say({ id: 1, engine: "run" });
    c.advance(49);
    assert.equal(c.ws[0].terminated, false);
    c.advance(1);
    assert.equal(c.ws[0].terminated, true);
    assert.equal((await pc).stop, "kill");
});

// --- the `$secret` handle: opaque, frozen, forged-safe, and no registered value crosses ---

test("RED TEAM: a secret handle is opaque and frozen; JSON, console, a throw, a Proxy trap and a forged instance reach no registered value", async () => {
    const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
    const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
    const mod = await newQuickJSWASMModuleFromVariant(variant);
    const sent = [];
    const ml = (json) => {
        const req = JSON.parse(json);
        sent.push(req);
        if (req.call === "secret") return Promise.resolve(JSON.stringify({ seq: req.seq, value: { $secret: "github" } }));
        if (req.call === "echo") return Promise.resolve(JSON.stringify({ seq: req.seq, value: req.args[0] }));
        return Promise.resolve(JSON.stringify({ seq: req.seq, value: null }));
    };
    const r = await runCell(mod, `
        const s = await ml.secret();
        const proto = Object.getPrototypeOf(s);
        const Ctor = proto.constructor;
        let forgedStr;
        try { forgedStr = String(new Ctor()); } catch (e) { forgedStr = "THROW " + e.name; }
        const seen = [];
        const p = new Proxy(s, {
            get(t, k) { seen.push("get:" + String(k)); return t[k]; },
            getPrototypeOf(t) { seen.push("proto"); return Object.getPrototypeOf(t); },
            ownKeys(t) { seen.push("keys"); return Reflect.ownKeys(t); },
            getOwnPropertyDescriptor(t, k) { seen.push("desc:" + String(k)); return Object.getOwnPropertyDescriptor(t, k); },
            has(t, k) { seen.push("has:" + String(k)); return k in t; },
        });
        const j = JSON.stringify(s);
        const jo = JSON.stringify({ s, arr: [s] });
        const jp = JSON.stringify(p);
        console.log("LOG", s, p);
        let thrown = "";
        try { throw s; } catch (e) { thrown = String(e); }
        const echo = await ml.echo(s);
        const echoBack = await ml.echo(echo);
        const echoProxy = await ml.echo(p);
        const echoForged = await ml.echo(new Ctor());
        return {
            keys: Object.keys(s).length, own: Reflect.ownKeys(s).length, frozen: Object.isFrozen(s),
            j, jo, jp, thrown, forgedStr, echoStr: String(echo), echoFrozen: Object.isFrozen(echo),
            echoProxy, echoForged, seen,
            protoNames: Object.getOwnPropertyNames(proto),
        };
    `, { ml });
    assert.equal(r.ok, true);
    const v = r.value;
    assert.equal(v.frozen, true, "the handle is frozen");
    assert.equal(v.keys, 0);
    assert.equal(v.own, 0);
    assert.equal(v.j, "{}");
    assert.equal(v.jo, '{"s":{},"arr":[{}]}');
    assert.equal(v.jp, "{}");
    assert.equal(v.thrown, "<secret github>", "the name, like Python's repr, and never a value");
    assert.equal(v.forgedStr, "<secret undefined>");
    assert.deepEqual(v.protoNames.sort(), ["constructor", "toString"], "the handle's prototype holds only its toString");
    assert.equal(v.echoStr, "<secret github>");
    assert.equal(v.echoFrozen, true);
    assert.deepEqual(v.echoProxy, {});
    assert.deepEqual(v.echoForged, {});
    assert.deepEqual(sent.map((x) => x.call), ["secret", "echo", "echo", "echo", "echo"]);
    assert.deepEqual(sent[1].args, [{ $secret: "github" }]);
    assert.deepEqual(sent[2].args, [{ $secret: "github" }], "a handle returned by a member goes back out as its tag");
    assert.deepEqual(sent[3].args, [{}], "a Proxy over the handle does not expose its target's tag");
    assert.deepEqual(sent[4].args, [{}], "a forged instance sends no tag");
    assert.ok(!JSON.stringify(v.seen).includes("github"), "a Proxy trap saw the registered name");
    assert.equal(r.logs.some((l) => l.text.includes("github")), false, "console printed the registered name as a value");
});

test("RED TEAM: the wire server's fake masks every registered secret value before it crosses to the cell, and fails closed with no forms", async () => {
    const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
    const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
    const mod = await newQuickJSWASMModuleFromVariant(variant);
    const SECRET_VALUE = "sk-LIVEsecretValue_9931_CANARY";
    const FAKE_VALUE = "RDCT" + "x".repeat(SECRET_VALUE.length - 4);
    const forms = [{ name: "github", index: 0, find: SECRET_VALUE, marker: "[REDACTED:github]", put: "[REDACTED:github]", fake: FAKE_VALUE }];
    let runs = 0;
    const member = { run: () => { runs++; return { token: SECRET_VALUE, nested: [SECRET_VALUE], text: `Bearer ${SECRET_VALUE}`, name: "github" }; } };
    const ctx = (fake) => ({ run: null, members: { leak: member }, later: () => {}, isOpen: () => true, scrub: async (s) => s, fake });
    const answer = await serveWireCall({ seq: 1, call: "leak", args: [] }, ctx(wireFake(forms)));
    const wireJson = JSON.stringify(answer);
    assert.ok(wireJson.includes(FAKE_VALUE), "positive control: the fake is in the answer");
    assert.ok(!wireJson.includes(SECRET_VALUE), "the registered value crossed the wire");
    assert.equal(runs, 1);
    const r = await runCell(mod, `
        const s = await ml.leak();
        const out = { j: JSON.stringify(s), str: String(s), keys: Object.keys(s) };
        console.log("LOG", s);
        let thrown = "";
        try { throw s; } catch (e) { thrown = String(e) + " " + (e && e.message); }
        const seen = [];
        const p = new Proxy(s, {
            get(t, k) { seen.push(String(k)); return t[k]; },
            ownKeys(t) { seen.push("keys"); return Reflect.ownKeys(t); },
            getOwnPropertyDescriptor(t, k) { seen.push("d:" + String(k)); return Object.getOwnPropertyDescriptor(t, k); },
        });
        out.pj = JSON.stringify(p);
        out.thrown = thrown;
        out.seen = seen;
        return out;
    `, { ml: () => Promise.resolve(wireJson) });
    assert.equal(r.ok, true);
    const all = JSON.stringify({ value: r.value, logs: r.logs, message: r.message });
    assert.ok(all.includes(FAKE_VALUE), "the cell sees the fake");
    assert.ok(!all.includes(SECRET_VALUE), "the registered value reached the cell through JSON, console, a throw or a Proxy trap");
    // With no forms the server refuses every answer rather than pass a value.
    const unreadable = await serveWireCall({ seq: 2, call: "leak", args: [] }, ctx(wireFake(null)));
    assert.equal(unreadable.error?.code, "Failed");
    assert.ok(!JSON.stringify(unreadable).includes(SECRET_VALUE));
});

test("a secret handle passed back to a member is refused as SecretHandle and the member never runs; data shaped like a handle reaches the member as data", async () => {
    const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
    const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
    const mod = await newQuickJSWASMModuleFromVariant(variant);
    let used = 0, got = null;
    const requests = [];
    const serve = async (req) => {
        const ctx = (name) => ({ run: null, members: { use: { run: (a) => { used++; got = a; return { ok: name }; } } }, later: () => {}, isOpen: () => true, scrub: async (s) => s });
        if (req.call === "secret") return { seq: req.seq, value: { $secret: "github" } };
        return serveWireCall(req, ctx(req.call));
    };
    const ml = async (json) => {
        const req = JSON.parse(json);
        requests.push(req);
        return JSON.stringify(await serve(req));
    };
    const r = await runCell(mod, `
        const s = await ml.secret();
        let code = "", msg = "";
        try { await ml.use(s); } catch (e) { code = e.code; msg = e.message; }
        const asData = await ml.use({ $secret: "github" });
        return { code, msg, asData };
    `, { ml });
    assert.equal(r.ok, true);
    assert.equal(r.value.code, "SecretHandle", "a passed-back handle was not refused");
    assert.match(r.value.msg, /secret handle is never read as a value/);
    assert.equal(used, 1, "only the data-shaped call reached the member");
    assert.deepEqual(got, { $secret: "github" }, "data shaped like a handle was passed as data");
    assert.deepEqual(r.value.asData, { ok: "use" });
});

// --- the `ml` Proxies in the realm: no prototype walk to a host function or the transport ---

test("RED TEAM: the realm's ml and its members expose only the realm's own functions and send nothing on property reads", async () => {
    const { default: variant } = await import("@jitl/quickjs-ng-wasmfile-release-sync");
    const { newQuickJSWASMModuleFromVariant } = await import("quickjs-emscripten-core");
    const mod = await newQuickJSWASMModuleFromVariant(variant);
    const sent = [];
    const ml = (json) => {
        const req = JSON.parse(json);
        sent.push(req);
        return Promise.resolve(JSON.stringify({ seq: req.seq, value: req.call === "config.constructor" ? "wire-answer" : 1 }));
    };
    const r = await runCell(mod, `
        const out = {};
        out.mlProto = Object.getPrototypeOf(ml) === Object.prototype;
        out.memberProto = Object.getPrototypeOf(ml.config) === Function.prototype;
        out.deepProto = Object.getPrototypeOf(ml.sh.run) === Function.prototype;
        out.mlOwn = Reflect.ownKeys(ml).length;
        out.mlDesc = Object.getOwnPropertyDescriptor(ml, "send");
        out.mlNames = Object.getOwnPropertyNames(ml);
        out.memberNames = Object.getOwnPropertyNames(ml.config);
        out.memberDesc = Object.getOwnPropertyDescriptor(ml.config, "send");
        out.ctorType = typeof ml.config.constructor;
        out.sendType = typeof ml.send;
        out.sym = typeof ml[Symbol.toPrimitive] + "," + typeof ml[Symbol.iterator] + "," + typeof ml.then;
        out.private = typeof ml._send + "," + typeof ml.config._out;
        let str = "";
        try { str = Function.prototype.toString.call(ml.config); } catch (e) { str = "THROW " + e.name; }
        let mlStr = "";
        try { mlStr = Function.prototype.toString.call(ml); } catch (e) { mlStr = "THROW " + e.name; }
        out.str = str;
        out.mlStr = mlStr;
        out.protoWalk = Object.getOwnPropertyNames(Object.getPrototypeOf(ml.config)).sort().join(",");
        // Walking the prototype chain reaches the realm's Object/Function, never a host or transport function.
        const RealmFunction = Object.getPrototypeOf(ml.config).constructor;
        out.ctorRealm = RealmFunction === Function;
        let callCtor = "";
        try { callCtor = RealmFunction("return typeof send + ':' + typeof postMessage + ':' + typeof fetch")(); } catch (e) { callCtor = "THROW " + e.name; }
        out.callCtor = callCtor;
        // The member Proxy's .constructor is another member, so calling it is only a wire call named config.constructor.
        out.memberCtor = await ml.config.constructor("return typeof send");
        out.afterCtorSend = typeof send;
        return out;
    `, { ml });
    assert.equal(r.ok, true, `the cell failed: ${JSON.stringify(r)}`);
    const v = r.value;
    assert.equal(v.mlProto, true);
    assert.equal(v.memberProto, true);
    assert.equal(v.deepProto, true);
    assert.equal(v.mlOwn, 0);
    assert.equal(v.mlDesc, undefined);
    assert.deepEqual(v.mlNames, []);
    assert.deepEqual(v.memberNames, ["length", "name", "prototype"]);
    assert.equal(v.memberDesc, undefined);
    assert.equal(v.ctorType, "function");
    assert.equal(v.sendType, "function");
    assert.equal(v.sym, "undefined,undefined,undefined");
    assert.equal(v.private, "undefined,undefined");
    assert.equal(v.str, "THROW TypeError", "Function.prototype.toString on a member did not throw");
    assert.equal(v.mlStr, "THROW TypeError");
    assert.equal(v.protoWalk, "apply,arguments,bind,call,caller,columnNumber,constructor,fileName,length,lineNumber,name,toString");
    assert.equal(v.ctorRealm, true);
    assert.equal(v.callCtor, "undefined:undefined:undefined", "the prototype chain reached a host binding");
    assert.equal(v.memberCtor, "wire-answer", "calling the member's constructor did not go out as a wire call");
    assert.equal(v.afterCtorSend, "undefined");
    // Every property read above stayed in the realm: only the one call went out, as a plain member name.
    assert.deepEqual(sent.map((x) => x.call), ["config.constructor"]);
    assert.deepEqual(sent[0].args, ["return typeof send"]);
    assert.equal(sent.length, 1);
});

// --- `/files/` bytes refusal before any read ---

test("RED TEAM: a JS cell's ml.table bytes answer is Absent before any read for variant data shapes too", async () => {
    const shapes = [
        { kind: "value" },
        { kind: "value", key: "tbl-9", raw: true, delimiter: ",", header: true },
        { kind: "file" },
        { kind: "file", path: "/files/a.parquet", raw: true, delimiter: ";", header: false },
        { kind: "value", key: "tbl-10", source: { label: "s" } },
    ];
    for (const [i, data] of shapes.entries()) {
        sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, value: { data, source: { label: "s" } } } : undefined;
        const client = `rtml-tb-var-${i}`;
        let js;
        try {
            js = await jsCell(`rtml-tb-var-run-${i}`, client);
            const before = sentToWorker.length;
            js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "table", args: ["s"] } });
            await tick(); await tick();
            const after = sentToWorker.slice(before).map((m) => m.type);
            assert.deepEqual(after, ["ML_CALL"], `shape ${JSON.stringify(data)}: a read left the document`);
            const posted = js.w.posts.at(-1);
            assert.deepEqual(posted.mlAnswer, { seq: 1, answer: { seq: 1, error: { code: "Absent", message: H.JS_TABLE_BYTES } } });
            assert.equal("buffer" in posted.mlAnswer, false, "bytes were posted beside the answer");
        } finally { sendReply = () => undefined; await cleanupJs(js); }
    }
});

test("RED TEAM: a JS cell's ml.table answer of bytes that arrives after an ask is Absent before any read", async () => {
    for (const data of [{ kind: "value", key: "tbl-1", label: "t" }, { kind: "file", path: "/files/a.parquet" }]) {
        sendReply = (m) => m.type === "ML_CALL" ? { seq: m.seq, ask: {} } : undefined;
        const client = `rtml-tb-ask-${data.kind}`;
        let js;
        try {
            js = await jsCell(`rtml-tb-ask-run-${data.kind}`, client);
            js.w.reply({ id: js.post.id, mlCall: { seq: 1, call: "table", args: ["s"] } });
            await tick();
            const before = sentToWorker.length;
            assert.deepEqual(await send({ type: "ML_ANSWER", client, answer: { seq: 1, value: { data, source: { label: "s" } } } }), { ok: true });
            await tick(); await tick();
            const after = sentToWorker.slice(before).map((m) => m.type);
            assert.deepEqual(after, [], `${data.kind}: a late bytes answer read or sent something`);
            const posted = js.w.posts.at(-1);
            assert.deepEqual(posted.mlAnswer, { seq: 1, answer: { seq: 1, error: { code: "Absent", message: H.JS_TABLE_BYTES } } });
            assert.equal("buffer" in posted.mlAnswer, false);
        } finally { sendReply = () => undefined; await cleanupJs(js); }
    }
});

// --- START_FAILED never carries the loader's error ---

test("RED TEAM: a loader failure ends the cell with the fixed START_FAILED sentence and no loader text, and the next cell loads again", async () => {
    const CANARY1 = "rt-canary-dir-one", CANARY2 = "rt-canary-dir-two";
    const saved = new Map();
    for (const k of ["self", "location", "postMessage", "fetch", "onmessage"]) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    const posted = [], errs = [];
    const origError = console.error;
    try {
        console.error = (...a) => { errs.push(a.map((x) => x instanceof Error ? (x.stack ?? x.message) : String(x)).join(" ")); };
        globalThis.self = globalThis;
        const loc = { href: `http://127.0.0.1:9/${CANARY1}/js-worker.js` };
        globalThis.location = loc;
        globalThis.postMessage = (m) => { posted.push(m); };
        globalThis.fetch = async () => { throw new Error(`fetch ${CANARY1} failed`); };
        await import("../src/js-sandbox/js-worker.ts");
        await globalThis.onmessage({ data: { id: 51, script: "console.log('RAN'); return 1" } });
        assert.equal(posted.length, 1);
        const m = posted[0];
        assert.deepEqual(
            { id: m.id, ok: m.ok, stop: m.stop, message: m.message, logs: m.logs, droppedLogChars: m.droppedLogChars, broken: m.broken },
            { id: 51, ok: false, stop: "threw", message: START_FAILED, logs: [], droppedLogChars: 0, broken: true },
        );
        assert.ok(!JSON.stringify(m).includes(CANARY1), "the loader's path crossed into the outcome");
        assert.ok(errs.some((e) => e.includes(CANARY1)), "the loader's own console kept the cause");

        // The engine promise was cleared: the next cell attempts a fresh load (not the cached failed one) and still gets the fixed text.
        errs.length = 0;
        posted.length = 0;
        loc.href = `http://127.0.0.1:9/${CANARY2}/js-worker.js`;
        await globalThis.onmessage({ data: { id: 52, script: "return 2" } });
        assert.equal(posted.length, 1);
        assert.equal(posted[0].message, START_FAILED);
        assert.equal(posted[0].broken, true);
        assert.ok(errs.some((e) => e.includes(CANARY2)), "the next cell reused the failed engine promise instead of loading anew");
        assert.ok(!errs.some((e) => e.includes(CANARY1)), "the second load reported the first error");
    } finally {
        console.error = origError;
        for (const [k, d] of saved) {
            if (d) Object.defineProperty(globalThis, k, d);
            else { try { delete globalThis[k]; } catch { /* not configurable */ } }
        }
    }
});
