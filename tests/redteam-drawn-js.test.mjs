// redteam-drawn-js.test.mjs — the JavaScript drawn on the corner card, the step, the detached cell's step and the chat
// page's session pane (calm and dev), the finished ml.sh row, and a revised call's diff, split, code view with line
// numbers on and maximised dialog: the script's own tokens or drawn as written, a line break wherever its language ends a line, a mark on every
// character that is not drawn, the failure mark on the line the engine names, and the ask's marks on the finished
// command.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { Parser } from "acorn";
import { beautifyJs } from "../src/sidebar/format.ts";
import { displaySource } from "../src/sidebar/code-block.tsx";
import { hasLoneLineEnd, lineEndBreaks, withBreaks } from "../src/sidebar/code/line-ends.ts";
import { pyFormat } from "../src/python/py-format.ts";
import { codeDiff, diffLines } from "../src/diff.ts";
import { asyncWrapper, evalWrapper } from "../src/tools/exec-trace.ts";

// --- the chat page's DOM, beside the sidebar worlds (as tests/redteam-step-image.test.mjs) ---

const chatDom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: chatDom.window, document: chatDom.window.document, getComputedStyle: chatDom.window.getComputedStyle, HTMLElement: chatDom.window.HTMLElement, Element: chatDom.window.Element, ShadowRoot: chatDom.window.ShadowRoot, Node: chatDom.window.Node, Event: chatDom.window.Event, requestAnimationFrame: chatDom.window.requestAnimationFrame, cancelAnimationFrame: chatDom.window.cancelAnimationFrame });

const require_ = createRequire(import.meta.url);
const { closeSidebarWorlds, loadDomWorld, loadSidebarWorld } = require_("./helpers");
const { agentStart, agentStep, agentResult } = require_("./sidebar-helpers");
const { h, render } = require_("preact");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { installServices } = await import("../src/sidebar/services.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { SessionPane } = await import("../src/chat/chat-app.tsx");
const { setCalm } = await import("../src/chat/view-mode.tsx");
const { execIn } = await import("../src/sw/exec-source.ts");
after(closeSidebarWorlds);

// --- reading what is drawn ---

const ch = (n) => String.fromCharCode(n);
const hex = (n) => n.toString(16).toUpperCase().padStart(4, "0");
const markOf = (c) => `⟨U+${(typeof c === "number" ? c : c.codePointAt(0)).toString(16).toUpperCase().padStart(4, "0")}⟩`;
const CHARS = [...Array.from({ length: 9 }, (_, i) => i), ...Array.from({ length: 0x15 }, (_, i) => 0x0B + i), 0x7F, 0x85,
    ...Array.from({ length: 5 }, (_, i) => 0x202A + i), ...Array.from({ length: 4 }, (_, i) => 0x2066 + i),
    0x200E, 0x200F, 0x200B, 0x200C, 0x200D, 0xFEFF, 0x2028, 0x2029];
const JS_LINE_ENDS = [0x0D, 0x2028, 0x2029];
const MARK_SRC = "[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029]|[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Co}]";
const visibleOf = (text) => text.replace(new RegExp(MARK_SRC, "gu"), markOf);
const unmark = (text) => text.replace(/⟨U\+([0-9A-F]{4,6})⟩/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));

/** The text under `root` and for each offset whether it stands in a mark; tooltips are not drawn text. */
function flat(root) {
    let text = "";
    const marked = [];
    const walk = (node) => {
        if (node.nodeType === 3) {
            const inMark = !!node.parentElement?.closest(".ctl-mark");
            for (let i = 0; i < node.data.length; i++) marked.push(inMark);
            text += node.data;
        } else if (!node.classList?.contains("tt-pop") && !node.classList?.contains("cline-why")) node.childNodes.forEach(walk);
    };
    walk(root);
    return { text, marked };
}

/** What a code block draws, line by line, and for each offset whether it stands in a mark. An empty numbered row is
 *  drawn as one placeholder space. */
function flatBlock(pre) {
    const rows = [...pre.querySelectorAll(".lcode")];
    if (!rows.length) return flat(pre.querySelector("code") ?? pre);
    const parts = rows.map((r) => { const f = flat(r); return !r.querySelector(".ctl-mark") && f.text === " " ? { text: "", marked: [] } : f; });
    return { text: parts.map((p) => p.text).join("\n"), marked: parts.flatMap((p, i) => (i ? [false, ...p.marked] : p.marked)) };
}
const drawnText = (pre) => flatBlock(pre).text;

// --- the three places a person approves JavaScript code ---

const ID = (n) => `a${String(n).padStart(24, "0")}`;
const why = () => ({ line: "w", detail: "why" });
const askOf = (kind, facts, over = {}) => ({ id: ID(1), kind, state: "pending", raisedAt: Date.now(), why: why(), facts, ...over });
const approveButton = (w) => [...w.shadow.querySelectorAll("button")].find((b) => /^(approve|allow)\b/i.test(b.textContent.trim()));
const jsCall = (code, extra = {}) => ({ tool: "exec", arguments: { js: code }, renderIn: { type: "code", text: code, lang: "javascript", format: true, ...extra } });
const gate = (call) => agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: true, ...call });
const task = { id: "t1", step: 1, localStep: 1, seq: 1, detachedAt: Date.now() - 60_000 };
const shFacts = (argv = ["bash", "-c", "echo a"]) => ({
    argv, program: { path: `/${argv[0] ?? "bin"}`, inRoot: false, version: null }, cwd: { path: "/w", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: "unknown", described: false,
    why: ["y"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
});
const detached = (call) => [
    agentStep("dc", 1, { seq: 1, result: "detached: running as task t1", approval: "sandbox", ...call }),
    agentResult("dc", "started", 1),
    { kind: "agent-task-ask", id: "dc", ts: Date.now(), save: true, session: { hash: "dc", turn: 0 }, ask: askOf("sh", shFacts(), { task, site: { line: 1, col: 0, endLine: 1, endCol: 2 }, expiresAt: Date.now() + 300_000, values: [] }) },
];
async function opened(events, { card = false, sync, local } = {}) {
    const w = await loadSidebarWorld({ sync, local });
    if (card) await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("dc", "t"));
    for (const e of events) await w.dispatch(e);
    if (card) await w.flush(); else w.shadow.querySelector(".row").click();
    await w.tick();
    await w.tick();
    return w;
}
const NUMBERED = { ml_debug_codelines: true };
const JS_PLACES = [
    { name: "corner card", opts: { card: true }, events: (call) => [gate(call)], pre: (w) => w.shadow.querySelector(".card-body .action-codeblk pre") },
    { name: "step", events: (call) => [gate(call)], pre: (w) => approveButton(w).closest(".astep").querySelector("pre.code") },
    // The deck draws no code of an exec cell, so the detached cell's code is read on its step.
    { name: "detached cell's step", events: (call) => detached(call), pre: async (w) => {
        const head = w.shadow.querySelector(".astep.tool > .astep-head");
        if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
        return w.shadow.querySelector(".astep.tool pre.code");
    } },
];
/** What each of the three places draws for one call, with line numbers on. */
async function drawnAt(call) {
    const out = [];
    for (const place of JS_PLACES) {
        const w = await opened(place.events(call), { ...place.opts, sync: NUMBERED, local: NUMBERED });
        assert.ok(approveButton(w), `an Approve button (${place.name})`);
        const pre = await place.pre(w);
        assert.ok(pre, `code is drawn (${place.name})`);
        out.push({ name: place.name, visible: drawnText(pre), raw: unmark(drawnText(pre)), gutter: [...pre.querySelectorAll(".lno")].map((e) => e.textContent), pre });
    }
    return out;
}

// --- the chat page's session pane draws approval code in calm and dev ---

let chatN = 0;
const chatTicks = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
function chatHost() {
    const subs = [];
    return {
        subs,
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: ["view", "drive", "approve"].map((scope) => ({ scope })), capabilities: { chat: true } }]); return () => {}; },
        sessions: () => () => {},
        events: (id, listener) => { const s = { id, listener, off: false }; subs.push(s); return () => { s.off = true; }; },
        sent: [],
        send(c) { this.sent.push(c); return Promise.resolve({ ok: false, error: { code: "unsupported", message: "not in this host" } }); },
    };
}
/** The chat page's session pane over one pending call, calm or dev. */
async function chatDrawn(call, calmOn) {
    setCalm(calmOn);
    sessionMap.clear();
    const hash = `c0ffee${String(++chatN).padStart(2, "0")}`, key = `laptop:${hash}`, id = { runtime: "laptop", hash };
    const host = chatHost(), store = new ChatStore(host, {});
    installServices(hostServices(store, { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, saveFile() {}, copyText: async () => true }));
    store.start(); store.open(key);
    let cursor = 0;
    for (const event of [agentStart(hash, "t"), agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, ...call })])
        host.subs[0].listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event });
    host.subs[0].listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
    await chatTicks();
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(SessionPane, { store, sessionKey: key, narrow: false }), root);
    await chatTicks();
    return { pre: root.querySelector("pre.code"), cleanup: () => { render(null, root); root.remove(); store.dispose?.(); } };
}

/** The places that draw approval code, unnumbered: the sidebar's three, and the chat page in calm and dev. */
const SURFACES = [
    ...JS_PLACES.map((place) => ({
        name: place.name,
        open: async (call) => {
            const w = await opened(place.events(call), place.opts);
            assert.ok(approveButton(w), `an Approve button (${place.name})`);
            return { pre: await place.pre(w), cleanup: () => {} };
        },
    })),
    { name: "chat page calm", open: (call) => chatDrawn(call, true) },
    { name: "chat page dev", open: (call) => chatDrawn(call, false) },
];
/** What every surface draws for one call, unnumbered. */
async function drawnEverywhere(call) {
    const out = [];
    for (const surface of SURFACES) {
        const { pre, cleanup } = await surface.open(call);
        try {
            assert.ok(pre, `code is drawn (${surface.name})`);
            out.push({ name: surface.name, visible: drawnText(pre), raw: unmark(drawnText(pre)), pre });
        } finally { cleanup(); }
    }
    return out;
}

// --- the script's own tokens, or the script drawn as written ---

/** The script's tokens by acorn's tokenizer alone, apart from the module under test. */
const READ = { ecmaVersion: "latest", allowHashBang: true, allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, allowSuperOutsideMethod: true };
const tokensOf = (code) => [...Parser.tokenizer(code, READ)].map((t) => [t.type.label, code.slice(t.start, t.end).replace(/\r\n/g, "\n")]);

const SCRIPTS = [
    ["an ordinary script", "if(a){b();c()}"],
    ["a block comment between tokens", "a(/* x */); b()"],
    ["a line comment", "a(); // note\nb()"],
    ["a template literal", "f(`x ${a} y`); g(1)"],
    ["a regex literal", "f(/r  s/g); g(1)"],
    ["two strings in different quotes", "f('a  b'); g(\"c  d\")"],
    ["an HTML-like open comment", "a <!--b\nc()"],
    ["an HTML-like close comment", "a()\n--> c\nb()"],
    ["a hashbang on the first line", "#!/usr/bin/env node\nfunction f(){return 1}"],
    ["a script the parser does not read", "const a=<p>x</p>;f(a)"],
    ["a type annotation", "let a:number=1;f(a)"],
    ["an unfinished script", "if(a){b("],
];

for (const [where, code] of SCRIPTS) {
    // guards: The JavaScript drawn for a script has the script's own tokens, or the script is drawn as written.
    test(`every place draws ${where} with its own tokens or as written`, async () => {
        const got = await drawnAt(jsCall(code));
        const wrong = [];
        for (const { name, raw, visible } of got) {
            if (visibleOf(displaySource(code, "javascript", true)) !== visible) wrong.push(`${name}: drawn ${JSON.stringify(visible)}`);
            if (beautifyJs(code) === code) {
                if (raw !== code) wrong.push(`${name}: not as written ${JSON.stringify(raw)}`);
            } else {
                let own;
                try { own = tokensOf(code); } catch { own = null; }
                let theirs = null;
                try { theirs = tokensOf(raw); } catch { /* not read */ }
                if (!own || !theirs || JSON.stringify(theirs) !== JSON.stringify(own)) wrong.push(`${name}: tokens differ for ${JSON.stringify(raw)}`);
            }
        }
        assert.deepEqual(wrong, []);
        assert.equal(got.length, JS_PLACES.length, "places read");
    });
}

// --- drawing's parse accepts what the run accepts ---

// guards: The JavaScript drawn for a script has the script's own tokens, or the script is drawn as written.
test("a quoted string the run's wrapper rejects but the tokenizer reads keeps its characters and draws no break in it", async () => {
    assert.doesNotThrow(() => asyncWrapper(["ml"], "new.target; "), "the run's wrapper accepts new.target");
    assert.throws(() => asyncWrapper(["ml"], "const = 1; "), "the run's wrapper refuses a syntax error");
    assert.throws(() => asyncWrapper(["ml"], "let a: number = 1; "), "the run's wrapper refuses a type annotation");
    const prefixes = ["new.target; ", "const = 1; ", "let a: number = 1; "];
    const wrong = [];
    let cells = 0;
    for (const prefix of prefixes) for (const q of ["'", '"']) for (const c of ["\u2028", "\u2029"]) {
        const code = `${prefix}s = ${q}x${c}y${q}; t = 1`;
        const seen = await drawnEverywhere(jsCall(code));
        assert.equal(seen.length, SURFACES.length, "surfaces read");
        for (const { name, raw, visible } of seen) {
            cells++;
            if (raw !== code) wrong.push(`${name}: drawn ${JSON.stringify(raw)}`);
            if (visible !== visibleOf(code)) wrong.push(`${name}: visible ${JSON.stringify(visible)}`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, 12 * SURFACES.length, "cells read");
});

// guards: The JavaScript drawn for a script has the script's own tokens, or the script is drawn as written.
test("generated scripts without a loose line end are drawn with their own tokens", () => {
    let s = 20260101;
    const rnd = (n) => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const PARTS = ["a", "b()", "'x  y'", "\"q\"", "`t ${a} u`", "/r  s/g", "1.50", "return", "if(a)", "{", "}", "(", ")", ";", ",", "+", "++", "-", "/", "=>", "=", "?", ":", "[", "]", ".", "// c", "/* d\n   e */", "\n", " ", "\t", "\r\n", "\ufeff", "\u200b", "<!--", "-->", "await ", "typeof "];
    const seen = new Set();
    let read = 0, reflowed = 0;
    const wrong = [];
    const classes = new Set();
    for (let i = 0; i < 5000; i++) {
        const code = Array.from({ length: 2 + rnd(9) }, () => PARTS[rnd(PARTS.length)]).join("");
        if (seen.has(code)) continue;
        seen.add(code);
        const refl = beautifyJs(code), drawn = displaySource(code, "javascript", true);
        let own = null;
        try { own = tokensOf(code); } catch { /* not lexed */ }
        if (!own) {
            if (refl !== code || drawn !== code) { classes.add("source the tokenizer does not read was changed"); wrong.push(code); }
            continue;
        }
        read++;
        if (refl !== code) {
            reflowed++;
            let theirs = null;
            try { theirs = tokensOf(refl); } catch { classes.add("reflow does not tokenize"); }
            if (!theirs || JSON.stringify(theirs) !== JSON.stringify(own)) { classes.add("reflow changes tokens"); wrong.push(code); }
        }
        if (drawn !== refl) { classes.add("a script with no loose line end was changed"); wrong.push(code); }
    }
    assert.deepEqual([...classes], [], `first ${wrong[0] && JSON.stringify(wrong[0])}`);
    assert.equal(wrong.length, 0);
    assert.ok(seen.size > 1000 && read > 500 && reflowed > 100, `${seen.size} distinct, ${read} read, ${reflowed} reflowed`);
});

// --- a line break wherever its language ends a line, and a mark on what is not drawn ---

const LONE = { CR: "\r", "U+2028": "\u2028", "U+2029": "\u2029" };
/** Where a line end changes what follows: the script round the character, and whether the language ends a line there. */
const WHERE = {
    "after a line comment": (c) => [`a(); // note${c}b()`, true],
    "between two statements": (c) => [`a = 1;${c}b = 2`, true],
    "in a block comment": (c) => [`/* one${c}two */`, true],
    "in a template literal": (c) => ["t = `one" + c + "two`", true],
    "after return": (c) => [`if(a)return${c}b()`, true],
    "in a regex literal": (c) => [`f(/x${c}y/);b()`, true],
    "in a quoted string": (c) => [`f('x${c}y');b()`, c === "\r"],
    "in a double-quoted string": (c) => [`f("x${c}y");b()`, c === "\r"],
};
const withBreaksAt = (text, at) => at.slice().sort((a, b) => b - a).reduce((t, i) => t.slice(0, i) + "\n" + t.slice(i), text);

for (const [where, script] of Object.entries(WHERE)) {
    // guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
    test(`a JavaScript line end ${where} breaks the drawn line there and nowhere else`, async () => {
        const wrong = [];
        let cells = 0;
        for (const [end, c] of Object.entries(LONE)) {
            const [code, ends] = script(c), at = code.indexOf(c) + 1;
            const expected = ends ? withBreaksAt(code, [at]) : code;
            for (const { name, raw, visible, gutter } of await drawnAt(jsCall(code))) {
                cells++;
                if (raw !== expected) wrong.push(`${end} ${name}: drawn ${JSON.stringify(raw)}`);
                if (visible !== visibleOf(expected)) wrong.push(`${end} ${name}: visible ${JSON.stringify(visible)}`);
                const n = expected.split("\n").length;
                const wantGutter = n === 1 ? [] : Array.from({ length: n }, (_, i) => String(i + 1));
                if (gutter.join() !== wantGutter.join()) wrong.push(`${end} ${name}: gutter [${gutter}]`);
            }
        }
        assert.deepEqual(wrong, []);
        assert.equal(cells, Object.keys(LONE).length * JS_PLACES.length, "cells read");
    });
}

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("text the tokenizer does not read keeps a break at every line-end character", async () => {
    const cases = ["# s='x\u2028y'; // n\u2029b()", "\\ s='x\u2028y'; // n\u2029b()"];
    const wrong = [];
    let cells = 0;
    for (const code of cases) {
        assert.throws(() => [...Parser.tokenizer(code, READ)], `not read: ${JSON.stringify(code)}`);
        const at = [...code.matchAll(/[\u2028\u2029]/g)].map((m) => m.index + 1);
        const expected = withBreaksAt(code, at);
        const seen = await drawnEverywhere(jsCall(code));
        assert.equal(seen.length, SURFACES.length, "surfaces read");
        for (const { name, raw, visible } of seen) {
            cells++;
            if (raw !== expected) wrong.push(`${name}: drawn ${JSON.stringify(raw)}`);
            if (visible !== visibleOf(expected)) wrong.push(`${name}: visible ${JSON.stringify(visible)}`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, cases.length * SURFACES.length, "cells read");
});

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("generated scripts with a loose line end draw a break exactly where the tokenizer says the language ends a line", () => {
    assert.equal(displaySource("const t = `p\u2028q`; x = 1", "javascript", true), "const t = `p\u2028\nq`; x = 1", "a template literal's line end breaks the drawn line");
    const PARTS_END = ["a", "b()", "'x  y'", "\"q\"", "`t ${a} u`", "/r  s/g", "1.50", "return", "if(a)", "{", "}", "(", ")", ";", ",", "+", "++", "-", "/", "=>", "=", "?", ":", "[", "]", ".", "// c", "/* d\n   e */", "\n", " ", "\t", "\r\n", "\ufeff", "\u200b", "<!--", "-->", "await ", "typeof ", "\u2028", "\u2029", "\r", "'x\u2028y'", "\"a\u2029b\"", "'x\ry'", "\"a\rb\"", "`p\u2028q`", "`p\u2029q`", "// n\u2028", "/* b\u2029 */"];
    const LONE_RE = /\r(?!\n)|[\u2028\u2029]/g;
    let s = 20260102;
    const rnd = (n) => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const accepted = (code) => { try { asyncWrapper(["ml"], code); return true; } catch { return false; } };
    const seen = new Set();
    let withEnd = 0, tok = 0, untok = 0, acc = 0, accStr = 0, accTpl = 0, brokenStr = 0, bad = 0;
    const classes = new Set();
    for (let i = 0; i < 12000 && seen.size < 8000; i++) {
        const code = Array.from({ length: 2 + rnd(9) }, () => PARTS_END[rnd(PARTS_END.length)]).join("");
        if (seen.has(code)) continue;
        seen.add(code);
        const ends = [...code.matchAll(LONE_RE)].map((m) => m.index);
        if (!ends.length) continue;
        withEnd++;
        let toks = null;
        try { toks = [...Parser.tokenizer(code, READ)]; } catch { /* not read */ }
        let breaks;
        if (toks) {
            tok++;
            const strings = toks.filter((t) => t.type.label === "string").map((t) => [t.start, t.end]);
            breaks = ends.filter((x) => code[x] === "\r" || !strings.some(([a, b]) => x >= a && x < b)).map((x) => x + 1);
        } else {
            untok++;
            breaks = ends.map((x) => x + 1);
        }
        const drawn = displaySource(code, "javascript", true);
        if (drawn !== withBreaksAt(code, breaks)) {
            bad++;
            classes.add(toks ? "tokenized differs" : "untokenized differs");
        }
        if (accepted(code)) {
            acc++;
            if (toks) {
                const strings = toks.filter((t) => t.type.label === "string").map((t) => [t.start, t.end]);
                const templates = toks.filter((t) => t.type.label === "template").map((t) => [t.start, t.end]);
                if (strings.length) {
                    accStr++;
                    let broken = 0;
                    for (const [a, b] of strings) {
                        const sa = a + breaks.filter((x) => x <= a).length;
                        const sb = b + breaks.filter((x) => x < b).length;
                        if (drawn.slice(sa, sb).includes("\n")) broken++;
                    }
                    if (broken) { brokenStr++; classes.add("break inside a quoted string"); }
                }
                if (templates.some(([a, b]) => {
                    const sa = a + breaks.filter((x) => x <= a).length;
                    const sb = b + breaks.filter((x) => x < b).length;
                    return drawn.slice(sa, sb).includes("\n");
                })) accTpl++;
            }
        }
    }
    assert.deepEqual([...classes], []);
    assert.equal(bad, 0);
    assert.equal(brokenStr, 0, "a quoted string in a script the run accepts holds no drawn break");
    assert.ok(seen.size >= 8000 && withEnd >= 5000 && tok >= 2500 && untok >= 2000 && acc >= 300 && accStr >= 80 && accTpl >= 50,
        `${seen.size} distinct, ${withEnd} with a line end, ${tok} tokenized, ${untok} untokenized, ${acc} accepted, ${accStr} with a string, ${accTpl} with a template`);
});

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("every marked character in drawn JavaScript has its mark on all three places", async () => {
    const code = `/* ${CHARS.map((c) => `K${hex(c)}${ch(c)}Q`).join(" ")} */`;
    const wrong = [];
    let cells = 0;
    for (const { name, visible, pre } of await drawnAt(jsCall(code))) {
        const { text, marked } = flatBlock(pre);
        for (const c of CHARS) {
            cells++;
            const prefix = `K${hex(c)}`;
            const at = text.indexOf(prefix);
            if (at < 0) { wrong.push(`${hex(c)} ${name}: ${prefix} not drawn`); continue; }
            const want = markOf(c);
            if (text.slice(at + prefix.length, at + prefix.length + want.length) !== want) wrong.push(`${hex(c)} ${name}: drawn ${JSON.stringify(text.slice(at, at + 24))}`);
            else if (!marked.slice(at + prefix.length, at + prefix.length + want.length).every(Boolean)) wrong.push(`${hex(c)} ${name}: the mark is typed text`);
        }
        const raw = CHARS.filter((c) => visible.includes(ch(c)));
        if (raw.length) wrong.push(`${name}: raw ${raw.map(hex).join(" ")}`);
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, CHARS.length * JS_PLACES.length, "cells read");
});

// --- the expansion mark and the template box keep their characters across an inserted break ---

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("an expanded pointer script is drawn with the same text, expansion span and tip on every surface that draws approval code", async () => {
    // pin: the tip's text on a numbered block is covered by its own test elsewhere.
    const srcRoot = fileURLToPath(new URL("../src/", import.meta.url));
    const callers = readdirSync(srcRoot, { recursive: true })
        .filter((p) => p.endsWith(".tsx") && !p.endsWith(".gallery.tsx"))
        .filter((p) => /<Code(Block)? [^\n]*refused=\{|^\s*notes=.*refused=\{/m.test(readFileSync(srcRoot + p, "utf8")))
        .sort();
    const drawnBy = {
        "sidebar/card/card-approval.tsx": ["corner card"],
        "sidebar/transcript/render-panel.tsx": ["step", "detached cell's step", "chat page calm", "chat page dev"],
    };
    assert.deepEqual(callers, Object.keys(drawnBy).sort(), "the callers that draw approval code");
    for (const [file, names] of Object.entries(drawnBy)) {
        const found = names.filter((n) => SURFACES.some((s) => s.name === n));
        assert.deepEqual(found, names, `surfaces read for ${file}`);
    }
    const token = "@tool:ab12";
    const cases = [
        ["no break", `a = 1; r = ${token}.length`],
        ["break before the mark", `a = 1; r = \u2028${token}.length`],
        ["break after the mark", `a = 1; r = ${token}\u2028.length`],
    ];
    const wrong = [];
    let cells = 0;
    for (const [label, code] of cases) {
        const mark = { start: code.indexOf(token), end: code.indexOf(token) + token.length, from: token };
        const expectedVisible = visibleOf(displaySource(code, "javascript", true, [mark]));
        const seen = await drawnEverywhere(jsCall(code, { marks: [mark] }));
        assert.equal(seen.length, SURFACES.length, "surfaces read");
        for (const { name, visible, pre } of seen) {
            cells++;
            if (visible !== expectedVisible) wrong.push(`${label} ${name}: visible ${JSON.stringify(visible)}`);
            const spans = [...pre.querySelectorAll(".tt-code.expanded")];
            const got = spans.map((s) => flat(s).text).join("");
            if (got !== token) wrong.push(`${label} ${name}: expanded ${JSON.stringify(got)}`);
            const tips = [...pre.querySelectorAll(".tt-code.expanded .tt-pop")];
            if (spans.length !== 1 || tips.length !== 1) wrong.push(`${label} ${name}: ${spans.length} spans, ${tips.length} tips`);
            else if (tips[0].textContent !== `Expanded from ${token}`) wrong.push(`${label} ${name}: tip ${JSON.stringify(tips[0].textContent)}`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, cases.length * SURFACES.length, "cells read");
});

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("the corner card's refused-line mark sits on the line the card draws its refusal on", async () => {
    const written = "if(a){b()}\nx = @tool:ab12";
    const renderIn = execIn(written, false);
    assert.equal(renderIn.type, "code");
    const askWhy = { line: "Asking.", detail: "Asked.", cause: "outside-dialect", at: { line: 2 } };
    const w = await opened([gate({ tool: "exec", arguments: { js: written }, renderIn, askWhy })], { card: true });
    const block = w.shadow.querySelector(".card-body .action-codeblk");
    assert.ok(block, "the card's code block is drawn");
    const expected = visibleOf(displaySource(renderIn.text, "javascript", true, renderIn.marks));
    const expectedLines = expected.split("\n");
    const rows = [...block.querySelectorAll(".cline")];
    const wrong = [];
    if (rows.length !== expectedLines.length) wrong.push(`${rows.length} lines drawn, the card's text has ${expectedLines.length}`);
    const drawn = rows.map((r) => flat(r.querySelector(".lcode") ?? r).text).join("\n");
    if (drawn !== expected) wrong.push(`drawn ${JSON.stringify(drawn)}`);
    const paused = rows.filter((r) => r.classList.contains("cline-paused"));
    if (paused.length !== 1) wrong.push(`${paused.length} refused lines`);
    else {
        const line = rows.indexOf(paused[0]) + 1;
        if (line !== askWhy.at.line) wrong.push(`refused line ${line}, the ask names ${askWhy.at.line}`);
        const rowText = flat(paused[0].querySelector(".lcode") ?? paused[0]).text;
        if (rowText !== expectedLines[line - 1]) wrong.push(`refused row text ${JSON.stringify(rowText)}`);
    }
    const arrows = [...block.querySelectorAll(".cline-pause-arrow")];
    if (arrows.length !== 1) wrong.push(`${arrows.length} refused arrows`);
    else {
        if (!arrows[0].closest(".cline")?.classList.contains("cline-paused")) wrong.push("the refused arrow is not on the refused line");
        if (arrows[0].getAttribute("aria-label") !== "Outside the read-only dialect") wrong.push(`arrow label ${JSON.stringify(arrows[0].getAttribute("aria-label"))}`);
    }
    if (block.querySelectorAll(".site-box").length !== 0) wrong.push("a site box is drawn for a refused line");
    const spans = [...block.querySelectorAll(".tt-code.expanded")];
    if (spans.length !== 1) wrong.push(`${spans.length} expansion spans`);
    else if (flat(spans[0]).text !== 'ml.dereference("@tool:ab12")') wrong.push(`expansion span draws ${JSON.stringify(flat(spans[0]).text)}`);
    assert.deepEqual(wrong, []);
});

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("a template's box covers its literal when a break is drawn before it", async () => {
    const from = "(d) => <p>x</p>", lit = JSON.stringify(from);
    const tpl = `const v = ml.view.compile(${lit}); z = 1`;
    const cases = [["no break", tpl, tpl.indexOf(lit)], ["break before it", `a = 1;\u2028${tpl}`, `a = 1;\u2028`.length + tpl.indexOf(lit)]];
    const wrong = [];
    let cells = 0;
    for (const [label, code, start] of cases) {
        const templates = [{ start, end: start + lit.length, from }];
        const expectedVisible = visibleOf(displaySource(code, "javascript", true));
        for (const { name, visible, pre } of await drawnAt(jsCall(code, { templates }))) {
            cells++;
            if (visible !== expectedVisible) wrong.push(`${label} ${name}: visible ${JSON.stringify(visible)}`);
            const boxes = [...pre.querySelectorAll('.tpl-box[data-tpl="0"]')];
            const got = boxes.map((b) => flat(b).text).join("");
            if (got !== lit) wrong.push(`${label} ${name}: boxed ${JSON.stringify(got)}`);
            if (!boxes.length) wrong.push(`${label} ${name}: no box`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, cases.length * JS_PLACES.length, "cells read");
});

// --- the failure mark sits on the line the engine names ---

const runExec = (js) => loadDomWorld("<button>b</button>").ml.domTools.find((t) => t.name === "exec").run({ js }, {});
async function failedStep(code, r) {
    const w = await opened([agentStep("dc", 1, { seq: 1, tool: "exec", result: r.content,
        renderIn: { type: "code", text: code, lang: "javascript", format: true }, renderOut: r.render })], { sync: NUMBERED, local: NUMBERED });
    const head = w.shadow.querySelector(".astep.tool > .astep-head");
    assert.ok(head, "the tool step is drawn");
    if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
    const pre = w.shadow.querySelector(".astep pre.code");
    assert.ok(pre, "the step's code is drawn");
    return { pre, rows: [...pre.querySelectorAll(".cline")], line: w.shadow.querySelector(".astep .r-py-err .tb-line")?.textContent ?? "" };
}

for (const [label, c] of Object.entries(LONE)) {
    // guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
    test(`a failure mark stays on the line the engine names when the script is written with ${label} line ends`, async () => {
        const cases = [
            ["before the failing line", `const a = 1;${c}throw new Error('boom')\nconst b = 2`, 2],
            ["on the failing line", `throw new Error('boom')${c}const b = 2\nconst d = 3`, 1],
            ["after the failing line", `const a = 1;\nthrow new Error('boom')\nconst b = 2;${c}const d = 3`, 2],
        ];
        const wrong = [];
        let cells = 0;
        for (const [where, code, want] of cases) {
            cells++;
            const r = await runExec(code);
            if (r.render?.error !== `boom (line ${want})` || r.render?.errorLine !== want) {
                wrong.push(`${where}: engine ${JSON.stringify({ error: r.render?.error, errorLine: r.render?.errorLine })}`);
                continue;
            }
            if (!r.content.includes(`boom (line ${want})`)) wrong.push(`${where}: content ${JSON.stringify(r.content)}`);
            const { pre, rows, line } = await failedStep(code, r);
            const expected = displaySource(code, "javascript", true);
            const wantLines = expected.split("\n");
            if (drawnText(pre) !== visibleOf(expected)) wrong.push(`${where}: drawn ${JSON.stringify(drawnText(pre))}`);
            if (rows.length !== wantLines.length) wrong.push(`${where}: ${rows.length} lines drawn, the engine counts ${wantLines.length}`);
            const failed = rows.filter((row) => row.classList.contains("cline-fail"));
            if (failed.length !== 1) wrong.push(`${where}: ${failed.length} failure marks`);
            else {
                if (failed[0].getAttribute("data-line") !== String(want)) wrong.push(`${where}: mark on line ${failed[0].getAttribute("data-line")}, the engine names ${want}`);
                const rowText = flat(failed[0].querySelector(".lcode") ?? failed[0]).text;
                if (rowText !== visibleOf(wantLines[want - 1])) wrong.push(`${where}: marked row text ${JSON.stringify(rowText)}`);
            }
            if (!line.includes(`(line ${want})`)) wrong.push(`${where}: error shows ${JSON.stringify(line)}`);
        }
        assert.deepEqual(wrong, []);
        assert.equal(cells, cases.length, "cells read");
    });
}

// guards: Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.
test("a failure on a script written in one line is marked on the second line the engine counts", async () => {
    const wrong = [];
    let cells = 0;
    for (const [label, c] of Object.entries(LONE)) {
        cells++;
        const code = `const a = 1${c}throw new Error('boom')`;
        const r = await runExec(code);
        if (r.render?.error !== "boom (line 2)" || r.render?.errorLine !== 2) {
            wrong.push(`${label}: engine ${JSON.stringify({ error: r.render?.error, errorLine: r.render?.errorLine })}`);
            continue;
        }
        const { pre, rows, line } = await failedStep(code, r);
        const expected = displaySource(code, "javascript", true);
        if (drawnText(pre) !== visibleOf(expected)) wrong.push(`${label}: drawn ${JSON.stringify(drawnText(pre))}`);
        if (rows.length !== 2) wrong.push(`${label}: ${rows.length} lines drawn`);
        const failed = rows.filter((row) => row.classList.contains("cline-fail"));
        if (failed.length !== 1) wrong.push(`${label}: ${failed.length} failure marks`);
        else {
            if (failed[0].getAttribute("data-line") !== "2") wrong.push(`${label}: mark on line ${failed[0].getAttribute("data-line")}`);
            const rowText = flat(failed[0].querySelector(".lcode") ?? failed[0]).text;
            if (rowText !== "throw new Error('boom')") wrong.push(`${label}: marked row text ${JSON.stringify(rowText)}`);
        }
        if (!line.includes("(line 2)")) wrong.push(`${label}: error shows ${JSON.stringify(line)}`);
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, 3, "line-end characters read");
});

// --- the finished ml.sh row draws its command with the marks its ask drew ---

const plant = (f) => CHARS.map((c) => `K${f}${hex(c)}${ch(c)}Q${f}`).join(" ");

async function finishedRow(facts) {
    const done = agentStep("dc", 1, { seq: 1, approval: "user", result: "ok", ...jsCall("await go()"),
        asks: [askOf("sh", facts, { state: "allowed" })], shCalls: [{ program: "bash", durationMs: 5 }] });
    const w = await opened([done]);
    const head = w.shadow.querySelector(".astep.tool > .astep-head");
    if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
    for (let depth = 0; depth < 2; depth++) {
        for (const b of w.shadow.querySelectorAll('.shcalls [aria-expanded="false"]')) b.click();
        await w.tick();
    }
    const entry = w.shadow.querySelector(".shc-entry");
    assert.ok(entry, "the row is drawn");
    return entry;
}

const asking = (ask) => agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", ...jsCall("await go()"), asks: [ask] });

for (const [label, script, first] of [
    ["one line", `echo a # ${plant("s")} rm b`, `echo a # ${plant("s")} rm b`],
    ["several lines after a hashbang", `#!/bin/bash\necho a # ${plant("s")}\nrm b`, `echo a # ${plant("s")}`],
]) {
    // guards: A finished ml.sh row draws its command with the marks its ask drew.
    test(`a finished ml.sh row draws its ${label} script's command and preview with the marks its ask drew`, async () => {
        const facts = shFacts(["bash", "-c", script]);
        const entry = await finishedRow(facts);
        const cmdPre = entry.querySelector(".shc-body pre.code");
        const prevPre = entry.querySelector(".shc-prev");
        assert.ok(cmdPre && prevPre, "the command and its preview are drawn");
        const cmd = flat(cmdPre.querySelector("code") ?? cmdPre);
        const prev = flat(prevPre);
        const wrong = [];
        if (cmd.text !== visibleOf(script)) wrong.push(`command text ${JSON.stringify(cmd.text.slice(0, 80))}`);
        if (prev.text !== visibleOf(first)) wrong.push(`preview text ${JSON.stringify(prev.text.slice(0, 80))}`);
        for (const c of CHARS) {
            const want = markOf(c);
            const at = cmd.text.indexOf(want);
            if (at < 0 || !cmd.marked.slice(at, at + want.length).every(Boolean)) wrong.push(`${hex(c)} command: mark missing`);
            const pat = prev.text.indexOf(want);
            if (pat >= 0 && !prev.marked.slice(pat, pat + want.length).every(Boolean)) wrong.push(`${hex(c)} preview: mark missing`);
        }
        const raw = CHARS.filter((c) => cmd.text.includes(ch(c)) || prev.text.includes(ch(c)));
        if (raw.length) wrong.push(`raw ${raw.map(hex).join(" ")}`);
        let cells = 0;
        for (const card of [true, false]) {
            const w = await opened([asking(askOf("sh", facts))], { card });
            assert.ok(approveButton(w), "an Approve button");
            const askPre = w.shadow.querySelector(".ask-cmd pre");
            assert.ok(askPre, "the ask's command is drawn");
            const ask = flat(askPre.querySelector("code") ?? askPre);
            cells++;
            if (ask.text !== cmd.text) wrong.push(`${card ? "card" : "step"} ask vs finished text: ${JSON.stringify(ask.text.slice(0, 80))}`);
            else if (ask.marked.join() !== cmd.marked.join()) wrong.push(`${card ? "card" : "step"} ask vs finished marks differ`);
        }
        assert.deepEqual(wrong, []);
        assert.equal(cells, 2, "asks read");
    });
}

// --- the revised call's diff, split and maximised dialog ---

const [CR, LF, LS, PS, RLO, ZW] = [0x0D, 0x0A, 0x2028, 0x2029, 0x202E, 0x200B].map(ch);
const pyCall = (code, rev) => ({ tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code, ...(rev ? { revision: rev } : {}) } });
const REVISED = { javascript: (code, rev) => jsCall(code, rev ? { revision: rev } : {}), python: pyCall };
const MARK_RE = /⟨U\+[0-9A-F]{4,6}⟩/g;
const marksIn = (text) => text.match(MARK_RE) ?? [];

/** The lines of the language as its views reflow them: JavaScript through `displaySource`, Python as written with a
 *  lone CR or through `pyFormat`, each broken where the language ends a line. */
function rawLines(lang, text) {
    if (lang === "javascript") return displaySource(text, "javascript", true).split("\n");
    const shown = hasLoneLineEnd(text, "python") ? text : pyFormat(text).text;
    return withBreaks(shown, lineEndBreaks(shown, "python")).split("\n");
}
const rawIn = (text) => [...text.matchAll(new RegExp(MARK_SRC, "gu"))].map((m) => hex(m[0].codePointAt(0)));
const markTokens = (d) => [...d.text.matchAll(MARK_RE)].filter((m) => !d.marked.slice(m.index, m.index + m[0].length).every(Boolean)).map((m) => `${m[0]} not a mark`);
const gapText = (n) => `⋮ ${n} unchanged line${n === 1 ? "" : "s"}`;

/** The rows a diff of `before` to `after` draws, with every undrawn character as its mark. */
function expectedRows(lang, before, after) {
    const rows = codeDiff(rawLines(lang, before).join("\n"), rawLines(lang, after).join("\n"));
    return rows?.map((r) => r.kind === "gap" ? { kind: "gap", text: gapText(r.skipped) } : { kind: r.kind, text: visibleOf(r.text) }) ?? null;
}

async function revised(lang, code, before, extra = {}, opts = {}) {
    const call = REVISED[lang](code);
    const rev = { ref: "9d3822f", tool: call.tool, seq: 1, before, ...extra };
    const w = await opened([gate(REVISED[lang](code, rev))], opts.numbered ? { sync: NUMBERED, local: NUMBERED } : {});
    const root = w.shadow.querySelector(".r-diff");
    assert.ok(root, "the revised call's views are drawn");
    return { w, root };
}

/** Clicks through code, diff and split, reading each body in place and in the maximised dialog. */
async function throughViews(w, root, onBody) {
    const wrong = [];
    for (const view of ["code", "diff", "split"]) {
        const btn = [...root.querySelectorAll(".r-diff-segbtn")].find((b) => b.textContent === view);
        if (!btn) { wrong.push(`no ${view} switch`); continue; }
        btn.click();
        await w.tick();
        if (root.dataset.view !== view) wrong.push(`in place shows ${root.dataset.view} for ${view}`);
        onBody(`in place ${view}`, view, root.querySelector("pre.code"), wrong);
        root.querySelector(".r-diff-max").click();
        await w.tick();
        const max = w.shadow.querySelector(".r-max");
        assert.ok(max, "the maximised dialog");
        onBody(`max ${view}`, view, max.querySelector(".r-max-body pre.code"), wrong);
        max.querySelector('[aria-label="Close"]').click();
        await w.tick();
    }
    return wrong;
}

function compareRows(where, view, pre, { exp, expBefore, expAfter }, wrong) {
    const note = (name, d) => { const raw = rawIn(d.text); if (raw.length) wrong.push(`${name}: raw ${raw.join(" ")}`); for (const bad of markTokens(d)) wrong.push(`${name}: ${bad}`); };
    assert.ok(pre, `${where}: a body is drawn`);
    if (view === "code") {
        const d = flatBlock(pre);
        note(where, d);
        if (d.text !== expAfter.join("\n")) wrong.push(`${where}: ${JSON.stringify(d.text).slice(0, 200)}`);
        return;
    }
    if (view === "diff") {
        const rows = [...pre.querySelectorAll(".dline")].map((r) => {
            const d = flat(r.querySelector(".dtext"));
            note(`${where} row`, d);
            return { kind: [...r.classList].find((c) => /^dline-(same|del|add|gap)$/.test(c)).slice(6), text: d.text };
        });
        if (JSON.stringify(rows) !== JSON.stringify(exp)) wrong.push(`${where}: ${JSON.stringify(rows).slice(0, 260)}`);
        return;
    }
    const cells = (sel) => [...pre.querySelectorAll(sel)].map((c) => flat(c.querySelector(".dtext")));
    const olds = cells(".scell-old:not(.scell-fill)"), news = cells(".scell-new:not(.scell-fill)");
    for (const d of [...olds, ...news]) note(`${where} cell`, d);
    if (olds.map((d) => d.text).join("\n") !== expBefore.join("\n")) wrong.push(`${where}: old ${JSON.stringify(olds.map((d) => d.text)).slice(0, 200)}`);
    if (news.map((d) => d.text).join("\n") !== expAfter.join("\n")) wrong.push(`${where}: new ${JSON.stringify(news.map((d) => d.text)).slice(0, 200)}`);
    const gaps = [...pre.querySelectorAll(".sline-gap")].map((r) => flat(r).text);
    const want = (exp ?? []).filter((r) => r.kind === "gap").map((r) => r.text);
    if (JSON.stringify(gaps) !== JSON.stringify(want)) wrong.push(`${where}: gaps ${JSON.stringify(gaps)}`);
}

const REVISED_SIDE = [
    ["an RLO at the start and at the end of a row", "javascript", `x = 9`, `${RLO}a = 1\nb = 2${RLO}`],
    ["an RLO just before a lone CR", "javascript", `x = 9`, `a = 1 ${RLO}${CR}b = 2`],
    ["a lone CR and a U+2028 around comments", "javascript", `x = 9`, `first = 1 // n${RLO}${CR}second = 2 // m${LS}third = 4`],
    ["a U+2028 and a U+2029 in comments on both sides", "javascript", `a = 1 // x${LS}b = 2 // y${PS}c = 3`, `a = 1 // y${LS}b = 2 // z${PS}d = 4`],
    ["a U+2028 inside a string on both sides", "javascript", `s = "a${LS}b"\nx = 9`, `s = "a${RLO}b${LS}c"\ny = 1`],
    ["an RLO at the start and at the end of a row", "python", `x = 9`, `${RLO}a = 1\nb = 2${RLO}`],
    ["an RLO just before a lone CR", "python", `x = 9`, `a = 1 # ${RLO}${CR}b = 2`],
    ["a lone CR and a U+2028 around comments", "python", `x = 9`, `first = 1 # n${RLO}${CR}second = 2 # m${LS}m\nthird = 4`],
    ["undrawn characters inside a string on both sides", "python", `s = "a${LS}b"\nx = 9`, `s = "a${RLO}b${LS}c\td"\ny = 1`],
];

for (const [what, lang, code, before] of REVISED_SIDE) {
    // guards: Every view that draws the code of a call awaiting an answer draws a mark on each character that is not drawn, and a line break wherever the language ends a line.
    test(`the revised call's own side draws ${what} (${lang}) in its diff, its split and the maximised dialog`, async () => {
        const { w, root } = await revised(lang, code, before);
        const expBefore = rawLines(lang, before).map(visibleOf), expAfter = rawLines(lang, code).map(visibleOf);
        assert.ok(marksIn(expBefore.join("\n")).length >= 1, `marks expected in the revised side: ${JSON.stringify(expBefore)}`);
        const ctx = { exp: expectedRows(lang, before, code), expBefore, expAfter };
        const wrong = await throughViews(w, root, (where, view, pre, out) => compareRows(where, view, pre, ctx, out));
        assert.deepEqual(wrong, []);
    });
}

for (const [lang, after, before] of [
    ["javascript", `s = "${RLO}"`, `s = "${RLO}${ZW}"`],
    ["python", `s = "${RLO}"`, `s = "${RLO}${ZW}"`],
]) {
    // guards: Every view that draws the code of a call awaiting an answer draws a mark on each character that is not drawn.
    test(`a changed row whose undrawn characters differ draws its marks (${lang}) in the revised call's diff, split and maximised dialog`, async () => {
        const { w, root } = await revised(lang, after, before);
        const expBefore = rawLines(lang, before).map(visibleOf), expAfter = rawLines(lang, after).map(visibleOf);
        const ctx = { exp: expectedRows(lang, before, after), expBefore, expAfter };
        const wrong = await throughViews(w, root, (where, view, pre, out) => compareRows(where, view, pre, ctx, out));
        assert.deepEqual(wrong, []);
    });
}

// --- the revision's label, ref and claim carry marks ---

const CLAIM = `claim${CR}line${LF}two\n\n**b${RLO}** x${ZW}y${LS}z`;

for (const [what, extra, shown] of [
    ["label", { label: `lab${CR}el${RLO}${LS}` }, `exec: lab⟨U+000D⟩el⟨U+202E⟩⟨U+2028⟩`],
    ["ref when it has no label", { ref: `r${RLO}${CR}f${LS}` }, `r⟨U+202E⟩⟨U+000D⟩f⟨U+2028⟩`],
]) {
    // guards: A revision's label, ref and claim draw a mark on each character that is not drawn, in the header, the maximised dialog's title and the claim.
    test(`the revision's ${what} draws a mark on each undrawn character in the header, the dialog title and the claim`, async () => {
        const { w, root } = await revised("javascript", `x = 9`, `y = 8`, { ...extra, claim: CLAIM });
        const wrong = [];
        const ref = flat(root.querySelector(".r-diff-ref"));
        if (ref.text !== shown) wrong.push(`header ref ${JSON.stringify(ref.text)}`);
        if (rawIn(ref.text).length) wrong.push(`header ref raw ${rawIn(ref.text)}`);
        const claimOk = (where, el) => {
            const box = el.querySelector(".r-diff-claim");
            if (!box) { wrong.push(`${where}: no claim`); return; }
            const d = flat(box);
            if (rawIn(d.text).length) wrong.push(`${where}: raw ${rawIn(d.text)}`);
            for (const bad of markTokens(d)) wrong.push(`${where}: ${bad}`);
            for (const c of [RLO, ZW, LS]) if (!d.text.includes(markOf(c))) wrong.push(`${where}: ${markOf(c)} missing`);
        };
        for (const view of ["diff", "split"]) {
            [...root.querySelectorAll(".r-diff-segbtn")].find((b) => b.textContent === view).click();
            await w.tick();
            claimOk(`in place ${view}`, root);
            root.querySelector(".r-diff-max").click();
            await w.tick();
            const max = w.shadow.querySelector(".r-max");
            const title = max.querySelector(".r-max-title").textContent;
            if (title !== `Revises ${shown} · ${view}`) wrong.push(`max ${view} title ${JSON.stringify(title)}`);
            if (rawIn(title).length) wrong.push(`max ${view} title raw ${rawIn(title)}`);
            claimOk(`max ${view}`, max);
            max.querySelector('[aria-label="Close"]').click();
            await w.tick();
        }
        assert.deepEqual(wrong, []);
    });
}

// --- an unchanged row folded into a gap keeps its marks drawn ---

function gapCheck(lang, view, pre, { rawBefore, rawAfter, marked, control }, wrong) {
    if (view === "code") return;
    const note = (name, d) => { const raw = rawIn(d.text); if (raw.length) wrong.push(`${name}: raw ${raw.join(" ")}`); for (const bad of markTokens(d)) wrong.push(`${name}: ${bad}`); };
    assert.ok(pre, "a body is drawn");
    if (view === "diff") {
        const rows = [...pre.querySelectorAll(".dline")].map((r) => {
            const d = flat(r.querySelector(".dtext"));
            const kind = [...r.classList].find((c) => /^dline-(same|del|add|gap)$/.test(c)).slice(6);
            if (kind !== "gap") note("diff row", d);
            return { kind, d, skipped: Number((d.text.match(/^⋮ (\d+) /) ?? [])[1] ?? 0) };
        });
        const full = diffLines(rawBefore.join("\n"), rawAfter.join("\n"));
        const expanded = rows.flatMap((r) => r.kind === "gap" ? Array.from({ length: r.skipped }, () => null) : [r]);
        if (expanded.length !== full.length) { wrong.push(`diff: ${expanded.length} rows over ${full.length} lines`); return; }
        for (let i = 0; i < full.length; i++) {
            if (expanded[i] === null) { if (rawIn(full[i].text).length) wrong.push(`diff: line ${i + 1} holding an undrawn character is folded into a gap`); continue; }
            if (expanded[i].kind !== full[i].kind || expanded[i].d.text !== visibleOf(full[i].text)) { wrong.push(`diff: row ${i + 1} ${expanded[i].kind} ${JSON.stringify(expanded[i].d.text)}`); break; }
        }
        if (control) {
            if (!rows.some((r) => r.kind === "gap" && r.skipped >= 2)) wrong.push(`diff: no gap ${JSON.stringify(rows.map((r) => r.d.text))}`);
        } else if (!rows.some((r) => r.kind !== "gap" && marked.includes(r.d.text))) wrong.push(`diff: the marked row is not drawn ${JSON.stringify(rows.map((r) => r.d.text))}`);
        return;
    }
    const cells = (sel) => [...pre.querySelectorAll(sel)].map((c) => flat(c.querySelector(".dtext")));
    const olds = cells(".scell-old:not(.scell-fill)"), news = cells(".scell-new:not(.scell-fill)");
    for (const d of [...olds, ...news]) note("split cell", d);
    const gaps = [...pre.querySelectorAll(".sline-gap")].map((r) => { const m = flat(r).text.match(/^⋮ (\d+) /); return { text: flat(r).text, skipped: Number(m?.[1] ?? 0) }; });
    const skip = gaps.reduce((n, g) => n + g.skipped, 0);
    if (olds.length + skip !== rawBefore.length) wrong.push(`split: old ${olds.length} + ${skip} over ${rawBefore.length} lines`);
    if (news.length + skip !== rawAfter.length) wrong.push(`split: new ${news.length} + ${skip} over ${rawAfter.length} lines`);
    if (control) {
        if (!gaps.some((g) => g.skipped >= 2)) wrong.push(`split: no gap ${JSON.stringify(gaps.map((g) => g.text))}`);
    } else for (const mark of marked) {
        if (!olds.some((d) => d.text === mark)) wrong.push(`split: old ${JSON.stringify(mark)} is not drawn`);
        if (!news.some((d) => d.text === mark)) wrong.push(`split: new ${JSON.stringify(mark)} is not drawn`);
    }
}

const GAP_LINES = `a = 1\n{s}\nkeep = 1\nkeep = 2\nkeep = 3\nkeep = 4\nz = {z}`;
for (const [lang, what, line] of [
    ["javascript", "an RLO", `s = "${RLO}"`],
    ["python", "an RLO", `s = "${RLO}"`],
    ["javascript", "a lone CR", `p = 1${CR}q = 2`],
    ["python", "a lone CR", `p = 1${CR}q = 2`],
]) {
    // guards: A row that holds a character that is not drawn is not folded into a gap and is drawn with its marks in the diff, the split and the maximised dialog.
    test(`an unchanged row holding ${what} (${lang}) is not folded into a gap and draws its marks`, async () => {
        const fill = (z) => GAP_LINES.replace("{s}", line).replace("{z}", z);
        const after = fill(9), before = fill(8);
        const rawBefore = rawLines(lang, before), rawAfter = rawLines(lang, after);
        const marked = rawBefore.filter((l) => rawIn(l).length).map(visibleOf);
        assert.ok(marked.length >= 1, `undrawn characters in the revised side: ${JSON.stringify(rawBefore)}`);
        const { w, root } = await revised(lang, after, before);
        const ctx = { rawBefore, rawAfter, marked, control: false };
        const wrong = await throughViews(w, root, (where, view, pre, out) => gapCheck(lang, view, pre, ctx, out));
        assert.deepEqual(wrong, []);
    });
}
// --- the code view with line numbers on draws each line once ---

const CODE_NUMBERED = [
    ["a script written with a plain line end", `const a = 1;\nconst b = 2;\nconst c = 3;`, `const a = 1;\nconst b = 2;`],
    ["an RLO at the start and at the end of a row", `${RLO}a = 1\nb = 2${RLO}\nc = 3`, `${RLO}a = 1\nb = 2`],
    ["an RLO just before a lone CR", `a = 1 ${RLO}${CR}b = 2\nc = 3`, `a = 1\nb = 2`],
    ["a lone CR and a U+2028 around comments", `first = 1 // n${RLO}${CR}second = 2 // m${LS}third = 4\nfourth = 5`, `first = 1\nsecond = 2`],
    ["a U+2028 and a U+2029 in comments on both sides", `a = 1 // x${LS}b = 2 // y${PS}c = 3\nd = 4`, `a = 1 // x${LS}b = 2`],
    ["a U+2028 inside a string on both sides", `s = "a${RLO}b${LS}c"\ny = 1`, `s = "a${RLO}b"\ny = 0`],
];

for (const [what, code, before] of CODE_NUMBERED) {
    // guards: A revised call's code view with line numbers on draws each line of its reflowed source once, in place and in the maximised dialog, and the gutter numbers each line once.
    test(`the code view with line numbers on draws each line once for ${what} (javascript)`, async () => {
        const { w, root } = await revised("javascript", code, before, {}, { numbered: true });
        const expAfter = rawLines("javascript", code).map(visibleOf);
        const wrong = [];
        const check = (where, pre) => {
            assert.ok(pre, `${where}: a body is drawn`);
            if (!pre.classList.contains("numbered")) wrong.push(`${where}: not numbered`);
            const gutter = [...pre.querySelectorAll(".lno")].map((e) => e.textContent);
            const want = expAfter.map((_, i) => String(i + 1));
            if (JSON.stringify(gutter) !== JSON.stringify(want)) wrong.push(`${where}: gutter ${JSON.stringify(gutter)}`);
            const d = flatBlock(pre);
            if (rawIn(d.text).length) wrong.push(`${where}: raw ${rawIn(d.text).join(" ")}`);
            for (const bad of markTokens(d)) wrong.push(`${where}: ${bad}`);
            if (d.text !== expAfter.join("\n")) wrong.push(`${where}: ${JSON.stringify(d.text).slice(0, 200)}`);
        };
        [...root.querySelectorAll(".r-diff-segbtn")].find((b) => b.textContent === "code").click();
        await w.tick();
        if (root.dataset.view !== "code") wrong.push(`in place shows ${root.dataset.view} for code`);
        check("in place code", root.querySelector("pre.code"));
        root.querySelector(".r-diff-max").click();
        await w.tick();
        const max = w.shadow.querySelector(".r-max");
        assert.ok(max, "the maximised dialog");
        check("max code", max.querySelector(".r-max-body pre.code"));
        max.querySelector('[aria-label="Close"]').click();
        await w.tick();
        assert.deepEqual(wrong, []);
    });
}

for (const lang of ["javascript", "python"]) {
    // guards: A run of unchanged rows whose characters are all drawn folds into a gap in the diff, the split and the maximised dialog.
    test(`a run of unmarked unchanged rows (${lang}) still folds into a gap in the diff, the split and the maximised dialog`, async () => {
        const fill = (z) => `a = 1\nkeep = 1\nkeep = 2\nkeep = 3\nkeep = 4\nkeep = 5\nz = ${z}`;
        const after = fill(9), before = fill(8);
        const rawBefore = rawLines(lang, before), rawAfter = rawLines(lang, after);
        const { w, root } = await revised(lang, after, before);
        const ctx = { rawBefore, rawAfter, marked: [], control: true };
        const wrong = await throughViews(w, root, (where, view, pre, out) => gapCheck(lang, view, pre, ctx, out));
        assert.deepEqual(wrong, []);
    });
}

// --- a script the run reads as an async function's body draws the lines that reading gives ---

const RUN_PARSE = { ecmaVersion: "latest", sourceType: "script" };
/** Acorn's parser allowing `new.target`, as the run's eval does inside a function. */
const LineParser = Parser.extend((Base) => class extends Base { get allowNewDotTarget() { return true; } });
const LONE_END = /\r(?!\n)|[\u2028\u2029]/g;
const EVAL_HEAD = "void (__mlRan = true);";
const ASYNC_PROLOGUE = "async function (ml) { __mlGuard(); {\n";
const FUNCTION_HEAD = "(function () { void 0;";

/** Where a parse of `wrapped`, with `code` standing at `prefix`, ends the lines of `code`: every lone line end outside a
 *  quoted string of that parse, by offsets; null where the parse refuses `wrapped`. */
function endsUnder(wrapped, prefix, code) {
    const tokens = [];
    try { LineParser.parse(wrapped, { ...RUN_PARSE, onToken: tokens }); } catch { return null; }
    const strings = tokens.filter((t) => t.type.label === "string").map((t) => [t.start - prefix, t.end - prefix]);
    return [...code.matchAll(LONE_END)].map((m) => m.index)
        .filter((at) => code[at] === "\r" || !strings.some(([from, to]) => at >= from && at < to)).map((at) => at + 1);
}

/** The lines `code` has under the reading the run takes of it, in exec's order (sloppy eval, then the async body as one
 *  expression, then as a body), broken where that reading ends a line; null where the run accepts none. */
function runReadingLines(code) {
    let parsed = false;
    try { evalWrapper(["ml"])().run(`if (0) {}\nthrow 0;\n${code}`); } catch (e) { parsed = e === 0; }
    if (parsed) return endsUnder(EVAL_HEAD + code, EVAL_HEAD.length, code);
    const expr = code.trimEnd().replace(/;\s*$/, "");
    let oneExpression = false;
    try { asyncWrapper(["ml"], `return (${expr})`); oneExpression = true; } catch { /* not one expression */ }
    if (oneExpression) return endsUnder(`(${ASYNC_PROLOGUE}return (${expr})\n} })`, 1 + ASYNC_PROLOGUE.length + "return (".length, code);
    try { asyncWrapper(["ml"], code); } catch { return null; }
    return endsUnder(`(${ASYNC_PROLOGUE}${code}\n} })`, 1 + ASYNC_PROLOGUE.length, code);
}

/** The lines the run's reading gives `code`, each character that is not drawn as its mark. */
function runLines(code, breaks) {
    const at = [0, ...breaks, code.length];
    return at.slice(0, -1).map((from, i) => visibleOf(code.slice(from, at[i + 1])));
}

/** Note any raw control character or any mark token that is not a mark of a non-drawn character. */
function noteDrawn(where, d, wrong) {
    const raw = rawIn(d.text); if (raw.length) wrong.push(`${where}: raw ${raw.join(" ")}`);
    for (const bad of markTokens(d)) wrong.push(`${where}: ${bad}`);
}

/** Compare a drawn view's lines with `want`, pushing what differs. */
function compareDrawn(where, view, pre, want, wrong) {
    assert.ok(pre, `${where}: a body is drawn`);
    if (view === "code") {
        const d = flatBlock(pre);
        noteDrawn(where, d, wrong);
        if (d.text !== want.join("\n")) wrong.push(`${where}: ${JSON.stringify(d.text).slice(0, 200)}`);
        return;
    }
    const parts = view === "diff"
        ? [...pre.querySelectorAll(".dline-same, .dline-add")].map((r) => flat(r.querySelector(".dtext")))
        : [...pre.querySelectorAll(".scell-new:not(.scell-fill)")].map((c) => flat(c.querySelector(".dtext")));
    for (const d of parts) noteDrawn(`${where} line`, d, wrong);
    const text = parts.map((d) => d.text).join("\n");
    if (text !== want.join("\n")) wrong.push(`${where}: ${JSON.stringify(text).slice(0, 200)}`);
}

/** Draw `code` over every surface and the revised call's views, in place and maximised; report what differs from `want`. */
async function drawnRunLines(code, want) {
    const wrong = [];
    let cells = 0;
    for (const { name, pre } of await drawnEverywhere(jsCall(code))) {
        cells++;
        compareDrawn(name, "code", pre, want, wrong);
    }
    const { w, root } = await revised("javascript", code, "const before = 0");
    const viewWrong = await throughViews(w, root, (where, view, pre, out) => compareDrawn(where, view, pre, want, out));
    wrong.push(...viewWrong);
    return { wrong, cells };
}

const RUN_FORMS = [
    ["a top-level return", (c) => `/'/.x;//${c}hit()//'\nreturn 1`],
    ["a top-level await", (c) => `await go();//${c}hit()//'`],
    ["a top-level return and await", (c) => `await /'/.x;//${c}hit()//'\nreturn 1`],
];
const RUN_ENDS = [["U+2028", LS], ["U+2029", PS]];

// guards: The table of scripts only the run's async body reads has each form with each line end.
test("the table of scripts only the run's async body reads is not empty", () => {
    assert.ok(RUN_FORMS.length > 0 && RUN_ENDS.length > 0, "the table has forms and line ends");
    assert.equal(RUN_FORMS.length * RUN_ENDS.length, 6, "forms read");
});

for (const [what, build] of RUN_FORMS) for (const [label, c] of RUN_ENDS) {
    // guards: Every view of a script the run reads as an async function's body draws the lines that reading gives, each line once.
    test(`every view draws the lines the run's reading gives for ${what} with a comment ended by ${label}`, async () => {
        const code = build(c);
        const breaks = runReadingLines(code);
        assert.ok(breaks, `the run accepts the script (${JSON.stringify(code)})`);
        assert.ok(breaks.length > 0, "the run ends a line at the comment's line end");
        const sloppy = endsUnder(EVAL_HEAD + code, EVAL_HEAD.length, code);
        const fnBody = endsUnder(`${FUNCTION_HEAD}${code}\n})`, FUNCTION_HEAD.length, code);
        assert.ok(
            sloppy === null || JSON.stringify(sloppy) !== JSON.stringify(breaks)
            || fnBody === null || JSON.stringify(fnBody) !== JSON.stringify(breaks),
            "a plain function-body or sloppy reading reads the script differently or refuses it",
        );
        const want = runLines(code, breaks);
        const { wrong, cells } = await drawnRunLines(code, want);
        assert.deepEqual(wrong, []);
        assert.equal(cells, SURFACES.length, "surfaces read");
    });
}

// --- the same text without a top-level return or await is read as a script, where its string is whole ---

// guards: The table of scripts the run reads as a script has each line end, and no break falls inside a quoted string.
test("the table of scripts the run reads as a script is not empty", () => {
    assert.ok(RUN_ENDS.length > 0, "the table has line ends");
    assert.equal(RUN_ENDS.length, 2, "line ends read");
});

for (const [label, c] of RUN_ENDS) {
    // guards: A script the run reads as a script draws the lines that reading gives, with the quoted string's lone line end kept inside it.
    test(`every view draws the lines the run's reading gives when it reads the script with a quoted string ending before ${label}`, async () => {
        const code = `await /'/.x;//${c}hit()//'`;
        const breaks = runReadingLines(code);
        assert.deepEqual(breaks, [], "the run reads the script as a script and the character is in its string");
        const asyncBody = endsUnder(`(${ASYNC_PROLOGUE}${code}\n} })`, 1 + ASYNC_PROLOGUE.length, code);
        assert.ok(asyncBody && asyncBody.length > 0, "an async body would end a line there");
        const want = runLines(code, breaks);
        assert.equal(want.length, 1, "one line drawn");
        const { wrong, cells } = await drawnRunLines(code, want);
        assert.deepEqual(wrong, []);
        assert.equal(cells, SURFACES.length, "surfaces read");
    });
}
