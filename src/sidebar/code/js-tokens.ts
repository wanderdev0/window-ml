// js-tokens.ts — whether a reflow of a script is still that script: its tokens, its comments, and where a statement ends with no semicolon written.

import { tokTypes, type Comment, type Options, type Token } from "acorn";
import { markedParts } from "../../agent/security";
import { EXEC_PARSE, pointerParser } from "../../pointers/pointer-macro";

/** What one reading of a script finds in it, a `@tool:` pointer as one token. */
interface ScriptRead {
    tokens: Token[];
    /** each comment, with how many tokens stand before it */
    comments: { block: boolean; text: string; after: number }[];
    /** how many tokens stand before each semicolon the language puts in by itself */
    semicolons: number[];
}

/** A script with no `await` or `return` of its own, as `eval` reads it. */
const AS_SCRIPT: Options = { ecmaVersion: "latest", allowHashBang: false, allowAwaitOutsideFunction: false, allowReturnOutsideFunction: false };   // state: fixed
/** The function `exec` puts a script in when `eval` refuses it (exec-trace.ts, `asyncWrapper`). */
const HEAD = "(async function () { {\n", TAIL = "\n} })";

/**
 * The ways `exec` reads a script, in the order it tries them (tools.ts): as a script, as the one expression an async
 * function returns, as that function's body. Each gives the text before and after, and the script itself. In none is a
 * string at its start a directive: `evalWrapper` (exec-trace.ts) puts a statement before it.
 */
const READINGS: readonly ((code: string) => [head: string, body: string, tail: string])[] = [   // state: fixed
    (code) => ["void 0;", code, ""],
    (code) => [`${HEAD}return (`, code.replace(/;(?=\s*$)/, " ").trimEnd(), `)${TAIL}`],
    (code) => [HEAD, code, TAIL],
];

/** The parser of a reading. `new.target` is allowed in each, since `evalWrapper` evaluates inside a function, where a `return` is
 *  still refused. */
const runParser = (): ReturnType<typeof pointerParser> => pointerParser().extend((Base) => class extends (Base as unknown as new (...a: unknown[]) => object) {
    get allowNewDotTarget(): boolean { return true; }
} as unknown as typeof Base);

/** Read a script one way, or null where that way refuses it. */
function readAs([head, body, tail]: readonly [string, string, string]): ScriptRead | null {
    const tokens: Token[] = [], seen: Comment[] = [], semis: number[] = [];
    try {
        runParser().parse(head + body + tail, { ...AS_SCRIPT, onToken: tokens, onComment: seen, onInsertedSemicolon: (at) => { semis.push(at); } });
    } catch { return null; }
    // The wrapper's tokens, and the end of the file, are not the script's.
    const from = head.length, to = from + body.length;
    const own = tokens.filter((t) => t.type !== tokTypes.eof && t.start >= from && t.end <= to);
    for (const t of own) { t.start -= from; t.end -= from; }
    const before = (offset: number): number => { let lo = 0, hi = own.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (own[mid].end <= offset - from) lo = mid + 1; else hi = mid; } return lo; };
    return {
        tokens: own,
        comments: seen.map((c) => ({ block: c.type === "Block", text: c.value, after: before(c.start) })),
        semicolons: semis.filter((at) => at >= from && at <= to).map(before),
    };
}

/**
 * Where the quoted strings of a script are, as `[start, end)` offsets: as the run reads it, else by its tokens alone. A
 * text that has no tokens either has none.
 * @param code the script
 */
export function quotedStrings(code: string): [number, number][] {
    const of = (tokens: readonly Token[]): [number, number][] => tokens.filter((t) => t.type === tokTypes.string).map((t) => [t.start, t.end]);
    for (const as of READINGS) { const read = readAs(as(code)); if (read) return of(read.tokens); }
    try { return of([...pointerParser().tokenizer(code, EXEC_PARSE)]); } catch { return []; }
}

/** A comment's text without what a formatter moves: the blanks at each end of its lines. */
const commentText = (text: string): string => text.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/^[ \t]+|[ \t]+$/g, "")).join("\n");

/** The marked characters of `text`, in order. A carriage return that reaches this is half of a line end. */
const marksIn = (text: string): string => markedParts(text).filter((p) => p.mark && p.text !== "⟨U+000D⟩").map((p) => p.text).join("");

/** A script read one way, as one string that two scripts share only when they are the same program with the same comments. Null where that way refuses it. */
function scriptKey(code: string, as: (typeof READINGS)[number]): string | null {
    const read = readAs(as(code));
    if (!read) return null;
    return JSON.stringify([
        read.tokens.map((t) => [t.type.label, code.slice(t.start, t.end).replace(/\r\n/g, "\n")]),
        read.comments.map((c) => [c.block, commentText(c.text), c.after]),
        read.semicolons,
        // A marked character between two tokens is white space to the parser, and it stays between those two.
        [...read.tokens, null].map((t, i) => marksIn(code.slice(read.tokens[i - 1]?.end ?? 0, t?.start ?? code.length))),
        /;\s*$/.test(code),
    ]);
}

/**
 * Whether `reflowed` is `code` with only its white space moved: the same tokens, the same comments between the same tokens, a
 * statement ending wherever one ended, and every marked character kept between the same tokens, in every way the run can read
 * it. False where it can read it in none.
 * @param code the script
 * @param reflowed what a formatter made of it
 */
export function sameScript(code: string, reflowed: string): boolean {
    if (code === reflowed) return true;
    const keys = READINGS.map((as) => [scriptKey(code, as), as] as const);
    return keys.some(([key]) => key !== null) && keys.every(([key, as]) => key === scriptKey(reflowed, as));
}
