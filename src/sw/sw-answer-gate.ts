// sw-answer-gate.ts — asks a page-started message's gates again when its answer leaves the worker, and at each stream frame.
//
// The router judges a page's message when it ARRIVES (sw-site-access.ts). An answer can leave minutes later, when the site
// or the tab is no longer what it was. So the gates the type passed on arrival are asked again, from the same `sender`,
// before the answer goes and before each frame of a stream. A page that fails them now gets the gate's own refusal and
// nothing of the answer (docs/dev/site-access.md, "Asked again at the answer"). Reads the worker's own state only, never the page's word.

import { forPage } from "./sw-scrub";
import { agentRefusal, pageRefusal } from "./sw-site-access";
import { runControlPayloadError } from "./run-payload-check";
import { newRunIdRefusal, pageMayClaim } from "./sw-sessions";
import { topFrame } from "./top-frame";
import { WORKER_RUN_REFUSED } from "./page-session-map";

/** The types that act on a run, held to the agent level and the document that asked, too: a turn of it, and a steer. */
const RUN_TYPES: ReadonlySet<string> = new Set(["START_RUN", "RESUME_RUN", "INJECT_MESSAGE"]);

/** What a page whose run was handed to the worker is answered: a fixed text, so it leaves as it is. */
export const HANDED_ANSWER = "This run was handed to the extension: this site may no longer use window.ml, so its result is not sent here.";

/**
 * The refusal a page's message would get if it arrived now, or null. For a turn of a run, or a steer
 * of one, it also asks whether the tab still holds the document that asked, and for a turn whether the run is still the page's.
 * @param message the page's message
 * @param sender the browser's facts about who sent it
 * @returns the refusal, or null when the answer may go
 */
export async function answerRefusal(message: { type?: unknown; payload?: { runId?: unknown } }, sender: chrome.runtime.MessageSender): Promise<string | null> {
    const refused = await pageRefusal(message.type, sender);
    if (refused || !RUN_TYPES.has(String(message.type))) return refused;
    const level = await agentRefusal(message.type, sender);
    if (level) return level;
    const origin = sender.origin, runId = message.payload?.runId;
    const shape = newRunIdRefusal(message.type, runId, sender);
    // A malformed payload keeps its own answer, which says what is wrong with the text sent and nothing about who holds the id.
    if (shape) return runControlPayloadError(String(message.type), message.payload) ?? shape;
    // Not for a steer: one naming another site's run is answered as one naming no run, and a refusal here would tell them apart.
    if (message.type !== "INJECT_MESSAGE" && origin && typeof runId === "string" && !(await pageMayClaim(runId, origin))) return WORKER_RUN_REFUSED;
    if (sender.tab?.id != null && typeof sender.documentId === "string") {
        const held = (await topFrame(sender.tab.id))?.documentId;
        // None reported is a tab that is gone: nobody is there to be answered.
        if (held && held !== sender.documentId) return WORKER_RUN_REFUSED;
    }
    return null;
}

/** What leaves the worker for the page that sent one message. */
export interface AnswerGate {
    /**
     * Send one stream frame, if the page may still have it. Frames go in the order they were given.
     * @param send posts the frame
     * @param refused called instead when the page may not have it
     */
    frame(send: () => void, refused?: (refusal: string) => void): void;
    /**
     * Send the answer, after every frame given before it: scrubbed for a page (`forPage`), or the refusal in its place.
     * @param answer the handler's answer
     * @param send answers the page
     * @param onWithheld called with the refusal just before it goes, when the answer is withheld
     */
    answer(answer: unknown, send: (r: unknown) => void, onWithheld?: (refusal: string) => unknown): void;
}

/**
 * The gate on everything that leaves for the sender of one page-started message.
 * @param ask the refusal the sender would get now, or null (`answerRefusal` bound to the message)
 * @returns the gate
 */
export function answerGate(ask: () => Promise<string | null>): AnswerGate {
    let queue: Promise<unknown> = Promise.resolve();
    // One at a time, in the order given. A gate that cannot be asked sends nothing of the answer.
    const asked = (): Promise<string | null> => ask().catch(() => "Refused.");
    const next = (f: () => Promise<unknown>): void => { queue = queue.then(f).catch(() => { /* the page is gone */ }); };
    return {
        frame: (send, refused) => next(async () => { const r = await asked(); if (r) refused?.(r); else send(); }),
        answer: (answer, send, onWithheld) => next(async () => {
            // Scrubbed first, so nothing is waited for between the question and the send.
            const scrubbed = await forPage(answer);
            const r = (answer as { error?: unknown } | null)?.error === HANDED_ANSWER ? null : await asked();
            if (!r) { send(scrubbed); return; }
            try { await onWithheld?.(r); } finally { send({ error: r }); }
        }),
    };
}
