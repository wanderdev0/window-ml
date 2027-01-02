// CELL EDITS ON PY_RUN (src/sw/sw-python.ts `runPython`; FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 2): PY_RUN carries
// `edits: true` only for a cell of a run the worker hosts and gates (workerPython's caller says `edits`); every other caller gets no key.
// The real worker module under a mocked `chrome` that records what the worker asks the offscreen document.
import { test } from "node:test";
import assert from "node:assert/strict";

const EXT = "ext-id";
const sent = [];
const session = {};
/** Called with each message while the worker "waits" on the offscreen document, i.e. while the cell's wire client is still open. */
let whileOpen = null;
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => { sent.push(JSON.parse(JSON.stringify(m))); await whileOpen?.(m); return { ok: true, stdout: "" }; },
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
const { runPython } = await import("../src/sw/sw-python.ts");
const { runJsCell } = await import("../src/sw/sw-js-run.ts");
const { wireClient, openWireClient } = await import("../src/sw/ml-wire-serve.ts");

const caller = (extra = {}) => ({ ownSurface: false, untrusted: async () => false, disclose: false, tabUrl: () => "", ...extra });
const pyRun = async (payload, c) => { const b = sent.length; const r = await runPython(payload, "req", c); return sent.slice(b).find((m) => m.type === "PY_RUN") ?? assert.fail(JSON.stringify(r)); };

// --- edits:true on PY_RUN ---

test("a worker-hosted gated run's cell (wireRun, runGated, edits) sends PY_RUN with edits:true", async () => {
    const m = await pyRun({ code: "1" }, caller({ wireRun: "run-w", runGated: true, pyCodeOk: () => true, edits: true }));
    assert.equal(m.edits, true);
});

test("the same caller without `edits` (pythonDialectReady's) sends PY_RUN with no `edits` key", async () => {
    const m = await pyRun({ code: "1" }, caller({ wireRun: "run-w", runGated: true, pyCodeOk: () => true }));
    assert.equal("edits" in m, false);
});

test("a page-started ml.pythonExec (no runGated, no wireRun) sends no `edits` key, even if the caller object says edits", async () => {
    const m = await pyRun({ code: "1" }, caller({ edits: true }));
    assert.equal("edits" in m, false);
});

test("edits without a wireRun, or without runGated, sends no `edits` key", async () => {
    assert.equal("edits" in await pyRun({ code: "1" }, caller({ runGated: true, pyCodeOk: () => true, edits: true })), false, "no wireRun");
    assert.equal("edits" in await pyRun({ code: "1" }, caller({ wireRun: "run-w", edits: true })), false, "no runGated");
});

test("a code completion (the editor's own request) sends no `edits` key", async () => {
    const m = await pyRun({ code: "x.", complete: { line: 1, column: 2 } }, caller({ ownSurface: true, wireRun: "run-w", runGated: true, edits: true }));
    assert.equal("edits" in m, false);
});

// --- guard: what crosses to a sandbox for a run with no tab carries no `ml.current` and no page URL ---

test("guard: a no-tab sandbox cell and a python_exec cell cross with no ml.current and no page URL, so a later member that adds one meets this row", async () => {
    const SITE = "https://site.example/page";
    const seen = [];
    // Both cells are read while the client is open: it is closed when the cell ends.
    whileOpen = (m) => { if (m?.type === "PY_RUN") seen.push({ kind: "py", msg: JSON.parse(JSON.stringify(m)), url: wireClient(m.wire.client)?.tabUrl() }); };
    try {
        await runPython({ code: "1" }, "req", caller({ wireRun: "run-nt", runGated: true, pyCodeOk: () => true }));
    } finally { whileOpen = null; }
    await runJsCell({ run: "run-nt", script: "return 1" }, {
        open: openWireClient, ensure: async () => {}, forget: () => {},
        send: async (m) => { seen.push({ kind: "js", msg: JSON.parse(JSON.stringify(m)), url: wireClient(m.wire.client)?.tabUrl() }); return { ok: true, value: 1, logs: [], droppedLogChars: 0, broken: false }; },
    });
    assert.deepEqual(seen.map((s) => s.kind), ["py", "js"], "control: both cells were sent to the offscreen document");
    for (const { kind, msg, url } of seen) {
        assert.equal("current" in msg, false, `${kind}: no current key`);
        assert.equal(url, "", `${kind}: the wire client's tab URL is empty`);
        const text = JSON.stringify(msg);
        assert.ok(!text.includes(SITE) && !text.includes("site.example"), `${kind}: no page URL in the message: ${text}`);
        assert.ok(!/current/i.test(Object.keys(msg).join(",")), `${kind}: no current-like key: ${Object.keys(msg)}`);
    }
    assert.deepEqual(Object.keys(seen[1].msg).sort(), ["run", "script", "type", "wire"], "the JS_RUN's keys are exactly these");
    assert.deepEqual(Object.keys(seen[1].msg.wire).sort(), ["client", "keep"], "and its wire carries only the client handle and what the cell may leave running");
    assert.deepEqual(Object.entries(seen[1].msg.wire.keep).map(([k, v]) => [k, typeof v]).sort(), [["capMs", "number"], ["from", "number"]], "which is the cap and the worker's start, two numbers");
});
