// redteam-dynamic-tool-error-cap.test.mjs — a server tool's error text, cut at 500 for the ask's outcome
// (src/sw/sw-ml-dynamic.ts) and given to noteAskOutcome (src/sw/sw-asks.ts), which the run host scrubs with forStored.
//
// The property: no reader of the step's ask outcome (the card, both exports, a run) gets the first part of a
// registered value divided by that cut. The ask is hosted as the run host hosts it (`keep: forStored`); the outcome is
// read both from the emitted step event and from stepAsks. Every row keeps a positive control: a value whole inside
// the 500 leaves the marker in the outcome, so "kept nothing" fails too.
//
// testslot.box never
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

// Generated, lowercase hex only, so the filler (uppercase X) and every marker are distinguishable from any part of it.
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const MARK = `[REDACTED:${NAME}]`;
const T = { timeout: 30000 };

/** The stored settings `chrome.storage.sync` answers over the defaults: the server. */
const SYNC = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" };
/** The registered value the rows read: a value the person registered as a secret (sw-secret-registry.ts). */
const LOCAL = { ml_secret_registry: [{ name: NAME, value: VALUE }] };

globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => undefined },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS" } },
    webRequest: { onHeadersReceived: { addListener() {} } },
    webNavigation: { getFrame: async () => ({ documentId: "doc-7", url: "https://site.example/report" }) },
    storage: {
        local: {
            get: async (k) => {
                if (k == null) return { ...LOCAL };
                if (typeof k === "string") return k in LOCAL ? { [k]: LOCAL[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in LOCAL).map((x) => [x, LOCAL[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in LOCAL ? LOCAL[x] : d]));
            },
            set: async () => {}, remove: async () => {},
        },
        sync: { get: async (d) => ({ ...(d ?? {}), ...SYNC }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};

/** The bundles the server lists: `srv1` the run is given. */
const BUNDLES = [
    { id: "srv1", name: "Search", description: "", functions: [
        { name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } },
    ] },
];
/** What the server's function answers; a function returns `{ result }` or `{ error }`. */
let answer = () => ({ result: "R" });
globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(url);
    if (m) {
        const body = JSON.parse(String(init?.body ?? "null"));
        return new Response(JSON.stringify({ tool_id: decodeURIComponent(m[1]), name: body.name, ...answer(body) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
};

const { dynamicToolCall } = await import("../src/sw/sw-ml-dynamic.ts");
const { hostAsks, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runControllers, turnByRun, workerRunsStarting, bgRuns } = await import("../src/sw/sw-runs.ts");
const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");
const { forStored } = await import("../src/sw/sw-scrub.ts");

const SEQ = 4;
const TAB = "https://site.example/report";
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let n = 0;

/** A run the worker built, given `srv1`, its server tools registered, its asks hosted with the stored scrub as the
 *  run host hosts them; `emitted` holds every step emit the asks make. */
function run() {
    const runId = `dyn-cap-run-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {}, payload: { runId, tools: [], builtBy: "worker", functionSurface: true } }));
    workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl(TAB), BUNDLES, ["srv1"], []), { model: null, driverSees: false, visionModel: null });
    const emitted = [];
    const unhost = hostAsks({
        runId, unattended: false, routing: "ui", signal: ctl.signal, keep: forStored,
        emit: (seq, asks, live) => { emitted.push({ seq, asks, live }); },
        stepOf: () => 1, running: () => true, waitMs: 5000,
    });
    const ctx = (over = {}) => ({ runId, step: { seq: SEQ }, charge: () => {}, ...over });
    const close = () => { unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); bgRuns.delete(runId); delete LOCAL[`ml_bgrun_${runId}`]; dropLocalTools(runId); };
    return { runId, ctx, emitted, close };
}

/** Answer the next card this run raises: `approved`. Throws when none comes. */
async function answerCard(runId, approved) {
    for (let i = 0; i < 400; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return resolveApproval(k, { approved, source: "user" });
        await tick(5);
    }
    throw new Error("no card was raised");
}
/** Call and capture the WireError as `{ code, message }`. */
const outcome = (p) => p.then((value) => ({ value }), (e) => ({ code: e.code, message: e.message }));
/** Whether `text` holds any part (four characters or more) of `value`. */
function carriesPart(text, value = VALUE) {
    const s = String(text ?? "");
    for (let i = 0; i + 4 <= value.length; i++) if (s.includes(value.slice(i, i + 4))) return true;
    return false;
}
/** The allowed ask's kept outcome error, as both a reader of the emitted event and stepAsks see it. */
function outcomeErrors(r) {
    const fromStep = stepAsks(r.runId, SEQ).filter((a) => a.outcome).map((a) => a.outcome.server?.error);
    const fromEmit = r.emitted.flatMap((e) => e.asks).filter((a) => a.outcome).map((a) => a.outcome.server?.error);
    return [...fromStep, ...fromEmit].filter((x) => typeof x === "string");
}

// --- a server tool's error at 500, kept on its ask ---

test("a server tool's error whose text the 500 cut divides a registered value keeps no part of the value on the ask's outcome", T, async () => {
    answer = () => ({ error: `${"X".repeat(495)}${VALUE} END` });
    const r = run();
    try {
        const p = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "x" }]));
        await answerCard(r.runId, true);
        const o = await p;
        assert.equal(o.code, "Failed", JSON.stringify(o));
        const errs = outcomeErrors(r);
        assert.ok(errs.length > 0, "the allowed call kept its outcome");
        for (const e of errs) {
            assert.equal(carriesPart(e), false, `no part of the value is on the ask's outcome: ${JSON.stringify(e)}`);
        }
    } finally { answer = () => ({ result: "R" }); r.close(); }
});
test("control: a server tool's error holding a registered value whole inside the 500 keeps the marker on the ask's outcome", T, async () => {
    answer = () => ({ error: `${"X".repeat(100)}${VALUE} END` });
    const r = run();
    try {
        const p = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "x" }]));
        await answerCard(r.runId, true);
        const o = await p;
        assert.equal(o.code, "Failed", JSON.stringify(o));
        const errs = outcomeErrors(r);
        assert.ok(errs.length > 0, "the allowed call kept its outcome");
        for (const e of errs) {
            assert.equal(carriesPart(e), false, "no part of the value is on the ask's outcome");
            assert.ok(e.includes(MARK), `the value whole inside the 500 is the marker: ${JSON.stringify(e)}`);
            assert.ok(e.startsWith("X".repeat(100)), "the rest of the error text is kept");
        }
    } finally { answer = () => ({ result: "R" }); r.close(); }
});

