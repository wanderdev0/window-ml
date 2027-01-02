// sw-asks.ts — nested asks: a call made from INSIDE a running step that needs the person, raised as a card inside that
// step and answered like any other approval.

// docs/spec/ML_WIRE.md, "Per-call asking" (ruled 2026-10-15). Every other gate is raised by the agent loop BEFORE a tool
// runs, keyed `${runId}:${seq}`, and is the step's own pending event. A call made while the step runs (an `ml.sh` from an
// approved exec, a gated `ml` member from a Python cell, a policy with no opinion inside a survey) has no gate to open, so
// the step gains `asks[]`, each kept in the same pending-approvals store under `${runId}:${seq}#${askId}` and answered by
// the same SET_APPROVAL / `approval.answer`, with the ask id beside the seq. One mechanism, several consumers: this file
// knows nothing about what is asked; the consumer hands it the policy's `c` as `facts` (one shape for the card, a policy
// and the log) and gets back whether the person allowed it.
//
// What the person is shown is the step's own event, re-emitted with its asks, so every surface that renders a step (the
// sidebar, the DevTools panel, the chat page, the phone over the hub) renders the ask with no new message type.
//
// What the step's event KEEPS of an ask (its facts, the person's note, the outcome) has crossed the stored scrub
// (sw-scrub.ts `forStored`): the session server, the store, both exports and every buffer hold that copy, a registered
// value as `[REDACTED:<NAME>]`. The raw facts of an ask still waiting stay here, for the card the person answers from on
// the live fans (sw-run-host.ts `emitStep`), and are dropped when it settles. A policy judges the raw facts.

import type { EffectsData, Placement } from "../effects";
import type { ApprovalDecision, AskSite, AskState, StepAsk } from "../contract";
export type { AskState, StepAsk };
import { pendingApprovals, rejudgeApproval, type PendingApprovalDescriptor } from "./sw-consent";
import type { PolicyConsumer } from "./sw-policies";
import { recordRunLog, runLog } from "./sw-run-log";
import { recordHousekeeping } from "./sw-housekeeping";
import { flatDetail } from "../log/run-log";
import { forStored } from "./sw-scrub";
import { endedAsksSettled, noteTaskAsk, settleEndedAsksWith, onTaskEnd, storedTaskAsksLeft, takeReadTaskAsks, taskEndDecided, hydrateTasks, storableCell, taskCellOf, taskRowsOf, type StoredTaskAsk, type TaskEndKind } from "./sw-tasks";
import { askSiteIn, stoppedSiteIn } from "../ask-site";
import { stopOf } from "./ml-wire-serve";
import { askValuesIn, type AskValue } from "../ask-values";
import { MAX_ASKS_PER_STEP, MAX_WAITING_TASK_ASKS } from "../task-asks";
export { ASK_ID, approvalKey } from "../approval-key";
// The caps live in task-asks.ts; re-exported for the tests that destructure them from this module's namespace.
export { MAX_ASKS_PER_STEP, MAX_WAITING_TASK_ASKS } from "../task-asks";

/** What the consumer gets back. `waitedMs` is the wall-clock time the call waited, which its result says: a reading
 *  taken after the wait is not simultaneous with one taken before. A refusal that waited for nobody (`unattended`, and
 *  the instant `ended`/`limit` ones) answers at the raise time and reports 0. */
export interface AskOutcome { allowed: boolean; state: Exclude<AskState, "pending">; note?: string; raisedAt: number; answeredAt: number; waitedMs: number;
    /** The ask's id on the step, for {@link noteAskOutcome}; absent when none was recorded (no run, past the cap). */
    askId?: string;
    /** Set when a policy saved while the ask waited answered it, and not the person. Which policy is on the ask's own
     *  record (`StepAsk.by`) for the card and the exports: a call's outcome never carries its label. */
    answeredBy?: "policy";
    /** Set when a task's ask was refused with no card: the person had denied the task's rest, or a rule of the task did
     *  (`StepAsk.refused`). `note` then says which, and nobody declined this call. */
    refused?: StepAsk["refused"] }

/**
 * How a call's error words an ask that was not allowed, after "was": `declined` only when somebody or a policy answered
 * no. An ask refused with no card (`refused`: the task's `on_ask`, its denied rest, a limit) names that reason instead.
 * @param o the ask's outcome
 */
export const unapprovedWords = (o: AskOutcome): string => (o.state === "denied" && !o.refused ? "declined" : `not approved (${o.note ?? o.state})`);

/** How long an ask waits for the person before it is denied (the wall clock runs while a script waits; its step budget
 *  does not). Five minutes, the `ml` wire's ASK_TIMEOUT_MS. */
export const ASK_WAIT_MS = 5 * 60_000;

/** How long before its caller's kill an ask ends, so the call is refused and answered while the code that made it is
 *  still alive to read the refusal: a cell's kill does not wait for a card. */
export const ASK_DEADLINE_MARGIN_MS = 5_000;

/**
 * The note an ask ends with when its caller's time limit, not the person, ended the wait: on the card, in both exports,
 * and after `ml.sh: ` in what the model reads. It names no decision, because nobody made one.
 * @param limitMs the caller's whole time limit, as the person set it
 * @param raised whether a card was shown before the limit came near; false when it was too near to show one
 */
export function deadlineNote(limitMs: number, raised: boolean): string {
    const limit = limitMs % 60_000 === 0 ? `${limitMs / 60_000} min` : `${Math.round(limitMs / 1000)} s`;
    return raised
        ? `not answered before this cell's time limit (${limit}) was near; nobody declined it`
        : `not asked: this cell's time limit (${limit}) was too near to wait for an answer; nobody declined it`;
}

/** The reason a step's call is refused past {@link MAX_ASKS_PER_STEP}. */
export const LIMIT_REFUSED = `this step already asked ${MAX_ASKS_PER_STEP} times; make fewer calls that need approval in one step`;

/** What the run hosting a step offers its asks: who to tell, whether anyone is there, and when the run ends. */
export interface AskRun {
    runId: string;
    /** No person is attached (a scheduled or delegated run): every ask is refused at once. */
    unattended: boolean;
    routing: "ui" | "both" | "external";
    /** Re-emit step `seq` (the OFFSET seq every surface sees) with its asks: `asks` as the event keeps them (scrubbed),
     *  `live` with a waiting ask's raw facts, for the live fans' card only. */
    emit: (seq: number, asks: StepAsk[], live: StepAsk[]) => void;
    /** Whether `seq` is a step of this turn that is running now, which a surface has drawn: an ask anywhere else would
     *  wait where nobody can see it. */
    running: (seq: number) => boolean;
    /** The code of step `seq` as the run recorded it (the OFFSET seq), which a call's site is checked against; undefined when
     *  the step has none or it is not held. */
    code?: (seq: number) => string | undefined;
    /** The run's step counter for `seq`, for the descriptor. */
    stepOf: (seq: number) => number;
    /** Aborted when the run is cancelled. */
    signal: AbortSignal;
    /** Override {@link ASK_WAIT_MS}, for tests. */
    waitMs?: number;
    /** The stored scrub (sw-scrub.ts `forStored`) every fact, note and outcome the step's event keeps crosses first;
     *  the run host always passes it. Omitted → kept as given, synchronously. */
    keep?<T>(value: T): Promise<T>;
    /** What may be kept of the values a cell sent with its call (sw-ask-values.ts `keptAskValues`): masked, then cut, and
     *  nothing for a covered run. Read before the ask is drawn. Omitted → an ask has no values. */
    values?(sent: readonly AskValue[]): Promise<AskValue[] | undefined>;
}

const runs = new Map<string, AskRun>();   // state: plumbing — the runs a turn is hosting now; a consumer finds its run here, and an evicted worker has none, so an ask then cannot be raised (fails closed)
const enders = new Map<string, (state: "ended", note: string) => void>();   // state: plumbing — how each pending ask is ended without the person, by its key
const asksByStep = new Map<string, StepAsk[]>();   // state: plumbing — each running step's asks, history included, so a re-emit carries them all; pending ones are `run.approvals`, and the history is on the step event
const limitLogged = new Set<string>();   // state: plumbing — each step (`runId:seq`) whose refusal past MAX_ASKS_PER_STEP is already in the run log: a script past the cap writes one record, not one per call
const taskPlacers = new Map<string, (at: AskSite | null) => void>();   // state: plumbing — how each unsettled task ask takes its cell's newest stop ({@link noteStoppedAt}), by its key; dies with the ask
const movers = new Map<string, (taskId: string) => boolean>();   // state: plumbing — how each waiting step ask moves to its cell's task at the detach ({@link moveStepAsks}), by its key; dies with the ask
const rawFacts = new WeakMap<StepAsk, Record<string, unknown>>();   // state: plumbing — a waiting ask's facts before the stored scrub, for the live card; deleted when it settles

/** What an ask keeps when the stored scrub itself failed: no fact at all. */
const FACTS_WITHHELD = { withheld: "the registered secrets could not be read" };

/**
 * A value as the step's event keeps it: through the stored scrub, failing closed.
 * @param keep the scrub
 * @param v the value
 * @param withheld what it becomes when the scrub throws
 */
async function scrubbed<T>(keep: (v: T) => Promise<T>, v: T, withheld: T): Promise<T> {
    try { return await keep(v); } catch { return withheld; }
}

/** What a note or a label on an ask becomes when the scrub that keeps it throws. */
const WITHHELD = "[withheld: the registered secrets could not be read]";

/**
 * Do `then` with a value as the step's event keeps it: at once when the run keeps values as given, or once the scrub
 * answers.
 * @param run the run
 * @param v the value
 * @param withheld what it becomes when the scrub throws
 * @param then what to do with it
 */
function withKept<T, R>(run: Pick<AskRun, "keep"> | undefined, v: T, withheld: T, then: (kept: T) => R): R | Promise<R> {
    const keep = run?.keep;
    return keep ? scrubbed((x: T) => keep(x), v, withheld).then(then) : then(v);
}

/**
 * Which policy answered an ask, from the answer: only a policy's own (`source` "policy"), which only the worker's re-judge
 * gives, and only with a label it read from the store.
 * @param o the answer
 * @returns the label, or undefined
 */
function answeringPolicy(o: Exclude<ApprovalDecision, boolean>): string | undefined {
    return o.source === "policy" && typeof o.policy === "string" ? o.policy : undefined;
}

/**
 * Asks as the live fans draw them: a waiting one with its raw facts.
 * @param list the step's asks, as kept
 */
function liveCopies(list: readonly StepAsk[]): StepAsk[] {
    return list.map((a) => { const raw = a.state === "pending" ? rawFacts.get(a) : undefined; return raw ? { ...a, facts: raw } : { ...a }; });
}

/**
 * Let a run's steps raise asks for the length of a turn.
 * @param run the run
 * @returns call when the turn settles: every ask still pending ends (`ended`), and none can be raised after
 */
export function hostAsks(run: AskRun): () => void {
    runs.set(run.runId, run);
    return () => {
        if (runs.get(run.runId) === run) runs.delete(run.runId);
        for (const [key, end] of [...enders]) if (key.startsWith(`${run.runId}:`)) end("ended", "the run's turn ended before anyone answered");
        for (const k of [...movers.keys()]) if (k.startsWith(`${run.runId}:`)) movers.delete(k);
        for (const k of [...asksByStep.keys()]) if (k.startsWith(`${run.runId}:`)) asksByStep.delete(k);
        for (const k of [...limitLogged]) if (k.startsWith(`${run.runId}:`)) limitLogged.delete(k);
    };
}

/**
 * A running step's asks so far, as plain copies, for every later event of that step.
 * @param runId the run
 * @param seq the step's OFFSET seq
 * @param live a waiting ask with its raw facts, for the live fans' card; otherwise as the event keeps them (scrubbed)
 */
export function stepAsks(runId: string, seq: number, live = false): StepAsk[] | undefined {
    const list = asksByStep.get(`${runId}:${seq}`);
    return list && (live ? liveCopies(list) : list.map((a) => ({ ...a })));
}

/** Whether a run can raise asks now (it is hosted by this worker and its turn is running). */
export const canAsk = (runId: string): boolean => runs.has(runId);

/** What a consumer asks: the kind of call and its facts. A call a policy store judges names its consumer, and then its
 *  facts must carry `effects` (sw-consent.ts, PendingApprovalDescriptor). */
export type AskRequest = { kind: string; placement?: Placement; why?: import("../contract").AskWhy;
    /** Where in the cell's code the call was made, and the member's written name (`call`): display only. Kept only when its
     *  span, in the code the run holds for the step, is a call of that member (`askSiteIn`). */
    site?: import("../ask-site").SiteOfCall;
    /** When the code making the call will be killed (epoch ms), and that code's whole limit: the wait ends
     *  {@link ASK_DEADLINE_MARGIN_MS} before it, so the call is refused before the kill. Absent: no kill to beat. */
    deadline?: { at: number; limitMs: number };
    /** The call comes from a DETACHED task's cell: the task (its id, which worker code marked on the cell's wire client
     *  at detach, never one a frame named) and when its call reached the worker (epoch ms), from which its wait counts.
     *  Set: the ask goes to the run's task asks ({@link hostTaskAsks}), not to a running step. */
    task?: { id: string; arrivedAt: number };
    /** The task the call's code is NOW, read from the worker's mark on that code: a call that arrived attached is still
     *  being judged when its code detaches, and its ask is then the task's. Worker code sets it, no frame. */
    lateTask?: () => string | undefined;
    /** The ask may be answered after the step it was raised under has ended: only the arrival cards (sw-run-host.ts), which
     *  the next call's step waits on, set it, as a literal. Any other ask approved once its step is no longer running
     *  settles `ended` with {@link STEP_NOT_RUNNING} and its call is not made (docs/spec/ML_WIRE.md, "Per-call asking"). */
    outlivesStep?: true } & (
    | { consumer: PolicyConsumer; facts: Record<string, unknown> & { effects: EffectsData } }
    | { consumer?: undefined; facts: Record<string, unknown> }
);

/**
 * Hand every ask still waiting on step `seq` to the task its cell detached as, in the order they were raised, before the
 * step's DONE (ASYNC_CALLS.md, "What a detached cell can still ask for", (A)). Each keeps its id, key and waiting call;
 * the step's copy settles `moved`. One that cannot move (the run hosts no task asks, the move failed) stays with the step.
 * Never throws: the detach goes on either way.
 * @param runId the run
 * @param seq the step's OFFSET seq, as the task row keeps it
 * @param taskId the task's id, from detachTask
 * @returns how many moved or were settled at the move
 */
export function moveStepAsks(runId: string, seq: number, taskId: string): number {
    let n = 0;
    for (const e of [...(asksByStep.get(`${runId}:${seq}`) ?? [])]) {
        if (e.state !== "pending") continue;
        try { if (movers.get(`${runId}:${seq}#${e.id}`)?.(taskId)) n++; } catch { /* it stays with the step */ }
    }
    return n;
}

/** What a move learns from {@link raiseTaskKept} while it runs synchronously: settled at once, or a failed first event. */
interface MoveOut { sync: boolean; settled?: AskOutcome; failed?: true }

/** Why a step ask ends with no answer when no step of its run runs under its seq: at its raise, or at a late approve. */
export const STEP_NOT_RUNNING = "no step of this run is running under that seq";

/**
 * Raise one nested ask on a running step and wait for the person. Never throws: every way it can end is an outcome.
 * @param runId the run (the consumer's own, already verified by its sender; never one a script named)
 * @param seq the OFFSET seq of the step the call is made from
 * @param ask what kind of call, its facts (the policy's `c`), and the consumer and placement a policy is judged with
 * @returns the outcome
 */
export function raiseAsk(runId: string, seq: number, ask: AskRequest): Promise<AskOutcome> {
    // Its code may have detached since the call arrived.
    const late = ask.task ? undefined : ask.lateTask?.();
    const task = ask.task ?? (late !== undefined ? { id: late, arrivedAt: Date.now() } : undefined);
    if (task) return raiseTaskAsk(runId, seq, ask, task);
    const facts = plainCopy(ask.facts);
    // First: what the step's event keeps of the facts and of why it asks. Synchronous when the run keeps them as given.
    return withValues(runs.get(runId), ask, (values) => withKept(runs.get(runId), { facts, why: ask.why ? { ...ask.why } : undefined }, { facts: FACTS_WITHHELD, why: undefined },
        (k) => raiseKept(runId, seq, ask, facts, k.facts, k.why, values))) as Promise<AskOutcome>;
}

/** The `at` of an ask about to wait: the newest stop its cell reported, or the one that came with the call, held to the
 *  code. Nothing when no runtime said, or the ask has no site to stand beside. */
function stopFor(runId: string, seq: number, code: string | undefined, site: AskSite | undefined, sent: AskSite | null | undefined): { at?: AskSite | null } {
    const said = stopOf(runId, seq), at = said !== undefined ? said : sent;
    return site && at !== undefined ? { at: stoppedSiteIn(code, at, site) } : {};
}

/** Put a new stop on an ask that waits. @returns whether what is drawn changed */
function place(entry: StepAsk, code: string | undefined, at: AskSite | null): boolean {
    if (entry.state !== "pending" || !entry.site) return false;
    const next = stoppedSiteIn(code, at, entry.site), was = entry.at;
    if (was !== undefined && (was === next || (!!was && !!next && was.line === next.line && was.col === next.col && was.endLine === next.endLine && was.endCol === next.endCol))) return false;
    entry.at = next;
    return true;
}

/**
 * A cell stopped somewhere else while its asks wait: each waiting ask takes the new place, and a step is sent again only
 * when one changed. Display only: no ask is raised, answered or timed by it.
 * @param runId the run, from the worker's record of the cell's client
 * @param seq the OFFSET seq of the cell's step, from the same record
 * @param taskId the detached task its code runs as, or undefined while attached
 * @param at where it is stopped, as its runtime said, or null
 */
export function noteStoppedAt(runId: string, seq: number, taskId: string | undefined, at: AskSite | null): void {
    if (taskId !== undefined) { for (const [k, put] of [...taskPlacers]) if (k.startsWith(`${runId}:${taskId}#`)) put(at); return; }
    const run = runs.get(runId), list = asksByStep.get(`${runId}:${seq}`);
    if (!run || !list?.some((e) => e.state === "pending")) return;
    const code = run.code?.(seq);
    if (list.map((e) => place(e, code, at)).some(Boolean)) run.emit(seq, list.map((a) => ({ ...a })), liveCopies(list));
}

/**
 * Do `then` with what may be kept of the values the cell sent with its call: read BEFORE the ask is made, so a card is
 * drawn with them or never has them. At once when the call sent none or the run keeps none.
 * @param run the host whose rule applies
 * @param ask the request
 * @param then what to do with them
 */
function withValues<R>(run: Pick<AskRun, "values"> | undefined, ask: AskRequest, then: (values?: AskValue[]) => R): R | Promise<Awaited<R>> {
    const sent = ask.site?.values;
    return sent?.length && run?.values ? run.values(sent).catch(() => undefined).then((v) => then(v)) as Promise<Awaited<R>> : then();
}

/**
 * {@link raiseAsk}, once the facts are kept.
 * @param runId the run
 * @param seq the step's OFFSET seq
 * @param ask the request
 * @param facts the raw facts: the card's and the policy's
 * @param kept the facts as the step's event keeps them
 * @param why why it asks, as kept
 * @param values the cell's values as kept, not yet held to the call
 */
function raiseKept(runId: string, seq: number, ask: AskRequest, facts: Record<string, unknown>, kept: Record<string, unknown>, why: AskRequest["why"], values?: readonly AskValue[]): Promise<AskOutcome> {
    const raisedAt = Date.now();
    // Detached while the facts were being kept: there was no waiting ask to move yet ({@link moveStepAsks}).
    const late = ask.lateTask?.();
    if (late !== undefined) return raiseTaskKept(runId, seq, ask, { id: late, arrivedAt: raisedAt }, facts, kept, why, values)!;
    const run = runs.get(runId);
    const ended = (state: AskOutcome["state"], note: string): AskOutcome => ({ allowed: false, state, note, raisedAt, answeredAt: raisedAt, waitedMs: 0 });
    if (!run || run.signal.aborted) return Promise.resolve(ended("ended", "the run is not running here"));
    if (!run.running(seq)) return Promise.resolve(ended("ended", STEP_NOT_RUNNING));
    const stepKey = `${runId}:${seq}`;
    const list = asksByStep.get(stepKey) ?? [];
    asksByStep.set(stepKey, list);
    const id = `a${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const site = askSiteIn(run.code?.(seq), ask.site);
    const shown = askValuesIn(run.code?.(seq), site, values);
    const entry: StepAsk = { id, kind: String(ask.kind), facts: kept, state: "pending", ...(why ? { why } : {}), raisedAt, ...(site ? { site } : {}), ...(shown ? { values: shown } : {}), ...stopFor(runId, seq, run.code?.(seq), site, ask.site?.at), ...(run.routing === "external" ? { external: true as const } : {}) };
    const settle = (e: StepAsk, state: AskOutcome["state"], note?: string, instant = false, by?: string): AskOutcome => {
        e.state = state;
        delete e.at;
        if (by !== undefined) e.by = { policy: by };
        // An instant refusal answers at the raise time, as `ended()` does: there was no wait to measure, and a
        // second `Date.now()` is not simultaneous with the first, so measuring one would report a phantom millisecond.
        e.answeredAt = instant ? raisedAt : Date.now();
        if (note) e.note = note.slice(0, 2000);
        rawFacts.delete(e);
        run.emit(seq, list.map((a) => ({ ...a })), liveCopies(list));
        recordRunLog(runId, { ...(state === "allowed" ? {} : { level: "warn" as const }), subsystem: "consent", kind: "ask", reason: state, ms: e.answeredAt - raisedAt, detail: { kind: e.kind, seq } });
        return { allowed: state === "allowed", state, ...(e.note ? { note: e.note } : {}), raisedAt, answeredAt: e.answeredAt, waitedMs: e.answeredAt - raisedAt, askId: e.id, ...(by !== undefined ? { answeredBy: "policy" as const } : {}) };
    };
    if (list.length >= MAX_ASKS_PER_STEP) {
        // Not recorded on the step: a script past the cap would otherwise grow the event without end. Logged once per step,
        // for the same reason: every later call is refused with the same words and writes nothing.
        if (!limitLogged.has(stepKey)) {
            limitLogged.add(stepKey);
            recordRunLog(runId, { level: "warn", subsystem: "consent", kind: "ask", reason: "limit", detail: { kind: entry.kind, seq } });
        }
        return Promise.resolve(ended("limit", LIMIT_REFUSED));
    }
    // The caller's kill comes before the person could answer: refused at once, with no card and nothing on the step.
    const room = ask.deadline ? ask.deadline.at - ASK_DEADLINE_MARGIN_MS - raisedAt : Infinity;
    if (room <= 0) {
        recordRunLog(runId, { level: "warn", subsystem: "consent", kind: "ask", reason: "timeout", detail: { kind: entry.kind, seq } });
        return Promise.resolve(ended("timeout", deadlineNote(ask.deadline!.limitMs, false)));
    }
    list.push(entry);
    if (run.unattended) return Promise.resolve(settle(entry, "unattended", "this run has nobody to ask", true));
    rawFacts.set(entry, facts);
    const key = `${stepKey}#${id}`;
    return new Promise<AskOutcome>((resolve) => {
        let done = false;
        const finish = (state: AskOutcome["state"], note?: string, by?: string): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            run.signal.removeEventListener("abort", onAbort);
            enders.delete(key);
            movers.delete(key);
            if (pendingApprovals.get(key)?.descriptor === descriptor) pendingApprovals.delete(key);
            // The note is the person's words or ours, the policy's label the person's: the event keeps both through the
            // same scrub as the facts.
            void withKept(run, { note, by }, { note: note && WITHHELD, by: by && WITHHELD }, (k) => resolve(settle(entry, state, k.note, false, k.by)));
        };
        const onAbort = (): void => finish("cancelled", "the run was cancelled");
        const wait = run.waitMs ?? ASK_WAIT_MS;
        const timer = room < wait
            ? setTimeout(() => finish("timeout", deadlineNote(ask.deadline!.limitMs, true)), room)
            : setTimeout(() => finish("timeout", "nobody answered in time"), wait);
        run.signal.addEventListener("abort", onAbort);
        enders.set(key, finish);
        // The detach of this step's cell hands the ask to its task: the same id, key and waiting call (ASYNC_CALLS.md,
        // "What a detached cell can still ask for", (A)). False: it stays with the step, never in both places.
        movers.set(key, (taskId) => {
            if (done) return false;
            const mine = pendingApprovals.get(key);
            if (!mine || mine.descriptor !== descriptor) return false;
            // The decision order first, while the step still runs: a policy that now decides it answers it here, no card.
            // Facts a policy cannot read (a judge that throws) are left to the person, as no policy deciding them is.
            let ruled = false;
            try { ruled = rejudgeApproval(key); } catch { ruled = false; }
            if (ruled) return true;
            const out: MoveOut = { sync: true };
            let moved: Promise<AskOutcome> | null;
            try { moved = raiseTaskKept(runId, seq, ask, { id: taskId, arrivedAt: raisedAt }, facts, entry.facts, entry.why, entry.values, { id, raisedAt, out }); } catch { moved = null; }
            out.sync = false;
            if (!moved || out.failed) {
                if (!done && pendingApprovals.get(key) !== mine) pendingApprovals.set(key, mine);
                return false;
            }
            done = true;
            clearTimeout(timer);
            run.signal.removeEventListener("abort", onAbort);
            enders.delete(key);
            movers.delete(key);
            // Settled at the move, no task gate took the key: the step's own gate goes, or it waits on with nothing behind it.
            if (pendingApprovals.get(key) === mine) pendingApprovals.delete(key);
            rawFacts.delete(entry);
            // Settled at the move (on_ask refuse, the run's waiting asks, its five minutes): the step's copy says how.
            const now = out.settled;
            entry.state = now ? now.state : "moved";
            delete entry.at;
            entry.answeredAt = Date.now();
            if (now?.note) entry.note = now.note;
            run.emit(seq, list.map((a) => ({ ...a })), liveCopies(list));
            recordRunLog(runId, { ...(now ? { level: "warn" as const } : {}), subsystem: "consent", kind: "ask", reason: entry.state, ms: entry.answeredAt - raisedAt, detail: { kind: entry.kind, seq, task: taskId } });
            void moved.then(resolve);
            return true;
        });
        // `arguments` is what a reader of the pending gates gets (`run.approvals`, which the model may read, and the
        // external approver, whose list puts it in `facts` too: externalApprovals): the kept copy. `facts` is what a
        // policy judges: the raw copy, in this worker only.
        const base = { key, runId, seq, step: run.stepOf(seq), tool: entry.kind, arguments: entry.facts, ts: raisedAt, routing: run.routing, askId: id, ...(ask.placement ? { placement: ask.placement } : {}) };
        // The copy keeps `effects` (plainCopy is JSON, and EffectsData is plain data), so a judged consumer's card stays
        // judgeable; a copy that lost them (facts that would not serialise) is left to the person, never judged blind.
        const descriptor: PendingApprovalDescriptor = ask.consumer && facts.effects !== undefined
            ? { ...base, consumer: ask.consumer, facts: facts as Record<string, unknown> & { effects: EffectsData } }
            : { ...base, facts };
        pendingApprovals.set(key, {
            descriptor,
            resolve: (d) => {
                const o = typeof d === "object" && d ? d : { approved: !!d };
                if (o.cancelled) return finish("cancelled", o.feedback || "the run was cancelled");
                // An approve after the step ended (code that started the call and returned) performs nothing: the arrival
                // cards alone are answered for a later step. A deny keeps its own outcome.
                if (o.approved && ask.outlivesStep !== true && !run.running(seq)) return finish("ended", STEP_NOT_RUNNING);
                finish(o.approved ? "allowed" : "denied", o.approved ? undefined : o.feedback, answeringPolicy(o));
            },
        });
        // Shown only once it can be answered: an approver that answers at once (an external one, a surface on the same
        // turn of the event loop) must find the gate registered.
        run.emit(seq, list.map((a) => ({ ...a })), liveCopies(list));
    });
}

// ---- Asks from a detached task (docs/spec/ASYNC_CALLS.md, "Asks from a detached cell") ----
// A detached cell outlives the step and the turn that made it, so its asks cannot ride that step's event: each is its own
// `agent-task-ask` event, and the run hosts them for as long as it lives, not for a turn. One ask per task waits for the
// person at a time; a later one queues behind it, and its wait counts from its call's arrival, so a queued ask shows with
// what is left, and with nothing left settles at once with no card (the coordinator's ruling of 2026-12-18, option (a)).

/** What a run offers its detached tasks' asks, for the run's whole life ({@link hostTaskAsks}). */
export interface TaskAskRun {
    runId: string;
    routing: "ui" | "both" | "external";
    /** One task ask, as an event: `ask` as the event keeps it (scrubbed), `live` with a waiting ask's raw facts, for the
     *  live fans' card only. */
    emit: (ev: { kind: "agent-task-ask"; ask: StepAsk }, live: StepAsk) => void;
    /** No person is attached: every task ask is refused at once. */
    unattended?: boolean;
    /** Override {@link ASK_WAIT_MS}, for tests. */
    waitMs?: number;
    /** The stored scrub, as {@link AskRun.keep}. */
    keep?<T>(value: T): Promise<T>;
    /** As {@link AskRun.values}. */
    values?(sent: readonly AskValue[]): Promise<AskValue[] | undefined>;
}

/** One task's asks: whether one is showing, the ones queued behind it, whether the person denied the rest, how many it
 *  has recorded (toward {@link MAX_ASKS_PER_STEP}), the one closing record past them, how the task ended, and what
 *  settles the showing one when it does. `closed`: its run's task asks ended (the run is not hosted here any more), so a
 *  queued ask settles as the showing one did, `ended` with no `taskEnd`, and none shows. */
interface TaskAskState { showing: boolean; queue: (() => void)[]; rest: boolean; count: number; closing?: StepAsk; ended?: TaskEndKind; closed?: true; ender?: (end: TaskEndKind) => void }

/** The reason a detached task's call is refused past its own {@link MAX_ASKS_PER_STEP}. */
export const TASK_LIMIT_REFUSED = `this task already asked ${MAX_ASKS_PER_STEP} times; make fewer calls that need approval in one task`;

/** The reason a task's call is refused while its run has {@link MAX_WAITING_TASK_ASKS} asks waiting. */
export const WAITING_REFUSED = `this run already has ${MAX_WAITING_TASK_ASKS} asks waiting for the person; wait for an answer before another call that needs approval`;

/**
 * Whether a run's task asks are all refused because nobody is attached to it.
 * @param runId the run
 */
export const asksNobody = (runId: string): boolean => taskRuns.get(runId)?.unattended === true;

/** The reason a call is refused when its task was detached with `on_ask: "refuse"`. */
export const OPTION_REFUSED = "refused without asking: this task was detached with on_ask \"refuse\"";

const taskRuns = new Map<string, TaskAskRun>();   // state: plumbing — the runs hosting their tasks' asks; an evicted worker has none, so a task ask then cannot be raised (fails closed)
const taskStates = new Map<string, TaskAskState>();   // state: plumbing — each task's asks by `${runId}:${taskId}`: the showing one, the queue, Deny the rest; dies with the worker (the durable copy is the task row's `rest` and `askWaiting`, sw-tasks.ts)
const taskEnders = new Map<string, (state: "ended", note: string) => void>();   // state: plumbing — how each waiting task ask is ended without the person, by its key; apart from `enders`, which a turn's end sweeps

const sweeping = new Map<string, Promise<number>>();   // state: plumbing — a run's sweep in flight, so a second caller and a task's call wait for the same one

/** Where a settle with no host sends a task ask's event: the session index only, registered by sw-run-host.ts at load. */
let unhostedSink: ((runId: string, event: { kind: "agent-task-ask"; ask: StepAsk }) => void) | undefined;   // state: plumbing — one slot, filled once at load; a settle before it is filled sends nothing (the record and the cleared row still stand)

/**
 * Register where a settle with no host sends a task ask's event, so a card the old worker left is ended where the
 * session's surfaces read it. One slot: the worker's run host fills it at load.
 * @param sink takes the run and the event
 */
export function sendUnhostedTaskAsksTo(sink: (runId: string, event: { kind: "agent-task-ask"; ask: StepAsk }) => void): void { unhostedSink = sink; }

let hearingEnds = false;   // state: plumbing — whether this module listens for task ends yet (from the first hosted run)

/**
 * Listen for task ends, once: a task's end settles its showing ask `ended` with how it ended, and the ones queued behind it
 * settle the same way at their turn. Called when a run is hosted, never at load: sw-tasks may still be loading then.
 */
function hearTaskEnds(): void {
    if (hearingEnds) return;
    hearingEnds = true;
    onTaskEnd((runId, id, end) => {
        // Only a task with asks: whether any task's end is decided is sw-tasks' table's to say ({@link taskEndDecided}).
        const st = taskStates.get(`${runId}:${id}`);
        if (!st || st.ended) return;
        st.ended = end;
        st.ender?.(end);
    });
}

/** The reason a task's call is refused once the person denied the rest of its calls that need approval. */
export const REST_REFUSED = "refused: the person denied this task's remaining calls that need approval";

/** The wait's end when nobody answered: the existing wording, for a task ask as for a step's. */
const NOBODY_ANSWERED = "nobody answered in time";

/**
 * Let a run's detached tasks raise asks, for as long as the run lives (not a turn).
 * @param run the run
 * @returns call when the run ends: every task ask still waiting or queued ends (`ended`), and none can be raised after
 */
export function hostTaskAsks(run: TaskAskRun): () => void {
    hearTaskEnds();
    taskRuns.set(run.runId, run);
    // What an earlier worker left waiting settles before this one serves anything of the run's task asks.
    void sweepTaskAsks(run.runId);
    return () => {
        if (taskRuns.get(run.runId) === run) taskRuns.delete(run.runId);
        // Closed first: a showing ask's end promotes the next queued one, which must settle as it did, never show.
        for (const [k, st] of taskStates) if (k.startsWith(`${run.runId}:`)) st.closed = true;
        for (const [key, end] of [...taskEnders]) if (key.startsWith(`${run.runId}:`)) end("ended", "the run is not running here");
        for (const k of [...taskStates.keys()]) if (k.startsWith(`${run.runId}:`)) taskStates.delete(k);
    };
}

/**
 * {@link raiseAsk} for a detached task's call: the facts kept first, as for a step's.
 * @param runId the run
 * @param seq the OFFSET seq of the step the task was detached from
 * @param ask the request
 * @param task the task, and when its call arrived
 */
function raiseTaskAsk(runId: string, seq: number, ask: AskRequest, task: { id: string; arrivedAt: number }): Promise<AskOutcome> {
    const facts = plainCopy(ask.facts);
    return withValues(taskRuns.get(runId), ask, (values) => withKept(taskRuns.get(runId), { facts, why: ask.why ? { ...ask.why } : undefined }, { facts: FACTS_WITHHELD, why: undefined },
        (k) => raiseTaskKept(runId, seq, ask, { id: String(task.id), arrivedAt: task.arrivedAt }, facts, k.facts, k.why, values)!)) as Promise<AskOutcome>;
}

/** The `refused` causes a no-card task-ask refusal records, each the StepAsk's own `refused` value, verbatim. */
const REFUSED_CAUSES: ReadonlySet<string> = new Set<NonNullable<StepAsk["refused"]>>(["option", "rest", "limit"]);

/**
 * The run-log kind and reason of a settled task ask (ASYNC_CALLS.md, "The run log"): a refusal made with no card is
 * `task-ask-refused` with its cause, anything else `task-ask` with its state. A cause that is not one of the three
 * falls back to `task-ask`, so a free-text cause never reaches the log (which keeps only slugs) or the model.
 * @param state the ask's settled state
 * @param refused the StepAsk's `refused`, when it was refused with no card
 */
export function taskAskLogOf(state: AskOutcome["state"], refused: StepAsk["refused"]): { kind: "task-ask-refused"; reason: NonNullable<StepAsk["refused"]>; cause: string } | { kind: "task-ask"; reason: AskOutcome["state"] } {
    return typeof refused === "string" && REFUSED_CAUSES.has(refused) ? { kind: "task-ask-refused", reason: refused, cause: refused } : { kind: "task-ask", reason: state };
}

/**
 * {@link raiseTaskAsk}, once the facts are kept.
 * @param runId the run
 * @param seq the step's OFFSET seq
 * @param ask the request
 * @param task the task, and when its call arrived
 * @param facts the raw facts: the card's and the policy's
 * @param kept the facts as the event keeps them
 * @param why why it asks, as kept
 * @param values the cell's values as kept, not yet held to the call
 */
function raiseTaskKept(runId: string, seq: number, ask: AskRequest, task: { id: string; arrivedAt: number }, facts: Record<string, unknown>, kept: Record<string, unknown>, why: AskRequest["why"],
    values?: readonly AskValue[], moving?: { id: string; raisedAt: number; out: MoveOut }): Promise<AskOutcome> | null {
    const raisedAt = moving?.raisedAt ?? Date.now();
    const run = taskRuns.get(runId);
    const ended = (state: AskOutcome["state"], note: string): AskOutcome => ({ allowed: false, state, note, raisedAt, answeredAt: raisedAt, waitedMs: 0 });
    // A move the task cannot host leaves the ask with its step.
    if (!run) return moving ? null : Promise.resolve(ended("ended", "the run is not running here"));
    // A stored ask read back and not swept yet is settled first, at once and in the same turn as the row is looked up, so
    // a new card never takes its place on the row. The call waits for nothing: no read, no sandbox, no sweep in flight. A
    // task whose row is not read yet has no row here: its call settles ended below, and its stored ask is the sweep's.
    if (storedTaskAsksLeft(runId)) settleStored(runId, takeReadTaskAsks(runId));
    const row = taskRowsOf(runId).find((r) => r.id === task.id);
    if (!row || row.status !== "running" || (moving && row.step !== seq)) return moving ? null : Promise.resolve(ended("ended", "the run is not running here"));
    // The ask is keyed, logged and answered under the seq the task was detached in, as its row keeps it: a task is the one
    // call of one step, and the row is the worker's own record of which, where the caller's seq is only what it passed.
    seq = row.step ?? seq;
    // The wait counts from the call's arrival, which the worker stamped; a stamp from the future or none counts from now.
    const arrivedAt = Number.isFinite(task.arrivedAt) && task.arrivedAt <= raisedAt ? task.arrivedAt : raisedAt;
    const expiresAt = arrivedAt + (run.waitMs ?? ASK_WAIT_MS);
    const stateKey = `${runId}:${task.id}`;
    // An earlier worker's Deny the rest comes back from the row.
    const st = taskStates.get(stateKey) ?? taskStates.set(stateKey, { showing: false, queue: [], rest: row.rest === true, count: 0 }).get(stateKey)!;
    // Its end was decided before the table says so (a result being scrubbed, a cancel in flight): it is not running.
    if (st.ended || taskEndDecided(runId, task.id)) return moving ? null : Promise.resolve(ended("ended", "the run is not running here"));
    if (!run.unattended && st.count >= MAX_ASKS_PER_STEP) {
        const past = pastLimit(run, st, runId, seq, task.id, ask.kind, raisedAt);
        if (moving?.out.sync) moving.out.settled = past;
        return Promise.resolve(past);
    }
    // A moved ask keeps its step's id, so the step card's answer and the deck card's resolve one gate.
    const id = moving?.id ?? `a${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const step = row.stepNo ?? seq;
    // Where the cell paused, kept only when it is a call of the asking member in the cell code THIS task's row keeps. Display only.
    // None for a cell holding a registered value, or while the registry is cold: the offsets are the raw cell's, and the copy
    // the card boxes them in may differ in length.
    const cell = taskCellOf(runId, task.id);
    const site = cell !== undefined && storableCell(cell) ? askSiteIn(cell, ask.site) : undefined;
    const shown = askValuesIn(cell, site, values);
    const entry: StepAsk = { id, kind: String(ask.kind), facts: kept, state: "pending", ...(why ? { why } : {}), raisedAt, ...(site ? { site } : {}), ...(shown ? { values: shown } : {}), ...stopFor(runId, seq, cell, site, ask.site?.at),
        ...(run.routing === "external" ? { external: true as const } : {}),
        task: { id: task.id, seq, step, localStep: row.localStep ?? seq, detachedAt: row.startedMs + row.leaseMs }, expiresAt };
    const emit = (): void => { const copy = { ...entry }; const raw = entry.state === "pending" ? rawFacts.get(entry) : undefined; run.emit({ kind: "agent-task-ask", ask: copy }, raw ? { ...copy, facts: raw } : { ...copy }); };
    const placerKey = `${runId}:${task.id}#${id}`;
    const settle = (state: AskOutcome["state"], note?: string, instant = false, taskEnd?: TaskEndKind, by?: string): AskOutcome => {
        entry.state = state;
        delete entry.at;
        taskPlacers.delete(placerKey);
        if (taskEnd) entry.taskEnd = taskEnd;
        if (by !== undefined) entry.by = { policy: by };
        entry.answeredAt = instant ? raisedAt : Date.now();
        if (note) entry.note = note.slice(0, 2000);
        rawFacts.delete(entry);
        emit();
        const log = taskAskLogOf(state, entry.refused);
        recordRunLog(runId, { ...(state === "allowed" ? {} : { level: "warn" as const }), subsystem: "consent", kind: log.kind, reason: log.reason, ms: entry.answeredAt - raisedAt,
            detail: log.kind === "task-ask-refused" ? { kind: entry.kind, seq, cause: log.cause } : { kind: entry.kind, seq } });
        const outcome: AskOutcome = { allowed: state === "allowed", state, ...(entry.note ? { note: entry.note } : {}), raisedAt, answeredAt: entry.answeredAt, waitedMs: entry.answeredAt - raisedAt, askId: entry.id, ...(by !== undefined ? { answeredBy: "policy" as const } : {}), ...(entry.refused ? { refused: entry.refused } : {}) };
        if (moving?.out.sync) moving.out.settled = outcome;
        return outcome;
    };
    /** Settled with no card: one event, never pending. */
    const bornSettled = (state: AskOutcome["state"], note: string, refused?: StepAsk["refused"], taskEnd?: TaskEndKind): AskOutcome => {
        if (refused) entry.refused = refused;
        return settle(state, note, false, taskEnd);
    };
    /** This ask is done with the task's one place: the next queued one takes its turn. */
    const advance = (): void => {
        st.showing = false;
        const next = st.queue.shift();
        if (next) next();
    };
    if (run.unattended) return Promise.resolve(settle("unattended", "this run has nobody to ask", true));
    st.count++;
    if (st.rest) return Promise.resolve(bornSettled("denied", REST_REFUSED, "rest"));
    if (row.onAsk === "refuse") return Promise.resolve(bornSettled("denied", OPTION_REFUSED, "option"));
    // A call that would show a card while the run already has its most waiting: refused, never queued for a place.
    if (!st.showing && waitingOf(runId) >= MAX_WAITING_TASK_ASKS) return Promise.resolve(bornSettled("denied", WAITING_REFUSED, "limit"));
    // A queued ask takes the place too, and says it when its turn comes.
    if (site) taskPlacers.set(placerKey, (at) => { if (place(entry, cell, at) && rawFacts.has(entry)) emit(); });
    return new Promise<AskOutcome>((resolve) => {
        const turn = (): void => {
            st.showing = true;
            // The task's own end first: it ended before its run did, so its asks carry how it ended.
            if (st.ended) { resolve(bornSettled("ended", "the run is not running here", undefined, st.ended)); advance(); return; }
            if (st.closed) { resolve(bornSettled("ended", "the run is not running here")); advance(); return; }
            if (st.rest) { resolve(bornSettled("denied", REST_REFUSED, "rest")); advance(); return; }
            const left = expiresAt - Date.now();
            if (left <= 0) { resolve(bornSettled("timeout", NOBODY_ANSWERED)); advance(); return; }
            show(left);
        };
        const show = (left: number): void => {
            const room = ask.deadline ? ask.deadline.at - ASK_DEADLINE_MARGIN_MS - Date.now() : Infinity;
            if (room <= 0) { resolve(bornSettled("timeout", deadlineNote(ask.deadline!.limitMs, false))); advance(); return; }
            rawFacts.set(entry, facts);
            const key = `${runId}:${seq}#${id}`;
            let done = false;
            const finish = (state: AskOutcome["state"], note?: string, rest = false, taskEnd?: TaskEndKind, by?: string): void => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                taskEnders.delete(key);
                if (st.ender === ender) st.ender = undefined;
                if (pendingApprovals.get(key)?.descriptor === descriptor) pendingApprovals.delete(key);
                noteTaskAsk(runId, task.id, { cleared: id });
                if (rest) { entry.rest = true; st.rest = true; noteTaskAsk(runId, task.id, { rest: true }); }
                void withKept(run, { note, by }, { note: note && WITHHELD, by: by && WITHHELD }, (k) => { resolve(settle(state, k.note, false, taskEnd, k.by)); advance(); });
            };
            const ender = (end: TaskEndKind): void => finish("ended", "the run is not running here", false, end);
            st.ender = ender;
            const timer = room < left
                ? setTimeout(() => finish("timeout", deadlineNote(ask.deadline!.limitMs, true)), room)
                : setTimeout(() => finish("timeout", NOBODY_ANSWERED), left);
            taskEnders.set(key, finish);
            // What a reader of the pending gates gets is the kept copy, with no `expiresAt`: `run.approvals` reaches the model.
            const base = { key, runId, seq, step, tool: entry.kind, arguments: entry.facts, ts: raisedAt, routing: run.routing, askId: id, ...(ask.placement ? { placement: ask.placement } : {}), task: { id: task.id, seq, step, localStep: row.localStep ?? seq } };
            const descriptor: PendingApprovalDescriptor = ask.consumer && facts.effects !== undefined
                ? { ...base, consumer: ask.consumer, facts: facts as Record<string, unknown> & { effects: EffectsData } }
                : { ...base, facts };
            pendingApprovals.set(key, {
                descriptor,
                resolve: (d) => {
                    const o = typeof d === "object" && d ? d : { approved: !!d };
                    if (o.cancelled) return finish("cancelled", o.feedback || "the run was cancelled");
                    if (o.approved) return finish("allowed", undefined, false, undefined, answeringPolicy(o));
                    // Only the person's answer denies the rest: a policy's, the worker's or an external one denies this call.
                    finish("denied", o.feedback, o.rest === true && o.source === "user", undefined, answeringPolicy(o));
                },
            });
            if (moving?.out.sync) {
                // A move whose first event fails is undone here: the ask stays with its step, its one gate the step's.
                try { emit(); } catch {
                    clearTimeout(timer);
                    taskEnders.delete(key);
                    if (st.ender === ender) st.ender = undefined;
                    if (pendingApprovals.get(key)?.descriptor === descriptor) pendingApprovals.delete(key);
                    rawFacts.delete(entry);
                    taskPlacers.delete(placerKey);
                    st.showing = false;
                    st.count--;
                    moving.out.failed = true;
                    return;
                }
            } else emit();
            // The row keeps what the event keeps of it, so a worker that dies before it settles leaves it to the sweep.
            const { at: _at, ...stored } = entry;
            noteTaskAsk(runId, task.id, { askWaiting: stored });
        };
        if (st.showing) st.queue.push(turn); else turn();
    });
}

/**
 * Settle stored asks already taken from their rows: `ended` with their `taskEnd`, one event and one run-log record each.
 * The record is written first, and a surface that throws loses only its own event, never the caller's turn.
 * @param runId the run
 * @param taken what was taken
 * @returns how many were settled
 */
function settleStored(runId: string, taken: StoredTaskAsk[]): number {
    const run = taskRuns.get(runId);
    for (const { ask, end } of taken) {
        const answeredAt = Date.now();
        const copy: StepAsk = { ...ask, state: "ended", taskEnd: end, answeredAt };
        try {
            recordRunLog(runId, { level: "warn", subsystem: "consent", kind: "task-ask", reason: "ended", ms: answeredAt - ask.raisedAt, detail: { kind: ask.kind, end, ask: ask.id } });
            if (run) run.emit({ kind: "agent-task-ask", ask: copy }, { ...copy });
            else unhostedSink?.(runId, { kind: "agent-task-ask", ask: copy });
        } catch { /* the surface's failure loses its own event, never the caller's turn: the record is written first */ }
    }
    return taken.length;
}

/**
 * Settle stored asks on rows that have ended, hosted or not, each once: an ask a record already names (an earlier
 * worker's settle that died before its clear) is skipped. The records are flushed before this answers, so the caller
 * clears the asks only once their records are kept. It never rejects: a run-log read that fails counts as no record yet,
 * and a write that fails loses only the records (the ring's flush never rejects). Each of the two failures leaves one
 * `warn` housekeeping line with the run's id, and nothing else: an approved page reads the line, without the id.
 * @param runId the run
 * @param taken what was taken
 * @returns how many were settled now
 */
async function settleEndedStored(runId: string, taken: StoredTaskAsk[]): Promise<number> {
    // A failed read counts as none recorded yet: the asks are off their rows already, so each still ends, its event sent
    // (a second ended copy of one ask is possible after it, and the card keeps one).
    let unread = false;
    const done = new Set((await runLog.forRun(runId).catch(() => { unread = true; return []; })).filter((e) => e.subsystem === "consent" && e.kind === "task-ask" && e.reason === "ended").map((e) => flatDetail(e)?.ask).filter((a): a is string => typeof a === "string"));
    const fresh = taken.filter((x) => !done.has(x.ask.id));
    settleStored(runId, fresh);
    // This flush's answer covers the records just made: they are recorded and it is asked in one turn, so no timer or
    // message can take the batch in between, and the surfaces the ended events go to do not read the run log.
    const written = await runLog.flush();
    const note = (kind: string): void => { if (fresh.length) recordHousekeeping({ level: "warn", subsystem: "run-log", kind, key: runId }); };
    if (unread) note("settle-read-failed");
    if (!written) note("settle-write-failed");
    return fresh.length;
}

// An ended row's read-back asks are settled where the row is written, in sw-tasks, which cannot import this module. Registered
// once the import cycle between the two has finished loading (sw-tasks may be mid-load as this runs, its slot not yet made):
// no message is handled before then, and an empty slot settles and clears nothing.
void Promise.resolve().then(() => settleEndedAsksWith(settleEndedStored));

/**
 * Settle each task ask an earlier worker left waiting (ASYNC_CALLS.md, "After a worker eviction"): `ended`, with `taskEnd`
 * its task's end as the row reads back (`ask-lost` only when the task survived), each once, one event each, and nothing
 * performed. The run must be hosted, both when it starts and when the read-back is done: {@link hostTaskAsks} starts it,
 * and a task's call settles the ones already read without waiting for it; a run not hosted, or unhosted while it read
 * back, keeps its stored asks for when it is. A second call while one runs gets the same answer. It never
 * rejects: a failure settles what it can and answers what it settled.
 * @param runId the run
 * @returns how many it settled
 */
export function sweepTaskAsks(runId: string): Promise<number> {
    if (!taskRuns.has(runId)) return Promise.resolve(0);
    const inFlight = sweeping.get(runId);
    if (inFlight) return inFlight;
    // Hosted or not is decided when the read-back is done, not only now: the read can wait on the sandbox, and an unhost
    // meanwhile leaves the stored asks on their rows for the next host instead of closing them with no event.
    const p = hydrateTasks(runId).then(() => endedAsksSettled(runId)).then((ended) => ended + (taskRuns.has(runId) ? settleStored(runId, takeReadTaskAsks(runId)) : 0), () => 0).finally(() => { sweeping.delete(runId); });
    sweeping.set(runId, p);
    return p;
}

/**
 * How many of a run's task asks are waiting for the person now: one at most per task.
 * @param runId the run
 */
function waitingOf(runId: string): number {
    let n = 0;
    for (const [k, st] of taskStates) if (st.showing && k.startsWith(`${runId}:`)) n++;
    return n;
}

/**
 * A task's call past its {@link MAX_ASKS_PER_STEP}: refused for the limit, every time, and recorded only as the task's ONE
 * closing record, whose `refusedCount` is every call refused past the limit (the coordinator's ruling of 2026-12-18), and
 * one run-log record, written when that closing record is made.
 * @param run the run's task asks
 * @param st the task's asks
 * @param runId the run
 * @param seq the step's OFFSET seq
 * @param taskId the task
 * @param kind what kind of call
 * @param raisedAt when the call was raised
 */
function pastLimit(run: TaskAskRun, st: TaskAskState, runId: string, seq: number, taskId: string, kind: string, raisedAt: number): AskOutcome {
    const row = taskRowsOf(runId).find((r) => r.id === taskId);
    const step = row?.stepNo ?? seq;
    const first = !st.closing;
    const closing = st.closing ?? (st.closing = { id: `a${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`, kind: String(kind), facts: {}, state: "denied", raisedAt,
        answeredAt: raisedAt, note: TASK_LIMIT_REFUSED, refused: "limit", refusedCount: 0, ...(run.routing === "external" ? { external: true as const } : {}),
        task: { id: taskId, seq, step, localStep: row?.localStep ?? seq, detachedAt: row ? row.startedMs + row.leaseMs : raisedAt } });
    closing.refusedCount = (closing.refusedCount ?? 0) + 1;
    const copy = { ...closing };
    run.emit({ kind: "agent-task-ask", ask: copy }, { ...copy });
    // Logged once, when the closing ask is made: a later refusal only raises its count.
    if (first) recordRunLog(runId, { level: "warn", subsystem: "consent", kind: "task-ask", reason: "limit", detail: { kind: closing.kind, seq } });
    return { allowed: false, state: "denied", note: TASK_LIMIT_REFUSED, raisedAt, answeredAt: raisedAt, waitedMs: 0, askId: closing.id, refused: "limit" };
}

/**
 * Record what an allowed call reported once it ran (an `ml.sh` call's sandbox and protected-name changes) on its ask,
 * and re-emit the step, so the card under it says what happened as well as what was approved. A step that is no
 * longer running, or an ask that was not allowed, is left alone: its event has been drawn for the last time.
 * @param runId the run
 * @param seq the step's OFFSET seq
 * @param askId the ask's id, from its outcome
 * @param outcome plain data, which the consumer keeps small: it rides every later event of the step, scrubbed as the facts are
 * @returns once it is recorded: await it before the step ends, or a step that ended first drops it
 */
export function noteAskOutcome(runId: string, seq: number, askId: string, outcome: Record<string, unknown>): void | Promise<void> {
    return withKept(runs.get(runId), plainCopy(outcome), FACTS_WITHHELD, (kept) => {
        const run = runs.get(runId);
        const list = asksByStep.get(`${runId}:${seq}`);
        const entry = list?.find((a) => a.id === askId);
        if (!run || !list || !entry || entry.state !== "allowed" || !run.running(seq)) return;
        entry.outcome = kept;
        run.emit(seq, list.map((a) => ({ ...a })), liveCopies(list));
    });
}

/**
 * A plain-data copy: what a surface draws and an export writes must not be a live object of the consumer's.
 * @param v the facts
 */
function plainCopy(v: Record<string, unknown>): Record<string, unknown> {
    try { return JSON.parse(JSON.stringify(v ?? {})) as Record<string, unknown>; } catch { return {}; }
}

/**
 * A stored event as it is served again: its nested asks through the stored scrub. An ask the code before that scrub
 * wrote (an upgrade) holds its facts as they were, and the store is read back, never rewritten, so this is where it is
 * scrubbed. Fails closed: asks that cannot be scrubbed keep no facts, note or outcome.
 * @param ev an event read from the session store
 * @returns the event, copied where an ask changed
 */
export async function keptEvent<T>(ev: T): Promise<T> {
    const asks = (ev as { asks?: unknown } | null)?.asks;
    if (!Array.isArray(asks) || !asks.length) return ev;
    const failed = asks.map((a) => (a && typeof a === "object" ? { ...(a as StepAsk), facts: FACTS_WITHHELD, note: undefined, outcome: undefined } : a));
    let kept: unknown[];
    try { kept = await forStored(asks); } catch { kept = failed; }
    return kept === asks ? ev : { ...ev, asks: kept };
}
