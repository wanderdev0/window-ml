// fact-fold.ts — which facts of an ask's card stay in sight and which go into its closed "Details", decided over data alone.

import type { ShCardLine } from "../../shell/sh-call";

/** The longest `https://host`, in characters, that stands whole on the address's first line; past it the address can break
 *  inside its host, and the host keeps a row of its own. Measured beside GET, the one method a fetch's ask has, on the chat
 *  page 280 px wide, the narrowest of the three: the side panel dragged to its least (280 px, its tab included) holds 24,
 *  the corner card at its least (260 px) 29. */
export const PLAIN_ORIGIN_MAX = 21;

/** An address part that can be read as another host: a userinfo mark, a second `//`, a backslash, or their escapes. */
const SECOND_HOST = /[@\\]|\/\/|%(?:2f|40|5c|3a)/i;

/** One fact as the card has always written it: its name, and its value as text or JSON. */
const plain = ([label, v]: [string, unknown]): ShCardLine => ({ label, value: typeof v === "string" ? v : JSON.stringify(v) ?? String(v) });

/** A fact told as a sentence of our own. */
const said = (value: string): ShCardLine => ({ label: "", value, said: true });

/** The host an address names, or null for one that is no http(s) address. */
function hostOf(url: string): string | null {
    try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname : null; } catch { return null; }
}

/**
 * Whether the visible address says its host by itself, so a row repeating the host adds nothing. Only the plainest
 * address does: printable ASCII, the host written right after the scheme and followed by the path, no port, no userinfo,
 * no `xn--` label, no trailing dot, nothing after the host that can be read as a second one, and a host short enough to
 * stand on one line.
 * @param url the address as the card shows it
 * @param host the host the facts name
 */
export function addressSaysHost(url: string, host: unknown): boolean {
    if (typeof host !== "string" || !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host) || host !== hostOf(url)) return false;
    if (host.split(".").some((l) => l.startsWith("xn--")) || !/^[!-~]+$/.test(url)) return false;
    const origin = [`https://${host}`, `http://${host}`].find((o) => url.startsWith(o));
    if (origin === undefined || origin.length > PLAIN_ORIGIN_MAX) return false;
    const rest = url.slice(origin.length);
    return /^([/?#]|$)/.test(rest) && !SECOND_HOST.test(rest);
}

/** Whether effects say only "reads this address's host", which the visible line already says. */
function onlyReads(effects: unknown, url: string): boolean {
    if (!Array.isArray(effects) || effects.length !== 1) return false;
    const e = effects[0] as { op?: unknown; res?: Record<string, unknown> } | null;
    return !!e && typeof e === "object" && Object.keys(e).sort().join() === "op,res" && e.op === "read" && !!e.res && typeof e.res === "object"
        && Object.keys(e.res).sort().join() === "host,kind" && e.res.kind === "net" && e.res.host === hostOf(url);
}

/**
 * Splits an ask's facts into the lines its card shows and the ones its closed "Details" holds. A fact is folded only when
 * a visible line already says it or it is the plain default; one with an unknown name or a value of another type stays in
 * sight as it is. Only a `fetch` with a method and an http(s) address folds anything: every other ask keeps every row.
 * @param kind the ask's kind
 * @param facts the ask's facts
 * @returns the lines in sight and the folded ones, each fact in one of them (the method and the address share a line)
 */
export function foldFacts(kind: string, facts: Readonly<Record<string, unknown>> | undefined): { shown: ShCardLine[]; folded: ShCardLine[] } {
    const f = facts ?? {}, all = Object.entries(f);
    const { url, method } = f;
    if (kind !== "fetch" || typeof url !== "string" || hostOf(url) === null || typeof method !== "string" || !/^[A-Z]{1,16}$/.test(method)) return { shown: all.map(plain), folded: [] };
    const shown: ShCardLine[] = [{ label: method, value: url }], folded: ShCardLine[] = [];
    const known = new Set(["kind", "url", "host", "method", "credentials", "rendered", "interactive", "effects"]);
    // A fact this build does not know can say where the call really goes (a redirect), so the host then stays in sight.
    const stranger = all.some(([k]) => !known.has(k));
    for (const entry of all) {
        const [name, v] = entry;
        let line: ShCardLine | null = null, fold = false;
        if (name === "url" || name === "method") continue;
        else if (name === "kind") fold = v === "fetch";
        else if (name === "host") fold = !stranger && method === "GET" && addressSaysHost(url, v);
        else if (name === "credentials") { fold = v === false; if (v === true) line = said("Uses your sign-in on this site"); }
        else if (name === "rendered") { fold = v === false; if (v === true) line = said(`Opens the page in a tab${f.interactive === true ? " and acts in it" : ""}`); }
        else if (name === "interactive") { fold = v === false; if (v === true && f.rendered === true) continue; }
        else if (name === "effects") fold = onlyReads(v, url);
        (fold ? folded : shown).push(line ?? plain(entry));
    }
    return { shown, folded };
}
