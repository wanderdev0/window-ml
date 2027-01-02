// The background's session index, as the chat page's local host sees it: one `SessionIndex` for this worker's life,
// served over the `ml-sessions` port to extension pages (session-server.ts). background.ts feeds it from the same
// places that feed the DevTools panel, so the index holds what a panel would show for every tab at once
// (docs/dev/chat-page.md §The local index).
import { holdSessionsPort, inputMadeCommand, inputMarkBackOn } from "./trusted-window";
import { forgetFilesLost } from "./sw-files-lost";
import { addFilesRule, removeFilesRule } from "./sw-files-hide";
import { listSessionFiles } from "./sw-files-list";
import { thumbnailSessionFile } from "./sw-files-thumb";
import { hintMountsTouched, panelMounts } from "./sw-files-mounts";
import { setOnCallEnd } from "./sw-shell-call";
import { previewSessionFile } from "./sw-files-preview";
import { deleteSessionFile, renameSessionFile, setFileDeleteStore } from "./sw-files-manage";
import { fileDeletesReady, forgetFileDeletes, withDeletes } from "./sw-file-deletes";
import { isAttachedFilePath } from "../session/files-manage";
import { readSessionFile } from "./sw-files-read";
import { restoreChatRecord } from "../session/chat-record";
import { forgetRunPolicies, runPolicies, archivedPolicyLoss } from "./sw-policies";
import { HASH_RE, MINTED_HASH_RE, hintSession, type SentFile } from "../contract/contract-run";
import { FilesRefused, isPdfFile, pdfToPageRun, textFiles } from "../attached-files";
import { type MlDebugEvent } from "../contract/contract-debug";
import { createReadback, STILL_STARTING, WAITS_FOR_READBACK } from "../session/readback";
import { createCommandHandler, THIS_BROWSER, type CommandDeps, type MessageWay, type PageOutcome } from "../session/session-commands";
import { cancelBackgroundChat, configureBackgroundChats, forgetBackgroundChat, isBackgroundChat, releaseEvictedChatFiles, sendBackgroundChat, setBackgroundChatModel, startBackgroundChat } from "./sw-chat";
import { readStoredText, releaseFileKeys, releaseSessionValues, storeHeld } from "./sw-values";
import { type StoredSession } from "../contract/contract-messages";
import { SESSION_CONTRACT_VERSION, type Command, type CommandFrom, type CommandResult, type CommandType, type ArchiveCapability, type BlankStartCapability, type RuntimeInfo, type SessionSummary, type TabGroupInfo, type TabInfo } from "../session/session-host";
import { FaviconCache, stripOrder } from "./tab-favicons";
import { tabReadyFailure } from "./tab-ready";
import { browserInfo, withinMs } from "../util";
import { SessionIndex, type IngestSource } from "../session/session-index";
import { SESSIONS_PORT, SessionServer } from "../session/session-server";
import { RowsLatch, RowsMask, archivedSummary } from "../session/rows-latch";
import { archivedPage } from "../session/archived-rows";
import { NS_DROPPED_NAMES_MAX, STORE_MAX_SESSIONS, SessionStore, indexedDbBackend, type SessionHistory, type WriteFailure } from "../session/session-store";
import { AGENT_START_PAGE, DEFAULT_CONFIG, modelFilterAllows } from "../contract/contract-config";
import type { NeutralMessage } from "../contract/contract-chat";
import { cleanTitle, titleMessages } from "../session/session-title";
import { bindTaskRows, refreshTaskRow, syncTaskRows } from "./sw-task-rows";
import { bindCrashRows } from "./sw-crash-rows";
import { bindTaskFeed } from "./sw-task-feed";
import { bindRunRows, runCovered } from "./run-covered";
import { shotAsJpeg, shotBehind, uncoveredShot } from "./shot-behind";
import { keepOwnTabs, noteRowTab, rowTabsNow } from "./row-tabs";
import { holdForSend, putBackRun, endWithheld, beginPlacement, bgRuns, deleteRun, hydrationDone, isWorkerRun, markArriving, releaseRunTab, runHasNoTab, runInboxes, keptOnRebuild, makeWorkerRun, pageValueSession, runControllers, runRebuilds, startingControllers, trackRun, untrackRun, workerRunsStarting } from "./sw-runs";
import { detachRun, letGo, MOVE_OTHER_SITE, moveRun, noteOtherSite, setOnDetached, setOnPlaced } from "./move-run";
import { onAskedSite, placedDocument } from "./adopt-run";
import { NO_RECEIVER, restoreContentScripts } from "./sw-page-restore";
import { attachChatPort } from "./sw-open-chat";
import { isExtensionSender } from "./sw-site-access";
import { grantableOrigin } from "../site-access";
import { fileChunks } from "./sw-file-chunks";
import { fetchLLM, streamLLM, streamAgentTurn, getConfig, listAvailableModels, modelCapabilities, modelCapabilitiesBatch, residentContextLength } from "./sw-llm";
import { cutsHeld, forEventEgress, forModel, forModelMessages, forNote, forTurn, historyCheck, redactedNote, forRow, forRowText, forStored, turnHeld } from "./sw-scrub";
import { workerMl } from "./worker-ml";
import { createSendDedupe, type DedupeTable } from "../session/send-dedupe";
import { defineState } from "../state-registry";
import { ocrRequest } from "../ml/ml-vision";
import { planImages } from "../image-gate";
import { ensureOffscreen, forgetOffscreen, isOffscreenSender } from "./sw-offscreen";
import { forgetAgentFiles } from "./sw-agent-files";
import { forgetVars, markVarsRestored } from "./sw-vars-life";
import { readPdfOffscreen } from "./sw-attach";
import type { PdfMessage } from "../pdf/pdf-wire";
import { pythonBundlePresent, deletePythonRun, pythonNamespace, setPythonLossSource, setSavedPayloadSource } from "./sw-python";
import { calledPython, resumePython } from "../python/ns-reset";
import { resumedNoTabNote, isNoTab, NO_TAB, offNoTab } from "./no-tab";
import { tabNow, topFrame } from "./top-frame";
import { browserSession } from "./browser-session";
import { cancelRelease, releaseRun } from "./sw-release";
import { endTasks } from "./sw-tasks";
import { endJsNames } from "./sw-js-idle";
import { recordHousekeeping, senderOrigin } from "./sw-housekeeping";
import { PAGE_KEY_PREFIX, pageSessionKeyCached } from "../session/page-session-key";
import { RUN_ID_SHAPE_REFUSED, afterTabEvents, pageHashFor, tabOriginOf } from "./page-session-map";
import { MovedDuringSend, pageBuilder, SendStopped, TurnNotHosted } from "./page-route";
import { RUN_CHANGED_TABS, RUN_CHANGED_TABS_CONTINUE, TurnRefused } from "../session/turn-refused";
import { archiveCall, lastFolderReport, onFolderChange, scheduleFolderSync, syncFolder } from "./sw-archive";
import { archiveCompactionJob, archiveImageCompactor, compactionJob, compactionPaused, imageCompactor } from "./sw-image-compact";
import { defineJob } from "../job-registry";
import { attentionCodes, recomputeAttention, refreshBackendAttention, watchAttention } from "./sw-attention";
import { appendSnapshot, measureEvents, summarizeStore, type StorageReport, type StorageSnapshot, type StoreBytes } from "../session/session-storage-stats";
import { captureOwnTab, NOT_SHOWING } from "./sw-capture";
import { shellCapabilities, refreshShell, onShellStatus, hostMissing, hostIsOutdated, hostRecordNotKept, SHELL_KEYS } from "./sw-shell";
import { folderRecordFits, type SessionFolder } from "../archive/folder-record";
import { keptEvent } from "./sw-asks";
import { onRegistryChanged, registryReady, registryStateNow } from "./sw-secret-registry";
import { coveredBy, coveredNow, onPrivacyChange, placementRefusal, privacyState, tabCovered, urlCovered, type PrivacyState } from "./sw-privacy";
import { PlacementRefused } from "../privacy-placement";
import { type WorkerClaim, eventSession, pageMayWrite } from "../event-admission";
import { approvalFor } from "./sw-start-approval";
import { sumSpent } from "./subcall-tally";

/**
 * Ask a tab's page something, PUTTING THE CONTENT SCRIPT BACK if it is not there.
 *
 * A content script lives as long as the extension that injected it. Reload or update the extension and every tab
 * already open keeps its page and loses its listener, so the next `chrome.tabs.sendMessage` rejects with Chrome's
 * "Could not establish connection. Receiving end does not exist." Nothing was wrong with the tab, the message or the
 * run: the extension moved underneath them.
 *
 * That rejection used to escape `agent.start` and reach the person as Chrome's string, which names no cause and no
 * remedy — and it skipped the sentence already written for this a few lines down in `session-commands.ts`, because
 * a THROW never reaches the branch that reads the outcome. So this swallows nothing and invents nothing: it puts the
 * scripts back, asks once more, and on any further failure answers `undefined`, which every caller already turns
 * into "the page did not answer; it may still be loading, or the extension cannot run there".
 *
 * The re-injection itself is `restoreContentScripts` (sw-page-restore.ts), shared with the worker's run start.
 * @param tabId the tab
 * @param message what to ask
 * @param way a person's message on its way: a Stop takes it back while the scripts are put back
 * @returns the page's answer, or undefined when there is none
 * @throws {TurnRefused} a Stop took the message back before anything in the tab took it
 */
async function askPage(tabId: number, message: object, way?: MessageWay): Promise<unknown> {
    try {
        way?.hand();
        return await chrome.tabs.sendMessage(tabId, message);
    } catch (err) {
        if (!NO_RECEIVER.test(String((err as Error)?.message || err))) throw err;
    }
    way?.again();
    try {
        const restored = await restoreContentScripts(tabId);
        way?.unstopped();
        if (!restored) return undefined;
        way?.hand();
        return await chrome.tabs.sendMessage(tabId, message);
    } catch (e) {
        if (e instanceof TurnRefused) throw e;
        // The extension may not script this tab at all (a restricted page, or site access withheld), or the page went
        // while we were asking. Either way there is no answer, and the caller has the sentence for that.
        return undefined;
    }
}


/**
 * What this browser is called before it has a key to derive an id from (docs/spec/SESSION_CONTRACT.md), and the
 * ALIAS it answers to afterwards.
 *
 * It stops being this browser's id the moment the browser is paired: over a hub the same browser is its principal,
 * a SHA-256 of its identity key, and a client that saw `"local"` from one host and a hash from the other would list
 * one browser twice — dedupe is by id, so two ids never collide and no priority rule ever fires.
 *
 * So the id is READ, never assumed (`localRuntimeId`), and this constant remains something the runtime answers to.
 * A page open across a pairing, a bookmarked `#s=local:<hash>`, and a session key kept on disk all keep working;
 * without the alias they would each become a session on a runtime that no longer exists.
 */
export const LOCAL_RUNTIME = "local";

/**
 * This browser's runtime id: its principal once it is paired, and {@link LOCAL_RUNTIME} until then.
 *
 * A function rather than a constant so that nothing in the codebase can hold the assumption that this browser is
 * called `"local"` — the assumption is invisible once it is spread, and the hub connector is where it would bite.
 */
export function localRuntimeId(): string {
    return LOCAL_RUNTIME;
}

/** Is `id` this browser, by either name? `"local"` stays an alias for whatever this browser's id currently is. */
export function isLocalRuntime(id: unknown): boolean {
    return id === localRuntimeId() || id === LOCAL_RUNTIME;
}

/** A new value per worker life, so a stream position from an evicted worker never resumes. */
const spawn = (() => {
    try { const b = new Uint8Array(4); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, "0")).join(""); }
    catch { return Math.random().toString(16).slice(2, 10); }
})();

/** Whether a utility model is set (see the storage listener below). */
let utilityModelSet = false;
/** Whether this build can run Python (`pythonBundlePresent`): false until the bundle has been looked at, so a client
 *  never offers a bench on a guess. */
let pythonBundled = false;
/** whether `pythonBundled` has been measured yet (an unmeasured build is never reported as missing its wheels) */
let pythonMeasured = false;
/** The page a blank agent target opens when the command names none (see the storage listener below). */
let agentStartPage = "";
/** `capabilities.releaseGraceMin`: the person's `closedRunGraceMin`, held to 0 to 1440 like the release itself does (sw-release.ts), else the default. */
let releaseGraceMin: number = DEFAULT_CONFIG.closedRunGraceMin;   // state: cache — the person's closedRunGraceMin, re-read on its change
function graceFrom(v: unknown): number {
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, 1440) : DEFAULT_CONFIG.closedRunGraceMin;
}

/** How long a freshly opened tab gets to load the extension into itself before a run on it is given up on. */
const TAB_READY_MS = 15_000, TAB_POLL_MS = 250;

/** The local runtime as the chat page sees it. Capabilities are added as each command lands. */
function localRuntime(): RuntimeInfo {
    return {
        id: localRuntimeId(), name: "This browser", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION,
        // `resourcePanel` and `pythonBench` are not commands: they say the box behind this runtime can be drawn and
        // its sandbox can be driven, which a client offers only where it ALSO holds an implementation (the chat
        // page's `ChatExtras`). A phone reaching this same runtime over the hub reports the capability and draws
        // nothing, because it has nothing to draw with. `resourcePanel` is true by construction (a browser with a
        // backend behind it); `pythonBench` is MEASURED, because a checkout without the wheels builds a bundle whose
        // bench would fail at run time. `localSettings`: this browser's pages may edit its settings, which only the
        // extension's own pages can (a phone over the hub reports the capability and holds nothing to edit with).
        capabilities: { chat: true, agent: true, tabs: true, highlight: true, screenshots: true, sideCalls: utilityModelSet, persistence: !!sessionStore, resourcePanel: true, pythonBench: pythonBundled, localSettings: true, switchModel: true, detached: true, detachedResume: true, detachTab: true, releaseGraceMin, attachFiles: true, attachPdf: true, listFiles: true, fileThumbnails: true, filePreview: true, manageFiles: true, readFiles: true, ...archiveCapability(), ...blankStartCapability(), ...shellCapabilities(), ...(attentionCodes().length ? { attention: attentionCodes() } : {}) },
        // This browser's own pages hold every scope.
        grants: [{ scope: "view" }, { scope: "drive" }, { scope: "approve" }, { scope: "screen" }],
    };
}

/** What this runtime is and can do, as it describes itself here: before `remoteDescription` rewrites it for the hub. */
export function localDescription(): Pick<RuntimeInfo, "kind" | "capabilities"> {
    const { kind, capabilities } = localRuntime();
    return { kind, capabilities };
}

/** Where a blank run goes, and whether this browser may open it — the PRECISE answer the coarse `site-access`
 *  attention code cannot give, since that one asks only whether `<all_urls>` is held. Read from a cache the
 *  permission listeners refresh, because assembling a runtime's description must not await anything. */
function blankStartCapability(): { blankStart?: BlankStartCapability } {
    const url = (agentStartPage || "").trim() || AGENT_START_PAGE;
    if (!/^https?:\/\//i.test(url)) return {};
    return { blankStart: {
        url, granted: blankStartGranted,
        ...(blankStartGranted || !blankStartOrigins.length ? {} : { origins: blankStartOrigins }),
        ...(browserName ? { browser: browserName } : {}),
        ...(chrome.runtime?.id ? { extensionId: chrome.runtime.id } : {}),
    } };
}

/** What this browser calls itself, for a client wording the fix for THIS machine while reading it on another. */
const browserName = browserInfo().name;

/** Where this browser COULD start a blank run today, when it may not start one at the configured page: the origins
 *  it already holds. Empty while everything is granted (there is nothing to propose) and while nothing is. */
let blankStartOrigins: string[] = [];

/** How many already-granted sites are worth proposing. A list this long is a picker; longer is an inventory. */
const PROPOSE_MAX = 20;

/** Host access for the blank-start page's origin, as last read. Starts true so nothing is accused before the first
 *  answer: a warning that turns out to be wrong costs more than one that arrives a moment late. */
let blankStartGranted = true;

/** Re-read it and announce the runtime again when the answer moved. Called at start, on a permission change, and
 *  when the start page setting is edited — a new URL is a new origin, and the old answer does not carry over. */
export async function refreshBlankStart(): Promise<void> {
    const url = (agentStartPage || "").trim() || AGENT_START_PAGE;
    let next = true;
    try {
        const origin = new URL(url).origin + "/*";
        next = typeof chrome.permissions?.contains === "function"
            ? await chrome.permissions.contains({ origins: [origin] }).catch(() => true)
            : true;
    } catch { next = true; }   // not a URL we can ask about: do not accuse it
    // Blocked: what CAN this browser open? On a remote runtime that is the only route out, since no client can
    // grant a permission on another machine. Read only while blocked, so a working runtime ships no site list.
    let origins: string[] = [];
    if (!next) {
        const all = await chrome.permissions?.getAll?.().catch(() => null);
        origins = (all?.origins ?? [])
            .filter((o) => /^https?:\/\//i.test(o) && o !== "<all_urls>")
            .slice(0, PROPOSE_MAX);
    }
    if (next === blankStartGranted && origins.join() === blankStartOrigins.join()) return;
    blankStartGranted = next;
    blankStartOrigins = origins;
    sessionServer.runtimeChanged();
}

/** The archive's entry in the capabilities: absent while it is off, and "none" until its folder was first read. */
function archiveCapability(): { archive?: ArchiveCapability } {
    if (!archiveOn || !sessionStore) return {};
    const f = lastFolderReport();
    return { archive: { folder: f?.state ?? "none", ...(f?.pending ? { pending: f.pending } : {}), ...(f?.lastSync ? { lastSync: f.lastSync } : {}) } };
}

/** The archive was switched on, or the worker started with it on: read the folder's state, which announces itself
 *  through `onFolderChange`. Switched off, the capability goes now. */
function archiveToggled(): void {
    sessionServer.runtimeChanged();
    recomputeAttention();
    if (archiveOn) void archiveCall("folder").catch(() => { /* no OPFS: the capability stays "none" */ });
    if (archiveOn) archiveCompaction.kick();
}

/** What only background.ts can do, because it owns the runs: set once at startup by `configureSessionCommands`. */
export type RunDeps = Pick<CommandDeps, "steer" | "cancelRun" | "resolveApproval" | "setRunModel"> & {
    /** drop a finished run's resumable snapshot, its pointer store and its events in the replay rings */
    forgetRun(hash: string): void | Promise<void>;
    /** start a run the user asked for, assembled in the worker (sw-run-start.ts) */
    startUserRun(tabId: number, req: import("../agent/run-assembly").UserRunRequest, opts?: { sender?: Omit<import("../contract/contract-run").PromptOrigin, "surface"> }): Promise<{ hash: string }>;
    /** a message or Continue for a run the worker built; null when the run is not the worker's (sw-run-start.ts) */
    userRunAction(hash: string, action: "send" | "continue", body: Record<string, unknown>, fromTabId?: number, origin?: import("../contract/contract-run").PromptOrigin, noted?: (takeBack: () => void) => void): Promise<PageOutcome | null>;
    /** register a run's builtin toolset in a tab's page and hear its context (the ADOPT_RUN_NOW push) */
    adoptOnTab(tabId: number, runId: string, rebuild: import("../contract").RebuildConfig, judge?: import("./adopt-run").AdoptJudge, site?: string, stopped?: import("./sw-call-dispatch").StopCheck | null, picked?: string): Promise<import("./adopt-run").AdoptAnswer>;
};

let handler: ((command: Command, from?: CommandFrom, way?: MessageWay) => Promise<CommandResult<CommandType>>) | null = null;

/**
 * Run one contract command through the same handler the extension's pages use: the hub connection's way in.
 * @param command the command, opened and checked
 * @param from who sent it, as the transport verified
 */
export function runSessionCommand(command: Command, from: CommandFrom): Promise<CommandResult<CommandType>> {
    return runCommand(command, from);
}

/** Where the dedupe table is kept: session storage, so a repeat after a worker eviction still finds the first try. */
const DEDUPE_STORAGE_KEY = "ml_send_dedupe";
defineState({
    id: "commands.dedupe", scope: "browser", realm: "worker", audience: "never", lostOn: ["browser-restart"],
    describe: "The idempotency keys of the sends and starts each device made in the last fifteen minutes, with the first answer to each, so a retry is answered and not run twice. Never the message.",
});
const dedupe = createSendDedupe({
    get: async () => (await chrome.storage.session.get(DEDUPE_STORAGE_KEY))?.[DEDUPE_STORAGE_KEY] as DedupeTable | undefined,
    set: (table) => chrome.storage.session.set({ [DEDUPE_STORAGE_KEY]: table }),
});

/** A send's or a Continue's way through this worker, held from its arrival so that a Stop takes it back wherever it waits; undefined for any other command. */
function wayOf(command: Command): MessageWay | undefined {
    const hash = (command as { session?: { hash?: unknown } }).session?.hash;
    if ((command.type !== "session.send" && command.type !== "session.continue") || typeof hash !== "string") return undefined;
    const hold = holdForSend(hash), action = command.type === "session.send" ? "send" : "continue";
    return { unstopped: () => { if (hold.stopped) throw new TurnRefused(new SendStopped(hold.stopped, action).message); }, hand: hold.hand, again: hold.again, release: hold.release };
}

async function runCommand(command: Command, from: CommandFrom = THIS_BROWSER): Promise<CommandResult<CommandType>> {
    const way = wayOf(command);
    // Let go once the handler has answered, before the dedupe table is written: its turn is hosted or refused by then.
    try { return await runOnWay(command, from, way); } finally { way?.release(); }
}

/** The body of {@link runCommand}, with a message's session held where it is. */
async function runOnWay(command: Command, from: CommandFrom, way: MessageWay | undefined): Promise<CommandResult<CommandType>> {
    const h = handler;
    const starting: CommandResult<CommandType> = { ok: false, error: { code: "unavailable", message: STILL_STARTING } };
    if (!h) return starting;
    // Before the dedupe table: a worker that dies while a keyed send waits leaves no entry, so its retry runs.
    if (WAITS_FOR_READBACK[command.type]) {
        const waiting = readback.wait();
        if (waiting && (await waiting) === "late") return starting;
    }
    return dedupe(command, from, () => (way ? h(command, from, way).finally(way.release) : h(command, from)));
}

const tabInfo = (t: chrome.tabs.Tab): TabInfo | null =>
    t.id == null ? null : {
        tabId: t.id, url: t.url || "", title: t.title || "", active: !!t.active,
        ...(t.windowId != null ? { windowId: t.windowId } : {}),
        ...(typeof t.index === "number" ? { index: t.index } : {}),
        // -1 is Chrome's "in no group".
        ...(typeof t.groupId === "number" && t.groupId >= 0 ? { groupId: t.groupId } : {}),
        // Absent is unknown, never 0.
        ...(typeof t.lastAccessed === "number" && t.lastAccessed > 0 ? { lastAccessed: t.lastAccessed } : {}),
    };

/** The tab picker's icons, fetched here and handed over as data URLs (tab-favicons.ts). */
const favicons = new FaviconCache();

/**
 * http(s) tabs in strip order, the focused window first, with their icons, and how many were WITHHELD: with site access
 * limited ("On click", or some sites), a tab on any other site reaches the extension with no `url` and no `title`, so it
 * cannot be listed. Counted only while `<all_urls>` is not granted; with it, the tabs still without an address are the
 * browser's own pages, which are left out on purpose and are nothing to warn about.
 */
async function listTabsForPicker(): Promise<{ tabs: TabInfo[]; withheld: number }> {
    const all = await chrome.tabs.query({});
    const raw = all.filter((t) => /^https?:/.test(t.url || ""));
    const allSites = await chrome.permissions.contains({ origins: ["<all_urls>"] }).catch(() => true);
    const withheld = allSites ? 0 : all.filter((t) => !t.url && !t.pendingUrl && !t.incognito).length;
    const focused = await chrome.windows.getLastFocused().then((w) => w.id, () => undefined);
    const ordered = stripOrder(raw, focused);
    const icons = await favicons.many(ordered.map((t) => t.favIconUrl));
    const tabs = ordered.map((t, i) => {
        const info = tabInfo(t);
        return info && icons[i] ? { ...info, favicon: icons[i]! } : info;
    }).filter((t): t is TabInfo => !!t);
    return { tabs, withheld };
}

/**
 * Tab groups with their names and colours. Needs `tabGroups`, an OPTIONAL permission (it carries an install warning,
 * so it is asked for from Settings, never at install): without it the API is absent and this is empty, and a picker
 * still indents grouped tabs by `groupId`.
 */
async function listTabGroups(): Promise<TabGroupInfo[]> {
    const api = (chrome as unknown as { tabGroups?: { query(q: object): Promise<{ id: number; title?: string; color?: string; collapsed?: boolean }[]> } }).tabGroups;
    if (!api) return [];
    return (await api.query({})).map((g) => ({ id: g.id, ...(g.title ? { title: g.title } : {}), ...(g.color ? { color: g.color } : {}), ...(g.collapsed ? { collapsed: true } : {}) }));
}

const CAPTURE_RETRIES = 5, CAPTURE_RETRY_MS = 550;   // captureVisibleTab allows about two calls a second

/** Wire the command handler to the browser and to background.ts's runs. */
export function configureSessionCommands(run: RunDeps): void {
    // A worker-hosted chat has no tab, so its transcript reaches the index from here and nowhere else (sw-chat.ts
    // says why that is not the double-feed AGENTS.md warns about).
    configureBackgroundChats({
        emit: (event) => ingestSessionEvent(event, { trusted: true }),
        call: async (req, signal, check) => await fetchLLM(req, signal, check) as import("../contract").LlmResult,
        // Streamed, so a chat started from the chat page shows its answer as it is written, as an agent run does.
        stream: async (req, onDelta, signal, check) => await streamLLM(req, (content) => onDelta({ content }), signal, (reasoning) => onDelta({ reasoning }), check),
        load: async (hash) => {
            const key = `ml_session_${hash}`;
            try { return ((await chrome.storage.local.get(key)) as Record<string, never>)[key] ?? null; } catch { return null; }
        },
        save: saveChatSession,
        now: () => Date.now(),
        // A chat's PDFs are held for its session as an agent run's attached files are (FILE_ATTACHMENTS.md, "Reading
        // the pages held back"), and released with it.
        hold: (blob, format, source, session) => storeHeld(blob, format, source, session),
        release: (session) => releaseSessionValues(session),
        // The question an agent run asks (run-assembly.ts): the chat's model, then the reader the person set.
        images: async (model, forced) => {
            const ml = workerMl("");
            const target = model || (await getConfig()).model || null;
            const ocr = (await getConfig()).ocrModel || null;
            const reader = ocr && ocr !== target && (await ml._modelVision(ocr)) !== "no" ? ocr : null;
            return planImages(forced ? "unknown" : await ml._modelVision(target), reader, forced);
        },
        // The offscreen document's PDF reader (docs/dev/pdf.md): only the service worker may ask it.
        pdf: {
            read: readPdfOffscreen,
            render: async (b64, n, scale) => { await ensureOffscreen(); return await chrome.runtime.sendMessage({ type: "PDF_RENDER", b64, n, scale } satisfies PdfMessage); },
        },
        // A worker chat sends no num_ctx, so a loaded model answers with the context it is loaded with.
        contextTokens: async (model) => {
            const config = await getConfig();
            const target = model || config.model;
            return target ? await residentContextLength(config, target) : null;
        },
        read: async (image, reader, signal) => {
            const r = await fetchLLM(ocrRequest(image, { model: reader }), signal);
            return String((r as { content?: string | null }).content || "").trim();
        },
        scrub: (asIs) => forTurn(asIs ? { asIs } : {}),
        // `read_pages` (FILE_ATTACHMENTS.md, "Reading the pages held back"): offered only to a model whose capabilities
        // say it takes tools, its held rows read for the chat's own session, its results scrubbed as an agent run's are.
        takesTools: async (model) => {
            const config = await getConfig();
            const target = model || config.model;
            const caps = target ? await modelCapabilities(config, target) : null;
            return Array.isArray(caps) && caps.includes("tools");
        },
        callTools: async (req, onLive, signal, check) => await streamAgentTurn(
            { messages: req.messages, ...(req.tools ? { tools: req.tools } : {}), model: req.model, think: req.think, hint: req.hint },
            (acc) => onLive({ content: acc.content, reasoning: acc.reasoning }), signal, check),
        masking: { now: registryStateNow, since: (under) => historyCheck(under, { held: turnHeld }) },
        readHeld: (key, session) => readStoredText(key, session),
        scrubResult: async (text) => { const r = await forModel(text); return r.text + redactedNote(r.counts); },
    });
    handler = createCommandHandler({
        runtime: localRuntimeId(),
        // A PDF a hub client sent ahead in chunks (sw-file-chunks.ts), put back in the message that names it.
        heldFile: (sha256) => fileChunks.get(sha256),
        ownsRuntime: isLocalRuntime,
        // ONE description, shared with the runtime list, so a client that asks cannot be told something the list
        // does not already say.
        describe: () => { const { kind, contractVersion, capabilities } = localRuntime(); return { kind, contractVersion, capabilities }; },
        index: sessionServer.index,
        shownRow: shownRow,
        removeFromIndex: (id) => { sessionServer.remove(id); },
        listTabs: listTabsForPicker,
        listTabGroups,
        listArchived: async (o) => {
            if (!archiveOn) return [];
            // Privacy mode: an archived row names no page the switch covers, and a search leaves such a row out
            // (archived-rows.ts). The archive's own record is not rewritten.
            const rows = await archivedPage(o, {
                read: (a) => archiveCall<{ summary: SessionSummary; snippet?: string }[]>("list", a),
                covered: async (row) => noTabRowCovered(row, await privacyState()),
                epoch: () => rowsLatch.epoch(),
            });
            return rows.map((r) => ({ summary: r.summary, ...(r.snippet ? { snippet: r.snippet } : {}) }));
        },
        unarchive: unarchiveSession,
        documentOf: async (tabId) => (await topFrame(tabId))?.documentId,
        getTab: async (tabId) => { try { return tabInfo(await chrome.tabs.get(tabId)); } catch { return null; } },
        focusTab: async (tabId, windowId) => {
            try {
                await chrome.tabs.update(tabId, { active: true });
                // The tab being active in a window nobody is looking at is not what was asked: bring the window too.
                if (windowId != null) await chrome.windows.update(windowId, { focused: true });
                return true;
            } catch { return false; }   // closed between the check and the focus
        },
        workerTab: (hash) => (isWorkerRun(hash) ? runInboxes.get(hash)?.tabId ?? bgRuns.get(hash)?.tabId : undefined),
        toPage: async (tabId, action, body, origin, way) => {
            let takeBack: (() => void) | undefined;
            // A run the worker built is driven from the worker: the page never carries the person's message.
            if (action === "send" || action === "continue") {
                const mine = await run.userRunAction(String((body as { hash?: unknown }).hash ?? ""), action, body as Record<string, unknown>, tabId, origin, (f) => { takeBack = f; })
                    // `RunMoved`'s sentence speaks of the tab it was typed on, and this message was typed on none.
                    .catch((e) => {
                        if (e instanceof MovedDuringSend) throw new TurnRefused(action === "send" ? RUN_CHANGED_TABS : RUN_CHANGED_TABS_CONTINUE);
                        throw e instanceof TurnNotHosted || e instanceof SendStopped ? new TurnRefused(e.message) : e;
                    });
                if (mine) return mine;
            }
            // Privacy mode (gate 9): a page-hosted loop on a covered tab is not handed a message, from any surface (the
            // chat page, the phone, the hub): it would set the loop reading the page again. The person is told why.
            // A cancel still goes: stopping the loop is the safe direction.
            const covered = action === "cancel" ? null : await placementRefusal(tabId);
            if (covered) throw new PlacementRefused(covered);
            // A page frames text files only: a PDF's bytes never go to one, and a message carrying one is refused, not
            // sent without it.
            const sent = (body as { files?: SentFile[] }).files;
            const pdf = (sent ?? []).find(isPdfFile);
            if (pdf) throw new FilesRefused(pdfToPageRun(pdf.name));
            const files = textFiles(sent);
            const reqId = Math.random().toString(36).slice(2, 12);
            // A page frames its own run's turn, as the site's: the person's exemption tokens are never handed to it.
            const { asIs: _asIs, ...toSend } = body as Record<string, unknown>;
            // The page is handed its OWN name for the session, and only on the origin that made it; any other session is
            // none of this page's, and the page is not asked (page-session-map.ts pageHashFor).
            const pageHash = await pageHashFor(await tabOriginOf(tabId), String(toSend.hash ?? ""), (h) => sessionServer.index.get(h) ?? undefined, pageBuilder);
            if (!pageHash) return "none";
            toSend.hash = pageHash;
            // Taken back: the record that the page's relay of it is the person's turn goes with it.
            const handOver = async (): Promise<unknown> => {
                way?.unstopped();
                return askPage(tabId, { type: "ML_SESSION_TO_PAGE", action, ...toSend, ...(files ? { files } : { files: undefined }), reqId }, way);
            };
            const reply = await handOver().catch((e) => { if (e instanceof TurnRefused) takeBack?.(); throw e; }) as { outcome?: PageOutcome } | undefined;
            return reply?.outcome ?? "no-answer";
        },
        tabRefusal: (tabId) => placementRefusal(tabId),
        leaveTab: (hash) => { const row = sessionServer.leftTab(hash); if (row?.saved) sessionStore?.putSummary(row); },
        highlight: (tabId, ref, documentId) => { (documentId ? chrome.tabs.sendMessage(tabId, { type: "ML_HL_REMOTE", ref, anyMode: true }, { documentId }) : chrome.tabs.sendMessage(tabId, { type: "ML_HL_REMOTE", ref, anyMode: true })).catch(() => { /* tab gone */ }); },
        steer: run.steer,
        setRunModel: run.setRunModel,
        cancelRun: run.cancelRun,
        resolveApproval: run.resolveApproval,
        releaseRun: (hash) => releaseRun(hash, "person"),
        forgetStored: async (hash) => {
            await run.forgetRun(hash);
            forgetBackgroundChat(hash);
            await sessionStore?.forget([hash]);
            await forgetFileDeletes(hash).then((keys) => releaseFileKeys(hash, keys)).catch(() => { /* an entry that stays is finished at the next worker start */ });
            await forgetAgentFiles(hash);   // the files its runs wrote (sw-agent-files.ts)
            await forgetVars(hash);         // what its code set with `ml.vars` (sw-vars-life.ts)
            await forgetFilesLost(hash);   // and the line its discarded writes were parked for (sw-files-lost.ts)
            // A session is in the live store OR the archive; deleting it means from both. Only when the archive is on:
            // otherwise nothing was ever moved there, and asking would start SQLite for every delete.
            if (archiveOn) {
                const removed = await archiveCall<boolean>("remove", { hash }).catch(() => false);
                if (removed) scheduleFolderSync();   // its month's folder file is rewritten without it
            }
            try { await chrome.storage.local.remove(`ml_session_${hash}`); } catch { /* storage unavailable */ }
        },
        keepSession,
        pinSession,
        addFilesRule,
        removeFilesRule,
        listFiles: listSessionFiles,
        sessionCovered: (hash) => runCovered(hash, sessionServer.index.get(hash)?.page?.tabId),
        thumbnailFile: thumbnailSessionFile,
        panelMounts,
        previewFile: (hash, path, max, sheet) => previewSessionFile(hash, path, max, undefined, sheet),
        deleteFile: async (hash, path) => {
            const r = await deleteSessionFile(hash, path);
            // Under `agent/` the offscreen document's commit says so (`filesCommitted`); an attachment's delete is the worker's own.
            if ("ok" in r && isAttachedFilePath(path)) sessionServer.filesChanged(hash);
            return r;
        },
        renameFile: (hash, from, to) => renameSessionFile(hash, from, to),
        readFile: (hash, path, offset, length, version) => readSessionFile(hash, path, offset, length, version),
        renameSession,
        ...(sessionStore ? { storageReport } : {}),
        listModels: async () => {
            const [{ ids, ollamaModels }, cfg] = await Promise.all([listAvailableModels(), getConfig()]);
            const allowed = ids.filter((m) => modelFilterAllows(m, cfg.modelFilter));
            // Ollama's own list says which are local; without it (a backend that is not Ollama-backed) nothing is said.
            const local = ollamaModels ? new Set(ollamaModels) : null;
            // Kinds cost an /api/show per model, cached for the worker's life: what lets a picker leave out an
            // embedding model someone could not chat with.
            const { caps } = await modelCapabilitiesBatch(cfg, allowed).catch(() => ({ caps: {} as Record<string, string[] | null> }));
            const models = allowed.map((id) => ({
                id, ...(caps[id] ? { kinds: caps[id]! } : {}), ...(id === cfg.model ? { default: true as const } : {}),
                ...(local ? { where: local.has(id) ? "local" as const : "cloud" as const } : {}),
            }));
            // That a filter is on, and how much it hid: never the filter itself (modelFilter stays unreadable).
            return cfg.modelFilter.trim() ? { models, filtered: { hidden: ids.length - allowed.length } } : models;
        },
        startChat: (opts) => startBackgroundChat(opts),
        // Assembled in the worker, never by the page it acts on (docs/spec/SITE_ACCESS.md, slice 0).
        startAgent: async (tabId, opts, origin) => {
            try {
                const { hash } = await run.startUserRun(tabId, { ...opts, surface: "chat" }, origin ? { sender: origin } : {});
                return { outcome: "started", hash };
            } catch (e) { return { outcome: "none", error: (e as Error)?.message || String(e) }; }
        },
        // A run with no tab is a run on the no-tab sentinel (no-tab.ts): `startUserRun` opens and adopts nothing for it.
        startDetached: async (opts, origin) => {
            try {
                const { hash } = await run.startUserRun(NO_TAB, { ...opts, surface: "chat" }, origin ? { sender: origin } : {});
                return { outcome: "started", hash };
            } catch (e) { return { outcome: "none", error: (e as Error)?.message || String(e) }; }
        },
        history: async (hash) => (sessionStore ? await sessionStore.history(hash) : null),
        ...(sessionStore ? { storedEvents: readKept } : {}),
        leavingEvent: forEventEgress,
        adoptSession: async (tabId, hash, history, site, picked) => {
            if (history.kind !== "agent" || !history.payload) return "none";
            // A run this worker holds on ANOTHER tab is MOVED there (MOVE_RUN.md), with the same checks and record as the HUD's
            // move, never hosted a second time: its memory is fresher than the saved history, so that is not read back.
            // On its own tab it is resumed as before.
            // Asked before the page is sent anything of the run, and again below once it has answered.
            if (site !== undefined && !onAskedSite(site, (await tabNow(tabId))?.url)) { noteOtherSite(hash, bgRuns.get(hash)?.tabId, tabId); return "other-site"; }
            // Read after the last wait before the run is filed: a turn that started, or a move made, during it is seen.
            const held = bgRuns.get(hash);
            // A turn running is not resumed: it is moved, from a surface that says it waits for the step (`moveRun`).
            const turnLive = (): boolean => runControllers.has(hash) || runInboxes.has(hash) || startingControllers.has(hash);
            if (turnLive()) return "busy";
            const placing = beginPlacement(hash, tabId);
            if (held && held.tabId !== tabId) {
                const rebuild = held.p.rebuild, from = held.tabId;
                if (!rebuild) { placing.end(); return "none"; }
                trackRun(tabId, hash, rebuild);
                const arrived = markArriving(tabId, hash);
                const onTab = (): number | undefined => bgRuns.get(hash)?.tabId;
                // This tab is the run's by another placement: one still being made on it, or one that ended on it.
                const othersTab = (): boolean => placing.shared() || onTab() === tabId;
                // Resumed or moved onto another tab, or deleted, while the page was asked.
                const ended = (): boolean => placing.over() || (bgRuns.has(hash) ? onTab() !== from && onTab() !== tabId : !turnLive());
                // This tab lets go. The run's own rebuild and turn state are dropped only when no one else has it.
                const unplace = (documentId?: string): void => {
                    if (othersTab()) return;
                    if (documentId !== undefined) letGo(tabId, hash, documentId);
                    if (placing.over() || turnLive() || (bgRuns.has(hash) && onTab() !== from)) releaseRunTab(tabId, hash); else untrackRun(tabId, hash);
                };
                try {
                // The person's resume onto another tab moves the run: judged by that tab, as a move is.
                // Refused by privacy mode (`PlacementRefused`): unfiled as a page that did not take it, then said.
                const reply = await run.adoptOnTab(tabId, hash, rebuild, "destination", site, null, picked).catch((e: unknown) => { unplace(); throw e; });
                if (reply.elsewhere) { unplace(); noteOtherSite(hash, from, tabId); return "other-site"; }
                if (reply.error) { unplace(); return reply.unanswered ? "no-answer" : "none"; }
                if (ended()) { unplace(reply.documentId); return "none"; }
                const moved = await moveRun(hash, tabId, { site, documentId: reply.documentId, over: placing.over });
                if ("refused" in moved) { unplace(reply.documentId); return moved.refused === MOVE_OTHER_SITE ? "other-site" : "none"; }
                void refreshTaskRow(hash);
                // The budget a resume names rides on the payload, as for a saved session below.
                if (history.payload.maxSteps !== held.p.maxSteps) held.p = { ...held.p, maxSteps: history.payload.maxSteps };
                return "adopted";
                } finally { arrived(); placing.end(); }
            }
            // Put the run back where a resume looks for it. `RESUME_RUN` reads `bgRuns` and nothing else, and it is
            // worker MEMORY: a run that settled yesterday is not in it, which is the whole reason a saved session
            // keeps its own copy. Hydrating here means the resume path itself needs no second source.
            // From here on the WORKER drives it: its next turn is started from here, never by the page it sits on.
            // On a tab now: a later resume with no tab tells the model again (`offNoTab`).
            const filed = { p: withDeletes(hash, offNoTab(history.payload)), tabId, messages: history.messages, ...(history.sub ? { sub: history.sub } : {}), ...keptOnRebuild(hash) };
            bgRuns.set(hash, filed);
            makeWorkerRun(hash);
            const rebuild = filed.p.rebuild;
            trackRun(tabId, hash, rebuild);
            const arrived = markArriving(tabId, hash);
            // Resumed onto another tab, or deleted, while this one was asked: it lets go and writes nothing of the run.
            const elsewhereNow = (documentId?: string): boolean => {
                if (bgRuns.get(hash)?.tabId === tabId) return false;
                if (documentId !== undefined) letGo(tabId, hash, documentId);
                if (bgRuns.has(hash)) releaseRunTab(tabId, hash); else untrackRun(tabId, hash);
                return true;
            };
            // This tab did not take it, so no run stays filed on it: the snapshot goes back to `before`, or away. While another
            // placement is being made that waits: the last one to end does it (`beginPlacement`).
            const unfile = (before?: typeof held): void => {
                if (placing.others()) { placing.unheld(filed, before); return; }
                if (before) putBackRun(hash, before); else bgRuns.delete(hash);
                untrackRun(tabId, hash);
            };
            try {
            // The person's resume onto a tab is a move they start: judged by that tab and its live URL, as a move is
            // (PRIVACY_MODE.md, "A run's tab id and its pages"), not by the saved page.
            const reply: import("./adopt-run").AdoptAnswer = rebuild ? await run.adoptOnTab(tabId, hash, rebuild, "destination", site, null, picked).catch((e: unknown) => { if (!elsewhereNow()) unfile(); throw e; }) : { error: "no toolset to rebuild" };
            const outcome: PageOutcome | "adopted" = !reply.error ? "adopted" : reply.unanswered ? "no-answer" : "none";
            if (elsewhereNow(reply.documentId)) return "none";
            if (reply.elsewhere) { unfile(held); noteOtherSite(hash, undefined, tabId); return "other-site"; }
            // Its recorded page is the tab it is on now, as a move's (`placeOnTab`): the saved page is no longer one
            // recorded for it, so a cover on that page does not follow it here.
            if (!reply.error) {
                const [live, placed] = await Promise.all([tabNow(tabId), placedDocument(tabId, reply.documentId, site)]);
                if (elsewhereNow(reply.documentId)) return "none";
                if (placed !== "here") {
                    letGo(tabId, hash, reply.documentId);
                    unfile(held);
                    if (placed === "reloaded") return "none";
                    noteOtherSite(hash, undefined, tabId);
                    return "other-site";
                }
                // On a tab again: a release deadline set when its tab closed is void.
                void cancelRelease(hash);
                const snap = bgRuns.get(hash);
                if (snap && live?.url && /^https?:/i.test(live.url)) snap.p = { ...snap.p, pageOrigin: new URL(live.url).origin, pageUrl: live.url, pageTitle: live.title || undefined };
            }
            // A page that did not take it must not leave a run hydrated against a tab that is not holding it: the
            // next thing to read `bgRuns` would believe that tab owns this session.
            if (outcome !== "adopted") unfile();
            else { placing.took(); void refreshTaskRow(hash); }
            return outcome;
            } finally { arrived(); placing.end(); }
        },
        // NO TAB (TABLESS_RUN.md, "Resuming with no page"): held as a closed tab leaves a run, filed under the sentinel, its
        // next message a turn with no page. Nothing is opened or adopted. Its next turn is told the tab is not open and,
        // when the offscreen side holds no namespace for it, that its Python names are gone (`resumedNoTabNote`).
        resumeDetached: async (hash, history, fromUrl, python, tabMoved) => {
            if (history.kind !== "agent" || !history.payload) return "none";
            const held = bgRuns.get(hash);
            // A run live on a tab when the browser restarted, held with no tab since (sw-runs.ts hydrate): it continues from its
            // snapshot, the newer copy, which names the call it was on (cut-call.ts); one stopped before its first step
            // completed has no messages and starts that turn again from its task. Its note says the browser restarted.
            // `isNoTab` fails closed: `placeOnTab` (move-run.ts) clears the flag on every way onto a tab, so it decides nothing today.
            const restart = held?.restarted && isNoTab(held.tabId) && !runControllers.has(hash) && !runInboxes.has(hash) ? held : undefined;
            // A run this worker still holds: with no tab it is already where this would put it; on a tab it stays there.
            if (!restart && (held || runControllers.has(hash) || runInboxes.has(hash))) return held && !isNoTab(held.tabId) ? "on-tab" : "held";
            const p = restart ? restart.p : withDeletes(hash, history.payload);   // a delete since the history was read is on it
            if (restart) {
                restart.restarted = false;
                if (!restart.messages.length) restart.messages = [{ role: "user", content: p.task }];
            } else bgRuns.set(hash, { p, tabId: NO_TAB, messages: history.messages, ...(history.sub ? { sub: history.sub } : {}), ...keptOnRebuild(hash) });
            makeWorkerRun(hash);
            const offers = (name: string): boolean => (p.tools ?? []).some((t) => t.name === name);
            // The divider's answer, asked once by the command (`pythonState`); asked here only when the caller had none.
            const py = python ?? (offers("python_exec") ? resumePython(true, await pythonNamespace(hash), undefined, calledPython(bgRuns.get(hash)?.messages)) : undefined);
            const nsGone = !!py && !("kept" in py);
            // A stored loss the run was not told is named in the note, and then it is told (`nsToldAt`): its next cell does not say it again.
            const nsLoss = py && "reset" in py && py.reset.at !== p.nsToldAt ? { at: py.reset.at, reason: py.reset.reason } : undefined;
            const snap = bgRuns.get(hash);
            // `exec` with no tab is the worker's read-only survey, or the JS sandbox once the person approves, in either setting.
            const exec = offers("exec") ? { sh: !!p.shell, python: offers("python_exec"), ar: !!p.autoApproveReadonly } : undefined;
            // A page privacy mode covers reads as no page (gate 6): with no tab to key on, by its URL's hash (`urlCovered`).
            const lastUrl = fromUrl ?? p.pageUrl;
            const shownLast = lastUrl && !(await urlCovered(lastUrl)) ? lastUrl : undefined;
            const note = resumedNoTabNote({ fromUrl: shownLast, nsGone, ...(nsLoss ? { nsLoss } : {}), navigate: offers("navigate"), ...(exec ? { exec } : {}), ...(restart ? { restarted: true } : {}), ...(tabMoved ? { tabMoved } : {}) });
            // Given once: a run told this already, with no tab since (`noTabTold`, cleared by every way onto a tab), is
            // not told it again after each eviction. A note that reads differently (another page, its names gone since) is.
            if (snap && p.noTabTold !== note) { snap.moved = note; snap.p = { ...snap.p, noTabTold: note, ...(nsLoss ? { nsToldAt: nsLoss.at } : {}) }; }
            void refreshTaskRow(hash);
            return "held";
        },
        restartHeld: (hash) => {
            const held = bgRuns.get(hash);
            // `isNoTab` fails closed, as in `resumeDetached`: a restarted run on a tab is never offered its snapshot as a history.
            return held?.restarted && isNoTab(held.tabId) ? { kind: "agent", payload: held.p, messages: held.messages } : undefined;
        },
        // DETACH from an open tab (TABLESS_RUN.md, "As built, part 5"), the page chip's way: between turns only.
        detachFromTab: async (hash) => {
            // Unreachable through any message today: session-commands.ts answers `conflict` first for a running or waiting
            // row. It guards an index row that lags the worker's maps (a turn the row does not show as running yet).
            if (runControllers.has(hash) || runInboxes.has(hash)) return { refused: "that session is running; detach it when its turn ends" };
            if (!bgRuns.has(hash)) return "not-held";
            const r = await detachRun(hash);
            return "moved" in r ? "detached" : { refused: "refused" in r ? r.refused : r.queued };
        },
        // The resume divider's Python line (TABLESS_RUN.md, "As built, part 6"): the offscreen document's word, else the
        // session's drop record, its names and reason through the scrub here (ingest does not scrub an event: `ingestSessionEvent`).
        pythonState: async (hash, history) => {
            if (history.kind !== "agent") return undefined;
            const offers = (history.payload?.tools ?? []).some((t) => t.name === "python_exec");
            if (!offers) return undefined;
            const rec = history.nsDropped;
            const clean = rec ? { ...rec, reason: await forStored(rec.reason), ...(rec.names ? { names: await forStored(rec.names) } : {}) } : undefined;
            // A run the restart left held has a newer copy than the store's: a cell it was cut off in is only there.
            return resumePython(true, await pythonNamespace(hash), clean, calledPython(history.messages, bgRuns.get(hash)?.messages));
        },
        runPolicyLabels: (hash) => runPolicies(hash).map((p) => p.label),
        archivedPolicyLoss,
        noteResumed: (hash, tabId, note) => {
            // On a covered tab the row takes the tab and no address, as a move onto one does (`placeOnTab`).
            const covered = tabId != null && coveredNow(tabId);
            ingestSessionEvent(
                { kind: "session-resumed", ts: Date.now(), save: false, session: { hash, turn: 0 }, ...note, ...(covered ? { url: undefined } : {}) },
                { tabId, trusted: true },
            );
            if (covered) { const row = sessionServer.onTab(hash, tabId, {}); if (row?.saved) sessionStore?.putSummary(row); }
        },
        openTab: async (url) => {
            // Privacy mode, "all tabs" (gate 7): no run opens a tab, a resume's included.
            const covered = await placementRefusal(null);
            if (covered) throw new PlacementRefused(covered);
            const tab = await chrome.tabs.create({ url, active: true });
            const tabId = tab.id;
            if (tabId == null) throw new Error("the browser opened a tab with no id");
            // WHY IT FAILED, not merely that it did. `executeScript` throws the same way whether the page never
            // loaded or this browser will not let the extension run on it, so the wait used to report one of them
            // for both — and since a blank run now defaults to a page nobody typed, the wrong half of that answer
            // reads as the extension going somewhere on its own. `onErrorOccurred` is what tells them apart.
            let netError: string | undefined;
            const onError = (d: { tabId: number; frameId: number; error?: string }) => {
                if (d.tabId === tabId && d.frameId === 0) netError = d.error || "the load failed";
            };
            chrome.webNavigation.onErrorOccurred.addListener(onError);
            try {
                // Wait for `window.ml` to EXIST in the new page, not for the tab to report "complete" and not for the
                // content script to answer. The content script registers its listener before `injected.js` runs, so a
                // toolset pushed on that signal reaches a page whose `ADOPT_RUN` listener is not there yet, and the
                // run is lost to a timeout. What the run needs is the main world, so that is what this asks.
                const until = Date.now() + TAB_READY_MS;
                for (;;) {
                    try {
                        const [probe] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: () => !!(window as { ml?: unknown }).ml });
                        if (probe?.result === true) return tabId;
                    } catch { /* still loading, or the extension cannot script this page yet */ }
                    // A load that FAILED is never going to succeed, so it is reported at once rather than after the
                    // full budget: fifteen seconds of nothing is a long way to go to be told the host is down.
                    if (netError) throw new Error(tabReadyFailure(url, netError));
                    if (Date.now() > until) throw new Error(tabReadyFailure(url, null));
                    await new Promise((r) => setTimeout(r, TAB_POLL_MS));
                }
            } catch (err) {
                // Nothing useful is left in a tab a run could not start on, and leaving it is how someone ends up
                // with a browser-error page at an address they never typed and no way to connect it to the run.
                await chrome.tabs.remove(tabId).catch(() => {});
                throw err;
            } finally {
                chrome.webNavigation.onErrorOccurred.removeListener(onError);
            }
        },
        startPage: () => agentStartPage,
        sendChat: (hash, text, images, files, vision, asIs) => (asIs ? sendBackgroundChat(hash, text, images, files, vision, asIs) : sendBackgroundChat(hash, text, images, files, vision)),
        setChatModel: (hash, model) => setBackgroundChatModel(hash, model),
        checkModel: async (model) => {
            // The same two checks `setModel` makes, without making it the default: the server offers it, and the
            // whitelist lets it through.
            const { ids } = await listAvailableModels();
            if (!ids.includes(model)) return `this runtime does not offer "${model}"`;
            const config = await getConfig();
            if (!modelFilterAllows(model, config.modelFilter)) return `"${model}" is not allowed by this runtime's model filter`;
            return null;
        },
        remodel: (hash, model) => {
            const row = sessionServer.remodel(hash, model);
            if (row) sessionStore?.putSummary(row);
        },
        cancelChat: (hash) => cancelBackgroundChat(hash),
        hostsChat: (hash) => isBackgroundChat(hash),
        utilityConfigured: () => utilityModelSet,
        sideCall: utilityCall,
        title: shownTitle,
        captureTab: (tabId, opts) => uncoveredShot(tabId, runsOn(tabId), async () => {
            for (let attempt = 0; ; attempt++) {
                try { return await captureOwnTab(tabId, opts, null); }
                catch (err) {
                    if ((err as Error)?.message === NOT_SHOWING) return null;
                    if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/i.test((err as Error)?.message || "") && attempt < CAPTURE_RETRIES) {
                        await new Promise((r) => setTimeout(r, CAPTURE_RETRY_MS));
                        continue;
                    }
                    throw err;
                }
            }
        }),
        captureBehind: (tabId) => shotBehind(tabId, runsOn(tabId)),
        asJpeg: shotAsJpeg,
        now: () => Date.now(),
    });
}

/** The sessions bound to `tabId`, by their row or by the index. */
const runsOn = (tabId: number): string[] => sessionServer.index.list().filter((s) => s.page?.tabId === tabId || sessionServer.index.binding(s.id.hash)?.tabId === tabId).map((s) => s.id.hash);

const DAY_MS = 24 * 60 * 60 * 1000;
/** `sessionArchive`, as the store reads it: an evicted session moves to the SQLite archive rather than being deleted.
 *  False until read, so nothing is moved on a guess. */
let archiveOn = false;

/** `sessionRetentionDays`, as the store reads it. Kept current from storage; 0 until read, which keeps everything. */
let retentionDays = 0;
/**
 * `sessionStoreBudgetMB`, as the store reads it. NULL until read, and null means no cap: someone who set 0 may hold
 * gigabytes, and a write landing before the setting was read must not evict them down to the default.
 */
let budgetMB: number | null = null;

/** The store's caps from the setting: 0 is none at all, of either kind. */
function storeLimits(): { budgetBytes: number; maxSessions: number } {
    if (budgetMB == null || budgetMB <= 0) return { budgetBytes: Infinity, maxSessions: Infinity };
    return { budgetBytes: budgetMB * 1024 * 1024, maxSessions: STORE_MAX_SESSIONS };
}

/** Saved sessions, which outlive this worker. A worker with no IndexedDB (a test harness) simply saves nothing.
 *  What a page is subscribed to is what someone is looking at, so that is what an eviction may never take. */
export const sessionStore = (() => {
    try {
        return new SessionStore(indexedDbBackend(), {
            protect: () => sessionServer.subscribed(),
            // The store decides whether a saved session exists, so an eviction there is one here too. Without this a
            // session stayed listed after its history had left the disk.
            onEvict: (hashes) => { for (const hash of hashes) { sessionServer.remove({ runtime: localRuntimeId(), hash }); void releaseEvictedChatFiles(hash); } },
            // Every session the store drops without being asked is a housekeeping decision, whichever rule made it.
            onEvicted: (e) => {
                // Deleted, or moved to the archive: its run policies go with it (POLICIES.md, "Scopes"). An archived
                // session that comes back starts with none. `kept` (the move failed) leaves them.
                if (e.outcome === "deleted" || e.outcome === "archived") { forgetRunPolicies(e.hash, e.outcome); deletePythonRun(e.hash, e.outcome); void endTasks(e.hash, e.outcome); void forgetFilesLost(e.hash); endJsNames(e.hash); void forgetVars(e.hash); }   // and its Python namespace, its JavaScript names, its detached tasks, its `ml.vars` and its discarded writes' line
                if (e.outcome === "deleted") void forgetAgentFiles(e.hash);   // the files its runs wrote: an archived session keeps them
                recordHousekeeping({
                    subsystem: "sessions", kind: e.outcome === "kept" ? "archive-failed" : "evict", reason: e.reason, key: e.hash, bytes: e.bytes,
                    detail: { outcome: e.outcome, idleDays: Math.floor(e.idleMs / DAY_MS), ...(e.error ? { error: e.error } : {}) },
                });
            },
            archive: {
                enabled: () => archiveOn,
                move: async (row, events, history) => {
                    // The latch's row, never one naming a page a pass has yet to judge (rows-latch.ts `archivedSummary`).
                    const summary = await archivedSummary(row.summary, { latch: rowsLatch, settled: () => rowsPassInFlight ?? startRowsPass() ?? Promise.resolve(), held: (h) => sessionServer.index.get(h) ?? undefined, boundMs: ARCHIVE_PASS_WAIT_MS });
                    await archiveCall<boolean>("put", { input: { summary, events, history, split: row.split, bytes: row.bytes, folder: row.folder ?? null }, archivedTs: Date.now() });
                    scheduleFolderSync();
                },
            },
            retainMs: () => Math.max(0, retentionDays) * DAY_MS,
            // Refused while the open deletes are not known: a payload handed on without them would list a deleted file.
            payloadRead: async (hash, p) => {
                if (!(await fileDeletesReady())) throw new Error("the unfinished file deletes could not be read");
                return withDeletes(hash, p);
            },
            limits: storeLimits,
            // Screenshots are written as PNG and shrunk once the writes stop (sw-image-compact.ts).
            onWrite: () => imageCompaction?.kick(),
            // A failed write is recorded and said on the session; the run goes on (SESSION_HISTORY_STORE.md, §3).
            onWriteFailed: (f) => {
                recordHousekeeping({ subsystem: "sessions", kind: "write-failed", key: f.hash, detail: { events: f.events, positions: f.positions, error: f.error } });
                noteUnsaved(f);
            },
            onMigrated: (m) => recordHousekeeping({ subsystem: "sessions", kind: m.error ? "migrate-failed" : "migrate", key: m.hash, bytes: m.bytes, detail: { positions: m.positions, ...(m.error ? { error: m.error } : {}) } }),
        });
    }
    catch { return null; }
})();

/**
 * Say one line about a session in the worker's own voice (an `agent-note`), to every client of the session index and its
 * store, masked first (`forNote`). For a line no tab is told of; a run on a tab is told by `noteRunLine` (sw-run-start.ts).
 * @param hash the session; one the index does not hold is told nothing
 * @param text the line
 */
export function noteSession(hash: string, text: string): void {
    forNote(text, (masked) => { ingestSessionEvent({ kind: "agent-note", id: hash, ts: Date.now(), save: false, session: { hash, turn: 0 }, text: masked }, { trusted: true, hosts: false }); });
}

/**
 * Say on a session, in one line of its step list, what a failed write did not save. Ingested like any worker event, so
 * the sidebar and the chat page both show it. Written with the session like any event: a write that fails for it raises no
 * second note, since the store reports a session's failing writes once until one succeeds (`SessionStore.failing`).
 * @param f what the store could not write
 */
function noteUnsaved(f: WriteFailure): void {
    const what = [f.events ? `${f.events} event${f.events === 1 ? "" : "s"}` : "", f.positions ? `${f.positions} history message${f.positions === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ") || "a change to it";
    noteSession(f.hash, `Not saved: ${what} of this session could not be written to disk (${f.error}).`);
}

defineState({
    id: "session.history", scope: "session", realm: "worker", audience: "human", lostOn: [],
    describe: "What a saved session would be continued from, as stored: one record per message in `history` and the payload in `runmeta` (form 2), or still on the session's row (form 1, until the upgrade moves it).",
    read: ({ runId }) => (runId ? sessionStore?.historyForm(runId) : undefined),
});

setFileDeleteStore(sessionStore);   // a deleted attached file leaves the saved payload too (sw-files-manage.ts)
// The attached files of a chat that settled before this worker started are named by its saved session alone.
setSavedPayloadSource(async (runId) => sessionStore?.payload(runId));

// A run's Python loss the session's record holds and the model was not told (TABLESS_RUN.md, "As built, part 6"): read
// at each of its cells, so a release whose offscreen document then closed is still told, once (`nsToldAt`).
setPythonLossSource({
    untold: async (runId) => {
        const snap = bgRuns.get(runId);
        if (!snap || !sessionStore) return undefined;
        const rec = await sessionStore.nsDropped(runId);
        return rec && rec.at !== snap.p.nsToldAt ? { at: rec.at, reason: rec.reason } : undefined;
    },
    told: (runId, at) => {
        const snap = bgRuns.get(runId);
        if (snap && snap.p.nsToldAt !== at) snap.p = { ...snap.p, nsToldAt: at };
    },
});

defineState({
    id: "run.nsToldAt", scope: "session", realm: "worker", audience: "model", lostOn: [],
    describe: "The time of the last Python namespace loss the model was told of, by a cell's loss line or a resume note, kept on the run's payload (and in a saved session's) so a stored drop record is told once.",
    read: ({ runId }) => (runId ? bgRuns.get(runId)?.p.nsToldAt : undefined),
});

defineState({
    id: "run.noTabTold", scope: "session", realm: "worker", audience: "model", lostOn: [],
    describe: "The note a resume with no tab last gave the model, kept on the run's payload (and in a saved session's) until it takes a tab, so a later resume with no tab whose note reads the same gives none.",
    read: ({ runId }) => (runId ? bgRuns.get(runId)?.p.noTabTold : undefined),
});

/** The background pass that re-encodes saved screenshots as lossless WebP once the store goes quiet. */
const imageCompaction = sessionStore ? imageCompactor(sessionStore, { record: recordHousekeeping, paused: compactionPaused() }) : null;
if (imageCompaction) defineJob(compactionJob(imageCompaction));
/** The same re-encode over the archive's screenshots, which were archived as PNG (sw-image-compact.ts). */
const archiveCompaction = archiveImageCompactor({ call: (op, args) => archiveCall(op, args as never), record: recordHousekeeping, onReplaced: scheduleFolderSync, paused: compactionPaused() });
defineJob(archiveCompactionJob(archiveCompaction));
if (sessionStore) defineJob({
    id: "sessions.evict",
    title: "Saved-session cleanup",
    trigger: "on every save, when the browser starts, and when the retention or storage settings change",
    // `archive-failed`: the archive refused a session meant to move there, so it was kept where it was.
    log: { subsystem: "sessions", done: ["evict"], failed: ["archive-failed"] },
});
if (sessionStore) defineJob({
    id: "sessions.migrate",
    title: "Saved-session upgrade",
    trigger: "when the browser starts, until every session saved before version 2 is moved",
    // One record per session moved; `migrate-failed` leaves that session as it was, resumed from its row, and the
    // next start tries again. `write-failed` is an ordinary write that did not land (a full disk).
    log: { subsystem: "sessions", done: ["migrate"], failed: ["migrate-failed", "write-failed"] },
});

/**
 * A kept session's events as they are served again (backfill, history paging): each step's nested asks through the
 * stored scrub, so an ask stored before it was scrubbed leaves the store as one stored now does (sw-asks.ts `keptEvent`).
 * @param hash the session
 */
async function readKept(hash: string): Promise<MlDebugEvent[]> {
    const events = await sessionStore!.read(hash);
    // A note's mask cannot wait where the events are sent (`forEventEgress`), so the registry's first read is waited for here.
    if (events.some((ev) => (ev as { kind: string }).kind === "agent-note")) await registryReady().catch(() => {});
    return Promise.all(events.map((ev) => keptEvent(ev)));
}

/**
 * Privacy mode's latch over every row that leaves (rows-latch.ts, PRIVACY_MODE.md "Session rows"): set from this worker's
 * start and at each change of the switch, open once the pass begun last has withheld every covered row.
 */
const rowsLatch = new RowsLatch();   // state: plumbing — this worker's start closes it; a pass it reads the switch for opens it
/** The rows privacy mode hides while the switch covers their page, as the pass begun last judged them (rows-latch.ts). */
const rowsMask = new RowsMask();
/** The pass withholding covered rows that is running now, if one is: a retry waits for it rather than starting another. */
let rowsPassInFlight: Promise<boolean> | null = null;   // state: plumbing — the pass running now
/** Whether this worker's start pass has ended (well or not): a retry before then would judge a half-restored index. */
let rowsStartEnded = false;   // state: plumbing — this worker's start, once

/**
 * A row as every page and sink is sent it: with no page while the mask holds it or the latch is closed (a retry of the
 * pass is started then, when none is running), and through the by-value scrub (SECRET_HANDLES.md, "A session row leaves
 * the worker scrubbed").
 * @param row the row as the index holds it
 * @returns the row to send
 */
function shownRow<T extends SessionSummary>(row: T): T {
    if (rowsLatch.closed()) void Promise.resolve().then(retryRowsPass);
    return forRow(rowsLatch.shown(rowsMask.shown(row)));
}

/** The index and its server, for this worker's life. */
export const sessionServer = new SessionServer(new SessionIndex({ runtime: localRuntimeId(), spawn, onPageTab: noteRowTab }), {
    runtime: localRuntime,
    command: runCommand,
    // Every row leaves through the latch and the by-value scrub.
    row: shownRow,
    // …and every event through a note's mask, whenever the note was written.
    event: forEventEgress,
    readback: () => readback.settling(),
    // A session's folder-on-disk mounts are held only while a page looks at it.
    unwatched: (hash) => { void panelMounts.release(hash); },
    ...(sessionStore ? {
        stored: readKept,
        // Only a kept session's events are stored, so only they have a position `session.backfill` can page from.
    } : {}),
});

bindTaskRows(sessionServer);
bindCrashRows(sessionServer);
bindTaskFeed(sessionServer, localRuntimeId, isLocalRuntime);
// A row withheld before the registry's first read, or sent before a value was registered, is sent again scrubbed.
onRegistryChanged(() => sessionServer.reshow());

// What a previous worker saved, so an evicted service worker comes back with its list rather than with nothing. The
// events stay on disk until something subscribes to that session.
// Retention runs BEFORE the list is restored, so a session past its time is forgotten rather than listed for a moment
// and then removed; which needs the setting first.
/** The worker's session settings, read once at startup whether or not there is a store: titling needs them too. */
const settingsRead = readSessionSettings();
// The folder's state rides the runtime's description, so every change to it is one to that.
onFolderChange(() => { sessionServer.runtimeChanged(); recomputeAttention(); });
// `pythonMissing` reads the measured bundle check below: false until measured, so an unmeasured build is not flagged.
let archiveKnown = false;
watchAttention({ archiveOn: () => (archiveKnown ? archiveOn : null), onChange: () => sessionServer.runtimeChanged(), pythonMissing: () => pythonMeasured && !pythonBundled,
    // "After the first run": a session exists. A fresh install with nothing done is not asked to set up programs.
    hostMissing: () => hostMissing() && sessionServer.index.list().length > 0,
    hostOutdated: hostIsOutdated, hostRecordNotKept });
sessionServer.watch({ index: (u) => { if (u.type !== "snapshot") recomputeAttention(); }, stream: () => undefined });
onShellStatus(recomputeAttention);
// A grant made while someone is looking at the question should answer it, without polling and without a reload.
try {
    chrome.permissions?.onAdded?.addListener(() => void refreshBlankStart());
    chrome.permissions?.onRemoved?.addListener(() => void refreshBlankStart());
    void refreshBlankStart();
} catch { /* no permissions API (a test harness) */ }
// Whether the archive is on is read at start like everything else; until it is, "archive-off" would be a guess.
void settingsRead.then(() => { archiveKnown = true; recomputeAttention(); });
// A lapsed grant shows only after a restart, which is also when this runs.
void settingsRead.then(() => { if (archiveOn) archiveToggled(); });
/**
 * Settles once this worker's start has loaded the session store and restored the session index from it: true when both
 * did, false when the load failed (the index then holds only what this worker sees from now on), and true with no store,
 * where there is nothing to load. A pass that must not read a half-loaded index as "not listed" waits for it.
 */
export let sessionsLoaded: Promise<boolean> = Promise.resolve(true);   // state: plumbing — this worker's start, once
if (sessionStore) {
    const store = sessionStore;
    sessionsLoaded = settingsRead
        .then(() => store.sweep())
        // A sweep that fails must not cost the list: the sessions it meant to drop are listed one more time instead.
        .catch(() => [])
        // The upgrade's pass, in the background: a row not yet moved is resumed from the row meanwhile.
        .then((r) => { void store.migrate().catch(() => 0); return r; })
        .then(() => store.open())
        .then(async (rows) => {
            const openTabs = await tabsOfThisBrowser().catch(() => undefined);
            // A row keeps a tab id only when this browser session gave that row that tab (row-tabs.ts), and that tab is open.
            const own = keepOwnTabs(rows, await rowTabsNow());
            const restored = sessionServer.index.restore(own.map((r) => ({ summary: r.summary, count: r.count })), openTabs);
            // A row naming a page privacy mode covers is hidden as it leaves (the mask), never rewritten: rows leave
            // closed until this pass has judged the switch over the restored rows. A pass that fails leaves them closed
            // for the next trigger; a switch that cannot be read reads as "all tabs", which hides every row's page.
            const pass = rowsLatch.begin();
            const covered = await privacyState().then((s) => coveredRowHashes(s)).catch(() => null);
            if (covered && pass === rowsLatch.epoch()) rowsMask.set(covered);
            const resend = covered != null && rowsLatch.complete(pass);
            sessionServer.restored(restored.map((r) => sessionServer.index.get(r.id.hash) ?? r));
            if (resend) sessionServer.reshow();
            // A page's own run (never saved, so no row lists it) live when the browser restarted: nobody can reach it, and its
            // snapshot holds page content, so it is deleted (TABLESS_RUN.md, "A run live when the browser restarted").
            void hydrationDone.then(() => { for (const [runId, held] of [...bgRuns]) if (held.restarted && !sessionServer.index.get(runId)?.saved) dropUnlistedRestart(runId); });
            // A dropped id is written back, or the next start in this browser restores it again, onto whatever tab holds it then.
            const stale = new Set(rows.filter((r) => r.summary.page?.tabId != null).map((r) => r.summary.id?.hash));
            for (const row of restored) if (stale.has(row.id.hash) && row.page?.tabId == null) store.putSummary(row);
            // A run held with no tab and no tasks has no table for that pass to find (sw-task-rows.ts): its row is set here.
            void syncTaskRows().catch(() => undefined).then(() => hydrationDone).then(() => Promise.all([...bgRuns.keys()].filter(runHasNoTab).map(refreshTaskRow))).catch(() => undefined);
            void recordStorageSnapshot().catch(() => { /* storage unavailable */ });
            // Whatever a previous worker saved and never compacted, sessions from before compaction existed included.
            imageCompaction?.kick();
            return true;
        })
        .catch(() => { sessionServer.index.savedUnread = true; return false; });   // no storage: the list is whatever this worker sees from now on
}
bindRunRows(sessionServer, sessionsLoaded);
/** This start's rows and runs, which a command or a subscription waits for (`runCommand`, the session server). */
const readback = createReadback(Promise.all([sessionsLoaded, hydrationDone]));

/**
 * The ids of every tab open now, for `SessionIndex.restore`; EMPTY in a new browser session (browser-session.ts, the answer
 * hydrate reads too), because tab ids start over then and an open tab may hold a closed one's id; a mark that cannot be
 * read counts as one. A worker that was only evicted checks the ids against the open tabs instead.
 */
async function tabsOfThisBrowser(): Promise<ReadonlySet<number>> {
    if ((await browserSession()).fresh) return new Set();
    return new Set((await chrome.tabs.query({})).flatMap((t) => (typeof t.id === "number" ? [t.id] : [])));
}

/**
 * Delete the snapshot of a run from before the browser restarted that no session row lists, with a housekeeping record.
 * @param runId the run
 */
function dropUnlistedRestart(runId: string): void {
    bgRuns.delete(runId);
    deleteRun(runId);
    recordHousekeeping({ subsystem: "run-state", kind: "drop", reason: "restarted", key: runId });
}

/** Read the session settings once (retention, budget, titles); never rejects, since a worker without storage keeps
 *  everything and titles nothing. */
async function readSessionSettings(): Promise<void> {
    try {
        const cfg = await chrome.storage.sync.get({ sessionRetentionDays: 0, sessionStoreBudgetMB: DEFAULT_CONFIG.sessionStoreBudgetMB, autoTitles: DEFAULT_CONFIG.autoTitles, utilityModel: "", sessionArchive: DEFAULT_CONFIG.sessionArchive }) as { sessionRetentionDays?: unknown; sessionStoreBudgetMB?: unknown; autoTitles?: unknown; utilityModel?: unknown; sessionArchive?: unknown };
        autoTitles = cfg?.autoTitles !== false;
        archiveOn = cfg?.sessionArchive === true;
        // Also read by the callback below; read here too, since titling waits on this read and not on that one.
        utilityModelSet = !!String(cfg?.utilityModel ?? "").trim();
        retentionDays = Math.max(0, Number(cfg?.sessionRetentionDays) || 0);
        budgetMB = parseBudget(cfg?.sessionStoreBudgetMB);
    } catch { /* keep everything */ }
}

/** A budget from storage: a non-negative number of MB, or the default when it is not one. */
function parseBudget(v: unknown): number {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CONFIG.sessionStoreBudgetMB;
}

// The bundle is looked at once; a client already connected hears the answer as a runtime update.
void pythonBundlePresent().then((ok) => {
    pythonMeasured = true;
    if (ok !== pythonBundled) { pythonBundled = ok; sessionServer.runtimeChanged(); }
    recomputeAttention();
});

// Kept current from storage: `side.call` needs a utility model, and the runtime's capabilities say whether it has one.
// After `sessionServer` exists, since a storage callback may run synchronously.
try {
    chrome.storage.sync.get({ utilityModel: "", agentStartPage: "", closedRunGraceMin: DEFAULT_CONFIG.closedRunGraceMin }, (cfg) => {
        releaseGraceMin = graceFrom(cfg?.closedRunGraceMin);
        utilityModelSet = !!String(cfg?.utilityModel ?? "").trim();
        agentStartPage = String(cfg?.agentStartPage ?? "").trim();
        sessionServer.runtimeChanged();
        void refreshBlankStart();
    });
    // Only when turned on: measuring starts the host process.
    void getConfig().then((cfg) => { if (cfg.shellEnabled === true) void refreshShell(); }, () => { /* no settings: off */ });
    onShellStatus(() => sessionServer.runtimeChanged());
    chrome.storage.onChanged?.addListener((changes, area) => {
        if (area !== "sync") return;
        // A new start page is a new ORIGIN, so the old answer about it does not carry over.
        if (changes.agentStartPage) { agentStartPage = String(changes.agentStartPage.newValue ?? "").trim(); void refreshBlankStart(); }
        if (changes.closedRunGraceMin) { releaseGraceMin = graceFrom(changes.closedRunGraceMin.newValue); sessionServer.runtimeChanged(); }
        if (changes.autoTitles) autoTitles = changes.autoTitles.newValue !== false;
        // The shell's settings are its session: a change reconnects and reconfigures, and the capabilities follow.
        if (SHELL_KEYS.some((k) => changes[k])) void refreshShell();
        if (changes.sessionArchive) { archiveOn = changes.sessionArchive.newValue === true; archiveToggled(); }
        // A shorter retention applies now, not on the next write: someone who just lowered it expects the list to
        // shrink while they watch.
        if (changes.sessionRetentionDays || changes.sessionStoreBudgetMB) {
            if (changes.sessionRetentionDays) retentionDays = Math.max(0, Number(changes.sessionRetentionDays.newValue) || 0);
            if (changes.sessionStoreBudgetMB) budgetMB = parseBudget(changes.sessionStoreBudgetMB.newValue);
            void sessionStore?.sweep().catch(() => { /* storage unavailable */ });
        }
        if (!changes.utilityModel) return;
        utilityModelSet = !!String(changes.utilityModel.newValue ?? "").trim();
        sessionServer.runtimeChanged();
    });
} catch { /* no storage (a test harness) */ }

/**
 * FILES_COMMITTED: a commit through Python's channel changed a session's `/files/`, so every page and hub watching it
 * hears `files-changed`. Only the offscreen document's word, and only for a session the index holds.
 * @param message `{ session }`, the channel's session hash
 * @param sender the message's sender
 */
export function filesCommitted(message: { session?: unknown }, sender: chrome.runtime.MessageSender): void {
    if (!isOffscreenSender(sender) || typeof message.session !== "string") return;
    sessionServer.filesChanged(message.session);
}

/** Sessions asked for before the index had heard of them. A run mints its hash just BEFORE its first event, so a
 *  request to keep it can arrive first; a hash is held here until an event for it turns up. Bounded, because the
 *  request reaches the worker from a page and a page can name a hash that never arrives. */
const pendingKeep = new Set<string>();
const MAX_PENDING_KEEP = 32;

/**
 * Keep this session past the worker's life: what `ephemeral` absent means on `chat.start` and `agent.start`, and
 * what `config.persistUiRuns` means for a run the HUD started.
 *
 * Whatever the session has already emitted is written too, because a session cannot be marked until its hash
 * exists and by then its first events may have been ingested. And a hash the index has never seen is REMEMBERED
 * rather than dropped: the hash is minted a moment before the first event, so arriving early is the common case,
 * not the exception.
 */
export function keepSession(hash: string): void {
    const summary = sessionServer.index.get(hash);
    if (!summary) {
        if (pendingKeep.size >= MAX_PENDING_KEEP) pendingKeep.delete(pendingKeep.values().next().value as string);
        pendingKeep.add(hash);
        return;
    }
    pendingKeep.delete(hash);
    const already = sessionServer.markSaved(hash);
    if (!sessionStore) return;
    for (const event of already) sessionStore.put({ ...summary, saved: true }, event);
}

const HISTORY_KEY = "ml_storage_history";
const SNAPSHOT_ALARM = "ml-storage-snapshot";
/** A snapshot a day; the alarm checks more often, so a browser closed at the usual time still records one. */
const SNAPSHOT_EVERY_MS = 20 * 60 * 60 * 1000;
const SNAPSHOT_CHECK_MIN = 6 * 60;

/** The recorded history, oldest first. Empty when nothing was recorded or storage is unavailable. */
async function storageHistory(): Promise<StorageSnapshot[]> {
    try {
        const got = await chrome.storage.local.get(HISTORY_KEY) as Record<string, unknown>;
        return Array.isArray(got[HISTORY_KEY]) ? got[HISTORY_KEY] as StorageSnapshot[] : [];
    } catch { return []; }
}

/**
 * Record today's snapshot when the last one is a day old. Sums the rows' running breakdowns, so it costs nothing like
 * a read of the store; it is what lets the Storage page show what grew, over months of real use, which no single
 * measurement can.
 */
export async function recordStorageSnapshot(): Promise<void> {
    if (!sessionStore) return;
    const next = appendSnapshot(await storageHistory(), await sessionStore.snapshot(), SNAPSHOT_EVERY_MS);
    if (next) await chrome.storage.local.set({ [HISTORY_KEY]: next });
}

/** How long the report waits for the archive's `stats` before leaving that part out: the offscreen document or its SQLite worker may be down, and a message to either is never answered. */
const ARCHIVE_STATS_MS = 5_000;
/** How long the report waits for the store's rows (an IndexedDB that is blocked or very slow) before it fails with a reason. */
const STORE_READ_MS = 20_000;

/**
 * `storage.stats`, and the DevTools Storage section: the history, today's picture, and the largest sessions. The
 * archive's part is left out (unknown, never zero) when it does not answer in time; a store that does not answer fails
 * the report with a message, so a page is never left waiting.
 */
export async function storageReport(): Promise<StorageReport> {
    const store = sessionStore!;
    const [history, now, largest] = await withinMs(Promise.all([storageHistory(), store.snapshot(), store.largest()]), STORE_READ_MS, "the session store");
    // Only when it is on: asking would start SQLite for a page that has never used the archive.
    const archive = archiveOn
        ? await withinMs(archiveCall<NonNullable<StorageReport["archive"]>>("stats"), ARCHIVE_STATS_MS, "the archive").catch((e) => {
            // A call that never answered may have left the offscreen document's creation stuck: ask for a fresh one next time.
            if (/did not answer/.test(String(e?.message))) forgetOffscreen();
            return undefined;
        })
        : undefined;
    // A largest session's title leaves as a row's title does (a hub's `storage.stats` asks for this report too).
    const shown = largest.map(({ title, ...r }) => { const t = title ? forRowText(title) : undefined; return { ...r, ...(t ? { title: t } : {}) }; });
    return { history, now, largest: shown, ...(archive ? { archive } : {}) };
}

/**
 * Where the saved-session store's bytes go (session-storage-stats.ts). Reads every session from disk one at a time,
 * so it is for a person asking, never for anything on a timer. Null when this worker has no store.
 */
export async function sessionStorageStats(): Promise<StoreBytes | null> {
    if (!sessionStore) return null;
    const seen = new Map<string, number>();
    const rows = [];
    for (const row of await sessionStore.open()) {
        const events = await sessionStore.read(row.hash);
        const title = row.summary.title ? forRowText(row.summary.title) : undefined;
        rows.push({ hash: row.hash, ...(title ? { title } : {}), events: events.length, ...measureEvents(events, seen) });
    }
    return summarizeStore(rows, seen);
}

/** A small model call on the utility profile: `side.call`, and the runtime's own titles. The messages cross the by-value
 *  scrub first (a task can hold a registered secret); a failed scrub rejects, so nothing raw is sent. */
async function utilityCall({ messages, schema, maxTokens, session }: { messages: NeutralMessage[]; schema?: object; maxTokens: number; session?: string }): Promise<{ content: string; usage?: unknown }> {
    const r = await fetchLLM({
        messages: await forModelMessages(await cutsHeld(messages)), extend: "utility", maxTokens, think: false,
        ...(schema ? { schema: schema as never } : {}),
        hint: { use: "utility", ...(session ? { session: hintSession(session) } : {}) },
    }) as { content: string | null; usage?: unknown };
    return { content: r.content ?? "", usage: r.usage };
}

/** `autoTitles`, as the worker reads it: the same switch that lets the sidebar title sessions. */
let autoTitles = DEFAULT_CONFIG.autoTitles;
/** Sessions a title was asked for in this worker's life, so a failure is not retried on every event. Bounded. */
const titleAsked = new Set<string>();
const MAX_TITLE_ASKED = 1000;

/**
 * Title a session this runtime keeps, once: so every device shows one name rather than each generating its own.
 * Only a SAVED session (an ephemeral one is gone before the name matters), one with something to summarise, not
 * already titled or named by a person, and only with a utility model set and auto-titles on — without a utility
 * model the call would fall to the main model, which nobody asked to spend on this.
 */
export function maybeTitle(hash: string): void {
    const row = sessionServer.index.get(hash);
    if (!row?.saved || row.title || row.renamed || row.kind === "embed" || !row.task?.trim()) return;
    if (!utilityModelSet || !autoTitles || titleAsked.has(hash)) return;
    if (titleAsked.size >= MAX_TITLE_ASKED) titleAsked.delete(titleAsked.values().next().value as string);
    titleAsked.add(hash);
    void titleSession(hash, titleMessages(row.task)).catch(() => { /* no title: the list shows the task */ });
}

/** Titles being asked for right now, so a second asker waits for the same answer instead of asking again. */
const titling = new Map<string, Promise<string | null>>(); // state: plumbing
defineState({
    id: "session.title", scope: "session", realm: "worker", audience: "model", lostOn: ["worker-eviction"],
    describe: "The session's one name, which every surface shows: set by a person, or asked of the utility model once. A saved session keeps it across restarts.",
    read: ({ runId }) => {
        const row = runId ? sessionServer.index.get(runId) : undefined;
        return row && { title: row.title ?? null, renamed: !!row.renamed, asking: titling.has(runId!) };
    },
});

/**
 * THE session's title, which this worker owns: the one it already has, or one asked of the utility model ONCE and
 * kept in the index (so the chat page, the sidebar, the corner card and a phone all show the same name). Every
 * surface that wants a title asks here (`SESSION_TITLE`, and `side.call` with purpose `title`) rather than calling
 * the model itself, which is how three surfaces came to show three titles for one run.
 * @param hash the session
 * @param messages the asker's title prompt (titleMessages over the task or the first chat turn)
 * @returns the title, or null when the model gave none
 */
export function titleSession(hash: string, messages: NeutralMessage[]): Promise<string | null> {
    const row = sessionServer.index.get(hash);
    if (row?.title) return Promise.resolve(row.title);
    const asked = titling.get(hash);
    if (asked) return asked;
    const p = utilityCall({ messages, maxTokens: 32, session: hash }).then((r) => {
        const now = sessionServer.index.get(hash);
        // Renamed or titled while the model was asked: that answer wins.
        if (now?.title) return now.title;
        const title = cleanTitle(r.content);
        if (!title) return null;
        if (now?.renamed) return null;   // a person cleared the name on purpose
        const changed = sessionServer.retitle(hash, title);
        if (changed?.saved) sessionStore?.putSummary(changed);
        return title;
    }).finally(() => { titling.delete(hash); });
    titling.set(hash, p);
    return p;
}

/** SESSION_TITLE: the session's one title (see {@link titleSession}). Extension pages only: a page could otherwise
 *  spend utility calls and name sessions it does not own. */
export async function handleSessionTitle(payload: unknown, sender: chrome.runtime.MessageSender): Promise<{ data?: string | null; error?: string }> {
    if (senderOrigin(sender) === "page") return { error: "Refused: titles are asked for by extension pages." };
    const p = (payload || {}) as { hash?: unknown; messages?: unknown };
    if (typeof p.hash !== "string" || !p.hash || !Array.isArray(p.messages) || !p.messages.length) return { error: "SESSION_TITLE needs a hash and messages" };
    if (!utilityModelSet) return { error: "no utility model is set" };
    return { data: await shownTitle(p.hash, p.messages as NeutralMessage[]) };
}

/**
 * {@link titleSession} as it leaves the worker (`side.call` purpose title, `SESSION_TITLE`): scrubbed as a row's title
 * is, and null while the registry is unread.
 * @param hash the session
 * @param messages the asker's title prompt
 * @returns the title as shown, or null
 */
async function shownTitle(hash: string, messages: NeutralMessage[]): Promise<string | null> {
    const t = await titleSession(hash, messages);
    return t == null ? t : forRowText(t) ?? null;
}

/**
 * What can still end a held value-store row's session, for the value sweep's first pass (`releaseOrphanedHeld`): a chat
 * this worker hosts, a session the store saved, a run the worker holds or restored from storage, and an open tab's page.
 * Asked after the store and the runs are loaded, so a restart does not read an empty map as every session ended.
 * @throws when this worker has no session store, since a saved session cannot then be told from an ended one
 */
export async function liveHeldSessions(): Promise<(session: string) => boolean> {
    const store = sessionStore;
    if (!store) throw new Error("no session store: a saved session cannot be told from an ended one");
    await hydrationDone;
    await store.open();
    const tabs = new Set((await chrome.tabs.query({})).flatMap((t) => (typeof t.id === "number" ? [pageValueSession(t.id)] : [])));
    return (s) => isBackgroundChat(s) || store.has(s) || bgRuns.has(s) || runControllers.has(s) || runRebuilds.has(s)
        || startingControllers.has(s) || workerRunsStarting.has(s) || tabs.has(s);
}

/**
 * `session.unarchive`: bring a session back from the archive into the live store, so it can be opened and resumed
 * like any other. Written to the store FIRST and removed from the archive after, so a failure between the two leaves it
 * in both rather than in neither. Its month's folder file is then rewritten without it, until it is archived again.
 *
 * A live session under the same id (in the index or the store: a page's run started under an archived session's id
 * while the archive was off, docs/dev/state.md) is never merged with, overwritten or overwrites the archived one:
 * nothing is moved, the archived record stays whole where it is, and the answer is "live" so the person is told.
 * @returns true when it was brought back, "live" when a live session holds the id, false when the archive has none
 */
export async function unarchiveSession(hash: string): Promise<boolean | "live"> {
    if (!sessionStore) return false;
    const got = await archiveCall<{ summary: SessionSummary; events: MlDebugEvent[]; history: SessionHistory | null; folder?: SessionFolder | null } | null>("read", { hash }).catch(() => null);
    if (!got) return false;
    await sessionStore.open();
    if (sessionServer.index.get(hash) || sessionServer.index.get(got.summary.id.hash) || sessionStore.has(hash) || sessionStore.has(got.summary.id.hash)) return "live";
    // Its own folder comes back with it, so its next mount finds that folder again. Checked against the id the row is
    // kept under, which is the summary's and not the archive's key: a file could carry two different ones.
    const folder = folderRecordFits(got.summary.id.hash, got.folder) ? got.folder : null;
    await sessionStore.restoreSession(got.summary, got.events, got.history, Date.now(), folder);
    await markVarsRestored(got.summary.id.hash);   // the archive does not hold what its code set with `ml.vars`
    // A chat resumes from its `ml_session_` record, which the archive does not hold as such: put it back, never over a live one.
    await restoreChatRecord(hash, got.history, {
        get: async (k) => (await chrome.storage.local.get(k))[k],
        set: (k, v) => chrome.storage.local.set({ [k]: v }),
    }).catch(() => { /* storage unavailable: the chat reads, it just does not resume */ });
    // An archived session has no live tab behind it: whatever id its row kept names another tab now, or none. Its row on
    // disk still names it, so this browser session's record for it goes too: a later restore voids that id.
    noteRowTab(got.summary.id.hash, undefined);
    const back = sessionServer.index.restore([{ summary: got.summary, count: got.events.length }], new Set());
    // Privacy mode: a pass judges the row brought back before anything sends it. The latch closes here, in this tick, so
    // the row leaves with no page until the pass has withheld a covered one (rows-latch.ts).
    void rowsPass();
    sessionServer.restored(back);
    await archiveCall("remove", { hash }).catch(() => { /* in both until the next archive: harmless */ });
    scheduleFolderSync();
    return true;
}

/** `session.rename`: a person's title, which the runtime never replaces; or null, back to a generated one. */
export function renameSession(hash: string, title: string | null): void {
    const row = sessionServer.retitle(hash, title, !!title);
    if (row) sessionStore?.putSummary(row);
    if (!title) { titleAsked.delete(hash); maybeTitle(hash); }
}

/**
 * Pin a session, or unpin it. Pinning keeps it first, through `keepSession`, so the events it has already emitted
 * reach the store with it; the row then carries `pinned`, which is what the store's eviction reads and what a
 * restarted worker restores. Unpinning leaves the session saved.
 */
export function pinSession(hash: string, pinned: boolean): void {
    if (pinned) keepSession(hash);
    const row = sessionServer.pin(hash, pinned);
    if (row) sessionStore?.putSummary(row);
    // A finished session emits nothing more, so being kept is the last chance to title it.
    if (pinned) maybeTitle(hash);
}

/**
 * Write a chat where BOTH readers look: the `ml_session_<hash>` record `ml.resumeChat` rehydrates from, and the saved
 * session's own history, which is what `session.resume` continues from.
 *
 * One function because it is one fact. A page's `{ save: true }` chat, a chat this worker hosts itself and a resumed
 * chat all have to agree about what that chat's latest state is, and three writers agreeing is something that holds
 * right up until a fourth is added.
 *
 * A chat that persists itself is also a session to KEEP — the two spellings of saved were separate before, so a
 * `{ save: true }` chat had its record on disk and no row to hang a history on, and resuming it would have found
 * nothing.
 */
export async function saveChatSession(hash: string, session: StoredSession): Promise<void> {
    keepSession(hash);
    await chrome.storage.local.set({ [`ml_session_${hash}`]: session });
    sessionStore?.putHistory(hash, { kind: "chat", session });
}

/**
 * What a run would be continued from. A run has no `ml_session_` record — that key is a chat's, and `resumeChat`
 * reads it — so this writes the one half a run has.
 *
 * Unlike a chat's, this does NOT decide that the session is kept: `{ save: true }` is a page ASKING for a chat to
 * persist, while whether a run is kept was already answered by `ephemeral` or by `persistUiRuns`. A history for a
 * session the store does not hold is dropped, which is what keeps a one-off run one-off.
 */
export function saveRunHistory(hash: string, history: Omit<Extract<SessionHistory, { kind: "agent" }>, "kind">): void {
    sessionStore?.putHistory(hash, { kind: "agent", ...history });
}

/** Add a spend to the sub-call total a saved run would be continued from; nothing for a run the store does not hold. */
export async function addSavedSpend(hash: string, spent: import("../contract").SubcallUsage): Promise<void> {
    await sessionStore?.rewriteSpend(hash, (sub) => sumSpent(sub, spent));
}

/** Every history and event the session store holds, written to storage: what must wait until a saved history is stored. */
export function historiesWritten(): Promise<void> | undefined {
    return sessionStore?.flush();
}

// state: plumbing — each tab's navigation reports still waiting on the privacy switch, so they land in the order they came.
const movesInFlight = new Map<number, Promise<void>>();

/**
 * A tab's top frame moved (`webNavigation`, the browser's report): the worker-hosted sessions on it are on that page
 * now (`SessionSummary.currentPage`). A saved one's row is written, so a restarted worker lists it there too. A tab
 * privacy mode covers at that moment, by the worker's own switch, is reported with no address (PRIVACY_MODE.md,
 * "Session rows"): the row reads "address not known" and the covered URL is never stored or sent. A switch that cannot
 * be read counts as covered.
 * @param tabId the tab
 * @param url the page it is on now
 */
export function sessionPageMoved(tabId: number, url: string): void {
    const next = (movesInFlight.get(tabId) ?? Promise.resolve())
        .then(() => tabCovered(tabId)).catch(() => true)
        .then((covered) => afterTabEvents(tabId, () => { for (const row of sessionServer.pageMoved(tabId, covered ? "" : url)) if (row.saved) sessionStore?.putSummary(row); }));
    movesInFlight.set(tabId, next);
    void next.finally(() => { if (movesInFlight.get(tabId) === next) movesInFlight.delete(tabId); });
}

/**
 * The sessions whose rows name a page privacy mode covers under `s` (PRIVACY_MODE.md, "Session rows"): a session on a
 * covered tab (its row's `page.tabId`, or the tab the index binds it to), and a row covered by its URL alone
 * ({@link noTabRowCovered}): with "this tab" a URL the switch holds, with "all tabs" any page it names.
 * @param s the switch
 * @returns the session hashes
 */
async function coveredRowHashes(s: PrivacyState): Promise<string[]> {
    const out: string[] = [];
    for (const row of sessionServer.index.list()) {
        const tabs = [row.page?.tabId, sessionServer.index.binding(row.id.hash)?.tabId].filter((t): t is number => t != null);
        if (tabs.some((t) => coveredBy(s, t)) || await noTabRowCovered(row, s)) out.push(row.id.hash);
    }
    return out;
}

/**
 * Whether a row names a page the switch `s` covers by its URL alone, as a row with no live tab is judged (an archived
 * one included): with "all tabs", any page or current page it names; with "this tab", a page or current page that is a
 * URL the switch holds (`urlCovered`, by hash, bound or pending).
 * @param row the row
 * @param s the switch
 * @returns whether to withhold its page
 */
async function noTabRowCovered(row: SessionSummary, s: PrivacyState): Promise<boolean> {
    if (s.all) return !!(row.page?.url || row.currentPage?.url);
    if (Object.keys(s.urls).length === 0 && s.pending.length === 0) return false;
    for (const url of [row.page?.url, row.currentPage?.url]) if (url && await urlCovered(url)) return true;
    return false;
}

/** How long an archive move waits for the pass in flight before it stores the row closed. */
const ARCHIVE_PASS_WAIT_MS = 5_000;

/**
 * Run a pass over every row for the switch `s` (read afresh when absent): the latch closes at once, synchronously, and
 * when it was open every row is sent again closed, so no copy a page or a hub's publisher holds names a page the pass
 * has yet to judge. Ending well as the pass begun last, it installs the rows it judged covered as the mask, the latch
 * opens, and every row is sent again as it may now be: a row whose cover ended names its page. Nothing stored changes.
 * A pass that fails leaves the latch closed; the next trigger tries again.
 * @param s the switch, as a change reported it
 * @returns whether the rows are open after it
 */
function rowsPass(s?: PrivacyState): Promise<boolean> {
    const wasOpen = !rowsLatch.closed();
    const pass = rowsLatch.begin();
    if (wasOpen) sessionServer.reshow();
    const run = (async () => coveredRowHashes(s ?? await privacyState()))()
        .then((covered) => {
            // Installed, completed and sent in one step: a pass that is not the one begun last installs nothing.
            const changed = pass === rowsLatch.epoch() && rowsMask.set(covered);
            if (rowsLatch.complete(pass) || (changed && !rowsLatch.closed())) sessionServer.reshow();
            return !rowsLatch.closed();
        }, () => !rowsLatch.closed());
    rowsPassInFlight = run;
    void run.finally(() => { if (rowsPassInFlight === run) rowsPassInFlight = null; });
    return run;
}

/** A retry of the pass, when rows are closed after the start with none running: the pass, or null when none starts. */
function startRowsPass(): Promise<boolean> | null {
    if (!rowsStartEnded || !rowsLatch.closed() || rowsPassInFlight) return null;
    return rowsPass();
}

/** {@link startRowsPass}, as a trigger calls it (a row sent closed, the registry read). */
function retryRowsPass(): void {
    void startRowsPass();
}

onPrivacyChange((s) => { void rowsPass(s); });
// The start's pass, or none when there is no store: either way, a retry is allowed from here on.
void sessionsLoaded.finally(() => {
    rowsStartEnded = true;
    if (!sessionStore) void rowsPass(); else retryRowsPass();
});

/**
 * A tab's document went away (`tabs.onRemoved`, `onReplaced`, a navigation that ends a page's run): the rows it changed
 * are sent, and a saved one is written, so the next worker does not restore a `page.tabId` the browser may hand to
 * another tab.
 * @param tabId the tab
 * @param opts whether the tab closed, or only its document went
 */
export function sessionPageGone(tabId: number, opts: { closed: boolean; noTab?: readonly string[] }): void {
    afterTabEvents(tabId, () => { for (const row of sessionServer.pageGone(tabId, opts)) if (row.saved) sessionStore?.putSummary(row); });
}
// The end of an `ml.sh` call reaches a files panel that lists a folder on disk (FILE_ATTACHMENTS.md, "The change hint").
setOnCallEnd((hash, end) => hintMountsTouched(hash, end, (h) => sessionServer.filesChanged(h)));
// A run detached from its tab (move-run.ts `detachRun`): its row stops naming the tab, saved as a closed tab's is.
setOnDetached((hash) => { const row = sessionServer.leftTab(hash); if (row?.saved) sessionStore?.putSummary(row); });
setOnPlaced((hash, tabId, page) => { const row = sessionServer.onTab(hash, tabId, page); if (row?.saved) sessionStore?.putSummary(row); });

/** Fold one debug event into the index, and save it when the session is one we keep. Never throws: a malformed event
 *  must not break the relay it rides beside, and a full disk must not stop a run.
 *  @returns the session's hash when the index took the event, else undefined */
export function ingestSessionEvent(event: unknown, source: IngestSource): string | undefined {
    // A run with no tab is filed under the sentinel (no-tab.ts), which is no tab of the browser's: the index is told none,
    // so no row ever names it as the session's tab.
    if (isNoTab(source.tabId)) source = { ...source, tabId: undefined };
    try {
        const out = sessionServer.ingest(event as MlDebugEvent, source);
        if (!out.accepted) return undefined;
        // `out.summary` is the row only when it CHANGED, which most events do not: keying the write on it stored a
        // saved run's start and end and dropped the steps between, so a restarted worker served a transcript with
        // holes. Whether to write is whether the session is saved, read from the index every time — and read BEFORE
        // a pending keep runs, since that writes the ring, this event included.
        const wasSaved = !!(out.summary ?? sessionServer.index.get(out.session.hash))?.saved;
        // A request to keep this session that arrived before the session did.
        if (pendingKeep.has(out.session.hash)) keepSession(out.session.hash);
        const row = sessionServer.index.get(out.session.hash);
        if (wasSaved && row && sessionStore) sessionStore.put(row, out.event);
        if (row?.saved) maybeTitle(out.session.hash);
        return out.session.hash;
    } catch { return undefined; /* refused */ }
}


/**
 * Whether a page on `origin` may start or continue a run under `hash` (a page's START_RUN or RESUME_RUN), asked before the
 * run host writes anything for it. A run id is the page's to name only while no other origin's session, and no session
 * of the person's, holds it: otherwise the page's run would be filed into that session's row, store and history. One
 * answer for every refusal (the caller's `WORKER_RUN_REFUSED`), so a page learns nothing about which session holds it.
 *  - a `pg_` key is a page session's storage key, never a run id a page names;
 *  - a row in the index is the page's only when it was made on this origin (`SessionSummary.origin`; a row with none
 *    is the person's, or older than the field, and is never a page's);
 *  - a hash the store keeps with no row in the index, or the archive holds, belongs to a session the index has not
 *    loaded, and is refused. The archive is asked only while it is on: a page's start never opens it (the stated limit,
 *    docs/dev/state.md: a page that knows an archived session's 32-hex id can start a run under it while the archive
 *    is off).
 * @param hash the run id the page sent
 * @param origin the sender's origin, from the origin gate
 * @returns true when the page may use the id
 */
export async function pageMayClaim(hash: string, origin: string): Promise<boolean> {
    if (typeof hash !== "string" || hash.startsWith(PAGE_KEY_PREFIX) || isWorkerRun(hash)) return false;
    const row = sessionServer.index.get(hash);
    if (row) return row.origin === origin;
    if (sessionStore?.has(hash)) return false;
    if (!archiveOn) return true;
    try { return (await archiveCall<unknown>("read", { hash })) == null; } catch { return false; }
}

/**
 * The refusal of a page's START_RUN that would create a run under an id `shortHash` could not have made, or null. An id
 * nobody can guess cannot be taken first by another site. A START_RUN on a row this origin already has is not asked, so a
 * run stored under another shape goes on. The answer depends on the text sent and on the asking origin's own row, never
 * on whether somebody else holds the id: every refusal that could tell that is given after this one. Reads the index
 * only, which must be loaded (`sessionsLoaded`).
 * @param type the page's message type
 * @param runId the id it sent
 * @param sender the browser's facts about who sent it; an extension page is not asked
 * @returns the refusal, or null
 */
export function newRunIdRefusal(type: unknown, runId: unknown, sender: chrome.runtime.MessageSender): string | null {
    if (type !== "START_RUN" || isExtensionSender(sender)) return null;
    if (typeof runId === "string" && MINTED_HASH_RE.test(runId)) return null;
    const g = grantableOrigin({ origin: sender.origin, url: sender.url ?? sender.tab?.url, frameId: sender.frameId });
    const own = typeof runId === "string" && !("refused" in g) && sessionServer.index.get(runId)?.origin === g.origin;
    return own ? null : RUN_ID_SHAPE_REFUSED;
}

/**
 * The site a run the worker holds was started for: its start approval's origin, else its index row's. Undefined for a
 * run no site started (the person's, or a worker-built one). The one reading of "whose run is this" for a page's event
 * and for the other-tab refusal (sw-run-host.ts).
 * @param hash the run id
 * @returns the origin, or undefined
 */
export function runOriginOf(hash: string): string | undefined {
    return approvalFor(hash)?.origin ?? sessionServer.index.get(hash)?.origin;
}

/**
 * File a page's own early events for a run it is starting under the run's id. The page announces its run (`agent`,
 * ml-agent-run.ts) before its START_RUN reaches the worker, so that event is indexed while the worker has no claim on the
 * hash, under the page origin's key (`pageSessionKey`), where it would stand as a second row for the run, stuck in flight
 * (docs/dev/state.md, "A page's sessions: its origin's namespace"). Nothing is dropped: each event the key's row holds is
 * ingested again under the run id, as the page's (untrusted, from its tab, on its origin), in the order the row held
 * them, admitted by `pageMayWrite` against the worker's claim now, and only then does the key's row go. The index keeps
 * one start per session, so the run's row shows the start once.
 * Only the START_RUN sender's OWN key is read: another origin's session under the same raw hash is never touched. A row
 * the page saved is left as it is (its events are on disk under the key). Run in the tab's event order (`inTabOrder`), so
 * the events the tab sent before are mapped first.
 * @param origin the START_RUN sender's origin, from `sender`
 * @param runId the run id the page named
 * @param tabId the sender's tab
 * @param page the sender's page, for a row this creates
 */
export async function refilePageStart(origin: string, runId: string, tabId: number, page?: IngestSource["page"]): Promise<void> {
    if (!HASH_RE.test(runId) || runId.startsWith(PAGE_KEY_PREFIX)) return;
    const key = await pageSessionKeyCached(origin, runId);
    const row = sessionServer.index.get(key);
    if (coveredNow(tabId)) return;   // the row stays where it is, with no page shown
    if (!row || row.origin !== origin || row.saved) return;
    const held = sessionServer.index.heldEvents(key)?.events ?? [];
    sessionServer.remove(row.id);
    for (const ev of held) {
        const back = underRunId(ev, key, runId);
        if (pageMayAdd(back)) ingestSessionEvent(back, { tabId, trusted: false, page, origin });
    }
}

/** A page's event as it was filed under its key `key`, named by the run id again: the inverse of `mapPageEvent` for the
 *  session's own name (a fork's parent keeps the key it was mapped to, as the run's own start maps it). A copy. */
function underRunId(ev: MlDebugEvent, key: string, runId: string): MlDebugEvent {
    const out = { ...ev } as MlDebugEvent & { id?: unknown; session?: { hash?: unknown } };
    if (out.id === key) out.id = runId;
    if (out.session && typeof out.session === "object" && out.session.hash === key) out.session = { ...out.session, hash: runId };
    return out;
}

/** The sender tab's URL and title, as the browser reports them. */
export function senderPage(tab: chrome.tabs.Tab | undefined): IngestSource["page"] {
    return tab?.url ? { url: tab.url, ...(tab.title ? { title: tab.title } : {}) } : undefined;
}

/** The reasons a `PY_NS_DROPPED` record may carry: the offscreen document's kill and reap reasons, then the release's. */
export const NS_DROP_REASONS: ReadonlySet<string> = new Set([
    "timeout", "start-timeout", "stopped", "library-removed", "install-deadline", "kernel-death", "crashed", "idle", "idle-between-turns", "tab-closed", "person",
]);

/**
 * PY_NS_DROPPED: the offscreen document dropped a run's Python namespace (`dropNamespace`, offscreen.ts). Written to the
 * session's record only for the offscreen document itself (no tab, this extension's page), and only for a well-formed
 * one: a run id string, a finite `at`, a known `reason`, `names` strings (at most 50) and a non-negative integer `total`.
 * The run id is the session hash. Names only, never values, and through the scrub (`forStored`) (docs/spec/ASYNC_CALLS.md,
 * "A run whose tab closed", point 6).
 * @param message the message
 * @param sender who sent it
 * @returns true when a record was handed to the store
 */
export function pythonNamespaceDropped(message: any, sender: chrome.runtime.MessageSender | undefined): boolean {
    if (!sender || sender.id !== chrome.runtime.id || sender.tab || !isOffscreenSender(sender)) return false;
    const { run, at, reason, names, total } = message ?? {};
    if (typeof run !== "string" || !run || typeof at !== "number" || !Number.isFinite(at) || typeof reason !== "string" || !NS_DROP_REASONS.has(reason)) return false;
    if (names !== undefined && (!Array.isArray(names) || names.length > NS_DROPPED_NAMES_MAX || names.some((n) => typeof n !== "string"))) return false;
    if (total !== undefined && (typeof total !== "number" || !Number.isInteger(total) || total < 0)) return false;
    if (!sessionStore) return false;
    const store = sessionStore;
    // A name is the cell's own text, which can carry anything the cell was given: stored through the scrub, as every stored value is.
    void (async () => {
        const clean = names ? await forStored(names as string[]) : undefined;
        await store.noteNsDropped(run, { at, reason, ...(clean ? { names: clean } : {}), ...(total !== undefined ? { total } : {}) });
    })().catch(() => { /* a store that is gone: the note lives on in the run's next cell */ });
    return true;
}

/** Serve an `ml-sessions` port, if an extension page opened it. A content script's sender URL is its page's, so this
 *  refuses every page: the index spans every tab, and a page's main world is hostile. */
export function serveSessionsPort(port: chrome.runtime.Port): void {
    if (port.name !== SESSIONS_PORT) return;
    if (!isExtensionSender(port.sender)) {
        try { port.disconnect(); } catch { /* already gone */ }
        return;
    }
    holdSessionsPort(port);
    sessionServer.attach({
        postMessage: (m) => port.postMessage(m), disconnect: () => port.disconnect(), onDisconnect: port.onDisconnect,
        // A mark coming back, and a command our own UI in a tab sent by the input the worker is sending there, end here.
        onMessage: { addListener: (fn) => port.onMessage.addListener((m: { type?: unknown; id?: unknown; command?: { type?: unknown }; made?: unknown }) => {
            if (m?.type === "mark") { inputMarkBackOn(port, m.id); return; }
            const notTheirs = m?.type === "cmd" ? inputMadeCommand({ cmd: m.command?.type, made: m.made }, port.sender) : undefined;
            if (notTheirs) {
                port.postMessage({ type: "result", id: m.id, result: { ok: false, error: { code: "conflict", message: notTheirs } } });
                return;
            }
            fn(m);
        }) },
    });
    attachChatPort(port);   // the file a chat page was opened at, if one is held for its tab
    refreshBackendAttention();
}

// The storage history's clock. An alarm, not a timer: a timer is what would keep the worker alive to wait for it.
try {
    chrome.alarms?.onAlarm.addListener((a) => {
        if (a.name !== SNAPSHOT_ALARM) return;
        void recordStorageSnapshot().catch(() => {});
        // A pass a stopped worker never finished, or one that failed, is tried again on the same clock.
        imageCompaction?.kick();
        // The same clock catches a folder whose grant came back (re-granted from a page since the last write).
        if (archiveOn) void syncFolder("sync", "alarm").catch(() => {});
        if (archiveOn) archiveCompaction.kick();
    });
    void chrome.alarms?.get(SNAPSHOT_ALARM).then((a) => { if (!a) void chrome.alarms.create(SNAPSHOT_ALARM, { periodInMinutes: SNAPSHOT_CHECK_MIN }); }).catch(() => {});
} catch { /* no alarms (a test harness) */ }

/**
 * What the worker knows about its part in a page-sent event's session, for `pageMayWrite` (event-admission.ts). A run
 * the worker built is its alone; a run it hosts for a page that built it takes the page's lifecycle events and nothing
 * else; a background session the worker no longer holds the run of (it ended, or the worker restarted) is treated as
 * its alone, since the page that built it, if one did, has nothing left to report.
 * @param ev the event a page sent
 * @returns the worker's claim on its session
 */
export function workerClaimOf(ev: unknown): WorkerClaim {
    const h = eventSession(ev);
    if (!h) return "none";
    if (isWorkerRun(h)) return "owns";
    if (bgRuns.has(h) || runControllers.has(h)) return "hosts";
    return sessionServer.index.binding(h)?.hostedBy === "background" ? "owns" : "none";
}

/**
 * Whether the worker lets a page-sent event into the session it names, now: `pageMayWrite` asked with everything the
 * worker knows of that session. The one question for every path a page's event takes here.
 * @param ev the event a page sent
 * @returns true when the page may add it
 */
export function pageMayAdd(ev: unknown): boolean {
    return pageMayWrite((ev as { kind?: unknown } | null)?.kind, workerClaimOf(ev), endWithheld(eventSession(ev) ?? ""));
}
