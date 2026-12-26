// output-links.ts — which parts of a line of tool output become clickable http(s) links, and which stay text.

/** The longest URL, in characters, that is made a link. A longer one stays text: a link is a thing to judge before
 *  clicking, and nobody judges two kilobytes. */
export const MAX_LINK_CHARS = 2048;

/** A link found in a line: what was printed, where it goes, and the host the browser itself will connect to. */
export interface OutputLink {
    /** the characters as printed, which the anchor shows */
    text: string;
    /** the normalised address (`URL.href`), which the anchor opens */
    url: string;
    /** `URL.hostname`: punycode for an internationalised name, never the printed text */
    host: string;
}

// Where a candidate starts. It must not start inside a word, so `xhttps://` is not one.
const START = /(?<![A-Za-z0-9])https?:\/\/(?=[^\s"'`<>])/gi;
// What ends a candidate (whitespace, a quote, a backtick, an angle bracket), a link's label closing on its target,
// and the parentheses a link target counts.
const STOP = /[\s"'`<>()]|\]\(/g;
// The characters Markdown wraps emphasis and strikethrough in, and the most of them looked back over.
const EMPHASIS = new Set(["*", "_", "~"]);
const MAX_EMPHASIS = 8;
// Format characters (\p{Cf} covers the zero-width and bidi controls), the explicit ranges for the ones that matter
// most, and anything outside printable ASCII in the host part.
const FORMAT = /[\p{Cf}​-‏‪-‮⁦-⁩]/u;
const NON_ASCII = /[^\x21-\x7e]/;
// A C0 control or DEL anywhere: it draws nothing, so the shown address and the opened one would differ by it.
const CONTROL = /[\x00-\x1f\x7f]/;
const TRAILING = new Set([".", ",", ";", ":", "!", "?", ")", "]", "}", "'", '"']);
const PAIR: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

/** Strip the punctuation a sentence puts after a URL, keeping a closer that a bracket INSIDE the URL opened. The brackets
 *  of a kind are counted once, at its first closer, so a long run of closers costs one pass per kind. */
function trimTrailing(s: string): string {
    const surplus = new Map<string, number>();   // closers more than openers, in what is left
    let end = s.length;
    while (end > 0 && TRAILING.has(s[end - 1])) {
        const c = s[end - 1], open = PAIR[c];
        if (open) {
            const over = surplus.get(c) ?? s.split(c).length - s.split(open).length;
            if (over <= 0) break;
            surplus.set(c, over - 1);
        }
        end--;
    }
    return s.slice(0, end);
}

/** Where the candidate starting at `at` ends: the next whitespace, quote, backtick or angle bracket, a `](` (the
 *  address is a Markdown link's own label), and in a Markdown link target (`](` directly before it) also the first
 *  `)` that no `(` inside the address opened. Reads no further than what it returns, so a line of many targets with
 *  no whitespace is scanned once. */
function candidateEnd(line: string, at: number): number {
    const target = line.startsWith("](", at - 2);
    let depth = 0;
    STOP.lastIndex = at;
    for (let m = STOP.exec(line); m; m = STOP.exec(line)) {
        if (m[0] === "(") depth++;
        else if (m[0] !== ")") return m.index;
        else if (depth > 0) depth--;
        else if (target) return m.index;
    }
    return line.length;
}

/** The address without the emphasis that closes round it: a closing run is dropped only when the same run stands
 *  directly before the address (`**url**`, `_url_`, nested ones mirrored), so `https://x.example/*` and a trailing `_`
 *  nothing opened stay. Sentence punctuation on either side of the closer is trimmed as well. */
function trimEmphasis(line: string, at: number, address: string): string {
    let opened = "", drop = 0;
    for (let i = at - 1; i >= 0 && i >= at - MAX_EMPHASIS && EMPHASIS.has(line[i]); i--) {
        opened += line[i];
        // `opened` reads outwards from the address, which is the order the closers are printed in. Whole runs only.
        if (line[i - 1] !== line[i] && address.endsWith(opened) && address[address.length - opened.length - 1] !== opened[0])
            drop = opened.length;
    }
    return drop ? trimTrailing(address.slice(0, -drop)) : address;
}

/** One printed candidate as a link, or null when it must stay text: another scheme's remainder, userinfo, a host
 *  with non-ASCII, bidi-control or zero-width characters, a parse failure, an over-long address. */
function asLink(raw: string): OutputLink | null {
    if (raw.length > MAX_LINK_CHARS || FORMAT.test(raw) || CONTROL.test(raw) || raw.includes("\\")) return null;
    const authority = raw.slice(raw.indexOf("//") + 2).split(/[/?#]/, 1)[0];
    if (!authority || authority.includes("@") || NON_ASCII.test(authority)) return null;
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || !u.hostname) return null;
    return { text: raw, url: u.href, host: u.hostname };
}

/**
 * Split one line of tool output into plain text and http(s) links, in order. Only `http://` and `https://` qualify;
 * raw Markdown's closers are left out of an address (a link target's `)`, the emphasis wrapped round a bare one), and
 * what is left is what gets judged:
 * a URL with userinfo, a non-ASCII or invisible-format character, an unparseable one or one past
 * {@link MAX_LINK_CHARS} stays text, so a program cannot print a look-alike address that reads as one host and goes
 * to another. A line with no link comes back as `[line]`, the very string.
 */
export function outputLinks(line: string): Array<string | OutputLink> {
    if (!line.includes("://")) return [line];
    const out: Array<string | OutputLink> = [];
    let at = 0, plain = "";
    START.lastIndex = 0;
    for (let m = START.exec(line); m; m = START.exec(line)) {
        const end = candidateEnd(line, m.index);
        // The next search starts where this candidate ended, so what follows a cut is scanned too.
        START.lastIndex = end;
        const raw = trimEmphasis(line, m.index, trimTrailing(line.slice(m.index, end)));
        const link = asLink(raw);
        if (!link) continue;
        plain += line.slice(at, m.index);
        if (plain) out.push(plain);
        plain = "";
        out.push(link);
        at = m.index + raw.length;
    }
    if (!out.length) return [line];
    plain += line.slice(at);
    if (plain) out.push(plain);
    return out;
}

/** Does this text hold at least one link {@link outputLinks} would draw? */
export function hasOutputLink(text: string): boolean {
    if (!text.includes("://")) return false;
    return text.split("\n").some((l) => outputLinks(l).some((s) => typeof s !== "string"));
}

/** The tooltip for a link: the HOST first, then the address cut to a readable length. */
export function outputLinkTip(link: OutputLink): string {
    const cut = link.url.length > 80 ? link.url.slice(0, 80) + "…" : link.url;
    return `Opens ${link.host} in a new tab · ${cut}`;
}
