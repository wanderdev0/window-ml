// files-manage-serve.ts — the offscreen document's side of `files.delete` and `files.rename`: one person's change of a session's `/files/agent/`, one transaction of the store (docs/spec/FILE_MANAGE.md).

// The worker names the session from its own record, after session-commands.ts has refused every sender but this browser's
// own pages. A rename goes through the reader's transaction, so its hide rule and reserved names apply as they do to
// `ml.fs.rename`; a delete is the person channel's own `removeTree`, the one commit that may take a hidden file. Every
// refusal is one of MANAGE_SENTENCE's fixed sentences: a reader's own message carries the path, so none is passed on.
// A write is not timed out: an answer given before it landed would be wrong about the files.

import { isAgentPath, MANAGE_SENTENCE, type FilesDeleted, type ManageAnswer, type ManageFail } from "./files-manage";
import type { FsError } from "../python/files-reader";
import type { PersonChannel } from "./ranged-reader";

/** What the server needs: a fresh person channel, and the name a listing shows for a path (secrets masked). */
export interface FilesManageDeps {
    open: () => PersonChannel;
    /** a path relative to `/files/`, as a listing of the session shows it */
    shown: (session: string, path: string) => Promise<string>;
    /** a change of the session's files landed */
    onCommit?: (session: string) => void;
}

/** One change that landed, as the worker tells a live run of it: paths under `/files/` as a listing shows them. */
export type PersonChange =
    | { change: "delete"; path: string; folder: boolean }
    | { change: "rename"; from: string; to: string };

/** An answer with the change it made, for the worker; only the answer part goes on to the page. `told` is absent when the
 *  change landed and its shown names could not be had: it is then told to nobody, never by a stored name. */
export type ManageServed<T> = { ok: T; told?: PersonChange } | Extract<ManageAnswer<T>, { fail: unknown }>;

const refuse = (fail: ManageFail, message: string) => ({ fail, message });

/**
 * The reader's refusal as the command's, by its code and never by its text.
 * @param e what the channel rejected with
 * @param missing what an ENOENT means where it was thrown: the source, or the folder it was to land in
 */
function refusal(e: unknown, missing: "source" | "folder"): { fail: ManageFail; message: string } {
    const { code, why } = (e ?? {}) as Partial<FsError>;
    switch (code) {
        case "ENOENT": case "ENOTDIR": return refuse("not-found", missing === "source" ? MANAGE_SENTENCE.missing : MANAGE_SENTENCE.noFolder);
        case "EEXIST": return refuse("conflict", MANAGE_SENTENCE.taken);
        case "EINVAL": return refuse("invalid", why === "name" ? MANAGE_SENTENCE.name : MANAGE_SENTENCE.inside);
        case "EAGAIN": return refuse("conflict", MANAGE_SENTENCE.changed);
        case "EROFS": return refuse("invalid", MANAGE_SENTENCE.path);
        case "EACCES": return why === "reserved" ? refuse("invalid", MANAGE_SENTENCE.reserved)
            : why === "shared" ? refuse("conflict", MANAGE_SENTENCE.shared)
            : refuse("forbidden", MANAGE_SENTENCE.hidden);
        default: return refuse("unavailable", MANAGE_SENTENCE.unavailable);
    }
}

/**
 * The server for the person's file changes.
 * @param deps the channel opener, the shown name, and who hears of a commit
 */
export function filesManageServer(deps: FilesManageDeps) {
    /** Run one change on a fresh channel of the session, disposed however it ends. */
    async function onChannel<T>(session: string, fn: (ch: PersonChannel) => Promise<T>): Promise<T> {
        const ch = deps.open();
        try { ch.setSession(session); return await fn(ch); } finally { ch.dispose(); }
    }
    /** Paths as a listing shows them, or null: the change has landed, so this must not turn its answer into a failure. */
    const names = async (session: string, ...paths: string[]): Promise<string[] | null> => { try { return await Promise.all(paths.map((p) => deps.shown(session, p))); } catch { return null; } };
    const told = (session: string): void => { try { deps.onCommit?.(session); } catch { /* a listener's failure is not the commit's */ } };

    return {
        /**
         * Delete a file, or a folder and everything under it: all of it or none.
         * @param session the session's hash, as the worker resolved it
         * @param path a shown path under `agent/`
         */
        async remove(session: unknown, path: unknown): Promise<ManageServed<FilesDeleted>> {
            if (!isAgentPath(path)) return refuse("invalid", MANAGE_SENTENCE.path);
            if (typeof session !== "string" || !session) return refuse("unavailable", MANAGE_SENTENCE.unavailable);
            try {
                const { kind, ...gone } = await onChannel(session, (ch) => ch.removeTree(path));
                told(session);
                const [at] = await names(session, path) ?? [];
                return at === undefined ? { ok: gone } : { ok: gone, told: { change: "delete", path: at, folder: kind === "dir" } };
            } catch (e) { return refusal(e, "source"); }
        },

        /**
         * Rename or move a file or a folder; refused when anything is at `to`.
         * @param session the session's hash, as the worker resolved it
         * @param from a shown path under `agent/`
         * @param to the new path, under `agent/`
         */
        async rename(session: unknown, from: unknown, to: unknown): Promise<ManageServed<Record<string, never>>> {
            if (!isAgentPath(from) || !isAgentPath(to)) return refuse("invalid", MANAGE_SENTENCE.path);
            if (typeof session !== "string" || !session) return refuse("unavailable", MANAGE_SENTENCE.unavailable);
            let missing: "source" | "folder" = "source";
            try {
                await onChannel(session, async (ch) => {
                    await ch.stat(from);
                    try {
                        const txn = await ch.begin();
                        await ch.rename(from, to, txn, { noReplace: true });
                        await ch.commitTx(txn);
                    } catch (e) {
                        // An ENOENT here is the source, gone since its stat, or the folder it was to land in: ask which.
                        const gone = (e as Partial<FsError> | undefined)?.code === "ENOENT" && await ch.stat(from).then(() => false, (x: Partial<FsError>) => x.code === "ENOENT");
                        if (!gone) missing = "folder";
                        throw e;
                    }
                });
                told(session);
                const [a, b] = await names(session, from, to) ?? [];
                return a === undefined ? { ok: {} } : { ok: {}, told: { change: "rename", from: a, to: b! } };
            } catch (e) { return refusal(e, missing); }
        },
    };
}
