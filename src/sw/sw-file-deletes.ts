// sw-file-deletes.ts — the journal of attached files that were deleted: one stored entry is the delete, kept until every stored copy of the run names the file no more and its bytes are released (docs/spec/FILE_MANAGE.md, "The order of a delete").

// A run's payload is stored twice (its snapshot and the saved session), so no one write of it can be the delete. The entry
// is: written first, applied to every payload read from storage while it is open ({@link withDeletes}), and carried on
// with at the next worker start. This module holds the journal alone; the steps after it are sw-files-manage.ts.

import type { StartRunPayload } from "../contract/contract-messages";
import type { DeletedFile } from "../pointers/file-pointer";
import { defineState } from "../state-registry";

/** One delete under way: the run's session, the record that stays, and the value-store rows to release. */
export interface FileDelete { session: string; record: DeletedFile; keys: string[] }

/** The storage.local key the open entries are kept under. */
export const FILE_DELETES_KEY = "ml_file_deletes";
/** The most entries that may be open; past it a delete is refused. */
export const FILE_DELETES_MAX = 100;

const open: FileDelete[] = [];
/** Entries this worker finished: a payload read from storage before one of them, and put in memory after it, still names the file. */
const finished: FileDelete[] = [];   // state: plumbing — corrects payloads this worker already read; the next worker reads them corrected
defineState({
    id: "run.file-deletes", scope: "session", realm: "worker", audience: "human", lostOn: [],
    describe: "The attached files whose delete is not finished: the record that stays and the stored bytes still to release. Kept in storage until the run's stored copies name the file no more, and gone with the session.",
    read: ({ runId }) => { const l = open.filter((e) => e.session === runId); return l.length ? l.map((e) => ({ id: e.record.id, at: e.record.at })) : undefined; },
});

const area = (): chrome.storage.StorageArea | undefined => (typeof chrome !== "undefined" ? chrome.storage?.local : undefined);

const isEntry = (e: any): e is FileDelete =>
    !!e && typeof e.session === "string" && !!e.record && typeof e.record.id === "string" && typeof e.record.name === "string" && Array.isArray(e.keys) && e.keys.every((k: unknown) => typeof k === "string");

let reading: Promise<boolean> | undefined;   // state: plumbing — the one read of the journal; made again after one that failed
/**
 * Read the journal once per worker. Awaited before a payload read from storage is handed on.
 * @returns whether the entries are known; a read that failed is tried again at the next call
 */
export function fileDeletesReady(): Promise<boolean> {
    return reading ??= (async () => {
        try {
            const got = (await area()?.get([FILE_DELETES_KEY]))?.[FILE_DELETES_KEY];
            open.splice(0, open.length, ...(Array.isArray(got) ? got.filter(isEntry) : []));
            return true;
        } catch { reading = undefined; return false; }
    })();
}

// Every write replaces the whole list, so they go one after another or two at once lose one.
let writes: Promise<unknown> = Promise.resolve();   // state: plumbing — orders this worker's writes of the journal
function write(next: (l: readonly FileDelete[]) => FileDelete[], landed?: () => void, check?: () => Promise<() => void>): Promise<void> {
    const w = writes.then(async () => {
        if (!(await fileDeletesReady())) throw new Error("the journal could not be read");
        const judge = await check?.();
        judge?.();   // no await from here to the set: what was judged is what is written
        const list = next(open), store = area();
        if (!store) throw new Error("no storage");
        await store.set({ [FILE_DELETES_KEY]: list });
        open.splice(0, open.length, ...list);
        landed?.();   // no await before it: once the write landed, no reader runs before the copies in memory follow
    });
    writes = w.catch(() => {});
    return w;
}

const same = (a: FileDelete, b: FileDelete): boolean => a.session === b.session && a.record.id === b.record.id;

/**
 * Delete a file: write its entry. Rejects, with nothing changed, when the write failed or {@link FILE_DELETES_MAX} are open.
 * @param entry the delete
 * @param landed changes the copies in memory, run in the same task as the write's answer
 * @param check run when this write's turn has come: it reads what it needs, and the function it gives, run in the task
 *  that starts the write, throws to refuse the delete
 */
export function openFileDelete(entry: FileDelete, landed: () => void, check?: () => Promise<() => void>): Promise<void> {
    return write((l) => {
        if (l.length >= FILE_DELETES_MAX) throw new Error("too many deletes are unfinished");
        return [...l.filter((e) => !same(e, entry)), entry];
    }, landed, check);
}

/** Take a finished delete out of the journal: no stored copy names the file and its bytes are released. */
export function closeFileDelete(entry: FileDelete): Promise<void> {
    return write((l) => l.filter((e) => !same(e, entry)), () => {
        finished.push(entry);
        if (finished.length > FILE_DELETES_MAX) finished.shift();
    });
}

/** The open entries, oldest first. */
export const openFileDeletes = (): FileDelete[] => [...open];

/**
 * Forget a session's entries: the session is being deleted.
 * @returns the value-store keys they named, for the caller to release
 */
export async function forgetFileDeletes(session: string): Promise<string[]> {
    await fileDeletesReady();
    for (let i = finished.length - 1; i >= 0; i--) if (finished[i]!.session === session) finished.splice(i, 1);
    const mine = open.filter((e) => e.session === session);
    if (mine.length) await write((l) => l.filter((e) => e.session !== session));
    return mine.flatMap((e) => e.keys);
}

/** A payload with one deleted file off its list and the record on it; the payload itself when it says so already. */
export function withoutFile(p: StartRunPayload, d: DeletedFile): StartRunPayload {
    const listed = p.files?.some((f) => f.id === d.id), told = p.deletedFiles?.some((x) => x.id === d.id);
    if (!listed && told) return p;
    return { ...p, ...(listed ? { files: p.files!.filter((f) => f.id !== d.id) } : {}), deletedFiles: told ? p.deletedFiles : [...(p.deletedFiles ?? []), d] };
}

/**
 * A session's payload as the deletes leave it: what every payload read from storage goes through.
 * @param session the session it is of
 * @param p the payload as stored
 */
export const withDeletes = (session: string, p: StartRunPayload): StartRunPayload =>
    [...finished, ...open].reduce((q, e) => (e.session === session ? withoutFile(q, e.record) : q), p);
