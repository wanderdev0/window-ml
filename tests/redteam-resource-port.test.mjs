// redteam-resource-port.test.mjs — RED TEAM for who the extension's resource feed reaches: the sender gate on
// the `ml-resource` port (background.ts onConnect → sw-events.subscribeResourceEvents).
//
// The property: "The live resource feed is sent only to the extension's own pages; an approved page reads recent
// frames through `ml.__events()`." A content script's connect (our id, the page's URL, a tab) receives no frame and
// no backfill, opens no connection, and its port is closed; likewise a content script whose page URL carries the
// extension's base in a query, a foreign extension id (with or without a tab) and an id that merely begins with
// ours. The positive control: the overlay's frame (our URL, a tab set), the DevTools panel and the side panel
// still receive every frame, the hello's unavailable GPUs, a sample's loaded models and info, and the first
// connection still asks for the ring.
//
// Driven through the built background bundle (tests/helpers.js loadBackground) over a fake Ollama whose
// /api/events is a stream the test writes frames to (the scaffolding of sw-energy.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground } = require("./helpers");

const T = { timeout: 10000 };
const BOX = { chatUrl: "http://box.test/api/chat", apiFormat: "ollama", model: "qwen3:8b" };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 40) => { for (let i = 0; i < n; i++) await tick(); };
async function until(done, what, cap = 600) { for (let i = 0; i < cap && !(await done()); i++) await tick(); assert.ok(await done(), what); }

/** A content script of our extension in a tab: our id, the page's URL, a tab. */
const TAB = { id: "test", url: "https://news.example/article", tab: { id: 7, url: "https://news.example/article" }, frameId: 0 };
/** A content script of our extension whose page URL embeds the extension's own base in its query. */
const TAB_QUERY = { id: "test", url: "https://news.example/article?ref=chrome-extension://test/sidebar.html", tab: { id: 7, url: "https://news.example/article?ref=chrome-extension://test/sidebar.html" }, frameId: 0 };
/** Another extension, no tab. */
const OTHER = { id: "evil-extension", url: "chrome-extension://evil-extension/panel.html" };
/** Another extension's content script in a tab. */
const OTHER_TAB = { id: "evil-extension", url: "https://evil.example/", tab: { id: 5, url: "https://evil.example/" }, frameId: 0 };
/** A foreign extension whose id merely begins with ours. */
const OTHER_PREFIX = { id: "test-evil", url: "chrome-extension://test-evil/panel.html" };
/** The overlay's frame: our page URL, open in a tab. */
const OVERLAY = { id: "test", url: "chrome-extension://test/sidebar.html", tab: { id: 8, url: "https://news.example/article" }, frameId: 11 };
/** The DevTools panel: our page, no tab. */
const DEVTOOLS = { id: "test", url: "chrome-extension://test/devtools.html" };
/** The side panel: our page, no tab. */
const SIDE = { id: "test", url: "chrome-extension://test/sidepanel.html" };

const HELLO = { kind: "hello", t: 0, box: "box-1", unavailable_gpus: [{ pci_id: "0000:01:00.0" }] };
const SAMPLE = {
    kind: "sample", t: 1000,
    ps: { models: [{ name: "qwen3:8b", model: "qwen3:8b", size_vram: 1024, context_length: 4096 }] },
    info: { version: "0.0.0-test", compute: { supported_gpus: [{ gpu_id: "0" }] } },
};
const GEN_END = {
    kind: "gen.end", t: 2000, model: "qwen3:8b",
    hint: { use: "agent", session: "wml-0123456789abcdef0123456789abcdef" },
    timings: { prompt_ms: 10, eval_ms: 20, prompt_tokens: 5, decoded: 10 },
};

/** A box whose `/api/events` is a stream the test writes frames to; records each events connection. */
function box() {
    const enc = new TextEncoder();
    const conns = [], asked = [];
    const fetch = async (url, opts = {}) => {
        const u = new URL(String(url));
        asked.push(u.pathname + u.search);
        if (u.pathname === "/ollama/api/ps") return new Response("no", { status: 404 });
        if (u.pathname === "/api/ps") return new Response(JSON.stringify({ models: [] }), { status: 200 });
        if (u.pathname === "/api/events") {
            let ctl;
            const body = new ReadableStream({ start(c) { ctl = c; } });
            const conn = { since: u.searchParams.get("since"), closed: false, send: (f) => ctl.enqueue(enc.encode(JSON.stringify(f) + "\n")) };
            opts.signal?.addEventListener("abort", () => { conn.closed = true; try { ctl.error(new DOMException("Aborted", "AbortError")); } catch { /* already closed */ } });
            conns.push(conn);
            return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
        }
        return new Response("no", { status: 404 });
    };
    return { fetch, conns, asked };
}

/** A fresh worker over a fresh box; `connect(sender)` opens an `ml-resource` port from that sender. */
function world() {
    const b = box();
    const bg = loadBackground({ config: BOX, onFetch: (c) => b.fetch(c.url, c.opts) });
    return { b, bg, connect: (sender) => bg.connect("ml-resource", sender) };
}

// --- senders outside the extension's own pages: no frame, no backfill, the port is closed ---

async function refused(senders) {
    for (const sender of senders) {
        const w = world();
        const port = w.connect(sender);
        await settle();
        if (w.b.conns.length) { for (const f of [HELLO, SAMPLE, GEN_END]) w.b.conns[0].send(f); await settle(); }
        assert.equal(w.b.conns.length, 0, `no stream connection is opened for ${sender.url}`);
        assert.deepEqual(port.messages, [], `no frame and no backfill reach ${sender.url}`);
        assert.equal(port.wasDisconnected(), true, `the port is closed for ${sender.url}`);
    }
}

test("a content script's connect on the resource port receives nothing and opens no connection", T, async () => {
    await refused([TAB]);
});

test("a content script's page URL carrying the extension's base in its query receives nothing", T, async () => {
    await refused([TAB_QUERY]);
});

test("a foreign extension id's connect on the resource port receives nothing and opens no connection", T, async () => {
    await refused([OTHER, OTHER_TAB, OTHER_PREFIX]);
});

// --- positive control: the extension's own pages still receive the feed ---

test("the overlay frame, the DevTools panel and the side panel receive the resource feed", T, async () => {
    const w = world();
    const ports = [w.connect(OVERLAY), w.connect(DEVTOOLS), w.connect(SIDE)];
    await until(() => w.b.conns.length === 1, "the stream opens for the extension's own pages");
    for (const f of [HELLO, SAMPLE, GEN_END]) w.b.conns[0].send(f);
    const has = (p, kind) => p.messages.some((m) => m.frame?.kind === kind);
    await until(() => ports.every((p) => has(p, "hello") && has(p, "sample") && has(p, "gen.end")), "every own page receives the frames");
    for (const p of ports) {
        assert.equal(p.wasDisconnected(), false, "an own page's port stays open");
        assert.ok(has(p, "hello") && has(p, "sample") && has(p, "gen.end"), "every own page receives every frame");
    }
    const hello = ports[0].messages.find((m) => m.frame?.kind === "hello");
    assert.ok(Array.isArray(hello.unavailable), "the hello's unavailable GPUs ride with it");
    const sample = ports[0].messages.find((m) => m.frame?.kind === "sample");
    assert.ok(Array.isArray(sample.loaded) && sample.loaded.length === 1, "a sample carries its loaded models");
    assert.ok(sample.info, "a sample carries the info body");
    assert.equal(w.b.conns[0].since, "600000", "the first connection asks for the whole ring");
});
