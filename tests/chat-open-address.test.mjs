// chat-open-address.test.mjs — how the extension's chat page opens a `window-ml:` link's view (src/chat-open-address.ts): by its hash, and a page-tool card's policy draft by the Settings form, never by the address.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
const require_ = createRequire(import.meta.url);

let h, render, win, doc, Settings, Open, S;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/chat.html" });
    win = dom.window; doc = win.document;
    win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {} });
    globalThis.window = win; globalThis.document = doc; globalThis.Node = win.Node; globalThis.HashChangeEvent = win.HashChangeEvent; globalThis.location = win.location; globalThis.ShadowRoot = win.ShadowRoot;
    const area = { get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: undefined };
    globalThis.localStorage = win.localStorage;
    // Only the policy read is answered: an empty view, so the Policies section draws its add form.
    globalThis.chrome = {
        storage: { sync: { ...area, get: (_d, cb) => cb?.({}) }, local: area, session: area, onChanged: { addListener() {}, removeListener() {} } },
        runtime: { sendMessage: (m, cb) => cb(m?.type === "POLICIES" ? { data: { global: [], runs: [], builtin: { label: "built-in default", source: "(c) => false" }, broken: {} } } : { error: "no worker in this test" }) },
    };
    globalThis.indexedDB = new (require_("fake-indexeddb").IDBFactory)();
    ({ h, render } = require_("preact"));
    Settings = await import("../src/sidebar/settings/settings.tsx");
    Open = await import("../src/chat-open-address.ts");
    S = await import("../src/page-ask.ts");
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const ORIGIN = "https://shop.example";
const RULE = { consumer: "page", origin: ORIGIN, tool: "add_item", descriptor: "a".repeat(64) };

// --- a page-tool card's policy link on the chat page ---

test("opening the card's route on the chat page fills the Policies add form with the rule's draft, and the hash holds none of its literals", async () => {
    const route = S.newPolicyRouteOf({ rule: RULE });
    assert.ok(route?.newPolicy, "the card offers a route");
    Open.openChatAddress(route, win);
    // The page's router would now read the hash and show Settings at that place; do the same by hand.
    Settings.showSettingsSection(route.tab, route.section);
    const root = doc.getElementById("root");
    render(h(Settings.Settings, {}), root);
    let source;
    for (let i = 0; i < 40 && !source; i++) { await tick(25); source = doc.querySelector(".chat-dialog textarea"); }
    assert.ok(source, "the Add policy dialog is drawn");
    await tick(100);
    assert.ok(source.value.includes(JSON.stringify(RULE.tool)) && source.value.includes(JSON.stringify(ORIGIN)));
    assert.equal(doc.querySelectorAll(".chat-dialog select")[1].value, "page");
    const hash = decodeURIComponent(win.location.hash);
    for (const lit of [ORIGIN, RULE.tool, RULE.descriptor, "shop.example"]) assert.ok(!hash.includes(lit), `the hash holds ${lit}`);
    assert.match(win.location.hash, /^#\/settings\//);
});
