// sw-vars-door.ts — `ml.vars` for an `exec`, isolated or read-only: the calls of one script, bound by the worker to the run it belongs to.
//
// A read-only script runs in the worker itself, and may be run again from the top after the person approves it. So its
// changes wait in a buffer (`surveyVars`), kept once it has ended for good and dropped when it goes on or is stopped.
//
// The isolated exec's channel has no catch-all mask as the ml wire does, so this door is the mask: the forms are read at EACH
// call, so a value registered while the exec runs is faked on its next read, and an error crosses scrubbed.

import type { VarsCallName } from "../ml/ml-vars";
import { STEP_BUDGET } from "../readonly-exec/limits";
import type { VarsIsoAnswer } from "./iso-channel";
import { WireError, argsMeterOf, meterOf, toWire, wireSize } from "./ml-wire-serve";
import type { PipeLimits } from "../pointers/text-pipe";
import type { VarsStore } from "../pointers/vars-store";
import { sessionFakeForms } from "./sw-fake-key";
import { VarsBuffer, changesSaid, commitVars, dropVars, varsAnswer, varsTable } from "./sw-ml-vars";
import { forCodeError, forModel } from "./sw-scrub";
import { readStoredColumns, varsStore } from "./sw-values";
import { asTable, type StoredColumnReader, type TableLike } from "../table/table-data";

/**
 * One approved exec's `ml.vars`: each change is applied at once, and all its calls draw on one budget, as a cell's do.
 * @param run the run, from the worker's own record of the exec
 * @returns the channel's server for it, or undefined where the worker has no store
 */
export function varsForExec(run: string): ((call: VarsCallName, args: unknown[]) => Promise<VarsIsoAnswer>) | undefined {
    const store = varsStore();
    if (!store) return undefined;
    const spent = { budget: { left: STEP_BUDGET } }, limits = meterOf(spent), meter = argsMeterOf(spent);
    return async (call, args) => {
        try {
            meter.charge(wireSize(args, meter.room()));
            const copy = toWire(args, 0, new Set(), false) as unknown[];
            const forms = await sessionFakeForms(run).catch(() => null);
            let stored: { key: string; like: TableLike } | undefined;
            const got = await varsAnswer({ store, run, forms, limits, table: async (n) => { stored = { key: n.key, like: await varsTable(n, forms!) }; } }, call, copy);
            // The channel's server (iso-channel.ts) lets this exec read the row's columns from here on.
            if (stored) return { ok: { $table: stored }, table: { key: stored.key, like: stored.like } };
            return { ok: toWire(got) };
        } catch (e) {
            const error = (await forCodeError({ error: (e as Error)?.message || String(e) }, (e as { code?: unknown })?.code)).error;
            return e instanceof WireError ? { error, code: e.code } : { error };
        }
    };
}

/** This moment's forms of a run, or null when they cannot be read. */
const formsNow = (run: string): Promise<Awaited<ReturnType<typeof sessionFakeForms>> | null> => sessionFakeForms(run).catch(() => null);

/**
 * Keep a read-only script's or cell's changes: it ended for good. All of them or none.
 * @param c the store and the run
 * @param buffer its buffer, empty afterwards
 * @param said say what was kept too, for a result that is not the code's own
 * @param stopped whether the turn was stopped, asked right before the write: then nothing is kept
 * @returns a sentence for the model, or "" when there is nothing to say
 */
export async function keepVars(c: { store: VarsStore; run: string }, buffer: VarsBuffer, said = false, stopped?: () => boolean): Promise<string> {
    if (!buffer.changes.size) return "";
    const what = changesSaid(buffer, await formsNow(c.run));
    if (stopped?.()) { await dropVars(c, buffer); return ""; }
    try { await commitVars(c, buffer); }
    catch (e) { return `These changes to ml.vars were not kept: ${what}. ${(await forModel(e instanceof Error ? e.message : String(e))).text}`; }
    return said ? `These changes to ml.vars were kept: ${what}.` : "";
}

/** A read-only script's `ml.vars`, and the end of its buffer. */
export interface SurveyVars {
    /** Handed to the dialect as `ml.vars` (policy.ts `mlFacade`): one call, its arguments a plain copy in wire form. */
    host: (call: VarsCallName, args: unknown[], limits: PipeLimits) => Promise<unknown>;
    /**
     * The script ended for good: keep its changes, all of them or none.
     * @param said say what was kept too, for a result that is not the script's own
     * @param stopped whether the turn was stopped, asked again right before the changes are written: then nothing is kept
     * @returns a sentence for the model, or "" when there is nothing to say
     */
    keep(said?: boolean, stopped?: () => boolean): Promise<string>;
    /** The script goes to the person or to the page, or its turn was stopped: forget its changes. */
    drop(): Promise<void>;
}

/**
 * Bind `ml.vars` to one read-only script. Its calls are made one after another, in the order the script made them, so what
 * two calls it did not await leave does not depend on which finished first.
 * @param run the run, from the worker's own record of the step
 * @returns the host function and what ends the buffer, or undefined where the worker has no store
 */
export function surveyVars(run: string): SurveyVars | undefined {
    const store = varsStore();
    if (!store) return undefined;
    const buffer = new VarsBuffer();
    let last: Promise<unknown> = Promise.resolve(), over = false;
    return {
        host: (call, args, limits) => {
            const answer = last.then(async () => {
                if (over) throw new WireError("Refused", "ml.vars: the script that made this call has ended. Nothing was read or changed.");
                try {
                    const forms = await formsNow(run);
                    const table = async (n: { key: string; name: string }) => asTable(await varsTable(n, forms!), {
                        frozen: true, readColumns: async (names, plan) => await readStoredColumns(n.key, names, {}, await formsNow(run), plan) as Awaited<ReturnType<StoredColumnReader>>,
                    });
                    return await varsAnswer({ store, run, forms, limits, buffer, table }, call, args);
                }
                catch (e) {
                    // The dialect's own stops and refusals pass as they are: the script must not catch them.
                    if (!(e instanceof WireError)) throw e;
                    throw Object.assign(new Error((await forModel(e.message)).text), { code: e.code });
                }
            });
            last = answer.catch(() => {});
            return answer;
        },
        async keep(said = false, stopped) {
            await last;
            over = true;
            return keepVars({ store, run }, buffer, said, stopped);
        },
        async drop() {
            over = true;
            await dropVars({ store, run }, buffer);
        },
    };
}
