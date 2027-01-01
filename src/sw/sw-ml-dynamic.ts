// sw-ml-dynamic.ts — `ml.dynamicTools` over the wire: a server tool the run was given, called from code with the top-level call's card (docs/spec/FUNCTION_SURFACE.md).

// One member, `dynamicTools`, taking `(bundle, fn, args)` as data; the Python facade and the JavaScript proxy make the
// dotted form `ml.dynamicTools.<bundle>.<fn>(args)` on top of it. Only with `functionSurface` on (sw-ml-wire.ts leaves
// the member out otherwise, so a default build answers as before), and only for a full client of a run the worker built.
//
// The rule (the coordinator's rulings 1-12 on the plan, 2026-12-18):
// - The run's own set, enforced HERE before any card: the tool must be one this run's worker registered
//   (sw-local-tools.ts), by its `remote` identity. A bundle the server has but the run was not given, an unlisted id and
//   `load` are refused with no card. Nothing on the page decides it.
// - Every call asks, on the step that started the code, with the card the top-level call shows: the run's own tool's
//   `render`, so the two cannot drift. Allowed, the run's own tool's `run` performs exactly the arguments the card
//   showed. Nothing is stored: no grant, no tab grant, so nothing a page could present later comes out of it.
// - Detached code has no running step: the ask path refuses it (sw-asks.ts), and that refusal is the call's.
// - Arguments go as the code holds them (fakes included, ruling 133); the answer is the tool's text, which the wire fakes.

import { WireError, type CallTask, type WireClient, type WireMember } from "./ml-wire-serve";
import { isWorkerRun } from "./sw-runs";
import { raiseAsk, noteAskOutcome, unapprovedWords } from "./sw-asks";
import { clientTurnStopped, type StopCheck } from "./sw-call-dispatch";
import type { ServerOutcome } from "../tools/server-ask";
import { localRemoteTool } from "./sw-local-tools";
import { recordRunLog } from "./sw-run-log";
import { cutSnapshot } from "./sw-scrub";
import type { RenderDescriptor, ToolRenderInput, ToolResult } from "../contract";
import { PAGE_BUNDLE, PAGE_LISTING_ONLY } from "./page-tool-text";
import { pageToolCall, pageToolListing } from "./page-tool-route";
import type { AnswerCuts } from "./page-tool-text";

/** The wire member's name. */
export const DYNAMIC_MEMBER = "dynamicTools";

/** The ask's kind: the card a nested ask of a server call draws (ask-card.tsx). */
export const SERVER_ASK_KIND = "server";

/** What a server call from code runs as: all of it the worker's own facts about the caller. */
export interface DynamicCallCtx {
    /** The run the caller is bound to. */
    runId: string;
    /** The running step that started the code: where the ask is shown. Absent: no ask can be raised. */
    step?: { seq: number };
    /** When the code is killed, so an ask ends before it. */
    deadline?: { at: number; limitMs: number };
    /** Where in the cell's code the call was made, for the ask (`AskSite`): display only. */
    site?: import("../ask-site").SiteOfCall;
    /** The detached task the call is from, when its code is marked as one: its ask is that task's. */
    task?: CallTask;
    /** The task its code is now (sw-asks.ts `AskRequest.lateTask`). */
    lateTask?: () => string | undefined;
    /** Whether the turn that made the call has been stopped, read as a call is sent to the page. */
    stopped: StopCheck;
    /** Charge the answer's size to the code's one budget. */
    charge(chars: number): void;
    /** The cell's record of page tool answers cut before its code received them (page-tool-text.ts). Absent: none is kept. */
    cuts?: AnswerCuts;
}

/** The facts a server call's ask carries: the callable's identity, the arguments as received, and the top-level card. */
export interface ServerAskFacts {
    bundle: string;
    fn: string;
    args: Record<string, unknown>;
    /** The run's own tool's `render` for these arguments: the card the top-level call shows. */
    card: RenderDescriptor;
}

/**
 * The `dynamicTools` member this client has, or undefined when it has none: a full client of a run the worker built.
 * The switch is the caller's to check (sw-ml-wire.ts), so that with it off the member list is exactly as before.
 * @param client the wire client
 * @param charge its budget's meter
 * @param task the detached task the call is from, when the client is marked
 */
export function dynamicMemberFor(client: WireClient, charge: (chars: number) => void, task?: CallTask): WireMember | undefined {
    const run = client.run;
    if (!run || !isWorkerRun(run) || client.realm !== "full") return undefined;
    const ctx = (): DynamicCallCtx => ({ runId: run, ...(client.step ? { step: { seq: client.step.seq } } : {}), ...(client.deadline ? { deadline: client.deadline } : {}), ...(task ? { task } : {}), lateTask: () => client.task, ...(client.cuts ? { cuts: client.cuts } : {}), stopped: () => clientTurnStopped(client), charge });
    return {
        run: (...a: unknown[]) => dynamicToolCall(ctx(), a),
        at: (site, ...a) => dynamicToolCall({ ...ctx(), site: { ...site, call: `ml.${DYNAMIC_MEMBER}` } }, a),
    };
}

/**
 * The arguments a call passes: a plain object, or none.
 * @param v what the call passed
 */
function argsOf(v: unknown): Record<string, unknown> {
    if (v === undefined || v === null) return {};
    if (typeof v !== "object" || Array.isArray(v)) throw new WireError("BadRequest", "ml.dynamicTools: a function takes its arguments as one object of named values");
    return { ...(v as Record<string, unknown>) };
}

/** How much of a bundle id, and of a function name, a refusal sentence quotes: a call names any string, and the sentence is read by the model. */
const DYN_LABEL_CUT = 64;

/**
 * One `ml.dynamicTools.<bundle>.<fn>(args)` from code: checked against the run's own set, asked with the top-level
 * card, and performed by the run's own tool.
 * @param ctx the caller, as the worker knows it
 * @param a the call's arguments: `[bundle, fn, args]`
 * @returns the tool's answer text
 * @throws WireError with the call's code
 */
export async function dynamicToolCall(ctx: DynamicCallCtx, a: readonly unknown[]): Promise<string> {
    const [bundle, fn] = a;
    // The listing, `ml.dynamicTools("@page")` or `("@page", "<name>")`: only the page's tools have one. A server bundle and a
    // function with nothing after them is that function's call with no arguments.
    if (a.length === 1 || (a.length === 2 && bundle === PAGE_BUNDLE)) {
        if (bundle !== PAGE_BUNDLE) throw new WireError("BadRequest", PAGE_LISTING_ONLY);
        if (fn !== undefined && fn !== null && typeof fn !== "string") throw new WireError("BadRequest", "ml.dynamicTools: a listing takes a tool's name as a string");
        return pageToolListing(ctx, typeof fn === "string" ? fn : undefined);
    }
    if (typeof bundle !== "string" || typeof fn !== "string") throw new WireError("BadRequest", "ml.dynamicTools takes a bundle id and a function name, as ml.dynamicTools.<bundle>.<fn>(args)");
    const args = argsOf(a[2]);
    // What the run's page offered it: never looked for among the server's tools, nor a server tool among these.
    if (bundle === PAGE_BUNDLE) return pageToolCall(ctx, fn, args);
    const label = JSON.stringify(`${bundle.slice(0, DYN_LABEL_CUT)}.${fn.slice(0, DYN_LABEL_CUT)}`);
    // THE RUN'S OWN SET: only a tool this run's worker registered. Nothing else is asked about.
    const tool = localRemoteTool(ctx.runId, bundle, fn);
    if (!tool) throw new WireError("Denied", `ml.dynamicTools: ${label} is not one of this run's tools`);
    const card = tool.render?.({} as ToolRenderInput, args);
    if (!card) throw new WireError("Failed", `ml.dynamicTools: ${label} has no card to ask with`);
    if (!ctx.step) throw new WireError("Denied", `ml.dynamicTools: ${label} needs the person's approval, and this code has no step to ask on`);
    const facts: ServerAskFacts = { bundle, fn, args, card };
    const o = await raiseAsk(ctx.runId, ctx.step.seq, { kind: SERVER_ASK_KIND, facts: facts as unknown as Record<string, unknown>, ...(ctx.deadline ? { deadline: ctx.deadline } : {}), ...(ctx.site ? { site: ctx.site } : {}), ...(ctx.task ? { task: ctx.task } : {}), ...(ctx.lateTask ? { lateTask: ctx.lateTask } : {}) });
    if (!o.allowed) throw new WireError("Denied", `ml.dynamicTools: ${label} was ${unapprovedWords(o)}`);
    const t0 = Date.now();
    let r: string | ToolResult;   // a server tool is ours (buildServerTools): it answers one of these
    try { r = await tool.run({ ...args }) as string | ToolResult; } catch (e) { r = `Error: ${(e as Error)?.message || String(e)}`; }
    const text = typeof r === "string" ? r : String(r?.content ?? "");
    const ms = Date.now() - t0;
    const failed = typeof r === "string" && r.startsWith("Error: ") ? r.slice(7) : undefined;
    recordRunLog(ctx.runId, { subsystem: "wire", kind: "server", reason: "a cell's ml.dynamicTools", ms, detail: { bundle, fn, seq: ctx.step.seq, ...(failed !== undefined ? { failed: true } : {}) } });
    // THE SPAN (the `ml.sh` precedent: an asked call's report rides its ask): the step's card and both exports say what
    // happened as well as what was approved. Awaited, so a step that ends next still carries it.
    if (o.askId) {
        const cut = failed !== undefined ? await cutSnapshot() : null;   // a cut never divides a registered value
        const outcome: ServerOutcome = { server: { ms, ...(failed !== undefined ? { error: failed.slice(0, cut ? cut(failed, 500, "head") : 500) } : { chars: text.length }) } };
        await noteAskOutcome(ctx.runId, ctx.step.seq, o.askId, outcome as unknown as Record<string, unknown>);
    }
    if (failed !== undefined) throw new WireError("Failed", `ml.dynamicTools: ${label}: ${failed}`);
    ctx.charge(text.length);
    return text;
}
