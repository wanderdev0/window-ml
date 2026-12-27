// task-list.tsx — the background-task list: one row per task, grouped by session on the `#/tasks` page and alone on a
// session summary's tasks tab, with Stop and Stop all. docs/spec/CHAT_PAGE.md, "Background tasks", and
// docs/spec/SESSION_SUMMARY.md, "Tasks tab". The rules are task-rows.ts; this draws them.
//
// Everything a row says comes from the feed (`services().tasks()`), and nothing changes until the feed or a cancel's
// answer says so. The summary and a gone session's title are model- or page-reachable: drawn as text, never markup or a
// link. A link here only opens a view; only Stop and Stop all cancel, and only on a click.

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { SessionKey, SessionSummary } from "../session/session-host";
import { services } from "../sidebar/services";
import { cursorTip, cursorTipOn, cursorTipPlain, Dot, Stamp } from "../sidebar/ui-kit";
import { fmtDur } from "../sidebar/timestamps";
import { fullStamp, truncate } from "../sidebar/format";
import { Dialog } from "../sidebar/dialog";
import { IconChevron, IconDevice, IconStop } from "../sidebar/icons";
import { isMacPlatform } from "../sidebar/transcript/file-goto";
import type { ChatStore } from "./chat-store";
import { mainView, openSession as showSession, useEscapeCloses } from "./nav";
import { SheetHead } from "./settings-page";
import { useTaskSelection } from "./task-select";
import { formatRoute } from "./route";
import {
    chipDot, asSeen, filterTasks, groupTasks, LIFETIME_WORDS, OTHER_RUNTIMES, otherRuntimeTasks, presetChips, queuedBehind,
    stillRunning, STOP_COST_WORDS, stopAllLabel, stopAllPlan, stopAllReport, stopAllWords, stopWords, taskChips, taskDot, taskElapsedMs, taskHeadings,
    selectHint, taskKindWord, taskLine, taskOwnerText, taskToolName, tasksPillWords, toggleChip, waitingFor, type StopAllPlan,
    type TaskFilterName, type TaskStatusName,
} from "./task-rows";
import { type TaskFeed, type TaskRow, type TaskTailAnswer, TaskTailText } from "../contract/contract-debug";

/** How often the list asks the feed again while it is on screen. The async lane's to change; a push feed replaces it. */
export const TASK_POLL_MS = 2000;

/** The status the `#/tasks/<status>` address presets, read once by the page as it opens; toggling a filter never writes it
 *  back. Set by the router. */
export const tasksPreset = signal<TaskStatusName | null>(null);   // state: ui — the status an address asked the tasks page to open filtered by

/** What the list has from the feed: nothing to ask (`absent`), not yet answered, or the last answer and when it came. */
export type TaskFeedState = { kind: "absent" } | { kind: "loading" } | { kind: "ready"; feed: TaskFeed; receivedAt: number };

/**
 * The feed, asked now and again every {@link TASK_POLL_MS} while the document is visible. A surface whose services have no
 * `tasks` member is `absent`, and nothing polls. `refresh` asks at once (after a Stop).
 */
export function useTaskFeed(): { state: TaskFeedState; refresh: () => void } {
    const ask = services().tasks;
    const [state, setState] = useState<TaskFeedState>(ask ? { kind: "loading" } : { kind: "absent" });
    const live = useRef(true);
    const pull = useRef<() => void>(() => {});
    useEffect(() => {
        live.current = true;
        if (!ask) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const hidden = () => globalThis.document?.hidden === true;
        const once = async () => {
            clearTimeout(timer);
            try {
                const feed = await ask();
                if (live.current) setState({ kind: "ready", feed, receivedAt: Date.now() });
            } catch { /* keep the last answer; the next poll tries again */ }
            if (live.current && !hidden()) timer = setTimeout(once, TASK_POLL_MS);
        };
        pull.current = () => void once();
        const onVis = () => { if (!hidden()) void once(); else clearTimeout(timer); };
        document.addEventListener("visibilitychange", onVis);
        void once();
        return () => { live.current = false; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); };
    }, [ask]);
    return { state, refresh: () => pull.current() };
}

/** How often the open detail asks for the task's output again while it is on screen and the task runs. A push feed replaces it. */
export const TASK_TAIL_MS = 1000;

/** What the output box says for one answer of `taskTail`: the text, or the executor's own sentence where there is none. */
function outputState(a: TaskTailText): TaskOutputState {
    return a.text ? { kind: "text", text: a.text } : { kind: "absent", sentence: a.absent ?? "" };
}

/**
 * One task's output for its open detail: `taskTail` asked now and every {@link TASK_TAIL_MS}, only while the detail is open AND the
 * document is visible AND the task runs. It stops when the detail closes, when the document is hidden (and asks again as it is
 * shown), and when the task ends, after one last read that gives the stored result. A failed read is `error`, with `retrying`
 * only when a next read is scheduled. Reads, never writes: the worker's answer changes nothing about the task.
 * @param row the task, or null
 * @param open whether its detail is open
 */
export function useTaskOutput(row: TaskRow | null, open: boolean): TaskOutputState {
    const read = services().taskTail;
    const [state, setState] = useState<TaskOutputState>({ kind: "loading" });
    const key = row ? rowKey(row) : "";
    const running = row?.status === "running";
    // A different task, or the same one shown again, starts from "Reading output…", not from what it said before.
    useEffect(() => { setState({ kind: "loading" }); }, [key, open]);
    useEffect(() => {
        if (!open || !row || !read) return;
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let latest = 0;   // the newest read: an older one still in flight neither schedules nor overwrites
        const hidden = () => globalThis.document?.hidden === true;
        const next = () => live && running && !hidden();
        const once = async () => {
            clearTimeout(timer);
            const mine = ++latest;
            let answer: TaskTailAnswer | null = null;
            try { answer = await read(row.owner.session, row.owner.run, row.id); } catch { answer = null; }
            if (!live || mine !== latest) return;
            const again = next();
            if (!answer) setState({ kind: "error", retrying: again });
            else if (!answer.same) setState(outputState(answer));   // `same`: what is drawn stands
            if (again) timer = setTimeout(() => void once(), TASK_TAIL_MS);
        };
        const onVis = () => { if (!hidden()) void once(); else { clearTimeout(timer); latest++; } };
        document.addEventListener("visibilitychange", onVis);
        if (!hidden()) void once();
        return () => { live = false; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); };
    }, [key, open, running, read]);
    return state;
}

/**
 * One list's open detail: at most one row open, by key. Opening another closes the first; a second click on the open row
 * closes it. Absent (`toggle` undefined) where the surface has no `taskTail`, so no row has a disclosure.
 */
function useOpenRow(): { openKey: string | null; toggle: ((r: TaskRow) => void) | undefined } {
    const [openKey, setOpen] = useState<string | null>(null);
    const toggle = services().taskTail ? (r: TaskRow) => setOpen((k) => (k === rowKey(r) ? null : rowKey(r))) : undefined;
    return { openKey, toggle };
}

/** A row with its detail: {@link TaskRowView} plus the output it reads while open. The one row both lists draw. */
function OpenableRow({ row, open, onToggle, ...rest }: { row: TaskRow; now: number; skewMs: number; unconfirmed: boolean; open: boolean; onToggle: (() => void) | undefined; onStop?: (r: TaskRow) => void; onOpen?: (r: TaskRow) => void; waitingFor?: string | null; selectKey?: string; selected?: boolean }) {
    // A queued task has run nothing, so there is no output to ask for until it starts.
    const output = useTaskOutput(row, open && !queuedBehind(row));
    return <TaskRowView row={row} open={open} onToggle={onToggle} output={output} {...rest} />;
}

/** This client's clock, ticking once a second while `on`: a running row's elapsed time moves without asking the feed. */
function useNow(on: boolean): number {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        if (!on) return;
        const t = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(t);
    }, [on]);
    return now;
}

/** Whether a row's elapsed time moves: it runs, and is not queued. */
const ticks = (r: TaskRow) => r.status === "running" && !queuedBehind(r);

/** One task's Stop, asked through the confirm only when it may reset Python. */
const stopAsk = signal<{ row: TaskRow; go: () => void } | null>(null);   // state: ui — the one Stop confirm open, if any

/**
 * Stop one task: `cancelTask` at once, except for a task whose stop may reset Python, which asks first and names that
 * cost. A queued one has run nothing, so it is sent at once with `ifQueued`; the list polls, so it may have started, and the
 * runtime then answers `owed`, which opens the same confirm. An unconfirmed answer marks the row until the feed says otherwise.
 */
function useStop(refresh: () => void): { stop: (r: TaskRow) => void; unconfirmed: ReadonlySet<string> } {
    const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<string>>(new Set());
    // An `owed` answer that arrives after the list left the screen opens nothing: the confirm would appear on a later view.
    const live = useRef(true);
    useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
    const send = async (r: TaskRow, o?: { ifQueued?: boolean }) => {
        const cancel = services().cancelTask;
        if (!cancel) return;
        const k = rowKey(r);
        try {
            const { confirmed, owed } = await cancel(r.owner.session, r.owner.run, r.id, o);
            // Never over a confirm already open: its title names no task, so a swap would stop one the person did not mean.
            if (owed) { if (live.current) stopAsk.value ??= { row: r, go: () => void send(r) }; }
            else if (!confirmed) setUnconfirmed((s) => new Set(s).add(k));
        } catch { setUnconfirmed((s) => new Set(s).add(k)); }
        refresh();
    };
    const stop = (r: TaskRow) => {
        if (r.stopCost !== "may-reset-python") void send(r);
        else if (queuedBehind(r)) void send(r, { ifQueued: true });
        else stopAsk.value = { row: r, go: () => void send(r) };
    };
    return { stop, unconfirmed };
}

const rowKey = (r: Pick<TaskRow, "owner" | "id">) => `${r.owner.session}\n${r.owner.run}\n${r.id}`;

/**
 * One background task as a row: what it runs, then one quiet line with its kind and where it stands, then Stop while it
 * runs and a chevron that opens its detail. A queued one says which task it waits for. Its id, run, step and start time
 * are in the row's tooltip and in the detail.
 * @gallery {"row":{"id":"t3","kind":"sh","lifetime":"survives","summary":"npm run build -- --watch","status":"running","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"waiting":false,"stopCost":"kills-process"},"now":1795100095000}
 * @gallery queued {"row":{"id":"t4","kind":"python","lifetime":"overran","summary":"score = evaluate(model, holdout)","status":"running","queuedBehind":"t3","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":5,"gone":false,"title":null},"waiting":false,"stopCost":"may-reset-python"},"now":1795100095000,"open":false,"waitingFor":"train the fare model on 40k rows"}
 * @gallery detail queued {"row":{"id":"t4","kind":"python","lifetime":"overran","summary":"score = evaluate(model, holdout)","status":"running","queuedBehind":"t3","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":5,"gone":false,"title":null},"waiting":false,"stopCost":"may-reset-python"},"now":1795100095000,"open":true}
 * @gallery detail running, text {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"running","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "text", "text": "> app@1.4.0 build\n> vite build\nvite v5.4.2 building for production...\ntransforming (212) src/main.tsx\n✓ 214 modules transformed.\nrendering chunks...\ndist/index.html                   0.46 kB │ gzip:  0.30 kB\ndist/assets/index-Bq3x9.css      11.82 kB │ gzip:  3.02 kB\ndist/assets/vendor-Ck2d1.js     142.07 kB │ gzip: 45.88 kB\ndist/assets/index-D81fa.js      318.55 kB │ gzip: 98.40 kB\ncomputing gzip size...\nbuilt in 4.91s\nwatching for file changes...\nchange detected: src/App.tsx\nrebuilt in 0.38s"}}
 * @gallery detail done, exit 0 {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"done","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"end":{"ms":1795100061000,"code":0},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "text", "text": "> app@1.4.0 build\n> vite build\nvite v5.4.2 building for production...\ntransforming (212) src/main.tsx\n✓ 214 modules transformed.\nrendering chunks...\ndist/index.html                   0.46 kB │ gzip:  0.30 kB\ndist/assets/index-Bq3x9.css      11.82 kB │ gzip:  3.02 kB\ndist/assets/vendor-Ck2d1.js     142.07 kB │ gzip: 45.88 kB\ndist/assets/index-D81fa.js      318.55 kB │ gzip: 98.40 kB\ncomputing gzip size...\nbuilt in 4.91s\nwatching for file changes...\nchange detected: src/App.tsx\nrebuilt in 0.38s"}}
 * @gallery detail failed, exit 2 {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"failed","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"end":{"ms":1795100008000,"code":2},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "text", "text": "> app@1.4.0 build\n> vite build\nerror during build:\nError: Could not resolve \"./Missing\" from \"src/App.tsx\"\n    at error (node_modules/rollup/dist/shared/rollup.js:2010:30)\nnpm ERR! Lifecycle script `build` failed with error: exit 2"}}
 * @gallery detail absent {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"running","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "absent", "sentence": "No output yet: the task has printed nothing."}}
 * @gallery detail loading {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"running","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "loading"}}
 * @gallery detail error, retrying {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"running","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "error", "retrying": true}}
 * @gallery detail error, final {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"done","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"end":{"ms":1795100061000,"code":0},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "error", "retrying": false}}
 * @gallery detail waiting {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"done","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"end":{"ms":1795100061000,"code":0},"waiting":true,"stopCost":"kills-process"},"now":1795100095000,"open":true,"output":{"kind": "text", "text": "> app@1.4.0 build\n> vite build\nvite v5.4.2 building for production...\ntransforming (212) src/main.tsx\n✓ 214 modules transformed.\nrendering chunks...\ndist/index.html                   0.46 kB │ gzip:  0.30 kB\ndist/assets/index-Bq3x9.css      11.82 kB │ gzip:  3.02 kB\ndist/assets/vendor-Ck2d1.js     142.07 kB │ gzip: 45.88 kB\ndist/assets/index-D81fa.js      318.55 kB │ gzip: 98.40 kB\ncomputing gzip size...\nbuilt in 4.91s\nwatching for file changes...\nchange detected: src/App.tsx\nrebuilt in 0.38s"}}
 * @gallery closed, with a toggle {"row":{"id":"t1","kind":"sh","lifetime":"background","summary":"npm run build -- --watch","status":"running","startedMs":1795100000000,"owner":{"session":"laptop:3f9a0c21","run":"r7","step":4,"gone":false,"title":null},"waiting":false,"stopCost":"kills-process"},"now":1795100095000,"open":false}
 * @group chat
 */
export function TaskRowView({ row, now, skewMs = 0, unconfirmed = false, waitingFor: holder, onStop, onOpen, open = false, onToggle, output, selectKey, selected = false }: {
    row: TaskRow; now: number; skewMs?: number; unconfirmed?: boolean;
    /** the summary of the task a queued row waits for; absent, the row names its id */
    waitingFor?: string | null;
    /** the detail below the row is open; drawn only with `onToggle` */
    open?: boolean;
    /** opens or closes the detail; absent, the row has no disclosure and no detail */
    onToggle?: () => void;
    /** what the detail's output box says; absent, it reads as loading */
    output?: TaskOutputState;
    onStop?: (r: TaskRow) => void;
    /** opens the session at the step that started the task; absent, the summary is only text */
    onOpen?: (r: TaskRow) => void;
    /** the key a selectable row is selected by; absent, it cannot be */
    selectKey?: string;
    selected?: boolean;
}) {
    const r = asSeen(row, unconfirmed);
    const tool = taskToolName(r.kind);
    const line = taskLine(r, taskElapsedMs(r, now, skewMs), holder);
    // Every value in it is from outside or ours: all text nodes, never a string tip (which would be read as markdown).
    const tip = cursorTipPlain(<TaskTip row={r} skewMs={skewMs} />);
    return (
        <li class={`task-row st-${r.status}${onToggle && open ? " task-open" : ""}${selected ? " task-selected" : ""}`} data-task={r.id} data-sel={selectKey}>
            <Dot {...taskDot(r)} />
            <span class="task-main">
                {/* `aria-selected` is not allowed on a list item, so the row says it in words. */}
                {selected ? <span class="task-sel-word">Selected</span> : null}
                {/* MODEL-WRITTEN: a text node, never HTML or a link (task-rows.ts, `summary`). */}
                {onOpen
                    ? <button type="button" class="task-sum task-go" aria-description="Open the session that started it" {...tip} onClick={() => { cursorTip.value = null; onOpen(row); }}>{r.summary}</button>
                    : <span class="task-sum" {...tip}>{r.summary}</span>}
                <span class="task-meta">
                    <span class="task-words" {...tip}>
                        {line.kind ? <><span class="task-kind">{line.kind}</span> · </> : null}
                        <span class="task-status">{line.lead}{line.dur ? <span class="task-elapsed">{line.dur}</span> : null}{line.tail}</span>
                        {r.waiting ? <> · <span class="task-waiting">result not read yet</span></> : null}
                    </span>
                    {r.lifetime === "survives" ? <span class="task-mark task-survives" aria-label={LIFETIME_WORDS.survives} {...cursorTipPlain(LIFETIME_WORDS.survives)}><IconDevice /></span> : null}
                </span>
            </span>
            {r.status === "running" && onStop
                ? <button type="button" class="tt hbtn task-stop" aria-label={`Stop ${tool}`} aria-description={stopWords(r)}
                    {...cursorTipPlain(`Stop. ${stopWords(r)}`)} onClick={() => { cursorTip.value = null; onStop(row); }}><IconStop /></button>
                : null}
            {onToggle
                ? <button type="button" class={`tt hbtn task-disc${open ? " open" : ""}`} aria-expanded={open} aria-label={open ? TASK_HIDE_OUTPUT : TASK_SHOW_OUTPUT}
                    {...(open ? cursorTipOn("Hide this task's output") : cursorTipOn("Show this task's output"))} onClick={() => { cursorTip.value = null; onToggle(); }}><IconChevron /></button>
                : null}
            {onToggle && open ? <TaskDetail row={r} now={now} skewMs={skewMs} output={output ?? { kind: "loading" }} /> : null}
        </li>
    );
}

/** A row's tooltip: the whole of what it runs, then what the row itself leaves out (id, kind, run, step, start). */
function TaskTip({ row: r, skewMs }: { row: TaskRow; skewMs: number }) {
    const behind = queuedBehind(r);
    return (
        <span class="task-tip">
            <span class="task-tip-sum">{r.summary}</span>
            <span>Task {r.id} · {taskKindWord(r.kind)} · {taskOwnerText(r.owner)}</span>
            <span>{behind ? "Queued" : "Started"} {fullStamp(r.startedMs + skewMs)}</span>
            {behind || LIFETIME_WORDS[r.lifetime] ? <span>{behind ? `Queued behind ${behind}` : LIFETIME_WORDS[r.lifetime]}</span> : null}
        </span>
    );
}

/** The disclosure's tip and name on a closed row. */
const TASK_SHOW_OUTPUT = "Show this task's output";
/** The disclosure's tip and name on an open row. */
const TASK_HIDE_OUTPUT = "Hide this task's output";

/** What a task's output box holds: still being read, the text, the executor's own sentence for no text, or a failed read. */
export type TaskOutputState =
    | { kind: "loading" }
    | { kind: "text"; text: string }
    | { kind: "absent"; sentence: string }
    | { kind: "error"; retrying: boolean };

/** The output box's words for the states that carry none of their own. */
const OUTPUT_WORDS = { queued: "Nothing of it has run yet.", loading: "Reading output…", errorRetrying: "Could not read the output; trying again.", error: "Could not read the output." };

/**
 * The output as typed, in a box that stays at its newest line while the task runs, unless the person scrolled up in it (they
 * are back at the bottom again when they scroll down to it).
 */
function OutputText({ text, follow }: { text: string; follow: boolean }) {
    const box = useRef<HTMLPreElement>(null);
    const pinned = useRef(true);   // state: plumbing — whether the box was at its end before the text last changed
    useEffect(() => {
        const el = box.current;
        if (el && follow && pinned.current) el.scrollTop = el.scrollHeight;
    }, [text, follow]);
    const onScroll = () => {
        const el = box.current;
        if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
    };
    return <pre class="task-out" ref={box} onScroll={onScroll}>{text}</pre>;
}

/**
 * A task's detail, under its row: the row's fields with labels, then its output, never an empty box. Labels are ours;
 * everything that came from outside (output, the absent sentence, the run's words) is a text node, never markup.
 */
function TaskDetail({ row: r, now, skewMs, output }: { row: TaskRow; now: number; skewMs: number; output: TaskOutputState }) {
    const running = r.status === "running";
    const behind = queuedBehind(r);
    const field = (label: string, value: ComponentChildren) => <><dt>{label}</dt><dd>{value}</dd></>;
    return (
        <div class="task-detail">
            <dl class="task-fields">
                {field("Task", `${r.id} · ${taskToolName(r.kind)}`)}
                {field(behind ? "Queued" : "Started", <Stamp ts={r.startedMs + skewMs} />)}
                {behind ? field("Behind", behind) : field(running ? "Elapsed" : "Ran for", fmtDur(taskElapsedMs(r, now, skewMs)))}
                {field("Run", r.owner.step == null ? r.owner.run : `${r.owner.run}, step ${r.owner.step}`)}
                {!behind && LIFETIME_WORDS[r.lifetime] ? field("Note", LIFETIME_WORDS[r.lifetime]) : null}
                {running ? field("If stopped", stopWords(r)) : null}
                {r.end && r.end.code != null ? field("Exit code", String(r.end.code)) : null}
            </dl>
            {r.waiting ? <span class="task-mark task-waiting">Result not read yet</span> : null}
            <h4 class="task-detail-h">Output</h4>
            {behind ? <p class="task-out task-out-note">{OUTPUT_WORDS.queued}</p>
                : output.kind === "text"
                ? <OutputText text={output.text} follow={running} />
                : output.kind === "absent" && !output.sentence ? null
                : <p class="task-out task-out-note">{output.kind === "loading" ? OUTPUT_WORDS.loading
                    : output.kind === "absent" ? output.sentence
                    : output.retrying ? OUTPUT_WORDS.errorRetrying : OUTPUT_WORDS.error}</p>}
        </div>
    );
}

/**
 * The tasks pill, as the composer's tools row draws it: this session's background count in words (`tasksPillWords`) with
 * the status dot while any runs. Nothing when the session has neither running nor waiting tasks. A click calls `onOpen`.
 * @gallery 1 task {"running":1,"waiting":0}
 * @gallery 3 tasks {"running":3,"waiting":0}
 * @gallery 1 result waiting {"running":0,"waiting":1}
 * @gallery 2 results waiting {"running":0,"waiting":2}
 * @gallery running beats waiting {"running":2,"waiting":4}
 * @group chat
 */
export function TasksPill({ running, waiting, onOpen }: { running: number; waiting: number; onOpen: () => void }) {
    const w = tasksPillWords({ running, waiting });
    if (!w) return null;
    return (
        <button type="button" class="tp-pill tasks-pill" onClick={onOpen}>
            {w.running ? <Dot status="pending" /> : null}
            <span class="tp-pill-text">{w.text}</span>
        </button>
    );
}

/** The confirm a Stop that may reset Python goes through, and nothing else does. Mounted by the page and the tab. */
function StopConfirm() {
    const a = stopAsk.value;
    const cancel = useRef<HTMLButtonElement>(null);
    if (!a) return null;
    const close = () => (stopAsk.value = null);
    return (
        <Dialog onClose={close} labelledBy="task-stop-h" describedBy="task-stop-p" alert initialFocus={cancel}>
            <h2 id="task-stop-h">Stop this Python task?</h2>
            <p id="task-stop-p">{STOP_COST_WORDS["may-reset-python"]} This cannot be undone.</p>
            <div class="chat-dialog-actions">
                <button ref={cancel} class="btn" onClick={close}>Cancel</button>
                <button class="btn primary destructive" onClick={() => { close(); a.go(); }}>Stop</button>
            </div>
        </Dialog>
    );
}

/** What the list says when the feed has nothing to draw, or null when it has rows. */
function feedEmpty(state: TaskFeedState, none: string): string | null {
    if (state.kind === "absent") return "This runtime does not report background tasks.";
    if (state.kind === "loading") return null;
    return state.feed.rows.length ? null : none;
}

/** The clock skew the feed implies: this client's clock less the runtime's, when it answered. */
const skewOf = (state: TaskFeedState) => (state.kind === "ready" ? state.receivedAt - state.feed.at : 0);

/**
 * The tasks page (`#/tasks`): every task the feed holds, a header per session, status and text filters, and "Stop all"
 * over the running rows shown, or over the ones selected among them.
 * @gallery none needs a task feed installed; the custom entry `tasks-page` (task-list.gallery.tsx) draws it over the fixture
 */
export function TasksPage({ store }: { store: Pick<ChatStore, "index"> }) {
    const { state, refresh } = useTaskFeed();
    const rows = state.kind === "ready" ? state.feed.rows : [];
    const [statuses, setStatuses] = useState<ReadonlySet<TaskFilterName>>(() => presetChips(tasksPreset.value));
    const [text, setText] = useState("");
    const now = useNow(rows.some(ticks));
    const { stop, unconfirmed } = useStop(refresh);
    // The filters and their counts read the rows as drawn, so an unconfirmed stop is filed as one.
    const seen = rows.map((r) => asSeen(r, unconfirmed.has(rowKey(r))));
    const index = store.index.value;
    const heading = taskHeadings(rows, (k) => index.get(k as SessionKey));
    const shown = filterTasks(seen, { statuses, text }, heading);
    const groups = groupTasks(shown);
    const { openKey, toggle: toggleOpen } = useOpenRow();
    // `earlier`: the answers of the Stop all this one follows up, so its report still counts them.
    const [plan, setPlan] = useState<(StopAllPlan & { earlier?: boolean[] }) | null>(null);
    const [report, setReport] = useState("");
    const runtime = services().tasksRuntime;
    const others = runtime ? otherRuntimeTasks(index, runtime) : false;
    const skew = skewOf(state);
    const stopAll = async (p: StopAllPlan & { earlier?: boolean[] }) => {
        setPlan(null);
        if (p.selected) clear();
        const cancel = services().cancelTask;
        if (!cancel) return;
        // Only the ids shown when the confirm opened, and of those only the ones the latest feed still has running.
        const go = stillRunning(p, rows);
        const sent = await Promise.all(go.map(async (t) => ({
            t, a: await cancel(t.session, t.run, t.id, t.ifQueued ? { ifQueued: true } : undefined).catch(() => ({ confirmed: false, owed: undefined })),
        })));
        const answers = [...(p.earlier ?? []), ...sent.filter((x) => !x.a.owed).map((x) => x.a.confirmed)];
        setReport(stopAllReport(answers));
        // Shown queued and started since: nothing of those was stopped, so ask about exactly them, as a Stop all of their own.
        const owed = sent.filter((x) => x.a.owed).map(({ t }) => ({ session: t.session, run: t.run, id: t.id }));
        if (owed.length) setPlan((open) => open ?? { tasks: owed, pythonResets: owed.length, earlier: answers });
        refresh();
    };
    const empty = feedEmpty(state, "No background tasks.");
    // Stop all reads the feed's own rows: one drawn as not confirmed stopped, which the feed still has running, is sent again.
    const shownKeys = new Set(shown.map(rowKey));
    const stoppable = rows.filter((r) => shownKeys.has(rowKey(r)) && r.status === "running");
    const selectable = new Set(services().cancelTask ? stoppable.map(rowKey) : []);
    const { selected, clear, rowProps } = useTaskSelection([...selectable]);
    useEscapeCloses(undefined, clear);
    const planNow = (): StopAllPlan => (selected.size
        ? { ...stopAllPlan(stoppable.filter((r) => selected.has(rowKey(r)))), selected: true }
        : stopAllPlan(stoppable));
    const stopButton = useRef<HTMLButtonElement>(null);
    // The focus goes first: the Clear button is gone once nothing is selected.
    const clearByButton = () => { stopButton.current?.focus(); clear(); };
    const selectTip = selectHint(isMacPlatform(), globalThis.matchMedia?.("(pointer: coarse)").matches === true);
    return (
        <main class="chat-main chat-settings chat-tasks" aria-label="Background tasks">
            <div class="view chat-sheet-scroll">
                <div class="chat-sheet-col" {...rowProps}>
                    <SheetHead title="Background tasks" back="Close" />
                    {state.kind !== "absent" ? (
                        <div class="task-tools">
                            {rows.length || statuses.size ? (
                                <div class="task-filters" role="group" aria-label="Show tasks that are">
                                    <button type="button" class={`task-filter${statuses.size ? "" : " on"}`} aria-pressed={!statuses.size} onClick={() => setStatuses(new Set())}>All</button>
                                    {taskChips(seen, statuses).map((c) => (
                                        <button key={c.name} type="button" class={`task-filter${c.on ? " on" : ""}`} aria-pressed={c.on}
                                            onClick={() => setStatuses((cur) => toggleChip(cur, c.name, seen))}><Dot {...chipDot(c.name)} bare />{c.label} <span class="task-filter-n">{c.count}</span></button>
                                    ))}
                                </div>
                            ) : null}
                            <input type="search" class="task-find" placeholder="Search" aria-label="Search tasks"
                                value={text} onInput={(e) => setText((e.target as HTMLInputElement).value)} />
                            <button ref={stopButton} type="button" class="btn task-stop-all" disabled={!stoppable.length || !services().cancelTask}
                                {...(services().cancelTask ? cursorTipOn(selectTip) : {})}
                                onClick={() => { cursorTip.value = null; setPlan(planNow()); }}><IconStop />{stopAllLabel(planNow().tasks.length, statuses.size > 0 || !!text.trim(), selected.size)}</button>
                            {selected.size ? <button type="button" class="btn task-clear" onClick={clearByButton}>Clear</button> : null}
                        </div>
                    ) : null}
                    {report ? <p class="task-report" role="status">{report}</p> : null}
                    {others ? <p class="chat-set-lede task-others">{OTHER_RUNTIMES}</p> : null}
                    {empty ? <p class="chat-set-lede">{empty}</p>
                        : rows.length && !shown.length ? <p class="chat-set-lede">No tasks match.</p>
                        : groups.map((g) => {
                            const s = index.get(g.session as SessionKey);
                            const title = heading(g.session);
                            return (
                                <section class="task-group" key={g.session} aria-label={title}>
                                    <h2 class="task-group-head">
                                        {s ? <button type="button" class="chat-link task-head-go" data-inline-target onClick={() => openSession(g.session)}>{truncate(title, 120)}</button>
                                            : <span class="task-gone">{truncate(title, 120)}</span>}
                                    </h2>
                                    <ul class="task-list">
                                        {g.rows.map((r) => <OpenableRow key={rowKey(r)} row={r} selectKey={selectable.has(rowKey(r)) ? rowKey(r) : undefined} selected={selected.has(rowKey(r))} now={now} skewMs={skew} unconfirmed={unconfirmed.has(rowKey(r))}
                                            waitingFor={waitingFor(rows, r)} open={openKey === rowKey(r)} onToggle={toggleOpen ? () => toggleOpen(r) : undefined}
                                            onStop={services().cancelTask ? stop : undefined} onOpen={s ? openTask : undefined} />)}
                                    </ul>
                                </section>
                            );
                        })}
                </div>
            </div>
            {plan ? <StopAllConfirm plan={plan} onCancel={() => setPlan(null)} onGo={() => void stopAll(plan)} /> : null}
            <StopConfirm />
        </main>
    );
}

/** The one confirm Stop all goes through: the count, and how many of them may reset Python. */
function StopAllConfirm({ plan, onCancel, onGo }: { plan: StopAllPlan; onCancel: () => void; onGo: () => void }) {
    const cancel = useRef<HTMLButtonElement>(null);
    const w = stopAllWords(plan);
    return (
        <Dialog onClose={onCancel} labelledBy="task-all-h" describedBy="task-all-p" alert initialFocus={cancel}>
            <h2 id="task-all-h">{w.title}</h2>
            {w.cost ? <p id="task-all-p">{w.cost}</p> : null}
            <div class="chat-dialog-actions">
                <button ref={cancel} class="btn" onClick={onCancel}>Cancel</button>
                <button class="btn primary destructive" onClick={onGo}>Stop</button>
            </div>
        </Dialog>
    );
}

/** Open a listed session's view, closing the page over it; the router writes the address. Opens; never cancels. */
function openSession(key: string) {
    mainView.value = null;
    showSession(key as SessionKey);
}

/**
 * A row's way to the step that started its task: the step's address (route.ts), which the router turns into the jump, or
 * the session alone where the record names no step. From the tasks page a session with no step opens as its header does.
 */
function openTask(r: TaskRow) {
    const session = r.owner.session, step = r.owner.step ?? undefined;
    if (step === undefined && mainView.value) return openSession(session);
    location.hash = formatRoute({ session, step });
}

/**
 * The session summary's tasks tab: this session's rows, with Stop, and no Stop all.
 * @gallery none needs a task feed installed; its rows are `TaskRowView`'s, and the `tasks-page` entry draws the same list
 */
export function TasksTab({ s }: { s: SessionSummary }) {
    const key = `${s.id.runtime}:${s.id.hash}`;
    const { state, refresh } = useTaskFeed();
    const rows = state.kind === "ready" ? state.feed.rows.filter((r) => r.owner.session === key) : [];
    const now = useNow(rows.some(ticks));
    const { stop, unconfirmed } = useStop(refresh);
    const { openKey, toggle } = useOpenRow();
    const skew = skewOf(state);
    const empty = state.kind === "absent" ? "This runtime does not report background tasks."
        : state.kind === "ready" && !rows.length ? "No background tasks in this session." : null;
    return (
        <div class="sum-tasks">
            {empty ? <p class="sum-empty">{empty}</p> : (
                <ul class="task-list">
                    {rows.map((r) => <OpenableRow key={rowKey(r)} row={r} now={now} skewMs={skew} unconfirmed={unconfirmed.has(rowKey(r))}
                        waitingFor={waitingFor(rows, r)} open={openKey === rowKey(r)} onToggle={toggle ? () => toggle(r) : undefined}
                        onStop={services().cancelTask ? stop : undefined} onOpen={openTask} />)}
                </ul>
            )}
            <StopConfirm />
        </div>
    );
}
