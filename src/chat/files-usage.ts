// files-usage.ts — what a session's files take, summed from `files.list` pages: the arithmetic of the summary page's Files tab.
//
// It reads only the listings the files panel reads, of `attached/` and `agent/` alone: a folder on disk is never walked.
// A sum that could not read everything says so (`partial`), and one that could read nothing is null, never 0.

import type { CommandResult, FileListEntry } from "../session/session-host";
import { join, rowLabel } from "./files-rows";

/** The two folders of a session's own files, the ones walked. */
export const VIRTUAL_TOPS = ["attached", "agent"] as const;
/** One of {@link VIRTUAL_TOPS}. */
export type VirtualTop = (typeof VIRTUAL_TOPS)[number];

/** The most listings one walk asks for: a runtime is untrusted, and a session's tree is rarely past a few dozen folders. */
export const WALK_LISTINGS_MAX = 200;

/** The share of the limit, in percent, from which the storage bar shows the run-made files as nearly filling it. */
export const NEARLY_FULL_PERCENT = 90;

/** Whether `bytes` are {@link NEARLY_FULL_PERCENT} of `quota` or more; whole numbers are compared, so the boundary is exact. */
export const nearlyFull = (bytes: number, quota: number): boolean => bytes * 100 >= quota * NEARLY_FULL_PERCENT;

/** One file found: its shown path, the name its row shows, its folder as the rows write it, and its size. */
export interface VirtualFile { path: string; name: string; folder: string; size: number }

/** What one top folder holds. `partial`: something under it was not read, so both figures are lower bounds. */
export interface TopSum { files: number; bytes: number; partial: boolean }

/** A walk's answer: each top folder's sum, or null where its first listing failed. */
export interface VirtualWalk { attached: TopSum | null; agent: TopSum | null }

/** Lists one page of one directory of the session's files. */
export type ListPage = (path: string, cursor?: string) => Promise<CommandResult<"files.list">>;

/**
 * Sum the files under `attached/` and `agent/`. A handle folder that the listing gives with its one file (`only`) is not
 * listed again.
 * @param list lists one page
 * @param onFile told each file found
 * @param live once false, nothing more is asked and the answer is to be dropped
 */
export async function walkVirtual(list: ListPage, onFile?: (f: VirtualFile) => void, live: () => boolean = () => true): Promise<VirtualWalk> {
    let asks = WALK_LISTINGS_MAX;
    const walkTop = async (top: VirtualTop): Promise<TopSum | null> => {
        const sum: TopSum = { files: 0, bytes: 0, partial: false };
        const queue: { path: string; folder: string }[] = [{ path: top, folder: top }];
        const add = (dir: string, folder: string, e: FileListEntry) => {
            const size = Number.isFinite(e.size) && e.size > 0 ? e.size : 0;
            sum.files++;
            sum.bytes += size;
            onFile?.({ path: join(dir, e.name), name: rowLabel(e), folder, size });
        };
        for (let at = 0; at < queue.length; at++) {
            const dir = queue[at]!;
            const entries: FileListEntry[] = [];
            let cursor: string | undefined;
            do {
                if (asks <= 0) { sum.partial = true; break; }
                asks--;
                const r = await list(dir.path, cursor);
                if (!live()) return null;
                if (!r.ok) {
                    // No such folder at the top is a session that has none: nothing, not an unknown.
                    if (at === 0 && cursor === undefined) return r.error.code === "not-found" ? sum : null;
                    sum.partial = true;
                    break;
                }
                entries.push(...r.data.entries);
                cursor = r.data.next;
            } while (cursor);
            const names = new Map<string, number>();
            for (const e of entries) names.set(e.name, (names.get(e.name) ?? 0) + 1);
            for (const e of entries) {
                if (e.kind === "file") add(dir.path, dir.folder, e);
                else if (e.only) add(join(dir.path, e.name), join(dir.folder, rowLabel(e)), e.only);
                // Two folders that share a shown name cannot be listed: the runtime refuses the path.
                else if (names.get(e.name)! > 1) sum.partial = true;
                else queue.push({ path: join(dir.path, e.name), folder: join(dir.folder, rowLabel(e)) });
            }
        }
        return sum;
    };
    // `agent/` first: it is what the limit counts, so it has the listings it needs before `attached/` takes any.
    const agent = await walkTop("agent");
    const attached = await walkTop("attached");
    return { attached, agent };
}

/** The `n` largest files, biggest first; equal sizes by path, so the order does not change between two readings. */
export function largestFiles(files: readonly VirtualFile[], n = 10): VirtualFile[] {
    return [...files].sort((a, b) => b.size - a.size || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, n);
}

/**
 * How many files were attached and how many runs made: the root listing's count where the runtime gives one, else what a
 * walk that read everything found, else null (not known).
 */
export function fileCounts(count: { attached: number; agent?: number } | undefined, walk: VirtualWalk | null): { attached: number | null; agent: number | null } {
    const walked = (s: TopSum | null | undefined) => (s && !s.partial ? s.files : null);
    return { attached: count?.attached ?? walked(walk?.attached), agent: count?.agent ?? walked(walk?.agent) };
}
