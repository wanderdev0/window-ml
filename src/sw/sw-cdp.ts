// CDP / chrome.debugger layer for the service worker — the ONE path that reaches surfaces page-world JS
// structurally can't: strict-CSP/Trusted-Types exec, trusted (isTrusted) clicks/keystrokes into canvas /
// cross-origin iframes / declarative-closed shadow roots, and a host-grant-free screenshot. Extracted from
// background.ts verbatim; it owns its own attach lifecycle and shares no state with the rest of the worker.
// Gated at the call sites behind the `cdp` setting (on by default) + the `debugger` permission (checked here).
import { clipOut } from "../dom/dom";
import { EMPTY_TEXT } from "../tools/tool-answer";
import { OUTPUT_CEILING, ceilingNote, clampedNote, pageWorldResult, CONSOLE_FORWARDS } from "../agent/output-clip";
import { resolveOutputCap } from "../contract/contract-pointers";
import { noteRunMechanic } from "./sw-runs";
import { coveredBy, onPrivacyChange, PRIVACY_REFUSAL, privacyRefusal, tabCovered } from "./sw-privacy";
import { cdpClickPlan, cdpTypePlan } from "../input-dispatch";
import { topFrame } from "./top-frame";
import { refuseIfStopped, TURN_STOPPED, type StopCheck } from "./sw-call-dispatch";
import { cutSnapshot, forModel, forPerson, redactedNote } from "./sw-scrub";
import type { RedactionCut } from "../secret-registry";
import { openInput } from "./trusted-window";
import { aimWorld, focusAt, ownUiHost, ownUiRoot, type AimSend, type FocusAt } from "./trusted-aim";

/** Is the `debugger` permission held? It's declared at INSTALL time (in `permissions`, not optional) —
 *  Chrome forbids `debugger` as a runtime-optional grant (`permissions.request` rejects it: "Only permissions
 *  specified in the manifest may be requested"). So this always holds once the extension is loaded + its
 *  permissions accepted; the defensive check just degrades gracefully (actionable error) if it's somehow
 *  absent (e.g. an update pending re-approval). The `cdp` config flag (on by default) is the actual on/off. */
export async function hasDebuggerPermission(): Promise<boolean> {
    try { return await chrome.permissions.contains({ permissions: ["debugger"] }); } catch { return false; }
}

// CDP debugger attach lifecycle. On a strict-CSP page EVERY exec (and every reserved-element click) runs
// through the debugger — and attach/detach is the dominant per-call cost (the eval/click itself is instant;
// the page work + content-script relay are sub-millisecond, measured). Attaching/detaching per call also
// flickers the "being debugged" infobar each time. So we attach ONCE per tab on first CDP use and REUSE it
// across the run, detaching when the run ends, the tab closes, or the tab goes idle. Chrome auto-detaches if
// the SW is evicted, so a lost cleanup can't strand the infobar.
const attachedDebuggees = new Set<number>();          // tabIds we currently hold the debugger on
const debuggerIdleTimers = new Map<number, ReturnType<typeof setTimeout>>();
const DEBUGGER_IDLE_MS = 20_000;   // detach a tab's debugger after this long with no CDP use (covers a standalone CDP_CLICK with no run to clean up)
/** Pending CDP execs per tab, one token each. A detach rejects a pending `Runtime.evaluate` at once while the script
 *  runs on in the page, so the idle timer never detaches a tab while one is held; the hold is bounded by the exec's own
 *  end (a cap on the main-world fallback, the run's end otherwise). Tokens, not a count: `releaseDebugger` drops the
 *  tab's set, so a release from before it (an exec on the old attachment) cannot drop a hold on the next one. */
const debuggerHolds = new Map<number, Set<symbol>>();   // state: plumbing
/** Each tab's count of `ensureDebuggerAttached` calls: a release that waited (`releaseDebuggerAfter`) acts only when the
 *  count has not moved, so it never detaches under a turn that started using the debugger in the meantime. */
const debuggerUses = new Map<number, number>();   // state: plumbing
/** Each tab's `ensureDebuggerAttached` calls that have not answered yet, a borrower's left out: a tab with one is held,
 *  though `attachedDebuggees` does not have it so far. */
const debuggerAttaching = new Map<number, number>();   // state: plumbing
/** How long a main-world exec through the debugger (a strict page's fallback) is awaited before the call ends. */
export const CDP_EXEC_CAP_MS = 120_000;
/** What the model is told when that cap ends the call: the script was never stopped, only no longer awaited. */
export const CDP_EXEC_CAPPED_TEXT = `The exec did not finish within ${CDP_EXEC_CAP_MS / 1000} s, so it is no longer awaited; it may still be running in the page.`;
const CAPPED = Symbol("cdp exec cap");   // state: fixed

/** Attach the debugger to `tabId` if we don't already hold it (idempotent), reusing a live attachment across
 *  calls. Returns ok, or an actionable error (missing permission / another debugger already attached). `stopped` is the
 *  check of the turn the attach is for (null: no turn's), read in the synchronous step of the attach: the person sees
 *  the browser's debugging notice, so none appears for a call whose turn is stopped. Given with `counts: false` by the attach
 *  that ends a stopped turn's own script: a release waiting on it (`releaseDebuggerAfter`) must not take it for a new turn's. */
export async function ensureDebuggerAttached(tabId: number, stop: StopCheck | { stopped: StopCheck; counts: boolean } | null = null): Promise<{ ok: true } | { error: string; needsPermission?: true }> {
    // Every outcome here goes in the run's log (sw-run-log.ts). A model that reached for CDP and was refused
    // explains a step that otherwise reads as an inexplicable failure, and "the debugger is not granted" is a
    // thing only the person can fix — so it must be somewhere they can see it, not only in the tool's error.
    // Privacy mode (PRIVACY_MODE.md, gate 2): first, so a covered tab is told apart from nothing else (a permission, a
    // DevTools client already on it). Every CDP click, type, eval, screenshot and the CDP world attach here.
    if (await tabCovered(tabId)) return { error: privacyRefusal("cdp", { tabId }) };
    const { stopped, counts } = typeof stop === "object" && stop ? stop : { stopped: stop, counts: true };
    if (counts) debuggerUses.set(tabId, (debuggerUses.get(tabId) ?? 0) + 1);
    debuggerAttaching.set(tabId, (debuggerAttaching.get(tabId) ?? 0) + 1);
    try { return await attachTab(tabId, stopped); }
    finally {
        const left = debuggerAttaching.get(tabId)! - 1;
        if (left) debuggerAttaching.set(tabId, left); else debuggerAttaching.delete(tabId);
    }
}
/** {@link ensureDebuggerAttached} for a caller that holds a {@link borrowDebugger}: its use is not counted as somebody
 *  else's. The attach holds a borrow of its own until it answers, so one that answers after its caller gave the debugger
 *  back is let go of then. */
async function attachBorrowed(tabId: number, stopped: StopCheck | null): Promise<{ ok: true } | { error: string; needsPermission?: true }> {
    const giveBack = borrowDebugger(tabId);
    try {
        if (await tabCovered(tabId)) return { error: privacyRefusal("cdp", { tabId }) };
        return await attachTab(tabId, stopped);
    } finally { giveBack(); }
}
/** The attach itself, for the two above, which have judged privacy mode. */
async function attachTab(tabId: number, stopped: StopCheck | null): Promise<{ ok: true } | { error: string; needsPermission?: true }> {
    if (!(await hasDebuggerPermission())) {
        noteRunMechanic(tabId, { subsystem: "cdp", kind: "refused", level: "error", reason: "permission", detail: { tab: tabId } });
        return { error: "The `debugger` permission isn't granted — enable \"Debugger-based actions (CDP)\" in window.ml Settings → Advanced.", needsPermission: true };
    }
    if (attachedDebuggees.has(tabId)) return { ok: true };   // reusing a live attachment: the attach below is what is worth a line
    if (stopped?.()) return { error: TURN_STOPPED };
    try {
        releaseOnPrivacy();
        await chrome.debugger.attach({ tabId }, "1.3");
        attachedDebuggees.add(tabId);
        noteRunMechanic(tabId, { subsystem: "cdp", kind: "attached", detail: { tab: tabId } });
        return { ok: true };
    } catch (e) {
        const msg = (e as Error)?.message || String(e);
        if (/already attached/i.test(msg)) {   // a prior attach we didn't track / a race
            releaseOnPrivacy();
            attachedDebuggees.add(tabId);
            noteRunMechanic(tabId, { subsystem: "cdp", kind: "attached", reason: "already", detail: { tab: tabId } });
            return { ok: true };
        }
        // Usually DevTools is open on the tab: the browser allows one debugger client, so this is the other
        // common "CDP did not happen" and it is not the same thing as the setting being off.
        noteRunMechanic(tabId, { subsystem: "cdp", kind: "refused", level: "error", reason: "busy", key: msg, detail: { tab: tabId } });
        return { error: msg };
    }
}
/** Detach the debugger from `tabId` (if held) and clear its idle timer. Idempotent. */
export function releaseDebugger(tabId: number): void {
    debuggerHolds.delete(tabId);
    const timer = debuggerIdleTimers.get(tabId);
    if (timer) { clearTimeout(timer); debuggerIdleTimers.delete(tabId); }
    if (!attachedDebuggees.has(tabId)) return;
    attachedDebuggees.delete(tabId);
    // The banner the person saw going away. Paired with the attach above, the two bracket how long this run held
    // the debugger on their tab, which is the question the banner raises.
    noteRunMechanic(tabId, { subsystem: "cdp", kind: "detached", detail: { tab: tabId } });
    try { void chrome.debugger.detach({ tabId }).catch(() => {}); } catch { /* already gone / tab closed */ }
}
// Turning privacy mode on lets go of every covered tab the debugger is on (gate 2): a command already queued on it fails,
// and the next one is refused at the attach above. Registered at the first attach, not at module load: sw-privacy.ts
// reaches this module through sw-runs.ts, so a call at load could run before sw-privacy.ts has its listener set.
let releasesOnPrivacy = false;   // state: plumbing — whether the listener below is registered
const releaseOnPrivacy = (): void => {
    if (releasesOnPrivacy) return;
    releasesOnPrivacy = true;
    onPrivacyChange((s) => { for (const tabId of [...attachedDebuggees]) if (coveredBy(s, tabId)) releaseDebugger(tabId); });
};

/**
 * Release `tabId`'s debugger once `work` settles, or at `boundMs` at the latest: a turn's end that must first cancel its
 * exec tasks over the attachment (sw-exec-task.ts). If anything used the debugger meanwhile (a new turn on the tab), the
 * attachment is now that user's: it is not detached, only touched, so its idle timer or its own turn's end ends it.
 * @param tabId the tab
 * @param work what must finish over the attachment first
 * @param boundMs the longest it is waited for
 */
export function releaseDebuggerAfter(tabId: number, work: Promise<unknown>, boundMs: number): void {
    const uses = debuggerUses.get(tabId) ?? 0;
    let done = false;
    const go = (): void => {
        if (done) return;
        done = true;
        clearTimeout(bound);
        if ((debuggerUses.get(tabId) ?? 0) !== uses) { touchDebugger(tabId); return; }
        releaseDebugger(tabId);
    };
    const bound = setTimeout(go, boundMs);
    void work.then(go, go);
}
/** The shots now borrowing each tab's debugger: how many, whether it was attached or being attached before the first, and
 *  the tab's count of uses then. */
const debuggerBorrows = new Map<number, { n: number; held: boolean; uses: number }>();   // state: plumbing
/**
 * Borrow `tabId`'s debugger for something that belongs to no run (a device's one-off screenshot). The last borrower to
 * give it back detaches it, unless it was attached, or being attached, before the first one came, or anything else used it
 * since or holds it now ({@link holdDebugger}): then it is that user's, and is only touched.
 * @param tabId the tab
 * @returns gives it back; idempotent
 */
export function borrowDebugger(tabId: number): () => void {
    const b = debuggerBorrows.get(tabId) ?? { n: 0, held: attachedDebuggees.has(tabId) || debuggerAttaching.has(tabId), uses: debuggerUses.get(tabId) ?? 0 };
    b.n++;
    debuggerBorrows.set(tabId, b);
    let back = false;
    return () => {
        if (back) return;
        back = true;
        if (--b.n) return;
        debuggerBorrows.delete(tabId);
        if (b.held || debuggerHolds.get(tabId)?.size || (debuggerUses.get(tabId) ?? 0) !== b.uses) { if (attachedDebuggees.has(tabId)) touchDebugger(tabId); }
        else releaseDebugger(tabId);
    };
}
/** Reset the idle-detach timer after a CDP op — a run detaches eagerly in its finally, but a standalone
 *  CDP_CLICK (no run) relies on this so the debugger doesn't stay attached forever. */
export function touchDebugger(tabId: number): void {
    const prev = debuggerIdleTimers.get(tabId);
    if (prev) clearTimeout(prev);
    if (debuggerHolds.get(tabId)?.size) { debuggerIdleTimers.delete(tabId); return; }   // a pending exec: its release touches again
    const timer = setTimeout(() => { debuggerIdleTimers.delete(tabId); releaseDebugger(tabId); }, DEBUGGER_IDLE_MS);
    // Node only: a pending idle-detach would hold a test file's process open 20 s after its last test (browsers have no unref).
    (timer as unknown as { unref?: () => void }).unref?.();
    debuggerIdleTimers.set(tabId, timer);
}

/** Hold `tabId`'s attachment while a CDP exec is pending: the idle timer is stopped until the returned release runs
 *  (idempotent; a `releaseDebugger` in between drops the hold with the attachment, and this release then touches no
 *  later hold). The caller touches after releasing. */
export function holdDebugger(tabId: number): () => void {
    const timer = debuggerIdleTimers.get(tabId);
    if (timer) { clearTimeout(timer); debuggerIdleTimers.delete(tabId); }
    const token = Symbol("hold");
    let held = debuggerHolds.get(tabId);
    if (!held) debuggerHolds.set(tabId, (held = new Set()));
    held.add(token);
    return () => {
        held.delete(token);   // a no-op once releaseDebugger dropped this set, and on a second call
        if (!held.size && debuggerHolds.get(tabId) === held) debuggerHolds.delete(tabId);
    };
}
// Chrome detached the debugger out from under us (DevTools opened on the tab, the target crashed/closed, or
// the user clicked "cancel" on the infobar) → forget the tab so the next CDP use re-attaches cleanly.
try { chrome.debugger.onDetach.addListener((source) => { if (source.tabId != null) { attachedDebuggees.delete(source.tabId); const t = debuggerIdleTimers.get(source.tabId); if (t) { clearTimeout(t); debuggerIdleTimers.delete(source.tabId); } } }); } catch { /* no debugger API in this context */ }

/** What an input sequence cut short by a Stop answers. */
const INPUT_CUT = "stopped part way: its turn was stopped";

/**
 * Dispatch an input plan, ending it at a Stop of its turn. What presses (a mouse press, a key down) or moves is sent only
 * while the turn runs; the release of what was pressed is always sent, so no key or button is left held on the page.
 * @param target the tab
 * @param method the `Input.*` command
 * @param plan the events, each release after its press
 * @param stopped the check of the turn the input belongs to; null for one no turn made
 * @param mayPress asked before each press made with nothing held (each character); a sentence it returns ends the plan and is the answer
 * @returns undefined when the whole plan was sent, else why it was not
 */
async function dispatchInput(target: chrome.debugger.Debuggee, method: string, plan: readonly Record<string, unknown>[], stopped: StopCheck | null, mayPress?: () => Promise<string | undefined>): Promise<string | undefined> {
    const held = new Set<string>();
    let sent = 0, cut = false;
    // From before the first event until our own UI in the tab has handled the last, a decision made there by this kind of
    // input is not the person's (trusted-window.ts).
    const close = openInput(target.tabId!, method === "Input.dispatchKeyEvent" ? "key" : "pointer");
    try { for (const params of plan) {
        const what = `${params.code ?? ""} ${params.key ?? params.button ?? ""}`;
        if (params.type === "keyUp" || params.type === "mouseReleased") { if (!held.delete(what)) continue; }
        else {
            if (mayPress && !held.size && !cut) { const no = await mayPress(); if (no) return no; }
            if (cut ||= stopped?.() === true) continue;
            if (params.type !== "mouseMoved") held.add(what);
        }
        sent++;
        await chrome.debugger.sendCommand(target, method, params);
    } } finally { close(); }
    return cut ? (sent ? INPUT_CUT : TURN_STOPPED) : undefined;
}

/** The tab's CDP commands for one call of a turn: each is refused once the turn is stopped, but the letting go of a node. */
const checkedSend = (target: chrome.debugger.Debuggee, stopped: StopCheck | null): AimSend => async <T = Record<string, unknown>>(method: string, params: Record<string, unknown>): Promise<T> => {
    if (method !== "Runtime.releaseObject") refuseIfStopped(stopped);
    return chrome.debugger.sendCommand(target, method, params) as Promise<T>;
};

/** What a trusted click that landed answers: where, and what its aim read there. */
export interface Clicked { ok: true; x: number; y: number }
/** Finds where a click goes, asked with the extension's UI hidden and right before the dispatch: a point, or why nothing is sent. */
export type ClickAim = (send: AimSend) => Promise<{ x: number; y: number } | { error: string }>;

/** Click at a VIEWPORT coordinate via CDP — the ONLY way to reach a "reserved" surface (a cross-origin
 *  iframe, or a declarative/native closed shadow root): the BROWSER hit-tests the point, so the click
 *  retargets INTO the frame / closed tree and is a TRUSTED, user-activated event (a synthetic dispatch is
 *  neither — it fires on the named element and can't cross those boundaries). Attaches the debugger (its
 *  unsuppressible banner is the honest "input-level control" signal — and it's shown ONLY for these reserved
 *  clicks, so the flash marks the risk), sends the W3C move→press→release sequence ({@link cdpClickPlan}:
 *  `force`/pressure, `pointerType`, `button`/`buttons` per stage), and ALWAYS detaches. `stopped` is the check of the
 *  turn the click belongs to (null: no turn made it), see {@link dispatchInput}. See docs/spec/CDP_CLICK.md. */
export const cdpClick = (tabId: number, x: number, y: number, stopped: StopCheck | null): Promise<Clicked | { error: string; needsPermission?: true }> =>
    cdpClickAimed(tabId, async (send) => {
        const world = await aimWorld(send);
        const under = world === null ? null : await focusAt(send, world, { x, y });
        return !under ? { error: AIM_UNREAD } : under.own ? { error: OWN_UI_POINT } : { x, y };
    }, stopped);

/**
 * {@link cdpClick} at a point found at the last moment, so nothing awaited (the attach, the hide) comes between the
 * finding and the dispatch.
 * @param tabId the tab
 * @param aim where the click goes
 * @param stopped the check of the turn the click belongs to
 * @param after asked once the click was sent, with the UI still hidden; what it throws is dropped
 * @returns where it landed, or why it was not sent
 */
export async function cdpClickAimed(tabId: number, aim: ClickAim, stopped: StopCheck | null, after?: (send: AimSend) => Promise<void>): Promise<Clicked | { error: string; needsPermission?: true }> {
    if (stopped?.()) return { error: TURN_STOPPED };
    const at = await ensureDebuggerAttached(tabId, stopped);   // reuses a live attachment; attaches once per run (see the lifecycle above)
    // Privacy mode's refusal is the fixed text alone: wrapped, it would send the model looking for a DevTools window.
    if ("error" in at && (at.error === PRIVACY_REFUSAL || at.error === TURN_STOPPED)) return { error: at.error };
    if ("error" in at) return { error: `Couldn't attach the debugger to click a reserved element (${at.error}). Another debugger (DevTools?) may be attached to this tab.`, ...(at.needsPermission ? { needsPermission: true } : {}) };
    const target: chrome.debugger.Debuggee = { tabId };
    // The browser hit-tests the point with our UI on top, so it is hidden first: the act judge resolved the element
    // beneath it (locate.ts `withHiddenSidebar`), and the click has to reach that one, not our host.
    if (stopped?.()) { touchDebugger(tabId); return { error: TURN_STOPPED }; }
    const id = randomHex(8);
    const hide = await setClickHide(tabId, true, id);
    if (hide === "timeout") {
        // A shell that is there but did not hide in time (the page holds its main thread): the click could land in our
        // own UI, so it is not sent. Its hide lifts on its own if it lands late.
        void setClickHide(tabId, false, id);
        touchDebugger(tabId);
        return { error: `The page did not let the extension hide its own UI within ${CLICK_HIDE_ACK_MS} ms, so the click was not sent: it could have landed on the extension's sidebar instead of the page.` };
    }
    try {
        const send = checkedSend(target, stopped);
        const p = await aim(send);
        if ("error" in p) return { error: p.error };
        const cut = await dispatchInput(target, "Input.dispatchMouseEvent", cdpClickPlan(p.x, p.y), stopped);
        if (cut) return { error: cut };
        await after?.(send).catch(() => { /* the click landed; what it changed could not be read */ });
        return { ok: true, x: p.x, y: p.y };
    } catch (e) {
        if (stopped?.()) return { error: TURN_STOPPED };
        return { error: `The CDP click failed (${(e as Error)?.message || e}).` };
    } finally {
        if (hide === "hidden") void setClickHide(tabId, false, id);
        touchDebugger(tabId);   // keep the attachment warm; the run's finally (or the idle timer) detaches
    }
}

/** How long a click waits for the shell to say it hid the extension's UI; past it the click is refused. */
export const CLICK_HIDE_ACK_MS = 500;

/**
 * Ask the tab's top-frame shell to hide or show the extension's UI around a trusted click (shell.ts `CLICK_HIDE`).
 * @param tabId the tab being clicked
 * @param hidden hide before the dispatch, or show after it
 * @param id this click's hold, so two clicks on one tab do not lift each other's hide
 * @returns "hidden" when the shell acked; "absent" when the tab has no shell to ask (the message had no receiver, or
 *   nothing answered it), so nothing of ours is there to hit; "timeout" when no answer came within
 *   {@link CLICK_HIDE_ACK_MS}, which is not told apart from a shell that is there and slow
 */
async function setClickHide(tabId: number, hidden: boolean, id: string): Promise<"hidden" | "absent" | "timeout"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const ack = Promise.resolve().then(() => chrome.tabs.sendMessage(tabId, { type: "CLICK_HIDE", hidden, id }, { frameId: 0 }))
            .then((r): "hidden" | "absent" => (r?.ok ? "hidden" : "absent"), (): "absent" => "absent");
        return await Promise.race([ack, new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), CLICK_HIDE_ACK_MS); })]);
    } finally { clearTimeout(timer); }
}

/** A fresh random hex string of `n` bytes. */
const randomHex = (n: number): string => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The execution context of the tab's top-frame main world: what `Runtime.evaluate` with no `contextId` runs in, named
 * here so every evaluate of an exec is pinned to it. Runtime reports every live context only on the enable that turns it
 * on, so it is turned off and on. Measured in Chromium 151: a disable on the extension's one session for the tab keeps
 * its bindings, its isolated worlds, its remote objects and its pending awaited evaluates, so a concurrent
 * `runInCdpWorld` or `cdpShadowResolve` on the same tab is unaffected.
 * @param tabId the tab, already attached
 * @returns the context id, or undefined when the tab reported none for its top frame
 */
export async function mainWorldContext(tabId: number): Promise<number | undefined> {
    const target: chrome.debugger.Debuggee = { tabId };
    const tree = await chrome.debugger.sendCommand(target, "Page.getFrameTree") as { frameTree?: { frame?: { id?: string } } };
    const top = tree?.frameTree?.frame?.id;
    if (!top) return undefined;
    let id: number | undefined;
    const onContext = (src: chrome.debugger.Debuggee, method: string, params?: object) => {
        if (src.tabId !== tabId || method !== "Runtime.executionContextCreated") return;
        const c = (params as { context?: { id?: number; auxData?: { isDefault?: boolean; frameId?: string } } } | undefined)?.context;
        if (c && typeof c.id === "number" && c.auxData?.isDefault === true && c.auxData.frameId === top) id = c.id;
    };
    chrome.debugger.onEvent.addListener(onContext);
    try {
        await chrome.debugger.sendCommand(target, "Runtime.disable").catch(() => {});
        await chrome.debugger.sendCommand(target, "Runtime.enable");
        if (id === undefined) await new Promise((r) => setTimeout(r, 50));   // events ride the same channel; a late one gets a moment
    } finally { chrome.debugger.onEvent.removeListener(onContext); }
    return id;
}

/** Run `source` via CDP `Runtime.evaluate` in the tab's MAIN world — the ONLY way to execute imperative JS on
 *  a page whose CSP omits 'unsafe-eval' or enforces Trusted Types (the debugger is exempt). `source` is the
 *  ALREADY-APPROVED exec code (main-world eval was blocked at COMPILE → nothing ran). window.ml, page globals,
 *  and the live DOM are all reachable (it runs in the page's own main world). Two shapes, like the main-world exec: a
 *  trailing-expression first (REPL value), then a statement body (the model `return`s); the body form runs only when
 *  the expression form did not PARSE, never after a script that ran and threw. Pinned to `documentId`: the top frame's
 *  main-world context is resolved, the document checked after, and every evaluate names that context, so a navigation
 *  (the page can force this path, then navigate) never runs the approved code on another document. See
 *  docs/spec/EXEC_STRICT_CSP.md. In `text`, the model's copy, the console and the value are each cut to the cap `maxChars`
 *  resolves to; `value` comes back whole, for the caller's render. `stopped`, the check of the exec's turn, is read as each
 *  evaluate is sent. */
export async function cdpEval(tabId: number, documentId: string, source: string, onStream: ((text: string, ts?: number) => void) | undefined, maxChars: unknown, stopped: StopCheck | null): Promise<{ ok: true; value: string; logs: string[]; dropped: number; text: string; redactions?: RedactionCut[]; scrubbed?: { counts: Record<string, number>; key: string } } |{ error: string; needsPermission?: true; pageShaped?: true }> {
    if (stopped?.()) return { error: TURN_STOPPED };
    const at = await ensureDebuggerAttached(tabId, stopped);   // reuses a live attachment; attach/detach is the dominant per-exec cost on a strict page
    // Privacy mode's refusal is the fixed text alone: wrapped, it would send the model looking for a DevTools window.
    if ("error" in at && (at.error === PRIVACY_REFUSAL || at.error === TURN_STOPPED)) return { error: at.error };
    if ("error" in at) return { error: `Couldn't attach the debugger to run exec (${at.error}). Another debugger (DevTools?) may be attached to this tab.`, ...(at.needsPermission ? { needsPermission: true } : {}) };
    // Held from the attach to the finally, so the idle timer cannot detach under a pending command (the context lookup
    // included); and the whole exec is awaited for at most CDP_EXEC_CAP_MS, which bounds the hold (nothing here can stop
    // the page's script, so the cap ends the call, not the script).
    const release = holdDebugger(tabId);
    const target: chrome.debugger.Debuggee = { tabId };
    type WrapVal = { __mlWrapped: true; v?: string; threw?: string; logs?: Record<string, unknown>; n?: number; dropped?: number };
    type EvalResult = { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    /** The context the wrapper runs in and the binding's calls are taken from. */
    let contextId: number | undefined;
    try { contextId = await mainWorldContext(tabId); } catch { contextId = undefined; }
    if (contextId === undefined) { release(); touchDebugger(tabId); return { error: "The exec did not run: the page's main world could not be found." }; }
    // Resolved on whatever document the frame held; checked AFTER, so a context on any later document is refused (a
    // context dies with its document, and every evaluate below names this one).
    if (!(await stillOn(tabId, documentId))) { release(); touchDebugger(tabId); return { error: "The exec did not run: the page navigated before it started." }; }
    let capTimer: ReturnType<typeof setTimeout> | undefined;
    const capped = new Promise<never>((_, reject) => { capTimer = setTimeout(() => reject(CAPPED), CDP_EXEC_CAP_MS); });
    capped.catch(() => {});   // a race that settled first leaves this one unobserved
    const evaluate = async (expression: string): Promise<EvalResult> => {
        refuseIfStopped(stopped);   // no await between this and the send
        return Promise.race([chrome.debugger.sendCommand(target, "Runtime.evaluate",
            { expression, contextId, awaitPromise: true, returnByValue: true, userGesture: true }) as Promise<EvalResult>, capped]);
    };
    const syntaxErr = (r: EvalResult) => /SyntaxError/.test(r?.exceptionDetails?.exception?.description || r?.exceptionDetails?.text || "");
    // LIVE output (the generic `ctx.stream` capability, gated by the run's `streaming` flag). Runtime.evaluate returns
    // ONCE, so the lines leave the page through `Runtime.addBinding`, which puts a function on the page's global that
    // raises `Runtime.bindingCalled` on our client; the page is the EXECUTOR, so it stamps `ts` itself.
    //
    // The binding lands on EVERY context of the tab (frames, other worlds), and in the main world the page shares it:
    // the listener takes a call only from the context the wrapper evaluates in, and the wrapper deletes the global in its
    // finally (`Runtime.removeBinding` leaves it). Its name is random per exec, so a page cannot define an accessor under
    // it beforehand and take the binding as it is installed; the page's own scripts can still find and call it while the
    // exec runs, so the model is told the whole result is page-writable (PAGE_WORLD_HEAD).
    const BINDING = `__mlCdpStream${randomHex(8)}`;
    let bound = false;
    const onEvent = (src: chrome.debugger.Debuggee, method: string, params?: object) => {
        if (src.tabId !== tabId || method !== "Runtime.bindingCalled") return;
        const p = params as { name?: string; payload?: string; executionContextId?: number } | undefined;
        if (!p || p.name !== BINDING || p.executionContextId !== contextId) return;
        try { const m = JSON.parse(p.payload || "{}") as { text?: string; ts?: number }; if (m.text) onStream!(m.text, m.ts); } catch { /* a malformed payload is not worth failing the exec over */ }
    };
    if (onStream && !stopped?.()) {
        try {
            await chrome.debugger.sendCommand(target, "Runtime.addBinding", { name: BINDING });
            chrome.debugger.onEvent.addListener(onEvent);
            bound = true;
        } catch { bound = false; }   // streaming is a nicety — never fail the exec because the binding didn't take
    }
    // Emit each console line the instant it happens, in ADDITION to collecting it (the collected array is
    // still what the model is shown, so a failed binding degrades to exactly the old behaviour).
    const tee = bound ? `try { __b(JSON.stringify({ text: __s + '\\n', ts: Date.now() })); } catch (e) {}` : "";
    // `console` is a PARAMETER of the script, bound to the collector `__C` (null-prototype: its five methods collect, the
    // rest forward to the page's console with the page's console as `this`); the page's console is never replaced
    // (tools.ts, the main-world path). `__b` is the binding as it was when the wrapper started. Both functions a page
    // could reach while the script runs (a page function's `.caller`, or a stack trace's `getFunction()`) are ONE-SHOT,
    // so the page cannot run the approved script again with arguments of its own. The script sits in a block of its own,
    // so a `const console` in it does not collide with the parameter. A throw is caught and returned, so an exception the
    // evaluate reports means the wrapper never parsed, which is the only case the body form is tried for.
    //
    // The wrapper runs in the PAGE'S realm, so every builtin it calls is the page's to replace beforehand. The logs path
    // calls none: the lines go into a null-prototype literal by index with a counter (no `push`, no array whose
    // prototype could hold an index setter), a line is joined by `+` (no `map`/`join`), and the collector is an object
    // literal (no `Object.defineProperty`, no `for…of` over an array). So the page cannot add, drop or rewrite a line,
    // nor a string argument's text; a NON-string argument still goes through the page's `JSON.stringify` (or `String`),
    // and the returned value too, which is why the result keeps its page-writable heading.
    const collect = (m: string) => `${m}: (...a) => __col('${m}', a)`;
    const forward = (k: string) => `${k}: (...a) => Reflect.apply(__N.${k}, __N, a)`;
    const wrap = (inner: string) => `(() => { let __s0 = false; return async (__N) => {
        if (__s0) throw new TypeError("spent"); __s0 = true;
        const __logs = { __proto__: null };
        let __n = 0, __c = 0, __d = 0, __on = true;   // lines kept; characters kept, and dropped past the ceiling (output-clip.ts boundedLines, inlined)
        ${bound ? `const __b = globalThis.${BINDING};` : ""}
        const __col = (m, a) => { if (!__on) { Reflect.apply(__N[m], __N, a); return; } let __s = ''; for (let i = 0; i < a.length; i++) { const x = a[i]; let t; if (typeof x === 'string') t = x; else { try { t = JSON.stringify(x); } catch { t = String(x); } } t = t === undefined || t === null ? '' : '' + t; __s = i ? __s + ' ' + t : t; } const __k = __s.length + (__n || __d ? 1 : 0); if (__d || __c + __k > ${OUTPUT_CEILING}) { __d += __k; return; } __c += __k; __logs[__n] = __s; __n++; ${tee} };
        const __C = { __proto__: null, ${["log", "info", "warn", "error", "debug"].map(collect).join(", ")}, ${CONSOLE_FORWARDS.map(forward).join(", ")} };
        let __s1 = false;
        try {
            // Called inline, so its frame has no name a page function's stack would show.
            const __v = await (async (console) => { if (__s1) throw new TypeError("spent"); __s1 = true; {
${inner}
            } })(__C);
            const __vs = __v === undefined ? '(undefined)' : typeof __v === 'string' ? __v : (() => { try { return JSON.stringify(__v); } catch { return String(__v); } })();
            return { __mlWrapped: true, v: __vs, logs: __logs, n: __n, dropped: __d };
        } catch (e) {
            let __e; try { __e = String(e); } catch { __e = "a value that cannot be printed"; }
            return { __mlWrapped: true, threw: __e, logs: __logs, n: __n, dropped: __d };
        } finally { __on = false; ${bound ? `try { delete globalThis.${BINDING}; } catch (e) {}` : ""} }
    }; })()(console)`;
    let wrapperRan = false;   // its finally deleted the global; a script that never parsed leaves it to the cleanup below
    try {
        const { cap: CAP, clamped } = resolveOutputCap("exec", maxChars);   // exec's own per-slot cap, as the page-world exec cuts
        const expr = source.trim().replace(/;\s*$/, "");
        // Trailing-expression form first (REPL value, like the main-world fast path); a statement body isn't a
        // valid parenthesised expression → SyntaxError at PARSE → retry as a body where the model `return`s its value.
        let r = await evaluate(wrap(`return (${expr});`));
        if (r?.exceptionDetails && syntaxErr(r)) r = await evaluate(wrap(source));
        wrapperRan = !r?.exceptionDetails;
        // The error's message only, never its frames: they are file paths, and on this path the page's own (a page
        // function that throws writes its stack, and its toString). Cut here in the worker, where the page cannot reach.
        const messageOnly = (s: string) => s.split("\n    at ")[0];
        if (r?.exceptionDetails) return { error: `The exec threw (via CDP): ${messageOnly(r.exceptionDetails.exception?.description || r.exceptionDetails.text || "error")}` };
        const out = r?.result?.value as WrapVal | undefined;
        if (out && out.__mlWrapped && typeof out.threw === "string") return { error: `The exec threw (via CDP): ${messageOnly(out.threw)}`, pageShaped: true as const };
        const value = out && out.__mlWrapped ? (out.v ?? "(undefined)") : "(undefined)";
        // The wrapper's store is indexed by line, with its count beside it; only the lines it counted, and only strings.
        // A list with no count (the shape before the store, which the unit mocks of this result still return) is read whole.
        const store = out && out.logs && typeof out.logs === "object" ? out.logs : {};
        const n = out && typeof out.n === "number" ? (Number.isInteger(out.n) && out.n > 0 ? out.n : 0) : Array.isArray(store) ? store.length : 0;
        const logs: string[] = [];
        for (let i = 0; i < n; i++) { const line = store[String(i)]; if (typeof line === "string") logs.push(line); }
        const dropped = out && typeof out.dropped === "number" ? out.dropped : 0;
        // Prefix captured console output onto the value, exactly like the main-world path's `withLogs`; past the ceiling
        // the model is told after its clip.
        // The clip is cut where it splits no secret (`cutSnapshot`; none read, the plain clip), and `text` is masked here,
        // since it is read before the loop's hook: in ONE pass over the config's secrets and the registry (`forModel`), so a
        // registered value inside the API key or the server's URL cannot split it into pieces a later pass would not match.
        // What this scrub cut rides to the hook (`redactions`, `scrubbed`), so the run log keeps one record for the call.
        const cut = await cutSnapshot();
        const shown = clipOut(value, CAP, cut ?? undefined);
        const combined = pageWorldResult((logs.length ? `console:\n${clipOut(logs.join("\n"), CAP, cut ?? undefined)}${dropped ? `\n${ceilingNote(dropped)}` : ""}\n\nvalue: ${shown}` : shown || EMPTY_TEXT) + (clamped ? `\n\n${clampedNote(CAP)}` : ""));
        const s = await forModel(combined);
        // `logs`/`value` come back structurally too, so the caller can build the same rendered Out cell the
        // main-world exec produces (console / value sections) instead of leaving the CSP-blocked error render.
        return { ok: true, value, logs, dropped, text: s.text + redactedNote(s.counts), ...(s.cuts.length ? { redactions: s.cuts } : {}), ...(s.changed ? { scrubbed: { counts: s.counts, key: forPerson(combined) } } : {}) };
    } catch (e) {
        if (e === CAPPED) return { error: CDP_EXEC_CAPPED_TEXT };
        if ((e as Error)?.message === TURN_STOPPED) return { error: TURN_STOPPED };
        return { error: `The CDP exec failed (${(e as Error)?.message || e}).` };
    } finally {
        clearTimeout(capTimer);
        release();
        if (bound) {
            chrome.debugger.onEvent.removeListener(onEvent);
            // Leave Runtime enabled (harmless, and the attachment is shared across a run's execs); just drop
            // the binding so a later page script can't call into a listener that is gone.
            await chrome.debugger.sendCommand(target, "Runtime.removeBinding", { name: BINDING }).catch(() => {});
            if (!wrapperRan) await chrome.debugger.sendCommand(target, "Runtime.evaluate", { expression: `delete globalThis.${BINDING}`, silent: true, contextId }).catch(() => {});
        }
        touchDebugger(tabId);   // keep the attachment for the next exec; the run's finally (or the idle timer) detaches
    }
}

/** How long a debugger shot waits for an answer before it asks for the picture again. */
export const SHOT_ASK_AGAIN_MS = 400;
/** The most times one shot asks: one for each {@link SHOT_ASK_AGAIN_MS} of a shot's bound (`CDP_SHOT_MS`, worker-vision.ts). */
export const SHOT_ASKS_MAX = 13;

/**
 * Ask the browser for the picture, and again every {@link SHOT_ASK_AGAIN_MS} while none of the shot's asks has answered, at
 * most {@link SHOT_ASKS_MAX} times. The first answer is the shot's. One that comes after that, or after the shot has ended,
 * settles nothing and is never read, so it cannot become a later shot's picture.
 * @param tabId the tab, attached to
 * @param stopped the check of the shot's turn, read before every ask after the first (whose caller has read it)
 * @returns the browser's answer, or why no further ask was made
 * @throws the browser's refusal of an ask
 */
function askForShot(tabId: number, stopped: StopCheck | null): Promise<{ data?: string } | { error: string }> {
    return new Promise((resolve, reject) => {
        let over = false, asks = 0, timer: ReturnType<typeof setTimeout> | undefined;
        const end = <T>(settle: (v: T) => void) => (v: T): void => { if (over) return; over = true; clearTimeout(timer); settle(v); };
        const answer = end(resolve), fail = end(reject);
        const ask = (): void => {
            asks++;
            (chrome.debugger.sendCommand({ tabId }, "Page.captureScreenshot", { format: "png", captureBeyondViewport: false }) as Promise<{ data?: string }>).then(answer, fail);
            if (asks < SHOT_ASKS_MAX) timer = setTimeout(() => void again().catch(fail), SHOT_ASK_AGAIN_MS);
        };
        const again = async (): Promise<void> => {
            if (await tabCovered(tabId)) return answer({ error: privacyRefusal("cdp", { tabId }) });
            if (over) return;
            if (stopped?.()) return answer({ error: TURN_STOPPED });
            ask();
        };
        ask();
    });
}

/** Screenshot the tab's viewport via CDP `Page.captureScreenshot`. The point of this over
 *  `chrome.tabs.captureVisibleTab`: captureVisibleTab specifically needs the `activeTab` OR `<all_urls>`
 *  permission (Chromium's kActiveTabOrAllUrls) — a per-HOST grant does NOT satisfy it, and "On click" site
 *  access withholds <all_urls> — so look/locate/screenshot fail on e.g. GitHub. The DEBUGGER is exempt (same
 *  as exec/click), so when CDP is enabled we capture through it instead, no host grant needed. Returns a PNG
 *  data URL matching captureVisibleTab's shape. Reuses the run's live attachment (attach once, see the
 *  lifecycle above). `stopped` is the check of the turn the shot belongs to (null: no turn of this worker's asked for
 *  it), read right before the capture. `borrowed`: the caller holds a {@link borrowDebugger}. An error with `attach` is one of
 *  attaching, before any command. */
export async function cdpScreenshot(tabId: number, borrowed: boolean, stopped: StopCheck | null): Promise<{ ok: true; dataUrl: string } | { error: string; needsPermission?: true; attach?: true }> {
    const at = borrowed ? await attachBorrowed(tabId, stopped) : await ensureDebuggerAttached(tabId, stopped);
    if ("error" in at) return { error: at.error, attach: true, ...(at.needsPermission ? { needsPermission: true } : {}) };
    try {
        if (stopped?.()) return { error: TURN_STOPPED };
        const r = await askForShot(tabId, stopped);
        if ("error" in r) return r;
        if (!r?.data) return { error: "the CDP screenshot returned no data." };
        return { ok: true, dataUrl: `data:image/png;base64,${r.data}` };
    } catch (e) {
        return { error: `the CDP screenshot failed (${(e as Error)?.message || e}).` };
    } finally {
        if (attachedDebuggees.has(tabId)) touchDebugger(tabId);
    }
}

// A match the CDP shadow resolver returns: one element reached across a closed/declarative shadow boundary —
// its describe line (tag#id.classes "own text") + its viewport CENTRE (for a coordinate click) + its box size.
export interface CdpShadowMatch { line: string; cx: number; cy: number; w: number; h: number; }
// Runs IN THE PAGE (via callFunctionOn) on a resolved node — the node lives in a closed shadow root a page
// selector can't reach, but it IS a real Element in the page's realm, so getBoundingClientRect/textContent work.
// Returns the same one-line shape elLine builds, plus the click centre. Self-contained (no closure deps).
const CDP_SHADOW_DESC_FN = `function () {
    var el = this;
    if (!el || el.nodeType !== 1) return null;
    var tag = (el.tagName || '').toLowerCase();
    var id = el.id ? '#' + el.id : '';
    var cls = (el.classList && el.classList.length) ? '.' + Array.prototype.slice.call(el.classList, 0, 4).join('.') : '';
    var own = '';
    try { own = Array.prototype.filter.call(el.childNodes, function (n) { return n.nodeType === 3; }).map(function (n) { return n.textContent; }).join(' ').trim().slice(0, 60); } catch (e) {}
    var r = { left: 0, top: 0, width: 0, height: 0 };
    try { r = el.getBoundingClientRect(); } catch (e) {}
    return { line: tag + id + cls + (own ? (' "' + own + '"') : ''), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
}`;

/** Resolve a `>>>` selector across ALL shadow boundaries — OPEN, closed-programmatic, AND the declarative/native
 *  CLOSED roots the page's own JS (and our attachShadow capture) can NOT enter — using the CDP DOM domain, which
 *  pierces every boundary. This is the ONE thing page-world JS structurally can't do, and it's used ONLY when
 *  `firstHopSealed` confirmed a genuinely sealed host is in the path (never as a general query path). Walks the
 *  hops server-side: querySelectorAll each hop in its scope, and at a boundary descend into the host's shadow
 *  roots (describeNode `pierce` → the closed root's node → push it to the frontend so the next hop can query it).
 *  Each final match is resolved to a live JS handle (resolveNode) and callFunctionOn runs the describe fn ON it —
 *  so we get the element's real describe line + viewport centre for a coordinate click. Read-only: it never
 *  mutates; clicking is a SEPARATE cdpClick the caller makes with the returned centre. It never descends into the
 *  shell's own roots: its answer can reach a page's document through a click or a typed key, and they are no run's to read. A root is the shell's
 *  when its host has an own-UI id (`isOwnUiId`) or, since the page can rename the host, when a child of the root has one
 *  (the shell's stylesheet, `SB_STYLE`). The describe function runs in the page's main world, so a match inside our root
 *  would hand the page the node itself through any builtin it patched. `stopped` is the check of the turn the resolve
 *  belongs to (null: no turn asked for it), read as each command is sent. */
export async function cdpShadowResolve(tabId: number, selector: string, stopped: StopCheck | null, cap = 25): Promise<{ ok: true; matches: CdpShadowMatch[] } | { error: string; needsPermission?: true }> {
    if (stopped?.()) return { error: TURN_STOPPED };
    const at = await ensureDebuggerAttached(tabId, stopped);
    if ("error" in at) return { error: at.error, ...(at.needsPermission ? { needsPermission: true } : {}) };
    const target: chrome.debugger.Debuggee = { tabId };
    const send = checkedSend(target, stopped);
    try {
        // getDocument (depth 0 — cheap) establishes the root node; querySelectorAll then resolves server-side
        // against the LIVE DOM (not the returned tree), so depth 0 is enough and we avoid shipping a huge tree.
        const doc = await send<{ root?: { nodeId?: number } }>("DOM.getDocument", { depth: 0 });
        const rootId = doc?.root?.nodeId;
        if (!rootId) return { error: "CDP couldn't read the document root." };
        const hops = String(selector).split(">>>").map(s => s.trim()).filter(Boolean);
        if (hops.length < 2) return { ok: true, matches: [] };   // no boundary to cross — not this resolver's job
        let scopes: number[] = [rootId];
        for (let i = 0; i < hops.length; i++) {
            const isLast = i === hops.length - 1;
            const next: number[] = [];
            for (const scope of scopes) {
                let nodeIds: number[] = [];
                try { ({ nodeIds = [] } = await send<{ nodeIds?: number[] }>("DOM.querySelectorAll", { nodeId: scope, selector: hops[i] })); } catch { /* hop invalid in this scope */ }
                if (isLast) { next.push(...nodeIds); continue; }
                // Not the last hop → each match is a HOST; descend into its shadow roots (open + closed).
                for (const hostId of nodeIds) {
                    let node: { attributes?: string[]; shadowRoots?: { nodeId?: number; backendNodeId?: number }[] } | undefined;
                    try { ({ node } = await send<{ node?: typeof node }>("DOM.describeNode", { nodeId: hostId, depth: 0, pierce: true })); } catch { continue; }
                    // Never into the shell's own hosts: no selector, a run's included, reads the shell's roots.
                    if (ownUiHost(node?.attributes)) continue;
                    for (const sr of node?.shadowRoots || []) {
                        let srId = sr.nodeId;
                        if (!srId && sr.backendNodeId != null) {
                            try { const pushed = await send<{ nodeIds?: number[] }>("DOM.pushNodesByBackendIdsToFrontend", { backendNodeIds: [sr.backendNodeId] }); srId = pushed?.nodeIds?.[0]; } catch { /* couldn't map → skip this root */ }
                        }
                        // The host's id is the page's to change or remove, so the root is told by what is INSIDE it: the
                        // shell's stylesheet (SB_STYLE), which the page can neither add to a root nor take out of ours.
                        if (srId && !(await ownUiRoot(send, { nodeId: srId }))) next.push(srId);
                    }
                }
            }
            scopes = next;
            if (!scopes.length) break;
        }
        const matches: CdpShadowMatch[] = [];
        if (!scopes.length) return { ok: true, matches };
        // Each match is described by JS run ON it, so in a world of this resolver's own: in the page's main world the
        // describe would call builtins the page can have patched, and hand every node it reads to them.
        const tree = await send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree", {}).catch(() => null);
        const frameId = tree?.frameTree?.frame?.id;
        const world = frameId ? await send<{ executionContextId?: number }>("Page.createIsolatedWorld", { frameId, worldName: "wml-shadow-describe", grantUniveralAccess: false }).catch(() => null) : null;
        const executionContextId = world?.executionContextId;
        if (typeof executionContextId !== "number") return { error: "the CDP shadow resolve could not make a world of its own to read the page in." };
        for (const nodeId of scopes.slice(0, cap)) {
            try {
                const { object } = await send<{ object?: { objectId?: string } }>("DOM.resolveNode", { nodeId, executionContextId });
                if (!object?.objectId) continue;
                const { result } = await send<{ result?: { value?: CdpShadowMatch } }>("Runtime.callFunctionOn", { objectId: object.objectId, functionDeclaration: CDP_SHADOW_DESC_FN, returnByValue: true });
                await send("Runtime.releaseObject", { objectId: object.objectId }).catch(() => { /* best-effort */ });
                if (result?.value && typeof result.value.line === "string") matches.push(result.value);
            } catch { /* one node failed to resolve → skip it */ }
        }
        if (stopped?.()) return { error: TURN_STOPPED };   // a refused read above was skipped, so the matches may be short
        return { ok: true, matches };
    } catch (e) {
        return { error: `the CDP shadow resolve failed (${(e as Error)?.message || e}).` };
    } finally {
        touchDebugger(tabId);
    }
}

/** What a trusted click says when the page could not be read where it would land. */
export const AIM_UNREAD = "The page could not be read to find the target, so nothing was sent.";
/** What a trusted click says when the point is the extension's own UI. */
export const OWN_UI_POINT = "That point is not in the page, so nothing was sent.";

/** What the model is told when typing is not sent, or stops, over where the focus is (null: it could not be read). */
const focusRefused = (at: FocusAt | null, sent: number, points: boolean): string => {
    const after = `after ${sent} character${sent === 1 ? "" : "s"}, so typing stopped there.`;
    if (!at) return sent ? `Where the focus is could not be read ${after}` : "Where the focus is could not be read, so nothing was typed.";
    if (at.own) return sent ? `The focus left the page ${after}` : "The focus is not in the page, so nothing was typed.";
    return sent ? `The focus moved into a frame of another origin ${after}`
        : `The focus is inside a frame of another origin, so nothing was typed. ${points ? "Use locate, then type at the @pt it returns." : "Use a selector."}`;
};

/** What a trusted type may do: the frame of another origin the call itself clicked (null: none), and whether its run can be told to locate and use an `@pt`. */
export interface TypeInto { frame: number | null; points: boolean }

/** Type `text` into the tab's CURRENT focus via CDP `Input.dispatchKeyEvent` — REAL (isTrusted) key events a
 *  canvas / WebGL / remote-desktop surface actually honours (synthetic KeyboardEvents don't fire their input
 *  paths / are dropped on `isTrusted`). The sequence is {@link cdpTypePlan}: per character a keyDown (carrying
 *  `text`, so the character is produced) + keyUp, each with `key`/`code`/`keyCode`/`which` cross-mapped from the
 *  keyboard code table and the Shift hold around a shifted character; `submit` presses Enter after. The caller
 *  establishes focus first (a CDP click at an @pt, a resolved sealed field, or the ambient focus). Reuses the
 *  run's live attachment. Before each character it reads where the keyboard goes, and stops when that is the
 *  extension's own UI, or a frame of another origin other than the one the call clicked (`into`). `stopped` is the check of the turn the
 *  typing belongs to, see {@link dispatchInput}. */
export async function cdpKeyType(tabId: number, text: string, submit: boolean, into: TypeInto, stopped: StopCheck | null): Promise<{ ok: true } | { error: string; needsPermission?: true }> {
    if (stopped?.()) return { error: TURN_STOPPED };
    const at = await ensureDebuggerAttached(tabId, stopped);
    if ("error" in at) return { error: at.error, ...(at.needsPermission ? { needsPermission: true } : {}) };
    const target: chrome.debugger.Debuggee = { tabId };
    try {
        const send = checkedSend(target, stopped);
        const world = await aimWorld(send);
        let sent = 0;
        const mayPress = async (): Promise<string | undefined> => {
            const f = world === null ? null : await focusAt(send, world).catch(() => null);
            if (stopped?.()) return sent ? INPUT_CUT : TURN_STOPPED;
            if (f && !f.own && (f.frame === null || f.frame === into.frame)) { sent++; return undefined; }
            return focusRefused(f, sent, into.points);
        };
        const cut = await dispatchInput(target, "Input.dispatchKeyEvent", cdpTypePlan(text, submit), stopped, mayPress);
        return cut ? { error: cut } : { ok: true };
    } catch (e) {
        return { error: `the CDP type failed (${(e as Error)?.message || e}).` };
    } finally {
        touchDebugger(tabId);
    }
}

/** Whether the tab's top frame still holds `documentId` (the browser's answer; unknown reads as no). */
export async function stillOn(tabId: number, documentId: string): Promise<boolean> {
    const f = await topFrame(tabId) as { documentId?: string } | null;
    return f?.documentId === documentId;
}
