// call-card.ts — the In of an approval card for a call that runs on a page: the call's own arguments, as the worker holds them.

// An approval card states the call's own arguments. What a page says about a call is shown beside them, in the render's
// `page`, named as the page's word (docs/spec/FUNCTION_SURFACE.md). Nothing here reads a page but `pageWords`, which takes
// a closed list of plain strings out of its reply and drops the rest.

import type { PageWords, RenderDescriptor } from "../contract/contract-render";
import { INVISIBLE } from "../agent/security";
import { asPerson } from "../fetch-credentials";
import { matchIndex } from "../match-index";

/** The longest of a page's words a card draws, in characters. */
export const PAGE_WORD_MAX = 120;

/** What the worker knows of the call beside its arguments. */
export interface CallFacts {
    /** The address of the run's tab, as the browser gives it: what a relative address is resolved against. */
    tabUrl?: string;
    /** The server a tool of the configured server runs on, by the name the run's tool list gives it. */
    server?: string;
}

/** One of a page's words: plain text on one line, without control or direction characters, cut. Nothing for anything else. */
function word(x: unknown): string | undefined {
    if (typeof x !== "string") return undefined;
    // Bounded before the patterns run: the page chooses the length.
    const line = x.slice(0, PAGE_WORD_MAX * 8).replace(INVISIBLE, "").replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\s]+/gu, " ").trim();
    const chars = [...line];
    return !line ? undefined : chars.length > PAGE_WORD_MAX ? `${chars.slice(0, PAGE_WORD_MAX - 1).join("")}…` : line;
}

/**
 * What a page's reply says about a call, as a card may draw it: the kind and the name of the element and the frame it lands
 * in. Only a reply of the `action` kind is read, and only those three fields of it.
 * @param render what the page answered
 * @returns the words, or undefined when it says none
 */
export function pageWords(render: unknown): PageWords | undefined {
    if (!render || typeof render !== "object" || (render as { type?: unknown }).type !== "action") return undefined;
    const r = render as Record<string, unknown>;
    const name = word(r.target), frame = word(r.crossOrigin), noun = word(r.kind);
    // "point" and "region" say only how the call spelled its target, which the card states already.
    const kind = !name && (noun === "point" || noun === "region") ? undefined : noun;
    return kind || name || frame ? { ...(kind ? { kind } : {}), ...(name ? { name } : {}), ...(frame ? { frame } : {}) } : undefined;
}

const text = (x: unknown): string => (typeof x === "string" ? x : x == null ? "" : String(x));

/** The address as the browser would read it from the run's tab, or as it is spelled when it reads as none. */
function resolved(url: string, base?: string): string {
    try { return new URL(url, base).href; } catch { return url; }
}

/** `fetch_url`'s card: the address, how it is fetched, the question and the pipe, and whether it goes out as the person. */
function fetchCard(args: Record<string, unknown>): RenderDescriptor {
    const url = text(args.url), trimmed = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined);
    const host = (() => { try { return new URL(url).host; } catch { return ""; } })();
    const own = asPerson(args.credentials);
    const note = args.rendered ? (own ? "rendered (runs the page's JS)" : "rendered privately (incognito — no cookies, runs the page's JS)")
        : own ? undefined : args.schema ? "schema only" : args.ask ? undefined : "full page";
    const ask = trimmed(args.ask), pipe = trimmed(args.pipe);
    return {
        type: "action", verb: "fetch", target: url, ...(note ? { note } : {}), ...(own ? { asYou: host || "that site" } : {}),
        ...(ask ? { ask } : {}), ...(pipe ? { pipe } : {}),
    };
}

/** The tools whose card states all there is to say: an address, a question or code, which a page has no name for. */
const NO_PAGE_WORDS: ReadonlySet<string> = new Set(["navigate", "fetch_url", "exec", "python_exec"]);

/**
 * Whether a page is asked for its words about a call: an element it can name, or a tool of its own.
 * @param tool the tool's name
 * @param facts what the worker knows beside the arguments
 */
export const asksPageWords = (tool: string, facts: CallFacts = {}): boolean => facts.server === undefined && !NO_PAGE_WORDS.has(tool);

/**
 * The In of an approval card for a call the page runs, from the call alone.
 * @param tool the tool's name
 * @param args the call's arguments, as the worker holds them
 * @param facts what the worker knows beside them
 * @returns the descriptor: the code for a code tool, else the action with every argument the card states
 */
export function callCard(tool: string, args: Record<string, unknown>, facts: CallFacts = {}): RenderDescriptor {
    if (facts.server !== undefined) return { type: "action", verb: "Run", kind: "server tool", target: tool, offMachine: facts.server };
    if (tool === "python_exec") return { type: "python-in", mode: args.cast === "pt" || args.cast === "box" ? args.cast : "script", code: text(args.code) };
    if (tool === "fetch_url") return fetchCard(args);
    if (tool === "navigate") return { type: "action", verb: "go to", target: resolved(text(args.url), facts.tabUrl) };
    if (tool === "click" || tool === "type") {
        const selector = text(args.selector).trim();
        return {
            type: "action", verb: tool === "click" ? "Click" : "Type", ...(selector ? { selector } : {}),
            ...(matchIndex(args.index) ? { index: matchIndex(args.index) } : {}), ...(tool === "type" ? { input: text(args.text) } : {}),
        };
    }
    return { type: "action", verb: "Run", kind: "tool", target: tool };
}

/** A card's In with the page's words beside it: nothing but `page` is added, and only to an `action`. */
export function withPageWords(card: RenderDescriptor, reply: unknown): RenderDescriptor {
    const page = card.type === "action" ? pageWords(reply) : undefined;
    return page ? { ...card, page } as RenderDescriptor : card;
}
