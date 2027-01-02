// dialect-scripts.mjs — scripts for comparing the read-only dialect with V8: hand-written shapes, and a seeded generator that
// respaces ordinary scripts at their token borders (line breaks, comments, dropped semicolons).
import vm from "node:vm";
import { tokenizer } from "acorn";
import { evalReadonly, NotInDialect, Denied, ResourceStop } from "../src/readonly-exec.ts";

/** A small seeded generator (mulberry32), so a failing script can be made again from its number. */
export function random(seed) {
    let a = seed >>> 0;
    const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}

const show = (v) => v === undefined ? "undefined" : Object.is(v, -0) ? "-0" : typeof v === "number" ? String(v) : JSON.stringify(v);

/** What V8 makes of a script body: its value, `{ refused }` for a text it does not parse, or `{ threw }`. The dialect waits
 *  for a call's result wherever it stands (docs/dev/readonly-exec.md), so once the text parses, its `async function`
 *  expressions run as plain ones. */
export async function v8Answer(src) {
    const body = (text) => new vm.Script(`(async function () {${text}\n})()`);
    let run;
    try { body(src); run = body(src.replaceAll("async function", "function")); } catch (e) { return { refused: e.message }; }
    try { return { value: show(await run.runInNewContext({}, { timeout: 1000 })) }; } catch (e) { return { threw: e.message }; }
}

/** What the dialect makes of it: its value, `{ asks }` for a refusal, or `{ threw }` for the script's own error. */
export async function dialectAnswer(src) {
    try { return { value: show((await evalReadonly(src, null, {}, undefined, { realm: "worker" })).value) }; }
    catch (e) {
        if (e instanceof NotInDialect || e instanceof Denied || e instanceof ResourceStop) return { asks: e.message };
        return { threw: e.message };
    }
}

/** The disagreement on one script, or null: the dialect answers as V8 does, or asks. A script with no `return` has no
 *  value in V8 and the value of its last expression in the dialect, so its value is not compared. */
export async function disagreement(src) {
    const d = await dialectAnswer(src);
    if (d.asks !== undefined) return null;
    const j = await v8Answer(src);
    const same = j.refused === undefined && (j.threw !== undefined ? d.threw !== undefined : d.value === j.value);
    return same ? null : { src, dialect: d, v8: j };
}

const NAMES = ["a", "b", "o", "xs", "f"];

/** An expression over the names every generated script declares. */
function expression(r, depth) {
    if (depth <= 0 || r.chance(0.3)) return r.pick(["a", "b", "o.n", "xs[0]", "xs.length", "1", "2.5", "0", "\"s\"", "'t'", "`u`", "true", "null", "undefined", "/a/g", "o.in", "o?.in", "o.throw", "[1, 2]", "({ n: 4 })", "`v${a}`"]);
    const e = () => expression(r, depth - 1);
    return r.pick([
        () => `${e()} ${r.pick(["+", "-", "*", "/", "%", "===", "<", ">", "&&", "||", "??"])} ${e()}`,
        () => `(${e()})`, () => `(${e()}) / ${e()}`, () => `!${e()}`, () => `-${e()}`, () => `typeof ${e()}`,
        () => `${e()} ? ${e()} : ${e()}`, () => `[${e()}, ${e()}]`, () => `({ n: ${e()}, in: ${e()} })`, () => `\`x\${${e()}}y\``,
        () => `xs.map((x) => ${e()})`, () => `((x) => { return ${e()} })(${e()})`, () => `f(${e()})`, () => `/${r.pick(["a", "[/]", "\\\\/", "a b"])}/.test(${e()})`,
        () => "a++", () => "--b", () => `o.n = ${e()}`, () => `a += ${e()}`, () => `function (x) { return ${e()} }(${e()})`, () => `(async function () { return ${e()} })()`,
        () => `(${e()}, ${e()})`, () => `xs?.[${e()}]`, () => `o?.in${r.pick([" ", "\n"])}/ ${e()}`, () => `(async function () { return ${e()} }${r.pick([" ", "\n"])}/ ${e()})`, () => `[...xs, ${e()}]`,
    ])();
}

/** One statement; `depth` bounds the nesting. */
function statement(r, depth) {
    const e = () => expression(r, 2), s = () => statement(r, depth - 1);
    const flat = [
        () => `${e()};`, () => `a = ${e()};`, () => `log.push(${e()});`, () => "a++;", () => `return ${e()};`,
        () => `log.push("${r.pick(["\\x41", "\\u0042", "\\n", "\\\\", "q"])}");`, () => `let ${r.pick(NAMES)}${r.int(99)} = ${e()};`,
    ];
    if (depth <= 0) return r.pick(flat)();
    return r.pick([...flat,
        () => `if (${e()}) ${s()}`, () => `if (${e()}) ${s()} else ${s()}`, () => `if (${e()}) { ${s()} ${s()} }`, () => `for (const x of xs) ${s()}`,
        () => `for (const x of xs) { ${s()} ${r.pick(["break;", "continue;", ""])} }`, () => `while (n++ < 2) ${s()}`, () => `do ${s()} while (n++ < 2);`,
        () => `try { ${s()} } catch (e) { ${s()} }`, () => `try { ${s()} } finally { ${s()} }`, () => `{ ${s()} ${s()} }`, () => `{ ${s()} ${s()} }`, () => `function g${r.int(9)}(x) { ${s()} }`,
        () => `if (${r.pick(["false", "a > 9", "true"])}) ${r.pick(["return;", `throw ${e()};`, `throw new Error("x");`])}`, () => `switch (${e()}) { case 1: ${s()} }`,
    ])();
}

const BREAKS = ["\n", "\r\n", "\r", "\u2028", "\u2029"];

/** Something JavaScript reads as space: a plain space, a line break, or a comment that could be mistaken for code. */
function gap(r) {
    const text = r.pick(["c", "log.push(9)", "`", "${", "'", "/", "*", ""]);
    return r.pick([() => " ", () => " ", () => r.pick(BREAKS), () => `/*${text}*/`, () => `/*${r.pick(BREAKS)}${text}*/`, () => ` //${text}${r.pick(BREAKS)}`, () => ` <!-- ${text}${r.pick(BREAKS)}`, () => `${r.pick(BREAKS)}--> ${text}${r.pick(BREAKS)}`])();
}

/** A generated script: a prelude, a few statements respaced at their token borders, and a `return` of all it changed. */
export function generatedScript(seed) {
    const r = random(seed);
    const body = Array.from({ length: 1 + r.int(4) }, () => statement(r, 2)).join(" ");
    let out = "";
    try {
        let end = 0, template = 0;
        for (const t of tokenizer(body, { ecmaVersion: "latest" })) {
            const between = body.slice(end, t.start), label = t.type.label;
            if (template === 0 && label !== "function" && r.chance(0.06)) out += gap(r); else out += between;
            if (label === "`") template = template ? 0 : 1; else if (label === "${") template = 0;
            if (!(label === ";" && r.chance(0.3))) out += body.slice(t.start, t.end); else out += r.pick([" ", "\n", "\n"]);
            if (label === "}" && body[t.end] !== undefined && /`[^`]*\$\{[^`]*$/.test(body.slice(0, t.start))) template = 1;
            end = t.end;
        }
    } catch { out = body; }
    return `const log = [], xs = [1, 2], o = { n: 3, in: 8, throw: 5 }; let a = 1, b = 2, n = 0; const f = (x) => x;\n`.replace(/, (xs|o) =/g, "; const $1 =").replace(/, (b|n) =/g, "; let $1 =")
        + `${out}\nreturn JSON.stringify([log, xs, o, a, b, n]);`;
}
