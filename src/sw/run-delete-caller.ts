// run-delete-caller.ts — which running code asked to delete an attached file: what the worker itself knows of the exec or Python cell behind a request from the offscreen document, so a delete that needs the person can ask on that code's step.

// The offscreen document names the code by an id the worker minted: an exec's `ml.fs` key (sw-fs-call.ts) or a cell's wire
// handle (ml-wire-serve.ts). Everything else (the step, the task, whether its turn was stopped) is read here from the
// worker's own records. An id nobody holds, or one of another run, is code with no step: it can raise no ask.

import { wireClient } from "./ml-wire-serve";
import { clientTurnStopped } from "./sw-call-dispatch";

/** The code a run's delete comes from, as the worker knows it. */
export interface RunDeleteCaller {
    /** The running step that started the code: where an ask is shown. */
    seq: number;
    /** The detached task the code is now, read at each question: a detach can come while a call is served. */
    task: () => string | undefined;
    /** Whether the code's turn is stopped and the code never detached. */
    stopped: () => boolean;
    /** When the code is killed, so an ask ends before it. */
    deadline?: { at: number; limitMs: number };
    /** Runs a wait for the person off the code's own clock. */
    waiting?: <T>(f: () => Promise<T>) => Promise<T>;
}

const execs = new Map<string, { runId: string; caller: RunDeleteCaller }>();   // state: plumbing — the running execs that use ml.fs, by the key minted for each; taken out when the exec ends

/**
 * Hold what the worker knows of an exec for as long as it runs.
 * @param key the exec's `ml.fs` key
 * @param runId its run
 * @param caller the exec
 * @returns the function that lets go of it
 */
export function holdDeleteCaller(key: string, runId: string, caller: RunDeleteCaller): () => void {
    execs.set(key, { runId, caller });
    return () => { execs.delete(key); };
}

/**
 * The code an id names, when it is this run's and still running.
 * @param runId the run whose session the delete is in
 * @param id the id the offscreen document passed on
 */
export function deleteCallerOf(runId: string, id: unknown): RunDeleteCaller | undefined {
    if (typeof id !== "string" || !id) return undefined;
    const exec = execs.get(id);
    if (exec) return exec.runId === runId ? exec.caller : undefined;
    const client = wireClient(id);
    if (!client || client.run !== runId || !client.step) return undefined;
    // The deadline moves once, to the cell's start (`anchorDeadline`): read when it is asked for.
    return { seq: client.step.seq, task: () => client.task, stopped: () => clientTurnStopped(client), get deadline() { return client.deadline; } };
}
