// exec-source.ts — the text of an exec's script that is judged, shown and run: pointers expanded, an unquoted JSX template read as a string.

// A template of `ml.view.compile` is a string, and models write it unquoted. JSX is not JavaScript, so such a script does
// not parse. Where the template stands in the one accepted place, the worker writes it as the string of its own source
// before anything reads the script (docs/spec/PROVENANCE_TEMPLATES.md, "A template written as JSX"). Every reader of an
// exec's script in the worker goes through `execSource`, so the gate, the grants, the route and the world that runs it
// hold the same text. The view language does not grow: the string is compiled like any other.

import { Parser, tokTypes, type Options } from "acorn";
import { expandPointers, pointerEnd, type PointerExpansion } from "../pointers/pointer-macro";
import { VIEW_MAX_CHARS } from "../view/view-node";
import { jsxElementEnd } from "../view/view-parse";
import type { RenderDescriptor } from "../contract/contract-render";

/** One template written as a string: where its literal stands in the code that runs, and the source it holds. */
export interface StringTemplate { start: number; end: number; from: string }

/** An exec's script as the worker reads it. */
export interface ExecSource { code: string; expansions: PointerExpansion[]; templates: StringTemplate[] }

/** What the model is told, once per result, when a template of its script was read as a string. */
export const TEMPLATE_AS_STRING_NOTE = "(ml.view.compile: the unquoted JSX template was read as a string. Pass the template as a string.)";

/** The most JSX elements read in one script: past it nothing is rewritten. */
export const MAX_UNQUOTED_TEMPLATES = 20;

/** How an exec's script is parsed: its body runs inside an async function. */
const EXEC_PARSE: Options = { ecmaVersion: "latest", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, allowSuperOutsideMethod: true };

type Node = { type: string; start: number; end: number; [k: string]: any };

/** The parts of acorn's parser its published types leave out, as the extension below uses them. */
interface Insides { type: unknown; value: unknown; start: number; end: number; pos: number; exprAllowed: boolean; input: string; startNode(): Node; finishNode(n: Node, type: string): Node; next(): void; parseExprAtom(...a: unknown[]): Node; getTokenFromCode(code: number): unknown; finishToken(type: unknown, value: unknown): unknown }

/** Acorn with two additions. Where an expression may start and the text is `<`, the view language's own parser reads one
 *  JSX element, which becomes one opaque node. A pointer in code is read as one name. Acorn decides everything else, so a
 *  `<` or a pointer in a string, a comment or a regex is never read as either. Each element read, whatever holds it, goes
 *  to `seen`. */
function parseWithJsx(code: string, seen: Node[]): Node {
    const Jsx = Parser.extend((Base) => class extends (Base as unknown as new (...a: unknown[]) => Insides) {
        override parseExprAtom(...a: unknown[]): Node {
            if (this.type !== tokTypes.relational || this.value !== "<") return super.parseExprAtom(...a);
            if (seen.length >= MAX_UNQUOTED_TEMPLATES) throw new SyntaxError("too many JSX elements");
            const n = this.startNode();
            // The element's end is the token's: acorn reads on from there, a `/` after it being a division.
            this.end = this.pos = this.start + jsxElementEnd(this.input.slice(this.start, this.start + VIEW_MAX_CHARS));
            this.exprAllowed = false;
            this.next();
            seen.push(n);
            return this.finishNode(n, "ViewJsx");
        }

        override getTokenFromCode(c: number): unknown {
            const end = c === 64 ? pointerEnd(this.input, this.pos) : null;   // "@"
            if (end === null) return super.getTokenFromCode(c);
            this.pos = end;
            return this.finishToken(tokTypes.name, "pointer");
        }
    } as unknown as typeof Parser);
    return Jsx.parse(code, EXEC_PARSE) as unknown as Node;
}

const isName = (n: Node | undefined, name: string): boolean => n?.type === "Identifier" && n.name === name;
const isMember = (n: Node | undefined, prop: string): boolean => n?.type === "MemberExpression" && !n.computed && !n.optional && isName(n.property, prop);

/** The expression in a direct `ml.view.compile(…)` call that is its template, or null: the first argument, or the plain
 *  `template` property of an object literal there. A spread in either refuses the call. */
function templateOf(call: Node): Node | null {
    const c = call.callee as Node;
    if (call.optional || !isMember(c, "compile") || !isMember(c.object, "view") || !isName(c.object.object, "ml")) return null;
    const args = call.arguments as Node[], first = args[0];
    if (!first || args.some((a) => a.type === "SpreadElement")) return null;
    if (first.type !== "ObjectExpression") return first;
    const props = first.properties as Node[];
    if (props.some((p) => p.type !== "Property")) return null;
    const named = props.filter((p) => !p.computed && isName(p.key, "template"));
    return named.length === 1 && named[0].kind === "init" && !named[0].method && !named[0].shorthand ? named[0].value : null;
}

/** Every child node of a node, in no particular order. */
function* children(n: Node): Iterable<Node> {
    for (const v of Object.values(n)) for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c === "object" && typeof c.type === "string") yield c as Node;
}

/** The ranges of the arrows to write as strings, or null when any JSX in the script stands elsewhere. */
function templateRanges(root: Node, seen: readonly Node[]): { start: number; end: number }[] | null {
    const left = new Set(seen), out: { start: number; end: number }[] = [];
    const todo = [root];
    while (todo.length) {
        const n = todo.pop()!;
        if (n.type === "CallExpression") {
            const t = templateOf(n);
            if (t?.type === "ArrowFunctionExpression" && !t.async && t.body.type === "ViewJsx" && left.delete(t.body)) out.push({ start: t.start, end: t.end });
        }
        for (const c of children(n)) todo.push(c);
    }
    return left.size ? null : out.sort((a, b) => a.start - b.start);
}

/** Text as one double-quoted JavaScript string literal: JSON's, with the two line separators escaped as well. */
const literalOf = (text: string): string => JSON.stringify(text).replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));

/** Blank space that ends on the same line and column as `text` does, so what follows a template keeps its place. */
function placeKeeping(text: string, literal: string): string {
    const lines = text.split(/\r\n|[\n\r\u2028\u2029]/);
    return lines.length === 1 ? " ".repeat(Math.max(0, text.length - literal.length)) : "\n".repeat(lines.length - 1) + " ".repeat(lines.at(-1)!.length);
}

const parses = (code: string): boolean => { try { Parser.parse(code, EXEC_PARSE); return true; } catch { return false; } };

/**
 * An exec's script as it is judged, shown and run: its pointers are expanded, and a script that then parses is not touched
 * further. One that does not, in a run the worker built, has each unquoted JSX template of a direct `ml.view.compile`
 * call written as the string of its own source: all of them, or none when any JSX stands elsewhere, a pointer stands
 * inside a template, or the script with the strings still does not parse. Then the script is as it was, with its error.
 * The strings are written before the pointers are expanded: the macro reads JavaScript, and a closing tag's `/` starts a
 * regex to it.
 * @param js the script as the model wrote it
 * @param byWorker whether the worker built the run: a page's run has no `ml.view`
 * @returns the code, the pointers expanded and the templates written as strings, both by offsets in the code
 */
export function execSource(js: string, byWorker: boolean): ExecSource {
    const { code, expansions } = expandPointers(js);
    const as = { code, expansions, templates: [] };
    // Cheap and never the decision: a direct call spells this, and what a comment inside it hides is only not rewritten.
    if (!byWorker || !/\bml\s*\.\s*view\s*\.\s*compile\b/.test(js) || !/=>\s*\(*\s*</.test(js) || parses(code)) return as;
    let ranges: { start: number; end: number }[] | null;
    try { const seen: Node[] = []; ranges = templateRanges(parseWithJsx(js, seen), seen); } catch { return as; }
    if (!ranges?.length || ranges.some((r) => expandPointers(js.slice(r.start, r.end)).expansions.length)) return as;
    let out = "", at = 0;
    const written: StringTemplate[] = [];
    for (const r of ranges) {
        const from = js.slice(r.start, r.end), literal = literalOf(from);
        out += js.slice(at, r.start);
        written.push({ start: out.length, end: out.length + literal.length, from });
        out += literal + placeKeeping(from, literal);
        at = r.end;
    }
    const last = expandPointers(out + js.slice(at));
    if (!parses(last.code)) return as;
    // Each pointer before a template moved it by what its expansion added. None stands inside one: a string is not expanded.
    const templates = written.map((t) => {
        let by = 0;
        for (const x of last.expansions) if (x.start < t.start + by) by += x.end - x.start - x.from.length;
        return { ...t, start: t.start + by, end: t.end + by };
    });
    return { ...last, templates };
}

/**
 * An exec step's In, as the panel draws it: the code that runs, with a note for each thing that differs from what the
 * model wrote and the model's own text on each mark. The script as written is in the step's arguments.
 * @param js the script as the model wrote it
 * @param byWorker whether the worker built the run
 * @returns the code view
 */
export function execIn(js: string, byWorker: boolean): RenderDescriptor {
    const { code, expansions, templates } = execSource(js, byWorker);
    const n = expansions.length, t = templates.length;
    const notes = [...(n ? [`${n} pointer macro${n > 1 ? "s" : ""} expanded`] : []), ...(t ? [`${t} unquoted JSX template${t > 1 ? "s" : ""} turned into text`] : [])];
    return {
        type: "code", text: code, lang: "javascript", format: true,
        ...(notes.length ? { note: notes.join(". "), ...(n ? { marks: expansions } : {}), ...(t ? { templates } : {}) } : {}),
    };
}
