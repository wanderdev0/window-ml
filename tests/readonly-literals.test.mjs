// readonly-literals.test.mjs — a string, template or number literal in the read-only dialect is read as JavaScript reads
// it, or the script is refused (src/readonly-exec/tokenizer.ts). V8 is the judge of every form below.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const { evalReadonly, evalPolicy, NotInDialect, Denied } = await import("../src/readonly-exec.ts");
const read = async (code) => (await evalReadonly(code, null, {}, undefined, { realm: "worker" })).value;

/** V8's value of `code`, or `undefined` when V8 refuses the text. `strict` refuses the legacy octal forms. */
const v8 = (code, strict = true) => { try { return vm.runInNewContext(`${strict ? '"use strict"; ' : ""}(${code})`); } catch { return undefined; } };

/** The dialect gives V8's value for `code`, or refuses what strict V8 refuses. Returns whether it was read. */
async function agrees(code) {
    const want = v8(code);
    if (want === undefined) { await assert.rejects(read(`return ${code};`), NotInDialect, JSON.stringify(code)); return false; }
    assert.equal(await read(`return ${code};`), want, JSON.stringify(code));
    return true;
}

// --- escapes in strings and templates ---

const TAILS = ["", "0", "1", "8", "9", "a", "41", "4g", "0041", "004g", "00411", "{41}", "{1f600}", "{10ffff}", "{110000}", "{}", "{41", "{ 41}", "{0000000041}", "\n", "\r\n"];

test("a backslash before every one-unit character, in both quotes and a template, is read as V8 reads it or refused", async () => {
    let read1 = 0, refused = 0;
    const heads = [...Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)), "\u2028", "\u2029", "\ufeff", "é", "😀"];
    for (const q of ['"', "'", "`"]) for (const h of heads) {
        if (h === q) continue;   // it would close nothing: the row below has it
        (await agrees(`${q}a\\${h}b${q}`)) ? read1++ : refused++;
    }
    assert.ok(read1 > 600 && refused > 20, `${read1} read, ${refused} refused`);
});

test("x, u and digit escapes with every tail are read as V8 reads them or refused", async () => {
    for (const q of ['"', "'", "`"]) for (const h of ["x", "u", "0", "1", "7", "8", "9", "\r", "\n"]) for (const t of TAILS) {
        if (q !== "`" && /^[\r\n]/.test(t)) continue;   // a raw line break in quotes: its own row
        await agrees(`${q}\\${h}${t}${q}`);
    }
});

test("an escaped quote, a run of escapes and a surrogate pair written as two escapes", async () => {
    for (const code of [String.raw`"\"\\\""`, String.raw`'\''`, "`\\`\\${1}`", String.raw`"\ud83d\ude00"`, String.raw`"\u{1F600}".length`, String.raw`"\x5cn"`]) assert.ok(await agrees(code), code);
});

test("a raw line break in quotes is refused, a raw U+2028 is read, and a template reads CR and CRLF as LF", async () => {
    for (const nl of ["\n", "\r", "\r\n"]) for (const q of ['"', "'"]) assert.equal(await agrees(`${q}a${nl}b${q}`), false);
    assert.ok(await agrees('"a\u2028b"'));
    assert.equal(await read("return `a\r\nb\rc\nd${1}\r\n`;"), "a\nb\nc\nd1\n");
});

test("an escape inside a template's expression, an object key and a property read", async () => {
    assert.equal(await read(String.raw`return ${"`${\"\\u0041\"}`"};`), "A");
    assert.equal(await read(String.raw`const o = { "\u0061": 1 }; return o["a"] + o["\x61"];`), 2);
});

test("a property name written with escapes meets the same refusal as the plain name", async () => {
    for (const name of ["constructor", "__proto__"]) {
        const escaped = [...name].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
        for (const key of [name, escaped]) await assert.rejects(read(`const o = {}; return o["${key}"];`), Denied, key);
    }
    await assert.rejects(read(String.raw`return { "\u005f_proto__": [] };`), NotInDialect);
});

// --- comments and regex literals ---

test("a comment inside a template's expression, a comment with no end and a line end in a regex are refused, each with its text", async () => {
    const LINE_ENDS = ["\n", "\r", "\u2028", "\u2029"];
    const rows = [
        ...['${1/*}*/}', '${1 /* x */}', '${1//}\n}', '${`${1/**/}`}'].map((e) => [`return \`a${e}b\`;`, "a comment inside a template expression"]),
        ...["return 1; /*", "return 1 /* x *", "return 1; /*/"].map((code) => [code, "unterminated comment"]),
        ...LINE_ENDS.flatMap((nl) => [`/a${nl}b/`, `/a\\${nl}b/`, `/[a${nl}]/`]).map((re) => [`return ${re}.source;`, "unterminated regex"]),
    ];
    for (const [code, text] of rows) {
        await assert.rejects(read(code), (e) => e instanceof NotInDialect && e.message.includes(text), JSON.stringify(code));
        assert.match(evalPolicy(`(c) => { ${code} }`, {}, "allow").broken, new RegExp(text), JSON.stringify(code));
    }
});

test("a line comment ends where JavaScript ends the line, and a division in a template's expression is read", async () => {
    for (const nl of ["\n", "\r", "\r\n"]) assert.equal(await read(`let a = 1; // x${nl} a = 2; return a;`), 2, JSON.stringify(nl));
    // The character itself is refused outside a string, so the script asks.
    for (const nl of ["\u2028", "\u2029"]) await assert.rejects(read(`let a = 1; // x${nl} a = 2; return a;`), NotInDialect);
    assert.ok(await agrees("`a${8 / 2 / 2}b${'//'}c${'/*'}`"));
});

// --- numbers ---

test("a number is read as V8 reads it or refused, never read short", async () => {
    const forms = ["0", "7", "10", "1.5", "0.5", "1.", "0.", "1e3", "1E3", "1e+3", "1.5e-3", "0x10", "0XfF", "0b11", "0o17", "1_000", "1n", "010", "08", "00", "1.2.3", "1..2", "00.5", "3a", "3$", "3_", "1.5a", "9007199254740993"];
    let ok = 0;
    for (const f of forms) {
        const want = v8(f, false);
        const got = await read(`return ${f};`).catch((e) => { assert.ok(e instanceof NotInDialect, `${f}: ${e}`); return undefined; });
        if (got !== undefined) { ok++; assert.equal(got, want, f); }
    }
    assert.equal(ok, 9, "the plain decimal forms are read");
});

// --- policies ---

test("a policy holding an escape gives JavaScript's answer, and one it cannot read is broken", () => {
    const at = (source, s, effect) => evalPolicy(source, { s, n: 5 }, effect);
    const differs = String.raw`(c) => c.s !== "\u002e\u002e"`;
    assert.equal(at(differs, "..").decision, undefined);
    assert.equal(at(differs, "a").decision, "allow");
    assert.equal(at(String.raw`(c) => c.s === "\x2e\u{2e}"`, "..", "deny").decision, "deny");
    for (const src of [String.raw`(c) => c.s !== "\1"`, String.raw`(c) => c.s !== "\u00"`, String.raw`(c) => c.s !== "\xg0"`, '(c) => c.s !== "a\nb"', "(c) => c.n >= 1e6", "(c) => c.n >= 0x100"]) {
        const r = at(src, "..");
        assert.equal(r.decision, undefined, src);
        assert.match(r.broken, /^not allowed in a policy: /, src);
    }
});
