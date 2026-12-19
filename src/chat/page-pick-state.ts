// page-pick-state.ts — the composer's page chip for one session, worked out page-side from the runtime, the row and
// this device's grants; the phone gets the result in `SessionChrome.pagePick` and never bundles this file.

import type { RuntimeInfo, SessionKey, SessionSummary, Principal } from "../session/session-host";
import { mayCommand } from "./grants";
import { type PagePickState, hostOf, PAGE_LABEL_MAX } from "./page-pick";

/**
 * The composer's page chip for a session, or null where there is none: an agent run on a runtime that runs one with no
 * tab (`capabilities.detachedResume`), or a run on a tab that the runtime can detach (`capabilities.detachTab`).
 * @param rt the session's runtime
 * @param key the session
 * @param summary its row
 * @param self this device
 */
export function pagePickState(rt: RuntimeInfo | undefined, key: SessionKey, summary: SessionSummary | undefined, self: Principal | undefined): PagePickState | null {
    if (!rt || !summary || summary.kind !== "agent") return null;
    const onTab = summary.page?.tabId != null;
    const detachTab = !!rt.capabilities.detachTab;
    if (!rt.capabilities.detachedResume && !(detachTab && onTab)) return null;
    const name = onTab ? summary.page!.title || hostOf(summary.page!.url) : "none";
    return {
        onTab,
        label: name.length > PAGE_LABEL_MAX ? `${name.slice(0, PAGE_LABEL_MAX - 1)}…` : name,
        busy: summary.status === "running" || summary.status === "waiting",
        canPick: mayCommand(rt, "session.resume", { key, summary }, self),
        detachTab,
    };
}
