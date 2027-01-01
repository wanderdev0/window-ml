// sw-ask-values.ts — what the worker keeps of the values a paused cell reported for its asking call: masked, then cut, and nothing for a run privacy mode covers.

import { ASK_VALUE_SENT_MAX, type AskValue } from "../ask-values";
import { heldCut, scrubAll, scrubClip } from "../secret-registry";
import { runCovered } from "./run-covered";
import { configSecrets } from "./sw-scrub";
import { registryReady, registrySubsNow } from "./sw-secret-registry";

/** The most characters of one value an ask keeps, its ending mark aside. */
export const ASK_VALUE_SHOWN_MAX = 80;

/**
 * The values an ask may keep. Each is masked in full and cut after, by the cut live output uses (`heldCut`, then
 * `scrubClip`), so no part of a registered value is left at a cut: neither at the worker's nor at the sandbox's own. A
 * name a scrub would change goes with its value. Fails closed: secrets that cannot be read keep nothing.
 * @param runId the run asking
 * @param tabId the run's tab now
 * @param sent the cell's values, through `askValuesOf`
 * @returns the kept values, or undefined for none
 */
export async function keptAskValues(runId: string, tabId: number | null | undefined, sent: readonly AskValue[]): Promise<AskValue[] | undefined> {
    try {
        if (await runCovered(runId, tabId)) return undefined;
        const secrets = await configSecrets();
        await registryReady();
        const subs = registrySubsNow();
        return sent.filter(({ name }) => scrubAll(name, secrets, subs).text === name).map(({ name, text }) => {
            // The sandbox stops at its own limit (one short of it when a character of two units stood there): its end may
            // be the first part of a registered value.
            const raw = text.length >= ASK_VALUE_SENT_MAX - 1 ? text.slice(0, heldCut(text, secrets, subs)) : text;
            const clip = scrubClip(raw, ASK_VALUE_SHOWN_MAX, "head", secrets, subs);
            return { name, text: clip.to < text.length ? `${clip.text}…` : clip.text };
        });
    } catch { return undefined; }
}
