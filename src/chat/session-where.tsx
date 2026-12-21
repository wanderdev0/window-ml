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
 * The page a session works on, in the sub-line, as separate parts (`partsOf`): the read-only chip of its page as ever (it brings the run's tab
 * forward), and beside it the PAGE PICK where this device may pick one now, which opens the attach form through `onPick`. A run with no page
 * has only the pick, or what the pick says (`page: none`, or that picking waits for the turn to end). Picking is allowed between
 * turns, where the runtime lets a run change its page and this device may resume the session (`pagePickState`); a busy run shows the chip.
 */
function pageParts(store: ChatStore, rt: RuntimeInfo | undefined, summary: SessionSummary | undefined, sessionKey: SessionKey, onPick: () => void): ComponentChildren[] {
    const pick = pagePickState(rt, sessionKey, summary, store.host.self);
    const page = summary?.page;
    const chip = page ? <PageChip page={page} onShow={tabFocus(store, rt, summary)} /> : null;
    if (pick && pick.canPick && !pick.busy && (!pick.onTab || pick.detachTab)) return [chip, <PagePick page={page} busy={false} detachTab={pick.detachTab} onPick={onPick} />].filter(Boolean);
    if (chip) return [chip];
    return pick ? [<PagePick busy={pick.busy} detachTab={pick.detachTab} onPick={pick.canPick ? onPick : undefined} />] : [];
}

/**
 * The sub-line's content: the device's name when `showsDeviceName`, then the page's parts, or null when there is nothing. Each part is one
 * unbreakable `.chat-where-part` and carries the dot that precedes it, so a wrapped line always breaks BEFORE a dot, never after it.
 */
export function sessionWhere(store: ChatStore, rt: RuntimeInfo | undefined, id: SessionId | null, summary: SessionSummary | undefined, sessionKey: SessionKey, onPick: () => void): ComponentChildren {
    const name = showsDeviceName(store) ? rt?.name ?? id?.runtime : null;
    const parts = [...(name ? [name] : []), ...pageParts(store, rt, summary, sessionKey, onPick)];
    if (!parts.length) return null;
    return <>{parts.map((p, n) => <>{n ? " " : null}<span class="chat-where-part">{n ? <span class="chat-where-sep" aria-hidden="true">· </span> : null}{p}</span></>)}</>;
}
