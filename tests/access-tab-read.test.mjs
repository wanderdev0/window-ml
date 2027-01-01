// access-tab-read.test.mjs — how the summary page's Access tab gets a session's policies and which one an address shows:
// the address (src/chat/route.ts), the page services (host-services.ts), the read and its re-read (session-summary.tsx),
// and the worker's empty signal, which reaches extension pages and no tab. The rows' drawing is session-access.test.mjs.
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
const { SessionSummaryDialog, SessionSummaryPage, openSessionPolicy, summaryFor, summaryPolicy, summaryTab } = await import("../src/chat/session-summary.tsx");
const { addressWrite, formatRoute, parseRoute } = await import("../src/chat/route.ts");
const { parseViewAddress } = await import("../src/link-address.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { signal } = require("@preact/signals");
const { loadBackground } = require("./helpers");

const root = document.getElementById("root");
afterEach(() => { act(() => render(null, root)); summaryFor.value = null; summaryPolicy.value = null; summaryTab.value = "summary"; });

const policy = (id, layer = "session") => ({ consumer: "fetch", layer, wins: true, overrides: [], overriddenBy: [], entry: { id, label: `policy ${id}`, source: "(c) => true", effect: "allow" }, removal: { class: "narrows", exposes: [], reach: layer === "global" ? "all" : "session" } });
const session = (hash) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1, lastTs: 2, pendingApprovals: 0, saved: true });
const RT = { id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: {}, grants: [] };
const draw = (hash, props = {}) => act(() => render(h(SessionSummaryPage, { s: session(hash), rt: RT, title: "T", now: 3, tab: "access", ...props }), root));
const drawn = () => [...root.querySelectorAll("[data-policy-id]")].map((e) => e.dataset.policyId);
const said = () => [...root.querySelectorAll(".sum-empty")].map((e) => e.textContent);
/** Services whose reads are answered by hand: `asks` holds each read's key and its `answer`. */
function byHand() {
    const asks = [], heard = new Set();
    installServices({
        sessionPolicies: (key) => new Promise((answer, fail) => { asks.push({ key, answer: (rows) => act(async () => { answer(rows); }), fail: () => act(async () => { fail(new Error("gone")); }) }); }),
        onPoliciesChanged: (fn) => { heard.add(fn); return () => heard.delete(fn); },
    });
    return { asks, heard, changed: () => act(() => { for (const fn of heard) fn(); }) };
}

// --- the address: a policy id under the access tab, and nowhere else ---

test("an address names one policy of the Access tab, and reads back as written", () => {
    const r = { session: "laptop:x", summary: "access", policy: "p/1 é" };
    assert.equal(formatRoute(r), "#/s/laptop%3Ax/summary/access/p%2F1%20%C3%A9");
    assert.deepEqual(parseRoute(formatRoute(r)), r);
    assert.deepEqual(parseRoute("#/s/laptop%3Ax/summary/access"), { session: "laptop:x", summary: "access" });
});

test("no other tab takes a policy, and an id longer than the worker reads is left out", () => {
    for (const tab of ["summary", "usage", "resources", "files", "tasks"]) {
        assert.deepEqual(parseRoute(`#/s/a%3Ab/summary/${tab}/p1`), { session: "a:b", summary: tab }, tab);
        assert.ok(!formatRoute({ session: "a:b", summary: tab, policy: "p1" }).includes("p1"), tab);
    }
    assert.equal(parseRoute(`#/s/a%3Ab/summary/access/${"p".repeat(100)}`).policy.length, 100);
    assert.equal("policy" in parseRoute(`#/s/a%3Ab/summary/access/${"p".repeat(101)}`), false);
});

test("clearing the filter rewrites the address in place, so Back leaves the page instead of bringing the filter back", () => {
    const at = "#/s/a%3Ab/summary/access/p1";
    assert.deepEqual(addressWrite(at, at, { session: "a:b", summary: "access" }), { how: "replace", hash: "#/s/a%3Ab/summary/access" });
});

test("a window-ml: link does not take a policy id: the tab alone is a link, the tab with an id is none", () => {
    assert.deepEqual(parseViewAddress("s/local:abc/summary/access"), { session: "local:abc", summary: "access" });
    assert.equal(parseViewAddress("s/local:abc/summary/access/p1"), null);
});

// --- who is asked, and what "unknown" is ---

test("the chat page asks for its own browser's sessions by bare hash, split on the last colon, and for no other", async () => {
    const asked = [];
    const store = { index: { value: new Map() }, runtimes: { value: [] }, attachments: { value: new Map() }, host: {}, runtime: () => undefined, isLocal: (id) => id === "here:1" };
    const platform = { kind: "extension", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true };
    const policies = { read: async (hash) => { asked.push(hash); return [policy("p1")]; }, onChange: () => () => {} };
    const svc = hostServices(store, platform, { policies });
    assert.equal((await svc.sessionPolicies("here:1:abc")).length, 1);
    assert.equal(await svc.sessionPolicies("laptop:abc"), null, "another runtime's session is unknown");
    assert.deepEqual(asked, ["abc"]);
    assert.equal(await hostServices(store, platform).sessionPolicies("here:1:abc"), null, "a page with no worker of its own knows none");
});

test("no service, a null answer and a failed read all say it is not known, never that there are none", async () => {
    const unknown = ["Not known. This session's policies could not be read."];
    installServices({});
    draw("a");
    assert.deepEqual(said(), unknown);
    act(() => render(null, root));
    const w = byHand();
    draw("a");
    await w.asks[0].answer(null);
    assert.deepEqual(said(), unknown);
    w.changed();
    await w.asks[1].fail();
    assert.deepEqual(said(), unknown);
});

// --- the read: again on a change, and never another session's ---

test("the tab reads again when a policy changed, and an answer overtaken by a newer read is dropped", async () => {
    const w = byHand();
    draw("a");
    assert.deepEqual(said(), ["Reading the policies…"]);
    w.changed();
    assert.deepEqual(w.asks.map((x) => x.key), ["local:a", "local:a"]);
    await w.asks[1].answer([policy("new")]);
    await w.asks[0].answer([policy("old")]);
    assert.deepEqual(drawn(), ["new"]);
    act(() => render(null, root));
    assert.equal(w.heard.size, 0, "a closed tab listens no more");
});

test("a page that moves to another session draws none of the first one's policies, before or after the answers", async () => {
    const w = byHand();
    draw("a");
    await w.asks[0].answer([policy("of-a")]);
    assert.deepEqual(drawn(), ["of-a"]);
    w.changed();
    draw("b");
    assert.deepEqual([drawn(), said()], [[], ["Reading the policies…"]]);
    await w.asks[1].answer([policy("of-a")]);
    assert.deepEqual(drawn(), [], "a's late answer");
    await w.asks[2].answer([policy("of-b")]);
    assert.deepEqual(drawn(), ["of-b"]);
});

// --- one policy: a filter and nothing else ---

test("openSessionPolicy opens the session's Access tab on that policy", () => {
    openSessionPolicy("local:a", "p1");
    assert.deepEqual([summaryFor.value, summaryTab.value, summaryPolicy.value], ["local:a", "access", { key: "local:a", id: "p1" }]);
});

test("an id that is another session's shows that it no longer exists, with the way back, and asks only for this session", async () => {
    const w = byHand();
    let all = 0;
    draw("a", { policy: "of-b", onAllPolicies: () => all++ });
    await w.asks[0].answer([policy("of-a"), policy("g", "global")]);
    assert.deepEqual([drawn(), said()], [[], ["This policy no longer exists."]]);
    assert.deepEqual(w.asks.map((x) => x.key), ["local:a"]);
    const back = [...root.querySelectorAll(".sum-access button")].find((b) => b.getAttribute("aria-label") === "Show all policies");
    assert.equal(back.textContent, "Show all");
    assert.equal(root.querySelector(".sum-access-count").textContent, "0 of 2 policiesShow all");
    act(() => back.click());
    assert.equal(all, 1);
});

test("the tab offers no removal, whatever a row's `removal` says", async () => {
    const w = byHand();
    draw("a");
    await w.asks[0].answer([policy("p1"), { ...policy("g", "global"), removal: { class: "widens", exposes: ["builtin"], reach: "all" } }]);
    assert.deepEqual([...root.querySelectorAll(".sum-access button")].filter((b) => /remove|delete|edit/i.test(b.textContent + (b.getAttribute("aria-label") ?? ""))).length, 0);
    assert.deepEqual(drawn(), ["p1", "g"]);
});

// --- the built-in ones decide only where no policy above matches ---

test("a person's allow and a person's show, listed above the built-in ones, each decide a call the built-in would have decided otherwise", async () => {
    globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
    try {
        const P = await import("../src/sw/sw-policies.ts");
        const { resolveHidden } = await import("../src/files-hide.ts");
        await P.policiesReady;
        const call = P.fetchFacts("https://x.example/"), env = "/files/agent/.env";
        assert.equal(P.judgeCall("h", "fetch", call).decision, undefined, "control: the built-in one leaves it to the person");
        assert.equal(resolveHidden(env, P.filesHideEntries("h")).hidden, true, "control: the built-in one hides it");
        const allow = P.addRunPolicy("h", { consumer: "fetch", effect: "allow", source: '(c) => c.host === "x.example"', label: "mine", origin: "person" });
        const show = P.addRunPolicy("h", { consumer: "files", effect: "show", source: env, label: "show .env", origin: "person" });
        const w = byHand();
        draw("h");
        await w.asks[0].answer(P.sessionPolicies("h").rows);
        assert.deepEqual([...root.querySelectorAll(".sum-access > .pol-row")].map((e) => e.dataset.policyId), [allow.id, show.id]);
        act(() => [...root.querySelectorAll(".sum-access button")].find((b) => b.textContent.startsWith("Built-in policies")).click());
        assert.ok(root.querySelector(".sum-access .set-hint").textContent === "These decide only where no policy above matches.");
        assert.ok(drawn().includes("default:dotenv"), "the built-in one it beats is among those below the sentence");
        const judged = P.judgeCall("h", "fetch", call), held = resolveHidden(env, P.filesHideEntries("h"));
        assert.deepEqual([judged.decision, judged.by.id, held.hidden, held.by], ["allow", allow.id, false, show.id]);
    } finally { delete globalThis.chrome; }
});

// --- the window opens for a session in the list, whenever it comes ---

test("an address's session that has not arrived opens nothing and keeps its place; it opens on arrival, and closes when it leaves", () => {
    installServices({});
    const store = { index: signal(new Map()), runtimes: signal([RT]), host: { isLocal: () => true }, isLocal: () => true, runtime: () => RT };
    const title = () => root.querySelector(".sum-title")?.textContent ?? document.querySelector(".sum-title")?.textContent ?? null;
    openSessionPolicy("local:late", "p1");
    act(() => render(h(SessionSummaryDialog, { store }), root));
    act(() => { store.index.value = new Map([["local:other", session("other")]]); });
    // A session privacy mode covers is this case for good: its row is withheld, so it never arrives.
    assert.deepEqual([title(), summaryFor.value], [null, "local:late"]);
    act(() => { store.index.value = new Map([["local:late", { ...session("late"), title: "Late one" }]]); });
    assert.equal(title(), "Late one");
    act(() => { store.index.value = new Map(); });
    assert.deepEqual([title(), summaryFor.value, summaryPolicy.value], [null, null, null], "covered or deleted while open");
});

// --- the worker could not read what is saved ---

test("a worker whose read of the saved policies failed answers an error, which the tab says is not known", async () => {
    const saved = [{ id: "g1", scope: "global", consumer: "fetch", effect: "deny", source: "(c) => true", label: "saved", origin: "person", created: 1 }];
    const ask = (localFails) => loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai" }, local: { ml_policies_global: saved }, localFails })
        .send({ type: "POLICIES", payload: { op: "session", hash: "h1" } }, { url: "chrome-extension://test/sidebar.html" });
    const read = await ask(undefined);
    assert.ok(read.data.rows.some((r) => r.entry.id === "g1"), "control: read, it is listed");
    const failed = await ask((key) => Array.isArray(key) && key.includes("ml_policies_global"));
    assert.deepEqual([failed.data, failed.error], [undefined, "the saved policies could not be read"]);
    const { readSessionPolicies } = await import("../src/sidebar/session-policies.ts");
    globalThis.chrome = { runtime: { sendMessage: (_m, answer) => answer(failed) } };
    try { assert.equal(await readSessionPolicies("h1"), null); } finally { delete globalThis.chrome; }
});

// --- the worker's signal ---

test("a changed policy is signalled to extension pages with nothing in it, and to no tab", async () => {
    const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai" }, openTabs: [{ id: 7, active: true, url: "https://site.example/" }] });
    const before = bg.runtimeSent.filter((m) => m.type === "POLICIES_CHANGED").length;
    const r = await bg.send({ type: "POLICIES", payload: { op: "add", consumer: "fetch", effect: "deny", source: "(c) => c.host === \"a.example\"", label: "PRIVATE LABEL" } }, { url: "chrome-extension://test/sidebar.html" });
    assert.ok(r.data, JSON.stringify(r));
    const sent = bg.runtimeSent.filter((m) => m.type === "POLICIES_CHANGED").slice(before);
    assert.ok(sent.length >= 1, "control: it is signalled");
    for (const m of sent) assert.deepEqual(Object.keys(m), ["type"]);
    assert.ok(!JSON.stringify(bg.tabMessages).includes("POLICIES_CHANGED"));
});
