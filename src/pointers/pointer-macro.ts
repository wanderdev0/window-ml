// The `@tool:` pointer MACRO: fantasy syntax models already write, made real.
//
// Models write `@tool:abc1234` inline as though it were JS, because that is how the reference is spelled
// everywhere else they meet it — in a tool result's token line, in a citation, in their own prior turn. The
// house response to that is not to correct them: `python_exec` reads a pointer written as a string,
// `ml.table("@tool:abc1234")`, because that is where a model puts a reference it means as data.
// Accommodate what they write.
//
// JavaScript's own parser finds them. `@tool:abc` is not valid JavaScript, so acorn is given one addition: a pointer
// where a token may start is read as a name. Whether a `/` starts a regex or divides depends on the whole grammar
// before it, so nothing short of a parser can say where a regex literal stands. The macro keeps the C preprocessor's
// central rule: it does NOT expand inside a string literal. `#define FOO 1` leaves `printf("FOO")` alone, and the
// single most likely place a model writes a pointer is inside a log line it is printing.
//
// A script the parser refuses does not run. The pointers read before its error are expanded, so the engine meets the
// same error at the same place; the ones after it are left as written.
import { Parser, tokTypes, type Options } from "acorn";
import { TOKEN_HEX_SRC, TOOL_NAME_SRC } from "./token-id";
import type { RenderDescriptor } from "../contract/contract-render";

/** One substitution, so a UI can mark it and say what it came from. */
export interface PointerExpansion {
    /** Offsets in the EXPANDED source. A renderer marks these; the original is in `from`. */
    start: number;
    end: number;
    /** The text the model actually wrote. */
    from: string;
}

export interface ExpandResult {
    code: string;
    expansions: PointerExpansion[];
}

// The three DISJOINT reference forms, built from the same sources the rest of the pointer machinery uses so
// a fourth copy of the grammar cannot drift from them: a quoted label, a minted id, or a bare tool name.
const REF = new RegExp(`@tool:("(?:[^"\\\\]|\\\\.)*"|${TOKEN_HEX_SRC}|${TOOL_NAME_SRC})`, "y");

/**
 * Where the `@tool:` reference written at an offset ends: for a reader that steps over one as a single name.
 * @param src the source as the model wrote it
 * @param at the offset of the `@`
 * @returns the offset after it, or null when none is written there
 */
export function pointerEnd(src: string, at: number): number | null {
    REF.lastIndex = at;
    return REF.test(src) ? REF.lastIndex : null;
}

/** One entry of acorn's context stack: the token that opened it. */
interface Context { token: string }

/** What the extension below uses of acorn's parser, which its published types leave out. */
interface Reader { pos: number; input: string; getTokenFromCode(code: number): unknown; finishToken(type: unknown, value: unknown): unknown; updateContext(prev: unknown): void; overrideContext(c: Context): void; context: Context[] }

/** Acorn's parser with its two misreadings of a dividing `/` corrected: what every reader of an exec's script parses with. */
export const ScriptParser: typeof Parser = Parser.extend((Base) => class extends (Base as unknown as new (...a: unknown[]) => Reader) {
    /** Acorn reads the `/` in `x.in / 2` as a division and the one in `x?.in / 2` as a regex: both are properties. */
    override updateContext(prev: unknown): void { super.updateContext(prev === tokTypes.questionDot ? tokTypes.dot : prev); }

    /** For an anonymous `async function (` acorn marks the open parenthesis as the function: the mark goes one below. */
    override overrideContext(c: Context): void {
        const top = this.context.length - 1;
        if (c.token === "function" && this.context[top].token === "(") this.context[top - 1] = c;
        else super.overrideContext(c);
    }
} as unknown as typeof Parser);

/**
 * The script parser with a pointer in code read as one name. Only the parser knows where a regex literal, a template's text or
 * a comment stands, so one written in any of those is never seen here.
 * @param found called with the offsets of each pointer, in the order the parser reaches them
 */
export function pointerParser(found?: (start: number, end: number) => void): typeof Parser {
    return ScriptParser.extend((Base) => class extends (Base as unknown as new (...a: unknown[]) => Reader) {
        override getTokenFromCode(c: number): unknown {
            const end = c === 64 ? pointerEnd(this.input, this.pos) : null;   // "@"
            if (end === null) return super.getTokenFromCode(c);
            found?.(this.pos, end);
            this.pos = end;
            return this.finishToken(tokTypes.name, "pointer");
        }
    } as unknown as typeof Parser);
}

/** How an exec's script is parsed: its body runs inside an async function. */
export const EXEC_PARSE: Options = { ecmaVersion: "latest", allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, allowSuperOutsideMethod: true };

/**
 * Expand every `@tool:` reference that appears in CODE position.
 *
 * Skips string literals, template literals (re-entering code inside `${…}`, because that is code), line and
 * block comments, and regex literals. Everything else is code.
 *
 * The expansion is the BARE call, deliberately not `await`ed. Auto-awaiting would break the moment a model
 * writes one inside a non-async callback — `list.map(x => @tool:a)` would put `await` in a non-async arrow,
 * a SyntaxError. It does not need to: a pointer expression is NOT a promise at either call site.
 *
 * That is the whole payoff of a pass over the source. Every handle a script mentions is known before a line
 * of it runs, so both runners resolve them UP FRONT and `ml.dereference` is an ordinary synchronous read for
 * the duration of the call — the `exec` tool awaits every handle in one `Promise.all` before evaluating
 * (tools.ts), and the read-only dialect's evaluator awaits a host read before the value is used. A model that
 * writes `@tool:abc.length` therefore gets a length, where against a promise it would get `undefined` and no
 * error, which is exactly the plausible-wrong-answer shape this codebase keeps designing out. It also removes
 * a line of prompt surface ("it is a promise") that models get wrong however often they are told.
 *
 * `await` in front of one still works, and models write it out of habit — it is just not needed.
 */
export function expandPointers(src: string): ExpandResult {
    const expansions: PointerExpansion[] = [];
    if (!src.includes("@tool:")) return { code: src, expansions };
    const at = new Map<number, number>();
    try { pointerParser((start, end) => { at.set(start, end); }).parse(src, EXEC_PARSE); } catch { /* it does not run either: what was read before the error stands */ }
    let out = "", from = 0;
    for (const [start, end] of at) {
        out += src.slice(from, start);
        const text = src.slice(start, end), begin = out.length;
        out += `ml.dereference(${JSON.stringify(text)})`;
        expansions.push({ start: begin, end: out.length, from: text });
        from = end;
    }
    return { code: out + src.slice(from), expansions };
}

/** An `exec` step's In, as the panel draws it: what actually RAN, not what was typed, since `@tool:…` is not
 *  JavaScript and a highlighter either mangles the line or gives up on it. The model's original is one click away in
 *  the raw args, and the note says why the two differ. One function for both places an `exec` is evaluated, the
 *  page's `exec` tool and the worker's read-only evaluator, so a survey renders the same wherever it ran. */
export function execCodeIn(src: string): RenderDescriptor {
    const { code, expansions } = expandPointers(src);
    return {
        type: "code", text: code, lang: "javascript", format: true,
        ...(expansions.length ? {
            note: `${expansions.length} pointer macro${expansions.length > 1 ? "s" : ""} expanded`,
            marks: expansions,
        } : {}),
    };
}
