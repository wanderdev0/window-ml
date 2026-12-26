// sw-js-names.ts — the worker's record of the names each run's execs left, kept in session storage per run.

// One key per run (`ml_js_names:<runId>`), so an evicted worker still knows what the isolated world holds: the live values
// are in the page's process and outlive the worker (docs/spec/ONE_EXECUTOR.md section 9, "The record"). It holds no value;
// the copies read-only execs read are beside it (`ml_js_copies:<runId>`), written and read in the same storage call, so
// the two are always of one moment. A caller judges privacy first (`runCovered`): a covered run's are not read for it.

import { defineState } from "../state-registry";
import { onSessionRelease } from "./sw-runs";
import { emptyRecord, readRecord, type NamesRecord } from "./js-names-plan";
import { CopyShelf, readCopies, type Copies } from "./js-names-copies";

/** A run's record and its copies. */
interface Held { record: NamesRecord; copies: Copies }

const records = new Map<string, Held>();   // state: cache — read back from `ml_js_names:<runId>` and `ml_js_copies:<runId>` when absent
let sizes: Promise<Record<string, number>> | undefined;   // state: cache — read back from `ml_js_copy_sizes` when absent
const chains = new Map<string, Promise<unknown>>();   // state: plumbing — one read-change-write at a time per run
defineState({
    id: "run.jsNames", scope: "run", realm: "worker", audience: "human", lostOn: ["browser-restart"],
    describe: "The top-level names the run's JavaScript execs left for later ones: each one's kind and the step that last wrote it, the isolated world they live in, and the names that went, with why. No values. Kept in session storage (`ml_js_names:<runId>`).",
    read: ({ runId }) => (runId ? records.get(runId)?.record : undefined),
});
defineState({
    id: "run.jsCopies", scope: "run", realm: "worker", audience: "human", lostOn: ["browser-restart"],
    describe: "The copies of the run's kept JavaScript names that read-only execs read: each name and the bytes its copy takes. Kept in session storage (`ml_js_copies:<runId>`, and every run's total in `ml_js_copy_sizes`).",
    read: ({ runId }) => { const c = runId ? records.get(runId)?.copies : undefined; return c && Object.fromEntries(Object.entries(c).map(([n, h]) => [n, h.bytes])); },
});
const KEY = (runId: string): string => `ml_js_names:${runId}`;
const COPIES = (runId: string): string => `ml_js_copies:${runId}`;
const SIZES = "ml_js_copy_sizes";

/** The bytes each run's copies take, for the bound on them all. One object, changed in place. */
const copySizes = (): Promise<Record<string, number>> => (sizes ??= (async () => {
    try { return Object.assign(Object.create(null), (await chrome.storage.session.get(SIZES))?.[SIZES]); } catch { return Object.create(null); }
})());

const held = async (runId: string): Promise<Held> => {
    const mem = records.get(runId);
    if (mem) return mem;
    let stored: Record<string, unknown> | undefined;
    try { stored = await chrome.storage.session.get([KEY(runId), COPIES(runId)]); } catch { return { record: emptyRecord(), copies: {} }; }
    const now = records.get(runId);
    if (now) return now;
    const h = { record: readRecord(stored?.[KEY(runId)]), copies: readCopies(stored?.[COPIES(runId)]) };
    if (stored?.[KEY(runId)] !== undefined) records.set(runId, h);
    return h;
};

/** The run's record: memory, else the stored one, else a record of nothing. */
export const jsNames = async (runId: string): Promise<NamesRecord> => (await held(runId)).record;

/** The run's key to its names in the isolated world, made at the first call. */
export async function jsNamesKey(runId: string): Promise<string> {
    const r = await changeJsNames(runId, (now) => (now.key ? now : { ...now, key: Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("") }));
    return r.key!;
}

/** The copies of the run's names, of the same moment as the record read beside it. */
export const jsNameCopies = async (runId: string): Promise<Copies> => (await held(runId)).copies;

/**
 * Change a run's record, after every change asked for before it.
 * @param runId the run
 * @param change the new record from the current one; the same object, with the shelf untouched, writes nothing. A copy whose
 *   name the new record lacks goes with it.
 */
export function changeJsNames(runId: string, change: (r: NamesRecord, copies: CopyShelf) => NamesRecord): Promise<NamesRecord> {
    const next = (chains.get(runId) ?? Promise.resolve()).then(async () => {
        const all = await copySizes(), before = await held(runId);
        const shelf = new CopyShelf(before.copies, Object.entries(all).reduce((n, [run, b]) => (run === runId ? n : n + b), 0));
        const after = change(before.record, shelf);
        shelf.keepOnly(after.names);
        if (after === before.record && !shelf.changed) return after;
        records.set(runId, { record: after, copies: shelf.copies });
        const write: Record<string, unknown> = { [KEY(runId)]: after };
        if (shelf.changed) {
            if (shelf.bytes) all[runId] = shelf.bytes; else delete all[runId];
            Object.assign(write, { [COPIES(runId)]: shelf.copies, [SIZES]: { ...all } });
        }
        // Memory still holds it when the write fails.
        await Promise.resolve(chrome.storage.session.set(write)).catch(() => {});
        return after;
    });
    const settled = next.catch(() => {}).finally(() => { if (chains.get(runId) === settled) chains.delete(runId); });
    chains.set(runId, settled);
    return next;
}

/** Forget a run's names: it was released or deleted. After every change asked for before. */
export function dropJsNames(runId: string): Promise<void> {
    const next = (chains.get(runId) ?? Promise.resolve()).then(async () => {
        const all = await copySizes(), had = runId in all;
        records.delete(runId);
        delete all[runId];
        await Promise.resolve(chrome.storage.session.remove([KEY(runId), COPIES(runId)])).catch(() => {});
        if (had) await Promise.resolve(chrome.storage.session.set({ [SIZES]: { ...all } })).catch(() => {});
    });
    const settled = next.catch(() => {}).finally(() => { if (chains.get(runId) === settled) chains.delete(runId); });
    chains.set(runId, settled);
    return next;
}

onSessionRelease((runId) => { void dropJsNames(runId); });
