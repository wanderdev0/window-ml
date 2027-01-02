// task-say.test.mjs — a detached call's result as the run reads and shows it (docs/spec/ASYNC_CALLS.md, mode 1): the
// loop pushes it as a user-role message that no one typed, `ml.current.meta` names its task, only the worker can write
// its event (`agent-task-say`), and the transcript and both exports name the task as its speaker, never "you".

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { runOn } from "./isolated-harness.mjs";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { runAgentLoop } from "../src/agent/agent-loop.ts";
import { pageMayWrite } from "../src/event-admission.ts";
import { SessionIndex } from "../src/session/session-index.ts";
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { rasterDataUrl, imageRefusedNote } = await import("../src/raster.ts");
const { PAGE_TABLE_CAPS } = await import("../src/table/page-table-caps.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");
import { readFileSync } from "node:fs";

after(closeSidebarWorlds);

const RESULT = "[task t1a2b3c done after 47 s: ml.sh exit 0, ok; stdout empty; stderr empty]";
const taskSay = (hash, over = {}) => ({ kind: "agent-task-say", id: hash, ts: Date.now() + 1, save: false, session: { hash, turn: 0 }, text: RESULT, task: "t1a2b3c", status: "done", ms: 47000, code: 0, ...over });

// --- the loop: a task's result is a user-role message no one typed ---

test("a drained task result is a user message whose meta names the task, with no surface or client, and the latest sender stays the person's", async () => {
    let snap;
    const queued = [];
    const turns = [
        { content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js: "1" } }] },
        { content: "", tool_calls: [{ id: "c2", name: "exec", arguments: { js: "2" } }] },
        { content: "done", tool_calls: [] },
    ];
    let i = 0, n = 0;
    await runAgentLoop("build it", { tools: [{ name: "exec" }], runHash: "h1", origin: { surface: "hud" }, contextSink: (f) => { snap = f; } }, {
        callModel: async () => turns[i++] || { content: "" },
        runTool: async () => { if (n++ === 0) queued.push({ text: RESULT, task: "t1a2b3c" }); else queued.push("and the tests?"); return { result: "ok" }; },
        approve: async () => true, autoApprove: () => "readonly",
        buildMessages: (task) => [{ role: "system", content: "sys" }, { role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => m.push({ role: "tool", tool_call_id: call.id, content: result }),
        pushUser: (m, text) => m.push({ role: "user", content: text }),
        drainInbox: () => queued.splice(0),
    });
    const s = snap({ model: "m" });
    const users = s.messages.map((m, j) => [m, s.meta[j]]).filter(([m]) => m.role === "user");
    assert.deepEqual(users.map(([m]) => m.content), ["build it", RESULT, "and the tests?"]);
    const [, task] = users[1];
    assert.equal(task.task, "t1a2b3c");
    assert.equal(task.surface, null, "a task's result claims a surface");
    assert.equal(task.client, undefined, "a task's result claims a sender");
    assert.equal(users[0][1].task, undefined, "the person's message is marked as a task's");
    assert.equal(users[2][1].surface, "hud", "a task's result replaced the run's latest origin");
    assert.deepEqual(s.client, users[2][1].client, "ml.current.client is the latest PERSON's");
});

// --- the event: only the worker writes it ---

test("a page can never write agent-task-say: event admission refuses it, and the session index takes it only from the worker, once per task", () => {
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-task-say", claim), false, claim);
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa0009";
    assert.equal(ix.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 1, trusted: true }).accepted, true);
    assert.equal(ix.ingest(taskSay(h), { tabId: 1, trusted: false, page: { url: "https://site/", title: "x" } }).accepted, false, "a page wrote a task's result");
    assert.equal(ix.ingest(taskSay(h), { tabId: 1, trusted: true }).accepted, true, "positive control: the worker's is taken");
    assert.equal(ix.ingest(taskSay(h), { tabId: 1, trusted: true }).accepted, false, "a replay of the same task's result was kept twice");
    assert.equal(ix.ingest(taskSay(h, { task: "tffffff" }), { tabId: 1, trusted: true }).accepted, true, "another task's result was taken for a duplicate");
});

// --- the exports: what the model read, under the task's name ---

const session = () => ({
    hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], steps: [],
    task: "build it",
    says: [{ text: RESULT, ts: 3, atStep: 1, seen: true, task: "t1a2b3c" }, { text: "and the tests?", ts: 4, atStep: 1 }],
    answers: [{ text: "done", ts: 5, atStep: 2, status: "ok" }],
});

test("the Markdown export heads a task's result with the task, keeps its text whole, and never as User Asked", () => {
    const { md } = serializeSession(session());
    assert.match(md, /Task t1a2b3c Result/);
    assert.ok(md.includes(RESULT), "the text the model read is not in the export");
    assert.equal((md.match(/User Asked/g) || []).length, 1, "the person's follow-up and nothing else is User Asked");
});

test("the JSON export marks a task's result with its task id, and the person's message with none", () => {
    const msgs = sessionToJson(session()).session.messages;
    const task = msgs.find((m) => m.text === RESULT), person = msgs.find((m) => m.text === "and the tests?");
    assert.equal(task.role, "user");
    assert.equal(task.task, "t1a2b3c");
    assert.equal(person.task, undefined);
});

// --- the transcript: the bubble's speaker is the task ---

test("the sidebar draws a task's result with the task as its speaker, never 'you', and the person's own message as 'you'", async () => {
    const s = await loadSidebarWorld({});
    const h = "taskrun1";
    await s.dispatch(agentStart(h, "build it", "m"));
    await s.dispatch(taskSay(h));
    await s.flush();
    s.shadow.querySelector(".row").click();
    await s.flush();
    const bubbles = [...s.window.document.querySelectorAll(".msg.user")];
    const whos = bubbles.map((e) => e.querySelector(".who")?.textContent);
    assert.deepEqual(whos, ["you", "task t1a2b3c"], JSON.stringify(whos));
    assert.ok(bubbles[1].classList.contains("from-task"));
    assert.ok(bubbles[1].textContent.includes("ml.sh exit 0"), "the bubble shows what the model read");
    const labels = (b) => [...b.querySelectorAll("[aria-label], button")].map((e) => e.getAttribute("aria-label") || e.textContent.trim());
    assert.deepEqual(labels(bubbles[0]), ["Copy this message", "Edit this message"], "positive control: the person's message offers Edit");
    assert.deepEqual(labels(bubbles[1]), ["Copy this message"], "a task's result offers an Edit it can never have");
});

// --- the calm surfaces: one quiet line, never a bubble on the person's side ---

test("a task's result is drawn both ways in the transcript, and the calm view's stylesheet shows only the quiet line", async () => {
    const s = await loadSidebarWorld({});
    const h = "taskrun2";
    await s.dispatch(agentStart(h, "build it", "m"));
    await s.dispatch(taskSay(h));
    await s.flush();
    s.shadow.querySelector(".row").click();
    await s.flush();
    const say = s.window.document.querySelector(".task-say");
    assert.ok(say, "no task say in the transcript");
    const line = say.querySelector(":scope > .task-line");
    assert.equal(line.querySelector(".disc-label").textContent, "✓ task t1a2b3c finished · 47 s · exit 0", "the line reads the event's facts, not the text");
    assert.ok(say.querySelector(":scope > .task-dev .msg.user.from-task"), "the dev view's labelled bubble");
    sameNode(line.querySelector(".msg.user, .umsg-acts"), null, "the calm line carries a bubble or its Copy/Edit");
    line.querySelector(".disc-head").click();
    await s.flush();
    assert.equal(line.querySelector(".task-line-raw").textContent, RESULT, "opening the line shows exactly what the model got");
    const css = readFileSync(new URL("../src/sidebar/sidebar.css", import.meta.url), "utf8");
    assert.match(css, /^\.task-say > \.task-line \{ display: none; \}$/m, "the dev view hides the line");
    assert.match(css, /^html\[data-calm\] \.task-say > \.task-line, html\[data-focus\] \.task-say > \.task-line \{ display: block; \}$/m, "the calm view and focus mode show the line");
    assert.match(css, /^html\[data-calm\] \.task-say > \.task-dev, html\[data-focus\] \.task-say > \.task-dev \{ display: none; \}$/m, "the calm view and focus mode hide the bubble");
});

test("the HUD card's Show work draws a task's result as the quiet line, never as 'you asked'", async () => {
    const w = await loadSidebarWorld({ sync: { debugMode: "off" } });
    w.window.postMessage = () => {};
    await w.raw({ __mlSidebarSurface: "card" });
    const h = "taskcard1";
    await w.dispatch(agentStart(h, "build it", "m"));
    await w.dispatch(agentStep(h, 1, { seq: 1, tool: "exec", arguments: { js: "1" }, result: "ok" }));
    await w.dispatch(taskSay(h, { status: "failed", ms: 3000, code: null, task: "t9f8e7d" }));
    await w.dispatch(agentResult(h, "done", 1));
    await w.flush();
    const doc = w.window.document;
    doc.querySelector(".card-work-toggle").click();
    await w.tick();
    const lines = [...doc.querySelectorAll(".task-line")];
    assert.deepEqual(lines.map((l) => l.querySelector(".disc-label").textContent), ["✗ task t9f8e7d failed · 3 s"], "a failed task with no exit code");
    assert.equal([...doc.querySelectorAll(".acard-you")].length, 1, "the task's result became a 'you asked' row");
});

test("the prompt pin lists what someone sent: the task and the person's follow-up, never a task's result", async () => {
    const { promptsOf } = await import("../src/sidebar/transcript/prompt-pin.tsx");
    const rows = promptsOf(session());
    assert.deepEqual(rows.map((r) => [r.key, r.text, r.who]), [["task", "build it", "you"], ["s1", "and the tests?", "you"]]);
});

// --- the picture a task's result carried ---

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const SAID = "[task t1a2b3c done after 47 s: Returned an image.]";
/** Every shape that is not a picture a surface may draw: nothing may be drawn from it, and nothing fetched. */
const REFUSED = {
    "an http URL": "http://evil.test/a.png",
    "an https URL": "https://evil.test/a.png",
    "an SVG data URL": "data:image/svg+xml;base64,PHN2Zy8+",
    "a non-image data URL": "data:text/html;base64,PHNjcmlwdD4=",
    "a PNG data URL whose bytes are an SVG": `data:image/png;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>')}`,
    "a PNG data URL whose bytes are HTML": `data:image/png;base64,${btoa("<!doctype html><img src=x>")}`,
    "a PNG data URL whose bytes are a bitmap's": `data:image/png;base64,${btoa("BM\0\0\0\0\0\0\0\0\0\0\0\0")}`,
    "a PNG data URL cut inside its signature": "data:image/png;base64,iVBORw==",
    "a raster type a step's image does not admit": "data:image/bmp;base64,Qk0AAAAA",
    "a raster data URL with a second URL after the base64": `${PNG} https://evil.test/b.png`,
    "a raster data URL with markup after the base64": `${PNG}"><img src="https://evil.test/c.png">`,
    "a number": 7,
    "an object": { src: PNG },
    "an array": [PNG],
};
let shown = 0;
/** The session the reducer holds after a run's start and one task result. */
function reduced(over) {
    const h = `taskpic${++shown}`;
    onDebug(agentStart(h, "build it", "m"));
    onDebug(taskSay(h, { text: SAID, ...over }));
    return sessionMap.get(h);
}
/** The transcript of a run with one task result, its quiet line opened. */
async function drawn(h, over) {
    const w = await loadSidebarWorld({});
    await w.dispatch(agentStart(h, "build it", "m"));
    await w.dispatch(taskSay(h, { text: SAID, ...over }));
    await w.flush();
    w.shadow.querySelector(".row").click();
    await w.flush();
    w.window.document.querySelector(".task-say .task-line .disc-head").click();
    await w.flush();
    const say = w.window.document.querySelector(".task-say");
    const srcs = (sel) => [...say.querySelectorAll(sel)].map((i) => i.getAttribute("src"));
    return { w, line: srcs(":scope > .task-line img"), bubble: srcs(":scope > .task-dev img"), all: [...w.window.document.querySelectorAll("img")].map((i) => i.getAttribute("src")) };
}

test("the picture is drawn under the opened task line and by the dev view's bubble, named for the task and not as one you sent", async () => {
    const { w, line, bubble } = await drawn("taskpicsee", { image: PNG });
    assert.deepEqual(line, [PNG], "the calm line");
    assert.deepEqual(bubble, [PNG], "the dev view's bubble");
    assert.deepEqual([...w.window.document.querySelectorAll(".task-say img")].map((i) => i.alt), ["Image from task t1a2b3c", "Image from task t1a2b3c"]);
});

/** The HUD card of a finished run with one task result, Show work and the task's line opened. */
async function carded(h, over) {
    const w = await loadSidebarWorld({ sync: { debugMode: "off" } });
    w.window.postMessage = () => {};
    await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart(h, "build it", "m"));
    await w.dispatch(agentStep(h, 1, { seq: 1, tool: "exec", arguments: { js: "1" }, result: "ok" }));
    await w.dispatch(taskSay(h, { text: SAID, ...over }));
    await w.dispatch(agentResult(h, "done", 1));
    await w.flush();
    w.window.document.querySelector(".card-work-toggle").click();
    await w.tick();
    w.window.document.querySelector(".task-line .disc-head").click();
    await w.flush();
    return w;
}

test("the HUD card's Show work draws the picture under its task line", async () => {
    const w = await loadSidebarWorld({ sync: { debugMode: "off" } });
    w.window.postMessage = () => {};
    await w.raw({ __mlSidebarSurface: "card" });
    const h = "taskpiccard";
    await w.dispatch(agentStart(h, "build it", "m"));
    await w.dispatch(agentStep(h, 1, { seq: 1, tool: "exec", arguments: { js: "1" }, result: "ok" }));
    await w.dispatch(taskSay(h, { text: SAID, image: PNG }));
    await w.dispatch(agentResult(h, "done", 1));
    await w.flush();
    w.window.document.querySelector(".card-work-toggle").click();
    await w.tick();
    w.window.document.querySelector(".task-line .disc-head").click();
    await w.flush();
    assert.deepEqual([...w.window.document.querySelectorAll(".task-line img")].map((i) => i.getAttribute("src")), [PNG]);
});

test("both exports draw the picture: a sidecar after the text in Markdown, an inline image in the PDF document, images on the JSON message", () => {
    const s = reduced({ image: PNG });
    const { md, images } = serializeSession(s);
    assert.deepEqual(images.map((i) => i.name), ["images/say-0-task-img.png"]);
    assert.ok(md.indexOf("![image from task t1a2b3c](images/say-0-task-img.png)") > md.indexOf(SAID), "the picture is not after the text");
    assert.ok(sessionToHtml(s, "t").includes(`<img src="${PNG}" alt="image from task t1a2b3c">`));
    assert.deepEqual(sessionToJson(s).session.messages.find((m) => m.task).images, [PNG]);
});

for (const [shape, value] of Object.entries(REFUSED)) {
    test(`${shape} as a task's picture draws nothing and fetches nothing: no img on screen, none in either export`, async () => {
        const s = reduced({ image: value });
        assert.equal(s.says[0].images, undefined);
        const { md, images } = serializeSession(s);
        assert.deepEqual(images, []);
        assert.doesNotMatch(md, /!\[|<img|evil\.test/);
        assert.doesNotMatch(sessionToHtml(s, "t"), /<img|evil\.test/);
        const json = sessionToJson(s);
        assert.equal(json.session.messages.find((m) => m.task).images, undefined);
        assert.equal(json.session.messages.find((m) => m.task).text, SAID, "the text is still there");
        const { all } = await drawn(`taskpicno${++shown}`, { image: value });
        assert.deepEqual(all, []);
    });
}

test("in the JSON export neither a step nor a task's message holds a refused shape", () => {
    const h = "taskpicstep";
    const url = REFUSED["an https URL"];
    onDebug(agentStart(h, "build it", "m"));
    onDebug(agentStep(h, 1, { seq: 1, tool: "python_exec", arguments: { code: "1" }, result: "Returned an image.", renderOut: { type: "python-out", image: url } }));
    onDebug(taskSay(h, { text: SAID, image: url }));
    const json = sessionToJson(sessionMap.get(h)).session;
    assert.equal(json.steps[0].renderOut.image, undefined);
    assert.equal(json.steps[0].imageRefused, "type");
    assert.equal(json.messages.find((m) => m.task).images, undefined);
});

test("a task's picture is held to a step image's size: one at the cap passes and one past it does not", () => {
    const head = "data:image/png;base64,iVBORw0KGgoA";
    const at = head + "A".repeat(PAGE_TABLE_CAPS.html - head.length);
    assert.equal(rasterDataUrl(at), at);
    assert.equal(rasterDataUrl(`${at}A`), null);
});

test("each of the four formats passes by its first bytes, also when the declared type names another of them", () => {
    const bytes = { png: "\x89PNG\r\n\x1a\n", jpeg: "\xff\xd8\xff\xe0", gif: "GIF89a", webp: "RIFF\0\0\0\0WEBP" };
    for (const [format, head] of Object.entries(bytes)) for (const type of ["png", "jpg", "jpeg", "gif", "webp"]) {
        const url = `data:image/${type};base64,${btoa(head)}`;
        assert.equal(rasterDataUrl(url), url, `${format} bytes declared ${type}`);
    }
});

test("UPGRADE: a stored event with no picture reads as before, and one with a picture still shows the same text to a reader of the old fields", () => {
    const before = reduced({}), after = reduced({ image: PNG });
    assert.equal("images" in before.says[0], false);
    assert.equal("omitted" in before.says[0], false);
    assert.deepEqual(serializeSession(before).images, []);
    const { images: _images, ts: _a, ...old } = after.says[0];
    const { ts: _b, ...was } = before.says[0];
    assert.deepEqual(old, was, "the picture changed something an older reader reads");
    assert.ok(serializeSession(after).md.includes(SAID));
});

test("a picture a hub left out of a task's event is said on its line, and the text stays", async () => {
    const { w, all } = await drawn("taskpiccut", { omitted: ["images"] });
    assert.deepEqual(all, []);
    const line = w.window.document.querySelector(".task-line");
    assert.equal(line.querySelector(".task-line-raw").textContent, SAID);
    assert.ok(line.textContent.includes("Too large to show over the hub"));
    const bubble = w.window.document.querySelector(".task-say > .task-dev");
    assert.ok(bubble.textContent.includes("Too large to show over the hub"), "the dev view's bubble");
    const card = await carded("taskpiccutcard", { omitted: ["images"] });
    assert.ok(card.window.document.querySelector(".task-line").textContent.includes("Too large to show over the hub"), "the card");
});

test("a page, and any sender the session index does not trust, cannot put a picture on a task: the event is refused whole", () => {
    for (const claim of ["none", "hosts", "owns"]) assert.equal(pageMayWrite("agent-task-say", claim), false, claim);
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const h = "aaaa000a";
    ix.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 4, config: null }, { tabId: 1, trusted: true });
    assert.equal(ix.ingest(taskSay(h, { image: PNG }), { tabId: 1, trusted: false, page: { url: "https://site/", title: "x" } }).accepted, false);
    assert.equal(ix.ingest(taskSay(h, { image: PNG }), { tabId: 1, trusted: true }).accepted, true, "positive control");
});

// --- a task's picture the check refused: the note in its place ---

const NOTE_TYPE = "This result came with an image that is not shown: it is not a PNG, JPEG, GIF or WebP.";
const NOTE_SIZE = "This result came with an image that is not shown: it is too large.";

for (const [why, note] of [["type", NOTE_TYPE], ["size", NOTE_SIZE]]) {
    test(`a picture refused by ${why} is said on the calm line, by the dev view's bubble and on the HUD card`, async () => {
        const { w, all } = await drawn(`taskpicwhy${why}`, { imageRefused: why });
        assert.deepEqual(all, []);
        assert.ok(w.window.document.querySelector(".task-say > .task-line").textContent.includes(note), "the calm line");
        assert.ok(w.window.document.querySelector(".task-say > .task-dev").textContent.includes(note), "the dev view's bubble");
        const card = await carded(`taskpicwhycard${why}`, { imageRefused: why });
        assert.ok(card.window.document.querySelector(".task-line").textContent.includes(note), "the card");
    });

    test(`both exports say a picture was refused by ${why}: after the text in Markdown and HTML, imageRefused on the JSON message`, () => {
        const s = reduced({ imageRefused: why });
        const { md } = serializeSession(s);
        assert.ok(md.indexOf(note) > md.indexOf(SAID), "the Markdown note is not after the text");
        assert.ok(sessionToHtml(s, "t").includes(note));
        assert.equal(sessionToJson(s).session.messages.find((m) => m.task).imageRefused, why);
    });
}

test("a picture that is drawn has no note on any surface, and no field in the JSON export", async () => {
    const s = reduced({ image: PNG });
    assert.doesNotMatch(serializeSession(s).md, /came with an image/);
    assert.doesNotMatch(sessionToHtml(s, "t"), /came with an image/);
    assert.equal(sessionToJson(s).session.messages.find((m) => m.task).imageRefused, undefined);
    const { w } = await drawn("taskpicnonote", { image: PNG });
    assert.ok(!w.window.document.querySelector(".task-say").textContent.includes("came with an image"));
    const card = await carded("taskpicnonotecard", { image: PNG });
    assert.ok(!card.window.document.querySelector(".task-line").textContent.includes("came with an image"));
});

test("an imageRefused that is neither of the two values is not stored and draws nothing", async () => {
    let n = 0;
    for (const value of ["huge", "<img src=x>", "constructor", 1, true, ["type"], { size: 1 }, ""]) {
        const s = reduced({ imageRefused: value });
        assert.equal("imageRefused" in s.says[0], false, String(value));
        assert.doesNotMatch(serializeSession(s).md, /came with an image/);
        assert.equal(sessionToJson(s).session.messages.find((m) => m.task).imageRefused, undefined);
        const { w } = await drawn(`taskpicodd${n++}`, { imageRefused: value });
        assert.ok(!w.window.document.querySelector(".task-say").textContent.includes("came with an image"));
    }
});

test("an event with both a picture that passes and imageRefused keeps the picture and drops the code", () => {
    const s = reduced({ image: PNG, imageRefused: "type" });
    assert.deepEqual(s.says[0].images, [PNG]);
    assert.equal("imageRefused" in s.says[0], false);
});

test("UPGRADE: a stored event without imageRefused reads as before: no field, no note", () => {
    const s = reduced({});
    assert.equal("imageRefused" in s.says[0], false);
    assert.doesNotMatch(serializeSession(s).md, /came with an image/);
    assert.equal(sessionToJson(s).session.messages.find((m) => m.task).imageRefused, undefined);
});

// What a build before the picture was checked at the task's end wrote: the code is on the event, and the text says nothing of it.
for (const [why, note] of [["type", NOTE_TYPE], ["size", NOTE_SIZE]]) test(`UPGRADE: a stored event with imageRefused "${why}" and no word in its text draws the note in a view and in both exports`, async () => {
    const text = "[task t2e3f4a done after 9 s: Returned an image.]";
    const event = (h) => ({ kind: "agent-task-say", id: h, ts: 1_798_000_000_000, save: false, session: { hash: h, turn: 0 }, text, task: "t2e3f4a", status: "done", ms: 9000, code: null, imageRefused: why });
    const h = `taskoldwhy${why}`;
    onDebug(agentStart(h, "make a chart", "m")); onDebug(event(h));
    const s = sessionMap.get(h);
    assert.ok(serializeSession(s).md.includes(note), "Markdown");
    assert.ok(sessionToHtml(s, "t").includes(note), "HTML");
    const m = sessionToJson(s).session.messages.find((x) => x.task);
    assert.deepEqual([m.imageRefused, m.images, m.text], [why, undefined, text]);
    const { w } = await drawn(h, event(h));
    for (const view of [".task-line", ".task-dev"]) assert.ok(w.window.document.querySelector(`.task-say > ${view}`).textContent.includes(note), view);
});

test("an await's step whose picture was refused: the model, the step in both views and both exports have the same text, and the sentence is in it once", async () => {
    const SVG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"></svg>')}`;
    const SENTENCE = "An image came with this result. You were not given it: it is not a PNG, JPEG, GIF or WebP.";
    let t, step;
    const exec = { name: "exec", args: { js: "1 + 1", world: "isolated" } };
    const { results } = await runOn("userScripts", [exec, { name: "exec", script: () => "2 + 2", world: "isolated" }, {
        name: "task", args: () => { setTimeout(() => t.finish({ text: "Returned an image.", image: SVG }), 60); return { op: "await", id: t.id, timeout_ms: 5_000 }; },
    }], {
        fetches: [], ticks: 8000,
        between: (_i, { bg }) => { t = bg.context.__mlDetachTaskForTest(bg.context.__mlRunStateForTest().controllers[0], "ml.sh"); },
        onEvent: (e) => { if (e.kind === "agent-step" && e.tool === "task" && e.result !== undefined) step = JSON.parse(JSON.stringify(e)); },
    });
    const read = results.at(-1);
    assert.equal(read.split(SENTENCE).length, 2, read);
    assert.equal(step.result, read, "the step's text is the model's");
    assert.equal(JSON.stringify(step).includes(SVG), false);
    const h = "taskawaitrefused", at = { ...step, id: h, session: { hash: h, turn: 0 } };
    onDebug(agentStart(h, "make a chart", "m")); onDebug(at);
    const s = sessionMap.get(h);
    assert.ok(serializeSession(s).md.includes(SENTENCE), "Markdown");
    assert.ok(sessionToHtml(s, "t").replace(/<[^>]+>/g, "").includes(SENTENCE), "HTML, its highlighting aside");
    assert.equal(sessionToJson(s).session.steps[0].result, read, "JSON");
    for (const calm of [false, true]) {
        const w = await loadSidebarWorld({ local: { ml_debug_focus: calm } });
        await w.dispatch(agentStart(h, "make a chart", "m"));
        await w.dispatch(at);
        await w.flush();
        w.shadow.querySelector(".row").click();
        await w.flush();
        const el = w.window.document.querySelector(".astep.tool");
        (el.querySelector(".astep-head") ?? el).click();
        await w.flush();
        assert.ok(w.window.document.querySelector(".astep.tool").textContent.includes(SENTENCE), calm ? "the calm view" : "the dev view");
    }
});

test("the note's list of types is the list the byte check draws", () => {
    const heads = { PNG: "\x89PNG\r\n\x1a\n", JPEG: "\xff\xd8\xff\xe0", GIF: "GIF89a", WebP: "RIFF\0\0\0\0WEBP", BMP: "BM\0\0\0\0\0\0\0\0", TIFF: "II*\0\0\0\0\0", ICO: "\0\0\x01\0\x01\0\0\0", AVIF: "\0\0\0\x1cftypavif", SVG: "<svg></svg>" };
    const drawnNames = Object.keys(heads).filter((name) => ["png", "jpeg", "gif", "webp", name.toLowerCase()].some((type) => rasterDataUrl(`data:image/${type};base64,${btoa(heads[name])}`)));
    const listed = /it is not a (.+)\.$/.exec(imageRefusedNote("type"))[1].split(/, | or /);
    assert.deepEqual(listed, drawnNames);
});

test("a citation given a data URL labelled image/png whose bytes are markup is not drawn as a picture", async () => {
    const cite = async (h, value) => {
        const w = await loadSidebarWorld({});
        await w.dispatch(agentStart(h, "make a chart", "m"));
        await w.dispatch(agentStep(h, 1, { seq: 1, tool: "python_exec", token: "abc1234", result: value, renderOut: { type: "python-out", value } }));
        await w.dispatch({ ...agentResult(h, "Chart: ![chart](@tool:abc1234:out | img)", 1), answer: "" });
        await w.flush();
        w.shadow.querySelector(".row").click();
        await w.flush();
        const tok = w.shadow.querySelector(".msg.asst .answer-rendered .tok-ref");
        assert.ok(tok, "control: the citation is drawn");
        return [...tok.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    };
    assert.deepEqual(await cite("taskpiccitegood", PNG), [PNG], "control: a PNG is drawn");
    assert.deepEqual(await cite("taskpiccitebad", REFUSED["a PNG data URL whose bytes are HTML"]), []);
});
