// sw-readonly.ts — evaluating a read-only `exec` survey in the SERVICE WORKER, where the run's own context
// (`ml.current`, `@tool:` pointers) can be read without it ever entering the page.
//
// A delegated `exec` used to be evaluated in the page's main world, so anything it read about the run — another
// origin's content, the system prompt, a credentialed fetch's body — landed in a realm a hostile page controls, and a
// read-only survey AUTO-APPROVES, so a prompt-injected one would hand it over with no human asked. The fix is two
// realms with DISJOINT capabilities (docs/spec/CURRENT_CONTEXT.md, docs/spec/SITE_ACCESS.md slice 2):
//
//   worker: the run's context, and no page. Reaching for the page (`document`, `ml.queryAll`, `ml.answer`, …) raises
//           NeedsPage, and nothing is left behind.
//   page:   the DOM, and no run context.
//
// The host tries the worker FIRST and delegates to the page only on NeedsPage. A survey needing both trips here and is
// refused there, so it reaches the human whatever order it touches things in, and no lexical guess about the script
// decides anything: an alias (`const m = ml; m.current`) cannot add a capability a realm does not have.
//
// The call site is the host's `tryReadonly` (sw-run-host.ts), which hands it the run's `ml.current` and a read-only `ml`
// with the run's pointers (worker-readonly-ml.ts), and records where each survey went in the execution log.

import { evalReadonly, WaitedOut, NeedsPage, NotInDialect, Denied, ResourceStop, STOP_BOUND, newCellMeter, type CellMeter, type SurveyNames } from "../readonly-exec";
import type { CellNote } from "../agent/cell-facts";
import { execIn, execSource } from "./exec-source";
import { formatReadonlyExec } from "../agent/approval";
import { descriptorFor } from "../tools/render-descriptor";
import { outputCapEscalated } from "../contract/contract-pointers";
import { errText, type RawCut } from "../dom/dom";
import type { CurrentSnapshot } from "../agent/current-context";
import type { MlTool } from "../contract/contract-agent";
import type { RenderDescriptor } from "../contract/contract-render";
import type { LiveOutput } from "../agent/agent-loop";
import { surveyWhere } from "../tools/exec-trace";
import { fetchFieldHint } from "../ml/fetch-field-hint";

/** What the worker holds for one run, handed in by the host so this module stays testable without one. */
export interface WorkerReadonlyDeps {
    /** The run's context at this instant (the loop's `contextSink`). Called only when the script mentions `current`,
     *  so a survey that never reads it copies nothing. */
    current?: () => CurrentSnapshot;
    /** The read-only `ml` members the worker can answer (`config`, `models`, `ps`, `info`, `pipe`, …). A member it
     *  does not carry defers the survey to the page rather than failing it. That includes `dereference` when the
     *  host has no pointer store for the run, and the page leg refuses pointer reads, so such a survey reaches the
     *  human. */
    ml?: Record<string, unknown>;
    /** Members of `ml` this run does not have, to the sentence a script reaching one reads (`hiddenMlMembers`). */
    hidden?: ReadonlyMap<string, string>;
    /** Members of `ml` only an approved exec is given: a survey that reaches one is put to the person. */
    asking?: ReadonlySet<string>;
    /** The run's Stop: the survey is not resumed after it aborts (`evalReadonly`'s `signal`). */
    signal?: AbortSignal;
    /** The run's `exec` tool, whose `render` draws the step's In. Absent: the same code view the page's `exec` draws
     *  (`execIn`), so a step answered here looks like one answered there. */
    tool?: MlTool;
    /** The call's live output (the loop's `LiveOutput`): console lines stream into it as they print, after a short
     *  hold (`WORKER_STREAM_HOLD_MS`). On `needs-page`, `refused` and a budget trip it is taken back here, so the page's retry, or the
     *  approved run, streams from empty. */
    live?: LiveOutput;
    /** The worker built the run: an unquoted JSX template in the script is read as a string (exec-source.ts). */
    byWorker?: boolean;
    /** The run is offered `ml.sh` (the prompt's shell clause: the run's `shell`, set from `shellOffered` at its start): a budget trip names it. */
    shell?: boolean;
    /** Where the scrub after the call would cut each clip of the result (sw-scrub.ts `cutSnapshot`): absent, the clips
     *  cut at their caps. */
    cut?: RawCut;
    /** The names earlier execs left and this one leaves; its `left` is filled when the script was answered. */
    names?: SurveyNames;
}

/** The outcome. `answered`: auto-approved, with the result the page path would have produced. `needs-page`: delegate
 *  it to the page as before. `refused`: out of dialect, so it goes to the human gate (`refusal`: the dialect's refusal, said
 *  to the model only by a run with no tab, which has no gate to go to; `waited`: it spent its waiting time). A script that ran out of steps is `answered`, with the
 *  trip as its error result: asking a person about work that does not end is the wrong question. */
export type WorkerReadonlyOutcome =
    | { kind: "answered"; result: string; renderIn?: RenderDescriptor; renderOut?: RenderDescriptor; cell?: CellNote }
    | { kind: "needs-page" }
    | { kind: "refused"; cell?: CellNote; refusal?: string; waited?: true };

/**
 * What the worker's meter saw of a survey, as the cell's note (docs/spec/CELL_FACTS.md): the step meter, each host
 * function's row and each `ml` member called; for a refusal its kind and the name it gave, and for a stop the bound's name.
 * @param m the meter the evaluation filled
 * @param e the refusal or the stop, when it was one
 * @returns the note
 */
function noteOf(m: CellMeter, e?: NotInDialect | Denied | ResourceStop): CellNote {
    const note: CellNote = { realm: "worker" };
    if (m.steps) note.steps = m.steps;
    note.lifted = [...m.lifted].map(([name, r]) => ({ name, calls: r.calls, charged: r.charged }));
    note.wire = [...m.wire].map(([member, calls]) => ({ member, calls }));
    if (e instanceof ResourceStop) note.stopped = { kind: "budget", name: STOP_BOUND[e.kind] };
    else if (e) {
        const kind = e instanceof WaitedOut ? "waited" : e instanceof Denied ? "denied" : e.budget ? "budget" : "not-in-dialect";
        note.why = e.refusedName !== undefined && kind !== "waited" ? { kind, name: e.refusedName } : { kind };
    }
    return note;
}

/** How long the worker holds a survey's first lines before streaming them. A survey that defers to the page does so at
 *  its first page reach, almost always within this, and the page then prints the same lines again: shown and taken
 *  back here, they would flicker. A survey still running after it is waiting on something, and streams from then on. */
export const WORKER_STREAM_HOLD_MS = 120;

/** The call's live output, held for {@link WORKER_STREAM_HOLD_MS} before it streams: `settle` sends what is held,
 *  `drop` takes back what was shown (nothing, when nothing was). */
function heldLive(live: LiveOutput | undefined): { push: (line: string) => void; settle: () => void; drop: () => void } | null {
    if (!live) return null;
    let held: [string, number][] | null = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (!held) return;
        const lines = held; held = null;
        for (const [text, ts] of lines) live.push(text, ts);
    };
    return {
        push: (line) => {
            if (!held) { live.push(line + "\n", Date.now()); return; }
            held.push([line + "\n", Date.now()]);
            timer ??= setTimeout(flush, WORKER_STREAM_HOLD_MS);
        },
        settle: flush,
        drop: () => {
            if (timer !== undefined) clearTimeout(timer);
            if (held) { held = null; return; }   // nothing was shown, so there is nothing to take back
            live.discard();
        },
    };
}

/** Evaluate one `exec` call's script in the worker. */
export async function evalReadonlyInWorker(args: Record<string, unknown>, deps: WorkerReadonlyDeps): Promise<WorkerReadonlyOutcome> {
    if (typeof args.js !== "string") return { kind: "refused", cell: { realm: "worker", why: { kind: "argument", name: "js" } }, refusal: "\"js\" must be a string" };
    const codeIn = execIn(args.js, !!deps.byWorker);
    // A raised output cap is a request the human has to grant, wherever the script would run.
    if (outputCapEscalated("exec", args)) return { kind: "refused", cell: { realm: "worker", why: { kind: "argument", name: "maxChars" } }, refusal: "a raised output cap (`maxChars`) is the person's to grant" };
    // `@tool:` is not JavaScript, so the macro expands it to `ml.dereference(…)` before the tokenizer sees it.
    const { code } = execSource(args.js, !!deps.byWorker);
    // The snapshot is a copy of the whole context, so it is made only for a script that says `current`. A cost
    // decision, never a security one: a script that reaches `current` without the word (a computed key) finds no
    // such member, which in the worker defers to the page, where there is none either, so it reaches the human.
    const current = deps.current && /\bcurrent\b/.test(code) ? deps.current() : undefined;
    const out = heldLive(deps.live);
    const meter = newCellMeter();
    try {
        const ro = await evalReadonly(code, null, deps.ml ?? {}, undefined, { realm: "worker", current,
            onLog: out ? out.push : undefined, signal: deps.signal, meter, ...(deps.hidden ? { hidden: deps.hidden } : {}), ...(deps.asking ? { asking: deps.asking } : {}), ...(deps.shell ? { shell: true } : {}), ...(deps.names ? { names: deps.names } : {}) });
        out?.settle();
        const { result, render } = formatReadonlyExec(ro.value, ro.logs, ro.prints, ro.dropped, args.maxChars, undefined, deps.cut);
        const { in: renderIn, out: renderOut } = descriptorFor(deps.tool, { result, render, ...(deps.tool ? {} : { renderIn: codeIn }) }, args);
        return { kind: "answered", result, renderIn, renderOut, cell: noteOf(meter) };
    } catch (e) {
        if (e instanceof NeedsPage) { out?.drop(); return { kind: "needs-page" }; }
        if (e instanceof NotInDialect || e instanceof Denied) { out?.drop(); return { kind: "refused", cell: noteOf(meter, e), refusal: e.message, ...(e instanceof WaitedOut ? { waited: true } : {}) }; }
        // A trip is answered here as an error, and what the run printed before it is taken back with the rest of the attempt.
        if (e instanceof ResourceStop) out?.drop(); else out?.settle();
        // A runtime error in the script is the model's to fix, reported with its line, exactly as the page path does.
        const { at, where } = surveyWhere(e, fetchFieldHint(errText(e), args.js as string));
        const error = `${errText(e)}${where}`;
        const { in: renderIn } = descriptorFor(deps.tool, { result: `Error: ${error}`, ...(deps.tool ? {} : { renderIn: codeIn }) }, args);
        return { kind: "answered", result: `Error: ${error}`, renderIn, renderOut: { type: "exec-out", error, ...(at ? { errorLine: at } : {}) }, cell: noteOf(meter, e instanceof ResourceStop ? e : undefined) };
    }
}
