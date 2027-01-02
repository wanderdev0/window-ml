// sw-js-run.ts — the service worker's side of the JS sandbox: one approved script of a run with no page, sent to the
// offscreen document with an `ml` wire of its own (docs/spec/JS_SANDBOX.md, "Where it runs" and "Its `ml`"). Who calls it
// is the routing's business (P3): nothing here decides whether a script runs.

import { clampDetachedMs } from "../python/py-lease";
import type { JsHostAnswer } from "../js-sandbox/js-host";
import { JS_BOUND_TEXT, JS_CELL_MS } from "../js-sandbox/limits";
import { openWireClient, type WireClient } from "./ml-wire-serve";
import { TURN_STOPPED } from "./sw-call-dispatch";
import { ensureOffscreen, forgetOffscreen } from "./sw-offscreen";

/** One cell to run: the run it belongs to, the approved script, the step that started it (where a nested ask is shown),
 *  the run's tab URL now, and the person's cap for a call waiting on them (`detachedTaskMaxMin`, in ms). */
export interface JsCellCall {
    run: string;
    script: string;
    step?: WireClient["step"];
    tabUrl?: () => string;
    detachedMaxMs?: number;
    /** Whether the call's turn is stopped, read right before the script is sent: a stopped call sends none. */
    stopped?: () => boolean;
}

/** How a cell ended, as the offscreen document answered it, and the `ml` calls it made by member (CELL_FACTS.md). */
export type JsCellResult = JsHostAnswer & { wire: { member: string; calls: number }[] };

/** What the sender needs, injectable for the rows: the offscreen document's messaging and the wire's client. */
export interface JsRunDeps {
    send: (m: unknown) => Promise<unknown>;
    ensure: () => Promise<void>;
    forget: () => void;
    open: typeof openWireClient;
}

const realDeps: JsRunDeps = { send: (m) => chrome.runtime.sendMessage(m), ensure: ensureOffscreen, forget: forgetOffscreen, open: openWireClient };

/** What the model reads when the offscreen document could not run the cell at all (it was gone twice, or answered
 *  nothing a cell answers). */
export const JS_NO_HOST = JS_BOUND_TEXT.crashed;

/**
 * Run one approved script for `c.run` in the JS sandbox. The cell's `ml` client is opened here, from the one generator
 * every client comes from (`openWireClient`), with a whole step budget; its handle goes to the offscreen document only,
 * and it is closed whatever happens, so an answer pushed after the cell ended is sent nowhere (`deliverIfOpen`).
 * The realm is the full gated one, as a Python cell outside the dialect: each call is judged when made. A call waiting
 * on the person ends by the cell's ask deadline, counted from now: the cell's own time bound (`JS_CELL_MS`, after which the
 * offscreen document kills it), or the person's detached cap if that is shorter. A JS cell is never leased or detached.
 * @param c the cell
 * @param deps injectable for the rows
 * @returns how it ended, with its calls by member
 */
export async function runJsCell(c: JsCellCall, deps: JsRunDeps = realDeps): Promise<JsCellResult> {
    const limitMs = Math.min(clampDetachedMs(c.detachedMaxMs), JS_CELL_MS);
    const wire = deps.open({ from: { kind: "offscreen" }, lang: "js", run: c.run, realm: "full", ...(c.tabUrl ? { tabUrl: c.tabUrl } : {}), ...(c.step ? { step: c.step } : {}), deadline: { at: Date.now() + limitMs, limitMs } });
    const message = { type: "JS_RUN", run: c.run, script: c.script, wire: { client: wire.handle } };
    const attempt = () => deps.ensure().then(() => {
        if (c.stopped?.()) throw new Error(TURN_STOPPED);   // no wait between this and the send
        return deps.send(message);
    });
    try {
        const res = await attempt().catch((err: unknown) => {
            // The offscreen document can be gone (the worker slept and it was torn down): create it again, once.
            if (!/Receiving end does not exist|Could not establish connection/.test(String((err as Error)?.message ?? err))) throw err;
            deps.forget();
            return attempt();
        });
        const answer = res as JsHostAnswer | undefined;
        if (!answer || typeof answer !== "object" || typeof answer.ok !== "boolean") return { ...noHost(), wire: wire.calls() };
        return { ...answer, wire: wire.calls() };
    } catch (e) {
        if ((e as Error)?.message === TURN_STOPPED) return { ok: false, stop: "crashed", message: `${TURN_STOPPED}.`, logs: [], droppedLogChars: 0, broken: false, wire: wire.calls() };
        return { ...noHost(), wire: wire.calls() };
    } finally {
        wire.close();
    }
}

/** A cell the offscreen document never answered: told as the sandbox failing, nothing of the script kept. */
function noHost(): JsHostAnswer {
    return { ok: false, stop: "crashed", message: JS_NO_HOST, logs: [], droppedLogChars: 0, broken: true };
}

/**
 * The run ended: end its JS worker in the offscreen document (a cell in flight is answered as killed). The run's end
 * path calls it (P3); a document that is gone has nothing to end.
 * @param run the run
 * @param deps injectable for the rows
 */
export function endJsRun(run: string, deps: Pick<JsRunDeps, "send"> = realDeps): void {
    deps.send({ type: "JS_END_RUN", run }).catch(() => { /* no offscreen document: nothing to end */ });
}
