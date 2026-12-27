// delegate-send.ts — the one way the worker sends a message into a run's tab and waits for the page's answer: held while the tab navigates, watched while it waits.

import type { HousekeepingReport } from "../log/housekeeping";
import { type TabState, watchWhileWaiting, PageUnreachable, PING_TIMEOUT_MS, type PageUnreachableState } from "./page-reachable";
import { noteRunMechanic, navBarrier } from "./sw-runs";
import { READOPT_TIMEOUT_MS } from "./nav-barrier";
import { isNoTab } from "./no-tab";
import { refuseIfRunCovered } from "./run-covered";
import { refuseIfCovered } from "./sw-privacy";
import { noteCrash, sendTurn } from "./crash-latch";
import { refuseIfStopped, type StopCheck } from "./sw-call-dispatch";

// EVERY RUN_TOOL_IN_PAGE send goes through this: it waits out any in-flight navigation on the tab before
// delegating. On a tab with no navigation pending, whenReady resolves immediately (zero cost) — so a
// single-page run is unaffected.
//
// …and then WATCHES the tab while it waits, because the send has a third outcome besides answering and
// rejecting: a tab the browser put to sleep in the background still has a registered receiver, so the call
// simply sits. One measured run spent 13m57s inside a `pageInfo` here and was released by the person opening
// the tab. `page-reachable.ts` has the reasoning; what it costs a healthy call is one `chrome.tabs.get`, plus a ping
// on a browser that reports the tab unfrozen.
const tabState = async (tabId: number): Promise<TabState> => {
    let tab: chrome.tabs.Tab;
    try { tab = await chrome.tabs.get(tabId); }
    catch { return "gone"; }   // the id no longer resolves: closed, or replaced by a discard under a new id
    if (tab.discarded) return "asleep";
    // Measured (tests/e2e/page-health.spec.mjs, CDP Page.crash): a dead renderer leaves the tab `unloaded` and not
    // discarded. A navigating tab reads `loading`.
    if (tab.status === "unloaded") return "crashed";
    // Frozen, or a browser that does not say: no ping can tell busy from frozen, so the cap decides as before.
    if ((tab as { frozen?: boolean }).frozen !== false) return "awake";
    return await answersPing(tabId) ? "awake" : "unresponsive";
};

/** Whether the tab's content script answers a question it answers synchronously (PRESENCE_CHECK, content.ts), so
 *  whether the page's main thread is running at all. A refusal (no receiver: a document mid-swap) is not a missed
 *  ping; only silence is. */
const answersPing = (tabId: number): Promise<boolean> => new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), PING_TIMEOUT_MS) as unknown as { unref?: () => void };
    t.unref?.();
    chrome.tabs.sendMessage(tabId, { type: "PRESENCE_CHECK" }, { frameId: 0 }).then(() => resolve(true), () => resolve(true));
});

/** Chrome's words for a send whose receiving document went away: a navigation, or a renderer that died. */
export const CHANNEL_GONE = /message channel closed|Receiving end does not exist|No tab with id/i;

/** After a send lost its channel, whether the tab's renderer crashed rather than navigated. Asked once and at once:
 *  the tab already read unloaded in both measured crashes (page-health.spec.mjs C1, C2), and any wait here delays a
 *  navigation's handling past a fast new page's re-adopt, which the barrier then refuses. A miss falls back to the
 *  navigation path, as before. */
const crashedAfter = async (tabId: number): Promise<boolean> => {
    try { const t = await chrome.tabs.get(tabId); return t.status === "unloaded" && !t.discarded; }
    catch { return false; }
};

/**
 * Refuse a send to a tab whose renderer has died, before any wait: delegateSend's own crash refusal and log line, for a
 * caller that would otherwise wait the navigation barrier out first (a worker look or locate, sw-run-host.ts) when a
 * crash ended a navigation and the re-adopt it waits for will never come.
 * @param tabId the run's tab
 * @param msg the message that would be sent (its tool names the log line)
 * @throws {@link PageUnreachable} `crashed` when the tab reads unloaded and not discarded
 */
export const refuseIfCrashed = async (tabId: number, msg: unknown): Promise<void> => {
    const turn = sendTurn(msg);
    if (!(await crashedAfter(tabId))) return;
    noteRunMechanic(tabId, { level: "error", subsystem: "page", kind: "unreachable", reason: "crashed", ms: 0, detail: sendDetail(tabId, msg) });
    noteCrash(msg, tabId, turn);
    throw new PageUnreachable("crashed", 0);
};

// A barrier wait shorter than this is the ordinary cost of a page committing a navigation, and saying so every
// time would bury the waits that mattered.
const BARRIER_NOTE_MS = 250;

/** What a delegated send is about, for the run's log: the tool's own name, which cannot be a record's `reason`
 *  (those are lowercase slugs and a tool is `pageInfo` or `python_exec`), so it travels in `detail`. */
const sendDetail = (tabId: number, msg: unknown): Record<string, string | number> => {
    const name = (msg as { payload?: { name?: unknown } })?.payload?.name;
    return { tab: tabId, ...(typeof name === "string" && name ? { tool: name } : {}) };
};

/** The run a delegated message is for (`payload.runId`), when it names one. */
const runOf = (msg: unknown): string | undefined => {
    const id = (msg as { payload?: { runId?: unknown } } | null)?.payload?.runId;
    return typeof id === "string" && id ? id : undefined;
};

/** The document a delegated send is pinned to: its id, or how to ask for it at each send; undefined for whichever the tab holds. */
export type DocumentPin = string | (() => string | undefined) | undefined;

/** Send a message into a run's tab and wait for the page's answer, the way every delegated tool call is sent: held
 *  while the tab navigates, and watched while it waits, so a discarded tab is rebuilt and a frozen one is bounded
 *  (see above). Also how the worker pushes a run's toolset into a tab (sw-run-start.ts `adoptOnTab`). `beforeSend`, if
 *  given, runs just before each send, after every wait, and refuses it by throwing or rejecting. `stopped` is the check of
 *  the turn the send belongs to, read in the send's own synchronous step: a call does not start once its turn is stopped.
 *  Null only for a send a Stop must not hold back (a turn's finish, an adopt, putting the page back).
 *  `documentId` pins the send to that document; a function is asked in the send's own step, after `beforeSend`, for a
 *  caller that reads the tab again before each send (adopt-run.ts: a discarded tab rebuilt here is another document). */
export const delegateSend = (tabId: number, msg: unknown, documentId: DocumentPin, beforeSend: (() => void | Promise<void>) | undefined, stopped: StopCheck | null): Promise<any> => {
    // A crash under a turn's page call ends that turn after its step (crash-latch.ts), however the caller surfaces the
    // error: recorded here, at the one place every crash of a delegated call leaves by, for the turn the send began in.
    const turn = sendTurn(msg);
    return sendWatched(tabId, msg, documentId, beforeSend, stopped).catch((e) => {
        if (e instanceof PageUnreachable && e.state === "crashed") noteCrash(msg, tabId, turn);
        throw e;
    });
};

/** What a send's record in the run's log adds to its kind. */
type PageNote = Partial<Omit<HousekeepingReport, "reason">> & { reason?: "navigating" | "gone" | PageUnreachableState };

const sendWatched = async (tabId: number, msg: unknown, documentId: DocumentPin, beforeSend: (() => void | Promise<void>) | undefined, stopped: StopCheck | null): Promise<any> => {
    // A run with no tab (no-tab.ts): its page tools are answered before they get here, and anything else has no page.
    if (isNoTab(tabId)) throw new Error("the run has no tab");
    // THE RUN'S LOG, not the transcript: a step already shows how long a tool took. What it cannot show is that
    // the wait was the browser rather than the tool — a navigation being committed, a discarded tab rebuilt, a
    // page that stopped answering. Those are the lines someone asking "where did the time go" comes for.
    const detail = sendDetail(tabId, msg);
    const note = (kind: string, extra: PageNote = {}): void =>
        noteRunMechanic(tabId, { ...extra, subsystem: "page", kind, detail: { ...detail, ...extra.detail } });
    // A tool call that waited out the barrier with no re-adopt goes to a page that never registered the run, which
    // answers "no active agent run … (it may have ended)": wrong about the run, and paid for with a 15 s wait per send
    // of the step (#1034, a page blocking the re-adopt: four for one click). The barrier now waits a navigation out
    // once, and that answer (`noRun`) after it ends the tool saying the page did not take the run back, with the
    // barrier's bound as the time it had. Still sent, not refused here: a page whose CSP keeps our page script from
    // running (raw.githubusercontent.com) never re-adopts either, and the content script's own answer names the CSP.
    const held = Date.now();
    const ready = await navBarrier.whenReady(tabId);
    const waited = Date.now() - held;
    if (waited >= BARRIER_NOTE_MS) note("held", { reason: "navigating", ms: waited });
    const unadopted = (answer: unknown, wasReady: boolean, extra: PageNote = {}): unknown => {
        if (wasReady || (answer as { noRun?: unknown } | undefined)?.noRun !== true) return answer;
        note("unreachable", { ...extra, level: "error", reason: "unadopted" });
        throw new PageUnreachable("unadopted", READOPT_TIMEOUT_MS);
    };
    // Pinned to a document, a send the tab can no longer deliver there is refused by the browser rather than delivered
    // to whatever document the tab holds now (an approved exec routed for one page, sw-isolated-exec.ts).
    // `beforeSend` may refuse the send by throwing, checked at each send after the waits (a run handed to the worker
    // meanwhile, sw-run-host.ts).
    // Awaited, then sent in the same turn: nothing else of this worker runs between the check and the send.
    // Privacy mode (PRIVACY_MODE.md, gate 1) is decided at each send, after every wait, and again when the answer arrives:
    // an answer from a tab covered while the call was out is dropped, and the caller reads the fixed text instead.
    // A page tool's send (a call, its answer, a verify, the turn's finish) is judged by the run's recorded pages too
    // (`refuseIfRunCovered`), so a stale tab id reaches no covered page and no unrelated tab. Any other send is judged by
    // the tab here; the adopt (ADOPT_RUN_NOW) is judged by the run or its destination too, by `adoptOnTab`'s `beforeSend`.
    const guard = (): Promise<void> => (msg as { type?: unknown } | null)?.type === "RUN_TOOL_IN_PAGE" ? refuseIfRunCovered("delegate", runOf(msg), tabId) : refuseIfCovered("delegate", tabId);
    const send = async () => {
        await guard();
        await beforeSend?.();
        refuseIfStopped(stopped);   // the last word before the send: no await may come between them
        const pin = typeof documentId === "function" ? documentId() : documentId;
        const answer = await (pin ? chrome.tabs.sendMessage(tabId, msg, { documentId: pin }) : chrome.tabs.sendMessage(tabId, msg));
        await guard();
        return answer;
    };
    try { return unadopted(await watchWhileWaiting(send(), () => tabState(tabId)), ready); }
    catch (e) {
        // A lost channel is a navigation unless the tab says its renderer died: then every later send fails the same way,
        // and waiting out the navigation barrier for a page that will not come is 15 s each time.
        if (!(e instanceof PageUnreachable) && CHANNEL_GONE.test((e as Error)?.message || String(e)) && await crashedAfter(tabId)) {
            note("unreachable", { level: "error", reason: "crashed", ms: Date.now() - held - waited });
            throw new PageUnreachable("crashed", Date.now() - held - waited);
        }
        if (!(e instanceof PageUnreachable) || e.state !== "asleep") {
            if (e instanceof PageUnreachable && e.state === "unadopted") throw e;
            if (e instanceof PageUnreachable) note("unreachable", { level: "error", reason: e.state, ms: e.waitedMs });
            throw e;
        }
        // A DISCARDED tab has no document, so there is nothing to preserve and a reload costs nothing that is
        // not already lost — which is the whole reason this is safe to do without asking. Reloading is also the
        // one way to touch the tab that does not take the person's screen away from them, and the new document
        // re-adopts the run on CONTENT_READY, which is exactly what the barrier waits for. One retry: if the
        // page cannot answer after being rebuilt, the tool fails with a sentence instead of looping.
        refuseIfStopped(stopped);   // nor is a tab rebuilt for a call that may not be sent again
        note("discarded", { level: "warn", ms: e.waitedMs });
        navBarrier.noteNavigating(tabId);
        const ok = await chrome.tabs.reload(tabId).then(() => true, () => false);
        const rebuilt = await navBarrier.whenReady(tabId);
        // No reason when the reload worked, the browser's own word for it when it did not: an absent reason
        // reads as "and then it was fine", which is what the next line is about to confirm or deny.
        note("reloaded", ok ? {} : { level: "error", reason: "gone" });
        const from = Date.now();
        try {
            const answer = unadopted(await watchWhileWaiting(send(), () => tabState(tabId)), rebuilt, { detail: { retried: true } });
            // The story needs its ending. Without this the log reads "discarded, reloaded" and then stops, and
            // whether the run went on is left to be inferred from what did NOT appear underneath it.
            note("recovered", { ms: Date.now() - from });
            return answer;
        } catch (again) {
            if (again instanceof PageUnreachable && again.state !== "unadopted") note("unreachable", { level: "error", reason: again.state, ms: again.waitedMs, detail: { retried: true } });
            throw again;
        }
    }
};
