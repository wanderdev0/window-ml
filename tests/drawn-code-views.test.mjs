// drawn-code-views.test.mjs — every view that draws code a person approves draws a mark on each character that is not drawn, and a line break wherever the language ends a line.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";

const require_ = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require_("./helpers");
const { agentStart, agentStep, agentResult } = require_("./sidebar-helpers");
const { inLineMap } = await import("../src/sidebar/transcript/render-panel.tsx");

after(closeSidebarWorlds);

// --- the calls ---

const [CR, LS, RLO] = [0x0D, 0x2028, 0x202E].map((n) => String.fromCharCode(n));
const LANGS = {
    javascript: {
        code: `first = 1 // n${RLO}${CR}second = 2 // m${LS}third = 3`, before: `first = 1 // n${CR}second = 2\nthird = 4`,
        starts: ["first", "second", "third"],
        call: (text, revision) => ({ tool: "exec", arguments: { js: text }, renderIn: { type: "code", text, lang: "javascript", format: true, ...(revision ? { revision } : {}) } }),
    },
    python: {   // Python ends no line at U+2028, and reads it in a comment
        code: `first = 1 # n${RLO}${CR}second = 2 # m${LS}m\nthird = 3`, before: `first = 1 # n${CR}second = 2\nthird = 4`,
        starts: ["first", "second", "third"],
        call: (code, revision) => ({ tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code, ...(revision ? { revision } : {}) } }),
    },
};
const gate = (lang, revised) => {
    const { code, before, call } = LANGS[lang];
    const made = call(code, revised ? { ref: "9d3822f", tool: call(code).tool, seq: 1, before } : undefined);
    return agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: true, ...made });
};

async function opened(events, card, local = {}) {
    const w = await loadSidebarWorld({ local });
    if (card) await w.raw({ __mlSidebarSurface: "card" });
    await w.dispatch(agentStart("dc", "t"));
    for (const e of events) await w.dispatch(e);
    if (card) await w.flush(); else w.shadow.querySelector(".row").click();
    await w.tick();
    await w.tick();
    return w;
}

// --- reading what is drawn ---

/** The drawn lines of a block of code: a diff's rows, one column of a split, or the text between line feeds. */
function linesOf(pre, side = "") {
    const rows = [...pre.querySelectorAll(side || ".dline:not(.dline-gap)")];
    if (rows.length) return rows.map((r) => r.querySelector(".dtext").textContent);
    const own = pre.cloneNode(true);
    for (const e of own.querySelectorAll(".lno, .tt-pop")) e.remove();
    const numbered = [...own.querySelectorAll(".cline")];
    return numbered.length ? numbered.map((l) => l.textContent) : own.textContent.split("\n");
}
function holds(pre, lang, name, side) {
    const lines = linesOf(pre, side), marks = [...pre.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
    for (const mark of ["⟨U+202E⟩", "⟨U+000D⟩", "⟨U+2028⟩"]) assert.ok(marks.includes(mark), `${name}: ${mark} in ${JSON.stringify(lines)}`);
    for (const c of [CR, LS, RLO]) assert.equal(pre.textContent.includes(c), false, `${name}: U+${c.charCodeAt(0).toString(16)} is in the text`);
    for (const word of LANGS[lang].starts) assert.ok(lines.some((l) => l.trim().startsWith(word)), `${name}: ${word} starts a line of ${JSON.stringify(lines)}`);
}

// --- the views ---

/** The views of a revised call, as its switch offers them, and where each one's new code is. */
const REVISED = { code: "", diff: ".dline-add, .dline-same", split: ".scell-new:not(.scell-fill)" };

test("the panel, the corner card, and a revised call's three views, in place and full size, draw the marks and the lines", async () => {
    let seen = 0;
    for (const lang of Object.keys(LANGS)) {
        for (const card of [false, true]) {
            const w = await opened([gate(lang, false)], card);
            holds(w.shadow.querySelector("pre.code"), lang, `${lang}, ${card ? "corner card" : "panel"}`);
            seen++;
        }
        const w = await opened([gate(lang, true)], false);
        const shown = w.shadow.querySelector(".r-diff");
        const buttons = (root) => [...root.querySelectorAll(".r-diff-segbtn")];
        assert.deepEqual(buttons(shown).map((b) => b.textContent), Object.keys(REVISED), "every view the switch offers is in the table");
        for (const [view, side] of Object.entries(REVISED)) {
            buttons(shown).find((b) => b.textContent === view).click();
            await w.tick();
            assert.equal(shown.dataset.view, view);
            const inPlace = shown.querySelectorAll("pre.code");
            assert.equal(inPlace.length, 1);
            holds(inPlace[0], lang, `${lang}, ${view} in place`, side);
            shown.querySelector(".r-diff-max").click();
            await w.tick();
            const full = w.shadow.querySelectorAll(".r-max pre.code");
            assert.equal(full.length, 1, `${view} full size`);
            holds(full[0], lang, `${lang}, ${view} full size`, side);
            if (view === "split") for (const pre of [inPlace[0], full[0]]) assert.deepEqual([...pre.querySelectorAll(".scell-old .ctl-mark")].map((m) => m.textContent), ["⟨U+000D⟩"], `${lang}: the revised call's own side`);
            w.shadow.querySelector('.r-max [aria-label="Close"]').click();
            await w.tick();
            seen += 2;
        }
    }
    assert.equal(seen, 16);
});

test("each view of a revised call draws every line of the code once, numbered as the language counts", async () => {
    const PS = String.fromCharCode(0x2029), CASES = {
        javascript: { text: (end) => `a = 1 // n${LS}b = 2 // n${PS}c = 3 // n${CR}d = 4\ne = ${end}`, lines: ["a = 1 // n⟨U+2028⟩", "b = 2 // n⟨U+2029⟩", "c = 3 // n⟨U+000D⟩", "d = 4", "e = 9"] },
        python: { text: (end) => `a = 1 # n${CR}b = 2 # n${LS}n\nc = ${end}`, lines: ["a = 1 # n⟨U+000D⟩", "b = 2 # n⟨U+2028⟩n", "c = 9"] },
    };
    for (const [lang, { text, lines }] of Object.entries(CASES)) {
        const made = LANGS[lang].call(text(9), { ref: "9d3822f", tool: LANGS[lang].call("").tool, seq: 1, before: text(8) });
        const w = await opened([agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: true, ...made })], false, { ml_debug_codelines: true });
        const shown = w.shadow.querySelector(".r-diff");
        for (const [view, side] of Object.entries(REVISED)) {
            [...shown.querySelectorAll(".r-diff-segbtn")].find((b) => b.textContent === view).click();
            await w.tick();
            shown.querySelector(".r-diff-max").click();
            await w.tick();
            const drawn = [...shown.querySelectorAll("pre.code"), ...w.shadow.querySelectorAll(".r-max pre.code")];
            assert.equal(drawn.length, 2);
            for (const [i, pre] of drawn.entries()) {
                const at = `${lang}, ${view}, ${i ? "full size" : "in place"}`;
                assert.deepEqual(linesOf(pre, side).map((l) => l.trimEnd()), lines, at);
                const numbers = [...pre.querySelectorAll(side || ".cline")].map((r) => Number([...r.querySelectorAll(".dno, .lno")].at(-1)?.textContent));
                assert.deepEqual(numbers, lines.map((_, n) => n + 1), at);
            }
            w.shadow.querySelector('.r-max [aria-label="Close"]').click();
            await w.tick();
        }
    }
});

test("an unchanged line with a character that is not drawn is not folded out of a revised call's diff", async () => {
    for (const [lang, hash] of [["javascript", "//"], ["python", "#"]]) for (const [char, name] of [[RLO, "⟨U+202E⟩"], [CR, "⟨U+000D⟩"], [LS, "⟨U+2028⟩"]]) {
        const keeps = (from, to) => Array.from({ length: to - from }, (_, i) => `keep${from + i} = 1`);
        const text = (end) => [...keeps(0, 5), `marked = 1 ${hash} n${char}m = 2`, ...keeps(5, 12), `last = ${end}`].join("\n");
        const made = LANGS[lang].call(text(9), { ref: "9d3822f", tool: LANGS[lang].call("").tool, seq: 1, before: text(8) });
        const w = await opened([agentStep("dc", 1, { seq: 1, pending: true, awaitingApproval: true, ...made })], false);
        const shown = w.shadow.querySelector(".r-diff");
        for (const [view, columns] of [["diff", 1], ["split", 2]]) {
            [...shown.querySelectorAll(".r-diff-segbtn")].find((b) => b.textContent === view).click();
            await w.tick();
            shown.querySelector(".r-diff-max").click();
            await w.tick();
            const drawn = [...shown.querySelectorAll("pre.code"), ...w.shadow.querySelectorAll(".r-max pre.code")];
            assert.equal(drawn.length, 2);
            for (const pre of drawn) {
                const at = `${lang}, ${name}, ${view}: ${JSON.stringify(pre.textContent)}`;
                assert.deepEqual([...pre.querySelectorAll(".ctl-mark")].map((m) => m.textContent), Array(columns).fill(name), at);
                assert.equal(pre.querySelectorAll(".dline-gap, .sline-gap").length, 2, `the plain lines on both sides stay folded: ${at}`);
            }
            w.shadow.querySelector('.r-max [aria-label="Close"]').click();
            await w.tick();
        }
    }
});

test("a finished revised call's full size view has the marks its place in the transcript has", async () => {
    const { code, before, call } = LANGS.javascript;
    const w = await opened([agentStep("dc", 1, { seq: 1, ...call(code, { ref: "9d3822f", tool: "exec", seq: 1, before }), result: "1" }), agentResult("dc", "x")], false);
    w.shadow.querySelector(".astep.tool .tool-head, .astep.tool [aria-expanded]")?.click();
    await w.tick();
    const shown = w.shadow.querySelector(".r-diff");
    assert.ok(shown, "the revised call is drawn");
    const inPlace = shown.querySelectorAll(".ctl-mark").length;
    assert.equal(inPlace, 3);
    shown.querySelector(".r-diff-max").click();
    await w.tick();
    assert.ok(w.shadow.querySelector(".r-max pre.code"));
    assert.equal(w.shadow.querySelectorAll(".r-max .ctl-mark").length, inPlace);
});

test("the places that draw an approval are the ones these tests open", () => {
    const from = new URL("../src/", import.meta.url), found = [];
    for (const f of readdirSync(from, { recursive: true })) {
        if (!/\.tsx$/.test(f) || /\.gallery\./.test(f)) continue;
        if (readFileSync(new URL(f, from), "utf8").includes("<ApprovalSurface.Provider")) found.push(f.split("/").at(-1));
    }
    assert.deepEqual(found.sort(), [
        "agent-detail.tsx",     // the panel's and the chat page's waiting call, above; chat-web.spec.mjs
        "ask-card.tsx",         // a running call's asks: task-ask-marks.test.mjs
        "card-approval.tsx",    // the corner card, above
        "dialog.tsx",           // a dialog opened from any of these, above
        "live-call.tsx",        // a running call's own code: visible-rendered-text.test.mjs
        "sh-calls.tsx",         // a command a call ran: visible-rendered-text.test.mjs
    ]);
});

// --- the line a traceback names ---

test("a cell drawn as written has no line map, so a traceback names the cell's own line", () => {
    const args = Array.from({ length: 12 }, (_, i) => `argument_${i}=value_${i}`).join(", ");
    const cell = (end) => ({ type: "python-in", mode: "script", code: `f(${args})${end}g()${end}raise ValueError(1)` });
    assert.ok(inLineMap(cell("\n"))[3] > 3, "the same cell with line feeds is reflowed");
    assert.equal(inLineMap(cell(CR)), null);
});
