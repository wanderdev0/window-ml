// policy-name.test.mjs — a policy's name in a transcript or a card: a button where the surface can show that one policy and
// the record holds its id, plain text otherwise. The Settings route it takes in the panel is sidebar-settings.test.js.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
for (const k of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "localStorage", "matchMedia", "ResizeObserver", "ShadowRoot"]) {
    const v = k === "window" ? dom.window : dom.window[k];
    if (v !== undefined) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { act } = require("preact/test-utils");
await import("../src/chat/session-list.tsx");   // first, as a page loads it (an import cycle, see session-summary.test.mjs)
const { openSessionPolicy, summaryFor, summaryPolicy, summaryTab } = await import("../src/chat/session-summary.tsx");
const { AskWhyLine } = await import("../src/sidebar/transcript/agent-detail.tsx");
const { AskList } = await import("../src/sidebar/transcript/ask-card.tsx");
const { PageAskFacts } = await import("../src/sidebar/transcript/page-ask-card.tsx");
const { ShCalls } = await import("../src/sidebar/transcript/sh-calls.tsx");
const { hostServices } = await import("../src/chat/host-services.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { cursorTip } = await import("../src/sidebar/ui-kit.tsx");

const root = document.getElementById("root");
afterEach(() => { act(() => render(null, root)); summaryFor.value = null; summaryPolicy.value = null; summaryTab.value = "summary"; });

const WHY = { line: 'Asking because the policy "same" is broken: it ran out of steps. Edit it to fix it.', detail: "d", cause: "broken-policy", policy: "same", policyId: "p2" };
const names = () => [...root.querySelectorAll("button.policy-name")];
const draw = (el) => act(() => render(el, root));
/** Services whose opener records what it was asked for. */
function withOpener() {
    const opened = [];
    installServices({ stillLive: () => true, policyOpener: (session) => ({ where: "settings", open: (id) => opened.push([session, id]) }) });
    return opened;
}
const refused = (extra) => ({ step: 1, seq: 0, tool: "exec", shRefused: [{ call: "ml.sh", argv: ["rm", "-rf", "build"], policy: "same", at: 1, ...extra }] });
const calls = (st) => h(ShCalls, { st, hash: "local:a", defaultOpen: true, openRows: true });

// --- which names are buttons ---

test("the name in a card's why line is a button that opens the policy by its id, and the line reads the same", () => {
    const opened = withOpener();
    draw(h(AskWhyLine, { why: WHY, session: "local:a" }));
    const [name] = names();
    assert.equal(name.textContent, "same");
    assert.equal(root.querySelector(".appr-askwhy > span").textContent, WHY.line);
    assert.equal(name.getAttribute("type"), "button", "the keyboard reaches it and presses it as any button");
    assert.equal(name.tabIndex, 0);
    assert.equal(name.getAttribute("aria-label"), "Show policy same");
    act(() => name.click());
    assert.deepEqual(opened, [["local:a", "p2"]]);
});

test("a why line with no policy id, and a surface with no opener, keep the name as plain text", () => {
    withOpener();
    const { policyId, ...noId } = WHY;
    draw(h(AskWhyLine, { why: { ...noId, cause: "ask-policy" }, session: "local:a" }));
    assert.deepEqual([names().length, root.querySelector(".appr-askwhy > span").textContent], [0, WHY.line]);
    installServices({});
    draw(h(AskWhyLine, { why: WHY, session: "local:a" }));
    assert.equal(names().length, 0);
});

test("a refused ml.sh call names its policy as a button, and a stored refusal without an id as text alone", () => {
    const opened = withOpener();
    draw(calls(refused({ id: "p2", scope: "run" })));
    const [name] = names();
    assert.equal(name.textContent, "same");
    act(() => name.click());
    assert.deepEqual(opened, [["local:a", "p2"]]);
    act(() => render(null, root));
    draw(calls(refused({})));
    assert.equal(names().length, 0);
    assert.match(root.textContent, /refused by the policy "same"/);
});

test("a nested ask's why line, waiting and answered at an arrival, names the policy as a button", () => {
    const opened = withOpener();
    const ask = (over) => ({ id: "a0123456789abcdef01234567", kind: "sh", state: "pending", raisedAt: 0, facts: { argv: ["ls"] }, why: WHY, ...over });
    draw(h(AskList, { st: { step: 1, seq: 0, pending: true, asks: [ask()] }, hash: "local:a", live: true }));
    act(() => names()[0].click());
    draw(h(AskList, { st: { step: 2, seq: 1, asks: [ask({ kind: "arrival", state: "allowed", facts: { url: "https://x.example/" } })] }, hash: "local:a", live: true }));
    act(() => names()[0].click());
    assert.deepEqual(opened, [["local:a", "p2"], ["local:a", "p2"]]);
});

test("a page tool's ask names the policy in its why line as a button that opens it", () => {
    const opened = withOpener();
    const a = { id: "a0123456789abcdef01234567", kind: "page-tool", state: "pending", raisedAt: 0, facts: { tool: "lookup" }, why: WHY };
    draw(h(PageAskFacts, { a, session: "local:a" }));
    const [name] = names();
    assert.equal(name.textContent, "same");
    act(() => name.click());
    assert.deepEqual(opened, [["local:a", "p2"]]);
});

// --- "Edit policy": what its address carries ---

test("\"Edit policy\" names the policy in its address only for a session this surface has an opener for", () => {
    const addresses = [];
    for (const opener of [null, { where: "settings", open() {} }]) {
        installServices({ stillLive: () => true, policyOpener: () => opener, openAddress: (route) => addresses.push(route) });
        draw(h(AskWhyLine, { why: WHY, session: "local:a" }));
        act(() => root.querySelector("button.appr-askwhy-edit").click());
        act(() => render(null, root));
    }
    assert.deepEqual(addresses, [{ tab: "permissions", section: "policies" }, { tab: "permissions", section: "policies", policy: "p2", edit: true }]);
});

// --- where the click goes on the chat page ---

const store = { index: { value: new Map() }, runtimes: { value: [] }, attachments: { value: new Map() }, host: {}, runtime: () => undefined, isLocal: (id) => id === "local" };
const platform = { kind: "extension", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };
const policies = { read: async () => [], onChange: () => () => {}, open: openSessionPolicy };

test("the chat page opens the Access tab on the id asked for, for its own browser's sessions only", () => {
    installServices(hostServices(store, platform, { policies }));
    draw(h(AskWhyLine, { why: WHY, session: "local:a" }));
    act(() => names()[0].click());
    assert.deepEqual([summaryFor.value, summaryTab.value, summaryPolicy.value], ["local:a", "access", { key: "local:a", id: "p2" }]);
    act(() => { names()[0].dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true })); });
    assert.equal(cursorTip.value.text, "Shows this policy on the session's Access tab", "the tip says where the click leads, over the line's own tip");
    draw(h(AskWhyLine, { why: WHY, session: "laptop:a" }));
    assert.equal(names().length, 0, "another runtime's policies cannot be read here");
    installServices(hostServices(store, platform));
    draw(h(AskWhyLine, { why: WHY, session: "local:a" }));
    assert.equal(names().length, 0, "a page with no worker of its own has no opener");
});
