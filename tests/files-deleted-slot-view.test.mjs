// files-deleted-slot-view.test.mjs — what shows where a message's attached file was deleted: the chip in each place that draws a user message, how the chat page and the panel come to know, and the Markdown, HTML and JSON exports.
// Spec: docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows". Which entry a record belongs to is tests/deleted-slot.test.mjs.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { validateSchema } from "./helpers-jsonschema.mjs";
import "./stub-css.mjs";   // the transcript and the export import a bundled .css (hljs theme)
const require_ = createRequire(import.meta.url);

let h, render, doc, R, S, U, services, ext, Reply, Detail, Card, ChatStore, hostServices, X, line;
const ports = [];
/** A port to a session server that answers nothing until the test says so. */
function fakePort() {
    const p = { posted: [], closed: 0, listen: null, postMessage: (m) => p.posted.push(m), disconnect: () => { p.closed++; },
        onMessage: { addListener: (f) => { p.listen = f; } }, onDisconnect: { addListener() {} } };
    p.answer = (data) => p.listen({ type: "result", id: p.posted[0].id, result: { ok: true, data } });
    ports.push(p);
    return p;
}

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    doc = dom.window.document;
    globalThis.window = dom.window; globalThis.document = doc; globalThis.Node = dom.window.Node;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }), connect: () => fakePort() } };
    ({ h, render } = require_("preact"));
    R = await import("../src/sidebar/debug-reducer.ts");
    S = await import("../src/sidebar/store.ts");
    U = await import("../src/sidebar/transcript/user-text.tsx");
    services = await import("../src/sidebar/services.ts");
    ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
    Reply = await import("../src/sidebar/transcript/reply.tsx");
    Detail = await import("../src/sidebar/transcript/agent-detail.tsx");
    Card = await import("../src/sidebar/card/card-showwork.tsx");
    ({ ChatStore } = await import("../src/chat/chat-store.ts"));
    ({ hostServices } = await import("../src/chat/host-services.ts"));
    X = await import("../src/sidebar/export/export.ts");
    const { deletedLine } = await import("../src/session/deleted-slot.ts");
    line = deletedLine({ at: AT });
});
beforeEach(() => { render(null, root()); ports.length = 0; });
after(() => { render(null, root()); services.installServices(ext); });

const root = () => doc.getElementById("root");
/** Wait for a condition, by polling it. */
async function until(cond, what = "the condition") {
    for (let i = 0; i < 2000; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 1)); }
    assert.fail(`never: ${what}`);
}

const AT = Date.UTC(2026, 11, 25, 14, 3);
const gone = (id, over = {}) => ({ id, name: `${id}.csv`, size: 900, turn: 1, at: AT, by: "person", ...over });
const entry = (id, over = {}) => ({ kind: "file", file: { name: `${id ?? "old"}.csv`, type: "text/csv", bytes: 900, lines: 20, ...(id ? { id } : {}), ...over } });
const display = (...context) => ({ typed: "look", context });
const lists = (deleted, over = {}) => ({ held: [], deleted, ...over });
/** The services with what is known of each session's files fixed. */
const know = (bySession) => services.installServices({ ...ext, watchAttachments: undefined, sessionAttachments: (s) => bySession[s] });
const chips = () => [...root().querySelectorAll(".file-pill")];
const said = () => chips().map((c) => c.querySelector(".file-pill-gone")?.textContent ?? null);
const draw = (vnode) => { render(null, root()); render(vnode, root()); };

/** The three callers of the chips, each drawing one message of session `s` with `d`, as the run's task. */
const CALLERS = {
    "a chat turn": (d, s) => h(Reply.MessageTurn, { t: { id: "t1", ts: 1, user: "look", display: d, assistant: "ok", status: "ok" }, hash: s }),
    "a run's message": (d, s) => h(Detail.UserBubble, { text: "look", ts: 1, display: d, session: s, turn: 1 }),
    "the HUD card's trace": (d, s) => h(Card.CardTraceMsg, { label: "you asked", text: "look", cls: "acard-you", display: d, session: s, turn: 1 }),
};

// --- the chip, in each place a message is drawn ---

for (const [where, vnode] of Object.entries(CALLERS)) {
    test(`${where}: a deleted entry says the line and keeps no control, a held one beside it is as sent`, () => {
        know({ s1: lists([gone("b000001")]) });
        draw(vnode(display(entry("a000001"), entry("b000001")), "s1"));
        assert.deepEqual(said(), [null, line]);
        const [held, deleted] = chips();
        assert.ok(held.querySelector(".file-pill-info"), "the held one says how it was sent");
        sameNode(deleted.querySelector("button, a, [tabindex], .file-pill-info"), null);
        assert.ok(deleted.textContent.includes("b000001.csv"), "it still names the file");
    });

    test(`${where}: with nothing known of the session, the entry is drawn as sent`, () => {
        know({ other: lists([gone("b000001")]) });
        draw(vnode(display(entry("b000001")), "s1"));
        assert.deepEqual(said(), [null]);
        assert.ok(chips()[0].querySelector(".file-pill-info"));
    });
}

test("a file's name is drawn as text", () => {
    know({ s1: lists([gone("b000001")]) });
    draw(CALLERS["a run's message"](display(entry("b000001", { name: "<img src=x>**b**.csv" })), "s1"));
    sameNode(chips()[0].querySelector("img, strong"), null);
    assert.ok(chips()[0].textContent.includes("<img src=x>**b**.csv"));
});

// --- an entry the old build stored, with no id (the upgrade) ---

const OLD = entry(null);
const OLD_GONE = gone("b000001", { name: "old.csv" });

test("an older entry on the run's task is matched by turn, name and size; with lists that are not whole it is not", () => {
    for (const where of ["a run's message", "the HUD card's trace"]) {
        know({ s1: lists([OLD_GONE]) });
        draw(CALLERS[where](display(OLD), "s1"));
        assert.deepEqual(said(), [line], where);
        know({ s1: lists([OLD_GONE], { partial: true }) });
        draw(CALLERS[where](display(OLD), "s1"));
        assert.deepEqual(said(), [null], where);
    }
});

test("a turn that is not known matches nothing, on the message's side or on a file's", async () => {
    const { slotDeleted } = await import("../src/session/deleted-slot.ts");
    const rec = (turn, id = "b000001") => gone(id, { name: "old.csv", turn });
    const bad = [undefined, 0, -1, 1.5, NaN, null, "1"];
    assert.equal(slotDeleted(OLD.file, 1, [], [rec(1)])?.id, "b000001", "the entry matches when every turn is known");
    for (const t of bad) {
        assert.equal(slotDeleted(OLD.file, t, [], [rec(t)]), undefined, `the same unknown turn on both sides: ${t}`);
        assert.equal(slotDeleted(OLD.file, t, [], [rec(1)]), undefined, `a message of turn ${t}`);
        assert.equal(slotDeleted(OLD.file, 1, [], [rec(t)]), undefined, `a record of turn ${t}`);
        assert.equal(slotDeleted(OLD.file, 1, [], [rec(1), rec(t, "b000002")]), undefined, `a second record of turn ${t} could be it`);
        assert.equal(slotDeleted(OLD.file, 1, [rec(t, "b000002")], [rec(1)]), undefined, `a held file of turn ${t} could be it`);
        assert.equal(slotDeleted(OLD.file, 1, [{ ...rec(t, "b000002"), name: "other.csv" }], [rec(1)])?.id, "b000001", "another name leaves it certain");
        assert.equal(slotDeleted(entry("b000001").file, t, [], [rec(t)])?.id, "b000001", "an entry with an id needs no turn");
    }
});

test("an older entry on a chat turn gets no line, in the view and in the export", () => {
    const lists_ = lists([OLD_GONE, gone("b000009", { name: "old.csv", turn: 0 })]);
    for (const l of [lists([OLD_GONE]), lists([gone("b000009", { name: "old.csv", turn: 0 })]), lists_]) {
        know({ s1: l });
        draw(CALLERS["a chat turn"](display(OLD), "s1"));
        assert.deepEqual(said(), [null]);
        const md = X.serializeSession({ hash: "s1", kind: "chat", tag: "chat", createdTs: 1, lastTs: 2, config: {}, turns: [{ id: "t1", ts: 1, user: "u", display: display(OLD), assistant: "ok", status: "ok" }] }).md;
        assert.ok(md.includes("old.csv"));
        assert.equal(md.includes("Deleted"), false, md);
    }
});

/** A run as the reducer builds it: a task and a follow-up, each with an older entry and one with an id. */
function run(hash) {
    R.forgetSessionReduced(hash);
    const session = { hash, turn: 0 };
    R.onDebug({ kind: "agent", id: hash, ts: 1000, save: true, session, task: "look", model: "m", maxSteps: 5, config: null, display: display(OLD) });
    R.onDebug({ kind: "agent-say", id: hash, ts: 2000, save: true, session, text: "again", display: display(OLD, entry("c000001")) });
    return S.sessionMap.get(hash);
}
/** Both turns have a deleted file of the older entry's name and size, so only a certain turn may match. */
const RUN_LISTS = lists([OLD_GONE, gone("b000002", { name: "old.csv", turn: 2 }), gone("c000001", { turn: 2 })]);

test("the run view matches the task by its turn, and a follow-up by id alone, since its turn is not known", () => {
    const s = run("dv1");
    know({ dv1: RUN_LISTS });
    draw(h(Detail.AgentRunView, { s }));
    assert.deepEqual(said(), [line, null, line]);
});

test("the HUD card's show work does the same", async () => {
    const s = run("dv2");
    know({ dv2: RUN_LISTS });
    S.cardShowWorkHash.value = "dv2";
    draw(h(Card.ShowWork, { run: s }));
    await until(() => chips().length === 3, "the trace's chips");
    assert.deepEqual(said(), [line, null, line]);
    S.cardShowWorkHash.value = null;
});

// --- the panel, the overlay and the HUD card: asked over the sessions port ---

test("the panel asks once however many chips show the session, closes its port, redraws, and asks again when reopened", async () => {
    services.installServices(ext);
    const view = () => h("div", null, CALLERS["a run's message"](display(entry("b000001")), "pp1"), CALLERS["a run's message"](display(entry("b000001")), "pp1"));
    draw(view());
    await until(() => ports.length, "a port");
    assert.equal(ports.length, 1);
    assert.deepEqual(ports[0].posted.map((m) => m.command), [{ type: "files.list", session: { runtime: "local", hash: "pp1" }, path: "", limit: 1 }]);
    assert.deepEqual(said(), [null, null], "not known yet");
    ports[0].answer({ entries: [], attachments: lists([gone("b000001")]) });
    await until(() => said()[1] === line, "the line");
    assert.equal(ports[0].closed, 1);
    render(null, root());
    await until(() => true);
    draw(view());
    await until(() => ports.length === 2, "the ask on reopening");
    assert.deepEqual(said(), [line, line], "what was known is drawn while it asks");
    ports[1].answer({ entries: [] });
    await until(() => said()[0] === null, "an answer without the lists clears them");
    assert.equal(ports[1].closed, 1);
});

test("the panel opens no port for a message with no file", async () => {
    services.installServices(ext);
    draw(CALLERS["a run's message"](display({ kind: "element", element: { role: "button", selector: "#go", text: "Go" } }), "pp2"));
    await new Promise((r) => setTimeout(r, 0));
    draw(CALLERS["a run's message"](display(entry("b000001")), "pp3"));
    await until(() => ports.length, "the ask for the file's session");
    assert.deepEqual(ports.map((p) => p.posted[0].command.session.hash), ["pp3"]);
    ports[0].answer({ entries: [] });
});

test("the run view asks for a session whose file is on a message the window does not draw, so an export knows", async () => {
    services.installServices(ext);
    const session = { hash: "dv3", turn: 0 };
    R.forgetSessionReduced("dv3");
    R.onDebug({ kind: "agent", id: "dv3", ts: 1000, save: true, session, task: "t", model: "m", maxSteps: 5, config: null });
    R.onDebug({ kind: "agent-say", id: "dv3", ts: 2000, save: true, session, text: "with a file", display: display(entry("c000001")) });
    for (let i = 0; i < 60; i++) R.onDebug({ kind: "agent-say", id: "dv3", ts: 3000 + i, save: true, session, text: `later ${i}` });
    draw(h(Detail.AgentRunView, { s: S.sessionMap.get("dv3") }));
    assert.equal(chips().length, 0, "the message with the file is outside the window");
    await until(() => ports.length, "a port");
    assert.equal(ports.length, 1);
    ports[0].answer({ entries: [] });
});

// --- the chat page's store ---

test("the chat store keeps the root's lists, keeps them when the runtime is unreachable, and clears them when an answer has none", async () => {
    let answer;
    const store = new ChatStore({ send: async () => answer });
    const read = hostServices(store, {}).sessionAttachments;
    const ask = async (a) => { answer = a; await store.listFiles("local:h1", ""); return read("local:h1"); };
    const L = lists([gone("b000001")]), L2 = lists([gone("c000001")]);
    assert.equal(read("local:h1"), undefined);
    assert.deepEqual(await ask({ ok: true, data: { entries: [], count: { attached: 1 }, attachments: L } }), L);
    assert.deepEqual(await ask({ ok: false, error: { code: "unavailable", message: "x" } }), L);
    assert.deepEqual(await ask({ ok: true, data: { entries: [], attachments: L2 } }), L2, "replaced, with or without a count");
    assert.equal(await ask({ ok: true, data: { entries: [], count: { attached: 1 } } }), undefined);
    await ask({ ok: true, data: { entries: [], attachments: L } });
    assert.equal(await ask({ ok: false, error: { code: "forbidden", message: "x" } }), undefined);
    answer = { ok: true, data: { entries: [], attachments: L } };
    await store.refreshFilesCount("local:h1");
    assert.deepEqual(read("local:h1"), L, "the count's own ask carries them too");
});

// --- the exports ---

/** The text's own lines, and for each that names the file, the line written next. */
const nextAfter = (md, file) => { const lines = md.split("\n").filter((l) => l.trim()); return lines.flatMap((l, i) => (l.includes(`File:** ${file}`) || l.includes(`File: ${file}`) ? [lines[i + 1]] : [])); };
const says_ = (lines) => lines.map((l) => l.includes(line));

test("Markdown and HTML say the line right after the deleted file's row, in a run and in a chat", () => {
    const s = run("ex1");
    const chat = { hash: "ex2", kind: "chat", tag: "chat", createdTs: 1, lastTs: 2, config: {}, turns: [{ id: "t1", ts: 1, user: "u", display: display(entry("a000001"), entry("b000001")), assistant: "ok", status: "ok" }] };
    know({ ex1: RUN_LISTS, ex2: lists([gone("b000001")]) });
    const md = X.serializeSession(s).md;
    assert.deepEqual(says_(nextAfter(md, "old.csv")), [true, false], `the task's older entry, not the follow-up's:\n${md}`);
    assert.deepEqual(says_(nextAfter(md, "c000001.csv")), [true], md);
    assert.equal(md.split(line).length - 1, 2);
    const c = X.serializeSession(chat).md;
    assert.deepEqual(says_(nextAfter(c, "b000001.csv")), [true], c);
    assert.deepEqual(says_(nextAfter(c, "a000001.csv")), [false], c);
    assert.equal(c.split(line).length - 1, 1);
    for (const x of [s, chat]) {
        const html = X.sessionToHtml(x, "doc");
        assert.ok(html.includes(line), x.hash);
    }
});

test("with nothing known, the exports are as before", () => {
    const s = run("ex3");
    services.installServices({ ...ext, sessionAttachments: undefined });
    const bare = [X.serializeSession(s).md, X.sessionToHtml(s, "doc")];
    know({ ex3: lists([]) });
    assert.deepEqual([X.serializeSession(s).md, X.sessionToHtml(s, "doc")], bare);
    know({});
    assert.deepEqual([X.serializeSession(s).md, X.sessionToHtml(s, "doc")], bare);
    assert.equal(bare.join("").includes("Deleted"), false);
});

test("the JSON export carries the deleted records in deletedFiles, to its schema, and no field without them", async () => {
    run("ex4").agentConfig = undefined;   // the fixture states no options, which the schema leaves out rather than null
    const saved = [];
    const exported = async (known) => {
        services.installServices({ ...ext, sessionAttachments: () => known, saveFile: (_n, blob) => saved.push(blob) });
        X.exportSessionJson("ex4");
        return JSON.parse(await saved.at(-1).text());
    };
    const out = await exported(lists([{ ...gone("b000001"), path: "/x" }]));
    assert.deepEqual(out.session.deletedFiles, [gone("b000001")]);
    const schema = JSON.parse(readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"));
    assert.deepEqual(validateSchema(out, schema), []);
    // UPGRADE: an export written when the person was the only one who could delete, and one from before the field, still fit.
    const older = structuredClone(out), oldest = structuredClone(out);
    older.session.deletedFiles = [{ id: "b000001", name: "b000001.csv", size: 900, turn: 1, at: 1798207380000, by: "person" }];
    delete oldest.session.deletedFiles;
    for (const doc of [older, oldest]) assert.deepEqual(validateSchema(doc, schema), []);
    const both = await exported(lists([gone("b000001"), gone("b000003", { by: "run" })]));
    assert.deepEqual(both.session.deletedFiles.map((d) => d.by), ["person", "run"]);
    assert.deepEqual(validateSchema(both, schema), []);
    // A record that does not fit the published type is left out whole; the good one beside it stays.
    const misfits = [null, "x", {}, ...Object.entries({ id: ["", 7, undefined], name: [7, undefined], size: ["900", -1, 1.5, NaN, undefined], turn: [0, -1, 1.5, "1", undefined], at: ["now", NaN, Infinity, 8.64e15 + 1, undefined], by: ["model", undefined] })
        .flatMap(([k, vs]) => vs.map((v) => gone("b000002", { [k]: v })))];
    for (const m of misfits) assert.deepEqual((await exported(lists([m, gone("b000001")]))).session.deletedFiles, [gone("b000001")], JSON.stringify(m));
    for (const none of [undefined, lists([]), lists(misfits)]) assert.equal("deletedFiles" in (await exported(none)).session, false);
});
