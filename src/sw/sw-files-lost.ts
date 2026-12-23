// sw-files-lost.ts — the line a run's model reads when a file it was writing was discarded unsaved: parked per run, read once.

// The offscreen document discards a file still open when the channel it came over ends (FILE_ATTACHMENTS.md, "A worker
// evicted mid-file") and says so (FILES_LOST, sw-python.ts `filesLost`). The masked path is parked here in session storage,
// so an evicted worker does not lose it, and the run's model reads one line naming every parked path: at the next step of a
// live turn (the run inbox), else at the start of the run's next turn. The parked entries leave storage once the run's
// snapshot holds the line (the step's checkpoint), never at the drain: a worker evicted during that step's model call
// resumes from the snapshot before, and reads the line again. Only a worker-built run's turn reads it: a run a page hosts
// has no worker inbox.

import { runInboxes } from "./sw-runs";
import { defineState } from "../state-registry";
import { quotedPath } from "../python/files-reader";

/** One discarded write as parked: its path as a listing shows it (secrets masked, under `/files/`), cut to
 *  {@link FILES_LOST_PATH_KEPT} characters, how many characters the whole path has, and when. */
export interface LostEntry { path: string; chars: number; at: number }

/** The most characters of a path parked: more than the line ever shows of one. */
export const FILES_LOST_PATH_KEPT = 256;

/** The most discarded writes parked for one run; past it, the oldest go. */
export const FILES_LOST_PARKED_MAX = 50;
/** The most paths the line names; the rest are counted. */
export const FILES_LOST_NAMED_MAX = 10;
/** The most characters one quoted path takes in the line, its count of a cut path included. */
export const FILES_LOST_PATH_MAX = 120;

const KEY = (runId: string): string => `ml_files_lost:${runId}`;

defineState({
    id: "run.filesLost", scope: "run", realm: "worker", audience: "model", lostOn: ["browser-restart"],
    describe: "Files the run was writing that were discarded unsaved (the code writing them lost its connection first), each path as a listing shows it, at most 50: kept in session storage (`ml_files_lost:<runId>`) until the run's snapshot holds the line naming them, and removed with the session when it is deleted or archived.",
    read: async ({ runId }) => (runId ? (await stored(runId)).map((e) => e.path) : undefined),
});

/** Each run's storage work, one after another, so a park and a removal never read the same list. */
const queues = new Map<string, Promise<unknown>>();   // state: plumbing — serialises one run's read-modify-writes

/**
 * Run `fn` after the run's earlier storage work.
 * @param runId the run
 * @param fn the work
 */
function serial<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const next = (queues.get(runId) ?? Promise.resolve()).then(fn, fn);
    const held = next.catch(() => undefined);
    queues.set(runId, held);
    void held.then(() => { if (queues.get(runId) === held) queues.delete(runId); });
    return next;
}

/**
 * A run's parked entries, as storage holds them; anything malformed is dropped.
 * @param runId the run
 */
async function stored(runId: string): Promise<LostEntry[]> {
    let v: unknown;
    try { v = (await chrome.storage.session.get(KEY(runId)))?.[KEY(runId)]; } catch { return []; }
    return Array.isArray(v) ? v.filter((e): e is LostEntry => !!e && typeof e.path === "string" && Number.isSafeInteger(e.chars) && typeof e.at === "number") : [];
}

/**
 * Write a run's parked entries, or remove its key when none are left.
 * @param runId the run
 * @param list the entries
 */
async function write(runId: string, list: LostEntry[]): Promise<void> {
    try { await (list.length ? chrome.storage.session.set({ [KEY(runId)]: list }) : chrome.storage.session.remove(KEY(runId))); } catch { /* no storage: nothing parked */ }
}

/**
 * A discarded write to park: its masked path, cut to what is kept, with the whole path's length.
 * @param path the path under `/files/` as a listing shows it (`agent/…`)
 * @param at when it was discarded
 */
export function lostEntry(path: string, at: number): LostEntry {
    const chars = [...path];
    return { path: chars.slice(0, FILES_LOST_PATH_KEPT).join(""), chars: chars.length, at };
}

/**
 * The line the model reads for the discarded writes, naming each path once, as a listing shows it.
 * @param entries the parked entries, oldest first
 */
export function filesLostLine(entries: Pick<LostEntry, "path" | "chars">[]): string {
    const seen = new Set<string>();
    const named = entries.filter((e) => !seen.has(e.path) && !!seen.add(e.path));
    const q = (e: Pick<LostEntry, "path" | "chars">): string => quotedPath(`/files/${e.path}`, FILES_LOST_PATH_MAX, "/files/".length + e.chars);
    if (named.length === 1) return `[files: ${q(named[0])} was not saved: it was opened for writing and never closed. Nothing of that write was kept.]`;
    const shown = named.slice(0, FILES_LOST_NAMED_MAX).map(q).join(", ");
    const more = named.length > FILES_LOST_NAMED_MAX ? `, and ${named.length - FILES_LOST_NAMED_MAX} more` : "";
    return `[files: ${named.length} files were not saved: each was opened for writing and never closed. Nothing of those writes was kept: ${shown}${more}.]`;
}

/**
 * Put the run's parked entries before its model as one inbox item, replacing the item an earlier park queued this turn.
 * An entry a drained line already named is left out: storage holds it until the write that stores the line lands.
 * Nothing happens with no live turn: the next turn's {@link openFilesLost} queues them.
 * @param runId the run
 * @param parkedNow every parked entry
 */
function queueLine(runId: string, parkedNow: LostEntry[]): void {
    const inbox = runInboxes.get(runId);
    const read = new Set([...(drained.get(runId) ?? []), ...(leaving.get(runId) ?? [])].map(entryKey));
    const list = parkedNow.filter((e) => !read.has(entryKey(e)));
    if (!inbox || !list.length) return;
    const item = { text: filesLostLine(list), notice: "files" as const, lost: list };
    const at = inbox.queue.findIndex((it) => it.notice === "files" && !it.person);   // the person's changes are another line
    if (at >= 0) inbox.queue[at] = item; else inbox.queue.push(item);
}

/**
 * A discarded write, its path already masked: park it, and queue the line now if a turn is live.
 * @param runId the run (the files session)
 * @param entry the path as a listing shows it, and when
 */
export function parkFilesLost(runId: string, entry: LostEntry): Promise<void> {
    return serial(runId, async () => {
        const list = [...(await stored(runId)).filter((e) => e.path !== entry.path), entry].sort((a, b) => a.at - b.at).slice(-FILES_LOST_PARKED_MAX);
        await write(runId, list);
        queueLine(runId, list);
    });
}

/**
 * A turn starts: queue the line for what was parked while no turn ran. Call after the turn's inbox exists.
 * @param runId the run
 */
export function openFilesLost(runId: string): Promise<void> {
    return serial(runId, async () => { queueLine(runId, await stored(runId)); });
}

/** The entries each run's drained line named, not yet held by a snapshot: removed from storage at the next checkpoint. */
const drained = new Map<string, LostEntry[]>();   // state: plumbing — lost with the worker, which leaves the entries parked

/** The entries each run's stored line named, whose removal from storage is waiting on that write: named by no new line. */
const leaving = new Map<string, LostEntry[]>();   // state: plumbing — lost with the worker, which leaves the entries parked

/** One entry's identity: a path parked again later is another entry. */
const entryKey = (e: LostEntry): string => `${e.at}\u0000${e.path}`;

/**
 * A step drained the line: the entries it named leave storage at the step's checkpoint ({@link filesLostHeld}), not now.
 * @param runId the run
 * @param read the entries the line named
 */
export function filesLostDrained(runId: string, read: LostEntry[]): void {
    drained.set(runId, [...(drained.get(runId) ?? []), ...read]);
}

/**
 * The run's snapshot now holds the drained line: the entries it named leave storage. One parked since stays for the next step.
 * @param runId the run
 * @param written the write that stores the line, awaited first so the entries never leave before it: the snapshot's, or
 *   a function that starts one, called only when a drained line is waiting (a finished turn's history flush)
 */
export function filesLostHeld(runId: string, written?: Promise<unknown> | (() => Promise<unknown> | undefined)): Promise<void> {
    const read = drained.get(runId);
    if (!read?.length) return Promise.resolve();
    drained.delete(runId);
    leaving.set(runId, [...(leaving.get(runId) ?? []), ...read]);
    return Promise.resolve().then(() => (typeof written === "function" ? written() : written)).catch(() => undefined).then(() => filesLostRead(runId, read));
}

/**
 * The turn failed and kept no history: the entries its drained line named stay parked, and the next turn reads the line again.
 * @param runId the run
 */
export function filesLostKept(runId: string): void {
    drained.delete(runId);
}

/**
 * Remove the entries a line named from storage.
 * @param runId the run
 * @param read the entries the line named
 */
function filesLostRead(runId: string, read: LostEntry[]): Promise<void> {
    return serial(runId, async () => {
        const gone = new Set(read.map(entryKey));
        await write(runId, (await stored(runId)).filter((e) => !gone.has(entryKey(e))));
        const still = (leaving.get(runId) ?? []).filter((e) => !gone.has(entryKey(e)));
        if (still.length) leaving.set(runId, still); else leaving.delete(runId);
    });
}

/**
 * The session was deleted or archived: nothing of its parked entries stays.
 * @param runId the run
 */
export function forgetFilesLost(runId: string): Promise<void> {
    drained.delete(runId);
    leaving.delete(runId);
    return serial(runId, () => write(runId, []));
}
