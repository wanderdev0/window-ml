// ml-wire-harness.mjs — a worker-built run whose python_exec cell is a fake wire client, for the `ml` wire's tests.

// The built worker in node:vm (tests/helpers.js `loadBackground`). The run's model calls fetch_url (a capture to point
// at), then python_exec; the fake offscreen document receives the PY_RUN with its wire client and, while the cell
// "runs", plays `cell(wire, bg)`, whose calls go to the worker as the real offscreen document's would.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
// The CommonJS build, so its key range matches the one helpers.js puts in the realm.
const { IDBFactory } = require("fake-indexeddb");

export const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const tick = () => new Promise((r) => setTimeout(r, 0));
/** The id a run gets when `approveRun` is given. */
export const APPROVED_RUN_ID = "5a".repeat(16);

export const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
/** The browser's facts for a message from the extension's offscreen document. */
export const OFFSCREEN = Object.freeze({ id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" });
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true };
export const DATA_URL = "https://data.example/report.csv";

/**
 * Run a worker-built run whose python_exec cell plays `cell`.
 * @param cell `(wire, bg, msg) => Promise<void>`: the cell's body, given the PY_RUN's `wire`, the worker and the PY_RUN
 *   itself (its `cell` id is what a leased cell's PY_STARTED names)
 * @param opts `pyAnswer(msg)`: what the offscreen document answers the PY_RUN with (default a value "cell ran"); `body`: what fetch_url reads at `url` (or `bodies`, by URL); `mode`: python_exec's mode; `files`: what the
 *   person attached (a run that holds them as `@file:` pointers); `siteGate: false`
 *   approves every page; `calls`: the model's tool calls in order, in place of fetch_url then python_exec; `local` seeds
 *   `chrome.storage.local` (e.g. `ml_site_selfapprove` so a page-started PYTHON_EXEC is allowed to run); `store`: give
 *   the worker a value store (a `fake-indexeddb` database), with `budgetMB` as its budget; `idb` shares one store across
 *   two `wireRun`s (a cross-run read); `pageAnswer` is what the page's `RUN_TOOL_IN_PAGE` answers; `configExtra` goes
 *   over the config (ml.sh's settings), `onNative` is a fake process host (tests/fake-native-host.mjs), and
 *   `onStep(bg, event)` sees each step event on the run's tab (a nested ask arrives this way); `beforeModel(n, bg)` is
 *   awaited before the model's `n`th answer (from 0), so the turn stays live while it runs; `respond(fetchCall)` answers
 *   a fetch first when it returns a response (a server's tool endpoints); `openTabs` is the browser's tab list, which a
 *   row may empty to close the run's tab; `keep` saves the session, so a second worker over the same `idb` lists it; `onDebuggerCommand(method, params)` scripts the
 *   debugger (an isolated exec held on its `Runtime.evaluate`);
 *   `approveRun` a start approval record (sw-start-approval.ts `StartApproval`) for the run, whose id the worker then mints
 *   as `"5a" x 16` (`APPROVED_RUN_ID`), so the run is one a site started and `dropRevoked` can reach it;
 *   `stopped()` true once the row has stopped the run: its model is never called again, so there is no last call to wait for
 *   `stream` starts the run with live output on, as a surface that shows it does; the row answers the model itself then (`respond`)
 *   `answer` gives the run the answer tool, which no surface does by itself
 *   `cellsInside`: the sandbox runs every cell inside the read-only dialect, so none reaches the gate; a function `(bg)`
 *   is awaited before the sandbox answers that it can (the probe the first cell waits on).
 *   `insideAnswer(msg)`: what the sandbox answers a try of a cell inside the dialect with, the probe having passed; the cell is not played
 * @returns the worker, the PY_RUN messages, the tool results the model was last handed, every model call's messages in
 *   order (`asked`), and the run's hash
 */
export async function wireRun(cell, { body = "region,total\nnorth,12\nsouth,30\n", bodies = {}, mode = "readonly", url = DATA_URL, siteGate = true, calls: script, local, store = false, budgetMB, idb, pageAnswer, configExtra = {}, onNative, onStep, dialectInside, cellsInside = false, insideAnswer, onPyDelete, files, onEvent, beforeModel, respond, stopped, stream = false, openTabs = [SITE], keep = false, pyAnswer, onDebuggerCommand, holdGates, approveRun, answer } = {}) {
    let turns = 0;
    const pyRuns = [];
    const calls = script ?? [
        { name: "fetch_url", args: { url } },
        { name: "python_exec", args: { code: "print(await ml.config())", mode } },
    ];
    const toolResults = [];
    const asked = [];
    const playCell = async (msg) => {
        if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
        pyRuns.push(plain(msg));
        await cell(plain(msg.wire), bg, plain(msg));
        return pyAnswer ? pyAnswer(plain(msg)) : { ok: true, value: "cell ran", stdout: "" };
    };
    const bg = loadBackground({
        ...(approveRun ? { session: { ml_start_approved: { [approveRun.runId]: approveRun } } } : {}),
        config: { ...config, ...(budgetMB == null ? {} : { valueStoreBudgetMB: budgetMB }), ...configExtra }, siteGate, openTabs, local,
        ...(onNative ? { onNative } : {}),
        ...(onDebuggerCommand ? { onDebuggerCommand } : {}),
        ...(dialectInside ? { dialectInside } : {}),
        ...(onPyDelete ? { onPyDelete } : {}),
        ...(store || idb ? { indexedDB: idb ?? new IDBFactory() } : {}),
        onFetch: async (c) => {
            const own = respond ? await respond(c) : undefined;
            if (own) return own;
            if (c.url in bodies) return new Response(bodies[c.url], { status: 200, headers: { "content-type": "text/plain" } });
            if (c.url === url) return new Response(body, { status: 200, headers: { "content-type": "text/plain" } });
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }, { id: "other-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const n = turns++;
            if (beforeModel) await beforeModel(n, bg);
            asked.push(plain(c.body?.messages ?? []));
            toolResults.splice(0, Infinity, ...(c.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)));
            return n < calls.length
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: calls[n].name, arguments: JSON.stringify(calls[n].args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: playCell,
        ...(insideAnswer ? { pyInside: async (msg) => msg.code === "pass" ? { ok: true, value: null, stdout: "" } : insideAnswer(plain(msg)) } : {}),
        ...(cellsInside ? { pyInside: async (msg) => {
            if (msg.code !== "pass") return playCell(msg);
            if (typeof cellsInside === "function") await cellsInside(bg);
            return { ok: true, value: null, stdout: "" };
        } } : {}),
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval && !holdGates?.(msg.event)) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-step") await onStep?.(bg, msg.event);
            if (msg.type === "ML_DEBUG_TO_PAGE") onEvent?.(msg.event);
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return pageAnswer ? await pageAnswer(msg, bg) : { result: "" };
        },
    });
    // `approveRun`: the start approval a page-started run carries (sw-start-approval.ts, seeded at load), which a run the worker built for the person has none of; the
    // minted id is fixed to the record's so a site that loses the agent level during the turn reaches `dropRevoked`.
    if (approveRun) {
        const real = bg.context.crypto;
        bg.context.crypto = { getRandomValues: (b) => { if (b.length === 16) { b.fill(0x5a); return b; } return real.getRandomValues(b); }, randomUUID: () => real.randomUUID(), subtle: real.subtle };
    }
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "read the report", surface: "hud", ...(stream ? { stream: true } : {}), ...(files ? { files } : {}) }, keep || answer ? { ...(keep ? { keep: true } : {}), ...(answer ? { answer: true } : {}) } : undefined);
    for (let i = 0; i < 3000 && turns <= calls.length && !stopped?.(); i++) await tick();
    await new Promise((r) => setTimeout(r, 20));
    return { bg, pyRuns, toolResults, asked, hash };
}

let seq = 0;
/**
 * Send one wire call to the worker, as a client would.
 * @param bg the worker
 * @param wire the PY_RUN's `{ client, run }`
 * @param call the member
 * @param args its arguments
 * @param over `sender` (default the offscreen document) and fields to put over the request
 * @returns the answer, as plain data
 */
export async function wireCall(bg, wire, call, args = [], { sender = OFFSCREEN, ...over } = {}) {
    const req = { type: "ML_CALL", client: wire?.client, run: wire?.run ?? null, seq: ++seq, call, args, ...over };
    return plain(await bg.send(req, { ...sender }));
}
