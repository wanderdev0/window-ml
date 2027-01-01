// resource-port.test.mjs — the resource panel's live feed reaches each of the extension's own pages, an approved page reads
// recent frames through `ml.__events()`, and what the extension's pages hear from the worker still arrives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { onPoliciesChanged } from "../src/sidebar/session-policies.ts";
import { POLICIES_CHANGED } from "../src/policies-changed.ts";

const { loadBackground } = createRequire(import.meta.url)("./helpers.js");
const T = { timeout: 30_000 };
const until = async (cond, what) => { for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(cond(), what); };
const OURS = (page) => `chrome-extension://test/${page}`;

/** A worker whose box serves `/api/events`: `send` writes a frame, `conns` counts the connections to it. */
function worker(opts = {}) {
    const conns = [];
    const bg = loadBackground({
        ...opts,
        config: { chatUrl: "http://box.test/api/chat", apiFormat: "ollama" },
        onFetch: ({ url }) => {
            if (!url.includes("/api/events")) return new Response(JSON.stringify({ models: [] }), { status: url.includes("/ollama/") ? 404 : 200, headers: { "content-type": "application/json" } });
            let ctl;
            const body = new ReadableStream({ start(c) { ctl = c; } });
            conns.push((f) => ctl.enqueue(new TextEncoder().encode(JSON.stringify(f) + "\n")));
            return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
        },
    });
    return { bg, conns };
}
const PAGE_TAB = { id: 7, url: "https://page.test/" };

// --- the feed reaches the extension's own pages ---

for (const [name, sender] of [
    ["the sidebar's frame inside a web page's tab", { id: "test", url: OURS("sidebar.html"), tab: PAGE_TAB, frameId: 3 }],
    ["the DevTools panel, which is in no tab", { id: "test", url: OURS("panel.html") }],
    ["the side panel, which is in no tab", { id: "test", url: OURS("sidepanel.html") }],
    ["the chat page, in a tab of its own", { id: "test", url: OURS("chat.html"), tab: { id: 9, url: OURS("chat.html") }, frameId: 0 }],
]) test(`resource feed: ${name} gets the history and every later frame`, T, async () => {
    const { bg, conns } = worker();
    const port = bg.connect("ml-resource", sender);
    await until(() => conns.length === 1, "the first page opened the stream");
    conns[0]({ kind: "hello", t: 0 });
    conns[0]({ kind: "load.begin", t: -5000, model: "qwen3:8b" });
    conns[0]({ kind: "sample", t: 1000, ps: { models: [] } });
    await until(() => port.messages.filter((m) => m.frame).length === 3, "three frames arrived");
    assert.deepEqual(port.messages.filter((m) => m.frame).map((m) => m.frame.kind), ["hello", "load.begin", "sample"]);
    assert.equal(port.wasDisconnected(), false, "the port stays open");
    port.disconnect();
});

// --- recent frames through `ml.__events()` ---

// `siteGate`: the real origin gate, with nothing approved. Every page-started type is refused there (redteam.test.js).
for (const approved of [true, false]) test(`ml.__events(): ${approved ? "an approved page reads the recent frames" : "a page that is not approved is refused"}`, T, async () => {
    const { bg, conns } = worker({ siteGate: !approved });
    const panel = bg.connect("ml-resource", { id: "test", url: OURS("panel.html") });
    await until(() => conns.length === 1, "the panel opened the stream");
    conns[0]({ kind: "hello", t: 0 });
    conns[0]({ kind: "sample", t: 1000, ps: { models: [] } });
    await until(() => panel.messages.filter((m) => m.frame).length === 2, "the worker holds two frames");
    const answer = await bg.send({ type: "DUMP_EVENTS", payload: {} }, { id: "test", url: PAGE_TAB.url, origin: "https://page.test", tab: { ...PAGE_TAB }, frameId: 0 });
    if (approved) assert.deepEqual(Array.from(answer.data.frames, (f) => f.frame.kind), ["hello", "sample"]);
    else { assert.match(answer.error, /not approved|not allowed/i); assert.equal(answer.data, undefined); }
    panel.disconnect();
});

// --- what the pages hear from the worker ---

test("policies changed: a page reads again on the worker's signal", () => {
    const heard = [], was = globalThis.chrome;
    globalThis.chrome = { runtime: { id: "test", onMessage: { addListener: (f) => heard.push(f), removeListener: (f) => heard.splice(heard.indexOf(f), 1) } } };
    try {
        let n = 0;
        const off = onPoliciesChanged(() => { n++; });
        heard[0]({ type: POLICIES_CHANGED }, { id: "test", url: OURS("background.js") });
        assert.equal(n, 1);
        heard[0]({ type: "SOMETHING_ELSE" }, { id: "test" });
        assert.equal(n, 1);
        off();
        assert.equal(heard.length, 0);
    } finally { globalThis.chrome = was; }
});
