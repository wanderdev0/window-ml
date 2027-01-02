// task-fixture.ts — a typed background-task feed for the web build's demo and the gallery, until the worker's feed lands
// (the async lane's step 5): every status, every stop cost, both marks, a gone session with a task that survives it, a
// summary at the 120-character cap. Stop is a stub that records each call (docs/spec/CHAT_PAGE.md, "Background tasks").

import type { TaskFeed, TaskRow, TaskTailAnswer, TaskTailText, TaskStopAnswer } from "../contract/contract-debug";
import { FETCH_TAIL_ABSENT } from "../agent/fetch-lease";

/** The longest summary the worker sends: 119 characters and the "…" it cuts with. */
export const SUMMARY_AT_CAP = `${"python3 -m pytest tests/ -x --maxfail=3 --durations=20 -k 'not slow and not network' --junitxml=out/report.xml --cov".padEnd(119, "x")}…`;

/**
 * The demo's rows on `runtime`, for the sessions it lists (`waiting`, `chat`) and one it no longer does. Sorted as the feed
 * sorts: by session, then newest start first.
 * @param now the demo's clock
 * @param keys the demo sessions to hang the rows on
 */
export function demoTaskRows(now: number, keys: { waiting: string; chat: string; gone: string }): TaskRow[] {
    const s = 1000, min = 60 * s;
    const owner = (session: string, run: string, step: number | null, gone = false, title: string | null = null) => ({ session, run, step, gone, title });
    const rows: TaskRow[] = [
        { id: "t1", kind: "sh", lifetime: "background", summary: "npm run build -- --watch", status: "running", startedMs: now - 3 * min, owner: owner(keys.waiting, "r2", 4), waiting: false, stopCost: "kills-process" },
        { id: "t2", kind: "python", lifetime: "overran", summary: "train the fare model on 40k rows", status: "running", startedMs: now - 5 * min, owner: owner(keys.waiting, "r2", 3), waiting: false, stopCost: "may-reset-python" },
        { id: "t3", kind: "fetch", lifetime: "overran", summary: "GET https://flights.example/api/fares?from=AMS&to=LIS", status: "done", startedMs: now - 6 * min, owner: owner(keys.waiting, "r2", 2), end: { ms: now - 6 * min + 4200, code: null }, waiting: true, stopCost: "aborts-request" },
        { id: "t4", kind: "exec", lifetime: "background", summary: SUMMARY_AT_CAP, status: "failed", startedMs: now - 7 * min, owner: owner(keys.waiting, "r2", 1), end: { ms: now - 7 * min + 61 * s, code: 2 }, waiting: false, stopCost: "stops-waiting" },
        { id: "t5", kind: "sh", lifetime: "survives", summary: "rsync -a ~/photos/ nas:/backup/photos/", status: "running", startedMs: now - 42 * min, owner: owner(keys.chat, "r1", null), waiting: false, stopCost: "kills-process" },
        { id: "t6", kind: "sh", lifetime: "background", summary: "tail -f /var/log/app.log", status: "cancelled", startedMs: now - 50 * min, owner: owner(keys.chat, "r1", 2), end: { ms: now - 49 * min, code: null }, waiting: false, stopCost: "kills-process" },
        { id: "t7", kind: "python", lifetime: "background", summary: "watch the queue and report every minute", status: "orphaned", startedMs: now - 55 * min, owner: owner(keys.chat, "r1", 1), waiting: false, stopCost: "may-reset-python" },
        { id: "t8", kind: "sh", lifetime: "survives", summary: "./serve.sh --port 8080", status: "running", startedMs: now - 3 * 60 * min, owner: owner(keys.gone, "r9", 6, true, "Local preview server"), waiting: false, stopCost: "kills-process" },
    ];
    return rows;
}

/**
 * The output the web demo's two running rows with a process behind them have so far, as the worker words a tail: the
 * shell's streams (sh-tail.ts `peekDetail`) and a cell's kept lines (sw-python-task.ts `pyTailText`).
 */
export const DEMO_TASK_OUTPUTS: Record<string, Omit<TaskTailText, "status">> = {
    t1: { text: "stdout (125 B so far):\n> vite build --watch\nwatching for file changes...\n✓ 214 modules transformed.\ndist/assets/index.js  412.07 kB\nbuilt in 4.9s\nstderr: empty" },
    t2: { text: "stdout (5 lines so far):\nloaded 40000 rows, 18 features\nfold 1/5: rmse 41.8\nfold 2/5: rmse 40.9\nfold 3/5: rmse 41.2\nmetrics: https://mlflow.example/runs/8c2f41" },
};

/**
 * {@link DEMO_TASK_OUTPUTS} as the web demo answers them: the cell's lines with when each was printed (a shell call has
 * no times).
 * @param now the demo's clock
 */
export function demoTaskOutputs(now: number): Record<string, Omit<TaskTailText, "status">> {
    const marks: [number, number][] = [];
    let at = 0;
    DEMO_TASK_OUTPUTS.t2.text!.split("\n").forEach((line, i) => { if (i) marks.push([at, now - 4 * 60_000 + i * 21_400]); at += line.length + 1; });
    return { ...DEMO_TASK_OUTPUTS, t2: { ...DEMO_TASK_OUTPUTS.t2, marks } };
}

/** What a running task with no line to show answers, by kind, as the worker does: a cell says so in its text, the rest say
 *  why there is none. */
const NO_OUTPUT: Record<TaskRow["kind"], Omit<TaskTailText, "status">> = {
    sh: { text: null, absent: "This host reports a call's output only when it ends." },
    python: { text: "stdout: nothing printed yet" },
    exec: { text: null, absent: "Its console reaches the worker only while tool output streams, which is off in this run, so it cannot be read before it ends; await the task for its output." },
    fetch: { text: null, absent: FETCH_TAIL_ABSENT },
};

/**
 * Many rows over many sessions, for the gallery's long list and a scrolling page.
 * @param now the clock
 * @param n rows
 * @param sessions how many sessions they spread over
 */
export function manyTaskRows(now: number, n = 200, sessions = 12): TaskRow[] {
    const kinds: TaskRow["kind"][] = ["sh", "python", "exec", "fetch"];
    const statuses: TaskRow["status"][] = ["running", "done", "failed", "cancelled", "orphaned"];
    const costs: Record<TaskRow["kind"], TaskRow["stopCost"]> = { sh: "kills-process", python: "may-reset-python", exec: "stops-waiting", fetch: "aborts-request" };
    const rows: TaskRow[] = [];
    for (let i = 0; i < n; i++) {
        const k = kinds[i % kinds.length], st = statuses[i % statuses.length];
        const session = `laptop:${(0xa000 + (i % sessions)).toString(16)}0000`;
        rows.push({ id: `t${i + 1}`, kind: k, lifetime: i % 7 === 0 ? "survives" : i % 2 ? "overran" : "background", summary: `task ${i + 1}: ${k} work item`, status: st,
            startedMs: now - (i + 1) * 37_000, owner: { session, run: `r${i % 3}`, step: i % 5 ? i % 9 : null, gone: false, title: null },
            ...(st === "running" ? {} : { end: { ms: now - (i + 1) * 37_000 + 9000, code: st === "failed" ? 1 : null } }),
            waiting: i % 6 === 0, stopCost: costs[k] });
    }
    return rows.sort((a, b) => (a.owner.session < b.owner.session ? -1 : a.owner.session > b.owner.session ? 1 : b.startedMs - a.startedMs));
}

/** A fixture feed: what the list asks, what Stop calls, and each call recorded. */
export interface FixtureTaskService {
    runtime: string;
    list(): Promise<TaskFeed>;
    cancel(session: string, run: string, id: string, o?: { ifQueued?: boolean }): Promise<TaskStopAnswer>;
    /** every cancel, in order */
    calls: { session: string; run: string; id: string; ifQueued?: boolean }[];
    /** One task's output, as the worker's TASK_TAIL answers it: the answer in `outputs` for its id, else its row's status with
     *  no output; `same` when the asker's `rev` is that answer's. Rejects while `failTail` is set. */
    tail(session: string, run: string, id: string, rev?: string): Promise<TaskTailAnswer>;
    /** every tail asked, in order */
    tailCalls: { session: string; run: string; id: string; rev?: string }[];
    /** what each task's tail answers, by id; a running task with none answers as the worker does for its kind with nothing to show */
    outputs: Record<string, Omit<TaskTailText, "status">>;
    /** while true, each tail read fails */
    failTail: boolean;
    /** the rows as they stand; a test may replace them */
    rows: TaskRow[];
    /** ids whose stop the runtime will not confirm */
    unconfirmed: Set<string>;
    /** how many times the list was asked */
    listed: number;
    /** the runtime's clock less this one's, for `at`: a skewed runtime */
    skewMs: number;
    /** while set, each list waits for it before answering: a request held in flight */
    hold: Promise<void> | null;
}

/**
 * A feed over `rows`: Stop marks a running row `cancelled` and confirms, or `orphaned` unconfirmed for an id in
 * `unconfirmed`, as the worker's table would.
 * @param runtime the runtime it answers for
 * @param rows the starting rows
 * @param clock the feed's clock
 */
export function fixtureTaskService(runtime: string, rows: TaskRow[], clock: () => number = Date.now): FixtureTaskService {
    const svc: FixtureTaskService = {
        runtime, rows, calls: [], tailCalls: [], outputs: {}, failTail: false, unconfirmed: new Set(), listed: 0, skewMs: 0, hold: null,
        list: async () => { svc.listed++; if (svc.hold) await svc.hold; return { rows: svc.rows.map((r) => ({ ...r, owner: { ...r.owner } })), at: clock() + svc.skewMs }; },
        tail: async (session, run, id, rev) => {
            svc.tailCalls.push({ session, run, id, ...(rev !== undefined ? { rev } : {}) });
            const r = svc.rows.find((x) => x.owner.session === session && x.owner.run === run && x.id === id);
            if (!r || svc.failTail) throw new Error("UnknownTask");
            if (rev !== undefined && svc.outputs[id]?.rev === rev) return { status: r.status, same: true };
            return { status: r.status, ...(svc.outputs[id] ?? (r.status === "running" ? NO_OUTPUT[r.kind] : { text: null })) };
        },
        cancel: async (session, run, id, o) => {
            svc.calls.push({ session, run, id, ...(o?.ifQueued ? { ifQueued: true } : {}) });
            const r = svc.rows.find((x) => x.owner.session === session && x.owner.run === run && x.id === id);
            if (!r || r.status !== "running") return { confirmed: false };
            if (o?.ifQueued && !r.queuedBehind) return { confirmed: false, owed: "may-reset-python" };
            const confirmed = !svc.unconfirmed.has(id);
            Object.assign(r, { status: confirmed ? "cancelled" : "orphaned" }, confirmed ? { end: { ms: clock(), code: null } } : {});
            return { confirmed };
        },
    };
    return svc;
}
