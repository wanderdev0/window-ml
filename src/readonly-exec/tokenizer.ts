// tokenizer.ts — the read-only exec dialect's tokenizer: source text to tokens, regex literals and template literals included.

import { NotInDialect } from "./limits";

// `ln` is the 1-based source line the token starts on. It exists for ONE purpose: when a script throws a
// runtime error, the model is told WHERE. That used to come free, because a throwing survey escalated to the
// approved path and `execErrorLine` read it off a real stack — but a runtime error is now answered here
// instead of escalating, and an interpreter's stack is the INTERPRETER's, not the script's. `at` is the token's
// offset in the source, for the same purpose: on a long line, the piece of it that failed.
export interface Tok { t: "num" | "str" | "name" | "punct" | "eof" | "template" | "regex"; v: string; ln: number; quasis?: string[]; exprs?: string[]; flags?: string; at: number; }

// After these tokens a `/` begins a REGEX (an expression is expected); after a value-producing token
// (a number/string/template, an identifier, or a closing `)`/`]`/`}`) a `/` is DIVISION. The keyword
// identifiers below are the value-EXCEPTIONS: a regex may follow them (`return /re/`, `typeof /re/`).
// A regex is pure (no side effect, no realm walk-back), so this only decides division-vs-regex, never safety.
const REGEX_PRECEDING_KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "void", "delete", "case", "do", "else", "yield", "await"]);

function regexAllowed(prev: Tok | undefined): boolean {
    if (!prev) return true;                                                  // start of input
    if (prev.t === "num" || prev.t === "str" || prev.t === "template" || prev.t === "regex") return false;
    if (prev.t === "name") return REGEX_PRECEDING_KEYWORDS.has(prev.v);
    if (prev.t === "punct") return !(prev.v === ")" || prev.v === "]" || prev.v === "}");
    return true;
}

// --- template literals (`a${x}b`) ---------------------------------------------------------------
// Pure string concatenation with interpolated expressions — no new capability (each ${expr} runs
// through the same eval/mediation). The tokenizer extracts the literal QUASIS + the raw SOURCE of each
// interpolation; the parser re-tokenizes+parses each source, so nesting/objects/quotes just work.
// `skipTemplateSpan`/`findExprEnd` are mutually recursive so nested templates + braces are matched right.
function skipTemplateSpan(src: string, start: number): number {   // start = opening backtick → index AFTER the close
    let j = start + 1;
    while (j < src.length) {
        const c = src[j];
        if (c === "\\") { j += 2; continue; }
        if (c === "`") return j + 1;
        if (c === "$" && src[j + 1] === "{") { j = findExprEnd(src, j + 2) + 1; continue; }
        j++;
    }
    throw new NotInDialect("unterminated template literal");
}

function findExprEnd(src: string, start: number): number {   // start = just after `${` → index of the matching `}`
    let depth = 1, j = start, quote = "";
    while (j < src.length) {
        const c = src[j];
        if (quote) { if (c === "\\") { j += 2; continue; } if (c === quote) quote = ""; j++; continue; }
        if (c === '"' || c === "'") { quote = c; j++; continue; }
        if (c === "`") { j = skipTemplateSpan(src, j); continue; }
        if (c === "/" && (src[j + 1] === "/" || src[j + 1] === "*")) throw new NotInDialect("a comment inside a template expression");
        if (c === "{") { depth++; j++; continue; }
        if (c === "}") { if (--depth === 0) return j; j++; continue; }
        j++;
    }
    throw new NotInDialect("unterminated template expression");
}

function scanTemplate(src: string, start: number): { quasis: string[]; exprs: string[]; end: number } {
    let i = start + 1;
    const quasis: string[] = [], exprs: string[] = [];
    let cur = "";
    while (i < src.length) {
        const c = src[i];
        if (c === "\\") { const e = readEscape(src, i); cur += e.text; i = e.end; continue; }
        if (c === "\r") { cur += "\n"; i += src[i + 1] === "\n" ? 2 : 1; continue; }   // JavaScript reads CR and CRLF in a template as LF
        if (c === "`") { quasis.push(cur); return { quasis, exprs, end: i + 1 }; }
        if (c === "$" && src[i + 1] === "{") { quasis.push(cur); cur = ""; const end = findExprEnd(src, i + 2); exprs.push(src.slice(i + 2, end)); i = end + 1; continue; }
        cur += c; i++;
    }
    throw new NotInDialect("unterminated template literal");
}

/** A character that ends a line in JavaScript, and so a line comment; a regex literal holds none. */
const LINE_END = /[\n\r\u2028\u2029]/;

const SIMPLE_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };

/** Read the escape whose backslash stands at `at`, in a string or a template: the text it stands for, as JavaScript reads
 *  it, and the index after it. A form JavaScript refuses in either place, or reads only in a sloppy string (a legacy octal
 *  such as `\1`, `\8`), throws NotInDialect. */
function readEscape(src: string, at: number): { text: string; end: number } {
    const e = src[at + 1];
    if (e === undefined) throw new NotInDialect("unterminated escape");
    if (Object.hasOwn(SIMPLE_ESCAPES, e)) return { text: SIMPLE_ESCAPES[e], end: at + 2 };
    // A line continuation adds nothing.
    if (e === "\r" && src[at + 2] === "\n") return { text: "", end: at + 3 };
    if (e === "\n" || e === "\r" || e === "\u2028" || e === "\u2029") return { text: "", end: at + 2 };
    if (e === "x" || e === "u") {
        const m = (e === "x" ? /x([0-9a-fA-F]{2})/y : /u(?:([0-9a-fA-F]{4})|\{([0-9a-fA-F]+)\})/y);
        m.lastIndex = at + 1;
        const hit = m.exec(src), code = hit ? parseInt(hit[1] ?? hit[2], 16) : NaN;
        if (!hit || code > 0x10ffff) throw new NotInDialect(`unreadable escape '\\${e}'`);
        return { text: String.fromCodePoint(code), end: m.lastIndex };
    }
    if (e >= "0" && e <= "9") {
        if (e !== "0" || /[0-9]/.test(src[at + 2] ?? "")) throw new NotInDialect(`unreadable escape '\\${e}'`);
        return { text: "\0", end: at + 2 };
    }
    // Any other character stands for itself, a character outside the BMP by its first half: the scan copies the second.
    return { text: e, end: at + 2 };
}

// Multi-char punctuators, longest first so greedy matching is correct.
const PUNCT = [
    "===", "!==", "...", "?.", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "**",
    // Compound assignment and the counter operators. They must come BEFORE the single characters or greedy
    // matching takes the `+` out of `+=`; `a + +b` is unaffected, since the space stops `++` matching.
    "+=", "-=", "*=", "/=", "%=", "++", "--",
    ".", ",", "(", ")", "[", "]", "{", "}", "?", ":", "!", "<", ">",
    "+", "-", "*", "/", "%", "=", ";",
];

/** The compound assignments, mapped to the binary operator each one applies. No `||=`/`&&=`/`??=`: those
 *  short-circuit, so whether the write happens at all depends on the value, and a form whose effect you have to
 *  evaluate the operand to predict is the wrong one to be adding to a dialect that exists to be predictable. */
export const COMPOUND: Record<string, string> = { "+=": "+", "-=": "-", "*=": "*", "/=": "/", "%=": "%" };

/** Split a survey's source into tokens, each stamped with its 1-based line; throws NotInDialect on what it cannot lex. */
export function tokenize(src: string): Tok[] {
    const toks: Tok[] = [];
    let i = 0;
    // The line a token starts on. A single cursor walked forward, never rescanned: every push below happens
    // while `i` is still at the token's first character, and pushes run in increasing `i`.
    let lineAt = 0, lineNo = 1;
    const ln = (): number => { while (lineAt < i) { if (src[lineAt] === "\n") lineNo++; lineAt++; } return lineNo; };
    const isIdStart = (c: string) => /[A-Za-z_$]/.test(c);
    const isId = (c: string) => /[A-Za-z0-9_$]/.test(c);
    while (i < src.length) {
        const c = src[i];
        if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue; }
        // Line & block comments — the model sometimes annotates its surveys.
        if (c === "/" && src[i + 1] === "/") { while (i < src.length && !LINE_END.test(src[i])) i++; continue; }
        if (c === "/" && src[i + 1] === "*") {
            const end = src.indexOf("*/", i + 2);
            if (end < 0) throw new NotInDialect("unterminated comment");
            i = end + 2;
            continue;
        }
        // A REGEX LITERAL — only where an expression is expected (else `/` is division, handled by PUNCT
        // below). Scan the body honouring `\`-escapes and `[...]` char classes (where `/` is literal), then
        // the flags. The pattern is compiled to a real RegExp at eval time; a regex is a pure value, so this
        // grants no new capability — it just lets the common `.replace(/…/g, …)` / `.match(/…/)` survey run.
        if (c === "/" && regexAllowed(toks[toks.length - 1])) {
            let j = i + 1, inClass = false, body = "";
            while (j < src.length) {
                const ch = src[j];
                if (LINE_END.test(ch) || (ch === "\\" && LINE_END.test(src[j + 1] ?? ""))) throw new NotInDialect("unterminated regex");
                if (ch === "\\") { body += ch + (src[j + 1] ?? ""); j += 2; continue; }
                if (ch === "[") { inClass = true; body += ch; j++; continue; }
                if (ch === "]") { inClass = false; body += ch; j++; continue; }
                if (ch === "/" && !inClass) break;
                body += ch; j++;
            }
            if (j >= src.length || src[j] !== "/") throw new NotInDialect("unterminated regex");
            j++;   // past the closing `/`
            let flags = "";
            while (j < src.length && /[a-z]/i.test(src[j])) { flags += src[j]; j++; }
            toks.push({ t: "regex", v: body, flags, ln: ln(), at: i }); i = j; continue;
        }
        if (c === "`") { const { quasis, exprs, end } = scanTemplate(src, i); toks.push({ t: "template", v: "", quasis, exprs, ln: ln(), at: i }); i = end; continue; }
        if (c >= "0" && c <= "9") {
            let j = i + 1;
            while (j < src.length && /[0-9.]/.test(src[j])) j++;
            // Only the plain decimal form (and `00`, which is 0) is read; any other is refused, never read up to where it stops being one.
            if (!/^(0+|(0|[1-9][0-9]*)\.[0-9]*|[1-9][0-9]*)$/.test(src.slice(i, j)) || isId(src[j] ?? "")) throw new NotInDialect("a number must be written as plain decimal digits");
            toks.push({ t: "num", v: src.slice(i, j), ln: ln(), at: i }); i = j; continue;
        }
        if (c === '"' || c === "'") {
            let j = i + 1, out = "";
            while (j < src.length && src[j] !== c) {
                if (src[j] === "\\") { const e = readEscape(src, j); out += e.text; j = e.end; }
                else if (src[j] === "\n" || src[j] === "\r") throw new NotInDialect("unterminated string");
                else { out += src[j]; j++; }
            }
            if (j >= src.length) throw new NotInDialect("unterminated string");
            toks.push({ t: "str", v: out, ln: ln(), at: i }); i = j + 1; continue;
        }
        if (isIdStart(c)) {
            let j = i + 1;
            while (j < src.length && isId(src[j])) j++;
            toks.push({ t: "name", v: src.slice(i, j), ln: ln(), at: i }); i = j; continue;
        }
        const p = PUNCT.find(x => src.startsWith(x, i));
        if (!p) throw new NotInDialect(`unexpected character '${c}'`);
        toks.push({ t: "punct", v: p, ln: ln(), at: i }); i += p.length; continue;
    }
    toks.push({ t: "eof", v: "", ln: ln(), at: i });
    return toks;
}
