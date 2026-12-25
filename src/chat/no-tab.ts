// no-tab.ts — what to say of a run that has no tab, and whether this device may bring it to one.

import type { TaskBackground } from "../contract/contract-debug";
import type { Principal, RuntimeInfo, SessionKey, SessionSummary } from "../session/session-host";
import { taskMarkText } from "./task-mark-text";
import { mayCommand } from "./grants";

/**
 * The banner's sentence for a run that has no tab: that it has none, what it still holds in the background, and when a result is read.
 * Null unless the worker said `noTab` AND the banner has something to say or offer: tasks running or waiting, or the
 * "Bring it here" button. An idle run gets no banner, since the page pick already reads "page: none".
 * @param bg the run's background as the worker last said
 * @param opts `bringHere`: the banner carries the "Bring it here" button, the only way there to a page (default false)
 * @returns the sentence, or null for no banner
 */
export function noTabText(bg: TaskBackground | null | undefined, opts: { bringHere?: boolean } = {}): string | null {
    if (!bg?.noTab) return null;
    const held = taskMarkText(bg);
    if (!held) return opts.bringHere ? "This run has no tab." : null;
    return `This run has no tab. ${held[0].toUpperCase()}${held.slice(1)}. A result is read at its next turn.`;
}

/**
 * May this device bring a no-tab run to a page: the runtime online, a saved agent run the worker says has no tab, and the grant to resume it?
 * Status is not asked: a run with tasks outstanding is the one that needs a tab.
 * @param rt the runtime holding the session
 * @param key the session's key
 * @param summary the session's summary
 * @param self this device's principal
 */
export function mayBringHere(rt: RuntimeInfo | undefined, key: SessionKey, summary: SessionSummary | undefined, self?: Principal): boolean {
    return !!rt?.online && summary?.kind === "agent" && !!summary.saved && !!summary.background?.noTab && mayCommand(rt, "session.resume", { key, summary }, self);
}
