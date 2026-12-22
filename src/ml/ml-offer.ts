// ml-offer.ts — `ml.offerTools`: the tools a page offers a run a person starts on it, from the page's main world.
//
// docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under "@page"". The content script checks the offer and holds it
// for this document (a refused offer clears what it held); the worker reads the held set once, when a person starts a
// run here with the function surface on, and checks it again. Nothing is sent to the worker from here.

import { makeBackgroundTaskPromise } from "../bridge";
import { offerStructureError } from "../sw/run-payload-check";
import { errText } from "../dom/dom";

/** The refusal when the offer cannot be read or posted: it carries no byte of the offer and none of the page's error. */
const NOT_POSTED = "ml.offerTools refused: tools could not be posted.";

/** An offered tool's handler, and the object it was read from, which it is called on. */
interface Offered { run: (args: Record<string, unknown>) => unknown; on: object }

/** The handlers of the last offer the content script accepted, by the tool's name: the only place a call to an offered tool is
 *  looked up. Emptied by a refused offer and by `[]`. */
let offeredRuns = new Map<string, Offered>();   // state: plumbing

/**
 * Run a tool of the page's last accepted offer, for a call the content script forwarded. Only the offer's own handlers are
 * looked at, never the run's toolset or a builtin.
 * @param name the tool's name
 * @param args the arguments, as the worker sent them: the handler's only argument
 * @returns the answer's text, or `Error: <message>` when it threw or has no handler
 */
export async function runOffered(name: string, args: Record<string, unknown>): Promise<string> {
    const held = offeredRuns.get(name);
    if (!held) return `Error: ${name} has no run function on this page.`;
    try {
        const raw = await held.run.call(held.on, args);
        const content = raw && typeof raw === "object" ? (raw as { content?: unknown }).content : undefined;
        return typeof content === "string" ? content : String(raw);
    } catch (e) { return `Error: ${errText(e)}`; }
}

/**
 * What the member posts: each object element becomes a plain copy of its own enumerable properties whose value is not a
 * function (a handler from `ml.defineTool`), each read once. Anything else is posted as given, for the content script to judge.
 * @param tools the offer as the page gave it
 * @param runs filled with each tool's `run`, by name
 * @returns the value to post
 */
function postable(tools: unknown, runs: Map<string, Offered>): unknown {
    if (!Array.isArray(tools)) return tools;
    return tools.map((t: unknown) => {
        // An array element is not a tool: posted as given, for the content script's own refusal.
        if (t === null || typeof t !== "object" || Array.isArray(t)) return t;
        const out: Record<string, unknown> = {};
        let run: unknown;
        for (const k of Object.keys(t)) {
            const v = (t as Record<string, unknown>)[k];
            // defineProperty: an own "__proto__" key stays a key, for the content script to refuse.
            if (k === "run") run = v;
            if (typeof v !== "function") Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });
        }
        if (typeof run === "function" && typeof out.name === "string") runs.set(out.name, { run: run as Offered["run"], on: t });
        return out;
    });
}

/** Clear what the content script holds for this page, and the handlers kept here, as a refused offer does. */
const clearHeld = () => { offeredRuns = new Map(); return makeBackgroundTaskPromise("OFFER_TOOLS_REQUEST", "OFFER_TOOLS_RESPONSE", { tools: null }).catch(() => undefined); };

/**
 * Offer tools to a run a person starts on this page (`ml.offerTools`). Each replaces the last offer; `[]` withdraws it.
 * Handlers (function-valued properties) are not posted; the descriptors are what is checked and held, and each tool's `run`
 * is kept here once the offer is accepted.
 * @param tools each `{ name, capabilities, description?, parameters?, summary? }`; `requiresApproval` is accepted and ignored
 * @returns how many tools are held
 */
export async function offerTools(tools: unknown): Promise<{ offered: number }> {
    // The copy is one level deep, so it is built first; the value posted is what the content script checks and holds.
    let posted: unknown;
    let deep: string | null;
    const runs = new Map<string, Offered>();
    // The guard is an overflow guard only, decided on the copy: a value nested past the bound overflows the page's clone.
    // Nothing else is decided here. A getter that throws, in the copy or under it, clears the held offer too.
    try { posted = postable(tools, runs); deep = offerStructureError(posted); } catch { await clearHeld(); throw new Error(NOT_POSTED); }
    if (deep) {
        await clearHeld();
        throw new Error(`ml.offerTools refused: ${deep}.`);
    }
    try {
        const held = await makeBackgroundTaskPromise<{ offered: number }>("OFFER_TOOLS_REQUEST", "OFFER_TOOLS_RESPONSE", { tools: posted });
        offeredRuns = runs;
        return held;
    } catch (e) {
        if (typeof e === "string") {
            offeredRuns = new Map();
            throw new Error(`ml.offerTools refused: ${e}.`);
        }
        // Not the content script's answer: the post itself threw (a value that cannot be cloned, a function nested in a
        // field, a value deeper at the clone than at the guard).
        await clearHeld();
        throw new Error(NOT_POSTED);
    }
}
