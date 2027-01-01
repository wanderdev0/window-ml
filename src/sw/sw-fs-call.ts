// sw-fs-call.ts — the worker's side of `ml.fs`: one isolated exec's reads, sent to the offscreen document's reader under the run's session (FILE_ATTACHMENTS.md, "`ml.fs`", "Who may call it").

// The session is the run's, from the worker's own record of the call (sw-run-host.ts), never anything the script says.
// Each exec gets its own channel in the offscreen document (fs-serve.ts), named by a key minted here, so a FileHandle
// lives as long as its exec and no longer. What comes back is the reader's answer or its errno code: an error's text is
// never the offscreen document's, so nothing it read can ride an error into the world.

import { ensureOffscreen } from "./sw-offscreen";
import type { IsoAnswer, IsoFsOp } from "./iso-channel";
import { FS_HINT_MAX } from "../session/fs-serve";
import { PRIVACY_REFUSAL } from "./sw-privacy";
import { holdDeleteCaller, type RunDeleteCaller } from "./run-delete-caller";

/** The one text an `ml.fs` error carries from here; the world builds Node's message from the code (ml-fs.ts). */
export const FS_CALL_FAILED = "ml.fs: the session's files could not be read.";

/**
 * An exec's result with the reader's ENOSPC line appended, once (FILE_ATTACHMENTS.md, "Space and mounts"): `ml.fs`
 * builds Node's message from the code alone, so the quota and the ways out reach the model only here. Only when the
 * exec failed on ENOSPC; a script that caught it and went on gets its result as it is.
 * @param result the exec's result text
 * @param hint the line `noSpace()` kept, if any
 */
export function withNoSpace(result: string, hint: string | undefined): string {
    if (!hint || !/^The exec threw: [^\n]*\bENOSPC\b/.test(result) || result.includes(hint)) return result;
    return `${result}\n${hint}`;
}

/** The id of the attached file a deleted file's sentence names (file-pointer.ts `deletedSaid`). */
const deletedIdOf = (said: string): string | undefined => /^(?:'\/files\/attached\/|@file:)([0-9a-f]+)/.exec(said)?.[1];

/**
 * An exec's result with the sentence for a file the person deleted appended, once: `ml.fs` says only Node's ENOENT. Only
 * when the exec failed (a read-only one says `Error:`) on an ENOENT whose path holds that file's id; a script that caught it gets its result as it is.
 * @param result the exec's result text
 * @param said the sentences this exec's reads were answered with
 */
export function withDeletedSaid(result: string, said: readonly string[]): string {
    const threw = /^(?:The exec threw|Error): [^\n]*\bENOENT\b[^\n]*/.exec(result)?.[0];
    if (!threw) return result;
    const hit = said.find((x) => { const id = deletedIdOf(x); return !!id && threw.includes(`attached/${id}`); });
    return !hit || result.includes(hit) ? result : `${result}\n${hit}`;
}

/** A sentence for a change under `attached/` that was not made (sw-files-manage.ts, files-manage.ts `attachedOpRefusal`). */
const notMade = (h: string): boolean => /^(?:Deleting '|[a-z]+ is not available under attached\/;)/.test(h) || h.startsWith(PRIVACY_REFUSAL);

/**
 * An exec's result with the sentence for a refused change under `attached/` appended, once: `ml.fs` says only Node's
 * EROFS. Only when the exec failed on an EROFS; a script that caught it gets its result as it is.
 * @param result the exec's result text
 * @param said the sentence `refusalSaid()` kept, if any
 */
export function withRefusalSaid(result: string, said: string | undefined): string {
    if (!said || !/^The exec threw: [^\n]*\bEROFS\b/.test(result) || result.includes(said)) return result;
    return `${result}\n${said}`;
}

/** How the worker reaches the offscreen document; replaced in tests. */
export interface FsCallDeps { send: (msg: unknown) => Promise<unknown> }

const defaultDeps: FsCallDeps = { send: async (msg) => { await ensureOffscreen(); return chrome.runtime.sendMessage(msg); } };

/**
 * `ml.fs`'s reads for one isolated exec of a run.
 * @param runId the run, whose session the reads are of
 * @param deps how to reach the offscreen document
 * @param caller the exec as the worker knows it, which a delete that needs the person asks for; absent, such a delete is refused
 * @returns `fs`, the iso server's dependency, and `end`, which closes the exec's channel (call it when the exec ends)
 */
export function fsCallFor(runId: string, deps: FsCallDeps = defaultDeps, caller?: RunDeleteCaller): { fs: (op: IsoFsOp, args: unknown[]) => Promise<IsoAnswer>; end: () => void; noSpace: () => string | undefined; deletedSaid: () => readonly string[]; refusalSaid: () => string | undefined } {
    const key = crypto.randomUUID();
    const release = caller && holdDeleteCaller(key, runId, caller);
    let used = false;
    // The reader's ENOSPC line, kept here for the exec's result (`withNoSpace`), never given to the world.
    let hint: string | undefined;   // state: plumbing — one exec's, gone with it
    // The sentences for deleted files this exec asked for, kept the same way (`withDeletedSaid`), one a file.
    const gone = new Set<string>();   // state: plumbing — one exec's, gone with it
    // The sentence for this exec's newest refused change under attached/, kept the same way (`withRefusalSaid`).
    let refused: string | undefined;   // state: plumbing — one exec's, gone with it
    return {
        noSpace: () => hint,
        refusalSaid: () => refused,
        deletedSaid: () => [...gone],
        async fs(op, args) {
            used = true;
            let r: unknown;
            try { r = await deps.send({ type: "FS_CALL", key, session: runId, op, args }); } catch { return { error: FS_CALL_FAILED, code: "EIO" }; }
            if (r && typeof r === "object" && "ok" in r) return { ok: (r as { ok: unknown }).ok };
            const code = (r as { code?: unknown } | null)?.code;
            const h = (r as { hint?: unknown } | null)?.hint;
            if (code === "ENOSPC" && typeof h === "string" && h.startsWith("ENOSPC: ") && h.length <= FS_HINT_MAX) hint = h;
            if (code === "ENOENT" && typeof h === "string" && h.length <= FS_HINT_MAX && deletedIdOf(h)) gone.add(h);
            // An EROFS with no sentence empties it: it is never said beside another path's failure.
            if (code === "EROFS") refused = typeof h === "string" && h.length <= FS_HINT_MAX && notMade(h) ? h : undefined;
            return { error: FS_CALL_FAILED, code: typeof code === "string" && /^E[A-Z]+$/.test(code) ? code : "EIO" };
        },
        end() {
            release?.();
            if (used) deps.send({ type: "FS_END", key }).catch(() => undefined);
        },
    };
}
