// bus-pre-present-wake.test.mjs — a sidebar shell whose bus was dormant says `gone` once, just before its first `present`, so the pre-present hold is dropped; a shell live from load never says it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const { FakeMessageChannel, FakeMessageEvent } = require("./helpers");
const { JSDOM } = require("jsdom");

const T = { timeout: 30000 };
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/**
 * @param {{ open: boolean, sync?: object }} opts the worker's word on the page, and the stored settings
 * @returns the world: its document, what was sent to the worker, handOver() and change(changes)
 */
function shellWorld({ open, sync = {} }) {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: "https://hidden.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, sent = [], portListeners = [], changeListeners = [];
    const settings = { debugMode: "off", ...sync };
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => {
                sent.push(m);
                const answer = m?.type === "CONTENT_READY" ? { open, adopt: [] } : m?.type === "OLLAMA_INFO" ? { data: "answered" } : undefined;
                if (cb) queueMicrotask(() => cb(answer));
                return Promise.resolve(answer);
            },
            onMessage: { addListener() {} },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, ...settings }; if (cb) cb(r); return Promise.resolve(r); } },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: () => Promise.resolve() },
            onChanged: { addListener: (f) => changeListeners.push(f) },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    // The fake hand-off is not a jsdom Event, so the isolated side's `ml-page-port` listener is called by hand.
    const add = w.addEventListener.bind(w);
    w.addEventListener = (t, f, o) => { if (t === "ml-page-port") portListeners.push(f); else add(t, f, o); };
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    const handOver = () => {
        const ch = new FakeMessageChannel(), heard = [];
        ch.port1.onmessage = (e) => heard.push(e.data);
        for (const f of portListeners) f(new FakeMessageEvent("ml-page-port", { ports: [ch.port2] }));
        return { post: (d) => ch.port1.postMessage(d), heard };
    };
    const ours = () => [...w.document.documentElement.querySelectorAll("[id^='ml-']")].map((e) => e.id);
    const change = (changes) => { for (const f of changeListeners) f(changes, "sync"); };
    return { w, sent, handOver, ours, change, close: () => w.close() };
}

/** The __mlSidebar values the shell posted, in order. */
const said = (heard) => heard.filter((m) => m && m.__mlSidebar).map((m) => m.__mlSidebar);
const count = (xs, v) => xs.filter((x) => x === v).length;

/** A shell world with the gate open, the page-side port handed over and settled. */
async function boot(sync) {
    const world = shellWorld({ open: true, sync });
    await flush();
    const page = world.handOver();
    await flush();
    return { world, page };
}

// --- a dormant shell that wakes tells the bus to drop its pre-present hold, once ---

for (const [name, sync] of [
    ["debugMode devtools", { debugMode: "devtools" }],
    ["debugMode off with listPageSessions on", { debugMode: "off", listPageSessions: true }],
]) {
    test(`live from load (${name}): hello is answered with present and no gone`, T, async () => {
        const { world, page } = await boot(sync);
        page.post({ __mlSidebar: "hello" });
        await flush();
        const s = said(page.heard);
        assert.ok(s.includes("present"), `positive control: present was posted: ${JSON.stringify(s)}`);
        assert.equal(count(s, "gone"), 0, `a live shell posted gone: ${JSON.stringify(s)}`);
        world.close();
    });
}

test("dormant at load (off, listing off): hello gets neither present nor gone", T, async () => {
    const { world, page } = await boot({ debugMode: "off", listPageSessions: false });
    page.post({ __mlSidebar: "hello" });
    await flush();
    assert.deepEqual(said(page.heard), []);
    world.close();
});

test("dormant, then listPageSessions turned on: gone then present, once; a later hello adds present only", T, async () => {
    const { world, page } = await boot({ debugMode: "off", listPageSessions: false });
    page.post({ __mlSidebar: "hello" });
    await flush();
    const from = page.heard.length;
    world.change({ listPageSessions: { newValue: true } });
    await flush();
    // The handshake also posts `ready` after `present`; the claim is about the order of gone and present.
    assert.deepEqual(said(page.heard.slice(from)).filter((v) => v !== "ready"), ["gone", "present"]);
    page.post({ __mlSidebar: "hello" });
    await flush();
    const s = said(page.heard.slice(from));
    assert.equal(count(s, "gone"), 1, `gone more than once: ${JSON.stringify(s)}`);
    assert.ok(count(s, "present") >= 2, `the second hello was not answered: ${JSON.stringify(s)}`);
    assert.equal(s[0], "gone");
    world.close();
});

test("dormant, then debugMode off to devtools: gone before present, once; a later hello adds no gone", T, async () => {
    const { world, page } = await boot({ debugMode: "off", listPageSessions: false });
    page.post({ __mlSidebar: "hello" });
    await flush();
    const from = page.heard.length;
    world.change({ debugMode: { newValue: "devtools" } });
    await flush();
    const first = said(page.heard.slice(from));
    assert.equal(count(first, "gone"), 1, `gone not posted exactly once: ${JSON.stringify(first)}`);
    assert.ok(first.indexOf("gone") < first.indexOf("present"), `gone must precede present: ${JSON.stringify(first)}`);
    page.post({ __mlSidebar: "hello" });
    await flush();
    const all = said(page.heard.slice(from));
    assert.equal(count(all, "gone"), 1, `a later hello posted another gone: ${JSON.stringify(all)}`);
    assert.ok(count(all, "present") >= 2, `the second hello was not answered: ${JSON.stringify(all)}`);
    world.close();
});
