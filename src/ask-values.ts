// ask-values.ts — which values a paused cell reported for its asking call are shown beside it. DISPLAY ONLY: a value is the cell's own claim, and nothing decides on one.

import type { AskSite } from "./contract/contract-debug";
import { askSiteOf } from "./ask-site";
import { tokenizePy } from "./python/py-format";

/** The most values one ask shows. */
export const ASK_VALUES_MAX = 6;
/** The longest value text the sandbox may send. The worker masks this whole, then cuts it to what is shown, so a secret's
 *  stand-in is never cut before it is seen. */
export const ASK_VALUE_SENT_MAX = 400;
/** The most pairs read from a request, and the longest name. */
const SENT_MAX = 64, NAME_MAX = 64;

/** One name of the asking call and the text of its value, as the cell's sandbox reported it. */
export interface AskValue { name: string; text: string }

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** Words that are never a variable, and `ml`, which every asking call names. */
const NOT_NAMES = new Set("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield ml".split(" "));

/**
 * What a request says its values are, read as plain data; anything that is not a short list of name and text pairs is nothing.
 * @param v what arrived (a request's `values`)
 * @returns fresh objects of exactly the two strings, or undefined
 */
export function askValuesOf(v: unknown): AskValue[] | undefined {
    if (!Array.isArray(v) || v.length > SENT_MAX) return undefined;
    const out: AskValue[] = [];
    for (const e of v as unknown[]) {
        if (!e || typeof e !== "object") return undefined;
        const { name, text } = e as Record<string, unknown>;
        if (typeof name !== "string" || typeof text !== "string" || name.length > NAME_MAX || text.length > ASK_VALUE_SENT_MAX || !NAME.test(name)) return undefined;
        out.push({ name, text });
    }
    return out;
}

/**
 * A request's `site` as every hop of the wire reads it: the span ({@link askSiteOf}) and, inside it, the values the cell
 * sent with it and where the cell was stopped (`at`). Values with no good span are nothing, and bad values cost the span nothing.
 * @param v what arrived (a request's `site`)
 * @returns fresh objects, or undefined when there is no span
 */
export function sentSiteOf(v: unknown): (AskSite & { values?: AskValue[]; at?: AskSite | null }) | undefined {
    const site = askSiteOf(v);
    if (!site) return undefined;
    const values = askValuesOf((v as { values?: unknown }).values);
    // Absent is a sandbox that does not say; a bad one is null, "it cannot be told", and draws no arrow.
    const at = Object.prototype.hasOwnProperty.call(v, "at") ? { at: askSiteOf((v as { at?: unknown }).at) ?? null } : undefined;
    return { ...site, ...(values?.length ? { values } : {}), ...at };
}

/** The code inside an f-string's braces, joined by spaces; empty for any other string. A nested format spec's braces
 *  count; a string inside the braces (`d['k']`) does not, so its words are not names. */
function bracedCode(str: string): string {
    if (!/^[a-z]*f[a-z]*["']/i.test(str)) return "";
    let out = "", depth = 0;
    const body = str.replace(/^[a-z]*/i, "");
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (depth === 0 && (c === "{" || c === "}") && body[i + 1] === c) { i++; continue; }
        if (c === "{") { depth++; out += " "; } else if (c === "}") { depth = Math.max(0, depth - 1); out += " "; } else if (depth) out += c;
    }
    return out.replace(/"[^"]*"|'[^']*'/g, " ").replace(/![rsa]\b/g, " ");
}

/**
 * The variables a call's arguments use, in the order they stand: the root of each dotted name, and the names in an
 * f-string's braces. A name that is a whole argument by itself is left out, wherever else it stands: the card shows that
 * argument as a fact, and a value beside it would be the cell's word against the worker's.
 * @param code the cell's code, as the worker holds it
 * @param site a span `askSiteIn` kept: a call, from its name to its closing bracket
 * @returns the names, each once; none when the span does not tokenize
 */
export function valueNamesIn(code: string, site: AskSite): string[] {
    const lines = code.split("\n").slice(site.line - 1, site.endLine);
    if (!lines.length) return [];
    lines[lines.length - 1] = lines[lines.length - 1].slice(0, site.endCol);
    lines[0] = lines[0].slice(site.col);
    const toks = tokenizePy(lines.join("\n"))?.filter((t) => t.kind !== "space" && t.kind !== "nl" && t.kind !== "comment");
    if (!toks || toks[1]?.text !== "(" || toks[toks.length - 1].text !== ")") return [];
    const found: string[] = [], alone = new Set<string>();
    const add = (word: string): void => { const root = word.split(".")[0]; if (NAME.test(root) && !NOT_NAMES.has(root) && !found.includes(root)) found.push(root); };
    /** Whether the word at `k` names a keyword argument: followed by one `=`. */
    const keyword = (k: number): boolean => toks[k + 1]?.text === "=" && toks[k + 2]?.text !== "=" && ["(", ","].includes(toks[k - 1]?.text);
    let depth = 0, arg: string[] = [];
    const close = (): void => { if (arg.length === 1 && NAME.test(arg[0])) alone.add(arg[0]); arg = []; };
    for (let k = 1; k < toks.length; k++) {
        const { kind, text } = toks[k];
        if (kind === "op" && "([{".includes(text) && ++depth === 1) continue;
        if (kind === "op" && ")]}".includes(text) && --depth === 0) { close(); return k === toks.length - 1 ? found.filter((n) => !alone.has(n)) : []; }
        if (kind === "op" && text === "," && depth === 1) { close(); continue; }
        if (kind === "word" && keyword(k)) { k++; continue; }
        arg.push(text);
        if (kind === "word") add(text);
        else if (kind === "str") for (const m of bracedCode(text).matchAll(/(?<![\p{L}\p{N}_.])[\p{L}_][\p{L}\p{N}_]*/gu)) add(m[0]);
    }
    return [];
}

/**
 * The values an ask shows, of those its cell sent: only for names its call uses, in the call's order.
 * @param code the cell's code as the worker holds it, or undefined
 * @param site the call's span as `askSiteIn` kept it, or undefined
 * @param sent what the cell's sandbox sent, through {@link askValuesOf}
 * @returns at most {@link ASK_VALUES_MAX} values, or undefined for none
 */
export function askValuesIn(code: string | undefined, site: AskSite | undefined, sent: readonly AskValue[] | undefined): AskValue[] | undefined {
    if (typeof code !== "string" || !site || !sent?.length) return undefined;
    const kept = valueNamesIn(code, site).flatMap((n) => sent.find((v) => v.name === n) ?? []).slice(0, ASK_VALUES_MAX);
    return kept.length ? kept : undefined;
}
