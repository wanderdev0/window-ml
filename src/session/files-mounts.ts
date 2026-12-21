// files-mounts.ts — the files panel over a folder on disk: the read-only panel mounts a runtime holds for its sessions'
// `files.list`, `files.thumbnail` and `files.preview` of a root (FILE_ATTACHMENTS.md, "The browser over a folder on
// disk (item 8's slice)").

import type { HostClient } from "../shell/host-protocol";
import type { FilePreview, FileThumbnail, FilesListing, FilesMountRoot } from "./session-host";

/** At most this many panel mounts per runtime, well under the host's 64 per connection; past it the least recently
 *  listed one is released first (proposed figure). */
export const PANEL_MOUNTS_MAX = 16;

/** At most this many thumbnails of one listing page of a mount; a request past it answers `unavailable` (proposed). */
export const MOUNT_THUMBS_PER_PAGE = 64;

/** The most bytes a preview reads of a file's start, whatever `max` the caller asked (proposed). */
export const FILE_PREVIEW_MAX = 256 * 1024;

/** The host calls a panel mount uses, and nothing else: no `store`, `remove`, `rename` or `put`. */
export type PanelHostClient = Pick<HostClient, "mount" | "unmount" | "list" | "stat" | "fetch">;

/** The host local to this runtime over its native port, while one is connected with `hello.mounts`. A host reached
 *  over the hub is never one. */
export interface PanelHost {
    client: PanelHostClient;
    /** Changes on every reconnect: a mount made under another epoch is gone. */
    epoch: number;
}

/** What `PanelMounts` reads from the runtime. */
export interface PanelMountsDeps {
    /** The local host, or null when none is connected or it has no mount calls. */
    host(): PanelHost | null;
    /** The `ml.sh` roots (`shellRoots`), absolute paths, in settings order. */
    roots(): readonly string[];
    /** The stamp the host knows a chat session by (the same one `mountForSession` uses). */
    stamp(hash: string): string;
    /** The hide list's verdict on a REAL path (the mount's realpath joined to host-listed names), at the time asked. */
    hideOf(hash: string, realPath: string): { hiddenBy: string; unhide: "remove" | "show" } | null;
    /** Draw a thumbnail from a file's bytes, in the offscreen worker that draws a shelf file's. */
    draw(bytes: Uint8Array, name: string): Promise<{ ok: FileThumbnail } | { fail: "invalid" | "unsupported" | "unavailable"; message: string }>;
}

/** An answer of the mount half, shaped as the shelf's server answers are. */
export type MountAnswer<T> = { ok: T } | { fail: "invalid" | "not-found" | "forbidden" | "unsupported" | "unavailable"; message: string };

/** The roots' shown names, A ruling: the last path segment only, a number suffix in settings order for a repeat
 *  (`work`, `work (2)`). No parent segment is ever part of a name.
 * @param roots absolute paths, in settings order
 */
export function rootNames(roots: readonly string[]): string[] {
    void roots;
    return [];
}

/** The panel mounts of one runtime: tokens, the host mounts behind them, cursors, the cap and the change hint. State in
 *  worker memory: it dies with the worker, and every token is unknown after that. */
export class PanelMounts {
    constructor(private readonly deps: PanelMountsDeps) { void this.deps; }

    /** The roots listing for one session's person's command: `[{ token, name }]`, or absent with no local host or no
     *  root. Mounts nothing. */
    roots(hash: string): FilesMountRoot[] | undefined { void hash; return undefined; }

    /** One page of one directory of a root, by token. */
    async list(hash: string, token: string, path: string, opts: { cursor?: string; limit?: number; detail?: boolean }): Promise<MountAnswer<FilesListing>> {
        void hash; void token; void path; void opts;
        return { fail: "unsupported", message: "not connected" };
    }

    /** A thumbnail of one file of a root, by token. */
    async thumbnail(hash: string, token: string, path: string): Promise<MountAnswer<FileThumbnail>> {
        void hash; void token; void path;
        return { fail: "unsupported", message: "not connected" };
    }

    /** A bounded preview of one file of a root, by token. */
    async preview(hash: string, token: string, path: string, max: number): Promise<MountAnswer<FilePreview>> {
        void hash; void token; void path; void max;
        return { fail: "unsupported", message: "not connected" };
    }

    /** Release a session's panel mounts: its last subscriber ended. */
    async release(hash: string): Promise<void> { void hash; }

    /** At the end of an `ml.sh` call: whether the session listed a root holding `cwd` or a `role: "write"` operand, so
     *  one `files-changed` with no `dirs` is due. */
    touches(hash: string, cwd: string, writePaths: readonly string[]): boolean { void hash; void cwd; void writePaths; return false; }
}
