// session-summary.tsx — the session summary page: what one session is and what it holds, opened from its "..." menu.
//
// docs/spec/SESSION_SUMMARY.md. The page READS: every line comes from a source that answers it for this session, and a
// field with no source, or whose source answers "unknown", draws NOTHING on the summary tab (no zero, no "idle", no
// dash). The summary tab draws from the index row (`SessionSummary`) and the runtime (`RuntimeInfo`), plus the token
// totals where this page has read the session's calls (`sessionMap`); each other tab is mounted from its own module.

import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { RuntimeInfo, SessionKey, SessionKind, SessionStatus, SessionSummary } from "../session/session-host";
import { sessionKey } from "../session/session-host";
import type { ChatStore } from "./chat-store";
import { Dialog } from "../sidebar/dialog";
import { useFadeEdges } from "./fade-edges";
import { HoverCard } from "../sidebar/hover-card";
import { fmtAge } from "../sidebar/timestamps";
import { truncate } from "../sidebar/format";
import { approvalsPending, STATUS_LABEL } from "./status-words";
import { CopyBtn, cursorTipOn } from "../sidebar/ui-kit";
import { IconClose } from "../sidebar/icons";
import type { ChatExtras } from "./extras";
import { ResourcesTab, SessionUsage } from "./session-resources";
import { TasksPill, TasksTab } from "./task-list";
import { tasksPillWords } from "./task-rows";
import { services } from "../sidebar/services";
import { rev, sessionMap, type Session } from "../sidebar/store";
import { liveOutTokens, usageSamples } from "../sidebar/transcript/usage";
import { runStats } from "../contract/contract-chat";
import { SummaryTab, SUMMARY_TABS } from "./route";
import { AccessTab } from "./session-access";
import type { PolicyRow } from "../sw/sw-policy-view";
import { tabFocus } from "./page-chip";
import { SessionFiles } from "./session-files";

/** The session whose summary is open, by key, or null. One at a time, drawn by `SessionSummaryDialog`, which reads the
 *  row and the runtime LIVE from the store so the page follows the session while it is open. */
export const summaryFor = signal<SessionKey | null>(null);   // state: ui — which summary page is open
/** The open summary page's tab: the router reads and writes it with the page's address (`s/<key>/summary/<tab>`). */
export const summaryTab = signal<SummaryTab>("summary");   // state: ui — the open summary page's tab
/** The one policy the Access tab shows, with the session it was asked for: another session's page never reads it. The
 *  router reads and writes it with the address (`s/<key>/summary/access/<policy id>`). */
export const summaryPolicy = signal<{ key: SessionKey; id: string } | null>(null);   // state: ui — the Access tab's filter

/**
 * Open a session's summary page on its Access tab, showing one policy: the ONE call for "which policy was that?".
 * An id the session does not have (deleted since, or another session's) shows that it no longer exists.
 * @param key the session
 * @param id the policy's id
 */
export function openSessionPolicy(key: SessionKey, id: string): void {
    summaryTab.value = "access"; summaryPolicy.value = { key, id }; summaryFor.value = key;
}

/** The summary tab's words for a status: the list's words where it has them, and the two the list leaves unsaid. */
const STATE_WORDS = { running: "running", done: "finished", ...STATUS_LABEL } satisfies Partial<Record<SessionStatus, string>>;

/** The summary tab's word for each kind of session. Total, so a new kind fails to compile here rather than read as a chat. */
const KIND_WORDS = { chat: "Chat", agent: "Agent run", embed: "Embed" } satisfies Record<SessionKind, string>;

/** One line of the summary tab: a label and its value. `key` names the field, for a test and a stable list key. */
export interface SummaryLine { key: string; label: string; value: string }

/**
 * A session's running token totals in words, "525,735 in, 6,190 out": every finished call's usage summed, plus the
 * running count of the call streaming now. Null where no call has reported anything; a figure with no source is left out.
 * @param sess the reducer's session, undefined while this page has not read it
 */
export function tokenTotalsWords(sess: Session | undefined): string | null {
    if (!sess) return null;
    const rs = runStats(usageSamples(sess));
    const out = rs.outTokens + liveOutTokens(sess);
    if (!rs.calls) return out > 0 ? `${out.toLocaleString()} out` : null;
    return `${rs.inTokens.toLocaleString()} in, ${out.toLocaleString()} out`;
}

/**
 * WHERE A SESSION IS NOW, as a tab: on one (`tab`), on a tab the person cannot see (`hidden`, which no runtime reports
 * yet: a run that spawns an invisible tab will, and it must never read as a tab you can bring forward), or on none
 * (`none`: detached, its tab closed, or started with no tab). `url` is the tab's page as the runtime last reported it, and
 * may be empty (privacy mode covered the tab, or the switch could not be read). `title` is that page's own, and only
 * while the run is still on the page it was recorded for: after a navigation the browser's report carries no title.
 */
export type TabState = { kind: "tab"; url: string; title?: string } | { kind: "hidden"; url: string } | { kind: "none" };

/**
 * The tab a session is on NOW, from the index row: `page.tabId` set means a tab holds it (a move or a resume rewrites
 * `page`; a detach or a closed tab clears the id), and `currentPage` is where that tab has navigated since. Null for a
 * session that never had a page and is not an agent run (a plain chat): it is not "off a tab", it was never on one.
 * @param s the index row
 */
export function tabState(s: SessionSummary): TabState | null {
    if (s.page?.tabId != null) {
        const title = s.currentPage ? undefined : s.page.title;
        return { kind: "tab", url: s.currentPage?.url ?? s.page.url, ...(title ? { title } : {}) };
    }
    if (!s.page && s.kind !== "agent") return null;
    return { kind: "none" };
}

/**
 * A tab state in words: the title and the site (the host) for a list's hover card, the title and the whole address for
 * the summary page. A tab with no address says so rather than drawing an empty line.
 * @param t the tab state
 * @param full the whole URL (the summary page) rather than the host (the hover card)
 */
export function tabWords(t: TabState, full: boolean): string {
    if (t.kind === "none") return "No tab";
    const where = !t.url ? "address not known" : full ? t.url : hostOf(t.url);
    if (t.kind === "hidden") return `Hidden tab — ${where}`;
    return t.title ? `${t.title} — ${where}` : where;
}

/** A URL's host, or the whole string when it does not parse: a runtime's page URL is untrusted input. */
function hostOf(url: string): string {
    try { return new URL(url).host || url; } catch { return url; }
}

/**
 * The summary tab's lines for one session, in the spec's order, each only where its source answers it.
 *
 * Absent sources are ABSENT lines: no `model` (or `null`, "not known"), no `startedBy`, no `page`. Open asks are
 * drawn only above zero: zero is the ordinary case, and a session waiting on a person already says so in its state.
 * A runtime's timestamps are put on this client's clock through `clockOffsetMs` before they are aged.
 * @param s the index row
 * @param rt the runtime the session is on
 * @param now this client's clock, epoch ms
 * @param tokens the session's token totals in words (`tokenTotalsWords`), where the caller has them
 */
export function summaryLines(s: SessionSummary, rt: RuntimeInfo, now: number, tokens?: string | null): SummaryLine[] {
    const off = rt.clockOffsetMs ?? 0;
    const local = (ts: number) => ts - off;
    const out: SummaryLine[] = [];
    const state = STATE_WORDS[s.status];
    if (state) out.push({ key: "state", label: "State", value: state });
    if (s.pendingApprovals > 0) out.push({ key: "asks", label: "Open asks", value: approvalsPending(s.pendingApprovals) });
    if (Number.isFinite(s.lastTs)) out.push({ key: "last", label: "Last activity", value: `${fmtAge(Math.max(0, now - local(s.lastTs)))} ago` });
    out.push({ key: "kind", label: "Kind", value: KIND_WORDS[s.kind] });
    if (typeof s.model === "string" && s.model) out.push({ key: "model", label: "Model", value: s.model });
    if (tokens) out.push({ key: "tokens", label: "Tokens", value: tokens });
    out.push({ key: "runtime", label: "Runtime", value: rt.online ? rt.name : `${rt.name} (offline)` });
    // The tab it is on NOW, or that it is on none (Shane, 2026-12-16: where it started is history the person can no longer
    // act on, since a run moves between tabs and can start or carry on with none).
    const tab = tabState(s);
    if (tab) out.push({ key: "tab", label: "Tab", value: tabWords(tab, true) });
    if (Number.isFinite(s.createdTs)) {
        const when = new Date(local(s.createdTs)).toLocaleString();
        const by = s.startedBy?.name;
        out.push({ key: "started", label: "Started", value: by ? `${when}, by ${by}` : when });
    }
    return out;
}

/** The fields of the SHORT FORM: the few lines a list row shows in its hover card. A subset of `summaryLines`' keys, so the
 *  wording and the "no source, no line" rule stay that function's; the order is its order too. `runtime` is drawn only
 *  where the list shows more than one runtime (`shortFormLines`). */
export const SHORT_FORM_KEYS: readonly string[] = ["state", "asks", "last", "kind", "model", "runtime", "tab"];

/**
 * The short form of a session's summary: `summaryLines` filtered to `SHORT_FORM_KEYS`, so a field with no source is absent.
 * The tab line names the SITE, not the whole address, and the machine is named only when there are two or more runtimes
 * to tell apart: with one, every session is on it and the line says nothing.
 * @param s the index row
 * @param rt the runtime the session is on
 * @param now this client's clock, epoch ms
 * @param runtimes how many distinct runtimes the list shows
 */
export function shortFormLines(s: SessionSummary, rt: RuntimeInfo, now: number, runtimes = 1): SummaryLine[] {
    const tab = tabState(s);
    return summaryLines(s, rt, now)
        .filter((l) => SHORT_FORM_KEYS.includes(l.key) && (l.key !== "runtime" || runtimes >= 2))
        .map((l) => (l.key === "tab" && tab ? { ...l, value: tabWords(tab, false) } : l));
}

/**
 * The HOVER CARD of a session row in the chat page's list: the session's title over its short form (state, model, last
 * activity, open asks), each only where its source answers. It wraps the row's TITLE text, not the row, so the row's click,
 * its `⋮` and its dot, stamp and chip tips are untouched; a touch pointer opens no card (`HoverCard`).
 * @gallery {"s":{"id":{"runtime":"local","hash":"a1b2c3d4"},"kind":"agent","status":"waiting","title":"Plot the fare prices","model":"qwen3:32b","createdTs":1795100000000,"lastTs":1795103000000,"pendingApprovals":2,"saved":true},"rt":{"id":"local","name":"This browser","kind":"browser","online":true,"contractVersion":1,"capabilities":{},"grants":[]},"title":"Plot the fare prices","now":1795103120000}
 * @gallery-flow card tests/gallery-flows/SessionHoverCard.mjs {"s":{"id":{"runtime":"local","hash":"a1b2c3d4"},"kind":"agent","status":"waiting","title":"Plot the fare prices","model":"qwen3:32b","createdTs":1795100000000,"lastTs":1795103000000,"pendingApprovals":2,"saved":true},"rt":{"id":"local","name":"This browser","kind":"browser","online":true,"contractVersion":1,"capabilities":{},"grants":[]},"title":"Plot the fare prices","now":1795103120000}
 * @group chat
 */
export function SessionHoverCard({ s, rt, title, now = Date.now(), runtimes = 1 }: { s: SessionSummary; rt: RuntimeInfo; title: string; now?: number;
    /** how many distinct runtimes the list shows: the machine is named from two */
    runtimes?: number }) {
    const lines = shortFormLines(s, rt, now, runtimes);
    const card = (
        <div class="sum-hc">
            <div class="sum-hc-title">{truncate(title, 120)}</div>
            <dl class="sum-lines">{lines.map((l) => <div class="sum-line" key={l.key} data-field={l.key}><dt>{l.label}</dt><dd>{l.value}</dd></div>)}</dl>
        </div>
    );
    return <HoverCard card={card}>{truncate(title, 90)}</HoverCard>;
}

/** Px of the tab strip's edge its fade covers (`--fade-r`, sidebar.css): the open tab is kept clear of it. */
const STRIP_FADE = 40;

const TAB_NAME: Record<SummaryTab, string> = { summary: "Summary", usage: "Usage", resources: "Resources", files: "Files", access: "Access", tasks: "Tasks" };

/**
 * The Access tab with its rows read: this session's policies through `services().sessionPolicies`, read again when any
 * policy changes. Rows are held with the session they were read for, so another session's are never drawn while the new
 * ones are on their way, and an answer overtaken by a newer read is dropped.
 * @gallery none reads the worker; `AccessTab` is the presentational tab, drawn in its own entry
 */
function AccessPane({ s, focus, onAll }: { s: SessionSummary; focus?: string; onAll: () => void }) {
    const key = sessionKey(s.id);
    const [got, setGot] = useState<{ key: SessionKey; rows: PolicyRow[] | null } | null>(null);
    useEffect(() => {
        let turn = 0;
        const read = (): void => {
            const mine = ++turn;
            const put = (rows: PolicyRow[] | null): void => { if (mine === turn) setGot({ key, rows }); };
            const ask = services().sessionPolicies;
            if (!ask) { put(null); return; }
            ask(key).then(put, () => put(null));
        };
        read();
        const off = services().onPoliciesChanged?.(read);
        return () => { turn = -1; off?.(); };
    }, [key]);
    return <AccessTab rows={got?.key === key ? got.rows : undefined} focus={focus} onAll={onAll} />;
}

/** The summary tab's list. It subscribes to `rev` (the session is mutated in place), so the totals move while a run goes. */
function SummaryList({ s, rt, now, mapKey, showTab }: { s: SessionSummary; rt: RuntimeInfo; now: number; mapKey: string; showTab?: () => void }) {
    const r = rev.value;   // kept in the output below: the minifier drops a bare read
    const lines = summaryLines(s, rt, now, tokenTotalsWords(sessionMap.get(mapKey)));
    return (
        <dl class="sum-lines" data-rev={r}>{lines.map((l) => <div class="sum-line" key={l.key} data-field={l.key}><dt>{l.label}</dt>
            <dd>{l.key === "tab" && showTab ? <button type="button" class="sum-go" data-inline-target {...cursorTipOn("Bring this tab to the front")} onClick={showTab}>{l.value}</button> : l.value}</dd></div>)}</dl>
    );
}

/**
 * One session's summary page: its title and id, a tab strip, and the open tab. Drawn inside whatever frame the
 * surface gives it (the dialog below; the gallery draws it bare).
 * @gallery {"s":{"id":{"runtime":"local","hash":"a1b2c3d4"},"kind":"agent","status":"waiting","title":"Plot the fare prices","model":"qwen3:32b","createdTs":1795100000000,"lastTs":1795103000000,"pendingApprovals":2,"saved":true,"page":{"url":"https://flights.example/search","title":"Flights AMS → LIS"},"startedBy":{"id":"local","kind":"local","name":"This browser"}},"rt":{"id":"local","name":"This browser","kind":"browser","online":true,"contractVersion":1,"capabilities":{},"grants":[]},"title":"Plot the fare prices","now":1795103120000}
 * @group chat
 */
export function SessionSummaryPage({ s, rt, title, now = Date.now(), extras, sidebar, bareKeys, tab: shownTab, onTab, policy, onAllPolicies, showTab, store, filesQuota, onOpenFile, onOpenFiles, onClose }: { s: SessionSummary; rt: RuntimeInfo; title: string; now?: number; extras?: ChatExtras; sidebar?: boolean; bareKeys?: boolean;
    /** what the Files tab lists through; absent (the gallery), that tab says the files cannot be read here */
    store?: ChatStore;
    /** the limit on what this session's runs may keep, in bytes; absent or null, not known */
    filesQuota?: number | null;
    /** show one of the session's files, or its files, in the files panel; absent, the tab offers neither */
    onOpenFile?: (path: string) => void; onOpenFiles?: () => void;
    /** the open tab, where the frame holds it (the chat page's dialog, whose address names it); its own state otherwise */
    tab?: SummaryTab; onTab?: (t: SummaryTab) => void;
    /** the one policy the Access tab shows, and what clears it */
    policy?: string; onAllPolicies?: () => void;
    /** brings the session's browser tab to the front (`tabFocus`, the header page chip's own click): the Tab line is a
     *  button where this is given */
    showTab?: () => void;
    /** the frame's way out: an X at the top right where given */
    onClose?: () => void }) {
    const [ownTab, setOwnTab] = useState<SummaryTab>("summary");
    const tab = shownTab ?? ownTab;
    const setTab = onTab ?? setOwnTab;
    // A narrow card scrolls the strip sideways: keep the open tab in sight, without scrolling the page under it.
    const strip = useRef<HTMLDivElement>(null);
    useFadeEdges(strip);
    useEffect(() => {
        const el = strip.current, on = el?.querySelector<HTMLElement>('[aria-selected="true"]');
        if (!el || !on) return;
        const a = el.getBoundingClientRect(), b = on.getBoundingClientRect();
        // Clear of the edge's fade, not only of the edge: the browser stops at the strip's own ends.
        if (b.right > a.right - STRIP_FADE) el.scrollLeft += b.right - a.right + STRIP_FADE;
        else if (b.left < a.left + STRIP_FADE) el.scrollLeft -= a.left - b.left + STRIP_FADE;
    }, [tab]);
    return (
        <div class="sum-page">
            <div class="sum-head">
                <h2 id="sum-h" class="sum-title">{truncate(title, 120)}</h2>
                {onClose ? <button type="button" class="icon-btn sum-close" aria-label="Close" {...cursorTipOn("Close (Esc)")} onClick={onClose}><IconClose /></button> : null}
            </div>
            <div class="sum-hash"><span class="sum-hash-id">{s.id.hash}</span><CopyBtn text={s.id.hash} tip="Copy the session id" /></div>
            <div class="sum-tabs" ref={strip} role="tablist" aria-label="Summary sections">
                {SUMMARY_TABS.map((t) => (
                    <button type="button" role="tab" id={`sum-tab-${t}`} aria-selected={tab === t} aria-controls="sum-panel"
                        class={`sum-tab${tab === t ? " on" : ""}`} onClick={() => setTab(t)}>{TAB_NAME[t]}</button>
                ))}
            </div>
            <div id="sum-panel" role="tabpanel" aria-labelledby={`sum-tab-${tab}`} class="sum-panel">
                {tab === "summary"
                    ? <SummaryList s={s} rt={rt} now={now} mapKey={bareKeys ? s.id.hash : sessionKey(s.id)} showTab={showTab} />
                    : tab === "usage" ? <SessionUsage mapKey={bareKeys ? s.id.hash : sessionKey(s.id)} />
                    : tab === "resources" ? <ResourcesTab s={s} rt={rt} extras={extras} sidebar={sidebar} />
                    : tab === "tasks" ? <TasksTab s={s} />
                    : tab === "access" ? <AccessPane s={s} focus={policy} onAll={() => onAllPolicies?.()} />
                    : store ? <SessionFiles store={store} sessionKey={sessionKey(s.id)} rt={rt} quotaBytes={filesQuota} onOpenFile={onOpenFile} onOpenFiles={onOpenFiles} />
                        : <p class="sum-empty">The files cannot be read here.</p>}
            </div>
        </div>
    );
}

/**
 * Whether the session's composer draws the tasks pill: the surface's services have a task feed and the session reports
 * running or waiting tasks (`tasksPillWords` says what it would read).
 * @param s the session's index row, or undefined while it has none
 */
export function showsTasksPill(s: SessionSummary | undefined): s is SessionSummary & { background: NonNullable<SessionSummary["background"]> } {
    return !!s?.background && !!services().tasks && tasksPillWords(s.background) !== null;
}

/**
 * The composer's tasks pill for one session: this session's own background counts (`SessionSummary.background`), and a
 * click opens the session's information overlay on its Tasks tab, as the row menu's Summary item opens it on Summary.
 * Nothing where the session reports none, and nothing on a surface whose services have no `tasks` (the phone).
 * @param s the session's index row, or undefined while it has none
 * @gallery none needs a session row and installed services; `TasksPill` is the presentational pill, drawn in its own entry
 */
export function SessionTasksPill({ s }: { s: SessionSummary | undefined }) {
    if (!showsTasksPill(s)) return null;
    const key = `${s.id.runtime}:${s.id.hash}` as SessionKey;
    return <TasksPill running={s.background.running} waiting={s.background.waiting} onOpen={() => { summaryTab.value = "tasks"; summaryFor.value = key; }} />;
}

/** The summary page as a modal card, mounted once by each surface beside its other dialogs. Over a phone it is the
 *  dismissable overlay the spec asks for: closing it leaves the transcript where it was. A session that leaves the
 *  index while open (deleted, its runtime gone) closes it.
 *  @gallery none draws only while `summaryFor` names a session; the page it frames is `SessionSummaryPage` */
export function SessionSummaryDialog({ store, extras, sidebar, filesQuota, openFile, openFiles }: { store: ChatStore; extras?: ChatExtras; sidebar?: boolean;
    /** the files limit where the frame knows it and no `extras` says it (the sidebar) */
    filesQuota?: number;
    /** show a file of a session, or its files, where this surface can; the dialog closes first */
    openFile?: (key: SessionKey, path: string) => void; openFiles?: (key: SessionKey) => void }) {
    const key = summaryFor.value;
    const s = key ? store.index.value.get(key) : undefined;
    const rt = s ? store.runtimes.value.find((r) => r.id === s.id.runtime) : undefined;
    // GONE is a session that was here and left. One that has not arrived is not gone: an address opened in a new tab names
    // its session before the list has come, and the page opens when it does.
    const here = !!s && !!rt;
    const drawn = useRef<SessionKey | null>(null);
    useEffect(() => { if (here) drawn.current = key; }, [here, key]);
    const gone = !!key && !here && drawn.current === key;
    useEffect(() => { if (gone) { drawn.current = null; summaryFor.value = null; summaryPolicy.value = null; } }, [gone]);
    if (!s || !rt) return null;
    const close = () => { summaryFor.value = null; summaryTab.value = "summary"; summaryPolicy.value = null; };
    return (
        <Dialog onClose={close} labelledBy="sum-h" wide>
            <SessionSummaryPage s={s} rt={rt} title={s.title || s.task || "Session"} extras={extras} sidebar={sidebar} bareKeys={sidebar}
                tab={summaryTab.value} onTab={(t) => { summaryTab.value = t; summaryPolicy.value = null; }}
                policy={summaryPolicy.value?.key === key ? summaryPolicy.value.id : undefined} onAllPolicies={() => (summaryPolicy.value = null)} showTab={tabFocus(store, rt, s)} onClose={close}
                store={store} filesQuota={filesQuota ?? extras?.filesQuota?.(rt.id)}
                onOpenFile={openFile ? (path) => { close(); openFile(sessionKey(s.id), path); } : undefined}
                onOpenFiles={openFiles ? () => { close(); openFiles(sessionKey(s.id)); } : undefined} />
        </Dialog>
    );
}
