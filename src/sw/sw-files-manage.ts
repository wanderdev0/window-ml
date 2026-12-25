// sw-files-manage.ts — the worker's side of the person's file delete and rename: the change made by the offscreen document (files-manage-serve.ts), and the one line a live run's model reads about it (docs/spec/FILE_MANAGE.md, "A live run").

// A change with no turn live is told to nobody: the run's next turn reads the directory as it is. So nothing is stored;
// a line still queued when the worker goes is lost with the inbox it was in.

import { ensureOffscreen } from "./sw-offscreen";
import { dropFileFromMemory, dropFileFromSnapshot, hydrationDone, runInboxes } from "./sw-runs";
import { closeFileDelete, fileDeletesReady, openFileDeletes, withoutFile, type FileDelete } from "./sw-file-deletes";
import { releaseFileKeys } from "./sw-values";
import { recordHousekeeping } from "./sw-housekeeping";
import type { SessionStore } from "../session/session-store";
import { quotedPath } from "../python/files-reader";
import { MANAGE_SENTENCE, type FilesDeleted, type ManageAnswer, type ManageFail } from "../session/files-manage";
import type { ManageServed, PersonChange } from "../session/files-manage-serve";

/** The most changes one line names; the rest are counted. */
export const PERSON_CHANGES_NAMED_MAX = 10;
/** The most characters one quoted path takes in the line, its count of a cut path included. */
export const PERSON_CHANGE_PATH_MAX = 120;
/** The most characters the whole line can take: ten renames of two paths at their longest, the words around them and a count. */
export const PERSON_CHANGES_LINE_MAX = 2700;

/** How the worker reaches the offscreen document; replaced in tests. */
export interface ManageRelayDeps { send: (msg: unknown) => Promise<unknown> }
const defaultDeps: ManageRelayDeps = { send: async (msg) => { await ensureOffscreen(); return chrome.runtime.sendMessage(msg); } };

/**
 * One change as the line says it, its paths quoted and cut.
 * @param c what the person did, by the names a listing shows
 */
export function personChangeWords(c: PersonChange): string {
    const q = (p: string): string => quotedPath(`/files/${p}`, PERSON_CHANGE_PATH_MAX);
    if (c.change === "rename") return `renamed ${q(c.from)} to ${q(c.to)}`;
    return c.folder ? `deleted the folder ${q(c.path)} and everything in it` : `deleted ${q(c.path)}`;
}

/**
 * The line a live run's model reads for what the person did to its files, in the order it happened.
 * @param said the first changes' words, at most {@link PERSON_CHANGES_NAMED_MAX}
 * @param count how many changes there were in all
 */
export function personChangesLine(said: readonly string[], count: number): string {
    if (count === 1) return `[files: the person ${said[0]}.]`;
    const more = count - said.length;
    return `[files: the person made ${count} changes: ${said.join("; ")}${more > 0 ? `; and ${more} more` : ""}.]`;
}

/**
 * Tell the session's live turn of one change: one inbox item however many changes come before its next step. Each change
 * is put into words once, as it arrives, and one past the cap only counted: a person may delete thousands of files.
 * @param runId the session's run
 * @param change what the person did, by the names a listing shows
 */
export function tellPersonChange(runId: string, change: PersonChange): void {
    const queue = runInboxes.get(runId)?.queue;
    if (!queue) return;
    const at = queue.findIndex((it) => it.person);
    const before = at >= 0 ? queue[at]!.person! : { said: [], count: 0 };
    const person = { said: before.said.length < PERSON_CHANGES_NAMED_MAX ? [...before.said, personChangeWords(change)] : before.said, count: before.count + 1 };
    const item = { text: personChangesLine(person.said, person.count), notice: "files" as const, person };
    if (at >= 0) queue[at] = item; else queue.push(item);
}

const FAILS: ReadonlySet<string> = new Set<ManageFail>(["invalid", "not-found", "conflict", "forbidden", "unsupported", "unavailable"]);
const SENTENCES: ReadonlySet<unknown> = new Set(Object.values(MANAGE_SENTENCE));

/** A refusal as a client may read it: one of the commands' own kinds, with one of their fixed sentences and no other text. */
function manageRefusal(r: { fail?: unknown; message?: unknown } | null | undefined): { fail: ManageFail; message: string } {
    if (!r || typeof r.fail !== "string" || !FAILS.has(r.fail) || !SENTENCES.has(r.message)) return { fail: "unavailable", message: MANAGE_SENTENCE.unavailable };
    return { fail: r.fail as ManageFail, message: r.message as string };
}

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Ask the offscreen document for one change and, once it landed, tell the live turn. */
async function change<T>(hash: string, msg: Record<string, unknown>, take: (ok: any) => T | null, deps: ManageRelayDeps): Promise<ManageAnswer<T>> {
    const r = await deps.send({ ...msg, session: hash }) as ManageServed<T> | null | undefined;
    if (!r || typeof r !== "object" || !("ok" in r)) return manageRefusal(r);
    if (r.told) tellPersonChange(hash, r.told);
    const ok = take(r.ok);
    return ok === null ? manageRefusal(null) : { ok };
}

/**
 * Delete one file or folder of a session, for the person.
 * @param hash the session, as the command handler resolved it
 * @param path a shown path under `agent/`
 * @param deps how to reach the offscreen document
 */
export function deleteSessionFile(hash: string, path: string, deps: ManageRelayDeps = defaultDeps): Promise<ManageAnswer<FilesDeleted>> {
    return change(hash, { type: "FILES_DELETE", path }, (o) => o && count(o.files) && count(o.folders) && count(o.hidden) ? { files: o.files, folders: o.folders, hidden: o.hidden } : null, deps);
}

/**
 * Rename or move one file or folder of a session, for the person, never onto something that is there.
 * @param hash the session, as the command handler resolved it
 * @param from a shown path under `agent/`
 * @param to the new path, under `agent/`
 * @param deps how to reach the offscreen document
 */
export function renameSessionFile(hash: string, from: string, to: string, deps: ManageRelayDeps = defaultDeps): Promise<ManageAnswer<Record<string, never>>> {
    return change(hash, { type: "FILES_RENAME", from, to }, () => ({}), deps);
}

let saved: Pick<SessionStore, "rewritePayload"> | null = null;   // state: plumbing — the session store, given once by sw-sessions.ts, which imports this module

/** Give this module the session store, whose saved payloads a delete rewrites. */
export function setFileDeleteStore(store: Pick<SessionStore, "rewritePayload"> | null): void { saved = store; }

/**
 * Carry an open delete to its end (FILE_MANAGE.md, "The order of a delete", steps 2 to 4). Doing it twice changes nothing
 * more. Rejects, with the entry still open for the next worker start, when a stored copy or the bytes could not follow.
 * @param entry the delete, already in the journal
 */
export async function finishFileDelete(entry: FileDelete): Promise<void> {
    const { session, record, keys } = entry;
    dropFileFromMemory(session, record);
    await dropFileFromSnapshot(session, record);
    await saved?.rewritePayload(session, (p) => withoutFile(p, record));
    await releaseFileKeys(session, keys);
    await closeFileDelete(entry);
}

/** At worker start: finish the deletes the last worker left open, one after another, each with its housekeeping line. */
export async function finishOpenFileDeletes(): Promise<void> {
    await hydrationDone;
    if (!(await fileDeletesReady())) return;
    for (const entry of openFileDeletes()) {
        const done = await finishFileDelete(entry).then(() => true, () => false);
        // The session and the file's id, never its name.
        recordHousekeeping({ subsystem: "files", kind: "delete-resumed", key: entry.session, detail: { file: entry.record.id, outcome: done ? "finished" : "still-open" } });
    }
}
