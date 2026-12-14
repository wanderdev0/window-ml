// view-type.ts — the closed form of TypeScript type a view template may write and have erased (after `as`, `satisfies`
// and a parameter's or the arrow's `:`), and the reason for any other.

/** The type keywords a template may name. */
export const VIEW_TYPE_KEYWORDS: readonly string[] = Object.freeze(["any", "unknown", "string", "number", "boolean", "null", "undefined"]);

/** A type outside the admitted form: what to call it (the bench's refusal key is `type:<form>`) and where it starts. */
export type TypeRefusal = { form: string; offset: number; text: string };

const REASON: Record<string, string> = {
    typeof: "typeof in a type names a value",
    keyof: "keyof computes a type",
    import: "an import type loads a module",
    template: "a template literal type computes a type",
    conditional: "a conditional type computes a type",
    function: "a function type describes behaviour a view does not have",
    indexed: "an indexed access type computes a type",
    const: "as const applies to a literal, never to a chain",
    literal: "a literal type is outside the admitted form",
    "non-json": "it names a type no JSON value has",
    this: "this in a type names a class instance a view does not have",
    other: "it is outside the admitted form",
};

/**
 * Check type text against the admitted form, and return null when it is admitted or the refusal naming the first form
 * outside it. The form: a keyword (`VIEW_TYPE_KEYWORDS`), a name or dotted name with optional generic arguments of the
 * same form, an object type of `name: type` pairs (`name?:` too), a union of these with `|`, and any of them followed by
 * `[]`. Nothing else is parsed: TypeScript's type language is far larger than a view needs.
 *
 * @param {string} text The type as written, from the first character after the `:`, `as` or `satisfies`.
 * @returns {TypeRefusal | null} Null when admitted.
 */
export function typeRefusal(text: string): TypeRefusal | null {
    let i = 0;
    const ws = () => { while (i < text.length && /\s/.test(text[i])) i++; };
    const ident = (): string | null => {
        const m = /^[A-Za-z_$][\w$]*/.exec(text.slice(i));
        if (!m) return null;
        i += m[0].length;
        return m[0];
    };
    const fail = (form: string, at = i): never => { throw { form, offset: at, text: REASON[form] } satisfies TypeRefusal; };
    const union = (): void => {
        ws();
        if (text[i] === "|") i++; // a leading |, as TypeScript allows
        for (;;) {
            primary();
            ws();
            if (text[i] !== "|") return;
            i++;
        }
    };
    const primary = (): void => {
        ws();
        const at = i;
        const c = text[i];
        if (c === "{") {
            i++;
            for (;;) {
                ws();
                if (text[i] === "}") { i++; break; }
                if (!ident()) fail("other");
                ws();
                if (text[i] === "?") i++;
                ws();
                if (text[i] !== ":") fail("other");
                i++;
                union();
                ws();
                if (text[i] === ";" || text[i] === ",") i++;
                else if (text[i] !== "}") fail("other");
            }
        } else if (c === "(") fail(/=>/.test(text.slice(i)) ? "function" : "other");
        else if (c === "`") fail("template");
        else if (c === "\"" || c === "'" || /[-\d]/.test(c ?? "")) fail("literal");
        else {
            const name = ident();
            if (name === null) fail("other");
            if (name === "typeof" || name === "keyof" || name === "import") fail(name!, at);
            if (name === "const") fail("const", at);
            if (name === "new" || name === "abstract") fail("function", at);
            if (name === "true" || name === "false") fail("literal", at);
            if (name === "never" || name === "void" || name === "symbol" || name === "bigint") fail("non-json", at);
            if (name === "this") fail("this", at);
            if (name === "infer" || name === "unique" || name === "readonly" || name === "asserts" || name === "is") fail("other", at);
            if (!VIEW_TYPE_KEYWORDS.includes(name!)) {
                while (text[i] === "." && /[A-Za-z_$]/.test(text[i + 1] ?? "")) { i++; ident(); }
                ws();
                if (text[i] === "<") {
                    i++;
                    for (;;) {
                        union();
                        ws();
                        if (text[i] === ",") { i++; continue; }
                        if (text[i] === ">") { i++; break; }
                        fail("other");
                    }
                }
            }
        }
        for (;;) {
            ws();
            if (text[i] !== "[") break;
            i++;
            ws();
            if (text[i] !== "]") fail("indexed", at);
            i++;
        }
        ws();
        if (text.startsWith("extends", i)) fail("conditional", at);
        if (text.startsWith("=>", i)) fail("function", at);
    };
    try {
        union();
        ws();
        if (i < text.length) fail("other");
        return null;
    } catch (e) {
        if (e && typeof e === "object" && "form" in e) return e as TypeRefusal;
        throw e;
    }
}

/**
 * Does the text read as a list of TypeScript types (`Item`, `Array<Item>, () => void`)? The full type syntax, every
 * form `typeRefusal` refuses included (a function type, `typeof x`, `never`, a conditional type), since the question is
 * how tsc READS a `<...>` run before a call's `(`: type arguments when the run is a type list, two comparisons when it
 * is not (`data.a < data.b - 1 > (data.e)`). Never asks whether a type is admitted.
 *
 * What it guarantees: on valid type syntax, and on JSDoc's `T!`, `!T`, `T?` and `?T` with their operand (tsc parses them
 * in a .ts file too), it answers as tsc's emit does. Two limits, both stated: a run that is not valid type syntax is read
 * as written, while tsc reads it through its error recovery (a missing type `A | ?`, an absent token `new X`, a trailing
 * comma `A,`, JSDoc's bare `?` and `*`), so the refusal named can be a comparison where tsc would name a call; and a
 * parameter's default is skipped to the `)` closing its list with strings and brackets balanced, not parsed as an
 * expression, so a regular expression holding `)` ends it early (`(a = /)/) => X` reads as comparisons where tsc reads
 * a type), and a default that is not an expression is taken whole (`(a = ;) => X` reads as a type where tsc reads
 * comparisons). Either way the view is refused.
 *
 * @param {string} text The run between the `<` and its `>`.
 * @returns {boolean} True when the whole run is one or more types separated by commas.
 */
export function readsAsTypeList(text: string): boolean {
    let i = 0;
    const ws = () => { for (;;) { while (i < text.length && /\s/.test(text[i])) i++; if (text.startsWith("/*", i)) { const e = text.indexOf("*/", i + 2); if (e < 0) throw 0; i = e + 2; } else if (text.startsWith("//", i)) { while (i < text.length && text[i] !== "\n") i++; } else return; } };
    // A failed `eat` or `word` leaves `i` where it was, so the white space before the next token, and any line break in
    // it, is still there for the postfix check to see.
    const eat = (s: string): boolean => { const at = i; ws(); if (!text.startsWith(s, i)) { i = at; return false; } i += s.length; return true; };
    const need = (s: string): void => { if (!eat(s)) throw 0; };
    const word = (w: string): boolean => { const at = i; ws(); if (!text.startsWith(w, i) || /[\w$]/.test(text[i + w.length] ?? "")) { i = at; return false; } i += w.length; return true; };
    const ident = (): string => { ws(); const m = /^[A-Za-z_$][\w$]*/.exec(text.slice(i)); if (!m) throw 0; i += m[0].length; return m[0]; };
    const peekIdent = (): boolean => { ws(); return /[A-Za-z_$]/.test(text[i] ?? ""); };
    const str = (): void => { const q = text[i++]; while (i < text.length && text[i] !== q) { if (text[i] === "\n") throw 0; i += text[i] === "\\" ? 2 : 1; } if (text[i] !== q) throw 0; i++; };
    const typeArgs = (): void => { if (eat("<")) { list(); need(">"); } };
    const list = (): void => { type(); while (eat(",")) type(); };
    /** A function's or signature's type parameters, `<const T extends U = V, in out W,>`, when there are any. */
    const typeParams = (): void => {
        if (!eat("<")) return;
        for (let first = true; ; first = false) {
            if (!first && eat(">")) return;
            while (word("const") || word("in") || word("out")) { /* modifiers */ }
            ident();
            if (word("extends")) type();
            if (eat("=")) type();
            if (!eat(",")) { need(">"); return; }
        }
    };
    /** `(a: T, b?: U, ...c: V)` after its `(`, through the `)`. */
    const params = (): void => {
        ws();
        if (eat(")")) return;
        for (;;) {
            eat("...");
            ws();
            if (text[i] === "{" || text[i] === "[") skipBalanced(); else ident();
            eat("?");
            if (eat(":")) type();
            ws();
            if (text[i] === "=" && text[i + 1] !== ">" && text[i + 1] !== "=") { i++; initializer(); }
            if (eat(")")) return;
            need(",");
            if (eat(")")) return;
        }
    };
    /** A parameter's default, an expression: skipped to the `)` that closes the parameter list (strings and brackets
     *  balanced), which reads the parameters after it as tsc does for every valid list. */
    const initializer = (): void => {
        let d = 0;
        for (;;) {
            ws();
            const c = text[i];
            if (c === undefined) throw 0;
            if (d === 0 && c === ")") return;
            if (c === "\"" || c === "'" || c === "`") { str(); continue; }
            if ("([{".includes(c)) d++; else if (")]}".includes(c)) d--;
            i++;
        }
    };
    const skipBalanced = (): void => {
        let d = 0;
        do { const c = text[i++]; if (c === undefined) throw 0; if ("([{".includes(c)) d++; else if (")]}".includes(c)) d--; } while (d > 0);
    };
    /** After `)`: `=> T`, with a type predicate (`x is T`, `asserts x`) allowed. */
    const arrowReturn = (): void => {
        need("=>");
        if (word("asserts")) { if (!word("this")) ident(); if (word("is")) type(); return; }
        const save = i;
        if (peekIdent()) { const id = ident(); if (word("is")) { void id; type(); return; } }
        i = save;
        type();
    };
    const fnType = (): void => { typeParams(); need("("); params(); arrowReturn(); };
    const member = (): void => {
        ws();
        if (eat("-") || eat("+")) { if (!word("readonly")) throw 0; } else word("readonly");
        const before = i;
        if (word("get") || word("set")) { ws(); if (!/[A-Za-z_$"'\d[]/.test(text[i] ?? "")) i = before; }
        if (text[i] === "(" || text[i] === "<") { typeParams(); need("("); params(); if (eat(":")) type(); return; }
        if (eat("[")) {
            const save = i;
            const k = peekIdent() ? ident() : null;
            if (k !== null && eat(":")) { type(); need("]"); need(":"); type(); return; }
            if (k !== null && word("in")) { type(); if (word("as")) type(); need("]"); eat("-"); eat("+"); eat("?"); if (eat(":")) type(); return; }
            i = save; type(); need("]");
        } else if (text[i] === "\"" || text[i] === "'") str();
        else if (/\d/.test(text[i] ?? "")) { const m = /^[\d.xXa-fA-FeEn_]+/.exec(text.slice(i)); i += m![0].length; }
        else ident();
        eat("?");
        ws();
        if (text[i] === "(" || text[i] === "<") { typeParams(); need("("); params(); if (eat(":")) type(); return; }
        if (eat(":")) type();
    };
    /** Does a type start at `k`, after white space: the test tsc makes before reading `T?` as JSDoc's nullable `T`. */
    const startsType = (k: number): boolean => { const save = i; i = k; ws(); const c = text[i] ?? ""; i = save; return /[\w${[(<|&"'`\-?!*.]/.test(c); };
    const primary = (): void => {
        ws();
        const c = text[i];
        if (c === undefined) throw 0;
        // JSDoc's `?T` and `!T`, with their operand; `?` and `*` alone (JSDoc's unknown and any) are left out.
        if ((c === "?" && text[i + 1] !== "?") || c === "!") { i++; operator(); return; }
        if (c === "(") {
            // a function type `(a: T) => U`, or a type in parentheses
            const save = i;
            try { i++; params(); ws(); if (text.startsWith("=>", i)) { arrowReturn(); return; } } catch (e) { if (e !== 0) throw e; /* not a parameter list */ }
            i = save + 1; type(); need(")"); return;
        }
        if (c === "<") { fnType(); return; }
        if (c === "{") { i++; for (;;) { if (eat("}")) return; member(); if (!eat(";") && !eat(",")) { need("}"); return; } } }
        if (c === "[") {
            i++;
            for (;;) {
                if (eat("]")) return;
                eat("...");
                const save = i;
                if (peekIdent()) { ident(); eat("?"); if (!eat(":")) i = save; }
                type(); eat("?");
                if (!eat(",")) { need("]"); return; }
            }
        }
        if (c === "\"" || c === "'") { str(); return; }
        if (c === "`") {
            i++;
            while (text[i] !== "`") { if (i >= text.length) throw 0; if (text.startsWith("${", i)) { i += 2; type(); need("}"); } else i += text[i] === "\\" ? 2 : 1; }
            i++; return;
        }
        if (c === "-" || /\d/.test(c) || (c === "." && /\d/.test(text[i + 1] ?? ""))) { if (c === "-") i++; const m = /^(0[xXbBoO][\da-fA-F_]+|(\d[\d_]*(\.\d*)?|\.\d[\d_]*)([eE][-+]?\d+)?)n?/.exec(text.slice(i)); if (!m) throw 0; i += m[0].length; return; }
        if (word("typeof")) { if (word("import")) { need("("); ws(); str(); need(")"); } else ident(); while (eat(".")) ident(); typeArgs(); return; }
        if (word("import")) { need("("); ws(); str(); need(")"); while (eat(".")) ident(); typeArgs(); return; }
        if (word("new") || word("abstract")) { word("new"); fnType(); return; }
        if (ident() === "this") { if (word("is")) type(); return; }
        while (eat(".")) ident();
        typeArgs();
    };
    const postfix = (): void => {
        primary();
        for (;;) {
            const at = i;
            ws();
            // A postfix stays on the type's line, as tsc reads it: `T` then `[]` on the next line is not `T[]`.
            if (text.slice(at, i).includes("\n")) return;
            // JSDoc's `T!` and `T?`, which tsc parses in a .ts file too; a `?` before a type starts a conditional's
            // branches instead.
            if (text[i] === "!" || (text[i] === "?" && !startsType(i + 1))) { i++; continue; }
            if (text[i] !== "[") return;
            i++;
            if (!eat("]")) { type(); need("]"); }
        }
    };
    const operator = (): void => {
        if (word("keyof") || word("unique") || word("readonly")) { operator(); return; }
        if (word("infer")) { ident(); if (word("extends")) operator(); return; }
        postfix();
    };
    const intersection = (): void => { eat("&"); operator(); while (eat("&")) operator(); };
    const union = (): void => { eat("|"); intersection(); while (eat("|")) intersection(); };
    function type(): void {
        union();
        if (word("extends")) { union(); need("?"); type(); need(":"); type(); }
    }
    try {
        list();
        ws();
        return i === text.length;
    } catch (e) {
        if (e === 0) return false;
        throw e;
    }
}
