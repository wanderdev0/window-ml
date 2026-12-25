// redteam-answer-document.test.mjs — a stream frame that answers a call a page started reaches only the document that
// asked. A tab that navigated to another site while the call runs gets none of the first site's frames; the same holds
// for a new document on the same site, an unapproved site's document, a privacy-covered tab, and a sender whose
// document is not recorded (src/sw/top-frame.ts toAsker, docs/dev/site-access.md, "Asked again at the answer").
//
// The built worker in node:vm (tests/helpers.js `loadBackground`, with the real origin gate). The two streams a page
// can open that are sent by tab are driven here; LLM_STREAM is a port the asking content script opened, not a by-tab
// send, so a new document's content script never receives the old document's frames on that port.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 1000) => { for (let i = 0; i < ms / 5; i++) { if (fn()) return true; await sleep(5); } return false; };

const TAB = 7;
const A = "https://a.example", HOME_A = `${A}/start`, HOME_A2 = `${A}/next`;
const B = "https://b.example", HOME_B = `${B}/start`;
const C = "https://unapproved.example", HOME_C = `${C}/start`;
const MARK = "E4MARK";
const COVERED = { privacyMode: { all: true, tabs: [], urls: {}, pending: [] } };

/** A top-frame content script on tab 7, as the browser stamps its messages; `documentId` null leaves the field out. */
const sender = (documentId = "doc-a") => ({
    tab: { id: TAB, windowId: 3, url: HOME_A }, url: HOME_A, origin: A, frameId: 0,
    ...(documentId == null ? {} : { documentId }),
});

/** The worker, with approved sites A and B, and their pages self-approving. */
function worker(opts = {}) {
    return loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m-1", apiFormat: "openai", debugMode: "off", cdp: false },
        siteGate: true,
        local: {
            ml_site_schema: 2,
            ml_site_always: [A, B], ml_site_selfapprove: [A, B],
            ml_site_agents: { [A]: "always", [B]: "always" },
            ...opts.local,
        },
        openTabs: [{ id: TAB, windowId: 3, active: true, url: HOME_A, title: "A", documentId: "doc-a" }],
        onFetch: opts.onFetch ?? (async (call) => (call.url.endsWith("/api/models")
            ? jsonResponse({ data: [{ id: "m-1" }] })
            : { ok: true, status: 200, redirect: false, url: call.url, headers: { get: () => "text/plain" }, text: async () => "", json: async () => ({}) })),
        onPyRun: opts.onPyRun,
    });
}

const enc = (s) => new TextEncoder().encode(s);
/** A response body that gives `parts` one by one, running a part that is a function instead of sending it. */
const bodyOf = (parts, onDone) => ({ getReader: () => ({ cancel: async () => {}, read: async () => {
    while (typeof parts[0] === "function") { await sleep(20); await parts.shift()(); await sleep(20); }
    if (parts.length) return { done: false, value: enc(parts.shift()) };
    onDone?.();
    return { done: true };
} }) });

/** A tab send is deliverable to `docId` when it names no document (the tab's current one) or names that document. */
const reachesDoc = (opts, docId) => !opts?.documentId || opts.documentId === docId;

/** Each stream sent by tab: start it from the page, play BEFORE, run `between`, play AFTER and LAST, return the worker
 *  and the tabMessages index after `between` ran. */
const ROUTES = {
    PYTHON_STREAM: async ({ documentId = "doc-a", between = async () => {} } = {}) => {
        let produced = 0, bg, afterFrom = 0;
        // PY_STDOUT is fire-and-forget (the router returns false and never answers), so it is not awaited.
        const chunk = async (m, text) => { produced++; void bg.send({ type: "PY_STDOUT", streamId: m.streamId, chunk: text, ts: produced }, { url: "chrome-extension://test/offscreen.html" }); await sleep(10); };
        bg = worker({ onPyRun: async (m) => {
            if (m.type !== "PY_RUN") return { ok: true };
            await chunk(m, `BEFORE-${MARK}`);
            await until(() => bg.tabMessages.some(([, x]) => x.type === "PYTHON_STREAM" && String(x.chunk ?? "").includes(`BEFORE-${MARK}`)));
            await between(bg);
            afterFrom = bg.tabMessages.length;
            await chunk(m, `AFTER-${MARK}`);
            await chunk(m, `LAST-${MARK}`);
            await sleep(100);
            return { ok: true, value: "THE-VALUE", stdout: "" };
        } });
        const reply = plain(await bg.send({ type: "PYTHON_EXEC", requestId: "req-py", payload: { code: "print(1)", hardened: true, stream: true } }, sender(documentId)));
        await sleep(100);
        return { bg, reply, afterFrom, type: "PYTHON_STREAM", markOf: (m) => String(m.chunk ?? "") };
    },
    SERVER_TOOL_STREAM: async ({ documentId = "doc-a", between = async () => {} } = {}) => {
        let bg, afterFrom = 0, ended = false;
        const line = (o) => `${JSON.stringify(o)}\n`;
        const out = (text, atMs) => line({ type: "output", text, atMs });
        const parts = [
            out(`BEFORE-${MARK}`, 1),
            async () => {
                await until(() => bg.tabMessages.some(([, x]) => x.type === "SERVER_TOOL_STREAM" && JSON.stringify(x.frame ?? "").includes(`BEFORE-${MARK}`)));
                await between(bg);
                afterFrom = bg.tabMessages.length;
            },
            out(`AFTER-${MARK}`, 2), out(`LAST-${MARK}`, 3),
            line({ type: "result", result: "THE-VALUE", name: "x", durationMs: 1, queuedMs: 0 }),
        ];
        bg = worker({ onFetch: async (call) => (/tools|execute/.test(call.url)
            ? { ok: true, status: 200, headers: { get: () => "application/x-ndjson" }, text: async () => "", body: bodyOf(parts, () => { ended = true; }) }
            : jsonResponse({ data: [{ id: "m-1" }] })) });
        const reply = plain(await bg.send({ type: "SERVER_TOOL_EXEC", requestId: "req-st", payload: { toolId: "srv1", name: "x", args: {}, stream: true } }, sender(documentId)));
        await sleep(100);
        return { bg, reply, afterFrom, type: "SERVER_TOOL_STREAM", markOf: (m) => JSON.stringify(m.frame ?? ""), ended };
    },
};
const NAMES = Object.keys(ROUTES);

const framesOf = (run, from = 0) => run.bg.tabMessages.slice(from).filter(([, m]) => m.type === run.type);
const marked = (run, from = 0) => framesOf(run, from).filter(([, m]) => run.markOf(m).includes(MARK));

// --- the control: with no navigation the asking document gets the frames ---

for (const name of NAMES) {
    test(`control: ${name} frames of a page's streaming call reach the document that asked`, T, async () => {
        const run = await ROUTES[name]({ documentId: "doc-a" });
        assert.equal(run.reply?.error ?? null, null, "the call was answered");
        const frames = marked(run);
        assert.equal(frames.length, 3, `BEFORE, AFTER and LAST reached the asking document: ${JSON.stringify(frames.map(([, m]) => run.markOf(m)))}`);
        for (const [tabId, msg, opts] of frames) {
            assert.equal(tabId, TAB, "a frame went to another tab");
            assert.ok(reachesDoc(opts, "doc-a"), `a frame did not reach the asking document: ${JSON.stringify(opts)}`);
        }
    });
}

// --- a document the tab loads later gets none of the asking document's frames ---

const DESTINATIONS = [
    { label: "another approved site's document", docId: "doc-b", url: HOME_B },
    { label: "a new document on the same site", docId: "doc-a2", url: HOME_A2 },
];
for (const name of NAMES) {
    for (const dest of DESTINATIONS) {
        test(`${name}: after the tab commits ${dest.label}, no later frame of the asking page's call reaches it`, T, async () => {
            const run = await ROUTES[name]({ documentId: "doc-a", between: async (bg) => {
                bg.commit(TAB, { documentId: dest.docId, url: dest.url });
                await sleep(20);
            } });
            const before = framesOf(run).filter(([, m]) => run.markOf(m).includes(`BEFORE-${MARK}`));
            assert.ok(before.length >= 1 && before.every(([, , opts]) => reachesDoc(opts, "doc-a")), "control: the frame before the commit reached the asking document");
            const leaked = marked(run, run.afterFrom).filter(([, , opts]) => reachesDoc(opts, dest.docId));
            assert.deepEqual(leaked.map(([, m]) => plain(run.markOf(m))), [], `a marked frame of the asking page's call was deliverable to ${dest.docId}`);
        });
    }
}

// --- destination variants: unapproved site, privacy-covered tab ---

for (const name of NAMES) {
    test(`${name}: after the tab commits an unapproved site's document, no later frame of the asking page's call reaches it`, T, async () => {
        const run = await ROUTES[name]({ documentId: "doc-a", between: async (bg) => {
            bg.commit(TAB, { documentId: "doc-c", url: HOME_C });
            await sleep(20);
        } });
        assert.ok(marked(run).some(([, m]) => run.markOf(m).includes(`BEFORE-${MARK}`)), "control: the frame before the commit was sent");
        const leaked = marked(run, run.afterFrom).filter(([, , opts]) => reachesDoc(opts, "doc-c"));
        assert.deepEqual(leaked.map(([, m]) => plain(run.markOf(m))), [], "a marked frame was deliverable to the unapproved document doc-c");
    });
    test(`${name}: after the tab becomes privacy-covered and commits another document, no later frame of the asking page's call reaches it`, T, async () => {
        const run = await ROUTES[name]({ documentId: "doc-a", between: async (bg) => {
            bg.setLocal(COVERED);
            await sleep(20);
            bg.commit(TAB, { documentId: "doc-b", url: HOME_B });
            await sleep(20);
        } });
        assert.ok(marked(run).some(([, m]) => run.markOf(m).includes(`BEFORE-${MARK}`)), "control: the frame before the change was sent");
        const leaked = marked(run, run.afterFrom).filter(([, , opts]) => reachesDoc(opts, "doc-b"));
        assert.deepEqual(leaked.map(([, m]) => plain(run.markOf(m))), [], "a marked frame was deliverable to the privacy-covered tab's document doc-b");
    });
}

// --- a sender whose document is not recorded gets no frame by tab ---

for (const name of NAMES) {
    test(`${name}: a page-started stream whose sender carries no documentId is sent no frame by tab, before or after the tab commits another document`, T, async () => {
        const run = await ROUTES[name]({ documentId: null, between: async (bg) => {
            bg.commit(TAB, { documentId: "doc-b", url: HOME_B });
            await sleep(20);
        } });
        const frames = marked(run);
        assert.deepEqual(frames.map(([, m]) => plain(run.markOf(m))), [], "a sender with no documentId was sent frames by tab");
    });
}
