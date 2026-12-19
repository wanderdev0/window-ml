// server-ask.ts — what a nested ask for a server call from code (sw-ml-dynamic.ts) says: its card and, once it ran, what it reported.

import type { ShCardLine } from "../shell/sh-call";

/**
 * A server call's ask (sw-ml-dynamic.ts) as the top-level call's card says it: the run's own tool's `render`, carried in
 * the facts as `card`, read word for word. Undefined for facts of another shape, which are drawn as they are.
 * @param facts the ask's facts
 */
export function serverCardLines(facts: Record<string, unknown> | undefined): ShCardLine[] | undefined {
    const c = facts?.card as { type?: unknown; verb?: unknown; input?: unknown; target?: unknown; note?: unknown } | undefined;
    if (!c || c.type !== "action" || typeof c.verb !== "string") return undefined;
    const said = [c.verb, c.input, c.target].filter((x): x is string => typeof x === "string" && x !== "").join(" ");
    return [{ label: "call", value: said }, ...(typeof c.note === "string" ? [{ label: "where", value: c.note, warn: true }] : [])];
}

/** What a server call from code reported once it ran, as its ask's `outcome` carries it: how long the call took, and the
 *  answer's length or the tool's error. Small, so it rides every later event of the step. */
export interface ServerOutcome { server: { ms: number; chars?: number; error?: string } }

/**
 * The lines under an allowed server call's ask once it ran (`StepAsk.outcome`): the card under the step and both exports
 * read these, so the log of a call from code says what happened as well as what was approved. Human-facing text.
 * @param outcome the ask's outcome
 * @returns the lines; none for an outcome of another shape
 */
export function serverOutcomeLines(outcome: unknown): ShCardLine[] {
    const s = (outcome as Partial<ServerOutcome> | undefined)?.server;
    if (!s || typeof s.ms !== "number") return [];
    const took = `${Math.max(0, Math.round(s.ms))} ms`;
    if (typeof s.error === "string") return [{ label: "Failed", value: `after ${took}: ${s.error}`, warn: true }];
    return [{ label: "Ran", value: `${took}, answered ${typeof s.chars === "number" ? s.chars : 0} characters` }];
}
