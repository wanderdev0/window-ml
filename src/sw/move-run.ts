// move-run.ts — move a run to another tab the person chose, between its turns or between the steps of a running one
// (docs/spec/MOVE_RUN.md, shapes (a) and (b)).

import { activeRuns, bgRuns, firstTurnLeftTabs, noTabReplay, releaseRunTab, isWorkerRun, makeWorkerRun, rekeyRunInbox, runControllers, runRebuilds, runInboxes, runReplayBuffer, onHoldEnded, heldForSend, startingControllers, tabHasBgRun, trackRun } from "./sw-runs";
import type { RebuildConfig } from "../contract";
import { adoptOnTab, onAskedSite, placedDocument } from "./adopt-run";
import { runCovered } from "./run-covered";
import { delegateSend } from "./delegate-send";
import type { StopCheck } from "./sw-call-dispatch";
import { cancelPageTasks } from "./sw-tasks";
import { pushReplay } from "../contract/contract-run";
import { clearArrival, holdStands, markSpoken, unfragmented, watchBetweenTurns } from "./nav-arrival";
import { grantRunOrigin } from "./worker-tools";
import { armRelease, cancelRelease, releaseGraceMs } from "./sw-release";
import { recordRunLog } from "./sw-run-log";
import { toPageUi } from "./sw-side-panel";
import { relayDebugEvent, BY_WORKER } from "./sw-debug";
import { defineState } from "../state-registry";
import { isNoTab, NO_TAB, NO_TAB_NAV_CLAUSE, noteUrl, offNoTab } from "./no-tab";
import { refreshTaskRow } from "./sw-task-rows";
import { coveredNow, placementRefusal } from "./sw-privacy";
import { shownUrl, warmRunCover } from "./run-covered";
import { tabNow, topFrame } from "./top-frame";
import { OTHER_SITE } from "../session/session-commands";

/** The replay ring's cap, as `bufferReplay` keeps it (sw-runs.ts). */
const REPLAY_CAP = 400;

/** What the tab a run left is told, on its card and panel. Names no site: it is said on the old tab's page. */
export const MOVED_AWAY = "This session was moved to another tab. Continue it there, or bring it back here with \"Bring a session here\".";

/** The tab a run's own `navigate` from no tab opened: the page it named, judged already (no-tab-nav.ts). */
export interface NavMove { named: string }

/** What the person reads when the tab shows no page a session can be on. */
export const NOT_A_WEB_PAGE = "A session can only move to an ordinary web page (http or https).";

/** What a move answers: done, queued until the running turn's current step ends, or refused, each with the sentence the
 *  person reads. */
export type MoveOutcome = { moved: true } | { queued: string } | { refused: string };

/** What the person is told when the tab shows another site than the one they asked for the session on. Names no site. */
export const MOVE_OTHER_SITE = OTHER_SITE;
/** The same for a move that waited for a step: said on the session's own card, where it still is. */
export const MOVE_DROPPED = "This session was not moved: the tab it was going to went to another site first.";

/**
 * Record a move that was not made because its tab went to another site.
 * @param runId the run
 * @param from the tab it stays on, or the no-tab sentinel; undefined for a saved session no worker holds
 * @param to the tab it was going to
 */
export function noteOtherSite(runId: string, from: number | undefined, to: number): void {
    recordRunLog(runId, { level: "warn", subsystem: "tab", kind: "move-dropped", reason: "other-site", detail: { ...(from === undefined ? {} : { from }), to } });
}

/** Tell a page that was handed a run's tools, for a move that was then not made, to let them go: that document alone,
 *  since another one the tab shows by now was handed nothing and is told nothing. */
export function letGo(tabId: number, runId: string, documentId: string | undefined): void {
    if (documentId === undefined) return;
    void delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: { runId, finish: true } }, documentId, undefined, null).catch(() => null);
}

/** Say on the tab a run stayed on that its queued move was dropped, there only (its card and its panel). */
function tellDropped(from: number, runId: string): void {
    if (isNoTab(from)) return;
    const note = { kind: "agent-note", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: MOVE_DROPPED };
    toPageUi(from, { type: "ML_DEBUG_TO_PAGE", event: note });
    relayDebugEvent(from, BY_WORKER, note);
}

/** What the person is told when the run they moved has a turn running. */
export const MOVE_QUEUED = "The session is running: it moves to this tab when its current step ends.";

const RUNNING = "That session is starting: wait for its turn to begin or end, then move it.";

/** What else must hear of a detach: the session list, whose row stops naming the tab (sw-sessions.ts sets it, once). */
let onDetached: ((runId: string) => void) | null = null;   // state: plumbing — the session server's row update, bound once at worker start

/**
 * Bind what a detach tells the session list (sw-sessions.ts): set once at worker start, so this module needs no import
 * of the session server.
 * @param f called with the run's id once it has no tab
 */
export function setOnDetached(f: ((runId: string) => void) | null): void { onDetached = f; }
let onPlaced: ((runId: string, tabId: number, page: { url?: string; title?: string }) => void) | null = null;   // state: plumbing — the session server's row update, bound once at worker start
/** Bind what a move onto a tab tells the session index (sw-sessions.ts): the row names the tab and its page. */
export function setOnPlaced(f: ((runId: string, tabId: number, page: { url?: string; title?: string }) => void) | null): void { onPlaced = f; }

/** What the person is told when the run they detached from its tab has a turn running. */
export const DETACH_QUEUED = "The session is running: it leaves this tab when its current step ends.";

const PAGE_BUILT_STAYS = "A run a page script started stays on its page.";

/**
 * What the tab a run was detached from is told, on its card and panel (TABLESS_RUN.md, "As built, part 5"): where the
 * session went, and how long its memory is kept if no one goes on with it (`closedRunGraceMin`). Names no site.
 * @param graceMin the grace period, in minutes
 * @returns the line
 */
export const detachedAway = (graceMin: number): string =>
    "This session left this tab. Continue it on the chat page, or bring it back here with \"Bring a session here\". " +
    (graceMin > 0
        ? `If no one does within ${graceMin} minute${graceMin === 1 ? "" : "s"}, its Python names and saved values are let go; its transcript is kept.`
        : "If no one does, its Python names and saved values are let go at once; its transcript is kept.");

/**
 * The note the model reads at the head of its next turn after the person detached it from its tab: a system message,
 * the worker's words, the tab named by its URL only ({@link noteUrl}).
 * @param fromUrl the page it was on, as the run last stored it
 * @param navigate whether the run has `navigate`, which is then how it gets a page
 * @returns the note
 */
export const detachedNote = (fromUrl: string | undefined, navigate: boolean): string =>
    `[the person detached this run from its tab${fromUrl ? ` (${noteUrl(fromUrl)})` : ""}: it has no tab now. The tools that need a page answer that they need one; the others work.${navigate ? NO_TAB_NAV_CLAUSE : ""}]`;

/** A move that waits for a turn to end its step. `until` is set once the turn has ended and a message on its way to the
 *  run holds the move back: when it is dropped if messages still do, never for a navigate's own. */
interface QueuedMove { tab: number; nav?: NavMove; site?: string; until?: number; /** A newer one was accepted while this one was being made: it is not made, put back or reported. */ replaced?: boolean }

/** The moves the person asked for while the run's turn ran, by run: the destination tab. Applied at the turn's next step
 *  boundary ({@link applyLiveMove}) or, when the turn ends first, after it ({@link moveAfterTurn}); a later ask replaces
 *  an earlier one. `nav` marks the tab a run with no tab opened with `navigate` (no-tab-nav.ts), which the model is told
 *  as its own navigation; `named` is the page that navigate's card or policy passed, without its fragment. `site` is the
 *  origin the person asked for the run on ({@link onAskedSite}). */
const queuedMoves = new Map<string, QueuedMove>();
defineState({
    id: "run.queuedMove", scope: "run", realm: "worker", audience: "human", lostOn: ["worker-eviction"],
    describe: "The tab the person moved the run to while its turn ran, which it moves to when its current step ends; no tab (-1) for a detach from the HUD (TABLESS_RUN.md, part 5).",
    read: ({ runId }) => (runId ? queuedMoves.get(runId)?.tab : undefined),
});

defineState({
    id: "run.moved", scope: "session", realm: "worker", audience: "model", lostOn: ["worker-eviction"],
    describe: "That the person moved the run to another tab since its last turn, which its next turn tells the model.",
    read: ({ runId }) => (runId ? bgRuns.get(runId)?.moved : undefined),
});
defineState({
    id: "run.leftTabs", scope: "session", realm: "worker", audience: "human", lostOn: ["worker-eviction", "browser-restart"],
    describe: "The tabs the person moved the run off, so a message typed on one is told the session moved. A turn's checkpoint keeps them through an eviction mid-turn; between turns, and in a saved session, they are lost.",
    read: ({ runId }) => (runId ? bgRuns.get(runId)?.leftTabs : undefined),
});

/**
 * The note the model reads at the start of a moved run's next turn: the tab it left and the one it is on now. A system
 * message, the worker's and never the person's words, sent to the model only: no page is sent it. It names each tab by
 * its URL ({@link noteUrl}), never its title, which is the page's own words inside ours.
 * @param from the tab it left: its URL as the run last stored it
 * @param to the tab the person chose: its URL as the browser reports it
 * @returns the note
 */
export const movedNote = (from: { url?: string }, to: { url: string }): string =>
    `[the person moved this run from ${from.url ? `the tab at ${noteUrl(from.url)}` : "a tab"} to the tab at ${noteUrl(to.url)}; the previous page's state is not carried]`;

/**
 * The note the model reads once the tab its `navigate` opened from no tab holds the run (TABLESS_RUN.md, "`navigate`
 * from the detached state"). A system message, the worker's words; the tab is named by its URL ({@link noteUrl}).
 * @param to the tab it opened: its URL as the browser reports it
 * @returns the note
 */
export const navigatedNote = (to: { url: string }): string =>
    `[this run had no tab; its navigate opened the tab at ${noteUrl(to.url)}, and the run is on it now]`;

/**
 * The note the model reads when the tab its `navigate` opened from no tab could not take the run.
 * @param reason why, as the execution log records it
 * @returns the note
 */
export const navDroppedNote = (reason: string): string =>
    `[the tab your navigate opened could not take this run (${reason}); the run still has no tab, and its page tools still need one]`;

/**
 * Take the note a move left for a run's next turn, once.
 * @param runId the run
 * @returns the note, or undefined when the run was not moved since its last turn
 */
export function takeMovedNote(runId: string): string | undefined {
    const snap = bgRuns.get(runId);
    const note = snap?.moved;
    if (snap) delete snap.moved;
    return note;
}

/**
 * Put a held run's snapshot on the real tab `tabId`, on `page`: the one place a snapshot is given a real tab id (a move
 * between turns, a live move, a navigate from no tab; tests/no-tab-run.test.mjs pins that no other line assigns one). On a
 * tab it is no longer a run held since a browser restart (sw-runs.ts hydrate), so a later detach and resume is told of the
 * detach, not of the restart.
 * @param runId the run
 * @param snap the run's snapshot in `bgRuns`
 * @param tabId the tab it is on now
 * @param page the page that tab is on; `origin` absent when its arrival is held, so that no later turn starts from it
 */
function placeOnTab(runId: string, snap: NonNullable<ReturnType<typeof bgRuns.get>>, tabId: number, page: { origin?: string; url: string; title?: string }): void {
    snap.tabId = tabId;
    snap.restarted = false;
    snap.p = { ...offNoTab(snap.p), pageOrigin: page.origin, pageUrl: page.url, pageTitle: page.title };
    // The session row follows (the index's `onTab`), so the chat page's next send reaches this tab. A tab privacy mode
    // covers now, or a switch not read, gives the row no URL and no title (`coveredNow` fails closed).
    onPlaced?.(runId, tabId, coveredNow(tabId) ? {} : { url: page.url, title: page.title });
}
/**
 * Re-home a settled run onto another tab, between its turns: its stored snapshot's tab, its replay ring, its arrival
 * watcher, its start origin, and a note for the model. Nothing else filed under the old tab moves, and nothing filed
 * under the new tab is overwritten; the old tab is left as it is. The caller has proved the person asked
 * (`isExtensionSender`): nothing here reads a page.
 * @param runId the run
 * @param toTabId the tab the person chose
 * @param opts `site`: the origin the person asked for it on ({@link onAskedSite}); `nav`: the run's own navigate opened the tab;
 *   `documentId`: the document that took its tools already, which the tab must still show; `over`: whether a later placement
 *   of the run ended the one this move completes, asked after the last wait;
 *   `again`: a queued move being made, which gives way to a message on its way and to a newer move
 * @returns moved, or why not
 */
export async function moveRun(runId: string, toTabId: number, opts: { nav?: NavMove; site?: string; documentId?: string; over?: () => boolean; again?: boolean } = {}): Promise<MoveOutcome> {
    // Privacy mode (gate 7): a run is not moved onto a covered tab, now or at its next step.
    const covered = await placementRefusal(toTabId);
    if (covered) return { refused: covered };
    if (opts.over?.() || startingControllers.has(runId)) return { refused: RUNNING };
    if (runControllers.has(runId) || runInboxes.has(runId)) return opts.again ? { refused: RUNNING } : queueLiveMove(runId, toTabId, opts.site);
    // A message is on its way to the settled run: its turn starts on the tab the run is on now. A move already waiting for
    // that is replaced by this one (below, once the tab is judged): the person's last word counts.
    if (heldForSend(runId) && (opts.again || !moveWaits(runId))) return { refused: RUNNING };
    const snap = bgRuns.get(runId);
    if (!snap) return { refused: "This browser no longer holds that session in memory; resume it instead." };
    const from = snap.tabId;
    if (from === toTabId) {
        // Asked to stay: an older move that waits, or is being made, is not made.
        if (!opts.again) { queuedMoves.delete(runId); replaceMaking(runId); }
        return { moved: true };
    }
    // The page it leaves, as the model may read it (gate 6): privacy's answer for the run, filled here with the tab read so
    // no new await opens a window below.
    const [tab, frame, , placed] = await Promise.all([tabNow(toTabId), topFrame(toTabId), warmRunCover(runId, from, [snap.p.pageUrl]), opts.documentId === undefined ? "here" : placedDocument(toTabId, opts.documentId, opts.site)]);
    // The URL is the browser's; the title is the page's own words, kept for the person's surfaces and never put in the model's note.
    const url = tab?.url || "";
    if (!tab || !/^https?:/i.test(url)) return { refused: NOT_A_WEB_PAGE };
    // The document the card's events go to is judged too: the tab may have gone on between the read of it and of the document.
    // With no site named, the two must agree. A tab a navigate opened is judged as an arrival below.
    const crossed = !opts.nav && frame?.url !== undefined && !onAskedSite(opts.site ?? new URL(url).origin, frame.url);
    if (placed === "elsewhere" || crossed || !onAskedSite(opts.site, url)) { noteOtherSite(runId, from, toTabId); return { refused: MOVE_OTHER_SITE }; }
    if (opts.over?.()) return { refused: RUNNING };   // `adoptSession` says why; no surface shows this one
    if (placed === "reloaded") return { refused: "The page reloaded before the session arrived. Bring it here again." };
    // A turn may have started during the await: it takes the move at its first step boundary instead.
    if (startingControllers.has(runId)) return { refused: RUNNING };
    if (runControllers.has(runId) || bgRuns.get(runId) !== snap) return opts.again ? { refused: RUNNING } : queueLiveMove(runId, toTabId, opts.site);
    // Another move was made during the waits: this one goes on from the tab the run is on now, judged again from the start.
    if (snap.tabId !== from) return moveRun(runId, toTabId, opts);
    if (heldForSend(runId)) {
        if (opts.again || !moveWaits(runId)) return { refused: RUNNING };
        replaceWaiting(runId, { tab: toTabId, ...(opts.site === undefined ? {} : { site: opts.site }) });
        return { queued: MOVE_QUEUED };
    }
    if (!opts.again) { queuedMoves.delete(runId); replaceMaking(runId); }
    // A page-built run is the worker's from here on, as at a navigation onto a site that may not use window.ml.
    if (!isWorkerRun(runId)) makeWorkerRun(runId);
    const left = { url: shownUrl(runId, from, snap.p.pageUrl ?? "") };
    const origin = new URL(url).origin;
    placeOnTab(runId, snap, toTabId, { origin, url, title: tab.title || undefined });
    // The person choosing the tab is the consent the cross-domain gate asks for (agent-tools.md, "Variant B"). A tab the
    // run's navigate opened is no one's choice: its card granted the page it named, and the page it landed on gets nothing.
    if (!opts.nav) grantRunOrigin(runId, origin);
    snap.moved = opts.nav ? navigatedNote({ url }) : movedNote(left, { url });
    // Brought back to a tab it left, that tab is its own again.
    // From no tab there is no tab it left (no-tab.ts).
    snap.leftTabs = [...(snap.leftTabs ?? []).filter((t) => t !== toTabId), ...(isNoTab(from) ? [] : [from])];
    // The destination's card shows the session now, from its history, as a re-adopting page's does.
    for (const event of moveReplay(runId, from, toTabId)) toPageUi(toTabId, { type: "ML_DEBUG_TO_PAGE", event }, replayTo(opts.nav ? undefined : opts.documentId ?? frame?.documentId));
    // A run resumed onto a tab with no turn since (`adoptSession` tracks it there) is registered on the old tab: let it go.
    releaseRunTab(from, runId);
    // The tab it left keeps the session on screen: say where it went, there only (not its replay, which a page can read).
    const leftNote = { kind: "agent-note", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: MOVED_AWAY };
    toPageUi(from, { type: "ML_DEBUG_TO_PAGE", event: leftNote });
    relayDebugEvent(from, BY_WORKER, leftNote);
    // The old tab's page no longer holds the run, and the next turn's start judges the new tab's.
    clearArrival(runId);
    watchBetweenTurns(toTabId, runId);
    // The page a navigate named was judged at its gate; any other it landed on is judged now, as an arrival between turns
    // is, so a policy that denies or asks about it holds the run before anything of it reaches the page (nav-arrival.ts).
    if (opts.nav) {
        if (unfragmented(url) === opts.nav.named) markSpoken(runId, url);
        // Held: its origin is the run's only by the person's answer (`grantRunOrigin`), never by having been landed on.
        else if (await holdStands(toTabId, runId) && snap.p.pageUrl === url) snap.p = { ...snap.p, pageOrigin: undefined };
    }
    recordRunLog(runId, { subsystem: "tab", kind: "moved", detail: { from, to: toTabId } });
    // On a tab again: a release deadline its old tab's closing set is void.
    void cancelRelease(runId);
    // A run that had no tab has one now: its session row stops saying so.
    if (isNoTab(from)) void refreshTaskRow(runId);
    return { moved: true };
}

/**
 * Where a moved run's replay goes: the document read at the move and no later one, which asks for the run's events itself
 * when it loads (CONTENT_READY). A tab a navigate opened, or one the browser named no document for, gets it in its top frame.
 * @param documentId the document
 * @returns the send's options
 */
const replayTo = (documentId: string | undefined): chrome.tabs.MessageSendOptions => (documentId === undefined ? { frameId: 0 } : { documentId });

/** Take a run's events out of one tab's replay ring into another's, so the destination page rebuilds its card; returns
 *  the events taken. */
function moveReplay(runId: string, from: number, to: number): unknown[] {
    // From no tab, the run's own ring (sw-runs.ts `noTabReplay`) is taken whole.
    const own = isNoTab(from) ? noTabReplay.get(runId) : undefined;
    if (own) noTabReplay.delete(runId);
    const old = own ?? runReplayBuffer.get(from);
    if (!old) return [];
    const mine = (e: unknown): boolean => (e as { id?: unknown })?.id === runId;
    const taken = old.filter(mine);
    if (!taken.length) return [];
    const kept = old.filter((e) => !mine(e));
    if (own) { /* the run's own ring: nothing of another run's to keep */ }
    else if (kept.length || activeRuns.has(from) || tabHasBgRun(from)) runReplayBuffer.set(from, kept);
    else runReplayBuffer.delete(from);
    const dest = runReplayBuffer.get(to) ?? [];
    for (const e of taken) pushReplay(dest, e, REPLAY_CAP);
    runReplayBuffer.set(to, dest);
    return taken;
}

/**
 * Queue a move for a run whose turn is running (MOVE_RUN.md, shape (b), slice 2). Nothing moves now: a call of the
 * current step may be on the old page, or waiting at a gate there. The turn takes it at its next step boundary.
 * @param runId the run
 * @param toTabId the tab the person chose
 * @param site the origin they asked for it on, compared again when the move is made
 * @returns queued, moved (back to the tab it is on, which cancels a queued move), or why not
 */
async function queueLiveMove(runId: string, toTabId: number, site?: string): Promise<MoveOutcome> {
    // A page script's run answers to that page, which waits on its result: it moves only once that turn has ended.
    if (!isWorkerRun(runId)) return { refused: "A run a page script started moves only between its turns: wait for its turn to end, then move it." };
    if (runInboxes.get(runId)?.tabId === toTabId) { queuedMoves.delete(runId); replaceMaking(runId); return { moved: true }; }
    // Started not to leave its page (`navigate: false`): nothing rebuilds its tools on another one mid-turn.
    if (!runRebuilds.has(runId)) return { refused: "This run was started to stay on its page: wait for its turn to end, then move it." };
    const tab = await tabNow(toTabId);
    if (!tab || !/^https?:/i.test(tab.url || "")) return { refused: NOT_A_WEB_PAGE };
    if (!onAskedSite(site, tab.url)) { noteOtherSite(runId, runInboxes.get(runId)?.tabId, toTabId); return { refused: MOVE_OTHER_SITE }; }
    // The turn ended during the await: a move between turns, as the person asked.
    if (!runControllers.has(runId) && !runInboxes.has(runId)) return moveRun(runId, toTabId, { site });
    replaceMaking(runId);
    queuedMoves.set(runId, { tab: toTabId, ...(site === undefined ? {} : { site }) });
    recordRunLog(runId, { subsystem: "tab", kind: "move-queued", detail: { to: toTabId } });
    return { queued: MOVE_QUEUED };
}

/**
 * Detach a run from the tab it is on, the tab left open (TABLESS_RUN.md, "As built, part 5"): a move to {@link NO_TAB},
 * as a closed tab leaves a run. Between turns at once; during a turn queued for its next step boundary, as a move is.
 * The caller has proved the person asked: nothing here reads a page.
 * @param runId the run
 * @param again a queued detach being made, which gives way to a message on its way
 * @returns detached (or already with no tab), queued, or why not
 */
export async function detachRun(runId: string, again = false): Promise<MoveOutcome> {
    // Before every check, so that none of them is older than a wait.
    const held = bgRuns.get(runId), warm = held && warmRunCover(runId, held.tabId, [held.p.pageUrl]);
    if (warm) await warm;
    if (startingControllers.has(runId)) return { refused: RUNNING };
    // A page script's run answers to that page, which waits on its result: it stays there.
    if (!isWorkerRun(runId)) return { refused: PAGE_BUILT_STAYS };
    if (runControllers.has(runId) || runInboxes.has(runId)) {
        if (again) return { refused: RUNNING };
        if (isNoTab(runInboxes.get(runId)?.tabId)) { queuedMoves.delete(runId); replaceMaking(runId); return { moved: true }; }
        // Started not to leave its page: nothing re-points its tools mid-turn.
        if (!runRebuilds.has(runId)) return { refused: "This run was started to stay on its page: wait for its turn to end, then detach it." };
        replaceMaking(runId);
        queuedMoves.set(runId, { tab: NO_TAB });
        recordRunLog(runId, { subsystem: "tab", kind: "move-queued", reason: "detach", detail: { to: NO_TAB } });
        return { queued: DETACH_QUEUED };
    }
    if (heldForSend(runId)) {
        if (again || !moveWaits(runId)) return { refused: RUNNING };
        replaceWaiting(runId, { tab: NO_TAB });
        return { queued: DETACH_QUEUED };
    }
    const snap = bgRuns.get(runId);
    if (!snap) return { refused: "This browser no longer holds that session in memory." };
    const from = snap.tabId;
    if (!again) { queuedMoves.delete(runId); replaceMaking(runId); }
    if (isNoTab(from)) return { moved: true };
    snap.tabId = NO_TAB;
    // The page it was on stays its page (the row and the resume divider say so); the model is told it has none.
    // Named as the model may read it (gate 6): a covered run's page reads as none.
    snap.moved = detachedNote(shownUrl(runId, from, snap.p.pageUrl ?? "") || undefined, (snap.p.tools ?? []).some((t) => t.name === "navigate"));
    snap.leftTabs = [...(snap.leftTabs ?? []).filter((t) => t !== from), from];
    takeTabRing(runId, from);
    releaseRunTab(from, runId);
    clearArrival(runId);
    await tellLeftTab(from, runId);
    recordRunLog(runId, { subsystem: "tab", kind: "no-tab", reason: "detached", detail: { wasTab: from } });
    onDetached?.(runId);
    // Awaited, so a move back made right after the answer cancels a deadline already written, not one still being armed.
    await armRelease(runId);
    void refreshTaskRow(runId);
    return { moved: true };
}

/** Take a run's events out of a tab's ring into its own no-tab ring, so a later move onto a tab rebuilds its card. */
function takeTabRing(runId: string, from: number): void {
    const ring = runReplayBuffer.get(from);
    if (!ring) return;
    const mine = (e: unknown): boolean => (e as { id?: unknown })?.id === runId;
    const taken = ring.filter(mine);
    if (!taken.length) return;
    const kept = ring.filter((e) => !mine(e));
    if (kept.length || activeRuns.has(from) || tabHasBgRun(from)) runReplayBuffer.set(from, kept);
    else runReplayBuffer.delete(from);
    noTabReplay.set(runId, [...(noTabReplay.get(runId) ?? []), ...taken].slice(-REPLAY_CAP));
}

/** Say on the tab a run was detached from where it went, there only (its card and its panel). */
async function tellLeftTab(from: number, runId: string): Promise<void> {
    const text = detachedAway(Math.round((await releaseGraceMs()) / 60_000));
    const leftNote = { kind: "agent-note", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text };
    toPageUi(from, { type: "ML_DEBUG_TO_PAGE", event: leftNote });
    relayDebugEvent(from, BY_WORKER, leftNote);
}

/**
 * Queue the move onto the tab a running turn with no tab opened with `navigate` (no-tab-nav.ts): applied, as a person's
 * move is, at the turn's next step boundary, or after the turn when it ended first. A later move the person asks for
 * replaces it; it never replaces one the person asked for ({@link personMoveWaits}).
 * @param runId the run
 * @param toTabId the tab the navigate opened
 * @param named the page the navigate's gate passed
 * @returns false when a move the person asked for waits, and this one was not queued
 */
export function queueNavMove(runId: string, toTabId: number, named: string): boolean {
    if (personMoveWaits(runId)) return false;
    replaceMaking(runId);
    queuedMoves.set(runId, { tab: toTabId, nav: { named: unfragmented(named) ?? named } });
    recordRunLog(runId, { subsystem: "tab", kind: "move-queued", reason: "navigate", detail: { to: toTabId } });
    return true;
}

/**
 * Whether a move to a tab the PERSON asked for waits in the run's queue, or is being made: the run's own navigate leaves it there. Asked of a
 * run with no tab, so a detach still queued (its tab closed in the same step) has nothing left to do and does not count.
 * @param runId the run
 * @returns true when one waits
 */
export function personMoveWaits(runId: string): boolean {
    return [queuedMoves.get(runId), ...(making.get(runId) ?? [])].some((m) => m && !m.replaced && !m.nav && !isNoTab(m.tab));
}

/** What a running turn lends {@link applyLiveMove}: the tab it is on, the page it shows, and how to re-point the turn's own
 *  page fields and consent at the destination. */
export interface LiveTurn {
    /** the tab the turn is on now (its tab cell's binding) */
    tabId: () => number;
    /** the page the turn is on, as the run last stored it */
    page: () => { title?: string; url?: string };
    /** what a page needs to rebuild the run's toolset; undefined for a run that opted out of cross-page persistence */
    rebuild: () => RebuildConfig | undefined;
    /** re-point the turn's stored page (`pageOrigin`, `pageUrl`, `pageTitle`) at the destination, and its turn-local
     *  consent unless `judged` (a navigate's tab: the arrival judge decided what it consents) */
    onPage: (page: { origin?: string; url: string; title?: string }, judged?: boolean) => void;
    /** whether the turn was stopped */
    stopped: StopCheck;
    /** judge the page a navigate's tab landed on with the turn's arrival judge, the page it named passing as named; true
     *  when that holds the run there (nav-arrival.ts) */
    arrived: (url: string, named: string) => boolean;
}

/**
 * Apply a move the person queued while this turn ran, at a step boundary: every call of the previous step has answered
 * and the next model request has not gone out, so nothing in flight points at the old tab. The destination page is
 * adopted first; a move it cannot take is dropped, logged, and the run stays where it is. Then, for this run only: its
 * tracking entry and pin, its replay ring, its inbox and the turn's tab cell (the tab binding, the worker tools, the CDP
 * attach, the arrival watcher), its start origin, and its page-bound tasks, cancelled (ASYNC_CALLS.md, rule 4a).
 * @param runId the run
 * @param turn the running turn
 * @returns the note for the model and the destination's page context, or undefined when no move was queued or it was
 *   dropped
 */
export async function applyLiveMove(runId: string, turn: LiveTurn): Promise<{ note: string; pageInfo?: string } | undefined> {
    const queued = queuedMoves.get(runId);
    if (!queued) return undefined;
    queuedMoves.delete(runId);
    const { tab: to, nav, site } = queued;
    const from = turn.tabId();
    if (to === from) return undefined;
    if (isNoTab(to)) return detachLive(runId, from, turn);
    // A person's move that cannot be made is the person's to see (the log); a navigate's is the model's, which was told it went.
    const drop = (reason: "not-a-page" | "no-rebuild" | "no-adopt" | "stopped"): { note: string } | undefined => {
        recordRunLog(runId, { level: "warn", subsystem: "tab", kind: "move-dropped", reason, detail: { from, to, ...(nav ? { navigate: true } : {}) } });
        return nav ? { note: navDroppedNote(reason) } : undefined;
    };
    const tab = await tabNow(to);
    const url = tab?.url || "";
    if (!tab || !/^https?:/i.test(url)) return drop("not-a-page");
    const otherSite = (): undefined => { noteOtherSite(runId, from, to); tellDropped(from, runId); return undefined; };
    if (!onAskedSite(site, url)) return otherSite();
    const rebuild = turn.rebuild();
    if (!rebuild) return drop("no-rebuild");
    // The page a navigate's tab holds is judged before anything of the run reaches it, as a tab run's arrival is: a page
    // other than the one it named (a redirect, the page sending itself on) that a policy denies or asks about holds the
    // run, unadopted, until the person answers its card (sw-run-host.ts `passArrival`, `readoptHere`).
    // Privacy mode: a move the person asked for is judged by where it goes, which may take a run off a covered page; a
    // navigate's, the model's own, by the run (`runCovered`), checked here too for an arrival that holds the adopt.
    if (nav && await runCovered(runId, from)) { clearArrival(runId); return drop("no-adopt"); }
    const held = nav ? turn.arrived(url, nav.named) : false;
    // A navigate's tab is not pinned to a document: a site that redirects itself after it loads would drop every such move.
    // The arrival judge decides each page it lands on, and holds the run before anything of it is sent there.
    const r = held ? {} : await adoptOnTab(to, runId, rebuild, nav ? "run" : "destination", site, nav ? null : turn.stopped).catch((e) => ({ error: String((e as Error)?.message || e) }));
    // Stopped while the page took the tools: the run ends on the tab it is on, and the page lets them go.
    if (!nav && turn.stopped()) { letGo(to, runId, "documentId" in r ? r.documentId : undefined); return drop("stopped"); }
    if ("elsewhere" in r && r.elsewhere) return otherSite();
    if ("error" in r && r.error) { if (nav) clearArrival(runId); return drop("no-adopt"); }
    // The adopt is a wait the page can navigate in: asked again, and nothing awaited after it. The page that took the
    // tools lets them go.
    if (!nav) {
        const documentId = "documentId" in r ? r.documentId : undefined;
        const placed = await placedDocument(to, documentId, site);
        if (turn.stopped()) { letGo(to, runId, documentId); return drop("stopped"); }
        if (placed !== "here") { letGo(to, runId, documentId); return placed === "elsewhere" ? otherSite() : drop("no-adopt"); }
    }
    const pageInfo = "pageInfo" in r ? r.pageInfo : undefined;
    // Filed under the destination before its replay arrives: a first turn's `trackRun` wipes an idle tab's ring.
    trackRun(to, runId, rebuild);
    const left = turn.page();
    for (const event of moveReplay(runId, from, to)) toPageUi(to, { type: "ML_DEBUG_TO_PAGE", event }, replayTo(nav || !("documentId" in r) ? undefined : r.documentId));
    releaseRunTab(from, runId);
    // The old page's hold on the run goes (a run with no tab had none; a navigate's is the new page's); the cell re-arms
    // the turn's arrival judge on the new tab.
    if (!nav) clearArrival(runId);
    rekeyRunInbox(runId, to);
    const origin = new URL(url).origin;
    // A navigate's tab is granted nothing here: its card granted the page it named, and the arrival judge decides the rest.
    if (!nav) grantRunOrigin(runId, origin);
    // Held at its arrival: its origin is the run's only by the person's answer, never by having been landed on.
    const page = { ...(held ? {} : { origin }), url, title: tab.title || undefined };
    turn.onPage(page, !!nav);
    const snap = bgRuns.get(runId);
    if (snap) {
        placeOnTab(runId, snap, to, page);
    } else {
        // A first turn has no snapshot yet: its session row follows now all the same, so the page it left stops being
        // one recorded for it (`runCovered` reads the row) before its turn ends.
        onPlaced?.(runId, to, coveredNow(to) ? {} : { url, title: tab.title || undefined });
    }
    // Brought back to a tab it left, that tab is its own again. A first turn has no `bgRuns` entry yet: its turn's end
    // takes them from `firstTurnLeftTabs` (`keptOnRebuild`).
    // From no tab there is no tab it left (no-tab.ts).
    const leftTabs = [...((snap?.leftTabs ?? firstTurnLeftTabs.get(runId)) ?? []).filter((t) => t !== to), ...(isNoTab(from) ? [] : [from])];
    if (snap) snap.leftTabs = leftTabs;
    else firstTurnLeftTabs.set(runId, leftTabs);
    // The old page's registration of the run ends, as a turn's end ends it; nothing it answers is read.
    void delegateSend(from, { type: "RUN_TOOL_IN_PAGE", payload: { runId, finish: true } }, undefined, undefined, null).catch(() => null);
    const leftNote = { kind: "agent-note", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: MOVED_AWAY };
    toPageUi(from, { type: "ML_DEBUG_TO_PAGE", event: leftNote });
    relayDebugEvent(from, BY_WORKER, leftNote);
    void cancelPageTasks(runId);
    recordRunLog(runId, { subsystem: "tab", kind: "moved", ...(nav ? { reason: "navigate" } : {}), detail: { from, to, live: true } });
    // A run that had no tab has one now: its session row stops saying so.
    if (isNoTab(from)) void refreshTaskRow(runId);
    const dest = { url };
    return { note: nav ? navigatedNote(dest) : movedNote(left, dest), ...(pageInfo ? { pageInfo } : {}) };
}

/**
 * Apply a detach the person queued while this turn ran, at a step boundary ({@link applyLiveMove}'s no-tab half): nothing
 * is adopted; the turn's inbox and tab cell go to {@link NO_TAB}, the old page's registration ends, its hold and tab
 * tracking go, and the page-bound tasks are cancelled (ASYNC_CALLS.md, rule 4a). The release's deadline comes at the
 * turn's end (`rearmAfterTurn`), as for a run whose tab closed while its turn ran.
 * @returns the note for the model
 */
async function detachLive(runId: string, from: number, turn: LiveTurn): Promise<{ note: string }> {
    const left = turn.page();
    takeTabRing(runId, from);
    releaseRunTab(from, runId);
    clearArrival(runId);
    rekeyRunInbox(runId, NO_TAB);
    const snap = bgRuns.get(runId);
    const leftTabs = [...((snap?.leftTabs ?? firstTurnLeftTabs.get(runId)) ?? []).filter((t) => t !== from), from];
    if (snap) { snap.tabId = NO_TAB; snap.leftTabs = leftTabs; }
    else firstTurnLeftTabs.set(runId, leftTabs);
    void delegateSend(from, { type: "RUN_TOOL_IN_PAGE", payload: { runId, finish: true } }, undefined, undefined, null).catch(() => null);
    await tellLeftTab(from, runId);
    void cancelPageTasks(runId);
    recordRunLog(runId, { subsystem: "tab", kind: "no-tab", reason: "detached", detail: { wasTab: from, live: true } });
    onDetached?.(runId);
    void refreshTaskRow(runId);
    const navigate = !!turn.rebuild()?.toolNames.includes("navigate");
    return { note: detachedNote(left.url, navigate) };
}

/**
 * A move queued during a turn that ended before its next step boundary: made now, between turns, as {@link moveRun}
 * makes it. Called once the turn has settled.
 * @param runId the run
 */
export function moveAfterTurn(runId: string): void {
    const queued = queuedMoves.get(runId);
    if (queued) { const { until: _over, ...move } = queued; makeQueued(runId, move); }
}

/** How long a move the turn's end should have made waits for the messages on their way to the run. */
const HELD_MOVE_MS = 60_000;

/** What the person is told, where the run is shown, when messages held its queued move back too long. */
export const MOVE_HELD_TOO_LONG = "This session was not moved: messages were still being sent to it. Move it again.";

/** Whether nothing keeps a settled run from moving now. */
const movable = (runId: string): boolean => !runControllers.has(runId) && !runInboxes.has(runId) && !startingControllers.has(runId) && !heldForSend(runId);

/** Make a queued move of a run whose turn has ended. One refused only because a message is on its way goes back in the
 *  queue: the turn that message starts takes it at its first step boundary, or the end of the last hold makes it. */
function makeQueued(runId: string, move: QueuedMove): void {
    queuedMoves.delete(runId);
    const now = making.get(runId) ?? new Set<QueuedMove>();
    making.set(runId, now.add(move));
    const settled = (): void => { now.delete(move); if (!now.size) making.delete(runId); makeWaiting(runId); };
    const to = move.tab;
    // A detach queued in the turn's last model call (no step boundary after it) is a detach, not a move to a tab: moveRun
    // would look the sentinel up as a tab and refuse it, leaving the run on the tab the person was told it leaves.
    const made = isNoTab(to) ? detachRun(runId, true) : moveRun(runId, to, { ...(move.nav ? { nav: move.nav } : {}), site: move.site, again: true, over: () => !!move.replaced });
    void made.finally(settled).then((r) => {
        if (!("refused" in r) || move.replaced) return;
        if (r.refused === RUNNING) return requeue(runId, move);
        // Recorded already; no one waits on this answer, so it is said where the session still is.
        if (r.refused === MOVE_OTHER_SITE) { const on = bgRuns.get(runId)?.tabId; if (on !== undefined) tellDropped(on, runId); return; }
        recordRunLog(runId, { level: "warn", subsystem: "tab", kind: "move-dropped", reason: "after-turn", detail: { to } });
    }, () => recordRunLog(runId, { level: "warn", subsystem: "tab", kind: "move-dropped", reason: "after-turn", detail: { to } }));
}

/** The queued moves of a run being made: out of the queue, and not answered yet. */
const making = new Map<string, Set<QueuedMove>>();   // state: plumbing

/** A newer move or detach of the run was accepted: the older ones still being made are not made. */
function replaceMaking(runId: string): void { for (const move of making.get(runId) ?? []) move.replaced = true; }

/** Whether a move of a settled run waits for a message on its way, or is being made and may still have to. */
const moveWaits = (runId: string): boolean => queuedMoves.has(runId) || making.has(runId);

/** Put the person's newer move in the place of one that waits, with a deadline of its own. */
function replaceWaiting(runId: string, move: QueuedMove): void {
    queuedMoves.delete(runId);
    replaceMaking(runId);
    requeue(runId, move);
    recordRunLog(runId, { subsystem: "tab", kind: "move-queued", ...(isNoTab(move.tab) ? { reason: "detach" } : {}), detail: { to: move.tab } });
}

/** Put a move that could not be made yet in the queue again, every field kept, unless a newer one has its place. Its one
 *  deadline is set the first time and kept, so messages sent one after another cannot put the move off without end. */
function requeue(runId: string, move: QueuedMove): void {
    if (queuedMoves.has(runId)) return;
    // A live turn has it: that turn's step boundary or end makes it, whatever its deadline.
    if (runControllers.has(runId) || runInboxes.has(runId)) { queuedMoves.set(runId, move); return; }
    // A navigate's own waits as long as it takes: dropped, it would leave the run off the page the model was told it opened.
    const waiting: QueuedMove = { ...move, until: move.until ?? (move.nav ? Infinity : Date.now() + HELD_MOVE_MS) };
    if (Date.now() >= waiting.until!) return dropHeld(runId, move.tab);
    queuedMoves.set(runId, waiting);
    if (!move.nav) setTimeout(() => {
        // Made, replaced, or a live turn has it: that turn's step boundary or end makes it.
        if (queuedMoves.get(runId) !== waiting || runControllers.has(runId) || runInboxes.has(runId)) return;
        queuedMoves.delete(runId);
        // Asked for the tab the run is on by now: nothing was given up.
        if (bgRuns.get(runId)?.tabId !== move.tab) dropHeld(runId, move.tab);
    }, waiting.until! - Date.now());
    // The hold can have ended between the refusal and here.
    makeWaiting(runId);
}

let onHeldDropped: ((runId: string, text: string) => void) | null = null;   // state: plumbing
/** Set what says a line on a run, wherever it is shown: its card, its panel, and the chat page for a run with no tab. */
export function setOnHeldDropped(f: ((runId: string, text: string) => void) | null): void { onHeldDropped = f; }

/** Give up a move that messages held back past its deadline, and say so where the run is shown. */
function dropHeld(runId: string, to: number): void {
    recordRunLog(runId, { level: "warn", subsystem: "tab", kind: "move-dropped", reason: "held", detail: { to } });
    onHeldDropped?.(runId, MOVE_HELD_TOO_LONG);
}

/** Make the move that waits, once nothing holds the run and no older move of it is being made. */
function makeWaiting(runId: string): void {
    const waiting = queuedMoves.get(runId);
    if (waiting?.until !== undefined && !making.has(runId) && movable(runId)) makeQueued(runId, waiting);
}

onHoldEnded(makeWaiting);
