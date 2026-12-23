// --- a completion list that is open while the panel re-reads a live run ---
// The Run state console is the bench's CodeMirror editor, and on a live turn the panel re-renders as each read lands.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let win, h, render, act, V, EditorView, completionStatus, answer, shapeOf;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    for (const k of ["window", "document", "Node", "HTMLElement", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Element", "Range", "KeyboardEvent", "DOMRect", "Window"]) globalThis[k] = k === "window" ? win : win[k];
    win.Range.prototype.getClientRects = () => [];
    win.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async () => {} }, platform: "Test" } });
    // Every read answers with a NEW shape object of the same content, as a live run's refresh does.
    shapeOf = () => ({ t: "object", keys: { ml: { t: "object", keys: { current: { t: "object", keys: { messages: { t: "array", n: 2, item: { t: "object", keys: {} } } } } } } } });
    globalThis.chrome = {
        runtime: { sendMessage: (_m, cb) => cb({ data: { ts: Date.now(), members: [], entries: [], shape: shapeOf(), watches: [] } }), lastError: undefined },
        storage: { local: { get: (_k, cb) => cb({}), set: () => {} } },
    };
    ({ h, render } = require_("preact"));
    ({ act } = require_("preact/test-utils"));
    await import("../src/sidebar/cm-editor.ts");
    ({ EditorView } = await import("@codemirror/view"));
    ({ completionStatus } = await import("@codemirror/autocomplete"));
    V = await import("../src/sidebar/run-state-view.tsx");
});

// The view polls on an interval: unmount, or the runner never exits.
after(() => { act(() => render(null, win.document.getElementById("root"))); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("an open completion list survives the panel re-reading the run: a new but equal shape closes nothing", async () => {
    V.consoleEntries.value = [];
    V.watches.value = [];
    const host = win.document.getElementById("root");
    await act(async () => { render(h(V.RunStateView, { run: "r1" }), host); });
    await act(async () => { await wait(30); });
    const dom = host.querySelector(".rstate-code .cm-editor");
    assert.ok(dom, "CodeMirror is the console's editor here");
    const view = EditorView.findFromDOM(dom);
    view.focus();
    const text = "ml.current.mes";
    view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
    await act(async () => { await wait(250); });
    assert.equal(completionStatus(view.state), "active", "the list is open");
    // The panel reads again: a new dump, a new shape object, the same content.
    await act(async () => { V.addWatch("ml.current.run"); });
    await act(async () => { await wait(50); });
    assert.equal(view.state.doc.toString(), text, "the editor's text is untouched");
    assert.equal(completionStatus(view.state), "active", "the list is still open");
    V.watches.value = [];
});

// --- Tab right after a keystroke takes the list's row, though the list is still re-asking ---

test("Tab pressed straight after the last keystroke takes the completion; it does not indent the line", async () => {
    V.consoleEntries.value = [];
    const host = win.document.getElementById("root");
    await act(async () => { render(null, host); });
    await act(async () => { render(h(V.RunStateView, { run: "r1" }), host); });
    await act(async () => { await wait(30); });
    const view = EditorView.findFromDOM(host.querySelector(".rstate-code .cm-editor"));
    view.focus();
    view.dispatch({ changes: { from: 0, insert: "ml.current.me" }, selection: { anchor: 13 }, userEvent: "input.type" });
    await act(async () => { await wait(250); });
    assert.equal(completionStatus(view.state), "active");
    view.dispatch({ changes: { from: 13, insert: "s" }, selection: { anchor: 14 }, userEvent: "input.type" });
    const status = completionStatus(view.state);
    const tab = new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(tab);
    await act(async () => { await wait(250); });
    assert.equal(status, "pending", "the list is re-asking after the keystroke (the state this row is about)");
    assert.equal(view.state.doc.toString(), "ml.current.messages", `Tab took the row, not an indent (status was ${status})`);
});

test("Tab pressed while the list is re-asking, when nothing is offered after all, still indents", async () => {
    const host = win.document.getElementById("root");
    await act(async () => { render(null, host); });
    await act(async () => { render(h(V.RunStateView, { run: "r1" }), host); });
    await act(async () => { await wait(30); });
    const view = EditorView.findFromDOM(host.querySelector(".rstate-code .cm-editor"));
    view.focus();
    view.dispatch({ changes: { from: 0, insert: "ml.current.me" }, selection: { anchor: 13 }, userEvent: "input.type" });
    await act(async () => { await wait(250); });
    view.dispatch({ changes: { from: 13, insert: "zq" }, selection: { anchor: 15 }, userEvent: "input.type" });
    view.contentDOM.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    await act(async () => { await wait(400); });
    assert.match(view.state.doc.toString(), /^ +ml\.current\.mezq$|^ml\.current\.mezq\s+$/, "the Tab was not lost: it indented once the list had nothing to offer");
});

test("a Tab pressed while the list is re-asking is dropped if the person types on before the answer: nothing is inserted, nothing indented", async () => {
    const host = win.document.getElementById("root");
    await act(async () => { render(null, host); });
    await act(async () => { render(h(V.RunStateView, { run: "r1" }), host); });
    await act(async () => { await wait(30); });
    const view = EditorView.findFromDOM(host.querySelector(".rstate-code .cm-editor"));
    view.focus();
    view.dispatch({ changes: { from: 0, insert: "ml.current.me" }, selection: { anchor: 13 }, userEvent: "input.type" });
    await act(async () => { await wait(250); });
    view.dispatch({ changes: { from: 13, insert: "s" }, selection: { anchor: 14 }, userEvent: "input.type" });
    assert.equal(completionStatus(view.state), "pending");
    view.contentDOM.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    view.dispatch({ changes: { from: 14, insert: "x" }, selection: { anchor: 15 }, userEvent: "input.type" });
    await act(async () => { await wait(400); });
    assert.equal(view.state.doc.toString(), "ml.current.mesx", "the Tab inserted no completion and no indent");
});

test("Tab the instant the list has opened takes the row: CodeMirror refuses an accept in its first 75 ms, which must not become an indent", async () => {
    const host = win.document.getElementById("root");
    await act(async () => { render(null, host); });
    await act(async () => { render(h(V.RunStateView, { run: "r1" }), host); });
    await act(async () => { await wait(30); });
    const view = EditorView.findFromDOM(host.querySelector(".rstate-code .cm-editor"));
    view.focus();
    view.dispatch({ changes: { from: 0, insert: "ml.current.mes" }, selection: { anchor: 14 }, userEvent: "input.type" });
    // The first moment the list is open, as a test that waits for its tooltip and presses at once does.
    for (let i = 0; i < 200 && completionStatus(view.state) !== "active"; i++) await act(async () => { await wait(2); });
    assert.equal(completionStatus(view.state), "active");
    view.contentDOM.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    await act(async () => { await wait(400); });
    assert.equal(view.state.doc.toString(), "ml.current.messages", "taken once the accept guard has passed, not indented");
});

// --- an entry field's keys while the completion list is open: Enter, the arrows, and a Tab held across a caret move ---
// CodeMirror mounted directly with a fixed `suggest`, so each row is about one key and not about the panel.

/** Mount an entry field over the names `alpha`, `alpine` and `beta`, recording what it submits and recalls. */
function entryField() {
    const parent = win.document.createElement("div");
    win.document.body.append(parent);
    const log = { submitted: [], recalled: [] };
    const suggest = (code, caret) => {
        const word = /[a-z]*$/.exec(code.slice(0, caret))[0];
        return word ? ["alpha", "alpine", "beta"].filter((n) => n.startsWith(word) && n !== word).map((n) => ({ label: n, insert: n, from: caret - word.length, kind: "root", detail: "" })) : [];
    };
    let view;
    const handle = win.__mlCodeEditor.mount(parent, {
        value: "", onChange: () => {}, language: "plain", suggest,
        submit: () => log.submitted.push(view.state.doc.toString()),
        recall: (d) => { log.recalled.push(d); return "recalled"; },
    });
    view = EditorView.findFromDOM(parent.querySelector(".cm-editor"));
    view.focus();
    const press = (key) => view.contentDOM.dispatchEvent(new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const type = (text) => { const at = view.state.selection.main.head; view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" }); };
    return { handle, view, press, type, log };
}

/** Type `al` and wait until the list is open and past CodeMirror's 75 ms accept guard. */
async function openList(f) {
    f.type("al");
    await act(async () => { await wait(250); });
    assert.equal(completionStatus(f.view.state), "active", "the list is open");
}

test("Enter with the list open and no row chosen submits what was typed; nothing is inserted", async () => {
    const f = entryField();
    await openList(f);
    f.press("Enter");
    assert.deepEqual(f.log.submitted, ["al"], "the list opens with no row chosen, so Enter is the entry's own");
    assert.equal(f.view.state.doc.toString(), "al");
});

test("Enter on a row the arrows chose inserts it and runs nothing", async () => {
    const f = entryField();
    await openList(f);
    f.press("ArrowDown");
    f.press("Enter");
    assert.equal(f.view.state.doc.toString(), "alpha");
    assert.deepEqual(f.log.submitted, [], "taking a row is not a run");
});

test("the arrows with the list open move through the list; they recall no history", async () => {
    const f = entryField();
    await openList(f);
    f.press("ArrowDown");
    f.press("ArrowDown");
    f.press("ArrowUp");
    assert.deepEqual(f.log.recalled, [], "a one-line entry would recall on either arrow, were the list not first");
    assert.equal(f.view.state.doc.toString(), "al");
    f.press("Enter");
    assert.equal(f.view.state.doc.toString(), "alpha", "the arrows moved the list's choice: down, down, up is its first row");
});

test("a Tab pressed while the list is re-asking is dropped if only the caret moves before the answer", async () => {
    const f = entryField();
    await openList(f);
    f.type("p");
    assert.equal(completionStatus(f.view.state), "pending");
    f.press("Tab");
    f.view.dispatch({ selection: { anchor: 0 } });
    await act(async () => { await wait(400); });
    assert.equal(f.view.state.doc.toString(), "alp", "the Tab inserted no completion and no indent");
});
