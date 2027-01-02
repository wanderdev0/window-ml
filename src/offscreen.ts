// Offscreen document for the `python_exec` tool. The service worker can't run WASM, so
// Pyodide (CPython→WASM) lives at this extension-origin page (whose CSP allows
// 'wasm-unsafe-eval'). But Pyodide itself now runs in a DEDICATED WORKER (python-worker.ts),
// NOT this page's main thread: this page shares a renderer process with the extension-origin
// sidebar iframe, so a compute-bound run on the main thread would freeze the sidebar's UI
// (clicks dead, scroll — on the compositor thread — still working). Off-main-thread keeps it
// responsive. This file is now just an id-matched relay: background PY_RUN ⇄ worker message.

// The bound on everything BEFORE a script runs: waiting behind the runs ahead of it, and the cold start (loading
// the runtime and its packages, several seconds and far more on a loaded machine). The 15s cap is the script's,
// so it is armed only once the worker says the script has started; this one exists so something hung AHEAD of a
// run (an unarmed completion, a boot that never finishes) is still cleared.
const PY_START_TIMEOUT_MS = 120000;
// How long a bench Stop waits for its interrupt to end the script before the worker is killed. A GUESS, under the same
// bench rule as SH_LEASE_MS: a Python loop answers the interrupt in about 3 ms, a C call not until it returns, which
// may be minutes, so no number between helps; 1 s is the fallback's honest latency (docs/dev/python-sandbox.md).
export const BENCH_STOP_KILL_MS = 1000;

/**
 * The `chrome.storage.session` key a TEST sets to LENGTHEN the bench Stop's grace (`BENCH_STOP_KILL_MS`): a CI shard can
 * starve the worker past a second, and the row that proves "the interrupt answers, nothing is restarted" would fail for
 * the machine rather than the bench. Not a setting: it is in no config schema, no Settings surface and no page-reachable
 * message, and `chrome.storage.session` is TRUSTED_CONTEXTS — the redteam row that pins that stays the guard. It can
 * only lengthen (`py-lease.ts` `benchStopGraceMs`), so no value makes the bench give up sooner than the product does.
 */
export const BENCH_GRACE_KEY = "ml_bench_stop_grace_ms";
let benchStopGrace = BENCH_STOP_KILL_MS;   // state: test — a test-only override, cached from session storage
const noteBenchGrace = (v: unknown): void => { benchStopGrace = benchStopGraceMs(BENCH_STOP_KILL_MS, v); };
try {
    void chrome.storage.session.get(BENCH_GRACE_KEY).then((g) => noteBenchGrace(g?.[BENCH_GRACE_KEY]), () => { /* absent: the shipped bound */ });
    chrome.storage.onChanged.addListener((c: Record<string, { newValue?: unknown }>, area: string) => {
        if (area === "session" && c?.[BENCH_GRACE_KEY]) noteBenchGrace(c[BENCH_GRACE_KEY].newValue);
    });
} catch { /* no storage in this context: the shipped bound */ }
/** A bench script's result when its Stop had to restart the sandbox: the cost is the point. */
export const BENCH_STOP_KILLED = "Stopped by restarting the sandbox: it did not answer the interrupt, so its variables are gone.";

import { TABLE_NOT_HELD, ValueStore } from "./pointers/value-store";
import { KeptOutput } from "./agent/kept-output";
import { PY_DETACHED_MAX_MS, PY_INTERRUPT_KILL_MS, PY_TIMEOUT_MS, benchStopGraceMs, clampDetachedMs, ringAppend, type CellCancelAnswer, type CellCancelWhy } from "./python/py-lease";
import { htmlToMarkdown } from "./dom/html-to-md";
import { PNG_DATA_URL } from "./session/image-compact";
import { defineState } from "./state-registry";
import { mirroredWheel } from "./python/pkg-mirror-db";
import { reapDelay, longTimeout, DEFAULT_REAP_BETWEEN_MS } from "./python/py-reap";
import { createPdfHost } from "./pdf/pdf-host";
import { type PdfMessage, type PdfReadReply, type PdfRenderReply } from "./pdf/pdf-wire";
import { b64ToBytes, bytesToB64 } from "./contract/bytes-b64";
import { importTestCode } from "./python/pkg-install-test";
import { attachFiles, beginCellEdits, detachFiles, endCellEdits, filesMessage, readWholeFile, setFilesReader } from "./python/files-host";
import type { CellEdits } from "./session/cell-edits";
import { ML_TABLE_FILE_MAX, tableAnswerBytes } from "./python/table-answer";
import { fakeKeyOf } from "./sw/ml-wire-serve";
import { CellVars } from "./python/cell-vars";
import { VarsStore } from "./pointers/vars-store";
import type { FakedForm } from "./secret-fake";
import { createFilesSource } from "./python/files-source";
import { RangedReader } from "./session/ranged-reader";
import { AgentFiles } from "./session/agent-files";
import { fsServer } from "./session/fs-serve";
import { filesListServer, notifyingCommits } from "./session/files-list-serve";
import { THUMB_SIDE, THUMB_SOURCE_MAX, filesThumbServer, type ThumbDrawn } from "./session/files-thumb-serve";
import { filesPreviewServer } from "./session/files-preview-serve";
import { mountBookServer } from "./session/mount-book-serve";
import { createXlsxHost } from "./session/xlsx-host";
import { filesManageServer } from "./session/files-manage-serve";
import { filesReadServer } from "./session/files-read-serve";
import { maskName } from "./secret-mask";
import { createImageWorkers } from "./image-workers";
import type { SlotWorker } from "./worker-slot";
import { scanCode } from "./python/pkg-scan";
import { readScan, type ScanResult } from "./python/pkg-scan-note";
import { holdResult, takeResult } from "./python/py-held-results";
import { CELL_NOT_SENT, JsHost, jsTableRefusal, type JsWorkerLike } from "./js-sandbox/js-host";
import { shownText } from "./python/pkg-card";
import { MARKED_AGAIN, MARKED_FIRST, postMarks } from "./python/py-mark";
import { nsResetLine } from "./python/ns-reset";
import { SnapshotStore } from "./python/snapshot-host";
import { SnapshotRuns, restoredLine, type Restored, type StateAnswer, type StateWish } from "./python/snapshot-runs";
import { PYTHON_BUILD_FILE, readBrowserRow, readBuildRow, type AgentData } from "./python/snapshot-build";
import { makeHideRule } from "./session/files-hide-rule";
import type { HideEntry } from "./files-hide";
import { askSiteOf } from "./ask-site";
import { placedNames } from "./session/step-names";
import { sentSiteOf } from "./ask-values";

// The value store, reached here rather than in the worker: stored bytes are TRANSFERRED to the worker (no copy), and the
// one copy is the worker's, into Pyodide's memory. A returned frame's IPC comes back the same way and is written here,
// under the budget the service worker sent with the run (this document cannot read the settings).
let values: ValueStore | null = null;
let writeBudget = 0;
const store = (): ValueStore => values ??= new ValueStore({
    budgetBytes: () => writeBudget,
    onEvict: (e) => reportHousekeeping({ subsystem: "value-store", kind: "evict", reason: e.reason, key: e.key, bytes: e.shared ? 0 : e.bytes, ...(e.source || e.shared ? { detail: { ...(e.source ? { source: e.source } : {}), ...(e.shared ? { shared: true } : {}) } } : {}) }),
});

// `/files` in Python (files-host.ts) and `ml.fs`: the reader over this document's value store and the shelf the worker holds,
// bound by the session's hiding rules (POLICIES.md, "Hiding files", ruling 34), which the worker resolves; and the store of
// what a session's runs write under `agent/` (agent-files.ts), its quota asked of the worker at each file opened for
// writing. A file discarded unwritten is noted in the store and in the run log.
const filesHide = makeHideRule(async (session) => ((await chrome.runtime.sendMessage({ type: "FILES_HIDE_LIST", session })) as { entries?: HideEntry[] | null } | undefined)?.entries ?? null);   // state: plumbing — one rule for the one reader
chrome.runtime.onMessage.addListener((msg: { type?: unknown } | undefined, sender) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (msg?.type === "FILES_HIDE_CHANGED") filesHide.forget();
    return false;
});
const agentFiles = new AgentFiles();   // state: plumbing — a handle to the ml-agent-files database, declared as session.files
const filesSource = createFilesSource({ store, send: (m) => chrome.runtime.sendMessage(m) });   // state: plumbing — the shelf the one reader reads
const filesReader = new RangedReader({ hidden: filesHide.rule, hiddenWhy: filesHide.why, hiddenAt: filesHide.at,   // state: plumbing — the one reader, a channel per worker
    source: filesSource,
    agent: agentFiles,
    quotaBytes: async (session) => {
        const bytes = (await chrome.runtime.sendMessage({ type: "FILES_QUOTA", session }) as { bytes?: unknown } | undefined)?.bytes;
        if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0) throw new Error("the quota could not be read");
        return bytes;
    },
    // What statfs caps the quota left with: the browser's estimate for this extension's storage, rounded by the browser.
    storageFree: async () => {
        const e = await navigator.storage?.estimate?.();
        return e && typeof e.quota === "number" && typeof e.usage === "number" ? Math.max(0, e.quota - e.usage) : null;
    },
    onLost: (rec) => {
        void agentFiles.noteLost(rec).catch(() => { /* the run log still has it */ });
        try { chrome.runtime.sendMessage({ type: "FILES_LOST", ...rec }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
    },
    onSplice: (rec) => {
        try { chrome.runtime.sendMessage({ type: "FILES_SPLICED", ...rec }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
    },
});
/** Tells the worker a commit changed a session's files, so whoever watches it hears `files-changed`. */
const committed = (session: string): void => {
    try { chrome.runtime.sendMessage({ type: "FILES_COMMITTED", session }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
};
// A cell's before copies live only while this document holds the cell open: any found now are a dead document's.
void agentFiles.cellDropAll().catch(() => { /* the next document tries again */ });
// A commit through Python's channel changed the session's files.
setFilesReader(() => notifyingCommits(filesReader.openChannel("files"), committed));
// ml.fs (fs-serve.ts): a channel per isolated exec on the same reader, its session the worker's word; a commit through it is
// reported as Python's is. The worker forwards write ops only when the run's server allows them (iso-channel.ts `fsWrites`).
const fsChannels = fsServer(() => notifyingCommits(filesReader.openChannel("files"), committed));   // state: plumbing — an exec's channel, closed with it
// files.list (files-list-serve.ts): one directory a request, a fresh channel each time, the session the worker's word.
const filesList = filesListServer({
    open: () => filesReader.openChannel("files", { formsOnce: true, person: true }),
    attachedCount: async (session) => (await filesSource.attached(session)).length,
    agentCount: async (session) => (await agentFiles.stats(session)).files,
    attachments: (session, detail) => filesReader.attachments(session, detail),
});
// files.thumbnail (files-thumb-serve.ts): one file a request, a fresh channel each time, the session the worker's word;
// drawn in the image worker one at a time under a wall-clock cap (thumb-host.ts).
// Its own image worker, never the compaction's: a thumbnail's timeout kill fails only thumbnails (image-workers.ts).
const imageWorkers = createImageWorkers(() => new Worker(chrome.runtime.getURL("image-worker.js")) as unknown as SlotWorker);
const filesThumb = filesThumbServer({
    open: () => filesReader.openChannel("files", { formsOnce: true }),
    draw: (req) => imageWorkers.draw(req),
});
/**
 * Draw a folder-on-disk file's thumbnail from bytes the worker read from the host (files-mounts.ts), in the same image
 * worker as a shelf file's: the request is checked again here, and anything off its shape is refused undrawn.
 * @param msg `{ bytes: base64, width, height }`
 */
async function drawSent(msg: { bytes?: unknown; width?: unknown; height?: unknown }): Promise<ThumbDrawn> {
    const side = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= THUMB_SIDE;
    if (typeof msg.bytes !== "string" || !side(msg.width) || !side(msg.height)) return { refused: "error" };
    const bytes = b64ToBytes(msg.bytes);
    if (!bytes || bytes.length > THUMB_SOURCE_MAX) return { refused: "error" };
    try { return await imageWorkers.draw({ bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, width: msg.width, height: msg.height }); }
    catch { return { refused: "error" }; }
}

// files.preview (files-preview-serve.ts): the start of one file a request, through the model's reader (hide rule and mask),
// a fresh channel each time, the session the worker's word; nothing is kept once the answer is sent.
// An `.xlsx` is read whole and parsed in its own worker, which holds no registered value; its cells are masked here.
const xlsxHost = createXlsxHost(() => new Worker(chrome.runtime.getURL("xlsx-worker.js")) as unknown as SlotWorker);   // state: plumbing
const filesPreview = filesPreviewServer({
    open: () => filesReader.openChannel("files", { formsOnce: true }),
    parse: xlsxHost.parse,
    forms: (session) => filesSource.secretForms(session),
});
// The same for a workbook in a folder on disk (mount-book-serve.ts): its bytes are pulled from the worker by a ticket.
const mountBooks = mountBookServer({
    parse: xlsxHost.parse,
    forms: (session) => filesSource.secretForms(session),
    pull: (ticket, offset) => chrome.runtime.sendMessage({ type: "FILES_BOOK_CHUNK", ticket, offset }),
});
// files.delete and files.rename (files-manage-serve.ts): the person's own change, one transaction on a fresh channel, the
// session the worker's word; the names it is told by are masked as a listing masks them.
const filesManage = filesManageServer({
    open: () => filesReader.openPersonChannel(),
    shown: async (session, path) => { const forms = await filesSource.secretForms(session); return path.split("/").map((n) => maskName(n, forms)).join("/"); },
    onCommit: committed,
});
// files.read (files-read-serve.ts): one range of one file for the person's Download, through the model's reader.
const filesRead = filesReadServer({ open: (onMasked) => filesReader.openChannel("files", { formsOnce: true, onMasked }) });
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;   // the service worker's word only, like every message here
    if (msg?.type === "FS_CALL") { void fsChannels.call(msg.key, msg.session, msg.op, msg.args).then(sendResponse); return true; }
    if (msg?.type === "FS_END") fsChannels.end(msg.key);
    if (msg?.type === "FILES_LIST") { void filesList.list(msg.session, msg.path, { cursor: msg.cursor, limit: msg.limit, detail: msg.detail === true }).then(sendResponse); return true; }
    if (msg?.type === "FILES_THUMB") { void filesThumb.thumbnail(msg.session, msg.path).then(sendResponse); return true; }
    if (msg?.type === "FILES_THUMB_DRAW") { void drawSent(msg).then(sendResponse); return true; }
    if (msg?.type === "FILES_DELETE") { void filesManage.remove(msg.session, msg.path).then(sendResponse); return true; }
    if (msg?.type === "FILES_RENAME") { void filesManage.rename(msg.session, msg.from, msg.to).then(sendResponse); return true; }
    if (msg?.type === "FILES_READ") { void filesRead.read(msg.session, msg.path, msg.offset, msg.length, msg.version).then(sendResponse); return true; }
    if (msg?.type === "FILES_BOOK") { void mountBooks.book(msg).then(sendResponse); return true; }
    if (msg?.type === "FILES_PREVIEW") { void filesPreview.preview(msg.session, msg.path, msg.max, msg.sheet).then(sendResponse); return true; }
    return undefined;
});

/**
 * A returned DataFrame larger than its preview → the value store, named on the result as `valueKey` (POINTER_VALUES
 * slice 6). The IPC bytes never go further: an ArrayBuffer does not survive the message to the service worker. A
 * frame the budget cannot hold is reported and left unstored; the run still succeeds with its preview.
 */
async function storeReturnedTable(r: PyResult & { ipc?: ArrayBuffer }, budget: unknown): Promise<PyResult> {
    const { ipc, ...rest } = r;
    if (!ipc || !(typeof budget === "number" && budget > 0)) return rest;
    writeBudget = budget;
    try { return { ...rest, valueKey: (await store().put(new Blob([ipc]), { format: "arrow-file", source: "python_exec" })).key }; }
    catch (e) {
        reportHousekeeping({ subsystem: "value-store", kind: "refuse", reason: (e as Error)?.name === "ValueTooLarge" ? "budget" : "error", bytes: ipc.byteLength, detail: { source: "python_exec" } });
        return rest;
    }
}

// `bootMs`/`runMs` come from the WORKER, which is the executor — anything measured downstream of it is
// measuring the message bus as well. See python-worker.ts.
type PyEnv = { python: string; pyodide: string; packages: { name: string; version?: string }[] };
type PyResult = { edits?: CellEdits; names?: import("./python/name-record").NameRecord; stopped?: "restarted"; prewarm?: "started" | "already" | "warm" | "starting"; ok: boolean; env?: PyEnv; completions?: { name: string; type: string; complete: string }[]; bench?: { id: string; vars: { name: string; type: string; repr?: string }[] }; value?: unknown; stdout: string; error?: string; table?: { columns: string[]; rows: (string | number | null)[][] }; render?: "latex" | "img" | "figure"; bootMs?: number; runMs?: number; nsReset?: string; nsResetAt?: number; nsRestored?: { line: string; bridged: boolean }; dropped?: { count: number; afterCell: number }; fatal?: boolean; notInDialect?: string;
    /** This document's word, never the worker's: the inside try was refused by the outside mark (py-mark.ts). */
    marked?: true;
    /** This document's word, never the worker's: this cell's post set the outside mark. */
    markSet?: true;
    /** This document's word, never the worker's: the key it stored the returned table's whole under. */
    valueKey?: string };

// One worker per PRINCIPAL (PYODIDE_LOCKDOWN.md step 1): a worker-hosted run, a page, `full`. A principal
// change is a new worker, never a reused one — a patch one principal left in module state must not reach
// the next. The workers are same-origin (extension page → chrome-extension:// worker), so they need no
// web_accessible_resources entry; they inherit this page's 'wasm-unsafe-eval' CSP.
// `flag` is the worker's interrupt buffer (`py.setInterruptBuffer`): writing 2 raises `KeyboardInterrupt` at the next
// bytecode. A SharedArrayBuffer, which an extension page has without COOP/COEP; absent where it is not (a test world).
type PyWorkerEntry = { w: Worker; readonly: boolean; flag?: Int32Array };
const workers = new Map<string, PyWorkerEntry>();   // state: plumbing — one Python worker per principal
// Principals whose worker was killed and whose next spawn is a RESPAWN: the kept bench namespace died with
// the old worker, and the new one starts from empty. The respawn writes the housekeeping record that the
// bench's "sandbox restarted" banner is the human face of (docs/dev/housekeeping.md).
const respawned = new Set<string>();   // state: plumbing — principals awaiting a respawn housekeeping record
// ROOT C (docs/spec/PYTHON_DIALECT.md, "The namespace"): a run's kept namespace and what it holds, from the
// last cell's scope manifest (`bench.vars`, PERSISTENT_RUNTIME_SPEC.md). The live dict is the worker's; this is
// the copy the state inspector reads (no `ml.current` path reaches it). Dropped with the run's session (`PY_DELETE_RUN`), its worker, or the idle reap; a turn's end (`PY_END_TURN`) leaves it.
const runNsVars = new Map<string, { id: string; vars: { name: string; type: string }[] }>();   // state: python.run-namespace
// THE OUTSIDE MARK (py-mark.ts; PYTHON_DIALECT.md, "What an inside run may leave behind is data, never code"): a worker
// that was posted a cell outside the dialect, set BEFORE the post, here and never from anything the worker says. Every
// later inside post to it is answered here and never sent. Keyed by the Worker object, so a fresh one (reap, kill,
// restart) is unmarked; `told` is whether the model has been told once in this worker.
const outsideMarks = new WeakMap<Worker, { told: boolean }>();   // state: python.outside-mark
// Which workers hold a dict for a run: `run:<id>` for its readonly cells, and the SHARED `full` worker for its full
// ones. A delete must reach every one of them, and a kill of one (the `full` worker included) is a loss for every run it
// held. Recorded when a cell of the run is posted to a worker, since the worker creates the dict before the cell runs:
// this is the ONE record of "has a dict", and nothing reads a returned manifest as a proxy for it.
const runPrincipals = new Map<string, Set<string>>();   // state: plumbing — run id → principals holding its dict
// A run whose kept namespace a kill or cold start WIPED, waiting to tell the next cell. Keyed by the run.
const nsLoss = new Map<string, { at: number; reason: string }>();   // state: plumbing — one loss note per wiped run
defineState({
    id: "python.run-namespace", scope: "run", realm: "offscreen", audience: "model", lostOn: ["idle", "offscreen-close", "browser-restart"],
    describe: "The run's Python namespace: the live names and their types, shared across the run's cells and turns until its session is released or archived, or its worker is reaped or dies.",
    read: ({ runId }) => runId ? runNsVars.get(runId) : undefined,
});
// The principals whose worker was handed a tier 3 library (an inside run's `libraries`, or a library op): the ones a
// removal restarts, since nothing unloads a module (READONLY_LIBRARY_MANIFEST.md, ruling D). Cleared with the worker.
const libraryPrincipals = new Set<string>();   // state: plumbing — which live workers may hold a library module
let libraryRemovals = 0;   // state: plumbing — counts the removals, so a cell that waited here knows one came meanwhile
// THE IDLE REAP (py-reap.ts): a principal's worker is shut once it has sat idle long enough, unless its live turn asked
// to keep it. One timer per idle worker, cleared when the principal posts again.
const reapTimers = new Map<string, ReturnType<typeof setTimeout>>();   // state: plumbing — one idle clock per worker
const keptPrincipals = new Set<string>();   // state: plumbing — `run:<id>` workers whose live turn asked to keep them
// Runs whose turn `PY_END_TURN` (or `PY_DELETE_RUN`) ended: a keep naming one arms nothing unless its cell says its turn is live again (a
// resumed turn of the same run id). Bounded, oldest first: a run that is never resumed leaves one short string.
const ENDED_RUNS_MAX = 256;
const workerUses = new Map<string, number>();   // state: plumbing — how often each principal's worker was asked for: a reap's ask sees a use inside its window
const endedRuns = new Set<string>();
// How long a worker holding a namespace between turns may sit idle: the person's `pythonIdleMinutes`, as the last
// `PY_END_TURN` carried it.
let betweenTurnsMs = DEFAULT_REAP_BETWEEN_MS;   // state: plumbing — the between-turns idle reap delay, from the service worker's last word
defineState({
    id: "python.outside-mark", scope: "run", realm: "offscreen", audience: "human", lostOn: ["idle", "offscreen-close", "browser-restart"],
    describe: "Whether the run's Python worker was posted a cell outside the read-only dialect, so no later cell there is tried inside it; gone with the worker.",
    read: ({ runId }) => { const w = runId ? workers.get(`run:${runId}`)?.w : undefined; return w && outsideMarks.has(w) ? true : undefined; },
});
defineState({
    id: "python.ended-runs", scope: "run", realm: "offscreen", audience: "human", lostOn: ["offscreen-close", "browser-restart"],
    describe: "Whether the run's turn has ended, so a keep that arrives unstamped afterwards arms nothing (py-reap.ts); bounded to the last 256 ended runs.",
    heldOnly: true,
    read: ({ runId }) => runId && endedRuns.has(runId) ? true : undefined,
});
let nextId = 1;
// `worker`: the stamp came from the service worker (not a content script), so the cell's start may be told for it (PY_STARTED `client`).
type WireStamp = { client: string; run: string | null; worker?: true; probe?: true };
// `cell` names a worker-hosted run's LEASED cell (the service worker's id for it, py-lease.ts): its start is told to the
// service worker, its cap is the detached ceiling, its output is kept in `ring` for `task tail`, and a cancel reaches it
// by that id. `stopOnStart` is a cancel that came before the cell started, done when it does. `cancel` answers that
// cancel early when the run ended on its own before the kill: the run's own result is still on its way and is kept.
const pending = new Map<number, { resolve: (r: PyResult) => void; timer: ReturnType<typeof setTimeout>; streamId?: string; armOnStart?: boolean; principal: string; wire?: WireStamp; spending?: boolean; bench?: boolean; started?: boolean; stopping?: boolean; stopWhy?: CellCancelWhy; cell?: string; inside?: boolean; detachedMaxMs?: number; ring?: KeptOutput; stopOnStart?: () => void; markSet?: boolean; cancel?: (a: CellCancelAnswer) => void; edits?: boolean; scope?: string; place?: { ns: string; order: number } }>();   // state: plumbing
// WHERE A CELL RAN, for its names record (docs/spec/CELL_FACTS.md, "The names a cell set"): one id per worker and run, and the
// cells started there so far. Given here as the cell starts, since what the sandbox says of itself can be forged. A new
// worker (a restart, a reap) and a dropped namespace (`forgetPlaces`) get a new id.
const cellPlaces = new WeakMap<Worker, Map<string, { ns: string; next: number }>>();   // state: plumbing — keyed by the Worker object, gone with it

/** The next cell's place in the run's namespace on this worker. */
function nextPlace(w: Worker, run: string): { ns: string; order: number } {
    const byRun = cellPlaces.get(w) ?? cellPlaces.set(w, new Map()).get(w)!;
    const at = byRun.get(run) ?? byRun.set(run, { ns: crypto.randomUUID(), next: 0 }).get(run)!;
    return { ns: at.ns, order: at.next++ };
}

/** A run's namespace on a principal's worker is dropped: a later cell there starts another one. */
function forgetPlaces(principal: string, run: string): void {
    const w = workers.get(principal)?.w;
    if (w) cellPlaces.get(w)?.delete(run);
}

/** One pending run, as `pending` holds it. */
type PendingEntry = typeof pending extends Map<number, infer E> ? E : never;
// THE `ml` WIRE (ML_WIRE.md): which worker a client handle's answers go back to. The handle is this
// document's to stamp — the worker never sees it (LANE_1_PR2_DESIGN.md "Who stamps the handle"). An
// `ask` first answer is NOT relayed down: the cell's `send` stays pending until the later `ML_ANSWER`
// push, matched by `client`, arrives here.
// `sandbox` is whose cell the entry serves: one handle is bound to ONE sandbox at a time, and each side relays a call only
// on an entry that is its own, so even two equal handles never carry one sandbox's answer to the other's worker.
const wireByClient = new Map<string, { sandbox: "py" | "js"; post: (m: unknown, transfer?: Transferable[]) => void; runMsgId: number; principal: string; fakeKey: string; calls: Map<number, string>; vars?: CellVars }>();   // state: plumbing — one in-flight cell each

/**
 * What a cell reads when the service worker never answered its `ml` call: the relay's message was rejected because the
 * worker stopped (an eviction, a reload) while the call was in flight, whether it waited on a card or was running. This
 * document cannot tell which, nor whether the call's effect already happened, so the text says only that, and never
 * Chrome's own transport message (ASYNC_CALLS.md, "After a worker eviction").
 * @param call the member the cell called (`fetch`, `sh`, …)
 */
export const restartedCallText = (call: string): string => `ml.${call}: the extension restarted before this call answered. It may not have run.`;

/**
 * Unbind a Python cell's wire handle at its end, whichever end it is (a result, a kill, a timeout): the entry is the
 * cell's own only while it is Python's and names this cell's run id, so a later bind of the same handle is left alone.
 * @param id the cell's `PY_RUN` id
 * @param wire the cell's wire stamp, absent for a cell with no wire
 */
function unbindPyWire(id: number, wire: WireStamp | undefined): void {
    if (!wire) return;
    const entry = wireByClient.get(wire.client);
    if (entry?.sandbox === "py" && entry.runMsgId === id) wireByClient.delete(wire.client);
}

/** The names in the store `ml.vars` keeps its values in, as this document reaches it. */
const varsStore = (): VarsStore => varsNames ??= new VarsStore(store());
let varsNames: VarsStore | undefined;   // state: plumbing — a handle on the shared database

/** The `ml.vars` relay of a cell whose result is held for a worker that restarts (`PY_RESULT`), by the result. */
const varsOfResult = new WeakMap<object, CellVars>();   // state: plumbing — gone with the held result

/** A cell's secret forms with their fakes, from the service worker, or null when they cannot be read. */
async function cellForms(session: string): Promise<FakedForm[] | null> {
    try {
        const got = await chrome.runtime.sendMessage({ type: "FILES_SECRET_FORMS", session }) as { forms?: FakedForm[] | null } | undefined;
        return Array.isArray(got?.forms) ? got.forms : null;
    } catch { return null; }
}

/**
 * Post a wire call's final answer to the cell that made it. An `ml.table` answer over a stored table or a `/files/` file
 * gets its bytes first (table-answer.ts), read in this document and transferred beside the JSON, never inside it.
 * @param client the client the call came on
 * @param seq the call's seq
 * @param answer the final answer
 */
async function postWireAnswer(client: string, seq: number, answer: unknown): Promise<void> {
    const entry = wireByClient.get(client);
    if (!entry) return;
    const call = entry.calls.get(seq);
    entry.calls.delete(seq);
    // A JS cell has no reader for a table's bytes: refused here, before the store, the file or the secret forms are read.
    const refusal = call === "table" && entry.sandbox === "js" ? jsTableRefusal(answer) : null;
    const ready = refusal ? { answer: refusal } : call === "vars.get" && entry.vars && answer && typeof answer === "object" && "table" in answer
        ? await entry.vars.getTable(answer as Parameters<CellVars["getTable"]>[0])
        : call === "table"
        ? await tableAnswerBytes(answer, {
            stored: async (key) => { const { row, blob } = await store().get(key); return { format: row.format, buffer: await blob.arrayBuffer() }; },
            file: (path) => readWholeFile(entry.principal, path, ML_TABLE_FILE_MAX),
            ...(entry.principal.startsWith("page:") ? { unread: TABLE_NOT_HELD } : {}),
            forms: async () => {
                const forms = await cellForms(entry.fakeKey);
                if (!forms) throw new Error("the secrets could not be read");
                return forms;
            },
        })
        : { answer };
    const mlAnswer = { seq, answer: ready.answer, ...(ready.buffer ? { buffer: ready.buffer } : {}) };
    entry.post({ id: entry.runMsgId, mlAnswer }, ready.buffer ? [ready.buffer] : []);
}

/** The kill's error when it lands during the cancel's spend (the worker's `spending` mark). */
export const SPEND_KILLED = `A task this cell left kept running after it was cancelled and would not stop (most likely inside a C function), so the Python sandbox was terminated after ${PY_TIMEOUT_MS / 1000}s and the cell's result is refused.`;

/** A fatal error's text as one line of at most 300 characters: its last non-empty line, the exception a traceback ends
 * with. Both deaths measured answer one line; the text a Pyodide without the `on_fatal` hook falls back to is the cell's
 * own answer, whose length, and whose source lines in a traceback, the cell decides. */
export function boundCause(text: string): string {
    return (text.split("\n").filter((l) => l.trim()).at(-1) ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** The error a cell gets when it killed the interpreter (ruling 26): the cause, and that the run's Python state is gone. */
export function kernelDied(cause: string): string {
    return `The Python interpreter crashed (${boundCause(cause) || "a fatal Pyodide error"}) and was restarted for the next cell; the same code crashes it again. Everything defined before in this run's Python (its variables, functions and imports) is gone: the next cell starts empty and must define or import again what it needs.`;
}

/** Whether a worker's own error says it ran out of memory: wasm memory that could not grow, or a JS allocation that failed. */
export const MEMORY_DEATH = /out of memory|\bOOM\b|allocation failed|Maximum memory size|Memory\.grow/i;

/** The error a run gets when its worker died of memory (`reason` is the worker's own message): the cause named, and
 *  during the cancel's spend, what the spend was doing (pin 3's shape: the kill names the leftover, not the cell). */
export function memoryKilled(reason: string, spending: boolean): string {
    return spending
        ? `The Python sandbox ran out of memory while the cancel was spending what this cell left (tasks or callbacks it queued), so it was stopped and the cell's result is refused (${reason}).`
        : `The Python sandbox ran out of memory, so it was stopped and the cell's result is refused (${reason}).`;
}

/** Arm a kill for run `id`: when it fires, that run fails with `error` and its worker is terminated,
 *  failing anything queued behind it on that principal. */
function killAfter(id: number, ms: number, error: string | ((why: CellCancelWhy) => string), reason: "timeout" | "start-timeout" | "stopped"): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
        const entry = pending.get(id);
        if (!entry) return;   // already resolved
        let text: string;
        if (reason === "stopped") {
            // A STOP's kill is the one the message can explain: read the interrupt channel AT KILL TIME and say which
            // shape it is (CellCancelWhy). The run may have ENDED with the interrupt never taken (the worker's second
            // slot): its result is already on its way, so there is nothing to kill. Answer the cancel as ended and
            // leave the run to finish; killing here lost a result the person asked to stop a moment after it was
            // produced, and no cause could be named anyway.
            const why = stopWhyOf(entry);
            if (why === "ended") { entry.cancel?.({ how: "ended" }); return; }
            entry.stopWhy = why;
            text = typeof error === "string" ? error : error(why);
        } else {
            text = String(error);   // a timeout's kill carries its own sentence
        }
        pending.delete(id);
        unbindPyWire(id, entry.wire);
        // Past the cell's own code: the cancel was spending a task the cell left, which would not stop (a loop inside a
        // C function is beyond the spend's bound, python-runtime.ts). Not the cell's computation, so not "simplify".
        entry.resolve({ ok: false, stdout: "", error: entry.spending && reason === "timeout" ? SPEND_KILLED : text, ...(reason === "stopped" ? { stopped: "restarted" as const } : {}), ...(entry.markSet ? { markSet: true as const } : {}) });
        killWorker(entry.principal, reason);   // nuke the (still-busy) instance + fail any others queued behind it
    }, ms);
}

/** Why a stopped cell's kill happened, read from its worker's interrupt channel at kill time: still 2 in the SIGINT
 *  slot means the interpreter never looked at it (a C call held the thread); read to 0 means the helper read it and the
 *  cell kept running — it caught KeyboardInterrupt, or its own SIGINT handling let nothing out (signalmodule.c:1898),
 *  and the flag cannot tell those apart; the second slot set means the RUN ENDED with the interrupt still pending (the
 *  worker's `endInterrupt` noted it before its finally cleared the SIGINT slot), so the cell had already ended and the
 *  kill is not needed; no flag means there is no channel to read. The second slot is cleared when an interrupt is
 *  written, so it only ever speaks for the run this stop was meant for. */
function stopWhyOf(entry: PendingEntry): CellCancelWhy | "ended" {
    const flag = workers.get(entry.principal)?.flag;
    if (!flag) return "no-channel";
    if (flag.length > 1 && Atomics.load(flag, 1) === 1) return "ended";
    return Atomics.load(flag, 0) === 2 ? "unread" : "kept-running";
}

/** Tells the worker's housekeeping log what this document decided (docs/dev/housekeeping.md). The worker stamps
 *  it `offscreen` from the sender. Fire-and-forget: a log is never worth failing a run over. */
function reportHousekeeping(report: { subsystem: string; kind: string; reason?: string; key?: string; bytes?: number; ms?: number; detail?: Record<string, string | number | boolean> }): void {
    try { chrome.runtime.sendMessage({ type: "HOUSEKEEPING_REPORT", payload: report }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
}

/** The reasons a namespace drop is not recorded: the session leaves the list, so no session holds the record. */
const SILENT_DROPS: ReadonlySet<string> = new Set(["archived", "deleted"]);

/** The most names a `PY_NS_DROPPED` record carries (`NS_DROPPED_NAMES_MAX`, session-store.ts); the rest are counted in `total`. */
const NS_DROPPED_NAMES_MAX = 50;

/**
 * The ONE place a run's Python namespace is forgotten (docs/spec/ASYNC_CALLS.md, "A run whose tab closed", point 6). It
 * reads `runNsVars` first, deletes it, and posts `PY_NS_DROPPED { run, at, reason, names?, total? }` to the service
 * worker, which writes the session's record. `names` (at most 50, names only) and `total` are absent when `runNsVars`
 * held nothing: an unknown list, never an empty one. It sets `nsLoss`, the note the run's next cell prints, for every
 * reason but the silent ones (no reason, `archived`, `deleted`): those clear it and post nothing.
 * @param run the run whose namespace is gone
 * @param reason why: a kill or reap reason, `tab-closed` or `person`; absent for a run forgotten without a session to hold a record
 */
function dropNamespace(run: string, reason?: string): void {
    const held = runNsVars.get(run);
    runNsVars.delete(run);
    restoredNs.delete(run);   // a restore nobody was told of went with it: the loss is the newer word
    if (reason === undefined || SILENT_DROPS.has(reason)) { nsLoss.delete(run); return; }
    const at = Date.now();
    nsLoss.set(run, { at, reason });
    const names = held ? held.vars.map((v) => v.name).slice(0, NS_DROPPED_NAMES_MAX) : undefined;
    try { chrome.runtime.sendMessage({ type: "PY_NS_DROPPED", run, at, reason, ...(held ? { names, total: held.vars.length } : {}) }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
}

// Terminate one principal's worker and fail its still-pending runs with `reason`. Used on a worker crash and
// on a timeout kill (after the timed-out run itself has been resolved + removed from `pending`). A principal
// respawn (the next run of the same principal) writes the housekeeping record the persistent namespace's
// loss message reads (docs/dev/housekeeping.md): the kept bench namespace died with the worker.
function killWorker(principal: string, reason: string): void {
    const entry = workers.get(principal);
    // ROOT C: a kill wipes every run dict this worker held: its own run's for `run:<id>`, every run's for the
    // legacy shared `full` one (unreachable since `mode` went). Each such run's next cell opens with the loss line (PYTHON_DIALECT.md, "Lifetime and loss").
    const killedRuns = [...runPrincipals].filter(([, ps]) => ps.has(principal)).map(([runId]) => runId);
    const named = reason === "timeout" || reason === "start-timeout" || reason === "library-removed" || reason === "stopped" || reason === "install-deadline" || reason === "kernel-death" || reason === "restore-refused";
    const lossReason = named ? reason : "crashed";
    if (entry) {
        try { entry.w.terminate(); } catch { /* already gone */ }
        workers.delete(principal);
        detachFiles(principal);
        libraryPrincipals.delete(principal);
        clearReap(principal);
        keptPrincipals.delete(principal);
        workerUses.delete(principal);
        respawned.add(principal);   // the next spawn for this principal is a respawn: its kept namespace died
        for (const runId of killedRuns) {
            runPrincipals.get(runId)?.delete(principal);
            dropNamespace(runId, lossReason);
        }
        // A timeout names itself; anything else is the worker's own error message, kept as detail under "crashed".
        reportHousekeeping({ subsystem: "pyodide", kind: "kill", reason: lossReason, key: principal, detail: { queuedRuns: [...pending.values()].filter((p) => p.principal === principal).length, ...(named ? {} : { message: reason }) } });
    }
    for (const [id, p] of [...pending.entries()]) {
        if (p.principal !== principal) continue;
        clearTimeout(p.timer);
        p.resolve({ ok: false, stdout: "", error: MEMORY_DEATH.test(reason) ? memoryKilled(reason, !!p.spending) : `Python worker stopped (${reason}).` });
        pending.delete(id);
        unbindPyWire(id, p.wire);
    }
}

/** Terminate every principal's worker (the offscreen document is going away). */
function killAllWorkers(reason: string): void {
    for (const principal of [...workers.keys()]) killWorker(principal, reason);
}

/** Stop a principal's idle clock: something is about to be posted to its worker, or the worker is gone. */
function clearReap(principal: string): void {
    const t = reapTimers.get(principal);
    if (t !== undefined) { clearTimeout(t); reapTimers.delete(principal); }
}

/** The run whose live namespace a `run:<id>` worker holds, or null (a settled turn, another principal). */
function heldRun(principal: string): string | null {
    if (!principal.startsWith("run:")) return null;
    const run = principal.slice(4);
    return runPrincipals.get(run)?.has(principal) ? run : null;
}

/** Start a principal's idle clock if its worker is idle and may be reaped (py-reap.ts). */
function armReap(principal: string): void {
    clearReap(principal);
    if (!workers.has(principal) || [...pending.values()].some((p) => p.principal === principal)) return;
    const held = heldRun(principal);
    const ms = reapDelay(principal, held !== null, keptPrincipals.has(principal), held !== null && endedRuns.has(held), betweenTurnsMs);
    if (ms === null) return;
    longTimeout(ms, () => { reapTimers.delete(principal); void reapWorker(principal, ms); }, (t) => reapTimers.set(principal, t));
}

/** How long a reaped worker gets to hand over its late drops before it is terminated anyway. */
const REAP_ANSWER_MS = 2000;

/**
 * Shut an idle worker (py-reap.ts). It is asked first for the callables its last cell handed to JavaScript that fired
 * since (cell-gate.ts), which no cell will report now; a live turn's namespace is lost and told on its next cell.
 * @param principal whose worker
 * @param idleMs how long it sat idle
 */
async function reapWorker(principal: string, idleMs: number): Promise<void> {
    const entry = workers.get(principal);
    if (!entry || [...pending.values()].some((p) => p.principal === principal)) return;
    const run = heldRun(principal);
    const between = run !== null && endedRuns.has(run);
    const id = nextId++;
    const usesBefore = workerUses.get(principal) ?? 0;
    const dropped = await new Promise<PyResult["dropped"] | undefined>((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve(undefined); }, REAP_ANSWER_MS);
        pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r?.dropped); }, timer, principal });
        try { entry.w.postMessage({ id, takeDropped: true }); }
        catch { clearTimeout(timer); pending.delete(id); resolve(undefined); }
    });
    // A cell posted while the worker answered: it is not idle any more, and its own answer restarts the clock.
    // A cell that started and finished inside the window is no longer pending, and still means the worker was not idle.
    const busy = (): boolean => workers.get(principal) !== entry || (workerUses.get(principal) ?? 0) !== usesBefore || [...pending.values()].some((p) => p.principal === principal);
    if (busy()) return;
    const write = run !== null && stateRuns.has(run) ? await snapshots.take(run) : null;
    // A cell posted while the image was taken: the worker lives on, and the image is older than the run already.
    if (busy()) return;
    try { entry.w.terminate(); } catch { /* already gone */ }
    workers.delete(principal);
    write?.();   // with nobody waiting; a new worker of the run waits for it
    libraryPrincipals.delete(principal);
    keptPrincipals.delete(principal);
    workerUses.delete(principal);
    clearReap(principal);   // the answer above re-armed it
    if (run) {
        runPrincipals.get(run)?.delete(principal);
        dropNamespace(run, between ? "idle-between-turns" : "idle");
    }
    reportHousekeeping({ subsystem: "pyodide", kind: "reap", key: principal, ms: idleMs, detail: { live: run !== null, ...(between ? { between: true } : {}) } });
    const ofRun = principal.startsWith("run:") ? principal.slice(4) : null;
    if (ofRun && (run || dropped)) {
        try { chrome.runtime.sendMessage({ type: "PY_REAPED", run: ofRun, live: run !== null, ...(between ? { between: true } : {}), ...(write ? { saving: true } : {}), idleMs, ...(dropped ? { dropped } : {}) }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
    }
}

function ensureWorker(principal: string, readonly: boolean): Worker {
    clearReap(principal);
    workerUses.set(principal, (workerUses.get(principal) ?? 0) + 1);
    const existing = workers.get(principal);
    if (existing) return existing.w;
    // `name` is how the worker knows which sandbox it is: a readonly worker boots locked down (`lockdownReadonly`),
    // a full worker is never locked. One Worker per principal is one REALM per principal — a second Pyodide
    // cannot boot in a realm `lockdown()` froze.
    const w = new Worker(chrome.runtime.getURL("python-worker.js"), { name: readonly ? "readonly" : "full" });
    // EVERY post to this worker, from any module (files-host.ts too), is classified first: one whose kind runs code a cell
    // supplied, ungated, or that the table does not know, marks the worker before it is sent (py-mark.ts WORKER_POSTS).
    const post = w.postMessage.bind(w);
    w.postMessage = ((msg: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
        if (postMarks(msg as Record<string, unknown>) && !outsideMarks.has(w)) outsideMarks.set(w, { told: false });
        post(msg, transfer as Transferable[]);
    }) as Worker["postMessage"];
    // The interrupt buffer goes first, before any run is posted, so the worker holds it when the runtime boots.
    // Two Int32 slots: [0] the SIGINT the interpreter polls (2 from us, 0 once it has read it), [1] the note the
    // worker's `endInterrupt` leaves when a run ends with that SIGINT still pending, which is not a kill (`stopWhyOf`).
    const flag = typeof SharedArrayBuffer === "function" ? new Int32Array(new SharedArrayBuffer(8)) : undefined;
    if (flag) w.postMessage({ interruptBuffer: flag });
    // A worker-hosted run's worker also gets `/files` (files-host.ts), its channel's memory posted before any run.
    attachFiles(principal, w);
    // A respawn after a kill: the old worker's kept bench namespace died with it, and this one starts empty.
    // The record is the log's account of the loss the bench's "sandbox restarted" banner shows the person.
    if (respawned.delete(principal)) {
        reportHousekeeping({ subsystem: "pyodide", kind: "respawn", key: principal, detail: { mode: readonly ? "readonly" : "full" } });
    }
    /**
     * The pending run a message from THIS worker names, or undefined. `pending` is one map over every principal, keyed by
     * a sequential id any worker can name, so a worker may act only on its own principal's runs: another's id is refused,
     * recorded once with nothing of the message, and leaves that run as it was. Every branch below that reads an entry
     * reads it through here (tests/offscreen-worker-ids.test.mjs enumerates them).
     * @param id the id the message names
     * @param branch which branch asked, for the record
     * @returns the entry, when it is this worker's
     */
    const own = (id: unknown, branch: string): PendingEntry | undefined => {
        const entry = typeof id === "number" ? pending.get(id) : undefined;
        if (!entry || entry.principal === principal) return entry;
        reportHousekeeping({ subsystem: "pyodide", kind: "foreign-id", reason: branch, key: principal });
        return undefined;
    };
    w.onmessage = (e: MessageEvent) => {
        // A `/files` request from the mount: served by the run's channel, never a reply to a run.
        if (filesMessage(principal, e.data)) return;
        // The runtime finished starting (not a reply to anything): what started it and how long it took.
        if (e.data?.booted) {
            reportHousekeeping({ subsystem: "pyodide", kind: "cold-start", reason: e.data.by === "prewarm" ? "prewarm" : "run", ms: e.data.ms, key: principal });
            return;
        }
        // A `partial` message is a LIVE stdout chunk (opt-in streaming) — forward it to the background keyed by
        // this run's streamId (the page requestId), which relays it to the page; DON'T resolve the run.
        if (e.data?.partial) {
            const entry = own(e.data.id, "partial");
            // A leased cell's output is kept here, bounded, for `task tail`: the service worker keeps no copy.
            if (entry?.cell !== undefined) (entry.ring ??= new KeptOutput(ringAppend)).push(String(e.data.chunk ?? ""), e.data.ts);
            if (entry?.streamId) chrome.runtime.sendMessage({ type: "PY_STDOUT", streamId: entry.streamId, chunk: String(e.data.chunk ?? ""), ts: e.data.ts }).catch(() => { /* no receiver → drop */ });
            return;
        }
        // The cell's own code is done and its cancel is spending the tasks it left: a kill from here on is named for it.
        if (e.data?.spending) {
            const entry = own(e.data.id, "spending");
            if (entry) entry.spending = true;
            return;
        }
        // The USER'S CELL is starting (runtime up, prelude done, this run's turn): its own 15s begins now.
        if (e.data?.started) {
            const entry = own(e.data.id, "started");
            if (entry) entry.started = true;   // the one a bench Stop may interrupt (`PY_INTERRUPT`)
            if (entry?.wire?.run && !entry.place) entry.place = nextPlace(w, entry.wire.run);
            // The cell's edit scope opens as its own code starts, on its run's channel: a worker runs one cell at a time.
            if (entry?.edits && entry.scope === undefined) entry.scope = beginCellEdits(principal);
            // Read BEFORE the kill timer is set below, so the cell is killed no earlier than `startedAt` + its limit: the
            // worker moves the cell's ask deadline to this stamp (`anchorDeadline`, ml-wire-serve.ts), never past the kill.
            const startedAt = Date.now();
            // A LEASED cell: the service worker starts its lease now (it detaches the call past it), and the sandbox holds
            // it to the detached ceiling instead of the 15 s, which the lease replaces.
            if (entry?.cell !== undefined && !entry.stopping) {
                clearTimeout(entry.timer);
                // The worker's cap (the person's `detachedTaskMaxMin`), clamped to the ceiling; absent, the ceiling.
                const cap = clampDetachedMs(entry.detachedMaxMs);
                entry.timer = killAfter(e.data.id, cap, `The Python cell ran past ${cap % 60_000 === 0 ? `${cap / 60_000} min` : `${Math.round(cap / 1000)} s`} and the sandbox was terminated; this run's names are lost.`, "timeout");
                try { chrome.runtime.sendMessage({ type: "PY_STARTED", cell: entry.cell, ...(entry.wire?.worker ? { client: entry.wire.client, startedAt } : {}) }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
            } else if (entry?.armOnStart && !entry.stopping) {
                clearTimeout(entry.timer);
                entry.timer = killAfter(e.data.id, PY_TIMEOUT_MS, `Python run exceeded ${PY_TIMEOUT_MS / 1000}s and was terminated — simplify the computation or reduce the input size.`, "timeout");
                // No lease to start, but the cell's wire client has an ask deadline counted from its open: re-anchor it.
                if (entry.wire?.worker) { try { chrome.runtime.sendMessage({ type: "PY_STARTED", client: entry.wire.client, startedAt }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ } }
            }
            if (entry?.stopOnStart) { const stop = entry.stopOnStart; entry.stopOnStart = undefined; stop(); }
            return;
        }
        // THE `ml` WIRE CALL (ML_WIRE.md): the cell's request, stamped HERE with the client handle and the run
        // this document is executing for it. The worker never sees either — it posts `{ seq, call, args }` only.
        if (e.data?.mlCall && typeof e.data.id === "number") {
            // Another principal's id has no wire here: the sender is answered as a cell with none, and the victim's stamp is never used.
            const entry = own(e.data.id, "ml-call");
            const wire = entry?.wire;
            const { seq, call, args, site, table } = e.data.mlCall as { seq: number; call: string; args: unknown[]; site?: unknown; table?: unknown };
            const placed = sentSiteOf(site);   // display only: a bad one is dropped here, and the worker checks it again
            if (!wire || wireByClient.get(wire.client)?.sandbox !== "py") {
                w.postMessage({ id: e.data.id, mlAnswer: { seq, answer: { seq, error: { code: "Refused", message: "this cell has no ml wire" } } } });
                return;
            }
            wireByClient.get(wire.client)?.calls.set(seq, String(call));
            const vars = String(call).startsWith("vars.") ? wireByClient.get(wire.client)?.vars : undefined;
            const send = (row?: { key: string; bytes: number }) => chrome.runtime.sendMessage({ type: "ML_CALL", client: wire.client, run: wire.run, seq, call, args: args ?? [], ...(placed ? { site: placed } : {}), ...(row ? { table: row } : {}) });
            // A DataFrame's bytes, moved from the worker beside the call: stored here, for the run this cell is executed for.
            (vars && call === "vars.set" && table instanceof ArrayBuffer ? vars.setTable(seq, table, send) : send())
                .then(async (answer: any) => {
                    vars?.heard(call, args?.[0], answer);
                    if (vars && CellVars.forgotten(answer)) {
                        const lost = await vars.lost();
                        if (lost) return postWireAnswer(wire.client, seq, { seq, error: { code: "Failed", message: lost } });
                    }
                    // An `ask` first answer is NOT final: the cell suspends, and the later `ML_ANSWER` push
                    // (matched by client) is what resolves it. Hold here; do not post `mlAnswer` yet.
                    if (answer && typeof answer === "object" && "ask" in answer) return;
                    return postWireAnswer(wire.client, seq, answer ?? { seq, error: { code: "Failed", message: "the wire returned no answer" } });
                }, async () => {
                    // Only the MESSAGE rejected: the worker stopped before it answered. Chrome's transport text never reaches the cell.
                    const lost = await vars?.lost();
                    w.postMessage({ id: e.data.id, mlAnswer: { seq, answer: { seq, error: { code: "Failed", message: lost || restartedCallText(String(call)) } } } });
                });
            return;
        }
        // Where the cell is stopped while a call of it waits: the position alone, stamped here like a call. Display only.
        if (e.data?.mlStopped && typeof e.data.id === "number") {
            const wire = own(e.data.id, "ml-stopped")?.wire;
            if (wire && wireByClient.get(wire.client)?.sandbox === "py") {
                const at = askSiteOf((e.data.mlStopped as { at?: unknown }).at) ?? null;
                try { chrome.runtime.sendMessage({ type: "ML_STOPPED", client: wire.client, run: wire.run, at }).catch(() => { /* the worker stopped: the arrow stays as it was */ }); } catch { /* context gone */ }
            }
            return;
        }
        const { id, ...result } = e.data as { id: number } & PyResult;
        const entry = own(id, "result");
        // These fields are this document's alone: whatever the worker sent under those names is dropped.
        delete result.marked;
        delete result.markSet;
        delete result.nsRestored;
        delete result.valueKey;
        if (entry?.markSet) result.markSet = true;
        // Which names the cell set, with the place given above: only the service worker's own cell of a run carries them.
        const names = placedNames(result.names, entry?.wire?.worker ? entry.place : undefined);
        delete result.names;
        if (names) result.names = names as PyResult["names"];
        // THE KERNEL'S DEATH (ruling 26): the worker says its interpreter fatally failed. The cell is answered with that,
        // and the worker is ended, so the run's next cell starts a fresh one and opens with the loss line. An install's
        // candidate is not the run's interpreter: it keeps the cause alone (bounded), which installTest reports as a died candidate.
        const died = result.fatal === true;
        if (died) { result.error = principal.startsWith("install:") ? boundCause(String(result.error ?? "")) : kernelDied(String(result.error ?? "")); delete result.fatal; }
        // The first run after a pre-warm: did it find the runtime warm, and how long did it still wait?
        if (result.prewarm === "warm" || result.prewarm === "starting") reportHousekeeping({ subsystem: "pyodide", kind: "prewarm-used", ms: result.bootMs ?? 0, detail: { warm: result.prewarm === "warm" } });
        // ROOT C: keep the run's scope manifest (`bench.vars`, PERSISTENT_RUNTIME_SPEC.md) and open the result
        // with the loss line when this is the first cell after its namespace was wiped (docs/spec/PYTHON_DIALECT.md).
        if (entry?.wire?.run) {
            const runId = entry.wire.run;
            if (result.bench) {
                // Name and type ONLY: a variable's repr is the bench tab's, and this manifest is what the model's state inspector reads.
                runNsVars.set(runId, { id: result.bench.id, vars: result.bench.vars.map(({ name, type }) => ({ name, type })) });
                if (entry.principal) (runPrincipals.get(runId) ?? runPrincipals.set(runId, new Set()).get(runId)!).add(entry.principal);
            }
            // A cell refused as outside the dialect is discarded and asked again outside it: the line waits for that one. So
            // it does past the service worker's own probe of the sandbox, whose answer no model reads.
            const unread = !!(result as { notInDialect?: string }).notInDialect || entry.wire.probe === true;
            const loss = unread ? undefined : nsLoss.get(runId);
            if (loss) {
                nsLoss.delete(runId);
                const line = nsResetLine(loss.at, loss.reason);
                // `nsResetAt` tells the service worker WHICH loss was told, so it does not supply the same one again (`PY_RUN` `loss`).
                Object.assign(result, { stdout: result.stdout ? `${line}\n${result.stdout}` : line, nsReset: line, nsResetAt: loss.at });
            }
            // The same for a state that came back: told once, by the first cell that runs (PYTHON_SNAPSHOT.md, Conditions 4).
            const back = unread ? undefined : restoredNs.get(runId);
            if (back) {
                restoredNs.delete(runId);
                const line = restoredLine(back);
                Object.assign(result, { stdout: result.stdout ? `${line}\n${result.stdout}` : line, nsRestored: { line, bridged: back.bridged } });
            }
        }
        const cellVars = entry?.wire ? wireByClient.get(entry.wire.client)?.vars : undefined;
        if (cellVars && !(result as { notInDialect?: unknown }).notInDialect) varsOfResult.set(result, cellVars);
        if (died && entry) entry.stopWhy = "crashed";   // before the answer: a Stop waiting on this cell says its names are lost
        if (entry) { pending.delete(id); unbindPyWire(id, entry.wire); clearTimeout(entry.timer); entry.resolve(result); armReap(entry.principal); }
        // The kernel death's namespace record is `killWorker`'s (`dropNamespace`, reason "kernel-death"): one writer.
        if (died && workers.get(principal)?.w === w) killWorker(principal, "kernel-death");
    };
    // A worker-level failure (load error, uncaught throw) would otherwise strand every pending run.
    w.onerror = (ev: ErrorEvent) => { if (workers.get(principal)?.w === w) killWorker(principal, ev.message || "crashed"); };
    workers.set(principal, { w, readonly, ...(flag ? { flag } : {}) });
    return w;
}

// ---- A run's installed packages (python_install, docs/plan/repl/PACKAGES_INSTALL.md, slice 4) ----
// The service worker keeps the run's install record and sends it with every cell of the run; this document reads the
// wheels a worker does not hold yet from the mirror (re-hashed as they are read) and hands them over with the cell, and
// the worker unpacks them after its lockdown. Honoured only on a run's own cell, which only the service worker sends.
/** One wheel of a run's install record, as the service worker names it. */
type WheelRef = { filename: string; sha256: string };
/** A wheel with its bytes, as the Python worker takes it. */
type WheelBytes = WheelRef & { bytes: ArrayBuffer };
// The sha256s each live worker was handed; a new worker (a respawn, a reap) has no entry, so it is handed them all.
const wheelsIn = new WeakMap<Worker, Set<string>>();   // state: plumbing — keyed by the Worker object, gone with it

/** The install record a message carries, when it is one: an array of wheel names with a 64-hex sha256. */
function wheelRefs(v: unknown): WheelRef[] {
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is WheelRef => !!x && typeof x.filename === "string" && typeof x.sha256 === "string" && /^[0-9a-f]{64}$/.test(x.sha256))
        .map((x) => ({ filename: x.filename, sha256: x.sha256 }));
}

/**
 * The wheels `w` lacks of a run's install record, with their bytes from the mirror.
 * @param w the worker the cell goes to
 * @param refs the run's install record
 * @returns the wheels to hand over, or why the cell cannot run: a wheel the mirror no longer holds or whose bytes no
 *     longer match is a defect of the mirror, and the record is left as it is so the next cell tries again
 */
async function wheelsForCell(w: Worker, refs: WheelRef[]): Promise<WheelBytes[] | { error: string }> {
    const have = wheelsIn.get(w) ?? new Set<string>();
    const out: WheelBytes[] = [];
    for (const r of refs) {
        if (have.has(r.sha256)) continue;
        const blob = await mirroredWheel(r.sha256).catch(() => undefined);
        if (!blob) return { error: `Not run: ${shownText(r.filename).text}, which this run installed, is no longer in the package mirror as it was approved (missing, or its bytes no longer match its sha256). That is a defect of the mirror, not of the install. Nothing of the cell ran; the next cell tries again.` };
        out.push({ ...r, bytes: await blob.arrayBuffer() });
    }
    return out;
}

/** Mark wheels as handed to `w`, or take them back when the worker could not put them in place. */
function noteWheels(w: Worker, sent: WheelRef[], ok: boolean): void {
    if (!sent.length) return;
    const have = wheelsIn.get(w) ?? wheelsIn.set(w, new Set()).get(w)!;
    for (const x of sent) { if (ok) have.add(x.sha256); else have.delete(x.sha256); }
}

// ---- A run's SAVED STATE (docs/spec/PYTHON_SNAPSHOT.md) ----
// An idle worker of a run hands over its image before it is ended, and the run's next worker is given it before anything
// else. The steps are snapshot-runs.ts's and the files snapshot-host.ts's; what follows is this document's side of a worker.
/** How long an idle worker may take to hand over its image: nobody waits for it, and a cell that comes gives it up. */
const SNAPSHOT_TAKE_MS = 60_000;
/** The most one image may take on disk, and the most memory it may be made of: past 1 GiB a save comes near
 *  {@link SNAPSHOT_TAKE_MS} (35 s at 1 GiB, 59 s at 1.6; notebooks/python-snapshot/README.md, section 10). */
const SNAPSHOT_LIMITS = { bytes: 256 * 2 ** 20, heap: 2 ** 30 };
const stateRuns = new Set<string>();   // state: plumbing — runs whose state may be saved, as the service worker's last message of each said
const restoredNs = new Map<string, Restored>();   // state: plumbing — a restore the run's next cell tells
const bridgedWorkers = new WeakSet<Worker>();   // state: plumbing — workers that ran a cell with the JavaScript bridges; python.bridged is the run's own mark
/** What a run's messages wait behind, so that they keep their order. `gone`: the run was deleted or released while they waited. */
interface StateGate { tail: Promise<void>; gone?: true }
const stateGates = new Map<string, StateGate>();   // state: plumbing — one while a run has messages waiting
const snapshots = new SnapshotRuns({   // state: plumbing — saves and restores under way
    store: new SnapshotStore({
        files: agentFiles,
        build: () => readBuildRow(async () => (await fetch(chrome.runtime.getURL(PYTHON_BUILD_FILE))).json()),
        browser: () => readBrowserRow((navigator as Navigator & { userAgentData?: AgentData }).userAgentData),
        note: (session, { kind, reason, ...rest }) => reportHousekeeping({ subsystem: "pyodide", kind, reason, key: session, ...("bytes" in rest ? { bytes: rest.bytes } : {}), ...("library" in rest && rest.library ? { detail: { library: rest.library } } : {}) }),
    }),
    limits: SNAPSHOT_LIMITS,
    ask: (run, msg, transfer) => {
        const principal = `run:${run}`, w = workers.get(principal)?.w;
        if (!w) return Promise.resolve(null);
        const id = nextId++;
        return new Promise((resolve) => {
            const restores = "restore" in msg;
            const timer = setTimeout(() => { pending.delete(id); resolve(restores ? null : { ok: false, saved: { notSaved: "time" } }); }, restores ? PY_START_TIMEOUT_MS : SNAPSHOT_TAKE_MS);
            pending.set(id, { resolve: (r) => { clearTimeout(timer); resolve(r as StateAnswer); }, timer, principal });
            try { w.postMessage({ id, ...msg }, transfer); }
            catch { clearTimeout(timer); pending.delete(id); resolve(null); }
        });
    },
    marks: (run) => { const w = workers.get(`run:${run}`)?.w; return { outside: !!w && outsideMarks.has(w), bridged: !!w && bridgedWorkers.has(w) }; },
    setMarks: (run, marks) => {
        const w = ensureWorker(`run:${run}`, true);
        if (marks.outside) outsideMarks.set(w, { told: false });
        if (marks.bridged) bridgedWorkers.add(w);
        if (marks.libraries) libraryPrincipals.add(`run:${run}`);
    },
    wheels: async (_run, loads, installs) => {
        const refs = wheelRefs(installs), out: WheelBytes[] = [];
        for (const l of loads) {
            const ref = refs.find((r) => r.filename === l.name && r.sha256 === l.sha256), blob = ref && await mirroredWheel(ref.sha256).catch(() => undefined);
            if (!blob) return null;
            out.push({ ...ref!, bytes: await blob.arrayBuffer() });
        }
        return out;
    },
    end: (run) => killWorker(`run:${run}`, "restore-refused"),
});

/** Do `f` after everything this run's messages already wait behind. @returns false when the run went away meanwhile */
async function gated(run: string, f: () => Promise<void>): Promise<boolean> {
    const gate = stateGates.get(run) ?? { tail: Promise.resolve() };
    stateGates.set(run, gate);
    const mine = gate.tail = gate.tail.then(f).catch(() => { /* a cell never fails for its saved state */ });
    await mine;
    if (gate.tail === mine && stateGates.get(run) === gate) stateGates.delete(run);
    return !gate.gone;
}

/**
 * Before a cell of a run is posted: its saved state goes to a worker that has not started, and one on disk is marked older.
 * @param run the run
 * @param wish the service worker's word on it
 * @returns false when the run was deleted or released while this waited: the cell is not posted
 */
function stateBeforeCell(run: string, wish: StateWish): Promise<boolean> {
    return gated(run, async () => {
        const back = await snapshots.before(run, wish, () => workers.has(`run:${run}`));
        const w = workers.get(`run:${run}`)?.w;
        if (back && w) {
            (runPrincipals.get(run) ?? runPrincipals.set(run, new Set()).get(run)!).add(`run:${run}`);
            noteWheels(w, wheelRefs(wish.installs), true);
            nsLoss.delete(run);
            restoredNs.set(run, back);
        }
        if (wish.on) await snapshots.cell(run);
    });
}

/** The service worker's word on a run's saved state, off a message: null when it said nothing. */
function stateWish(msg: { state?: unknown; installs?: unknown }, run: string): StateWish | null {
    const s = msg.state as { on?: unknown; libraries?: unknown } | undefined;
    if (!s || typeof s.on !== "boolean") return null;
    if (s.on) stateRuns.add(run); else stateRuns.delete(run);
    const before = libraryRemovals;
    return { on: s.on, libraries: Array.isArray(s.libraries) ? s.libraries : [], installs: msg.installs, stale: () => libraryRemovals !== before };
}

// ---- An install's CANDIDATE (PACKAGES_INSTALL.md, slice 4, items 2 and 4) ----
// The import is tested in a fresh readonly worker, never in the run's own: it is handed the run's installs and the new
// wheels after its lockdown, imports each new distribution's top-level modules in a hardened cell, and is terminated
// whatever the answer. A rollback is dropping it: the run's worker was never touched.
/** From the candidate's spawn to its answer; past it the candidate is killed and the install fails (ruled 2026-11-13). */
const PY_INSTALL_DEADLINE_MS = 60_000;
const candidates = new Map<string, string>();   // state: plumbing — run id → its candidate's principal, while one runs
const candidateEnds = new Map<string, string>();   // state: plumbing — a candidate's principal → why it was ended (the deadline, Stop), while it runs
// A Stop that reached this document before its install's PY_INSTALL_TEST (the two are separate messages, and the Stop can
// overtake the test while the service worker waits for this document): remembered by run, so the test that follows is
// refused instead of starting a candidate. Kept seconds, since the gap is one message in flight and a Stop that arrives
// after its test answered must not refuse a later install of the run; dropped with the run (PY_DELETE_RUN), capped.
const earlyStops = new Map<string, number>();   // state: plumbing — run id → when a Stop found no candidate of it
const EARLY_STOP_MS = 5_000;
const EARLY_STOPS_MAX = 64;

/** End a candidate: its worker is killed, and the test does not go on in a fresh one. */
function endCandidate(principal: string, reason: string): void {
    candidateEnds.set(principal, reason);
    killWorker(principal, reason);
}
/** What a candidate found. */
type InstallTest = ({ ok: true } | { ok: false; error: string; module?: string; missing?: string; died?: boolean; collision?: boolean }) & { scan?: ScanResult | null };

/** Terminate a candidate with no housekeeping record: it is not a run's sandbox, and nothing of it is lost. */
function dropCandidate(principal: string): void {
    const entry = workers.get(principal);
    if (entry) { try { entry.w.terminate(); } catch { /* already gone */ } }
    workers.delete(principal);
    clearReap(principal);
    workerUses.delete(principal);
    respawned.delete(principal);
}

/**
 * Test an install in a candidate: the run's earlier installs and the new wheels unpacked after its lockdown, the
 * platform scan read over their sources in one hardened cell (pkg-scan.ts), then `modules` imported in the next.
 * @param run the run
 * @param refs every wheel the candidate holds: the run's record, then the new ones
 * @param modules the new distributions' top-level modules
 * @param scope every top-level name those wheels provide, which is all the scan reads
 * @returns passed, or why not, with the scan (null when it did not answer); `died` when the interpreter did not
 *     survive the import (a trap, memory, the deadline, Stop)
 */
async function installTest(run: string, refs: WheelRef[], modules: string[], scope: string[] = modules): Promise<InstallTest> {
    if (candidates.has(run)) return { ok: false, error: "another install of this run is being tested" };
    const principal = `install:${run}:${nextId++}`;
    candidates.set(run, principal);
    const deadline = setTimeout(() => endCandidate(principal, "install-deadline"), PY_INSTALL_DEADLINE_MS);
    try {
        const cell = (code: string, wheels: WheelBytes[]) => runInWorker(code, null, true, false, undefined, false, true, undefined, undefined, [], principal, undefined, false, undefined, false, undefined, undefined, wheels) as Promise<PyResult & { installFailed?: boolean }>;
        // The deadline and Stop end the whole candidate. Each lands between two awaits, and the next cell would spawn a fresh
        // worker and run there with no timer of its own (unbounded past the deadline), so every await before a cell is
        // followed by this check.
        const ended = (scan?: ScanResult | null): InstallTest | null => {
            const why = candidateEnds.get(principal);
            return why ? { ok: false, error: `Python worker stopped (${why}).`, died: true, ...(scan !== undefined ? { scan } : {}) } : null;
        };
        const got = await wheelsForCell(ensureWorker(principal, true), refs);
        const endedInRead = ended();
        if (endedInRead) return endedInRead;
        if ("error" in got) return { ok: false, error: got.error };
        // The scan reads before any of the packages' code runs, and is a note whatever it answers (item 7): a scan that
        // fails leaves the import test to decide, in a fresh worker. A source that kills Pyodide is answered as the kernel's
        // death (the worker's `fatal`, tests/pkg-install-fatal-worker.test.mjs), a failed scan like any other.
        const s = await cell(scanCode(modules, scope), got);
        if (!s.ok && s.installFailed) return { ok: false, error: String(s.error ?? "the candidate did not answer"), scan: null };
        const scan = s.ok ? readScan(s.value) : null;
        // A scan that failed may have left its interpreter unusable (a fatal error answered, the worker living on to answer
        // "already fatally failed"): the import gets a fresh worker, never that one.
        if (!s.ok) dropCandidate(principal);
        const endedInScan = ended(scan);
        if (endedInScan) return endedInScan;
        const again = await wheelsForCell(ensureWorker(principal, true), refs);
        const endedInReread = ended(scan);
        if (endedInReread) return endedInReread;
        if ("error" in again) return { ok: false, error: again.error, scan };
        const r = await cell(importTestCode(modules), again);
        if (r.ok) {
            const v = typeof r.value === "string" ? JSON.parse(r.value) : r.value;
            const found = (typeof v === "string" ? JSON.parse(v) : v) as { module?: string; missing?: string | null; error?: string; collision?: boolean } | null;
            return found ? { ok: false, error: String(found.error ?? "the import failed"), ...(found.module ? { module: found.module } : {}), ...(found.missing ? { missing: found.missing } : {}), ...(found.collision ? { collision: true } : {}), scan } : { ok: true, scan };
        }
        return { ok: false, error: String(r.error ?? "the candidate did not answer"), ...(r.installFailed ? {} : { died: true }), scan };
    } catch (e) {
        return { ok: false, error: String((e as Error)?.message ?? e), died: true };
    } finally {
        clearTimeout(deadline);
        candidates.delete(run);
        candidateEnds.delete(principal);
        dropCandidate(principal);
    }
}

/**
 * @param noTimeout Run WITHOUT the watchdog. Only the workbench asks for this, and only the background lets
 *   it through (see the PYTHON_EXEC handler): a page-invoked tool keeps the cap, because a run that never
 *   ends there wedges the single Pyodide instance for every later call with nobody watching. In the bench a
 *   person is sitting in front of it, chose this, and can close the panel.
 */
function runInWorker(code: string, image: string | null, hardened: boolean, stream?: boolean, streamId?: string, env?: boolean, noTimeout?: boolean, complete?: { line: number; column: number; bench?: string }, bench?: { persist?: boolean; reset?: boolean }, transfer: ArrayBuffer[] = [], principal = hardened ? "own" : "full", wire?: WireStamp, inside = false, libraries?: { libraries?: unknown; library?: unknown }, bridges = false, cell?: string, detachedMaxMs?: number, wheels: WheelBytes[] = [], edits = false): Promise<PyResult> {
    // `hardened` is the mode (true = readonly, the locked-down sandbox); `principal` is WHOSE sandbox.
    // A readonly run gets one worker per principal so a patch one principal left cannot reach the next;
    // `full` is its own worker and is never locked.
    // An ended install candidate spawns nothing and runs nothing more, whichever await reached here after its end.
    const ended = candidateEnds.get(principal);
    if (ended) return Promise.resolve({ ok: false, stdout: "", error: `Python worker stopped (${ended}).` });
    const w = ensureWorker(principal, hardened);
    // A MARKED worker gets no inside try of any kind (the readiness probe and an inside run's libraries included): the
    // refusal is answered here, the worker never sees the post, and the service worker asks as for any outside cell.
    const mark = outsideMarks.get(w);
    if (inside && mark) {
        const first = !mark.told;
        mark.told = true;
        armReap(principal);   // ensureWorker stopped the idle clock, and no answer of the worker will restart it
        return Promise.resolve({ ok: false, stdout: "", notInDialect: first ? MARKED_FIRST : MARKED_AGAIN, marked: true });
    }
    const wasMarked = mark !== undefined;
    const id = nextId++;
    return new Promise((settle) => {
        // Every way the cell ends (its result, a kill, a refused post) closes its edit scope first, so its rows go
        // with it; the edits ride on the result.
        // Which names the cell set (`names`, name-record.ts) goes to the service worker alone, which takes it off the result
        // before any caller reads one (sw-python.ts `onCellFacts`).
        const resolve = (r: PyResult): void => {
            const scope = own.scope, cellVars = varsOfResult.get(r);
            const done = (out: PyResult): void => { if (cellVars) varsOfResult.set(out, cellVars); settle(out); };   // a copy of the result, so its `ml.vars` relay follows it
            if (scope === undefined) { done(r); return; }
            void endCellEdits(principal, scope).then((e) => done(e ? { ...r, edits: e } : r), () => done(r));
        };
        let own: { scope?: string } = {};
        // A COMPLETION NEVER ARMS THE WATCHDOG. The timer starts when a message is POSTED, not when it runs,
        // and a completion asked for while a long script is running waits behind it in the worker's queue —
        // so its timer would fire mid-run and KILL THE WORKER, taking the script you were running with it,
        // because you typed. The editor already gives up on a slow answer by itself, and a completion that
        // somehow hung is still cleared by the next run's own watchdog, which kills whatever is ahead of it.
        // A bench RESET is instant but may likewise queue behind a run, so the same reasoning keeps it unarmed.
        //
        // And the 15s is the SCRIPT's. It used to run from the post, so a cold start (and any queue ahead) was
        // charged to it: under load a first `time.sleep(4)` was killed with "simplify the computation", and a
        // run queued behind a 10s one could expire 5s into its own work. So the post arms only the generous
        // START bound, and the worker's `started` (the user's cell is about to run) swaps in the script's cap.
        const timer = noTimeout || complete || bench?.reset ? (0 as unknown as ReturnType<typeof setTimeout>)
            : killAfter(id, PY_START_TIMEOUT_MS, `The Python sandbox did not start within ${PY_START_TIMEOUT_MS / 1000}s and was terminated.`, "start-timeout");
        const entry: Parameters<typeof pending.set>[1] = { resolve, timer, streamId, ...(edits ? { edits: true } : {}), ...(inside ? { inside: true } : {}), armOnStart: !(noTimeout || complete || bench?.reset), principal, wire, ...(bench?.persist && principal === "own" ? { bench: true } : {}),
            // The cap (the person's `detachedTaskMaxMin`, from the worker) is kept only for a leased cell: `cell` is the worker's alone.
            ...(cell !== undefined ? { cell, ...(detachedMaxMs !== undefined ? { detachedMaxMs } : {}) } : {}) };   // streamId → the background can key live stdout chunks
        own = entry;
        pending.set(id, entry);
        // The worker creates the run's dict BEFORE the cell runs, so the principal is recorded at the post, not only from
        // a returned manifest: a cell that throws or is killed still leaves a dict the delete must reach.
        if (wire?.run) (runPrincipals.get(wire.run) ?? runPrincipals.set(wire.run, new Set()).get(wire.run)!).add(principal);
        // THE `ml` WIRE: the handle stays HERE. The worker is told only that this run has a wire and which
        // run's namespace it is — never `client` (LANE_1_PR2_DESIGN.md, "Who stamps the handle").
        if (wire && wireByClient.get(wire.client)?.sandbox !== "js") wireByClient.set(wire.client, { sandbox: "py", post: (m, transfer) => { try { w.postMessage(m, transfer ?? []); } catch { /* worker gone */ } }, runMsgId: id, principal, fakeKey: fakeKeyOf(wire, wire.client), calls: new Map(),
            ...(wire.run ? { vars: new CellVars({ store: varsStore, forms: () => cellForms(fakeKeyOf(wire, wire.client)) }, wire.run, wire.client, !!inside) } : {}) });
        // A leased cell always streams to this document, which keeps its tail; the chunks go on only for a `streamId`.
        try {
        w.postMessage({ id, code, image, hardened, stream: stream || cell !== undefined, ...(wire ? { wire: true, run: wire.run } : {}), ...(env ? { env: true } : {}), ...(complete ? { complete } : {}), ...(bench?.persist ? { persist: true } : {}), ...(bench?.reset ? { benchReset: true } : {}), ...(inside ? { inside: true } : {}),
            // The person's approved tier 3 libraries ride an inside run; a library op (its card's shape, its load after
            // approval) is its own message. Only the service worker sends either (PY_RUN is not in HANDLE_MAP).
            ...(inside && Array.isArray(libraries?.libraries) ? { libraries: libraries.libraries } : {}),
            // The JavaScript-bridge lift for this one cell (bridge-names.ts); readonly only, a full worker has no refusal.
            ...(bridges && hardened && !inside ? { bridges: true } : {}),
            ...(libraries?.library ? { library: libraries.library } : {}),
            // A run's installs (python_install): the ones this worker lacks, with their bytes (`wheelsForCell`).
            ...(wheels.length ? { wheels } : {}) }, [...transfer, ...wheels.map((x) => x.bytes)]);
        } catch {
            // The worker never got the cell: answer it now and take back what this call armed. The worker and its namespace are
            // untouched, and the mark-before-post order in ensureWorker stays as it was.
            if (timer) clearTimeout(timer);
            pending.delete(id);
            unbindPyWire(id, wire);
            armReap(principal);   // ensureWorker stopped the idle clock for this cell, and only a cell's answer restarts it
            resolve({ ok: false, stdout: "", error: CELL_NOT_SENT });
            return;
        }
        // Marked only once the worker has the library: a post that threw handed it nothing, and a removal must not restart it.
        if (bridges && hardened && !inside) bridgedWorkers.add(w);
        if ((inside && Array.isArray(libraries?.libraries) && libraries.libraries.length) || libraries?.library) libraryPrincipals.add(principal);
        // Whether THIS post set the mark: the service worker writes the run log's record of it from the result. Only a
        // run's own worker is told: no other principal has a run log.
        if (!wasMarked && outsideMarks.has(w) && principal.startsWith("run:")) pending.get(id)!.markSet = true;
    });
}

// ---- The session archive's worker (archive-worker.ts) ----
// Started on the first ARCHIVE_OP and kept: it holds the archive's one SQLite connection. Its replies are matched by
// id, and it answers in order, so this only relays.
let archiveWorker: Worker | null = null;
let archiveSeq = 0;
const archivePending = new Map<number, (r: { ok: boolean; result?: unknown; error?: string }) => void>();

function ensureArchiveWorker(): Worker {
    if (archiveWorker) return archiveWorker;
    const w = new Worker(chrome.runtime.getURL("archive-worker.js"));
    w.onmessage = (e: MessageEvent) => {
        const { id, ...reply } = e.data ?? {};
        // No worker can pick a folder, so the archive worker says "none" where this browser could never pick one
        // (Brave with its flag off). This document is a page and can tell.
        const r = reply.result as { state?: string } | undefined;
        if (r?.state === "none" && typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker !== "function") r.state = "unsupported";
        archivePending.get(id)?.(reply);
        archivePending.delete(id);
    };
    w.onerror = (e) => {
        // A worker that died answers nobody: fail what waits, and start a fresh one next time.
        for (const done of archivePending.values()) done({ ok: false, error: `archive worker stopped: ${e.message || "error"}` });
        archivePending.clear();
        archiveWorker = null;
    };
    archiveWorker = w;
    return w;
}

// ---- The image worker (image-worker.ts): saved screenshots re-encoded as lossless WebP ----
// The compaction slot is `imageWorkers.compact` (image-workers.ts): started on the first IMAGE_COMPACT, stopped once idle,
// and a crash answers each pending compaction `{ url: null, error }`, so the compaction keeps its PNG.

chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    // Only the service worker asks (sw-image-compact.ts), and only ever about a PNG data URL: the worker FETCHES the
    // URL to decode it, so anything else would make it a fetcher.
    if (msg?.type === "IMAGE_COMPACT" && sender.id === chrome.runtime.id && !sender.tab && typeof msg.url === "string" && PNG_DATA_URL.test(msg.url)) {
        void imageWorkers.compact({ url: msg.url }).then(sendResponse);
        return true;
    }
    return undefined;
});

// ---- The JS sandbox (js-host.ts, docs/spec/JS_SANDBOX.md): an approved script of a run with no page ----
// One js-worker per run; its `ml` calls go out as Python's do, stamped HERE with the step's client handle, and their
// answers come back through `wireByClient`, so `ML_ANSWER` and `postWireAnswer` serve both sandboxes.
const jsHost = new JsHost({   // state: plumbing — its workers die with this document
    newWorker: () => new Worker(chrome.runtime.getURL("js-worker.js"), { name: "js" }) as unknown as JsWorkerLike,
    bindWire: (wire, post, cellId) => {
        if (wireByClient.has(wire.client)) return false;   // bound already, to either sandbox: this cell gets no wire
        const stamp: WireStamp = { client: wire.client, run: wire.run, worker: true };
        wireByClient.set(wire.client, { sandbox: "js", post, runMsgId: cellId, principal: `run:${wire.run}`, fakeKey: fakeKeyOf(stamp, wire.client), calls: new Map() });
        return true;
    },
    unbindWire: (wire, cellId) => {
        const entry = wireByClient.get(wire.client);
        if (entry?.sandbox === "js" && entry.runMsgId === cellId) wireByClient.delete(wire.client);
    },
    relay: (wire, { seq, call, args }, failed) => {
        const entry = wireByClient.get(wire.client);
        if (entry?.sandbox !== "js") { failed("this cell has no ml wire"); return; }
        entry.calls.set(seq, call);
        chrome.runtime.sendMessage({ type: "ML_CALL", client: wire.client, run: wire.run, seq, call, args })
            .then((answer: { seq?: number; ask?: unknown } | undefined) => {
                if (answer && typeof answer === "object" && "ask" in answer) return;   // the later ML_ANSWER resolves it
                return postWireAnswer(wire.client, seq, answer ?? { seq, error: { code: "Failed", message: "the wire returned no answer" } });
            }, () => failed(restartedCallText(call)));   // only the MESSAGE rejected: the worker stopped before it answered
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    now: () => performance.now(),
});

chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    // The service worker's word only: a run's approved cell (JS_RUN), and a run's end (JS_END_RUN).
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    if (msg?.type === "JS_RUN" && typeof msg.run === "string" && msg.run && typeof msg.script === "string") {
        const wire = msg.wire && typeof msg.wire.client === "string" ? { client: String(msg.wire.client), run: msg.run } : undefined;
        // A rejection (a post that threw outside the cell's own guard) still answers once, in the answer's shape, with no browser text.
        void jsHost.runCell(msg.run, msg.script, wire).then(sendResponse, () => sendResponse({ ok: false, stop: "crashed", message: CELL_NOT_SENT, logs: [], droppedLogChars: 0, broken: false }));
        return true;
    }
    if (msg?.type === "JS_END_RUN" && typeof msg.run === "string") jsHost.endRun(msg.run);
    return undefined;
});

// The sweep of unheld files asks which runs keep a Python worker here, since such a worker writes its run's files for its
// whole life (files-host.ts). Run ids only, and only to the service worker: a content script's message carries a tab.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_HELD_RUNS") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    sendResponse({ runs: [...workers.keys()].filter((p) => p.startsWith("run:")).map((p) => p.slice("run:".length)).filter(Boolean) });
    return undefined;
});

chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    // The service worker's word only (sw-archive.ts): a message with a tab, or another extension's, starts no worker and gets no answer.
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    if (msg?.type === "ARCHIVE_OP") {
        const id = ++archiveSeq;
        archivePending.set(id, sendResponse);
        ensureArchiveWorker().postMessage({ id, op: msg.op, args: msg.args });
        return true;
    }
    return undefined;
});

chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    // Start the runtime ahead of a run that is likely to need it (see the background's PYTHON_PREWARM). No
    // watchdog: nothing waits on it, and a run that later waits on a start that hangs arms its own. Prewarm
    // carries the same principal + mode as the run it is warming for, so it warms THAT principal's worker.
    // An install's candidate (python_install, slice 4) and its Stop: only the service worker sends either. The run id is
    // not a capability: every sender that passes is the extension's own code, and a Stop kills only a candidate.
    if (msg?.type === "PY_INSTALL_TEST" && sender.id === chrome.runtime.id && !sender.tab && typeof msg.run === "string" && msg.run) {
        const stoppedAt = earlyStops.get(msg.run);
        earlyStops.delete(msg.run);
        if (stoppedAt !== undefined && Date.now() - stoppedAt < EARLY_STOP_MS) { sendResponse({ ok: false, error: "Python worker stopped (stopped).", died: true }); return; }
        const modules = Array.isArray(msg.modules) ? msg.modules.filter((m: unknown): m is string => typeof m === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(m)) : [];
        const scope = Array.isArray(msg.scope) ? msg.scope.filter((m: unknown): m is string => typeof m === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(m)) : modules;
        installTest(msg.run, wheelRefs(msg.wheels), modules, scope).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e), died: true }));
        return true;
    }
    if (msg?.type === "PY_INSTALL_STOP" && sender.id === chrome.runtime.id && !sender.tab && typeof msg.run === "string") {
        const principal = candidates.get(msg.run);
        if (principal) endCandidate(principal, "stopped");
        else {
            earlyStops.delete(msg.run); earlyStops.set(msg.run, Date.now());   // re-added last: the oldest is evicted first
            if (earlyStops.size > EARLY_STOPS_MAX) earlyStops.delete(earlyStops.keys().next().value as string);
        }
        sendResponse({ ok: true, stopped: !!principal });
        return;
    }
    if (msg?.type === "PY_PREWARM") {
        const principal = String(msg.principal ?? "own");
        const w = ensureWorker(principal, msg.hardened !== false);
        const id = nextId++;
        pending.set(id, { resolve: (r) => sendResponse({ ok: r.ok, prewarm: r.prewarm }), timer: 0 as unknown as ReturnType<typeof setTimeout>, principal });
        w.postMessage({ id, prewarm: true });
        return true;
    }
    if (msg?.type !== "PY_RUN") return;
    // The bench's "reset both modes" spans every principal's worker now: one Worker per principal means
    // the kept readonly namespace and the kept full namespace live in different realms. Broadcast the
    // reset to every worker, then let the normal path answer on the primary. Each worker's `benchReset`
    // clears its own kept namespace (or no-ops if it has none).
    if (msg.benchReset) {
        const primaryPrincipal = String(msg.principal ?? (msg.hardened !== false ? "own" : "full"));
        for (const [p, entry] of workers) {
            if (p === primaryPrincipal) continue;
            try { entry.w.postMessage({ id: nextId++, code: "", image: null, hardened: entry.readonly, benchReset: true }); } catch { /* a dead worker is killed on its next use */ }
        }
    }
    // The worker serializes runs internally (one Pyodide instance per worker = one per principal),
    // so we can forward straight through — no need to chain here.
    // THE `ml` WIRE: `msg.wire` is `{ client, run }` from the service worker. It is kept HERE and stamped
    // on each `ML_CALL`; the worker is told only `wire: true` + the run id (LANE_1_PR2_DESIGN.md).
    // The listener's sender check comes first; these hold if a handler is ever called another way.
    const wireStamp: WireStamp | undefined = msg.wire && typeof msg.wire.client === "string"
        ? { client: String(msg.wire.client), run: msg.wire.run ?? null, ...(!sender.tab ? { worker: true as const } : {}), ...(!sender.tab && msg.probe === true ? { probe: true as const } : {}) }
        : undefined;
    // A KEEP (py-reap.ts) is a live turn's, on its own worker: only a cell of a worker-hosted run carries one.
    // Only the service worker may arm one, and only for a turn `PY_DELETE_RUN` has not ended: its cell says so with `turnLive`
    // (it checked the run was live when it sent), which a resumed turn of the same run id needs to re-open the gate.
    const ownLive = !sender.tab && !!wireStamp?.run && msg.principal === `run:${wireStamp.run}`;
    // The store's budget holds from the cell's start: `ml.vars.set` of a DataFrame writes to the store while the cell runs.
    if (ownLive && typeof msg.valueBudget === "number" && msg.valueBudget > 0) writeBudget = msg.valueBudget;
    if (ownLive && msg.turnLive === true) endedRuns.delete(wireStamp!.run!);   // a cell of a live turn: the run is between turns no more
    if (msg.keep === true && ownLive && (msg.turnLive === true || !endedRuns.has(wireStamp!.run!))) keptPrincipals.add(msg.principal);
    // A LOSS the session's record holds and the run was not told (TABLESS_RUN.md, "As built, part 6"): this document
    // closed after the release, so its own `nsLoss` went with it. Taken only from the service worker, for the run's own
    // cell, when this document holds no namespace for the run and no loss of its own: its own is the newer word.
    if (ownLive) {
        const run = wireStamp!.run!;
        const l = msg.loss as { at?: unknown; reason?: unknown } | undefined;
        if (l && typeof l.at === "number" && Number.isFinite(l.at) && typeof l.reason === "string" && l.reason.length <= 64 && !nsLoss.has(run) && !runPrincipals.get(run)?.size)
            nsLoss.set(run, { at: l.at, reason: l.reason });
    }
    const removalsBefore = libraryRemovals;
    const state = ownLive && sender.id === chrome.runtime.id && msg.hardened !== false && !msg.complete ? stateWish(msg, wireStamp!.run!) : null;
    Promise.resolve()
        .then(async () => {
            if (state && !await stateBeforeCell(wireStamp!.run!, state)) return { ok: false, stdout: "", error: "Python worker stopped (the session was closed)." };
            const principal = String(msg.principal ?? (msg.hardened !== false ? "own" : "full"));
            // The run's installs ride only its own readonly cell, which only the service worker sends: never a page's.
            const refs = ownLive && msg.hardened !== false ? wheelRefs(msg.installs) : [];
            let wheels: WheelBytes[] = [];
            const w = refs.length ? ensureWorker(principal, true) : null;
            if (w) {
                const got = await wheelsForCell(w, refs);
                if ("error" in got) return { ok: false, stdout: "", error: got.error };
                wheels = got;
            }
            // A library was removed while this cell waited above: it ends as a cell the restart found running ends. No await
            // stands between here and the post, which lists the worker for the next removal.
            if (libraryRemovals !== removalsBefore && ((Array.isArray(msg.libraries) && msg.libraries.length) || msg.library)) return { ok: false, stdout: "", error: "Python worker stopped (library-removed)." };
            const sent: WheelRef[] = wheels.map(({ filename, sha256 }) => ({ filename, sha256 }));
            const r = await runInWorker(msg.code, msg.image ?? null, msg.hardened !== false, msg.stream, msg.streamId, msg.env, msg.noTimeout, msg.complete, { persist: msg.persist, reset: msg.benchReset }, [], principal, wireStamp, msg.inside === true, { libraries: msg.libraries, library: msg.library },
                // Only the service worker may lift a cell's bridge refusal: a content script is an extension context too.
                msg.bridges === true && !sender.tab,
                // A LEASED cell (py-lease.ts): only the service worker leases, and only a worker-hosted run's own cell.
                typeof msg.cell === "string" && !sender.tab && wireStamp?.run && msg.principal === `run:${wireStamp.run}` ? msg.cell : undefined,
                // The cap rides with the cell: `runInWorker` keeps it only for a cell, so a tab's PY_RUN naming one has none.
                msg.detachedMaxMs,
                wheels,
                // A cell's edits as diffs (FILE_ATTACHMENTS.md): only the service worker asks, and only for its run's own cell.
                msg.edits === true && ownLive && sender.id === chrome.runtime.id);
            if (w) noteWheels(w, sent, !(r as { installFailed?: boolean }).installFailed);
            if (state?.on && (r.notInDialect || wireStamp!.probe)) snapshots.uncount(wireStamp!.run!);
            const told = await storeReturnedTable(r, msg.valueBudget);   // a copy of the result, so its `ml.vars` relay follows it
            const cellVars = varsOfResult.get(r);
            if (cellVars) varsOfResult.set(told, cellVars);
            return told;
        })
        .then((r) => { sendResponse(r); return r; }, (e) => { const r = { ok: false, stdout: "", error: String(e) }; sendResponse(r); return r; })
        // A LEASED cell's end is also told by its id, apart from the reply: when the service worker that sent the cell has
        // died (past the per-event cap, a crash), the reply goes nowhere, and only this message wakes a new one, which logs
        // the result as orphaned (sw-python.ts `pythonDone`). The worker that is still waiting ignores it.
        .then((r: unknown) => {
            const cell = typeof msg.cell === "string" && !sender.tab && wireStamp?.run ? msg.cell : null;
            if (!cell) return;
            // The result's size without a copy of it: its printed and error text, and its value when that is text.
            const o = (r ?? {}) as { stdout?: unknown; error?: unknown; value?: unknown };
            const len = (x: unknown) => (typeof x === "string" ? x.length : 0);
            const bytes = len(o.stdout) + len(o.error) + len(o.value);
            // Kept for a worker that was evicted meanwhile and asks (`PY_RESULT`), whose reply this one's went nowhere.
            holdResult(cell, r);
            try { chrome.runtime.sendMessage({ type: "PY_DONE", cell, run: wireStamp!.run, ok: (r as { ok?: boolean } | undefined)?.ok !== false, bytes }).catch(() => { /* no worker listening */ }); } catch { /* context gone */ }
        });
    return true;   // keep the channel open for the async result
});

// A BENCH STOP (docs/dev/python-sandbox.md, "Stopping a bench script"): interrupt the bench's own script, and kill its
// worker if the interrupt has not ended it within BENCH_STOP_KILL_MS. The message names nothing: the target is the
// one bench request of the `own` principal that has started, so no message can reach another run's namespace, a
// model's `python_exec` cell included. Only the service worker sends it (`PYTHON_INTERRUPT`, extension pages only).
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_INTERRUPT") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    sendResponse(interruptBench());
    return undefined;
});

/** Interrupt the bench's running script: `{ interrupted: true }`, or `{ running: false }` when no bench script runs. */
export function interruptBench(): { interrupted: true } | { running: false } {
    const found = [...pending.entries()].find(([, p]) => p.bench && p.started && p.principal === "own");
    const flag = workers.get("own")?.flag;
    if (!found || !flag) return { running: false };
    const [id, entry] = found;
    interruptEntry(id, entry, flag, benchStopGrace, BENCH_STOP_KILLED);   // the grace, lengthened by the test seam only
    return { interrupted: true };
}

/** Interrupt one started cell, once: SIGINT into its worker's buffer, and its worker killed with `killed` as the cell's
 *  error if it has not answered within `ms`. `killed` may be a function of why the kill happened (a Stop's text says
 *  which shape it was, see {@link CELL_STOP_KILLED}); the bench's sentence names none. */
function interruptEntry(id: number, entry: NonNullable<ReturnType<typeof pending.get>>, flag: Int32Array, ms: number, killed: string | ((why: CellCancelWhy) => string)): void {
    if (entry.stopping) return;
    entry.stopping = true;
    // The second slot's note speaks only for the run the PREVIOUS stop was meant for (worker `endInterrupt`): clear it
    // before this interrupt, so the kill that may follow cannot read that run's ending instead of this one's shape.
    if (flag.length > 1) Atomics.store(flag, 1, 0);
    Atomics.store(flag, 0, 2);   // SIGINT: `KeyboardInterrupt` at the next bytecode
    clearTimeout(entry.timer);
    entry.timer = killAfter(id, ms, killed, "stopped");
}

/** A cancelled cell's error when its interrupt did not land in time and the interpreter never LOOKED at it — still 2
 *  at kill time: a C call held the thread, and the KeyboardInterrupt can only come when it returns. */
export const CELL_STOP_KILLED = `Cancelled by restarting the sandbox: the cell did not answer the interrupt within ${PY_INTERRUPT_KILL_MS / 1000} s (most likely inside a C function), so this run's names are lost.`;

/** A cancelled cell's error when the helper READ the interrupt (the flag was 0 at kill time) and the cell kept
 *  running: it caught `KeyboardInterrupt` (`except:` in a loop) or its own SIGINT handling let nothing out
 *  (signalmodule.c:1898 — SIG_IGN, the OS default, or a handler that returns). The flag cannot tell the two apart. */
export const CELL_STOP_SWALLOWED = `Cancelled by restarting the sandbox: it took the interrupt within ${PY_INTERRUPT_KILL_MS / 1000} s and kept running (the cell caught KeyboardInterrupt, or handles SIGINT itself), so this run's names are lost.`;

/** A cancelled cell's error when there was no interrupt channel to write at all (a world without SharedArrayBuffer):
 *  the kill is the only cancel there is, and nothing about the script can be said. */
export const CELL_STOP_NO_CHANNEL = "Cancelled by restarting the sandbox: this sandbox has no interrupt channel, so the cell was terminated and this run's names are lost.";

/** The killed cell's error text, by why the kill happened. */
const stopKillText = (why: CellCancelWhy): string => why === "unread" ? CELL_STOP_KILLED : why === "kept-running" ? CELL_STOP_SWALLOWED : CELL_STOP_NO_CHANNEL;

/**
 * Cancel a worker-hosted run's leased cell by its id (a task's cancel, a Stop, the turn's end): interrupt it, and kill its
 * sandbox if the interrupt has not ended it within PY_INTERRUPT_KILL_MS. A cell that has not started yet is interrupted
 * when it starts. Resolves once the cell has ended, with how (and, for a kill, why).
 * @param cell the service worker's id for the cell
 */
export function interruptCell(cell: string): Promise<CellCancelAnswer> {
    const found = [...pending.entries()].find(([, p]) => p.cell === cell);
    if (!found) return Promise.resolve({ how: "ended" });
    const [id, entry] = found;
    return new Promise((done) => {
        const was = entry.resolve;
        // The kill timer answers `ended` through this when the run ended on its own before it: the result still arrives
        // and resolves the run; a promise resolves once, so the wrapped resolve's answer below is ignored then.
        entry.cancel = done;
        entry.resolve = (r) => {
            was(r);
            done(r.stopped === "restarted" || entry.stopWhy === "crashed" ? { how: "killed", ...(entry.stopWhy ? { why: entry.stopWhy } : {}) }
                // A cell inside the dialect hands its names over only when it finishes (python-dialect-run.ts).
                : { how: "interrupted", kept: entry.inside && !r.ok ? "earlier" : "all" });
        };
        const go = () => {
            const flag = workers.get(entry.principal)?.flag;
            // No buffer (a test world without SharedArrayBuffer): the kill is the only cancel there is.
            if (!flag) { clearTimeout(entry.timer); entry.timer = killAfter(id, 0, stopKillText, "stopped"); return; }
            interruptEntry(id, entry, flag, PY_INTERRUPT_KILL_MS, stopKillText);
        };
        if (entry.started) go(); else entry.stopOnStart = go;
    });
}

// A LEASED cell's cancel, tail and result (py-lease.ts), by the service worker's id for it. Only the service worker sends any;
// the id is its own, never a page's, and naming a cell that is not running answers that it ended.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_CANCEL" && msg?.type !== "PY_TAIL" && msg?.type !== "PY_RESULT") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab || typeof msg.cell !== "string") return undefined;
    if (msg.type === "PY_RESULT") {
        // Once: the result is forgotten as it is handed over.
        // The worker that ran the cell is gone, and with it the changes to `ml.vars` it held back: the result says which.
        const result = takeResult(msg.cell);
        const cellVars = result && typeof result === "object" ? varsOfResult.get(result) : undefined;
        if (!cellVars) { sendResponse({ result }); return undefined; }
        void cellVars.lost().catch(() => "").then((varsLine) => sendResponse({ result: varsLine ? { ...(result as object), varsLine } : result }));
        return true;
    }
    if (msg.type === "PY_TAIL") {
        const entry = [...pending.values()].find((p) => p.cell === msg.cell);
        // `kept` is the person's read (sw-python.ts `keptPyCell`): the times, and whether the front is gone, go only to it.
        const kept = msg.kept === true ? (entry?.ring?.read() ?? { text: "", marks: [], dropped: false, total: 0 }) : null;
        sendResponse(entry ? { running: true, ...(kept ?? { text: entry.ring?.text ?? "" }) } : { running: false });
        return undefined;
    }
    void interruptCell(msg.cell).then((answer) => sendResponse(answer));
    return true;
});

// THE `ml` WIRE'S LATER ANSWER (ML_WIRE.md): a call that answered `ask` first is resolved here when the
// person decides. Matched by the client handle this document stamped; the worker is told only `seq` +
// the answer. Not in HANDLE_MAP, and answered only to the service worker's `deliverLater` push: a content script
// or a tab-relayed sender (any sender with `tab`) never feeds an answer to a cell.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "ML_ANSWER" || typeof msg.client !== "string") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    if (!wireByClient.has(msg.client)) return undefined;
    void postWireAnswer(msg.client, msg.answer?.seq, msg.answer);
    sendResponse({ ok: true });
    return undefined;
});

// ROOT C: drop a run's kept namespace when the run closes or is archived. The service worker sends this
// from the run-end path; it is forwarded as `deleteRun` to EVERY worker holding a dict for the run (`runPrincipals`):
// the run's own `run:<id>` and, for cells once routed to the shared `full` worker (unreachable since `mode` went), where a dict left behind is readable
// from another run's cell. The principal the message names is asked too.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_DELETE_RUN" || typeof msg.run !== "string" || !msg.run) return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;   // the service worker's word only, like every message here
    const run = String(msg.run), gate = stateGates.get(run);
    // A session that leaves the list takes its saved state with it; a release keeps it (PYTHON_SNAPSHOT.md, Conditions 16).
    const leaves = typeof msg.reason !== "string" || SILENT_DROPS.has(msg.reason);
    const saved = leaves ? snapshots.drop(run).catch(() => { /* the sweep takes it */ }) : Promise.resolve();
    // A restore under way finishes first, or the names it brings back would outlive this. The cells waiting for it do not run.
    if (gate) {
        gate.gone = true;
        stateGates.delete(run);
        void gated(run, () => gate.tail.then(() => void deleteRun(msg, run, saved, sendResponse)));
        return true;
    }
    return deleteRun(msg, run, saved, sendResponse);
});

/** {@link PY_DELETE_RUN}'s work. `saved` resolves when the saved state is gone, which the answer waits for. */
function deleteRun(msg: { reason?: unknown; principal?: unknown }, run: string, saved: Promise<void>, sendResponse: (r: unknown) => void): true {
    endedRuns.delete(run); endedRuns.add(run);   // re-added last: the oldest is evicted first
    if (endedRuns.size > ENDED_RUNS_MAX) endedRuns.delete(endedRuns.values().next().value as string);
    stateRuns.delete(run);
    const principals = new Set(runPrincipals.get(run) ?? []);
    principals.add(String(msg.principal ?? `run:${run}`));
    keptPrincipals.delete(`run:${run}`);   // the turn ended, and its keep with it (py-reap.ts)
    runPrincipals.delete(run);
    dropNamespace(run, typeof msg.reason === "string" ? msg.reason : undefined);   // `tab-closed`, `person`; none, `archived`, `deleted` write no record
    earlyStops.delete(run);
    // A worker's answer can carry callables the run's last cell handed to JavaScript that fired after its result
    // (cell-gate.ts): only the run's own locked-down worker has the gate, so at most one answer does.
    const asks: Promise<PyResult["dropped"] | undefined>[] = [];
    for (const principal of principals) forgetPlaces(principal, run);
    for (const principal of principals) {
        const entry = workers.get(principal);
        if (!entry) continue;
        const id = nextId++;
        asks.push(new Promise((resolve) => {
            pending.set(id, { resolve: (r) => resolve(r?.dropped), timer: 0 as unknown as ReturnType<typeof setTimeout>, principal });
            try { entry.w.postMessage({ id, deleteRun: run }); }
            catch { pending.delete(id); resolve(undefined); }
        }));
    }
    void Promise.all(asks).then(async (answers) => {
        await saved;
        const dropped = answers.find((d) => d && d.count > 0);
        sendResponse({ ok: true, ...(dropped ? { dropped } : {}) });
    });
    return true;
}

// Whether a run's namespace is still held (TABLESS_RUN.md step 4): some worker holds a dict for it. A resume with no tab
// tells the model its Python names are gone only when this answers false. The service worker's word only.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_HAS_RUN" || typeof msg.run !== "string" || !msg.run) return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    const run = String(msg.run);
    const held = !!runPrincipals.get(run)?.size;
    // The count is of the names the run's last cell reported (`runNsVars`); absent when no cell reported any.
    const vars = held ? runNsVars.get(run)?.vars : undefined;
    const own = workers.get(`run:${run}`)?.w;
    sendResponse({ held, ...(vars ? { count: vars.length } : {}), ...(own && outsideMarks.has(own) ? { marked: true } : {}) });
    return undefined;
});

// A TURN ended; the run did not. The namespace belongs to the run, so its own `run:<id>` worker keeps its dict and
// the names in it (and `runNsVars`, `nsLoss`) for the next turn. Everything else is the turn's: its keep ends
// (py-reap.ts), a keep arriving later arms nothing (`endedRuns`), and the SHARED `full` worker's dict for the run is
// dropped, since one left there is readable from another run's cell. The own worker's idle clock restarts
// with the between-turns delay the service worker read from the settings (`ms`).
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_END_TURN" || typeof msg.run !== "string" || !msg.run) return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    const run = String(msg.run);
    const own = `run:${run}`;
    stateWish(msg, run);
    if (typeof msg.ms === "number" && Number.isFinite(msg.ms) && msg.ms >= 0) betweenTurnsMs = msg.ms;
    endedRuns.delete(run); endedRuns.add(run);
    if (endedRuns.size > ENDED_RUNS_MAX) endedRuns.delete(endedRuns.values().next().value as string);
    keptPrincipals.delete(own);
    const held = runPrincipals.get(run);
    const others = [...(held ?? [])].filter((p) => p !== own);
    if (held) { for (const p of others) held.delete(p); if (!held.size) runPrincipals.delete(run); }
    for (const principal of others) {
        forgetPlaces(principal, run);
        const entry = workers.get(principal);
        if (!entry) continue;
        try { entry.w.postMessage({ id: nextId++, deleteRun: run }); } catch { /* worker gone */ }
    }
    armReap(own);
    sendResponse({ ok: true });
    return undefined;
});

// A tier 3 library was removed (READONLY_LIBRARY_MANIFEST.md, ruling D): restart every worker that was handed one, since
// a loaded module stays importable until its realm dies. Each such run's next cell opens with the loss line. Only the
// worker sends it.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "PY_DROP_LIBRARIES") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    libraryRemovals++;
    const principals = [...libraryPrincipals];
    for (const principal of principals) killWorker(principal, "library-removed");
    sendResponse({ ok: true, restarted: principals.length });
    return undefined;
});

// HTML→Markdown for a fetch the WORKER made (sw-offscreen.ts `htmlToMarkdownOffscreen`): the converter needs a DOM. Only
// the worker asks: a message from a tab (a content script) is not answered.
chrome.runtime.onMessage.addListener((msg: any, sender, sendResponse) => {
    if (msg?.type !== "HTML_TO_MD") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    let markdown: string | undefined;
    try { markdown = htmlToMarkdown(String(msg.html ?? "")); } catch { /* answered as undefined: the caller keeps the text */ }
    sendResponse({ markdown });
    return undefined;
});

// ---- The PDF worker (pdf/pdf-worker.ts): a PDF read page by page, or one page drawn ----
// Started on the first request, one request at a time, terminated on a wall-clock cap and when idle (pdf/pdf-host.ts).
const pdfHost = createPdfHost({ spawn: () => new Worker(chrome.runtime.getURL("pdf-worker.js")) as never });   // state: plumbing

// PDF_READ and PDF_RENDER: only the service worker asks; a message from a tab (a content script) is not answered. The
// bytes cross as base64 (this channel is JSON) and go on to the worker transferred.
chrome.runtime.onMessage.addListener((msg: PdfMessage, sender, sendResponse) => {
    if (msg?.type !== "PDF_READ" && msg?.type !== "PDF_RENDER") return undefined;
    if (sender.id !== chrome.runtime.id || sender.tab) return undefined;
    const bytes = typeof msg.b64 === "string" ? b64ToBytes(msg.b64) : null;
    if (!bytes) { sendResponse({ ok: false, code: "unreadable", refusal: "The PDF's bytes did not arrive intact." }); return undefined; }
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    if (msg.type === "PDF_READ") {
        void pdfHost.call({ op: "read", bytes: buffer, pageCap: msg.pageCap, pageTextCap: msg.pageTextCap, budgetMs: msg.budgetMs })
            .then((r) => sendResponse(r as PdfReadReply));
    } else {
        void pdfHost.call({ op: "render", bytes: buffer, n: Number(msg.n), scale: Number(msg.scale) })
            .then((r): PdfRenderReply => { if (!r.ok || !("png" in r)) return r as PdfRenderReply; const { png, ...rest } = r; return { ...rest, pngB64: bytesToB64(png) }; })
            .then(sendResponse);
    }
    return true;
});
