// redteam-files-delete-attached-view.test.mjs — a hostile stored record or an older message cannot make the deleted-attachment slot or the exports say more than the spec allows (docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows").
// The harness, callers and helpers follow tests/files-deleted-slot-view.test.mjs; the pure rule's own cases are tests/deleted-slot.test.mjs.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { validateSchema } from "./helpers-jsonschema.mjs";
import { sameNode } from "./same-node.mjs";
import "./stub-css.mjs";   // the transcript and the export import a bundled .css (hljs theme)
const require_ = createRequire(import.meta.url);

let h, render, doc, R, S, services, ext, Reply, Detail, Card, X, line, slot;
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
    services = await import("../src/sidebar/services.ts");
    ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
    Reply = await import("../src/sidebar/transcript/reply.tsx");
    Detail = await import("../src/sidebar/transcript/agent-detail.tsx");
    Card = await import("../src/sidebar/card/card-showwork.tsx");
    X = await import("../src/sidebar/export/export.ts");
    const { deletedLine, slotDeleted } = await import("../src/session/deleted-slot.ts");
    line = deletedLine({ at: AT });
    slot = slotDeleted;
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

/** A run as the reducer builds it: a task and a follow-up, each with an older entry and one with an id. */
function run(hash) {
    R.forgetSessionReduced(hash);
    const session = { hash, turn: 0 };
    R.onDebug({ kind: "agent", id: hash, ts: 1000, save: true, session, task: "look", model: "m", maxSteps: 5, config: null, display: display(OLD) });
    R.onDebug({ kind: "agent-say", id: hash, ts: 2000, save: true, session, text: "again", display: display(OLD, entry("c000001")) });
    return S.sessionMap.get(hash);
}
const OLD = entry(null);
const OLD_GONE = gone("b000001", { name: "old.csv" });

// --- the pure rule at its edges ---

test("an empty-string id is still an id: it matches only itself, never the older entry behind it", () => {
    const bare = { name: "old.csv", type: "text/csv", bytes: 900 };
    const r = gone("b000001", { name: "old.csv" });
    assert.equal(slot({ ...bare, id: "" }, 1, [], [r]), undefined, "an id that names no record does not fall back to turn, name and size");
    assert.equal(slot({ ...bare, id: "" }, 1, [], [gone("", { name: "other.csv", size: 1 })])?.id, "");
});

test("a null id is not a missing id: it matches nothing and does not fall back", () => {
    assert.equal(slot({ name: "old.csv", type: "text/csv", bytes: 900, id: null }, 1, [], [gone("b000001", { name: "old.csv" })]), undefined);
});

test("an id is compared as an exact string, case included", () => {
    assert.equal(slot({ name: "a.csv", type: "text/csv", bytes: 900, id: "A000001" }, 1, [], [gone("a000001")]), undefined);
    assert.equal(slot({ name: "a.csv", type: "text/csv", bytes: 900, id: "a000001" }, 1, [], [gone("a000001")])?.id, "a000001");
});

test("an older entry with no known turn (0) never matches a deleted record of a real turn", () => {
    assert.equal(slot({ name: "old.csv", type: "text/csv", bytes: 900 }, 0, [], [OLD_GONE]), undefined);
});

// --- a hostile deleted record is never drawn or spoken ---

const HOSTILE = {
    ...gone("b000001"),
    name: "<img src=x onerror=alert(1)>**x**.csv",
    path: "/etc/passwd",
    device: "phone",
    key: "secret-key-xyz",
    bytes: 123,
    sha256: "deadbeef",
    extra: "not-a-field",
};
const LEAKS = ["/etc/passwd", "phone", "secret-key-xyz", "deadbeef", "not-a-field", "onerror", "<img", "&lt;img", "**x**"];
const EXTRAS = ["/etc/passwd", "phone", "secret-key-xyz", "deadbeef", "not-a-field"];

for (const [where, vnode] of Object.entries(CALLERS)) {
    test(`${where}: a deleted record's extras and markup name never reach the chip or its attributes`, () => {
        know({ s1: lists([HOSTILE]) });
        draw(vnode(display(entry("a000001"), entry("b000001")), "s1"));
        assert.deepEqual(said(), [null, line]);
        const deleted = chips()[1];
        sameNode(deleted.querySelector("button, a, [tabindex], .file-pill-info, img, strong"), null);
        assert.ok(deleted.textContent.includes("b000001.csv"), "the file's name comes from the message, not the record");
        for (const leak of LEAKS) {
            assert.equal(deleted.textContent.includes(leak), false, `text: ${leak}`);
            assert.equal(root().innerHTML.includes(leak), false, `html: ${leak}`);
            for (const el of [deleted, ...deleted.querySelectorAll("*")])
                for (const a of el.attributes) assert.equal(a.value.includes(leak), false, `attribute ${a.name}: ${leak}`);
        }
    });
}

test("the record's own name is never the file's label, and a record matching the entry's name still draws the entry's", () => {
    know({ s1: lists([gone("b000001", { name: "renamed-by-record.csv" })]) });
    draw(CALLERS["a run's message"](display(entry("b000001", { name: "shown-name.csv" })), "s1"));
    assert.deepEqual(said(), [line]);
    assert.ok(chips()[0].textContent.includes("shown-name.csv"));
    assert.equal(root().innerHTML.includes("renamed-by-record.csv"), false);
});

// --- an older entry (the upgrade) at adversarial inputs ---

for (const where of ["a run's message", "the HUD card's trace"]) {
    test(`${where}: an older entry gets no line when a held file or a second deleted file could be the one`, () => {
        const held = { id: "c000001", name: "old.csv", size: 900, turn: 1 };
        know({ s1: lists([OLD_GONE], { held: [held] }) });
        draw(CALLERS[where](display(OLD), "s1"));
        assert.deepEqual(said(), [null], "one held and one deleted fit");
        know({ s1: lists([OLD_GONE, gone("c000002", { name: "old.csv" })]) });
        draw(CALLERS[where](display(OLD), "s1"));
        assert.deepEqual(said(), [null], "two deleted fit");
        know({ s1: lists([gone("b000001", { name: "old.csv", turn: 2 }), gone("c000002", { name: "old.csv", turn: 1, size: 901 })]) });
        draw(CALLERS[where](display(OLD), "s1"));
        assert.deepEqual(said(), [null], "neither fits all three fields");
    });

    test(`${where}: partial lists hide an older entry's line and never an id entry's`, () => {
        know({ s1: lists([OLD_GONE], { partial: true }) });
        draw(CALLERS[where](display(OLD), "s1"));
        assert.deepEqual(said(), [null]);
        know({ s1: lists([gone("b000001", { turn: 7, size: 5, name: "other.csv" })], { partial: true }) });
        draw(CALLERS[where](display(entry("b000001")), "s1"));
        assert.deepEqual(said(), [line], "an id alone matches, whatever the record's fields");
    });
}

test("An older one is matched by turn, name and size against the held and the deleted files together, and gets the line only when exactly one matches and that one is deleted, never by a guess.", { todo: true }, () => {
    know({ s1: lists([OLD_GONE]) });
    draw(CALLERS["a chat turn"](display(OLD), "s1"));
    assert.deepEqual(said(), [line]);
});

test("a chat turn's id entry gets its line", () => {
    know({ s1: lists([OLD_GONE, gone("c000001")]) });
    draw(CALLERS["a chat turn"](display(entry("c000001")), "s1"));
    assert.deepEqual(said(), [line]);
});

test("the run's follow-up never guesses an older entry's turn, even when exactly one record fits", () => {
    const s = run("v3run");
    // Only the task's record fits OLD: the follow-up's old entry has no turn to match it by.
    know({ v3run: lists([OLD_GONE, gone("c000001", { turn: 2 })]) });
    draw(h(Detail.AgentRunView, { s }));
    assert.deepEqual(said(), [line, null, line]);
});

// --- the panel's answer with partial lists ---

test("a panel answer that says partial hides an older entry and keeps an id entry's line; a later whole answer shows both", async () => {
    services.installServices(ext);
    draw(h("div", null, CALLERS["a run's message"](display(OLD, entry("b000001")), "pp9")));
    await until(() => ports.length, "a port");
    assert.deepEqual(said(), [null, null], "not known yet");
    ports[0].answer({ entries: [], attachments: lists([OLD_GONE, gone("b000001")], { partial: true }) });
    await until(() => said()[1] === line, "the id entry's line");
    assert.deepEqual(said(), [null, line]);
    assert.equal(ports[0].closed, 1);
    render(null, root());
    draw(h("div", null, CALLERS["a run's message"](display(OLD), "pp9")));
    await until(() => ports.length === 2, "the ask on reopening");
    assert.deepEqual(said(), [null], "the partial lists held while the new ask is open");
    ports[1].answer({ entries: [], attachments: lists([OLD_GONE]) });
    await until(() => said()[0] === line, "the older entry's line from the whole lists");
    assert.equal(ports[1].closed, 1);
});

// --- the exports ---

/** The text's own lines, and for each that names the file, the line written next. */
const nextAfter = (md, file) => { const lines = md.split("\n").filter((l) => l.trim()); return lines.flatMap((l, i) => (l.includes(`File:** ${file}`) || l.includes(`File: ${file}`) ? [lines[i + 1]] : [])); };
const says_ = (lines) => lines.map((l) => l.includes(line));

test("Markdown, HTML and JSON carry a hostile record's six fields only, its name and extras never, and the conversation verbatim", async () => {
    const s = run("exh");
    s.agentConfig = undefined;
    const marker = "EXPORT CONVERSATION MARKER 4f2";
    s.task = `look ${marker}`;
    s.taskDisplay = { ...s.taskDisplay, typed: `look ${marker}` };
    const saved = [];
    // Matched by the id alone, on a turn the record does not share.
    const hostile = { ...HOSTILE, id: "c000001", turn: 2 };
    services.installServices({ ...ext, sessionAttachments: () => lists([hostile]), saveFile: (_n, blob) => saved.push(blob) });
    const md = X.serializeSession(s).md, html = X.sessionToHtml(s, "doc");
    assert.ok(md.includes(line), md);
    assert.ok(html.includes(line), html);
    assert.ok(md.includes(marker), "the conversation's own text stays");
    assert.ok(html.includes(marker), "the conversation's own text stays");
    for (const leak of LEAKS) {
        assert.equal(md.includes(leak), false, `md: ${leak}`);
        assert.equal(html.includes(leak), false, `html: ${leak}`);
    }
    X.exportSessionJson("exh");
    const out = JSON.parse(await saved.at(-1).text());
    assert.deepEqual(out.session.deletedFiles, [{ id: "c000001", name: HOSTILE.name, size: 900, turn: 2, at: AT, by: "person" }]);
    assert.deepEqual(Object.keys(out.session.deletedFiles[0]).sort(), ["at", "by", "id", "name", "size", "turn"]);
    for (const leak of EXTRAS) assert.equal(JSON.stringify(out).includes(leak), false, `json: ${leak}`);
    const schema = JSON.parse(readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"));
    assert.deepEqual(validateSchema(out, schema), []);
});

test("JSON export drops every deleted record that does not fit the published type, keeps the ones that do without their extras, and names none when none fits", async () => {
    const s = run("expdrop");
    s.agentConfig = undefined;
    const saved = [];
    const bad = [
        { ...gone("d000001"), size: -1 },
        { ...gone("d000002"), size: 1.5 },
        { ...gone("d000003"), turn: 0 },
        { ...gone("d000004"), by: "worker" },
        { ...gone("d000005"), at: NaN },
        { ...gone("d000006"), at: 8.64e15 + 1 },
        { ...gone("d000007"), name: 7 },
        { ...gone(""), name: "empty.csv" },
        { name: "no-id.csv", size: 1, turn: 1, at: AT, by: "person" },
        null,
    ];
    services.installServices({ ...ext, sessionAttachments: () => lists(bad), saveFile: (_n, blob) => saved.push(blob) });
    X.exportSessionJson("expdrop");
    const out = JSON.parse(await saved.at(-1).text());
    assert.equal(out.session.deletedFiles, undefined, "no record fits, so the export names none");
    const one = { ...gone("d000008"), extra: "/etc/passwd" };
    services.installServices({ ...ext, sessionAttachments: () => lists([...bad, one]), saveFile: (_n, blob) => saved.push(blob) });
    X.exportSessionJson("expdrop");
    const kept = JSON.parse(await saved.at(-1).text());
    assert.deepEqual(kept.session.deletedFiles, [{ id: "d000008", name: "d000008.csv", size: 900, turn: 1, at: AT, by: "person" }]);
    assert.equal(JSON.stringify(kept).includes("/etc/passwd"), false);
    const schema = JSON.parse(readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"));
    assert.deepEqual(validateSchema(kept, schema), []);
});

test("partial lists hide an older entry's status line in Markdown and HTML and keep the id entry's, with a whole list showing both", () => {
    const s = run("exp");
    const deleted = [OLD_GONE, gone("c000001", { turn: 2 })];
    know({ exp: lists(deleted, { partial: true }) });
    const partialMd = X.serializeSession(s).md, partialHtml = X.sessionToHtml(s, "doc");
    assert.deepEqual(says_(nextAfter(partialMd, "old.csv")), [false, false], partialMd);
    assert.deepEqual(says_(nextAfter(partialMd, "c000001.csv")), [true], partialMd);
    assert.equal(partialMd.split(line).length - 1, 1);
    assert.equal(partialHtml.split(line).length - 1, 1);
    know({ exp: lists(deleted) });
    const wholeMd = X.serializeSession(s).md, wholeHtml = X.sessionToHtml(s, "doc");
    assert.deepEqual(says_(nextAfter(wholeMd, "old.csv")), [true, false], wholeMd);
    assert.equal(wholeMd.split(line).length - 1, 2);
    assert.equal(wholeHtml.split(line).length - 1, 2);
});
