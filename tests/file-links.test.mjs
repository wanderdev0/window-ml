// What a `[label](/files/…)` in a reply draws where its name or label carries characters the drawing itself uses (docs/spec/LINKS.md, "Slice 4a").
// Who may name what, and what a click may do, is tests/redteam-file-links.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // the transcript's renderers import a bundled .css (hljs theme)

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node,
    CustomEvent: dom.window.CustomEvent, MouseEvent: dom.window.MouseEvent, getComputedStyle: dom.window.getComputedStyle });
const { h, render } = createRequire(import.meta.url)("preact");
const { markdown } = await import("../src/sidebar/format.ts");
const { parseFileLink } = await import("../src/sidebar/transcript/file-links.ts");

const { installTooltipLayer } = await import("../src/sidebar/tooltip-layer.ts");
const { AnswerBody } = await import("../src/sidebar/transcript/answer-render.tsx");
const { StreamingMd } = await import("../src/sidebar/transcript/streaming-md.tsx");
const { ReplyBubble } = await import("../src/sidebar/transcript/reply.tsx");
const { Prose } = await import("../src/sidebar/transcript/prose.tsx");
const { installServices, services } = await import("../src/sidebar/services.ts");
const { fileGoTo, fileGoToHere } = await import("../src/sidebar/transcript/file-goto.ts");

const { document } = dom.window;
/** The element a reply draws, read back as a browser parsed it, never as markup. */
const draw = (md) => { const d = document.createElement("div"); d.innerHTML = markdown(md, { math: true, file: parseFileLink }); return d; };
const PLAIN = ["class", "data-file", "data-tip", "role", "tabindex"];

// --- a name the drawing's own syntax could read ---

test("a name with quotes, angle brackets or an ampersand reads back whole, from the tip and the path", () => {
    for (const name of [`a"b.txt`, `a'b.txt`, "<b>x</b>", "a&amp;b", "a&b", `x"onmouseover="alert`, "&#64;&quot;", "**x**", "_a_.md", "[x].md", "a/b"]) {
        for (const written of [name.replace(/\//g, "%2F"), encodeURIComponent(name)]) {
            const btn = draw(`see [it](/files/agent/${written}) now`).querySelector("span.md-file");
            if (name.includes("/")) { sameNode(btn, null, `${written}: an escaped slash is no name`); continue; }
            assert.ok(btn, written);
            assert.equal(btn.getAttribute("data-file"), `agent/${name}`, written);
            assert.equal(btn.getAttribute("data-tip"), `/files/agent/${name}`, written);
            assert.deepEqual(btn.getAttributeNames().sort(), PLAIN, written);
            assert.equal(btn.textContent, "it");
            assert.equal(btn.children.length, 0);
        }
    }
});

test("the tip a pointer draws shows such a name as text, markdown and HTML included", () => {
    const stop = installTooltipLayer(document, document);
    try {
        for (const name of [`a"b.txt`, `"><img src=x>.txt`, "<b>x<b>", "**x**", "`x`", "&lt;", "[x](msg:-1)"]) {
            const d = draw(`[it](/files/agent/${encodeURIComponent(name).replace(/\(/g, "%28").replace(/\)/g, "%29")})`);
            document.body.appendChild(d);
            d.querySelector("span.md-file").dispatchEvent(new document.defaultView.Event("pointerover", { bubbles: true }));
            const tip = document.querySelector(".tt-layer");
            assert.equal(tip.hidden, false, name);
            assert.equal(tip.textContent, `/files/agent/${name}`);
            assert.equal(tip.children.length, 0, `${name}: no element from the name`);
            d.remove();
        }
    } finally { stop(); }
});

test("a name that spells one of the renderer's placeholders is that name, never what the placeholder holds", () => {
    for (const ph of ["@@MATH0@@", "@@CODE0@@", "@@IS0@@"]) {
        const d = draw(`$x^2$ and \`code\` and [it](/files/agent/${encodeURIComponent(ph)})\n\n\`\`\`js\n1\n\`\`\``);
        const btn = d.querySelector("span.md-file");
        assert.equal(btn.getAttribute("data-file"), `agent/${ph}`);
        assert.equal(btn.getAttribute("data-tip"), `/files/agent/${ph}`);
        assert.deepEqual(btn.getAttributeNames().sort(), PLAIN);
    }
});

test("a target that a code span or math is drawn inside stays text; escaped, it is the name", () => {
    for (const [raw, escaped, name] of [["a`b`c", "a%60b%60c", "a`b`c"], ["$a$.txt", "%24a%24.txt", "$a$.txt"]]) {
        const d = draw(`[it](/files/agent/${raw})`);
        sameNode(d.querySelector("[role=button]"), null, raw);
        assert.match(d.textContent, /^\[it\]\(\/files\/agent\//, raw);
        assert.equal(draw(`[it](/files/agent/${escaped})`).querySelector("[role=button]").getAttribute("data-file"), `agent/${name}`);
    }
});

// --- what a label holds ---

test("a citation written in a label is the label's text", () => {
    for (const cite of ["@tool:abc123", "@view:abc123", "[1](@tool:abc123)"]) {
        const btn = draw(`[see ${cite} here](/files/agent/x.csv)`).querySelector("span.md-file");
        assert.ok(btn, cite);
        assert.equal(btn.textContent, `see ${cite} here`);
        assert.equal(btn.children.length, 0);
    }
});

// --- the views that draw a reply with something else in it ---

/** Press a key on an element and let it go. */
const press = (el, key) => { for (const type of ["keydown", "keyup"]) el.dispatchEvent(new dom.window.KeyboardEvent(type, { key, bubbles: true, cancelable: true })); };

/** Draw a reply's view on a surface that has a files panel, and check its one file link and what a click and each key on it ask for. */
async function linkIn(vnode, also) {
    const root = document.createElement("div");
    document.body.appendChild(root);
    fileGoToHere.value = true;
    try {
        render(vnode, root);
        await new Promise((r) => setTimeout(r, 0));
        also(root);
        const btns = root.querySelectorAll("span.md-file");
        assert.equal(btns.length, 1, root.innerHTML);
        assert.equal(btns[0].textContent, "the report");
        assert.equal(btns[0].getAttribute("data-file"), "agent/report.csv");
        assert.equal(btns[0].getAttribute("data-tip"), "/files/agent/report.csv");
        btns[0].dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
        assert.equal(fileGoTo.value?.hash, "f1");
        assert.equal(fileGoTo.value?.path, "agent/report.csv");
        for (const [k, type] of [["Enter", "keydown"], [" ", "keyup"]]) {   // the view hands its links their keys, too
            fileGoTo.value = null;
            press(btns[0], k);
            assert.equal(fileGoTo.value?.path, "agent/report.csv", `${JSON.stringify(k)}, as its ${type} arrives`);
        }
    } finally { render(null, root); root.remove(); fileGoToHere.value = false; fileGoTo.value = null; }
}
const MSG = { key: "r:f1", index: 0 };
const LINK = "[the report](/files/agent/report.csv)";

test("an answer that also carries an @tool: citation draws its file link, in the citation's own paragraph and in another", async () => {
    const run = { hash: "f1", kind: "agent", status: "ok", turns: [], config: {}, createdTs: 1, lastTs: 2, answers: [],
        steps: [{ seq: 1, step: 1, tool: "exec", token: "abcdef5", result: "42" }] };
    for (const text of [`It is ![the count](@tool:abcdef5) in ${LINK}.`, `It is ![the count](@tool:abcdef5).\n\nSee ${LINK}.`])
        await linkIn(h(AnswerBody, { text, run, msg: MSG }), (root) => {
            assert.ok(root.querySelector(".answer-rendered"), "drawn by the path that splices citations in");
            assert.doesNotMatch(root.textContent, /@tool:/, "the citation is resolved");
        });
});

test("a reply still streaming draws a finished file link, and an unfinished one after it is no link yet", async () => {
    for (const content of [`See ${LINK} and`, `See ${LINK} and [another](/files/agent/oth`, `See ${LINK} for ![the count](@tool:abcdef5) and`])
        await linkIn(h(StreamingMd, { content, live: true, msg: MSG }), (root) => assert.ok(root.querySelector(".md-live"), "still live"));
});

test("a settled reply and an answer with no citation act on a click and on the keys alike", async () => {
    const run = { hash: "f1", kind: "agent", status: "ok", turns: [], config: {}, createdTs: 1, lastTs: 2, answers: [], steps: [] };
    await linkIn(h(ReplyBubble, { content: `See ${LINK}.`, status: "ok", model: "m", profile: null, ts: 1, msg: MSG }), (root) => sameNode(root.querySelector(".md-live"), null));
    await linkIn(h(AnswerBody, { text: `See ${LINK}.`, run, msg: MSG }), (root) => sameNode(root.querySelector(".answer-rendered"), null));
});

test("prose beside a run's steps opens its settings link on a click and on the keys, with a step's link in it and without", async () => {
    const before = services(), opened = [], root = document.createElement("div");
    document.body.appendChild(root);
    installServices({ ...before, openAddress: (r) => opened.push(r) });
    const steps = [{ seq: 1, step: 1, tool: "exec", token: "abcdef5", result: "42" }];
    try {
        for (const md of ["Open [Backup](window-ml:settings/extension/backup).", "From [the count](@tool:abcdef5), open [Backup](window-ml:settings/extension/backup)."]) {
            render(h(Prose, { md, steps, hash: "f1" }), root);
            const link = root.querySelector("span.md-addr");
            assert.ok(link, root.innerHTML);
            opened.length = 0;
            link.click(); press(link, "Enter"); press(link, " ");
            assert.equal(opened.length, 3, md);
            assert.deepEqual(opened[1], opened[0]);
            assert.deepEqual(opened[2], opened[0]);
            render(null, root);
        }
    } finally { installServices(before); render(null, root); root.remove(); }
});

// --- an open that did not happen is said in the toast ---

const { ToastSlot, hideToast } = await import("../src/sidebar/toast.tsx");
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { await tick(); await tick(); await tick(); };

/** Draw a reply where a click on a file link goes to a service answering `answer`, with the view's toast slot beside it. */
async function withReply(answer, run) {
    const before = services(), root = document.createElement("div"), slot = document.createElement("div"), asked = [];
    document.body.append(root, slot);
    fileGoToHere.value = false;
    installServices({ ...before, openChatAtFile: (...a) => { asked.push(a); return answer; } });
    try {
        render(h(ToastSlot, {}), slot);
        render(h(ReplyBubble, { content: `See ${LINK}.`, status: "ok", model: "m", profile: null, ts: 1, msg: MSG }), root);
        await settle();
        const said = () => [...slot.querySelectorAll(".warn-card-amber .warn-body")].map((n) => n.textContent);
        await run({ link: root.querySelector("span.md-file"), asked, said, drawn: () => root.querySelector(".md-link").parentElement.innerHTML });
    } finally { hideToast(); installServices(before); render(null, root); render(null, slot); root.remove(); slot.remove(); }
}
const mouse = (type, more = {}) => new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, ...more });

for (const [what, answer, sentence] of [
    ["a refused open", { ok: false, refused: true }, "This file can't be opened: its session was not saved, or it was deleted."],
    ["an open that failed any other way", { ok: false, refused: false }, "This file can't be opened right now. Try again."],
]) test(`${what} of a reply's link says so in the toast, by every way of clicking that tries, and leaves the drawn reply alone`, async () => {
    await withReply(Promise.resolve(answer), async ({ link, asked, said, drawn }) => {
        const before = drawn();
        link.dispatchEvent(mouse("auxclick", { button: 1 }));
        await settle();
        assert.equal(asked.length, 0, "a middle click opens nothing");
        assert.deepEqual(said(), []);
        const ways = [["plain", mouse("click")], ["shift", mouse("click", { shiftKey: true })], ["ctrl", mouse("click", { ctrlKey: true })],
            ["meta", mouse("click", { metaKey: true })], ["Enter", new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })]];
        for (const [way, event] of ways) {
            hideToast(); await settle();
            link.dispatchEvent(event); await settle();
            assert.deepEqual(said(), [sentence], way);
        }
        assert.equal(asked.length, ways.length);
        assert.equal(drawn(), before);
    });
});

test("an accepted open, and an opener that answers nothing, show no toast", async () => {
    for (const answer of [Promise.resolve({ ok: true }), undefined])
        await withReply(answer, async ({ link, said }) => {
            link.dispatchEvent(mouse("click")); await settle();
            assert.deepEqual(said(), []);
        });
});
