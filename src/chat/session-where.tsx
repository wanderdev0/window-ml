// session-where.tsx — WHERE A SESSION RUNS, as the sub-line under its title says it: the device when there are several, and the page.
//
// Both the session header (a narrow window) and the transcript's first line (a wide calm page) draw this line, so it is
// one function that both call rather than the same condition written twice.

import type { ComponentChildren } from "preact";
import type { RuntimeInfo, SessionId, SessionKey, SessionSummary } from "../session/session-host";
import type { ChatStore } from "./chat-store";
import { PageChip, PagePick, tabFocus } from "./page-chip";
import { pagePickState } from "./page-pick-state";

/** Is the device's name worth reading? Only when this store knows two or more runtimes, online or not: an offline second device still means the first one's name says something. */
export function showsDeviceName(store: ChatStore): boolean {
    return store.runtimes.value.length >= 2;
}

/**
 * The page a session works on, in the sub-line, as separate parts (`partsOf`): AT MOST ONE page element, whatever the run's state, because
 * a run either has a tab or has none. "Has a tab" is `summary.page?.tabId != null`.
 * - A tab, and picking allowed now (between turns, this device may resume, and the runtime can detach the tab): only the PAGE PICK, the tab's
 *   title or host with a `▾`, which opens the attach form through `onPick`.
 * - A tab, picking not allowed now (a turn is going, this device may not resume, or no detach): only the read-only chip of that page, which brings
 *   the run's tab forward (`tabFocus`).
 * - No tab, whether there never was a page or the tab closed and left its old url in `summary.page`: the old page's host is never drawn. Only what
 *   the pick says with no page: `page: none ▾`, the waiting note while a turn is going, plain `page: none` where this device may not pick, and
 *   nothing where `pagePickState` is null.
 * - No `onPick` (the phone app's embed, whose own shell draws the page chip and its sheet): never a pick, which would be a second, dead control
 *   under the same name; only the read-only chip of a run's tab, as before the pick moved here.
 */
function pageParts(store: ChatStore, rt: RuntimeInfo | undefined, summary: SessionSummary | undefined, sessionKey: SessionKey, onPick: (() => void) | undefined): ComponentChildren[] {
    const pick = pagePickState(rt, sessionKey, summary, store.host.self);
    const page = summary?.page;
    if (!onPick) return page?.tabId != null ? [<PageChip page={page} onShow={tabFocus(store, rt, summary)} />] : [];
    if (page?.tabId != null) {
        if (pick && pick.canPick && !pick.busy && (!pick.onTab || pick.detachTab)) return [<PagePick page={page} busy={false} detachTab={pick.detachTab} onPick={onPick} />];
        return [<PageChip page={page} onShow={tabFocus(store, rt, summary)} />];
    }
    return pick ? [<PagePick busy={pick.busy} detachTab={pick.detachTab} onPick={pick.canPick ? onPick : undefined} />] : [];
}

/**
 * The sub-line's content: the device's name when `showsDeviceName`, then the page's parts, or null when there is nothing. Each part is one
 * unbreakable `.chat-where-part` and carries the dot that precedes it, so a wrapped line always breaks BEFORE a dot, never after it.
 */
export function sessionWhere(store: ChatStore, rt: RuntimeInfo | undefined, id: SessionId | null, summary: SessionSummary | undefined, sessionKey: SessionKey, onPick: (() => void) | undefined): ComponentChildren {
    const name = showsDeviceName(store) ? rt?.name ?? id?.runtime : null;
    const parts = [...(name ? [name] : []), ...pageParts(store, rt, summary, sessionKey, onPick)];
    if (!parts.length) return null;
    return <>{parts.map((p, n) => <>{n ? " " : null}<span class="chat-where-part">{n ? <span class="chat-where-sep" aria-hidden="true">· </span> : null}{p}</span></>)}</>;
}
