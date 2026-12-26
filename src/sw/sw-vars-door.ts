// sw-vars-door.ts — `ml.vars` for an isolated exec: the calls of one exec, bound by the worker to the run it belongs to.
//
// The exec's channel has no catch-all mask as the ml wire does, so this door is the mask: the forms are read at EACH
// call, so a value registered while the exec runs is faked on its next read, and an error crosses scrubbed.

import type { VarsCallName } from "../ml/ml-vars";
import { STEP_BUDGET } from "../readonly-exec/limits";
import type { IsoAnswer } from "./iso-channel";
import { WireError, argsMeterOf, meterOf, toWire, wireSize } from "./ml-wire-serve";
import { sessionFakeForms } from "./sw-fake-key";
import { varsAnswer } from "./sw-ml-vars";
import { forPage } from "./sw-scrub";
import { varsStore } from "./sw-values";

/**
 * One approved exec's `ml.vars`: each change is applied at once, and all its calls draw on one budget, as a cell's do.
 * @param run the run, from the worker's own record of the exec
 * @returns the channel's server for it, or undefined where the worker has no store
 */
export function varsForExec(run: string): ((call: VarsCallName, args: unknown[]) => Promise<IsoAnswer>) | undefined {
    const store = varsStore();
    if (!store) return undefined;
    const spent = { budget: { left: STEP_BUDGET } }, limits = meterOf(spent), meter = argsMeterOf(spent);
    return async (call, args) => {
        try {
            meter.charge(wireSize(args, meter.room()));
            const copy = toWire(args, 0, new Set(), false) as unknown[];
            const forms = await sessionFakeForms(run).catch(() => null);
            return { ok: toWire(await varsAnswer({ store, run, forms, lang: "js", limits }, call, copy)) };
        } catch (e) {
            const error = (await forPage({ error: (e as Error)?.message || String(e) })).error;
            return e instanceof WireError ? { error, code: e.code } : { error };
        }
    };
}
