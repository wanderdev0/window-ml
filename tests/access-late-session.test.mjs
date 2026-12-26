// access-late-session.test.mjs — the chat page opened at the address of a session that is not in the list yet: its window
// opens when the session arrives while it is still the open view, and never over another one the person has moved to.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
const w = dom.window;
w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
w.ResizeObserver = Observer; w.IntersectionObserver = Observer;
w.Element.prototype.scrollTo = function () {}; w.Element.prototype.scrollIntoView = function () {}; w.Element.prototype.getAnimations = () => [];
for (const k of Object.getOwnPropertyNames(w)) if (!(k in globalThis)) { try { globalThis[k] = w[k]; } catch { /* a getter jsdom refuses */ } }
for (const k of ["window", "document", "navigator", "location", "history", "localStorage", "Event", "addEventListener", "removeEventListener", "getComputedStyle"]) {
    const v = k === "window" ? w : typeof w[k] === "function" && /Listener|Style/.test(k) ? w[k].bind(w) : w[k];
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

const { h, render } = createRequire(import.meta.url)("preact");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { ChatApp } = await import("../src/chat/chat-app.tsx");
const { openSession } = await import("../src/chat/nav.tsx");
const { summaryFor } = await import("../src/chat/session-summary.tsx");
const { view } = await import("../src/sidebar/store.ts");

const root = document.getElementById("root");
const title = () => document.querySelector(".sum-title")?.textContent ?? null;
async function until(done, what) {
    for (const end = Date.now() + 4000; !done();) { assert.ok(Date.now() < end, `waited for: ${what}`); await new Promise((r) => setTimeout(r, 5)); }
}
let host, store, rt;
const session = (hash) => ({ id: { runtime: rt, hash }, kind: "agent", status: "done", title: `T ${hash}`, createdTs: 1, lastTs: 2, pendingApprovals: 0, saved: true });
beforeEach(async () => {
    host = new FakeHost({ runtimes: [{ id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: {}, grants: [] }], sessions: [] });
    store = new ChatStore(host); store.start();
    await until(() => store.runtimes.value.length > 0, "the runtime");
    rt = store.runtimes.value[0].id;
    host.addSession(session("other"));
    const platform = { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };
    installServices(hostServices(store, platform, {}));
    w.location.hash = `#/s/${encodeURIComponent(`${rt}:late`)}/summary/access`;
    render(h(ChatApp, { store, platform }), root);
    await until(() => store.index.value.has(`${rt}:other`) && summaryFor.value === `${rt}:late`, "the address is read");
});
afterEach(() => { render(null, root); summaryFor.value = null; });

// --- a session that arrives after its address ---

test("the window opens when the session arrives, while it is still the open view", async () => {
    assert.equal(title(), null);
    host.addSession(session("late"));
    await until(() => title() === "T late", "the late session's window");
});

test("a session that arrives after the person moved to another opens nothing over it", async () => {
    openSession(`${rt}:other`);
    await until(() => view.value.hash === `${rt}:other` && summaryFor.value === null, "the waiting window is given up");
    host.addSession(session("late"));
    await until(() => store.index.value.has(`${rt}:late`), "the late session is listed");
    await new Promise((r) => setTimeout(r, 60));   // long enough for a window that is going to open to have opened
    assert.deepEqual([title(), summaryFor.value], [null, null]);
});
