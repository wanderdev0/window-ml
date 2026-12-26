// adopt-run.ts — registers a run's toolset on the document its tab holds now, outside a navigation's re-adopt.

import { pageRebuild } from "../agent/run-assembly";
import type { RebuildConfig } from "../contract";
import { delegateSend } from "./delegate-send";
import { refuseIfStopped, type StopCheck } from "./sw-call-dispatch";
import { NO_RECEIVER, restoreContentScripts } from "./sw-page-restore";
import { injectForRun } from "./sw-presence";
import { PlacementRefused } from "../privacy-placement";
import { refuseIfRunCovered } from "./run-covered";
import { placementText, PrivacyRefused } from "./sw-privacy";
import { tabNow, topFrame } from "./top-frame";
import { originOf } from "./bring-order";

/**
 * How privacy mode judges an adopt (PRIVACY_MODE.md, "A run's tab id and its pages"): `run`, by the run's tab and every
 * page recorded for it (`runCovered`); `destination`, by the tab it goes to and that tab's live URL alone, for a move the
 * person starts (MOVE_RUN, a resume onto another tab), which takes a run off a covered page by design. Chosen by the
 * worker's own caller, never by a message field.
 */
export type AdoptJudge = "run" | "destination";

/** What an adopt answers: the page's context, or why the page does not hold the run. */
export interface AdoptAnswer {
    pageInfo?: string;
    error?: string;
    /** nothing in the tab answered at all, as opposed to a page that answered that it cannot */
    unanswered?: true;
    /** the tab shows another site than the one asked for: nothing was sent to it */
    elsewhere?: true;
    /** the document that took the tools, for a run placed on the tab */
    documentId?: string;
}

/** The tab a run is being placed on no longer shows the document read for it. */
class DocumentGone extends Error {
    constructor(readonly elsewhere: boolean) { super("the page changed before the session arrived"); }
}

/**
 * Push a run's builtin toolset into a tab and hear its page context: `ADOPT_RUN_NOW`, through `delegateSend` (which
 * waits out a navigation and rebuilds a discarded tab). A tab whose content script went with an extension reload gets
 * it put back and is asked once more, as the chat page's own page commands do (sw-page-restore.ts).
 * @param tabId the tab
 * @param runId the run
 * @param rebuild what the page needs to rebuild the toolset
 * @param judge how privacy mode judges it ({@link AdoptJudge}); by the run unless the caller is a move the person started
 * @param site for a move, the origin the person asked for the run on ({@link onAskedSite}); absent, the site the tab is on
 * @param stopped for a move made inside a running turn, whether that turn was stopped: nothing is sent or injected from then on
 * @param picked for a move onto a tab the person picked, the document it showed then: any other one is sent nothing
 * @returns the page's answer; `{ error }` when it could not host the run, with `unanswered` when nothing in the tab
 *   answered at all (as opposed to a page that answered that it cannot)
 * @throws PlacementRefused when privacy mode refuses it, with the person's sentence
 */
export async function adoptOnTab(tabId: number, runId: string, rebuild: RebuildConfig, judge: AdoptJudge = "run", site?: string, stopped: StopCheck | null = null, picked?: string): Promise<AdoptAnswer> {
    const placing = judge === "destination";
    // The content script posts this to the page's window: only what the page still needs of it (`pageRebuild`). A run the
    // person moves or resumes here is the worker's from then on, whoever built it, so its page is sent the worker's form.
    const msg = { type: "ADOPT_RUN_NOW", payload: { runId, rebuild: pageRebuild(placing ? { ...rebuild, builtBy: "worker" } : rebuild) } };
    const why = (e: unknown): string => String((e as Error)?.message || e);
    const silent = { error: "the page did not answer; it may still be loading, or the extension cannot run there", unanswered: true as const };
    // The document a run is placed on: the one read here, on the site asked for. Every send and every script below goes to
    // it and to no other the tab shows by then.
    let doc: string | undefined;
    const readDocument = async (): Promise<string | undefined> => {
        const frame = await topFrame(tabId);
        const tab = await tabNow(tabId), url = frame?.url || tab?.url;
        site ??= originOf(url ?? "") || undefined;
        if (!onAskedSite(site, url)) throw new DocumentGone(true);
        // Only a discarded tab may have no document to name: `delegateSend` rebuilds it, and it is read again then.
        if (!frame?.documentId && !tab?.discarded) throw new DocumentGone(false);
        return frame?.documentId;
    };
    // A hidden page (SITE_PRESENCE.md step 2) has no page script: the content script asks for one, the worker puts the run's
    // tools in this document (a visible origin's document that loaded before its registration gets the page scripts), and
    // sends the adopt again saying so, which is what lets the content script speak to them.
    // Privacy mode, at each send after its waits and again on the answer (`delegateSend` judges the tab alone for an
    // adopt): a refusal throws `PrivacyRefused`, which the turn start answers with the placement sentence.
    const covered = async (): Promise<void> => {
        if (!placing) return refuseIfRunCovered("delegate", runId, tabId);
        return refuseIfRunCovered("delegate", null, tabId, [(await tabNow(tabId))?.url]);
    };
    const judged = async (m: unknown): Promise<{ pageInfo?: string; error?: string; needInject?: boolean } | undefined> => {
        let sends = 0;
        const before = async (): Promise<void> => {
            await covered();
            if (!placing) return;
            const now = await readDocument();
            // A second send of one message is `delegateSend`'s own, after it rebuilt a discarded tab: that document is read
            // for the first time here. Before a first send, another document means the tab navigated during the wait.
            if (sends++ === 0 && doc !== undefined && now !== doc) throw new DocumentGone(false);
            doc = now;
        };
        const r = await delegateSend(tabId, m, placing ? () => doc : undefined, before, stopped) as { pageInfo?: string; error?: string; needInject?: boolean } | undefined;
        await covered();
        return r;
    };
    const send = async (): Promise<AdoptAnswer | undefined> => {
        const r = await judged(msg);
        if (!r?.needInject) return r;
        // With no document to name, nothing is put in the tab.
        if (placing && doc === undefined) return silent;
        refuseIfStopped(stopped);
        await injectForRun(tabId, doc);
        return await judged({ ...msg, payload: { ...msg.payload, injected: true } }) as AdoptAnswer | undefined;
    };
    const sent = async (): Promise<AdoptAnswer> => {
        const r = await send();
        return r ? { ...r, ...(doc === undefined ? {} : { documentId: doc }) } : silent;
    };
    // Refused by privacy mode: the person's sentence (`placementText`), thrown as `PlacementRefused` so the turn start and
    // a session command say it as the reason; the model's fixed text is never an adopt's error.
    const placed = async (): Promise<never> => { throw new PlacementRefused(await placementText(tabId)); };
    const gone = (e: DocumentGone): AdoptAnswer => ({ error: why(e), ...(e.elsewhere ? { elsewhere: true as const } : {}) });
    let unheard: unknown;
    try {
        if (placing) {
            doc = await readDocument();
            if (picked !== undefined && doc !== picked) throw new DocumentGone(false);
        }
        return await sent();
    } catch (e) {
        if (e instanceof PrivacyRefused) return placed();
        if (e instanceof DocumentGone) return gone(e);
        unheard = e;
    }
    try {
        if (placing) {
            // The content script went with an extension reload, or the document did, which is what the person is told then.
            const now = await readDocument();
            if (now === undefined) return silent;
            if (now !== doc) return gone(new DocumentGone(false));
        }
        if (!NO_RECEIVER.test(why(unheard))) return { error: why(unheard), unanswered: true };
        refuseIfStopped(stopped);
        if (!await restoreContentScripts(tabId, doc)) return silent;
        return await sent();
    } catch (e) {
        if (e instanceof PrivacyRefused) return placed();
        if (e instanceof DocumentGone) return gone(e);
        return silent;
    }
}

/**
 * Whether the tab a run was placed on still shows the document that took its tools, on the site asked for: the read a
 * placement ends on, made as the last wait before anything is written of it.
 * @param tabId the tab
 * @param documentId the document that answered the adopt (`AdoptAnswer.documentId`); undefined when the browser named none
 * @param site the origin asked for ({@link onAskedSite})
 * @returns `here`, `reloaded` (another document of that site), or `elsewhere`
 */
export async function placedDocument(tabId: number, documentId: string | undefined, site: string | undefined): Promise<"here" | "reloaded" | "elsewhere"> {
    const [frame, tab] = await Promise.all([topFrame(tabId), tabNow(tabId)]);
    if (!onAskedSite(site, tab?.url) || (frame?.url !== undefined && !onAskedSite(site, frame.url))) return "elsewhere";
    return documentId === undefined || frame?.documentId === documentId ? "here" : "reloaded";
}

/**
 * Whether a tab is still on the site the person asked for a session on. The one compare behind every move the person
 * starts: a move that fails it writes nothing of the run (no grant, no stored page, no tab), whichever path it took.
 * @param site the origin the worker read when the person asked; undefined for a tab no one named by its page (one this
 *   browser just opened for the resume, a navigate's own)
 * @param url the tab's URL now, as the browser reports it
 * @returns false when the tab shows another site
 */
export const onAskedSite = (site: string | undefined, url: string | undefined): boolean => site === undefined || originOf(url ?? "") === site;
