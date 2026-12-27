// waiting.tsx — what waits for the person, at the top of the popup: sites asking for access, closed side panels holding something, this tab's agent starts, and the self-approval confirmation (docs/spec/SITE_ACCESS_SLICE3.md 1.3, 1.6).

import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { requestAge, type RequestDecision, type WaitingRequest } from "../site-requests";
import { cursorTipOn } from "../sidebar/ui-kit";
import { VisibleText } from "../sidebar/visible-text";
import { SelfApprovalWhat } from "../self-approval-words";
import { send } from "./common";
import { reloadSite, siteTabId } from "./site-card";

/** A start ask on this tab, as the worker lists it. */
interface WaitingAsk { requestId: string; origin: string; since: number }
/** A tab whose closed side panel has something waiting, as the worker lists it. */
interface PanelWait { tabId: number; origin: string; waiting: number }

const asks = signal<WaitingAsk[]>([]);   // state: ui
const requests = signal<WaitingRequest[]>([]);   // state: ui
const panels = signal<PanelWait[]>([]);   // state: ui
/** The self-approval request whose confirmation is open. */
export const reviewing = signal<WaitingRequest | null>(null);   // state: ui
/** The Review… button that opened it, to give focus back to. */
let opener: HTMLElement | null = null;   // state: ui

/** How long an answer is held: after the confirmation opens (1.6), and after a row or a card has moved. */
const ALLOW_HOLD_MS = 1000;

/** A request's row in the list: one site asking for one thing. */
const keyOf = (r: WaitingRequest): string => `${r.kind}:${r.origin}`;

/** What is under the list has just moved, because a request was answered: it does not answer for a second. */
const below = signal(false);   // state: ui
let belowTimer: ReturnType<typeof setTimeout> | undefined;   // state: plumbing

/** Show `next` as the requests that wait; when that changes the rows, what is under them is held ({@link holdBelow}). */
function setRequests(next: WaitingRequest[]): void {
    if (next.map(keyOf).join() !== requests.value.map(keyOf).join()) {
        below.value = true;
        clearTimeout(belowTimer);
        belowTimer = setTimeout(() => { below.value = false; }, ALLOW_HOLD_MS);
    }
    requests.value = next;
}

/** Ask the worker for the sites asking for access, or (with a decision) answer one. */
async function accessRequests(payload: { origin?: string; decision?: RequestDecision } = {}): Promise<WaitingRequest[]> {
    const r = await send<{ requests?: WaitingRequest[] }>("ACCESS_REQUESTS", payload);
    return r.data?.requests ?? [];
}

/** Ask the worker for this tab's start asks, or (with `show`) to open that ask's card. */
async function startAsks(payload: { tabId: number; show?: string }): Promise<{ asks: WaitingAsk[]; shown?: boolean }> {
    const r = await send<{ asks?: WaitingAsk[]; shown?: boolean }>("START_ASKS", payload);
    return { asks: r.data?.asks ?? [], shown: r.data?.shown };
}

/** Read the sites asking again; a read that fails keeps the list shown. */
export async function reloadRequests(): Promise<void> {
    const r = await send<{ requests?: WaitingRequest[] }>("ACCESS_REQUESTS", {});
    if (r.data?.requests) setRequests(r.data.requests);
}

/** Read everything that waits. */
export async function loadWaiting(): Promise<void> {
    const tabId = siteTabId.value;
    const [a, r, p] = await Promise.all([tabId == null ? { asks: [] } : startAsks({ tabId }), accessRequests(), send<{ tabs?: PanelWait[] }>("PANEL_WAITS")]);
    asks.value = a.asks; requests.value = r; panels.value = p.data?.tabs ?? [];
}

/** Whether two rows are the same site asking for the same thing. */
const sameRequest = (a: WaitingRequest, b: WaitingRequest): boolean => a.origin === b.origin && a.kind === b.kind;

/** `now` with `r` in it, before the first request that came after it in `before`. */
function putBack(now: WaitingRequest[], r: WaitingRequest, before: WaitingRequest[]): WaitingRequest[] {
    if (now.some((x) => sameRequest(x, r))) return now;
    const later = before.slice(before.findIndex((x) => sameRequest(x, r)) + 1);
    const at = now.findIndex((x) => later.some((y) => sameRequest(x, y)));
    return at < 0 ? [...now, r] : [...now.slice(0, at), r, ...now.slice(at)];
}

/** Answer a request: it leaves the list at once, then the list and the site are read again (an answer may change the
 *  site's levels). An answer that failed is read back from the worker, and if that fails too the request is put back into the list as
 *  it stands by then, which another answer may have changed. */
async function decide(r: WaitingRequest, decision: RequestDecision): Promise<void> {
    const before = requests.value;
    setRequests(before.filter((x) => !sameRequest(x, r)));
    const answered = await send<{ requests?: WaitingRequest[] }>("ACCESS_REQUESTS", { origin: r.origin, decision });
    const after = answered.data?.requests ?? (await send<{ requests?: WaitingRequest[] }>("ACCESS_REQUESTS", {})).data?.requests;
    setRequests(after ?? putBack(requests.value, r, before));
    await reloadSite();
}

const DENY_TIP = "Refuse it, and stop it asking. Undo in DevTools Settings → Permissions.";

/** A site's words as a quote: only ever text, each hidden character of them a marker of its own. */
const Says = ({ reason }: { reason: string }) => <>The site says: “<VisibleText text={reason} />”</>;

/**
 * Counts, for each request, the times its row moved or took another row's place, so that it does not answer for a second.
 * @param keys the rows' keys, top to bottom
 * @returns the count of one row
 */
function useMoves(keys: string[]): (key: string) => number {
    const seen = useRef({ at: [] as string[], place: new Map<string, number>(), moves: new Map<string, number>() }).current;
    keys.forEach((key, i) => {
        const was = seen.place.get(key), there = seen.at[i];
        if ((was !== undefined && was !== i) || (there !== undefined && there !== key)) seen.moves.set(key, (seen.moves.get(key) ?? 0) + 1);
    });
    keys.forEach((key, i) => { seen.place.set(key, i); seen.at[i] = key; });
    return (key) => seen.moves.get(key) ?? 0;
}

/** One site asking: the origin as the browser reported it, never a title the page set; its reason only as a quote. Its
 *  controls are off for a second after each of its `moves`. */
function RequestItem({ r, moves }: { r: WaitingRequest; moves: number }) {
    const [settled, setSettled] = useState(0);
    const held = moves > settled;
    useEffect(() => {
        if (!held) return;
        const t = setTimeout(() => setSettled(moves), ALLOW_HOLD_MS);
        return () => clearTimeout(t);
    }, [moves, held]);
    const [agents, setAgents] = useState(false);   // unticked (Q12): the most a site can ask for is never one click away
    const allowed = r.kind === "access" && r.allowed === true;
    const line = r.kind === "selfApprove" ? " asks to approve its own actions." : allowed ? " asks to start agents." : r.agents ? " asks to use window.ml and to start agents." : " asks to use window.ml.";
    const deny = <button type="button" class="pm-btn" disabled={held} {...cursorTipOn(DENY_TIP)} onClick={() => void decide(r, { kind: r.kind as "access", answer: "deny" })}>Deny</button>;
    const allow = (answer: "session" | "always") => () => void decide(r, { kind: "access", answer, agents });
    return (
        <div class="req-row">
            <div class="hint wt-line"><code class="pm-k">{r.origin}</code>{line}</div>
            {r.reason ? <div class="site-says"><Says reason={r.reason} /></div> : null}
            {r.kind === "access" && r.agents && !allowed
                ? <label class="req-check"><input type="checkbox" disabled={held} checked={agents} onChange={(e) => setAgents(e.currentTarget.checked)} /><span> Let it start agents too. Each start asks you.</span></label>
                : null}
            <div class="req-buttons wt-actions">
                {r.kind === "selfApprove"
                    ? <button type="button" class="pm-btn" disabled={held} data-review={r.origin} onClick={(e) => { opener = e.currentTarget; reviewing.value = r; }}>Review…</button>
                    : allowed
                        ? <><button type="button" class="pm-btn" disabled={held} onClick={() => void decide(r, { kind: "access", answer: "agents" })}>Let it start agents</button>{deny}</>
                        : <>
                            <button type="button" class="pm-btn" disabled={held} {...cursorTipOn("Allowed until the browser restarts")} onClick={allow("session")}>Allow until browser restarts</button>
                            <button type="button" class="pm-btn" disabled={held} onClick={allow("always")}>Always allow</button>
                            {deny}
                        </>}
            </div>
            <div class="hint req-age">{requestAge(r.at)}</div>
        </div>
    );
}

/** Drop a press on anything but a request's own row ({@link useMoves} holds those) while what is under them is held. */
function swallow(e: Event): void {
    if (!below.value || (e.target as Element).closest(".req-row")) return;
    e.preventDefault();
    e.stopPropagation();
}

/** Handlers for the pane the requests stand in: for a second after they changed, what is under them takes no press and keeps its focus. */
export const holdBelow = {
    onClickCapture: swallow,
    onKeyDownCapture: (e: KeyboardEvent): void => { if (e.key === "Enter" || e.key === " ") swallow(e); },
};

/** A line with one button, which goes under the line when the line would take more than three beside it. */
function WaitRow({ origin, before, after, button, tip, onClick }: { origin: string; before: string; after: string; button: string; tip: string; onClick: () => void }) {
    const row = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const el = row.current!, line = el.firstElementChild as HTMLElement;
        el.classList.remove("stack");
        const height = parseFloat(getComputedStyle(line).lineHeight);
        if (height && Math.round(line.offsetHeight / height) > 3) el.classList.add("stack");
    });
    return (
        <div class="wait-row" ref={row}>
            {/* The origin the browser reported, never a title the page set. */}
            <div class="hint wt-line">{before}<code class="pm-k">{origin}</code>{after}</div>
            <button type="button" class="pm-btn" {...cursorTipOn(tip)} onClick={onClick}>{button}</button>
        </div>
    );
}

/** Show a start ask's card. */
async function show(a: WaitingAsk): Promise<void> {
    const tabId = siteTabId.value;
    if (tabId == null) return;
    // A hidden page's card is its side panel (SITE_PRESENCE.md step 4): opened here, inside the click, before any await;
    // it fails on a visible page, which has no panel, and the worker then shows the card on the page.
    void chrome.sidePanel?.open?.({ tabId }).catch(() => { /* a visible page: no panel */ });
    const r = await startAsks({ tabId, show: a.requestId });
    if (r.shown) window.close();   // the card is on the page now: get out of its way
    else asks.value = r.asks;      // answered or expired meanwhile
}

/** Open a tab's side panel and bring the tab forward. */
function openPanel(w: PanelWait): void {
    // Inside the click, before any await: the browser opens a side panel only on a gesture.
    void chrome.sidePanel?.open?.({ tabId: w.tabId }).then(() => { void chrome.tabs.update(w.tabId, { active: true }).finally(() => window.close()); }, () => { void loadWaiting(); });
}

/**
 * The card: the sites asking, then the closed side panels, then this tab's start asks; hidden when nothing waits.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function WaitingCard() {
    const n = requests.value.length + panels.value.length + asks.value.length;
    const moves = useMoves(requests.value.map(keyOf));
    return (
        <div id="waiting" class="pm-card" hidden={n === 0}>
            <div class="pm-card-h">Waiting for you</div>
            <div id="waitingList">
                {requests.value.map((r) => <RequestItem key={keyOf(r)} r={r} moves={moves(keyOf(r))} />)}
                {panels.value.map((w) => <WaitRow key={`panel:${w.tabId}`} origin={w.origin} before="window.ml is waiting for you in the side panel of " after="." button="Open panel" tip="Open window.ml's side panel on that tab" onClick={() => openPanel(w)} />)}
                {asks.value.map((a) => <WaitRow key={`ask:${a.requestId}`} origin={a.origin} before="An agent start from " after=" is waiting on this tab." button="Show" tip="Open the card: on the page, or in the side panel on a site that can't use window.ml" onClick={() => void show(a)} />)}
            </div>
        </div>
    );
}

/** Close the confirmation, deciding nothing, and give focus back to what opened it. */
function closeReview(): void {
    reviewing.value = null;
    // After the render that lifts `inert` off the page behind: an inert button cannot take focus.
    setTimeout(() => (opener?.isConnected ? opener : document.getElementById("openConfig"))?.focus({ preventScroll: true }));
}

/** The box of one request's confirmation: never one click from the card, Deny focused, Allow held for a second. */
function ReviewBox({ r }: { r: WaitingRequest }) {
    const [held, setHeld] = useState(true);
    const deny = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => { deny.current?.focus({ preventScroll: true }); }, []);
    useEffect(() => {
        const t = setTimeout(() => setHeld(false), ALLOW_HOLD_MS);
        return () => clearTimeout(t);
    }, []);
    const answer = (a: "allow" | "deny") => () => { closeReview(); void decide(r, { kind: "selfApprove", answer: a }); };
    return (
        <div class="md-box" tabIndex={-1}>
            <strong id="selfApproveOrigin">{r.origin} wants to approve its own actions.</strong>
            <p id="selfApproveWhat" class="hint"><SelfApprovalWhat /></p>
            <div id="selfApproveSays" class="site-says" hidden={!r.reason}>{r.reason ? <Says reason={r.reason} /> : null}</div>
            <div class="wt-actions">
                <button type="button" id="selfApproveDeny" class="pm-btn" ref={deny} onClick={answer("deny")}>Deny</button>
                <button type="button" id="selfApproveAllow" class="pm-btn danger" disabled={held} onClick={answer("allow")}>Allow</button>
            </div>
        </div>
    );
}

/**
 * The self-approval confirmation, over the whole popup. Escape closes it and leaves the request as unanswered as it was.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function ReviewDialog() {
    const r = reviewing.value;
    useLayoutEffect(() => {
        if (!r) return;
        const onKey = (e: KeyboardEvent): void => {
            if (e.key !== "Escape") return;
            e.preventDefault();   // the browser closes a toolbar popup on Escape
            e.stopPropagation();
            closeReview();
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, [r]);
    return (
        <div id="selfApproveDialog" class="md-back" role="dialog" aria-modal="true" aria-labelledby="selfApproveOrigin" aria-describedby="selfApproveWhat" hidden={!r}>
            {r ? <ReviewBox key={r.origin} r={r} /> : null}
        </div>
    );
}
