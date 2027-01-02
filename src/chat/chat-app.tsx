// THE CHAT PAGE: the session list and one session, over a `ChatStore`. Two panes side by side on a wide screen, one at
// a time on a narrow one (a phone), where the list comes first and a session has a back button. The transcript and
// the composer are the panel's own components (`DetailView`, `Composer`), fed by the same reducer, so a run reads the
// same here as in the DevTools panel.
//
// Rendered by capability and grant, never by "it is local": a runtime this device may only watch gets no composer, an
// offline one says when it was last seen, and one speaking an unknown contract version is listed but not opened.
import { answerWaits } from "../sidebar/transcript/answer-hold";
import { signal } from "@preact/signals";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RuntimeInfo, SessionId, SessionKey, SessionSummary } from "../session/session-host";
import { parseSessionKey } from "../session/session-host";
import { DetailView } from "../sidebar/transcript/session-detail";
import { HistoryPaint } from "../sidebar/transcript/history-paint";
import { hiddenFor, onWindowDrained } from "../sidebar/transcript/transcript-window";
import { Composer } from "../sidebar/transcript/composer";
import { RUN_LOG_ABOUT } from "../log/run-log";
import { useDismissAt } from "../sidebar/use-dismiss";
import { IconBack, IconBench, IconBrain, IconCopy, IconCamera, IconGlobe, IconClose, IconExport, IconFile, IconLog, IconMore, IconRows, IconSave, IconVram } from "../sidebar/icons";
import { ContextMenu, CursorTipLayer, cursorTipOn } from "../sidebar/ui-kit";
import { SessionsDrawer } from "./sessions-drawer";
import { Hash } from "../sidebar/copy-hash";
import { benchOpen, openBench, rev, sessionMap, view } from "../sidebar/store";
import { truncate } from "../sidebar/format";
import { announceGone, scrollToStepSeq, STEP_JUMP_EVENT, STEP_GONE_EVENT } from "../sidebar/transcript/step-scroll";
import { WAIT_SILENT_MS, type ChatStore } from "./chat-store";
import { approvalsToAnswer, mayCommand, resumableHere } from "./grants";
import { noTabText, mayBringHere } from "./no-tab";
import { pagePickState } from "./page-pick-state";
import type { PagePickState } from "./page-pick";
import { PlusMenu } from "./plus-menu";
import { ResumeSession, startableOn, type StartKind } from "./new-session";
import { START_GRACE_MS, StartPage, startFieldShown, useHeldTrue } from "./start-page";
import { AttentionButton, AttentionPage, useAttention, useOwnCert } from "./attention-page";
import { attentionCount } from "./attention";
import { setAppBadge } from "./app-badge";
import { useNotifications } from "./notify";
import { useFadeEdges } from "./fade-edges";
import { ExportChat, exportingChat, type PartialWhy } from "./export-dialog";
import { ViewToggle, calm, codeSize, panelSize, keyUse, knowsKeys, listOpen, logOpen, flushReadMarks, markRead, noteKeyUse, pane, setCalm, setLogOpen, setPane, setStateOpen, stateOpen } from "./view-mode";
import { MenuItem } from "./menu";
import { SessionModelPicker } from "./model-picker";
import { ChatSeesImages } from "./sees-images";
import { DeleteConfirm, RenameDialog, SessionActions, usePeek } from "./row-menu";
import { GroupDialog } from "./session-groups-ui";
import { SessionSummaryDialog, SessionTasksPill, showsTasksPill, summaryFor, summaryPolicy, summaryTab } from "./session-summary";
import { TasksPage, tasksPreset } from "./task-list";
import { GearMenu, Rail, mainView, openSession } from "./nav";
import { SearchPage } from "./search-page";
import { SettingsPage, settingsAnchor, settingsPlace, settingsTab } from "./settings-page";
import { addressWrite, formatRoute, parseRoute } from "./route";
import { DockFrame, type DockPanel } from "./dock";
import type { ChatExtras } from "./extras";
import { clientUi, lightboxSrc, type ClientPlatform } from "./platform";
import { tabFocus } from "./page-chip";
import { sessionWhere } from "./session-where";
import { fileGoTo, fileGoToHere } from "../sidebar/transcript/file-goto";
import { filesButtonShown, filesLabel, FilesPanel, filesOpen, loadFilesOpen, setFilesOpen } from "./files-panel";
import { SessionList } from "./session-list";
import { OverlayShell } from "./overlay-shell";
import { FilePreviewOverlay } from "./file-preview";
import { useLayout, type Layout } from "./narrow";
import { keepsFollow, pinGlide, watchOpen } from "./pin-glide";
import { holdWhilePressed } from "../sidebar/press-hold";
import { SessionWaiting } from "./session-waiting";
import { Notices } from "./notices";

/** How long after a gesture a scroll still counts as the reader's own. Covers a phone's momentum coasting. */
const USER_SCROLL_MS = 1200;

/** How many frames the approval bar waits for the gate's card before deciding it is out of reach. Generous enough
 *  to cover a reload (the summary arrives before the transcript's events) and short enough that a gate genuinely
 *  further back than the transcript draws is still announced at once. */
const GATE_WAIT_FRAMES = 30;

/** The keys that scroll a transcript: one of them is a person moving through it, where another is them acting on a row. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Whether this page pushed the history entry the open session sits on. Back then pops it (so the phone's own back
 *  gesture and the button agree); a session opened from a link has no entry of ours beneath it to go back to. */
let pushedEntry = false;
/** The address as the router last READ or WROTE it. One that differs has been changed by someone else (a link, back,
 *  a typed address) and its `hashchange` is still on the way, so the writer leaves it alone for the reader. */
let seenHash = "";
/** A step address that was read and not yet scrolled to: its session's pane takes it once the transcript can be asked. */
const pendingJump = signal<{ key: SessionKey; seq: number } | null>(null);   // state: ui

/**
 * The page's ADDRESS mirrors what is on screen, both ways (route.ts): the open session, or a main view and its tab. So
 * a reload stays put, a link opens a view (`#/settings/devices`), and a phone's back gesture undoes the last step. The
 * signals stay the source of truth for the shared components; this only mirrors them.
 */
function useHashRoute(): void {
    useEffect(() => {
        const read = (changed?: Event) => {
            seenHash = location.hash;
            const r = parseRoute(location.hash);
            const key = r.session && parseSessionKey(r.session) ? r.session : null;
            // A STEP'S ADDRESS is an instruction, not a place: taken here, and replaced at once by the session's, so a reload
            // or Back does not jump again and the same one asked twice does. One that arrives in a running page has an entry
            // of ours beneath it. Every other address drops a jump still waiting.
            pendingJump.value = key && r.step !== undefined ? { key, seq: r.step } : null;
            if (pendingJump.peek()) {
                history.replaceState(null, "", formatRoute({ session: key! }));
                seenHash = location.hash;
                if (changed) pushedEntry = true;
            }
            // One setting's row (`#/setting/<key>`) is drawn in the Extension tab of Settings, over whatever is open.
            const main = r.main ?? (r.setting ? "settings" : undefined);
            const v = view.value;
            if (key) { if (v.name !== "detail" || v.hash !== key) view.value = { name: "detail", hash: key }; }
            // The list, or SEARCH: a session opened from search sits over it on a phone, so an address that names search
            // and no session (back from that session, or a link) closes the session to show search itself.
            else if (!main || main === "search") { if (!main) pushedEntry = false; if (v.name !== "list") view.value = { name: "list" }; }
            if (r.tab) settingsTab.value = r.tab;
            else if (r.setting) settingsTab.value = "extension";
            settingsAnchor.value = r.anchor ?? null;
            settingsPlace.value = r.panelTab || r.setting ? { panelTab: r.panelTab, section: r.section, setting: r.setting } : null;
            if (mainView.value !== (main ?? null)) mainView.value = main ?? null;
            tasksPreset.value = main === "tasks" ? r.status ?? null : null;
            // THE SUMMARY PAGE AND ITS TAB are part of the address (`s/<key>/summary/<tab>`): an address that names them
            // opens it, and one that names the session alone closes the summary it had open (a back gesture).
            if (key && r.summary) { summaryTab.value = r.summary; summaryPolicy.value = r.policy ? { key, id: r.policy } : null; summaryFor.value = key; }
            else if (key && summaryFor.value === key) { summaryFor.value = null; summaryTab.value = "summary"; }
        };
        read();
        addEventListener("hashchange", read);
        return () => removeEventListener("hashchange", read);
    }, []);
    const v = view.value;
    const key = v.name === "detail" ? v.hash : null;
    const main = mainView.value;
    const tab = settingsTab.value;
    const summary = key && summaryFor.value === key ? summaryTab.value : undefined;
    const policy = summary === "access" && summaryPolicy.value?.key === key ? summaryPolicy.value.id : undefined;
    const preset = main === "tasks" ? tasksPreset.value ?? undefined : undefined;
    // The FIRST run is skipped: it sees the render before `read` above applied the address, so it would write the list's
    // address over the one the page was opened at, then push that one back once the state caught up. That wiped the hash
    // on every load and left a spurious history entry, which a quick back or a hash change then raced.
    const first = useRef(true);
    useEffect(() => {
        if (first.current) { first.current = false; return; }
        // What to write is decided by `addressWrite` (route.ts), including leaving an address that moved on since it
        // was read to the reader (tests/chat-core.test.mjs pins every case).
        const w = addressWrite(location.hash, seenHash, { session: key ?? undefined, summary, policy, main: main ?? undefined, tab: main === "settings" ? tab : undefined, status: preset });
        if (!w) return;
        if (w.how === "clear") { history.replaceState(null, "", location.pathname + location.search); pushedEntry = false; }
        else if (w.how === "replace") history.replaceState(null, "", w.hash);
        else { history.pushState(null, "", w.hash); pushedEntry = true; }
        seenHash = location.hash;
    }, [key, main, tab, summary, policy, preset]);
}

/** What a session's composer draws beside send: a chat's "This model sees images" toggle (sees-images.tsx) and the
 *  model picker where the page puts it below. The page pick is not here: it is in the header (`sessionWhere`). */
function composerTools(store: ChatStore, rt: RuntimeInfo | undefined, summary: SessionSummary | undefined, sessionKey: SessionKey, modelBelow: boolean) {
    if (!rt || !summary) return undefined;
    const eye = summary.kind === "chat" ? <ChatSeesImages store={store} rt={rt} model={summary.model ?? null} /> : null;
    const picker = modelBelow && summary.model ? <ModelTop store={store} rt={rt} model={summary.model} sessionKey={sessionKey} summary={summary} quiet /> : null;
    const tasks = showsTasksPill(summary) ? <SessionTasksPill s={summary} /> : null;
    return tasks || eye || picker ? <>{tasks}{eye}{picker}</> : undefined;
}

/** The composer's "+" menu, where the session has a page to choose; without one "+" stays the file chooser. A run on a
 *  tab it cannot leave has nothing to choose: the header's chip names that tab. */
function composerPlus(pick: PagePickState | null, sessionKey: SessionKey, onPage: () => void) {
    if (!pick || (pick.onTab && !pick.detachTab)) return undefined;
    return (p: { uploadLabel: string; upload: () => void }) => <PlusMenu key={sessionKey} {...p} page={pick} onPage={onPage} />;
}

/** Sessions whose runtime answered `unsupported` to a switch: their loop runs in a page, whose script owns the model. */
const pageOwnsModel = signal<ReadonlySet<SessionKey>>(new Set());

/**
 * The session's model at the top of its page, as a picker (model-picker.tsx) that switches it (`session.model`). The
 * pill shows the index's model, which the runtime changes at once, so nothing here is optimistic. It is drawn but
 * cannot switch where the runtime does not offer it, where this device lacks `drive`, and on a session whose runtime
 * refused because a page script runs it; each says which.
 */
function ModelTop({ store, rt, model, sessionKey, summary, quiet }: { store: ChatStore; rt: RuntimeInfo; model: string; sessionKey: SessionKey; summary?: SessionSummary; quiet?: boolean }) {
    const id = parseSessionKey(sessionKey);
    const owned = pageOwnsModel.value.has(sessionKey);
    const offered = !!rt.capabilities.switchModel;
    const may = rt.online && mayCommand(rt, "session.model", { key: sessionKey, summary }, store.host.self);
    const note = !offered ? "This runtime cannot switch a session's model. A new session can start on any of these."
        : owned ? "This session's model belongs to the page script that runs it, so it cannot be switched from here."
        : !rt.online ? `${rt.name} is offline.`
        : !may ? "This device may not switch this session's model." : undefined;
    const onSwitch = (m: string): void => {
        if (!id) return;
        void store.send({ type: "session.model", session: id, model: m }).then((r) => {
            if (!r.ok && r.error.code === "unsupported") pageOwnsModel.value = new Set([...pageOwnsModel.value, sessionKey]);
        });
    };
    return <SessionModelPicker store={store} rt={rt} current={model} canSwitch={!note} note={note} onSwitch={onSwitch} quiet={quiet} />;
}

/** The camera button in a wide header. */
function PagePeek({ peek }: { peek: ReturnType<typeof usePeek> }) {
    // A BUTTON still just goes, where the menu's row stays and says why: there is nothing beside a lone icon to
    // carry a reason, and a dead one in the header is worse than none.
    if (peek.why) return null;
    return (
        <button class="tt hbtn chat-peek" aria-label={peek.label} disabled={peek.busy} onClick={peek.peek}>
            {peek.local ? <IconGlobe /> : <IconCamera />}
            <span class="tt-pop left" role="tooltip">{peek.local ? "Bring this run's tab to the front" : "Look at the page this run is on, as it is now"}</span>
        </button>
    );
}

/**
 * A PHONE's header keeps one button at its right, `⋮`, and the session's tools under it (looking at the page, calm
 * view, copying the id). Three icons at 390px crowded the title into two words, and a brain glyph says nothing on its
 * own; in a menu each has its name.
 */
function SessionMenu({ store, s, rt, title, sessionKey, partial, floating }: {
    store: ChatStore; s?: SessionSummary; rt?: RuntimeInfo; title?: string;
    sessionKey?: SessionKey; partial?: PartialWhy; floating?: boolean;
}) {
    const [at, setAt] = useState<{ top: number; right: number } | null>(null);
    const btn = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    // A layout effect: it listens in the step that draws the menu.
    useLayoutEffect(() => {
        if (!at) return;
        const off = (e: Event) => { const t = e.target as Node; if (!menu.current?.contains(t) && !btn.current?.contains(t)) setAt(null); };
        const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setAt(null); };
        document.addEventListener("pointerdown", off);
        document.addEventListener("keydown", esc);
        return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc); };
    }, [at]);
    const open = () => { const r = btn.current!.getBoundingClientRect(); setAt({ top: r.bottom + 6, right: Math.max(8, innerWidth - r.right) }); };
    const act = (f: () => void) => () => { setAt(null); f(); };
    const { at: shown, closing } = useDismissAt(at);
    // The files panel's door: a row, where it was a header button. Offered exactly where the button was (the runtime has given the session a file count).
    const files = sessionKey && filesButtonShown(store, sessionKey)
        ? { detail: filesLabel(store.filesCount.value.get(sessionKey)!).text, toggle: () => setFilesOpen(!filesOpen.value) } : undefined;
    return (
        <>
            <button ref={btn} class={`hbtn chat-head-more${floating ? " chat-more-float" : ""}`} aria-label="Session options" aria-haspopup="menu" aria-expanded={!!at}
                onClick={() => (at ? setAt(null) : open())}><IconMore /></button>
            {shown ? (
                <div ref={menu} class={`chat-menu chat-head-menu${closing ? " leaving" : ""}`} role="menu" aria-label="Session options" style={`top:${shown.top}px;right:${shown.right}px`}>
                    {title ? <div class="chat-head-menu-title" role="presentation">{title}</div> : null}
                    {/* CALM VIEW IS NOT HERE. It is how the whole page reads, not something done to this session, and
                        it already lives in the gear's menu — where it was duplicated behind a condition on the window's
                        width, so whether the item existed depended on how wide the window was. */}
                    {s && rt ? <SessionActions store={store} s={s} rt={rt} title={title || "Session"} withGroups onPicked={() => setAt(null)} files={files}
                        onExport={sessionKey ? () => (exportingChat.value = { key: sessionKey, title: title || "Session", partial, store }) : undefined} /> : null}
                </div>
            ) : null}
        </>
    );
}

/**
 * The top of a transcript that does not reach its session's start: where earlier events come from.
 *
 * Three different sentences, never drawn alike. MORE: an older page exists on the runtime, and it is fetched as you
 * scroll up to this edge (the search page's sentinel), with the reading position held so the text you were on does
 * not jump when a page lands above it. TRUNCATED: older events no longer exist anywhere, and what is shown is what
 * this device kept. A FAILED page says the runtime's reason and offers the fetch again, where the page would have
 * been rather than as a notice. The store does the paging (`loadEarlier`); this only asks for it and says what is so.
 */
function EarlierEdge({ store, sessionKey, scroller, rtName, truncated }: {
    store: ChatStore; sessionKey: SessionKey; scroller: { current: HTMLDivElement | null }; rtName?: string; truncated: boolean;
}) {
    const at = store.earlier.value.get(sessionKey);
    const sentinel = useRef<HTMLDivElement>(null);
    // Where the reader is while a page is on its way: the distance from the BOTTOM of the content, which is what a page
    // landing above leaves unchanged. Kept up as they scroll on, or the page would put them back where they asked for it.
    const anchor = useRef<number | null>(null);
    // The window draws what is HELD before the store is asked for anything older: a page landing while the window is
    // still growing would have two holders of the reading position, each right about a different moment.
    const [drained, setDrained] = useState(0);
    useEffect(() => onWindowDrained((k) => { if (k === sessionKey) setDrained((n) => n + 1); }), [sessionKey]);
    const more = !!at?.more && !at.error;
    const load = () => {
        const el = scroller.current;
        if (el) anchor.current = el.scrollHeight - el.scrollTop;
        void store.loadEarlier(sessionKey);
    };
    useEffect(() => {
        const el = sentinel.current, root = scroller.current;
        if (!el || !root || !more || at?.loading || typeof IntersectionObserver !== "function") return;
        const io = new IntersectionObserver((es) => { if (hiddenFor(sessionKey) === 0 && es.some((e) => e.isIntersecting)) load(); }, { root, rootMargin: "800px 0px 0px 0px" });
        io.observe(el);
        return () => io.disconnect();
    }, [sessionKey, more, at?.loading, at?.from, drained]);
    useEffect(() => {
        const el = scroller.current;
        if (!el || !at?.loading) return;
        const moved = (): void => { if (anchor.current != null) anchor.current = el.scrollHeight - el.scrollTop; };
        el.addEventListener("scroll", moved, { passive: true });
        return () => el.removeEventListener("scroll", moved);
    }, [at?.loading]);
    // A page landed: put the reader back where they were, measured from the bottom.
    useLayoutEffect(() => {
        const el = scroller.current;
        if (!el || anchor.current == null || at?.loading) return;
        el.scrollTop = el.scrollHeight - anchor.current;
        anchor.current = null;
    }, [at?.from, at?.loading]);
    if (at?.error) {
        return (
            <div class="chat-earlier err" role="status">
                <span>Earlier events could not be loaded: {at.error}</span>
                <button class="chat-earlier-retry" onClick={load}>Try again</button>
            </div>
        );
    }
    if (at?.loading) return <div class="chat-earlier" role="status"><span class="cspin" />Loading earlier events…</div>;
    if (more) return <div class="chat-earlier" ref={sentinel}><button class="chat-earlier-retry" onClick={load}>Earlier events</button></div>;
    if (truncated || at?.truncated) {
        return <div class="chat-truncated">Older events no longer exist on {rtName ?? "the runtime"}. What is shown here is what this device kept.</div>;
    }
    return null;
}

/** One session: its header, the transcript and, where this device may drive it, the composer. */
/**
 * One open session: its header, the transcript, and the composer (or why there is none). With `native`, only the
 * transcript: the phone app's shell draws the header, the waiting bar and the composer itself (src/chat/native-embed.tsx,
 * docs/spec/NATIVE_SHELL.md), and the title leads the transcript as it does on a wide calm page.
 */
export function SessionPane({ store, sessionKey, layout, extras, native, onGate, sessions }: { store: ChatStore; sessionKey: SessionKey; layout: Layout; extras?: ChatExtras; native?: boolean; onGate?: (away: boolean) => void;
    /** a compact window's way to its session list: the arrow opens the list over the chat instead of navigating (sessions-drawer.tsx) */
    sessions?: { open: boolean; toggle: () => void } }) {
    const r = rev.value;   // subscribe: the transcript changes by rev, and this pane must re-render with it
    // ONE PANE AT A TIME (compact and phone) is the pane's own logic; the PHONE's chrome (the model leading the header) is the layout's.
    const narrow = layout !== "wide";
    const phone = layout === "phone";
    const id = parseSessionKey(sessionKey);
    const summary = store.index.value.get(sessionKey);
    const rt = id ? store.runtimes.value.find((x) => x.id === id.runtime) : undefined;
    const s = sessionMap.get(sessionKey);
    const truncated = store.truncated.value.has(sessionKey);
    // WHAT WOULD BE MISSING FROM AN EXPORT, and which of the two it is. `more` is the common one and the one that
    // used to go unsaid: pages exist on the runtime that this device simply has not fetched, so a file written now
    // quietly holds the end of a conversation. `gone` is the one that used to be reported, under wording that told
    // the reader to load what no longer exists anywhere.
    const partial: PartialWhy | undefined = store.earlier.value.get(sessionKey)?.more ? "more" : truncated ? "gone" : undefined;
    const scroller = useRef<HTMLDivElement>(null);
    const content = useRef<HTMLDivElement>(null);
    const stuck = useRef(true);
    // state: ui (a citation jump is in progress; cleared by the reader's next gesture or another session)
    const jumped = useRef(false);
    const glide = useRef<ReturnType<typeof pinGlide> | null>(null);
    useFadeEdges(scroller);
    // THE SESSION IS DRAWN ONCE, when its history is in (`store.loaded`), not event by event as it arrives. A reload
    // used to paint the first events, then the rest in further passes, with the scroll position jumping from the top
    // to the end underneath them.
    const ready = !!s && store.loaded.value.has(sessionKey);
    // Nothing heard from the runtime yet: the page says so, rather than "Loading…" for as long as it takes.
    const wait = store.waiting.value.get(sessionKey);
    // Everything mounted in that first paint is history, however recent its stamp says it is (history-paint.ts).
    // Flipped in a LAYOUT effect, not a rAF: the flag has to be false before anything else can mount, or a live
    // step that lands in the same frame as the history draw is read as history and never animates in. The first
    // commit's children have already mounted by here (they saw `true`); a later arrival sees `false`.
    const [paintedKey, setPaintedKey] = useState<string | null>(null);
    const firstPaint = ready && paintedKey !== sessionKey;
    useLayoutEffect(() => {
        setPaintedKey(ready ? sessionKey : null);   // a chat still waiting for its history has been painted nowhere
    }, [ready, sessionKey]);
    // Pin to the end BEFORE paint, in the commit that first draws the transcript.
    useLayoutEffect(() => {
        const el = scroller.current;
        if (ready && el && stuck.current) el.scrollTop = el.scrollHeight;
    }, [ready, sessionKey]);

    // Follow the newest event while the reader is at the bottom; leave them alone once they scroll up.
    useEffect(() => {
        stuck.current = true;
        jumped.current = false;
        // The last gesture was on the session being left: it says nothing about this one.
        byUser.current = byTap.current = lastTop.current = 0;
        userKeeps.current = false;
        const el = scroller.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [sessionKey]);
    useEffect(() => {
        const el = scroller.current, inner = content.current;
        if (!el || !inner || typeof ResizeObserver === "undefined") return;
        // A small growth (a streamed line, a message arriving) is followed by a short glide, a large one by a jump
        // (pin-glide.ts says why). The reader scrolling away stops a glide where it is.
        const pin = pinGlide(el, { still: () => answerWaits(el) });
        glide.current = pin;
        // A GROWTH just after a TAP that OPENED something (`watchOpen`) leaves the bottom HERE, before the follow moves: a
        // jump lands exactly on the bottom, where onScroll re-sticks, and carried a tapped step's head off the top of a
        // phone with its tip. Only a tap: a wheel or flick that reached the bottom must keep following.
        let lastH = inner.offsetHeight;
        // THE FOLLOW HOLDS STILL WHILE A POINTER IS DOWN (press-hold.ts): neither the pin nor a glide moves the transcript,
        // so the click reaches what was pressed. Only the follow is held: the other writers of the scroll position
        // (keep-place.ts, the earlier pages, a jump) are not. Not under a press on what `keepsFollow` covers.
        // `owed`: something arrived during the hold. A release owing nothing scrolls nothing, so a person who moved the
        // scrollbar is left there. A press that opened something leaves the follow off, and the release scrolls nothing.
        // The release JUMPS: a glide's first frames are short of the bottom just after a gesture, which `onScroll` reads
        // as the reader leaving.
        let owed = false;
        const hold = holdWhilePressed(el, () => {
            if (!userKeeps.current && tapped.current?.()) stuck.current = false;
            const catchUp = owed && stuck.current;
            owed = false;
            if (catchUp) el.scrollTop = el.scrollHeight;
        }, (t) => t instanceof Element && keepsFollow(t));
        // Registered after the hold's own listeners, so `at()` already answers for this press.
        // Every press forgets the last tap here: a control may stop the press before `markTap` hears it (a column grip).
        const pressed = (): void => { tapped.current = null; if (hold.at() !== null && pin.stop()) owed = true; };
        el.addEventListener("pointerdown", pressed, true);
        const ro = new ResizeObserver(() => {
            if (hold.at() !== null) { owed = true; return; }
            const h = inner.offsetHeight, grew = h > lastH;
            lastH = h;
            if (!stuck.current) return;
            if (grew && Date.now() - byTap.current < USER_SCROLL_MS && !userKeeps.current && tapped.current?.()) { stuck.current = false; pin.stop(); return; }
            pin.follow();
        });
        ro.observe(inner);
        return () => {
            hold.off(); el.removeEventListener("pointerdown", pressed, true);
            ro.disconnect(); pin.stop(); glide.current = null;
        };
    }, [sessionKey]);
    // ONLY A PERSON'S OWN GESTURE STOPS THE TRANSCRIPT FOLLOWING THE NEWEST TURN. Reading `scroll` alone could not
    // tell the two apart, and they look identical: content arriving under the reader moves the bottom away exactly as
    // scrolling up does. So a session opened while its turns were still rendering would unstick itself half way
    // through and settle in the middle of the transcript instead of at the end — intermittently, because it depended
    // on whether an event landed between the content growing and the pin below catching up.
    //
    // Going back to the bottom re-sticks, gesture or not: arriving there is unambiguous. Except straight after a
    // citation jump, until the reader's next gesture: the step it opens grows, scroll anchoring can carry the view to
    // exactly the bottom, and re-sticking there let the next resize glide down, cancelling the smooth scroll to the
    // step (the jump then went nowhere, in about half the runs).
    const byUser = useRef(0);
    // A citation's own pointerdown (or Enter) lands here BEFORE its click fires the jump, which sets `jumped` again.
    // state: ui (whether the reader's last gesture was on the RUNNING step or an approval card, which keeps the follow, below)
    const userKeeps = useRef(false);
    const markUser = (e?: Event) => { byUser.current = Date.now(); jumped.current = false; userKeeps.current = keepsFollow(e?.target instanceof Element ? e.target : null); };
    // When the reader last TAPPED something in the transcript (a pointer down, Enter or Space, not on the scroller
    // itself, whose own pointer down is its scrollbar), for the observer above. A wheel, or a finger moving past a tap's
    // slop, is a scroll and clears it.
    // state: ui (the last tap's time and where the finger went down)
    const byTap = useRef(0), tapY = useRef(0);
    // state: ui (asks the control last tapped whether that tap opened it)
    const tapped = useRef<(() => boolean) | null>(null);
    const markTap = (e: PointerEvent | KeyboardEvent) => {
        markUser(e);
        // A person moving through the transcript gives up a step address's jump still waiting, so it cannot move them later:
        // a scroll key, or a press on the scroller itself (its scrollbar). `markScroll` is the wheel and the finger.
        if ("key" in e ? SCROLL_KEYS.has(e.key) : e.target === scroller.current) pendingJump.value = null;
        if (e.target === scroller.current) return;
        if ("key" in e && e.key !== "Enter" && e.key !== " ") return;
        byTap.current = Date.now();
        // Asked now, before the activation changes the control's state.
        tapped.current = watchOpen(e.target instanceof Element ? e.target : null);
        if ("key" in e) return;
        tapY.current = e.clientY;
    };
    const markScroll = (e: WheelEvent | TouchEvent) => {
        markUser(e);
        pendingJump.value = null;
        const t = "touches" in e ? e.touches[0] : null;
        if (!t || Math.abs(t.clientY - tapY.current) > 10) byTap.current = 0;
    };
    // READ, for the list's dot (read-marks.ts): this session's history is drawn, the end of it is on screen, and the
    // tab is visible. Asked when any of those can change: the session or its newest event, a scroll, the tab showing.
    const lastTs = summary?.lastTs ?? 0, status = summary?.status;
    const noteRead = () => {
        const el = scroller.current;
        if (!ready || !el || !status || document.visibilityState !== "visible") return;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) markRead(sessionKey, lastTs);
    };
    useEffect(() => {
        noteRead();
        document.addEventListener("visibilitychange", noteRead);
        return () => document.removeEventListener("visibilitychange", noteRead);
    }, [ready, sessionKey, lastTs, status]);
    // The mark is written to storage at most every couple of seconds while the session streams (view-mode.tsx); these
    // are the moments it must be written NOW: leaving the session, the page going away, the status changing.
    useEffect(() => {
        const hide = () => { if (document.visibilityState !== "visible") flushReadMarks(); };
        document.addEventListener("visibilitychange", hide);
        window.addEventListener("pagehide", flushReadMarks);
        return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("pagehide", flushReadMarks); flushReadMarks(); };
    }, [sessionKey]);
    useEffect(() => { flushReadMarks(); }, [status]);
    // A tap that OPENS something leaves the bottom too: one opening an earlier step is someone about to read it,
    // and following the bottom would carry the step they tapped off the screen. Except the RUNNING step: its output is
    // the bottom, so opening it keeps the follow, and only a scroll UP leaves. Without that exception the glide down to
    // the new bottom landed short of it within the gesture's window and stopped the follow just as the output began.
    // state: ui (where the scroller last was, to tell a scroll up from the follow's glide down)
    const lastTop = useRef(0);
    const onScroll = () => {
        const el = scroller.current;
        if (!el) return;
        noteRead();
        const up = el.scrollTop < lastTop.current - 1;
        lastTop.current = el.scrollTop;
        if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) { if (!jumped.current) stuck.current = true; }
        else if (Date.now() - byUser.current < USER_SCROLL_MS && (up || !userKeeps.current)) { stuck.current = false; glide.current?.stop(); }
    };
    // A citation sending the reader UP the transcript stops it following the bottom, or the step it opens grows
    // the content, the observer above pins back down, and the jump is overwritten before it lands.
    useEffect(() => {
        const off = () => { stuck.current = false; jumped.current = true; glide.current?.stop(); };
        document.addEventListener(STEP_JUMP_EVENT, off);
        return () => document.removeEventListener(STEP_JUMP_EVENT, off);
    }, []);

    const [resuming, setResuming] = useState(false);
    const canDrive = !!rt && rt.online && mayCommand(rt, "session.send", { key: sessionKey, summary }, store.host.self);
    // A RUNTIME THAT RUNS A SESSION WITH NO TAB keeps the composer for a run whose tab closed: the first message resumes
    // it with none (`resumesOnSend`), and the page chip beside send attaches it to a tab. Without it, the resume bar.
    const detached = !!rt?.capabilities.detachedResume;
    const canResume = resumableHere(rt, sessionKey, summary, store.host.self) && !detached;
    // A run the worker says has no tab: a banner in the resume bar's place, with "Bring it here" where this device may.
    const noTab = !!summary?.background?.noTab;
    const bringHere = !detached && mayBringHere(rt, sessionKey, summary, store.host.self);
    const noTabSays = noTabText(summary?.background, { pagePick: pagePickState(rt, sessionKey, summary, store.host.self) !== null });
    // A session whose page went away, opened while the form was up: the form is about THIS session, so it closes.
    // The page chip's attach form (`PagePick`), in the composer's place while it is up; about this session only.
    const [attaching, setAttaching] = useState(false);
    useEffect(() => { setResuming(false); setAttaching(false); }, [sessionKey]);
    const title = summary?.title || s?.title || summary?.task || s?.task || "Session";
    // WHERE IT RUNS, for the header's sub-line and the transcript's first line: the device only when there are several, and the page pick.
    // The phone app draws the page chip and its sheet natively: the embed gets no pick (a second "Pick a tab" control there is dead).
    const where = sessionWhere(store, rt, id, summary, sessionKey, native ? undefined : () => setAttaching(true));
    const waiting = approvalsToAnswer(rt, sessionKey, summary, store.host.self) > 0;
    const jumpToApproval = () => (scroller.current?.querySelector(".astep-approve") as HTMLElement | null)?.scrollIntoView({ block: "center", behavior: "smooth" });
    // The bar at the top exists for a gate several screens down a long run. When the gate is ON SCREEN it says,
    // in the loudest colour the page has, what the card right there already says with buttons — so in calm it
    // appears only when the card cannot be seen. The detail view keeps the panel's behaviour, because that is
    // what it is for.
    const [gateAway, setGateAway] = useState(false);
    useEffect(() => {
        const root = scroller.current;
        if (!waiting || !root || typeof IntersectionObserver === "undefined") { setGateAway(false); return; }
        let io: IntersectionObserver | undefined, frame = 0, tries = GATE_WAIT_FRAMES;
        // NOT RENDERED YET IS NOT THE SAME AS SCROLLED AWAY, and reading the two alike is what put a bar on screen
        // for a few frames of every reload: the summary says an approval is pending before the transcript's events
        // have arrived, so there is no card to find, and the bar announced a gate that was about to appear right
        // under it. Wait a few frames for the card first. Only when it still is not there is it genuinely out of
        // reach — a gate further back than the transcript draws (transcript-window.tsx) — and the bar is the only
        // thing that would say so.
        const look = (): void => {
            // The card to be answered: not one that has been answered and is folding away (an `ml.sh` ask card stays through its exit, and a run of
            // them leaves one at the top while the next is already up: watching that one reports the gate out of reach when it is removed).
            const card = root.querySelector(".astep-approve:not(.leaving):not(.closing)");
            if (!card) {
                // A call still drawn as it was written stands in for the step (and its card) for a moment: the card is coming, not out of reach.
                if (root.querySelector(".live-call")) tries = GATE_WAIT_FRAMES;
                if (tries-- <= 0) { setGateAway(true); return; }
                frame = requestAnimationFrame(look);
                return;
            }
            io = new IntersectionObserver(([e]) => setGateAway(!e.isIntersecting && e.target.isConnected), { root });
            io.observe(card);
        };
        look();
        return () => { cancelAnimationFrame(frame); io?.disconnect(); };
    }, [waiting, sessionKey, r]);
    // The phone app draws its own bar, from the same reading: it is chrome, and chrome up there is native.
    useEffect(() => onGate?.(waiting && gateAway), [onGate, waiting, gateAway]);
    // A citation whose step nothing can produce any more (not drawn, not loaded, not in the session's history) says
    // so: the click asked for something, and a transcript that neither moves nor speaks reads as a broken link.
    useEffect(() => {
        const said = (): void => store.notify("That step is no longer in this session's history.", "info");
        document.addEventListener(STEP_GONE_EVENT, said);
        return () => document.removeEventListener(STEP_GONE_EVENT, said);
    }, [store]);
    // A STEP ADDRESS's jump (`useHashRoute`) waits for the transcript to be drawn. A step already held is gone to at once;
    // any other waits for the subscription to finish backfilling too, since a session opened again is drawn from what was
    // held before, and a step that arrived since would be reported gone.
    const jump = pendingJump.value;
    const jumpNow = ready && jump?.key === sessionKey && (store.backfilled.value === sessionKey || !!s?.steps?.some((st) => st.seq === jump.seq));
    useEffect(() => {
        if (!jumpNow) return;
        pendingJump.value = null;
        scrollToStepSeq(jump!.seq, sessionKey);
    }, [jumpNow, jump, sessionKey]);
    // THE WAIT ENDS. With the runtime offline, or no `backfilled` ever, the jump is tried after WAIT_SILENT_MS, so it lands
    // or says the step is gone rather than moving the reader minutes later. With nothing drawn there is nothing to scroll,
    // and telling the transcript to stop following would leave it at its top when it does arrive: only the notice.
    const readyNow = useRef(ready);
    readyNow.current = ready;
    useEffect(() => {
        if (jump?.key !== sessionKey) return;
        const t = setTimeout(() => {
            if (pendingJump.peek() !== jump) return;
            pendingJump.value = null;
            if (readyNow.current) scrollToStepSeq(jump.seq, sessionKey);
            else announceGone();
        }, WAIT_SILENT_MS);
        return () => clearTimeout(t);
    }, [jump, sessionKey]);
    // Leaving the session before it was drawn gives the jump up: coming back to it later is not that click.
    useEffect(() => () => { if (pendingJump.peek()?.key === sessionKey) pendingJump.value = null; }, [sessionKey]);

    // NO HEADER BAND on a wide calm page: what it held has gone where each part belongs — the title into the
    // transcript (`Lede`), navigation and the page's tools to the left edge (the rail and the gear, `nav.tsx`). A
    // phone keeps the bar: it holds the way back, and there is no room for a rail beside a 390px column.
    const bare = native || (calm.value && !narrow);
    // ON A WIDE PAGE THE MODEL SITS IN THE COMPOSER, beside send: it is what the NEXT message goes to, so it belongs
    // where that message is written, and a pill in a header read as a stray control. A phone keeps it in its bar
    // (there is no room in a 390px box), and so does a session with no composer, where it is only information.
    const modelBelow = !narrow && !native && !!summary?.model && !!rt && canDrive && !canResume;
    // WHAT SHARES THE TOP-RIGHT CORNER, as classes on this element rather than `:has()` rules on it: a `:has` anchored
    // here is re-matched on every insert under it and restyles the whole transcript (docs/dev/chat-page.md, Traps).
    const corner = bare && !native;
    const waitingBar = !native && waiting && (gateAway || !calm.value);
    return (
        <main class={`chat-main${corner ? " has-corner" : ""}${waitingBar ? " has-waiting" : ""}`} data-rev={r} data-session={sessionKey}>
            {/* WIDE CALM HAS NO HEADER BAND to hang this off, and that is deliberate — but the session's own options
                still need a door, or the calm view (the default) is the one with no way to export what is in it. A
                single ⋮ in the corner is the least the page can put back and still answer "and this session?". */}
            {corner
                ? <div class="chat-more-corner"><SessionMenu store={store} s={summary} rt={rt} title={title} sessionKey={sessionKey} partial={partial} floating /></div>
                : null}
            {bare
                ? null
                : <div class="head chat-head">
                    {/* ONE PANE AT A TIME has an arrow. On a PHONE the list is the previous screen, so it goes back to it. In a COMPACT
                        window it does not navigate: `history.back()` returns to whatever page came before the session (Settings, when
                        the session was opened from there), so the arrow opens the list over the chat instead, with no history entry. */}
                    {narrow ? (layout === "compact" && sessions
                        ? <button class="hbtn chat-sheet-back" data-show-sessions aria-label="Show sessions" aria-haspopup="dialog" aria-expanded={sessions.open} {...cursorTipOn("Show sessions")} onClick={sessions.toggle}><IconBack /></button>
                        : <button class="hbtn chat-sheet-back" aria-label="Back to sessions" onClick={() => (pushedEntry ? history.back() : (view.value = { name: "list" }))}><IconBack /></button>) : null}
                    {/* A PHONE leads with the MODEL: the title is on the row you tapped to get here, and a 390px bar
                        spent on it again says nothing new, where the model is what the next reply comes from. The
                        title is still one tap away, at the top of the ⋮ menu. */}
                    <span class="chat-head-title">
                        {phone && summary?.model && rt ? <ModelTop store={store} rt={rt} model={summary.model} sessionKey={sessionKey} summary={summary} /> : <b>{truncate(title, 120)}</b>}
                        {where ? <span class="chat-head-sub">{where}</span> : null}
                    </span>
                    <span class="sp" />
                    {!phone && !modelBelow && summary?.model && rt ? <ModelTop store={store} rt={rt} model={summary.model} sessionKey={sessionKey} summary={summary} /> : null}
                    {narrow ? <><SessionMenu store={store} s={summary} rt={rt} title={summary?.model ? title : undefined} sessionKey={sessionKey} partial={partial} /></>
                        : <>
                            <DeviceViews extras={extras} rt={rt} />
                            <ViewToggle />
                            {id ? <Hash hash={id.hash} /> : null}
                            {/* IN-CHAT options, beside (not inside) the page-wide ones: looking at this session's
                                page, exporting this session. `Look at the page` was a camera icon of its own here,
                                which spent a header button on the one action and left the rest nowhere to go. */}
                            <SessionMenu store={store} s={summary} rt={rt} title={title} sessionKey={sessionKey} partial={partial} />
                        </>}
                </div>}
            {waitingBar ? <button class="chat-waiting" onClick={jumpToApproval}>Waiting on your approval<span class="chat-waiting-go">Review ›</span></button> : null}
            <div class="view chat-transcript fade-edges" ref={scroller} onScroll={onScroll}
                onWheel={markScroll} onTouchMove={markScroll} onPointerDown={markTap} onKeyDown={markTap}>
                <div ref={content}>
                    {bare ? <Lede title={title} where={where} rt={rt} summary={summary} id={id} store={store} sessionKey={sessionKey} native={native || modelBelow} /> : null}
                    <EarlierEdge store={store} sessionKey={sessionKey} scroller={scroller} rtName={rt?.name} truncated={truncated} />
                    {s && ready ? <HistoryPaint.Provider value={firstPaint}><DetailView key={sessionKey} hash={sessionKey} /></HistoryPaint.Provider>
                        : s ? <SessionWaiting wait={wait} name={rt?.name} onRetry={() => store.retry(sessionKey)} />
                        : !summary && !rt ? <div class="empty">Session not found.</div>
                        // Older events exist, so what is missing is not lost: the edge above says it is loading them, or why it could not.
                        : store.empty.value.has(sessionKey) && partial === "more" ? null
                        : store.empty.value.has(sessionKey) ? <div class="empty">This session's start was not recorded, so there is nothing to show.</div>
                            : <SessionWaiting wait={wait} name={rt?.name} onRetry={() => store.retry(sessionKey)} />}
                </div>
            </div>
            {/* A run whose page is gone cannot be sent to, so the composer is replaced by the one thing that WOULD
                work: picking it up somewhere else. `canResume` is false while its tab is still open, so the two
                never both offer to continue the same run. */}
            {native ? null : noTab && id && rt ? (
                resuming && bringHere
                    ? <ResumeSession store={store} rt={rt} session={{ runtime: id.runtime, hash: id.hash }} extras={extras}
                        onResumed={() => setResuming(false)} onCancel={() => setResuming(false)} />
                    : noTabSays ? <div class="chat-notab" role="status">
                        <span class="chat-notab-what">{noTabSays}</span>
                        {/* The button group is a row at the end, so a Stop can sit beside "Bring it here" later. */}
                        <span class="chat-notab-actions">
                            {bringHere ? <button class="chat-resume-go" onClick={() => setResuming(true)}>Bring it here</button> : null}
                        </span>
                    </div> : null
            ) : null}
            {native ? null : !noTab && canResume && id && rt ? (
                resuming
                    ? <ResumeSession store={store} rt={rt} session={{ runtime: id.runtime, hash: id.hash }} extras={extras}
                        onResumed={() => setResuming(false)} onCancel={() => setResuming(false)} />
                    : <button class="chat-resume" onClick={() => setResuming(true)}>
                        <span class="chat-resume-what">The tab this run worked in has closed.</span><span class="chat-resume-go">Resume on a page</span>
                    </button>
            ) : s && canDrive && !(noTab && canResume) ? <HistoryPaint.Provider value={!ready || firstPaint}><Composer s={s} multiline keys={{ learned: knowsKeys(keyUse.value), used: noteKeyUse }}
                tools={composerTools(store, rt, summary, sessionKey, modelBelow)}
                plus={composerPlus(pagePickState(rt, sessionKey, summary, store.host.self), sessionKey, () => setAttaching(true))} /></HistoryPaint.Provider>
                : s && rt && !(noTab && canDrive) ? <div class="chat-readonly">{!rt.online ? `${rt.name} is offline. You can read this session, and send to it once it is back.` : `This device may watch sessions on ${rt.name}, not drive them.`}</div>
                    : null}
            {/* The attach form is a dialog OVER the composer, beside it rather than in its place: in its place, opening
                the page chip unmounted the composer, and the bar under the backdrop vanished. */}
            {!native && !(!noTab && canResume) && attaching && (detached || !!rt?.capabilities.detachTab) && id && rt ? <ResumeSession store={store} rt={rt} session={{ runtime: id.runtime, hash: id.hash }} extras={extras} attach fromTab={summary?.page?.tabId != null && !!rt.capabilities.detachTab}
                onResumed={() => setAttaching(false)} onCancel={() => setAttaching(false)} /> : null}
        </main>
    );
}

/**
 * The buttons for this device's OWN views (`src/chat/extras.ts`), and the pane one of them opens.
 *
 * Both are asked twice before they appear: the RUNTIME has to report the capability, and this DEVICE has to be able
 * to draw it. The second question is what keeps the page honest — a phone reaching a browser over the hub gets
 * neither, not because it is a phone but because it holds no implementation, and nothing here asks which it is.
 */
function DeviceViews({ extras, rt }: { extras?: ChatExtras; rt?: RuntimeInfo }) {
    if (!rt || !extras) return null;
    const graphs = rt.capabilities.resourcePanel && extras.resourcePanel?.(rt.id) != null;
    const bench = rt.capabilities.pythonBench && extras.bench?.(rt.id) != null;
    if (!graphs && !bench) return null;
    const on = pane.value === "resource";
    return (
        <>
            {graphs ? (
                <button class={`tt hbtn${on ? " on" : ""}`} aria-label="The box" aria-pressed={on} onClick={() => setPane(on ? null : "resource")}>
                    <IconVram /><span class="tt-pop left" role="tooltip">{on ? "Close the box's panel" : `What ${rt.name} is running, and what it is using`}</span>
                </button>
            ) : null}
            {bench ? (
                <button class={`tt hbtn${benchOpen.value ? " on" : ""}`} aria-label="Python bench" aria-pressed={benchOpen.value}
                    onClick={() => (benchOpen.value ? (benchOpen.value = false) : openBench())}>
                    <IconBench /><span class="tt-pop left" role="tooltip">A Python bench against the same sandbox a run uses</span>
                </button>
            ) : null}
        </>
    );
}

/**
 * WHAT YOU ARE READING, at the top of it rather than in a band above it.
 *
 * The header was a permanent strip holding a title you need once — when you arrive — and never again while you
 * read. Here it is the transcript's first line, so it is there when you land on the session and gone the moment
 * you scroll, which is exactly how long it is worth the room.
 */
function Lede({ title, where, rt, summary, id, store, sessionKey, native }: {
    title: string; where: preact.ComponentChildren; rt?: RuntimeInfo; summary?: SessionSummary; id: SessionId | null; store: ChatStore; sessionKey: SessionKey;
    /** the model is shown elsewhere: the phone app's header, or a wide page's composer */
    native?: boolean;
}) {
    const peek = usePeek(store, id, rt, sessionKey, summary);
    return (
        <div class="chat-lede">
            <b class="chat-lede-title">{truncate(title, 120)}</b>
            {/* THE MODEL IS PART OF WHAT THIS SESSION IS, not a control sitting above it. On its own line it drew as a
                filled pill under the title with nothing to do with the title, and read as a stray dropdown. Here it
                joins the line that already says where the session runs and what page it is on, in the same quiet text
                the composer's picker uses: still openable, no longer announcing itself. */}
            <span class="chat-lede-sub">
                {where}
                <PagePeek peek={peek} />
                {!native && summary?.model && rt
                    ? <>{where ? <span class="chat-lede-sep" aria-hidden="true">·</span> : null}<ModelTop store={store} rt={rt} model={summary.model} sessionKey={sessionKey} summary={summary} quiet /></>
                    : null}
            </span>
        </div>
    );
}

/** A `data:` / `blob:` image as a Blob, for saving it. Null when it is neither, or the encoding is broken. */
async function imageBlob(src: string): Promise<Blob | null> {
    try { return await (await fetch(src)).blob(); } catch { return null; }
}

/**
 * The web adapter's full-size image view — and the one place a screenshot or a plot can be KEPT.
 *
 * A picture a run produced is the sort of thing you want out of the page (into a message, a ticket, a notebook),
 * and until now the only ways were the whole-run export or a right-click, which on a `blob:` URL a page minted
 * gives a file named after nothing. Saving goes through the platform, because what a save IS differs by device:
 * a download on a desktop, the share sheet on a phone.
 */
export function Lightbox({ platform }: { platform: ClientPlatform }) {
    const src = lightboxSrc.value;
    if (!src) return null;
    const close = () => { lightboxSrc.value = null; };
    const save = async (): Promise<void> => {
        const blob = await imageBlob(src);
        if (!blob) return;
        const ext = (/^data:image\/([a-z0-9.+-]+)/i.exec(src)?.[1] || blob.type.split("/")[1] || "png").replace("svg+xml", "svg");
        platform.saveFile(`window-ml-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.${ext}`, blob);
    };
    return (
        <OverlayShell label="Image" onClose={close} controls={<>
            <button class="tt hbtn" aria-label="Save this image" onClick={() => void save()}>
                <IconSave /><span class="tt-pop left" role="tooltip">Save this image</span>
            </button>
            <button class="tt hbtn" aria-label="Close" onClick={close}>
                <IconClose /><span class="tt-pop left" role="tooltip">Close (Esc)</span>
            </button>
        </>}>
            <img src={src} alt="" />
        </OverlayShell>
    );
}

/** The chat page. */
export function ChatApp({ store, platform, extras }: { store: ChatStore; platform: ClientPlatform; extras?: ChatExtras }) {
    store.ui = clientUi(platform);
    loadFilesOpen(platform.prefs);
    const layout = useLayout(platform.kind === "native");
    const narrow = layout !== "wide";
    useHashRoute();
    const v = view.value;
    const key = v.name === "detail" ? v.hash : null;
    // The new-session form is deliberately NOT in the URL, unlike the open session: it holds what someone is part
    // way through typing, and a link to a half-written message is not a thing anyone wants to share or reload into.
    // WHAT is being started, and WHERE. The runtime is carried because a start can begin at a device — the `+` on a
    // runtime's group in the list — and arriving at the form with the machine already chosen is the whole point of it.
    const [starting, setStarting] = useState<{ kind: StartKind; runtime?: string } | null>(null);
    // WHOSE box the device's own views describe: the open session's runtime, or — with nothing open — the first
    // one that offers anything. Never "the local one": that question is not asked anywhere on this page.
    const openRt = key ? store.runtime(parseSessionKey(key)?.runtime ?? "") : undefined;
    // Asked per VIEW: reading a session on a machine that has no graphs must not take the graphs of one that does out
    // of the menu. Every label names the machine it describes, so falling back is never ambiguous about whose it is.
    const offering = (can: (r: RuntimeInfo) => boolean): RuntimeInfo | undefined =>
        openRt && can(openRt) ? openRt : store.runtimes.value.find((r) => r.online && can(r));
    const graphsRt = offering((r) => !!r.capabilities.resourcePanel && extras?.resourcePanel?.(r.id) != null);
    const benchOwner = offering((r) => !!r.capabilities.pythonBench && extras?.bench?.(r.id) != null);
    // No runtime capability is asked for the execution log: the graphs describe a box the RUNTIME reports on,
    // while the log is read out of the device's own worker — so being able to draw it is the whole question.
    const logRt = offering((r) => extras?.runLog?.(r.id, null) != null);
    // Only the OPEN session's hash, and only when that session is on the runtime whose log this is. Showing one
    // runtime's mechanics under another's transcript is the confident lie `ChatExtras` exists to prevent; with
    // nothing open the panel stays openable and says so itself.
    const openOn = key ? parseSessionKey(key) : null;
    const logRun = logRt && openOn?.runtime === logRt.id ? openOn.hash : null;
    const aside = pane.value === "resource" && graphsRt ? extras?.resourcePanel?.(graphsRt.id) : null;
    const bench = benchOpen.value && benchOwner ? extras?.bench?.(benchOwner.id) : null;
    const runLog = logOpen.value && logRt ? extras?.runLog?.(logRt.id, logRun) : null;
    // The run's state follows the open session the same way, and for the same reason.
    const stateRt = offering((r) => extras?.runState?.(r.id, null) != null);
    const stateRun = stateRt && openOn?.runtime === stateRt.id ? openOn.hash : null;
    const runState = stateOpen.value && stateRt ? extras?.runState?.(stateRt.id, stateRun) : null;
    // The open panels, for the dock to place (dock.tsx): each is docked where this device last put it.
    const panels: DockPanel[] = [];
    if (aside) panels.push({ id: "resource", title: "Resources", icon: <IconVram />, body: aside, close: () => setPane(null),
        tip: `What ${graphsRt!.name} is running, and what it is using` });
    if (bench) panels.push({ id: "bench", title: "Python bench", icon: <IconBench />, body: bench, close: () => { benchOpen.value = false; },
        tip: `Python against ${benchOwner!.name}'s sandbox, the one a run's python_exec uses` });
    // The tab's tooltip carries what this panel IS. It was a paragraph above the records, in the one region whose
    // width is the scarce thing; on the tab it is read once, by whoever is wondering, and costs the log nothing.
    if (runLog) panels.push({ id: "runlog", title: "Execution log", icon: <IconLog />, body: runLog, close: () => setLogOpen(false),
        tip: <>What {logRt!.name}'s machinery did under the run you are reading<span class="tt-note">{RUN_LOG_ABOUT}</span></> });
    if (runState) panels.push({ id: "state", title: "Run state", icon: <IconRows />, body: runState, close: () => setStateOpen(false),
        tip: <>What the run you are reading holds right now on {stateRt!.name}<span class="tt-note">Its pointers, approvals, grants and context, as the worker has them. Hover a name for what it is, who sees it and what loses it.</span></> });
    // The files panel: closed until opened, and only for the open session when its runtime has said it lists files. It is a dock
    // panel like the rest, on the right edge until it is moved. The phone's own app draws none yet (it embeds `SessionPane`).
    const filesKey = key && !mainView.value && !starting && filesOpen.value && store.filesCount.value.has(key) ? key : null;
    if (filesKey) panels.push({ id: "files", title: "Files", icon: <IconFile />, body: <FilesPanel key={filesKey} store={store} sessionKey={filesKey} />, close: () => setFilesOpen(false), kind: "user",
        tip: "The files this session holds: attached, made by the agent, and mounted" });
    // An edits row's "go to" (file-goto.ts): this page answers it, and opening the panel for it is the person's own gesture.
    useEffect(() => { fileGoToHere.value = true; return () => { fileGoToHere.value = false; }; }, []);
    useEffect(() => fileGoTo.subscribe(() => { const a = fileGoTo.peek(); if (a && key && a.hash === parseSessionKey(key)?.hash) setFilesOpen(true); }), [key]);
    // The runtime whose settings this device may edit: one that reports `localSettings` and this device can draw.
    // Not gated on `online`: these read and write this browser's own storage, which needs no worker, and the browser
    // stops an idle worker every half minute, which took the Extension tab away with it.
    const settingsRt = store.runtimes.value.find((r) => r.capabilities.localSettings && extras?.settings?.(r.id) != null);
    const main = mainView.value;
    useEffect(() => { if (key) store.open(key); else store.close(); }, [key]);
    // An address's summary page waits for its session only while that session is the open view.
    useEffect(() => {
        const k = summaryFor.value, v = view.value;
        if (k && !(v.name === "detail" && v.hash === k) && !store.index.value.has(k)) { summaryFor.value = null; summaryTab.value = "summary"; summaryPolicy.value = null; }
    }, [key]);
    useEffect(() => { if (key) { setStarting(null); mainView.value = null; } }, [key]);   // opening a session puts the form and the search page away
    // The compose button opens the start page: it closes whatever is open, because the start page IS the empty page.
    // A COMPACT window's session list is a drawer over the open session, closed whatever `listOpen` says, and never written to it:
    // widening the window shows the person's saved choice again.
    const [drawer, setDrawer] = useState(false);
    const drawerHome = layout === "compact" && !!key && !starting && !main;
    useEffect(() => setDrawer(false), [key, main, starting, layout]);
    const closeDrawer = useCallback(() => setDrawer(false), []);
    const toggleDrawer = useCallback(() => setDrawer((o) => !o), []);
    const start = (k: StartKind, runtime?: string) => { mainView.value = null; setStarting({ kind: k, ...(runtime ? { runtime } : {}) }); if (key) view.value = { name: "list" }; };
    // Held through a worker restart (START_GRACE_MS): the page does not trade the start page for "Pick a session" and
    // back each time the browser stops an idle worker.
    const canStart = useHeldTrue(startableOn(store, "agent").length > 0 || startableOn(store, "chat").length > 0, START_GRACE_MS);
    const cert = useOwnCert(platform.pairing, store, extras);
    const att = useAttention(store, extras, cert);
    // WHAT REACHES SOMEONE WHO IS NOT LOOKING AT THIS PAGE: the certificate's deadlines while the page is alive, and
    // an approval arriving while they are elsewhere. Silent until the Settings row has been pressed (notify.ts).
    useNotifications(cert, store);
    // THE SAME COUNT, ON THE ICON, where this page is installed as an app: the badge is what the inbox says, so a
    // phone or an iPad on a home screen shows a run waiting without being opened. A tab and a packaged app are both
    // left alone (app-badge.ts).
    const attN = attentionCount(att.items);
    useEffect(() => setAppBadge(attN), [attN]);
    const gear = <><AttentionButton items={att.items} /><GearMenu graphsRt={graphsRt} benchRt={benchOwner} logRt={logRt} stateRt={stateRt} /></>;
    const gearWide = <><AttentionButton items={att.items} labelled /><GearMenu graphsRt={graphsRt} benchRt={benchOwner} logRt={logRt} stateRt={stateRt} labelled /></>;
    // The sheet is always there: this page's own display settings need no runtime; the browser's settings join them
    // where a runtime offers them and this device can draw them.
    const browserSettings = settingsRt ? extras?.settings?.(settingsRt.id) : null;
    const housekeeping = settingsRt ? extras?.housekeeping?.(settingsRt.id) : null;
    return (
        <div class={`chat${narrow ? " narrow" : ""}${layout === "phone" ? " phone" : layout === "compact" ? " compact" : ""}${calm.value ? " calm" : ""}${!narrow && !listOpen.value ? " list-hidden" : ""}${startFieldShown.value ? " start-field" : ""}`}
            style={{ "--code-fs": `${codeSize.value}px`, "--panel-fs": `${panelSize.value}px` }}>
            <ContextMenu />
            <CursorTipLayer />
            {!narrow && !listOpen.value ? <Rail store={store} onStart={start} gear={gear} /> : null}
            {(!narrow || (!key && !starting && !main)) ? <SessionList store={store} activeKey={key} narrow={narrow} onStart={start} gear={gear} gearWide={gearWide} /> : null}
            {drawerHome ? <SessionsDrawer open={drawer} onClose={closeDrawer}><SessionList store={store} activeKey={key} narrow={narrow} onStart={start} gear={gear} gearWide={gearWide} /></SessionsDrawer> : null}
            <DockFrame panels={panels} narrow={narrow}>
            {main === "search" && (!narrow || !key) ? <SearchPage store={store} narrow={narrow} />
                : main === "attention" ? <AttentionPage items={att.items} extras={extras} />
                : main === "tasks" ? <TasksPage store={store} />
                : main === "settings" ? <SettingsPage browser={browserSettings} housekeeping={housekeeping} pairing={platform.pairing} store={store} />
                : (starting || (!key && !narrow)) && canStart ? (
                    <main class="chat-main chat-home">
                        {calm.value || narrow ? null : (
                            <div class="head chat-head">
                                <span class="sp" />
                                <DeviceViews extras={extras} rt={graphsRt ?? benchOwner} />
                                <ViewToggle />
                            </div>
                        )}
                        <StartPage store={store} extras={extras} narrow={narrow} initialKind={starting?.kind} initialRuntime={starting?.runtime}
                            back={narrow ? <button class="hbtn chat-sheet-back" aria-label="Back to sessions" onClick={() => setStarting(null)}><IconBack /></button> : null}
                            onStarted={(k) => { setStarting(null); openSession(k); }} />
                    </main>
                )
                    : key ? <SessionPane store={store} sessionKey={key} layout={layout} sessions={drawerHome ? { open: drawer, toggle: toggleDrawer } : undefined} />
                        : !narrow ? (
                            <main class="chat-main">
                                {/* The same shape as an open session: nothing across the top on a calm page, the
                                    way back and the page's tools at the left edge. */}
                                {calm.value ? null : (
                                    <div class="head chat-head">
                                        <span class="sp" />
                                        <DeviceViews extras={extras} rt={graphsRt ?? benchOwner} />
                                        <ViewToggle />
                                    </div>
                                )}
                                <div class="empty chat-pick">Pick a session.</div>
                            </main>
                        ) : null}
            </DockFrame>
            <Notices store={store} />
            <Lightbox platform={platform} />
            <FilePreviewOverlay store={store} />
            <DeleteConfirm store={store} />
            <RenameDialog store={store} />
            <GroupDialog />
            <SessionSummaryDialog store={store} extras={extras} />
            <ExportChat />
        </div>
    );
}
