// site-bring.tsx — the popup's "Bring a session here": the worker's list for the tab the popup stands over, and the move that list allows (MOVE_RUN.md).

import { signal } from "@preact/signals";
import { useRef, useState } from "preact/hooks";
import type { PopupBringList } from "../sw/bring-order";
import { BringHereList } from "../sidebar/card/card-bring";
import { IconBringHere, IconChevron, IconWarn } from "../sidebar/icons";
import { Collapse, send, type Reply } from "./common";

/** The worker's last answer to `LIST_BRINGABLE`, whole, so the rows and the token are always the same answer's. Null until the first. */
const answer = signal<Reply<PopupBringList> | null>(null);   // state: ui
/** The worker's sentence for the last refused move, kept for when the next list cannot be drawn. */
const refused = signal("");   // state: ui
/** True while a list is on its way. */
const asking = signal(false);   // state: ui
let inflight: Promise<void> | null = null;   // state: plumbing

/**
 * Ask for the sessions that can be brought here. One at a time: each answer's token ends the one before it.
 * @param follow given the site of the list that came, lets the card read its tab again before the list can be used
 */
export function loadBring(follow?: (site: string) => Promise<void>): Promise<void> {
    if (inflight) return inflight;
    asking.value = true;
    inflight = send<PopupBringList>("LIST_BRINGABLE").then(async (r) => {
        answer.value = r;
        if (r.data) await follow?.(r.data.site);
        asking.value = false;
        inflight = null;
    });
    return inflight;
}

/** Bring one session with the token of the list its row came from. A refusal asks for a new list. */
async function move(runId: string, token: string, follow: (site: string) => Promise<void>): Promise<{ ok: true; queued?: string } | { error: string }> {
    refused.value = "";
    const r = await send<true | { queued?: string }>("MOVE_RUN", { runId, token });
    if (r.data) return { ok: true, ...(typeof r.data === "object" && typeof r.data.queued === "string" ? { queued: r.data.queued } : {}) };
    const error = r.error || "The session was not brought here.";
    refused.value = error;
    void loadBring(follow);
    return { error };
}

/** What is said when the list is not for the site the card shows, and nothing else says why there is none. */
const ELSEWHERE = "The tab changed. Close this popup and open it again.";
const NOTE = "A session you bring here may work on this page. The site itself still can't use window.ml.";

/** Draws why a move was refused, or why there is no list: a quiet note with a warning icon. */
const bringWarn = (text: string) => (
    <div key={text} class="st-bring-warn" role="status"><span class="ic"><IconWarn /></span><span class="st-bring-warn-t">{text}</span></div>
);

/**
 * The row with its count, and the list under it.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 * @param props.site the card's own origin: a list made for another one draws no rows
 * @param props.allowed the site may use window.ml; if not, the note says what bringing a session means
 * @param props.reload reads the card's tab again: a tab that went to another site takes the card with it
 */
export function SiteBring({ site, allowed, reload }: { site: string; allowed: boolean; reload: () => Promise<void> }) {
    const [open, setOpen] = useState(false);
    // The list mounts at the first opening and stays, so that shutting it does not cancel a queued move's close.
    const [opened, setOpened] = useState(false);
    const body = useRef<HTMLDivElement>(null);
    const a = answer.value;
    const list = a?.data && a.data.site === site ? a.data : null;
    // With no list drawn, a refused move's sentence has nowhere else to stay.
    const errors = list ? [] : [...new Set([refused.value, a?.error])].filter((e): e is string => !!e);
    if (a?.data && !list && !asking.value && !errors.length) errors.push(ELSEWHERE);
    const follow = async (now: string): Promise<void> => { if (now !== site) await reload(); };
    const toggle = (): void => {
        setOpen(!open);
        setOpened(true);
        if (!open) setTimeout(() => body.current?.querySelector<HTMLInputElement>(".card-bring-search")?.focus({ preventScroll: true }), 0);
    };
    return (
        <>
            <button type="button" id="siteBring" class="st-bring" aria-expanded={open} aria-controls="siteBringBody" onClick={toggle}>
                <span class="ic"><IconBringHere /></span>
                <span class="st-bring-t">Bring a session here</span>
                <span class="st-count">{list?.sessions.length || ""}</span>
                <span class="ic st-chev"><IconChevron /></span>
            </button>
            <Collapse id="siteBringBody" open={open}>
                {opened ? (
                    <div class="st-list" ref={body} inert={asking.value}>
                        {!a ? <div class="card-bring-empty">Loading sessions…</div>
                            : list ? <BringHereList rows={list.sessions} error={refused.value} drawError={bringWarn} bringHere={(hash) => move(hash, list.token, follow)} onDone={() => window.close()} />
                                : errors.map(bringWarn)}
                    </div>
                ) : null}
                {allowed ? null : <div class="st-bring-note">{NOTE}</div>}
            </Collapse>
        </>
    );
}
