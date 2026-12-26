// view-parse.ts — the view language's parser: template text to a positioned syntax tree, compiling and evaluating nothing.
//
// It reads a SUPERSET of the view language (most of what TSX allows inside braces) so the level-1 check
// (view-compile.ts) can name a refused construct and go on to the next one: one compile reports every refusal. What
// it cannot read at all (a `function` body, a `class`, a malformed tag) stops it with one ViewParseStop at that place.
// Recursive descent over characters, since JSX text and JS share one source; no `eval`, no `Function`, no acorn
// (docs/spec/PROVENANCE_TEMPLATES.md, "The admitted node kinds": the parser never compiles or evaluates a string).

import { VIEW_MAX_DEPTH } from "./view-node";
import { readsAsTypeList } from "./view-type";

/** A node of the parsed template, before the level-1 check: JS expressions, patterns and JSX, each with its position. */
export type PNode = { type: string; line: number; col: number; endLine: number; endCol: number; [k: string]: any };

/** Parsing stopped: the text is not something the parser reads. Carries the place and the model-facing reason. */
export class ViewParseStop extends Error {
    constructor(readonly line: number, readonly col: number, readonly text: string) { super(text); }
}

const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$‌‍]/u;
/** TypeScript's single-line whitespace (`isWhiteSpaceSingleLine`), which JSX text trimming treats as space. */
const WS_LINE = /[ \t\v\f \u0085  -​  　﻿]/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;

/** The named character references JSX text and attribute strings may use, by name; any other `&name;` is refused. */
export const VIEW_ENTITIES: Readonly<Record<string, number>> = Object.freeze({
    amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, nbsp: 160, copy: 169, reg: 174, trade: 8482, hellip: 8230, mdash: 8212,
    ndash: 8211, lsquo: 8216, rsquo: 8217, ldquo: 8220, rdquo: 8221, laquo: 171, raquo: 187, middot: 183, bull: 8226,
    deg: 176, plusmn: 177, times: 215, divide: 247, euro: 8364, pound: 163, yen: 165, cent: 162, sect: 167, para: 182,
    frac12: 189, frac14: 188, frac34: 190, sup2: 178, sup3: 179, micro: 181, larr: 8592, rarr: 8594, uarr: 8593,
    darr: 8595, harr: 8596, le: 8804, ge: 8805, ne: 8800, asymp: 8776, infin: 8734, minus: 8722, prime: 8242,
    Prime: 8243, thinsp: 8201, ensp: 8194, emsp: 8195, iexcl: 161, iquest: 191,
});

/** Binary operators by binding power, as JS orders them (`??` beside `||`; the parser does not police mixing). */
const BINARY: Record<string, number> = {
    "??": 1, "||": 2, "&&": 3, "|": 4, "^": 5, "&": 6, "==": 7, "!=": 7, "===": 7, "!==": 7,
    "<": 8, ">": 8, "<=": 8, ">=": 8, "in": 8, "instanceof": 8, "<<": 9, ">>": 9, ">>>": 9,
    "+": 10, "-": 10, "*": 11, "/": 11, "%": 11, "**": 12,
};
/** Every binary operator the parser reads, so a test can show the check refuses each one. */
export const VIEW_PARSED_BINARY_OPS: readonly string[] = Object.freeze(Object.keys(BINARY));
const BINARY_OPS = Object.keys(BINARY).filter(o => /\W/.test(o)).sort((a, b) => b.length - a.length);
const ASSIGN_OPS = ["**=", ">>>=", "<<=", ">>=", "&&=", "||=", "??=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "="];
/** Every assignment operator the parser reads. */
export const VIEW_PARSED_ASSIGN_OPS: readonly string[] = Object.freeze([...ASSIGN_OPS]);
/** The words that open a statement or a declaration, refused before anything else is read. */
export const VIEW_STATEMENT_WORDS: ReadonlySet<string> = new Set(["import", "export", "const", "let", "var", "function", "class", "if", "for", "while", "do",
    "return", "switch", "try", "throw", "type", "interface", "enum", "declare", "namespace"]);

/** Decode the character references of JSX text or an attribute string, as TSX does. A named one outside
 *  `VIEW_ENTITIES` (`&constructor;` included: the list's own keys only) and a numeric one naming a lone surrogate
 *  (U+D800 to U+DFFF) or past U+10FFFF are refused, the second because a view draws well-formed text. A name is `\w+`, as TypeScript
 *  reads one (`&a_b;` is a reference, so it is refused). */
export function decodeEntities(raw: string, at: (offset: number, why: string) => never): string {
    return raw.replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|\w+);/g, (_m, body: string, off: number) => {
        if (body[0] === "#") {
            // TSX decodes `&#x41;` but leaves `&#X41;` as written; refused rather than drawn either way
            if (body[1] === "X") at(off, "an unknown character reference; write the character itself");
            const cp = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            if (cp >= 0xD800 && cp <= 0xDFFF) at(off, "a character reference to a lone surrogate is not in the view language; a view draws well-formed text");
            // tsc draws U+FFFD for one past U+10FFFF, or leaves a longer one as written: refused rather than either
            if (cp > 0x10FFFF) at(off, "a character reference past U+10FFFF is not in the view language; write the character itself");
            return String.fromCodePoint(cp);
        }
        if (!Object.hasOwn(VIEW_ENTITIES, body)) at(off, "an unknown character reference; write the character itself");
        return String.fromCodePoint(VIEW_ENTITIES[body]);
    });
}

/** JSX text's whitespace rule, as TypeScript applies it (`fixupWhitespaceAndDecodeEntities`): each line trimmed except
 *  the first's start and the last's end, blank lines dropped, lines joined by one space; entities decoded per line. */
export function cleanJsxText(raw: string, decode: (s: string, base: number) => string): string {
    let acc: string | undefined;
    let first = 0, last = -1;
    const add = (start: number, end: number) => {
        const part = decode(raw.slice(start, end), start);
        acc = acc === undefined ? part : acc + " " + part;
    };
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (LINE_BREAK.test(c)) {
            if (first !== -1 && last !== -1) add(first, last + 1);
            first = -1;
        } else if (!WS_LINE.test(c)) {
            last = i;
            if (first === -1) first = i;
        }
    }
    if (first !== -1) add(first, raw.length);
    return acc ?? "";
}

/** The parser: one instance per template. `parseTemplate` is the entry. */
class Parser {
    i = 0;
    depth = 0;
    private lineStarts: number[] = [0];
    constructor(readonly src: string) {
        for (let k = 0; k < src.length; k++) {
            const c = src[k];
            if (c === "\n" || c === "\u2028" || c === "\u2029" || (c === "\r" && src[k + 1] !== "\n")) this.lineStarts.push(k + 1);
        }
    }

    /** 1-based line and column of an offset. */
    pos(off: number): { line: number; col: number } {
        let lo = 0, hi = this.lineStarts.length - 1;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.lineStarts[mid] <= off) lo = mid; else hi = mid - 1; }
        return { line: lo + 1, col: off - this.lineStarts[lo] + 1 };
    }
    /** A node starting at `off` and ending where the parser stands now, less trailing whitespace: `endLine`/`endCol`
     *  name the position just past its last character, in the same units as `line`/`col`. */
    node(type: string, off: number, rest: Record<string, any> = {}): PNode {
        const e = this.pos(this.endAt(off));
        return { type, ...this.pos(off), endLine: e.line, endCol: e.col, ...rest };
    }
    /** The offset just past the last non-whitespace character read since `off` (never before `off`). */
    endAt(off: number): number {
        let e = Math.min(this.i, this.src.length);
        while (e > off && /\s/.test(this.src[e - 1])) e--;
        return e;
    }
    stop(off: number, text: string): never { const p = this.pos(off); throw new ViewParseStop(p.line, p.col, text); }

    peek(k = 0): string { return this.src[this.i + k] ?? ""; }
    at(s: string): boolean { return this.src.startsWith(s, this.i); }
    eof(): boolean { return this.i >= this.src.length; }

    /** Skip whitespace and JS comments. */
    ws(): void {
        for (;;) {
            const c = this.peek();
            if (c && (WS_LINE.test(c) || LINE_BREAK.test(c))) { this.i++; continue; }
            if (this.at("//")) { while (!this.eof() && !LINE_BREAK.test(this.peek())) this.i++; continue; }
            if (this.at("/*")) {
                const end = this.src.indexOf("*/", this.i + 2);
                if (end < 0) this.stop(this.i, "an unclosed comment");
                this.i = end + 2; continue;
            }
            return;
        }
    }
    /** Skip whitespace, then require `s`. */
    expect(s: string, what = `'${s}'`): void {
        this.ws();
        if (!this.at(s)) this.stop(this.i, this.eof() ? `the template ends where ${what} was expected` : `expected ${what}`);
        this.i += s.length;
    }
    /** Skip whitespace, then take `s` when it is next. */
    take(s: string): boolean { this.ws(); if (this.at(s)) { this.i += s.length; return true; } return false; }
    /** Is the next word exactly `w` (not a prefix of a longer name)? Does not move. */
    word(w: string): boolean {
        this.ws();
        return this.at(w) && !ID_PART.test(this.src[this.i + w.length] ?? "");
    }

    /** Guard nesting: deep enough to exhaust the stack is past the depth cap anyway. */
    enter(off: number): void { if (++this.depth > VIEW_MAX_DEPTH * 4) this.stop(off, `the template nests deeper than ${VIEW_MAX_DEPTH} levels`); }
    leave(): void { this.depth--; }

    // --- identifiers, literals ---

    /** An identifier, with whether it was spelled with a Unicode escape. */
    ident(): PNode {
        this.ws();
        const start = this.i;
        let name = "", escaped = false;
        for (;;) {
            const c = this.peek();
            if (c === "\\" && this.peek(1) === "u") {
                const m = /^\\u(\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/.exec(this.src.slice(this.i));
                if (!m) this.stop(this.i, "a malformed escape in a name");
                const hex = m[1][0] === "{" ? m[1].slice(1, -1) : m[1];
                name += String.fromCodePoint(parseInt(hex, 16)); escaped = true; this.i += m[0].length; continue;
            }
            const cp = this.src.codePointAt(this.i);
            const ch = cp === undefined ? "" : String.fromCodePoint(cp);
            if (ch && (name ? ID_PART : ID_START).test(ch)) { name += ch; this.i += ch.length; continue; }
            break;
        }
        if (!name) this.stop(start, "expected a name");
        return this.node("Ident", start, { name, escaped });
    }
    isIdentStart(): boolean { const c = this.peek(); return c === "\\" || (!!c && ID_START.test(String.fromCodePoint(this.src.codePointAt(this.i)!))); }

    /** A quoted JS string, its escapes decoded. */
    string(): PNode {
        const start = this.i, q = this.peek();
        this.i++;
        let value = "";
        for (;;) {
            const c = this.peek();
            if (!c || LINE_BREAK.test(c) && c !== "\u2028" && c !== "\u2029") this.stop(start, "an unclosed string");
            this.i++;
            if (c === q) break;
            if (c !== "\\") { value += c; continue; }
            const e = this.peek(); this.i++;
            const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };
            if (Object.hasOwn(simple, e) && !(e === "0" && /\d/.test(this.peek()))) value += simple[e];
            else if (e === "x") { const h = this.src.slice(this.i, this.i + 2); if (!/^[0-9a-fA-F]{2}$/.test(h)) this.stop(this.i, "a malformed escape"); value += String.fromCharCode(parseInt(h, 16)); this.i += 2; }
            else if (e === "u") {
                const m = /^(\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})/.exec(this.src.slice(this.i));
                if (!m) this.stop(this.i, "a malformed escape");
                const cp = parseInt(m[1][0] === "{" ? m[1].slice(1, -1) : m[1], 16);
                if (cp > 0x10FFFF) this.stop(this.i, "a malformed escape");
                value += String.fromCodePoint(cp); this.i += m[1].length;
            }
            else if (e === "\r") { if (this.peek() === "\n") this.i++; }
            else if (e === "\n" || e === "\u2028" || e === "\u2029") { /* a line continuation */ }
            else if (/[1-9]/.test(e)) this.stop(this.i - 2, "an octal escape");
            else value += e;
        }
        return this.node("Str", start, { value });
    }

    /** A numeric literal, kept as its source text too (an index must be a plain non-negative integer). */
    number(): PNode {
        const start = this.i;
        const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?/.exec(this.src.slice(this.i));
        if (!m) this.stop(start, "a malformed number");
        this.i += m[0].length;
        if (this.isIdentStart()) this.stop(this.i, "a malformed number");
        return this.node("Num", start, { raw: m[0] });
    }

    /** A template literal: its quasis and `${…}` expressions. */
    template(): PNode {
        const start = this.i;
        this.i++;
        const exprs: PNode[] = [];
        for (;;) {
            if (this.eof()) this.stop(start, "an unclosed template literal");
            const c = this.peek();
            if (c === "`") { this.i++; break; }
            if (c === "\\") { this.i += 2; continue; }
            if (this.at("${")) { this.i += 2; exprs.push(this.expression()); this.expect("}"); continue; }
            this.i++;
        }
        return this.node("Tpl", start, { exprs });
    }

    /** A regular-expression literal (refused by the check; read only to know where it ends). */
    regex(): PNode {
        const start = this.i;
        this.i++;
        let cls = false;
        for (;;) {
            const c = this.peek();
            if (!c || LINE_BREAK.test(c)) this.stop(start, "an unclosed regular expression");
            this.i++;
            if (c === "\\") { this.i++; continue; }
            if (c === "[") cls = true; else if (c === "]") cls = false;
            else if (c === "/" && !cls) break;
        }
        while (ID_PART.test(this.peek())) this.i++;
        return this.node("Regex", start);
    }

    // --- types (TypeScript), skipped and recorded ---

    /** A type annotation as a `Type` node holding its text, which the check holds to `typeRefusal`'s closed form. */
    typeNode(stops: string, arrow = false, stopAtEq = false): PNode {
        this.ws();
        const from = this.i;
        this.skipType(stops, arrow, stopAtEq);
        const text = this.src.slice(from, this.i).trimEnd();
        // an absent type is a syntax error, as tsc reads it ("Type expected"): there is no type to name a refusal by
        if (!text) this.stop(from, this.eof() ? "the template ends where a type was expected" : "expected a type");
        return this.node("Type", from, { text });
    }

    /** Skip a type annotation up to one of `stops` at depth 0 (or `=>` when `arrow`, or a default's `=` when
     *  `stopAtEq`), balancing brackets. */
    skipType(stops: string, arrow = false, stopAtEq = false): void {
        let depth = 0;
        for (;;) {
            this.ws();
            if (this.eof()) return;
            const c = this.peek();
            if (depth === 0 && arrow && this.at("=>")) return;
            if (depth === 0 && stops.includes(c)) return;
            // a parameter's type ends at its default: `({ data }: P = x)` (a function type's `=>` does not end it)
            if (depth === 0 && stopAtEq && c === "=" && this.peek(1) !== ">") return;
            // `x as A as B`: a second `as` or a `satisfies` ends the type, as TypeScript reads it
            if (depth === 0 && !arrow && (this.word("as") || this.word("satisfies")) && /\s/.test(this.src[this.i - 1] ?? "")) return;
            if (c === "=" && this.peek(1) === ">") { this.i += 2; continue; }
            if ("([{<".includes(c)) depth++;
            else if (")]}>".includes(c)) { if (depth === 0) return; depth--; }
            else if (c === "\"" || c === "'") { this.string(); continue; }
            else if (c === "`") { this.template(); continue; }
            this.i++;
        }
    }

    // --- expressions ---

    /** A full expression, the comma operator included. */
    expression(): PNode {
        const start = (this.ws(), this.i);
        const first = this.assign();
        if (!this.take(",")) return first;
        const items = [first];
        do items.push(this.assign()); while (this.take(","));
        return this.node("Seq", start, { items });
    }

    /** An assignment-level expression: an arrow, a conditional, an assignment. */
    assign(): PNode {
        this.ws();
        const start = this.i;
        this.enter(start);
        try {
            const arrow = this.tryArrow();
            if (arrow) return arrow;
            const test = this.binary(0);
            this.ws();
            if (this.at("?") && !this.at("?.") && !this.at("??")) {
                this.i++;
                const yes = this.assign();
                this.expect(":");
                const no = this.assign();
                return this.node("Cond", start, { test, yes, no });
            }
            const op = ASSIGN_OPS.find(o => this.at(o) && !(o === "=" && (this.at("==") || this.at("=>"))));
            if (op) { this.i += op.length; return this.node("Assign", start, { op, target: test, value: this.assign() }); }
            return test;
        } finally { this.leave(); }
    }

    /** An arrow function at the cursor, or null (the cursor is left where it was). */
    tryArrow(): PNode | null {
        const start = this.i;
        let isAsync = false;
        if (this.word("async")) {
            const save = this.i; this.i += 5; this.ws();
            if (this.peek() === "(" || this.isIdentStart()) isAsync = true; else this.i = save;
        }
        if (this.isIdentStart()) {
            const save = this.i;
            const id = this.ident();
            if (this.take("=>")) return this.arrowBody(start, [id], isAsync, null, false);
            this.i = isAsync ? start : save;
            return null;
        }
        if (this.peek() !== "(") { this.i = start; return null; }
        const close = this.matchParen(this.i);
        if (close < 0) { this.i = start; return null; }
        const save = this.i;
        this.i = close + 1;
        this.ws();
        let rtype: PNode | null = null;
        if (this.peek() === ":") { this.i++; rtype = this.typeNode("", true); this.ws(); }
        if (!this.at("=>")) { this.i = isAsync ? start : save; return null; }
        const afterArrow = this.i + 2;
        this.i = save + 1;
        const params: PNode[] = [];
        let optParam = false;
        while (!this.take(")")) {
            const p = this.pattern();
            if (this.take("?")) optParam = true;
            if (this.take(":")) p.ptype = this.typeNode(",)", false, true);
            if (this.take("=")) p.dflt = this.assign();
            params.push(p);
            if (!this.take(",")) { this.expect(")"); break; }
        }
        this.i = afterArrow;
        return this.arrowBody(start, params, isAsync, rtype, optParam);
    }

    /** The offset of the `)` matching the `(` at `open`, skipping strings, templates and comments; -1 if none. */
    matchParen(open: number): number {
        let depth = 0;
        for (let k = open; k < this.src.length; k++) {
            const c = this.src[k];
            if (c === "\"" || c === "'" || c === "`") {
                for (k++; k < this.src.length && this.src[k] !== c; k++) if (this.src[k] === "\\") k++;
                continue;
            }
            if (c === "/" && this.src[k + 1] === "*") { const e = this.src.indexOf("*/", k + 2); if (e < 0) return -1; k = e + 1; continue; }
            if (c === "/" && this.src[k + 1] === "/") { while (k < this.src.length && !LINE_BREAK.test(this.src[k])) k++; continue; }
            if (c === "(") depth++;
            else if (c === ")" && --depth === 0) return k;
        }
        return -1;
    }

    arrowBody(start: number, params: PNode[], isAsync: boolean, rtype: PNode | null, optParam: boolean): PNode {
        this.ws();
        if (this.peek() === "{") {
            const close = this.matchBrace(this.i);
            const bodyAt = this.i;
            this.i = close < 0 ? this.src.length : close + 1;
            return this.node("Arrow", start, { params, isAsync, rtype, optParam, block: true, body: this.node("Block", bodyAt) });
        }
        return this.node("Arrow", start, { params, isAsync, rtype, optParam, block: false, body: this.assign() });
    }

    /** The offset of the `}` matching the `{` at `open`; -1 if none. A block body is not parsed, only skipped. */
    matchBrace(open: number): number {
        let depth = 0;
        for (let k = open; k < this.src.length; k++) {
            const c = this.src[k];
            if (c === "\"" || c === "'" || c === "`") { for (k++; k < this.src.length && this.src[k] !== c; k++) if (this.src[k] === "\\") k++; continue; }
            if (c === "{") depth++;
            else if (c === "}" && --depth === 0) return k;
        }
        return -1;
    }

    /** A binding pattern: a name, an object pattern, an array pattern, or a rest element. */
    pattern(): PNode {
        this.ws();
        const start = this.i;
        if (this.take("...")) return this.node("Rest", start, { arg: this.pattern() });
        if (this.peek() === "{") {
            this.i++;
            const props: PNode[] = [];
            while (!this.take("}")) {
                this.ws();
                const ps = this.i;
                if (this.take("...")) { props.push(this.node("Rest", ps, { arg: this.pattern() })); }
                else {
                    let key: PNode, computed = false;
                    if (this.take("[")) { key = this.assign(); this.expect("]"); computed = true; }
                    else if (this.peek() === "\"" || this.peek() === "'") key = this.string();
                    else if (/\d/.test(this.peek())) key = this.number();
                    else key = this.ident();
                    let value: PNode | null = null;
                    if (this.take(":")) value = this.pattern();
                    const prop = this.node("PatProp", ps, { key, computed, value, shorthand: value === null });
                    if (this.take("=")) prop.dflt = this.assign();
                    props.push(prop);
                }
                if (!this.take(",")) { this.expect("}"); break; }
            }
            return this.node("ObjPat", start, { props });
        }
        if (this.peek() === "[") {
            this.i++;
            const items: PNode[] = [];
            while (!this.take("]")) { items.push(this.pattern()); if (!this.take(",")) { this.expect("]"); break; } }
            return this.node("ArrPat", start, { items });
        }
        return this.ident();
    }

    /** Binary operators by precedence climbing; `as`/`satisfies` are read here too. */
    binary(minBp: number): PNode {
        this.ws();
        const start = this.i;
        let left = this.unary();
        for (;;) {
            this.ws();
            if (this.word("as") || this.word("satisfies")) {
                const kw = this.word("as") ? "as" : "satisfies";
                this.i += kw.length;
                const ty = this.typeNode(",;)]}:?", false);
                left = this.node("TSAs", start, { expr: left, kw, ty });
                continue;
            }
            // Longest operator first, so `===` wins over `==` and `<=` over `<`; one that is the head of a compound
            // assignment (`+=`, `>>=`, `&&=`) is the assignment's, read by `assign`.
            let op = BINARY_OPS.find(o => this.at(o));
            if (op && ASSIGN_OPS.includes(this.src.slice(this.i, this.i + op.length + 1))) op = undefined;
            if (!op) op = this.word("instanceof") ? "instanceof" : this.word("in") ? "in" : undefined;
            if (!op || BINARY[op] <= minBp) return left;
            this.i += op.length;
            const right = this.binary(op === "**" ? BINARY[op] - 1 : BINARY[op]);
            left = this.node("Binary", start, { op, left, right });
        }
    }

    unary(): PNode {
        this.ws();
        const start = this.i;
        for (const w of ["typeof", "void", "delete", "await"]) {
            if (this.word(w)) { this.i += w.length; return this.node("Unary", start, { op: w, arg: this.unary() }); }
        }
        if (this.at("++") || this.at("--")) { this.i += 2; return this.node("Update", start, { arg: this.unary() }); }
        const c = this.peek();
        if (c === "!" || c === "-" || c === "+" || c === "~") { this.i++; return this.node("Unary", start, { op: c, arg: this.unary() }); }
        const e = this.postfix(this.primary());
        this.ws();
        if (this.at("++") || this.at("--")) { this.i += 2; return this.node("Update", start, { arg: e }); }
        return e;
    }

    /** Member access, calls and TypeScript's non-null `!` after a primary. */
    postfix(e: PNode): PNode {
        for (;;) {
            this.ws();
            const at = this.i;
            if (this.at("?.")) {
                this.i += 2; this.ws();
                if (this.peek() === "[") { this.i++; const p = this.expression(); this.expect("]"); e = this.node("Member", at, { object: e, prop: p, computed: true, optional: true }); }
                else if (this.peek() === "(") { e = this.node("Call", at, { callee: e, args: this.args(), optional: true }); }
                else e = this.node("Member", at, { object: e, prop: this.ident(), computed: false, optional: true });
                continue;
            }
            if (this.peek() === ".") {
                if (this.at("...")) return e;
                this.i++;
                if (this.peek() === "#") this.stop(this.i, "a private name");
                e = this.node("Member", at, { object: e, prop: this.ident(), computed: false, optional: false });
                continue;
            }
            if (this.peek() === "[") { this.i++; const p = this.expression(); this.expect("]"); e = this.node("Member", at, { object: e, prop: p, computed: true, optional: false }); continue; }
            if (this.peek() === "(") { e = this.node("Call", at, { callee: e, args: this.args(), optional: false }); continue; }
            if (this.peek() === "<") {
                const typeArgs = this.typeArgsBeforeCall();
                if (typeArgs) { e = this.node("Call", at, { callee: e, args: this.args(), optional: false, typeArgs }); continue; }
            }
            if (this.peek() === "`") { e = this.node("TaggedTpl", at, { tag: e, quasi: this.template() }); continue; }
            if (this.peek() === "!" && this.peek(1) !== "=") { this.i++; e = this.node("TSNonNull", at, { expr: e }); continue; }
            return e;
        }
    }

    /**
     * A type-argument list directly before a call's `(` (`f<T>(x)`, `.map<Item>(...)`), as tsc reads `a < b > (c)`: a
     * Type node from the `<`, the cursor left at the `(`; or null with the cursor where it was, when the `<` is a
     * comparison: the run up to its `>` does not read as a type list (`readsAsTypeList`, every type form, admitted or
     * not), or no `(` follows the `>`.
     */
    typeArgsBeforeCall(): PNode | null {
        const save = this.i;
        this.i++;
        this.skipType(">");
        const inner = this.src.slice(save + 1, this.i);
        if (this.peek() === ">" && readsAsTypeList(inner)) {
            this.i++;
            const node = this.node("Type", save, { text: this.src.slice(save, this.i) });
            this.ws();
            if (this.peek() === "(") return node;
        }
        this.i = save;
        return null;
    }

    /** A call's argument list, spread arguments included. */
    args(): PNode[] {
        this.expect("(");
        const out: PNode[] = [];
        while (!this.take(")")) {
            this.ws();
            const s = this.i;
            out.push(this.take("...") ? this.node("Spread", s, { arg: this.assign() }) : this.assign());
            if (!this.take(",")) { this.expect(")"); break; }
        }
        return out;
    }

    primary(): PNode {
        this.ws();
        const start = this.i;
        const c = this.peek();
        if (!c) this.stop(start, "the template ends where an expression was expected");
        if (c === "\"" || c === "'") return this.string();
        if (c === "`") return this.template();
        if (/\d/.test(c) || (c === "." && /\d/.test(this.peek(1)))) return this.number();
        if (c === "/") return this.regex();
        if (c === "<") return this.jsx();
        if (c === "(") {
            this.i++;
            const expr = this.expression();
            this.expect(")");
            return this.node("Paren", start, { expr });
        }
        if (c === "[") {
            this.i++;
            const items: PNode[] = [];
            while (!this.take("]")) {
                this.ws();
                const s = this.i;
                if (this.peek() === ",") { this.i++; items.push(this.node("Hole", s)); continue; }
                items.push(this.take("...") ? this.node("Spread", s, { arg: this.assign() }) : this.assign());
                if (!this.take(",")) { this.expect("]"); break; }
            }
            return this.node("Array", start, { items });
        }
        if (c === "{") return this.object();
        if (this.word("function")) this.stop(start, "a function expression is not in the view language; a view is one arrow `({ data }) => ( ... )`");
        if (this.word("class")) this.stop(start, "a class is not in the view language");
        if (this.word("new")) {
            this.i += 3;
            const callee = this.postfixNoCall(this.primary());
            this.ws();
            const args = this.peek() === "(" ? this.args() : [];
            return this.node("New", start, { callee, args });
        }
        if (this.word("this")) { this.i += 4; return this.node("This", start); }
        if (this.word("import")) this.stop(start, "an import is not in the view language; a view is one expression");
        if (this.isIdentStart()) return this.ident();
        this.stop(start, `unexpected '${c}'`);
    }

    /** Member access without calls, for `new X.Y(...)`. */
    postfixNoCall(e: PNode): PNode {
        for (;;) {
            this.ws();
            const at = this.i;
            if (this.peek() === "." && !this.at("...")) { this.i++; e = this.node("Member", at, { object: e, prop: this.ident(), computed: false, optional: false }); continue; }
            return e;
        }
    }

    /** An object literal (refused by the check; read to its end, its spreads and keys kept). */
    object(): PNode {
        const start = this.i;
        this.i++;
        const props: PNode[] = [];
        while (!this.take("}")) {
            this.ws();
            const s = this.i;
            if (this.take("...")) props.push(this.node("Spread", s, { arg: this.assign() }));
            else {
                let key: PNode;
                if (this.take("[")) { key = this.assign(); this.expect("]"); }
                else if (this.peek() === "\"" || this.peek() === "'") key = this.string();
                else if (/\d/.test(this.peek())) key = this.number();
                else key = this.ident();
                this.ws();
                if (this.peek() === "(") { this.args(); this.ws(); if (this.peek() === "{") { const e = this.matchBrace(this.i); this.i = e < 0 ? this.src.length : e + 1; } props.push(this.node("Method", s)); }
                else if (this.take(":")) props.push(this.node("Prop", s, { key, value: this.assign() }));
                else props.push(this.node("Prop", s, { key, value: key, shorthand: true }));
            }
            if (!this.take(",")) { this.expect("}"); break; }
        }
        return this.node("Object", start, { props });
    }

    // --- JSX ---

    /** A JSX element or fragment at `<`. */
    jsx(): PNode {
        const start = this.i;
        this.enter(start);
        try {
            this.i++;
            this.ws();
            if (this.peek() === ">") { this.i++; return this.node("JSXFragment", start, { children: this.jsxChildren(start, null) }); }
            const name = this.jsxName();
            this.ws();
            if (name.kind === "ident" && (this.peek() === "," || this.word("extends")))
                this.stop(start, "generics are not in the view language; write `({ data }) => ( ... )`");
            const attrs: PNode[] = [];
            for (;;) {
                this.ws();
                if (this.at("/>")) { this.i += 2; return this.node("JSXElement", start, { name, attrs, children: [], selfClosing: true }); }
                if (this.peek() === ">") { this.i++; break; }
                if (this.eof()) this.stop(start, `<${name.text}> is not closed`);
                attrs.push(this.jsxAttr());
            }
            return this.node("JSXElement", start, { name, attrs, children: this.jsxChildren(start, name.text), selfClosing: false });
        } finally { this.leave(); }
    }

    /** A JSX name: an identifier (hyphens allowed), a member name `A.B`, or a namespaced name `a:b`. */
    jsxName(): { kind: "ident" | "member" | "ns"; text: string; line: number; col: number; endLine: number; endCol: number } {
        this.ws();
        const p0 = this.pos(this.i);
        const at = this.i;
        const p = () => { const e = this.pos(this.endAt(at)); return { ...p0, endLine: e.line, endCol: e.col }; };
        const part = (): string => {
            this.ws();
            const s = this.i;
            const id = this.ident();
            if (id.escaped) this.stop(s, "a name written with an escape is not in the view language; names are plain");
            while (this.peek() === "-") { this.i++; while (this.peek() && ID_PART.test(this.peek())) this.i++; }
            return this.src.slice(s, this.i);
        };
        let text = part();
        if (this.peek() === ":") { this.i++; text += ":" + part(); return { kind: "ns", text, ...p() }; }
        let kind: "ident" | "member" = "ident";
        while (this.peek() === ".") { this.i++; text += "." + part(); kind = "member"; }
        return { kind, text, ...p() };
    }

    /** One JSX attribute: `name`, `name="…"`, `name={…}`, `name=<el/>`, or a spread `{...x}`. */
    jsxAttr(): PNode {
        const start = this.i;
        if (this.peek() === "{") {
            this.i++;
            if (!this.take("...")) this.stop(start, "expected an attribute");
            const arg = this.assign();
            this.expect("}");
            return this.node("JSXSpreadAttr", start, { arg });
        }
        const name = this.jsxName();
        this.ws();
        if (this.peek() !== "=") return this.node("JSXAttr", start, { name, value: null });
        this.i++;
        this.ws();
        const q = this.peek();
        const vs = this.i;
        if (q === "\"" || q === "'") {
            const end = this.src.indexOf(q, this.i + 1);
            if (end < 0) this.stop(vs, "an unclosed attribute string");
            const raw = this.src.slice(this.i + 1, end);
            this.i = end + 1;
            const value = decodeEntities(raw, (off, why) => this.stop(vs + 1 + off, why));
            return this.node("JSXAttr", start, { name, value: this.node("JSXStr", vs, { value }) });
        }
        if (q === "{") return this.node("JSXAttr", start, { name, value: this.jsxContainer() });
        if (q === "<") return this.node("JSXAttr", start, { name, value: this.jsx() });
        this.stop(vs, "expected an attribute value");
    }

    /** `{…}` in JSX: an empty expression (a comment), a spread child, or one expression. */
    jsxContainer(): PNode {
        const start = this.i;
        this.i++;
        this.ws();
        if (this.peek() === "}") { this.i++; return this.node("JSXExpr", start, { expr: null }); }
        if (this.take("...")) { const arg = this.expression(); this.expect("}"); return this.node("JSXSpreadChild", start, { arg }); }
        const expr = this.expression();
        this.expect("}", "'}' closing the braces");
        return this.node("JSXExpr", start, { expr });
    }

    /** Children up to the closing tag (`</name>`, or `</>` for a fragment). */
    jsxChildren(open: number, name: string | null): PNode[] {
        const out: PNode[] = [];
        for (;;) {
            if (this.eof()) this.stop(open, name === null ? "a fragment <> is not closed" : `<${name}> is not closed`);
            const c = this.peek();
            if (this.at("</")) {
                const cs = this.i;
                this.i += 2;
                this.ws();
                if (name === null) { this.expect(">"); return out; }
                const close = this.jsxName();
                if (close.text !== name) this.stop(cs, `</${close.text}> closes <${name}>`);
                this.expect(">");
                return out;
            }
            if (c === "<") { out.push(this.jsx()); continue; }
            if (c === "{") { out.push(this.jsxContainer()); continue; }
            const s = this.i;
            while (!this.eof() && this.peek() !== "<" && this.peek() !== "{") {
                if (this.peek() === ">" || this.peek() === "}") this.stop(this.i, `'${this.peek()}' in JSX text is not valid TSX; write ${this.peek() === ">" ? "&gt;" : "{'}'}"}`);
                this.i++;
            }
            const raw = this.src.slice(s, this.i);
            const value = cleanJsxText(raw, (part, base) => decodeEntities(part, (off, why) => this.stop(s + base + off, why)));
            out.push(this.node("JSXText", s, { raw, value }));
        }
    }
}

/**
 * Parse a template's text to a positioned syntax tree: the root expression, and any statement or second expression
 * after it (so the check can refuse them by name). Throws ViewParseStop where the text is not something it reads.
 *
 * @param {string} src The template text.
 * @returns {{ root: PNode, extra: PNode | null, statement: PNode | null }} The root expression; a trailing expression;
 *   a leading statement keyword.
 */
export function parseTemplate(src: string): { root: PNode | null; extra: PNode | null; statement: PNode | null } {
    const p = new Parser(src);
    p.ws();
    const first = p.i;
    if (p.isIdentStart()) {
        const save = p.i;
        const id = p.ident();
        if (VIEW_STATEMENT_WORDS.has(id.name) && !id.escaped) return { root: null, extra: null, statement: id };
        p.i = save;
    }
    if (p.eof()) p.stop(first, "the template is empty; write `({ data }) => ( ... )`");
    const root = p.expression();
    p.ws();
    while (p.take(";")) { /* a trailing semicolon is harmless */ }
    p.ws();
    let extra: PNode | null = null;
    if (!p.eof()) {
        const at = p.i;
        try { extra = p.expression(); } catch { extra = p.node("Unknown", at); }
        if (!extra) extra = p.node("Unknown", at);
        extra.line = p.pos(at).line; extra.col = p.pos(at).col;
        // everything after the first expression is the second one's span, however far it parsed
        p.i = src.length;
        const e = p.pos(p.endAt(at));
        extra.endLine = e.line; extra.endCol = e.col;
    }
    return { root, extra, statement: null };
}

/**
 * Where the one JSX element that opens a text ends, for a reader that finds JSX among JavaScript (sw/exec-source.ts).
 * A fragment is not an element. Throws ViewParseStop where the text is not an element this parser reads.
 * @param src text whose first character is the element's `<`
 * @returns the offset just past the element
 */
export function jsxElementEnd(src: string): number {
    const p = new Parser(src);
    const n = p.jsx();
    if (n.type !== "JSXElement") p.stop(0, "a fragment is not one element");
    return p.i;
}
