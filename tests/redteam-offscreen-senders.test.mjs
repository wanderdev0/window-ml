// redteam-offscreen-senders.test.mjs — RED TEAM for who the offscreen document answers: the sender gate with the
// realistic messages a hostile sender would send.
//
// The property: "The offscreen document answers a message only from the extension's own worker and pages, never from
// a content script." Rows 1-3 give PY_RUN and PY_PREWARM, with `hardened` true, false and absent, from a content
// script (our id with a tab) and from another extension (a foreign id, no tab): no worker is started, nothing is
// posted to a running one, no code runs and no answer comes. Row 4 gives a content script's PY_RUN a live run's
// principal and wire: the run's worker is untouched and its namespace stays held. Row 5 gives IMAGE_COMPACT, a real
// PNG data URL, from another extension and from a tab: no answer and no image worker. Row 6 is the positive control:
// the service worker's own sends, and an extension page's, still start a worker and run a cell.
//
// src/offscreen.ts is imported for real under a mocked `chrome` and a fake `Worker` (the scaffolding of
// python-bench-stop-offscreen.test.mjs). What is NOT reached here is the worker's own side (python-worker.ts runs
// the cell), which only real CPython shows; a refusal is before any worker exists.
import { test } from "node:test";
import assert from "node:assert/strict";

// --- a fake chrome and Worker around the real offscreen document ---

const listeners = [];
const sentToWorker = [];   // chrome.runtime.sendMessage payloads (the offscreen document talking to the service worker)
const workers = [];   // every Worker the document spawned, in order
class FakeWorker {
    constructor(url, opts) { this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    /** Play the worker's reply to the document. */
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
// The idle reap arms a clock of minutes on every idle worker; a live timer would hold this process open.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentToWorker.push(m); return Promise.resolve(undefined); },
    },
    storage: {
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} },
    },
};
await import("../src/offscreen.ts");
const { PNG_DATA_URL } = await import("../src/session/image-compact.ts");

const T = { timeout: 10000 };
/** The service worker's sender: our id, no tab. */
const SW = { id: "test", url: "chrome-extension://test/background.js" };
/** One of the extension's own pages: our id, no tab. */
const PAGE = { id: "test", url: "chrome-extension://test/sidebar.html" };
/** A content script of our extension in a tab: our id, a tab. */
const TAB = { id: "test", url: "https://news.example/article", tab: { id: 7, url: "https://news.example/article" }, frameId: 0 };
/** Another extension: a foreign id, no tab. */
const OTHER = { id: "evil-extension", url: "chrome-extension://evil-extension/offscreen.html" };
/** Another extension's content script: a foreign id, a tab. */
const OTHER_TAB = { id: "evil-extension", url: "https://evil.example/", tab: { id: 5, url: "https://evil.example/" }, frameId: 0 };
/** One of the extension's own pages open in a tab: our id, an extension page URL, a tab. */
const OWN_PAGE_TAB = { id: "test", url: "chrome-extension://test/sidebar.html", tab: { id: 8, url: "chrome-extension://test/sidebar.html" }, frameId: 0 };

/** Deliver a runtime message to the document's listeners; resolves with its answer, or undefined when none came. */
const send = (msg, sender = SW) => new Promise((resolve) => {
    let handled = false;
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
    if (!handled) resolve(undefined);
});
const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise((r) => realSetTimeout(r, 0)); };
/** Like send, but a listener that keeps the channel open and never answers resolves "hung" instead of waiting forever. */
const sendOrHang = (msg, sender) => Promise.race([send(msg, sender), new Promise((r) => realSetTimeout(() => r("hung"), 300))]);
const posts = () => workers.reduce((n, w) => n + w.posts.length, 0);

/** Post a PY_RUN from the service worker and play its worker's reply. */
async function swCell(msg, result = {}) {
    const before = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = send({ type: "PY_RUN", code: "x = 1", hardened: true, tables: null, ...msg });
    await tick();
    const w = workers.find((x) => x.posts.length > (before.get(x) ?? 0) && typeof x.posts.at(-1)?.id === "number");
    assert.ok(w, "positive control: the worker's own cell reached a worker");
    const post = w.posts.at(-1);
    w.reply({ id: post.id, ok: true, stdout: "", ...result });
    return { answer: await answer, w, post };
}

// --- PY_RUN and PY_PREWARM from a content script ---

test("RED TEAM: a content script's PY_RUN, hardened true, false and absent, starts no worker, runs no code and gets no answer", T, async () => {
    // guards: "The offscreen document answers a message only from the extension's own worker and pages, never from a content script."
    for (const hardened of [true, false, undefined]) {
        const msg = { type: "PY_RUN", code: "x = 1", principal: "own", tables: null };
        if (hardened !== undefined) msg.hardened = hardened;
        const before = { workers: workers.length, posts: posts(), sent: sentToWorker.length };
        assert.equal(await sendOrHang(msg, TAB), undefined, `hardened ${hardened}: no answer`);
        await tick();
        assert.equal(workers.length, before.workers, `hardened ${hardened}: no worker was started`);
        assert.equal(posts(), before.posts, `hardened ${hardened}: nothing was posted to any worker`);
        assert.equal(sentToWorker.length, before.sent, `hardened ${hardened}: the worker was told nothing`);
    }
});

test("RED TEAM: a content script's PY_PREWARM, hardened true, false and absent, starts no worker and gets no answer", T, async () => {
    // guards: "The offscreen document answers a message only from the extension's own worker and pages, never from a content script."
    for (const hardened of [true, false, undefined]) {
        const msg = { type: "PY_PREWARM", principal: "own" };
        if (hardened !== undefined) msg.hardened = hardened;
        const before = { workers: workers.length, posts: posts(), sent: sentToWorker.length };
        assert.equal(await sendOrHang(msg, TAB), undefined, `hardened ${hardened}: no answer`);
        await tick();
        assert.equal(workers.length, before.workers, `hardened ${hardened}: no worker was started`);
        assert.equal(posts(), before.posts, `hardened ${hardened}: nothing was posted to any worker`);
        assert.equal(sentToWorker.length, before.sent, `hardened ${hardened}: the worker was told nothing`);
    }
});

// --- PY_RUN and PY_PREWARM from another extension ---

test("RED TEAM: another extension, with or without a tab, gets no answer from PY_RUN or PY_PREWARM and starts no worker", T, async () => {
    // guards: "The offscreen document answers a message only from the extension's own worker and pages, never from a content script."
    for (const sender of [OTHER, OTHER_TAB]) {
        for (const msg of [
            { type: "PY_RUN", code: "x = 1", hardened: true, tables: null },
            { type: "PY_RUN", code: "x = 1", hardened: false, tables: null },
            { type: "PY_PREWARM", principal: "own" },
        ]) {
            const before = { workers: workers.length, posts: posts(), sent: sentToWorker.length };
            assert.equal(await sendOrHang(msg, sender), undefined, `${msg.type} from ${sender.id}: no answer`);
            await tick();
            assert.equal(workers.length, before.workers, `${msg.type} from ${sender.id}: no worker was started`);
            assert.equal(posts(), before.posts, `${msg.type} from ${sender.id}: nothing was posted to any worker`);
            assert.equal(sentToWorker.length, before.sent, `${msg.type} from ${sender.id}: the worker was told nothing`);
        }
    }
});

// --- a content script naming a live run ---

test("RED TEAM: a content script's PY_RUN naming a live run's principal puts nothing in that run's worker and leaves its namespace held", T, async () => {
    // guards: "The offscreen document answers a message only from the extension's own worker and pages, never from a content script."
    const wire = { client: "mlw-live", run: "live1" };
    const live = await swCell({ principal: "run:live1", wire }, { stdout: "one\n" });
    assert.equal(live.answer.ok, true, "positive control: the run's own cell ran and was answered");
    const w = live.w;
    const before = { workers: workers.length, posts: w.posts.length, sent: sentToWorker.length };
    const fromTab = { type: "PY_RUN", code: "x = 2", hardened: true, tables: null, principal: "run:live1", wire: { client: "mlw-tab", run: "live1" } };
    assert.equal(await sendOrHang(fromTab, TAB), undefined, "a content script's PY_RUN gets no answer");
    await tick();
    assert.equal(workers.length, before.workers, "no worker was started");
    assert.equal(w.posts.length, before.posts, "nothing was posted to the run's worker");
    assert.equal(w.terminated, false, "the run's worker was not killed or restarted");
    assert.equal(sentToWorker.length, before.sent, "the document told the worker nothing of it");
    const has = await send({ type: "PY_HAS_RUN", run: "live1" });
    assert.equal(has.held, true, "the run's namespace is still held");
    const next = await swCell({ principal: "run:live1", wire });
    assert.equal(next.w, w, "the run's own next cell reaches the same worker");
    assert.equal(next.answer.ok, true, "and is answered");
    const del = send({ type: "PY_DELETE_RUN", run: "live1", principal: "run:live1" });
    await tick();
    const delPost = w.posts.at(-1);
    if (delPost && delPost.deleteRun === "live1") w.reply({ id: delPost.id, ok: true });
    await del;
});

// --- IMAGE_COMPACT from another extension and from a content script ---

test("RED TEAM: IMAGE_COMPACT with a PNG data URL from another extension or a content script gets no answer and starts no image worker", T, async () => {
    // guards: "The offscreen document answers a message only from the extension's own worker and pages, never from a content script."
    const png = "data:image/png;base64,iVBORw0KGgo=";
    assert.ok(PNG_DATA_URL.test(png), "positive control: the URL is one the listener accepts");
    for (const sender of [{ id: "evil-extension" }, OTHER, TAB]) {
        const before = { workers: workers.length, posts: posts(), sent: sentToWorker.length };
        assert.equal(await sendOrHang({ type: "IMAGE_COMPACT", url: png }, sender), undefined, `from ${sender.id}: no answer`);
        await tick();
        assert.equal(workers.length, before.workers, `from ${sender.id}: no worker was started`);
        assert.equal(posts(), before.posts, `from ${sender.id}: nothing was posted to any worker`);
        assert.equal(sentToWorker.length, before.sent, `from ${sender.id}: the worker was told nothing`);
    }
});

// --- a page of our extension open in a tab ---

test("RED TEAM: a page of our extension open in a tab gets no answer to PY_RUN, PY_PREWARM or IMAGE_COMPACT and starts no worker", T, async () => {
    // guards: "The offscreen document answers a message only from the extension's own worker and pages, never from a content script."
    const png = "data:image/png;base64,iVBORw0KGgo=";
    for (const msg of [
        { type: "PY_RUN", code: "x = 1", hardened: true, tables: null, principal: "own" },
        { type: "PY_PREWARM", principal: "own", hardened: true },
        { type: "IMAGE_COMPACT", url: png },
    ]) {
        const before = { workers: workers.length, posts: posts(), sent: sentToWorker.length };
        assert.equal(await sendOrHang(msg, OWN_PAGE_TAB), undefined, `${msg.type}: no answer`);
        await tick();
        assert.equal(workers.length, before.workers, `${msg.type}: no worker was started`);
        assert.equal(posts(), before.posts, `${msg.type}: nothing was posted to any worker`);
        assert.equal(sentToWorker.length, before.sent, `${msg.type}: the worker was told nothing`);
    }
});

// --- the control: the service worker's own sends, and an extension page's, still work ---

test("positive control: the service worker's PY_PREWARM starts a worker and is answered, and its PY_RUN runs a cell; an extension page's sends are taken too", T, async () => {
    // PY_PREWARM from the service worker starts a worker and posts the pre-warm.
    const before = new Map(workers.map((w) => [w, w.posts.length]));
    const pre = send({ type: "PY_PREWARM", principal: "own", hardened: true });
    await tick();
    const pw = workers.find((w) => w.posts.length > (before.get(w) ?? 0) && w.posts.at(-1)?.prewarm === true);
    assert.ok(pw, "PY_PREWARM reached a worker");
    const prePost = pw.posts.at(-1);
    pw.reply({ id: prePost.id, ok: true, stdout: "", prewarm: "started" });
    assert.deepEqual(await pre, { ok: true, prewarm: "started" }, "PY_PREWARM's answer is the worker's");

    // PY_RUN from the service worker runs a cell in the same worker.
    const own = await swCell({ code: "x = 1" }, { stdout: "ok\n" });
    assert.equal(own.w, pw, "the own principal's worker is the same one");
    assert.equal(own.post.code, "x = 1");
    assert.equal(own.answer.ok, true);
    assert.equal(own.answer.stdout, "ok\n");

    // An extension page's sends are taken as the service worker's are.
    const page = await swCell({ code: "y = 2" });
    assert.equal(page.w, pw);
    assert.equal(page.answer.ok, true);
    const pagePreAnswer = send({ type: "PY_PREWARM", principal: "own", hardened: true }, PAGE);
    await tick();
    const pagePrePost = pw.posts.at(-1);
    assert.equal(pagePrePost.prewarm, true, "an extension page's PY_PREWARM is taken too");
    pw.reply({ id: pagePrePost.id, ok: true, stdout: "", prewarm: "already" });
    assert.deepEqual(await pagePreAnswer, { ok: true, prewarm: "already" });
});
