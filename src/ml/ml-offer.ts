// ml-offer.ts — `ml.offerTools`: the tools a page offers a run a person starts on it, from the page's main world.
//
// docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under "@page"". The content script checks the offer and holds it
// for this document (a refused offer clears what it held); the worker reads the held set once, when a person starts a
// run here with the function surface on, and checks it again. Nothing is sent to the worker from here.

import { makeBackgroundTaskPromise } from "../bridge";
import { offerStructureError } from "../sw/run-payload-check";

/** The refusal when the offer cannot be read or posted: it carries no byte of the offer and none of the page's error. */
const NOT_POSTED = "ml.offerTools refused: tools could not be posted.";

/**
 * What the member posts: each object element becomes a plain copy of its own enumerable properties whose value is not a
 * function (a handler from `ml.defineTool`), each read once. Anything else is posted as given, for the content script to judge.
 * @param tools the offer as the page gave it
 * @returns the value to post
 */
function postable(tools: unknown): unknown {
    if (!Array.isArray(tools)) return tools;
    return tools.map((t: unknown) => {
        // An array element is not a tool: posted as given, for the content script's own refusal.
        if (t === null || typeof t !== "object" || Array.isArray(t)) return t;
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(t)) {
            const v = (t as Record<string, unknown>)[k];
            // defineProperty: an own "__proto__" key stays a key, for the content script to refuse.
            if (typeof v !== "function") Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
        }
        return out;
    });
}

/** Clear what the content script holds for this page, as a refused offer does. */
const clearHeld = () => makeBackgroundTaskPromise("OFFER_TOOLS_REQUEST", "OFFER_TOOLS_RESPONSE", { tools: null }).catch(() => undefined);

/**
 * Offer tools to a run a person starts on this page (`ml.offerTools`). Each replaces the last offer; `[]` withdraws it.
 * Handlers (function-valued properties) are dropped before posting; the descriptors are what is checked and held.
 * @param tools each `{ name, capabilities, description?, parameters?, summary? }`; `requiresApproval` is accepted and ignored
 * @returns how many tools are held
 */
export async function offerTools(tools: unknown): Promise<{ offered: number }> {
    // The copy is one level deep, so it is built first; the value posted is what the content script checks and holds.
    let posted: unknown;
    let deep: string | null;
    // The guard is an overflow guard only, decided on the copy: a value nested past the bound overflows the page's clone.
    // Nothing else is decided here. A getter that throws, in the copy or under it, clears the held offer too.
    try { posted = postable(tools); deep = offerStructureError(posted); } catch { await clearHeld(); throw new Error(NOT_POSTED); }
    if (deep) {
        await clearHeld();
        throw new Error(`ml.offerTools refused: ${deep}.`);
    }
    try {
        return await makeBackgroundTaskPromise<{ offered: number }>("OFFER_TOOLS_REQUEST", "OFFER_TOOLS_RESPONSE", { tools: posted });
    } catch (e) {
        if (typeof e === "string") throw new Error(`ml.offerTools refused: ${e}.`);
        // Not the content script's answer: the post itself threw (a value that cannot be cloned, a function nested in a
        // field, a value deeper at the clone than at the guard).
        await clearHeld();
        throw new Error(NOT_POSTED);
    }
}
