// host-access.ts — a typed fetch host, for the popup and DevTools Settings: which text names a host, a granted pattern's label, and the warning for one that is not a public address.

import { localHostOf } from "./local-address";

/** A typed host for the host-access grant: normalised to a bare hostname (strip scheme, path and port), or null. A name
 *  with no dot (`localhost`, a LAN machine's) is a host too. */
export function normDomain(input: string): string | null {
    let s = input.trim().toLowerCase();
    if (!s) return null;
    try { if (/^[a-z]+:\/\//.test(s)) s = new URL(s).hostname; } catch { /* bare host */ }
    s = s.replace(/^\/+/, "").split("/")[0].split(/[?#:]/)[0];
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(s) ? s : null;
}

/** A granted origin pattern as the list shows it: the host alone. */
export function hostLabelOf(origin: string): string {
    return origin.replace(/^https?:\/\//, "").replace(/\/\*?$/, "");
}

/** The title over {@link localNotice}'s sentence. */
export const LOCAL_TITLE = "Warning: a local address";

/** What is said when a granted host is this machine or a local network, by the approval card's own classifier; null for a public one. */
export function localNotice(host: string): string | null {
    const local = localHostOf(`http://${host}`);
    return local ? `This reaches your machine or local network: ${local} is not a public address.` : null;
}
