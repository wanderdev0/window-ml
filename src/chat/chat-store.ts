// THE CHAT CORE'S CLIENT STORE: everything the chat page knows, fed by exactly one `SessionHost`.
//
// - The runtimes and the host's own connection status, as the host reports them.
// - The session INDEX (one `SessionSummary` per session, keyed `runtime:hash`), which is what the list renders. A
//   snapshot replaces everything held for its runtime; upserts and removes change one row.
// - The OPEN session's events, applied by the stream rules (session-feed.ts) and reduced by the one reducer every
//   surface uses (`onDebug`, keyed by runtime), into the same `sessionMap` the shared session views render. There is
//   no second event format and no second reducer: the chat page's transcript is the panel's transcript.
//
// No `chrome` and no DOM: the local host, the hub host and the fake host all come through here unchanged.
import { readWholeFile, type Downloaded } from "./file-download";
import { batch, signal, type ReadonlySignal } from "@preact/signals";
import type { Command, CommandError, CommandResult, FilesListing, SessionAttachments, HostStatus, RuntimeId, RuntimeInfo, SendOptions, SessionHost, SessionId, SessionIndexUpdate, SessionKey, SessionSummary, Unsubscribe } from "../session/session-host";
import { takeAttachments } from "../sidebar/session-attachments";
import { parseSessionKey, sessionKey } from "../session/session-host";
import { FilesRoots } from "./files-roots";
import { awaitingStart, batchReduce, forgetSessionReduced, onDebug, titleTried } from "../sidebar/debug-reducer";
import { rev, sessionMap, view } from "../sidebar/store";
import { forgetUntakenAnswers } from "../sidebar/ui-kit";
import { SessionFeed } from "./session-feed";
import type { CachedSession, EventCache } from "./event-cache";

/** How long an open waits for the phone's copy of a session before opening it the ordinary way. */
const CACHE_LOAD_MS = 1500;

/** How long a fresh subscription may go without `backfilled` before its transcript is drawn anyway. */
const LOADED_CEILING_MS = 4000;

/** How long a fresh subscription may hear nothing at all before the page says it is waiting for the runtime: the same
 *  beat after which a transcript that had begun would be drawn anyway. */
export const WAIT_SLOW_MS = LOADED_CEILING_MS;
/** How long a fresh subscription may hear nothing at all before the page says the runtime has not answered, and offers to ask again. */
export const WAIT_SILENT_MS = 15_000;

/** How long an opened session has heard nothing from its runtime: `slow` past {@link WAIT_SLOW_MS}, `silent` past {@link WAIT_SILENT_MS}. */
export type Waiting = "slow" | "silent";
import { speaksOurContract } from "./grants";
import type { MlDebugEvent } from "../contract/contract-debug";
import { WHOLE_REFUSALS } from "../session/turn-refused";

/** A short message the page shows and then lets go of: a command that failed, a session that was deleted. The text
 *  may carry a runtime's message, so it renders as text. */
export interface Notice { id: number; text: string; tone: "error" | "info" }

/** What a failed command's code means to the person who pressed the button. */
const FAILURE: Record<CommandError["code"], string> = {
    unsupported: "Not offered by this runtime",
    forbidden: "Not allowed from this device",
    "not-found": "No longer there",
    invalid: "Not accepted",
    conflict: "Not possible right now",
    unavailable: "The runtime is unreachable",
    aborted: "Cancelled",
    failed: "Failed",
};

/**
 * The one sentence a failed command is told in: what the page's notice says, and an approval card whose answer was
 * refused (host-services.ts).
 * @param error the command's failure
 * @returns the sentence, or null for a command abandoned, which says nothing
 */
export function failureText({ code, message }: CommandError): string | null {
    if (code === "aborted") return null;
    // A whole sentence of ours stands alone. Only the exact text: a runtime's own message keeps what its code means.
    const bare = code === "conflict" && message !== undefined && WHOLE_REFUSALS.has(message);
    return bare ? message : `${FAILURE[code as keyof typeof FAILURE] ?? "Failed"}${message ? `: ${message}` : ""}`;
}

/** The tone of a failed command's notice. A command the runtime answered and did not do is an ordinary refusal, told in the plain note; red is for what broke, cannot be reached or is not allowed. */
const FAILURE_TONE: Record<CommandError["code"], Notice["tone"]> = {
    conflict: "info", unsupported: "info", "not-found": "info", invalid: "info",
    failed: "error", unavailable: "error", forbidden: "error", aborted: "error",
};

let noticeSeq = 0;
/** How many pages the store fetches on its own to find a session's start, before leaving it to the reader. */
const AUTO_PAGES = 5;

/** Where an open session's transcript begins in its history, and whether an older page can be asked for. */
export interface EarlierState {
    /** the history position of the oldest event held; what `session.backfill` is asked to page back from */
    from: number;
    /** an older page exists on the runtime */
    more: boolean;
    /** older events no longer exist on the runtime: a different sentence from `more`, never drawn like it */
    truncated: boolean;
    loading: boolean;
    /** the runtime's message when the last page failed; shown where the page would have been, not as a notice */
    error?: string;
}

/** What a `reset` sends for a session that is on screen, held until its `backfilled` (`ChatStore.holding`). */
interface Rebuild {
    events: { pos?: number; event: MlDebugEvent }[];
    /** the ceilings for a `backfilled` that never comes: a silence after the last event, and a bound from the first */
    quiet?: ReturnType<typeof setTimeout>;
    latest?: ReturnType<typeof setTimeout>;
}

/** The client store over one host. Create it, then `start()`; `open(key)` subscribes to one session's events. */
export class ChatStore {
    private readonly _status = signal<HostStatus>({ state: "connecting" });
    private readonly _runtimes = signal<RuntimeInfo[]>([]);
    private readonly _index = signal<ReadonlyMap<SessionKey, SessionSummary>>(new Map());
    private readonly _truncated = signal<ReadonlySet<SessionKey>>(new Set());
    private readonly _earlier = signal<ReadonlyMap<SessionKey, EarlierState>>(new Map());
    private readonly _loaded = signal<ReadonlySet<SessionKey>>(new Set());
    private readonly _backfilled = signal<SessionKey | null>(null);   // state: plumbing
    // state: ui — sessions whose history arrived without forming a session to draw; cleared by an event that forms one
    private readonly _empty = signal<ReadonlySet<SessionKey>>(new Set());
    // state: ui — how long the open session's fresh subscription has heard nothing; cleared by anything it hears
    private readonly _waiting = signal<ReadonlyMap<SessionKey, Waiting>>(new Map());
    // state: plumbing — the timers that set `_waiting` for the subscription now open
    private waitTimers: ReturnType<typeof setTimeout>[] = [];
    /**
     * The raw events applied for a session that can still page back, oldest first. Paging REPLAYS rather than
     * prepending: the reduced session is cleared and the older page and these are applied again in history order, so
     * the transcript is the one the runtime's own order produces, whatever the reducer assumes about order. Held only
     * while there is something to page to; the strings are the same objects the reducer keeps, not copies.
     */
    private readonly applied = new Map<SessionKey, { pos?: number; event: MlDebugEvent }[]>();

    /**
     * Sessions on screen whose history is being sent again (`reset`). The old transcript stays drawn, what arrives is
     * held here, and `backfilled` swaps one for the other in one pass, so a view with the same key stays mounted: an
     * open step stays open and the reader keeps their place.
     */
    // state: plumbing — one rebuild's events, gone at the swap or with the subscription
    private readonly holding = new Map<SessionKey, Rebuild>();

    /**
     * Sessions whose pages are being fetched WITHOUT being reduced yet (`loadEarlier({ defer: true })`): the pages
     * themselves, newest-fetched first, and where the held history began when it started.
     *
     * The feed and epoch are the check that what finally gets replayed is still the history it was fetched for: a
     * reset or a re-subscribe in between makes it a different one, and replaying these over it would append every
     * answer and user message a second time.
     */
    private readonly deferred = new Map<SessionKey, { feed: SessionFeed; epoch: string; from: number; oldest: number; pages: { pos?: number; event: MlDebugEvent }[][] }>();
    /** How many files each session holds, as the root `files.list` last said (`count`); absent until asked, and after a
     *  runtime that answered `unsupported`: the session menu offers Files only for a session with an entry. */
    private readonly _filesCount = signal<ReadonlyMap<SessionKey, NonNullable<FilesListing["count"]>>>(new Map());
    /** Each session's held and deleted attached files, from the same root answer as its count (`takeAttachments`). */
    private readonly _attachments = signal<ReadonlyMap<string, SessionAttachments>>(new Map());   // state: cache
    /** Sessions whose root count is being asked now, and those that changed again meanwhile (asked once more after). */
    private readonly countAsking = new Map<SessionKey, boolean>();
    /** The folders on disk each session may show: names out, tokens kept in (files-roots.ts). */
    private readonly roots = new FilesRoots((key) => this.askRoot(key), (key, name) => { for (const f of [...this.rootListeners]) f(key, name); });   // state: plumbing — its own maps say
    private readonly rootListeners = new Set<(key: SessionKey, name: string) => void>();   // state: plumbing — the panels open now
    private readonly filesListeners = new Set<(key: SessionKey, change: { dirs?: string[] }) => void>();
    /** notices to show, oldest first */
    readonly notices = signal<Notice[]>([]);
    /** the session whose events are subscribed, if any */
    readonly openKey = signal<SessionKey | null>(null);

    private feeds = new Map<SessionKey, SessionFeed>();
    private offs: Unsubscribe[] = [];
    private eventsOff: Unsubscribe | null = null;

    /**
     * What the phone keeps of a session past this launch (event-cache.ts), and, per session, the events the SUBSCRIPTION
     * delivered in history order with where that history began. Kept apart from `applied`, which a page of older events
     * rewrites: a copy saved from it would claim a history the saved position does not start at. Only with a cache.
     */
    private readonly cache: EventCache | null;
    private readonly seen = new Map<SessionKey, { events: { pos?: number; event: MlDebugEvent }[]; earlier: { from: number } | null; truncated: boolean }>();
    private readonly saving = new Map<SessionKey, ReturnType<typeof setTimeout>>();
    /** What this client can show (`clientUi`, platform.ts), stamped on every message it sends; set by whoever knows the
     *  platform (`ChatApp`, the phone app's embed). Null sends none, as an older client would. */
    ui: readonly string[] | null = null;

    constructor(readonly host: SessionHost, opts: { cache?: EventCache } = {}) {
        this.cache = opts.cache ?? null;
    }

    get status(): ReadonlySignal<HostStatus> { return this._status; }
    get runtimes(): ReadonlySignal<RuntimeInfo[]> { return this._runtimes; }
    /** Is this runtime the one this client runs in (its host's answer, `SessionHost.isLocal`)? */
    isLocal(runtime: RuntimeId): boolean { return this.host.isLocal?.(runtime) ?? false; }
    get index(): ReadonlySignal<ReadonlyMap<SessionKey, SessionSummary>> { return this._index; }
    /** sessions whose runtime no longer holds their oldest events */
    get truncated(): ReadonlySignal<ReadonlySet<SessionKey>> { return this._truncated; }
    /**
     * Sessions whose history has finished arriving: the host said `backfilled` (or a copy was replayed, or the store
     * already held it). A transcript drawn before this lands event by event as they come, which on a reload is a page
     * of turns appearing one after another with the scroll position jumping under them; the page waits for this and
     * draws the session once.
     */
    get loaded(): ReadonlySignal<ReadonlySet<SessionKey>> { return this._loaded; }
    /** The open session once its subscription has said `backfilled`: what the runtime holds of it is here. */
    get backfilled(): ReadonlySignal<SessionKey | null> { return this._backfilled; }
    /**
     * Sessions whose history has finished arriving (`backfilled`) without any of it forming a session the transcript can
     * draw: a run whose first event never reached its runtime's index, so all it holds is a result with no turn to put
     * it in. The page says so instead of "Loading…" for good. An event that forms the session takes it out again.
     */
    get empty(): ReadonlySignal<ReadonlySet<SessionKey>> { return this._empty; }
    /**
     * The open session, when its fresh subscription has heard NOTHING from its runtime for a while: not an event, not
     * `backfilled`, not even an empty one. A resume (the store or the phone's copy already holds the session) never waits:
     * there is a transcript to show. Anything the subscription hears clears it.
     */
    get waiting(): ReadonlySignal<ReadonlyMap<SessionKey, Waiting>> { return this._waiting; }
    /** The names of the folders on disk each session's files panel may show. */
    get filesRoots(): ReadonlySignal<ReadonlyMap<SessionKey, readonly string[]>> { return this.roots.names; }
    /** The session's file count, as the runtime last reported it (`files.list`'s root answer). */
    get filesCount(): ReadonlySignal<ReadonlyMap<SessionKey, NonNullable<FilesListing["count"]>>> { return this._filesCount; }
    /** The session's held and deleted attached files, as the runtime last reported them; absent: not known. */
    get attachments(): ReadonlySignal<ReadonlyMap<string, SessionAttachments>> { return this._attachments; }
    /** Where each open session's transcript begins, for one that could page back. Absent: nothing to page. */
    get earlier(): ReadonlySignal<ReadonlyMap<SessionKey, EarlierState>> { return this._earlier; }

    /** Subscribe to the host's status, runtimes and index. */
    start(): void {
        this.offs.push(
            this.host.status((s) => { this._status.value = s; }),
            this.host.runtimes((list) => { this._runtimes.value = list; }),
            this.host.sessions((u) => this.applyIndex(u)),
        );
    }

    dispose(): void {
        this.close();
        this.roots.clear();
        for (const off of this.offs.splice(0)) off();
    }

    /** A runtime by id. */
    runtime(id: RuntimeId): RuntimeInfo | undefined {
        return this._runtimes.value.find((r) => r.id === id);
    }

    /** Subscribe to one session's events (and stop following the previous one). Resumes from what this store already
     *  applied for it, so reopening a session sends only what is new. */
    open(key: SessionKey): void {
        if (this.openKey.value === key && this.eventsOff) return;
        this.close();
        const id = parseSessionKey(key);
        if (!id) return;
        this.openKey.value = key;
        void this.refreshFilesCount(key);
        const feed = this.feeds.get(key);
        // Not seen this launch, and there is a cache: replay what the phone kept, THEN subscribe from where it left off.
        if (!feed && this.cache) { void this.openFromCache(key, id); return; }
        this.subscribe(key, id, feed ?? this.newFeed(key, id));
    }

    /** A fresh feed for a session, remembered so a reopen this launch resumes from it. */
    private newFeed(key: SessionKey, id: SessionId): SessionFeed {
        const f = new SessionFeed(id);
        this.feeds.set(key, f);
        return f;
    }

    /**
     * Open a session from the phone's copy of it, then subscribe from the copy's position. With no copy, or one that
     * does not read, it is an ordinary open. A different session opened while the copy loads wins: the copy is dropped
     * unread rather than drawn under the wrong session.
     */
    private async openFromCache(key: SessionKey, id: SessionId): Promise<void> {
        // A cache is an optimisation: one that does not answer promptly is treated as empty rather than holding the
        // session on "Loading…" (the page outside the app, where nothing answers the store, waited 15 s for its timeout).
        let c: CachedSession | null = null;
        try {
            c = await Promise.race([this.cache!.load(key), new Promise<null>((r) => setTimeout(() => r(null), CACHE_LOAD_MS))]);
        } catch { c = null; }
        if (this.openKey.value !== key || this.eventsOff || this.feeds.has(key)) return;
        if (!c) { this.subscribe(key, id, this.newFeed(key, id)); return; }
        const f = SessionFeed.restore(id, c.feed);
        this.feeds.set(key, f);
        for (const e of c.events) this.reduce(id.runtime, e.event);
        this.seen.set(key, { events: [...c.events], earlier: c.earlier, truncated: c.truncated });
        if (c.earlier) {
            this.applied.set(key, [...c.events]);
            this.setEarlier(key, { from: c.earlier.from, more: true, truncated: false, loading: false });
        }
        this.setTruncated(key, c.truncated);
        this.setLoaded(key, true);
        this.subscribe(key, id, f);
    }

    /** Keep a session's copy a moment after it last changed, rather than on every event of a streaming run. */
    private saveSoon(key: SessionKey): void {
        if (!this.cache) return;
        clearTimeout(this.saving.get(key));
        this.saving.set(key, setTimeout(() => {
            this.saving.delete(key);
            const feed = this.feeds.get(key)?.snapshot();
            const s = this.seen.get(key);
            if (!feed || !s) return;
            // The SUMMARY rides along, from the index this store already keeps: the phone's copy is an archive entry
            // (summary, history, events), not a bag of events, so it reads back through the same reader the
            // extension's archive uses instead of needing to be rebuilt into one.
            const summary = this._index.value.get(key);
            void this.cache!.save({ v: 1, key, feed, events: s.events, earlier: s.earlier, truncated: s.truncated, ...(summary ? { summary } : {}) }).catch(() => undefined);
        }, 800));
    }

    /** Subscribe to a session's events through its feed, resuming from the feed's position when it has one. */
    private subscribe(key: SessionKey, id: SessionId, f: SessionFeed): void {
        const since = f.position;
        this._backfilled.value = null;
        // A resume adds to a transcript already held, so there is nothing to wait for. A fresh subscription waits for
        // `backfilled`, with a ceiling: a host that never sends one must not leave the session on "Loading…".
        if (since) this.setLoaded(key, true);
        else setTimeout(() => { if (this.openKey.value === key && sessionMap.has(key)) this.setLoaded(key, true); }, LOADED_CEILING_MS);
        // Nothing heard at all is a different matter from no `backfilled`: the page has nothing to draw, so it says so.
        let heard = !!since;
        if (!heard) this.waitTimers.push(
            setTimeout(() => { if (!heard && this.openKey.value === key) this.setWaiting(key, "slow"); }, WAIT_SLOW_MS),
            setTimeout(() => { if (!heard && this.openKey.value === key) this.setWaiting(key, "silent"); }, WAIT_SILENT_MS));
        if (this.cache && !this.seen.has(key)) this.seen.set(key, { events: [], earlier: null, truncated: false });
        // A fresh subscription collects from its first event: `backfilled`, which says whether paging is possible,
        // arrives after the events it would have to replay. A resume adds to what is already held, if anything.
        if (!since) this.applied.set(key, []);
        this.eventsOff = this.host.events(id, (msg) => {
            if (!heard) { heard = true; this.stopWaiting(key); }
            const act = f.handle(msg);
            switch (act.type) {
                case "apply": {
                    const held = this.holding.get(key);
                    if (held) {
                        held.events.push({ pos: act.pos, event: act.event });
                        this.holdCeiling(key, id.runtime, held);
                        break;
                    }
                    this.reduce(id.runtime, act.event);
                    if (sessionMap.has(key)) this.setEmpty(key, false);
                    this.applied.get(key)?.push({ pos: act.pos, event: act.event });
                    this.seen.get(key)?.events.push({ pos: act.pos, event: act.event });
                    this.saveSoon(key);
                    break;
                }
                case "reset":
                    // What follows replaces the history: not all here until the next `backfilled`.
                    this._backfilled.value = null;
                    this.setEmpty(key, false);
                    // On screen: keep drawing it until the new history is all here ({@link swap}). A second `reset`
                    // drops what the first one sent.
                    if (this.holding.has(key) || (sessionMap.has(key) && this._loaded.value.has(key))) {
                        this.dropHeld(key);
                        this.holding.set(key, { events: [] });
                        // A copy saved now would pair the old history with the new one's position.
                        clearTimeout(this.saving.get(key));
                        this.saving.delete(key);
                        break;
                    }
                    this.setLoaded(key, false);
                    this.forgetReduced(key);
                    this.applied.set(key, []);
                    this.setEarlier(key, null);
                    // The history the copy held is not this one any more: start the copy over with what follows.
                    if (this.seen.has(key)) this.seen.set(key, { events: [], earlier: null, truncated: false });
                    break;
                case "backfilled": batch(() => {
                    const held = this.holding.get(key);
                    // Nothing was sent to replace what is shown with, and older history is gone (the runtime lost it
                    // between the `reset` and now): keep what is shown, as for any lost history.
                    if (held && !held.events.length && act.truncated) {
                        this.dropHeld(key);
                        this.applied.delete(key);
                        this.setEarlier(key, null);
                    } else if (held) this.swap(key, id.runtime);
                    this.setLoaded(key, true);
                    this._backfilled.value = key;
                    this.setEmpty(key, !sessionMap.has(key));
                    this.setTruncated(key, act.truncated);
                    const s = this.seen.get(key);
                    if (s) {
                        s.truncated = act.truncated;
                        // Where the SUBSCRIPTION's history began: never moved by a later page of older events.
                        if (act.from != null) s.earlier = act.from > 0 ? { from: act.from } : null;
                        this.saveSoon(key);
                    }
                    // A position greater than 0 is something to page to; 0 or none is not, and the events kept for a
                    // replay would only cost memory.
                    if (act.from != null && act.from > 0) {
                        if (!this.applied.has(key)) this.applied.set(key, []);
                        this.setEarlier(key, { from: act.from, more: true, truncated: false, loading: false });
                        void this.untilStart(key);
                    } else if (act.from === 0 || !this._earlier.value.has(key)) {
                        // A resume carries no position and keeps what an earlier page established.
                        this.applied.delete(key);
                        this.setEarlier(key, null);
                    }
                }); break;
                case "gone":
                    this.setLoaded(key, false);
                    this.setEmpty(key, false);
                    this.removeSession(key, true);
                    this.seen.delete(key);
                    void this.cache?.drop(key).catch(() => undefined);
                    break;
                case "files-changed":
                    this.filesChanged(key, act.dirs ? { dirs: act.dirs } : {});
                    break;
                case "drop":
                    break;
            }
        }, since ? { since } : undefined);
    }

    /** Forget every session the phone kept: joining or leaving an account must not replay the last one's sessions. */
    async forgetCache(): Promise<void> {
        this.seen.clear();
        for (const t of this.saving.values()) clearTimeout(t);
        this.saving.clear();
        await this.cache?.clear();
    }

    /**
     * Load the page of events before the oldest one held, for a session whose transcript does not reach its start.
     * One at a time: a second call while one loads does nothing. A failure is recorded on the session's
     * {@link EarlierState} rather than raised as a notice, since it is shown where the page would have been.
     *
     * `defer` fetches the page WITHOUT reducing it, for a caller that is going to ask for many in a row (an export
     * pulling a session back to its start, `pull-history.ts`). Each page is reduced by replaying everything held,
     * which is the right cost for one page and the wrong one for six hundred: it makes a full pull quadratic, and a
     * pull of 25,600 events spent 5.3 seconds of CPU here. Deferring makes the replay happen once.
     *
     * {@link applyEarlier} is what ends it, and the caller must reach it on every path — a session left deferred
     * shows the tail it had before the pull, with the rest fetched and invisible.
     */
    async loadEarlier(key: SessionKey, opts?: { defer?: boolean }): Promise<void> {
        await this.page(key, opts);
        // Asked again by a reader whose runtime could not be reached when the session was opened.
        if (!opts?.defer && awaitingStart(key)) await this.askStart(key);
    }

    /** One page, for {@link loadEarlier} and for {@link untilStart}, which has asked for the start already. */
    private async page(key: SessionKey, opts?: { defer?: boolean }): Promise<void> {
        const at = this._earlier.value.get(key);
        const feed = this.feeds.get(key);
        const id = parseSessionKey(key);
        // Not during a rebuild: `from` is a position in the history being replaced.
        if (!at || at.loading || !at.more || !feed || !id || this.holding.has(key)) return;
        this.setEarlier(key, { ...at, loading: true, error: undefined });
        const epoch = feed.currentEpoch;
        const r = await this.send({ type: "session.backfill", session: id, before: at.from }, { quiet: true });
        const now = this._earlier.value.get(key);
        // Closed, reset or deleted while the page was on its way: it belongs to a transcript no longer shown.
        if (!now || this.feeds.get(key) !== feed || feed.currentEpoch !== epoch) return;
        if (!r.ok) { this.setEarlier(key, { ...now, loading: false, error: r.error.message || "Could not load earlier events" }); return; }
        // A page from another epoch is another history: discard it, and let the stream's own reset say what happened.
        if (r.data.epoch !== epoch) { this.setEarlier(key, { ...now, loading: false }); return; }
        // The page covers [from, at.from). A held event inside that range is one the stream sent ahead of the tail
        // (the session's start, kept in a short ring), and the page has it in its proper place.
        const page = r.data.events.filter((e) => e?.session?.hash === id.hash).map((event, i) => ({ pos: r.data.from + i, event }));
        // REPLAY, and it cannot simply be dropped. Reducing only the page is O(page) instead of O(held) and was
        // tried: the reducer APPENDS a step it has not seen, so an earlier page lands after the later steps and the
        // transcript comes out 46…50, 6…45, 1…5. Its "patches by `seq`" is about patching a step already there, not
        // about inserting one in order.
        //
        // One replay is CHEAP — 25,600 events reduce in about 12ms — so the page a reader asks for while scrolling
        // back costs nothing worth saving. What is expensive is doing it once per page for a whole pull, and so is
        // rebuilding the held list each time around it; `defer` does neither, keeping the pages aside for one pass
        // in {@link applyEarlier}. Nothing else here changes: the same events, in the same order, through the same
        // reducer.
        if (opts?.defer) {
            const d = this.deferred.get(key);
            if (d) { d.pages.push(page); d.oldest = r.data.from; }
            else this.deferred.set(key, { feed, epoch, from: at.from, oldest: r.data.from, pages: [page] });
        } else {
            const all = this.spliced(key, page, r.data.from, at.from);
            forgetSessionReduced(key);
            batchReduce(() => { for (const e of all) this.reduce(id.runtime, e.event); });
            rev.value++;
            if (r.data.more) this.applied.set(key, all);
            else this.applied.delete(key);
        }
        if (r.data.truncated) this.setTruncated(key, true);
        this.setEarlier(key, { from: r.data.from, more: r.data.more, truncated: r.data.truncated, loading: false });
    }

    /**
     * Reduce what `loadEarlier({ defer: true })` fetched, in one pass, and end the deferral.
     *
     * Free and harmless when nothing was deferred, so a caller can put it in a `finally` and not reason about which
     * way its loop left. It does NOTHING when the session has been reset, re-subscribed or closed since the pull
     * began: that history is not this one, the live stream has already said so, and replaying the old pages over it
     * would append every answer and user message a second time.
     */
    applyEarlier(key: SessionKey): void {
        const d = this.deferred.get(key);
        if (!d) return;
        this.deferred.delete(key);
        const id = parseSessionKey(key);
        if (!id || this.feeds.get(key) !== d.feed || d.feed.currentEpoch !== d.epoch) return;
        // The pages were fetched newest-first, so history order is the reverse of them, then what was already held
        // when the deferral began — plus anything the live stream has appended since, which sorts after all of it.
        const all = this.spliced(key, d.pages.reverse().flat(), d.oldest, d.from);
        forgetSessionReduced(key);
        batchReduce(() => { for (const e of all) this.reduce(id.runtime, e.event); });
        rev.value++;
        // The replay buffer is kept only to page again; with nothing left behind it, it is just memory.
        if (this._earlier.value.get(key)?.more) this.applied.set(key, all);
        else this.applied.delete(key);
    }

    /**
     * Fetched pages (in history order, the oldest at `oldest`) put into what is held, which began at `from`.
     *
     * A held event before `from` is one the stream sent ahead of the tail (the session's start, kept in a short ring).
     * One the pages cover is dropped, since they have it in its proper place; one older than every page stays first,
     * or a page that does not reach the start would leave the reducer with no session at all until one did. An event
     * with no position cannot be placed and is kept where it was.
     */
    private spliced(key: SessionKey, pages: { pos?: number; event: MlDebugEvent }[], oldest: number, from: number): { pos?: number; event: MlDebugEvent }[] {
        const held = this.applied.get(key) ?? [];
        return [...held.filter((e) => e.pos != null && e.pos < oldest), ...pages, ...held.filter((e) => e.pos == null || e.pos >= from)];
    }

    /**
     * A subscription that did not bring the session's START shows nothing: the reducer parks every step until it
     * arrives, rather than inventing a session around them. So ask for that one event, and leave the rest to the reader's
     * scrolling. A runtime whose history does not reach the start cannot give it: then page back, a bounded number of times.
     */
    private async untilStart(key: SessionKey): Promise<void> {
        if (sessionMap.has(key)) return;
        this.setEmpty(key, false);   // not known until the runtime has answered
        const feed = this.feeds.get(key);
        await this.askStart(key);
        for (let i = 0; i < AUTO_PAGES && awaitingStart(key) && this._earlier.value.get(key)?.more; i++) {
            const before = this._earlier.value.get(key)?.from;
            await this.page(key);
            if (this._earlier.value.get(key)?.from === before) break;   // failed, or discarded: stop, and say so above
        }
        if (this.feeds.get(key) === feed && !this.holding.has(key)) this.setEmpty(key, !sessionMap.has(key));
    }

    /** The request for a session's first event, while one is out, and the history (epoch) it asks about. */
    private readonly asking = new Map<SessionKey, { epoch: string | null | undefined; out: Promise<void> }>();   // state: plumbing — one request, gone when it answers

    /** Ask the runtime for a session's first event and put it before what is held: once when a history has arrived without
     *  it, once more with each page a reader asks for while nothing is drawn, and never two at a time for one
     *  history. A history that replaced another asks for its own: the answer to the old request is not its start. */
    private askStart(key: SessionKey): Promise<void> {
        const epoch = this.feeds.get(key)?.currentEpoch, now = this.asking.get(key);
        if (now && now.epoch === epoch) return now.out;
        const out = this.fetchStart(key).finally(() => { if (this.asking.get(key)?.out === out) this.asking.delete(key); });
        this.asking.set(key, { epoch, out });
        return out;
    }

    /** {@link askStart}'s request. Nothing changes where it is not the first event of this session's history that comes back, or
     *  where a page brought it meanwhile. */
    private async fetchStart(key: SessionKey): Promise<void> {
        const feed = this.feeds.get(key), id = parseSessionKey(key);
        if (!feed || !id) return;
        const epoch = feed.currentEpoch;
        const r = await this.send({ type: "session.backfill", session: id, before: 1, limit: 1 }, { quiet: true });
        if (!r.ok || r.data.session?.hash !== id.hash || r.data.epoch !== epoch || r.data.from !== 0) return;
        const event = r.data.events[0];
        if (event?.session?.hash !== id.hash || this.feeds.get(key) !== feed || feed.currentEpoch !== epoch || this.holding.has(key)) return;
        const held = this.applied.get(key);
        if (!held || held.some((e) => e.pos === 0)) return;
        const start = { pos: 0, event };
        held.unshift(start);
        forgetSessionReduced(key);
        batchReduce(() => { for (const e of held) this.reduce(id.runtime, e.event); });
        this.setEmpty(key, !sessionMap.has(key));
        rev.value++;
        // The phone's copy draws from its own events, with no runtime to ask.
        const seen = this.seen.get(key);
        if (seen && !seen.events.some((e) => e.pos === 0)) { seen.events.unshift(start); this.saveSoon(key); }
    }

    /** One event into the shared reducer, its timestamp on this client's clock, so a remote run's durations and the
     *  lane line up with ours. */
    private reduce(runtime: RuntimeId, event: MlDebugEvent): void {
        const offset = this.runtime(runtime)?.clockOffsetMs ?? 0;
        onDebug(offset ? { ...event, ts: event.ts - offset } : event, runtime);
    }

    /**
     * Swap a held session's old history for the one sent since its `reset`, in one batch: nothing renders between
     * forgetting the one and reducing the other. The result is what reducing those events as they arrived would give.
     */
    private swap(key: SessionKey, runtime: RuntimeId): void {
        const held = this.holding.get(key);
        if (!held) return;
        batch(() => {
            this.forgetReduced(key);
            this.setEarlier(key, null);
            batchReduce(() => { for (const e of held.events) this.reduce(runtime, e.event); });
            const s = sessionMap.get(key);
            if (s) forgetUntakenAnswers(s);
            this.applied.set(key, [...held.events]);
            if (this.seen.has(key)) this.seen.set(key, { events: [...held.events], earlier: null, truncated: false });
            this.setEmpty(key, !sessionMap.has(key));
            this.saveSoon(key);
        });
    }

    /** A `backfilled` that never comes must not leave the old history up and the new events unseen: swap anyway after
     *  a silence of {@link LOADED_CEILING_MS}, or {@link WAIT_SILENT_MS} after the first held event. Events after that
     *  are applied as they come. A `reset` with nothing after it has nothing to show, and keeps what is there. */
    private holdCeiling(key: SessionKey, runtime: RuntimeId, held: Rebuild): void {
        clearTimeout(held.quiet);
        held.quiet = setTimeout(() => this.swap(key, runtime), LOADED_CEILING_MS);
        held.latest ??= setTimeout(() => this.swap(key, runtime), WAIT_SILENT_MS);
    }

    private dropHeld(key: SessionKey): void {
        const held = this.holding.get(key);
        if (!held) return;
        clearTimeout(held.quiet);
        clearTimeout(held.latest);
        this.holding.delete(key);
    }

    /**
     * The subscription ends mid-rebuild. The feed is already in the new history and the transcript is still the old
     * one, so neither is kept: the next open starts fresh (or from the phone's copy, which is still the old pair).
     */
    private abandonRebuild(key: SessionKey): void {
        this.feeds.delete(key);
        this.applied.delete(key);
        this.seen.delete(key);
        this.setEarlier(key, null);
        this.setLoaded(key, false);
        this.setTruncated(key, false);
        this.forgetReduced(key);
    }

    private setWaiting(key: SessionKey, w: Waiting): void {
        const next = new Map(this._waiting.value);
        next.set(key, w);
        this._waiting.value = next;
    }

    /** Stop the open subscription's waiting timers and take back what they said. */
    private stopWaiting(key: SessionKey): void {
        for (const t of this.waitTimers.splice(0)) clearTimeout(t);
        if (!this._waiting.value.has(key)) return;
        const next = new Map(this._waiting.value);
        next.delete(key);
        this._waiting.value = next;
    }

    /**
     * Ask the open session's runtime again: drop its subscription and make it anew, from where its feed is. That is all a
     * retry sends — the subscription itself; no command, nothing that starts, resumes or reaches a run.
     */
    retry(key: SessionKey): void {
        if (this.openKey.value !== key) return;
        const id = parseSessionKey(key);
        if (!id) return;
        this.eventsOff?.();
        this.eventsOff = null;
        this.stopWaiting(key);
        this.subscribe(key, id, this.feeds.get(key) ?? this.newFeed(key, id));
    }

    private setLoaded(key: SessionKey, loaded: boolean): void {
        if (loaded === this._loaded.value.has(key)) return;
        const next = new Set(this._loaded.value);
        if (loaded) next.add(key); else next.delete(key);
        this._loaded.value = next;
    }

    private setEmpty(key: SessionKey, empty: boolean): void {
        if (empty === this._empty.value.has(key)) return;
        const next = new Set(this._empty.value);
        if (empty) next.add(key); else next.delete(key);
        this._empty.value = next;
    }

    private setTruncated(key: SessionKey, truncated: boolean): void {
        if (truncated === this._truncated.value.has(key)) return;
        const next = new Set(this._truncated.value);
        if (truncated) next.add(key); else next.delete(key);
        this._truncated.value = next;
    }

    private setEarlier(key: SessionKey, state: EarlierState | null): void {
        if (!state && !this._earlier.value.has(key)) return;
        const next = new Map(this._earlier.value);
        if (state) next.set(key, state); else next.delete(key);
        this._earlier.value = next;
    }

    /**
     * One page of one directory under a session's `/files/`. A failure is the caller's to show (it is quiet here: a
     * panel says "could not list" where the rows would have been), and the ROOT's answer also keeps the count.
     * `mount` is the NAME of a folder on disk (`filesRoots`; absent is the shelf). The shelf's root also gives the count
     * and the roots.
     */
    async listFiles(key: SessionKey, path: string, cursor?: string, mount?: string): Promise<CommandResult<"files.list">> {
        const id = parseSessionKey(key);
        if (!id) return { ok: false, error: { code: "not-found", message: "no such session" } };
        const list = (token?: string) => this.send({ type: "files.list", session: id, path, ...(cursor ? { cursor } : {}), ...(token ? { mount: token } : {}) }, { quiet: true });
        if (mount) return this.roots.ask(key, mount, list);
        const r = await list();
        if (path === "" && !cursor) { this.takeCount(key, r); this.roots.take(key, r); }
        return r;
    }

    /** A small picture of one image file under a session's `/files/`, or in the root named `mount` (`files.thumbnail`). Quiet: a tile that gets none keeps
     *  its icon, so no failure here becomes a notice. */
    async fileThumbnail(key: SessionKey, path: string, mount?: string): Promise<CommandResult<"files.thumbnail">> {
        const id = parseSessionKey(key);
        if (!id) return { ok: false, error: { code: "not-found", message: "no such session" } };
        const ask = (token?: string) => this.send({ type: "files.thumbnail", session: id, path, ...(token ? { mount: token } : {}) }, { quiet: true });
        return mount ? this.roots.ask(key, mount, ask) : ask();
    }

    /** The start of one text or binary file under a session's `/files/`, or in the root named `mount` (`files.preview`), no `max`: the runtime's own bound
     *  applies. Quiet: the overlay says what went wrong in the runtime's fixed sentence. The answer is the caller's to hold
     *  in memory and drop; this store keeps none of it. */
    async filePreview(key: SessionKey, path: string, sheet?: number, mount?: string): Promise<CommandResult<"files.preview">> {
        const id = parseSessionKey(key);
        if (!id) return { ok: false, error: { code: "not-found", message: "no such session" } };
        const ask = (token?: string) => this.send({ type: "files.preview", session: id, path, ...(sheet === undefined ? {} : { sheet }), ...(token ? { mount: token } : {}) }, { quiet: true });
        return mount ? this.roots.ask(key, mount, ask) : ask();
    }

    /** One file under a session's `/files/`, read whole for the person's Download (`files.read`, file-download.ts). Quiet:
     *  the panel says what went wrong. */
    async downloadFile(key: SessionKey, path: string): Promise<Downloaded> {
        const id = parseSessionKey(key);
        if (!id) return { error: "no such session" };
        return readWholeFile((offset, length, version) => this.send({ type: "files.read", session: id, path, offset, length, ...(version === undefined ? {} : { version }) }, { quiet: true }));
    }

    /** Ask the root for the count alone (one entry's worth). Asks that overlap run once more after, never in parallel. */
    async refreshFilesCount(key: SessionKey): Promise<void> {
        const id = parseSessionKey(key);
        if (!id) return;
        if (this.countAsking.has(key)) { this.countAsking.set(key, true); return; }
        this.countAsking.set(key, false);
        try {
            await this.askRoot(key);
        } finally {
            const again = this.countAsking.get(key);
            this.countAsking.delete(key);
            if (again) void this.refreshFilesCount(key);
        }
    }

    /** The shelf's root with one entry: what it holds and which folders on disk it is listed beside. */
    private async askRoot(key: SessionKey): Promise<void> {
        const id = parseSessionKey(key);
        if (!id) return;
        const r = await this.send({ type: "files.list", session: id, path: "", limit: 1 }, { quiet: true });
        this.takeCount(key, r);
        this.roots.take(key, r);
    }

    private takeCount(key: SessionKey, r: CommandResult<"files.list">): void {
        this._attachments.value = takeAttachments(this._attachments.peek(), key, r);
        const next = new Map(this._filesCount.value);
        if (r.ok && r.data.count) next.set(key, r.data.count);
        else if (!r.ok && (r.error.code === "unsupported" || r.error.code === "not-found" || r.error.code === "forbidden")) next.delete(key);
        else return;   // unavailable and the like: what was known stays
        this._filesCount.value = next;
    }

    /**
     * A session's files changed (the stream's `files-changed`, no cursor and never kept in history): re-ask the root
     * count, and tell whoever shows directories to list the named ones again, or every open one when `dirs` is absent.
     */
    filesChanged(key: SessionKey, change: { dirs?: string[] } = {}): void {
        void this.refreshFilesCount(key);
        for (const fn of [...this.filesListeners]) fn(key, change);
    }

    /** Told when a folder on disk is listed again under a new token (the runtime forgot the old one): whoever shows it
     *  drops what it listed and lists it afresh, so no old row stands beside a new one. */
    onRootRenewed(fn: (key: SessionKey, name: string) => void): () => void {
        this.rootListeners.add(fn);
        return () => { this.rootListeners.delete(fn); };
    }

    /** Be told of every {@link filesChanged}. */
    onFilesChanged(fn: (key: SessionKey, change: { dirs?: string[] }) => void): Unsubscribe {
        this.filesListeners.add(fn);
        return () => { this.filesListeners.delete(fn); };
    }

    private goneListeners = new Set<(key: SessionKey) => void>();

    /** Be told of each session this client learns is gone: deleted, or moved to the archive. */
    onSessionGone(fn: (key: SessionKey) => void): Unsubscribe {
        this.goneListeners.add(fn);
        return () => { this.goneListeners.delete(fn); };
    }

    private sessionGone(key: SessionKey): void {
        for (const fn of [...this.goneListeners]) fn(key);
    }

    /** Stop following the open session. What it showed stays reduced, for a quick return. */
    close(): void {
        this._backfilled.value = null;
        this.eventsOff?.();
        this.eventsOff = null;
        const key = this.openKey.value;
        if (key) this.stopWaiting(key);
        this.openKey.value = null;
        if (key && this.holding.has(key)) this.abandonRebuild(key);
    }

    /** Send a command. A failure becomes a notice as well as the result, so a button needs no error handling of its
     *  own to be honest about what happened. */
    async send<C extends Command>(command: C, opts?: SendOptions & { quiet?: boolean }): Promise<CommandResult<C["type"]>> {
        // A message a person sends says what this client can show (`ml.current.client.ui`): stamped here, the one
        // place every sender passes through, so no view has to remember it.
        if (this.ui && (command.type === "session.send" || command.type === "agent.start") && !("ui" in command)) command = { ...command, ui: [...this.ui] };
        const r = await this.host.send(command, opts);
        if (!r.ok && !opts?.quiet) this.notifyFailure(r.error);
        if (r.ok && r.note) this.notify(r.note);
        return r;
    }

    /** The page's notice for a failed command, for a caller that sent it quietly; a command abandoned says nothing. */
    notifyFailure(error: CommandError): void {
        const text = failureText(error);
        if (text !== null) this.notify(text, FAILURE_TONE[error.code] ?? "error");
    }

    /** Show a notice. */
    notify(text: string, tone: Notice["tone"] = "info"): void {
        this.notices.value = [...this.notices.value, { id: ++noticeSeq, text, tone }].slice(-4);
    }

    /** Dismiss a notice. */
    dismiss(id: number): void {
        this.notices.value = this.notices.value.filter((n) => n.id !== id);
    }

    private applyIndex(u: SessionIndexUpdate): void {
        const next = new Map(this._index.value);
        if (u.type === "snapshot") {
            const prefix = `${u.runtime}:`;
            for (const k of [...next.keys()]) if (k.startsWith(prefix) && parseSessionKey(k)?.runtime === u.runtime) next.delete(k);
            for (const s of u.sessions) if (s.id.runtime === u.runtime) next.set(sessionKey(s.id), s);
        } else if (u.type === "upsert") {
            next.set(sessionKey(u.session.id), u.session);
        } else if (u.type === "remove") {
            this._index.value = next;
            this.removeSession(sessionKey(u.id), false);
            return;
        } else {
            return;   // an update type from a newer contract
        }
        this._index.value = next;
    }

    /** Sessions to list: those of runtimes this client can render, newest activity first. */
    listed(): SessionSummary[] {
        const ok = new Set(this._runtimes.value.filter(speaksOurContract).map((r) => r.id));
        return [...this._index.value.values()].filter((s) => ok.has(s.id.runtime)).sort((a, b) => b.lastTs - a.lastTs);
    }

    private forgetReduced(key: SessionKey): void {
        // Anything fetched but not yet reduced belongs to the history being thrown away: replaying it afterwards
        // would rebuild a session that was reset out from under it, or one the runtime says is gone.
        this.deferred.delete(key);
        this.dropHeld(key);
        forgetSessionReduced(key);
        titleTried.delete(key);
        rev.value++;
    }

    private removeSession(key: SessionKey, announce: boolean): void {
        this.roots.forget(key);
        const had = this._index.value.has(key) || sessionMap.has(key);
        if (this._index.value.has(key)) {
            const next = new Map(this._index.value);
            next.delete(key);
            this._index.value = next;
        }
        if (this.openKey.value === key) this.close();
        this.feeds.delete(key);
        this.applied.delete(key);
        this.setEarlier(key, null);
        this.forgetReduced(key);
        this.sessionGone(key);
        const v = view.value;
        if (v.name === "detail" && v.hash === key) view.value = { name: "list" };
        if (announce && had) this.notify("That session was deleted.");
    }
}
