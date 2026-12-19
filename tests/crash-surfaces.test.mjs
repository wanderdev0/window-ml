// crash-surfaces.test.mjs — what a turn a page crash ended leaves on the worker's surfaces: the row's `crashed` field and its clears, the `agent-crashed` event to the tab's panels, the hub's copy, and the RELOAD_CRASHED handler (MOVE_RUN.md, "A crash ends the turn").
import { test } from "node:test";
import assert from "node:assert";
import { CRASH_SUMMARY, exec, startCrashedRun, until } from "./crash-run-harness.mjs";

const T = { timeout: 30_000 };
const ID = "test";
const CHAT = { id: ID, url: "chrome-extension://test/chat.html", frameId: 0, tab: { id: 40, url: "chrome-extension://test/chat.html" } };
const PANEL_APP = { id: ID, url: "chrome-extension://test/sidebar.html", frameId: 2 };
/** Every extension page the build ships (build.mjs, dist/*.html). */
const PAGES = ["chat.html", "dev-hub-pair.html", "devtools.html", "mermaid.html", "offscreen.html", "panel.html", "popup.html", "print.html", "sidebar.html", "sidepanel.html"];

/** A session port that has asked for the index, and the row it last heard for `hash`. */
function sessions(bg) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const row = (hash) => {
        for (let i = port.messages.length - 1; i >= 0; i--) {
            const u = port.messages[i]?.type === "index" ? port.messages[i].update : null;
            if (u?.type === "upsert" && u.session.id.hash === hash) return u.session;
            if (u?.type === "snapshot") { const s = u.sessions.find((x) => x.id.hash === hash); if (s) return s; }
        }
        return undefined;
    };
    return { port, row };
}

/** A DevTools panel port on `tabId`, and the agent-crashed events it was sent. */
function panel(bg, tabId) {
    const port = bg.connect("ml-devtools");
    port.send({ type: "ml-devtools-init", tabId });
    const crashes = () => port.messages.map((m) => m?.__mlDebug).filter((e) => e?.kind === "agent-crashed");
    const replayed = () => port.messages.flatMap((m) => m?.replay ?? []).filter((e) => e?.kind === "agent-crashed");
    return { port, crashes, replayed };
}

/** A run on tab 7 whose second turn a crash ended: the first turn runs clean and is kept, so a move has history. */
async function crashedSecondTurn() {
    const { IDBFactory } = await import("fake-indexeddb");
    const r = await startCrashedRun({ steps: [[exec]], crashAt: 2, indexedDB: new IDBFactory() });
    r.bg.context.chrome.runtime.id = ID;   // the mock names no extension id; the handler compares the sender's to it
    r.bg.context.__mlKeepSessionForTest(r.hash);
    const s = sessions(r.bg);
    const p7 = panel(r.bg, 7), p8 = panel(r.bg, 8);
    r.script.push([exec]);
    await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "again", surface: "hud" });
    assert.ok(await until(r.settledNow(2)), "the crash's turn ends");
    assert.equal(r.results()[1].summary, CRASH_SUMMARY);
    return { ...r, s, p7, p8 };
}

// --- the row's field and the panel event, at the settle ---

test("the settle of a turn a crash ended puts { tabId } on the session's row and tells that tab's panel, and no other tab's", T, async () => {
    const r = await crashedSecondTurn();
    assert.ok(await until(() => r.s.row(r.hash)?.crashed), "the row says the turn ended on a crash");
    assert.deepEqual(r.s.row(r.hash).crashed, { tabId: 7 });
    assert.deepEqual(r.p7.crashes().map((e) => [e.crashed, e.tabId, e.session.hash]), [[true, 7, r.hash]]);
    assert.equal(r.p8.crashes().length, 0, "tab 8's panel hears nothing of tab 7's crash");
});

test("a turn that ends with no crash leaves no crashed field", T, async () => {
    const r = await startCrashedRun({ steps: [[exec]], crashAt: 99 });
    const s = sessions(r.bg);
    assert.ok(await until(() => s.row(r.hash)), "the row is listed");
    assert.equal(s.row(r.hash).crashed, undefined);
});

test("a panel that connects after the crash is sent it once on init, outside the ring's replay; another tab's panel is not", T, async () => {
    const r = await crashedSecondTurn();
    const late = panel(r.bg, 7), other = panel(r.bg, 8);
    assert.deepEqual(late.crashes().map((e) => [e.crashed, e.tabId]), [[true, 7]]);
    assert.equal(late.replayed().length, 0, "the event is not kept in the debug ring");
    assert.equal(other.crashes().length, 0);
});

// --- the clears ---

test("the next turn clears the field and tells the panel crashed:false", T, async () => {
    const r = await crashedSecondTurn();
    r.crashed.delete(7);   // the page is back: the next turn runs
    r.script.push([exec]);
    await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" });
    assert.ok(await until(r.settledNow(3)), "the next turn ends");
    assert.equal(r.s.row(r.hash).crashed, undefined, "the row no longer says crashed");
    assert.deepEqual(r.p7.crashes().map((e) => e.crashed), [true, false]);
    assert.equal(r.p7.crashes()[1].tabId, undefined, "the clear names no tab");
});

test("a load committed on the crashed tab clears the field; a commit on another tab or in a subframe does not", T, async () => {
    const r = await crashedSecondTurn();
    r.bg.commit(8, { documentId: "doc-8b", url: "https://other.example/x" });
    r.bg.commit(7, { documentId: "doc-7-sub", url: "https://site.example/frame", frameId: 3 });
    assert.deepEqual(r.s.row(r.hash).crashed, { tabId: 7 }, "not cleared by another tab or a subframe");
    r.bg.commit(7, { documentId: "doc-7b", url: "https://site.example/page" });
    assert.equal(r.s.row(r.hash).crashed, undefined);
    assert.deepEqual(r.p7.crashes().map((e) => e.crashed), [true, false]);
});

test("closing the crashed tab clears the field", T, async () => {
    const r = await crashedSecondTurn();
    r.bg.closeTab(8);
    assert.deepEqual(r.s.row(r.hash).crashed, { tabId: 7 }, "another tab closing leaves it");
    r.bg.closeTab(7);
    assert.ok(await until(() => r.s.row(r.hash)?.crashed === undefined), "cleared");
});

test("a move onto another tab clears the field, and tab 7's panel is told", T, async () => {
    const r = await crashedSecondTurn();
    await new Promise((res) => setTimeout(res, 100));
    r.s.port.send({ type: "cmd", id: 1, command: { type: "session.resume", session: { runtime: "local", hash: r.hash }, target: { kind: "tab", tabId: 8 } } });
    assert.ok(await until(() => r.s.port.messages.some((m) => m.id === 1 && m.type === "result")), "the move is answered");
    assert.ok(!r.s.port.messages.find((m) => m.id === 1 && m.type === "result").result?.error);
    assert.ok(await until(() => r.s.row(r.hash)?.crashed === undefined), JSON.stringify(r.s.row(r.hash)?.crashed));
    assert.deepEqual(r.p7.crashes().map((e) => e.crashed), [true, false]);
});

// --- RELOAD_CRASHED ---

const reload = (r, sender, session = r.hash, extra = {}) => r.bg.send({ type: "RELOAD_CRASHED", payload: { session, ...extra } }, sender);

test("RELOAD_CRASHED from the chat page reloads the tab the row names, once while it is pending, and the run log says so", T, async () => {
    const r = await crashedSecondTurn();
    assert.deepEqual(await reload(r, CHAT, r.hash, { tabId: 8 }), { data: { ok: true } });
    assert.deepEqual(r.bg.tabsReloaded, [[7]], "the row's tab, never one the payload names");
    assert.deepEqual(await reload(r, CHAT), { data: { ok: true } }, "a second ask while pending is ok");
    assert.equal(r.bg.tabsReloaded.length, 1, "and reloads nothing more");
    const log = (await r.bg.send({ type: "DUMP_RUN_LOG", payload: { run: r.hash } }, { url: "chrome-extension://test/chat.html" }))?.data;
    const recs = (log?.events ?? []).filter((e) => e.subsystem === "crash" && e.kind === "reload");
    assert.equal(recs.length, 1, JSON.stringify(log)?.slice(0, 400));
    assert.deepEqual(recs[0].detail, { session: r.hash });
    r.bg.commit(7, { documentId: "doc-7b", url: "https://site.example/page" });
    assert.deepEqual(await reload(r, CHAT), { error: "This session has no crashed tab to reload." }, "the load committed: no crash left");
});

test("RELOAD_CRASHED from the panel app in no tab (the DevTools panel, the side panel) reloads", T, async () => {
    const r = await crashedSecondTurn();
    assert.deepEqual(await reload(r, PANEL_APP), { data: { ok: true } });
    assert.deepEqual(r.bg.tabsReloaded, [[7]]);
});

test("RELOAD_CRASHED: of every page we ship, in a tab or not, top frame or not, only chat.html as its own tab's top document and sidebar.html in no tab may reload", T, async () => {
    const r = await crashedSecondTurn();
    const ownTab = (page) => ({ id: 41, url: `chrome-extension://test/${page}` });
    const webTab = { id: 7, url: "https://site.example/page" };
    let allowed = 0;
    for (const page of PAGES) for (const tab of [null, ownTab(page), webTab]) for (const frameId of [0, 3]) {
        const sender = { id: ID, url: `chrome-extension://test/${page}`, frameId, ...(tab ? { tab } : {}) };
        const may = (page === "chat.html" && frameId === 0 && tab?.id === 41) || (page === "sidebar.html" && !tab);
        const answer = await reload(r, sender);
        const what = `${page} tab=${tab ? tab.url : "none"} frameId=${frameId}`;
        // Let through: the first reloads, the rest find that reload pending (ok, nothing more reloaded).
        if (may) { allowed++; assert.deepEqual(answer, { data: { ok: true } }, `${what}: let through`); }
        else assert.deepEqual(answer, { error: "Refused" }, `${what}: refused`);
    }
    assert.equal(allowed, 3, "chat.html as its tab's top document; sidebar.html in no tab, either frame");
    assert.deepEqual(r.bg.tabsReloaded, [[7]], "one reload in all");
});

test("RELOAD_CRASHED is refused to the named senders, and reloads nothing", T, async () => {
    const r = await crashedSecondTurn();
    const refused = [
        ["a web page", { url: "https://site.example/page", origin: "https://site.example", frameId: 0, tab: { id: 7, url: "https://site.example/page" } }],
        ["the overlay's sidebar.html (framed into the web page's tab)", { id: ID, url: "chrome-extension://test/sidebar.html", frameId: 4, tab: { id: 7, url: "https://site.example/page" } }],
        ["panel.html, the DevTools panel's host frame", { id: ID, url: "chrome-extension://test/panel.html", frameId: 0 }],
        ["sidepanel.html, the side panel's host frame", { id: ID, url: "chrome-extension://test/sidepanel.html", frameId: 0 }],
        ["a framed chat.html (not its tab's top document)", { ...CHAT, frameId: 5 }],
        ["a chat.html framed into a web tab", { id: ID, url: "chrome-extension://test/chat.html", frameId: 0, tab: { id: 9, url: "https://evil.example/" } }],
        ["another extension's chat.html", { ...CHAT, id: "other-extension" }],
        ["a sender with no id", { url: CHAT.url, frameId: 0, tab: CHAT.tab }],
        ["a path that only starts like the chat page", { ...CHAT, url: "chrome-extension://test/chat.html.evil" }],
        ["no sender", undefined],
    ];
    for (const [what, sender] of refused) assert.deepEqual(await reload(r, sender), { error: "Refused" }, what);
    assert.deepEqual(r.bg.tabsReloaded, []);
});

test("RELOAD_CRASHED for a session with no crash, or no session, is answered that there is none", T, async () => {
    const r = await startCrashedRun({ steps: [[exec]], crashAt: 99 });
    r.bg.context.chrome.runtime.id = ID;
    assert.deepEqual(await reload(r, CHAT), { error: "This session has no crashed tab to reload." });
    assert.deepEqual(await reload(r, CHAT, "0".repeat(64)), { error: "This session has no crashed tab to reload." });
    assert.deepEqual(await r.bg.send({ type: "RELOAD_CRASHED" }, CHAT), { error: "This session has no crashed tab to reload." });
    assert.deepEqual(r.bg.tabsReloaded, []);
});

// --- what leaves the browser ---

test("the hub's copy of a row says crashed: true and names no tab; a boolean crashed (an event's) is kept as it is", async () => {
    const { rehome } = await import("../src/hub/runtime/hub-runtime.ts");
    const row = { id: { runtime: "local", hash: "h" }, crashed: { tabId: 7 }, page: { url: "https://site.example/" } };
    const out = rehome({ type: "upsert", session: row }, new Set(["local"]), "ab12");
    assert.equal(out.session.crashed, true);
    assert.doesNotMatch(JSON.stringify(out), /"tabId":7/);
    assert.deepEqual(row.crashed, { tabId: 7 }, "the local row is not changed");
    assert.equal(rehome({ kind: "agent-crashed", crashed: false }, new Set(["local"]), "ab12").crashed, false);
});

test("a row restored from what a previous worker saved carries no crashed field", async () => {
    const { SessionIndex } = await import("../src/session/session-index.ts");
    const idx = new SessionIndex({ runtime: "local", spawn: "w1" });
    idx.restore([{ summary: { id: { runtime: "local", hash: "h1" }, kind: "agent", status: "done", title: "t", lastTs: 1, pendingApprovals: 0, crashed: { tabId: 7 } }, count: 0 }]);
    const row = idx.list().find((r) => r.id.hash === "h1");
    assert.ok(row, "restored");
    assert.equal(row.crashed, undefined);
    assert.equal(idx.setCrashed("h1", null), null, "clearing what is not set changes nothing");
    assert.deepEqual(idx.setCrashed("h1", { tabId: 3 })?.crashed, { tabId: 3 });
    assert.equal(idx.setCrashed("h1", { tabId: 3 }), null, "setting the same tab changes nothing");
    assert.equal(idx.setCrashed("nope", { tabId: 3 }), null, "an unknown session");
});
