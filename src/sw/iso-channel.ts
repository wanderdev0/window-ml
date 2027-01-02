// iso-channel.ts — what the worker answers an isolated exec that asks for more while it runs: a re-pipe of a pointer the
// approved source named, or a stored table's columns sent with the call; and the calls of `ml.sh`, `ml.tasks`, `ml.fs`, `ml.vars`
// and `ml.view` the worker bound to it. Pure apart from the deps it is handed.

// An isolated exec (sw-isolated-exec.ts) is sent its named reads with the call (named-reads.ts). A value's `.pipe()` and
// a stored table's `col`/`records` (a view's included) need the worker mid-script, so the world asks over a channel
// only it holds (a user-script world's `runtime.sendMessage`, a CDP binding named for that world), checked by the caller
// against the call's tab, document, world and nonce. This module decides what such a request may reach, with the same
// entitlement `VALUE_COLUMNS` applies in the page's world: only what the approved source named, only while that call
// is in flight, a bounded number of times (docs/dev/site-access.md, "Where an approved exec of a worker-built run runs").

import type { PreRead } from "../pointers/named-reads";
import type { DerefRead, DerefMeta } from "../contract/contract-pointers";
import type { TableLike } from "../contract/contract-fetch";
import { pipeStages } from "../pointers/token-pipe";
import { FS_READ_OPS, FS_WRITE_OPS, type FsOp } from "../ml/ml-fs";
import { checkReadPlan, type StoredReadPlan } from "../table/table-plan";
import { PAGE_BUNDLE } from "./page-tool-text";
import type { TasksCall } from "./sw-ml-tasks";
import { VARS_CALLS, type VarsCallName } from "../ml/ml-vars";

/** How many requests one isolated exec may send. Past it every request is refused without any work. */
export const ISO_ASK_MAX = 256;

/** The refusals an exec's world makes itself for `ml.view.compile` and may report, by key of `ISO_REFUSED`: a report naming any other key, or carrying another field, is malformed. */
export const ISO_VIEW_REFUSALS = ["viewTemplate", "viewOneHandle"] as const;

/** The most stages one re-pipe may carry, and the longest stage: bounds on the worker's work per request, set well past
 *  any pipe a script writes, since the read-only and main-world paths have none. The most columns one read may name. */
export const ISO_MAX_STAGES = 256, ISO_MAX_STAGE_CHARS = 16384;
const MAX_NAMES = 4096;

/** The longest template an `ml.view.compile` request may carry: well past the compile's own cap (`VIEW_MAX_CHARS`, which
 *  the compile still reports), so a longer one is refused here without being parsed. The longest handle string. */
export const ISO_VIEW_TEMPLATE_MAX = 64 * 1024, ISO_VIEW_HANDLE_MAX = 256;

/** How many `ml.fs` reads one isolated exec may send, counted apart from the pointer reads: 4 GiB of 512 KiB chunks. */
export const ISO_FS_ASK_MAX = 8192;

/** How many `ml.vars` calls one isolated exec may send, counted apart too: a loop over every name a run may have, twice. */
export const ISO_VARS_ASK_MAX = 512;

/** The reader ops an `ml.fs` request may name: its reads, and its writes when the server was built with `fsWrites`. */
export const ISO_FS_OPS = [...FS_READ_OPS, ...FS_WRITE_OPS] as const;
/** The op an isolated exec's `ml.fs` request names, as the call's server checks it. */
export type IsoFsOp = FsOp;

/** What a request is answered with: the data, or the error the world throws (with the reader's errno code for `ml.fs`,
 *  and the call's code and the task still running for `ml.tasks` and `ml.sh`). */
export type IsoAnswer = { ok: unknown } | { error: string; code?: string; task?: string };

/** An `ml.vars` answer: with `table`, a stored table this exec may read by column from now on. */
export type VarsIsoAnswer = IsoAnswer & { table?: { key: string; like: TableLike } };

/** What the server reads through: the run's pointer resolver, and the value store. */
export interface IsoDeps {
    /** The run's pointer resolver now (undefined once the turn has ended). It may wait: the worker's reads a stored text
     *  whole (`derefWhole`), as every other reader that crosses a message hop does. */
    deref: () => ((ref: string, pipe?: string | string[]) => DerefRead | Promise<DerefRead>) | undefined;
    /** Which sessions hold a stored value (null: unknown to the store). */
    holders: (key: string) => Promise<string[] | null>;
    /** Read named columns of a stored value, up to the plan's limit. */
    columns: (key: string, names: string[], opts: { delimiter?: string; headerless?: boolean }, plan: StoredReadPlan) => Promise<{ rowCount: number; columns: Record<string, unknown[]> }>;
    /** `ml.sh`'s calls, bound by the worker to the run and the step the exec runs in (sw-shell-call.ts); absent for a
     *  script that does not name `ml.sh`, which then has no `ml.sh` to call. */
    sh?: (call: "run" | "read" | "put", args: unknown[]) => Promise<IsoAnswer>;
    /** `ml.tasks`' calls, bound by the worker to the run and this exec as the waiting cell (sw-ml-tasks.ts); absent for a
     *  script that does not name `ml.tasks`. The id and the option are checked there. */
    tasks?: (call: TasksCall, args: unknown[]) => Promise<IsoAnswer>;
    /** `ml.vars`'s calls, bound by the worker to the run (sw-vars-door.ts); absent for a script that does not name
     *  `ml.vars`. A value crosses in the ml wire's form, both ways. */
    vars?: (call: VarsCallName, args: unknown[]) => Promise<VarsIsoAnswer>;
    /** `ml.fs`'s calls, bound by the worker to the run's session (sw-fs-call.ts); absent for a script that does not name
     *  `ml.fs`. The op and its arguments are checked here first (`fsArgsOk`). */
    fs?: (op: IsoFsOp, args: unknown[]) => Promise<IsoAnswer>;
    /** Whether `fs` takes the write ops. Absent or false, each is answered EROFS here and never sent: the worker's own
     *  construction decides, never anything the request says (FILE_ATTACHMENTS.md, "Writes"). */
    fsWrites?: boolean;
    /** `ml.view.compile`, bound by the worker to the run and the step the exec runs in (sw-view-compile.ts); absent for a
     *  script that does not name `ml.view`. The template and the handle string are checked here first; `name` crosses as
     *  the text the script gave (false for a value that is no text), and the compile cleans or refuses it. */
    view?: (template: string, handle: string, name?: string | false) => Promise<IsoAnswer>;
    /** `ml.dynamicTools`'s calls, `(bundle, fn, args)`, bound by the worker to the run and the step the exec runs in
     *  (sw-ml-dynamic.ts); absent unless the switch is on and the script names it. Each is asked of the person there. */
    dyn?: (args: [string, string, Record<string, unknown>] | [string] | [string, unknown]) => Promise<IsoAnswer>;
}

/** The sentence a refused request throws in the world. */
export const ISO_REFUSED = {
    budget: `This exec asked the worker for pointer reads more than ${ISO_ASK_MAX} times, so the rest are refused. Read what you need in fewer calls (one .pipe() with all its stages, one t.select([...]) for several columns).`,
    malformed: "The isolated exec sent a request the worker does not answer.",
    pipeSize: `That pipe is longer than an isolated exec sends the worker (${ISO_MAX_STAGES} stages, ${ISO_MAX_STAGE_CHARS.toLocaleString("en-US")} characters a stage). Split it into several .pipe() calls, or filter the text in the script.`,
    unnamed: "That pointer was not named in the script, so the worker does not read it for this exec. Write the pointer as a literal (`@tool:<id>`) and run it again.",
    table: "That stored table was not named by the running script.",
    held: "That stored table is not held by this run.",
    ended: "The run's pointers are gone (the turn ended), so this read was not answered.",
    noSh: "ml.sh is not available in this exec: the approved script did not name it.",
    noTasks: "ml.tasks is not available in this exec: the approved script did not name it.",
    noVars: "ml.vars is not available in this exec: the approved script did not name it.",
    varsBudget: `This exec called ml.vars more than ${ISO_VARS_ASK_MAX} times, so the rest are refused. Keep more under one name, or use fewer names in one exec.`,
    noFs: "ml.fs is not available in this exec: the approved script did not name it.",
    fsBudget: `This exec read the session's files more than ${ISO_FS_ASK_MAX} times through ml.fs, so the rest are refused. Read larger ranges, or fewer files in one exec.`,
    fsReadOnly: "ml.fs: the session's files are read-only in this exec.",
    noView: "ml.view is not available in this exec: the approved script did not name it.",
    // A value from code is bound by the embed (PROVENANCE_TEMPLATES.md, slice 1's PR 6), where it draws COMPUTED.
    viewHandle: "ml.view.compile takes a handle, never the data itself: an @tool:<id> string, or a result object with a token field. Have one call return the data as JSON, then compile against that call's @tool:<id>.",
    // Thrown in the world for a list of strings that is not one handle; a list holding data gets viewHandle.
    viewOneHandle: "ml.view.compile takes exactly one handle: pass \"@tool:<id>\", or a list with only that string in it. To show two outputs, compile a view for each.",
    // Thrown in the world, before anything is asked: JSX outside quotes does not parse (VIEW_JSX_HINT), and a function's source is not a template.
    viewTemplate: "ml.view.compile takes the template as a string, not a function: ml.view.compile('({ data }) => <Text>{data.name}</Text>', \"@tool:<id>\").",
    // What a compile nobody awaited prints as, in place of {}.
    viewAwait: "not awaited: ml.view.compile returns a promise, so write await ml.view.compile(...)",
    viewSize: `That template is longer than an isolated exec sends the worker (${ISO_VIEW_TEMPLATE_MAX.toLocaleString("en-US")} characters).`,
} as const;

/** The reader's chunk: the most one `read` or `write` request may carry (files-reader.ts `FILES_CHUNK`). */
const FS_READ_MAX = 512 * 1024;

/** The longest base64 text one `write` request may carry: one chunk's bytes. */
const FS_WRITE_B64_MAX = Math.ceil(FS_READ_MAX / 3) * 4;

/** The flags the reader's `openWrite` takes (files-reader.ts `WriteFlags`). */
const WRITE_FLAGS = ["w", "a", "r+", "x"];

/** A descriptor, a position or a length: a whole number the reader can take. */
const whole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * Whether an `ml.fs` request's arguments are the shape its op takes: paths are strings (the reader canonicalises them),
 * a descriptor a whole number, a read at most one chunk. Anything else is never sent to the reader.
 * @param op the op
 * @param a its arguments
 */
export function fsArgsOk(op: IsoFsOp, a: unknown[]): boolean {
    switch (op) {
        case "stat": case "open": case "statfs": return a.length === 1 && typeof a[0] === "string";
        case "opendir": {
            const o = a[1] as { limit?: unknown; cursor?: unknown } | null;
            return a.length === 2 && typeof a[0] === "string" && !!o && typeof o === "object" && whole(o.limit) && (o.cursor === undefined || typeof o.cursor === "string") && Object.keys(o).every((k) => k === "limit" || k === "cursor");
        }
        case "read": return a.length === 3 && whole(a[0]) && whole(a[1]) && whole(a[2]) && (a[2] as number) <= FS_READ_MAX;
        case "fstat": case "close": return a.length === 1 && whole(a[0]);
        case "begin": return a.length === 0;
        case "openWrite": return a.length === 3 && typeof a[0] === "string" && WRITE_FLAGS.includes(a[1] as string) && whole(a[2]);
        case "write": return a.length === 3 && whole(a[0]) && whole(a[1]) && typeof a[2] === "string" && a[2].length <= FS_WRITE_B64_MAX && /^[A-Za-z0-9+/]*={0,2}$/.test(a[2]);
        case "truncate": return a.length === 2 && whole(a[0]) && whole(a[1]);
        case "closeWrite": case "commitTx": case "abortTx": return a.length === 1 && whole(a[0]);
        case "rename": return a.length === 3 && typeof a[0] === "string" && typeof a[1] === "string" && whole(a[2]);
        case "copyFile": return a.length === 4 && typeof a[0] === "string" && typeof a[1] === "string" && (a[2] === "w" || a[2] === "x") && whole(a[3]);
        case "unlink": case "mkdir": case "rmdir": return a.length === 2 && typeof a[0] === "string" && whole(a[1]);
    }
}

/**
 * The server for one isolated exec: answers only requests about the reads sent with that call.
 * @param runId the run, which a stored table must be held by
 * @param reads the named reads sent with the call, in the order the world indexes them
 * @param deps what it reads through
 * @returns one function per request; the caller has already checked who sent it
 */
export function isoServer(runId: string, reads: readonly PreRead[], deps: IsoDeps): (req: unknown) => Promise<IsoAnswer> {
    let left = ISO_ASK_MAX, fsLeft = ISO_FS_ASK_MAX, varsLeft = ISO_VARS_ASK_MAX;
    // The stored tables this call may read: those sent with it, and those its own re-pipes were answered with (the worker
    // handed them to this world itself). A key with the table it belongs to, whose delimiter is the worker's, never the world's.
    const tables = new Map<string, TableLike>();
    const entitle = (meta: DerefMeta | undefined) => { if (meta?.table && typeof meta.value === "string" && meta.value) tables.set(meta.value, meta.table); };
    for (const r of reads) if (r.error === undefined) entitle(r.meta);
    const strings = (a: unknown, max: number, chars: number): a is string[] =>
        Array.isArray(a) && a.length <= max && a.every((s) => typeof s === "string" && s.length <= chars);
    return async (req) => {
        const q = req as { op?: unknown; i?: unknown; stages?: unknown; key?: unknown; names?: unknown } | null;
        // ml.fs reads by chunk, so its requests have their own count; every other op spends the pointer reads' count.
        if (q && typeof q === "object" && q.op === "fs") {
            if (fsLeft <= 0) return { error: ISO_REFUSED.fsBudget };
            fsLeft--;
            const c = (q as { call?: unknown }).call, a = (q as { args?: unknown }).args;
            if (!deps.fs) return { error: ISO_REFUSED.noFs };
            if (!(ISO_FS_OPS as readonly unknown[]).includes(c) || !Array.isArray(a) || !fsArgsOk(c as IsoFsOp, a)) return { error: ISO_REFUSED.malformed };
            if ((FS_WRITE_OPS as readonly unknown[]).includes(c) && deps.fsWrites !== true) return { error: ISO_REFUSED.fsReadOnly, code: "EROFS" };
            try { return await deps.fs(c as IsoFsOp, a); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (q && typeof q === "object" && q.op === "vars") {
            if (varsLeft <= 0) return { error: ISO_REFUSED.varsBudget };
            varsLeft--;
            const c = VARS_CALLS.find((n) => n === (q as { call?: unknown }).call), a = (q as { args?: unknown }).args;
            if (!deps.vars) return { error: ISO_REFUSED.noVars };
            // Each call by NAME, with its own arity.
            if (!c || !Array.isArray(a) || (c === "get" ? a.length !== 1 && a.length !== 2 : a.length !== (c === "set" ? 2 : c === "keys" ? 0 : 1))) return { error: ISO_REFUSED.malformed };
            try {
                const { table, ...answer } = await deps.vars(c, a);
                if (table) tables.set(table.key, table.like);
                return answer as IsoAnswer;
            } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (left <= 0) return { error: ISO_REFUSED.budget };
        left--;
        if (!q || typeof q !== "object") return { error: ISO_REFUSED.malformed };
        if (q.op === "pipe") {
            // The world sends what the script passed (a string, or an array of strings); anything else is not a pipe.
            if (typeof q.stages !== "string" && !(Array.isArray(q.stages) && q.stages.every((s) => typeof s === "string"))) return { error: ISO_REFUSED.malformed };
            const read = Number.isInteger(q.i) ? reads[q.i as number] : undefined;
            if (!read || read.error !== undefined) return { error: ISO_REFUSED.unnamed };
            if (typeof q.stages === "string" ? q.stages.length > ISO_MAX_STAGES * ISO_MAX_STAGE_CHARS : !strings(q.stages, ISO_MAX_STAGES, ISO_MAX_STAGE_CHARS)) return { error: ISO_REFUSED.pipeSize };
            let stages: string[];
            // An unterminated quote is the dialect's own error, as every other path gives it.
            try { stages = pipeStages(q.stages); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
            if (stages.length > ISO_MAX_STAGES || stages.some((st) => st.length > ISO_MAX_STAGE_CHARS)) return { error: ISO_REFUSED.pipeSize };
            const fn = deps.deref();
            if (!fn) return { error: ISO_REFUSED.ended };
            try {
                const r = await fn(read.ref, stages);
                entitle(r.meta);
                return { ok: { value: r.value, ...(r.warning ? { warning: r.warning } : {}), ...(r.meta ? { meta: r.meta } : {}) } };
            } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (q.op === "cols") {
            if (typeof q.key !== "string" || !strings(q.names, MAX_NAMES, ISO_MAX_STAGE_CHARS)) return { error: ISO_REFUSED.malformed };
            const plan = checkReadPlan(q as Record<string, unknown>);
            if ("refused" in plan) return { error: ISO_REFUSED.malformed };
            const table = tables.get(q.key);
            if (!table) return { error: ISO_REFUSED.table };
            try {
                const holders = await deps.holders(q.key);
                if (holders && !holders.includes(runId)) return { error: ISO_REFUSED.held };
                return { ok: await deps.columns(q.key, q.names, { ...(table.delimiter ? { delimiter: table.delimiter } : {}), ...(table.headerless ? { headerless: true } : {}) }, plan) };
            } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (q.op === "sh") {
            const c = (q as { call?: unknown }).call, a = (q as { args?: unknown }).args;
            if (!deps.sh) return { error: ISO_REFUSED.noSh };
            // Each call by NAME, with its own arity: `put` takes exactly its handle and path.
            if ((c !== "run" && c !== "read" && c !== "put") || !Array.isArray(a) || a.length > 2 || (c === "put" && a.length !== 2)) return { error: ISO_REFUSED.malformed };
            try { return await deps.sh(c, a); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (q.op === "tasks") {
            const c = (q as { call?: unknown }).call, a = (q as { args?: unknown }).args;
            if (!deps.tasks) return { error: ISO_REFUSED.noTasks };
            // Each call by NAME; `cancel` takes the id alone.
            if ((c !== "wait" && c !== "cancel" && c !== "tail") || !Array.isArray(a) || a.length < 1 || a.length > (c === "cancel" ? 1 : 2)) return { error: ISO_REFUSED.malformed };
            try { return await deps.tasks(c, a); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (q.op === "dyn") {
            const a = (q as { args?: unknown }).args;
            // Unbound, the world has no ml.dynamicTools to send this from: only a request built by hand gets here, and it is
            // answered as any request the worker does not answer, so no sentence names a member this exec cannot call.
            if (!deps.dyn) return { error: ISO_REFUSED.malformed };
            // The listing, `ml.dynamicTools("<bundle>"[, "<name>"])`: the worker says which bundle has one.
            if (Array.isArray(a) && ((a.length === 1 && typeof a[0] === "string") || (a.length === 2 && a[0] === PAGE_BUNDLE))) {
                try { return await deps.dyn(a.length === 1 ? [a[0] as string] : [a[0] as string, a[1]]); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
            }
            // Exactly a bundle id, a function name and one plain object of arguments.
            if (!Array.isArray(a) || a.length !== 3 || typeof a[0] !== "string" || typeof a[1] !== "string" || !a[2] || typeof a[2] !== "object" || Array.isArray(a[2])) return { error: ISO_REFUSED.malformed };
            try { return await deps.dyn([a[0], a[1], a[2] as Record<string, unknown>]); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        if (q.op === "view") {
            const c = (q as { call?: unknown }).call, a = (q as { args?: unknown }).args;
            if (!deps.view) return { error: ISO_REFUSED.noView };
            // A call the world refused itself, named by which refusal: the worker's own sentence, never text from the world.
            if (c === "refused") {
                const key = Array.isArray(a) && a.length === 1 && Object.keys(q).length === 3 ? ISO_VIEW_REFUSALS.find((k) => k === a[0]) : undefined;
                return { error: key ? ISO_REFUSED[key] : ISO_REFUSED.malformed };
            }
            if (c !== "compile" || !Array.isArray(a) || (a.length !== 2 && a.length !== 3) || typeof a[0] !== "string" || (a.length === 3 && typeof a[2] !== "string" && a[2] !== false)) return { error: ISO_REFUSED.malformed };
            if (a[0].length > ISO_VIEW_TEMPLATE_MAX) return { error: ISO_REFUSED.viewSize };
            if (typeof a[1] !== "string" || a[1].length > ISO_VIEW_HANDLE_MAX) return { error: ISO_REFUSED.viewHandle };
            // Refused, never cut: the name is scrubbed as it was written.
            if (typeof a[2] === "string" && a[2].length > ISO_VIEW_TEMPLATE_MAX) return { error: ISO_REFUSED.malformed };
            try { return await (a.length === 3 ? deps.view(a[0], a[1], a[2] as string | false) : deps.view(a[0], a[1])); } catch (e) { return { error: (e as Error)?.message || String(e) }; }
        }
        return { error: ISO_REFUSED.malformed };
    };
}
