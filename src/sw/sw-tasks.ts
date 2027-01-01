// sw-tasks.ts — a run's detached calls (docs/spec/ASYNC_CALLS.md, mode 1): the one table every executor adds to, the
// return of a finished call through the run inbox, the `task` tool's actions, and `ml.current.tasks`.

// A call that outruns its lease is registered here by its executor (`ml.sh` today: sw-shell-call.ts) with what only the
// executor can do (cancel it, read its tail) and a promise of how it ends. The table is the run's alone: every read and
// every action is keyed by the run id the worker knows, never by anything a script or the model said, so another run's
// id and an id that never existed read the same. A turn's end leaves its tasks running (`closeTurnTasks`, rule 4b): `endTasks` cancels what still runs at session release and archive.
//
// The table is also kept in `chrome.storage.session`, one key per run (`ml_tasks:<runId>`), so a worker evicted between
// turns (about 65 s idle) loses neither a parked result nor the knowledge that a cell still runs: `hydrateTasks` rebuilds
// the table from it, and the executor's end, told by its own message (`PY_DONE`), settles the rebuilt row.

import { askSiteOf } from "../ask-site";
import { ASK_VALUES_MAX, askValuesOf } from "../ask-values";
import { defineState } from "../state-registry";
import { DEFAULT_CONFIG } from "../contract/contract-config";
import { tableOf } from "../table/table-data";
import type { TableLike } from "../table/table-data";
import type { CurrentSnapshot } from "../agent/current-context";
import type { StepAsk, TaskStopAnswer, ViewRecord } from "../contract";
import { bgRuns, isWorkerRun, onSessionRelease, runControllers, runInboxes, startingControllers, stepsByRun, type ReleaseReason } from "./sw-runs";
import { dispatchClock, dispatchedAfter, dropAllDispatches, dropDispatches } from "./sw-call-dispatch";
import { recordRunLog } from "./sw-run-log";
import { PrivacyRefused, placementRefusal, placementText } from "./sw-privacy";
import { PlacementRefused } from "../privacy-placement";
import { forModel, forRunError } from "./sw-scrub";
import { personRead, type KeptRead, type PersonRead } from "./task-person-read";
import { carryCuts, REGISTRY_NAME, scrubRegistry, shiftCuts, type RedactionCut } from "../secret-registry";
import { registryIsReady, registrySubsNow } from "./sw-secret-registry";
import { readStoredText, releaseFileKeys, storeTaskImage, storeText } from "./sw-values";
import { IMAGE_GONE, lighterTables, withImageSaid, type LighterTable } from "./lighter-tasks";
import { rasterRefusal } from "../raster";
import { imageLeftOut, type ImageRefusal } from "../step-images";
import { capMinutes, clampDetachedMs, PY_LEASE_MAX_MS } from "../python/py-lease";
import { MAX_TIMER_MS } from "../python/py-reap";
import { tabNow } from "./top-frame";
import { isNoTab } from "./no-tab";
import { runCovered } from "./run-covered";
import { CANCELS_ITSELF, TaskCallError, claimKey, collectedLines, waitRefusal, type CodeCell, type CodeWait } from "./task-waits";

/** Where a task is. A detached call is `running`; `detached` is how it got here, not a status. */
export type TaskStatus = "running" | "done" | "failed" | "cancelled" | "orphaned";

/** What a waiting await is answered with: an executor's outcome, or a page change's cancel the executor did not confirm. */
type AwaitAnswer = Omit<TaskOutcome, "status"> & { status: TaskOutcome["status"] | "orphaned" };

/** How a task ended, as its executor reports it: the text the model reads (scrubbed here) and the result's pointer. */
export interface TaskOutcome {
    /** `orphaned`: a cancel the executor did not confirm ended it, and it may still be running (a detached exec's). */
    status: "done" | "failed" | "cancelled" | "orphaned";
    /** The result as the call would have returned it, already capped by the executor. */
    text: string;
    /** An `@tool:` pointer to the full result, when there is one. */
    result: string | null;
    /** The program's exit code, when the executor has one; null when it is not known (killed, failed to run). */
    code?: number | null;
    /** The fuller output `text` was cut from, unscrubbed: scrubbed and stored here, so the step that reads the result
     *  can mint the pointer to it (rule 6: the full capped output is a value the model can point at). */
    whole?: string;
    /** A whole the executor already stored (fetch_url's kept body, `ToolResult.textValue`): its key and length, used when
     *  there is no `whole` to store, and `kind` "json" when it was kept as JSON, so its pointer is the one the attached call
     *  would have minted. */
    value?: string;
    chars?: number;
    kind?: "json";
    /** A figure the result drew (a data URL): it reaches the model with the result, as the call's own return would. */
    image?: string;
    /** Where the executor's own scrub already cut in `text` (an `ml.sh` task's streams, `taskOutcomeOf`); after the end
     *  is recorded, where every scrub cut in the text the model reads. */
    cuts?: RedactionCut[];
    /** The views the call compiled, for its own step, which was answered when the call detached ({@link sendTaskViewsTo}).
     *  Kept only for a call that ended by itself (`done`, `failed`), and never part of what the model or a waiter reads. */
    views?: ViewRecord[];
    /** A python_exec cell's record of the names it set, unread: told to {@link onTaskNames} and kept on no row. */
    names?: unknown;
}

/** How a finished task is announced to the run's surfaces beside its text, so a short line never parses the text. */
export interface TaskEnd { status: TaskStatus; ms: number; code: number | null }

/** What only the executor can do for a task it registered. */
export interface TaskExecutor {
    /**
     * Where the call RUNS (ASYNC_CALLS.md rule 4a): true when it runs in the page the run is on (a detached `exec`, a DOM or
     * selector subscription), so a page change ends it; false when it runs on the runtime (`ml.sh`, `python_exec`, a fetch),
     * which a page change leaves running. Each executor kind declares it; absent reads as false.
     */
    pageBound?: boolean;
    /**
     * The call ends with its TURN (rule 4, kept for it): a detached `exec`, which holds the debugger, so `endTurnTasks`
     * cancels it at the turn's end. Absent reads as false: the task runs on after the answer (rule 4b).
     */
    turnBound?: boolean;
    /** Cancel the call; resolves to what happened, in words (a cancel's effect is a fact, never a promise), and, when it
     *  decided what is left of the run's Python names, that sentence as `names`: a stop with words of its own ends with it. */
    cancel(): Promise<{ confirmed: boolean; text: string; names?: string }>;
    /**
     * The output so far, or null when the executor cannot read it while the call runs (said so, never a fake ""). `asked`
     * is true for `task tail`, where the model chose the length; false for the tail nobody asked for (`ml.current.tasks`),
     * which stays small. Asked, the program's OUTPUT comes back as a TailAnswer and a plain string is the executor's own
     * notice (it has just ended, the host could not read it): only output is cited (ToolResult.cite).
     * `"code"` is `ml.tasks.tail`: as much output as asked, and nothing stored, since a tail from code writes nothing.
     */
    tail(lines: number, asked?: boolean | "code"): string | TailAnswer | null | Promise<string | TailAnswer | null>;
    /**
     * The output as it is kept, RAW, for the person's detail alone ({@link taskOutputOf}, which masks and cuts it), or null
     * when it cannot be read. Never what a model reads: that is `tail`. Absent: the person is shown `tail`.
     * @param hidden how many characters at the start of an output whose front is gone are read but never shown
     */
    kept?(hidden: number): KeptRead | null | Promise<KeptRead | null>;
    /** The sentence the model reads where `tail` is null. */
    tailAbsent: string;
    /** Settles once the call ends, however it ends. */
    settled: Promise<TaskOutcome>;
}

/** A tail of the program's output, and when it was cut, the key of the stored whole it was cut from (the pointer the step
 *  mints reads all of it) and that whole's length in characters. */
export interface TailAnswer { text: string; value?: string; chars?: number }

/** What an executor says about a call it detaches. */
export interface TaskSpec {
    tool: string;
    startedMs: number;
    leaseMs: number;
    /** The model's own expectation, null when it gave none. */
    expectMs: number | null;
    /** What a rebuilt worker needs to find the call again: the cell's id for Python, nothing for the host's call. Absent
     *  for an executor that cannot be found again (its running row is orphaned when a worker restarts). */
    ref?: TaskRef;
    /** One line of what the call runs, as the call named it (the command line; the cell's or the script's first non-blank
     *  line): scrubbed and cut by {@link summaryText} before it is kept, and only ever shown in the person's task list. */
    what?: string;
    /** The task this one waits for: nothing of it has run ({@link StoredTask.queuedBehind}). */
    queuedBehind?: string;
    /** The step seq the call was made in, when the executor has one. */
    step?: number;
    /** What the person's Stop does to it, when the executor's kind alone does not say (an `exec` in the userScripts world
     *  only stops waiting; through the debugger it ends the script). Absent: read from the tool ({@link stopCostOf}). */
    stopCost?: TaskStopCost;
    /** What a call of the task that needs approval does (the detaching call's `on_ask`): `refuse` refuses it without a
     *  card; anything else asks. Kept only as `refuse`. */
    onAsk?: unknown;
    /** The code of the python_exec cell, as the executor ran it (nothing for any other executor): what a task ask's call
     *  site is checked against (`askSiteIn`), kept on the row so it outlives the turn and a worker restart. Kept only as a
     *  string of at most {@link CELL_MAX} UTF-16 code units, else dropped. Memory keeps it for the task's life, but the
     *  STORED row has it only while the task runs, never when it holds a registered value or the registry is not read yet, and not at all when storage refused the table with the cells in it
     *  ({@link persist}). Display only, and never in a model view. */
    cell?: string;
    exec: TaskExecutor;
}

/** The longest {@link TaskSpec.cell} a row keeps: 64 KiB counted in UTF-16 code units (`String.length`), not bytes. */
export const CELL_MAX = 65536;

/** A cell as a row may keep it: a string within {@link CELL_MAX}, else nothing. */
const cellOf = (v: unknown): string | undefined => (typeof v === "string" && v.length <= CELL_MAX ? v : undefined);

/** What the person's Stop really does to a task (the task list's words for each are the chat page's). */
export type TaskStopCost = "kills-process" | "may-reset-python" | "aborts-request" | "stops-waiting";

/** What a cancel of a task that was still queued says. */
export const TASK_NOT_STARTED = "it had not started; nothing of it ran.";

/**
 * What the model reads of a queued call that is not started.
 * @param reason why, with no full stop
 */
export const notRunText = (reason: string): string => `Not run: ${reason}. Nothing of it ran; send it again if you still need it.`;

/** Every {@link TaskStopCost}, for reading a stored row. */
const STOP_COSTS: readonly TaskStopCost[] = ["kills-process", "may-reset-python", "aborts-request", "stops-waiting"];

/** How a stored running row reaches its executor again. A cell's `capMs` is the cap its sandbox applied (the person's
 *  `detachedTaskMaxMin`, clamped as the offscreen document clamps it), so a rebuilt worker knows when the cell was killed. */
export type TaskRef = { kind: "py"; cell: string; capMs?: number } | { kind: "sh" };

/** A task row as `chrome.storage.session` holds it, filed under `ml_tasks:<runId>`. `v` is the shape's version: a row of a
 *  version this code does not know is dropped (and logged), never read as the current shape. */
export interface StoredTask {
    v: 1; id: string; tool: string; startedMs: number; leaseMs: number; expectMs: number | null; status: TaskStatus;
    result: string | null; text: string | null; delivered: boolean; endedMs?: number; code: number | null;
    value?: string; chars?: number; image?: string; ref?: TaskRef;
    /** {@link Task.imageRefused}. Absent on a row stored before it, whose image is checked as the row is read back. */
    imageRefused?: ImageRefusal;
    /** The value store's key of an image longer than {@link IMAGE_IN_ROW_MAX}, in place of `image`. Absent on a row stored
     *  before it, whose image is in the row whatever its size. */
    imageKey?: string;
    /** {@link TaskSpec.cell}: stored only while the task runs; absent on an ended row, on a smaller copy stored after a
     *  refused write, on a row stored before it, and on any but a python_exec cell's. */
    cell?: string;
    /** The stored whole was kept as JSON (TaskOutcome.kind). Absent on a row stored before it: its pointer is text. */
    kind?: "json";
    /** Where the scrubs cut in `text` (Task.cuts). Absent on a row stored before they were kept: its text draws no pill. */
    cuts?: RedactionCut[];
    /** The task of the same run it waits for before it starts (a queued python_exec cell): nothing of it has run, and `startedMs`
     *  is when it was queued. Removed as it starts ({@link taskStarted}), before its cell is sent, so a stored row that has it
     *  never ran. Absent on every other row. */
    queuedBehind?: string;
    /** Set when a release (the closed tab's deadline, the person's Stop) kept this ended row and cleared its `result` pointer. */
    releasedAt?: number;
    /** What it runs, one line, scrubbed for a page and of registered values, at most {@link SUMMARY_MAX} characters. Absent on
     *  a row stored before the task list, or while the scrub has not answered. */
    summary?: string;
    /** The step seq the call was made in. */
    step?: number;
    /** That step's cumulative number, as its step event carries it (`DebugAgentStep.step`, the transcript's reveal key), and
     *  its per-turn number (`localStep`, the one the person sees): stamped at detach from the turn's own step events
     *  (`stepsByRun`). Absent on a row stored before them, and when the call's seq was not one of the turn's steps. */
    stepNo?: number;
    localStep?: number;
    /** The session's title when the task was detached, scrubbed as the summary is: a gone session's header in the list. */
    title?: string;
    stopCost?: TaskStopCost;
    /** The person pressed Stop on it from the task list. Kept so a fresh worker still leaves it out of the count a
     *  notification reads (`TaskBackground.stopped`); absent on a row stored before it, read as not stopped. */
    personStopped?: true;
    /** Its site lost the agent level and its cancel was sent. Stored only while the task runs, so a worker that starts before
     *  the cancel answered sends it again; absent on every row stored before it, read as not lost. */
    levelLost?: true;
    /** The task was detached with `on_ask: "refuse"`; absent asks (the default, and every row stored before it). */
    onAsk?: "refuse";
    /** The person answered one of its asks with Deny the rest: its later calls that would ask are refused. Stored only while
     *  the task runs, so its end clears it; absent on every row stored before it, read as not denied. */
    rest?: true;
    /** Its ask showing a card now, as the `agent-task-ask` event keeps it (the stored scrub's copy, `state: "pending"`): set
     *  when the card shows, cleared when it settles, and settled by the sweep (sw-asks.ts `sweepTaskAsks`) after a restart.
     *  A queued ask is never here. */
    askWaiting?: StepAsk;
    /** The cells whose code read this result and are still running ({@link Task.collectors}), by task id. Stored only while the
     *  model has not read the result; absent on every row stored before it, read as none. */
    collectors?: string[];
}

/** One wait on a task: the turn's (the `task` tool's await), a cell's (`ml.tasks.wait`), or null for one that only wants
 *  to hear the end and reads no result. */
interface Waiter { owner: "turn" | CodeCell | null; give: (o: AwaitAnswer) => void }

interface Task extends Omit<TaskSpec, "exec" | "what" | "onAsk"> {
    /** {@link StoredTask.onAsk} */
    onAsk?: "refuse";
    /** {@link StoredTask.rest} */
    rest?: true;
    /** {@link StoredTask.askWaiting} */
    askWaiting?: StepAsk;
    /** How the read-back's probe found a cell that ended while no worker listened, before its end settles the task: what a
     *  waiting ask stored on it closes with, so the take never reads such a cell as still running. Never stored. */
    readStatus?: TaskStatus;
    /** Its `askWaiting` came from storage (an earlier worker's), not from an ask this worker shows. Never stored. */
    askRead?: true;
    /** {@link StoredTask.summary} */
    summary?: string;
    /** {@link StoredTask.title} */
    title?: string;
    /** {@link StoredTask.stepNo} */
    stepNo?: number;
    /** {@link StoredTask.localStep} */
    localStep?: number;
    /** The person pressed Stop on it: its end, however it comes, starts no turn. */
    personStopped?: boolean;
    /** {@link StoredTask.levelLost}: its end, however it comes, starts no turn. */
    levelLost?: boolean;
    /** The person's Stop in flight: a second Stop gets its answer. */
    stopping?: Promise<{ confirmed: boolean }>;
    id: string;
    status: TaskStatus;
    result: string | null;
    text: string | null;
    /** The result reached the model (an await answered with it, or the inbox carried it). */
    delivered: boolean;
    /** When it ended and its exit code, for the surfaces' short line. */
    endedMs?: number;
    code: number | null;
    /** The stored whole of a cut result and its length, and the figure it drew: carried with its text to the model. */
    value?: string;
    chars?: number;
    /** The stored whole was kept as JSON. */
    kind?: "json";
    image?: string;
    /** {@link StoredTask.imageKey}: memory keeps `image` as well. */
    imageKey?: string;
    /** An image came with the result and the check (`rasterRefusal`) refused it: why. Never beside `image`; `text` says it to the model. */
    imageRefused?: ImageRefusal;
    /** Where the scrubs cut a registered value out of `text`, offsets in it: what the `task` tool's answer carries for the
     *  step's pills (SECRET_HANDLES.md, "Cuts made inside a tool"). */
    cuts?: RedactionCut[];
    /** When a release kept this row and dropped the value its `result` pointer named (`endTasks` with `keepUndelivered`). */
    releasedAt?: number;
    /** Who waits on it now, each answered once ({@link release}): by its end, or by the cancel that ended it. */
    waiters?: Waiter[];
    /** The cells whose code read this result, each by its `claimKey`: until one of them ends `done` the model has not read
     *  it, and when every one of them ends otherwise it goes to the inbox ({@link settleClaims}). Empty once delivered. */
    collectors?: Set<string>;
    /** It was ended by a page change, its turn's end, a Stop or a lost level: a result handed over later starts no turn. */
    quiet?: boolean;
    /** Its end is being recorded (the scrub is async): a second end is ignored, and it still reads as running. */
    ending?: boolean;
    /** A page change's or a turn end's cancel took it: that cancel writes its end, and the executor's own end is dropped
     *  (it would otherwise park a result and start a turn for a call the run ended). */
    claimed?: boolean;
    /** The model's `task cancel` was asked: its end is decided, and the executor's own end still records it. */
    cancelAsked?: boolean;
    /** The task its cell's work goes on as, once the cell returned ({@link goesOnAs}): a call or an ask of this one is then
     *  that one's. Memory only: after a worker restart neither has a client to call through. */
    heir?: string;
    /** Set on a row rebuilt from storage whose executor ran in another document (a cell): the executor's end, told after the
     *  worker that started it was gone, settles it. */
    settle?: (o: TaskOutcome) => void;
    exec: TaskExecutor;
}

/** The longest `task await` may wait in one call: the ceiling a leased call runs attached for (`PY_LEASE_MAX_MS`), so an
 *  await never holds the turn, and the person, longer than an attached call could. Past it the await returns and says so. */
export const TASK_AWAIT_MAX_MS = PY_LEASE_MAX_MS;
/** The one line every executor's detached text carries, pointing the model at the sign-in worked example in
 *  agent_api_docs (docs/spec/ASYNC_CALLS.md, "A detached call that asks the person to sign in", piece 3). Model-facing:
 *  paid only when a call detaches. */
export const SIGN_IN_HINT = `If its output asks the person to sign in or open a link: agent_api_docs({search: "sign-in prompts"}).`;
/** The most tail lines one `task tail` returns. */
export const TASK_TAIL_MAX_LINES = 200;

const tasks = new Map<string, Map<string, Task>>();
/** A run's table being read back from storage, so two callers wait on one read. */
const hydrating = new Map<string, Promise<void>>();   // state: plumbing — one read per run, until it is done
const unread = new Set<string>();   // state: plumbing — runs whose stored rows a read could not get: nothing is written over them until one does
const reading = new Map<string, number>();   // state: plumbing — runs whose storage read is in flight, and how many persists waited on it
const unmerged = new Map<string, { rows: unknown[]; from: number }>();   // state: plumbing — the rows a read got, and the first the merge has not finished: a persist meanwhile keeps those from it on
/** Where a run's finished task is announced to its surfaces (the run host's fan), set while the run's turn is live. */
const sinks = new Map<string, (text: string, id: string, end: TaskEnd, image?: string, imageRefused?: ImageRefusal) => void>();   // state: plumbing — the run host's fan, for the live turn
defineState({
    id: "run.tasks", scope: "run", realm: "worker", audience: "model", lostOn: ["browser-restart"],
    exposedAs: "ml.current.tasks",
    describe: "The run's calls that outran their lease and were detached: each one's tool, status, how long it has run, and its result once it finished. Kept in session storage (`ml_tasks:<runId>`), so a worker eviction does not lose it; a browser restart does.",
    read: ({ runId }) => (runId && tasks.get(runId)?.size ? rowsOf(runId, Date.now()) : undefined),
});

let viewSink: ((runId: string, seq: number, views: ViewRecord[]) => void) | null = null;   // state: plumbing — one slot, filled once at load by the run host

/**
 * Register who puts a finished task's views on the step its call was made in. One slot: the run host fills it at load.
 * @param sink takes the run, the step's stored seq and the records
 */
export function sendTaskViewsTo(sink: (runId: string, seq: number, views: ViewRecord[]) => void): void { viewSink = sink; }

/** The records a finished task may still put on its step: those of a call that ended by itself, each checked against the
 *  scrub as it is NOW, since a value may have been registered while the task ran. None for a run privacy mode covers, which
 *  is asked last, so nothing is awaited between that answer and the step. */
async function viewsToKeep(runId: string, status: TaskOutcome["status"], views: readonly ViewRecord[]): Promise<ViewRecord[]> {
    if (status !== "done" && status !== "failed") return [];
    const changed = await Promise.all(views.map(async (v) => (await Promise.all([v.template, v.handle, v.name ?? ""].map((x) => forModel(x)))).some((r) => r.changed)));
    const tab = runInboxes.get(runId)?.tabId ?? bgRuns.get(runId)?.tabId;
    if (!isNoTab(tab) && await runCovered(runId, tab)) return [];
    return views.filter((_v, i) => !changed[i]);
}

/** Forget every run's table, sink and read in memory: what a worker eviction does (the eviction test hook). The stored copy stays. */
export function dropAllTaskMemory(): void { tasks.clear(); sinks.clear(); levelLost.clear(); dropAllDispatches(); hydrating.clear(); chains.clear(); persists.clear(); }

// --- a finished task starts the run's next turn (rule 4b, slice C) ---

/** What starts a turn for a finished task and says a line in the run's transcript: set by `sw-run-start.ts`, which this
 *  module cannot import (the run host imports this one). Absent, a result only parks, as before slice C. */
export interface TaskTurnHost {
    /** Start the run's next turn through the same path as the person's "continue", announcing `line` first. Resolves true
     *  when a turn was hosted, false when none was (the page did not answer, the run is gone), and "empty-inbox" when the
     *  result it was started for was read elsewhere first, so a turn would have had nothing to read. */
    start(runId: string, taskId: string, line: string): Promise<boolean | "empty-inbox">;
    /** One line in the run's step list, in the worker's voice; nothing when the run has no tab. */
    say(runId: string, text: string): void;
}
let turnHost: TaskTurnHost | null = null;   // state: plumbing — set at load by sw-run-start.ts
/** Register the turn starter ({@link TaskTurnHost}). */
export function setTaskTurnHost(h: TaskTurnHost | null): void { turnHost = h; }

/** How many turns finished tasks started in a row for a run, with no message from the person between them. Mirrors
 *  `ml_task_chain:<runId>` in session storage (it spans turns, so it must outlive a worker eviction). */
const chains = new Map<string, number>();   // state: cache — read back from `ml_task_chain:<runId>` when absent
defineState({
    id: "run.taskChain", scope: "run", realm: "worker", audience: "human", lostOn: ["browser-restart"],
    describe: "How many turns finished detached tasks started for this run in a row, with no message from the person between them (the cap is the `taskTurnChainMax` setting). Kept in session storage (`ml_task_chain:<runId>`); the person's next message resets it.",
    read: ({ runId }) => (runId ? chains.get(runId) : undefined),
});
const CHAIN_KEY = (runId: string): string => `ml_task_chain:${runId}`;

/** The value of `taskTurnChainMax`: an integer from 1 to 20, else the default. */
export function chainMax(v: unknown): number {
    const n = typeof v === "number" ? Math.floor(v) : NaN;
    return Number.isFinite(n) && n >= 1 && n <= 20 ? n : DEFAULT_CONFIG.taskTurnChainMax;
}

/** The run's chain count: memory, else the stored one (a worker started since), else 0 (a table from before slice C has none). */
async function chainCount(runId: string): Promise<number> {
    const mem = chains.get(runId);
    if (mem !== undefined) return mem;
    let n = 0;
    try { const v = (await chrome.storage.session.get(CHAIN_KEY(runId)))?.[CHAIN_KEY(runId)]; n = typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0; } catch { /* none stored: 0 */ }
    if (chains.get(runId) === undefined) chains.set(runId, n);
    return chains.get(runId)!;
}

/**
 * Whether a task of this run that finishes after the answer starts the run's next turn, as far as is known now: a run the
 * worker built, with a tab (its live turn's, else its settled run's), the person's `taskNotifyOnly` off and the chain under `taskTurnChainMax` (`startTurnFor`'s
 * checks that hold from now to the finish unless the person acts). What only the finish can know (the tab closed, privacy
 * covering it, a page of ours, a chain slot another task took first) is docs/spec/ASYNC_CALLS.md's stated limit; the texts
 * name the tab. Read once per detached text and per await cut.
 * @param runId the run
 */
export async function wakesOnFinish(runId: string): Promise<boolean> {
    const tab = runInboxes.get(runId)?.tabId ?? bgRuns.get(runId)?.tabId;   // the live turn's, else the settled run's: a first turn has no bgRuns entry yet
    if (!isWorkerRun(runId) || tab === undefined || isNoTab(tab)) return false;
    const [policy, used] = await Promise.all([turnPolicy(), chainCount(runId)]);
    return !policy.notifyOnly && used < policy.max;
}

/** The first words of a detached text that outlives the answer: a wake, or that none comes. */
export function wakeLead(id: string, wake: boolean): string {
    return wake
        ? `If you need nothing else from this turn, end it: while this tab stays open its finish starts your next turn, with its result as a [task ${id} …] message.`
        : `Its finish does not start a turn in this run: its result, a [task ${id} …] message, is read at the person's next message, so await it if this answer needs it.`;
}

/** Set the count, in memory and (best effort) in session storage. */
function setChain(runId: string, n: number): void {
    chains.set(runId, n);
    try { void Promise.resolve(chrome.storage.session.set({ [CHAIN_KEY(runId)]: n })).catch(() => { /* memory still holds it */ }); } catch { /* no storage */ }
}

/**
 * The person spoke to the run (a message, a steer, a Continue): the chain of turns finished tasks started is broken, and the
 * count starts again from 0. Called from `sw-run-start.ts` wherever a person's word is delivered.
 * @param runId the run
 */
export function resetTaskChain(runId: string): void {
    chains.delete(runId);
    try { void Promise.resolve(chrome.storage.session.remove(CHAIN_KEY(runId))).catch(() => { /* nothing stored */ }); } catch { /* no storage */ }
}

/**
 * Whether the run holds a finished task's result that no turn has read: what a turn started for a task must find in its
 * inbox, or it would run on nothing. Reads the stored table back first when memory holds none.
 * @param runId the run
 */
export async function taskTurnHasWork(runId: string): Promise<boolean> {
    await hydrateTasks(runId).catch(() => { /* an unreadable table holds nothing */ });
    return [...(tasks.get(runId)?.values() ?? [])].some(owed);
}

/** The person's two settings for a finished task, read now. */
async function turnPolicy(): Promise<{ notifyOnly: boolean; max: number }> {
    let c: { taskNotifyOnly?: unknown; taskTurnChainMax?: unknown } = {};
    try { c = (await chrome.storage.sync.get({ taskNotifyOnly: DEFAULT_CONFIG.taskNotifyOnly, taskTurnChainMax: DEFAULT_CONFIG.taskTurnChainMax })) ?? {}; } catch { /* the defaults */ }
    return { notifyOnly: c.taskNotifyOnly === true, max: chainMax(c.taskTurnChainMax) };
}

/**
 * A result has parked with no turn live: start the run's next turn, or say why not. Every condition is checked in one
 * synchronous stretch that ends in the start itself (`start` registers the run as starting before it first awaits), so two
 * results finishing together cannot both start: the second sees the first's starting turn and parks, and the turn's
 * `openTasks` queues both.
 * @param runId the run
 * @param t the task that parked
 */
async function startTurnFor(runId: string, t: Task): Promise<void> {
    const host = turnHost;
    if (!host) return;
    const why = (reason: "page-run" | "busy" | "no-tab" | "own-page" | "notify-only" | "chain-cap" | "empty-inbox" | "start-refused", level: "warn" | undefined = undefined): void => { recordRunLog(runId, { ...(level ? { level } : {}), subsystem: "task", kind: "not-started", reason, detail: { id: t.id } }); };
    // The awaits come first: the settings, the chain count and whether the run's tab is still there.
    const stored0 = bgRuns.get(runId);
    const [policy, used, tab] = await Promise.all([
        turnPolicy(), chainCount(runId),
        stored0 ? tabNow(stored0.tabId) : Promise.resolve(null),
    ]);
    // From here to `host.start` nothing awaits.
    if (tasks.get(runId)?.get(t.id) !== t) { recordRunLog(runId, { subsystem: "task", kind: "dropped", reason: "run-ended", detail: { id: t.id } }); return; }
    if (!owed(t)) return;
    const stored = bgRuns.get(runId);
    if (!isWorkerRun(runId)) return why("page-run");
    // A message on its way to the run (`holdForSend`) is not busy: this turn is a real start, so the message joins it as a
    // steer. Counted, a message refused after all would leave this result unread until the next one.
    if (runInboxes.has(runId) || runControllers.has(runId) || startingControllers.has(runId)) return why("busy");
    if (!stored || !tab || stored.tabId !== stored0?.tabId) return why("no-tab");
    // A page the extension owns hosts no run: it has no page to act on.
    if (!/^https?:/i.test(tab.url || tab.pendingUrl || "")) return why("own-page");
    const line = `task ${t.id} ${t.status}`;
    if (policy.notifyOnly) { host.say(runId, `${line}; its result is read at your next message (Settings: finished tasks only notify).`); return why("notify-only"); }
    if (used >= policy.max) { host.say(runId, `${line}; ${used} turns in a row were already started by finished tasks (the cap, Settings: taskTurnChainMax = ${policy.max}), so its result is read at your next message.`); return why("chain-cap"); }
    setChain(runId, used + 1);
    const started = await host.start(runId, t.id, `Turn started by task ${t.id} (${t.status} after ${secs((t.endedMs ?? Date.now()) - t.startedMs)}).`)
        .catch((e) => (e instanceof PrivacyRefused || e instanceof PlacementRefused ? "privacy" as const : false as const));
    if (started === "empty-inbox") { if (chains.get(runId) === used + 1) setChain(runId, used); why("empty-inbox"); return; }
    // Privacy mode covers the run's tab (PRIVACY_MODE.md, gates 1 and 7): no turn, and the person reads their own switch
    // as the reason, in the step list and in the run log. Decided from the switch, not only from the error: a refused adopt
    // comes back from the resume as "nothing started", with no refusal on it. The model is told nothing: its result waits
    // for the person's next message, as any parked one does.
    const covered = started === true ? null : started === "privacy" ? await placementText(stored.tabId) : await placementRefusal(stored.tabId);
    if (covered) {
        if (chains.get(runId) === used + 1) setChain(runId, used);
        host.say(runId, `${line}; it did not start a turn. ${covered} Its result is read at your next message.`);
        recordRunLog(runId, { level: "warn", subsystem: "task", kind: "not-started", reason: "privacy", detail: { id: t.id, said: covered } });
        return;
    }
    if (started) { recordRunLog(runId, { subsystem: "task", kind: "turn-started", reason: t.status, detail: { id: t.id, chain: used + 1 } }); return; }
    // No turn came of it: the count is given back, and the result stays parked for the person's next message.
    if (chains.get(runId) === used + 1) setChain(runId, used);
    why("start-refused", "warn");
}

/**
 * Open a run's task table for its turn: a finished task is announced through `fan` as well as the inbox. A task that ended
 * while no turn ran (parked) is queued into the turn's inbox now, in the order it ended, so the first step reads it.
 * Call after the turn's inbox exists.
 * @param runId the run
 * @param fan the run host's announcement to its surfaces
 */
export function openTasks(runId: string, fan: (text: string, id: string, end: TaskEnd, image?: string, imageRefused?: ImageRefusal) => void): void {
    sinks.set(runId, fan);
    const inbox = runInboxes.get(runId);
    if (!inbox) return;
    const parked = [...(tasks.get(runId)?.values() ?? [])].filter(owed);
    parked.sort((a, b) => a.endedMs! - b.endedMs!);
    for (const t of parked) inbox.queue.push(inboxItem(t));
}

/** Whether an ended task's result is still to reach the model through the inbox: no turn read it, and no running cell holds it. */
const owed = (t: Task): boolean => t.status !== "running" && !t.delivered && !t.collectors?.size && t.endedMs !== undefined && t.text !== null;

/**
 * The inbox item for an ended task: its text with the true time it ran, and what the result carries.
 * @param t the ended task
 */
function inboxItem(t: Task): { text: string; task: string; value?: string; chars?: number; kind?: "json"; images?: string[] } {
    return { text: `[task ${t.id} ${t.status} after ${secs(t.endedMs! - t.startedMs)}: ${t.text}${releasedNote(t)}]`, task: t.id, ...carried(t) };
}

/**
 * The turn is over: its sink and its own awaits are dropped (a cell's stay: a detached cell runs on), and its tasks run on (rule 4b). A result that arrives now is
 * parked in the table, and the next turn's {@link openTasks} queues it.
 * @param runId the run
 */
export function closeTurnTasks(runId: string): void {
    sinks.delete(runId);
    for (const t of tasks.get(runId)?.values() ?? []) dropWaiters(t, (w) => w.owner === "turn");
}

/** Take the waiters `which` names off a task, unanswered. */
function dropWaiters(t: Task, which: (w: Waiter) => boolean): void {
    if (t.waiters) t.waiters = t.waiters.filter((w) => !which(w));
}

/** The model has the result: no cell's claim on it matters any more. */
function deliver(t: Task): void { t.delivered = true; t.collectors = undefined; }

/**
 * Answer everyone waiting on a task that has ended. A turn's wait delivers the result; a cell's wait claims it, so that it
 * reaches the model through the cell's own result or, when the cell does not end `done`, through the inbox.
 * @param runId the run
 * @param t the task, its end already on the row
 * @param o what each waiter is answered with
 * @returns whether the result is taken care of; when false the caller hands it to the inbox
 */
function release(runId: string, t: Task, o: AwaitAnswer): boolean {
    const ws = t.waiters ?? [];
    t.waiters = undefined;
    if (ws.some((w) => w.owner === "turn")) deliver(t);
    if (!t.delivered) for (const w of ws) if (w.owner && w.owner !== "turn") claim(t, w.owner);
    const taken = ws.length > 0 && !owed(t);
    if (taken) persist(runId);
    for (const w of ws) w.give(o);
    return taken;
}

/** File a cell's claim on an ended task's result. */
function claim(t: Task, cell: CodeCell): void { (t.collectors ??= new Set()).add(claimKey(cell)); }

/** Hand an ended task's result to the model: to the live turn's inbox, or parked for the next turn, which it starts unless
 *  the task was ended by something that starts none. */
function handOver(runId: string, t: Task): void {
    const inbox = runInboxes.get(runId);
    // Queued only: it is delivered, and drawn, when the loop drains it (`taskDrained`). A turn that ends first leaves it
    // undelivered, and the next turn queues it again.
    if (inbox) { inbox.queue.push(inboxItem(t)); return; }
    recordRunLog(runId, { subsystem: "task", kind: "parked", reason: t.status, ms: t.endedMs! - t.startedMs, detail: { id: t.id, tool: t.tool } });
    if (!t.quiet && !t.personStopped && !t.levelLost) void startTurnFor(runId, t).catch(() => { /* the result stays parked */ });
}

/**
 * A cell that may hold claims has ended. Ended `done`, its own result names what it read, so those results are delivered
 * and never go to the inbox; the first such cell decides for a result two cells read. Ended any other way, its claims are
 * dropped, and a result no other cell holds goes to the model as if no code had read it.
 * @param runId the run
 * @param key what the cell's claims are filed under
 * @param done whether the cell ended `done`
 * @returns the lines its result ends with, "" for none
 */
function settleClaims(runId: string, key: string, done: boolean): string {
    const held = [...(tasks.get(runId)?.values() ?? [])].filter((t) => t.collectors?.has(key));
    if (!held.length) return "";
    for (const t of held) { if (done) deliver(t); else t.collectors!.delete(key); }
    persist(runId);
    if (!done) for (const t of held) if (owed(t)) handOver(runId, t);
    return done ? collectedLines(held) : "";
}

/**
 * A cell has detached: its claims, filed under the cell while it had no task, move to its task id, which a stored claim
 * still names after a worker restart. From here on its task's end settles them.
 * @param cell the cell
 * @param task the id it runs on as
 */
export function cellDetached(cell: CodeCell, task: string): void {
    const was = claimKey(cell);
    cell.task = task;
    let moved = false;
    for (const t of tasks.get(cell.runId)?.values() ?? []) if (t.collectors?.delete(was)) { t.collectors.add(task); moved = true; }
    if (moved) persist(cell.runId);
}

/**
 * An ATTACHED cell has ended: settle its claims. A detached one's are settled by its task's end, so this does nothing then.
 * @param cell the cell
 * @param done whether it ended without an error
 * @returns the lines its result ends with, "" for none
 */
export function cellEnded(cell: CodeCell, done: boolean): string {
    return cell.task === undefined ? settleClaims(cell.runId, claimKey(cell), done) : "";
}

/**
 * Register a detached call. Its outcome is collected here when it settles: an await waiting on it gets it, otherwise
 * the run inbox carries it to the next step boundary.
 * @param runId the run the call belongs to, as the worker knows it
 * @param spec what the executor says about the call
 * @returns the task's id
 */
export function detachTask(runId: string, spec: TaskSpec): string {
    let mine = tasks.get(runId);
    if (!mine) tasks.set(runId, (mine = new Map()));
    // Six hex digits can repeat, and a taken id would put this task in the other's place. Only the rows in memory are
    // checked: a stored row not read back yet can hold the same id, and `mergeStored` then keeps this task and drops that row.
    let id: string;
    do id = `t${crypto.randomUUID().replace(/-/g, "").slice(0, 6)}`; while (mine.has(id));
    const { what, onAsk, cell, ...rest } = spec;
    // The step it was detached from, by the numbers the turn's step event carries, while that step is this turn's.
    const at = rest.step !== undefined ? stepsByRun.get(runId)?.(rest.step) : undefined;
    const t: Task = { ...rest, ...(cellOf(cell) !== undefined ? { cell: cellOf(cell) } : {}), ...(onAsk === "refuse" ? { onAsk: "refuse" as const } : {}), ...(at ? { stepNo: at.step, localStep: at.localStep } : {}),
        id, status: "running", result: null, text: null, delivered: false, code: null };
    mine.set(id, t);
    watch(runId, t);
    persist(runId);
    void keepSummary(runId, t, what);
    // The site lost the agent level after this call was dispatched: the task ends as the run's other tasks did, serving no call.
    const lost = levelLost.get(runId);
    if (lost !== undefined && !dispatchedAfter(runId, spec.step, lost)) void stopClaimed(runId, t, LEVEL_LOST_STOP);
    return id;
}

/**
 * The first non-blank line of a cell or a script: what the person's task list says it runs.
 * @param code the code
 */
export function firstLine(code: string): string {
    return code.split("\n").find((l) => l.trim()) ?? "";
}

/** The longest summary or title the task list is given, "…" included. */
export const SUMMARY_MAX = 120;

/**
 * One line for the person's task list: whitespace collapsed, registered values cut (a command line can hold one), then the
 * page scrub (the server URL, the key, the model filter; ruling 134), then cut at {@link SUMMARY_MAX} with "…".
 * @param raw what the call named, or a session's title
 * @returns the line, "" for nothing
 */
export async function summaryText(raw: string): Promise<string> {
    const one = raw.replace(/\s+/g, " ").trim();
    if (!one) return "";
    const line = await forRunError((await forModel(one)).text);
    return line.length > SUMMARY_MAX ? `${line.slice(0, SUMMARY_MAX - 1)}…` : line;
}

let titleReader: ((runId: string) => string | undefined) | null = null;   // state: plumbing — the session index's title for a run, set once by sw-task-rows

/**
 * Plug in who knows a run's session title (the session index), read as a task detaches.
 * @param f the reader, or null to unplug it
 */
export function setTaskTitleReader(f: ((runId: string) => string | undefined) | null): void { titleReader = f; }

/** Scrub and keep a new task's summary and its session's title, then write the row again. */
async function keepSummary(runId: string, t: Task, what: string | undefined): Promise<void> {
    let title: string | undefined;
    try { title = titleReader?.(runId); } catch { title = undefined; }
    const [summary, kept] = await Promise.all([what ? summaryText(what) : "", title ? summaryText(title) : ""]).catch(() => ["", ""]);
    if (!summary && !kept) return;
    if (summary) t.summary = summary;
    if (kept) t.title = kept;
    if (tasks.get(runId)?.get(t.id) === t) persist(runId);
}

/**
 * A queued task starts: its row no longer waits, and its time counts from now. Called in the step that sends its cell, before
 * the send, so the stored row never says nothing ran of a cell that did; called again when the sandbox reports the start.
 * @param runId the run
 * @param id the task
 */
export function taskStarted(runId: string, id: string): void {
    const t = tasks.get(runId)?.get(id);
    if (!t || t.status !== "running") return;
    delete t.queuedBehind;
    t.startedMs = Date.now();
    persist(runId);
}

/**
 * The mark of the run's last lost agent level, to compare with a later read: a queued cell whose mark changed while it
 * waited does not start.
 * @param runId the run
 */
export function levelLossMark(runId: string): number | undefined { return levelLost.get(runId); }

/** Collect a running task's outcome when its executor settles. */
function watch(runId: string, t: Task): void {
    void t.exec.settled.then((o) => finish(runId, t, o), (e) => finish(runId, t, { status: "failed", text: `${t.tool} failed: ${(e as Error)?.message || String(e)}`, result: null }));
}

// --- the stored copy ---

/** How many table writes a run has begun: a retry of a refused write stands down once a later one has begun. */
const persists = new Map<string, number>();   // state: plumbing — a counter per run, so a late retry never writes over a newer table

const KEY = (runId: string): string => `ml_tasks:${runId}`;

/**
 * Whether a cell may be written to storage: only when the registry has been read and no registered value is in the cell
 * (a scrub would change it). The site check is offset-based, so a scrubbed copy is no use: such a cell stays in memory and
 * is not stored, and an ask after a read-back shows no site. A cold registry cannot be checked, so it stores nothing.
 * @param cell the cell's code
 */
export function storableCell(cell: string): boolean {
    return registryIsReady() && scrubRegistry(cell, registrySubsNow()).text === cell;
}

/**
 * The cell code memory holds for a task, whatever storage may keep of it: what a task ask's site is checked against.
 * @param runId the run
 * @param taskId the task
 * @returns the code, or undefined
 */
export function taskCellOf(runId: string, taskId: string): string | undefined {
    return tasks.get(runId)?.get(taskId)?.cell;
}

/** The longest image (its data URL, in characters) a stored row holds; a longer one goes to the value store. */
export const IMAGE_IN_ROW_MAX = 65_536;

/** A task as it is stored: plain data, never its executor, its waiters or its ending flag. */
function rowOf(t: Task): StoredTask {
    return {
        v: 1, id: t.id, tool: t.tool, startedMs: t.startedMs, leaseMs: t.leaseMs, expectMs: t.expectMs, status: t.status,
        result: t.result, text: t.text, delivered: t.delivered, ...(t.endedMs !== undefined ? { endedMs: t.endedMs } : {}), code: t.code,
        ...(t.value ? { value: t.value } : {}), ...(t.chars !== undefined ? { chars: t.chars } : {}), ...(t.kind ? { kind: t.kind } : {}), ...(t.imageKey ? { imageKey: t.imageKey } : t.image ? { image: t.image } : {}), ...(t.imageRefused ? { imageRefused: t.imageRefused } : {}),
        ...(t.ref ? { ref: t.ref } : {}), ...(t.queuedBehind !== undefined && t.status === "running" ? { queuedBehind: t.queuedBehind } : {}), ...(t.cell !== undefined && t.status === "running" && storableCell(t.cell) ? { cell: t.cell } : {}), ...(t.releasedAt !== undefined ? { releasedAt: t.releasedAt } : {}), ...(t.cuts?.length ? { cuts: t.cuts } : {}),
        ...(t.summary ? { summary: t.summary } : {}), ...(t.step !== undefined ? { step: t.step } : {}), ...(t.stepNo !== undefined ? { stepNo: t.stepNo } : {}),
        ...(t.localStep !== undefined ? { localStep: t.localStep } : {}), ...(t.title ? { title: t.title } : {}),
        ...(t.stopCost ? { stopCost: t.stopCost } : {}), ...(t.personStopped ? { personStopped: true as const } : {}),
        ...(t.levelLost && t.status === "running" ? { levelLost: true as const } : {}),
        ...(t.onAsk === "refuse" ? { onAsk: "refuse" as const } : {}),
        ...(t.rest && t.status === "running" ? { rest: true as const } : {}), ...(t.askWaiting ? { askWaiting: t.askWaiting } : {}),
        ...(t.collectors?.size ? { collectors: [...t.collectors] } : {}),
    };
}

/** What a surface shows of a run's background tasks: the ones still running, and the ended ones no turn has read yet. */
export interface TaskCounts { running: number; waiting: number; /** of `waiting`, the person stopped from the task list */ stopped: number }

const countListeners: ((runId: string, c: TaskCounts) => void)[] = [];   // state: plumbing — who hears a run's counts change; the counts themselves are the table's

/**
 * The run's background tasks as the table holds them now: `running` are still running, `waiting` have ended and no turn
 * has read the result (`delivered` is false), and `stopped` are the waiting ones the person stopped (`personStopped`). Computed from the same rows {@link persist} writes, never kept anywhere.
 * @param runId the run
 */
export function taskCounts(runId: string): TaskCounts {
    let running = 0, waiting = 0, stopped = 0;
    for (const t of tasks.get(runId)?.values() ?? []) {
        if (t.status === "running") running++;
        else if (!t.delivered && !t.collectors?.size) { waiting++; if (t.personStopped) stopped++; }
    }
    return { running, waiting, stopped };
}

/**
 * Hear a run's task counts change: called after every write of the table and when it is dropped (counts `0`/`0`).
 * @param f the listener; one that throws does not stop the others
 */
export function onTaskCounts(f: (runId: string, c: TaskCounts) => void): void { countListeners.push(f); }

/**
 * Whether the run has a task still running, or a result no turn has read (which may start a turn), stored rows included.
 * Rejects when the stored rows cannot be read, so "cannot tell" is never taken for "none".
 * @param runId the run
 */
export async function hasOpenTasks(runId: string): Promise<boolean> {
    await hydrateTasks(runId);
    if (unread.has(runId)) throw new Error("the run's stored task table could not be read");
    const c = taskCounts(runId);
    return c.running + c.waiting > 0;
}

/** How a task ended, as a waiting ask of it records it: its own end, a cancel, its turn's or run's end, or the run's page changing. */
export type TaskEndKind = "finished" | "cancelled" | "run-ended" | "page-left";

const endListeners: ((runId: string, id: string, end: TaskEndKind) => void)[] = [];   // state: plumbing — who hears that a task's end was decided; the end itself is the table's

/**
 * Hear each task's end at the moment it is decided, before any cancel is awaited, so the first end decided is the one heard.
 * @param f called with the run, the task id and how it ended
 */
export function onTaskEnd(f: (runId: string, id: string, end: TaskEndKind) => void): void { endListeners.push(f); }

let namesListener: ((runId: string, step: number, names: unknown) => void) | undefined;   // state: plumbing — one slot, filled once at load

/**
 * Hear the names record of each detached python_exec cell that ended on its own, done or failed: a cancelled one has none.
 * @param f called with the run, the stored seq of the step that started the cell, and the record as it came
 */
export function onTaskNames(f: (runId: string, step: number, names: unknown) => void): void { namesListener = f; }

/**
 * Tell each listener a task's end was decided.
 * @param runId the run
 * @param id the task
 * @param end how it ended
 */
function taskEnded(runId: string, id: string, end: TaskEndKind): void {
    const mine = tasks.get(runId);
    // Its cell returned and left work running: what that work still asks ends with the task it goes on as.
    if (end === "finished" && mine?.get(id)?.heir !== undefined) return;
    for (const t of mine?.values() ?? []) if (t.heir === id) tellEnded(runId, t.id, end);
    tellEnded(runId, id, end);
}

/** Call each listener for one task. */
function tellEnded(runId: string, id: string, end: TaskEndKind): void {
    for (const f of endListeners) { try { f(runId, id, end); } catch { /* one listener's failure is not the rest's */ } }
}

function announceCounts(runId: string): void {
    const c = taskCounts(runId);
    for (const f of countListeners) { try { f(runId, c); } catch { /* one listener's failure is not the rest's */ } }
}

/**
 * Write the run's table through to session storage, best effort: memory still holds it when the write fails (the quota,
 * an image too large), a smaller copy is stored instead ({@link lighterTables}), and the failure is a run-log record. A run with no tasks has no key. The rows are read now and the
 * writes land in the order they were made.
 * @param runId the run
 */
function persist(runId: string): void {
    const mine = tasks.get(runId);
    if (!mine) return;
    announceCounts(runId);
    settleEndedReadAsks(runId);
    // Rows no read has got yet are never written over: this persist tries the read once more, and waits on it. The read
    // writes the union when it merges, or logs that the persists waiting on it were skipped.
    if (unread.has(runId) && !reading.has(runId)) void hydrateTasks(runId);
    const waiting = reading.get(runId);
    if (waiting !== undefined) { reading.set(runId, waiting + 1); return; }
    // While a merge waits on the sandbox about one row, that row and the ones it has not reached are written back as they
    // were read; a row it has merged is memory's, and one it has dropped stays dropped.
    const rows: unknown[] = [...mine.values()].map(rowOf);
    const left = unmerged.get(runId);
    for (const r of left ? left.rows.slice(left.from) : []) if (!mine.has(String((r as { id?: unknown } | null)?.id))) rows.push(r);
    const failed = (e: unknown) => recordRunLog(runId, { level: "warn", subsystem: "task", kind: "persist-failed", reason: "write", detail: { rows: rows.length, error: String((e as Error)?.message || e) } });
    const generation = (persists.get(runId) ?? 0) + 1;
    persists.set(runId, generation);
    const write = (rs: unknown[]): Promise<void> => { try { return Promise.resolve(chrome.storage.session.set({ [KEY(runId)]: rs })); } catch (e) { return Promise.reject(e); } };
    try {
        if (rows.length) {
            // A refused write is tried again with a smaller copy of the same rows, unless a later persist has begun, which
            // writes the table as it is then. When none fits, the last good copy stays: a running cell is found again through it.
            let smaller: LighterTable[] | undefined;
            const next = (e: unknown): void => {
                const t = (smaller ??= lighterTables(rows)).shift();
                if (!t) return failed(e);
                if (persists.get(runId) !== generation) return;
                void write(t.rows).then(() => recordRunLog(runId, { level: "warn", subsystem: "task", kind: "persist-failed", reason: t.reason, detail: { rows: rows.length } }), next);
            };
            void write(rows).catch(next);
        } else void Promise.resolve(chrome.storage.session.remove(KEY(runId))).catch(() => { /* nothing stored */ });
    } catch (e) { failed(e); }
}

/** What reads a stored running row of one kind back into an executor: its `exec`, and `settle`, the way the executor's end,
 *  told later, resolves `exec.settled`. Null when the row cannot be attached. Lives in the executor's own module, which
 *  imports this one (and is loaded through a cycle), so it is imported when a row needs it. */
export type TaskRehydrator = (runId: string, row: StoredTask) => { exec: TaskExecutor; settle: (o: TaskOutcome) => void } | null;

/** How long past a cell's own deadline (its start plus the cap its sandbox applied) a stored running row is still
 *  believed: its `PY_DONE` is in flight or its worker is starting. Past it the cell is gone and nobody is coming. */
const ORPHAN_GRACE_MS = 60_000;

/**
 * Make the run's table whole in this worker: when memory holds none (a worker started since the run's tasks were
 * detached), read it back from session storage. Rows of a version this code does not know are dropped and logged. A
 * running row is attached to its executor again where the executor can be found (a cell in the offscreen document, by its
 * id) and is `orphaned` where it cannot (a call whose connection to the host died with the worker, a cell past its
 * cap), told to the model at the next turn. An ended row comes back as it was: a parked result stays parked, a
 * delivered one stays delivered. Safe to call on every entry; a run with nothing stored gets an empty table. A read that
 * fails leaves the run UNREAD: its table holds only what this worker made, nothing is written over the stored rows, and
 * the next entry or persist reads again. A stored row whose id a row this worker made already holds is a different task
 * (ids are random), and is dropped and logged: memory's row has the live executor and the id the model holds.
 * @param runId the run
 */
export function hydrateTasks(runId: string): Promise<void> {
    if (tasks.has(runId) && !unread.has(runId)) return Promise.resolve();
    let p = hydrating.get(runId);
    if (!p) { p = readBack(runId).finally(() => { hydrating.delete(runId); }); hydrating.set(runId, p); }
    return p;
}

/**
 * A stored row's cuts, each an offset and a name the registry allows; anything else is dropped (the view checks each
 * against its marker in the text as well).
 * @param x the row's `cuts`
 */
function storedCuts(x: unknown): RedactionCut[] {
    if (!Array.isArray(x)) return [];
    return x.filter((c): c is RedactionCut => Array.isArray(c) && c.length === 2 && Number.isInteger(c[0]) && c[0] >= 0 && typeof c[1] === "string" && REGISTRY_NAME.test(c[1]));
}

/**
 * A stored row's waiting ask, when it has the shape this code writes and names this task: anything else is dropped, so a
 * forged or stale value settles nothing and shows nothing.
 * @param x the row's `askWaiting`
 * @param taskId the row's task
 */
function storedAsk(x: unknown, taskId: string): StepAsk | null {
    const a = x as Partial<StepAsk> | null;
    if (!a || typeof a !== "object" || Array.isArray(a)) return null;
    if (typeof a.id !== "string" || !/^a[0-9a-f]{24}$/.test(a.id) || typeof a.kind !== "string" || a.state !== "pending") return null;
    if (!a.facts || typeof a.facts !== "object" || typeof a.raisedAt !== "number" || typeof a.expiresAt !== "number") return null;
    if (!a.task || typeof a.task !== "object" || a.task.id !== taskId) return null;
    // Its site and values are display only and checked against no code here: only their shape is held, so a forged one
    // shows nothing.
    const { site: raw, values: said, ...rest } = a as StepAsk;
    const site = askSiteOf(raw), values = site && askValuesOf(said)?.slice(0, ASK_VALUES_MAX);
    return { ...rest, ...(site ? { site } : {}), ...(values?.length ? { values } : {}) } as StepAsk;
}

async function readBack(runId: string): Promise<void> {
    reading.set(runId, 0);
    let read = false;
    let changed = false;
    let wasUnread = false;
    try {
        let stored: unknown;
        try { stored = (await chrome.storage.session.get(KEY(runId)))?.[KEY(runId)]; read = true; } catch { unread.add(runId); }
        // Before the table is made: the run's end waits on this read while there is none, and so sees every row merged.
        const images = await storedImages(runId, stored);
        // A task detached while the read was in flight made the table: the stored rows join it.
        if (!tasks.has(runId)) tasks.set(runId, new Map());
        const waited = reading.get(runId) ?? 0;
        reading.delete(runId);
        if (!read) {
            if (waited) recordRunLog(runId, { level: "warn", subsystem: "task", kind: "persist-failed", reason: "unread", detail: { persists: waited } });
            return;
        }
        wasUnread = unread.delete(runId);
        if (Array.isArray(stored)) {
            unmerged.set(runId, { rows: stored, from: 0 });
            changed = await mergeStored(runId, stored, images);
            unmerged.delete(runId);   // merged: what a dropped row was is not written back
        }
        if (changed || waited || wasUnread) persist(runId);
    } finally {
        unmerged.delete(runId);
    }
}

/**
 * The images the stored rows name by key, read from the value store; one that cannot be read is left out.
 * @param runId the run that holds them
 * @param stored the stored rows
 */
async function storedImages(runId: string, stored: unknown): Promise<Map<string, string>> {
    const keys = (Array.isArray(stored) ? stored : []).map((r) => (r as Partial<StoredTask> | null)?.imageKey).filter((k): k is string => typeof k === "string");
    const out = new Map<string, string>();
    await Promise.all(keys.map(async (k) => { try { out.set(k, await readStoredText(k, runId)); } catch { /* gone: the row says so */ } }));
    return out;
}

/**
 * Merge the rows a read got into the run's table, {@link hydrateTasks}'s second half.
 * @param runId the run
 * @param stored the stored rows
 * @param images the images they name by key ({@link storedImages})
 * @returns whether the table now differs from what is stored
 */
async function mergeStored(runId: string, stored: unknown[], images: ReadonlyMap<string, string>): Promise<boolean> {
    const mine = tasks.get(runId)!;
    let changed = false;
    const now = Date.now();
    // Imported only when a running cell is to be attached again: sw-python-task imports this module, and both are in the
    // worker's import cycle, so neither may call the other as it loads.
    const py: { attach: TaskRehydrator; probe: (cell: string) => Promise<{ outcome: TaskOutcome; lost: boolean } | null> } | undefined = (stored as { status?: unknown; ref?: { kind?: unknown } }[]).some((r) => r?.status === "running" && r.ref?.kind === "py")
        ? await import("./sw-python-task").then((m) => ({ attach: m.rehydratePyTask, probe: m.probePyCell }), () => undefined) : undefined;
    const left = unmerged.get(runId);
    for (const [i, raw] of (stored as unknown[]).entries()) {
        if (left) left.from = i;   // the rows before this one are merged or dropped: a persist no longer writes them as read
        const row = raw as Partial<StoredTask> | null;
        if (!row || typeof row !== "object" || row.v !== 1 || typeof row.id !== "string" || typeof row.tool !== "string") {
            recordRunLog(runId, { level: "warn", subsystem: "task", kind: "dropped", reason: "unknown-version", detail: { v: String((row as { v?: unknown } | null)?.v ?? "none") } });
            changed = true;
            continue;
        }
        if (mine.has(row.id)) {
            recordRunLog(runId, { level: "warn", subsystem: "task", kind: "dropped", reason: "id-collision", detail: { id: row.id } });
            changed = true;
            continue;
        }
        const r = row as StoredTask;
        const had = typeof r.imageKey === "string" ? images.get(r.imageKey) : r.image;
        const imageGone = typeof r.imageKey === "string" && !had;
        // A row stored before the check at a task's end: the same check as it is read back.
        const refused = had ? rasterRefusal(had) : null;
        const image = refused ? undefined : had;
        const imageRefused = refused ?? (r.imageRefused === "type" || r.imageRefused === "size" ? r.imageRefused : undefined);
        const text = imageGone ? withImageSaid(r.text ?? null, IMAGE_GONE) : refused ? withImageSaid(r.text ?? null, imageLeftOut(refused)) : r.text ?? null;
        if (imageGone || refused) changed = true;
        if (refused && typeof r.imageKey === "string") void releaseFileKeys(runId, [r.imageKey]).catch(() => { /* the store's own sweep takes it */ });
        const base = { id: r.id, tool: r.tool, startedMs: Number(r.startedMs) || now, leaseMs: Number(r.leaseMs) || 0, expectMs: r.expectMs ?? null, status: r.status, result: r.result ?? null, text,
            delivered: r.delivered === true, ...(r.endedMs !== undefined ? { endedMs: r.endedMs } : {}), code: r.code ?? null,
            ...(r.value ? { value: r.value } : {}), ...(r.chars !== undefined ? { chars: r.chars } : {}), ...(r.kind === "json" ? { kind: "json" as const } : {}), ...(image ? { image, ...(r.imageKey ? { imageKey: r.imageKey } : {}) } : {}), ...(imageRefused ? { imageRefused } : {}), ...(r.ref ? { ref: r.ref } : {}),
            ...(cellOf(r.cell) !== undefined ? { cell: cellOf(r.cell) } : {}),
            ...(typeof r.releasedAt === "number" ? { releasedAt: r.releasedAt } : {}), ...(storedCuts(r.cuts).length ? { cuts: storedCuts(r.cuts) } : {}),
            // The task list's fields (absent on a row stored before it): each kept only in the shape it was written in.
            ...(typeof r.summary === "string" && r.summary ? { summary: r.summary.slice(0, SUMMARY_MAX) } : {}),
            ...(Number.isInteger(r.step) ? { step: r.step } : {}),
            ...(Number.isInteger(r.stepNo) && Number.isInteger(r.localStep) ? { stepNo: r.stepNo, localStep: r.localStep } : {}),
            ...(typeof r.title === "string" && r.title ? { title: r.title.slice(0, SUMMARY_MAX) } : {}),
            ...(STOP_COSTS.includes(r.stopCost as TaskStopCost) ? { stopCost: r.stopCost } : {}),
            ...(r.personStopped === true ? { personStopped: true } : {}),
            ...(r.levelLost === true && r.status === "running" ? { levelLost: true } : {}),
            ...(r.onAsk === "refuse" ? { onAsk: "refuse" as const } : {}),
            ...(r.rest === true && r.status === "running" ? { rest: true as const } : {}),
            ...(storedAsk(r.askWaiting, r.id) ? { askWaiting: storedAsk(r.askWaiting, r.id)!, askRead: true as const } : {}),
            ...(r.status !== "running" && r.delivered !== true && Array.isArray(r.collectors) ? { collectors: new Set(r.collectors.filter((c) => typeof c === "string")) } : {}) };
        if (r.status !== "running") {
            // Ended: as it was. Its executor has nothing left to do. A waiting ask it kept is settled as the merge writes it.
            if (base.askWaiting) changed = true;
            mine.set(r.id, { ...base, exec: { cancel: async () => ({ confirmed: true, text: "it had already ended." }), tail: () => null, tailAbsent: "", settled: new Promise<TaskOutcome>(() => { /* ended: never settles */ }) } });
            continue;
        }
        changed = true;
        const orphan = (why: "worker-restart" | "past-cap", text: string) => {
            mine!.set(r.id, { ...base, status: "orphaned", endedMs: now, text, exec: { cancel: async () => ({ confirmed: true, text: "it had already ended." }), tail: () => null, tailAbsent: "", settled: new Promise<TaskOutcome>(() => { /* ended */ }) } });
            recordRunLog(runId, { level: "warn", subsystem: "task", kind: "orphaned", reason: why, ms: now - base.startedMs, detail: { id: r.id, tool: r.tool } });
        };
        if (typeof r.queuedBehind === "string") {
            // It waited for another cell and was never sent: its approval was this worker's memory, so it is not started later.
            let settle!: (o: TaskOutcome) => void;
            const settled = new Promise<TaskOutcome>((res) => { settle = res; });
            const t: Task = { ...base, exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: TASK_NOT_STARTED }), tail: () => null, tailAbsent: TASK_NOT_STARTED, settled } };
            mine.set(r.id, t);
            watch(runId, t);
            // A Stop or a lost level the dead worker had not finished ends it as it would have; otherwise the model is told.
            if (t.personStopped) void stopClaimed(runId, t);
            else if (t.levelLost) void stopClaimed(runId, t, LEVEL_LOST_STOP);
            else settle({ status: "failed", result: null, text: notRunText("the extension's service worker restarted while it was queued") });
            continue;
        }
        if (r.ref?.kind === "sh") {
            orphan("worker-restart", "the service worker restarted and this call's connection to the host was lost, so its outcome is not known.");
            continue;
        }
        // The sandbox kills a cell at its start plus its cap (the kill timer arms when the cell starts, as `startedMs` is
        // taken); a row stored without one is held to the ceiling.
        if (r.ref?.kind === "py" && now > base.startedMs + clampDetachedMs(r.ref.capMs) + ORPHAN_GRACE_MS) {
            orphan("past-cap", "the service worker restarted, and this cell ran past its cap, so the sandbox ended it and its result was not kept.");
            continue;
        }
        // A cell that ended while no worker listened: its end message reached nobody, so settle it from what the sandbox holds.
        const ended = r.ref?.kind === "py" && py ? await py.probe(r.ref.cell) : null;
        // A task detached during the probe's wait took this row's id: memory's task is kept, as at the merge above.
        if (mine.has(r.id)) {
            recordRunLog(runId, { level: "warn", subsystem: "task", kind: "dropped", reason: "id-collision", detail: { id: r.id } });
            continue;
        }
        const live = r.ref?.kind === "py" ? py?.attach(runId, r) : null;
        if (!live) { orphan("worker-restart", "the service worker restarted and this task could not be attached again, so its outcome is not known."); continue; }
        const t: Task = { ...base, exec: live.exec, settle: live.settle, ...(ended ? { readStatus: ended.outcome.status } : {}) };
        mine.set(r.id, t);
        watch(runId, t);
        if (ended) {
            if (ended.lost) recordRunLog(runId, { level: "warn", subsystem: "task", kind: "orphaned", reason: "ended-unheard", ms: now - base.startedMs, detail: { id: r.id, tool: r.tool } });
            live.settle(ended.outcome);
        } else if (t.personStopped) {
            // The person stopped it and the worker died before the cancel left: send it now, as the Stop would have.
            void stopClaimed(runId, t);
        } else if (t.levelLost) {
            // Its site lost the agent level and the worker died before the cancel answered: sent again.
            void stopClaimed(runId, t, LEVEL_LOST_STOP);
        }
    }
    // A claim holds only while its cell runs: one of an attached cell died with its worker, and one of a cell that has ended
    // was not settled. Either way the model has not read the result, so the next turn does.
    for (const t of mine.values()) for (const c of t.collectors ?? []) if (mine.get(c)?.status !== "running") { t.collectors!.delete(c); changed = true; }
    return changed;
}

/**
 * The running task of the run that a stored cell reference names, for the executor's end to settle: present only for a row
 * rebuilt from storage whose cell has not reported yet.
 * @param runId the run
 * @param cell the cell's id
 * @returns a function that settles the task with the cell's outcome, or null when there is no such task
 */
export function rehydratedCellTask(runId: string, cell: string): ((o: TaskOutcome) => void) | null {
    for (const t of tasks.get(runId)?.values() ?? []) if (t.status === "running" && t.settle && t.ref?.kind === "py" && t.ref.cell === cell) return t.settle;
    return null;
}

/**
 * The cap, in ms, that a detached task runs under: the person's `detachedTaskMaxMin` (1..60 minutes; a value outside
 * reads as 60), read now. One knob for `ml.sh` and `python_exec`.
 */
export async function detachedCapMs(): Promise<number> {
    let v: unknown = DEFAULT_CONFIG.detachedTaskMaxMin;
    try { v = (await chrome.storage.sync.get({ detachedTaskMaxMin: DEFAULT_CONFIG.detachedTaskMaxMin }))?.detachedTaskMaxMin; } catch { /* the default */ }
    return capMinutes(v) * 60_000;
}

/**
 * A task ended: record it, then hand its result to whoever is waiting, or to the inbox. With no turn live it is
 * parked in the table and read at the next turn; one ended by `endTasks` (session release, archive) is dropped.
 */
async function finish(runId: string, t: Task, outcome: TaskOutcome): Promise<void> {
    if (t.ending) return;
    if (t.claimed) { recordRunLog(runId, { subsystem: "task", kind: "dropped", reason: "claimed", detail: { id: t.id, tool: t.tool } }); return; }
    // Ended already (its run's end, a page change's cancel): a result that comes late is dropped, and nothing starts.
    if (t.status !== "running") { recordRunLog(runId, { subsystem: "task", kind: "dropped", reason: "late-result", detail: { id: t.id, tool: t.tool } }); return; }
    t.ending = true;
    // An image the check refuses goes nowhere from here: not to the store, the row, whoever waits, or the inbox.
    const refused = outcome.image ? rasterRefusal(outcome.image) : null;
    const o = refused ? { ...outcome, image: undefined } : outcome;
    taskEnded(runId, t.id, o.status === "cancelled" || o.status === "orphaned" ? "cancelled" : "finished");
    const endedMs = Date.now();
    const scrubbed = await forModel(o.text);
    const text = refused ? withImageSaid(scrubbed.text, imageLeftOut(refused)) : scrubbed.text;
    // The executor's own scrub cut first (an `ml.sh` task's streams): its cuts are carried through this one's.
    const cuts = carryCuts(o.cuts, o.text, scrubbed.text, scrubbed.cuts);
    // Only a whole longer than the text is kept: one the cap did not cut is already all there in the text.
    const whole = o.whole && o.whole.length > o.text.length ? (await forModel(o.whole)).text : undefined;
    const value = whole ? await storeText(whole, `task ${t.id}`).catch(() => undefined) : undefined;
    // A large image goes beside the row. This result's own text and every other row's are named, held by the run or not.
    const named = [value, o.value, ...[...tasks.get(runId)?.values() ?? []].flatMap((x) => [x.value, x.imageKey])].filter((k): k is string => !!k);
    const imageKey = o.image && o.image.length > IMAGE_IN_ROW_MAX ? await storeTaskImage(o.image, t.id, runId, named) : undefined;
    // After every other wait: whether the run is covered is asked last.
    const views = o.views?.length ? await viewsToKeep(runId, o.status, o.views) : [];
    // Its run or its task ended in the meantime: nothing will name it.
    if (imageKey && (t.status !== "running" || tasks.get(runId)?.get(t.id) !== t)) void releaseFileKeys(runId, [imageKey]).catch(() => { /* the store's own sweep takes it */ });
    // Ended in the meantime (a cancel or the session's end): its status is that end's.
    if (t.status !== "running") { recordRunLog(runId, { subsystem: "task", kind: "dropped", reason: "late-result", detail: { id: t.id, tool: t.tool } }); return; }
    // All at once, after the scrub: a read in between sees a running task, never an ended one with no text.
    t.status = o.status;
    t.result = o.result;
    t.endedMs = endedMs;
    t.code = o.code ?? null;
    // What this cell's code read of other tasks: after the scrub and the cap, so nothing the cell printed comes after it.
    const read = tasks.get(runId)?.get(t.id) === t ? settleClaims(runId, t.id, o.status === "done") : "";
    t.text = read ? `${text}\n${read}` : text;
    if (cuts.length) t.cuts = cuts;
    if (value) { t.value = value; t.chars = whole!.length; }
    else if (o.value) { t.value = o.value; t.chars = o.chars; if (o.kind === "json") t.kind = "json"; }
    if (o.image) t.image = o.image;
    if (refused) t.imageRefused = refused;
    if (imageKey) t.imageKey = imageKey;
    // An orphan is recorded as the page change's and the run's end record theirs: the cancel was not confirmed.
    if (o.status === "orphaned") recordRunLog(runId, { level: "warn", subsystem: "task", kind: "orphaned", reason: "cancel", ms: Date.now() - t.startedMs, detail: { id: t.id, tool: t.tool } });
    else recordRunLog(runId, { ...(o.status === "done" ? {} : { level: "warn" as const }), subsystem: "task", kind: "ended", reason: o.status, ms: Date.now() - t.startedMs, detail: { id: t.id, tool: t.tool } });
    // The run ended first (release, archive, delete): no task is left to finish, and nothing starts.
    if (tasks.get(runId)?.get(t.id) !== t) { recordRunLog(runId, { subsystem: "task", kind: "dropped", reason: "run-ended", detail: { id: t.id, tool: t.tool } }); return; }
    // On its step before anyone is handed the result, so a view exists before the model can name it.
    if (views.length && t.step !== undefined) viewSink?.(runId, t.step, views);
    if (o.names !== undefined && t.tool === "python_exec" && t.step !== undefined && (o.status === "done" || o.status === "failed")) namesListener?.(runId, t.step, o.names);
    const { views: _views, names: _names, ...answer } = o;
    if (release(runId, t, { ...answer, text: t.text, cuts: t.cuts })) return;
    persist(runId);
    if (t.delivered) return;
    // No turn is live: the result stays in the table, undelivered, and the next turn's `openTasks` queues it. By default that
    // turn is started now (`startTurnFor`), unless the person asked only to be told, the chain is at its cap, or there is nothing to start it on.
    // A task the person pressed Stop on starts no turn, whichever end came first: a stop never wakes the model.
    handOver(runId, t);
}

/** The sentence a delivered row adds when a release dropped its value: empty for any other row. */
function releasedNote(t: Task): string {
    return t.releasedAt === undefined ? "" : `; its value was released at ${new Date(t.releasedAt).toISOString()}`;
}

/**
 * What a finished task's result carries beside its text: the key and length of its stored whole, and its figure.
 * @param t the task
 */
function carried(t: Task): { value?: string; chars?: number; kind?: "json"; images?: string[] } {
    return { ...(t.value ? { value: t.value, chars: t.chars, ...(t.kind ? { kind: t.kind } : {}) } : {}), ...(t.image ? { images: [t.image] } : {}) };
}

/** An await's answer: the result's text, with its stored whole (the step mints the pointer), its figure and where the
 *  scrubs cut in it (ToolResult.redactions). */
export interface TaskAnswer { content: string; textValue?: string; textChars?: number; textKind?: "json"; image?: string; redactions?: RedactionCut[]; cite?: string }

/**
 * An await's answer for a task that ended: its text alone, or with what the result carries beside it.
 * @param t the task
 * @param head the line before the task's text
 * @param tail what follows it
 * @param text the task's text, when not `t.text` (an await answered as the task ended)
 * @param cuts where the scrubs cut in `text`
 */
function answered(t: Task, head: string, tail = "", text = t.text ?? "", cuts = t.cuts): string | TaskAnswer {
    const content = head + text + tail;
    const redactions = shiftCuts(cuts, head.length);
    if (!t.value && !t.image && !redactions.length) return content;
    return { content, ...(t.value ? { textValue: t.value, textChars: t.chars, ...(t.kind ? { textKind: t.kind } : {}) } : {}), ...(t.image ? { image: t.image } : {}), ...(redactions.length ? { redactions } : {}) };
}

/**
 * The loop has drained a task's result from the inbox: the model reads it now. Only here is it delivered, recorded and
 * drawn on the run's surfaces, so the transcript and the exports carry exactly what reached the model.
 * @param runId the run
 * @param id the task
 * @param text the text the inbox carried
 * @param image the picture the inbox carried beside it, so the surfaces are handed what the model was
 * @returns false when the model already read it, or a running cell did (an await answered between the queue and the drain): drop the item
 */
export function taskDrained(runId: string, id: string, text: string, image?: string): boolean {
    const t = tasks.get(runId)?.get(id);
    // A cell read it since it was queued: it goes back to the inbox only if that cell does not end `done`.
    if (!t || t.delivered || t.collectors?.size) return false;
    deliver(t);
    persist(runId);
    sinks.get(runId)?.(text, id, { status: t.status, ms: (t.endedMs ?? Date.now()) - t.startedMs, code: t.code }, image, t.imageRefused);
    recordRunLog(runId, { subsystem: "task", kind: "collected", reason: "inbox", detail: { id } });
    return true;
}

/**
 * End a run's tasks: each still running is cancelled by its executor, and one whose cancel is not confirmed is reported as an
 * orphan. The table is dropped, so a result that arrives later is dropped. Called at session release and archive (a turn's
 * end is {@link closeTurnTasks}). With `keepUndelivered` (a release that leaves the session in place) an ended row whose result
 * no turn has read stays in the table, persisted: its `result` pointer names a value the release dropped, so it is cleared and
 * the row stamped `releasedAt`, and the inbox says so when the row is delivered. The rest goes.
 * @param runId the run
 * @param reason what ended them, for the run log: "session-release" (the default), "archived" or "deleted"
 * @param opts `keepUndelivered`: keep the ended rows no turn has read (the release); archive and delete keep nothing
 */
export async function endTasks(runId: string, reason: "session-release" | `released:${ReleaseReason}` | "deleted" | "archived" = "session-release", opts: { keepUndelivered?: boolean } = {}): Promise<void> {
    sinks.delete(runId);
    levelLost.delete(runId);
    dropDispatches(runId);
    resetTaskChain(runId);
    // A worker started since the tasks were detached holds none in memory: they are read back first, so a cell still running
    // is cancelled and not left to run to its ceiling with no run to take its result.
    if (!tasks.has(runId)) await hydrateTasks(runId);
    const mine = tasks.get(runId);
    // A waiting ask an earlier worker stored goes with its row: settled `cancelled` (the run's end) or with its ended row's
    // end, its record kept before the rows are removed. The asks are off their rows before the settle: a failed run-log read
    // or write loses only the record, never the ask's ended event.
    const readAsks: StoredTaskAsk[] = [];
    for (const t of endedAskSettler ? mine?.values() ?? [] : []) {
        if (!t.askWaiting || !t.askRead || settlingAsks.has(t.askWaiting.id)) continue;
        readAsks.push({ taskId: t.id, ask: t.askWaiting, end: t.status === "running" ? "cancelled" : storedAskEnd(t) });
        t.askWaiting = undefined;
        t.askRead = undefined;
    }
    if (readAsks.length && endedAskSettler) await endedAskSettler(runId, readAsks).catch(() => 0);
    await endedAsksSettled(runId);   // the read-back's own settle of its ended rows, kept before the rows go too
    const kept = new Map<string, Task>();
    if (opts.keepUndelivered && mine) {
        const at = Date.now();
        for (const [id, t] of mine) {
            if (t.status === "running" || t.delivered || t.endedMs === undefined || t.text === null) continue;
            // What the call drew and the key of the whole it was cut from go with the value: the row keeps only its text.
            t.result = null; delete t.image; delete t.imageKey; delete t.imageRefused; delete t.value; delete t.chars; t.releasedAt = at; t.collectors = undefined;
            kept.set(id, t);
        }
    }
    if (kept.size) { tasks.set(runId, kept); persist(runId); announceCounts(runId); }
    else {
        tasks.delete(runId); persists.delete(runId);
        announceCounts(runId);
        try { void Promise.resolve(chrome.storage.session.remove(KEY(runId))).catch(() => { /* nothing stored */ }); } catch { /* no storage */ }
    }
    if (!mine) return;
    const running = [...mine.values()].filter((t) => t.status === "running");
    for (const t of running) taskEnded(runId, t.id, "run-ended");
    await Promise.all(running.map(async (t) => {
        dropWaiters(t, (w) => w.owner === "turn");
        const c = await t.exec.cancel().catch((e) => ({ confirmed: false, text: (e as Error)?.message || String(e) }));
        t.status = c.confirmed ? "cancelled" : "orphaned";
        for (const w of t.waiters?.splice(0) ?? []) w.give({ status: t.status, text: "the run ended.", result: null });
        recordRunLog(runId, { level: "warn", subsystem: "task", kind: c.confirmed ? "cancelled" : "orphaned", reason, detail: { id: t.id, tool: t.tool } });
    }));
}
// A release that leaves the session in place (a reason is given) keeps the results no turn has read; the session's end keeps nothing.
onSessionRelease((runId, reason) => { void endTasks(runId, reason ? `released:${reason}` : undefined, { keepUndelivered: !!reason }); });

/**
 * The run's page changed (a same-tab navigation of a worker-hosted run): each page-bound task still running is cancelled
 * through its executor's cancel, and the model is told as a fact, through the inbox as a cancel's result is (or to an await
 * waiting on it). A runtime-bound task is not touched. The cancelled task's late result is dropped (`finish` ignores a task
 * that is not running), so nothing it started in the old page resolves against the new one.
 * @param runId the run whose page changed
 */
export async function cancelPageTasks(runId: string): Promise<void> {
    const mine = tasks.get(runId);
    if (!mine) return;
    await Promise.all([...mine.values()].filter((t) => t.status === "running" && !t.ending && !t.claimed && t.exec.pageBound === true).map(async (t) => {
        t.claimed = true;
        // "page-left" whether or not the cancel is confirmed: the ask's end is the page change, not the cancel's outcome.
        taskEnded(runId, t.id, "page-left");
        const c = await t.exec.cancel().catch((e) => ({ confirmed: false, text: (e as Error)?.message || String(e) }));
        // Ended or cancelled while the cancel was in flight: that end's status stands.
        if (t.status !== "running") return;
        const text = c.confirmed ? "it ran in the page this run left" : "it ran in the page this run left, and its cancel was not confirmed";
        t.status = c.confirmed ? "cancelled" : "orphaned";
        t.endedMs = Date.now();
        t.text = text;
        recordRunLog(runId, { level: "warn", subsystem: "task", kind: c.confirmed ? "cancelled" : "orphaned", reason: "page-change", ms: t.endedMs - t.startedMs, detail: { id: t.id, tool: t.tool } });
        if (tasks.get(runId)?.get(t.id) !== t) return;
        t.quiet = true;
        settleClaims(runId, t.id, false);
        if (release(runId, t, { status: t.status, text, result: null })) return;
        persist(runId);
        runInboxes.get(runId)?.queue.push({ text: `[task ${t.id} ${t.status}: ${text}]`, task: t.id });
    }));
}

// --- the person's task list ---

/** What the model reads of a task the person stopped from the task list (approved wording, the coordinator 2026-12-14). */
export const PERSON_STOPPED = "the person stopped it from the task list";

/** The same, when the executor did not confirm the cancel. */
export const PERSON_STOPPED_UNCONFIRMED = `${PERSON_STOPPED}, and its cancel was not confirmed`;

/**
 * Every run that has a task table, in memory or in session storage (an evicted worker's), each read back first.
 * @returns the runs' ids
 */
export async function taskRunIds(): Promise<string[]> {
    let stored: string[] = [];
    try { stored = Object.keys((await chrome.storage.session.get(null)) ?? {}).filter((k) => k.startsWith("ml_tasks:")).map((k) => k.slice("ml_tasks:".length)); }
    catch { /* no storage: what this worker holds */ }
    const runs = [...new Set([...tasks.keys(), ...stored])];
    await Promise.all(runs.map((r) => hydrateTasks(r).catch(() => undefined)));
    return runs.filter((r) => (tasks.get(r)?.size ?? 0) > 0);
}

/**
 * {@link taskRunIds} for a caller that deletes what no task holds (the sweep of unheld files): the same runs, but it rejects
 * when session storage could not be listed or any run's stored rows could not be read, so a short list is never taken
 * for the whole one.
 * @returns the runs' ids
 */
export async function taskRunIdsStrict(): Promise<string[]> {
    const stored = Object.keys((await chrome.storage.session.get(null)) ?? {}).filter((k) => k.startsWith("ml_tasks:")).map((k) => k.slice("ml_tasks:".length));
    const runs = [...new Set([...tasks.keys(), ...stored])];
    await Promise.all(runs.map((r) => hydrateTasks(r).catch(() => undefined)));
    if (runs.some((r) => unread.has(r))) throw new Error("a stored task table could not be read");
    return runs.filter((r) => (tasks.get(r)?.size ?? 0) > 0);
}

/**
 * A run's tasks as stored rows: plain data, for the person's task list (sw-task-feed.ts), which picks what it shows.
 * @param runId the run
 */
export function taskRowsOf(runId: string): StoredTask[] {
    return [...(tasks.get(runId)?.values() ?? [])].map(rowOf);
}

/**
 * One task's output for the person's detail (sw-task-feed.ts TASK_TAIL). READ-ONLY: a running task's kept output
 * (`TaskExecutor.kept`, else the read `ml.current.tasks` makes: `tail(20)`, never asked, so no stored whole and no pointer)
 * or an ended task's stored text, each masked as the model's is (`forModel`). It never marks a result read, claims or delivers one, mints a pointer or a
 * value, starts a turn, or touches a lifetime, a sweep or an eviction: it reads the table and the executor and writes nothing.
 * @param runId the run, hydrated by the caller
 * @param id the task
 * @param rev the revision the asker holds of a running task's output
 * @returns its status and output, `same` when `rev` is still what there is, or null when the run holds no such task
 */
export async function taskOutputOf(runId: string, id: string, rev?: unknown): Promise<({ status: TaskStatus } & (PersonRead | { text: string | null; absent?: string })) | null> {
    const t = tasks.get(runId)?.get(id);
    if (!t) return null;
    const none = (): { status: TaskStatus; text: null; absent?: string } => ({ status: t.status, text: null, ...(t.exec.tailAbsent ? { absent: t.exec.tailAbsent } : {}) });
    /** The answer while it runs. */
    const live = async (): Promise<PersonRead | { text: string } | null> => {
        if (t.exec.kept) return personRead((hidden) => t.exec.kept!(hidden), `${runId}:${id}`, rev);
        const x = await Promise.resolve().then(() => t.exec.tail(20, false));
        const text = typeof x === "string" ? x : x?.text ?? null;
        return text === null ? null : { text: (await forModel(text)).text };
    };
    const r = t.status === "running" ? await live() : null;
    // Asked after the read: a task that ended during it is answered its result, never its new status with old output.
    if (t.status === "running") return r ? { status: t.status, ...r } : none();
    return t.text ? { status: t.status, text: (await forModel(t.text)).text } : none();
}

/**
 * Record a running task's ask state on its row (sw-asks.ts, the only caller): `askWaiting` set when a card shows and
 * cleared (null) when that ask settles, `rest` when the person denied the rest. A clear names the ask it clears, so it
 * never clears another's. An ended or unknown task is left alone, except that a clear always clears.
 * @param runId the run
 * @param id the task
 * @param change what changed
 */
export function noteTaskAsk(runId: string, id: string, change: { askWaiting: StepAsk } | { cleared: string } | { rest: true }): void {
    const t = tasks.get(runId)?.get(id);
    if (!t) return;
    // An ask read back from storage is the sweep's alone ({@link takeReadTaskAsks}).
    if ("cleared" in change) { if (t.askRead || t.askWaiting?.id !== change.cleared) return; t.askWaiting = undefined; }
    else if (t.status !== "running") return;
    else if ("rest" in change) t.rest = true;
    else { t.askWaiting = { ...change.askWaiting }; t.askRead = undefined; }
    persist(runId);
}

let endedAskSettler: ((runId: string, taken: StoredTaskAsk[]) => Promise<number>) | undefined;   // state: plumbing — sw-asks' settle of ended rows' read-back asks, registered as it loads

/**
 * Register how an ended row's read-back asks are settled: sw-asks does, as it loads, since it imports this module and
 * this one may not import it back.
 * @param settle records each ask not yet recorded, flushed, and answers how many
 */
export function settleEndedAsksWith(settle: (runId: string, taken: StoredTaskAsk[]) => Promise<number>): void {
    endedAskSettler = settle;
}

const settlingAsks = new Set<string>();   // state: plumbing — ids of read-back asks on ended rows whose settle is in flight, until it clears them
const endedSettles = new Map<string, Promise<number>>();   // state: plumbing — each run's settle of ended rows' read-back asks in flight, for its sweep to wait on

/**
 * Settle each waiting ask read back on a row that has ended, at the write that keeps the ended row: hosted or not, before
 * any turn, so no stored row is left ended with an ask a card still shows. The run-log record is written and flushed
 * first, then the ask is cleared and the row written again, so a cleared ask has its record unless the run-log write
 * failed, which loses only the record; a record already
 * naming the ask (an earlier worker's settle that died before its clear) is not written twice. A running row's ask is
 * the host's sweep's ({@link takeReadTaskAsks}).
 * @param runId the run
 */
function settleEndedReadAsks(runId: string): void {
    const settle = endedAskSettler;
    if (!settle) return;
    const taken: StoredTaskAsk[] = [];
    for (const t of tasks.get(runId)?.values() ?? []) {
        if (!t.askWaiting || !t.askRead || t.status === "running" || settlingAsks.has(t.askWaiting.id)) continue;
        settlingAsks.add(t.askWaiting.id);
        taken.push({ taskId: t.id, ask: t.askWaiting, end: storedAskEnd(t) });
    }
    if (!taken.length) return;
    const prior = endedSettles.get(runId) ?? Promise.resolve(0);
    const p: Promise<number> = prior.then(() => settle(runId, taken)).then((n) => {
        let cleared = false;
        for (const { taskId, ask } of taken) {
            const t = tasks.get(runId)?.get(taskId);
            if (t?.askRead && t.askWaiting?.id === ask.id) { t.askWaiting = undefined; t.askRead = undefined; cleared = true; }
        }
        // Written again only when something was cleared, so a settle that clears nothing ends here.
        if (cleared) persist(runId);
        return n;
    }, () => 0).finally(() => {
        for (const { ask } of taken) settlingAsks.delete(ask.id);
        if (endedSettles.get(runId) === p) endedSettles.delete(runId);
    });
    endedSettles.set(runId, p);
}

/**
 * The settle of a run's ended rows' read-back asks in flight, or nothing: what the host's sweep waits on before it takes
 * the running rows' asks, so an ended row's ask is settled once, by that settle.
 * @param runId the run
 */
export function endedAsksSettled(runId: string): Promise<number> {
    return endedSettles.get(runId) ?? Promise.resolve(0);
}

/**
 * Whether a run's table holds a waiting ask read back from storage that no sweep has taken yet.
 * @param runId the run
 */
export function storedTaskAsksLeft(runId: string): boolean {
    for (const t of tasks.get(runId)?.values() ?? []) if (t.askRead && t.status === "running") return true;
    return false;
}

/** A waiting ask an earlier worker stored, taken for settling, with the end it closes with ({@link storedAskEnd}). */
export interface StoredTaskAsk { taskId: string; ask: StepAsk; end: "ask-lost" | "restart" | "finished" | "cancelled" }

/**
 * The end a stored waiting ask closes with: its task's end as the row reads back, the probe's answer first (ASYNC_CALLS.md,
 * "After a worker eviction"). `ask-lost` while the task runs on; `finished` for done and `cancelled` for cancelled (a
 * cancel the page's change or the run's end made reads `cancelled` too); `restart` for anything else.
 * @param t the task, read back
 */
function storedAskEnd(t: Task): StoredTaskAsk["end"] {
    // A Stop the read-back sent again ended the task `cancelled` when it was claimed, before its cancel answers.
    if (t.status === "running" && t.claimed && t.personStopped) return "cancelled";
    const status = t.readStatus ?? t.status;
    return status === "running" ? "ask-lost" : status === "done" ? "finished" : status === "cancelled" ? "cancelled" : "restart";
}

/**
 * Take each waiting ask a run's rows held in storage when this worker read them back (ASYNC_CALLS.md, "After a worker
 * eviction"), for the rows read back so far, at once: no read, no wait. Each is cleared from its row as it is taken, so a
 * second call takes nothing, and closes with its task's end as the row reads back ({@link storedAskEnd}): `ask-lost` only
 * when the task survived and only the ask was lost. An ask whose `expiresAt` has passed is taken all the same: the
 * restart ended it, not its clock. A row the read-back has not reached yet (it may be asking the sandbox about a cell) is
 * left for the sweep.
 * @param runId the run
 */
export function takeReadTaskAsks(runId: string): StoredTaskAsk[] {
    const out: StoredTaskAsk[] = [];
    for (const t of tasks.get(runId)?.values() ?? []) {
        if (!t.askWaiting || !t.askRead || t.status !== "running") continue;
        out.push({ taskId: t.id, ask: t.askWaiting, end: storedAskEnd(t) });
        t.askWaiting = undefined;
        t.askRead = undefined;
    }
    if (out.length) persist(runId);
    return out;
}

/**
 * A detached cell returned and left work running: every call and waiting ask of its task is now the task's that work goes
 * on as. Said before the first one's end, so nothing in flight is refused between the two.
 * @param runId the run
 * @param from the cell's task
 * @param to the task its work goes on as
 */
export function goesOnAs(runId: string, from: string, to: string): void {
    const t = tasks.get(runId)?.get(from);
    if (t) t.heir = to;
}

/** The task a call that arrived as `id`'s belongs to now ({@link goesOnAs}). */
export const taskNow = (runId: string, id: string): string => tasks.get(runId)?.get(id)?.heir ?? id;

/**
 * Whether a running task's end is decided before its row says so: its own end is being written (`ending`), another end
 * claimed it (`claimed`: a Stop, a page change, the turn's end), or the person stopped it (`personStopped`, the one of
 * these a row keeps across a worker's death), or the model's `task cancel` was asked (`cancelAsked`). A task's call is
 * then refused ({@link taskCallEnded}), and one that needs approval asks nothing. A task gone from the
 * table or not running is its row's to say.
 * @param runId the run
 * @param id the task
 */
export function taskEndDecided(runId: string, id: string): boolean {
    const t = tasks.get(runId)?.get(id);
    return !!t && (t.ending === true || t.claimed === true || t.personStopped === true || t.cancelAsked === true);
}

/** The refusal of a call from a task that is not running: the words a task ask's card settles `ended` with. */
export const TASK_NOT_RUNNING = "the run is not running here";

/**
 * The refusal of a call from a task that is not running, in the card path's form.
 * @param what the call, as its own refusals name it (`ml.sh`, `ml.fetch("…")`)
 * @returns `<what> was not approved (the run is not running here)`
 */
export function taskEndedRefusal(what: string): string {
    return `${what} was not approved (${TASK_NOT_RUNNING})`;
}

/**
 * Whether a call from this task is refused, on every path (a policy's allow included): the run holds no such task, its
 * row is not `running`, or its end is decided ({@link taskEndDecided}). Read where the call arrives and again just before
 * its effect (a process start, a request, a write).
 * @param runId the run
 * @param id the task
 */
export function taskCallEnded(runId: string, id: string): boolean {
    id = taskNow(runId, id);
    const t = tasks.get(runId)?.get(id);
    return !t || t.status !== "running" || taskEndDecided(runId, id);
}

/**
 * The person pressed Stop on one task in the task list. Its executor's cancel runs, as `task cancel` does, and the task is
 * CLAIMED, so the executor's own end is dropped; it ends `cancelled`, or `orphaned` when the cancel was not confirmed. It
 * starts no turn: the model reads {@link PERSON_STOPPED} at its next one (or at the next step of the turn running now, or
 * as the answer of an await waiting on it). A second Stop gets the first one's answer. A task that already ended, or whose
 * own end is being written, is left as it is (its status stands) and starts no turn either.
 * The list polls, so a row it shows as queued may have started. A client that skipped the Python confirm for that reason
 * says `ifQueued`, and the worker decides here, on the state after the read-back and in the same step as the claim: a task
 * that started is left entirely alone and answers `owed`, for the client to ask and Stop again without the flag. Without
 * the flag (an older client, or a Stop the person confirmed) the task is stopped as it stands.
 * @param runId the run, as the task list named it
 * @param id the task
 * @param o `ifQueued`: stop a running task only while it is still queued
 * @returns whether the stop is confirmed (and `owed` when nothing was stopped for the confirm's sake), or null when the run
 *   holds no such task
 */
export async function stopTaskByPerson(runId: string, id: string, o?: { ifQueued?: boolean }): Promise<TaskStopAnswer | null> {
    await hydrateTasks(runId);
    const t = tasks.get(runId)?.get(id);
    if (!t) return null;
    // No await between this read and the claim below: a queued cell cannot start in between.
    if (o?.ifQueued && t.status === "running" && !t.ending && !t.claimed && !t.stopping && t.queuedBehind === undefined) return { confirmed: false, owed: "may-reset-python" };
    t.personStopped = true;
    if (t.stopping) return t.stopping;
    if (t.status !== "running") return { confirmed: t.status !== "orphaned" };
    // Its own end, or another cancel (a page change, the turn's end), is being written: that end stands.
    if (t.ending || t.claimed) return { confirmed: true };
    return stopClaimed(runId, t);
}

/**
 * The person's Stop, once it is decided: claim the task, end it `cancelled`, write that at once, and send its cancel. The
 * task list's Stop, and a read-back that finds a stored Stop whose cancel never left a dead worker, both end here, so the
 * task's end, its record and its one inbox line are the same either way, and no turn starts. A site's lost agent level
 * ends a task the same way, with its own words ({@link cancelLevelLostTasks}).
 * @param runId the run
 * @param t the running task, `personStopped` set (the person's Stop)
 * @param why what the model reads and what the run log records: the person's Stop by default
 */
function stopClaimed(runId: string, t: Task, why: StopWhy = PERSON_STOP): Promise<{ confirmed: boolean }> {
    t.claimed = true;
    if (why === LEVEL_LOST_STOP) t.levelLost = true;
    taskEnded(runId, t.id, "cancelled");
    // Written now, not when the cancel answers: a worker that dies first reads the task back stopped.
    persist(runId);
    t.stopping = (async () => {
        const c: Awaited<ReturnType<TaskExecutor["cancel"]>> = await t.exec.cancel().catch((e) => ({ confirmed: false, text: (e as Error)?.message || String(e) }));
        if (t.status !== "running") return { confirmed: t.status !== "orphaned" };
        t.status = c.confirmed ? "cancelled" : "orphaned";
        t.endedMs = Date.now();
        t.text = !c.confirmed ? why.unconfirmed : c.names ? `${why.text.replace(/\.$/, "")}; ${c.names}` : why.text;
        recordRunLog(runId, { level: "warn", subsystem: "task", kind: c.confirmed ? "cancelled" : "orphaned", reason: why.reason, ms: t.endedMs - t.startedMs, detail: { id: t.id, tool: t.tool, confirmed: c.confirmed } });
        if (tasks.get(runId)?.get(t.id) !== t) return { confirmed: c.confirmed };
        t.quiet = true;
        settleClaims(runId, t.id, false);
        if (release(runId, t, { status: t.status, text: t.text, result: null })) return { confirmed: c.confirmed };
        persist(runId);
        // A turn running now reads it at its next step; otherwise the next turn's `openTasks` queues it. Nothing starts one.
        runInboxes.get(runId)?.queue.push({ text: `[task ${t.id} ${t.status}: ${t.text}]`, task: t.id });
        return { confirmed: c.confirmed };
    })();
    return t.stopping;
}

/** Why a claimed task was stopped: what the model reads when the cancel is confirmed, when it is not, and the run log's reason. */
interface StopWhy { text: string; unconfirmed: string; reason: "person" | "level-lost" }

/** The person's Stop from the task list. */
const PERSON_STOP: StopWhy = { text: PERSON_STOPPED, unconfirmed: PERSON_STOPPED_UNCONFIRMED, reason: "person" };

/** What the model reads of a task cancelled because its site lost the agent level (`CANCELLED_NO_LEVEL`'s words). */
export const LEVEL_LOST = "this site may no longer start agents.";

/** A site's lost agent level. */
const LEVEL_LOST_STOP: StopWhy = { text: LEVEL_LOST, unconfirmed: `${LEVEL_LOST.slice(0, -1)}, and its cancel was not confirmed`, reason: "level-lost" };

/** When each run's site last lost the agent level ({@link dispatchClock}): a call dispatched by then ends as it detaches
 *  ({@link detachTask}), one dispatched later belongs to a turn that was allowed to start. */
const levelLost = new Map<string, number>();   // state: plumbing — gone with the worker, as is every attached call that could still detach

/**
 * The run's site may still use window.ml but no longer start agents: each of its detached tasks still running is cancelled,
 * whether a turn is running or not, since it acts for a site that may no longer have agent work done. Each ends as a Stop
 * from the task list does ({@link stopClaimed}): claimed, `cancelled` (or `orphaned`), one parked inbox line, no turn
 * started. A task whose end is already decided keeps it. A worker started since the tasks were detached reads them back first.
 * @param runId the run
 * @returns when every cancel has answered
 */
export async function cancelLevelLostTasks(runId: string): Promise<void> {
    // Before any await, so in the step that aborted the run's turn. The clock never goes back: a second loss moves it forward.
    levelLost.set(runId, dispatchClock());
    await hydrateTasks(runId);
    const mine = tasks.get(runId);
    if (!mine) return;
    // One already being stopped (the person's Stop, a detach after the loss) keeps its end, and is waited for.
    await Promise.all([...mine.values()].filter((t) => t.status === "running")
        .map((t) => t.ending || t.claimed || t.personStopped ? t.stopping : stopClaimed(runId, t, LEVEL_LOST_STOP)));
}

/**
 * Whether the run has a task running that ends with its turn (`TaskExecutor.turnBound`: a detached `exec`).
 * @param runId the run
 */
export function turnTasksRunning(runId: string): boolean {
    return [...(tasks.get(runId)?.values() ?? [])].some((t) => t.status === "running" && t.exec.turnBound === true);
}

/**
 * The turn ended (`settle`): each turn-bound task still running is cancelled through its executor, and parked with what the
 * cancel did, for the next turn to read. It starts no turn: the run just ended one. Runtime-bound tasks run on (rule 4b).
 * @param runId the run
 * @param text the parked line for a cancel's answer (the executor's own words follow it)
 */
export async function endTurnTasks(runId: string, text: (cancel: string) => string = (c) => `it was still running when your turn ended: ${c}`): Promise<void> {
    const mine = tasks.get(runId);
    if (!mine) return;
    await Promise.all([...mine.values()].filter((t) => t.status === "running" && !t.ending && !t.claimed && t.exec.turnBound === true).map(async (t) => {
        t.claimed = true;
        taskEnded(runId, t.id, "run-ended");
        dropWaiters(t, (w) => w.owner === "turn");
        const c = await t.exec.cancel().catch((e) => ({ confirmed: false, text: (e as Error)?.message || String(e) }));
        if (t.status !== "running") return;
        t.status = c.confirmed ? "cancelled" : "orphaned";
        t.endedMs = Date.now();
        t.text = text(c.text);
        recordRunLog(runId, { level: "warn", subsystem: "task", kind: c.confirmed ? "cancelled" : "orphaned", reason: "turn-end", ms: t.endedMs - t.startedMs, detail: { id: t.id, tool: t.tool } });
        if (tasks.get(runId)?.get(t.id) !== t) return;
        t.quiet = true;
        settleClaims(runId, t.id, false);
        release(runId, t, { status: t.status, text: t.text, result: null });
        persist(runId);
        announceCounts(runId);
    }));
}

/**
 * A line around a task's text, with where the scrubs cut in that text moved into the line.
 * @param head what comes before the text
 * @param text the task's text
 * @param tail what follows it
 * @param cuts where the scrubs cut in `text`
 */
function withCuts(head: string, text: string, tail: string, cuts: readonly RedactionCut[] | undefined): string | TaskAnswer {
    const redactions = shiftCuts(cuts, head.length);
    return redactions.length ? { content: head + text + tail, redactions } : head + text + tail;
}

/** Whole seconds, for the model's text. */
const secs = (ms: number): string => `${Math.round(ms / 1000)} s`;

/** The `task` tool's answer for an id this run does not hold: another run's and a made-up one read the same. */
const UNKNOWN = (id: string): string => `UnknownTask: ${noTask(id)}`;

/** The same for `ml.tasks`, whose error carries the code beside it. */
const noTask = (id: string): string => `this run has no task ${JSON.stringify(id)}.`;

/** What an await reads of a queued cell that has not started. */
const notStarted = (t: Task): string => `task ${t.id} has not started: it is queued behind task ${t.queuedBehind}. Await or cancel that one, or cancel this one.`;

/**
 * Wait for a running task's end.
 * @param t the task
 * @param owner who waits ({@link Waiter})
 * @param signal ends the wait with null: the turn's, or the cell's own
 * @param ms the longest wait, cut to what a timer holds (about 24.8 days); absent waits for the end or the signal
 * @param ranOut called when `ms` passed
 * @returns the end, or null when the wait ended first
 */
function waitFor(t: Task, owner: Waiter["owner"], signal: AbortSignal | undefined, ms: number | undefined, ranOut?: () => void): Promise<AwaitAnswer | null> {
    return new Promise((resolve) => {
        const stop = (o: AwaitAnswer | null): void => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); dropWaiters(t, (w) => w === me); resolve(o); };
        const onAbort = (): void => stop(null);
        const me: Waiter = { owner, give: stop };
        const timer = ms === undefined ? undefined : setTimeout(() => { ranOut?.(); stop(null); }, Math.min(ms, MAX_TIMER_MS));
        signal?.addEventListener("abort", onAbort, { once: true });
        (t.waiters ??= []).push(me);
    });
}

/**
 * The `task` tool: await, cancel or tail one of this run's detached calls.
 * @param runId the run, from the loop (never from the arguments)
 * @param args the tool's arguments: `op`, `id`, and `timeout_ms` or `lines`
 * @returns what the model reads
 */
export async function taskAction(runId: string, args: Record<string, unknown>): Promise<string | TaskAnswer> {
    const id = typeof args.id === "string" ? args.id : "";
    await hydrateTasks(runId);
    const t = tasks.get(runId)?.get(id);
    if (!t) return UNKNOWN(id);
    const op = args.op;
    if (op === "tail") {
        const n = Math.max(1, Math.min(TASK_TAIL_MAX_LINES, Math.floor(Number(args.lines) || 20)));
        if (t.status !== "running") return withCuts(`task ${t.id} ${t.status}: `, t.text ?? "", releasedNote(t), t.cuts);
        const tail = await t.exec.tail(n, true);
        if (tail === null) return `task ${t.id} running for ${secs(Date.now() - t.startedMs)}. ${t.exec.tailAbsent}`;
        // The scrubbed tail is the whole answer, so its cuts stand as they are.
        const s = await forModel(typeof tail === "string" ? tail : tail.text);
        const cut = s.cuts.length ? { redactions: s.cuts } : {};
        if (typeof tail === "string") return s.cuts.length ? { content: s.text, ...cut } : s.text;
        // The program's output: the step mints a pointer to this snapshot and names it, so the model can show the person
        // a sign-in prompt by pointer instead of retyping it (docs/dev/async-calls.md, "A running task's tail gets a
        // pointer (sign-in piece 1)").
        return { content: s.text, ...(tail.value ? { textValue: tail.value, textChars: tail.chars } : {}), ...cut, cite: t.id };
    }
    if (op === "cancel") {
        if (t.status !== "running") return withCuts(`task ${t.id} already ${t.status}: `, t.text ?? "", "", t.cuts);
        // Decided now: no call of its is served from here on, whatever the executor's cancel answers.
        t.cancelAsked = true;
        // Its waiting card closes now, as the person's Stop closes it, not when the cancel answers.
        taskEnded(runId, t.id, "cancelled");
        const c = await t.exec.cancel();
        return `task ${t.id}: ${c.text}`;
    }
    if (op === "await") {
        if (t.status !== "running") { deliver(t); persist(runId); return answered(t, `task ${t.id} ${t.status}: `, releasedNote(t)); }
        if (t.waiters?.some((w) => w.owner === "turn")) return `task ${t.id}: another await is already waiting on it.`;
        const given = Number(args.timeout_ms);
        const expect = Number.isFinite(given) && given > 0 ? Math.min(Math.floor(given), TASK_AWAIT_MAX_MS) : null;
        const wait = expect ?? t.leaseMs;
        const signal = runControllers.get(runId)?.signal;
        let ranOut = false;   // the wait itself ended, not a Stop of the run
        const o = await waitFor(t, "turn", signal, wait, () => { ranOut = true; });
        if (o) return answered(t, `task ${t.id} ${o.status} after ${secs(Date.now() - t.startedMs)}: `, "", o.text, o.cuts);
        if (t.queuedBehind !== undefined) return notStarted(t);
        const still = `task ${t.id} is still running, ${secs(Date.now() - t.startedMs)} after it started; `;
        if (ranOut && given > TASK_AWAIT_MAX_MS) {
            const next = t.exec.turnBound === true ? "It ends when you answer: await again if you need its result."
                : await wakesOnFinish(runId) ? "If you need nothing else from this turn, end it: while this tab stays open its finish starts your next turn."
                    : "Its finish does not start a turn in this run: await again if this answer needs it.";
            return `${still}an await waits at most ${secs(TASK_AWAIT_MAX_MS)}, so this one stopped there. ${next}`;
        }
        return still + (expect !== null
            ? `you expected it within ${secs(expect)} more. Investigate the stall, or await, tail or cancel it.`
            : `no timeout_ms was given, so the ${secs(wait)} default applied. Estimate (timeout_ms) or investigate.`);
    }
    return `BadRequest: op is "await", "cancel" or "tail".`;
}

// --- the same actions from code: `ml.tasks` ---

/** What `ml.tasks.wait` read of an ended task. `result` is the executor's own pointer; `value` and `chars` name a stored
 *  whole the caller mints one for. */
export interface TaskReading { id: string; status: TaskStatus; text: string; result: string | null; value?: string; chars?: number; kind?: "json" }

/** The run's task a cell named, or the one refusal: checked before anything else, so a foreign id reads no other. */
async function taskOfCell(cell: CodeCell, id: unknown): Promise<Task> {
    await hydrateTasks(cell.runId);
    const t = typeof id === "string" ? tasks.get(cell.runId)?.get(id) : undefined;
    if (!t) throw new TaskCallError("UnknownTask", noTask(typeof id === "string" ? id : ""));
    return t;
}

/** The open waits of a run's cells, read off the rows they wait on. */
function* codeWaits(runId: string): Iterable<CodeWait> {
    for (const t of tasks.get(runId)?.values() ?? []) for (const w of t.waiters ?? []) if (w.owner && w.owner !== "turn") yield { cell: w.owner, awaited: t.id };
}

/**
 * `ml.tasks.wait`: wait for a task from code. The cell's own signal ends the wait, never the turn's: a detached cell
 * outlives the turn. A result no turn has read is claimed by the cell ({@link settleClaims}).
 * @param cell the calling cell, from the worker
 * @param id the task
 * @param timeoutMs the longest wait; absent waits until the task or the cell ends
 */
export async function awaitTask(cell: CodeCell, id: unknown, timeoutMs?: number): Promise<TaskReading> {
    const t = await taskOfCell(cell, id);
    if (cell.signal.aborted) throw new TaskCallError("Aborted", "the cell has ended.");
    let o: AwaitAnswer | null = null;
    if (t.status === "running") {
        const refused = waitRefusal(cell, t.id, codeWaits(cell.runId), (x) => tasks.get(cell.runId)?.get(x)?.queuedBehind);
        if (refused) throw new TaskCallError("BadRequest", refused);
        o = await waitFor(t, cell, cell.signal, timeoutMs);
        if (!o && cell.signal.aborted) throw new TaskCallError("Aborted", "the cell has ended.");
        if (!o) throw new TaskCallError("StillRunning", t.queuedBehind !== undefined ? notStarted(t) : `task ${t.id} is still running, ${secs(Date.now() - t.startedMs)} after it started.`, t.id);
    } else if (!t.delivered) { claim(t, cell); persist(cell.runId); }
    return { id: t.id, status: o?.status ?? t.status, text: o?.text ?? t.text ?? "", result: t.result, ...(t.value ? { value: t.value, chars: t.chars, ...(t.kind ? { kind: t.kind } : {}) } : {}) };
}

/**
 * Give an ended task's stored whole the pointer it is known by, once: the first caller's, kept on the row, so every later
 * reading and `ml.current.tasks` name the same one.
 * @param runId the run
 * @param id the task
 * @param pointer the pointer to record when the row has none
 * @returns the row's pointer, or null when the row is gone
 */
export function nameTaskResult(runId: string, id: string, pointer: string): string | null {
    const t = tasks.get(runId)?.get(id);
    if (!t) return null;
    if (!t.result) { t.result = pointer; persist(runId); }
    return t.result;
}

/**
 * `ml.tasks.tail`: a task's output so far, or an ended one's text. It writes nothing: no result is claimed or marked read.
 * @param cell the calling cell
 * @param id the task
 * @param lines how many lines of a running task
 * @returns `text` null exactly where the `task` tool says the output is absent (its executor has none to read); "" when
 *   it can be read and nothing was printed
 */
export async function tailTask(cell: CodeCell, id: unknown, lines?: number): Promise<{ id: string; status: TaskStatus; text: string | null; queuedBehind?: string }> {
    const t = await taskOfCell(cell, id);
    if (t.status !== "running") return { id: t.id, status: t.status, text: t.text ?? "" };
    const x = await t.exec.tail(Math.max(1, Math.min(TASK_TAIL_MAX_LINES, Math.floor(Number(lines) || 20))), "code");
    const text = typeof x === "string" ? x : x?.text ?? null;
    return { id: t.id, status: "running", text: text === null ? null : (await forModel(text)).text, ...(t.queuedBehind !== undefined ? { queuedBehind: t.queuedBehind } : {}) };
}

/** How long a confirmed cancel waits for its task's end to be on the row. */
const CANCEL_RECORD_MS = 2_000;

/**
 * `ml.tasks.cancel`: end a task from code. The answer holds nothing of what the task printed or what its executor said.
 * @param cell the calling cell
 * @param id the task
 * @returns `cancelled` true only when this cancel ended the task and its executor confirmed it
 */
export async function cancelTask(cell: CodeCell, id: unknown): Promise<{ id: string; status: TaskStatus; cancelled: boolean }> {
    const t = await taskOfCell(cell, id);
    if (t.id === cell.task) throw new TaskCallError("BadRequest", CANCELS_ITSELF);
    if (t.status !== "running") return { id: t.id, status: t.status, cancelled: false };
    // As the tool's cancel: decided now, so no call of its is served from here on, and its waiting card closes.
    t.cancelAsked = true;
    taskEnded(cell.runId, t.id, "cancelled");
    const ended = waitFor(t, null, cell.signal, undefined);
    const c = await t.exec.cancel().catch(() => ({ confirmed: false }));
    // The executor's own end records the status, a moment after its cancel answers.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (c.confirmed) await Promise.race([ended, new Promise((r) => { timer = setTimeout(r, CANCEL_RECORD_MS); })]);
    clearTimeout(timer);
    const status = t.status as TaskStatus;
    return { id: t.id, status, cancelled: c.confirmed && status === "cancelled" };
}

/** The columns of `ml.current.tasks`, in order. */
const COLUMNS = ["id", "kind", "tool", "status", "started", "elapsed_ms", "lease_ms", "expect_ms", "tail", "result"];

/**
 * This run's tasks as rows, at one instant.
 * @param runId the run
 * @param now the snapshot's instant
 * @param tails each running task's tail, already read (`withTasks`, one ask per task); absent, a running row's tail is
 *  null: the state inspector reads synchronously and never asks the host
 */
function rowsOf(runId: string, now: number, tails?: ReadonlyMap<string, string | null>): (string | number | null)[][] {
    return [...(tasks.get(runId)?.values() ?? [])].map((t) => [
        t.id, "call", t.tool, ...(t.status === "running" && t.queuedBehind !== undefined ? ["queued", null, null] : [t.status, t.startedMs, now - t.startedMs]), t.leaseMs, t.expectMs,
        t.status === "running" ? tails?.get(t.id) ?? null : null, t.result,
    ]);
}

/**
 * The snapshot with `tasks` added, on a copy: one row per detached call of THIS run, read at the snapshot's instant.
 * Absent when the run has none. A running task's tail is the small one (the tail nobody asked for: `tail(20)`, one ask of
 * the executor per running task per snapshot), scrubbed like any text the model reads.
 * @param current the snapshot as the host made it
 * @param runId the run
 */
export async function withTasks(current: CurrentSnapshot, runId: string): Promise<CurrentSnapshot> {
    await hydrateTasks(runId);
    if (!tasks.get(runId)?.size) return current;
    const now = Date.now();
    const tails = new Map<string, string | null>();
    // A tail that needs the host is asked for here; a failed ask leaves the cell null.
    await Promise.all([...(tasks.get(runId)?.values() ?? [])].filter((t) => t.status === "running").map(async (t) => {
        const x = await Promise.resolve().then(() => t.exec.tail(20)).catch(() => null);
        const text = typeof x === "string" ? x : x?.text ?? null;
        tails.set(t.id, text === null ? null : (await forModel(text)).text);
    }));
    return { ...current, tasks: tableOf(COLUMNS, rowsOf(runId, now, tails)) as TableLike };
}
