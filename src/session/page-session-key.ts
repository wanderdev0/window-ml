// page-session-key.ts — the key a page's session hash is stored under: its origin's own namespace, so no page reads or overwrites another origin's or the person's session.

import { bytesToB64 } from "../contract/bytes-b64";
import { HASH_RE } from "../contract/contract-run";

/** The prefix every page session key carries. `shortHash` mints lowercase hex and never a `_`, so a key with this prefix can never equal a worker-made id. */
export const PAGE_KEY_PREFIX = "pg_";

/**
 * The key a page's session hash maps to: `pg_` + base64url(SHA-256(origin + "\n" + hash)), 46 characters, inside
 * `HASH_RE`. The origin is the one the router's gate read from the browser's `sender` (`grantableOrigin`), never a
 * string the page sent; two origins naming the same hash get two keys, and a page cannot name a key at all.
 * @param origin the sender's origin, as the origin gate granted it
 * @param hash the hash the page named
 * @returns the stored key
 */
export async function pageSessionKey(origin: string, hash: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${origin}\n${hash}`));
    return PAGE_KEY_PREFIX + bytesToB64(digest).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Keys already computed, by origin and hash: a page's chat sends an event per token, and each would be a digest. Bounded;
 *  the oldest goes first. */
const memo = new Map<string, string>();   // state: cache
const MEMO_CAP = 1000;

/**
 * {@link pageSessionKey}, remembered.
 * @param origin the sender's origin, as the origin gate granted it
 * @param hash the hash the page named
 * @returns the stored key
 */
export async function pageSessionKeyCached(origin: string, hash: string): Promise<string> {
    const k = `${origin}\n${hash}`;
    const hit = memo.get(k);
    if (hit) return hit;
    const key = await pageSessionKey(origin, hash);
    memo.set(k, key);
    if (memo.size > MEMO_CAP) memo.delete(memo.keys().next().value as string);
    return key;
}

/**
 * The id a page's fork claim names its parent by: the same origin's worker-hosted run keeps its own id, which is raw
 * (`ownRun`), and anything else is looked up in the origin's namespace, so a page can only name its own origin's
 * sessions as a parent.
 * @param origin the sender's origin, as the origin gate granted it
 * @param forkOf the parent hash the page named
 * @param ownRun whether a raw id is a run this origin built that the worker hosts (its row's `origin` is this origin)
 * @returns the parent's id as the worker holds it
 */
export async function pageParentKey(origin: string, forkOf: string, ownRun?: (hash: string) => boolean): Promise<string> {
    return ownRun?.(forkOf) ? forkOf : pageSessionKeyCached(origin, forkOf);
}

/**
 * A page's own session event with every session hash it names moved into its origin's namespace: `session.hash`, `id`
 * when it names the session, and `session.forkOf` (a fork's parent is looked up in the same namespace, so a page can
 * only name its own origin's sessions as a parent). An event naming no well-formed hash is returned as it is, for the
 * index to refuse. A copy: the caller's event, which is relayed to the panel as the page sent it, is not changed.
 * @param ev the event as the page sent it
 * @param origin the sender's origin, read from `sender` by the origin gate
 * @param ownRun see {@link pageParentKey}
 * @returns the event to index, and the hash the page named
 */
export async function mapPageEvent<T>(ev: T, origin: string, ownRun?: (hash: string) => boolean): Promise<{ event: T; rawHash?: string }> {
    const e = ev as { id?: unknown; session?: { hash?: unknown; forkOf?: unknown } } | null;
    const raw = e?.session?.hash ?? e?.id;
    if (!e || typeof raw !== "string" || !HASH_RE.test(raw)) return { event: ev };
    const key = await pageSessionKeyCached(origin, raw);
    const out: Record<string, unknown> = { ...(e as Record<string, unknown>) };
    if (e.id === raw) out.id = key;
    if (e.session && typeof e.session === "object") {
        const session: Record<string, unknown> = { ...e.session };
        if (session.hash === raw) session.hash = key;
        if (typeof session.forkOf === "string" && HASH_RE.test(session.forkOf)) session.forkOf = await pageParentKey(origin, session.forkOf, ownRun);
        out.session = session;
    }
    return { event: out as T, rawHash: raw };
}
