// sw-files-mounts.ts — the worker's panel mounts (files-mounts.ts): the local host over the native port, the session's
// hide rules, the secret mask and the offscreen document's drawing, wired for `files.list`, `files.thumbnail`, `files.image` and
// `files.preview` on a mount token.

import { PanelMounts } from "../session/files-mounts";
import { hostOffersMounts } from "../shell/host-protocol";
import { bytesToB64 } from "../contract/bytes-b64";
import type { ThumbDrawn } from "../session/files-thumb-serve";
import { shellHost, withShell } from "./sw-shell";
import type { ShCallEnd } from "./sw-shell-call";
import { filesHideEntries, policiesReady } from "./sw-policies";
import { forModel } from "./sw-scrub";
import { ensureOffscreen } from "./sw-offscreen";
import { mountBook } from "./sw-mount-book";

/** The runtime's one set of panel mounts. State in worker memory: every token is unknown after the worker restarts. */
export const panelMounts = new PanelMounts({
    host: async () => {
        let h;
        try { h = await shellHost(); } catch { return null; }
        if (!hostOffersMounts(h.hello)) return null;
        return { client: h.client, roots: h.configured.roots.map((r) => ({ given: String(r.given), path: String(r.path) })) };
    },
    hold: (fn) => withShell(() => fn()),
    // The host speaks only for the mounts a stamp made; the session's hash is that stamp, set here and never by a cell.
    stamp: (hash) => hash,
    hideEntries: async (hash) => { try { await policiesReady; } catch { return undefined; } return filesHideEntries(hash); },
    mask: async (text) => { const r = await forModel(text); return r.failed ? null : r.text; },
    draw: async (req) => {
        await ensureOffscreen();
        const r = await chrome.runtime.sendMessage({ type: req.kind === "image" ? "FILES_IMAGE_DRAW" : "FILES_THUMB_DRAW", bytes: bytesToB64(req.bytes), width: req.width, height: req.height }) as ThumbDrawn | undefined;
        return r && typeof r === "object" ? r : { refused: "error" };
    },
    book: mountBook,
});

/** How long the change hint waits after a call ends, so a script of many calls lists the open folders again once. */
export const MOUNT_HINT_MS = 250;
const hintsDue = new Set<string>();   // state: plumbing — sessions whose hint waits out MOUNT_HINT_MS; lost with the worker, as the tokens are

/**
 * A call of a session ended: when it could have changed a folder the session's files panel has listed, send that session
 * one `files-changed` with no `dirs`, at most once per {@link MOUNT_HINT_MS}.
 * @param hash the session
 * @param end where the call acted and what it was given to write, as the host resolved them
 * @param hint sends the session its `files-changed`
 */
export function hintMountsTouched(hash: string, end: ShCallEnd, hint: (hash: string) => void): void {
    if (hintsDue.has(hash) || !panelMounts.touches(hash, end.dirs, end.writes)) return;
    hintsDue.add(hash);
    setTimeout(() => { hintsDue.delete(hash); hint(hash); }, MOUNT_HINT_MS);
}
