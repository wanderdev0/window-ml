// sw-agent-files.ts — the service worker's side of the files a session's runs keep under `/files/agent/`: deleting them
// with their session, and declaring them to the state inspector. The offscreen document writes them (agent-files.ts).

import { AgentFiles, PYTHON_STATE, type AgentOp } from "../session/agent-files";
import { recordHousekeeping } from "./sw-housekeeping";
import type { HousekeepingReport } from "../log/housekeeping";
import { defineState } from "../state-registry";
import { defineJob } from "../job-registry";

let files: AgentFiles | null = null;   // state: plumbing — a handle to the ml-agent-files database, declared as session.files
const agentFiles = (): AgentFiles => files ??= new AgentFiles();

defineState({
    id: "session.files", scope: "session", realm: "worker", audience: "human", lostOn: [],
    describe: "The files this session's runs wrote under /files/agent/ (path, kind, size), and the writes discarded before they landed (path, time). Deleted with the session; kept when it is archived; swept once no session holds it and nothing under it changed for 7 days (FILE_ATTACHMENTS.md, \"The sweep of unheld files\").",
    read: async ({ runId }) => {
        if (!runId) return undefined;
        const [nodes, lost] = await Promise.all([agentFiles().all(runId), agentFiles().lost(runId)]);
        if (!nodes.length && !lost.length) return undefined;
        return { files: nodes.map((n) => ({ path: `agent/${n.path}`, kind: n.kind, size: n.size })), lost: lost.map((l) => ({ path: l.path, at: l.at })) };
    },
});

defineState({
    id: "python.snapshot", scope: "session", realm: "worker", audience: "human", lostOn: [],
    describe: "The session's saved Python state (docs/spec/PYTHON_SNAPSHOT.md): its size and when it was written, never its bytes. Replaced at each save; deleted with the session, when it is archived, and when a check refuses it.",
    read: async ({ runId }) => { const n = runId ? await pythonStateOf(runId) : undefined; return n && { size: n.size, at: n.mtimeMs }; },
});

/** A session's saved Python state, as the file store lists it: undefined when there is none. */
export async function pythonStateOf(hash: string): Promise<{ size: number; mtimeMs: number } | undefined> {
    const n = (await agentFiles().system(hash)).find((x) => x.path === PYTHON_STATE);
    return n && { size: n.size, mtimeMs: n.mtimeMs };
}

/** Delete a session's saved Python state, asked for by the person: whether there was one. Rejects when it could not be. */
export async function deletePythonState(hash: string): Promise<boolean> { return !!(await agentFiles().systemDelete(hash, PYTHON_STATE)); }

/** Delete a session's saved Python state: its session left the list. Asked for, so no record; a failure is one. */
export async function forgetPythonState(hash: string): Promise<void> {
    try { await deletePythonState(hash); }
    catch (e) { recordHousekeeping({ subsystem: "files", kind: "delete-failed", key: hash, detail: { error: String((e as Error)?.message ?? e) } }); }
}

/**
 * What a session's run-made files take now, in bytes: the sum the reader's quota checks (agent-files.ts `usage`).
 * @param hash the session
 */
export function agentFilesUsage(hash: string): Promise<number> {
    return agentFiles().usage(hash);
}

/**
 * Delete every file a session's runs wrote, and its discard notes: the session was deleted (by the person, or by the
 * store's eviction with nothing archived). Never at a run's end, and not when the session is archived. A failure is a
 * housekeeping record, never a thrown error: the session's delete goes on without it.
 * @param hash the session
 */
export async function forgetAgentFiles(hash: string): Promise<void> {
    try {
        const n = await agentFiles().forgetSession(hash);
        if (n) recordHousekeeping({ subsystem: "files", kind: "delete", key: hash, detail: { nodes: n } });
    } catch (e) {
        recordHousekeeping({ subsystem: "files", kind: "delete-failed", key: hash, detail: { error: String((e as Error)?.message ?? e) } });
    }
}

/**
 * TEST-ONLY: put files in a session's `/files/agent/` before its run's first model call, as if an earlier run had written
 * them, in ONE commit (one IndexedDB transaction). Reached only through `__mlStartUserRunForTest`'s `agentFiles` (the
 * SW realm, which no page and no content script reaches): the bench's secrets tasks need a file at rest there holding a
 * registered value, or a hidden `.env`, which no attachment and no console seed can place without a setup step in the
 * model's history.
 * @param session the run's session hash
 * @param files text by path, each path `agent/<relative path>`; the folders it names are made
 * @throws when a path is outside `agent/` (absolute, empty, `.`/`..` segments, or not under `agent/`), or the commit refuses
 */
export async function seedAgentFilesForTest(session: string, files: Record<string, string>): Promise<void> {
    const ops: AgentOp[] = [];
    const dirs = new Set<string>();
    for (const [given, text] of Object.entries(files)) {
        const rel = given.startsWith("agent/") ? given.slice("agent/".length) : null;
        const segs = rel?.split("/") ?? [];
        if (!rel || segs.some((s) => s === "" || s === "." || s === "..")) throw new Error(`agentFiles: ${JSON.stringify(given)} is not a path under agent/`);
        for (let i = 1; i < segs.length; i++) dirs.add(segs.slice(0, i).join("/"));
        ops.push({ op: "put", path: rel, data: new Blob([text]) });
    }
    const mkdirs: AgentOp[] = [...dirs].sort((a, b) => a.split("/").length - b.split("/").length).map((path) => ({ op: "mkdir", path }));
    // A test seed places a hidden `.env` on purpose: the one commit the hide rule does not bind, and the one place a
    // predicate that hides nothing is written (tests/agent-files-hide.test.mjs checks every other caller).
    const hideNothingForTestSeed = (): boolean => false;
    await agentFiles().commit(session, [...mkdirs, ...ops], { hidden: hideNothingForTestSeed });
}

// ---- The sweep of unheld files (FILE_ATTACHMENTS.md, "The sweep of unheld files") ----

/** How often a pass may run: at most once a day, whatever starts it. */
export const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
/** The age belt: a session is swept only when nothing under it changed for this long. */
export const SWEEP_MIN_AGE_MS = 7 * SWEEP_EVERY_MS;
/** How long the archive and the offscreen document's Python workers each have to answer before the pass is skipped. */
export const SWEEP_ASK_MS = 5_000;
/** The day's stamp, written when a pass starts. */
export const SWEEP_STAMP_KEY = "ml_files_sweep_at";

/** Why a pass swept nothing: the reason slug of its `files/sweep-skipped` record. */
export type SweepSkip = "no-store" | "not-hydrated" | "archive-unavailable" | "archive-late" | "py-unknown" | "tasks-unknown";

/** What one pass asks, each as the worker answers it; injected so the rules run without a worker. */
export interface SweepDeps {
    /** The store of run-made files. */
    files: Pick<AgentFiles, "sessions" | "all" | "lost" | "system" | "forgetSessionSized">;
    now: () => number;
    /** When the last pass started; undefined when none has. A rejection starts no pass. */
    lastAt: () => Promise<number | undefined>;
    stampAt: (t: number) => Promise<void>;
    /** Whether the worker has loaded its saved runs, its session store and its session index; false or a rejection skips. */
    ready: () => Promise<boolean>;
    /** `liveHeldSessions`: throws when there is no session store. */
    live: () => Promise<(session: string) => boolean>;
    /** Whether the session index lists the session. */
    indexed: (session: string) => boolean;
    /** Every run with a detached task (`taskRunIdsStrict`): a rejection, a table it could not read, skips the pass. */
    tasks: () => Promise<string[]>;
    /** Every session the archive holds, whole (the `hashes` op). */
    archived: () => Promise<unknown>;
    /** The run ids the offscreen document keeps a Python worker for. */
    pyRuns: () => Promise<unknown>;
    record: (e: HousekeepingReport) => void;
    /** {@link SWEEP_ASK_MS}, shorter in tests. */
    askMs?: number;
}

/** A list of ids, or null for anything else: an answer of another shape is no answer. */
const idList = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null);

/** Wait for `p` at most `ms`: its value, "late", or "failed". */
function bounded<T>(p: () => Promise<T>, ms: number): Promise<{ v: T } | "late" | "failed"> {
    return new Promise((resolve) => {
        const t = setTimeout(() => resolve("late"), ms);
        let started: Promise<T>;
        try { started = p(); } catch { clearTimeout(t); resolve("failed"); return; }
        started.then((v) => { clearTimeout(t); resolve({ v }); }, () => { clearTimeout(t); resolve("failed"); });
    });
}

/** What holds a session in the worker now: the live predicate, the index, a detached task. Asked fresh each time. */
async function heldByWorker(d: SweepDeps): Promise<((s: string) => boolean) | "no-store" | "tasks-unknown"> {
    let live: (s: string) => boolean;
    try { live = await d.live(); } catch { return "no-store"; }
    let tasks: Set<string>;
    try { tasks = new Set(await d.tasks()); } catch { return "tasks-unknown"; }
    return (s) => live(s) || d.indexed(s) || tasks.has(s);
}

/**
 * One pass of the sweep of unheld files: delete the files and discard notes of every session nothing holds and nothing
 * under which changed for {@link SWEEP_MIN_AGE_MS}. At most once per {@link SWEEP_EVERY_MS}, stamped when the pass
 * starts. Every source it cannot ask skips the pass with nothing deleted; a session held at any check keeps its files.
 * The records name a session by its id and say how many nodes and bytes went: never a path, a name or error text.
 * @returns "not-due" when no pass started, "done" when it ran to the end, else why it stopped
 */
export async function sweepAgentFiles(d: SweepDeps): Promise<"not-due" | "done" | SweepSkip> {
    const askMs = d.askMs ?? SWEEP_ASK_MS;
    let last: number | undefined;
    try { last = await d.lastAt(); } catch { return "not-due"; }
    const now = d.now();
    if (last != null && now - last < SWEEP_EVERY_MS) return "not-due";
    await d.stampAt(now).catch(() => undefined);
    d.record({ subsystem: "files", kind: "sweep" });
    const skip = (reason: SweepSkip): SweepSkip => { d.record({ subsystem: "files", kind: "sweep-skipped", reason }); return reason; };

    if (!(await d.ready().catch(() => false))) return skip("not-hydrated");
    const held = await heldByWorker(d);
    if (typeof held === "string") return skip(held);
    const candidates = (await d.files.sessions()).filter((s) => !held(s));
    let swept = 0, failed = 0;
    if (candidates.length) {
        const readArchive = async (): Promise<Set<string> | SweepSkip> => {
            const r = await bounded(d.archived, askMs);
            if (r === "late") return "archive-late";
            const ids = r === "failed" ? null : idList(r.v);
            return ids ? new Set(ids) : "archive-unavailable";
        };
        const first = await readArchive();
        if (typeof first === "string") return skip(first);
        const aged: string[] = [];
        for (const s of candidates) {
            if (first.has(s)) continue;
            const [nodes, lost, system] = await Promise.all([d.files.all(s), d.files.lost(s), d.files.system(s)]);
            if (!nodes.length && !lost.length && !system.length) continue;   // emptied since the list: nothing to sweep, nothing to record
            const newest = Math.max(...nodes.map((n) => n.mtimeMs), ...lost.map((l) => l.at), ...system.map((n) => n.mtimeMs));
            if (now - newest >= SWEEP_MIN_AGE_MS) aged.push(s);
        }
        const second = aged.length ? await readArchive() : new Set<string>();
        if (typeof second === "string") return skip(second);
        let py = new Set<string>();
        if (aged.length) {
            const r = await bounded(d.pyRuns, askMs);
            const ids = typeof r === "object" ? idList(r.v) : null;
            if (!ids) return skip("py-unknown");
            py = new Set(ids);
        }
        for (const s of aged) {
            if (second.has(s) || py.has(s)) continue;
            const fresh = await heldByWorker(d);
            if (typeof fresh === "string") return skip(fresh);
            if (fresh(s)) continue;
            try {
                const { nodes, bytes, system } = await d.files.forgetSessionSized(s);
                swept++;
                d.record({ subsystem: "files", kind: "swept", key: s, bytes, detail: { nodes, ...(system ? { stateBytes: system } : {}) } });
            } catch { failed++; }
        }
    }
    d.record({ subsystem: "files", kind: "sweep-done", detail: { swept, failed } });
    return "done";
}

/** The sweep's own alarm: hourly, so a pass a day is reached on a worker that is never restarted. */
const SWEEP_ALARM = "files-sweep";
let sweeping = false;   // state: plumbing — a pass is running in this worker; two starts never overlap

/**
 * The run ids the offscreen document keeps a Python worker for, asked of it without creating it: a pass that asks has
 * already opened it to read the archive. No document, no answer, or one of another shape rejects.
 */
async function offscreenPyRuns(): Promise<string[]> {
    const r = await chrome.runtime.sendMessage({ type: "PY_HELD_RUNS" }) as { runs?: unknown } | undefined;
    const ids = idList(r?.runs);
    if (!ids) throw new Error("no answer");
    return ids;
}

/**
 * Declare the sweep of unheld files and start it: a pass at worker start and on an hourly alarm, each one a no-op until a
 * day has passed since the last started. What holds a session in the worker is passed in, since those modules delete
 * files through this one.
 * @param o `live`: `liveHeldSessions`; `indexed`: whether the session index lists a session; `tasks`: `taskRunIdsStrict`;
 *   `ready`: resolves true once the saved runs, the session store and the session index are loaded; `archived`: the
 *   archive's `hashes` op
 */
export function startFilesSweep(o: Pick<SweepDeps, "live" | "indexed" | "tasks" | "ready" | "archived">): void {
    const lastAt = async (): Promise<number | undefined> => {
        const v = (await chrome.storage.local.get(SWEEP_STAMP_KEY))[SWEEP_STAMP_KEY];
        return typeof v === "number" ? v : undefined;
    };
    defineJob({
        id: "files.sweep",
        title: "Unheld files sweep",
        trigger: "at most once a day, when the worker starts or on the hourly alarm",
        log: { subsystem: "files", start: "sweep", done: ["sweep-done"], failed: ["sweep-skipped"], also: ["swept"] },
        live: async () => {
            const at = await lastAt().catch(() => undefined);
            return { running: sweeping, ...(at != null ? { nextDue: at + SWEEP_EVERY_MS } : {}) };
        },
    });
    const kick = (): void => {
        if (sweeping) return;
        sweeping = true;
        void sweepAgentFiles({
            ...o,
            files: agentFiles(),
            now: Date.now,
            lastAt,
            stampAt: (t) => chrome.storage.local.set({ [SWEEP_STAMP_KEY]: t }),
            pyRuns: offscreenPyRuns,
            record: recordHousekeeping,
        }).catch(() => undefined).finally(() => { sweeping = false; });
    };
    kick();
    try {
        chrome.alarms?.onAlarm.addListener((a) => { if (a.name === SWEEP_ALARM) kick(); });
        void chrome.alarms?.get(SWEEP_ALARM).then((a) => { if (!a) void chrome.alarms.create(SWEEP_ALARM, { periodInMinutes: 60 }); }).catch(() => {});
    } catch { /* no alarms (a test harness) */ }
}
