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

import { WireError, type WireClient, type WireMember } from "./ml-wire-serve";
import { isWorkerRun } from "./sw-runs";
import { raiseAsk } from "./sw-asks";
import { localRemoteTool } from "./sw-local-tools";
import { recordRunLog } from "./sw-run-log";
import type { RenderDescriptor, ToolRenderInput } from "../contract";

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
    /** Charge the answer's size to the code's one budget. */
    charge(chars: number): void;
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
 */
export function dynamicMemberFor(client: WireClient, charge: (chars: number) => void): WireMember | undefined {
    const run = client.run;
    if (!run || !isWorkerRun(run) || client.realm !== "full") return undefined;
    const ctx = (): DynamicCallCtx => ({ runId: run, ...(client.step ? { step: { seq: client.step.seq } } : {}), ...(client.deadline ? { deadline: client.deadline } : {}), charge });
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
    if (typeof bundle !== "string" || typeof fn !== "string") throw new WireError("BadRequest", "ml.dynamicTools takes a bundle id and a function name, as ml.dynamicTools.<bundle>.<fn>(args)");
    const args = argsOf(a[2]);
    const label = JSON.stringify(`${bundle.slice(0, 64)}.${fn.slice(0, 64)}`);
    // THE RUN'S OWN SET: only a tool this run's worker registered. Nothing else is asked about.
    const tool = localRemoteTool(ctx.runId, bundle, fn);
    if (!tool) throw new WireError("Denied", `ml.dynamicTools: ${label} is not one of this run's tools`);
    const card = tool.render?.({} as ToolRenderInput, args);
    if (!card) throw new WireError("Failed", `ml.dynamicTools: ${label} has no card to ask with`);
    if (!ctx.step) throw new WireError("Denied", `ml.dynamicTools: ${label} needs the person's approval, and this code has no step to ask on`);
    const facts: ServerAskFacts = { bundle, fn, args, card };
    const o = await raiseAsk(ctx.runId, ctx.step.seq, { kind: SERVER_ASK_KIND, facts: facts as unknown as Record<string, unknown>, ...(ctx.deadline ? { deadline: ctx.deadline } : {}), ...(ctx.site ? { site: ctx.site } : {}) });
    if (!o.allowed) throw new WireError("Denied", `ml.dynamicTools: ${label} was ${o.state === "denied" ? "declined" : `not approved (${o.note ?? o.state})`}`);
    const t0 = Date.now();
    const r = await tool.run({ ...args });
    const text = typeof r === "string" ? r : String(r?.content ?? "");
    recordRunLog(ctx.runId, { subsystem: "wire", kind: "server", reason: "a cell's ml.dynamicTools", ms: Date.now() - t0, detail: { bundle, fn, seq: ctx.step.seq } });
    if (typeof r === "string" && r.startsWith("Error: ")) throw new WireError("Failed", `ml.dynamicTools: ${label}: ${r.slice(7)}`);
    ctx.charge(text.length);
    return text;
}
