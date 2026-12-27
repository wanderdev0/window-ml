// sw-debug.ts — the DevTools panel's copy of the page's debug stream: one ring buffer per inspected tab,
// fanned out to every panel connected to it. The in-page overlay is mounted the whole time and needs none of
// this; a panel opened mid-run does, which is what the buffer is for.

import { eventSession } from "../event-admission";
import { PAGE_KEY_PREFIX, pageSessionKeyCached } from "../session/page-session-key";
import { activeRuns, tabHasBgRun } from "./sw-runs";
import { isNoTab } from "./no-tab";
import { forEventEgress } from "./sw-scrub";

// The in-page overlay receives __mlDebug via window-messages; a DevTools panel can't, so
// the content-script shell also forwards each event here (ML_DEBUG_EVENT). We buffer per
// inspected tab — a panel opened mid-run replays what it missed (the overlay never needs
// this, it's always mounted) — and fan out to any connected panel for that tab.
const devtoolsPorts = new Map<number, Set<chrome.runtime.Port>>();

/** Who wrote a ring entry, stamped when it enters: a page (the frame's origin as the browser stamped the message,
 *  {@link UNMATCHED_ORIGIN} when it had none usable), or the worker. */
export type DebugWriter = { page: string } | { worker: true };

/** The worker's stamp. */
export const BY_WORKER: DebugWriter = Object.freeze({ worker: true as const });

/** The stamp of a page message whose sender had no usable origin (absent, or opaque "null"): no reader's origin equals it. */
export const UNMATCHED_ORIGIN = "";

/** One ring entry: the event as buffered, and who wrote it. A reader unwraps it; the stamp leaves the worker for no one.
 *  `deleted` on a page's own entry whose session the person deleted: only that page's dump still reads it. */
export interface DebugEntry { event: unknown; by: DebugWriter; deleted?: true }

/** Each inspected tab's replay ring: the debug events a DevTools panel would have missed by opening mid-run, each with
 *  who wrote it. In worker memory only. */
export const debugBuffer = new Map<number, DebugEntry[]>();

/**
 * The stamp for an event a page sent: the sending frame's origin, as the browser stamped it on the message.
 * @param origin `sender.origin`
 * @returns the page stamp, matching no reader when the origin is absent or opaque
 */
export function pageWriter(origin: unknown): DebugWriter {
    return { page: usableOrigin(origin) ?? UNMATCHED_ORIGIN };
}

/** An origin a stamp or a reader may use: a non-empty string other than the opaque "null". */
function usableOrigin(origin: unknown): string | undefined {
    return typeof origin === "string" && origin !== "" && origin !== "null" ? origin : undefined;
}

/** Who is asking for a tab's ring from a page: the tab and the asking frame's origin (`sender.origin`). */
export interface PageReader { tabId: number; origin: unknown }

/** What {@link pageMayRead} needs to judge a worker-written entry at answer time. */
export interface WorkerEntryFacts {
    /** The entry's session hash, or undefined when it names none. */
    hash: string | undefined;
    /** The live page-built record for that hash, or undefined when there is none (or it could not be read). */
    builder: { tabId: number; origin: string } | undefined;
    /** Whether the hash is a run the worker built, now. */
    workerRun: boolean;
}

/**
 * Whether a page may read one ring entry. A page reads what a frame of its own origin wrote, and what the worker wrote
 * for a session that a page of its origin built on its tab, judged from the live page-built record. Anything else,
 * an entry with no stamp included, is not the page's.
 * @param entry the ring entry
 * @param reader the asking tab and frame origin
 * @param worker the facts for a worker-written entry; consulted only for one
 * @returns true when the page may read it
 */
export function pageMayRead(entry: unknown, reader: PageReader, worker: (event: unknown) => WorkerEntryFacts): boolean {
    const origin = usableOrigin(reader.origin);
    if (origin === undefined) return false;
    const by = (entry as DebugEntry | null)?.by as Partial<{ page: unknown; worker: unknown }> | undefined;
    if (!by || typeof by !== "object") return false;
    if (typeof by.page === "string") return by.page === origin;
    if (by.worker !== true) return false;
    const f = worker((entry as DebugEntry).event);
    return f.hash !== undefined && !f.workerRun && f.builder !== undefined && f.builder.tabId === reader.tabId && f.builder.origin === origin;
}

/**
 * A tab's ring as the events alone, for a surface of the extension's own (the DevTools panel, the side panel).
 * @param tabId the inspected tab
 * @returns the buffered events, oldest first
 */
export function ringEvents(tabId: number): unknown[] {
    return (debugBuffer.get(tabId) || []).filter((e) => !e.deleted).map((e) => forEventEgress(e.event));
}

/**
 * Take a session the person deleted out of every tab's ring, so a panel opened later is not replayed it. What the worker
 * wrote is dropped; what a page wrote is only marked, since the page's own dump (`ml.__events()`) keeps its own events.
 * @param key the session's id as the index holds it: a run's hash, or a page's own session under its origin's key
 */
export async function forgetInRings(key: string): Promise<void> {
    for (const [tabId, ring] of debugBuffer) {
        // A copy: an event relayed while a key is computed drops the oldest entry of a full ring, which would skip one here.
        for (const e of [...ring]) {
            if (!("page" in e.by)) continue;
            const hash = eventSession(e.event);
            if (hash === undefined) continue;
            if (hash === key || (key.startsWith(PAGE_KEY_PREFIX) && await pageSessionKeyCached(e.by.page, hash) === key)) e.deleted = true;
        }
        // Read again: an event may have come in, or the ring been dropped, while a key was computed.
        const now = debugBuffer.get(tabId);
        if (now) debugBuffer.set(tabId, now.filter((e) => "page" in e.by || eventSession(e.event) !== key));
    }
}

const DEBUG_BUFFER_CAP = 500;   // drop-oldest ring; screenshots are big, so keep it modest

/** Debug events that carry ACCUMULATED state for one step — the reducer REPLACES with each, never appends — so only the
 *  newest per session and step means anything in a replay. */
const COALESCED_DEBUG_KINDS = new Set(["agent-stream", "agent-turn"]);

/**
 * Buffer one debug event for an inspected tab and push it to every DevTools panel connected to that tab.
 * @param tabId the inspected tab
 * @param by who wrote it: {@link pageWriter} for a page's message, {@link BY_WORKER} for the worker's own
 * @param event what a connected panel is sent now
 * @param buffered what the ring keeps, when it differs: a step whose waiting ask's raw facts only a live card may show
 *  is kept as its scrubbed copy (sw-asks.ts), so a panel opened later, or after the ask settled, replays none
 */
export function relayDebugEvent(tabId: number, by: DebugWriter, event: unknown, buffered: unknown = event): void {
    if (isNoTab(tabId)) return;   // no tab, so no DevTools panel of a tab to relay to, and no ring every such run would share
    let buf = debugBuffer.get(tabId);
    if (!buf) { buf = []; debugBuffer.set(tabId, buf); }
    // COALESCE the live deltas. A streamed turn sends one every ~100 ms, and in a 500-event ring they pushed out the
    // run's own `agent` start: a DevTools panel opened late had no session to put the steps in, and `ml.__events()`
    // dumped 450 stream deltas and no run. Each carries everything so far, so the newest replaces the last.
    const ev = event as { kind?: string; step?: number; session?: { hash?: string } } | null;
    if (ev?.kind && COALESCED_DEBUG_KINDS.has(ev.kind)) {
        for (let i = buf.length - 1; i >= 0; i--) {
            const o = buf[i].event as { kind?: string; step?: number; session?: { hash?: string } } | null;
            if (o?.kind === ev.kind && o.step === ev.step && o.session?.hash === ev.session?.hash) { buf.splice(i, 1); break; }
        }
    }
    buf.push({ event: buffered, by });
    if (buf.length > DEBUG_BUFFER_CAP) buf.splice(0, buf.length - DEBUG_BUFFER_CAP);
    const ports = devtoolsPorts.get(tabId);
    if (ports) for (const p of ports) { try { p.postMessage({ __mlDebug: event }); } catch { /* port closing */ } }
}

/**
 * Post one event to a tab's open DevTools and side panels only: kept in no ring, so no replay hands it on and a panel
 * that connects later gets the state from {@link setFeedInitEvents}'s reader instead (an `agent-crashed`).
 * @param tabId the tab
 * @param event the event
 */
export function postToFeedPorts(tabId: number, event: unknown): void {
    const ports = devtoolsPorts.get(tabId);
    if (ports) for (const p of ports) { try { p.postMessage({ __mlDebug: event }); } catch { /* port closing */ } }
}

let feedInitEvents: ((tabId: number) => unknown[]) | null = null;   // state: plumbing

/**
 * Set what a panel connecting to a tab is sent after the ring's replay: events built from state held elsewhere (the
 * session rows' `crashed`, sw-crash-rows.ts), never kept in the ring.
 * @param f the reader, or null
 */
export function setFeedInitEvents(f: ((tabId: number) => unknown[]) | null): void { feedInitEvents = f; }

// A fresh page mount (shell remount → ML_DEBUG_RESET) clears the buffer AND tells any
// connected panel to drop its stale sessions — the panel's app outlives a page reload, so
// without this it keeps the prior load's data while new events pile on under it.
export function resetDebug(tabId: number): void {
    // A cross-page run's shell remounts on the new page and fires ML_DEBUG_RESET — but the run may STILL be
    // live (activeRuns) OR resumable (bgRuns: completed-but-follow-up-able, or INTERRUPTED by an SW restart —
    // e.g. a mid-run site-access grant that cycled the worker). In any of those the session is on disk / in
    // bgRuns and about to recover, so keep its history: a late CS injection's reset must NOT drop the panel/HUD
    // session out from under a run that's coming back (the reported "the session vanished after I granted the
    // site" bug). Only a tab with NO run at all clears.
    if (activeRuns.has(tabId) || tabHasBgRun(tabId)) return;
    debugBuffer.delete(tabId);
    const ports = devtoolsPorts.get(tabId);
    if (ports) for (const p of ports) { try { p.postMessage({ reset: true }); } catch { /* port closing */ } }
}

/** The ports that take a tab's debug feed, each with the message that names its tab: the DevTools panel, and the side
 *  panel of a hidden page (sw-side-panel.ts), which only an extension page may open. */
const FEED_INIT: Record<string, string> = { "ml-devtools": "ml-devtools-init", "ml-sidepanel": "ml-sidepanel-init" };   // state: fixed

/** Whether a port's sender is all ours: one of the extension's pages that is either in no tab (the DevTools panel, whose
 *  port carries none, measured; the side panel) or the top document of its tab. Our page framed into a web page is
 *  not: its tab is the web page's. */
function ownSender(sender: chrome.runtime.MessageSender | undefined): boolean {
    const ours = chrome.runtime.getURL("");
    if (!(typeof sender?.url === "string" && sender.url.startsWith(ours))) return false;
    return !sender.tab || (typeof sender.tab.url === "string" && sender.tab.url.startsWith(ours));
}

/** Serve one `ml-devtools` or `ml-sidepanel` port: register it against the tab it says it shows, replay that tab's
 *  buffer so a panel opened mid-run catches up, and unregister on disconnect. A port that names no tab gets nothing.
 *  Either feed carries a run's prompts and tool results, so another sender's port is closed unread (SITE_PRESENCE gap 6);
 *  the side panel's is further held to no tab at all. */
export function serveDevtoolsPort(port: chrome.runtime.Port): void {
    const init = FEED_INIT[port.name];
    if (!init) return;
    if (!ownSender(port.sender) || (port.name === "ml-sidepanel" && port.sender?.tab)) { port.disconnect(); return; }
    let tabId: number | null = null;
    port.onMessage.addListener((msg: any) => {
        if (msg?.type === init && typeof msg.tabId === "number" && tabId == null) {
            const tid: number = msg.tabId;   // const local: TS narrows it (a captured `let` wouldn't)
            tabId = tid;
            let set = devtoolsPorts.get(tid);
            if (!set) { set = new Set(); devtoolsPorts.set(tid, set); }
            set.add(port);
            port.postMessage({ replay: ringEvents(tid) });   // catch a late-opened panel up
            for (const ev of feedInitEvents?.(tid) ?? []) { try { port.postMessage({ __mlDebug: ev }); } catch { /* port closing */ } }
        }
    });
    port.onDisconnect.addListener(() => {
        const tid = tabId;
        if (tid == null) return;
        const set = devtoolsPorts.get(tid);
        if (set) { set.delete(port); if (!set.size) devtoolsPorts.delete(tid); }
    });
}
