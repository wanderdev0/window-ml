// limits.ts — the read-only exec dialect's refusals (`NotInDialect`, `Denied`, `NeedsPage`) and its halting bounds:
// the step budget, the size caps, the call depth, and the regex backtracking check.

/** What a refusal says about itself, for the cell's recorded facts (docs/spec/CELL_FACTS.md): the first refused name as the
 *  source spells it (`while`, `select`, `Function`), and `budget` when a step budget or a size cap tripped, with the
 *  cap's name. Never read by a decision, and never its message text: a reader takes these fields or nothing. */
export interface RefusalFacts { name?: string; budget?: boolean }

/** The script uses a shape outside the dialect: the caller falls back to the human approval path. */
export class NotInDialect extends Error {
    /** The refused name, or the tripped cap's, when the thrower knows it. */
    readonly refusedName?: string;
    /** A step budget or a size cap tripped, rather than a construct being refused. */
    readonly budget?: boolean;
    constructor(message?: string, facts?: RefusalFacts) {
        super(message);
        if (facts?.name !== undefined) this.refusedName = facts.name;
        if (facts?.budget) this.budget = true;
    }
}

/** The script reached for something the dialect refuses (a denied property, an effectful call): falls back to approval. */
export class Denied extends Error {
    /** The refused name, when the thrower knows it. */
    readonly refusedName?: string;
    constructor(message?: string, facts?: Pick<RefusalFacts, "name">) {
        super(message);
        if (facts?.name !== undefined) this.refusedName = facts.name;
    }
}

/** The survey reached for the PAGE while being evaluated in the worker, which has none. Not a refusal of the script:
 *  the caller retries it on the page, where it has a DOM and no run context. A subclass of {@link NotInDialect} on
 *  purpose, so it inherits every guarantee a refusal has: a script's `try/catch` cannot swallow it, the evaluator
 *  rolls back on it, and a caller that does not know this class treats it as a refusal and asks the human, which is
 *  the safe reading. */
export class NeedsPage extends NotInDialect {}

/** The run was STOPPED while the survey ran (the person pressed Stop): the driver stops resuming the script, so no
 *  later statement of it runs, its own `finally` included. A {@link NotInDialect} for the same reasons as
 *  {@link NeedsPage}: uncatchable by the script, rolled back, and read by any caller that does not know it as a refusal,
 *  which on a run that was NOT stopped (a page forging the stop) asks the human. */
export class Stopped extends NotInDialect {}

/** How long a survey waits, in all, for values of its own: one figure for the worker, the page and a page-built run. The
 *  time an `ml` call takes is not counted (docs/dev/readonly-exec.md, "Halting"). */
export const SURVEY_WAIT_MS = 120_000;

/** What a survey that spent its waiting time did, in words: the figure is the limit it had. */
export const waitedOutText = (ms: number): string => `waited ${ms / 1000} s in all for values that did not arrive`;

/** The survey spent its waiting time: the driver stops resuming the script, as for {@link Stopped}, and the call asks the person. */
export class WaitedOut extends NotInDialect {
    /** @param ms the time it had, in all */
    constructor(ms: number) { super(`the script ${waitedOutText(ms)}`, { name: "await" }); }
}

/** Why a script was stopped by a RESOURCE bound, which is not a refusal. `steps`: the step budget is spent; `steps-left`:
 *  a step that would not fit in what is left of it; `string` and `collection`: a value over {@link MAX_STRING} or
 *  {@link MAX_COLLECTION}; `expanded` and `expanded-chars`: a walk over {@link MAX_EXPANDED} or {@link MAX_EXPANDED_CHARS};
 *  `cells`: {@link MAX_STORED_CELLS}; `depth`: {@link MAX_CALL_DEPTH}; `loop`: a loop that could not end, found when parsed. */
export type StopKind = "steps" | "steps-left" | "string" | "collection" | "expanded" | "expanded-chars" | "cells" | "depth" | "loop";

/** Each stop's bound, by the name a cell's recorded facts give it (`stopped.name`, docs/spec/CELL_FACTS.md): the names
 *  the same bounds carried as refusals before #2136, so a series across it can be rebuilt. `loop` is the halting check. */
export const STOP_BOUND: Readonly<Record<StopKind, string>> = {
    steps: "STEP_BUDGET", "steps-left": "STEP_BUDGET", string: "MAX_STRING", collection: "MAX_COLLECTION",
    expanded: "MAX_EXPANDED", "expanded-chars": "MAX_EXPANDED_CHARS", cells: "MAX_STORED_CELLS", depth: "MAX_CALL_DEPTH",
    loop: "LOOP_WITHOUT_EXIT",
};

/** The script was stopped by a resource bound (the step budget, a size cap, the call depth) or found to be a loop that
 *  cannot end. NOT a {@link NotInDialect}, on purpose: that class sends the script to a person, and asking one about
 *  work that does not end, or about a value too big, is the wrong question (docs/dev/readonly-exec.md, "Halting", ruling
 *  104). A caller that does not know this class reads it as the script's own error and returns the message to the
 *  model, which is the right default. Uncatchable by the script (the evaluator's `try` lets it through, as it does a
 *  refusal), and it leaves nothing behind: the evaluator is rolled back as for any failed attempt. Each text names the
 *  bound with its figure, that nothing the script computed, printed or added was kept, and the way on; none of it depends
 *  on anything but the bound, so the same script stops at the same step with the same words. */
export class ResourceStop extends Error {
    /** @param kind which bound
     *  @param o `budget` the steps allowed (steps kinds), `left` what was left when a step would not fit (`steps-left`),
     *    `stage` the `ml.pipe` stage that built too big a string (kind `string` only); `shell` the run is offered `ml.sh`, so the way on may name running a script detached through it (steps kinds only) */
    constructor(readonly kind: StopKind, o: { budget?: number; left?: number; shell?: boolean; stage?: string } = {}) {
        super(stopText(kind, o));
        this.name = "ResourceStop";
    }
}

const num = (n: number): string => n.toLocaleString("en-US");
const KEPT = "and nothing it computed, printed or added was kept";
function stopText(kind: StopKind, o: { budget?: number; left?: number; shell?: boolean; stage?: string }): string {
    switch (kind) {
        case "steps":
        case "steps-left": {
            const cause = kind === "steps" ? `the script used its whole step budget (${num(o.budget ?? 0)} steps)`
                : `the script reached a step that needs more than the ${num(Math.max(0, o.left ?? 0))} steps left of its ${num(o.budget ?? 0)}-step budget`;
            return `Stopped: ${cause} ${KEPT}. Bound the loop or narrow the work${o.shell ? "; for a long computation, run a script detached through ml.sh" : ""}.`;
        }
        case "string": return `Stopped: the script built a string of over ${num(MAX_STRING)} characters${o.stage ? ` in the ${o.stage} stage` : ""}, the most one step may hold, ${KEPT}. Narrow the selection or work in pieces.`;
        case "collection": return `Stopped: the script built an array, set or map of over ${num(MAX_COLLECTION)} elements, the most one step may hold, ${KEPT}. Narrow the selection or work in pieces.`;
        case "expanded": return `Stopped: the script used a value that expands to over ${num(MAX_EXPANDED)} parts (an array holding the same array twice counts it twice), the most one step may walk, ${KEPT}. Narrow the selection or work in pieces.`;
        case "expanded-chars": return `Stopped: the script used a value whose strings expand to over ${num(MAX_EXPANDED_CHARS)} characters, the most one step may walk, ${KEPT}. Narrow the selection or work in pieces.`;
        case "cells": return `Stopped: the script read over ${num(MAX_STORED_CELLS)} cells of stored tables, the most one script may read, ${KEPT}. Read fewer rows or columns, or work in pieces.`;
        case "depth": return `Stopped: the script's own functions nested past the depth limit (${MAX_CALL_DEPTH} calls) ${KEPT}. Write the recursion as a loop.`;
        case "loop": return "Not run: the loop has no test, or one that is always true, and no `return` or `break` in its body, so it never ends. Add one, or give it a test that can turn false.";
    }
}

// HALTING. Two properties, deliberately kept apart (docs/dev/readonly-exec.md, "Halting"):
//
//   A. HALTS WITHIN THE BUDGET, a property of the language. Every evaluated node and iterated element spends a step
//      from a counter no script can read or reset, so every run ends within STEP_BUDGET steps, `while` included
//      (ruling 104). A loop whose test is constant-true and whose body has no exit is refused before it runs
//      (read-script.ts); a collection still cannot change while it is being iterated, and calls nest at most
//      MAX_CALL_DEPTH deep. Running out of steps is a {@link ResourceStop}, an error the model reads.
//   B. BOUNDED COST, a resource policy. A script that halts can still take very long. The step budget and the size
//      caps below stop it instead of freezing the page's main thread (each with a {@link ResourceStop}, an error the model reads, not a question to the person), a regex that could
//      backtrack exponentially (one host call, unbounded) is refused before it runs, and every regex SEARCH is priced
//      on its input before it runs (regex-cost.ts), since one quantifier is enough to make it quadratic. A step is only a fair unit if
//      no single step does unbounded work, so a host call is also charged for the size of what it scans or expands
//      (HOST_CHARS_PER_STEP, HOST_SCAN_CHARS_PER_STEP, HOST_SCAN_ELEMENTS_PER_STEP, HOST_COPY_ELEMENTS_PER_STEP,
//      HOST_HASH_ELEMENTS_PER_STEP, HOST_NAMED_ELEMENTS_PER_STEP, EXPANDED_PARTS_PER_STEP), and a value that would expand past
//      MAX_EXPANDED parts is refused before anything expands it.

/** Evaluation steps one survey may take: every AST node evaluated and every element iterated costs one. Measured at
 *  about 3.2 million steps a second (M-series laptop), so a runaway of its own code holds the page's main thread for about a second and one
 *  of host calls for under ten (an expectation, held by tests/readonly-charges.test.mjs), while a filter-and-map survey over 20,000 table rows uses 207k steps, 7% of it. Deterministic: the same script on
 *  the same page always gets the same answer. */
export const STEP_BUDGET = 3_000_000;

/** The largest array, Set or Map one step may produce. A single host call (`Array(n).join()`, `concat`, `Array.from
 *  ({ length })`) does O(n) work without the budget seeing it, so its size is what bounds its cost. */
export const MAX_COLLECTION = 1_000_000;

/** The most cells one script may read out of STORED tables in total (each read is a request over the whole table). */
export const MAX_STORED_CELLS = 5_000_000;

/** The most characters one survey may send to `ml.embed`, across its calls. The one survey member that makes a live
 *  model call: the step budget measures the interpreter's time, and an embed's is the embedding server's, so its
 *  wall time is bounded by this and {@link EMBED_SURVEY_CALLS} instead (measured: notebooks/readonly/embed-cost.ipynb). */
export const EMBED_SURVEY_CHARS = 500_000;

/** The most `ml.embed` calls one survey may make: each is a round trip, whatever it carries, so a loop of one-input
 *  calls is bounded by its count rather than its characters. Batch instead (`ml.embed([a, b, c])`). */
export const EMBED_SURVEY_CALLS = 32;

/** The most strings one `ml.embed` call may carry (the server embeds a batch in one request). */
export const EMBED_CALL_INPUTS = 512;

/** The longest string one step may produce, for the same reason (`repeat`, `padStart`, doubling by `+`). */
export const MAX_STRING = 10_000_000;

/** How deep calls may nest. Recursion is allowed, the way `ml.range` allows a loop: bounded. Deep enough to walk
 *  any real DOM or JSON tree. The engine's own stack limit can end a runaway recursion first, as a RangeError a script's
 *  `catch` can catch; the step budget ends the script either way. */
export const MAX_CALL_DEPTH = 256;

/** Characters of pipe INPUT that cost one step. `ml.pipe` is one host call doing work proportional to its input, which
 *  the step budget never sees, so each stage is charged for what it reads. Measured (M-series laptop, 1 MB of mixed
 *  config and prose lines): `sort` is the slowest stage at ~200M chars/s, `sed` 260M, `grep -E` 510M, `head` 2.7G.
 *  At ~3.2M steps/s that makes 64 chars a step for the slowest, so a whole budget spent on pipes is about a second of
 *  sorting, the same bound the budget sets on everything else, and every faster stage is charged MORE than it costs. */
export const PIPE_CHARS_PER_STEP = 64;

/** Characters a host call BUILDS from that cost one step: case mapping, `split`, `replace`, `match`, `padStart`,
 *  `concat`, `JSON.parse`. A step was priced as if every one cost about the same, and such a method on a 10-million-
 *  character string is milliseconds in one step: a loop of them ran for hours inside the budget. Measured (Node 22, 200k
 *  characters, at 3.2M steps a second): `split(" ")` 88 characters a step, `toUpperCase` 133, `replaceAll` 141, `match`
 *  148; so 64, the pipe's rate. */
export const HOST_CHARS_PER_STEP = 64;

/** Characters a host call only SCANS, HASHES or COMPARES that cost one step: `includes`, `indexOf`, `search`,
 *  `localeCompare`, `normalize`, a Set or Map key, a property key, a comparison or numeric coercion of a string, and a
 *  fixed-slice read of a long one (which flattens a string built by `+` first). Measured: `includes` 673 characters a
 *  step, `normalize` 336, `localeCompare` 442, hashing an 8M-character rope about 500. */
export const HOST_SCAN_CHARS_PER_STEP = 256;
/**
 * How many characters of a string PRINTED one step pays for. Several strings in one call are joined, which copies them: 14
 * million characters took about 0.7 ms (`notebooks/readonly/op-cost.ipynb`); past the output ceiling the line is only counted
 * (output-clip.ts). A survey that prints far too much is to finish and be told so, not be stopped.
 */
export const HOST_PRINT_CHARS_PER_STEP = 16_384;

/** What one `ml.tasks.tail` costs read-only code, whatever it answers: each may ask the process host, which the steps of a
 *  loop around it would not bound. {@link STEP_BUDGET} divided by it is the most one script makes. Its text is bounded, so it needs no charge of its own here. */
export const TASK_TAIL_STEPS = 30_000;

/** What one `ml.vars` call costs read-only code besides the size of its value: each reads the run's names from the store and
 *  the session's secrets, whose time no step counts. {@link STEP_BUDGET} divided by it is the most one script makes. */
export const VARS_CALL_STEPS = 5_000;

/** What one request of `ml.fs` to the reader costs read-only code, taken before it is sent: a `stat`, an open, one range of a
 *  file, or one page of a folder's names. A member makes several (`readFile` opens, then reads by 512 KiB), and a recursive
 *  listing at least one a folder. {@link STEP_BUDGET} divided by it is the most one script makes. */
export const FS_CALL_STEPS = 5_000;
/** What one page of a folder's names costs instead: up to 500 entries, each looked up and asked of the hide rules. Taken whole before the
 *  page is asked for; what a shorter page did not use is given back. */
export const FS_PAGE_STEPS = 50_000;
/** What one `ml.fs.statfs` costs instead: it adds up every file the session holds. */
export const FS_SPACE_STEPS = 30_000;
/** Bytes of a file per step of read-only code, the whole file charged at its open, before its first byte is asked for. */
export const FS_BYTES_PER_STEP = 64;
/** What one `ml.view.compile` costs read-only code, charged before it runs: this many steps a character of its template, and
 *  the value it binds at {@link HOST_CHARS_PER_STEP}. A compile's work grows with both, inside one host call no step counts.
 *  Measured (Node 24, M-series laptop): the slowest template of 8,000 characters over the largest values took 91 ms, about
 *  290,000 steps' time at 3.2M steps a second, so 40 a character covers it. */
export const VIEW_STEPS_PER_TEMPLATE_CHAR = 40;
/** The steps of a compile whatever its size: resolving the handle and reading the session's registered forms. */
export const VIEW_COMPILE_STEPS = 500;
/** The most `ml.view.compile` calls one survey makes, refused ones counted: what an approved exec may send the worker
 *  (`ISO_ASK_MAX`, sw/iso-channel.ts). Past it the script is put to the person whole, never answered in part. */
export const VIEW_SURVEY_CALLS = 256;

/** A fixed-slice read (`charAt`, `slice`, `startsWith`) is O(1) on a flat string, so a receiver up to this long is not
 *  charged. A longer one may be a rope that the read flattens, so it pays {@link HOST_SCAN_CHARS_PER_STEP}: an indexed
 *  loop over a longer text costs its length per read, the price of the rope being invisible from the script. */
export const FIXED_SLICE_FREE_CHARS = 16_384;

/** Array elements a host call SCANS that cost one step (`indexOf`, `includes`, `lastIndexOf`). Measured: `indexOf` over
 *  100k strings 495 a step, over 20k objects 832. */
export const HOST_SCAN_ELEMENTS_PER_STEP = 256;

/** Array elements a host call COPIES or MOVES that cost one step: every new array a host call returns (`slice`,
 *  `concat`, `map`, `split`), `reverse`, `fill`, `shift`/`unshift`/`splice`, a one-level read of an argument
 *  that copies it (`Array.from`), a destructured iterable. Measured: `concat` 262 to 390 a step, `slice`
 *  528. */
export const HOST_COPY_ELEMENTS_PER_STEP = 128;

/** Elements a host call HASHES into a collection, or reads out of a Map as pairs, that cost one step: `new Set(x)`,
 *  `new Map(x)`, `Array.from(map)`, and the cells of a table that one of its methods builds anew. Measured: `new Set` over
 *  100k objects 0.04 microseconds an element, `new Map(map)` 0.08, a table's `copy` 0.07 a cell, against about 0.4 for a
 *  step. */
export const HOST_HASH_ELEMENTS_PER_STEP = 32;

/** Elements a host call reads BY NAME, or makes an object for, that cost one step: `Object.keys`, `values` and `entries` of
 *  any value, a `[key, value]` pair each (`entries`), a promise each (`Promise.all`). `Object.assign`, `values`, `entries`
 *  and `allSettled` do two such things for each, so they pay twice. Measured: `Object.entries` of 100k string keys 0.18
 *  microseconds a key, `Object.assign` 0.52, `Promise.allSettled` 0.3 an element. */
export const HOST_NAMED_ELEMENTS_PER_STEP = 8;

/** Parts (array elements, object members) a value EXPANDS to that cost one step when a host call or a coercion walks
 *  it whole: `JSON.stringify`, `flat`, `join`, a default `sort`, and every coercion of an array to a string (which is
 *  `join` again). Charged at a quarter of the scanning rate, since the dialect walks the value itself to count it. */
export const EXPANDED_PARTS_PER_STEP = 16;

/** The most parts one value may expand to. An array that SHARES its parts expands to far more than it holds: forty
 *  lines of `d = [d, d]` build 2^40 leaves out of forty arrays, and `String(d)` at depth 24 took 3 s in one host call,
 *  doubling per level. So before anything expands a value, the dialect walks it counting each part as often as it would
 *  be visited, and over this the survey goes to the person. Five million is a 200,000-row table twenty-five wide. */
export const MAX_EXPANDED = 5_000_000;

/** The most characters the strings of one expanded value may hold, counted per visit like the parts: past it, what
 *  expands it (a stringify, a join, the caller's serialisation of the result) builds more than a string can hold. */
export const MAX_EXPANDED_CHARS = 100_000_000;

/** A regex that can backtrack exponentially: a REPEATED group that itself contains a quantifier or an alternation
 *  (`(a+)+`, `(\w+\s?)*`, `(a|a)+`). V8 has no match timeout, so one `.test()` of such a pattern on a 40-character
 *  string runs for hours in a single host call, where no budget can reach it. Conservative by design: a refused
 *  pattern goes to the human, and `(?:x|y)+` is refused along with the dangerous ones. An EXACT count (`\d{3}`) is not
 *  a quantifier inside a group: it repeats a fixed-width piece a fixed number of times and opens no choice, so
 *  `(\d{3})+` passes, while an exact count of a group that has a choice in it (`(a+){20}`, `(a|ab){30}`) is refused,
 *  since its choices multiply by the count. Returns why, or null. */
export function riskyRegex(source: string): string | null {
    // One frame per open group: whether a quantifier or `|` appears anywhere inside it.
    const stack: { quant: boolean; alt: boolean }[] = [];
    // What repeats the atom ending before `i`: "var" for a count that can vary (`*`, `+`, `{2,}`, `{0,1}`), "exact"
    // for `{n}` or `{n,n}` with n > 1, null for none (or `{0}`, `{1}`, which repeat nothing).
    const repeatAt = (s: string, i: number): "var" | "exact" | null => {
        const c = s[i];
        if (c === "*" || c === "+") return "var";
        if (c !== "{") return null;
        const m = /^\{(\d+)(,(\d*))?\}/.exec(s.slice(i));
        if (!m) return null;
        if (m[2] !== undefined && (m[3] === "" || Number(m[3]) !== Number(m[1]))) return "var";
        return Number(m[1]) > 1 ? "exact" : null;
    };
    const mark = (k: "quant" | "alt") => { for (const f of stack) f[k] = true; };
    for (let i = 0; i < source.length; i++) {
        const c = source[i];
        if (c === "\\") { i++; continue; }
        if (c === "[") {   // a class is one atom: skip to its close
            for (i++; i < source.length && source[i] !== "]"; i++) if (source[i] === "\\") i++;
            continue;
        }
        if (c === "(") {
            stack.push({ quant: false, alt: false });
            // A group's own prefix (`?:`, `?=`, `?!`, `?<=`, `?<!`, `?<name>`) is syntax, not a quantifier.
            if (source[i + 1] === "?") {
                if (source[i + 2] === "<" && source[i + 3] !== "=" && source[i + 3] !== "!") i = source.indexOf(">", i);
                else i += source[i + 2] === "<" ? 3 : 2;
                if (i < 0) return null;
            }
            continue;
        }
        if (c === "|") { mark("alt"); continue; }
        if (c === ")") {
            const g = stack.pop();
            const r = repeatAt(source, i + 1);
            if (g && r && (g.quant || g.alt))
                return g.quant ? "a repeated group that contains a quantifier" : "a repeated group that contains an alternation";
            if (g && r === "var") mark("quant");
            continue;
        }
        if (repeatAt(source, i) === "var" || c === "?") mark("quant");
    }
    return null;
}
