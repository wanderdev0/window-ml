// task-asks.ts — a detached task's asks as every reader holds and draws them: the sidebar, the chat page and both exports.

import type { AskState, StepAsk } from "./contract";
import type { AskSite } from "./contract/contract-debug";
import { askSiteOf, cellCodeOf } from "./ask-site";

/** A task ask as a reader holds it: `task` is always set. */
export type HeldTaskAsk = StepAsk & { task: NonNullable<StepAsk["task"]> };

/** What a reader draws for a task ask: `waiting` offers the buttons; `lost` is a waiting ask no answer can reach (past
 *  its `expiresAt`, or its run not live) and offers none; `settled` has its own line; `ended` is an ask ended for a
 *  reason this reader does not know, or in a state it does not know, drawn as ended with no invented wording. */
export type TaskAskLook = "waiting" | "lost" | "settled" | "ended";

/** The `taskEnd` values this reader has words for (`StepAsk.taskEnd`); another value reads as `ended`. */
export const KNOWN_TASK_ENDS: ReadonlySet<string> = new Set<NonNullable<StepAsk["taskEnd"]>>(["finished", "cancelled", "run-ended", "page-left", "restart", "ask-lost"]);

const ASK_STATES: ReadonlySet<string> = new Set<AskState>(["pending", "allowed", "denied", "cancelled", "timeout", "unattended", "ended", "limit"]);

/**
 * Fold one `agent-task-ask` event's ask into what a reader holds: one entry per ask id, the latest in stream order, a
 * settled one never reverting to waiting (docs/spec/ASYNC_CALLS.md, "Where a task ask is stored"). An entry keeps the
 * place of its id's first arrival. A record that is not a task ask (no string id, no `task` with a string id and a
 * whole non-negative `step`, no state, or a state named like an `Object.prototype` member) is not held. A state outside
 * `AskState` is held: a newer runtime may add one, and it reads `ended` ({@link taskAskLook}). The held copy is the
 * reader's own.
 * @param held the reader's asks by id, changed in place
 * @param ask the event's `ask`, untrusted in shape
 * @returns true when what is held changed
 */
export function foldTaskAsk(held: Map<string, HeldTaskAsk>, ask: unknown): boolean {
    if (!isTaskAsk(ask)) return false;
    const prev = held.get(ask.id);
    if (prev && prev.state !== "pending" && ask.state === "pending") return false;
    held.set(ask.id, structuredClone(ask));
    return true;
}

/**
 * The asks whose task was detached from step `step` (the cumulative step number), in arrival order: the mark at that
 * step, derived when read and never written on the step.
 * @param held the reader's asks by id
 * @param step the cumulative step number
 * @returns the asks marked at that step
 */
export function taskAsksAt(held: ReadonlyMap<string, HeldTaskAsk>, step: number): HeldTaskAsk[] {
    return [...held.values()].filter((a) => a.task.step === step);
}

/**
 * What a reader draws for a task ask. A waiting ask is `lost` once its stored `expiresAt` has passed or its run is not
 * live: the worker's sweep closes only asks whose task row it can read, so a reader without it (the archive, a restored
 * backup, an export opened later) must not offer Approve on a question nothing waits for. Reads, never writes: no
 * `taskEnd` is invented in the stored data. A state this reader does not know reads `ended`, never with buttons.
 * @param ask the held ask
 * @param at whether its run is live in this reader, and the time to judge `expiresAt` by (epoch ms)
 * @returns what to draw
 */
export function taskAskLook(ask: HeldTaskAsk, at: { live: boolean; now: number }): TaskAskLook {
    if (!ASK_STATES.has(ask.state)) return "ended";
    if (ask.state === "pending") {
        if (!at.live) return "lost";
        if (ask.expiresAt === undefined) return "waiting";
        return typeof ask.expiresAt === "number" && Number.isFinite(ask.expiresAt) && at.now < ask.expiresAt ? "waiting" : "lost";
    }
    if (ask.state === "ended") return typeof ask.taskEnd === "string" && KNOWN_TASK_ENDS.has(ask.taskEnd) ? "settled" : "ended";
    return "settled";
}

/**
 * Whether a task ask that is `lost` on this surface (its turn has ended there) still waits for the person at its runtime:
 * unsettled, inside its time, and the runtime says a task of the run is running. The session's status does not say: a
 * turn ends while the cell it detached goes on.
 * @param ask the held ask
 * @param at whether the runtime reports a running task for the run (absent: this surface cannot say, read as no), and the time
 */
export function taskAskWaitsElsewhere(ask: HeldTaskAsk, at: { tasksRun: boolean | undefined; now: number }): boolean {
    return at.tasksRun === true && taskAskLook(ask, { live: true, now: at.now }) === "waiting";
}

/** What a reader says of a waiting task ask that no answer can reach (`lost`). */
export const TASK_ASK_LOST = "This question can no longer be answered.";

/** What a surface with no card for it says of a task ask its cell still waits on ({@link taskAskWaitsElsewhere}). */
export const TASK_ASK_ELSEWHERE = "Still waiting for approval. Answer it in the browser that runs this session.";

/** What a task ask that ended for a reason this reader does not know says (`ended`): nothing more is invented. */
export const TASK_ASK_ENDED = "Ended.";

/** The settled line for each known `taskEnd` (docs/spec/ASYNC_CALLS.md, "The card"). */
const TASK_END_LINE: Record<NonNullable<StepAsk["taskEnd"]>, string> = {
    finished: "The cell ended before you answered: it finished.",
    cancelled: "The cell ended before you answered: it was cancelled.",
    "run-ended": "The cell ended before you answered: it stopped with the run.",
    "page-left": "The cell ended before you answered: it was stopped when the run left the page it was using.",
    restart: "The extension restarted, and this cell's task did not survive it.",
    "ask-lost": "The extension restarted while this waited, and the question was lost. The cell kept running; this call was refused.",
};

/**
 * The policy that answered an ask, when one did: a settled `allowed` or `denied` ask whose `by` is an object with a string
 * `policy` (`StepAsk.by`). Any other `by`, a record written before `by` existed included, names none, and the ask reads
 * as it did without it. The same for an attached ask and a task ask, on the card and in the exports.
 * @param ask the ask, as held or stored
 * @returns the policy's label, or undefined
 */
export function answeredByPolicy(ask: Pick<StepAsk, "state" | "by">): string | undefined {
    if (ask.state !== "allowed" && ask.state !== "denied") return undefined;
    const by = ask.by as unknown;
    if (!by || typeof by !== "object") return undefined;
    const policy = (by as { policy?: unknown }).policy;
    return typeof policy === "string" ? policy : undefined;
}

/**
 * The line a task ask is drawn with, the same on its card and in the Markdown export (docs/spec/ASYNC_CALLS.md, "The
 * card"). A waiting ask has none: its card draws the buttons. A state the spec gives no task-ask line (`unattended`,
 * `cancelled`, `limit`) has none either, and the caller uses its own words for a nested ask. A call refused without a
 * card is the caller's to word: its `note` is the reason the cell received.
 * @param ask the held ask
 * @param look what {@link taskAskLook} decided for it
 * @returns the line, or null
 */
export function taskAskLine(ask: HeldTaskAsk, look: TaskAskLook): string | null {
    if (look === "waiting") return null;
    if (look === "lost") return TASK_ASK_LOST;
    if (look === "ended") return TASK_ASK_ENDED;
    const policy = answeredByPolicy(ask);
    if (policy !== undefined) return `Answered by a policy: the policy "${policy}" ${ask.state === "allowed" ? "allows" : "refuses"} it.`;
    if (ask.state === "allowed") return "Approved.";
    if (ask.state === "denied") return ask.rest ? "You denied this cell's remaining asks. Calls your policies allow were not affected." : "Denied.";
    if (ask.state === "timeout") return "No one answered in time: denied.";
    if (ask.state === "ended") return Object.hasOwn(TASK_END_LINE, ask.taskEnd ?? "") ? TASK_END_LINE[ask.taskEnd!] : TASK_ASK_ENDED;
    return null;
}

/** Whether an event's `ask` is a task ask a reader may hold. */
function isTaskAsk(a: unknown): a is HeldTaskAsk {
    if (!a || typeof a !== "object") return false;
    const r = a as Record<string, unknown>;
    // A state outside AskState is kept (a newer runtime's); one named like a prototype member is not a state at all.
    if (typeof r.id !== "string" || !r.id || typeof r.state !== "string" || !r.state || r.state in Object.prototype) return false;
    const t = r.task as Record<string, unknown> | null | undefined;
    return !!t && typeof t === "object" && typeof t.id === "string" && !!t.id && Number.isSafeInteger(t.step) && (t.step as number) >= 0;
}

/** The most asks one step may raise. Each waits for the person in turn, so a script looping over a call would otherwise
 *  stack cards without end; past it the call is refused without one. */
export const MAX_ASKS_PER_STEP = 64;

/** The most task asks one run may have waiting for the person at once, across its tasks: a refused one is not waiting. */
export const MAX_WAITING_TASK_ASKS = 8;

// --- the card (slice 2b): what it reads before it draws ---

/**
 * The seq a task ask's card answers under: `task.seq`, the key the worker holds the ask by (`${runId}:${seq}#${id}`,
 * sw-asks.ts). The ONE place the card reads it. Never derived from `task.step`: the step a cell detached from need not
 * be the seq its later call arrived under, and an answer under a wrong seq names another gate. Absent or malformed, the
 * card draws with no buttons.
 * @param ask the held ask
 * @returns a whole non-negative seq, or undefined
 */
export function taskSeqOf(ask: HeldTaskAsk): number | undefined {
    const seq = (ask.task as { seq?: unknown }).seq;
    return typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}

/** What the card draws: `waiting` offers the buttons; `expired` keeps the card and its expiry line with none (the card's
 *  own timer passed `expiresAt`, and the worker's timeout has not landed yet); the rest as {@link TaskAskLook}. */
export type TaskCardLook = "waiting" | "expired" | TaskAskLook;

/**
 * What the card draws for a task ask on a surface that can answer it. Lost only when the run is not live, never on a
 * timer: past `expiresAt` a live run's card keeps its place with no buttons, and its outcome comes from the worker's event
 * alone, so the card never states an outcome the worker has not written.
 * @param ask the held ask
 * @param at whether its run is live here, the time, and whether the card's own expiry timer has fired (a latch: a clock
 *  set backwards afterwards does not bring the buttons back)
 * @returns what to draw
 */
export function taskCardLook(ask: HeldTaskAsk, at: { live: boolean; now: number; expired: boolean }): TaskCardLook {
    if (ask.state !== "pending") return taskAskLook(ask, at);
    if (!at.live) return "lost";
    const due = typeof ask.expiresAt === "number" && Number.isFinite(ask.expiresAt) ? ask.expiresAt : undefined;
    return at.expired || (due !== undefined && at.now >= due) ? "expired" : "waiting";
}

const p2 = (n: number): string => String(n).padStart(2, "0");
const dayOf = (ts: number): string => { const d = new Date(ts); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };

/**
 * A time on the card: `HH:MM` on the day it is read, with its date (`YYYY-MM-DD HH:MM`) on another day.
 * @param ts the time (epoch ms)
 * @param now when it is read
 */
export function taskClock(ts: number, now: number): string {
    const d = new Date(ts);
    const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
    return dayOf(ts) === dayOf(now) ? hm : `${dayOf(ts)} ${hm}`;
}

/** The card's header (docs/spec/ASYNC_CALLS.md, "The card"). */
export const TASK_ASK_HEADER = "An earlier cell is asking for approval";

/** The card's three buttons' tips, through `cursorTipOn` (docs/spec/ASYNC_CALLS.md, "The card"). */
export const TASK_ASK_TIPS = {
    approve: "Run this call. The cell carries on.",
    deny: "Refuse this call. The cell gets an error it can handle, and carries on.",
    rest: "Refuse this call and any later call from this cell that would ask you. Calls your policies allow still run, and other tasks are not affected.",
} as const;

/**
 * The card's subline: the per-turn step the cell detached from, and when.
 * @param ask the held ask
 * @param now when it is read
 */
export function taskAskSubline(ask: HeldTaskAsk, now: number): string {
    return `Detached from step ${ask.task.localStep} at ${taskClock(ask.task.detachedAt, now)}. It kept running and has reached a call that needs you.`;
}

/**
 * The card's expiry line, from the ask's own `expiresAt` (its call's arrival plus `ASK_WAIT_MS`, set once by the worker):
 * a queued ask shown late names its own time, never now plus five minutes. None without a well-formed `expiresAt`.
 * @param ask the held ask
 * @param now when it is read
 */
export function taskAskExpiryLine(ask: HeldTaskAsk, now: number): string | null {
    const at = ask.expiresAt;
    if (typeof at !== "number" || !Number.isFinite(at)) return null;
    return `If no one answers by ${taskClock(at, now)}, this call does not run.`;
}

/** The longest delay `setTimeout` holds; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Arm a card's expiry timer: one timer, `fire` called once at `at`. A delay past what `setTimeout` holds is clamped and
 * re-checked when it fires, so a far `expiresAt` never fires early. Already past, `fire` is called at once.
 * @param at the expiry (epoch ms)
 * @param now the clock
 * @param fire called once, at expiry
 * @param timers the timer functions (tests pass their own)
 * @returns a clear, for the card's cleanup (unmount, settle)
 */
export function armTaskExpiry(at: number, now: () => number, fire: () => void,
    timers: { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: never) => void } = globalThis as never): () => void {
    let handle: unknown;
    let done = false;
    const check = (): void => {
        if (done) return;
        const left = at - now();
        if (left <= 0) { done = true; fire(); return; }
        handle = timers.setTimeout(check, Math.min(left, MAX_TIMER_MS));
    };
    check();
    return () => { if (!done && handle !== undefined) timers.clearTimeout(handle as never); done = true; };
}

/** The tail of each counted line, by cause: what refused the calls without asking the person. */
const REFUSED_WHY = {
    rest: { one: "A later call from this cell was", many: "later calls from this cell were", why: ", because you denied its remaining asks." },
    option: { one: "A call from this cell was", many: "calls from this cell were", why: ": it was detached to refuse anything that needs approval." },
    waiting: { one: "A call from this cell was", many: "calls from this cell were", why: `: the run already had ${MAX_WAITING_TASK_ASKS} calls waiting for your answer.` },
    task: { one: "A call from this cell was", many: "calls from this cell were", why: `: this cell had already asked ${MAX_ASKS_PER_STEP} times.` },
} as const;

/**
 * The counted lines of a task's calls refused without a card (`refused`), one per task per cause, in the order each
 * first appeared; a later refusal updates its line's count. A `limit` carrying `refusedCount` is the task's closing record
 * past its {@link MAX_ASKS_PER_STEP} and counts that many; a `limit` without it is the run's
 * {@link MAX_WAITING_TASK_ASKS} waiting bound and counts one. `refusedCount` on another cause is ignored. An ask the person
 * was shown, and an unknown cause, draw no counted line.
 * @param asks the held asks of one step
 * @returns the lines
 */
export function taskRefusedLines(asks: readonly HeldTaskAsk[]): string[] {
    const counts = new Map<string, { cause: keyof typeof REFUSED_WHY; n: number }>();
    for (const a of asks) {
        if (a.state !== "denied") continue;
        const count = a.refusedCount;
        const cause = a.refused === "rest" || a.refused === "option" ? a.refused
            : a.refused === "limit" ? (typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? "task" : "waiting")
            : undefined;
        if (!cause) continue;
        const key = `${a.task.id}\u0000${cause}`;
        const c = counts.get(key) ?? { cause, n: 0 };
        c.n += cause === "task" ? count! : 1;
        counts.set(key, c);
    }
    return [...counts.values()].map(({ cause, n }) => { const w = REFUSED_WHY[cause]; return n === 1 ? `${w.one} refused without asking you${w.why}` : `${n} ${w.many} refused without asking you${w.why}`; });
}

// --- the cell's code on the card ---

/** The most characters one drawn line of a task card's excerpt holds, the ellipses of a cut included. */
export const EXCERPT_LINE_CAP = 240;

/** The lines drawn either side of the call's span. */
const EXCERPT_CONTEXT = 2;

/** What a task card draws of its cell: `lines` from line `first` (1-based) of the cell, and the `mark` as the span of those
 *  DRAWN lines (the cell's line numbers; the columns are the clipped text's own, an ellipsis counted as one). */
export interface TaskAskExcerpt {
    first: number; lines: string[]; mark: AskSite;
    /** per drawn line, the columns `[s, e)` of the cell's own line it keeps: `lines[i]` is that window with an ellipsis at each end that was cut, so a caller can cut the HIGHLIGHTED line to the same window */
    cuts: { s: number; e: number }[];
}

const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;

/** One line cut to {@link EXCERPT_LINE_CAP}: the window `[s, e)` of `t`, an ellipsis where a side was cut, the cut never inside a surrogate pair. */
function windowOf(t: string, s: number, e: number): { text: string; s: number; e: number } {
    if (s > 0 && isLow(t.charCodeAt(s))) s--;
    const room = (): number => EXCERPT_LINE_CAP - (s > 0 ? 1 : 0) - (e < t.length ? 1 : 0);
    if (e - s > room()) e = s + room();
    if (e < t.length && e > s && isHigh(t.charCodeAt(e - 1))) e--;
    while (e - s > room()) e--;
    if (e < t.length && e > s && isHigh(t.charCodeAt(e - 1))) e--;
    return { text: (s > 0 ? "…" : "") + t.slice(s, e) + (e < t.length ? "…" : ""), s, e };
}

/** A line cut from its start (a context line, or one with no mark on it). */
const headOf = (t: string): { text: string; s: number; e: number } => t.length <= EXCERPT_LINE_CAP ? { text: t, s: 0, e: t.length } : windowOf(t, 0, EXCERPT_LINE_CAP - 1);

/**
 * A line cut so that columns `from` to `to` of it are in view where they fit: the start of the mark always is. The line's
 * start when the mark ends inside it, else the line's end when the mark starts inside that, else a window about the mark; a
 * mark longer than the window shows its start.
 */
function aroundOf(t: string, from: number, to: number): { text: string; s: number; e: number } {
    const n = t.length, body = EXCERPT_LINE_CAP - 1;   // the room left by one ellipsis
    if (n <= EXCERPT_LINE_CAP) return { text: t, s: 0, e: n };
    to = Math.min(to, n);
    if (to <= body) return windowOf(t, 0, body);
    if (from >= n - body) return windowOf(t, n - body, n);
    const mid = EXCERPT_LINE_CAP - 2, len = to - from;
    if (from === 0) return windowOf(t, 0, body);
    const s = len <= mid ? Math.min(Math.max(from - Math.floor((mid - len) / 2), 1), n - 1 - mid) : from;
    return windowOf(t, s, s + mid);
}

/**
 * The lines of a cell a detached task's card shows around the call it is waiting at: {@link EXCERPT_CONTEXT} lines either
 * side of the site's span, clamped to the code, with the span as a mark. DISPLAY ONLY, on the same convention as `askSiteOf`
 * (lines from 1, columns from 0, the end exclusive); the site is held to the code and nothing is drawn when it does not
 * fit, as `askSiteIn` holds it to the worker's. The mark is returned in the DRAWN lines' columns.
 *
 * A drawn line is held to {@link EXCERPT_LINE_CAP}. Past it a line is a window of itself with an ellipsis at each end
 * that was cut, never inside a surrogate pair. A context line is cut from its start. A line the span starts on is
 * windowed so the span's start is in view and, where it fits, its end; a span longer than the window shows its start and
 * the mark runs on to the ellipsis that ends the line. A later line of a span over several lines is cut from its start, and
 * a mark that ends past the cut ends at the cut. With `whole`, no line is cut and the mark is the site's own.
 * @param code the cell's code, the copy whose lines are drawn
 * @param site the task ask's `site`, untrusted in shape
 * @param whole draw every line of the cell, whole
 * @returns what to draw, or undefined when there is no site that holds to the code
 */
export function taskAskExcerpt(code: string | undefined, site: unknown, whole = false): TaskAskExcerpt | undefined {
    const span = askSiteOf(site);
    if (!span || typeof code !== "string") return undefined;
    const all = code.split("\n");
    if (span.line > all.length || span.endLine > all.length) return undefined;
    if (span.col > all[span.line - 1].length || span.endCol > all[span.endLine - 1].length) return undefined;
    if (whole) return { first: 1, lines: all, mark: span, cuts: all.map((t) => ({ s: 0, e: t.length })) };
    const first = Math.max(1, span.line - EXCERPT_CONTEXT), last = Math.min(all.length, span.endLine + EXCERPT_CONTEXT);
    const mark = { ...span };
    const lines: string[] = [], cuts: { s: number; e: number }[] = [];
    for (let n = first; n <= last; n++) {
        const t = all[n - 1];
        if (n === span.line) {
            const to = n === span.endLine ? span.endCol : t.length;
            const w = aroundOf(t, span.col, to);
            lines.push(w.text);
            cuts.push({ s: w.s, e: w.e });
            const at = (c: number): number => Math.min(c - w.s + (w.s > 0 ? 1 : 0), w.text.length);
            mark.col = at(span.col);
            if (n === span.endLine) mark.endCol = at(span.endCol);
        } else {
            const w = headOf(t);
            lines.push(w.text);
            cuts.push({ s: w.s, e: w.e });
            if (n === span.endLine) mark.endCol = Math.min(span.endCol, w.text.length);
        }
    }
    return { first, lines, mark, cuts };
}

/**
 * The code a task card draws its excerpt from: the python_exec step's code as its In block draws it, held to the raw `code`
 * argument the site's offsets are into. When the two differ in length (a reformatted copy) the offsets would box the wrong
 * text, so there is no code and the card draws no site at all.
 * @param st the step the task detached from
 * @returns the code to draw, or undefined
 */
export function taskAskCellCode(st: { tool?: unknown; arguments?: unknown; renderIn?: { type?: unknown; code?: unknown } } | undefined): string | undefined {
    const raw = cellCodeOf(st);
    if (raw === undefined) return undefined;
    const drawn = st?.renderIn?.type === "python-in" && typeof st.renderIn.code === "string" ? st.renderIn.code : raw;
    return drawn.length === raw.length ? drawn : undefined;
}
