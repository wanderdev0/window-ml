// task-rows.ts — the background-task list's rules as pure functions: the row type the worker's feed answers, the words
// each field draws, grouping by session, the filters, what Stop all stops and the running count beside the
// button. The list itself is task-list.tsx; the spec is docs/spec/CHAT_PAGE.md, "Background tasks".

import { TaskRow } from "../contract/contract-debug";
import { fmtAge, fmtDur } from "../sidebar/timestamps";
import type { RuntimeId, SessionKey, SessionSummary } from "../session/session-host";

/** A task's status, by name. */
export type TaskStatusName = TaskRow["status"];
/** Every status, in the order the filters list them. */
export const TASK_STATUSES: readonly TaskStatusName[] = ["running", "done", "failed", "cancelled", "orphaned"];

/** The kind's word on a row's second line. */
export const TASK_KIND_WORDS: Record<TaskRow["kind"], string> = { sh: "Shell", python: "Python", exec: "Script", fetch: "Fetch" };

/** The tool each kind of task runs, as the transcript names it. */
export const TASK_TOOL: Record<TaskRow["kind"], string> = { sh: "ml.sh", python: "python_exec", exec: "exec", fetch: "fetch" };

/** What a row draws for its tool when the feed sent no kind, or one that is not text. */
export const TASK_TOOL_UNKNOWN = "unknown tool";

/**
 * The tool's name a row draws and the filter matches: `TASK_TOOL`'s for the four kinds, the kind itself as text for any
 * other the feed sends (a newer worker), and {@link TASK_TOOL_UNKNOWN} for a row with no kind, a blank one, or one that is not
 * text, so the list never throws or draws "undefined" on one. Own keys only, so a kind named like an Object member
 * ("toString") is still just text.
 * @param kind the row's kind, as the feed sent it
 */
export function taskToolName(kind: unknown): string {
    if (typeof kind !== "string" || !kind.trim()) return TASK_TOOL_UNKNOWN;
    return Object.hasOwn(TASK_TOOL, kind) ? TASK_TOOL[kind as TaskRow["kind"]] : kind;
}

/**
 * The kind's word a row draws: {@link TASK_KIND_WORDS}' for the four kinds, else what {@link taskToolName} answers (the
 * kind's own text, or the fixed word for none).
 * @param kind the row's kind, as the feed sent it
 */
export function taskKindWord(kind: unknown): string {
    return typeof kind === "string" && Object.hasOwn(TASK_KIND_WORDS, kind) ? TASK_KIND_WORDS[kind as TaskRow["kind"]] : taskToolName(kind);
}

/** What a row says about how its task lives. Empty for `overran`, the plain case, which says nothing a person needs. */
export const LIFETIME_WORDS: Record<TaskRow["lifetime"], string> = {
    overran: "",
    background: "Started in the background",
    survives: "Keeps running when the browser closes",
};

/** What Stop does, by `stopCost`: Stop's tip and its accessible description. */
export const STOP_COST_WORDS: Record<TaskRow["stopCost"], string> = {
    "kills-process": "Ends the process.",
    "may-reset-python": "May reset Python: the run's Python names are lost.",
    "aborts-request": "Aborts the request.",
    "stops-waiting": "The run stops waiting; the call itself goes on.",
};

/**
 * The task a row waits for, or null: only a `running` row is queued, so a row marked unconfirmed, or ended, never reads as
 * waiting. A queued row has run nothing.
 * @param r the row
 */
export function queuedBehind(r: Pick<TaskRow, "status" | "queuedBehind">): string | null {
    return r.status === "running" && r.queuedBehind ? r.queuedBehind : null;
}

/** What Stop does to a queued row, in place of its `stopCost`'s words, none of which is true before it starts. */
export const STOP_QUEUED_WORDS = "Nothing of it has run, so nothing is lost.";

/**
 * What Stop does to this row: {@link STOP_QUEUED_WORDS} while it is queued, else its `stopCost`'s words.
 * @param r the row
 */
export function stopWords(r: Pick<TaskRow, "status" | "queuedBehind" | "stopCost">): string {
    return queuedBehind(r) ? STOP_QUEUED_WORDS : STOP_COST_WORDS[r.stopCost];
}

/** The one wording for a stop nobody confirmed: the row, its filter and the Stop-all report. */
export const NOT_CONFIRMED = "not confirmed stopped";

/** A row's second line, in pieces: the kind's word (none on a queued row), then `lead`, the duration and `tail`. */
export interface TaskLine { kind: string | null; lead: string; dur: string | null; tail: string }

/**
 * Where a row stands, in words: "running for 3m", "done in 4.2s", "failed after 1m 1s, exit 2", "not confirmed stopped",
 * or, for a queued row, which task it waits for. An unconfirmed stop has no duration: the task may still be running.
 * @param r the row
 * @param ms how long it has run ({@link taskElapsedMs})
 * @param holder the summary of the task a queued row waits for ({@link waitingFor}); without it the line names the id
 */
export function taskLine(r: Pick<TaskRow, "kind" | "status" | "end" | "queuedBehind">, ms: number, holder?: string | null): TaskLine {
    const behind = queuedBehind(r);
    if (behind) return { kind: null, lead: holder ? `Waiting for “${holder}”` : `queued behind ${behind}`, dur: null, tail: "" };
    const line = (lead: string, dur: string | null = null, tail = ""): TaskLine => ({ kind: taskKindWord(r.kind), lead, dur, tail });
    // An ended row with no end time has no duration to claim.
    const ran = r.end ? fmtDur(ms) : null;
    switch (r.status) {
        case "running": return line("running for ", fmtAge(ms));
        case "done": return ran ? line("done in ", ran) : line("done");
        case "cancelled": return ran ? line("cancelled after ", ran) : line("cancelled");
        case "failed": {
            const code = r.end?.code;
            const exit = typeof code === "number" && Number.isFinite(code) ? `, exit ${code}` : "";
            return ran ? line("failed after ", ran, exit) : line("failed", null, exit);
        }
        case "orphaned": return line(NOT_CONFIRMED);
    }
}

/**
 * The summary of the task a queued row waits for, or null when the feed does not hold it. Looked up by id within the row's
 * own session and run: ids repeat across runs.
 * @param rows the whole feed, never a filtered list
 * @param r the queued row
 */
export function waitingFor(rows: readonly TaskRow[], r: TaskRow): string | null {
    const id = queuedBehind(r);
    if (!id) return null;
    return rows.find((x) => x.id === id && x.owner.session === r.owner.session && x.owner.run === r.owner.run)?.summary || null;
}

/**
 * The row as this client draws it: a running row whose Stop was answered unconfirmed reads as `orphaned`.
 * @param r the row, as the feed sent it
 * @param unconfirmed whether its Stop was not confirmed
 */
export function asSeen(r: TaskRow, unconfirmed: boolean): TaskRow {
    return unconfirmed && r.status === "running" ? { ...r, status: "orphaned" } : r;
}

/** The transcript dot for a row, reusing its colours so the list adds none: running pulses, done is green, failed red, and
 *  a cancelled or unconfirmed stop amber (the dot's `warn`, whose sentence is its tip). A queued row is a still ring. */
export function taskDot(r: Pick<TaskRow, "status" | "queuedBehind">): { status: "pending" | "ok" | "err"; warn?: string; hollow?: boolean; tip?: string } {
    const behind = queuedBehind(r);
    if (behind) return { status: "pending", hollow: true, tip: `Queued behind ${behind}: nothing of it has run.` };
    switch (r.status) {
        case "running": return { status: "pending", tip: "Running in the background." };
        case "done": return { status: "ok" };
        case "failed": return { status: "err" };
        case "cancelled": return { status: "ok", warn: "Cancelled." };
        case "orphaned": return { status: "ok", warn: "Stop was asked for and not confirmed: it may still be running." };
    }
}

/**
 * The dot a filter chip draws: the one {@link taskDot} gives the rows the chip counts, so the two cannot differ.
 * @param name the chip
 */
export function chipDot(name: TaskFilterName): ReturnType<typeof taskDot> {
    return taskDot(name === "waiting" ? { status: "running", queuedBehind: "t0" } : { status: name });
}

/**
 * How long a task has run, in ms: to its end once ended, else to now. `startedMs` is on the runtime's clock; `skewMs` (this
 * client's clock less the runtime's, from the feed's `at`) moves it onto this one, so a skewed device never draws a
 * negative time.
 * @param r the row
 * @param now this client's clock
 * @param skewMs this client's clock minus the runtime's
 */
export function taskElapsedMs(r: Pick<TaskRow, "startedMs" | "end">, now: number, skewMs = 0): number {
    const ms = r.end ? r.end.ms - r.startedMs : now - (r.startedMs + skewMs);
    return Math.max(0, Number.isFinite(ms) ? ms : 0);
}

/** "run <run>, step <step>", or "run <run>" with no step. */
export function taskOwnerText(o: TaskRow["owner"]): string {
    return o.step == null ? `run ${o.run}` : `run ${o.run}, step ${o.step}`;
}

/** One session's rows, under one header. */
export interface TaskGroup { session: string; gone: boolean; title: string | null; rows: TaskRow[] }

/**
 * The rows by session, keeping the feed's order (by session, then newest start first) both of the groups and inside each.
 * A group is `gone` when any of its rows says so; its title is the last known one a row carries.
 * @param rows the feed's rows
 */
export function groupTasks(rows: readonly TaskRow[]): TaskGroup[] {
    const out: TaskGroup[] = [];
    const at = new Map<string, TaskGroup>();
    for (const r of rows) {
        let g = at.get(r.owner.session);
        if (!g) { g = { session: r.owner.session, gone: false, title: null, rows: [] }; at.set(r.owner.session, g); out.push(g); }
        g.rows.push(r);
        if (r.owner.gone) g.gone = true;
        if (g.title == null && r.owner.title != null) g.title = r.owner.title;
    }
    return out;
}

/**
 * What a session's group is headed by, for the header and for the text filter alike: the listed session's title, else its
 * task, else the last known title a row carries. Read from every row, so a filter never changes a header's words.
 * @param rows the feed's rows
 * @param live the listed session of a key, if the list still holds it
 */
export function taskHeadings(rows: readonly TaskRow[], live: (session: string) => { title?: string | null; task?: string | null } | undefined): (session: string) => string {
    const known = new Map(groupTasks(rows).map((g) => [g.session, g.title]));
    return (session) => {
        const s = live(session);
        return s ? s.title || s.task || "Session" : known.get(session) ?? "A session that is gone";
    };
}

/** What a filter chip selects: a status, with the queued rows told apart from the running ones as `waiting`. */
export type TaskFilterName = TaskStatusName | "waiting";

/** The filter chips, in the order drawn, with their labels. */
const FILTER_LABELS: readonly (readonly [TaskFilterName, string])[] = [
    ["running", "Running"], ["waiting", "Waiting"], ["done", "Done"], ["failed", "Failed"], ["cancelled", "Cancelled"], ["orphaned", "Not confirmed stopped"],
];

/** The one chip a row is counted under. */
const filterOf = (r: TaskRow): TaskFilterName => (queuedBehind(r) ? "waiting" : r.status);

/** The page's filters: the chips toggled on (none on means all) and the text typed. */
export interface TaskFilter { statuses: ReadonlySet<TaskFilterName>; text: string }

/** A drawn filter chip. */
export interface TaskChip { name: TaskFilterName; label: string; count: number; on: boolean }

/**
 * The chips to draw: one per filter some row is under, with its count. A selected one that no row is under any more stays,
 * reading 0, so it can be turned off; `waiting` at 0 is not drawn while `running` is on, which covers it.
 * @param rows the rows as drawn ({@link asSeen})
 * @param on the chips toggled on
 */
export function taskChips(rows: readonly TaskRow[], on: ReadonlySet<TaskFilterName>): TaskChip[] {
    return FILTER_LABELS.map(([name, label]) => ({ name, label, count: rows.filter((r) => filterOf(r) === name).length, on: on.has(name) }))
        .filter((c) => c.count > 0 || (c.on && !(c.name === "waiting" && on.has("running"))));
}

/**
 * The chips on after one is clicked. Turning `running` off also drops a `waiting` no row is under, which the address's
 * preset turned on with it and no chip shows.
 * @param on the chips toggled on
 * @param name the chip clicked
 * @param rows the rows as drawn
 */
export function toggleChip(on: ReadonlySet<TaskFilterName>, name: TaskFilterName, rows: readonly TaskRow[]): ReadonlySet<TaskFilterName> {
    const n = new Set(on);
    if (!n.delete(name)) n.add(name);
    else if (name === "running" && !rows.some((r) => filterOf(r) === "waiting")) n.delete("waiting");
    return n;
}

/**
 * The chips `#/tasks/<status>` opens with. The `running` status covers the queued rows, so both its chips.
 * @param status the address's status, or null
 */
export function presetChips(status: TaskStatusName | null): ReadonlySet<TaskFilterName> {
    return new Set(status === "running" ? ["running", "waiting"] : status ? [status] : []);
}

/**
 * The rows the filters let through. The text matches the kind's word, the tool's name, the summary and the session's
 * heading, case-insensitively, as plain text (never a pattern).
 * @param rows the rows as drawn
 * @param f the filters
 * @param heading a session's heading ({@link taskHeadings}); absent, the headings are not searched
 */
export function filterTasks(rows: readonly TaskRow[], f: TaskFilter, heading?: (session: string) => string): TaskRow[] {
    const q = f.text.trim().toLowerCase();
    return rows.filter((r) => (f.statuses.size === 0 || f.statuses.has(filterOf(r)))
        && (!q || [taskKindWord(r.kind), taskToolName(r.kind), r.summary, ...(heading ? [heading(r.owner.session)] : [])].some((w) => w.toLowerCase().includes(q))));
}

/** What Stop all will stop: the running rows shown when its confirm opens, by id, and how many of them may reset
 *  Python. The ids are fixed then, so a task that starts after the count was shown is never stopped by it. `anyQueued`:
 *  one of them was shown queued, so the confirm cannot call them all running. */
export interface StopAllPlan { tasks: { session: string; run: string; id: string; ifQueued?: true }[]; pythonResets: number; anyQueued?: true; selected?: true }

/**
 * The plan for Stop all over the rows on screen. A Python task shown queued is not counted as one that may reset
 * Python, and is marked `ifQueued` so the runtime stops it only while it still is.
 * @param shown the rows the filters let through
 */
export function stopAllPlan(shown: readonly TaskRow[]): StopAllPlan {
    const running = shown.filter((r) => r.status === "running");
    const python = running.filter((r) => r.stopCost === "may-reset-python");
    return { tasks: running.map((r) => ({ session: r.owner.session, run: r.owner.run, id: r.id, ...(r.stopCost === "may-reset-python" && queuedBehind(r) ? { ifQueued: true as const } : {}) })), pythonResets: python.filter((r) => !queuedBehind(r)).length, ...(running.some((r) => queuedBehind(r)) ? { anyQueued: true as const } : {}) };
}

/**
 * The words on the Stop all button: what a click would stop. "Stop all" when nothing narrows the list, else "Stop 2
 * shown", and "Stop shown" when the filters leave nothing running (the button is disabled then).
 * @param n how many tasks the plan would stop
 * @param filtered whether a status filter or search text narrows the list
 * @param selected how many rows are selected: any wins over the other words, as "Stop 3 selected"
 */
export function stopAllLabel(n: number, filtered: boolean, selected = 0): string {
    if (selected) return `Stop ${selected} selected`;
    if (!filtered) return "Stop all";
    return n ? `Stop ${n} shown` : "Stop shown";
}

/**
 * The confirm's words for a plan: "Stop 4 running tasks?" ("Stop 4 tasks?" when one of them is queued) and, when some may
 * reset Python, "2 of them may reset Python: their runs' Python names are lost."
 * @param p the plan
 */
export function stopAllWords(p: StopAllPlan): { title: string; cost: string | null } {
    const n = p.tasks.length;
    const noun = `${p.selected ? "selected " : p.anyQueued ? "" : "running "}${n === 1 ? "task" : "tasks"}`;
    const title = `Stop ${n} ${noun}?`;
    const cost = p.pythonResets === 0 ? null : n === 1 ? "It may reset Python: its run's Python names are lost."
        : `${p.pythonResets} of them may reset Python: ${p.pythonResets === 1 ? "its run's" : "their runs'"} Python names are lost.`;
    return { title, cost };
}

/**
 * The plan's ids still running in the latest feed: one that ended between the confirm and the click is skipped, not
 * stopped and not reported as unconfirmed.
 * @param p the plan fixed when the confirm opened
 * @param rows the latest feed's rows
 */
export function stillRunning(p: StopAllPlan, rows: readonly TaskRow[]): StopAllPlan["tasks"] {
    const live = new Set(rows.filter((r) => r.status === "running").map((r) => `${r.owner.session}\n${r.owner.run}\n${r.id}`));
    return p.tasks.filter((t) => live.has(`${t.session}\n${t.run}\n${t.id}`));
}

/**
 * The Stop all button's tooltip: how to select the rows to stop instead.
 * @param mac whether the modifier is Cmd
 * @param touch whether the primary pointer is a finger
 */
export function selectHint(mac: boolean, touch: boolean): string {
    if (touch) return "Long press tasks to stop only those.";
    return mac ? "Cmd click tasks to stop only those." : "Ctrl click tasks to stop only those.";
}

/** The report after Stop all: "" when every stop was confirmed, else "2 not confirmed stopped". */
export function stopAllReport(confirmed: readonly boolean[]): string {
    const n = confirmed.filter((c) => !c).length;
    return n === 0 ? "" : `${n} ${NOT_CONFIRMED}`;
}

/** The runtime a session key is on (the key splits on its LAST ':'). */
export function runtimeOfKey(key: string): string {
    const i = key.lastIndexOf(":");
    return i < 0 ? "" : key.slice(0, i);
}

/**
 * The count beside the tasks button: running background tasks over the listed sessions of the runtime the feed answers
 * for, from the index (`SessionSummary.background.running`). Another runtime's tasks are not in the feed, so not counted.
 * @param index the listed sessions
 * @param runtime the runtime the feed answers for
 */
export function runningTaskCount(index: ReadonlyMap<SessionKey, SessionSummary>, runtime: RuntimeId): number {
    let n = 0;
    for (const s of index.values()) if (s.id.runtime === runtime) n += Math.max(0, Math.floor(s.background?.running ?? 0));
    return n;
}

/**
 * Whether the button is drawn: some listed session of the feed's runtime reports background work (`background` present).
 * @param index the listed sessions
 * @param runtime the runtime the feed answers for
 */
export function anyBackground(index: ReadonlyMap<SessionKey, SessionSummary>, runtime: RuntimeId): boolean {
    for (const s of index.values()) if (s.id.runtime === runtime && s.background) return true;
    return false;
}

/**
 * Whether a listed session on ANOTHER runtime reports background work, which the page then says it does not list.
 * @param index the listed sessions
 * @param runtime the runtime the feed answers for
 */
export function otherRuntimeTasks(index: ReadonlyMap<SessionKey, SessionSummary>, runtime: RuntimeId): boolean {
    for (const s of index.values()) if (s.id.runtime !== runtime && s.background) return true;
    return false;
}

/** The tasks pill's words and whether it carries the status dot: what one session's background counts say, or null for no pill. */
export type TasksPillWords = { text: string; running: boolean };

/**
 * The tasks pill's words, from ONE session's background counts: "1 task" or "N tasks" while any runs (with the status
 * dot), else "1 result waiting" or "N results waiting" while ended results wait to be read, else null (no pill). Running
 * beats waiting. A count that is not a positive number reads as 0.
 * @param b the session's `SessionSummary.background`, or undefined when it reports none
 */
export function tasksPillWords(b: Pick<NonNullable<SessionSummary["background"]>, "running" | "waiting"> | null | undefined): TasksPillWords | null {
    const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 1 ? Math.floor(x) : 0);
    const running = n(b?.running), waiting = n(b?.waiting);
    if (running) return { text: running === 1 ? "1 task" : `${running} tasks`, running: true };
    if (waiting) return { text: waiting === 1 ? "1 result waiting" : `${waiting} results waiting`, running: false };
    return null;
}

/** The line the page draws when another runtime's sessions report background work. */
export const OTHER_RUNTIMES = "Tasks on other runtimes are not listed here.";

/** A task's key in a list: its session, run and id. */
export const rowKey = (r: Pick<TaskRow, "owner" | "id">) => `${r.owner.session}\n${r.owner.run}\n${r.id}`;
