// time-left.tsx — how long a waiting ask still has: a small ring that empties, and the short words beside it.

// A VIEW only: when an ask expires, and what happens then, is `deckTimeLeft`/`deckDue` (task-ask-deck.ts) and the
// worker's. The ring is one Web Animation started where the clock already stands, so it takes no timer of its own, and
// it runs on the document's timeline: a panel hidden and shown again is still right. Under prefers-reduced-motion
// nothing runs, and the ring is drawn at the fill the clock gave at this draw (the deck redraws at each change of the words).

import { useEffect, useRef } from "preact/hooks";
import { cursorTipPlain } from "../ui-kit";

/** The ring's radius in its 16 by 16 box, and the length of its circle. */
const R = 6, ROUND = 2 * Math.PI * R;
/** From this much time left, the ring takes the warning colour. */
export const NEAR_END_MS = 60_000;

/** The share of an ask's wait still ahead, 1 down to 0; null when the two instants make no span. */
export function shareLeft(raisedAt: unknown, expiresAt: unknown, now: number): number | null {
    if (typeof raisedAt !== "number" || typeof expiresAt !== "number" || !Number.isFinite(expiresAt - raisedAt) || expiresAt <= raisedAt) return null;
    return Math.min(1, Math.max(0, (expiresAt - now) / (expiresAt - raisedAt)));
}

/**
 * The time a waiting ask has left, as a ring that empties and the words for it ("5 min left"). The full sentence is its
 * cursor tip and, through `describedBy`, its accessible description.
 * @group approval
 * @gallery full {"raisedAt":0,"expiresAt":300000,"now":0,"left":"5 min left","sentence":"If no one answers by 05:19, this call does not run.","still":true}
 * @gallery half {"raisedAt":0,"expiresAt":300000,"now":150000,"left":"3 min left","sentence":"If no one answers by 05:19, this call does not run.","still":true}
 * @gallery last minute {"raisedAt":0,"expiresAt":300000,"now":258000,"left":"42 s left","sentence":"If no one answers by 05:19, this call does not run.","still":true}
 * @param raisedAt when the wait began
 * @param expiresAt when it ends
 * @param now the clock this draw read
 * @param left the words (`deckTimeLeft`)
 * @param sentence what happens at the end, in full
 * @param describedBy the id of the element that holds `sentence` for a screen reader
 * @param still draw the fill at `now` and animate nothing
 */
export function TimeLeft({ raisedAt, expiresAt, now, left, sentence, describedBy, still = false }: { raisedAt: unknown; expiresAt: unknown; now: number; left: string; sentence?: string; describedBy?: string; still?: boolean }) {
    const arc = useRef<SVGCircleElement | null>(null);   // state: plumbing — the arc the animation is started on
    const share = shareLeft(raisedAt, expiresAt, now);
    useEffect(() => {
        const el = arc.current;
        if (still || share === null || !el || typeof el.animate !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const run = el.animate([{ strokeDashoffset: "0px" }, { strokeDashoffset: `${ROUND}px` }], { duration: (expiresAt as number) - (raisedAt as number), fill: "forwards" });
        run.currentTime = Date.now() - (raisedAt as number);
        return () => run.cancel();
    }, [raisedAt, expiresAt, still]);
    const near = typeof expiresAt === "number" && expiresAt - now <= NEAR_END_MS;
    return (
        <span class={`appr-time${near ? " near" : ""}`} role="timer" tabIndex={0} aria-describedby={describedBy} {...(sentence ? cursorTipPlain(sentence) : {})}>
            {share === null ? null : (
                <svg class="appr-ring" viewBox="0 0 16 16" aria-hidden="true">
                    <circle class="appr-ring-track" cx="8" cy="8" r={R} />
                    <circle ref={arc} class="appr-ring-arc" cx="8" cy="8" r={R} stroke-dasharray={ROUND} stroke-dashoffset={ROUND * (1 - share)} />
                </svg>
            )}
            <span class="task-ask-left">{left}</span>
        </span>
    );
}
