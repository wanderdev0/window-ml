// CELL EDITS ON PY_RUN (src/sw/sw-python.ts `runPython`; FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 2): PY_RUN carries
// `edits: true` only for a cell of a run the worker hosts and gates (workerPython's caller says `edits`); every other caller gets no key.
// The real worker module under a mocked `chrome` that records what the worker asks the offscreen document.
import { test } from "node:test";
import assert from "node:assert/strict";

const EXT = "ext-id";
const sent = [];
const session = {};
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => { sent.push(JSON.parse(JSON.stringify(m))); return { ok: true, stdout: "" }; },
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
