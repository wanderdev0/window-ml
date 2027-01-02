// page-message-senders.test.mjs — the sidebar's message listeners act on the extension's own worker's message, and on no
// message from a tab or from another extension.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><div id=root></div>", { pretendToBeVisual: true });
for (const k of ["window", "document", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "CustomEvent", "ResizeObserver", "MutationObserver", "getComputedStyle"]) {
    if (dom.window[k] !== undefined) try { globalThis[k] = dom.window[k]; } catch { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true }); }
}
/** Every listener added to `runtime.onMessage` and not removed, and every message sent to the worker. */
const listeners = [], sent = [];
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, getURL: (p = "") => `chrome-extension://test/${p}`,
        sendMessage: (m) => { sent.push(m); return Promise.resolve(); },
        onMessage: { addListener: (f) => listeners.push(f), removeListener: (f) => { const i = listeners.indexOf(f); if (i >= 0) listeners.splice(i, 1); } },
    },
    storage: { local: { get: async () => ({}), set() {} }, onChanged: { addListener() {} } },
};
const { POLICIES_CHANGED } = await import("../src/policies-changed.ts");
const { onPoliciesChanged } = await import("../src/sidebar/session-policies.ts");
const store = await import("../src/sidebar/store.ts");
const { PythonBench } = await import("../src/sidebar/vram-bench.tsx");
await import("../src/sidebar/input-mark.ts");
const { render, h } = createRequire(import.meta.url)("preact");

const WORKER = { id: "test", url: "chrome-extension://test/background.js" };
const OTHERS = [
    ["a tab", { id: "test", url: "https://page.test/", tab: { id: 7, url: "https://page.test/" }, frameId: 0 }],
    ["another extension", { id: "other", url: "chrome-extension://other/background.js" }],
    ["another extension in a tab", { id: "other", url: "https://page.test/", tab: { id: 7, url: "https://page.test/" }, frameId: 0 }],
];
/** Deliver `message` to every listener as `sender`, as the browser would: what was answered, and whether an answer was promised. */
function deliver(message, sender) {
    const out = { answers: [], open: false };
    for (const f of [...listeners]) if (f(message, sender, (a) => out.answers.push(a)) === true) out.open = true;
    return out;
}
const NOTHING = { answers: [], open: false };

// --- the worker's message alone is acted on ---

test("INPUT_MARK: the worker's mark is answered; one from a tab or from another extension is not", () => {
    const back = () => sent.filter((m) => m.type === "INPUT_BACK").map((m) => m.id);
    for (const [name, sender] of OTHERS) {
        assert.deepEqual(deliver({ type: "INPUT_MARK", id: "m-other" }, sender), NOTHING, name);
        assert.deepEqual(back(), [], name);
    }
    deliver({ type: "INPUT_MARK", id: "m-worker" }, WORKER);
    assert.deepEqual(back(), ["m-worker"]);
});

test("POLICIES_CHANGED: a page reads again on the worker's signal; not on one from a tab or from another extension", () => {
    let reads = 0;
    const off = onPoliciesChanged(() => { reads++; });
    try {
        for (const [name, sender] of OTHERS) {
            assert.deepEqual(deliver({ type: POLICIES_CHANGED }, sender), NOTHING, name);
            assert.equal(reads, 0, name);
        }
        deliver({ type: POLICIES_CHANGED }, WORKER);
        assert.equal(reads, 1);
        deliver({ type: "SOMETHING_ELSE" }, WORKER);
        assert.equal(reads, 1, "and on that signal only");
    } finally { off(); }
    deliver({ type: POLICIES_CHANGED }, WORKER);
    assert.equal(reads, 1, "and none after the page stops listening");
});

test("PYTHON_STREAM: the bench shows the worker's output for its run; none from a tab or from another extension", async () => {
    store.benchCode.value = "print('hi')"; store.benchResult.value = null; store.benchRunning.value = false;
    const root = dom.window.document.getElementById("root");
    render(h(PythonBench, {}), root);
    await new Promise((r) => setTimeout(r, 30));
    root.querySelector(".bench-play").click();
    const run = sent.find((m) => m.type === "PYTHON_EXEC");
    assert.ok(run?.requestId, "the bench asked the worker for a run");
    assert.equal(run.payload.stream, true, "and listens for its output");
    for (const [name, sender] of OTHERS) {
        assert.deepEqual(deliver({ type: "PYTHON_STREAM", requestId: run.requestId, chunk: "other\n", ts: 1 }, sender), NOTHING, name);
        assert.equal(store.benchLive.value, null, name);
    }
    deliver({ type: "PYTHON_STREAM", requestId: run.requestId, chunk: "hi\n", ts: 2 }, WORKER);
    assert.deepEqual(store.benchLive.value, { text: "hi\n", marks: [[0, 2]] });
    render(null, root);
});
