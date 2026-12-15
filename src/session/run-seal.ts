// run-seal.ts — whether an agent-step re-opens a run its agent-result sealed: one rule for the sidebar's reducer and the session index.

/** What an agent-result left behind: the last step it counted and when it was stamped. Absent `endedTs` (a session
 *  restored from a saved summary, or state from before the stamp was kept) leaves the step test alone, as before. */
export interface RunSeal { ended: boolean; endedStep: number; endedTs?: number }

/**
 * Whether an agent-step re-opens a run: always when the run is not sealed; once sealed, only a DONE step (not a
 * pending START) past the sealed step AND stamped after the result that sealed it. A follow-up turn's steps are
 * emitted after that result, so they pass. The run's own late steps do not, however they are numbered: a finished
 * answer with no tool step reports `steps: 0` while its final-answer step goes out as step 1, and that step can
 * land after the result. A straggler START from a cancelled tool stays out on `pending`, an old step on `step`.
 * Equal stamps do not re-open: the result is emitted after its own last step, on the same clock.
 */
export function stepReopens(seal: RunSeal, ev: { step?: number; pending?: boolean; ts: number }): boolean {
    if (!seal.ended) return true;
    if (ev.pending || (ev.step || 0) <= seal.endedStep) return false;
    return seal.endedTs == null || ev.ts > seal.endedTs;
}
