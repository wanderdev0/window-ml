// stopped-call-sheet.test.mjs — a Google Sheet approved on a nested ask of a cell whose turn was stopped.

// `ml.table` asks for a Sheet the cell was not approved for and waits (worker-tools.ts `workerTableRead`). A stop can land
// between the answer and what follows it. Each row stops the turn as the answer arrives, then reads what the cell's own
// approval and the run remember, and whether the Sheet was fetched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { workerTableRead } from "../src/sw/worker-tools.ts";
import { clientTurnStopped, TURN_STOPPED } from "../src/sw/sw-call-dispatch.ts";

/** One read of a Sheet that asks, the answer allowed. @returns what is remembered, how many fetches went out, and the read's outcome */
async function readAsked(t, { stop, task }) {
    let fetched = 0;
    const saved = { chrome: globalThis.chrome, fetch: globalThis.fetch };
    t.after(() => { Object.assign(globalThis, saved); });
    // A Sheets read asks privacy mode first, which fails closed with no storage to read.
    globalThis.chrome = { storage: { local: { get: async () => ({}) }, session: { get: async () => ({}) }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } } };
    globalThis.fetch = async () => { fetched++; return new Response("a\n1\n", { headers: { "content-type": "text/csv" } }); };
    const turn = new AbortController(), run = [], pyCall = { sheets: new Set(), code: null, approveSheet: (id) => run.push(id) };
    const client = { run: "r1", turn: turn.signal, ...(task ? { task } : {}) };
    const outcome = await workerTableRead({ tabId: 1, tabUrl: () => "https://site.example/", cache: new Map(), pyCall }, "https://docs.google.com/spreadsheets/d/S1/edit", {}, {
        file: () => ({ error: "no files" }), holds: async () => false, stored: async () => "",
        sheet: async () => { if (stop) turn.abort(); }, stopped: () => clientTurnStopped(client),
    }).then((a) => a.data.rows, (e) => e.message);
    return { cell: [...pyCall.sheets], run, fetched, outcome };
}

// --- a Sheet approved on a nested ask ---

test("control: a cell that is not stopped has its Sheet remembered and read", async (t) => {
    assert.deepEqual(await readAsked(t, { stop: false }), { cell: ["S1"], run: ["S1"], fetched: 1, outcome: [[1]] });
});
test("a stopped cell's Sheet is neither remembered nor read", async (t) => {
    assert.deepEqual(await readAsked(t, { stop: true }), { cell: [], run: [], fetched: 0, outcome: TURN_STOPPED });
});
test("a detached task's cell keeps its Sheet when the turn it came from is stopped", async (t) => {
    assert.deepEqual(await readAsked(t, { stop: true, task: "t1" }), { cell: ["S1"], run: ["S1"], fetched: 1, outcome: [[1]] });
});
