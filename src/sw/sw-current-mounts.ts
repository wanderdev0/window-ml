// sw-current-mounts.ts — `ml.current.mounts` in the worker: the folders a run's tools see, what each is, which tool may
// write it, how long it lasts, and its size and use where they are exact (FILE_ATTACHMENTS.md, "Space and mounts").

// Read at the exec's start, only for a script that names it, in a run the worker built: the quota from the person's
// setting and this session's use from the same database the reader writes (agent-files.ts). The browser's estimate of
// its free storage never enters here: it is rounded, and `ml.fs.statfs` is where it is read, live.

import { DEFAULT_CONFIG, filesQuotaBytes } from "../contract/contract-config";
import { tableOf, type TableLike } from "../table/table-data";
import type { CurrentSnapshot } from "../agent/current-context";
import { agentFilesUsage } from "./sw-agent-files";
import { defineState } from "../state-registry";

/** The member's name under `ml.current`: one constant, so a rename is one edit (the type checks it is a field). */
export const CURRENT_MOUNTS = "mounts" satisfies keyof CurrentSnapshot;

/** The columns of `ml.current.mounts`, in order. */
export const MOUNT_COLUMNS = ["path", "kind", "exec", "python", "lifetime", "size", "used"] as const;

/**
 * Whether an `exec`'s `ml.fs` may write `/files/agent/`: the one value both of its switches are set from (iso-channel.ts
 * `fsWrites`, built in sw-run-host.ts, and `mlFs`'s `writes`, in sw-isolated-exec.ts), so they come on together and the
 * row says what they do.
 */
export const EXEC_FS_WRITES = true;

/** How long `/files` lasts, in the words the prompt's lifetimes clause uses (prompts.ts `lifetimesClause`). */
const SESSION = "this session";
/** How long the Python sandbox's own folders last: its memory, gone with it. */
const SANDBOX = "this run; gone if the sandbox dies";

/**
 * The rows, for a session's figures. `size` is the quota and `used` this session's run-made files, both in bytes, on
 * `/files/agent` alone, each null only when it could not be read; every other cell that has no exact figure is null. `/tmp` and `/home` are the Python sandbox's
 * memory, with no fixed size (MEMORY_LIMITS.md, 3a).
 * @param f the quota and this session's use, each null where it could not be read
 */
export function mountRows(f: { quota: number | null; used: number | null }): (string | number | null)[][] {
    return [
        ["/files/attached", "attachments", "r", "r", SESSION, null, null],
        ["/files/agent", "files", EXEC_FS_WRITES ? "rw" : "r", "rw", SESSION, f.quota, f.used],
        ["/tmp", "memory", null, "rw", SANDBOX, null, null],
        ["/home", "memory", null, "rw", SANDBOX, null, null],
    ];
}

/**
 * This session's figures, read now: the quota setting and the stored total. A figure that cannot be read is null.
 * @param session the run's session
 */
async function figures(session: string): Promise<{ quota: number | null; used: number | null }> {
    const [quota, used] = await Promise.all([
        chrome.storage.sync.get({ filesQuotaMB: DEFAULT_CONFIG.filesQuotaMB }).then((c) => filesQuotaBytes(c?.filesQuotaMB), () => null),
        agentFilesUsage(session).catch(() => null),
    ]);
    return { quota, used };
}

/**
 * The snapshot with `mounts` added, on a copy, when `wanted` (the script names it); otherwise the snapshot as it was.
 * @param current the snapshot as the host made it
 * @param session the run's session, whose files the figures are of
 * @param wanted whether to read it: a script that does not name `mounts` costs no read
 */
export async function withMounts(current: CurrentSnapshot, session: string, wanted: boolean): Promise<CurrentSnapshot> {
    if (!wanted) return current;
    return { ...current, [CURRENT_MOUNTS]: tableOf([...MOUNT_COLUMNS], mountRows(await figures(session))) as TableLike };
}

/** Whether a script names `mounts`: the read is made only then. */
export const namesMounts = (js: unknown): boolean => typeof js === "string" && new RegExp(`\\b${CURRENT_MOUNTS}\\b`).test(js);

defineState({
    id: "run.mounts", scope: "session", realm: "worker", audience: "model", lostOn: [],
    exposedAs: `ml.current.${CURRENT_MOUNTS}`,
    describe: "The folders the run's tools see: path, kind, which of exec and python_exec may read or write it, how long it lasts, and for /files/agent the quota and this session's use in bytes.",
    read: async ({ runId }) => runId ? { columns: [...MOUNT_COLUMNS], rows: mountRows(await figures(runId)) } : undefined,
});
