// The console's editor with CodeMirror really mounted (src/sidebar/cm-editor.ts), in jsdom: the keys an ENTRY field adds to
// the bench's editor (Enter runs, Shift+Enter is a new line, Up and Down recall history from the first and last line) and
// that the bench's own Python editor is left as it was. The keys with the completion list open are
// run-state-console-live.test.mjs's, the list drawn in a real layout is the e2e's (chat-page.spec.mjs, the Run state console),
// and the candidates themselves are watch-complete.test.mjs's.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";

let win, factory;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    for (const k of ["window", "document", "Node", "HTMLElement", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "Element", "Range", "KeyboardEvent", "DOMRect", "Window"]) globalThis[k] = k === "window" ? win : win[k];
    win.Range.prototype.getClientRects = () => [];
    win.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
    await import("../src/sidebar/cm-editor.ts");
    factory = win.__mlCodeEditor;
});

/** Mount an editor with `options` and return it with a way to press a key in it. */
function mount(options) {
    const parent = win.document.createElement("div");
    win.document.body.append(parent);
    const handle = factory.mount(parent, { value: "", onChange: () => {}, ...options });
    const content = parent.querySelector(".cm-content");
    const press = (key, extra = {}) => {
        const e = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra });
        content.dispatchEvent(e);
        return e.defaultPrevented;
    };
    return { handle, press, parent };
}

// --- the entry field's keys: Enter submits, Shift+Enter is a new line, the arrows recall, and the bench's editor is left alone ---

test("an entry field: Enter submits and is claimed, Shift+Enter is a new line and submits nothing", () => {
    let ran = 0;
    const { handle, press } = mount({ submit: () => { ran++; }, language: "plain" });
    handle.setValue("a.b");
    assert.equal(press("Enter", { shiftKey: true }), true, "CodeMirror handles it itself");
    assert.equal(ran, 0);
    assert.ok(handle.getValue().includes("\n") && handle.getValue().length === 4, "a new line was inserted");
    assert.equal(press("Enter"), true);
    assert.equal(ran, 1);
});

test("without `submit`, Enter is a new line as in the bench", () => {
    const { handle, press } = mount({});
    handle.setValue("x");
    press("Enter");
    assert.equal(handle.getValue().length, 2);
    assert.ok(handle.getValue().includes("\n"));
});

test("an entry field: Up on the first line and Down on the last recall history; elsewhere the arrow moves the caret", () => {
    const asked = [];
    const answers = { "-1": "older", "1": "" };
    const changes = [];
    const { handle, press } = mount({ value: "one\ntwo", recall: (d) => { asked.push(d); return answers[d]; }, onChange: (v) => changes.push(v) });
    // A document given at mount has its caret at the start: the first line.
    press("ArrowDown");
    assert.deepEqual(asked, [], "Down from the first line of two is a caret move");
    press("ArrowDown");
    assert.deepEqual(asked, [1], "Down again, now on the last line, recalls");
    assert.equal(handle.getValue(), "", "what it answered replaced the document");
    assert.equal(changes.at(-1), "", "reported as an edit, so the caller's draft follows");
    const first = mount({ value: "one\ntwo", recall: (d) => { asked.push(d); return answers[d]; } });
    asked.length = 0;
    first.press("ArrowUp");
    assert.deepEqual(asked, [-1], "Up from the first line recalls");
    assert.equal(first.handle.getValue(), "older");
});

test("an entry field: Up from a line below the first moves the caret and recalls nothing", () => {
    const asked = [];
    const { handle, press } = mount({ value: "one\ntwo", recall: (d) => { asked.push(d); return "older"; } });
    // Down from the first line of two moves the caret to the second, with no recall (the row above).
    press("ArrowDown");
    press("ArrowUp");
    assert.deepEqual(asked, [], "Up from the second line is a caret move");
    assert.equal(handle.getValue(), "one\ntwo");
});

test("an entry field: recall past either end of the history leaves the line as it is", () => {
    const { handle, press } = mount({ value: "draft", recall: () => undefined });
    assert.equal(press("ArrowUp"), true, "the key is still claimed");
    assert.equal(handle.getValue(), "draft", "nothing older: the line stays");
    press("ArrowDown");
    assert.equal(handle.getValue(), "draft", "nothing newer: the line stays");
});

// --- the console's language: JavaScript, highlighted with the code blocks' own classes ---

test("language `javascript`: the editor's content carries highlight spans for a keyword and a string, in the code blocks' classes", () => {
    const { handle, parent } = mount({ value: 'const s = "hi"', language: "javascript" });
    const content = parent.querySelector(".cm-content");
    assert.ok(content.querySelector(".hljs-keyword"), "`const` is a keyword span");
    assert.equal(content.querySelector(".hljs-keyword").textContent, "const");
    assert.ok(content.querySelector(".hljs-string"), "the literal is a string span");
    assert.equal(content.querySelector(".hljs-string").textContent, '"hi"');
    assert.equal(handle.getValue(), 'const s = "hi"');
});

test("the bench's default stays Python: `def` is a keyword there and `const` is not", () => {
    const { parent } = mount({ value: "def f(): pass" });
    assert.equal(parent.querySelector(".cm-content .hljs-keyword")?.textContent, "def");
    const js = mount({ value: "const x = 1", language: "python" });
    assert.notEqual(js.parent.querySelector(".cm-content .hljs-keyword")?.textContent, "const");
});

// --- the run chords of an entry field: Enter, Mod-Enter and Ctrl-Enter each run it once; Shift+Enter never ---

test("an entry field with onRun: Cmd/Ctrl+Enter runs once through onRun, Enter once through submit, Shift+Enter neither", () => {
    const ran = [];
    const { handle, press } = mount({ submit: () => ran.push("submit"), onRun: () => ran.push("run"), language: "javascript" });
    handle.setValue("a");
    // CodeMirror's Mod is Cmd on a Mac and Ctrl elsewhere, decided from the same `navigator.platform` it reads at import.
    const mod = /Mac/.test(globalThis.navigator?.platform ?? "") ? { metaKey: true } : { ctrlKey: true };
    press("Enter", mod);
    assert.deepEqual(ran, ["run"], "Mod+Enter: one run");
    press("Enter", { ctrlKey: true });
    assert.deepEqual(ran, ["run", "run"], "Ctrl+Enter: one run, on any platform");
    press("Enter");
    assert.deepEqual(ran, ["run", "run", "submit"], "Enter: one run");
    press("Enter", { shiftKey: true });
    assert.deepEqual(ran, ["run", "run", "submit"], "Shift+Enter: none");
});

test("the platform's other modifier: Meta+Enter is no run key off a Mac, and Ctrl+Enter is a run key on a Mac by design", () => {
    const ran = [];
    const { handle, press } = mount({ submit: () => ran.push("submit"), onRun: () => ran.push("run"), language: "javascript" });
    handle.setValue("a");
    if (/Mac/.test(globalThis.navigator?.platform ?? "")) {
        press("Enter", { ctrlKey: true });
        assert.deepEqual(ran, ["run"], "Ctrl+Enter is bound on every platform, so a Mac user's old habit still runs");
    } else {
        press("Enter", { metaKey: true });
        assert.deepEqual(ran, [], "Meta+Enter is not Mod here: nothing runs, and nothing is submitted");
    }
});

// --- a completion row shows control, direction and invisible characters, and taking it inserts them exact ---

const HID = "a\u202eb\u200bc";
const SHOWN = "a⟨U+202E⟩b⟨U+200B⟩c";

/** An entry field holding `text`, its list open over one suggested row that replaces from `from`; the body gets the handle, the view and the row. */
async function listed(text, row, body) {
    const { EditorView } = await import("@codemirror/view");
    const { handle, parent } = mount({ language: "javascript", submit: () => {}, suggest: () => [{ kind: "key", ...row }] });
    const view = EditorView.findFromDOM(parent.querySelector(".cm-editor"));
    view.focus();
    view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
    await new Promise((r) => setTimeout(r, 200));   // past the list's own delay before a row can be taken
    const li = parent.querySelector(".cm-tooltip-autocomplete li");
    assert.ok(li, "the list is open");
    // No row is chosen when the list opens: Tab takes the first.
    const tab = () => view.contentDOM.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    try { await body({ handle, view, li, accept: tab }); } finally { parent.remove(); }
}
/** `el` draws the text with a marker element per character, and neither character. */
function markedText(el) {
    assert.ok(el, "drawn");
    assert.doesNotMatch(el.textContent, /[\u202e\u200b]/, "no raw character");
    assert.ok(el.textContent.includes(SHOWN), JSON.stringify(el.textContent));
    assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩", "⟨U+200B⟩"]);
}

// With nothing typed the label is one run of text; with its first letter typed the list underlines that letter.
for (const [what, text, from] of [["with nothing typed", "x.", 2], ["with its first letter typed", "x.a", 2]]) {
    test(`a completion row ${what} shows control and direction characters visibly in its label and its detail`, async () => {
        await listed(text, { label: HID, detail: HID, insert: HID, from }, ({ li }) => {
            markedText(li.querySelector(".cm-completionLabel"));
            markedText(li.querySelector(".cm-completionDetail"));
        });
    });

    test(`taking a completion row ${what} inserts the exact key`, async () => {
        await listed(text, { label: HID, detail: HID, insert: HID, from }, ({ handle, accept }) => {
            accept();
            assert.equal(handle.getValue(), `x.${HID}`);
        });
    });
}

test("a completion row draws ordinary words as they are", async () => {
    const words = "a ⟨U+202E⟩ b";
    await listed("x.", { label: words, detail: words, insert: words, from: 2 }, ({ li }) => {
        assert.equal(li.querySelector(".cm-completionLabel").textContent, words);
        assert.equal(li.querySelector(".cm-completionDetail").textContent, words);
        sameNode(li.querySelector(".ctl-mark"), null);
    });
});
