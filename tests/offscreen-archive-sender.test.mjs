// offscreen-archive-sender.test.mjs — who the offscreen document relays ARCHIVE_OP for (src/offscreen.ts): the service
// worker's word only (sw-archive.ts), like its neighbours. A message with a tab (a content script, our page in a tab, the
// overlay's frame in a web page) or from another extension starts no archive worker and gets no answer, not even an error.
// The document is imported for real under a mocked `chrome` and a fake `Worker`, as files-sweep-offscreen.test.mjs does.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

// The document arms reap timers on its workers; mocked, so none keeps the process alive.
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

const listeners = [];
const workers = [];
class FakeWorker {
    constructor(url) { this.url = String(url); this.posts = []; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() {}
}
globalThis.Worker = FakeWorker;
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: () => Promise.resolve(undefined),
    },
};
await import("../src/offscreen.ts");

const archiveWorkers = () => workers.filter((w) => w.url.endsWith("/archive-worker.js"));
const archivePosts = () => archiveWorkers().reduce((n, w) => n + w.posts.length, 0);

/** Deliver `msg` from `sender` to every listener: whether any kept the channel open, and every answer it was given. */
function deliver(msg, sender) {
    const answers = [];
    let kept = false;
    for (const fn of listeners) { if (fn(msg, sender, (r) => answers.push(r)) === true) kept = true; }
    return { kept, answers };
}

const OP = { type: "ARCHIVE_OP", op: "list", args: {} };
const T = { timeout: 10000 };

// --- a sender other than the service worker is refused: no archive worker, no post, no answer ---

const REFUSED = [
    ["a content script on a web page", { id: "test", tab: { id: 4, url: "https://evil.example/" }, url: "https://evil.example/", origin: "https://evil.example", frameId: 0 }],
    ["the chat page in a tab", { id: "test", tab: { id: 5, url: "chrome-extension://test/chat.html" }, url: "chrome-extension://test/chat.html", origin: "chrome-extension://test", frameId: 0 }],
    ["the overlay sidebar's frame in a web tab", { id: "test", tab: { id: 6, url: "https://site.example/" }, url: "chrome-extension://test/sidebar.html", origin: "chrome-extension://test", frameId: 3 }],
    ["another extension", { id: "another-extension", url: "chrome-extension://another-extension/background.js", origin: "chrome-extension://another-extension" }],
];

for (const [who, sender] of REFUSED) {
    test(`ARCHIVE_OP from ${who} starts no archive worker, posts nothing and gets no answer`, T, () => {
        // Counted per row: a worker an earlier row wrongly started must not fail this one too.
        const workersBefore = archiveWorkers().length;
        const postsBefore = archivePosts();
        const { kept, answers } = deliver(OP, sender);
        assert.equal(archiveWorkers().length, workersBefore, "a refused message must not START the archive worker");
        assert.equal(archivePosts(), postsBefore, "nor post to one already running");
        assert.equal(kept, false, "no listener keeps the channel open for it");
        assert.deepEqual(answers, [], "no answer and no error: the sender cannot tell a refusal from no listener");
    });
}

// --- the service worker is answered (the controls; they run last, since the first one starts the archive worker) ---

test("ARCHIVE_OP from the service worker is relayed to the archive worker and its reply answered", T, () => {
    const { kept, answers } = deliver(OP, { id: "test", url: "chrome-extension://test/background.js", origin: "chrome-extension://test" });
    assert.equal(kept, true);
    const [w] = archiveWorkers();
    assert.ok(w, "the first worker message starts the archive worker");
    const post = w.posts.at(-1);
    assert.deepEqual({ op: post.op, args: post.args }, { op: "list", args: {} });
    w.onmessage({ data: { id: post.id, ok: true, result: [] } });
    assert.deepEqual(answers, [{ ok: true, result: [] }]);
});

test("accepted: ARCHIVE_OP from our own page with no tab (the popup) is relayed", T, () => {
    // Accepted, as by every offscreen listener's check: a page with no tab is the extension's own code (the popup, the side
    // panel, DevTools); none sends ARCHIVE_OP, and none is reachable by a web page's script.
    const before = archivePosts();
    const { kept } = deliver(OP, { id: "test", url: "chrome-extension://test/popup.html", origin: "chrome-extension://test" });
    assert.equal(kept, true);
    assert.equal(archivePosts(), before + 1);
});
