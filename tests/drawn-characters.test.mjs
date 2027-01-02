// drawn-characters.test.mjs — what a person reads of code and call facts: every control, direction and invisible
// character is drawn as a mark, and JavaScript is drawn with the lines its engine reads.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { sameNode } from "./same-node.mjs";

const require_ = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require_("./helpers");
const { agentStart, agentStep, agentResult } = require_("./sidebar-helpers");

after(closeSidebarWorlds);

// --- the characters and how each is written ---

const ch = (n) => String.fromCharCode(n);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const CHARS = [...range(0x00, 0x08), ...range(0x0B, 0x1F), 0x7F, 0x85, ...range(0x202A, 0x202E), ...range(0x2066, 0x2069),
    0x200E, 0x200F, 0x200B, 0x200C, 0x200D, 0xFEFF, 0x2028, 0x2029];
// Python's cells are read without the lone CR.
const PY_CHARS = CHARS.filter((c) => c !== 0x0D);
const JS_LINE_ENDS = [0x0D, 0x2028, 0x2029];

const hex = (n) => n.toString(16).toUpperCase().padStart(4, "0");
const prose = (n) => `⟨U+${hex(n)}⟩`;
const json = (n) => {
    const quoted = JSON.stringify(ch(n)).slice(1, -1);
    return quoted !== ch(n) ? quoted : `\\u${hex(n).toLowerCase()}`;
};
/** One planted field: every character of `chars`, each between the tokens that name its place and itself. */
const plant = (f, chars = CHARS) => chars.map((c) => `K${f}${hex(c)}${ch(c)}Q${f}`).join(" ");
const jsComment = (f) => `/* ${plant(f)} */`;
const pyComment = (f) => PY_CHARS.map((c) => `# ${plant(f, [c])}`).join("\n");

// --- reading what is drawn ---

/** The text under `root`, and for each of its offsets whether it stands in a mark. The collapsed `In:` line is JSON of the
 *  same code, and is held only by the raw check. */
function flat(root) {
    let text = "";
    const marked = [];
    const walk = (node) => {
        if (node.nodeType === 3) {
            const inMark = !!node.parentElement?.closest(".ctl-mark");
            for (let i = 0; i < node.data.length; i++) marked.push(inMark);
            text += node.data;
        } else if (!node.classList?.contains("io-preview")) node.childNodes.forEach(walk);
    };
    walk(root);
    return { text, marked };
}

/** Everything a person can read or hear under `root`. */
const said = (root) => root.textContent + [...root.querySelectorAll("[aria-label], [title]")].map((e) => (e.getAttribute("aria-label") ?? "") + (e.getAttribute("title") ?? "")).join("");

const rawIn = (root, chars) => { const all = said(root); return chars.filter((c) => all.includes(ch(c))).map(hex); };

/** The cells of one field that are not drawn as their mark, and how many cells were read. */
function readField(root, { f, form = "prose", chars = CHARS, breaks = false }) {
    const { text, marked } = flat(root);
    const bad = [];
    let cells = 0;
    for (const c of chars) {
        const want = form === "json" ? json(c) : prose(c);
        const hits = [...text.matchAll(new RegExp(`K${f}${hex(c)}([\\s\\S]{0,24}?)Q${f}`, "g"))];
        if (!hits.length) { bad.push(`${f} ${hex(c)}: not drawn`); continue; }
        cells++;
        for (const m of hits) {
            const at = m.index + `K${f}${hex(c)}`.length;
            const got = breaks && JS_LINE_ENDS.includes(c) ? m[1].replace(/\n[ \t]*$/, "") : m[1];
            if (got !== want) bad.push(`${f} ${hex(c)}: drawn ${JSON.stringify(m[1])}`);
            else if (form === "prose" && !marked.slice(at, at + want.length).every(Boolean)) bad.push(`${f} ${hex(c)}: the mark is typed text`);
        }
    }
    return { bad, cells };
}

const approveButton = (w) => [...w.shadow.querySelectorAll("button")].find((b) => /^(approve|allow)\b/i.test(b.textContent.trim()));

/** Open a run that holds `events`, as the panel's step list or as the corner card. */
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

// --- the calls a person is asked about ---

const ID = (n) => `a${String(n).padStart(24, "0")}`;
const why = () => ({ line: plant("w"), detail: "why" });
const shFacts = () => ({
    argv: ["bash", "-c", `echo a # ${plant("s")} rm b`], program: { path: `/bin/${plant("p")}`, inRoot: false, version: null }, cwd: { path: `/w/${plant("d")}`, inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: "unknown", described: false,
    why: [plant("y")], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
});
const putFacts = () => ({
    argv: ["ml.sh.put", "f", "p"], cwd: { path: "/w", inRoot: true }, why: [],
    put: { file: plant("n"), type: "text/plain", size: 3, sha256: "0", path: plant("o"), root: "/w", rel: "x", exists: true, existingSize: 1, tilde: [] },
});
const serverFacts = () => ({ card: { type: "action", verb: plant("e"), input: plant("i"), target: plant("g"), note: plant("h") } });
const pageFacts = (args) => ({ origin: plant("r"), tool: plant("l"), builtinName: false, args, secrets: [{ name: plant("m"), fake: "fake" }] });
const askOf = (kind, facts, over = {}) => ({ id: ID(1), kind, state: "pending", raisedAt: Date.now(), why: why(), facts, ...over });

const pyCall = () => {
    const code = pyComment("c");
    return { tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code } };
};
const jsCall = (code = jsComment("c")) => ({ tool: "exec", arguments: { js: code }, renderIn: { type: "code", text: code, lang: "javascript", format: true } });
const gate = (call) => agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: true, ...call });
const asking = (ask) => agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", ...jsCall("await go()"), asks: [ask] });

const FACT_FIELDS = (...names) => names.map((f) => ({ f }));
const PENDING = [
    { name: "a python_exec gate", events: () => [gate(pyCall())], fields: [{ f: "c", chars: PY_CHARS }] },
    { name: "an exec gate", events: () => [gate(jsCall())], fields: [{ f: "c", breaks: true }] },
    { name: "an ml.sh ask", events: () => [asking(askOf("sh", shFacts()))], fields: FACT_FIELDS("s", "p", "d", "y", "w") },
    { name: "an ml.sh.put ask", events: () => [asking(askOf("put", putFacts()))], fields: FACT_FIELDS("n", "o", "w") },
    { name: "a server ask", events: () => [asking(askOf("server", serverFacts()))], fields: FACT_FIELDS("e", "i", "g", "h", "w") },
    { name: "a page-tool ask with one string", events: () => [asking(askOf("page", pageFacts(plant("a"))))], fields: FACT_FIELDS("r", "l", "a", "m", "w") },
    { name: "a page-tool ask with an object", events: () => [asking(askOf("page", pageFacts({ k: plant("a") })))], fields: [...FACT_FIELDS("r", "l", "m", "w"), { f: "a", form: "json" }] },
];

// --- a pending call: the corner card and the step ---

for (const { name, events, fields } of PENDING) {
    for (const card of [true, false]) {
        test(`${card ? "the corner card" : "the step"} of ${name} draws each character as its mark`, async () => {
            const w = await opened(events(), { card });
            const button = approveButton(w);
            assert.ok(button, "an Approve button");
            // The card's buttons stand in its foot, under the body that is read.
            const root = card ? w.shadow.querySelector(".card-body") : button.closest(".astep");
            assert.ok(root, "what the button answers is drawn");
            const got = fields.map((field) => readField(root, field));
            assert.deepEqual(got.flatMap((g) => g.bad), []);
            assert.equal(got.reduce((n, g) => n + g.cells, 0), fields.reduce((n, f) => n + (f.chars ?? CHARS).length, 0), "cells read");
            assert.deepEqual(rawIn(root, fields.some((f) => f.chars === PY_CHARS) ? PY_CHARS : CHARS), []);
        });
    }
}

test("a raw character planted beside an Approve button is reported", async () => {
    const w = await opened([gate(jsCall())]);
    const root = approveButton(w).closest(".astep");
    const span = root.appendChild(w.window.document.createElement("span"));
    span.textContent = plant("z");
    assert.equal(rawIn(root, CHARS).length, CHARS.length);
    const got = readField(root, { f: "z" });
    assert.equal(got.cells, CHARS.length);
    assert.equal(got.bad.length, CHARS.length);
});

// --- the deck of a detached cell ---

const task = { id: "t1", step: 1, localStep: 1, seq: 1, detachedAt: Date.now() - 60_000 };
const detached = (call, site) => [
    agentStep("dc", 1, { seq: 1, result: "detached: running as task t1", approval: "sandbox", ...call }),
    agentResult("dc", "started", 1),
    { kind: "agent-task-ask", id: "dc", ts: Date.now(), save: true, session: { hash: "dc", turn: 0 }, ask: askOf("sh", shFacts(), { task, site, expiresAt: Date.now() + 300_000, values: pausedValues() }) },
];
/** A paused value is held to a length on the wire, so the characters are spread over as many as a card draws. */
const pausedValues = () => range(0, 5).map((i) => ({ name: `v${i}`, text: plant("v", CHARS.slice(i * 9, (i + 1) * 9)) }));
const DECK_FIELDS = FACT_FIELDS("s", "p", "d", "y", "w");

test("the deck of a detached python cell draws each character as its mark, its whole cell too", async () => {
    const code = `${pyComment("c")}\nml.sh.run(['x'])`;
    const line = code.split("\n").length;
    const w = await opened(detached({ tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code } }, { line, col: 0, endLine: line, endCol: 5 }));
    const deck = approveButton(w).closest(".task-ask-deck");
    assert.ok(deck, "the button stands in the deck");
    deck.querySelector(".task-ask-excerpt-toggle").click();
    await w.tick();
    const fields = [...DECK_FIELDS, { f: "v" }, { f: "c", chars: PY_CHARS }];
    const got = fields.map((field) => readField(deck, field));
    assert.deepEqual(got.flatMap((g) => g.bad), []);
    assert.equal(got.reduce((n, g) => n + g.cells, 0), 6 * CHARS.length + PY_CHARS.length, "cells read");
    assert.deepEqual(rawIn(deck, PY_CHARS), []);
});

test("the deck of a detached exec cell, and that cell's own step code, draw each character as its mark", async () => {
    const w = await opened(detached(jsCall(), { line: 1, col: 0, endLine: 1, endCol: 2 }));
    const button = approveButton(w);
    assert.ok(button, "an Approve button");
    const deck = button.closest(".task-ask-deck");
    const got = DECK_FIELDS.map((field) => readField(deck, field));
    assert.deepEqual(got.flatMap((g) => g.bad), []);
    assert.equal(got.reduce((n, g) => n + g.cells, 0), DECK_FIELDS.length * CHARS.length, "cells read of the deck");
    assert.deepEqual(rawIn(deck, CHARS), []);

    const head = w.shadow.querySelector(".astep.tool > .astep-head");
    if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
    const block = w.shadow.querySelector(".astep.tool pre.code");
    assert.ok(block, "the step's code is drawn");
    const code = readField(block, { f: "c", breaks: true });
    assert.deepEqual(code.bad, []);
    assert.equal(code.cells, CHARS.length, "cells read of the step");
    assert.deepEqual(rawIn(block.closest(".astep"), CHARS), []);
});

// --- the collapsed line of a pending step ---

for (const [name, call] of [["python_exec", pyCall], ["exec", jsCall]]) {
    test(`a running ${name} step's collapsed line carries no code`, async () => {
        const w = await opened([agentStep("dc", 1, { seq: 1, pending: true, ...call() })]);
        const step = w.shadow.querySelector(".astep.tool");
        assert.equal(step.querySelector(".astep-head").getAttribute("aria-expanded"), "false");
        assert.equal(step.querySelector(".astep-preview").textContent, "running…");
        sameNode(step.querySelector("pre"), null, "no code block is drawn");
        assert.deepEqual(rawIn(step, CHARS), []);
    });

    test(`a waiting ${name} step stays open, with its code marked beside Approve`, async () => {
        const w = await opened([gate(call())]);
        const head = w.shadow.querySelector(".astep.tool > .astep-head");
        head.click();
        await w.tick();
        assert.equal(head.getAttribute("aria-expanded"), "true");
        sameNode(head.querySelector(".astep-preview"), null, "no collapsed line");
        assert.ok(approveButton(w), "an Approve button");
    });
}

// --- the finished ml.sh row ---

test("the finished ml.sh row draws its command and its one-line preview with the marks of the ask, and its raw argv as JSON", async () => {
    const done = agentStep("dc", 1, { seq: 1, approval: "user", result: "ok", ...jsCall("await go()"), asks: [askOf("sh", shFacts(), { state: "allowed" })], shCalls: [{ program: "bash", durationMs: 5 }] });
    const w = await opened([done]);
    const head = w.shadow.querySelector(".astep.tool > .astep-head");
    if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
    for (let depth = 0; depth < 2; depth++) {
        for (const b of w.shadow.querySelectorAll('.shcalls [aria-expanded="false"]')) b.click();
        await w.tick();
    }
    const entry = w.shadow.querySelector(".shc-entry");
    assert.ok(entry, "the row is drawn");
    const wrong = [];
    let cells = 0;
    const check = (where, root, form) => {
        assert.ok(root, `${where} is drawn`);
        const got = readField(root, { f: "s", form });
        cells += got.cells;
        const raw = rawIn(root, CHARS);
        if (got.bad.length) wrong.push(`${where}: ${got.bad.length} cells, first ${got.bad[0]}`);
        if (raw.length) wrong.push(`${where}: raw ${raw.join(" ")}`);
    };
    check("command", entry.querySelector(".shc-body pre.code"), "prose");
    check("preview", entry.querySelector(".shc-prev"), "prose");
    [...entry.querySelectorAll(".code-tool")].find((b) => b.textContent === "raw argv").click();
    await w.tick();
    check("raw argv", entry.querySelector(".shc-body pre.code"), "json");
    assert.deepEqual(wrong, []);
    assert.equal(cells, 3 * CHARS.length, "cells read");
});

// --- JavaScript is drawn with the lines its engine reads ---

const NUMBERED = { ml_debug_codelines: true };
const drawnText = (pre) => {
    const rows = [...pre.querySelectorAll(".lcode")];
    return rows.length ? rows.map((r) => r.textContent).join("\n") : pre.textContent;
};

const JS_PLACES = [
    { name: "corner card", opts: { card: true }, events: (code) => [gate(jsCall(code))], pre: (w) => w.shadow.querySelector(".card-body .action-codeblk pre") },
    { name: "step", events: (code) => [gate(jsCall(code))], pre: (w) => approveButton(w).closest(".astep").querySelector("pre.code") },
    // The deck draws no code of an exec cell, so the detached cell's code is read on its step.
    {
        name: "detached cell's step", events: (code) => detached(jsCall(code), { line: 1, col: 0, endLine: 1, endCol: 1 }),
        pre: async (w) => {
            const head = w.shadow.querySelector(".astep.tool > .astep-head");
            if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
            return w.shadow.querySelector(".astep.tool pre.code");
        },
    },
];

/** What one script is drawn as at each place, with line numbers on. */
async function drawnAt(code) {
    const out = [];
    for (const place of JS_PLACES) {
        const w = await opened(place.events(code), { ...place.opts, sync: NUMBERED, local: NUMBERED });
        assert.ok(approveButton(w), `an Approve button (${place.name})`);
        const pre = await place.pre(w);
        assert.ok(pre, `code is drawn (${place.name})`);
        out.push({ name: place.name, text: drawnText(pre), gutter: [...pre.querySelectorAll(".lno")].map((e) => e.textContent) });
    }
    return out;
}

const CONTEXTS = [
    ["in a line comment", (c) => `// note${c}go()`],
    ["between two statements", (c) => `a = 1;${c}b = 2`],
    ["in a block comment", (c) => `/* one${c}two */`],
    ["in a template literal", (c) => "s = `one" + c + "two`"],
];

for (const [where, script] of CONTEXTS) {
    test(`a JavaScript line end ${where} has its mark and breaks the line straight after it`, async () => {
        const wrong = [];
        let cells = 0;
        for (const c of JS_LINE_ENDS) {
            for (const { name, text, gutter } of await drawnAt(script(ch(c)))) {
                cells++;
                const lines = text.split("\n");
                if (!(lines.length === 2 && lines[0].endsWith(prose(c)))) wrong.push(`${hex(c)} ${name}: drawn ${JSON.stringify(text)}`);
                if (gutter.join() !== "1,2") wrong.push(`${hex(c)} ${name}: gutter [${gutter}]`);
            }
        }
        assert.deepEqual(wrong, []);
        assert.equal(cells, JS_LINE_ENDS.length * JS_PLACES.length, "cells read");
    });
}

const EXPANDED = "@tool:ab12";
const pointerCall = (before, after) => {
    const text = `${before}ml.dereference("${EXPANDED}")${after}`, start = before.length;
    const marks = [{ start, end: text.length - after.length, from: EXPANDED }];
    return { text, call: { tool: "exec", arguments: { js: `${before}${EXPANDED}${after}` }, renderIn: { type: "code", text, lang: "javascript", format: true, marks } } };
};

test("every surface with an Approve button draws a script that names a pointer as written, with the pointer marked", async () => {
    // Who draws the code of a call that waits: a new one is a new place in the table below.
    const files = readdirSync(new URL("../src/", import.meta.url), { recursive: true }).filter((f) => f.endsWith(".tsx") && !f.endsWith(".gallery.tsx"));
    const callers = files.filter((f) => /<Code(Block)? [^\n]*refused=\{|^\s*notes=.*refused=\{/m.test(readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")));
    assert.deepEqual(callers.sort(), ["sidebar/card/card-approval.tsx", "sidebar/transcript/render-panel.tsx"]);
    let cells = 0;
    for (const [before, after] of [["a=1; r=", ".length"], [`a=1;${ch(0x2028)}r=`, ""], ["r=", `;${ch(0x2028)}b()`]]) {
        const { text, call } = pointerCall(before, after);
        for (const place of JS_PLACES) {
            const events = place.opts?.card || place.name === "step" ? [gate(call)] : detached(call, { line: 1, col: 0, endLine: 1, endCol: 1 });
            const w = await opened(events, place.opts);
            const pre = await place.pre(w), marked = [...pre.querySelectorAll(".expanded")];
            assert.equal(marked.length, 1, `${place.name}: one mark`);
            const tip = marked[0].querySelector(".tt-pop");
            assert.equal(tip?.textContent, `Expanded from ${EXPANDED}`, `${place.name}: its tip`);
            assert.equal(tip.querySelector("code")?.textContent, EXPANDED, `${place.name}: the pointer is code in it`);
            tip.remove();
            assert.equal(marked[0].textContent, `ml.dereference("${EXPANDED}")`, place.name);
            assert.equal(drawnText(pre), text.replaceAll(ch(0x2028), `${prose(0x2028)}\n`), place.name);
            cells++;
        }
    }
    assert.equal(cells, 3 * JS_PLACES.length);
});

test("CRLF is one break, and the gutter numbers its two rows", async () => {
    const got = await drawnAt("a = 1;\r\nb = 2");
    assert.equal(got.length, JS_PLACES.length);
    for (const { name, text, gutter } of got) {
        assert.equal(text.split("\n").length, 2, `${name}: ${JSON.stringify(text)}`);
        assert.deepEqual(gutter, ["1", "2"], name);
    }
});

test("U+2028 and U+2029 inside a quoted string have their mark and no break, and the string reads as written", async () => {
    const wrong = [];
    let cells = 0;
    for (const c of [0x2028, 0x2029]) {
        for (const q of ['"', "'"]) {
            for (const { name, text } of await drawnAt(`s = ${q}one${ch(c)}two${q};`)) {
                cells++;
                if (text !== `s = ${q}one${prose(c)}two${q};`) wrong.push(`${hex(c)} ${q} ${name}: drawn ${JSON.stringify(text)}`);
            }
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, 4 * JS_PLACES.length, "cells read");
});

test("U+0085, U+000B and U+000C have their mark and make no break", async () => {
    const wrong = [];
    let cells = 0;
    for (const c of [0x85, 0x0B, 0x0C]) {
        for (const { name, text } of await drawnAt(`// note${ch(c)}go()`)) {
            cells++;
            if (text !== `// note${prose(c)}go()`) wrong.push(`${hex(c)} ${name}: drawn ${JSON.stringify(text)}`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, 3 * JS_PLACES.length, "cells read");
});

test("U+FEFF and U+200B between two statements are drawn with their mark", async () => {
    const wrong = [];
    let cells = 0;
    for (const c of [0xFEFF, 0x200B]) {
        for (const { name, text } of await drawnAt(`a = 1;${ch(c)}b = 2`)) {
            cells++;
            if (!text.includes(prose(c))) wrong.push(`${hex(c)} ${name}: drawn ${JSON.stringify(text)}`);
        }
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, 2 * JS_PLACES.length, "cells read");
});

// --- Python is drawn with the lines Python reads ---

test("a lone carriage return in a Python cell has its mark and breaks the line after it, and a place in the cell stands on Python's line", async () => {
    const CR = ch(0x0D), code = `x = 1  # n${CR}ml.sh.run(['x'])\ny=2`;
    const call = { tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code } };
    const refused = { ...gate(call), askWhy: { line: "w", detail: "d", cause: "outside-dialect", at: { line: 2, col: 0, endLine: 2, endCol: 9 } } };
    const numbered = { sync: NUMBERED, local: NUMBERED };
    const drawn = `x = 1  # n${prose(0x0D)}\nml.sh.run(['x'])\ny=2`;
    const rowOf = (pre) => [...pre.querySelectorAll(".cline-paused")].map((r) => r.querySelector(".lno")?.textContent.trim());
    const check = (name, pre) => {
        assert.ok(pre, `${name}: code is drawn`);
        assert.equal(drawnText(pre), drawn, name);
        assert.equal([...pre.querySelectorAll(".lno")].map((e) => e.textContent.trim()).join(), "1,2,3", name);
    };
    const card = await opened([refused], { card: true, ...numbered });
    check("corner card", card.shadow.querySelector(".card-body .action-codeblk pre"));
    assert.deepEqual(rowOf(card.shadow.querySelector(".action-codeblk pre")), ["2"], "corner card: the refused line");
    const step = await opened([refused], numbered), pre = approveButton(step).closest(".astep").querySelector("pre.code");
    check("step", pre);
    assert.deepEqual(rowOf(pre), ["2"], "step: the refused line");
    const events = detached(call, { line: 2, col: 0, endLine: 2, endCol: 9 });
    delete events[2].ask.values;   // drawn inside the code, and read by the deck's own row
    const w = await opened(events, numbered);
    const deck = approveButton(w).closest(".task-ask-deck");
    deck.querySelector(".task-ask-excerpt-toggle").click();
    await w.tick();
    check("deck", deck.querySelector(".task-ask-excerpt pre"));
    assert.deepEqual(rowOf(deck.querySelector(".task-ask-excerpt pre")), ["2"], "deck: the waiting line");
});

// --- an ml.sh command is one line where bash reads one ---

test("CR, U+2028 and U+2029 in an ml.sh command have a mark and no break, asked and finished", async () => {
    const wrong = [];
    let cells = 0;
    for (const c of JS_LINE_ENDS) {
        const script = `echo a # note${ch(c)}rm b`, want = `echo a # note${prose(c)}rm b`;
        const facts = { ...shFacts(), argv: ["bash", "-c", script] };
        const read = (where, el) => {
            cells++;
            const text = el && drawnText(el);
            if (text !== want) wrong.push(`${hex(c)} ${where}: drawn ${JSON.stringify(text)}`);
        };
        for (const card of [true, false]) {
            const w = await opened([asking(askOf("sh", facts))], { card });
            assert.ok(approveButton(w), "an Approve button");
            read(card ? "ask on the card" : "ask on the step", w.shadow.querySelector(".ask-cmd pre"));
        }
        const w = await opened([agentStep("dc", 1, { seq: 1, approval: "user", result: "ok", ...jsCall("await go()"), asks: [askOf("sh", facts, { state: "allowed" })], shCalls: [{ program: "bash", durationMs: 5 }] })]);
        const head = w.shadow.querySelector(".astep.tool > .astep-head");
        if (head.getAttribute("aria-expanded") !== "true") { head.click(); await w.tick(); }
        for (let depth = 0; depth < 2; depth++) {
            for (const b of w.shadow.querySelectorAll('.shcalls [aria-expanded="false"]')) b.click();
            await w.tick();
        }
        read("finished command", w.shadow.querySelector(".shc-body pre.code"));
        read("finished preview", w.shadow.querySelector(".shc-prev"));
    }
    assert.deepEqual(wrong, []);
    assert.equal(cells, 4 * JS_LINE_ENDS.length, "cells read");
});
