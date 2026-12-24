// reply-asks.ts — which debugger action a page's tool reply may ask the worker for, by the call it answers.

import type { PageToolEnvelope } from "../contract";

/** The fields of a page's tool reply the worker acts on through the debugger. */
export const REPLY_ASKS = ["cdpClick", "cdpShadowClick", "cdpShadowResolve", "cdpType", "cdpExec"] as const;
/** One of {@link REPLY_ASKS}. */
export type ReplyAsk = typeof REPLY_ASKS[number];

const finite = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v);
/** Whether the call's own selector is a `>>>` path: two hops or more, blank ones not counted. */
const isPath = (sel: unknown): boolean => typeof sel === "string" && sel.split(">>>").filter((h) => h.trim()).length >= 2;
/** Whether the call names the page's current focus: no selector, an empty one or `@focus`, as the type tool reads it. */
const isFocus = (sel: unknown): boolean => sel === undefined || sel === null || (typeof sel === "string" && ["", "@focus"].includes(sel.trim()));
const hasPoint = (v: object): boolean => finite((v as { x?: unknown }).x) && finite((v as { y?: unknown }).y);

/** Per field: whether a call of this tool, with the model's own arguments, may be answered with it. The value is an object. */
const MAY_CARRY: Record<ReplyAsk, (tool: string, args: Record<string, unknown>, value: object) => boolean> = {
    cdpClick: (tool, _args, value) => tool === "click" && hasPoint(value),
    cdpShadowClick: (tool, args) => tool === "click" && isPath(args.selector),
    cdpShadowResolve: (tool, args) => tool === "describeElement" && isPath(args.selector),
    cdpExec: (tool, args) => tool === "exec" && typeof args.js === "string" && args.js !== "",
    cdpType: (tool, args, value) => {
        if (tool !== "type" || typeof args.text !== "string") return false;
        const t = value as { x?: unknown; y?: unknown; selector?: unknown };
        if (t.selector !== undefined) return isPath(args.selector);
        if (t.x === undefined && t.y === undefined) return isFocus(args.selector);
        return hasPoint(t) && !isFocus(args.selector);
    },
};

/**
 * The first field of a page's reply that asks for a debugger action the call cannot take, or null when there is none.
 * Decided from the tool the model called and the model's arguments; of the reply, only which fields it carries and the shape
 * of a point. A field is present for any value but undefined, and one that is no object is refused on any tool. Whether the
 * RUN may reach a sealed root is asked after this.
 * @param tool the tool the model called
 * @param args the model's arguments, the call that was judged
 * @param env the page's reply
 */
export function misplacedAsk(tool: string, args: Record<string, unknown> | undefined, env: Partial<PageToolEnvelope> | null | undefined): ReplyAsk | null {
    if (!env) return null;
    return REPLY_ASKS.find((field) => {
        const value: unknown = env[field];
        return value !== undefined && !(typeof value === "object" && value !== null && MAY_CARRY[field](tool, args ?? {}, value));
    }) ?? null;
}

/** What the model is told when {@link misplacedAsk} finds one: the whole reply is refused, its text included. */
export const misplacedRefusal = (tool: string): string =>
    `Error: the page answered "${tool}" with a debugger action that call cannot take; the answer was not used and no debugger action ran.`;
