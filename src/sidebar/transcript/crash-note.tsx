// crash-note.tsx — the line under a run's last answer when the page it ran in crashed and the turn ended.

import { useState } from "preact/hooks";
import type { Session } from "../store";
import { hostTabId } from "../store";
import { services } from "../services";
import { MOVE_SESSION_LABEL } from "../card/move-label";

/** The words the person reads: the worker ended the turn because the tab's page crashed. */
export const CRASH_LINE = "This tab's page crashed, so the turn ended.";
/** The button that reloads the crashed page. */
export const CRASH_RELOAD = "Reload page";
/** How to carry on elsewhere, naming the card's tab by the one constant it is drawn from. */
export const CRASH_HINT = `To continue on another tab, open that tab and choose "${MOVE_SESSION_LABEL}" on the window.ml card there.`;

/** Whether the crash the worker reported is about the tab THIS surface is on: a side panel viewing tab B says nothing of a crash on tab A. */
export function crashedHere(s: Pick<Session, "crashed">, tab: number | null): boolean {
    return !!s.crashed && tab != null && s.crashed.tabId === tab;
}

/** THE CRASH NOTE: the line, a Reload page button (the worker reloads the tab) and the hint to move the session. A reload that fails shows the worker's text beside the button; the button is off while it is pending.
 *  @group sidebar/transcript
 *  @gallery crashed {"hash": "abc123"} */
export function CrashNote({ hash }: { hash: string }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    const reload = services().reloadCrashed;
    const click = async () => {
        if (!reload || busy) return;
        setBusy(true); setErr("");
        try {
            const r = await reload(hash);
            if ("error" in r) setErr(r.error);
        } catch (e) { setErr((e as Error)?.message || String(e)); }
        setBusy(false);
    };
    return (
        <div class="arun-crash" data-crash="1">
            <div class="arun-cut">{CRASH_LINE}</div>
            <div class="arun-crash-row">
                {reload ? <button type="button" class="appr-btn yes" disabled={busy} onClick={click}>{CRASH_RELOAD}</button> : null}
                {err ? <span class="arun-crash-err">{err}</span> : null}
            </div>
            <div class="arun-note">{CRASH_HINT}</div>
        </div>
    );
}

/** The note for a run's session, or nothing: only when the worker's crash report names this surface's own tab.
 *  @group sidebar/transcript
 *  @gallery none draws nothing until the worker reports a crash on the surface's own tab; CrashNote is its picture */
export function CrashedTurnEnd({ s }: { s: Session }) {
    return crashedHere(s, hostTabId.value) ? <CrashNote hash={s.hash} /> : null;
}
