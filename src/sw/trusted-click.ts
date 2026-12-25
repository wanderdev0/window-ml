// trusted-click.ts — the trusted click of a `click` or `type` call at an `@pt` or on a canvas: where it lands is found by the worker from the call's own selector, never read from the page's reply.

import { POINT_RE } from "../util";
import { AIM_UNREAD, OWN_UI_POINT, cdpClickAimed, cdpShadowResolve, stillOn } from "./sw-cdp";
import { runPoint } from "./run-points";
import { aimWorld, canvasAim, focusAt, type AimSend } from "./trusted-aim";
import type { StopCheck } from "./sw-call-dispatch";

/** The call whose target is clicked: the MODEL's selector (trimmed) and index, whether the worker drives the run, and whether the run offers `locate`. */
export interface OwnTarget { runId: string; tabId: number; selector: string; index: number; byWorker: boolean; locate: boolean }

/** A click that landed: where, the frame of another origin under the point (its node id, null for none), and what to add to the result. */
export interface OwnClick { x: number; y: number; frame: number | null; note: string }

/**
 * Click the call's own target through the debugger. An `@pt` is the point the worker recorded for it, on the document it
 * was recorded for; any other selector must name a canvas that is the topmost element at its centre.
 * @param t the call
 * @param stopped the check of the turn the click belongs to
 * @returns where it landed, or the sentence the model gets when nothing was sent
 */
export async function clickOwnTarget(t: OwnTarget, stopped: StopCheck | null): Promise<OwnClick | { error: string }> {
    let world: number | null = null, frame: number | null = null, note = "", missing = false;
    const named = JSON.stringify(t.selector);
    const isPoint = POINT_RE.test(t.selector);
    // A page that builds a run chooses what its tokens stand for.
    if (isPoint && !t.byWorker) return { error: "This run cannot click or type at a point with the debugger. Use a selector." };

    const atPoint = async (send: AimSend): Promise<{ x: number; y: number } | { error: string }> => {
        const gone = { error: `No point is held for ${named} on this page. ${t.locate ? "Run locate again." : "Use a selector."}` };
        const p = runPoint(t.runId, t.selector, t.tabId);
        if (!p) return gone;
        world = await aimWorld(send);
        const under = world === null ? null : await focusAt(send, world, p);
        if (!under) return { error: AIM_UNREAD };
        if (under.own) return { error: OWN_UI_POINT };
        frame = under.frame;
        return (await stillOn(t.tabId, p.documentId)) ? { x: p.x, y: p.y } : gone;
    };
    const atCanvas = async (send: AimSend): Promise<{ x: number; y: number } | { error: string }> => {
        world = await aimWorld(send);
        const a = world === null ? null : await canvasAim(send, world, t.selector, t.index);
        if (!a) return { error: AIM_UNREAD };
        missing = "none" in a && a.none === "match";
        if ("none" in a) return { error: a.none === "selector"
            ? `${named} is not a plain CSS selector, which a click or type on a canvas needs. Use one, with index for the Nth match.`
            : `No canvas matches ${named} at index ${t.index}, so nothing was sent.` };
        return a.hit ? { x: a.x, y: a.y } : { error: `The canvas ${named} is not the topmost element at its centre, so nothing was sent.` };
    };
    let at: { x: number; y: number } | null = null;
    const r = await cdpClickAimed(t.tabId, async (send) => {
        const p = await (isPoint ? atPoint(send) : atCanvas(send));
        if (!("error" in p)) at = p;
        return p;
    }, stopped, isPoint ? undefined : async (send) => {
        const a = await canvasAim(send, world!, t.selector, t.index, { at: at! });
        if (a && !("hit" in a && a.hit)) note = " After the click, that canvas was no longer the topmost element at that point.";
    });
    // Only a run the worker drives is told what a closed root holds.
    if ("error" in r && missing && t.byWorker) {
        const sealed = await cdpShadowResolve(t.tabId, t.selector, stopped);
        if ("matches" in sealed && /^canvas(?![\w-])/.test(sealed.matches[t.index]?.line ?? ""))
            return { error: `The canvas ${named} is inside a closed shadow root, where a canvas cannot be clicked or typed into by selector, so nothing was sent.${t.locate ? " Use locate, then the @pt it returns." : ""}` };
    }
    return "error" in r ? { error: r.error } : { x: r.x, y: r.y, frame, note };
}
