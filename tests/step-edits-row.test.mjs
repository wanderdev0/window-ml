// step-edits-row.test.mjs — the person's "edited N files" row on a python_exec step (src/sidebar/transcript/step-edits-row.tsx;
// FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 3): collapsed by default, it opens to each file's diff, or to its sizes
// and why there is none. File names and row text are outside text: drawn as text, never as markup.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { StepEditsRow, STEP_EDITS_VIEWS_MAX } = await import("../src/sidebar/transcript/step-edits-row.tsx");
const { fileGoTo, fileGoToHere, modHeld } = await import("../src/sidebar/transcript/file-goto.ts");
const { installServices, services } = await import("../src/sidebar/services.ts");
const { cursorTip } = await import("../src/sidebar/ui-kit.tsx");
const { ToolStep } = await import("../src/sidebar/transcript/agent-detail.tsx");

const mount = () => { const el = document.createElement("div"); document.body.appendChild(el); return el; };
const flush = () => new Promise((r) => setTimeout(r, 0));
const EDITS = { files: [
    { path: "agent/a.py", change: "edited", before: 9, after: 9, rows: [{ kind: "del", text: "old = 1", a: 1 }, { kind: "add", text: "new = 2", b: 1 }] },
    { path: "agent/b.bin", change: "edited", before: 5, after: 6, stat: "binary" },
    { path: "agent/c.txt", change: "edited", before: 7, after: 8, stat: "shared" },
    { path: "agent/big.txt", change: "edited", before: 100, after: 200, stat: "long" },
], more: 2 };
/** The row's toggle: its one control. */
const toggle = (root) => root.querySelector("button[aria-expanded]") ?? assert.fail(`no toggle: ${root.innerHTML}`);

// --- the collapsed row ---

test("collapsed by default: one line counting every file the cell changed, the stored entries and the rest", () => {
    const root = mount();
    render(h(StepEditsRow, { edits: EDITS }), root);
    assert.match(root.textContent, /edited 6 files/);
    assert.equal(toggle(root).getAttribute("aria-expanded"), "false");
    assert.ok(!root.textContent.includes("old = 1"), "no diff is drawn while collapsed");
    render(null, root);
});

test("one file reads in the singular", () => {
    const root = mount();
    render(h(StepEditsRow, { edits: { files: [EDITS.files[0]] } }), root);
    assert.match(root.textContent, /edited 1 file\b/);
    render(null, root);
});

test("UPGRADE: a step with no `edits` (stored before slice 3) draws nothing", () => {
    const root = mount();
    render(h(StepEditsRow, { edits: undefined }), root);
    assert.equal(root.innerHTML, "");
    render(null, root);
});

// --- the open row ---

test("opened: each file by path, a diff for one with rows, sizes and why for one without, and the count past the entries", async () => {
    const root = mount();
    render(h(StepEditsRow, { edits: EDITS }), root);
    toggle(root).click(); await flush();
    assert.equal(toggle(root).getAttribute("aria-expanded"), "true");
    const text = root.textContent;
    for (const f of EDITS.files) assert.ok(text.includes(f.path), `${f.path} is not named`);
    assert.ok(root.querySelector(".dline-del")?.textContent.includes("old = 1"), "a.py's removed line");
    assert.ok(root.querySelector(".dline-add")?.textContent.includes("new = 2"), "a.py's added line");
    assert.match(text, /agent\/b\.bin[\s\S]*5[\s\S]*6/, "b.bin's sizes before and after");
    assert.match(text, /also changed outside this cell/, "c.txt's why, in the model line's words");
    assert.match(text, /diff too long to keep/, "big.txt's why");
    assert.match(text, /and 2 more/);
    render(null, root);
});

test("a path and a row's text are drawn as text: markup in either is not markup", async () => {
    const root = mount();
    const evil = { files: [{ path: "agent/<img src=x onerror=alert(1)>.py", change: "new", after: 3, rows: [{ kind: "add", text: "<b>bold</b>", b: 1 }] }] };
    render(h(StepEditsRow, { edits: evil }), root);
    toggle(root).click(); await flush();
    sameNode(root.querySelector("img"), null, "the path became an element");
    sameNode(root.querySelector("b"), null, "the row text became an element");
    assert.ok(root.textContent.includes("<img src=x onerror=alert(1)>"));
    render(null, root);
});

// --- as a list or as cards ---

/** The opened row's List or Cards button. */
const seg = (root, name) => [...root.querySelectorAll(".stedits-mode-seg")].find((b) => b.textContent === name) ?? assert.fail(`no ${name}: ${root.innerHTML}`);
/** Mount the row under `viewKey`, open it, and give back its root. */
async function opened(viewKey, edits = EDITS) {
    const root = mount();
    render(h(StepEditsRow, { edits, viewKey }), root);
    toggle(root).click(); await flush();
    return root;
}

test("opened with two files or more, it is a list by default and Cards shows one file at a time, moved with next", async () => {
    const root = await opened(undefined);
    assert.equal(seg(root, "List").getAttribute("aria-pressed"), "true");
    assert.equal(root.querySelectorAll(".stedits-file").length, EDITS.files.length);
    seg(root, "Cards").click(); await flush();
    assert.equal(seg(root, "Cards").getAttribute("aria-pressed"), "true");
    assert.equal(root.querySelectorAll(".stedits-file").length, 1);
    assert.match(root.querySelector(".card-deck-count").textContent, /1 of 4/);
    assert.ok(root.querySelector(".stedits-file").textContent.includes("agent/a.py"));
    root.querySelector(".card-deck-next").click(); await flush();
    assert.match(root.querySelector(".card-deck-count").textContent, /2 of 4/);
    assert.ok(root.querySelector(".stedits-file").textContent.includes("agent/b.bin"));
    assert.match(root.textContent, /and 2 more/, "the count past the entries is said in cards too");
    render(null, root);
});

test("one file has no switch: it is the list", async () => {
    const root = await opened(undefined, { files: [EDITS.files[0]] });
    sameNode(root.querySelector(".stedits-mode"), null);
    assert.equal(root.querySelectorAll(".stedits-file").length, 1);
    render(null, root);
});

test("a step drawn again (scrolled out of the window and back) keeps cards and its card; with no key nothing is kept", async () => {
    let root = await opened("s:keep");
    seg(root, "Cards").click(); await flush();
    root.querySelector(".card-deck-next").click(); await flush();
    render(null, root);
    root = await opened("s:keep");
    assert.equal(seg(root, "Cards").getAttribute("aria-pressed"), "true");
    assert.match(root.querySelector(".card-deck-count").textContent, /2 of 4/);
    render(null, root);
    root = await opened(undefined);
    assert.equal(seg(root, "List").getAttribute("aria-pressed"), "true");
    render(null, root);
});

test("a python step in the transcript keys its edits row by session and step: drawn again, it keeps cards and its card", async () => {
    const st = { step: 1, localStep: 1, seq: 7, tool: "python_exec", arguments: { code: "x = 1" }, result: "ok", approval: "readonly", edits: EDITS };
    const step = async () => {
        const root = mount();
        render(h(ToolStep, { st, hash: "h-step" }), root); await flush();
        root.querySelector(".astep-head").click(); await flush();   // the step opens to its body, where the edits row is
        toggle(root.querySelector(".stedits") ?? assert.fail(`no edits row: ${root.innerHTML}`)).click(); await flush();
        return root;
    };
    let root = await step();
    seg(root, "Cards").click(); await flush();
    root.querySelector(".card-deck-next").click(); await flush();
    render(null, root);
    root = await step();
    assert.equal(seg(root, "Cards").getAttribute("aria-pressed"), "true", "the step's view was not kept across a remount");
    assert.match(root.querySelector(".card-deck-count").textContent, /2 of 4/);
    render(null, root);
});

test("a step whose view is set again counts as set now: the cap drops the one set longest ago instead", async () => {
    const touch = async (key, act) => { const root = await opened(key); act(root); await flush(); render(null, root); };
    const cards = (root) => seg(root, "Cards").click();
    for (let i = 0; i < STEP_EDITS_VIEWS_MAX; i++) await touch(`s:pad-${i}`, cards);   // every older view is gone
    await touch("s:again", cards);
    for (let i = 0; i < STEP_EDITS_VIEWS_MAX - 1; i++) await touch(`s:fill-${i}`, cards);
    await touch("s:again", (root) => root.querySelector(".card-deck-next").click());   // set again: now the newest
    await touch("s:last", cards);   // one past the cap
    let root = await opened("s:again");
    assert.equal(seg(root, "Cards").getAttribute("aria-pressed"), "true", "the step set again was dropped as if set first");
    assert.match(root.querySelector(".card-deck-count").textContent, /2 of 4/);
    render(null, root);
    root = await opened("s:fill-0");
    assert.equal(seg(root, "List").getAttribute("aria-pressed"), "true", "the step set longest ago was kept");
    render(null, root);
});

test(`at most STEP_EDITS_VIEWS_MAX steps keep their view: past it, the step set longest ago is back to the list`, async () => {
    const asCards = async (key) => { const root = await opened(key); seg(root, "Cards").click(); await flush(); render(null, root); };
    await asCards("s:first");
    for (let i = 0; i < STEP_EDITS_VIEWS_MAX; i++) await asCards(`s:other-${i}`);
    let root = await opened("s:first");
    assert.equal(seg(root, "List").getAttribute("aria-pressed"), "true", "the oldest step's view was not dropped");
    render(null, root);
    root = await opened(`s:other-${STEP_EDITS_VIEWS_MAX - 1}`);
    assert.equal(seg(root, "Cards").getAttribute("aria-pressed"), "true", "the newest step's view was dropped");
    render(null, root);
});

// --- the "go to" gesture on a file name (FILE_ATTACHMENTS.md, "Opening a changed file from its edits row") ---

const MAC = /Mac/i.test(navigator.platform || "");
const nameOf = (root, path) => [...root.querySelectorAll(".stedits-path")].find((n) => n.textContent === path) ?? assert.fail(`no name ${path}`);
const click = (el, init = {}) => el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
const modClick = (el) => click(el, MAC ? { metaKey: true } : { ctrlKey: true });
const press = (el, key) => el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
/** The tip text of a name, drawn from the node the row hands the tooltip. */
const tipText = (el) => {
    cursorTip.value = null;
    for (const t of ["pointermove", "PointerMove"]) el.dispatchEvent(new dom.window.Event(t, { bubbles: true }));
    const box = document.createElement("div");
    render(cursorTip.value?.node, box);
    return box.textContent;
};
const openedWith = async (props) => {
    const root = mount();
    render(h(StepEditsRow, { edits: EDITS, defaultOpen: true, ...props }), root);
    await flush();
    return root;
};
const reset = () => { fileGoTo.value = null; fileGoToHere.value = false; modHeld.value = false; };

test("with the chat page mounted and a session hash, the gesture and Enter on a name request that file", async () => {
    reset(); fileGoToHere.value = true;
    const root = await openedWith({ hash: "aaaa0001" });
    modClick(nameOf(root, "agent/a.py"));
    assert.deepEqual({ hash: fileGoTo.value?.hash, path: fileGoTo.value?.path }, { hash: "aaaa0001", path: "agent/a.py" });
    fileGoTo.value = null;
    press(nameOf(root, "agent/b.bin"), "Enter");
    assert.equal(fileGoTo.value?.path, "agent/b.bin");
    reset(); render(null, root);
});

test("a plain click, another key, no chat page or no hash request nothing", async () => {
    reset(); fileGoToHere.value = true;
    let root = await openedWith({ hash: "aaaa0001" });
    click(nameOf(root, "agent/a.py"));
    press(nameOf(root, "agent/a.py"), "a");
    assert.equal(fileGoTo.value, null);
    render(null, root);
    root = await openedWith({});   // no hash
    modClick(nameOf(root, "agent/a.py")); press(nameOf(root, "agent/a.py"), "Enter");
    assert.equal(fileGoTo.value, null, "no session hash");
    render(null, root);
    fileGoToHere.value = false;
    root = await openedWith({ hash: "aaaa0001" });
    modClick(nameOf(root, "agent/a.py")); press(nameOf(root, "agent/a.py"), "Enter");
    assert.equal(fileGoTo.value, null, "a surface that does not answer the signal");
    reset(); render(null, root);
});

test("the tip gains one line: what the gesture does where it exists, where to go where it does not", async () => {
    reset(); fileGoToHere.value = true;
    let root = await openedWith({ hash: "aaaa0001" });
    const here = tipText(nameOf(root, "agent/a.py"));
    assert.match(here, /^\/files\/agent\/a\.py/);
    assert.match(here, MAC ? /\u2318-click or Enter: open in the files panel$/ : /Ctrl-click or Enter: open in the files panel$/);
    render(null, root);
    fileGoToHere.value = false;
    root = await openedWith({ hash: "aaaa0001" });
    assert.match(tipText(nameOf(root, "agent/a.py")), /Open this session in the chat page to see the file in its files panel\.$/);
    reset(); render(null, root);
});

test("the name is drawn as a link only while the modifier is held and the gesture exists", async () => {
    reset(); fileGoToHere.value = true;
    const root = await openedWith({ hash: "aaaa0001" });
    assert.ok(!nameOf(root, "agent/a.py").classList.contains("stedits-link"));
    modHeld.value = true; await flush();
    assert.ok(nameOf(root, "agent/a.py").classList.contains("stedits-link"));
    fileGoToHere.value = false; await flush();
    assert.ok(!nameOf(root, "agent/a.py").classList.contains("stedits-link"), "no gesture, no link");
    reset(); render(null, root);
});

// --- a surface with no files panel of its own: the DevTools panel and the overlay sidebar ---

test("with no chat page mounted, the service gets the hash and path; the chat page's own panel wins where it is mounted", async () => {
    reset();
    const before = services(), asked = [];
    installServices({ ...before, openChatAtFile: (hash, path) => asked.push([hash, path]) });
    try {
        let root = await openedWith({ hash: "local:aaaa0001" });
        const name = nameOf(root, "agent/a.py");
        assert.match(tipText(name), /or Enter: open in the chat page's files panel$/);
        click(name);
        assert.deepEqual(asked, [], "a plain click opens nothing");
        modClick(name); press(nameOf(root, "agent/b.bin"), "Enter");
        assert.deepEqual(asked, [["local:aaaa0001", "agent/a.py"], ["local:aaaa0001", "agent/b.bin"]]);
        assert.equal(fileGoTo.value, null, "no request is left here for a panel that is not");
        render(null, root);
        root = await openedWith({});   // no hash
        modClick(nameOf(root, "agent/a.py"));
        assert.equal(asked.length, 2, "no session, no gesture");
        render(null, root);
        fileGoToHere.value = true;
        root = await openedWith({ hash: "aaaa0001" });
        modClick(nameOf(root, "agent/a.py"));
        assert.equal(asked.length, 2);
        assert.equal(fileGoTo.value?.path, "agent/a.py");
        render(null, root);
    } finally { installServices(before); reset(); }
});

// --- a refused open says so beside the name that was clicked ---

/** Open the row over a service that gives `answer`, click agent/a.py, and give the file's row once the answer is in. */
const clickedWithAnswer = async (answer) => {
    reset();
    const before = services(), asked = [];
    installServices({ ...before, openChatAtFile: (hash, path) => { asked.push([hash, path]); return Promise.resolve(answer); } });
    const root = await openedWith({ hash: "local:aaaa0001" });
    modClick(nameOf(root, "agent/a.py"));
    await flush(); await flush();
    assert.equal(asked.length, 1, "the service was asked once");
    const file = nameOf(root, "agent/a.py").closest(".stedits-file");
    return { file, root, done: () => { render(null, root); installServices(before); reset(); } };
};
const statusText = (el) => [...el.querySelectorAll('[role="status"]')].map((n) => n.textContent.trim()).join("");

const REFUSED = { ok: false, refused: true }, FAILED = { ok: false, refused: false };
for (const [what, answer, sentence] of [
    ["a refused open says the session was not saved or was deleted, in that file's row", REFUSED, "This file can't be opened: its session was not saved, or it was deleted."],
    ["an open that failed any other way says to try again, in that file's row", FAILED, "This file can't be opened right now. Try again."],
]) test(what, async () => {
    const { file, done } = await clickedWithAnswer(answer);
    try { assert.equal(file.querySelector('[role="status"] .warn-card .warn-body')?.textContent, sentence, "the warning card beside the clicked name"); }
    finally { done(); }
});

test("an accepted open shows no message", async () => {
    const { root, done } = await clickedWithAnswer({ ok: true });
    try { assert.equal(statusText(root), ""); }
    finally { done(); }
});

test("the message goes when the click is tried again", async () => {
    reset();
    const before = services(), answers = [REFUSED, { ok: true }];
    installServices({ ...before, openChatAtFile: () => Promise.resolve(answers.shift()) });
    const root = await openedWith({ hash: "aaaa0001" });
    try {
        const file = () => nameOf(root, "agent/a.py").closest(".stedits-file");
        modClick(nameOf(root, "agent/a.py")); await flush(); await flush();
        assert.notEqual(statusText(file()), "");
        modClick(nameOf(root, "agent/a.py")); await flush(); await flush();
        assert.equal(statusText(file()), "");
    } finally { render(null, root); installServices(before); reset(); }
});

test("in cards mode a refusal stays with its own file, not the card shown in its place", async () => {
    const { root, done } = await clickedWithAnswer(REFUSED);
    try {
        seg(root, "Cards").click(); await flush();
        modClick(nameOf(root, "agent/a.py")); await flush(); await flush();
        assert.notEqual(statusText(root), "", "the card clicked says so");
        root.querySelector('button[aria-label="Next file"]').click(); await flush();
        assert.ok(nameOf(root, "agent/b.bin"));
        assert.equal(statusText(root), "");
    } finally { done(); }
});

test("an opener that answers nothing shows no message, and every file row holds its live region before any click", async () => {
    reset();
    const before = services();
    installServices({ ...before, openChatAtFile: () => {} });
    const root = await openedWith({ hash: "aaaa0001" });
    try {
        assert.equal(root.querySelectorAll('.stedits-file [role="status"]').length, EDITS.files.length);
        modClick(nameOf(root, "agent/a.py")); await flush(); await flush();
        assert.equal(statusText(root), "");
    } finally { render(null, root); installServices(before); reset(); }
});

test("the extension's opener answers ok for the worker's data: true, refused for its refusal, and failed for anything else", async () => {
    const { extensionServices } = await import("../src/sidebar/services-ext.ts");
    const had = globalThis.chrome;
    try {
        for (const [reply, lastError, want] of [
            [{ data: true }, undefined, { ok: true }], [{ error: "refused" }, undefined, REFUSED], [{ error: "No window" }, undefined, FAILED],
            [undefined, { message: "no receiver" }, FAILED], [undefined, undefined, FAILED]]) {
            globalThis.chrome = { runtime: { lastError, sendMessage: (_msg, cb) => cb(reply) } };
            assert.deepEqual(await extensionServices.openChatAtFile("local:aaaa0001", "agent/a.py"), want, JSON.stringify({ reply, lastError }));
        }
        globalThis.chrome = { runtime: { sendMessage: () => { throw new Error("context invalidated"); } } };
        assert.deepEqual(await extensionServices.openChatAtFile("aaaa0001", "agent/a.py"), FAILED);
    } finally { globalThis.chrome = had; }
});
