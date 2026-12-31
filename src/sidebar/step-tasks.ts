// step-tasks.ts — the background tasks a tool step's call left behind: which feed rows are the step's, what its status dot says of them, and when the feed is asked again.

// A step's record does not name its task (the id is only in the result's TEXT, which anything can write), so the match
// is the feed row's owner: the session, the run, and `owner.step`, which is the call's `seq` (one per tool call across
// the session; not `step` or `localStep`). One call may own several tasks (a script starting two `ml.sh` commands).
//
// NO POLLING. The feed is read once per change of what the surface already hears: the session's background counts, its
// task results, its step list. The task list's own poll stays the only loop, and a session with no sign of a detached
// call is never asked for.

import { signal } from "@preact/signals";
import { useEffect } from "preact/hooks";
import type { TaskBackground, TaskFeed, TaskRow } from "../contract/contract-debug";
import { services } from "./services";
import type { Session } from "./store";

/** What a surface with the session information dialog says of one session: its index row's background counts, how to
 *  open the dialog on its Tasks tab and, where the surface's policy names lead there, on its Access tab at one policy
 *  (`openPolicy`, the sidebar's). Null for a session its index does not list. */
export interface TaskHost { session(hash: string): { background?: TaskBackground; open(): void; openPolicy?(id: string): void } | null }

/** The surface's {@link TaskHost}, or null where there is no session information dialog (the HUD card). */
export const taskHost = signal<TaskHost | null>(null);   // state: plumbing — set by whoever holds the dialog's session store

/**
 * The feed rows one step's call owns. A bare `session` (the sidebar's own) matches a row of the same run; a
 * `runtime:hash` one matches only its own runtime's row.
 * @param rows the feed's rows
 * @param session the session's key in this client
 * @param seq the step's `seq`
 */
export function rowsOfStep(rows: readonly TaskRow[], session: string, seq: number): TaskRow[] {
    const at = session.lastIndexOf(":");
    const run = session.slice(at + 1);
    return rows.filter((r) => r.owner.step === seq && r.owner.run === run && (at < 0 ? r.owner.session.endsWith(`:${run}`) : r.owner.session === session));
}

/** A step's dot as its tasks make it: `Dot`'s own props. */
export interface StepTaskDot { status: "pending" | "ok" | "err"; warn?: string; tip: string; ms?: number }

/** The ends, worst first: the dot takes the first one any task reached, and a mixed set's tip lists them in this order. */
const ENDS = [["failed", "failed"], ["orphaned", "lost"], ["cancelled", "stopped"], ["done", "finished"]] as const;

/** One task's end, as a sentence. `orphaned` is a cancel nobody confirmed, or a call the worker lost: the end is not known. */
const ENDED: Record<(typeof ENDS)[number][0], string> = {
    failed: "Ran in the background and failed.",
    orphaned: "Ran in the background; how it ended is not known, and it may still be running.",
    cancelled: "Ran in the background and was stopped.",
    done: "Ran in the background and finished.",
};

/**
 * What a step's dot says about the tasks its call left, or null for today's dot (none listed, or an end this build does
 * not know). It pulses while any runs or waits; once all have ended it takes the worst end. A `done` task with a
 * non-zero exit code is amber, never plain green.
 * @param rows the step's rows ({@link rowsOfStep})
 * @param o `canOpen`: a click opens the Tasks tab, and the tip says so. `stepFailed`: the step's own result is an error,
 *   which only a failed task says already
 */
export function stepTaskDot(rows: readonly TaskRow[], o: { canOpen: boolean; stepFailed?: boolean }): StepTaskDot | null {
    if (!rows.length) return null;
    const more = o.canOpen ? " Click to open Tasks." : "";
    const open = rows.filter((r) => r.status === "running");
    if (open.length) {
        const lead = open.every((r) => r.queuedBehind !== undefined) ? "Waiting" : "Running";
        return { status: "pending", tip: `${lead} in the background as ${open.length === 1 ? `task ${open[0].id}` : `${open.length} tasks`}.${more}` };
    }
    const counts = ENDS.map(([status, word]) => ({ status, word, n: rows.filter((r) => r.status === status).length })).filter((c) => c.n);
    if (counts.reduce((sum, c) => sum + c.n, 0) !== rows.length) return null;
    const one = rows.length === 1 ? rows[0] : null;
    const worst = counts[0].status;
    const code = one?.end?.code;
    let tip = one ? ENDED[worst]
        : `Ran in the background as ${rows.length} tasks: ${counts.length === 1 ? `all ${counts[0].word}` : counts.map((c) => `${c.n} ${c.word}`).join(", ")}.`;
    if (one && worst === "done" && code) tip += ` It exited with code ${code}.`;
    const stepFailed = !!o.stepFailed && worst !== "failed";
    if (stepFailed) tip += " The step itself failed.";
    tip += more;
    const ms = one?.end ? { ms: Math.max(0, one.end.ms - one.startedMs) } : {};
    const amber = worst === "cancelled" || worst === "orphaned" || (worst === "done" && rows.some((r) => !!r.end?.code));
    if (worst === "failed" || stepFailed) return { status: "err", tip, ...ms };
    return { status: "ok", tip, ...(amber ? { warn: tip } : {}), ...ms };
}

const heard = signal<TaskFeed | null>(null);   // state: cache — the last feed read, every session's rows
let source: unknown;                           // state: cache — the `services().tasks` the cache was read from
const asked = new Map<string, string>();       // state: cache — per session, the change the feed was last read for
let reading = false;                           // state: plumbing — a read is in flight
let stale = false;                             // state: plumbing — something changed while it was
let listening = false;                         // state: plumbing — the document's visibility is watched

/** Read the feed now, once at a time: a change heard during a read makes one more after it. */
export function readTasks(): void {
    const ask = services().tasks;
    if (!ask) return;
    if (reading) { stale = true; return; }
    reading = true;
    stale = false;
    ask().then((feed) => { if (source === ask) heard.value = feed; }, () => { /* the last answer stands */ })
        .finally(() => { reading = false; if (stale) readTasks(); });
}

/** Read the feed if `change` is not what this session's last read was for. */
function heardChange(session: string, change: string): void {
    if (source !== services().tasks) { source = services().tasks; asked.clear(); heard.value = null; }
    if (asked.get(session) === change) return;
    asked.set(session, change);
    if (!listening && globalThis.document) {
        listening = true;
        // Changes made while the page was hidden may not have been heard.
        document.addEventListener("visibilitychange", () => { if (!document.hidden && asked.size) readTasks(); });
    }
    readTasks();
}

/** The feed as one session's rows of the transcript read it: asked for where the session shows a sign of a detached
 *  call, once per change of that sign. */
function useTaskFeed(s: Session | undefined, wanted: boolean): { feed: TaskFeed | null; there: ReturnType<TaskHost["session"]>; sign: boolean } {
    const live = wanted && !!services().tasks && !!s;
    const there = live ? taskHost.value?.session(s.hash) ?? null : null;
    const bg = there?.background ?? s?.background;
    const results = live ? s.says?.filter((m) => m.task).length ?? 0 : 0;
    const sign = live && (!!bg || results > 0 || !!s.taskAsks?.length || !!s.steps?.some((q) => q.tool === "task") || (source === services().tasks && asked.has(s.hash)));
    const change = sign ? `${bg?.running ?? 0}/${bg?.waiting ?? 0}/${results}/${s!.steps?.length ?? 0}` : null;
    useEffect(() => { if (change !== null) heardChange(s!.hash, change); }, [s?.hash, change]);
    // Read before `source` is checked, so the first draw is subscribed to the answer.
    const last = heard.value;
    return { feed: sign && source === services().tasks ? last : null, there, sign: live ? sign : !!(s?.background || s?.says?.some((m) => m.task)) };
}

/**
 * The background tasks of one step, and the way to the Tasks tab where this surface has one. Rows are empty while the
 * step is pending, on a surface with no task feed, and for a session with no sign of a detached call.
 * @param s the step's session
 * @param seq the step's `seq`
 * @param pending the step has not answered: its own dot says what is going on
 */
export function useStepTasks(s: Session | undefined, seq: number | undefined, pending: boolean): { rows: TaskRow[]; open: (() => void) | null; sign: boolean; run: TaskRow[] | null } {
    const { feed, there, sign } = useTaskFeed(s, seq != null);
    const rows = feed && !pending ? rowsOfStep(feed.rows, s!.hash, seq!) : [];
    const run = feed ? feed.rows.filter((r) => r.owner.run === s!.hash.slice(s!.hash.lastIndexOf(":") + 1)) : null;
    return { rows, open: there ? () => there.open() : null, sign, run };
}

/**
 * What a folded run of calls says of the tasks its calls left: the sentence for those not ended (null when none), and
 * the `seq` of each call with a task that failed (a stopped one is not a failure). The match is {@link rowsOfStep}'s.
 * @param s the calls' session
 * @param steps the folded calls
 */
export function useGroupTasks(s: Session | undefined, steps: readonly { seq?: number; pending?: boolean }[]): { running: string | null; failed: ReadonlySet<number> } {
    const { feed } = useTaskFeed(s, true);
    const rows: TaskRow[] = [];
    const failed = new Set<number>();
    for (const st of feed ? steps : []) {
        if (st.pending || st.seq == null) continue;
        const own = rowsOfStep(feed!.rows, s!.hash, st.seq);
        rows.push(...own);
        if (own.some((r) => r.status === "failed")) failed.add(st.seq);
    }
    const dot = stepTaskDot(rows, { canOpen: false });
    return { running: dot?.status === "pending" ? dot.tip : null, failed };
}
