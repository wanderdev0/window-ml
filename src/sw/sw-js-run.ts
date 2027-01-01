// sw-js-run.ts — the service worker's side of the JS sandbox: one approved script of a run with no page, sent to the
// offscreen document with an `ml` wire of its own (docs/spec/JS_SANDBOX.md, "Where it runs" and "Its `ml`"). Who calls it
// is the routing's business (P3): nothing here decides whether a script runs.

import { clampDetachedMs } from "../python/py-lease";
import type { JsHostAnswer, JsLeft } from "../js-sandbox/js-host";
export type { JsLeft };
import { JS_BOUND_TEXT, JS_CELL_MS, JS_KEPT_TEXT } from "../js-sandbox/limits";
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

/** What a cell left running after its script settled: its wire stays open until `ended`. */
export interface JsKeptCell {
    /** The cell's wire client, for the task it becomes (`markWireTask`). */
    handle: string;
    /** How it ended, once; its wire is closed by then. `lost` when the offscreen document went with it. */
    ended: Promise<JsLeft>;
    /** End it: its wire first, so no call of it is served from here on, then its runtime. Resolves once nothing of it runs. */
    cancel(): Promise<void>;
    /** What it printed since its script settled, one entry a console call, unscrubbed; null when the document no longer has it. */
    lines(): Promise<string[] | null>;
}

/** How a cell's script ended, as the offscreen document answered it, the `ml` calls it made by member (CELL_FACTS.md), and
 *  what it left running, if anything was kept. */
export type JsCellResult = JsHostAnswer & { wire: { member: string; calls: number }[]; left?: JsKeptCell };

/** When this service worker started: the offscreen document drops what an earlier one's cells left. */
const STARTED = Date.now();   // state: fixed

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
/** What the model reads when what the cell left was cancelled, the run keeping as many as it may. */
export const JS_LEFT_CANCELLED = JS_KEPT_TEXT;

/**
 * Run one approved script for `c.run` in the JS sandbox. The cell's `ml` client is opened here, from the one generator
 * every client comes from (`openWireClient`), with a whole step budget; its handle goes to the offscreen document only,
 * and it is closed whatever happens, so an answer pushed after the cell ended is sent nowhere (`deliverIfOpen`). A cell that
 * left `ml` calls open keeps it until those have ended ({@link JsKeptCell}).
 * The realm is the full gated one, as a Python cell outside the dialect: each call is judged when made. A call waiting
 * on the person ends by the cell's ask deadline, counted from now: the cell's own time bound (`JS_CELL_MS`, after which the
 * offscreen document kills it), or the person's detached cap if that is shorter. A JS cell is never leased or detached.
 * @param c the cell
 * @param deps injectable for the rows
 * @returns how its script ended, with its calls by member
 */
export async function runJsCell(c: JsCellCall, deps: JsRunDeps = realDeps): Promise<JsCellResult> {
    const capMs = clampDetachedMs(c.detachedMaxMs), limitMs = Math.min(capMs, JS_CELL_MS);
    const wire = deps.open({ from: { kind: "offscreen" }, lang: "js", run: c.run, realm: "full", ...(c.tabUrl ? { tabUrl: c.tabUrl } : {}), ...(c.step ? { step: c.step } : {}), deadline: { at: Date.now() + limitMs, limitMs } });
    const message = { type: "JS_RUN", run: c.run, script: c.script, wire: { client: wire.handle, keep: { capMs, from: STARTED } } };
    let kept = false;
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
        if (answer.kept === true) { kept = true; return { ...answer, wire: wire.calls(), left: keptCell(wire, deps) }; }
        return { ...answer, wire: wire.calls() };
    } catch (e) {
        if ((e as Error)?.message === TURN_STOPPED) return { ok: false, stop: "crashed", message: `${TURN_STOPPED}.`, logs: [], droppedLogChars: 0, broken: false, wire: wire.calls() };
        return { ...noHost(), wire: wire.calls() };
    } finally {
        if (!kept) wire.close();
    }
}

/** The handle on a kept cell. Its end is the document's answer to a question asked now, so nothing that reaches this worker
 *  unasked can end it. An open question alone keeps the worker up for some minutes only (docs/dev/async-calls.md). */
function keptCell(wire: ReturnType<typeof openWireClient>, deps: JsRunDeps): JsKeptCell {
    const ask = (type: "JS_LEFT" | "JS_CANCEL" | "JS_TAIL") => deps.send({ type, client: wire.handle });
    const lost: JsLeft = { ok: false, stop: "lost", message: "", logs: [], droppedLogChars: 0, broken: true };
    return {
        handle: wire.handle,
        ended: ask("JS_LEFT").then((x) => (x && typeof (x as JsLeft).ok === "boolean" ? x as JsLeft : lost), () => lost).finally(() => wire.close()),
        cancel: async () => { wire.close(); await ask("JS_CANCEL").catch(() => { /* no document: nothing runs */ }); },
        lines: async () => { const x = await ask("JS_TAIL").catch(() => null); return Array.isArray(x) ? x.map(String) : null; },
    };
}

/** A cell the offscreen document never answered: told as the sandbox failing, nothing of the script kept. */
function noHost(): JsHostAnswer {
    return { ok: false, stop: "crashed", message: JS_NO_HOST, logs: [], droppedLogChars: 0, broken: true };
}

/**
 * The run's turn ended: end its JS worker in the offscreen document (a cell in flight is answered as killed), or, with a
 * cell kept there, only the one in flight. The run's end
 * path calls it (P3); a document that is gone has nothing to end.
 * @param run the run
 * @param deps injectable for the rows
 */
export function endJsRun(run: string, deps: Pick<JsRunDeps, "send"> = realDeps): void {
    deps.send({ type: "JS_END_RUN", run }).catch(() => { /* no offscreen document: nothing to end */ });
}
