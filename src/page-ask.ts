// page-ask.ts — what the card for a call to a page-offered tool says, as plain data: the rows, and the copy of the ask a hub carries.

// The worker's builder (src/sw/page-ask.ts) makes the facts; this turns them into rows a surface draws (the sidebar, the
// panel, the chat page and the phone draw the same rows, each part marked as the worker's words or the page's) and cuts the
// phone's copy down to what it needs. Pure and light: the phone's bundle reaches it, so it imports nothing of the worker.

import type { AskWhy, StepAsk } from "./contract";
import type { PanelRoute } from "./link-address";
import type { PageRule } from "./page-rule-source";

/** The ask kind of a call to a tool a page offered. */
export const PAGE_ASK_KIND = "page";

/** What the worker builds for a page-tool call's card: all of it from the worker's own facts. `args` is the faked copy the page receives. */
export interface PageAskFacts {
    /** The run's stored origin, read by the worker; never a field the page wrote. */
    origin: string;
    /** The tool's name as the run holds it. */
    tool: string;
    /** The name is a builtin's or a server tool's: it only picks an extra line. */
    builtinName: boolean;
    args: unknown;
    /** A registered secret's name and the fake that stands for it in `args`; never the value. */
    secrets: { name: string; fake: string }[];
    /** Why the call asks, from the policy judgement; absent when no policy matched. */
    why?: AskWhy;
    /** The three literals a policy from this card would pin; absent when the tool has no descriptor. */
    rule?: PageRule;
}

/** A part of a row: our words, or text a page, the registry or an argument wrote, which a surface draws as text and never as markup. */
export interface PageCardPart { text: string; page?: true }

/** One row of the card. `args` also carries what it shows and, when it was cut, the whole; `link` the route its button opens. */
export interface PageCardLine {
    key: "origin" | "tool" | "builtin" | "args" | "secret" | "why" | "link";
    parts: PageCardPart[];
    /** `args`: the label, and the text under it. */
    label?: string;
    shown?: string;
    /** `args`, when the shown text was cut: the label of the way to the whole, and the whole. */
    fullLabel?: string;
    full?: string;
    /** `why`: the longer sentence, for a tip. */
    tip?: string;
    /** `link`: where the button goes. */
    route?: PanelRoute;
}

/** The page card's view toggle: its aria-label and tip, and its visible text, in each view. */
export const PAGE_ARGS_VIEW = { toTree: "Show as tree", toText: "Show as text", tree: "tree", text: "text" } as const;

/**
 * What a collapsed node of the card's inert tree says it hides.
 * @param n the entries hidden
 */
export function entriesHidden(n: number): string {
    return `${n} ${n === 1 ? "entry" : "entries"} hidden`;
}

/**
 * The mark after a cut, in the card's text view and its tree.
 * @param n the characters left out
 */
export function moreCharsMark(n: number): string {
    return `… (${n} more chars)`;
}

/** The most characters of the arguments the card shows before it cuts, and the cut and its "… (N more chars)" mark below, are `pretty`'s in src/sidebar/format.ts, COPIED: that file pulls in the highlighter, mermaid and the sidebar store, which the worker and the hub's publisher (both reach this file) must not load. */
export const PAGE_ARGS_SHOWN = 6000;

const ours = (text: string): PageCardPart => ({ text });
const theirs = (text: string): PageCardPart => ({ text, page: true });
const isStr = (v: unknown): v is string => typeof v === "string";

/**
 * The value the card's tree view draws for a page tool's arguments, or undefined when the card offers no tree: the arguments are a
 * string, the shown text was cut, or the text is not exactly what that value prints as (the tree would show something other than
 * what the page receives). Checked against the text, never the other way round.
 * @param args the facts' arguments
 * @param shown the exact text the card shows
 * @param cut whether `shown` is a cut of the whole
 */
export function argsTreeValue(args: unknown, shown: string | undefined, cut: boolean): { value: unknown } | undefined {
    if (typeof args === "string" || cut || typeof shown !== "string") return undefined;
    try {
        const value: unknown = JSON.parse(shown);
        return JSON.stringify(value, null, 2) === shown ? { value } : undefined;
    } catch { return undefined; }
}

/**
 * The route the card's link opens, or undefined when the facts carry no whole rule (a tool with no descriptor gets no link).
 * Set only by the card's own click: no address parses to it (`parseAddress`) and `formatAddress` leaves it out.
 * @param facts the ask's facts
 */
export function newPolicyRouteOf(facts: { rule?: unknown } | null | undefined): PanelRoute | undefined {
    const r = facts?.rule as Partial<PageRule> | undefined;
    if (!r || r.consumer !== "page" || !isStr(r.origin) || !isStr(r.tool) || !isStr(r.descriptor)) return undefined;
    return { tab: "permissions", section: "policies", newPolicy: { consumer: "page", origin: r.origin, tool: r.tool, descriptor: r.descriptor } };
}

/**
 * The card's rows for a page-tool ask, in the order they are drawn. Reads the facts defensively: facts of another shape
 * give the rows they can, never a throw. The phone's copy ({@link withHubPageAsks}) is drawn by the same function.
 * @param facts the ask's facts
 * @param why the ask's own reason, when the facts hold none (the phone's copy)
 */
export function pageCardLines(facts: Record<string, unknown> | null | undefined, why?: Pick<AskWhy, "line" | "detail">): PageCardLine[] {
    // Facts that are not an object (a string, a number, a symbol) give no rows: nothing here throws.
    const f = (facts !== null && typeof facts === "object" ? facts : {}) as Record<string, unknown>;
    const out: PageCardLine[] = [];
    if (isStr(f.origin)) out.push({ key: "origin", parts: [ours("Offered by the page at "), theirs(f.origin)] });
    if (isStr(f.tool)) out.push({ key: "tool", parts: [theirs(f.tool), ours(", written by the page")] });
    if (isStr(f.tool) && f.builtinName === true) out.push({ key: "builtin", parts: [ours("This is the page's own tool named "), theirs(f.tool), ours(", not the built-in one.")] });
    if ("args" in f && f.args !== undefined) {
        let full: string;
        try { full = typeof f.args === "string" ? f.args : JSON.stringify(f.args, null, 2); } catch { full = String(f.args); }
        const cut = full.length > PAGE_ARGS_SHOWN;
        out.push({
            key: "args", parts: [ours("Arguments, as the page receives them")], label: "Arguments, as the page receives them",
            shown: cut ? `${full.slice(0, PAGE_ARGS_SHOWN)}\n${moreCharsMark(full.length - PAGE_ARGS_SHOWN)}` : full,
            ...(cut ? { fullLabel: "Show all arguments", full } : {}),
        });
    }
    if (Array.isArray(f.secrets)) {
        for (const s of f.secrets) {
            // The builder's form holds the fake beside the name; the phone's copy holds the name alone.
            if (isStr(s)) out.push({ key: "secret", parts: [theirs(s), ours(": the page gets a stand-in, never the value.")] });
            else if (s && isStr((s as { name?: unknown }).name) && isStr((s as { fake?: unknown }).fake))
                out.push({ key: "secret", parts: [theirs((s as { fake: string }).fake), ours(" stands for your secret "), theirs((s as { name: string }).name), ours("; the page never gets its value.")] });
        }
    }
    const reason = (f.why as Partial<AskWhy> | undefined) ?? why;
    out.push(isStr(reason?.line)
        ? { key: "why", parts: [ours(reason.line)], ...(isStr(reason.detail) ? { tip: reason.detail } : {}) }
        : { key: "why", parts: [ours("No policy of yours allows this call.")] });
    const route = newPolicyRouteOf(f as { rule?: unknown });
    if (route) out.push({ key: "link", parts: [ours("Make a policy from this")], route });
    return out;
}

/** The facts of a page ask as a hub carries them: the origin, the tool's name, the faked arguments and the secrets' names. Anything of another shape is left out. */
function hubFacts(facts: unknown): Record<string, unknown> {
    const f = (facts && typeof facts === "object" ? facts : {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    if (isStr(f.origin)) out.origin = f.origin;
    if (isStr(f.tool)) out.tool = f.tool;
    if (f.args !== undefined) out.args = f.args;
    if (Array.isArray(f.secrets)) out.secrets = f.secrets.map((s) => (isStr(s) ? s : (s as { name?: unknown } | null)?.name)).filter(isStr);
    return out;
}

/**
 * An event with each page ask cut to what the phone needs: the origin, the tool's name, the faked arguments and the secrets'
 * names, to be drawn as plain text there too. No rule, no descriptor, no builtin flag, no reason the facts held. What a hub
 * carries only; the stored event is not changed. An event with no page ask is returned as it is.
 * @param ev any event
 */
export function withHubPageAsks<T>(ev: T): T {
    const asks = (ev as { asks?: unknown } | null)?.asks;
    if (!Array.isArray(asks) || !asks.some((a) => (a as { kind?: unknown } | null)?.kind === PAGE_ASK_KIND)) return ev;
    return { ...ev, asks: asks.map((a: StepAsk) => (a?.kind === PAGE_ASK_KIND ? { ...a, facts: hubFacts(a.facts) } : a)) };
}
