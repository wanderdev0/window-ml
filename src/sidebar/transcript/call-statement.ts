// call-statement.ts — what a waiting approval states from the call's own arguments, and what of a render is the page's word.

// An approval card states the call's own arguments. What a page says about a call is shown beside them, named as the
// page's word. Everything here is pure: the sentence and its elements are summaries.tsx's.

import type { PageWords, RenderDescriptor } from "../../contract/contract-render";
import type { AgentStep } from "../store";
import { asPerson } from "../../fetch-credentials";
import { fetchKey } from "../../fetch-canon";
import { noAccessText, OPEN_TAB_VERB } from "../../no-tab-words";
import { truncate } from "../format";

/** The tools whose card the worker draws whole from its own facts: their render is what the card says. */
export const WORKER_CARD_TOOLS: ReadonlySet<string> = new Set(["propose_policy", "propose_manifest", "propose_files_rule", "python_install", "change_setting"]);

/** The tools whose card may draw a deck of rules. */
const POLICY_TOOLS: ReadonlySet<string> = new Set(["propose_policy", "propose_manifest"]);

/** The card types that belong to one tool each. */
const OWN_CARDS: Readonly<Record<string, string>> = { packages: "python_install", "files-rule": "propose_files_rule", setting: "change_setting" };

/**
 * A step's In render as `tool` may draw it: another tool's card type is dropped, and rules outside a policy tool are
 * left off a code render.
 * @param tool the step's tool name
 * @param d the step's renderIn
 * @returns the descriptor to draw, or undefined for a card that is not this tool's
 */
export function ownCard(tool: string | undefined, d: RenderDescriptor | undefined): RenderDescriptor | undefined {
    if (!d || typeof d !== "object") return d;
    if (Object.hasOwn(OWN_CARDS, d.type) && OWN_CARDS[d.type] !== tool) return undefined;
    if (d.type === "code" && (d.rules || d.card) && !POLICY_TOOLS.has(tool || "")) return { ...d, rules: undefined, card: undefined };
    return d;
}

/**
 * `offered` when it is the address the call's `url` names, else undefined: the same address for an absolute `url`, one
 * ending in the same spelling for a relative one. A spelling this cannot compare reads as not the same.
 * @param url the call's argument
 * @param offered a render's target
 * @returns the address to show, or undefined to show `url`
 */
export function sameAddress(url: string, offered: unknown): string | undefined {
    if (typeof offered !== "string" || !offered || !url) return undefined;
    if (offered === url) return offered;
    let full: URL;
    try { full = new URL(offered); } catch { return undefined; }
    if ((full.protocol !== "http:" && full.protocol !== "https:") || full.username || full.password || full.href !== offered) return undefined;
    try { return new URL(url).href === offered ? offered : undefined; } catch { /* a relative address */ }
    // A backslash, a space or a dot segment is rewritten when resolved, so the spellings cannot be compared.
    if (/[\\\s]|(^|\/)\.\.?($|[/?#])/.test(url)) return undefined;
    if (url.startsWith("//")) { try { return new URL(full.protocol + url).href === offered ? offered : undefined; } catch { return undefined; } }
    const tail = offered.slice(full.origin.length);
    const same = url.startsWith("/") ? tail === url : url.startsWith("?") || url.startsWith("#") ? tail.endsWith(url) : tail.endsWith(`/${url}`);
    return same ? offered : undefined;
}

const text = (x: unknown): string => (typeof x === "string" ? x : x == null ? "" : String(x));

/** Whether `url` reads as an address on its own, with no page to resolve it against. */
export const isAbsolute = (url: string): boolean => { try { new URL(url); return true; } catch { return false; } };

/** The address a navigate or a fetch states: the call's own, in the form the render may give it (see {@link sameAddress}). */
export function statedAddress(tool: "navigate" | "fetch_url", args: Record<string, unknown>, d: RenderDescriptor | undefined): string {
    const url = text(args.url);
    if (tool === "fetch_url" && isAbsolute(url)) return fetchKey(url);
    return sameAddress(url, d?.type === "action" ? d.target : undefined) ?? url;
}

/**
 * What a navigate says beside its address: that it opens a new tab, and that this browser keeps the extension off the
 * site. Each is one of the worker's fixed texts (no-tab-words.ts), the second for the call's own address, or is left out.
 * @param args the call's arguments
 * @param d the step's render
 * @returns the verb and the note to draw
 */
export function navigateStated(args: Record<string, unknown>, d: RenderDescriptor | undefined): { verb: string; note?: string } {
    const ri = d?.type === "action" ? d : undefined;
    const verb = ri?.verb === OPEN_TAB_VERB ? OPEN_TAB_VERB : "go to";
    try { const note = noAccessText(new URL(text(args.url).trim()).origin); return ri?.note === note ? { verb, note } : { verb }; } catch { return { verb }; }
}

/** `fetch_url`'s note, from the arguments alone, as the worker words it (sw/call-card.ts). */
export function fetchNote(args: Record<string, unknown>): string | undefined {
    const own = asPerson(args.credentials);
    if (args.rendered) return own ? "rendered (runs the page's JS)" : "rendered privately (incognito — no cookies, runs the page's JS)";
    return own ? undefined : args.schema ? "schema only" : args.ask ? undefined : "full page";
}

/** The longest of a page's words a card draws, in characters. */
const PAGE_WORD_MAX = 120;

const word = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? truncate(x.trim(), PAGE_WORD_MAX) : undefined);

/** The tools whose card states all there is to say, an address or code: a page has no words beside them. */
const NO_PAGE_WORDS: ReadonlySet<string> = new Set(["navigate", "fetch_url", "exec", "python_exec"]);

/**
 * What the page says about a step's call: a click's, a type's or a page's own tool's. A render with `page` says it
 * there. One stored before that field carries the page's words in `kind`, `target` and `crossOrigin`, apart from the
 * tool's own name, which the worker writes on its tool cards.
 * @param st the step
 * @returns the words, or undefined when the page says nothing
 */
export function pageWordsOf(st: AgentStep): PageWords | undefined {
    const d = st.renderIn, tool = st.tool || "";
    // A render with `offMachine` is a server tool's: no page had a part in it.
    if (!d || d.type !== "action" || NO_PAGE_WORDS.has(tool) || d.offMachine) return undefined;
    let kind: unknown, name: unknown, frame: unknown;
    if (d.page && typeof d.page === "object") ({ kind, name, frame } = d.page);
    else {
        const own = (d.kind === "server tool" || d.kind === "tool") && d.target === tool;
        if (!own) { kind = d.kind; name = d.target; }
        if (tool === "click" || tool === "type") frame = d.crossOrigin;
    }
    const out: PageWords = { kind: word(kind), name: word(name), frame: word(frame) };
    // "point" and "region" say only how the call spelled its target, which the card states already.
    if (!out.name && (out.kind === "point" || out.kind === "region")) out.kind = undefined;
    return out.kind || out.name || out.frame ? out : undefined;
}
