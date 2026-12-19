// ml-offer.ts — `ml.offerTools`: the tools a page offers a run a person starts on it, from the page's main world.
//
// docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under "@page"". The content script checks the offer and holds it
// for this document (a refused offer clears what it held); the worker reads the held set once, when a person starts a
// run here with the function surface on, and checks it again. Nothing is sent to the worker from here.

import { makeBackgroundTaskPromise } from "../bridge";
import { offerStructureError } from "../sw/run-payload-check";

/**
 * Offer tools to a run a person starts on this page (`ml.offerTools`). Each replaces the last offer; `[]` withdraws it.
 * @param tools each `{ name, capabilities, description?, parameters?, summary? }`; `requiresApproval` is accepted and ignored
 * @returns how many tools are held
 */
export async function offerTools(tools: unknown): Promise<{ offered: number }> {
    // Checked here first: posting a value nested past the bound overflows the stack. The held offer is still cleared.
    const deep = offerStructureError(tools);
    if (deep) {
        await makeBackgroundTaskPromise("OFFER_TOOLS_REQUEST", "OFFER_TOOLS_RESPONSE", { tools: null }).catch(() => undefined);
        throw new Error(`ml.offerTools refused: ${deep}.`);
    }
    try {
        return await makeBackgroundTaskPromise<{ offered: number }>("OFFER_TOOLS_REQUEST", "OFFER_TOOLS_RESPONSE", { tools });
    } catch (e) {
        if (typeof e === "string") throw new Error(`ml.offerTools refused: ${e}.`);
        throw e;
    }
}
