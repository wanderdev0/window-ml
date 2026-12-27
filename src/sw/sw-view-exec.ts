// sw-view-exec.ts — `ml.view.compile` for one exec step of the worker's run host: the same compile, answers, records and note whichever route the exec takes.

// An approved exec asks from its isolated world, over the channel (iso-channel.ts); a read-only survey asks in the worker
// itself (readonly-exec/policy.ts `mlFacade`). Both go through ONE server here, so a call the one refuses the other refuses
// in the same words. What a compile leaves (the step's `views`) is held here and handed over only by `end`, so a survey that
// falls out of the dialect leaves nothing, and the approved run after it mints the same ids. docs/dev/readonly-exec.md,
// "ml.view.compile in the worker's survey".

import type { ViewCompileResult, ViewRecord } from "../contract/contract-view";
import type { SurveyViewHost } from "../readonly-exec/policy";
import { ISO_REFUSED, isoServer, type IsoAnswer } from "./iso-channel";
import { boundSize, noteViewAsks, unreadErrorsNote, viewCallFor, viewRecordOf, type HeldValues } from "./sw-view-compile";

/** One exec step's compiles. */
export interface ExecViews {
    /** Compile one call, as the channel hands it over (`IsoDeps.view`). */
    serve(template: string, handle: string, name?: string | false): Promise<IsoAnswer>;
    /** The step's channel server, wrapped to keep each `ml.view` request's answer for the note. */
    noted(server: (req: unknown) => Promise<IsoAnswer>): (req: unknown) => Promise<IsoAnswer>;
    /** `ml.view` for a survey of this step; `gate` answers why nothing may be compiled now, or null. */
    survey(gate: () => Promise<string | null>): SurveyViewHost;
    /**
     * What the step carries once its script has ended, every compile the script did not wait for finished first.
     * @param result the exec's result, as the model gets it
     * @returns the views it made, and the line for the failures the result does not show ("" for none)
     */
    end(result: string): Promise<{ views: ViewRecord[]; unread: string }>;
}

/**
 * The compiles of one exec step.
 * @param at the run, and the step's stored sequence number
 * @param held the run's held values
 * @param scrub the scrub at the crossing into model context, which a record's text is checked against
 * @param errorText an error's text as it may reach the script (scrubbed)
 * @returns the step's `ml.view`
 */
export function execViews(at: { runHash: string; seq: number }, held: HeldValues, scrub: (text: string) => Promise<{ changed: boolean }>, errorText: (e: unknown) => Promise<string>): ExecViews {
    const records: Promise<ViewRecord | null>[] = [];
    // Every request's answer, a refused one's included, whether or not the script waited for it.
    const asks: Promise<IsoAnswer>[] = [];
    const call = viewCallFor(at, held, (r, t, h, k, name) => { records.push(viewRecordOf(r, t, h, k, scrub, name)); });
    const serve: ExecViews["serve"] = async (template, handle, name) => {
        try { return { ok: await call(template, handle, name) }; } catch (e) { return { error: await errorText(e) }; }
    };
    const noted: ExecViews["noted"] = (server) => noteViewAsks(asks, server);
    return {
        serve, noted,
        survey(gate) {
            const server = noted(isoServer(at.runHash, [], {
                deref: () => undefined, holders: async () => [], columns: async () => { throw new Error(ISO_REFUSED.malformed); },
                view: async (...a) => { const why = await gate(); return why ? { error: why } : serve(...a); },
            }));
            return {
                async compile(c) {
                    const r = await server({ op: "view", ...("refused" in c ? { call: "refused", args: [c.refused] } : { call: "compile", args: c.args }) });
                    if ("error" in r) throw new Error(r.error);
                    return r.ok;
                },
                size: (handle) => boundSize(handle, held),
                refusals: ISO_REFUSED,
                notAwaited: ISO_REFUSED.viewAwait,
            };
        },
        async end(result) {
            const answers = (await Promise.all(asks)).map((a) => "error" in a ? { error: a.error } : a.ok as ViewCompileResult);
            const views = (await Promise.all(records)).filter((v): v is ViewRecord => !!v);
            return { views, unread: unreadErrorsNote(answers, result) };
        },
    };
}
