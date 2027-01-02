// A tiny, dependency-free interpreter for the READ-ONLY `exec` dialect — the
// stereotypical DOM surveys the agent writes constantly:
//
//   Array.from(document.querySelectorAll('input')).filter(el => …).map(el => ({…}))
//
// It walks an AST we parse ourselves and calls real methods by reflection, so
// (1) it is the whitelist — only the modeled dialect runs; (2) it NEVER compiles
// a string, so Trusted Types (`require-trusted-types-for 'script'`) is bypassed;
// (3) it is safe by MEDIATION — every property read is denylisted and every call
// is allowlisted to read/query/pure methods, so the auto-approved path can read
// the DOM and compute but call nothing with an effect. `window`/`fetch`/`Function`
// are never in scope and are unreachable through the object graph.
//
// Anything outside the dialect throws `NotInDialect`; any blocked access throws
// `Denied`; running out of steps throws `ResourceStop`, which is NOT a refusal: the caller returns it to the model as the
// call's error. Callers treat the first two as "fall back to the normal approval + eval path"
// — safe because the interpreter is side-effect-free, so a failed attempt does
// nothing observable. See docs/spec/READONLY_EXEC_SPEC.md.
//
// The evaluator is a GENERATOR: `yield`ing a value asks the driver to await it, so
// `await` works (the agent's own read-only `ml` introspection is async). There are two
// drivers — `runAsync` at the top level, and `runSync` for the arrows a host method
// invokes (`.map`/`.filter` call their callback synchronously, so an `await` in there
// can't be honoured and throws NotInDialect → the whole survey falls back to approval).
//
// This file is the ENTRY (`evalReadonly`) and re-exports the public names; the pieces live in readonly-exec/:
// limits.ts (refusals + halting bounds), read-script.ts (the reader), policy.ts (what may be read/called/built + the
// `ml` facade), print.ts (the print boundary) and evaluator.ts (the evaluator + its two drivers).
import { boundedLines } from "./agent/output-clip";
import type { CurrentSnapshot } from "./agent/current-context";   // a TYPE: erased, so it adds nothing at runtime
import { NotInDialect, Denied, NeedsPage, SURVEY_WAIT_MS } from "./readonly-exec/limits";
import { WaitClock } from "./readonly-exec/wait-clock";
import { lineExcerpt } from "./tools/exec-trace";
import { readScript } from "./readonly-exec/read-script";
import { DENIED_PROPS, ReadonlyRealm, mlFacade, tokenListBrand } from "./readonly-exec/policy";
import { PrintSwap, safeStr } from "./readonly-exec/print";
import { Evaluator, runAsync, type CellMeter, type GivenName } from "./readonly-exec/evaluator";
import { COPY_MAX, COPY_RUN_MAX, takeCopy, type NameCopy, type NoCopy } from "./readonly-exec/name-copy";

export { NotInDialect, Denied, NeedsPage, Stopped, WaitedOut, waitedOutText, SURVEY_WAIT_MS, ResourceStop, STOP_BOUND, STEP_BUDGET, MAX_COLLECTION, MAX_STORED_CELLS, MAX_STRING, MAX_CALL_DEPTH, PIPE_CHARS_PER_STEP, riskyRegex } from "./readonly-exec/limits";
export { ML_READONLY_METHODS } from "./readonly-exec/policy";
export { newCellMeter, type CellMeter } from "./readonly-exec/evaluator";
export type { ReadonlyRealm } from "./readonly-exec/policy";
export { ABRIDGE_OVER, describeSwaps } from "./readonly-exec/print";
export { evalPolicy, POLICY_STEPS } from "./readonly-exec/policy-realm";
export type { PolicyEffect, PolicyResult } from "./readonly-exec/policy-realm";
export type { PrintSwap } from "./readonly-exec/print";

/** A survey's part in the names that last across a run's execs (docs/spec/ONE_EXECUTOR.md section 9). */
export interface SurveyNames {
    /** The names it leaves, from the parse (js-names.ts): the script's top-level declarations. */
    declared: readonly string[];
    /** The earlier names it uses, each with its checked copy. */
    given: ReadonlyMap<string, GivenName>;
    /** The earlier names it may delete. */
    deletes: readonly string[];
    /** Filled when the script was answered, with a value or with its own error. A refused or stopped one leaves nothing. */
    left?: SurveyLeft;
}

/** What a survey left: new or changed values, names it declared (or changed) that have no copy and why, names it deleted. */
export interface SurveyLeft { put: Record<string, NameCopy>; not: Record<string, NoCopy>; deleted: string[] }

/** The names a survey left, read from its own frame and the kept one. */
function namesLeft(names: SurveyNames, top: Record<string, unknown>, kept: Record<string, unknown>, deleted: ReadonlySet<string>): SurveyLeft {
    // No prototype: a name may be `constructor`.
    const left: SurveyLeft = { put: Object.create(null), not: Object.create(null), deleted: [...deleted] };
    let room = COPY_RUN_MAX;
    const take = (name: string, value: unknown, was?: NameCopy): void => {
        const c = takeCopy(value, Math.min(COPY_MAX, room));
        room -= c.chars;
        if ("why" in c) left.not[name] = c.why;
        else if (!was || JSON.stringify(was) !== JSON.stringify(c.copy)) left.put[name] = c.copy;
    };
    // A declaration the script never reached has no binding in its frame.
    for (const name of names.declared) if (Object.hasOwn(top, name)) take(name, top[name]);
    // A read-only exec's name may have been changed in place, through any alias: compared, not tracked.
    for (const [name, g] of names.given) if (!g.home && Object.hasOwn(kept, name)) take(name, kept[name], g.copy);
    return left;
}

// -------------------------------------------------------------------- entry ---

/**
 * Evaluate a read-only survey. `document` and the read-only slice of `ml`
 * ({@link ML_READONLY_METHODS}, omitted when `ml` is absent) are the only host objects
 * injected; all other globals are this module's own (safe) intrinsics. Returns the
 * program value plus any captured console output. Rejects with NotInDialect / Denied on
 * anything outside the dialect or blocked — callers fall back to approval+eval.
 *
 * @param opts.checkpoint Called before the survey runs; returns a function that undoes whatever the survey changed
 *   through `answerFacade`. Called when the survey fails, so a fall-back to approval starts from where it began.
 * @param opts.stepBudget Overrides {@link STEP_BUDGET} — for tests, which exercise the same mechanism at a size that
 *   does not cost seconds per case.
 * @param opts.globals Plain data bound as root names (a watch's `inspector`). Copied, so the script's assignments stay
 *   in its copy; a name the environment already has (`document`, `ml`, `Math`…) or a denied one is skipped.
 * @param opts.asking Members of `ml` a survey is never given, whose reach puts the script to the person
 * @param opts.hidden Members of `ml` this run does not have, to the sentence a script reaching one gets
 *   (ml-member-tools.ts): left off the facade, and a runtime error rather than a refusal.
 * @param opts.onLog Called with each console line as it is printed, the SAME string that goes into `logs` (abridged by
 *   the print boundary), so a live view shows what the model will be given. A survey that is then refused has
 *   streamed lines from a run that did not happen: the caller must discard them (agent-loop.ts, `LiveOutput`).
 * @param opts.shell The run is offered `ml.sh` (the same condition as the prompt's shell clause): a budget trip then names running
 *   a script detached through it as a way on.
 * @param opts.signal The run's Stop. Once it aborts the script is not resumed again, at its next await or at once if
 *   it is awaiting, and the call throws {@link Stopped} (a refusal), after the checkpoint is restored.
 * @param opts.waitMs how long it waits, in all, for values of its own ({@link SURVEY_WAIT_MS} unless given); past it the call throws {@link WaitedOut}.
 */
export async function evalReadonly(code: string, doc: Document | null, ml?: unknown, answerFacade?: unknown,
    opts: { checkpoint?: () => () => void; stepBudget?: number; waitMs?: number; realm?: ReadonlyRealm; current?: CurrentSnapshot; onLog?: (line: string) => void; signal?: AbortSignal;
        globals?: Record<string, unknown>; hidden?: ReadonlyMap<string, string>; asking?: ReadonlySet<string>; shell?: boolean;
        /** Filled with what the cell spent, for its recorded facts (docs/spec/CELL_FACTS.md), whether it answers or throws. */
        meter?: CellMeter;
        /** The names earlier execs left and this one leaves. Absent: it has no part in them. */
        names?: SurveyNames } = {}): Promise<{ value: unknown; logs: string[]; dropped: number; reused: string[]; prints: { console: PrintSwap[]; value: PrintSwap[] } }> {
    const realm: ReadonlyRealm = opts.realm ?? "page";
    // Bounded (output-clip.ts): past OUTPUT_CEILING a line is counted, not kept. The step budget bounds the WORK, and a
    // string may be 10 million characters, so without this 200 prints of one were 1.8 GB held and then an
    // `Invalid string length` when joined.
    const capture = boundedLines();
    const logs = capture.lines;
    // Printed through the evaluator's print boundary once it exists (it abridges `ml.current.messages` rows).
    let printable: (v: unknown, swaps: PrintSwap[], where: string) => unknown = (v) => v;
    // What the print boundary changed, STRUCTURED. The caller writes the notes (`describeSwaps`), because only it knows
    // where it will cut the output: a note about a part the reader never received is noise.
    const prints: { console: PrintSwap[]; value: PrintSwap[] } = { console: [], value: [] };
    // A statement, not an expression: it returned `logs.push`'s count, so a survey ending in `console.log(…)` had the
    // VALUE 1 (seen in the ml.current demo) where JavaScript gives `undefined`.
    const rec = (...a: unknown[]): void => {
        let written = 0;   // a string is charged as it is printed; the rest, what it was written as
        const line = a.map((x, i) => {
            if (typeof x === "string") return x;
            const text = safeStr(printable(x, prints.console, a.length > 1 ? `console.log argument ${i + 1}` : "console.log"));
            written += text?.length ?? 0;
            return text;
        }).join(" ");
        ev.wrote(written);
        // Streamed only while kept, as an approved exec streams: past the ceiling the panel ends where the result does.
        if (capture.add(line)) opts.onLog?.(line);
    };
    const reused: string[] = [];   // ml.fetch cache hits — URLs this survey re-read from a prior approval
    // The pipe charges the step budget, which lives on the evaluator built below: the meter forwards to it once it exists.
    let charge: (steps: number) => void = () => {};
    let facade = mlFacade(ml, reused, answerFacade, { charge: (n) => charge(n) }, realm);
    // A member this run does not have is not on the facade, so `"answer" in ml` reads false as it would for any other.
    if (facade) for (const k of [...(opts.hidden?.keys() ?? []), ...(opts.asking ?? [])]) delete facade[k];
    if (!facade && opts.current) facade = Object.create(null);
    const root: Record<string, unknown> = Object.create(null);
    Object.assign(root, {
        Array, Object, JSON, Math, String, Number, Boolean, Promise, Date,
        parseInt, parseFloat, isNaN, isFinite, undefined, NaN, Infinity,
        console: { log: rec, info: rec, warn: rec, error: rec, debug: rec },
    });
    if (facade) root.ml = facade;
    if (realm === "worker") {
        // THE PAGE'S ROOTS ARE TRIPWIRES in the worker: the name exists, so `in` finds it, and READING it defers the
        // survey to the page. The worker has no DOM, and the page has no run context, so a survey that needs both
        // trips here and is refused there: it reaches the human whatever order it touches them in.
        for (const name of ["document", "getComputedStyle"])
            Object.defineProperty(root, name, { enumerable: true, get() { throw new NeedsPage(`'${name}' is the page's`); } });
    } else {
        root.document = doc;
        // getComputedStyle bound to the view (never exposed itself, so calling it can't hand back `window`).
        // Its CSSStyleDeclaration reads are mediated like any other object; the walk-back to window is denied.
        const view = doc?.defaultView;
        if (view && typeof view.getComputedStyle === "function") root.getComputedStyle = view.getComputedStyle.bind(view);
    }
    // CALLER-BOUND DATA (a watch's `inspector`): plain data under a name of its own, COPIED, so a script that assigns into
    // it changes its copy and never the caller's, nor the next script's. A name the environment already has is not the
    // caller's to replace, and one that is not an identifier could not be written anyway: both are skipped.
    for (const [name, v] of Object.entries(opts.globals ?? {}))
        if (/^[A-Za-z_$][\w$]*$/.test(name) && !(name in root) && !DENIED_PROPS.has(name)) root[name] = structuredClone(v);
    const ast = readScript(code);
    // THE SCRIPT GETS ITS OWN FRAME over the host's. `root` is where `document`, `ml` and `Math` live and it has a
    // null prototype, which is what marks a name as the environment's rather than the script's — so the script
    // must not declare INTO it, or its own top-level `let` would be indistinguishable from `document` and could
    // not be assigned to. (Shadowing a host name is then possible and harmless: `const document = …` writes to
    // the child, the host binding is untouched, and nothing outside the evaluator can see either.)
    // A FAILED ATTEMPT LEAVES NOTHING BEHIND. That is what makes trying the interpreter first safe, and `ml.answer`
    // is the one thing a survey can change: an add before a fall-back would outlive it, and the human would then be
    // asked to approve a script whose first half had already run. The caller's checkpoint restores it.
    const restore = opts.checkpoint?.();
    const ev = new Evaluator(facade, opts.stepBudget, realm);
    // The realm's OWN bound getComputedStyle, by identity: a script's `const getComputedStyle = …` shadows the NAME in its frame, never this.
    if (realm !== "worker" && typeof root.getComputedStyle === "function") ev.ownGetComputedStyle = root.getComputedStyle as Function;
    // The DOMTokenList brand: this realm's own, or (only where this realm has none) the document's, read before the script runs.
    if (realm !== "worker") ev.isTokenList = tokenListBrand(doc?.defaultView);
    const kept: Record<string, unknown> = opts.names ? ev.bindKept(root, opts.names.given, opts.names.deletes) : root;
    const top: Record<string, unknown> = Object.create(kept);
    const leave = (): void => { if (opts.names) opts.names.left = namesLeft(opts.names, top, kept, ev.keptDeleted); };
    if (opts.hidden) ev.hidden = opts.hidden;
    if (opts.asking) ev.asking = opts.asking;
    if (opts.shell) ev.shell = true;
    if (opts.meter) ev.meter = opts.meter;
    const clock = ev.waiting = new WaitClock(opts.waitMs ?? SURVEY_WAIT_MS);
    charge = (n) => ev.spend(n);
    if (opts.current && facade) facade.current = ev.adoptCurrent(opts.current);
    printable = (v, swaps, where) => ev.printable(v, swaps, where);
    try {
        const value = ev.listed(await runAsync(ev.eval(ast, top), clock, opts.signal));
        // Every caller serialises the value (formatReadonlyExec, a watch, the console), outside any budget: one that would
        // expand without bound is refused here, once, for all of them.
        ev.checkExpands(value);
        leave();
        return { value: ev.printable(value, prints.value, "the returned value"), logs, dropped: capture.dropped, reused, prints };
    } catch (e) {
        restore?.();
        if (!(e instanceof NotInDialect) && !(e instanceof Denied)) leave();
        // WHERE it threw, for a RUNTIME error. A refusal is about the script's shape and needs no line; a
        // throw is about one statement, and "line 4" is the difference between a targeted fix and a rewrite
        // — which the model used to get for free, because a throwing survey escalated and the approved path
        // read the line off a real stack. It is answered here now, so the line has to come from here.
        // A ResourceStop is reported WITH its line, like a runtime error: where the budget ran out is deterministic.
        if (!(e instanceof NotInDialect) && !(e instanceof Denied) && e instanceof Error && ev.line) {
            (e as Error & { mlLine?: number }).mlLine = ev.line;
            // On a long line, the piece of it that threw (exec-trace.ts, `lineExcerpt`): a model reads tokens, so
            // a column would not tell it where; the code around the spot does.
            if (ev.failAt >= 0) {
                const start = code.lastIndexOf("\n", ev.failAt - 1) + 1, end = code.indexOf("\n", ev.failAt);
                const piece = lineExcerpt(code.slice(start, end < 0 ? code.length : end), ev.failAt - start + 1);
                if (piece) (e as Error & { mlExcerpt?: string }).mlExcerpt = piece;
            }
        }
        throw e;
    } finally {
        if (opts.meter) opts.meter.steps = { used: ev.stepsSpent(), budget: ev.stepBudget() };
    }
}
