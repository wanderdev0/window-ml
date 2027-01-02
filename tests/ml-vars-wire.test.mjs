// ml-vars-wire.test.mjs — `ml.vars` over the `ml` wire (src/sw/sw-ml-wire.ts): who has the members, what crosses as
// bytes and what as data, and where read-only code's changes wait. What each call says is ml-vars-calls.test.mjs's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
globalThis.indexedDB = new IDBFactory();
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
await import("../src/sw/sw-asks.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");
const { VarsBuffer, commitVars } = await import("../src/sw/sw-ml-vars.ts");
const { varsStore } = await import("../src/sw/sw-values.ts");
const { runInboxes, runControllers, workerRunsStarting } = await import("../src/sw/sw-runs.ts");

let n = 0, seq = 0;
/** A run the worker built, with a live turn. */
function run() {
    const runId = `vars-wire-${++n}`;
    runInboxes.set(runId, { tabId: 1, queue: [] });
    runControllers.set(runId, new AbortController());
    workerRunsStarting.add(runId);
    return runId;
}
const open = (runId, over = {}) => openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", ...over });
/** One call, its arguments in wire form, as the offscreen document sends it. */
const call = (runId, c, name, ...args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: c.handle, run: runId, seq: ++seq, call: `vars.${name}`, args }, OFFSCREEN, res)).then((a) => { delete a.seq; return a; });
const DONE = { value: null };

// --- who has the members ---

test("a run the worker built has ml.vars; a page's run, a cell with no run and read-only code whose opener settles nothing read Absent", async () => {
    const r = run();
    assert.deepEqual(await call(r, open(r), "keys"), { value: [] });
    assert.deepEqual(await call(r, open(r, { realm: "readonly", vars: new VarsBuffer() }), "keys"), { value: [] });
    for (const [who, on, c] of [["a page's run", "page-run", open("page-run")], ["no run", null, open(null)], ["read-only with no buffer", r, open(r, { realm: "readonly" })]])
        for (const name of ["get", "set", "keys", "delete"]) assert.equal((await call(on, c, name, "a", 1)).error?.code, "Absent", `${who}, ${name}`);
});

test("the run is the client's: another run's id in the request is refused, and its names are not seen", async () => {
    const a = run(), b = run(), ca = open(a), cb = open(b);
    assert.deepEqual(await call(a, ca, "set", "mine", 1), DONE);
    assert.equal((await call(a, cb, "get", "mine")).error.code, "Refused");
    assert.deepEqual((await call(b, cb, "get", "mine")).error, { code: "NotFound", message: 'ml.vars has no "mine" in this session. Nothing has been set.' });
});

// --- what crosses ---

test("bytes and a dict that looks like them stay apart, both ways", async () => {
    const r = run(), c = open(r);
    const bytes = { $bytes: "AP8H" }, dict = { $: { $bytes: "AP8H" } };
    assert.deepEqual(await call(r, c, "set", "bytes", bytes), DONE);
    assert.deepEqual(await call(r, c, "set", "dict", dict), DONE);
    assert.deepEqual(await call(r, c, "get", "bytes"), { value: bytes });
    assert.deepEqual(await call(r, c, "get", "dict"), { value: dict });
    assert.deepEqual((await varsStore().list(r)).names.map((x) => [x.name, x.kind]).sort(), [["bytes", "bytes"], ["dict", "json"]]);
});

test("nested tag-shaped data comes back as it was; bytes inside a value, bad base64, a handle and a missing value are refused and set nothing", async () => {
    const r = run(), c = open(r);
    const nested = { a: [{ $: { $: { $: { $bytes: "x" } } } }], n: null };
    assert.deepEqual(await call(r, c, "set", "ok", nested), DONE);
    assert.deepEqual(await call(r, c, "get", "ok"), { value: nested });
    const inside = "ml.vars.set: a value cannot have bytes inside it. Set the bytes under a name of their own. Nothing was set.";
    for (const v of [[{ $bytes: "AA==" }], { a: { $bytes: "AA==" } }, { $: { $x: { $bytes: "AA==" } } }, { $bytes: 1 }])
        assert.deepEqual((await call(r, c, "set", "bad", v)).error, { code: "BadRequest", message: inside }, JSON.stringify(v));
    assert.deepEqual((await call(r, c, "set", "bad", { $bytes: "***" })).error, { code: "BadRequest", message: "ml.vars.set: the bytes are not valid base64. Nothing was set." });
    assert.equal((await call(r, c, "set", "bad", { $secret: "token" })).error.code, "SecretHandle");
    assert.deepEqual((await call(r, c, "set", "bad")).error, { code: "BadRequest", message: "ml.vars.set takes a name and a value. Nothing was set." });
    assert.deepEqual(await call(r, c, "keys"), { value: ["ok"] });
});

test("a pipe runs in the worker, and a delete of a name that is not set is not an error", async () => {
    const r = run(), c = open(r);
    await call(r, c, "set", "log", "one\ntwo\nthree");
    assert.deepEqual(await call(r, c, "get", "log", { pipe: "grep t | head 1" }), { value: "two" });
    assert.equal((await call(r, c, "get", "log", { pipe: 7 })).error.code, "BadRequest");
    assert.deepEqual(await call(r, c, "delete", "log"), DONE);
    assert.deepEqual(await call(r, c, "delete", "log"), DONE);
    assert.deepEqual(await call(r, c, "keys"), { value: [] });
});

test("a value past the wire's own cap is answered whole, from Python and from JS", async () => {
    const r = run(), c = open(r), big = "x".repeat(3 << 20);
    await call(r, c, "set", "big", big);
    for (const from of [c, open(r, { lang: "js" })]) assert.equal((await call(r, from, "get", "big")).value, big);
});

// --- read-only code ---

test("read-only code sees its own changes; other code and the store do not, until its opener applies them", async () => {
    const r = run(), full = open(r), vars = new VarsBuffer(), c = open(r, { realm: "readonly", vars });
    await call(r, full, "set", "old", 1);
    assert.deepEqual(await call(r, c, "set", "new", 2), DONE);
    assert.deepEqual(await call(r, c, "delete", "old"), DONE);
    assert.deepEqual(await call(r, c, "keys"), { value: ["new"] });
    assert.deepEqual(await call(r, full, "keys"), { value: ["old"] });
    c.close();
    assert.equal((await call(r, c, "set", "late", 3)).error.code, "Refused");
    await commitVars({ store: varsStore(), run: r }, vars);
    assert.deepEqual(await call(r, full, "keys"), { value: ["new"] });
});

test("approved code writes at once, whatever buffer it was opened with", async () => {
    const r = run(), vars = new VarsBuffer();
    await call(r, open(r, { vars }), "set", "a", 1);
    assert.equal(vars.changes.size, 0);
    assert.deepEqual(await call(r, open(r), "keys"), { value: ["a"] });
});

test("a cell's changes are kept when its turn goes on, and forgotten when a Stop lands right before they are written", async () => {
    const { runPython } = await import("../src/sw/sw-python.ts");
    const send = chrome.runtime.sendMessage;
    try {
        for (const [who, stops, left] of [["the turn goes on", false, ["a"]], ["a Stop after the cell was settled as kept", true, []]]) {
            const r = run();
            let asked = 0, stopped = false, set;
            chrome.runtime.sendMessage = async (m) => {
                if (m?.type !== "PY_RUN") return {};
                set = await call(r, { handle: m.wire.client }, "set", "a", 1);
                return { result: "1" };
            };
            // Asked at the send, then when the cell has answered: the Stop lands just after that second answer.
            const ask = () => { const now = stopped; if (++asked === 2 && stops) queueMicrotask(() => { stopped = true; }); return now; };
            const out = await runPython({ code: "1" }, `req-${r}`, { ownSurface: false, untrusted: async () => false, runGated: true, inside: true, disclose: false, wireRun: r, stopped: ask });
            assert.equal(out.error, undefined, who);
            assert.deepEqual(set, DONE, who);
            assert.equal(stopped, stops, who);
            assert.deepEqual(await call(r, open(r), "keys"), { value: left }, who);
        }
    } finally { chrome.runtime.sendMessage = send; }
});
