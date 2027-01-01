// files-volume.ts — the tree a session's `/files` reads: `attached/` from the shelf and `agent/` from the store of
// run-made files, as nodes the ranged reader walks (split from ranged-reader.ts).

import { type FsErrorCode, type FsError, quotedPath } from "../python/files-reader";
import type { FakedForm } from "../secret-fake";
import type { AgentFiles } from "./agent-files";
import type { DeletedFile } from "../pointers/file-pointer";

/** One file the person attached to a session, as the shelf holds it: what the reader lists under `attached/<handle>/<name>`. */
export interface AttachedFile {
    /** The file's handle, the `@file:` id without its prefix: the folder it is listed in. */
    handle: string;
    /** Its cleaned name, the one entry in that folder. */
    name: string;
    /** The value-store key of its bytes. */
    key: string;
    bytes: number;
    /** The SHA-256 of its bytes: an attachment never changes, so this is its version. */
    sha256: string;
    /** When it was attached, ms since the epoch. */
    attachedMs: number;
    /** The turn it was attached in, 1-based; absent where the source does not say. */
    turn?: number;
}

/** Where the reader's bytes come from: the shelf's files for a session, and a stored Blob by key. A Blob holds no bytes
 *  until a range of it is read, so a source never loads a file to answer either. */
export interface FilesSource {
    /** The files `session` holds, in any order; empty for a session that holds none. */
    attached(session: string): Promise<readonly AttachedFile[]>;
    /** The records of the attached files the person deleted from `session`, so a path that named one says so; empty for
     *  none, and a source that keeps no records leaves it out. */
    deleted?(session: string): Promise<readonly DeletedFile[]>;
    /** The stored bytes under `key`, for a session that holds them; throws when they are gone or not the session's. */
    blob(key: string, session: string): Promise<Blob>;
    /** The secrets' forms now, with the session's fakes (secret-fake.ts), asked at every read so a value registered
     *  mid-session masks the next one; throws when they cannot be read, and the read then fails rather than serve
     *  unmasked bytes. */
    secretForms(session: string): Promise<readonly FakedForm[]>;
}

/** A node of a volume, as a channel resolves a path: a directory, or a file whose bytes are a Blob read by range. */
export interface VNode {
    kind: "file" | "dir";
    size: number;
    mtimeMs: number;
    birthtimeMs: number;
    readonly: boolean;
    /** A file's version, which an open pins. */
    version?: string;
    /** A file's bytes. */
    blob?: () => Promise<Blob>;
    /** A directory's entries, by name. */
    children?: () => Promise<string[]>;
}

/** A volume: the tree a channel reads, resolved one path at a time for one session. `/history/` is a second one. */
export interface Volume {
    /** The node at a canonical path, or null when there is none. Throws ENOTDIR when a file is passed through. `person` is
     *  the person's own listing, the one caller that is told of `system/`. */
    node(session: string, path: string, person?: boolean): Promise<VNode | null>;
}

/** A Node-shaped error, the only thing a refused call rejects with. Its message names the call and the path as the
 *  caller spelled it, never a key, a server or anything the source said. */
export function fsError(code: FsErrorCode, syscall: string, path?: string, message?: string): FsError {
    return { code, syscall, ...(path === undefined ? {} : { path }), message: message ?? `${code}: ${syscall}${path === undefined ? "" : ` ${quotedPath(path)}`}` };
}

/** What the reader needs of the store of run-made files (agent-files.ts). */
export type AgentStore = Pick<AgentFiles, "node" | "children" | "blob" | "usage" | "commit" | "cellRead" | "cellDrop"> & Partial<Pick<AgentFiles, "system">>;

/** The last segment of a path. */
const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

/**
 * The `files` volume over the shelf: the root holds `attached/` and `agent/`; `attached/<handle>/` holds that
 * attachment, read-only; `agent/` is the run's own space, the files its runs made (`agent`, agent-files.ts), empty
 * where there is no such store. `system/`, what window.ml keeps for the session, is there for the person's listing only, with
 * no bytes to read; to every other caller it is a name that does not exist. A folder's times are its newest attachment's, or the reader's start when there is none.
 */
export function filesVolume(source: FilesSource, startedMs: number, agent?: AgentStore): Volume {
    const dir = (mtimeMs: number, readonly: boolean, children: () => Promise<string[]>): VNode =>
        ({ kind: "dir", size: 0, mtimeMs, birthtimeMs: mtimeMs, readonly, children });
    return {
        async node(session, path, person) {
            if (path === "agent") return dir(startedMs, false, async () => (agent ? (await agent.children(session, "")).map((n) => baseName(n.path)) : []));
            if (path.startsWith("agent/")) {
                if (!agent) return null;
                const rel = path.slice("agent/".length);
                const n = await agent.node(session, rel);
                if (!n) {
                    // A path through a file is ENOTDIR, as in attached/.
                    for (let up = rel; up.includes("/");) {
                        up = up.slice(0, up.lastIndexOf("/"));
                        const a = await agent.node(session, up);
                        if (a) { if (a.kind === "file") throw fsError("ENOTDIR", "stat", path); break; }
                    }
                    return null;
                }
                if (n.kind === "dir") return dir(n.mtimeMs, false, async () => (await agent.children(session, rel)).map((c) => baseName(c.path)));
                const key = n.blob!;
                return { kind: "file", size: n.size, mtimeMs: n.mtimeMs, birthtimeMs: n.birthtimeMs, readonly: false, version: n.version!, blob: () => agent.blob(key) };
            }
            const kept = person === true && agent?.system ? await agent.system(session) : [];
            if (kept.length && (path === "system" || path.startsWith("system/"))) {
                if (path === "system") return dir(Math.max(...kept.map((n) => n.mtimeMs)), true, async () => kept.map((n) => n.path));
                const n = kept.find((k) => `system/${k.path}` === path);
                return n ? { kind: "file", size: n.size, mtimeMs: n.mtimeMs, birthtimeMs: n.mtimeMs, readonly: true, version: n.version, blob: () => Promise.reject(fsError("EACCES", "open", path)) } : null;
            }
            const files = await source.attached(session);
            const newest = files.reduce((m, f) => Math.max(m, f.attachedMs), 0) || startedMs;
            if (path === "") return dir(newest, true, async () => ["agent", "attached", ...(kept.length ? ["system"] : [])]);
            if (path === "attached") return dir(newest, true, async () => [...new Set(files.map((f) => f.handle))]);
            const [top, handle, name, ...rest] = path.split("/");
            if (top !== "attached") return null;
            const f = files.find((g) => g.handle === handle);
            if (!f) return null;
            if (name === undefined) return dir(f.attachedMs, true, async () => [f.name]);
            if (name !== f.name) return null;
            if (rest.length) throw fsError("ENOTDIR", "stat", path);
            return { kind: "file", size: f.bytes, mtimeMs: f.attachedMs, birthtimeMs: f.attachedMs, readonly: true, version: f.sha256, blob: () => source.blob(f.key, session) };
        },
    };
}
