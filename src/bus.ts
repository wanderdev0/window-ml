// The debug event stream + shared runtime state for window.ml. Lives in the page
// main world (bundled into injected.js); owns the sidebar handshake, the replay
// ring, the in-agent-run depth counter (so a tool's internal ml.chat doesn't spawn
// orphan sessions), and the same-tab session registry.

import { spendOf } from "./contract/contract-chat";
import type { MlHistory } from "./contract/contract-chat";
import type { AgentResult, MlAgentHandle } from "./contract/contract-agent";
import type { MlDebugEvent } from "./contract/contract-debug";
import { toIsolated, onIsolated } from "./page-channel";

// ---- Debug sidebar event stream (see sidebar app) ----
// The opt-in sidebar lives in the isolated content-script world; it can't read
// this main-world `ml` state directly, so we push a one-way event stream to it via
// the page channel (page-channel.ts). Emission is gated on a handshake: the shell posts `"present"`
// the moment it mounts (only when config.sidebar is on), then `"ready"` once the
// iframe app is listening. `sidebarPresent` gates ALL buffering, so a disabled
// sidebar stays truly zero-cost. Ring buffer: the app handshakes only after it
// finishes loading, so ml calls in that window were emitted into the void — we
// buffer from "present" and REPLAY on "ready" (each event lands exactly once).
// Before the FIRST "present" the bus holds at most PRE_PRESENT_MAX events or PRE_PRESENT_BYTES bytes for
// PRE_PRESENT_MS after load, then nothing: the shell says "present" only once the worker opened the gate, after a late
// injected.js already exists, and a page call in that gap (its `chat` start) would otherwise be lost.
let debugEnabled = false;    // live emission (after the iframe app handshakes)
let sidebarPresent = false;  // a sidebar shell exists at all
let replayed = false;        // the ring was replayed this present-session (guards a double handshake)
const DEBUG_RING_MAX = 200;
const debugRing: MlDebugEvent[] = [];

// The hold serialises an event ONCE, measures that text and keeps a copy parsed back from it: what it delivers is what it
// measured, whatever a getter, a toJSON or a later write on the page's object does. The builtins are the ones this module
// loaded with, so a page that replaces them later changes nothing (page-channel.ts keeps its own the same way); on a page
// that ran before injected.js, as there, they are whatever that page left.
const stringify = JSON.stringify;   // state: fixed
const parse = JSON.parse;   // state: fixed
const applyFn = Reflect.apply;   // state: fixed
const clockFn = Date.now;   // state: fixed

/**
 * A text's size in UTF-8 bytes, the unit the hold's byte bound is stated in, counted up to a limit. Compares characters,
 * calling no method a page could replace; a surrogate counts 3 (a pair 6, never an undercount of its 4).
 * @param s the text
 * @param limit stop counting once past this
 * @returns the byte count, or a number past `limit` once it is passed
 */
function utf8Length(s: string, limit: number): number {
    let n = 0;
    for (let i = 0; i < s.length && n <= limit; i++) { const c = s[i]; n += c < "\u0080" ? 1 : c < "\u0800" ? 2 : 3; }
    return n;
}

/** The pre-present hold's bounds: count, summed JSON size in UTF-8 bytes, and how long after load it holds anything at all. */
export const PRE_PRESENT_MAX = 32, PRE_PRESENT_BYTES = 256 * 1024, PRE_PRESENT_MS = 5000;

/** A pre-present hold: what a page emitted before the shell first said `present`, bounded and dropped at expiry. */
export interface PrePresentHold {
    /** Keep an event if the hold is still open and the event fits; the oldest are kept (they are the starts). */
    hold(event: MlDebugEvent): void;
    /** Hand over what is held, in order, and close the hold for good. */
    take(): MlDebugEvent[];
    /** Drop what is held and close the hold for good. */
    drop(): void;
    /** How many events are held now. */
    size(): number;
}

/**
 * Make the hold that keeps a page's first events until the sidebar shell says `present`.
 * @param now the clock, in ms
 * @param later schedules the one expiry
 * @param bounds count, bytes and lifetime; the defaults are the rule
 * @returns the hold, open from this moment until it expires, is taken or is dropped
 */
export function makePrePresentHold(now: () => number = () => applyFn(clockFn, Date, []) as number, later: (f: () => void, ms: number) => unknown = (f, ms) => { const t = setTimeout(f, ms) as unknown as { unref?: () => void }; t?.unref?.(); return t; },
    bounds = { max: PRE_PRESENT_MAX, bytes: PRE_PRESENT_BYTES, ms: PRE_PRESENT_MS }): PrePresentHold {
    const until = now() + bounds.ms;
    let held: MlDebugEvent[] = [], bytes = 0, open = true, full = false;
    const close = (): void => { open = false; held = []; bytes = 0; };
    later(close, bounds.ms);
    return {
        hold(event) {
            if (!open) return;
            if (now() >= until) { close(); return; }
            if (full) return;
            if (held.length >= bounds.max) { full = true; return; }
            let text: unknown;
            try { text = applyFn(stringify, JSON, [event]); } catch { return; }
            if (typeof text !== "string") return;
            const size = utf8Length(text, bounds.bytes - bytes);
            if (bytes + size > bounds.bytes) { full = true; return; }
            let copy: MlDebugEvent;
            try { copy = applyFn(parse, JSON, [text]) as MlDebugEvent; } catch { return; }
            held[held.length] = copy; bytes += size;
        },
        take() { const out = open && now() < until ? held : []; close(); return out; },
        drop: close,
        size: () => held.length,
    };
}
const preHold = makePrePresentHold();   // state: plumbing
// Guarded so the module can be imported under Node (tests import it transitively via run-delegation) —
// no window there. In the page main world (its real home) window always exists.
if (typeof window !== "undefined") onIsolated((event) => {
    const d = event.data && event.data.__mlSidebar;
    if (d === "present") { sidebarPresent = true; takeHeld(); }
    else if (d === "ready") {
        sidebarPresent = debugEnabled = true;
        takeHeld();
        // Replay the buffered ring ONCE per session — a re-handshake (below) must not re-emit
        // events that already went out (the sidebar/panel append, they don't dedup).
        if (!replayed) { replayed = true; for (const ev of debugRing) { try { toIsolated({ __mlDebug: ev }); } catch { /* non-cloneable — ignore */ } } }
    } else if (d === "gone") {
        replayed = false;
        // The sidebar was switched OFF (shell unmounted). Stop emitting AND drop the
        // ring — otherwise we'd keep building events and retaining up to 200 prompts
        // and replies in memory for a UI that no longer exists, until a page reload.
        // Turning the sidebar off must return us to the same zero-cost state as
        // never having turned it on.
        sidebarPresent = debugEnabled = false;
        debugRing.length = 0;
        preHold.drop();
    }
});

/** Move the pre-present hold into the ring, oldest first and ahead of anything emitted since; a no-op once taken. */
function takeHeld(): void {
    const held = preHold.take();
    if (!held.length) return;
    debugRing.unshift(...held);
    if (debugRing.length > DEBUG_RING_MAX) debugRing.length = DEBUG_RING_MAX;
}

// Announce that injected.js is loaded and listening. A page-load RACE otherwise loses the
// handshake: the shell reads config and posts `present`/`ready` — and in devtools mode it
// posts `ready` immediately (no iframe app to wait for) — but injected.js is added as an
// async <script>, so if the shell got there first its handshake landed before this listener
// existed and we'd never go live (until a settings toggle re-posted it). The shell re-sends
// the handshake on `hello`, so it no longer matters who loaded first.
try { if (typeof window !== "undefined") toIsolated({ __mlSidebar: "hello" }); } catch { /* pre-DOM / cross-origin — ignore */ }

// >0 while inside an ml.agent run, so chat calls the agent starts internally (e.g.
// the auto-wired `look` vision tool) don't spawn their own orphan sessions — their
// result already shows as the agent's tool step.
let inAgentRun = 0;
export const enterAgentRun = (): void => { inAgentRun++; };
export const exitAgentRun = (): void => { inAgentRun = Math.max(0, inAgentRun - 1); };
let pageHosted = 0;      // state: plumbing — turns whose loop runs in this page, now
const delegatedOut = new Set<() => boolean>();   // state: plumbing — calls the worker delegated to this page and that have not answered; each says whether its run's turn is still live
/** A turn whose loop runs in this page begins: its sub-calls are counted in its own steps, so no delegated call reports them. */
export const enterHostedTurn = (): void => { enterAgentRun(); pageHosted++; };
/** That turn has ended. */
export const exitHostedTurn = (): void => { pageHosted = Math.max(0, pageHosted - 1); exitAgentRun(); };
/** A delegated call begins: what the page counts until it answers is that call's to report. `live` says whether its run
 *  is still registered here, which is all that a document the run moved to knows of the turn. Returns the call's end. */
export const enterDelegatedCall = (live: () => boolean): (() => void) => {
    const call = (): boolean => live();
    delegatedOut.add(call);
    return () => { delegatedOut.delete(call); };
};
/** Whether a delegated call of a live turn is out. */
const delegatedLive = (): boolean => [...delegatedOut].some((live) => live());
/** The chats that started while a turn was live in this page and have no result yet, by {@link chatKey}: sub-calls,
 *  whenever their result comes. The value says whether a delegated call reports the spend. */
const subChats = new Map<string, boolean>();   // state: plumbing — each entry goes with its chat's result
/** What names one chat request on all its events. An embed's id is its page's, and its turn tells one from another. */
const chatKey = (event: MlDebugEvent): string => `${event.id}#${(event as { session?: { turn?: number } }).session?.turn ?? ""}`;

// The DELEGATED-sub-call token meter. The auto-wired `look`/`locate`/`verify` tools make their OWN
// ml.chat() vision calls; those emit chat-result events we SUPPRESS below (they're not real sessions).
// But their tokens are real spend the main loop never sees (a separate context, gone after the call) —
// so we tally them HERE, at the exact point we throw the event away, and the agent's meta tool + the UI
// report the otherwise-invisible cost. Per SESSION: reset once on its first turn (ml-agent-run.ts), never per turn.
let subUsage = { prompt: 0, completion: 0, calls: 0 };
// Per-vision-model breakdown of that spend (chat_metadata's "which model cost what"). The suppressed
// chat-result events carry the resolved model, so keying by it is free at the point we already tally.
const subByModel = new Map<string, { prompt: number; completion: number; calls: number }>();
// Each sub-call as its OWN call, with when it happened and how long it took. The by-model tally answers "what
// did the reader cost"; this answers "when, and inside which step" — which is what lets a sub-call be drawn
// nested under the step that spawned it instead of summed into a number with no place on a timeline.
let subCalls: import("./contract").SubcallRecord[] = [];
/** What the meter has counted for delegated calls since {@link takeSubcallUsage} last read it, per model. A chat
 *  that a turn hosted in this page started adds to it only if a delegated call was out then, when the two cannot be told apart. */
const unreported = new Map<string, { prompt: number; completion: number; calls: number }>();   // state: plumbing — cleared as each report takes it
/** Start the page's sub-call meter at nothing: a new session's first turn (ml-agent-run.ts). A delegated call still out keeps what it has yet to report. */
export const resetSubcallUsage = (): void => { subUsage = { prompt: 0, completion: 0, calls: 0 }; subByModel.clear(); subCalls = []; if (!delegatedOut.size) unreported.clear(); };
/**
 * What the meter has counted since the last time this was read: a delegated call's report to the worker. The page cannot
 * tell which call a sub-call belongs to, so each is reported once, by the call that answers next.
 * @returns the counts, or undefined when there were none
 */
export function takeSubcallUsage(): import("./contract").SubcallUsage | undefined {
    if (!unreported.size) return undefined;
    const byModel = [...unreported.entries()].map(([model, u]) => ({ model, ...u }));
    unreported.clear();
    const sum = (k: "prompt" | "completion" | "calls"): number => byModel.reduce((n, m) => n + m[k], 0);
    return { prompt: sum("prompt"), completion: sum("completion"), calls: sum("calls"), byModel };
}
export const subcallUsage = (): import("./contract").SubcallUsage => ({
    ...subUsage,
    ...(subByModel.size ? { byModel: [...subByModel.entries()].map(([model, u]) => ({ model, ...u })) } : {}),
    ...(subCalls.length ? { calls_: subCalls } : {}),
});

/** Emit a debug event to the sidebar over the page channel. No-op when there's no
 *  sidebar; buffered (not live) until the app handshakes; catches non-cloneable. */
export const emitDebug = (event: MlDebugEvent): void => {
    const key = event.kind.startsWith("chat") ? chatKey(event) : null;
    if (key !== null && event.kind === "chat") {
        const called = delegatedLive();
        if (inAgentRun || called) subChats.set(key, called || !pageHosted);
    }
    const reported = key === null ? undefined : subChats.get(key);
    if (key !== null && reported !== undefined) {
        if (event.kind === "chat-result" || event.kind === "chat-error") subChats.delete(key);
        // An internal sub-call (delegated look/locate/verify) during an agent run. We DON'T surface it as
        // its own session — but meter its token spend first (the loop never sees these, so this is the only
        // place they can be counted). `chat-result` carries the resolved usage; a `chat`/`chat-error` doesn't.
        const u = (event as { usage?: { promptTokens?: number; completionTokens?: number } | null }).usage;
        if (event.kind === "chat-result" && u) {
            const p = u.promptTokens || 0, c = u.completionTokens || 0;
            subUsage.prompt += p; subUsage.completion += c; subUsage.calls += 1;
            const model = (event as { model?: string | null }).model || "(unknown)";
            const m = subByModel.get(model) || { prompt: 0, completion: 0, calls: 0 };
            m.prompt += p; m.completion += c; m.calls += 1; subByModel.set(model, m);
            if (reported) {
                const n = unreported.get(model) || { prompt: 0, completion: 0, calls: 0 };
                n.prompt += p; n.completion += c; n.calls += 1; unreported.set(model, n);
            }
            // Keep the individual call too: a span needs a start and a duration, and a sum has neither. `ts`
            // is when the call FINISHED (the result event), so the span runs back over its own generation.
            const ev = event as { ts?: number; usage?: import("./contract").TokenUsage | null };
            subCalls.push({ model, ts: ev.ts || Date.now(), ms: ev.usage?.genMs ?? ev.usage?.evalMs ?? 0,
                            prompt: p, completion: c, ...spendOf(ev.usage) });
        }
        return;   // never buffer/emit orphan internal chats
    }
    if (!sidebarPresent) { preHold.hold(event); return; }   // no sidebar yet → only the bounded pre-present hold
    debugRing.push(event);
    if (debugRing.length > DEBUG_RING_MAX) debugRing.shift();
    if (!debugEnabled) return;
    try { toIsolated({ __mlDebug: event }); } catch (e) { /* non-cloneable — ignore */ }
};

/** Short unique id from timestamp + random bits — labels individual chat requests. */
export const debugId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

// Live registry of this tab's chat sessions (by hash) so ml.resumeChat can continue
// one without a reload. Cross-reload/tab resume goes through storage ({ save:true }
// only). In-memory → cleared on reload.
export const sessionRegistry = new Map<string, MlHistory>();

/** A resumable ml.agent run held in this tab. `resume(task)` appends a follow-up user
 *  turn and re-enters the run's loop under the SAME hash — so the sidebar/HUD append to
 *  the existing session. In-memory (this tab, this page-life) like sessionRegistry; the
 *  page-loop path registers a live one here. (Background-hosted runs resume via a later
 *  RESUME_RUN round-trip — the messages live in the service worker, not here.) */
export interface AgentRunHandle {
    hash: string;
    resume(task: string, maxSteps?: number): Promise<AgentResult>;
}
export const agentRegistry = new Map<string, AgentRunHandle>();

/** Live ml.createAgent handles by session hash, so a sidebar/HUD composer can drive a session it only
 *  knows by hash — say() to steer/append, run() a follow-up turn, cancel(). Registered by the handle when
 *  its run mints the hash; this tab, this page-life. Only handle-backed sessions (createAgent) appear —
 *  a one-shot ml.agent() run has no handle to steer. */
export const handleRegistry = new Map<string, MlAgentHandle>();
