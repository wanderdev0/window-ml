// worker-vision-unreachable.test.mjs — a worker vision call (look, locate) on a page that cannot be reached: the page's
// layout question fails with delegateSend's PageUnreachable, and the call ends with THAT error, so the run host words it
// as it words a page builtin's (sw-run-host.ts, "could not reach the page to run"). Any other failure of the question is
// still the host's fixed layout sentence. worker-vision-host.ts imports the worker's state, so a minimal `chrome` is
// stood up before it is loaded, as delegate-send-crash.test.mjs does.
import { test } from "node:test";
import assert from "node:assert";

// --- a scripted chrome: the tab is awake on one document, and every send runs `onSend` ---
const area = () => { const m = {}; return { get: async (k) => (typeof k === "string" ? { [k]: m[k] } : { ...m }), set: async (o) => { Object.assign(m, o); }, remove: async () => {} }; };
const ev = () => ({ addListener() {}, removeListener() {} });
let onSend = async () => ({});
globalThis.chrome = {
    storage: { session: area(), local: area(), sync: area() },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: ev(), id: "x" },
    tabs: { get: async () => ({ status: "complete", discarded: false }), sendMessage: (...a) => onSend(...a), reload: async () => {} },
    webNavigation: { onCommitted: ev(), onHistoryStateUpdated: ev(), onReferenceFragmentUpdated: ev(), getFrame: async () => ({ documentId: "doc-1" }) },
};

const { workerVisionHost, onWorkerHost } = await import("../src/sw/worker-vision-host.ts");
const { PageUnreachable, reachabilityNote } = await import("../src/sw/page-reachable.ts");
const { GEOMETRY_UNREACHABLE, GEOMETRY_MOVED } = await import("../src/sw/geometry-check.ts");

/** One vision call whose first layout question is answered by `send`: what `onWorkerHost` gives back, or what it throws. */
async function oneCall(send) {
    onSend = send;
    const host = workerVisionHost("run-x", 5, "doc-1", { opMs: 500 });
    return onWorkerHost(host, () => host.geo.view()).then((r) => ({ r }), (e) => ({ e }));
}

// --- the page cannot be reached: its own error, every state ---

// `asleep` is left out: delegateSend reloads a discarded tab and sends again, so the question is answered or fails as
// one of these.
for (const state of ["crashed", "gone", "busy", "silent", "unadopted"]) {
    test(`a layout question that meets PageUnreachable("${state}") ends the call with that error, its text reachabilityNote's`, async () => {
        const thrown = new PageUnreachable(state, 7000);
        const { r, e } = await oneCall(async () => { throw thrown; });
        assert.equal(r, undefined, `no refusal sentence: ${r}`);
        assert.equal(e, thrown, "the same error, for the run host to word as a page builtin's");
        assert.equal(e.message, reachabilityNote(state, 7000));
    });
}

// --- a body that catches the error itself, and two questions that fail at once ---

test("a body that catches the PageUnreachable its question met and returns normally still ends the call with that error", async () => {
    // The legend's body swallows a failed question and returns half a result; the host's record of the unreachable page wins.
    const thrown = new PageUnreachable("gone", 0);
    onSend = async () => { throw thrown; };
    const host = workerVisionHost("run-x", 5, "doc-1", { opMs: 500 });
    const out = await onWorkerHost(host, async () => { await host.geo.view().catch(() => {}); return "half a result"; }).then((r) => ({ r }), (e) => ({ e }));
    assert.equal(out.r, undefined, `the body's result or a refusal came back: ${out.r}`);
    assert.equal(out.e, thrown);
});

test("two questions in flight that meet different PageUnreachable states: the first to fail is the answer", async () => {
    // A question asked after the first failure is refused before it is sent, so two reasons meet only questions already
    // in flight together. The first failure is what the page's state was when the call was first refused.
    const busy = new PageUnreachable("busy", 7000), gone = new PageUnreachable("gone", 0);
    let k = 0;
    onSend = (_tab, msg) => {
        if (msg?.type !== "RUN_TOOL_IN_PAGE") return Promise.resolve({});
        const [err, ms] = ++k === 1 ? [busy, 5] : [gone, 40];
        return new Promise((_, rej) => setTimeout(() => rej(err), ms));
    };
    const host = workerVisionHost("run-x", 5, "doc-1", { opMs: 500 });
    const out = await onWorkerHost(host, () => Promise.allSettled([host.geo.view(), host.geo.view()])).then((r) => ({ r }), (e) => ({ e }));
    assert.equal(k, 2, "both questions were sent");
    assert.equal(out.e, busy, `the first failure, not the last: ${out.e?.message ?? out.r}`);
});

// --- any other failure: the host's fixed sentence, as before ---

test("a layout question that fails another way is still refused with the fixed sentence, never the error's own words", async () => {
    const { r, e } = await oneCall(async () => { throw new Error("SECRET page words"); });
    assert.equal(e, undefined);
    assert.ok(r === GEOMETRY_UNREACHABLE || r === GEOMETRY_MOVED, String(r));
    assert.doesNotMatch(String(r), /SECRET/);
});

// --- what the call had spent when it failed ---

test("a call that asked its reader and then could not reach the page: the spend is passed on, since no report carries it", async () => {
    const { runOnWorkerVision } = await import("../src/sw/worker-look.ts");
    const realFetch = globalThis.fetch, late = [];
    await chrome.storage.sync.set({ chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "vl", apiFormat: "openai" });
    globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: "seen" } }], usage: { prompt_tokens: 700, completion_tokens: 30, total_tokens: 730 } }), { headers: { "content-type": "application/json" } });
    try {
        const thrown = new PageUnreachable("gone", 0);
        onSend = async () => { throw thrown; };
        const build = (host) => ({ name: "look", description: "", parameters: { type: "object", properties: {} }, run: async () => {
            await host.chat("what", { images: [], model: "vl", maxTokens: 8, numCtx: null });
            await host.geo.view(); return "never";
        } });
        await assert.rejects(runOnWorkerVision("run-spent", 5, "doc-1", {}, build, () => "https://site.example/", { opMs: 500, late: (s) => late.push([s.prompt, s.completion, s.calls]) }), (e) => e === thrown);
        assert.deepEqual(late, [[700, 30, 1]]);
    } finally { globalThis.fetch = realFetch; }
});
