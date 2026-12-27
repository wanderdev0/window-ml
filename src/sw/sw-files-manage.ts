// sw-files-manage.ts — the worker's side of the person's file delete and rename, and of a run's delete under attached/: the change made by the offscreen document (files-manage-serve.ts), and the one line a live run's model reads about it (docs/spec/FILE_MANAGE.md, "A live run").

// A change with no turn live is told to nobody: the run's next turn reads the directory as it is. So nothing is stored;
// a line still queued when the worker goes is lost with the inbox it was in.

import { ensureOffscreen, isOffscreenSender } from "./sw-offscreen";
import { attachedFilesOf, bgRuns, contextNamesFile, dropFileFromMemory, dropFileFromSnapshot, hydrationDone, runInboxes } from "./sw-runs";
import { judgedNow, filesHideEntries, judgeFilesEdit, policiesReady, saidLabel, type FilesEditFacts } from "./sw-policies";
import { policyNow } from "../readonly-exec/policy-time";
import { runCovered } from "./run-covered";
import { maskedReason, recordRunLog } from "./sw-run-log";
import { closeFileDelete, fileDeletesReady, openFileDelete, openFileDeletes, withoutFile, type FileDelete } from "./sw-file-deletes";
import { savedOrHeldFiles } from "./sw-python";
import type { FilesEditFile } from "./files-edit-breadth";
import { resolveHidden } from "../files-hide";
import { sessionFakeForms } from "./sw-fake-key";
import { pathHiddenNow } from "./sw-files-hide";
import { maskName } from "../secret-mask";
import { deletedRecord, type FilePointer } from "../pointers/file-pointer";
import { releaseFileKeys, valueTimes } from "./sw-values";
import { recordHousekeeping } from "./sw-housekeeping";
import type { SessionStore } from "../session/session-store";
import { quotedPath } from "../python/files-reader";
export { attachedOpRefusal } from "../session/files-manage";
import { isAttachedFilePath, MANAGE_SENTENCE, type FilesDeleted, type ManageAnswer, type ManageFail } from "../session/files-manage";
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
 * @param path a shown path under `agent/`, or one attachment, `attached/<handle>/<name>`
 * @param deps how to reach the offscreen document
 */
export function deleteSessionFile(hash: string, path: string, deps: ManageRelayDeps = defaultDeps): Promise<ManageAnswer<FilesDeleted>> {
    if (isAttachedFilePath(path)) return deleteAttachedFile(hash, path);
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

const deleting = new Set<string>();   // state: plumbing — the attached files whose delete is being asked now, `<session>/<id>`

/**
 * Delete one attached file for the person (FILE_MANAGE.md, "The order of a delete"). Answers once the journal holds the
 * delete and no reader finds the file; a stored copy or bytes that could not follow are left to the next worker start.
 * @param hash the session, as the command handler resolved it
 * @param path `attached/<handle>/<name>`, the name as stored or as a listing shows it
 */
async function deleteAttachedFile(hash: string, path: string): Promise<ManageAnswer<FilesDeleted>> {
    const [, handle, name] = path.split("/");
    const key = `${hash}/${handle}`;
    // The second of two asked at once finds the file gone, as one asked a moment later does.
    if (deleting.has(key)) return { fail: "not-found", message: MANAGE_SENTENCE.missing };
    deleting.add(key);
    try { return await deleteOneAttached(hash, handle!, name!); } finally { deleting.delete(key); }
}

/** {@link deleteAttachedFile}, once no other delete of the file is under way. */
async function deleteOneAttached(hash: string, handle: string, name: string): Promise<ManageAnswer<FilesDeleted>> {
    const f = (await savedOrHeldFiles(hash)).find((x) => x.id === handle);
    if (!f) return { fail: "not-found", message: MANAGE_SENTENCE.missing };
    const forms = await sessionFakeForms(hash).catch(() => null);
    const shown = forms ? maskName(f.name, forms) : null;
    if (name !== f.name && name !== shown) return { fail: "not-found", message: MANAGE_SENTENCE.missing };
    const hidden = await pathHiddenNow(hash, `/files/attached/${f.id}/${f.name}`);
    const entry: FileDelete = { session: hash, record: deletedRecord(f, Date.now()), keys: [...new Set([f.data, f.doc])] };
    try { await openFileDelete(entry, () => dropFileFromMemory(hash, entry.record)); }
    catch { return { fail: "unavailable", message: MANAGE_SENTENCE.unavailable }; }
    // By the name a listing shows, or to nobody: never by one that may hold a secret.
    if (shown !== null) tellPersonChange(hash, { change: "delete", path: `attached/${f.id}/${shown}`, folder: false });
    await finishFileDelete(entry).catch(() => { /* the entry stays open: the next worker start carries on */ });
    return { ok: { files: 1, folders: 0, hidden: hidden ? 1 : 0 } };
}

/** Why a run's change under `attached/` was refused. */
type RunRefusal = { fail: "forbidden" | "not-found" | "unavailable"; message: string };

/** Thrown out of the journal's write by the second judgement. */
class RunDeleteRefused extends Error { constructor(readonly refusal: RunRefusal) { super(refusal.message); } }

/** One attached file as a run's delete finds it now: the stored file, its name as the model is shown it, and the facts a rule reads. */
interface RunDeleteTarget { file: FilePointer; shown: string; covered: boolean; facts: FilesEditFacts }

/**
 * Read what a run's delete of `attached/<handle>/<name>` is judged on. A hidden file, one that is not there and a name
 * that is not its own answer alike, so no refusal tells that a hidden file exists.
 */
async function runDeleteTarget(runId: string, handle: string, name: string): Promise<RunDeleteTarget | RunRefusal> {
    const missing: RunRefusal = { fail: "not-found", message: MANAGE_SENTENCE.missing };
    await policiesReady;
    await hydrationDone.catch(() => {});
    const file = (await savedOrHeldFiles(runId)).find((x) => x.id === handle);
    if (!file) return missing;
    const forms = await sessionFakeForms(runId).catch(() => null);
    // What a rule compares and a refusal says is the name the model is shown; one that cannot be told is judged by nobody.
    if (!forms) return { fail: "unavailable", message: MANAGE_SENTENCE.unavailable };
    const shown = maskName(file.name, forms);
    if (name !== file.name && name !== shown) return missing;
    if (await pathHiddenNow(runId, `/files/attached/${file.id}`) || await pathHiddenNow(runId, `/files/attached/${file.id}/${file.name}`)) return missing;
    const times = await valueTimes(file.data);
    const doc = file.doc !== file.data ? await valueTimes(file.doc) : null;
    const covered = await runCovered(runId, bgRuns.get(runId)?.tabId);
    return { file, shown, covered, facts: {
        op: "delete", path: `attached/${file.id}/${shown}`, exists: true, referenced: contextNamesFile(runId, file.id),
        attachedAt: times && policyNow(times.createdAt), size: Number.isFinite(file.bytes) ? file.bytes : null,
        lastRead: times && policyNow(Math.max(times.lastReadAt, doc?.lastReadAt ?? 0)),
    } };
}

/**
 * The files a run's `files-edit` rule could cover now, each with the facts it is judged on: for a proposal's check and its
 * card. A hidden one is left out, as every answer to the model does.
 * @param runId the run
 * @returns the files, or null when their names cannot be told now
 */
export async function filesEditFiles(runId: string): Promise<FilesEditFile[] | null> {
    const out: FilesEditFile[] = [];
    for (const f of await savedOrHeldFiles(runId)) {
        const t = await runDeleteTarget(runId, f.id, f.name);
        if (!("fail" in t)) out.push({ id: f.id, name: t.shown, facts: t.facts });
        else if (t.fail !== "not-found") return null;
    }
    return out;
}

/**
 * Whether a run's session holds an attached file its model may know of: what its `propose_policy` is offered with. Read
 * at once, at the turn's start; hiding rules that are not read yet hide every file.
 * @param runId the run
 */
export function runHoldsFile(runId: string): boolean {
    const files = attachedFilesOf(runId);
    if (!files?.length) return false;
    const entries = filesHideEntries(runId);
    return !!entries && files.some((f) => !resolveHidden(`/files/attached/${f.id}`, entries).hidden && !resolveHidden(`/files/attached/${f.id}/${f.name}`, entries).hidden);
}

/**
 * Judge a run's delete now, and log it. No await: at the commit the journal's write starts in this task.
 * @param moment which of the two judgements this is
 * @returns the refusal, or null when a grant allows it
 */
function refuseRunDelete(runId: string, t: RunDeleteTarget, deleted: number, moment: "call" | "commit"): RunRefusal | null {
    const j = judgeFilesEdit(runId, t.facts), by = j.by === "builtin" ? undefined : j.by;
    const allowed = j.decision === "allow" && !t.covered;
    const at = { tool: "files-edit", file: t.file.id, moment };   // the file's id, never its name
    for (const b of j.broken) recordRunLog(runId, { level: "warn", subsystem: "policy", kind: "broken", reason: maskedReason(b.reason), detail: { policy: b.policy.id, ...at } });
    recordRunLog(runId, { subsystem: "policy", kind: allowed ? "allow" : "deny", ...(t.covered ? { reason: "privacy" } : by ? {} : { reason: "no-grant" }),
        detail: { ...(by ? { policy: by.id, label: saidLabel(by.label), scope: by.scope } : {}), ...judgedNow(j), ...at } });
    if (allowed) return null;
    const before = deleted > 0 ? ` This call had already deleted ${deleted} attached file${deleted === 1 ? "" : "s"}.` : "";
    return { fail: "forbidden", message: `No grant allows delete on ${quotedPath(`/files/${t.facts.path}`)} now; attached/ is otherwise read-only.${before}` };
}

/**
 * Delete one attached file for a run, when its `files-edit` grant allows it (FILE_MANAGE.md, "The `files-edit`
 * consumer"). Every caller's delete ends here. Judged twice: when asked, and in the task that starts the journal's
 * write, over facts and rules read again. After it, the delete is the person's own, step for step.
 * @param runId the run, from the worker's own record of the call
 * @param path `attached/<handle>/<name>`, as the reader names it: in its one form, with no `/files/`
 * @param call how many attached files the same call has deleted already, which a refusal says
 */
export async function deleteAttachedForRun(runId: string, path: string, call: { deleted: number }): Promise<{ ok: FilesDeleted } | RunRefusal> {
    if (!isAttachedFilePath(path)) return { fail: "not-found", message: MANAGE_SENTENCE.missing };
    const [, handle, name] = path.split("/") as [string, string, string];
    const key = `${runId}/${handle}`;
    if (deleting.has(key)) return { fail: "not-found", message: MANAGE_SENTENCE.missing };
    deleting.add(key);
    try {
        const t = await runDeleteTarget(runId, handle, name);
        if ("fail" in t) return t;
        const no = refuseRunDelete(runId, t, call.deleted, "call");
        if (no) return no;
        const entry: FileDelete = { session: runId, record: deletedRecord(t.file, Date.now(), "run"), keys: [...new Set([t.file.data, t.file.doc])] };
        try {
            await openFileDelete(entry, () => dropFileFromMemory(runId, entry.record), async () => {
                const again = await runDeleteTarget(runId, handle, name);
                return () => {
                    const refused = "fail" in again ? again : refuseRunDelete(runId, again, call.deleted, "commit");
                    if (refused) throw new RunDeleteRefused(refused);
                };
            });
        } catch (e) {
            return e instanceof RunDeleteRefused ? e.refusal : { fail: "unavailable", message: MANAGE_SENTENCE.unavailable };
        }
        await finishFileDelete(entry).catch(() => { /* the entry stays open: the next worker start carries on */ });
        return { ok: { files: 1, folders: 0, hidden: 0 } };
    } finally { deleting.delete(key); }
}

/**
 * FILES_RUN_DELETE: the offscreen document's reader asks to delete an attached file for the run whose channel it is.
 * @param message `{ session, path, deleted }`
 * @param sender who sent it: only the offscreen document is served
 */
export async function filesRunDelete(message: any, sender: chrome.runtime.MessageSender): Promise<{ ok: FilesDeleted } | RunRefusal> {
    const { session, path, deleted } = message ?? {};
    if (!isOffscreenSender(sender) || typeof session !== "string" || !session || typeof path !== "string" || !count(deleted))
        return { fail: "unavailable", message: MANAGE_SENTENCE.unavailable };
    return deleteAttachedForRun(session, path, { deleted });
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
