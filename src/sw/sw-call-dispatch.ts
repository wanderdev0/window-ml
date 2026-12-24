// sw-call-dispatch.ts — when each call of a run was dispatched and whether its turn is stopped, for the code that starts and detaches calls.
//
// The host stamps a call as it hands it to its tool (`noteDispatch`), refusing one whose turn is already stopped in the
// same synchronous step. A call is named by its step's OFFSET seq, so an `ml.sh` call made inside a cell or a script,
// which carries that step, reads its parent's stamp. Worker memory only: no page, model text, run event or stored record
// carries a stamp (docs/spec/ASYNC_CALLS.md, "A site that loses the agent level").

import { runControllers } from "./sw-runs";

/** What the call of a stopped turn answers: it did not start. */
export const TURN_STOPPED = "not run: its turn was stopped";

/** Whether the turn a send belongs to is stopped. Read in the same synchronous step as the send, with no await between. */
export type StopCheck = () => boolean;

/**
 * Refuse a send whose turn is stopped. Called right before the send, in its synchronous step.
 * @param stopped the turn's check; null for a send no turn's Stop ends
 * @throws {@link TURN_STOPPED}
 */
export function refuseIfStopped(stopped: StopCheck | null | undefined): void { if (stopped?.()) throw new Error(TURN_STOPPED); }

interface Dispatch { at: number; signal: AbortSignal }
/** Each run's dispatched calls, by their step's seq. */
const dispatches = new Map<string, Map<number, Dispatch>>();   // state: plumbing — gone with the worker, as is every attached call

let latest = 0;   // state: plumbing — the latest stamp given
/** The worker's clock for a stamp, never earlier than the one before: a clock set back makes a tie, never an earlier loss. */
export const dispatchClock = (): number => (latest = Math.max(latest, Date.now()));

/**
 * Stamp a call as the host hands it to its tool. The check and the stamp are one synchronous step.
 * @param runId the run
 * @param seq the call's step, offset; undefined for a call with none, which has no stamp
 * @param signal its turn's abort
 * @returns false when the turn is stopped: the call must not be handed on
 */
export function noteDispatch(runId: string, seq: number | undefined, signal: AbortSignal): boolean {
    if (signal.aborted) return false;
    if (seq === undefined) return true;
    let mine = dispatches.get(runId);
    if (!mine) dispatches.set(runId, (mine = new Map()));
    mine.set(seq, { at: dispatchClock(), signal });
    return true;
}

/**
 * Whether a call was dispatched after a moment. One with no stamp was not (fail closed), nor was one at that very moment.
 * @param runId the run
 * @param seq the call's step, offset
 * @param moment a {@link dispatchClock} reading
 */
export function dispatchedAfter(runId: string, seq: number | undefined, moment: number): boolean {
    const d = seq === undefined ? undefined : dispatches.get(runId)?.get(seq);
    return !!d && d.at > moment;
}

/**
 * The abort of the turn that dispatched a call, or the run's live turn's for a call with no stamp. A caller reads
 * it right before it starts.
 * @param runId the run
 * @param seq the call's step, offset
 */
export function turnSignal(runId: string, seq: number | undefined): AbortSignal | undefined {
    return (seq === undefined ? undefined : dispatches.get(runId)?.get(seq)?.signal) ?? runControllers.get(runId)?.signal;
}

/**
 * Whether the code a wire client is for belongs to a stopped turn. False for a detached task's code, which a Stop leaves
 * running; the mark is read at each question, since a detach can come between a call's arrival and its effect.
 * @param client the client: its run, the step that started its code, the abort of its turn when its opener gave it, and its task once detached
 */
export function clientTurnStopped(client: { run: string | null; step?: { seq: number }; turn?: AbortSignal; task?: string }): boolean {
    return client.task === undefined && !!client.run && (client.turn ?? turnSignal(client.run, client.step?.seq))?.aborted === true;
}

/** Forget a run's stamps: the run ended. */
export function dropDispatches(runId: string): void { dispatches.delete(runId); }

/** Forget every run's stamps: what a worker eviction does. */
export function dropAllDispatches(): void { dispatches.clear(); }
