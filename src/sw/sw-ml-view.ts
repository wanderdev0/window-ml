// sw-ml-view.ts — `ml.view.compile` over the wire: the member a cell's client has when the step that started it handed it its views.

// The compile, its refusals and what it leaves are the exec's own (sw-view-exec.ts): this file reads the call, counts it,
// charges it and passes it on. A client has the member only by what its opener put on it (`WireClient.views`), never by
// anything in a message. docs/spec/PROVENANCE_TEMPLATES.md, "Where it is reachable"; docs/spec/ML_WIRE.md.

import { VIEW_SURVEY_CALLS } from "../readonly-exec/limits";
import { viewCallSteps, type SurveyViewHost } from "../readonly-exec/policy";
import { viewCallArgs } from "../view/view-call";
import { WireError, type WireClient, type WireMember } from "./ml-wire-serve";

/** The compiles of one cell, as its wire client carries them: the step's host for them, and how many calls it made. */
export interface WireViews { host: SurveyViewHost; calls: number }

/**
 * `ml.view.compile` for a client, or undefined for one whose opener gave it no views (a page's cell, the bench, a run a
 * page built). Every call is counted, a refused one included, and charged to the cell's one budget before it is made.
 * @param client the client
 * @param charge spends evaluation steps of the client's budget, and throws past it
 * @returns the member
 */
export function viewMemberFor(client: Pick<WireClient, "run" | "realm" | "views">, charge: (steps: number) => void): WireMember | undefined {
    const views = client.views;
    if (!client.run || !views) return undefined;
    return {
        unlisted: true,
        run: async (template: unknown, data?: unknown, opts?: unknown) => {
            if (++views.calls > VIEW_SURVEY_CALLS) throw client.realm === "full"
                ? new WireError("OverBudget", `this code made more than ${VIEW_SURVEY_CALLS} ml.view.compile calls, so the rest are refused`)
                : new WireError("Asks", `it makes more than ${VIEW_SURVEY_CALLS} ml.view.compile calls, which is too many to run without asking`);
            const call = viewCallArgs(template, data, opts);
            charge(viewCallSteps(call, views.host));
            // A refused call is told to the host too, as a survey's is: it is one of the step's compiles.
            const asked = views.host.compile(call);
            if (!("refused" in call)) return asked;
            await asked.catch(() => {});
            throw new WireError("BadRequest", views.host.refusals[call.refused]);
        },
    };
}
