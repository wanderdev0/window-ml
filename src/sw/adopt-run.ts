// adopt-run.ts — registers a run's toolset on the document its tab holds now, outside a navigation's re-adopt.

import { pageRebuild } from "../agent/run-assembly";
import type { RebuildConfig } from "../contract";
import { delegateSend } from "./delegate-send";
import { NO_RECEIVER, restoreContentScripts } from "./sw-page-restore";
import { injectForRun } from "./sw-presence";
import { PlacementRefused } from "../privacy-placement";
import { refuseIfRunCovered } from "./run-covered";
import { placementText, PrivacyRefused } from "./sw-privacy";
import { tabNow } from "./top-frame";

/**
 * How privacy mode judges an adopt (PRIVACY_MODE.md, "A run's tab id and its pages"): `run`, by the run's tab and every
 * page recorded for it (`runCovered`); `destination`, by the tab it goes to and that tab's live URL alone, for a move the
 * person starts (MOVE_RUN, a resume onto another tab), which takes a run off a covered page by design. Chosen by the
 * worker's own caller, never by a message field.
 */
export type AdoptJudge = "run" | "destination";

/**
 * Push a run's builtin toolset into a tab and hear its page context: `ADOPT_RUN_NOW`, through `delegateSend` (which
 * waits out a navigation and rebuilds a discarded tab). A tab whose content script went with an extension reload gets
 * it put back and is asked once more, as the chat page's own page commands do (sw-page-restore.ts).
 * @param tabId the tab
 * @param runId the run
 * @param rebuild what the page needs to rebuild the toolset
 * @param judge how privacy mode judges it ({@link AdoptJudge}); by the run unless the caller is a move the person started
 * @returns the page's answer; `{ error }` when it could not host the run, with `unanswered` when nothing in the tab
 *   answered at all (as opposed to a page that answered that it cannot)
 * @throws PlacementRefused when privacy mode refuses it, with the person's sentence
 */
export async function adoptOnTab(tabId: number, runId: string, rebuild: RebuildConfig, judge: AdoptJudge = "run"): Promise<{ pageInfo?: string; error?: string; unanswered?: true }> {
    // The content script posts this to the page's window: only what the page still needs of it (`pageRebuild`).
    const msg = { type: "ADOPT_RUN_NOW", payload: { runId, rebuild: pageRebuild(rebuild) } };
    const why = (e: unknown): string => String((e as Error)?.message || e);
    const silent = { error: "the page did not answer; it may still be loading, or the extension cannot run there", unanswered: true as const };
    // A hidden page (SITE_PRESENCE.md step 2) has no page script: the content script asks for one, the worker puts the run's
    // tools in this document (a visible origin's document that loaded before its registration gets the page scripts), and
    // sends the adopt again saying so, which is what lets the content script speak to them.
    // Privacy mode, at each send after its waits and again on the answer (`delegateSend` judges the tab alone for an
    // adopt): a refusal throws `PrivacyRefused`, which the turn start answers with the placement sentence.
    const covered = async (): Promise<void> => {
        if (judge === "run") return refuseIfRunCovered("delegate", runId, tabId);
        return refuseIfRunCovered("delegate", null, tabId, [(await tabNow(tabId))?.url]);
    };
    const judged = async (m: unknown): Promise<{ pageInfo?: string; error?: string; needInject?: boolean } | undefined> => {
        const r = await delegateSend(tabId, m, undefined, covered, null) as { pageInfo?: string; error?: string; needInject?: boolean } | undefined;
        await covered();
        return r;
    };
    const send = async (): Promise<{ pageInfo?: string; error?: string; unanswered?: true } | undefined> => {
        const r = await judged(msg);
        if (!r?.needInject) return r;
        await injectForRun(tabId);
        return await judged({ ...msg, payload: { ...msg.payload, injected: true } }) as { pageInfo?: string; error?: string } | undefined;
    };
    // Refused by privacy mode: the person's sentence (`placementText`), thrown as `PlacementRefused` so the turn start and
    // a session command say it as the reason; the model's fixed text is never an adopt's error.
    const placed = async (): Promise<never> => { throw new PlacementRefused(await placementText(tabId)); };
    try {
        return (await send()) ?? silent;
    } catch (e) {
        if (e instanceof PrivacyRefused) return placed();
        if (!NO_RECEIVER.test(why(e))) return { error: why(e), unanswered: true };
    }
    try {
        if (!await restoreContentScripts(tabId)) return silent;
        return (await send()) ?? silent;
    } catch (e) {
        if (e instanceof PrivacyRefused) return placed();
        return silent;
    }
}
