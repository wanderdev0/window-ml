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
