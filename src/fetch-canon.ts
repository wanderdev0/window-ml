// fetch-canon.ts — the one spelling of a fetch's URL that is judged, approved, remembered and requested.

// A URL can be written many ways that the browser requests as one resource: `HTTPS://DATA.example:443/a/./b` is
// `https://data.example/a/b`. Every comparison a fetch's gate makes (a policy's facts, a consent the tab or the run
// remembers, an exec's literal URLs, a cache key) goes through `fetchKey` on BOTH sides, so a second spelling of a URL gets
// the first spelling's answer, and the request that leaves is the string the approval names.

/**
 * The canonical form of an absolute URL: its WHATWG `href` (scheme and host lower-cased, an IDN host in punycode, a default
 * port dropped, dot segments resolved, `%2e` read as a dot). A trailing dot on the host is KEPT: `data.example.` is
 * another string, so approving one spelling does not approve the other.
 * @param url the URL as written
 * @returns the canonical URL, or undefined when it does not parse as an absolute URL
 */
export function canonicalFetchUrl(url: string): string | undefined {
    try { return new URL(url).href; } catch { return undefined; }
}

/**
 * The key a fetch URL is compared under: its canonical form, or the string itself when it does not parse (such a fetch is
 * refused before it is requested, so its key only has to match nothing canonical).
 * @param url a URL as a call, a grant or a store holds it
 * @returns the key
 */
export const fetchKey = (url: string): string => canonicalFetchUrl(url) ?? url;

/**
 * The host a policy compares: lower case, punycode, and one trailing dot removed, since `data.example.` is `data.example`
 * to DNS. Empty when the URL has no host.
 * @param url an absolute URL
 * @returns the host
 */
export function policyHost(url: string): string {
    try { return new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return ""; }
}

/**
 * Whether the URL's host is spelled with a trailing dot: a deny or an ask about the host still matches it, an allow does
 * not cover it (the call asks).
 * @param url an absolute URL
 * @returns true for `https://data.example./x`
 */
export function hostHasTrailingDot(url: string): boolean {
    try { return new URL(url).hostname.endsWith("."); } catch { return false; }
}
