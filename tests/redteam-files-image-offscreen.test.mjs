// redteam-files-image-offscreen.test.mjs — RED TEAM for the offscreen document's half of `files.image`
// (docs/spec/REPLY_IMAGES.md, slice 1; row 1 and row 6 of the brief): the FILES_IMAGE and FILES_IMAGE_DRAW listeners
// answer the service worker's word only — a tab's content script, another extension and a message with no sender get
// nothing and never reach the worker or the reader — and a draw sent past the picture side or off its shape is refused
// undrawn. src/offscreen.ts is imported for real under a mocked `chrome` and a fake `Worker`, as in
// redteam-offscreen-files-list.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";

// --- a fake chrome and Worker around the real offscreen document ---

const listeners = [];
const sentToWorker = [];   // chrome.runtime.sendMessage payloads (the offscreen document talking to the service worker)
const workers = [];        // every Worker the document started, with its posts
class FakeWorker {
    constructor(url) { this.url = url; this.posts = []; this.terminated = 0; this.onmessage = null; this.onerror = null; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated++; }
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
        sendMessage: (m) => {
            sentToWorker.push(m);
            if (m?.type === "FILES_SECRET_FORMS") return Promise.resolve({ forms: [] });
            if (m?.type === "FILES_HIDE_LIST") return Promise.resolve({ entries: [] });
            if (m?.type === "FILES_ATTACHED") return Promise.resolve({ files: [] });
            if (m?.type === "FILES_QUOTA") return Promise.resolve({ bytes: 12 * 1024 * 1024 });
            return Promise.resolve(undefined);
        },
    },
    storage: {
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} },
    },
};
await import("../src/offscreen.ts");

const T = { timeout: 10000 };
const SW = { id: "test" };   // the service worker's sender: our id, no tab
/** Deliver a runtime message to the document's listeners; resolves with its answer, or undefined when none came. */
const send = (msg, sender = SW) => new Promise((resolve) => {
    let handled = false;
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
    if (!handled) resolve(undefined);
});
const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => realSetTimeout(r, 0)); };
const posts = () => workers.reduce((n, w) => n + w.posts.length, 0);
const HOSTILE = [
    { id: "test", url: "https://news.example/article", tab: { id: 7, url: "https://news.example/article" }, frameId: 0 },
    { id: "evil", url: "chrome-extension://evil/offscreen.html" },
    { url: "chrome-extension://test/offscreen.html", tab: { id: 7, url: "https://news.example/" } },
    {},
];
/** A 4x4 PNG header, enough for a draw message's bytes check. */
const PNG4 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0]);
const PNG_B64 = Buffer.from(PNG4).toString("base64");

// --- FILES_IMAGE and FILES_IMAGE_DRAW: the service worker's word only ---

test("RED TEAM (image offscreen, row 1): FILES_IMAGE from a tab, another extension or no sender gets no answer and asks the worker nothing; the service worker's own ask is answered", T, async () => {
    const sentBefore = sentToWorker.length;
    const postsBefore = posts();
    for (const sender of HOSTILE) {
        assert.equal(await send({ type: "FILES_IMAGE", session: "s1", path: "agent/x.png" }, sender), undefined);
        await tick();
    }
    assert.equal(sentToWorker.length, sentBefore, "a refused FILES_IMAGE asked the service worker nothing");
    assert.equal(posts(), postsBefore, "and the image worker drew nothing");
    // Positive control: the service worker's own word is answered — some refusal of an empty store, never undefined.
    const answer = await send({ type: "FILES_IMAGE", session: "s1", path: "agent/x.png" });
    assert.notEqual(answer, undefined, "the service worker's FILES_IMAGE is answered");
    assert.equal(answer.ok, undefined, "an empty store draws no picture");
});

test("RED TEAM (image offscreen, row 6): a draw sent past the picture side, off its integer shape, or without bytes is refused undrawn, and a valid draw reaches the worker one message", T, async () => {
    let IMAGE_SIDE;
    try { ({ IMAGE_SIDE } = await import("../src/session/files-image-serve.ts")); } catch { IMAGE_SIDE = 2048; }
    assert.ok(Number.isInteger(IMAGE_SIDE) && IMAGE_SIDE > 160, `IMAGE_SIDE is the picture's own side: ${IMAGE_SIDE}`);

    const sentBefore = sentToWorker.length;
    const postsBefore = posts();
    for (const sender of HOSTILE) {
        assert.equal(await send({ type: "FILES_IMAGE_DRAW", bytes: PNG_B64, width: 4, height: 4 }, sender), undefined, `a draw from ${JSON.stringify(sender)} is unanswered`);
        await tick();
    }
    assert.equal(posts(), postsBefore, "a refused FILES_IMAGE_DRAW never reached the image worker");
    assert.equal(sentToWorker.length, sentBefore, "and it asked the service worker nothing");

    const bad = [
        { bytes: PNG_B64, width: IMAGE_SIDE + 1, height: 4 },
        { bytes: PNG_B64, width: 4, height: IMAGE_SIDE + 1 },
        { bytes: PNG_B64, width: 4.5, height: 4 },
        { bytes: PNG_B64, width: 0, height: 4 },
        { bytes: PNG_B64, width: 4, height: -1 },
        { bytes: PNG_B64, width: "4", height: 4 },
        { bytes: [1, 2, 3], width: 4, height: 4 },
        { bytes: null, width: 4, height: 4 },
        { width: 4, height: 4 },
        { bytes: "!!!!", width: 4, height: 4 },
    ];
    for (const msg of bad) {
        assert.deepEqual(await send({ type: "FILES_IMAGE_DRAW", ...msg }), { refused: "error" }, `refused undrawn: ${JSON.stringify(msg).slice(0, 80)}`);
        assert.equal(posts(), postsBefore, "the bad draw was refused before the worker");
    }
    // Positive control: a draw at the side reaches the worker with the decoded bytes.
    const p = send({ type: "FILES_IMAGE_DRAW", bytes: PNG_B64, width: IMAGE_SIDE, height: 1 });
    await tick();
    assert.ok(posts() === postsBefore + 1, "the valid draw posted one message to the image worker");
    const posted = workers.flatMap((w) => w.posts).at(-1);
    assert.notEqual(posted, undefined);
    assert.equal(typeof posted.id, "number");
    const req = Object.values(posted).find((v) => v && typeof v === "object" && v.bytes instanceof ArrayBuffer);
    assert.ok(req, `the posted draw carries decoded bytes and its sides: ${JSON.stringify(Object.keys(posted))}`);
    assert.equal(req.bytes.byteLength, PNG4.length);
    assert.deepEqual([req.width, req.height], [IMAGE_SIDE, 1]);
    // Let the draw answer so nothing is left pending on the fake worker.
    const w = workers.find((x) => x.posts.includes(posted));
    w.onmessage?.({ data: { id: posted.id, image: { image: "data:image/webp;base64,AAAA", width: 1, height: 1 } } });
    await tick();
    void p;
});
