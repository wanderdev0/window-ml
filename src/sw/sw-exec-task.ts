// sw-exec-task.ts — a worker-built run's isolated-world exec under its lease (docs/spec/ASYNC_CALLS.md, mode 1): attached
// until the lease, detached past it into a page-bound task that ends with its turn, and cancelled through the debugger.

// Only the isolated routes detach: the userScripts world and the CDP isolated world (sw-isolated-exec.ts). An exec in the
// page's world never does (the content relay's 120 s and `cdpEval`'s cap end it). A detached exec holds the debugger, runs
// in the page, and would start turns from a page script if it outlived its answer, so it ends with its turn (rule 4, not
// 4b): `settle` cancels it through `endTurnTasks` before the debugger is released, and a page change through
// `cancelPageTasks`.
//
// The cancel, from the measurements (scratch FINDINGS M1-M7, recorded in the spec): the Debugger domain is ARMED when the
// lease ends, or at a Stop of an attached call (enabled, breakpoints inactive), since an enable sent while the thread is
// busy answers only once it frees. A cancel pauses the thread, then holds breakpoints on the call's own scripts for the
// step window. At each pause the OUTERMOST frame is read: a script of the call's own (`ownScript`: its tag's URL, in the
// world the browser reports) → `Runtime.terminateExecution`, resume; anyone else's → resume, never terminate. Unarmed,
// nothing is ever sent: a terminate that is not answered lands on the next script on the thread, whoever's it is. Every
// verdict also refuses the script's further `ml.*` calls.

import { moveStepAsks } from "./sw-asks";
import { onAskOf, onAskSentence } from "./sw-on-ask";
import { KeptOutput, type KeptText } from "../agent/kept-output";
import { detachTask, firstLine, TASK_AWAIT_MAX_MS, type TaskExecutor, type TaskOutcome } from "./sw-tasks";
import { CDP_EXEC_CAP_MS, ensureDebuggerAttached, holdDebugger, touchDebugger } from "./sw-cdp";
import { recordRunLog } from "./sw-run-log";
import { runInboxes } from "./sw-runs";
import { runCovered } from "./run-covered";
import { privacyRefusal } from "./sw-privacy";
import { TURN_STOPPED, turnSignal, type StopCheck } from "./sw-call-dispatch";
import { PERSON_TAIL_CHARS } from "./task-person-read";
import { cutSnapshot, forModel } from "./sw-scrub";
import { shiftCuts, type RedactionCut } from "../secret-registry";
import { OUTPUT_CAP } from "../contract/contract-pointers";
import { tailLines } from "../agent/output-clip";
import type { RawCut } from "../dom/dom";

// The figures, pure, so the prompt's lifetimes list reads them too (agent/exec-lease.ts); exported here as e3's rows name them.
import { EXEC_ARM_MS, EXEC_DETACHED_MAX_MS, EXEC_LEASE_MAX_MS, EXEC_LEASE_MS, EXEC_PAUSE_WAIT_MS, EXEC_STEP_WINDOW_MS, EXEC_TAIL_BYTES, EXEC_TERMINATE_MS } from "../agent/exec-lease";
export { EXEC_ARM_MS, EXEC_DETACHED_MAX_MS, EXEC_LEASE_MAX_MS, EXEC_LEASE_MS, EXEC_PAUSE_WAIT_MS, EXEC_STEP_WINDOW_MS, EXEC_TAIL_BYTES, EXEC_TERMINATE_MS };

/** The longest the turn's end waits for its exec tasks' cancels before the debugger is released anyway. */
export const EXEC_CANCEL_BOUND_MS = EXEC_PAUSE_WAIT_MS + EXEC_STEP_WINDOW_MS + 4 * EXEC_TERMINATE_MS + 500;   // state: fixed

const secs = (ms: number): string => `${Math.round(ms / 1000)} s`;

/** A cap as the model reads it: whole minutes when it is, else seconds. */
const capText = (ms: number): string => (ms % 60_000 === 0 ? `${ms / 60_000} min` : secs(ms));

/** What a cancel found: the script stopped; idle at an await (or the pause landed in the page's own code); a stop sent and
 *  not confirmed; or nothing could be sent (the domain was not armed), so it is only no longer awaited. */
export type ExecVerdict = "terminated" | "idle" | "not-confirmed" | "orphaned";

/**
 * What a cancel did, in words the model reads: a fact, never a promise.
 * @param v the verdict
 */
export function execCancelText(v: ExecVerdict): string {
    if (v === "terminated") return "It was stopped; the page's state is as the script left it. A timer or listener it set may still run in the page.";
    if (v === "idle") return "It was not running code just then: its ml.* calls now fail; its own code (timers, listeners) may still run in the page.";
    if (v === "not-confirmed") return "A stop was sent and not confirmed: its ml.* calls now fail; it may still be running.";
    return "It is no longer awaited and its ml.* calls now fail; it may still be running.";
}

/** The note on a page's-world exec that was given `expect_ms`. */
export const EXEC_EXPECT_IGNORED_NOTE = "(expect_ms was ignored: this exec ran in the page's world, where a call does not detach.)";

/** What a worker-driven run's exec description gains: when it detaches, and that the page's world never does. */
export const EXEC_DETACH_DESC = `An exec in an isolated world that runs past expect_ms (or ${secs(EXEC_LEASE_MS)} without it) detaches into a task that ends when you answer; one in the page's world never detaches: the call ends within ${secs(CDP_EXEC_CAP_MS)}.`;

/** `expect_ms` on a worker-driven run's exec. */
export const EXEC_EXPECT_PARAM = `Your estimate of this script's run time in ms. Past it, or ${secs(EXEC_LEASE_MS)} without it, an isolated-world exec detaches into a task. At most ${secs(EXEC_LEASE_MAX_MS)}: a longer one counts as that. Ignored in the page's world.`;

/**
 * The text the tool call answers when its exec detaches: which of rule 2's cases it was, the task's id and how its result
 * arrives, and that it ends with the turn, on a page change, or at its cap.
 * @param id the task
 * @param leaseMs how long it ran attached
 * @param expectMs the model's own estimate, or null
 * @param tail its console so far, already cut and scrubbed ("" for none)
 * @param capMs its cap
 * @param asks the sentence on what its calls that need approval do ({@link onAskSentence}); "" leaves it out
 */
export function execDetachedText(id: string, leaseMs: number, expectMs: number | null, tail: string, capMs: number = EXEC_DETACHED_MAX_MS, asks = ""): string {
    const why = expectMs === null
        ? `No expect_ms was given, so the ${secs(leaseMs)} default applied and it is still running: estimate (expect_ms), investigate, or`
        : expectMs > EXEC_LEASE_MAX_MS
            ? `You expected ~${secs(expectMs)}, and an exec runs attached for at most ${secs(EXEC_LEASE_MAX_MS)}, so it is running as expected: wait for it, or`
            : `You expected ~${secs(expectMs)} and it is still running: investigate the stall, or`;
    return `Detached: exec detached as task ${id} after ${secs(leaseMs)}. It ends when you answer, so await it before you answer if you need its result; an await waits at most ${secs(TASK_AWAIT_MAX_MS)}. `
        + `If still running then, it is cancelled, as it is if the page navigates or the tab closes, and at ${capText(capMs)} at the latest. ${why} use the task tool (await, tail, cancel). ${asks ? `${asks} ` : ""}Its result arrives as a [task ${id} …] message.`
        + (tail ? `\nOutput so far:\n${tail}` : "");
}

/**
 * A task's text when its cap cancelled it.
 * @param id the task
 * @param v the cancel's verdict
 * @param capMs the cap
 */
export const execCapText = (id: string, v: ExecVerdict, capMs: number = EXEC_DETACHED_MAX_MS): string => `exec task ${id} was cancelled at the ${capText(capMs)} cap: ${execCancelText(v)}`;

/**
 * A worker-driven run's tools with exec's lease offered: `expect_ms`, and the description's sentence on detaching.
 * Applied beside `withExecWorld`, so a page-built run's model is told of neither.
 * @param tools the run's tools as the model is sent them
 */
export function withExecLease<T extends { name: string; description?: string; parameters?: unknown }>(tools: T[]): T[] {
    return tools.map((t) => {
        const params = t.parameters as { properties?: Record<string, unknown> } | undefined;
        if (t.name !== "exec" || !params?.properties || "expect_ms" in params.properties) return t;
        return { ...t, description: `${t.description ?? ""} ${EXEC_DETACH_DESC}`.trim(), parameters: { ...params, properties: { ...params.properties, expect_ms: { type: "number", description: EXEC_EXPECT_PARAM } } } };
    });
}

// --- the tail ---

/** The last characters of a detached exec's console, at most `cap`: what `task tail` reads. */
export class ExecTail {
    private readonly kept: KeptOutput;
    constructor(cap = EXEC_TAIL_BYTES) {
        this.kept = new KeptOutput((text, chunk) => {
            const all = text + chunk;
            if (all.length <= cap) return all;
            const cut = all.slice(-cap);
            return (cut.charCodeAt(0) & 0xFC00) === 0xDC00 ? cut.slice(1) : cut;
        });
    }
    /** Keep one chunk the stream showed, and when the script's own world printed it. */
    push(chunk: string, ts?: number): void { this.kept.push(chunk, ts); }
    /** All of it, with its line times and whether its front is gone: the person's read. */
    read(): KeptText { return this.kept.read(); }
    /**
     * The last `lines` lines, cut to `cap` characters from the end, with a header that says so.
     * @param lines how many lines at most
     * @param cap characters at most
     * @param cut where the scrub after this may cut (sw-scrub.ts `cutSnapshot`)
     */
    lines(lines: number, cap: number, cut?: RawCut): string {
        if (!this.kept.text) return "console: nothing printed yet";
        const t = tailLines(this.kept.text, lines, cap, cut);
        return `console (${t.total > t.kept ? `last ${t.kept} lines` : `${t.kept} lines`} so far):\n${t.body}`;
    }
    /** Whether anything was printed. */
    get empty(): boolean { return !this.kept.text; }
}

// --- the debugger side ---

type Send = (method: string, params?: { [key: string]: unknown }) => Promise<unknown>;
type Paused = { callFrames?: { url?: string; location?: { scriptId?: string } }[] };

/** A parsed script as the browser reports it (`Debugger.scriptParsed`): its context, whether that is an isolated world, and
 *  its URL. The script itself writes only the URL. */
interface ParsedScript { ctx?: number; isolated: boolean; url?: string }

/** One cancel under way on a tab: from its pause to the end of its step window. */
interface StepWindow {
    task: ExecFrames;
    /** How many times a frame of the call's own was terminated. */
    hits: number;
    /** The last terminate's answer, bounded. */
    last: Promise<unknown>;
    /** Told of every pause on the tab. */
    landed: () => void;
}

/** One tab's Debugger domain, armed for its detached execs while any runs, and for a stopped attached one. */
interface TabArm {
    users: number;
    state: "arming" | "armed" | "off";
    armed: Promise<boolean>;
    /** Each parsed script, by script id: how a paused frame is attributed. */
    scripts: Map<string, ParsedScript>;
    /** The cancels under way: a pause in a script of one of them ends it, every other pause is resumed at once. */
    windows: Set<StepWindow>;
    /** A `Debugger.pause` was sent and nothing has paused since. */
    pausePending: boolean;
    /** The domain being enabled again after a window took its pause back ({@link endWindow}): the next cancel waits for it. */
    again?: Promise<void>;
    send: Send;
    drop: () => void;
}

const tabArms = new Map<number, TabArm>();   // state: plumbing — tab id → its armed Debugger domain, while a detached exec of it runs

/** Forget every armed tab: what a worker eviction does (the eviction test hook). */
export function dropExecTaskMemory(): void { for (const a of tabArms.values()) a.drop(); tabArms.clear(); }

/** An armed task's handle on its tab's domain. */
export interface ExecArm { armed: Promise<boolean>; disarm: () => void }

/**
 * Arm the tab's Debugger domain for a detached exec: attach (held, so the idle timer cannot detach it while the task runs),
 * enable the domain and set breakpoints inactive, so the page's own `debugger;` statements never pause (measured F4). Shared
 * by the tab's tasks; the last `disarm` disables it. An enable sent while the thread is busy is left pending (measured M7):
 * it arms the task when the thread frees, and the run's end detaches either way.
 * @param tabId the run's tab
 * @param counts whether the attach counts as a use of the debugger (`ensureDebuggerAttached`): not for a stopped call's
 */
export function armExecTask(tabId: number, counts = true): ExecArm {
    let a = tabArms.get(tabId);
    // One already off is as good as none: it arms nothing more, and its own `disarm` still lets go of it.
    if (!a || a.state === "off") {
        const target: chrome.debugger.Debuggee = { tabId };
        const send: Send = (method, params) => chrome.debugger.sendCommand(target, method, params) as Promise<unknown>;
        const scripts = new Map<string, ParsedScript>();
        const release = holdDebugger(tabId);
        const onEvent = (src: chrome.debugger.Debuggee, method: string, params?: object) => {
            if (src.tabId !== tabId) return;
            if (method === "Debugger.scriptParsed") {
                const p = params as { scriptId?: string; executionContextId?: number; url?: string; executionContextAuxData?: { isDefault?: boolean; type?: string } } | undefined;
                const aux = p?.executionContextAuxData;
                if (p?.scriptId) scripts.set(p.scriptId, { ctx: p.executionContextId, url: p.url, isolated: aux?.isDefault === false && aux.type === "isolated" });
                return;
            }
            if (method === "Debugger.paused") onPause(arm, params as Paused);
        };
        const onDetach = (src: chrome.debugger.Debuggee) => { if (src.tabId === tabId) arm.state = "off"; };
        const arm: TabArm = {
            users: 0, state: "arming", armed: Promise.resolve(false), scripts, windows: new Set(), pausePending: false, send,
            drop: () => { chrome.debugger.onEvent.removeListener(onEvent); chrome.debugger.onDetach.removeListener(onDetach); release(); },
        };
        chrome.debugger.onEvent.addListener(onEvent);
        chrome.debugger.onDetach.addListener(onDetach);
        const stopped: StopCheck = () => arm.users === 0;   // every task it was for has ended: read right before the attach
        arm.armed = (async () => {
            const at = await ensureDebuggerAttached(tabId, { stopped, counts }).catch((e) => ({ error: String(e) }));
            if ("error" in at) { arm.state = "off"; return false; }
            try {
                await send("Debugger.enable");
                await send("Debugger.setBreakpointsActive", { active: false });
            } catch { arm.state = "off"; return false; }
            if (arm.state !== "arming") return false;
            // Disarmed while the enable was pending: nothing is left to arm for. A newer arm of the tab has the same domain on,
            // and its own last `disarm` disables it.
            if (tabArms.get(tabId) !== arm) { if (!tabArms.has(tabId)) void send("Debugger.disable").catch(() => {}); arm.state = "off"; return false; }
            arm.state = "armed";
            return true;
        })();
        tabArms.set(tabId, (a = arm));
    }
    const mine = a;
    mine.users++;
    let done = false;
    return {
        armed: mine.armed,
        disarm: () => {
            if (done) return;
            done = true;
            if (--mine.users > 0) return;
            if (tabArms.get(tabId) === mine) tabArms.delete(tabId);
            if (mine.state === "armed") void mine.send("Debugger.disable").catch(() => {});
            mine.drop();
            touchDebugger(tabId);
        },
    };
}

/** A place in a script, as the debugger counts: both from 0. */
export interface SourcePlace { lineNumber: number; columnNumber: number }

/** What identifies a task's own frames: its sourceURL tag, and its CDP world's context when it runs in one; and where the
 *  script's own code begins in its wrapper, whose helpers in front of it hold thousands of places to break at. */
export interface ExecFrames { tag: string; contextId?: number; body?: SourcePlace }

/** The most places V8 answers in one request: a full answer means there may be more. */
const PLACES_A_PAGE = 1000;   // state: fixed
/** The most breakpoints one window sets, a long script being read in pages. */
const WINDOW_POINTS_MAX = 10_000;   // state: fixed

/** The URL a call's wrapper script is given (`//# sourceURL=`), by its tag. */
export const execSourceUrl = (tag: string): string => `wml-exec-${tag}`;

const sleep = <T>(ms: number, v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), ms));

/**
 * Whether a parsed script is the call's own: it carries the call's tag, and the browser reports it in the call's world (the
 * CDP world's context; in the userScripts world, an isolated one). A URL alone is anyone's to write.
 * @param a the tab's armed domain
 * @param task the call
 * @param scriptId the script
 */
function ownScript(a: TabArm, task: ExecFrames, scriptId: string): boolean {
    const s = a.scripts.get(scriptId);
    return !!s && s.url === execSourceUrl(task.tag) && (task.contextId !== undefined ? s.ctx === task.contextId : s.isolated);
}

/** One pause on an armed tab: terminated when its OUTERMOST frame is a script of a call being cancelled, resumed either way. */
function onPause(a: TabArm, p: Paused): void {
    a.pausePending = false;
    const id = p.callFrames?.[p.callFrames.length - 1]?.location?.scriptId;
    const w = id === undefined ? undefined : [...a.windows].find((x) => ownScript(a, x.task, id));
    if (w) {
        // A paused thread answers the terminate only once it resumes (measured F3): sent, then resumed.
        w.hits++;
        w.last = Promise.race([a.send("Runtime.terminateExecution").catch(() => {}), sleep(EXEC_TERMINATE_MS, undefined)]);
    }
    void a.send("Debugger.resume").catch(() => {});
    for (const x of a.windows) x.landed();
}

/**
 * Cancel an exec through its tab's armed domain: a pause, then the step window, each pause judged by {@link onPause}; then a
 * fresh evaluate confirms a terminate. Unarmed, nothing is sent at all: the verdict is "orphaned".
 * @param tabId the run's tab
 * @param task the call's frames
 * @param over settled when the call ends: with nothing terminated by then, the window ends too
 * @returns the verdict and its text
 */
export async function cancelExecTask(tabId: number, task: ExecFrames, over: Promise<unknown> = new Promise(() => {})): Promise<{ verdict: ExecVerdict; text: string }> {
    const a = tabArms.get(tabId);
    const verdict = !a || a.state !== "armed" ? "orphaned" : await cancelArmed(a, task, over);
    return { verdict, text: execCancelText(verdict) };
}

/** {@link cancelExecTask} on an armed tab. Two at once share the tab's pauses, each ending only its own script. */
async function cancelArmed(a: TabArm, task: ExecFrames, over: Promise<unknown>): Promise<ExecVerdict> {
    // A pause sent now could be taken by the tab before an earlier window's disable, which would drop it.
    if (a.again) {
        await Promise.race([a.again, sleep(EXEC_TERMINATE_MS, undefined)]);
        // The script returned meanwhile, the last of this arm: a newer exec of the tab has its own, which this must not turn off.
        if (!a.users) return "idle";
        if (a.state !== "armed") return "orphaned";
    }
    let landed = (): void => {}, finish = (): void => {};
    const paused = new Promise<void>((r) => { landed = r; }), ended = new Promise<void>((r) => { finish = r; });
    const w: StepWindow = { task, hits: 0, last: Promise.resolve(), landed };
    const end = (): void => { if (!w.hits) finish(); };
    void over.then(end, end);
    const points: string[] = [];
    a.windows.add(w);
    try {
        a.pausePending = true;
        try { await a.send("Debugger.pause"); } catch { return "orphaned"; }
        await Promise.race([paused, ended, sleep(EXEC_PAUSE_WAIT_MS, undefined)]);
        // Waiting at an await, or at one of several: its next step pauses in its own frame. The window is kept whole after a
        // terminate, which ends one branch of a script and not the others.
        const own = [...a.scripts.keys()].filter((id) => ownScript(a, task, id));
        if (own.length) {
            void breakOn(a, own, task.body ?? { lineNumber: 0, columnNumber: 0 }, points, () => a.windows.has(w));
            await Promise.race([ended, sleep(EXEC_STEP_WINDOW_MS, undefined)]);
        }
        await w.last;
    } finally { a.windows.delete(w); endWindow(a, points); }
    if (!w.hits) return "idle";
    const ok = await Promise.race([
        a.send("Runtime.evaluate", { expression: "1", returnByValue: true }).then((r) => (r as { result?: { value?: unknown } })?.result?.value === 1, () => false),
        sleep(EXEC_TERMINATE_MS, false),
    ]);
    return ok ? "terminated" : "not-confirmed";
}

/**
 * Put a breakpoint at every possible place of the script's own code, then make breakpoints active.
 * @param a the tab's armed domain
 * @param scriptIds the call's own scripts
 * @param from where the script's own code begins in them
 * @param points filled with the breakpoints' ids, for {@link endWindow}
 * @param open whether the window still is: one set after its end is removed again
 */
async function breakOn(a: TabArm, scriptIds: string[], from: SourcePlace, points: string[], open: () => boolean): Promise<void> {
    let set = 0;
    for (const scriptId of scriptIds) {
        for (let start: SourcePlace | null = from; start && set < WINDOW_POINTS_MAX;) {
            const r = await a.send("Debugger.getPossibleBreakpoints", { start: { scriptId, ...start } }).catch(() => null) as { locations?: SourcePlace[] } | null;
            if (!open()) return;
            const page = r?.locations ?? [];
            set += page.length;
            for (const location of page) void a.send("Debugger.setBreakpoint", { location }).then((b) => {
                const id = (b as { breakpointId?: string } | undefined)?.breakpointId;
                if (id === undefined) return;
                if (open()) points.push(id); else void a.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => {});
            }, () => {});
            if (page.length) await a.send("Debugger.setBreakpointsActive", { active: true }).catch(() => {});
            if (!open()) return;
            const last = page[page.length - 1];
            start = page.length >= PLACES_A_PAGE ? { lineNumber: last.lineNumber, columnNumber: (last.columnNumber ?? 0) + 1 } : null;
        }
    }
}

/**
 * Leave nothing of a finished window on the tab: the domain disabled, or, while another exec of the tab is armed, this
 * window's breakpoints removed and breakpoints inactive again. Nothing here is waited for: a busy thread takes a disable and
 * an enable only once it frees. It takes a pause and the breakpoint commands at once, so one of those sent later can come
 * before a disable sent earlier (measured): the next cancel waits for `again`.
 * @param a the tab's armed domain, the window already out of `windows`
 * @param points the window's breakpoints
 */
function endWindow(a: TabArm, points: string[]): void {
    if (a.state !== "armed") return;
    const send = (method: string, params?: { [key: string]: unknown }): void => { void a.send(method, params).catch(() => {}); };
    if (a.users <= 1) { a.state = "off"; send("Debugger.disable"); return; }
    const last = !a.windows.size;   // another cancel's window needs them active, and takes a pending pause
    if (last) send("Debugger.setBreakpointsActive", { active: false });
    for (const breakpointId of points) send("Debugger.removeBreakpoint", { breakpointId });
    // A pause still pending would land on whatever runs next, the page's own script included: only a disable takes it back.
    if (!last || !a.pausePending) return;
    a.pausePending = false;
    send("Debugger.disable");
    const again: Promise<void> = a.send("Debugger.enable")
        // A cancel that stopped waiting has its window open by now: its own end makes breakpoints inactive.
        .then(() => a.windows.size ? undefined : a.send("Debugger.setBreakpointsActive", { active: false }))
        .then(() => {}, () => { a.state = "off"; })
        .finally(() => { if (a.again === again) a.again = undefined; });
    a.again = again;
}

/** The attached calls each run's Stop is ending now: what the turn's release of the debugger waits for. */
const stopsUnderWay = new Map<string, Set<Promise<void>>>();   // state: plumbing — run id → its attached calls' ends

/**
 * What settles when every attached call of a run that its Stop is ending has its verdict; undefined with none.
 * @param runId the run
 */
export function execStopsUnderWay(runId: string): Promise<unknown> | undefined {
    const all = stopsUnderWay.get(runId);
    return all?.size ? Promise.all(all) : undefined;
}

// --- the lease ---

/** What a leased exec's run is given: where its console goes, its served calls' guard, the inner-call clock, its tag. */
export interface ExecLeaseCtl {
    /** The live console, when the run streams tool output: kept for the tail, and passed on to the step while attached.
     *  Absent when it does not, so the call opens no channel it would not have opened (no messaging, no binding). */
    stream?: (text: string, ts?: number) => void;
    /** Wrap the call's server: once a cancel began, every served call (`ml.sh`, `ml.fs`, a pointer read) is refused. */
    guard: <A>(serve: (req: unknown) => Promise<A>) => (req: unknown) => Promise<A | { error: string }>;
    /** Run an inner call that has its own lease (`ml.sh`): its time is not charged to the exec's. */
    inner: <X>(f: () => Promise<X>) => Promise<X>;
    /** The call's sourceURL tag (`wml-exec-<tag>`). */
    tag: string;
    /** The CDP world's context, once created: its frames are the task's too. */
    onContext: (id: number) => void;
    /** Where the script's own code begins in the wrapper it is sent in, told as it is sent; null first, by a route that has
     *  sent nothing yet: a Stop then has no script to end. */
    onBody: (at: SourcePlace | null) => void;
    /** Given what records the names a stopped script had set (js-scope.ts): run once its cancel has its verdict. */
    atStop: (end: () => Promise<void>) => void;
    /** Whether the call was stopped, read right before its script is sent to the tab. */
    stopped: () => boolean;
    /** Aborted when the call ends, when a Stop reaches it attached, and when its task's end begins: what ends a served
     *  call that only waits (`ml.tasks.wait`), whose time is charged to the lease. */
    signal: AbortSignal;
}

/** What the tool call answers once its exec detached: the spec's shape and the sentence the model reads. */
export interface ExecDetached { detached: { id: string; elapsedMs: number; tail: string; text: string; redactions?: RedactionCut[] } }

/**
 * Whether a verdict confirms the task ended as far as the model is concerned: stopped, or idle with its calls refused. A
 * stop sent and not confirmed, or nothing sent, leaves it `orphaned`.
 * @param v the verdict
 */
export const confirmedVerdict = (v: ExecVerdict): boolean => v === "terminated" || v === "idle";

/** What `task tail` answers for an exec whose run does not stream tool output: its console never reaches the worker. */
export const EXEC_TAIL_ABSENT = "Its console reaches the worker only while tool output streams, which is off in this run, so it cannot be read before it ends; await the task for its output.";

/** The sentence a cancelled exec's served call reads. */
const REFUSED = "This exec's task was cancelled, so its ml.* calls now fail.";

/** A fresh random tag for one call. */
const freshTag = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

/** One leased exec. */
export interface LeasedExec<R> {
    runId: string;
    tabId: number;
    /** The script: its first non-blank line is what the person's task list says it runs ("exec" when it has none). */
    code?: string;
    /** The tool call's step seq, for the run log. */
    seq?: number;
    /** The model's own estimate (`expect_ms`), or null: it replaces the lease. */
    expectMs: number | null;
    /** The model's `on_ask`, as it gave it ({@link onAskOf} reads it): what the task's calls that need approval do. */
    onAsk?: unknown;
    /** The route, for the run log. */
    how: "userScripts" | "cdp";
    /** The debugger may be used on the tab: always for the CDP world, for the userScripts world only with CDP on and its
     *  permission held. Without it the task is never armed, and its cancel is "orphaned". */
    canDebug: boolean;
    /** The step's live-output sink, while attached. */
    onStream?: (text: string, ts?: number) => void;
    /** Start the exec with the lease's controls. */
    run: (ctl: ExecLeaseCtl) => Promise<R>;
    /** The finished call as the task's outcome, through exec's own formatter. */
    late: (r: R) => TaskOutcome;
    /** Told the task's id once it has detached: the exec's served calls from then on ask as that task's. */
    onDetach?: (task: string) => void;
}

/**
 * Run an isolated exec under its lease: its result while attached, or past the lease the detached answer, the result
 * arriving later as a task. Time inside a served call with its own lease (`ml.sh`) is not charged. A Stop while attached
 * stops awaiting it and ends its script; the turn's end cancels it once detached (`endTurnTasks`).
 * @param o the exec
 * @returns the result, or {@link ExecDetached}
 */
export function leaseExec<R>(o: LeasedExec<R>): Promise<R | ExecDetached> {
    const leaseMs = Math.min(o.expectMs ?? EXEC_LEASE_MS, EXEC_LEASE_MAX_MS);
    const tag = freshTag();
    const tail = new ExecTail();
    const t0 = Date.now();
    let innerMs = 0, innerOpen = 0, innerSince = 0;
    let detached = false, ended = false, cancelling = false;
    let contextId: number | undefined, body: SourcePlace | null | undefined;
    let endNames: (() => Promise<void>) | undefined;
    const over = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let callOver = (): void => {};
    const callEnd = new Promise<void>((r) => { callOver = r; });
    let settleTask: ((x: { ok: R } | { err: unknown } | { cancelled: string; confirmed: boolean }) => void) | undefined;
    return new Promise<R | ExecDetached>((resolve, reject) => {
        const charged = (): number => Date.now() - t0 - innerMs - (innerOpen ? Date.now() - innerSince : 0);
        const check = (): void => {
            timer = undefined;
            if (ended || detached || innerOpen) return;
            // The turn already ended (a Stop while it ran attached): nothing would end a task made now, so it is only
            // awaited, as before the lease, and its result goes to the step that no longer waits.
            if (signal?.aborted || !runInboxes.has(o.runId)) return;
            const left = leaseMs - charged();
            if (left <= 0) void detach(); else timer = setTimeout(check, left);
        };
        /** Whether the call was stopped: its task's cancel, or its turn's Stop, attached or detached (it is turn-bound). */
        const stopped = (): boolean => cancelling || !!signal?.aborted;
        const ctl: ExecLeaseCtl = {
            tag,
            ...(o.onStream ? { stream: (text: string, ts?: number) => { tail.push(text, ts); if (!detached) o.onStream?.(text, ts); } } : {}),
            // Every end of its task cancels the lease first (`cancelOnce`), and a Stop of its turn is read here too, so this refuses each call from then on, a policy's allow included.
            guard: (serve) => (req) => (stopped() ? Promise.resolve({ error: REFUSED }) : serve(req)),
            inner: async (f) => {
                if (innerOpen++ === 0) { innerSince = Date.now(); if (timer) { clearTimeout(timer); timer = undefined; } }
                try { return await f(); } finally { if (--innerOpen === 0) { innerMs += Date.now() - innerSince; check(); } }
            },
            onContext: (id) => { contextId = id; },
            onBody: (at) => { body = at; },
            atStop: (end) => { endNames = end; },
            stopped,
            signal: over.signal,
        };
        /** Whether privacy mode covers the run (its tab, or a page it is recorded at): judged here, since every run on the tab
         *  shares its armed domain. A covered run arms nothing and sends nothing. */
        const covered = async (): Promise<boolean> => {
            if (!(await runCovered(o.runId, o.tabId))) return false;
            privacyRefusal("cdp", { tabId: o.tabId, runId: o.runId });
            return true;
        };
        /** End the script and record its names: one way for a detached call's cancel and an attached one's Stop. */
        const endScript = async (): Promise<{ verdict: ExecVerdict; text: string }> => {
            const c = await covered() ? { verdict: "orphaned" as const, text: execCancelText("orphaned") } : await cancelExecTask(o.tabId, { tag, ...(contextId !== undefined ? { contextId } : {}), ...(body ? { body } : {}) }, callEnd);
            // On every verdict: a script idle at an await, or one no stop could be sent to, is over for the run too. Bounded,
            // since a thread still busy answers only once it frees; the names are recorded then all the same.
            if (endNames) await Promise.race([endNames().catch(() => {}), sleep(EXEC_TERMINATE_MS, undefined)]);
            return c;
        };
        /** A Stop's end of the attached call: the domain is armed now, and nothing waits for the verdict but the release. */
        const stopAttached = async (): Promise<void> => {
            const arm = await covered() ? null : armExecTask(o.tabId, false);
            try {
                if (arm) await Promise.race([arm.armed, callEnd, sleep(EXEC_ARM_MS, false)]);
                if (ended) return;   // it ended by itself first: nothing is left to stop
                const c = await endScript();
                recordRunLog(o.runId, { level: "warn", subsystem: "exec", kind: "cancelled", reason: c.verdict, ms: Date.now() - t0, detail: { ...(o.seq !== undefined ? { seq: o.seq } : {}), why: "stop" } });
                // A terminated script's own call may never answer.
                if (c.verdict === "terminated" && !ended) { ended = true; reject(new Error(TURN_STOPPED)); }
            } finally { arm?.disarm(); }
        };
        const detach = async (): Promise<void> => {
            detached = true;
            signal?.removeEventListener("abort", onAbort);
            let arm: ExecArm | undefined, taskOver = false;
            const arming = (async (): Promise<boolean> => {
                if (!o.canDebug || await covered() || taskOver) return false;
                arm = armExecTask(o.tabId);
                return arm.armed;
            })();
            let capTimer: ReturnType<typeof setTimeout> | undefined;
            let cancel: Promise<{ verdict: ExecVerdict; text: string }> | undefined;
            const settled = new Promise<TaskOutcome>((done) => {
                settleTask = (x) => {
                    // A cancel the debugger did not confirm leaves the task orphaned: it may still be running (rule 3).
                    if ("cancelled" in x) { done({ status: x.confirmed ? "cancelled" : "orphaned", text: x.cancelled, result: null }); return; }
                    if ("err" in x) { done({ status: cancelling ? "cancelled" : "failed", text: `exec failed: ${(x.err as Error)?.message || String(x.err)}`, result: null }); return; }
                    done(o.late(x.ok));
                };
            });
            void settled.finally(() => { clearTimeout(capTimer); taskOver = true; arm?.disarm(); });
            /** The cancel, once: every later ask gets the first one's answer. */
            const cancelOnce = (why: "asked" | "cap"): Promise<{ verdict: ExecVerdict; text: string }> => (cancel ??= (async () => {
                cancelling = true;
                over.abort();
                const c = await endScript();
                // A real result that came within the verify window wins (measured M5); an error then is the terminate's.
                if (!ended) settleTask?.({ cancelled: why === "cap" ? execCapText(id, c.verdict) : c.text, confirmed: confirmedVerdict(c.verdict) });
                recordRunLog(o.runId, { level: "warn", subsystem: "exec", kind: "cancelled", reason: c.verdict, ms: Date.now() - t0, detail: { id, why } });
                return c;
            })());
            const exec: TaskExecutor = {
                pageBound: true,   // it runs in the page's document
                turnBound: true,   // it holds the debugger: the turn's end cancels it (rule 4)
                cancel: async () => { const c = await cancelOnce("asked"); return { confirmed: confirmedVerdict(c.verdict), text: c.text }; },
                // Each clip cuts where it splits no secret (`cutSnapshot`; none read, at the cap): the caller masks the text after.
                tail: async (n) => (o.onStream ? tail.lines(n, OUTPUT_CAP.exec.default, (await cutSnapshot()) ?? undefined) : null),
                kept: () => { if (!o.onStream) return null; const k = tail.read(); return { rev: String(k.total), parts: [{ ...k, label: "console", cap: PERSON_TAIL_CHARS }] }; },
                tailAbsent: EXEC_TAIL_ABSENT,
                settled,
            };
            // Through the debugger the cancel ends the script; in the userScripts world it only stops the run waiting (rule 3).
            const id = detachTask(o.runId, { tool: "exec", startedMs: t0, leaseMs, expectMs: o.expectMs, onAsk: onAskOf(o.onAsk), ...(o.code !== undefined ? { what: firstLine(o.code) || "exec" } : {}), ...(o.seq !== undefined ? { step: o.seq } : {}), stopCost: o.how === "cdp" ? "kills-process" : "stops-waiting", exec });
            // What the cell is waiting on the person for goes on waiting as the task's, before the step's DONE.
            if (o.seq !== undefined) moveStepAsks(o.runId, o.seq, id);
            o.onDetach?.(id);
            capTimer = setTimeout(() => void cancelOnce("cap"), Math.max(0, EXEC_DETACHED_MAX_MS - (Date.now() - t0)));
            const armedNow = await Promise.race([arming, sleep(EXEC_ARM_MS, false)]);
            recordRunLog(o.runId, { subsystem: "exec", kind: "detached", reason: o.expectMs !== null ? "expected" : "default", ms: leaseMs, detail: { ...(o.seq !== undefined ? { seq: o.seq } : {}), id, leaseMs, ...(o.expectMs !== null ? { expectMs: o.expectMs } : {}), how: o.how, armed: armedNow } });
            const scrubbed = tail.empty ? null : await forModel(tail.lines(20, OUTPUT_CAP.exec.default, (await cutSnapshot()) ?? undefined));
            const shown = scrubbed?.text ?? "";
            const text = execDetachedText(id, leaseMs, o.expectMs, shown, EXEC_DETACHED_MAX_MS, onAskSentence(o.runId, onAskOf(o.onAsk)));
            const redactions = shiftCuts(scrubbed?.cuts, text.length - shown.length);
            resolve({ detached: { id, elapsedMs: Date.now() - t0, tail: shown, text, ...(redactions.length ? { redactions } : {}) } });
        };
        // A Stop while it runs attached: it never becomes a task (the turn is over, `check`), and its served calls are
        // refused from then on. Its script is ended where the debugger may be used; elsewhere nothing is sent to the page.
        const signal = turnSignal(o.runId, o.seq);
        if (signal?.aborted) { reject(new Error(TURN_STOPPED)); return; }
        timer = setTimeout(check, leaseMs);
        const onAbort = (): void => {
            if (detached) return;
            cancelling = true;
            over.abort();
            // Not sent yet: it never will be (`stopped` is read right before the send), so nothing is attached to end it.
            if (!o.canDebug || body === null) return;
            const all = stopsUnderWay.get(o.runId) ?? new Set();
            stopsUnderWay.set(o.runId, all);
            const one: Promise<void> = stopAttached().catch(() => {}).finally(() => { all.delete(one); if (!all.size && stopsUnderWay.get(o.runId) === all) stopsUnderWay.delete(o.runId); });
            all.add(one);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        let call: Promise<R>;
        try { call = o.run(ctl); } catch (e) { call = Promise.reject(e); }
        call.then((r) => ({ ok: r }), (err) => ({ err })).then((x) => {
            if (timer) clearTimeout(timer);
            callOver();
            over.abort();
            signal?.removeEventListener("abort", onAbort);
            if (!detached) { if (ended) return; ended = true; if ("ok" in x) resolve(x.ok); else reject(x.err); return; }
            // Detached: a cancel under way, or the one a Stop of the turn brings (`endTurnTasks`), keeps its verdict unless the
            // script really returned (a terminated script's call ends in an error, or in nothing at all).
            if (stopped() && ("err" in x || o.late(x.ok).status !== "done")) return;
            ended = true;
            settleTask?.(x);
        });
    });
}
