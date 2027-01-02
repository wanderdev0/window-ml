// session-summary.test.mjs — the session summary page (src/chat/session-summary.tsx, docs/spec/SESSION_SUMMARY.md): the
// summary tab's lines, where a field with no source draws no line, and the sidebar's leased session store
// (src/sidebar/session-menu.tsx), which opens its port through services() and closes it with the last holder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";

// The session list FIRST, as a page loads it (the gallery did): the page's status words once came through an import
// cycle from it, and loaded in this order they were still undefined, so the state line went missing.
await import("../src/chat/session-list.tsx");
const { summaryLines, shortFormLines, SHORT_FORM_KEYS, tabState, tabWords } = await import("../src/chat/session-summary.tsx");
const { STATUS_LABEL } = await import("../src/chat/status-words.ts");

const NOW = Date.UTC(2026, 10, 19, 12, 0, 0);
const rt = (over = {}) => ({ id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: {}, grants: [], ...over });
const row = (over = {}) => ({ id: { runtime: "local", hash: "a1b2c3d4" }, kind: "agent", status: "done", createdTs: NOW - 3_600_000, lastTs: NOW - 120_000, pendingApprovals: 0, saved: true, ...over });
const keys = (lines) => lines.map((l) => l.key);
const val = (lines, key) => lines.find((l) => l.key === key)?.value;

// --- every status has words, and the list's words are the page's ---

test("every SessionStatus draws a state line; the list's own words are reused, and running and done have theirs", () => {
    const ALL = ["running", "waiting", "done", "error", "cancelled", "capped", "interrupted"];
    for (const status of ALL) {
        const v = val(summaryLines(row({ status }), rt(), NOW), "state");
        assert.ok(v, `${status} draws a state`);
        if (STATUS_LABEL[status]) assert.equal(v, STATUS_LABEL[status]);
    }
    assert.equal(val(summaryLines(row({ status: "running" }), rt(), NOW), "state"), "running");
    assert.equal(val(summaryLines(row({ status: "done" }), rt(), NOW), "state"), "finished");
});

// --- a field with no source draws no line ---

test("a row with only the required fields draws state, last activity, kind, runtime, its tab and started, and nothing else", () => {
    // The default row is an agent run with no page: it is on no tab, which is a fact the Tab line says.
    assert.deepEqual(keys(summaryLines(row(), rt(), NOW)), ["state", "last", "kind", "runtime", "tab", "started"]);
    assert.equal(val(summaryLines(row(), rt(), NOW), "tab"), "No tab");
    // A plain chat that never had a page was never on a tab: no line, not "No tab".
    assert.deepEqual(keys(summaryLines(row({ kind: "chat" }), rt(), NOW)), ["state", "last", "kind", "runtime", "started"]);
});

test("an unknown model (null or absent), no page, no starter and zero asks each draw no line, never a zero, a dash or 'none'", () => {
    for (const model of [null, undefined, ""]) {
        const lines = summaryLines(row({ model }), rt(), NOW);
        assert.ok(!keys(lines).includes("model"), `model ${model} draws nothing`);
        for (const l of lines) assert.doesNotMatch(l.value, /^(—|-|none|unknown|0)$/i, `${l.key} is not a placeholder`);
    }
    assert.ok(!keys(summaryLines(row({ pendingApprovals: 0 }), rt(), NOW)).includes("asks"));
    assert.doesNotMatch(val(summaryLines(row(), rt(), NOW), "started"), /by/);
});

test("each present field draws its line: model, open asks, the tab it is on now with its whole address, who started it", () => {
    const lines = summaryLines(row({ model: "qwen3:32b", pendingApprovals: 2, page: { url: "https://x.example/a", title: "X", tabId: 7 }, startedBy: { id: "p", kind: "device", name: "Phone" } }), rt(), NOW);
    assert.equal(val(lines, "model"), "qwen3:32b");
    assert.equal(val(lines, "asks"), "2 pending");
    assert.equal(lines.find((l) => l.key === "tab").label, "Tab");
    assert.equal(val(lines, "tab"), "X — https://x.example/a");
    assert.ok(!keys(lines).includes("page"), "no 'Started on' line any more");
    assert.match(val(lines, "started"), /, by Phone$/);
    assert.equal(val(summaryLines(row({ kind: "chat" }), rt(), NOW), "kind"), "Chat");
    assert.equal(val(summaryLines(row({ kind: "embed" }), rt(), NOW), "kind"), "Embed", "an embed session is not reported as a chat");
    assert.equal(val(summaryLines(row(), rt({ online: false, name: "Desk" }), NOW), "runtime"), "Desk (offline)");
});

test("a runtime's timestamps are put on this client's clock before they are aged", () => {
    // The runtime's clock runs 60 s ahead: its lastTs of NOW-60s is NOW-120s here.
    assert.equal(val(summaryLines(row({ lastTs: NOW - 60_000 }), rt({ clockOffsetMs: 60_000 }), NOW), "last"), "2m ago");
    assert.equal(val(summaryLines(row({ lastTs: NOW - 60_000 }), rt(), NOW), "last"), "1m ago");
    // A runtime clock ahead of this one never ages a session into the future.
    assert.equal(val(summaryLines(row({ lastTs: NOW + 5_000 }), rt(), NOW), "last"), "0s ago");
});

// --- the sidebar's leased store: one port through services(), closed with the last holder ---

test("the sidebar's session store opens one port through services() and closes it when the last holder releases", async () => {
    const { installServices, services } = await import("../src/sidebar/services.ts");
    const { acquireSessionStore, releaseSessionStore, sessionLease } = await import("../src/sidebar/session-menu.tsx");
    const before = services();
    let opened = 0, closed = 0;
    const port = () => { opened++; return { postMessage() {}, onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() { closed++; } }; };
    try {
        installServices({ ...before, connectSessions: null });
        assert.equal(acquireSessionStore(), null, "a surface with no sessions port gets no store");
        assert.equal(sessionLease(), null);
        installServices({ ...before, connectSessions: port });
        const a = acquireSessionStore(), b = acquireSessionStore();
        assert.ok(a && a === b, "two headers share one store");
        assert.equal(opened, 1);
        releaseSessionStore();
        assert.equal(closed, 0, "a holder remains");
        releaseSessionStore();
        assert.equal(closed, 1, "the last holder closes the port");
        assert.equal(sessionLease(), null);
        acquireSessionStore();
        assert.equal(opened, 2, "a later header opens a fresh one");
        releaseSessionStore();
    } finally { installServices(before); }
});

test("the leased store is the Tasks tab's host: this browser's sessions only, and none once the last holder releases", async () => {
    const { installServices, services } = await import("../src/sidebar/services.ts");
    const { acquireSessionStore, releaseSessionStore } = await import("../src/sidebar/session-menu.tsx");
    const { taskHost } = await import("../src/sidebar/step-tasks.ts");
    const { summaryFor, summaryTab } = await import("../src/chat/session-summary.tsx");
    const before = services();
    let deliver;
    const port = () => ({ postMessage() {}, onMessage: { addListener(f) { deliver = f; } }, onDisconnect: { addListener() {} }, disconnect() {} });
    let held = 0;
    try {
        installServices({ ...before, connectSessions: port });
        acquireSessionStore(); held++;
        acquireSessionStore(); held++;
        const background = { running: 2, waiting: 1 };
        deliver({ type: "runtime", runtime: rt() });
        deliver({ type: "index", update: { type: "upsert", session: row({ background }) } });
        deliver({ type: "index", update: { type: "upsert", session: row({ id: { runtime: "lab", hash: "b2b2b2b2" }, background }) } });
        summaryFor.value = null; summaryTab.value = "summary";
        const there = taskHost.value.session("a1b2c3d4");
        assert.ok(there);
        assert.deepEqual(there.background, background);
        there.open();
        assert.equal(summaryFor.value, "local:a1b2c3d4");
        assert.equal(summaryTab.value, "tasks");
        assert.equal(taskHost.value.session("b2b2b2b2"), null, "another runtime's session");
        releaseSessionStore(); held--;
        assert.ok(taskHost.value, "a holder remains");
        releaseSessionStore(); held--;
        assert.equal(taskHost.value, null);
    } finally {
        while (held-- > 0) releaseSessionStore();
        summaryFor.value = null; summaryTab.value = "summary";
        installServices(before);
    }
});

// --- the row's hover card: the short form ---

test("the short form, with two runtimes, is state, asks, last, kind, model, runtime and tab, in summaryLines' own order", () => {
    const r = row({ status: "waiting", model: "qwen3:32b", pendingApprovals: 2, page: { url: "https://x.example/a", title: "X", tabId: 7 } });
    const full = summaryLines(r, rt(), NOW), short = shortFormLines(r, rt(), NOW, 2);
    assert.deepEqual(keys(short), ["state", "asks", "last", "kind", "model", "runtime", "tab"]);
    assert.deepEqual([...keys(short)].sort(), [...SHORT_FORM_KEYS].sort());
    for (const l of short) if (l.key !== "tab") assert.equal(l.value, val(full, l.key), `${l.key} is the page's own wording`);
    assert.equal(val(short, "tab"), "X — x.example", "the card names the SITE; the page has the whole address");
});

test("the machine is named in the short form only from two runtimes: zero, one and absent leave it out", () => {
    for (const n of [undefined, 0, 1]) assert.ok(!keys(shortFormLines(row(), rt(), NOW, n)).includes("runtime"), `runtimes=${n}`);
    for (const n of [2, 3]) assert.equal(val(shortFormLines(row(), rt(), NOW, n), "runtime"), "This browser", `runtimes=${n}`);
    assert.equal(val(shortFormLines(row(), rt({ online: false, name: "Desk" }), NOW, 2), "runtime"), "Desk (offline)");
});

test("each absent field draws no line in the short form: no model, no asks, no tab for a plain chat", () => {
    const chat = (over) => row({ kind: "chat", ...over });
    assert.deepEqual(keys(shortFormLines(chat({ model: null, pendingApprovals: 0 }), rt(), NOW)), ["state", "last", "kind"]);
    assert.deepEqual(keys(shortFormLines(chat({ model: "m", pendingApprovals: 0 }), rt(), NOW)), ["state", "last", "kind", "model"]);
    assert.deepEqual(keys(shortFormLines(chat({ model: null, pendingApprovals: 1 }), rt(), NOW)), ["state", "asks", "last", "kind"]);
    assert.deepEqual(keys(shortFormLines(chat({ lastTs: NaN, model: null }), rt(), NOW)), ["state", "kind"]);
});

test("the short form never carries started", () => {
    const r = row({ model: "m", page: { url: "https://a.example/", title: "A" }, startedBy: { id: "x", kind: "local", name: "Me" } });
    assert.ok(!keys(shortFormLines(r, rt(), NOW, 2)).includes("started"));
});

// --- the tab a session is on NOW: every shape of the row's page fields ---

test("tabState: a tab id means a tab; its title only while no navigation has been reported; currentPage is where it is now", () => {
    const P = { url: "https://a.example/start", title: "Start" };
    // Every combination of page (absent / no tab id / tab id), currentPage (absent / set) and kind (chat / agent / embed).
    for (const kind of ["chat", "agent", "embed"]) {
        assert.deepEqual(tabState(row({ kind })), kind === "agent" ? { kind: "none" } : null, `${kind}, no page`);
        assert.deepEqual(tabState(row({ kind, page: P })), { kind: "none" }, `${kind}, page with no tab id: detached or closed`);
        assert.deepEqual(tabState(row({ kind, page: { ...P, tabId: 3 } })), { kind: "tab", url: P.url, title: "Start" }, `${kind}, on its tab`);
        assert.deepEqual(tabState(row({ kind, page: { ...P, tabId: 3 }, currentPage: { url: "https://b.example/x" } })), { kind: "tab", url: "https://b.example/x" }, `${kind}, navigated: no title`);
        assert.deepEqual(tabState(row({ kind, page: P, currentPage: { url: "https://b.example/x" } })), { kind: "none" }, `${kind}, navigated then left`);
    }
    assert.deepEqual(tabState(row({ kind: "agent" })), { kind: "none" }, "an agent run with no page: started with no tab");
    assert.equal(tabState(row({ kind: "chat" })), null, "a plain chat was never on a tab");
});

test("tabWords: title and site for the card, title and address for the page; no address, a hidden tab and no tab each say so", () => {
    const t = { kind: "tab", url: "https://a.example/p?q=1", title: "A" };
    assert.equal(tabWords(t, false), "A — a.example");
    assert.equal(tabWords(t, true), "A — https://a.example/p?q=1");
    assert.equal(tabWords({ kind: "tab", url: "https://a.example/p" }, false), "a.example");
    assert.equal(tabWords({ kind: "tab", url: "" }, false), "address not known", "privacy mode or an unread switch leaves the URL empty");
    assert.equal(tabWords({ kind: "tab", url: "not a url" }, false), "not a url", "an address that does not parse is shown as given");
    assert.equal(tabWords({ kind: "hidden", url: "https://a.example/" }, false), "Hidden tab — a.example");
    assert.equal(tabWords({ kind: "none" }, true), "No tab");
});

// --- a covered tab: the worker sends a tab id with no URL and no title, and the views name neither ---

test("a session whose tab privacy mode covers (page {url:'', tabId}, no title, no currentPage) says 'address not known' on the card and the page, and shows no title or host", () => {
    const covered = row({ page: { url: "", tabId: 41 } });
    assert.deepEqual(tabState(covered), { kind: "tab", url: "" });
    for (const [what, lines] of [["card", shortFormLines(covered, rt(), NOW, 2)], ["page", summaryLines(covered, rt(), NOW)]]) {
        assert.equal(val(lines, "tab"), "address not known", what);
        assert.doesNotMatch(String(val(lines, "tab")), /example|https?:|—/, `${what} draws no title or site`);
    }
});

// --- the Tab line's click: tabFocus is offered only where the runtime can and may bring a tab forward ---

test("tabFocus: undefined without a runtime, a tab id, the tabs capability or the tab.focus grant; otherwise sends exactly tab.focus for that tab", async () => {
    const { tabFocus } = await import("../src/chat/page-chip.tsx");
    const sent = [];
    const store = { send: (c) => { sent.push(c); return Promise.resolve({ ok: true }); } };
    const ok = rt({ id: "laptop", capabilities: { tabs: true }, grants: [{ scope: "drive" }] });
    const on = row({ page: { url: "https://a.example/", tabId: 41 } });
    assert.equal(tabFocus(store, undefined, on), undefined, "no runtime");
    assert.equal(tabFocus(store, ok, row({ page: { url: "https://a.example/" } })), undefined, "no page.tabId");
    assert.equal(tabFocus(store, ok, row()), undefined, "no page");
    assert.equal(tabFocus(store, ok, undefined), undefined, "no summary");
    assert.equal(tabFocus(store, rt({ ...ok, capabilities: { tabs: false } }), on), undefined, "capabilities.tabs false");
    assert.equal(tabFocus(store, rt({ ...ok, capabilities: {} }), on), undefined, "capabilities.tabs absent");
    assert.equal(tabFocus(store, rt({ ...ok, grants: [{ scope: "view" }] }), on), undefined, "no tab.focus grant (drive)");
    assert.equal(sent.length, 0, "nothing sent while only asking for the function");
    const go = tabFocus(store, ok, on);
    assert.equal(typeof go, "function");
    assert.equal(sent.length, 0, "building the click sends nothing");
    go();
    assert.deepEqual(sent, [{ type: "tab.focus", runtime: "laptop", tabId: 41 }]);
});

test("a list row with the hover card in place still opens its session on click, and the card is not in the DOM until hovered", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { SessionList } = await import("../src/chat/session-list.tsx");
    const { ChatStore } = await import("../src/chat/chat-store.ts");
    const { FakeHost } = await import("../src/chat/fake-host.ts");
    const fake = new FakeHost({ runtimes: [{ ...rt(), capabilities: { chat: true, agent: true } }], sessions: [{ summary: row({ title: "Plot the fare prices", status: "waiting", model: "qwen3:32b", pendingApprovals: 2, lastTs: Date.now() - 60_000 }) }] });
    const store = new ChatStore(fake);
    store.start();
    await new Promise((r) => setTimeout(r, 150));
    const host = dom.window.document.getElementById("root");
    render(h(SessionList, { store, activeKey: null, narrow: false, onStart() {}, gear: null, gearWide: null }), host);
    await new Promise((r) => setTimeout(r, 50));
    const btn = host.querySelector("button.chat-row");
    assert.ok(btn, "the row is drawn");
    assert.ok(btn.querySelector(".hc"), "its title is a hover-card trigger");
    sameNode(btn.querySelector(".hc-card"), null, "no card until the pointer rests");
    assert.equal(btn.parentElement.children.length, 2, "the row's menu is still the button's sibling, not inside it");
    btn.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual((await import("../src/sidebar/store.ts")).view.value, { name: "detail", hash: "local:a1b2c3d4" }, "the click opened the session");
    render(null, host);
    store.stop?.();
});

// --- "Needs you" holds only what this device may answer ---

/** The list drawn over one runtime with `grants`, holding one pending-approval session in a group: where its row is. */
async function needsYouWith(grants, over = {}, self) {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { SessionList } = await import("../src/chat/session-list.tsx");
    const { ChatStore } = await import("../src/chat/chat-store.ts");
    const { FakeHost } = await import("../src/chat/fake-host.ts");
    const { sessionGroups } = await import("../src/chat/view-mode.tsx");
    const fake = new FakeHost({ ...(self ? { self } : {}), runtimes: [rt({ grants })], sessions: [{ summary: row({ status: "waiting", pendingApprovals: 1, lastTs: Date.now() - 60_000, ...over }) }] });
    const store = new ChatStore(fake);
    store.start();
    await new Promise((r) => setTimeout(r, 150));
    const before = sessionGroups.value;
    sessionGroups.value = [{ id: "g1", title: "Fares", color: "blue", folded: false, keys: ["local:a1b2c3d4"] }];
    const host = dom.window.document.getElementById("root");
    try {
        render(h(SessionList, { store, activeKey: null, narrow: false, onStart() {}, gear: null, gearWide: null }), host);
        await new Promise((r) => setTimeout(r, 50));
        const rows = [...host.querySelectorAll("button.chat-row")];
        assert.equal(rows.length, 1, "the row is drawn once");
        return {
            needsYou: !!rows[0].closest(".chat-needs-you"),
            section: !!host.querySelector(".chat-needs-you"),
            group: rows[0].closest("[data-group]")?.getAttribute("data-group") ?? null,
        };
    } finally {
        render(null, host);
        store.stop?.();
        sessionGroups.value = before;
    }
}
const inNeedsYou = { needsYou: true, section: true, group: null };
const inItsGroup = { needsYou: false, section: false, group: "g1" };

test("a watch-only runtime's waiting session is not in Needs you: it stays in its group", async () => {
    assert.deepEqual(await needsYouWith([{ scope: "view" }]), inItsGroup);
});

test("a device that may answer the approval has the session in Needs you", async () => {
    assert.deepEqual(await needsYouWith([{ scope: "view" }, { scope: "approve" }]), inNeedsYou);
});

test("an approve grant over sessions this device started counts those and no others", async () => {
    const self = { id: "this-phone", kind: "device", name: "This phone" };
    const grants = [{ scope: "view" }, { scope: "approve", sessions: "started" }];
    assert.deepEqual(await needsYouWith(grants, { startedBy: self }, self), inNeedsYou);
    assert.deepEqual(await needsYouWith(grants, { startedBy: { id: "laptop", kind: "local", name: "Laptop" } }, self), inItsGroup);
});

test("an expired approve grant leaves the session out of Needs you", async () => {
    assert.deepEqual(await needsYouWith([{ scope: "view" }, { scope: "approve", expires: Date.now() - 1000 }]), inItsGroup);
});

// --- the resources and usage tabs: usage totals, the chart's geometry, the scope override, and the tab drawn with and without a panel ---

const use = (p, c, over = {}) => ({ promptTokens: p, completionTokens: c, totalTokens: p + c, ...over });

test("usage totals: a field no call reported is null and draws no line, never a zero", async () => {
    const { usageTotals, totalsLines } = await import("../src/chat/session-resources.tsx");
    const t = usageTotals([use(100, 10), use(200, 20)], null, null);
    assert.deepEqual([t.calls, t.prompt, t.completion, t.cached, t.reasoning, t.sub, t.cost], [2, 300, 30, null, null, null, null]);
    assert.deepEqual(totalsLines(t).map((l) => l.key), ["calls", "prompt", "completion"]);
    // A reported 0 is a measurement and draws; a field one call reported sums over the calls that did.
    const u = usageTotals([use(100, 10, { cachedTokens: 0 }), use(200, 20, { cachedTokens: 50, reasoningTokens: 7 })], { tokens: 900, calls: 3 }, null);
    assert.equal(u.cached, 50);
    assert.equal(u.reasoning, 7);
    assert.deepEqual(totalsLines(u).map((l) => l.key), ["calls", "prompt", "completion", "cached", "reasoning", "sub"]);
    assert.match(totalsLines(u).find((l) => l.key === "sub").value, /^900 tokens in 3 calls$/);
    assert.equal(usageTotals([use(1, 1, { cachedTokens: 0 })], null, null).cached, 0);
    assert.ok(totalsLines(usageTotals([use(1, 1, { cachedTokens: 0 })], null, null)).some((l) => l.key === "cached"));
});

test("usage totals: an unpriced call is counted, not costed, and the line says how many; no pricing at all draws no cost", async () => {
    const { usageTotals, totalsLines } = await import("../src/chat/session-resources.tsx");
    const sp = (over) => ({ money: 0, reported: 0, computed: 0, local: 0, unpriced: 0, why: null, ...over });
    const mixed = totalsLines(usageTotals([use(1, 1), use(1, 1), use(1, 1)], null, sp({ money: 0.5, computed: 2, unpriced: 1 })));
    assert.match(mixed.find((l) => l.key === "cost").value, /\$0\.50 over 2 priced calls/);
    assert.match(mixed.find((l) => l.key === "unpriced").value, /^1 call counted above, not costed/);
    const none = totalsLines(usageTotals([use(1, 1)], null, sp({ unpriced: 1 })));
    assert.ok(!none.some((l) => l.key === "cost"), "nothing priced: no cost line, and never $0");
    assert.ok(none.some((l) => l.key === "unpriced"));
    assert.ok(!totalsLines(usageTotals([use(1, 1)], null, sp({ local: 1 }))).some((l) => /cost|unpriced/.test(l.key)), "a local call is neither");
    assert.ok(!totalsLines(usageTotals([use(1, 1)], null, null)).some((l) => l.key === "cost"), "host cannot price");
});

test("usage totals: no samples draw no lines", async () => {
    const { usageTotals, totalsLines } = await import("../src/chat/session-resources.tsx");
    assert.deepEqual(totalsLines(usageTotals([], null, null)), []);
});

test("the chart: one mark per call, time axis from the stamps, order axis when any stamp is missing, a lone call centred", async () => {
    const { usageChart, niceMax } = await import("../src/chat/session-resources.tsx");
    assert.deepEqual([0.2, 1, 3, 11, 120, 500, 5000].map(niceMax), [1, 1, 5, 20, 200, 500, 5000]);
    const c = usageChart([{ ts: 1000, prompt: 100, completion: 10 }, { ts: 3000, prompt: 400, completion: 50 }, { ts: 2000, prompt: 200, completion: 0 }]);
    assert.equal(c.axis, "time");
    assert.equal(c.marks.length, 3);
    assert.ok(c.marks[0].x < c.marks[2].x && c.marks[2].x < c.marks[1].x, "x follows the stamp");
    assert.ok(c.marks[1].yPrompt < c.marks[0].yPrompt, "a bigger count is higher");
    assert.equal(c.marks[2].yCompletion, c.plot.b, "zero sits on the baseline");
    const order = usageChart([{ ts: 0, prompt: 1, completion: 1 }, { ts: 5, prompt: 2, completion: 1 }]);
    assert.equal(order.axis, "order");
    assert.deepEqual(order.xTicks, []);
    const one = usageChart([{ ts: 5, prompt: 2, completion: 1 }]);
    assert.equal(one.marks[0].x, (one.plot.l + one.plot.r) / 2);
    assert.equal(usageChart([]).marks.length, 0);
});

test("scopedHash() answers the override first, and releasing it gives back the view's, nested holders included", async () => {
    const { scopedHash, view, holdScope, scopeOverride } = await import("../src/sidebar/store.ts");
    const was = view.value;
    try {
        view.value = { name: "detail", hash: "open1" };
        assert.equal(scopedHash(), "open1");
        const a = holdScope("sumA");
        assert.equal(scopedHash(), "sumA");
        const b = holdScope("sumB");
        assert.equal(scopedHash(), "sumB");
        a();   // a release out of order leaves the newer holder alone
        assert.equal(scopedHash(), "sumB");
        b();
        assert.equal(scopedHash(), "open1", "a released holder never comes back");
        b();   // a second release is a no-op
        const c = holdScope("sumC"), d = holdScope("sumD");
        d();
        assert.equal(scopedHash(), "sumC", "releasing the newest gives back the one under it");
        view.value = { name: "list" };
        assert.equal(scopedHash(), "sumC", "the override holds over a list view");
        c();
        assert.equal(scopedHash(), null);
    } finally { view.value = was; scopeOverride.value = null; }
});

test("the resources tab mounts the panel for this session key or says why; the usage tab draws from sessionMap or says to open the session", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { ResourcesTab, SessionUsage } = await import("../src/chat/session-resources.tsx");
    const { sessionMap, rev } = await import("../src/sidebar/store.ts");
    const host = dom.window.document.getElementById("root");
    const tick = () => new Promise((r) => setTimeout(r, 30));
    const s = row();
    const local = rt({ capabilities: { resourcePanel: true } });
    const asked = [];
    const extras = { resourcePanel: (runtime, hash) => { asked.push([runtime, hash]); return h("div", { class: "fake-panel" }, "panel"); } };

    // Not opened: no samples in the map.
    render(h(ResourcesTab, { s, rt: local, extras }), host);
    await tick();
    assert.ok(host.querySelector(".fake-panel"));
    assert.deepEqual(asked[0], ["local", "local:a1b2c3d4"]);
    assert.doesNotMatch(host.textContent, /usage/, "the resources tab is the panel alone");
    render(h(SessionUsage, { mapKey: "local:a1b2c3d4" }), host);
    await tick();
    assert.match(host.textContent, /usage shows once the session is opened/);

    // Opened, no panel (web build): one line why, the usage still drawn, and no energy line.
    sessionMap.set("local:a1b2c3d4", { hash: "local:a1b2c3d4", kind: "agent", model: "m", config: { model: "m" }, turns: [], steps: [
        { step: 1, ts: 1000, usage: use(100, 10, { cachedTokens: 40 }) }, { step: 2, ts: 5000, usage: use(300, 30) }] });
    rev.value++;
    render(h(ResourcesTab, { s, rt: rt(), extras: undefined }), host);
    await tick();
    sameNode(host.querySelector(".fake-panel"), null);
    assert.match(host.textContent, /This runtime does not report its machine's memory and GPU\./);
    assert.equal(host.querySelectorAll(".sum-chart").length, 0, "no chart under it, opened session or not");
    render(h(SessionUsage, { mapKey: "local:a1b2c3d4" }), host);
    await tick();
    assert.equal(host.querySelectorAll(".sum-chart circle").length, 2, "one prompt mark per call");
    assert.equal(host.querySelectorAll(".sum-chart path.sum-m-completion").length, 2);
    const fields = [...host.querySelectorAll(".sum-totals .sum-line")].map((e) => e.dataset.field);
    assert.deepEqual(fields, ["calls", "prompt", "completion", "cached"], "no reasoning line, no cost line");
    assert.doesNotMatch(host.textContent, /energy|kWh|watt/i);

    // The sidebar's dialog: its own panel is not mounted twice, and its map is keyed by the bare hash.
    sessionMap.set("a1b2c3d4", sessionMap.get("local:a1b2c3d4"));
    render(h(ResourcesTab, { s, rt: local, extras, sidebar: true, bareKeys: true }), host);
    await tick();
    sameNode(host.querySelector(".fake-panel"), null);
    assert.match(host.textContent, /sidebar's own resource panel/);
    render(h(SessionUsage, { mapKey: "a1b2c3d4" }), host);
    await tick();
    assert.ok(host.querySelector(".sum-chart"));
    render(null, host);
    sessionMap.delete("local:a1b2c3d4"); sessionMap.delete("a1b2c3d4");
});

test("the page's tabs: the usage address opens Usage without the panel, the older resources address opens Resources alone, an unknown tab the summary", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { SessionSummaryPage } = await import("../src/chat/session-summary.tsx");
    const { parseRoute } = await import("../src/chat/route.ts");
    const host = dom.window.document.getElementById("root");
    const tick = () => new Promise((r) => setTimeout(r, 30));
    const asked = [];
    const extras = { resourcePanel: (runtime, hash) => { asked.push([runtime, hash]); return h("div", { class: "fake-panel" }, "panel"); } };
    const open = async (hash) => {
        render(null, host);
        render(h(SessionSummaryPage, { s: row(), rt: rt({ capabilities: { resourcePanel: true } }), title: "t", extras, tab: parseRoute(hash).summary }), host);
        await tick();
        return host.querySelector('[role="tab"][aria-selected="true"]').textContent;
    };
    assert.equal(await open("#/s/local%3Aa1b2c3d4/summary/usage"), "Usage");
    assert.deepEqual([...host.querySelectorAll('[role="tab"]')].map((b) => b.textContent), ["Summary", "Usage", "Resources", "Files", "Access", "Tasks"]);
    assert.match(host.querySelector("#sum-panel").textContent, /usage shows once the session is opened/);
    assert.equal(asked.length, 0, "the usage tab does not mount the resource panel");
    // A link stored or shared before the split.
    assert.equal(await open("#/s/local%3Aa1b2c3d4/summary/resources"), "Resources");
    assert.equal(host.querySelectorAll(".fake-panel").length, 1);
    assert.doesNotMatch(host.querySelector("#sum-panel").textContent, /usage/);
    assert.equal(await open("#/s/local%3Aa1b2c3d4/summary/nope"), "Summary");
    render(null, host);
});

// --- the usage chart's reading: the shared time readout's snapping, keys, and clean-up ---

test("the usage chart reads one call: the pointer snaps to the nearest, arrows step, Escape and unmount clear the tip", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { UsageChartView } = await import("../src/chat/session-resources.tsx");
    const { cursorTip } = await import("../src/sidebar/ui-kit.tsx");
    const host = dom.window.document.getElementById("root");
    const tick = () => new Promise((r) => setTimeout(r, 20));
    // Times 0, 100, 1000 apart: x fractions 0, .1, 1 across the plot.
    const points = [{ ts: 1000, prompt: 100, completion: 10, cached: 5 }, { ts: 1100, prompt: 200, completion: 20 }, { ts: 2000, prompt: 400, completion: 40 }];
    render(h(UsageChartView, { points }), host);
    await tick();
    const plot = host.querySelector(".sum-plot");
    assert.ok(plot, "the reading box is drawn");
    assert.equal(plot.getAttribute("tabindex"), "0");
    assert.equal(plot.getAttribute("role"), "img");
    assert.match(plot.getAttribute("aria-label"), /3 calls/);
    plot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0 });
    const move = (x) => plot.dispatchEvent(new dom.window.MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: 50 }));
    const key = (k) => plot.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    const tipText = () => { const n = cursorTip.value?.node; if (!n) return null; const d = dom.window.document.createElement("div"); render(n, d); return d.textContent; };

    sameNode(host.querySelector(".rc-cross"), null, "nothing until pointed at");
    move(190);   // fraction .95: the last call
    await tick();
    assert.match(tipText(), /Prompt400Completion40Total440/);
    assert.ok(host.querySelector(".rc-cross.snapped"), "the rule is up");
    move(30);    // fraction .15: nearer the second (.1) than the first (0)
    await tick();
    assert.match(tipText(), /Prompt200/);
    move(0);
    await tick();
    assert.match(tipText(), /Cached5/, "the call that reported its cache hits lists them, and only that one");
    move(190); await tick();
    assert.doesNotMatch(tipText(), /Cached/);

    // Keys: from nothing ArrowRight picks the first; Escape hides and clears the tip.
    key("Escape"); await tick();
    assert.equal(cursorTip.value, null);
    key("ArrowRight"); await tick();
    assert.match(tipText(), /Prompt100/);
    key("ArrowRight"); await tick();
    assert.match(tipText(), /Prompt200/);
    key("ArrowLeft"); key("ArrowLeft"); key("ArrowLeft"); await tick();
    assert.match(tipText(), /Prompt100/, "stops at the first");
    key("Escape"); await tick();
    assert.equal(cursorTip.value, null);
    sameNode(host.querySelector(".rc-cross"), null);

    // Unmounting with a tip up takes it down.
    move(100); await tick();
    assert.ok(cursorTip.value);
    render(null, host);
    await tick();
    assert.equal(cursorTip.value, null);
});

// --- the running token totals: on the Summary tab, and off the calm page's composer line ---

test("the summary tab's Tokens line sums the finished calls and the streaming one, moves with rev, and is absent with nothing reported", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { SessionSummaryPage, tokenTotalsWords } = await import("../src/chat/session-summary.tsx");
    const { sessionMap, rev } = await import("../src/sidebar/store.ts");
    const host = dom.window.document.getElementById("root");
    const tick = () => new Promise((r) => setTimeout(r, 30));
    const line = () => host.querySelector('.sum-line[data-field="tokens"] dd')?.textContent ?? null;
    const draw = () => render(h(SessionSummaryPage, { s: row(), rt: rt(), title: "t" }), host);
    const sess = { hash: "local:a1b2c3d4", kind: "agent", model: "m", config: { model: "m" }, turns: [], steps: [] };
    try {
        draw(); await tick();
        assert.equal(line(), null, "a session this page has not read: no line");
        sessionMap.set("local:a1b2c3d4", sess); rev.value++; await tick();
        assert.equal(line(), null, "no call has reported: no line, never a zero");
        sess.liveStream = { step: 1, tokens: 7 }; rev.value++; await tick();
        assert.equal(line(), "7 out", "the first call streaming: what went in is not known yet");
        sess.liveStream = null;
        sess.steps.push({ step: 1, ts: 1000, usage: use(525_000, 6_000) }, { step: 2, ts: 2000, usage: use(735, 190) }); rev.value++; await tick();
        assert.equal(line(), `${(525735).toLocaleString()} in, ${(6190).toLocaleString()} out`);
        sess.liveStream = { step: 3, tokens: 10 }; rev.value++; await tick();
        assert.equal(line(), `${(525735).toLocaleString()} in, ${(6200).toLocaleString()} out`, "it moves while the run goes on");
        assert.equal(host.querySelectorAll('.sum-line[data-field="tokens"] dt')[0].textContent, "Tokens");
        assert.equal(tokenTotalsWords(undefined), null);
    } finally { render(null, host); sessionMap.delete("local:a1b2c3d4"); }
});

test("the composer's token totals are drawn in the dev view and the panel's focus mode, not on the calm page, where the gauge stays", async () => {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { RunStatsBar } = await import("../src/sidebar/transcript/agent-detail.tsx");
    const { UsageBar } = await import("../src/sidebar/transcript/usage.tsx");
    const { focusMode, rev } = await import("../src/sidebar/store.ts");
    const host = dom.window.document.getElementById("root");
    const root = dom.window.document.documentElement;
    const tick = () => new Promise((r) => setTimeout(r, 30));
    const s = { hash: "a1b2c3d4", kind: "agent", model: "m", config: { model: "m" }, turns: [], steps: [{ step: 1, ts: 1000, usage: use(1200, 34) }] };
    const was = focusMode.value;
    const draw = async (calm, focus) => {
        root.toggleAttribute("data-calm", calm); focusMode.value = focus; rev.value++;
        render(h("div", null, h(RunStatsBar, { s }), h(UsageBar, { s })), host);
        await tick();
        assert.ok(host.querySelector(".usage-gauge"), "the context gauge is drawn in every view");
        return host.querySelector(".run-stats")?.textContent ?? "";
    };
    try {
        assert.match(await draw(false, false), /in.*out/, "dev view");
        assert.match(await draw(false, true), /in.*out/, "the panel's focus mode");
        assert.doesNotMatch(await draw(true, true), /\bin\b|\bout\b/, "the calm chat page");
        assert.match(await draw(false, false), /in.*out/, "and back again");
    } finally { render(null, host); focusMode.value = was; root.removeAttribute("data-calm"); }
});

// --- the files tab: what a session's files take, the folders on disk, and the largest files once asked ---

const { walkVirtual, largestFiles, fileCounts, WALK_LISTINGS_MAX } = await import("../src/chat/files-usage.ts");

async function filesPage({ tree, roots, host: tune, rt: over = {}, hash = "a1b2c3d4", props = {}, dialog } = {}) {
    const { JSDOM } = await import("jsdom");
    const { createRequire } = await import("node:module");
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
    for (const k of ["localStorage", "window", "document", "Node", "FileReader", "Event", "HTMLElement", "ShadowRoot"]) {
        Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true });
    }
    const { h, render } = createRequire(import.meta.url)("preact");
    const { SessionSummaryPage, SessionSummaryDialog, summaryFor, summaryTab } = await import("../src/chat/session-summary.tsx");
    const { ChatStore } = await import("../src/chat/chat-store.ts");
    const { FakeHost } = await import("../src/chat/fake-host.ts");
    const fake = new FakeHost({ runtimes: [rt({ grants: [{ scope: "view" }] })], sessions: [{ summary: row({ id: { runtime: "local", hash } }) }] });
    const key = `local:${hash}`;
    if (tree) fake.setFiles(key, tree);
    fake.setRoots(key, roots ?? []);
    tune?.(fake);
    const store = new ChatStore(fake);
    store.start();
    const el = dom.window.document.getElementById("root");
    const tick = () => new Promise((r) => setTimeout(r, 40));
    // `dialog`: the card a surface mounts, given these props, in place of the page it frames.
    if (dialog) {
        summaryFor.value = key;
        summaryTab.value = "files";
        render(h(SessionSummaryDialog, { store, ...dialog }), el);
    } else render(h(SessionSummaryPage, { s: row({ id: { runtime: "local", hash } }), rt: rt(over), title: "t", store, tab: "files", ...props }), el);
    await tick();
    // A dialog is portaled out of `el`.
    const text = (field) => (dialog ? dom.window.document.body : el).querySelector(`[data-field="${field}"]`)?.textContent;
    const press = async (label) => { [...el.querySelectorAll("button")].find((b) => b.textContent === label).click(); await tick(); };
    const listed = () => fake.commands.filter((c) => c.type === "files.list");
    return { el, fake, store, key, tick, text, press, listed, done: () => { render(null, el); if (dialog) { summaryFor.value = null; summaryTab.value = "summary"; } } };
}
const f = (name, size, extra = {}) => ({ name, size, ...extra });
const d = (name, children) => ({ name, children });
const TREE = [
    d("attached", [d("aaa1111", [f("notes.txt", 1024)])]),
    d("agent", [f("small.txt", 10), d("deep", [d("er", [f("big.bin", 3072)])]), f("mid.csv", 2048)]),
];

test("files tab: the count, what runs' files use of the limit with a bar, and attached files apart from it", async () => {
    const p = await filesPage({ tree: TREE, props: { filesQuota: 10240 } });
    assert.equal(p.text("count"), "4 files: 1 attached, 3 made by runs");
    assert.equal(p.text("used"), "Files made by runs use 5.01 KiB of 10.00 KiB");
    assert.equal(p.el.querySelector(".sum-files-bar .usage-fill").style.width, "50.1%");
    assert.equal(p.text("attached"), "Attached files use 1.00 KiB, not counted in the limit.");
    assert.ok(!p.text("over"), "under the limit, no warning");
    p.done();
});

test("files tab: a limit nobody gave is said to be unknown, with no bar and no 0", async () => {
    const p = await filesPage({ tree: TREE });
    assert.equal(p.text("used"), "Files made by runs use 5.01 KiB; the limit is not known");
    assert.ok(!p.el.querySelector(".sum-files-bar"));
    p.done();
});

test("files tab: at the limit it says runs cannot write", async () => {
    const p = await filesPage({ tree: TREE, props: { filesQuota: 5130 } });
    assert.equal(p.text("over"), "Runs can't write files until you delete some.");
    p.done();
});

test("files tab: the bar is marked nearly full from 90% of the limit, by bytes, and full at it", async () => {
    for (const [bytes, mark] of [[899, ""], [900, "near"], [999, "near"], [1000, "over"], [1001, "over"]]) {
        const p = await filesPage({ tree: [d("agent", [f("a.bin", bytes)])], props: { filesQuota: 1000 } });
        assert.deepEqual([...p.el.querySelector(".sum-files-bar").classList].filter((c) => c === "near" || c === "over").join(), mark, `${bytes} of 1000`);
        p.done();
    }
    const unknown = await filesPage({ tree: [d("agent", [f("a.bin", 1001)])] });
    sameNode(unknown.el.querySelector(".sum-files-bar"), null);
    unknown.done();
});

test("files tab: folders on disk are named, said to be outside the limit, and never listed", async () => {
    const p = await filesPage({ tree: TREE, roots: [{ name: "work", children: [f("huge.iso", 9e9)] }] });
    const disk = p.el.querySelector('[data-part="disk"]').textContent;
    assert.match(disk, /Folders on disk.*not counted in the limit.*work/);
    assert.ok(!p.listed().some((c) => c.mount), "no listing names a mount");
    assert.doesNotMatch(p.el.textContent, /huge\.iso|GB/);
    p.done();
    const none = await filesPage({ tree: TREE });
    assert.match(none.el.querySelector('[data-part="disk"]').textContent, /None mounted\./);
    none.done();
});

test("files tab: the largest files are listed only after the press, biggest first, and a row shows the file", async () => {
    const opened = [];
    const p = await filesPage({ tree: TREE, props: { onOpenFile: (path) => opened.push(path) } });
    assert.equal(p.el.querySelectorAll(".sum-files-name").length, 0);
    assert.doesNotMatch(p.el.textContent, /big\.bin|notes\.txt/);
    await p.press("Largest files");
    const rows = [...p.el.querySelectorAll('[data-part="virtual"] .sum-files-row')];
    assert.deepEqual(rows.map((r) => r.querySelector(".sum-files-name").textContent), ["big.bin", "mid.csv", "notes.txt", "small.txt"]);
    assert.equal(rows[0].querySelector(".sum-files-where").textContent, "agent/deep/er");
    rows[0].click();
    assert.deepEqual(opened, ["agent/deep/er/big.bin"]);
    p.done();
});

test("files tab: the sizes and the list follow a files-changed", async () => {
    const p = await filesPage({ tree: TREE });
    await p.press("Largest files");
    p.fake.setFiles(p.key, [d("agent", [f("only.bin", 100)])]);
    p.store.filesChanged(p.key);
    await p.tick();
    assert.equal(p.text("used"), "Files made by runs use 100 B; the limit is not known");
    assert.deepEqual([...p.el.querySelectorAll(".sum-files-name")].map((e) => e.textContent), ["only.bin"]);
    p.done();
});

test("files tab: a session with no files says so, with no sum and no button to look for large ones", async () => {
    const p = await filesPage({ tree: [] });
    assert.match(p.el.textContent, /No files yet\./);
    assert.ok(!p.el.querySelector('[data-field="used"]'));
    assert.doesNotMatch(p.el.textContent, /Largest/);
    p.done();
});

test("files tab: an offline runtime is asked nothing, and one that lists no files says so; neither draws a 0", async () => {
    const off = await filesPage({ tree: TREE, rt: { online: false } });
    assert.match(off.el.textContent, /offline, so what its files take is not known/);
    assert.equal(off.listed().length, 0);
    off.done();
    const old = await filesPage({ host: (h) => { h.filesListed = false; } });
    assert.match(old.el.textContent, /does not list files/);
    assert.doesNotMatch(old.el.querySelector("#sum-panel").textContent, /\b0\b/);
    old.done();
});

test("files tab: a runtime that does not count run-made files has them counted from the walk", async () => {
    const p = await filesPage({ tree: TREE, host: (h) => { h.filesCountsAgent = false; } });
    assert.equal(p.text("count"), "4 files: 1 attached, 3 made by runs");
    p.done();
});

test("files tab: a file name with markup is drawn as text", async () => {
    const name = "<img src=x onerror=alert(1)>.txt";
    const p = await filesPage({ tree: [d("agent", [f(name, 5)])], roots: [{ name: "<b>root</b>", children: [] }] });
    await p.press("Largest files");
    assert.equal(p.el.querySelector(".sum-files-name").textContent, name);
    assert.ok(!p.el.querySelector("#sum-panel img, #sum-panel b"));
    assert.match(p.el.querySelector('[data-part="disk"]').textContent, /<b>root<\/b>/);
    assert.ok(!p.el.querySelector("#sum-panel [title]"));
    p.done();
});

test("the walk: a folder of more than one page is summed from every page, asked for by its cursor", async () => {
    const file = (name, size) => ({ name, kind: "file", size });
    const asked = [];
    const walk = await walkVirtual(async (path, cursor) => {
        asked.push([path, cursor]);
        if (path !== "agent") return { ok: false, error: { code: "not-found", message: "no" } };
        return { ok: true, data: cursor === "page2" ? { entries: [file("b", 20)] } : { entries: [file("a", 3)], next: "page2" } };
    });
    assert.deepEqual(walk.agent, { files: 2, bytes: 23, partial: false });
    assert.deepEqual(asked.filter(([path]) => path === "agent"), [["agent", undefined], ["agent", "page2"]]);
});

test("the walk: a file's path ends in the name the listing takes, and its row shows its real name", async () => {
    const found = [];
    await walkVirtual(async (path) => path === "agent"
        ? { ok: true, data: { entries: [{ name: "shown.txt", realName: "real name.txt", kind: "file", size: 1 }] } }
        : { ok: false, error: { code: "not-found", message: "no" } }, (x) => found.push(x));
    assert.deepEqual(found.map((x) => [x.path, x.name]), [["agent/shown.txt", "real name.txt"]]);
});

test("files tab: a change that arrives while the sizes are being read is read after it", async () => {
    const p = await filesPage({ tree: [d("agent", [f("old.bin", 100)])] });
    // The next listing of `agent/` answers with what it held when asked, once released.
    const list = p.store.listFiles.bind(p.store);
    let release, held = 0;
    const gate = new Promise((r) => { release = r; });
    p.store.listFiles = async (key, path, cursor) => {
        const answer = await list(key, path, cursor);
        if (path === "agent" && held === 0) { held++; await gate; }
        return answer;
    };
    p.store.filesChanged(p.key);
    await p.tick();
    assert.equal(held, 1, "the old read is open");
    const walks = () => p.listed().filter((c) => c.path === "agent").length;
    const asked = walks();
    p.fake.setFiles(p.key, [d("agent", [f("new.bin", 300)])]);
    p.store.filesChanged(p.key);
    await p.tick();
    assert.equal(walks(), asked, "the old read is still open, and no second walk runs beside it");
    release();
    await p.tick();
    assert.equal(p.text("used"), "Files made by runs use 300 B; the limit is not known");
    p.done();
});

test("files tab: a sum that could not read every folder is said as at least that much", async () => {
    const p = await filesPage({ tree: [d("agent", [f("a.bin", 100), d("twin", [f("x", 1)]), d("twin", [f("y", 1)])])] });
    assert.equal(p.text("used"), "Files made by runs use at least 100 B; the limit is not known");
    p.done();
});

test("files tab: the dialog takes the limit from what the surface can read of the runtime", async () => {
    const asked = [];
    const p = await filesPage({ tree: TREE, dialog: { extras: { filesQuota: (id) => { asked.push(id); return 10240; } } } });
    assert.equal(p.text("used"), "Files made by runs use 5.01 KiB of 10.00 KiB");
    assert.equal(asked[0], "local");
    p.done();
});

test("the walk: a folder that would not list, or a name two folders share, makes the sum a lower bound; a failed top is unknown", async () => {
    const dir = (name) => ({ name, kind: "dir", size: 0 });
    const file = (name, size) => ({ name, kind: "file", size });
    const ok = (entries) => ({ ok: true, data: { entries } });
    const bad = (code) => ({ ok: false, error: { code, message: "no" } });
    const pages = { agent: ok([dir("a"), dir("twin"), dir("twin"), file("x", 4)]), "agent/a": bad("unavailable"), attached: bad("unavailable") };
    const walk = await walkVirtual(async (path) => pages[path] ?? bad("not-found"));
    assert.deepEqual(walk.agent, { files: 1, bytes: 4, partial: true });
    assert.equal(walk.attached, null);
    assert.deepEqual(fileCounts(undefined, walk), { attached: null, agent: null });
    assert.deepEqual((await walkVirtual(async () => bad("not-found"))).agent, { files: 0, bytes: 0, partial: false });
});

test("the walk: it stops asking at its bound and says the sum is partial", async () => {
    let asked = 0;
    const walk = await walkVirtual(async () => { asked++; return { ok: true, data: { entries: [{ name: "d", kind: "dir", size: 0 }] } }; });
    assert.equal(asked, WALK_LISTINGS_MAX);
    assert.equal(walk.agent.partial, true);
});

test("largestFiles: by size then path, cut at n", () => {
    const v = (path, size) => ({ path, name: path, folder: "", size });
    assert.deepEqual(largestFiles([v("b", 1), v("a", 1), v("c", 9)], 2).map((x) => x.path), ["c", "a"]);
});
