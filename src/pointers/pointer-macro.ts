// The `@tool:` pointer MACRO: fantasy syntax models already write, made real.
//
// Models write `@tool:abc1234` inline as though it were JS, because that is how the reference is spelled
// everywhere else they meet it — in a tool result's token line, in a citation, in their own prior turn. The
// house response to that is not to correct them: `python_exec` reads a pointer written as a string,
// `ml.table("@tool:abc1234")`, because that is where a model puts a reference it means as data.
// Accommodate what they write.
//
// A LEXICAL pass, not an AST one, and that is forced rather than chosen: `@tool:abc` is not valid
// JavaScript, so a parser cannot find it — a parser can only find syntax it accepts. This is the same
// reason the C preprocessor runs as a separate pass before the compiler ever sees the file. It also
// inherits the preprocessor's central rule: a macro does NOT expand inside a string literal. `#define FOO 1`
// leaves `printf("FOO")` alone, and the single most likely place a model writes a pointer is inside a log
// line it is printing.
//
// The AST does get a job — verifying. After expansion the source IS parseable, so a caller can hand the
// result to acorn and refuse to run something we mangled, which is a check the un-expanded source could
// never have had.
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

/** Words after which an expression begins, so a `/` starts a regex literal. */
const BEFORE_EXPRESSION = new Set(["return", "typeof", "instanceof", "in", "void", "delete", "throw", "new", "case", "extends", "await", "yield"]);
/** Words after which a statement or a block begins. */
const BEFORE_STATEMENT = new Set(["do", "else", "try", "finally", "catch"]);
/** Words after which a `{` opens a pattern, which closes as an object does. */
const DECLARES = new Set(["const", "let", "var"]);
/** Statements a line break ends, with or without a label. */
const JUMPS = new Set(["break", "continue", "debugger"]);
/** Words whose parenthesis is a head, with a statement after it: `if (x) /re/.test(s)`. */
const HEADS = new Set(["if", "while", "for", "with"]);
const WORD = /[\p{ID_Continue}$\u200c\u200d]+/uy;

/** An open bracket of the code. */
interface Frame {
    kind: "template" | "block" | "object" | "(" | "[";
    /** For a brace, whether a value ends where it closes: an object, or the body of a function or class that is an expression. */
    value?: boolean;
    /** For a parenthesis, the `if`, `while`, `for` or `with` it is the head of. */
    head?: string;
    /** The `?` in it whose `:` has not come. */
    ternaries: number;
    /** The `function` or `class` in it whose body has not opened, and whether it is an expression. */
    pending?: { value: boolean } | undefined;
}

/**
 * What the code before a place ends in, which decides whether a `/` there starts a regex literal or divides. Fed each token
 * of the code in turn, comments and spacing left out. It knows statements from expressions, and no more of the grammar.
 */
class Before {
    /** The last token: a punctuator, a word, or "value". Where a statement begins it is ";", where an expression does "(". */
    private last = ";";
    /** Whether the last token ends a value, so a `/` after it divides. */
    private value = false;
    /** Whether a value stood before the last punctuator. */
    private wasValue = false;
    private readonly frames: Frame[] = [{ kind: "block", ternaries: 0 }];

    private get frame(): Frame { return this.frames[this.frames.length - 1]; }

    /** Whether a `/` here starts a regex literal. */
    get regex(): boolean { return !this.value && (BEFORE_EXPRESSION.has(this.last) || BEFORE_STATEMENT.has(this.last) || this.last === "=>" || "([;,=:!&|?+-*/%~^<>".includes(this.last)); }

    /** Whether the brace that closes here is the end of a template's `${`. */
    get inTemplate(): boolean { return this.frame.kind === "template"; }

    /** A string, a template, a regex or an expanded pointer. */
    literal(): void { this.last = "value"; this.value = true; }

    /** A template's `${`: an expression begins. */
    interpolation(): void { this.frames.push({ kind: "template", ternaries: 0 }); this.begin("("); }

    /** The `}` of a template's `${`: back in the template's text. */
    endInterpolation(): void { this.frames.pop(); }

    private begin(as: ";" | "("): void { this.last = as; this.value = false; }

    word(w: string): void {
        // `a.return / 2` and `a.#if() / 2` read a property, and `const of` names a variable.
        if (this.last === "." || this.last === "#" || (DECLARES.has(this.last) && w !== "in")) return this.literal();
        // The label of a `break` or a `continue`: the statement still ends at the line break.
        if (JUMPS.has(this.last)) return;
        // `for await (…)` is a `for` head.
        if (w === "await" && this.last === "for") return;
        // One where a statement begins is a declaration; one after a value begins a statement on a new line.
        if (w === "function" || w === "class") {
            this.frame.pending = { value: !this.value && this.last !== ";" && !BEFORE_STATEMENT.has(this.last) && this.last !== "async" };
        }
        const of = w === "of" && this.value && this.frame.head === "for";
        // `async` is a value by itself; before `function` it leaves the function what it was.
        if (w === "async" && !this.value && this.last !== ";") { this.last = "async expression"; this.value = false; return; }
        this.last = of ? "(" : w;
        this.value = !of && w !== "async" && !BEFORE_EXPRESSION.has(w) && !BEFORE_STATEMENT.has(w);
    }

    /** A line break, which ends a `break`, a `continue`, a `debugger`, a `return` or a `yield` standing before it. */
    line(): void { if (JUMPS.has(this.last) || this.last === "return" || this.last === "yield") this.begin(";"); }

    /** One character of punctuation other than a template's own. */
    punctuator(c: string): void {
        const f = this.frame;
        if (c === "{") return this.open();
        if (c === "}" || c === ")" || c === "]") {
            if (this.frames.length > 1) this.frames.pop();
            if (c === "}" ? f.value : !f.head) return this.literal();
            return this.begin(";");
        }
        // `a++ / 2` divides: after a value, `++` and `--` leave one.
        if ((c === "+" || c === "-") && this.last === c && this.wasValue) return this.literal();
        if (c === "(" || c === "[") {
            this.frames.push({ kind: c, ternaries: 0, ...(c === "(" && HEADS.has(this.last) ? { head: this.last } : {}) });
            return this.begin("(");
        }
        this.wasValue = this.value;
        this.value = false;
        if (c === "?") f.ternaries++;
        // `??` and `?.` are no ternary.
        if ((c === "?" || c === ".") && this.last === "?") f.ternaries = Math.max(0, f.ternaries - (c === "?" ? 2 : 1));
        if (c === ":" && f.ternaries) f.ternaries--;
        // A label or a `case`: a statement follows.
        else if (c === ":" && f.kind === "block") return this.begin(";");
        if (c === ";") f.ternaries = 0;
        if (";,:=".includes(c)) f.pending = undefined;
        this.last = c === ">" && this.last === "=" ? "=>" : c;
    }

    /** A `{`: a block, an object, or the body of a function or a class. */
    private open(): void {
        const f = this.frame, body = this.last !== "extends" ? f.pending : undefined;
        if (body) {
            f.pending = undefined;
            this.frames.push({ kind: "block", value: body.value, ternaries: 0 });
            return this.begin(";");
        }
        // After a value: a method's body, a head's block, or a block on a new line. Nothing divides an arrow's body.
        const block = (this.value && !DECLARES.has(this.last)) || this.last === ";" || this.last === "=>" || BEFORE_STATEMENT.has(this.last);
        this.frames.push({ kind: block ? "block" : "object", value: !block, ternaries: 0 });
        this.begin(block ? ";" : "(");
    }
}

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
 * That is the whole payoff of the pass being lexical. Every handle a script mentions is known before a line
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
    // Nothing to do is the overwhelmingly common case, and it must cost nothing and risk nothing: exec
    // already works, and a macro pass that rewrote code containing no macros would be pure downside.
    if (!src.includes("@tool:")) return { code: src, expansions: [] };

    let out = "";
    const expansions: PointerExpansion[] = [];
    const before = new Before();
    // A hashbang line is a comment.
    let i = src.startsWith("#!") ? (src.indexOf("\n") + 1 || src.length) : 0;
    out += src.slice(0, i);
    while (i < src.length) {
        const c = src[i];
        // --- comments ---
        if (c === "/" && src[i + 1] === "/") {
            const nl = src.indexOf("\n", i);
            const end = nl < 0 ? src.length : nl;
            out += src.slice(i, end); i = end; continue;
        }
        if (c === "/" && src[i + 1] === "*") {
            const close = src.indexOf("*/", i + 2);
            const end = close < 0 ? src.length : close + 2;
            if (src.slice(i, end).includes("\n")) before.line();
            out += src.slice(i, end); i = end; continue;
        }
        // --- regex literal ---
        if (c === "/" && before.regex) {
            let j = i + 1, cls = false, closed = false;
            for (; j < src.length; j++) {
                const d = src[j];
                if (d === "\\") { j++; continue; }
                if (d === "[") cls = true;
                else if (d === "]") cls = false;
                else if (d === "/" && !cls) { closed = true; break; }
                else if (d === "\n") break;
            }
            if (closed) { out += src.slice(i, j + 1); i = j + 1; before.literal(); continue; }
            // Unterminated → it was division after all; fall through and treat as ordinary code.
        }
        // --- quoted strings ---
        if (c === '"' || c === "'") {
            let j = i + 1;
            for (; j < src.length; j++) {
                if (src[j] === "\\") { j++; continue; }
                if (src[j] === c || src[j] === "\n") break;
            }
            out += src.slice(i, Math.min(j + 1, src.length)); i = j + 1; before.literal(); continue;
        }
        // --- template literals, which re-enter CODE inside ${ } ---
        if (c === "`") {
            let j = i + 1;
            out += "`";
            for (; j < src.length; j++) {
                if (src[j] === "\\") { out += src.slice(j, j + 2); j++; continue; }
                if (src[j] === "`") { out += "`"; j++; before.literal(); break; }
                if (src[j] === "$" && src[j + 1] === "{") { out += "${"; j += 2; before.interpolation(); break; }
                out += src[j];
            }
            i = j;
            continue;
        }
        if (c === "}" && before.inTemplate) {
            // Back into the template that opened this `${`.
            before.endInterpolation();
            out += "}";
            let j = i + 1;
            for (; j < src.length; j++) {
                if (src[j] === "\\") { out += src.slice(j, j + 2); j++; continue; }
                if (src[j] === "`") { out += "`"; j++; before.literal(); break; }
                if (src[j] === "$" && src[j + 1] === "{") { out += "${"; j += 2; before.interpolation(); break; }
                out += src[j];
            }
            i = j;
            continue;
        }
        // --- the macro itself ---
        if (c === "@") {
            REF.lastIndex = i;
            const m = REF.exec(src);
            if (m && m.index === i) {
                const start = out.length;
                out += `ml.dereference(${JSON.stringify(m[0])})`;
                expansions.push({ start, end: out.length, from: m[0] });
                i += m[0].length;
                before.literal();
                continue;
            }
        }
        // --- ordinary code, a word at a time ---
        WORD.lastIndex = i;
        const word = WORD.exec(src)?.[0];
        if (word) {
            before.word(word);
            out += word; i += word.length;
            continue;
        }
        if (c === "\n") before.line();
        else if (!/\s/.test(c)) before.punctuator(c);
        out += c; i++;
    }
    return { code: out, expansions };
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
