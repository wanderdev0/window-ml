// page-tool-cut-line.test.mjs — a page tool's answer cut before the code received it is told in the step's result, with the worker's own counts, from exec and from python_exec (src/sw/page-tool-text.ts `answerCuts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWorld, offerInPage, runToEnd, execIso } from "./redteam-page-tool-harness.mjs";
import { wireCall, plain } from "./ml-wire-harness.mjs";
import { answerCuts } from "../src/sw/page-tool-text.ts";
import { UI_OUT_CAP } from "../src/contract/contract-chat.ts";

const T = { timeout: 60000 };
const LONG = 14167;
const line = (name, total = LONG, first = UI_OUT_CAP, verb = "answered") => `("@page.${name}" ${verb} ${total} chars; this code received its start, cut to ${first}.)`;
/** How many lines of a result tell a cut. */
const told = (text) => (text.match(/(?:answered|threw) \d+ chars/g) ?? []).length;
/** A page tool that answers `n` characters. */
const tool = (name, n = LONG) => ({ name, description: "d", body: `return "x".repeat(${n});` });
const call = (name) => `await ml.dynamicTools["@page"][${JSON.stringify(name)}]({})`;

/** The result of one exec over a page that offers `tools`. */
async function exec(tools, js, args = {}) {
    const step = execIso(`(async () => { ${js} })()`);
    const w = isoWorld({ script: [{ ...step, args: { ...step.args, ...args } }] });
    await offerInPage(w.join(7), tools);
    return (await runToEnd(w)).results[0];
}

/** The result of one python_exec whose cell makes `calls`, by tool name, and answers `answer`. */
async function python(tools, calls, answer = { ok: true, value: 7, stdout: "" }) {
    let w;
    const got = [];
    w = isoWorld({
        script: [{ name: "python_exec", args: { code: `r = await ml.dynamicTools["@page"].big({})` } }],
        backgroundOpts: { onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            for (const name of calls) got.push(await wireCall(w.bg, plain(msg.wire), "dynamicTools", ["@page", name, {}]));
            return answer;
        } },
    });
    await offerInPage(w.join(7), tools);
    const { results } = await runToEnd(w);
    return { text: results[0], got };
}

// --- exec ---

test("a cut answer is told once, after the result's own cut, and that cut counts the string the code returned", T, async () => {
    const text = await exec([tool("big")], `return ${call("big")};`);
    assert.ok(text.includes(`\n\n${line("big")}\n\n(Ran in an isolated world`), text.slice(-900));
    const own = /… \[first 500 of (\d+) chars\]/.exec(text);
    assert.ok(own, text.slice(0, 700));
    assert.ok(text.indexOf(own[0]) < text.indexOf(line("big")));
    assert.equal(Number(own[1]), Number(/^\d+/.exec(await exec([tool("big")], `return (${call("big")}).length;`))[0]), "exec's figure is the returned string's length");
});

test("the line follows the note on a clamped output limit", T, async () => {
    const text = await exec([tool("big")], `return ${call("big")};`, { maxChars: 50000, maxCharsReason: "all of it" });
    assert.ok(text.indexOf("(output limit clamped to") > 0, text.slice(-900));
    assert.ok(text.indexOf(line("big")) > text.indexOf("(output limit clamped to"));
});

test("the line is there, and true, when the code returns something else or throws", T, async () => {
    assert.ok((await exec([tool("big")], `const t = ${call("big")}; return t.slice(0, 3);`)).startsWith(`xxx\n\n${line("big")}\n\n`));
    const threw = await exec([tool("big")], `${call("big")}; throw new Error("boom");`);
    assert.ok(threw.startsWith("Error: "), threw.slice(0, 200));
    assert.ok(threw.includes(`\n\n${line("big")}\n\n`), threw);
});

test("nothing cut: no line, at the cap itself too", T, async () => {
    for (const n of [5, UI_OUT_CAP]) assert.equal(told(await exec([tool("t", n)], `return (${call("t")}).length;`)), 0, String(n));
    assert.equal(told(await exec([tool("t", UI_OUT_CAP + 1)], `return (${call("t")}).length;`)), 1, "one character past it");
});

test("three answers are named and the others counted in one line", T, async () => {
    const five = await exec([tool("big")], `for (let i = 0; i < 5; i++) ${call("big")}; return 1;`);
    assert.ok(five.includes(`${Array(3).fill(line("big")).join("\n")}\n(2 more page tool answers were cut the same way.)\n\n`), five);
    const four = await exec([tool("big")], `for (let i = 0; i < 4; i++) ${call("big")}; return 1;`);
    assert.ok(four.includes("\n(1 more page tool answer was cut the same way.)\n\n"), four);
});

test("a tool's own failure that was cut is told as thrown, by its text's length", T, async () => {
    const text = await exec([{ name: "bad", description: "d", body: `throw new Error("y".repeat(${LONG}));` }], `try { ${call("bad")}; } catch { return "caught"; }`);
    assert.equal(told(text), 1, text);
    const [, total] = /threw (\d+) chars/.exec(text) ?? [];
    assert.ok(Number(total) >= LONG, "the whole error text is counted");
    assert.ok(text.startsWith(`caught\n\n${line("bad", total, UI_OUT_CAP, "threw")}\n\n`), text);
});

test("a registered value at the cut: the figure is where the text was cut", T, async () => {
    const value = "AKR_0123456789abcdefghij";
    const w = isoWorld({ local: { ml_secret_registry: [{ name: "TOK", value }] }, script: [execIso(`(async () => { return (${call("t")}).length; })()`)] });
    await offerInPage(w.join(7), [{ name: "t", description: "d", body: `return "z".repeat(${UI_OUT_CAP - 10}) + ${JSON.stringify(value)} + "z".repeat(500);` }]);
    const text = (await runToEnd(w)).results[0];
    const m = /answered (\d+) chars; this code received its start, cut to (\d+)\./.exec(text);
    assert.ok(m, text);
    assert.equal(Number(m[1]), UI_OUT_CAP - 10 + value.length + 500);
    assert.equal(Number(m[2]), UI_OUT_CAP - 10, "the cut is before the value it would split");
});

test("a registered value inside the kept part: the figure is the length of what the code holds, in the line and in the text's own note", T, async () => {
    const value = "AKR_0123456789abcdefghij";
    const w = isoWorld({ local: { ml_secret_registry: [{ name: "TOK", value }] }, script: [execIso(`(async () => { const t = ${call("t")}; return [t.lastIndexOf("… [start only: "), t.includes("[REDACTED:TOK]"), t.slice(-60)]; })()`)] });
    await offerInPage(w.join(7), [{ name: "t", description: "d", body: `return ${JSON.stringify(value)} + "z".repeat(${LONG - value.length});` }]);
    const text = (await runToEnd(w)).results[0];
    const held = UI_OUT_CAP - value.length + "[REDACTED:TOK]".length;
    assert.match(text, new RegExp(`^\\[\\s*${held},\\s*true,`), "the length the code measures, the value masked");
    assert.ok(text.includes(`[start only: cut from ${LONG} to ${held} chars]`), text);
    assert.ok(text.includes(line("t", LONG, held)), text);
});

// --- python_exec ---

test("python_exec: the same line after the cell's result, on an error too, and none when nothing was cut", T, async () => {
    const ok = await python([tool("big"), tool("small", 5)], ["big", "small"]);
    assert.ok(ok.got.every((g) => g?.ok !== false), JSON.stringify(ok.got).slice(0, 300));
    assert.ok(ok.text.startsWith(`7\n\n${line("big")}`), ok.text);
    assert.equal(told(ok.text), 1);
    const failed = await python([tool("big")], ["big"], { ok: false, error: "boom", stdout: "" });
    assert.ok(failed.text.startsWith("Python error: boom") && failed.text.includes(`\n\n${line("big")}`), failed.text);
    assert.equal(told((await python([tool("small", 5)], ["small"])).text), 0);
});

// --- the words ---

test("a name past 64 characters is cut and an unprinted one shown; nothing cut is no text; no run of spaces", () => {
    const c = answerCuts();
    assert.equal(c.text(), "");
    c.note("n".repeat(200), 20000, 12000);
    c.note("a\u202eb", 20000, 11970);
    const text = c.text();
    assert.ok(text.startsWith(`${line("n".repeat(64), 20000, 12000)}\n`), text);
    assert.ok(text.includes("cut to 11970") && !text.includes("\u202e"), text);
    assert.doesNotMatch(text, / {2}/);
});
