// shot-behind.ts — a device's one-off screenshot (`tab.screenshot`): the privacy check both of its ways go through, and the way for a tab that is not in front, through Chrome's debugger with our own panels masked.

import { borrowDebugger, hasDebuggerPermission } from "./sw-cdp";
import { getConfig } from "./sw-llm";
import { placementText, PrivacyRefused } from "./sw-privacy";
import { PlacementRefused } from "../privacy-placement";
import { runCovered } from "./run-covered";
import { NOT_SHOWING } from "./sw-capture";
import { ShotNotAttached, workerShot } from "./worker-vision";
import { workerRaster, withDecoded } from "../raster";

const BEHIND = "that tab is not in front in its window, and ";
/** Refused: the person has the debugger off. */
export const SHOT_CDP_OFF = `${BEHIND}the debugger is off in Settings, so it cannot be captured`;
/** Refused: the browser does not give the extension the debugger. */
export const SHOT_CDP_NOT_HELD = `${BEHIND}window.ml does not hold the debugger permission, so it cannot be captured`;
/** Refused: another debugger is on the tab, or the page is one none may attach to. */
export const SHOT_CDP_NOT_ATTACHED = `${BEHIND}the debugger could not attach to it, so it cannot be captured`;

/**
 * Take a device's shot of a tab with privacy mode judged before it and again on what came back, a failure too: by the
 * tab, and by the pages the tab's runs are recorded at.
 * @param tabId the tab
 * @param runs the sessions bound to the tab
 * @param take takes the shot
 * @returns what `take` gave
 * @throws {@link PlacementRefused} with the person's sentence when privacy mode covers the tab or a run's page; `take`'s own error otherwise
 */
export async function uncoveredShot<T>(tabId: number, runs: readonly string[], take: () => Promise<T>): Promise<T> {
    const refuseIfCovered = async (): Promise<void> => {
        for (const run of [null, ...runs]) if (await runCovered(run, tabId)) throw new PlacementRefused(await placementText(tabId));
    };
    await refuseIfCovered();
    const taken = await take().then((ok) => ({ ok }), (failed: unknown) => ({ failed }));
    await refuseIfCovered();
    if ("ok" in taken) return taken.ok;
    // Covered while it was taken, and uncovered since: still refused, and said as the person's sentence.
    if (taken.failed instanceof PrivacyRefused) throw new PlacementRefused(await placementText(tabId));
    throw taken.failed;
}

/** The end of each tab's last shot here: the next one starts after it, on the same attachment. */
const lastShot = new Map<number, Promise<unknown>>();   // state: plumbing

/**
 * Capture a tab its window does not show, never bringing it to the front. The debugger is let go of after the last shot
 * waiting on the tab, unless a run holds it (`borrowDebugger`).
 * @param tabId the tab
 * @param runs the sessions bound to the tab ({@link uncoveredShot})
 * @returns the masked PNG, or `refused` with the sentence for a tab that cannot be captured this way
 * @throws {@link PlacementRefused} when privacy mode covers it; the shot's own error (the page moved on, the capture failed, our panels could not be located)
 */
export async function shotBehind(tabId: number, runs: readonly string[]): Promise<{ image: string } | { refused: string }> {
    await uncoveredShot(tabId, runs, async () => {});
    if (!(await getConfig()).cdp) return { refused: SHOT_CDP_OFF };
    if (!(await hasDebuggerPermission())) return { refused: SHOT_CDP_NOT_HELD };
    const giveBack = borrowDebugger(tabId);
    const shot = (lastShot.get(tabId) ?? Promise.resolve()).then(() => uncoveredShot(tabId, runs, async () => {
        try { return { image: (await workerShot(tabId, { debuggerOnly: true, mustLocate: true })).dataUrl }; }
        catch (e) {
            if (e instanceof ShotNotAttached) return { refused: SHOT_CDP_NOT_ATTACHED };
            if ((e as Error)?.message === NOT_SHOWING) return { refused: SHOT_CDP_OFF };   // turned off since the check above
            throw e;
        }
    }));
    const ended = shot.catch(() => {});
    lastShot.set(tabId, ended);
    try { return await shot; }
    finally {
        if (lastShot.get(tabId) === ended) lastShot.delete(tabId);
        giveBack();
    }
}

/** A captured PNG as a JPEG of `quality` percent, for a shot that must fit under a size. */
export function shotAsJpeg(image: string, quality: number): Promise<string> {
    return withDecoded(workerRaster, image, "the capture was not a readable image", (img) => {
        const c = workerRaster.canvas(img.width, img.height), g = c.getContext("2d")!;
        g.drawImage(img.source, 0, 0);
        return workerRaster.encode(c, { type: "image/jpeg", quality: quality / 100 });
    });
}
