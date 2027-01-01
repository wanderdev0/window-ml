// sw-fs-survey.ts — `ml.fs` for one read-only script: the reads of its run's files, charged to its step budget before they are made (docs/dev/readonly-exec.md).

// The same client (ml-fs.ts) an approved exec's world holds, over the same channel (sw-fs-call.ts) to the same reader, so a
// hidden file, a mask and a missing path answer a survey as they answer an approved exec. Two things are added here: only
// the reader's READ ops ever leave, whatever the dialect let through, and each is charged first.

import { mlFs, FS_READ_OPS, ML_FS_READFILE_MAX, type FsOp } from "../ml/ml-fs";
import { fsCallFor, withDeletedSaid, type FsCallDeps } from "./sw-fs-call";
import { EXEC_FS_WRITES } from "./sw-current-mounts";
import { FS_CALL_STEPS, FS_PAGE_STEPS, FS_SPACE_STEPS, FS_BYTES_PER_STEP } from "../readonly-exec/limits";
import type { SurveyFsHost } from "../readonly-exec/policy";

const READS: ReadonlySet<string> = new Set(FS_READ_OPS);

/** The error of a read asked for after its script ended: nothing is sent. */
const ENDED = "ml.fs: the script that made this call has ended. Nothing was read.";

/** A read-only script's `ml.fs`, and its end. */
export interface SurveyFs {
    /** Handed to the dialect as `ml.fs` (policy.ts `mlFacade`). */
    host: SurveyFsHost;
    /** The script's result with the sentence for a file the person deleted, as an approved exec's has it. */
    said(result: string): string;
    /** The script ended, however it ended: its channel closes, and a read it did not wait for is refused. */
    end(): void;
}

/**
 * Bind `ml.fs`'s reads to one read-only script.
 * @param run the run, from the worker's own record of the step, never anything the script says
 * @param gate answers why nothing may be read now (the run is covered by privacy mode), or null; asked before each request
 *   and again before its answer is handed over
 * @param deps how to reach the offscreen document; replaced in tests
 */
export function surveyFs(run: string, gate: () => Promise<string | null>, deps?: FsCallDeps): SurveyFs {
    const channel = fsCallFor(run, deps);
    let over = false;
    return {
        host: (charge) => {
            /** What each open file was charged for at its open, less what has been read of it. */
            const paid = new Map<number, number>();
            /** The price of one request, taken before it is sent. A close is never refused for its price: the open paid for it. */
            const price = (op: FsOp): number => op === "close" ? 0 : op === "opendir" ? FS_PAGE_STEPS : op === "statfs" ? FS_SPACE_STEPS : FS_CALL_STEPS;
            const send = async (op: FsOp, args: unknown[]): Promise<unknown> => {
                if (!READS.has(op)) throw new Error("ml.fs: a read-only script changes no file.");
                if (over) throw new Error(ENDED);
                charge(price(op));
                const why = await gate();
                if (why) throw new Error(why);
                if (over) throw new Error(ENDED);
                const r = await channel.fs(op, args);
                // Asked again before the answer, an error's text included, is handed over: a cover may have begun since.
                const since = await gate();
                if (since) throw new Error(since);
                if ("error" in r) throw Object.assign(new Error(r.error), r.code ? { code: r.code } : {});
                if (op === "open") {
                    // The whole file, before its first byte is asked for. One too large for `readFile` is refused there unread.
                    const { fd, size } = r.ok as { fd: number; size: number };
                    const owed = size > ML_FS_READFILE_MAX ? 0 : size;
                    paid.set(fd, owed);
                    try { charge(Math.ceil(owed / FS_BYTES_PER_STEP)); } catch (e) { void channel.fs("close", [fd]); throw e; }
                }
                if (op === "read") {
                    // A file that grew since it was opened: the rest of it is charged as it arrives.
                    const fd = args[0] as number, left = (paid.get(fd) ?? 0) - (r.ok as { n: number }).n;
                    paid.set(fd, Math.max(0, left));
                    if (left < 0) charge(Math.ceil(-left / FS_BYTES_PER_STEP));
                }
                if (op === "opendir") {
                    const { limit } = args[1] as { limit: number }, { entries } = r.ok as { entries: unknown[] };
                    charge(-Math.floor((FS_PAGE_STEPS - FS_CALL_STEPS) * Math.max(0, 1 - entries.length / limit)));
                }
                return r.ok;
            };
            // Pages are asked for one after another: each is paid for whole and then settled, so many small folders listed
            // together cost what they cost listed in turn.
            let last: Promise<unknown> = Promise.resolve();
            return mlFs((op: FsOp, args: unknown[]) => {
                if (op !== "opendir") return send(op, args);
                const page = last.then(() => send(op, args));
                last = page.catch(() => {});
                return page;
            }, { writes: EXEC_FS_WRITES });
        },
        said: (result) => withDeletedSaid(result, channel.deletedSaid()),
        end() { over = true; channel.end(); },
    };
}
