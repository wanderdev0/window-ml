// files-roots.ts — the folders on disk a session's files panel may show: their names for the page, and the runtime's tokens for them, which never leave this file (docs/spec/FILE_ATTACHMENTS.md, "The panel shows the roots").

// Everything that draws, builds an address or exports holds a root's NAME. The token is swapped in at the send. The
// runtime forgets its tokens in ordinary use (its host's port closes after a few idle minutes, and its worker restarts),
// so one refused as unknown is answered by listing the roots once and asking once more under the same name.

import { signal, type ReadonlySignal } from "@preact/signals";
import type { CommandResult, SessionKey } from "../session/session-host";
import { MOUNT_SENTENCE } from "../session/files-mount-say";

/** At most this many roots of one session are kept from an answer: a runtime is untrusted input. */
export const ROOTS_MAX = 256;
/** What the panel says of a root the runtime no longer lists. */
export const ROOT_GONE = "this folder is not available now";

/** How many times in a row a root listed under a new token is read afresh before the panel stops: a runtime that forgets
 *  every token it gives would otherwise be asked for ever. */
export const RENEWALS_MAX = 3;
/** Renewals this far apart are not in a row. A clean listing does not end the row: the next refusal can be of a folder
 *  below it or of a thumbnail. The runtime's own reason to forget, a port idle for minutes, is further apart. */
export const RENEWALS_APART_MS = 60_000;

const NONE: ReadonlyMap<string, string> = new Map();
const gone = { ok: false, error: { code: "not-found", message: ROOT_GONE } } as const;
/** Whether an answer refused the token itself: the code alone also covers a bad cursor and a path that is no file. */
const unknownToken = (r: CommandResult<"files.list" | "files.thumbnail" | "files.image" | "files.preview">): boolean => !r.ok && r.error.code === "invalid" && r.error.message === MOUNT_SENTENCE.unknown;

/** The roots of each session, by name. */
export class FilesRoots {
    // state: plumbing — root name to token, per session; page memory only, and stale as soon as the runtime forgets them.
    private readonly tokens = new Map<SessionKey, ReadonlyMap<string, string>>();
    private readonly _names = signal<ReadonlyMap<SessionKey, readonly string[]>>(new Map());   // state: ui
    private readonly asking = new Map<SessionKey, Promise<void>>();   // state: plumbing — one roots listing at a time, per session

    /**
     * @param listRoots sends the session's roots listing and hands its answer to `take`
     * @param renewed told a root that is listed again under a new token: what was shown of it may be another folder's
     */
    constructor(private readonly listRoots: (key: SessionKey) => Promise<unknown>, private readonly renewed: (key: SessionKey, name: string) => void = () => {}) {}

    /** The names of each session's roots, in the runtime's order; a session with none is absent. */
    get names(): ReadonlySignal<ReadonlyMap<SessionKey, readonly string[]>> { return this._names; }

    /**
     * Keep the roots a listing of the shelf's root gave. An answer with none drops the session's; a refusal keeps them.
     * @param key the session listed
     * @param r the answer to `files.list` at `""` with no mount
     */
    take(key: SessionKey, r: CommandResult<"files.list">): void {
        if (!r.ok) return;
        const next = new Map<string, string>();
        for (const m of Array.isArray(r.data.mounts) ? r.data.mounts.slice(0, ROOTS_MAX) : []) {
            if (typeof m?.name === "string" && m.name && typeof m.token === "string" && m.token && !next.has(m.name)) next.set(m.name, m.token);
        }
        this.keep(key, next);
    }

    /** Drop a session's roots: it left the page. */
    forget(key: SessionKey): void { this.keep(key, NONE); }

    /** Drop every session's roots. */
    clear(): void { this.tokens.clear(); this._names.value = new Map(); }

    /**
     * Send one command about a root under its present token.
     * @param key the session
     * @param name the root, as `names` gives it
     * @param send sends the command with the token as its `mount`
     * @returns the answer; a root that is not listed, or whose fresh token is refused too, is `not-found` in our words
     */
    async ask<T extends "files.list" | "files.thumbnail" | "files.image" | "files.preview">(key: SessionKey, name: string, send: (token: string) => Promise<CommandResult<T>>): Promise<CommandResult<T>> {
        const held = this.tokens.get(key)?.get(name);
        if (held !== undefined) {
            const r = await send(held);
            if (!unknownToken(r)) return r;
        }
        await this.relist(key);
        const fresh = this.tokens.get(key)?.get(name);
        if (fresh === undefined || fresh === held) return gone;
        const r = await send(fresh);
        return unknownToken(r) ? gone : r;
    }

    /** List the roots again; asks that overlap share one. */
    private relist(key: SessionKey): Promise<void> {
        const had = this.asking.get(key);
        if (had) return had;
        const p = this.listRoots(key).then(() => undefined, () => undefined).finally(() => { this.asking.delete(key); });
        this.asking.set(key, p);
        return p;
    }

    private keep(key: SessionKey, tokens: ReadonlyMap<string, string>): void {
        const old = this.tokens.get(key) ?? NONE;
        if (tokens.size) this.tokens.set(key, tokens); else this.tokens.delete(key);
        for (const [name, token] of tokens) if (old.has(name) && old.get(name) !== token) this.renewed(key, name);
        const was = this._names.value.get(key) ?? [], names = [...tokens.keys()];
        if (was.length === names.length && was.every((n, i) => n === names[i])) return;
        const next = new Map(this._names.value);
        if (names.length) next.set(key, names); else next.delete(key);
        this._names.value = next;
    }
}
