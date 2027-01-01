// worker-tools.ts — builtin tools of a worker-built run that never read the page, built to run in the worker.

// A tool run in the page puts what it reads into the page's world: a `fetch_url` of another site, or a credentialed
// read, sat in the page's realm and its fetch cache, readable by anything on the page (docs/spec/SITE_ACCESS.md,
// slice 2 part 2). These are the same tools, from the same factories, given an `ml` whose members the worker answers
// itself: the descriptor the model is shown and the run's approval are unchanged, and only where the body runs moves.

import { answerCuts } from "./page-tool-text";
import { judgeCall, fetchFacts, runPolicies } from "./sw-policies";
import { checkProposals } from "./policy-proposal";
import { proposePolicyTool } from "../tools/propose-policy-tool";
import { changeSettingTool } from "../tools/change-setting-tool";
import { changeSettingApproved } from "./sw-change-setting";
import { proposeManifestTool } from "../tools/propose-manifest-tool";
import { proposeFilesRuleTool } from "../tools/propose-files-rule-tool";
import { compileViewTool } from "../tools/compile-view-tool";
import { filesRuleOutcome } from "./sw-files-proposal";
import { pythonInstallTool } from "../tools/python-install-tool";
import { installOutcome } from "./sw-pkg-install";
import { taskTool } from "../tools/task-tool";
import { cellDetached, cellEnded, detachedCapMs, goesOnAs, notRunText, taskAction, taskCallEnded } from "./sw-tasks";
import { proposalOutcome } from "./sw-manifest-proposal";
import { isLibraryDraft, libraryOutcome } from "./sw-library-proposal";
import type { FetchLlmPayload, FetchResult, MlApi, MlTool, ShotBox, CallSpend, SubcallUsage, TokenUsage, ToolContext, ToolResult } from "../contract";
import { withFetchLease } from "../agent/fetch-lease";
import { fetchExpectMs, leaseFetch } from "./sw-fetch-task";
import { refuseIfStopped, turnSignal, type StopCheck } from "./sw-call-dispatch";
import type { TaskOutcome } from "./sw-tasks";
import type { MintToken } from "../python/python-tool";
import { spendOf } from "../contract/contract-chat";
import { callSpend } from "./subcall-tally";
import { fetchTool, defineTool, pythonTool, type KeepText } from "../ml/ml-tool-factories";
import { storeText } from "./sw-values";
import { sitePathUrl } from "../ml/ml-python";
import type { TableAnswer, TableReadOpts } from "../python/table-answer";
import type { RunDeref } from "./worker-readonly-ml";
import type { FileResolution } from "../pointers/file-pointer";
import { FILE_PREFIX } from "../pointers/token-prefixes";
import { googleSheetCsvUrl, googleSheetId, isCurrentPage, typeFromExtension } from "../dom/dom";
import { pythonTable } from "../table/table-fit";
import { cellEditsLine } from "./sw-cell-edits-line";
import { type BridgeMark, type PyKeptCell, runPython } from "./sw-python";
import type { CellEdits } from "../session/cell-edits";
import { stepEdits } from "../session/step-edits";
import { detachPyLeft } from "./sw-py-left";
import { PY_LEFT_MANY, pyLeftText } from "../python/py-left";
import { clampDetachedMs } from "../python/py-lease";
import { runInboxes } from "./sw-runs";
import { leaseCell, pyQueueFull, takeKernel, type PyDetached } from "./sw-python-task";
import { runCovered } from "./run-covered";
import { privacyRefusal } from "./sw-privacy";
import { pythonCellInDialect } from "../agent/python-dialect";
import { markWireTask, WIRE_VALUE_CAP, wireCell } from "./ml-wire-serve";
import type { CodeCell } from "./task-waits";
import { workerVisionChat } from "./worker-vision";
import { fetchSheetCsv } from "./sw-fetch";
import { tableFromDelimited } from "../table/table-data";
import { readRecords, recordsHost, RECORDS_OPTIONS } from "../table/records-table";
import { withoutModelNotes } from "../sidebar/transcript/model-notes";
import { fetchedTable, wholeSheet } from "../table/fetched-table";
import type { TableLike } from "../contract/contract-fetch";
import { previewRows } from "../table/table-preview";
import { derivedFetchFields, cacheCopy, fetchIsCacheable } from "../ml/fetch-result";
import { hintSession } from "../contract/contract-run";
import { fetchTarget, fetchUrlFor } from "./sw-fetch-url";
import { fetchKey } from "../fetch-canon";
import { apiDocsTool } from "../tools/api-docs-tool";
import { WORKER_BUILTINS } from "../tools/tool-registry";
import { makeDomTools } from "../tools/tools";
import { workerAnswerTool } from "./worker-answer";
import { publicConfig } from "../contract/contract-config";
import type { ViewRecord } from "../contract/contract-view";
import { senderSelfApproves } from "./sw-site-access";
import { invocationInfo } from "./sw-invocation";
import { senderTrust } from "./sw-consent";
import { htmlToMarkdownOffscreen } from "./sw-offscreen";
import { fetchLLM, getConfig } from "./sw-llm";
import { isWorkerRun, runReadsCurrent } from "./sw-runs";
import { isNoTab } from "./no-tab";
import { forModelMessages, headCutRead } from "./sw-scrub";
import { withOnAsk } from "./sw-on-ask";
import type { PageTableData } from "./worker-page-read";
import { asPerson, credentialsRefusal } from "../fetch-credentials";

/** The builtin tools a worker-built run executes in the worker rather than the page. `look` and `locate` are built per
 *  call, over a vision host pinned to the call's document (worker-look.ts, worker-locate.ts); naming them here gives a
 *  run whose only worker tool they are the state their model calls are metered into from the start. */
export const WORKER_TOOL_NAMES: ReadonlySet<string> = WORKER_BUILTINS;   // the registry's realm "worker"

/** What a run's worker tools ask of the worker's vision (worker-media.ts) and of the run's page (worker-page-read.ts),
 *  handed in by whoever builds the run's tools (sw-local-tools.ts), so this module reaches neither: python_exec's `image`
 *  shot from the worker's own capture with its crop transform, a `cast`'s token minted in the page's registry, a page
 *  table read from the page's DOM, and the page's live document for a `fetch_url` session render of it. Each takes the
 *  check of the turn its call belongs to, read as the page is asked. */
export interface WorkerPyMedia {
    image(image: string, margin: number, stopped: StopCheck): Promise<{ image: string; imageBox: ShotBox | null; documentId: string }>;
    mint(q: Parameters<MintToken>[0], documentId: string | null, stopped: StopCheck): Promise<string>;
    /** a page table (a CSS selector, or `"current"`), as the page reads it, checked */
    table?(src: string, raw: boolean, stopped: StopCheck): Promise<{ label: string; data: PageTableData }>;
    /** the HTML of the document the tab holds now, checked, refused unless the tab is on `url` */
    document?(url: string, stopped: StopCheck): Promise<string>;
}

/** What one run's worker tools share: the tab they act for, its fetch cache, and the spend of their model calls. */
interface RunCtx {
    runId: string; tabId: number; tabUrl: () => string; python: boolean;
    /** The run was started with the shell (its payload's `shell`): propose_policy then accepts an "sh" rule. */
    shell?: boolean;
    cache: Map<string, FetchResult>;
    /** Every model call its worker tools made, beside each call's own count: what the reports add up to. */
    meter: CallSpend;
    /** URLs the person approved this run's fetch_url to read, remembered for the run (a repeat auto-approves). */
    consented: Set<string>;
    /** As-you (credentialed) fetches the person approved, each spent by the one call it was approved for. */
    credOnce: Set<string>;
    /** Origins the person approved a navigate to: an as-you grant for every URL under each, in every mode, for the rest
     *  of the run (docs/spec/POLICIES.md, "One consent, scoped by the origin"). Never the start origin, never one a policy
     *  let the run reach: an as-you grant needs a person on a card. */
    origins: Set<string>;
    /** The step seq of the fetch_url call about to run here, set by the host as python's grant is (`noteRunFetchSeq`). */
    fetchSeq?: number;
    /** What the python_exec call now running was approved for: external sheet ids, and the code of a cell outside the dialect. Set around the
     *  one call (`grantRunPython`), never on the tab. `inside`: the call is the host's try of the cell INSIDE the dialect,
     *  before its gate, and `refused` is where the fork refused it (`takePyRefusal`). `facts`: what the worker saw of the
     *  cell once it answered, for its recorded facts (`takePyFacts`), read by no decision. */
    pyCall?: PyGrant;
    /** Its python_exec's image and cast (none: a call with an `image` is refused). */
    media?: WorkerPyMedia;
}

/** `ml.view.compile` for one python_exec call: what its cell's wire client compiles through, and the views it made once it
 *  has ended, every compile still running finished first. */
export interface PyViews { host: import("../readonly-exec/policy").SurveyViewHost; end(): Promise<ViewRecord[]> }

/** What one python_exec call was approved for (`RunCtx.pyCall`). Taken by its cell as the call is made and carried on the
 *  cell's wire client, so a cell is judged on its own call's approval whichever call the run is making now. */
export interface PyGrant {
    sheets: Set<string>;
    code: string | null;
    step?: { seq: number; local: { step: number; seq: number } };
    /** An inside try's step, offset: names the task the cell becomes, and its dispatch stamp. Not `step`, which a cell's calls ask on. */
    trySeq?: number;
    /** The abort of the turn the call belongs to. */
    turn?: AbortSignal;
    /** Someone approved this exact code: the person on its card, or the external approver. Absent: a setting or a policy let
     *  it run with no card, so a cell that waited is judged on those again as it starts. */
    approved?: true;
    inside?: boolean;
    refused?: string;
    bridges?: boolean;
    /** The call's hold on the run's bridge mark: kept once the cell is sent, taken back when it never is. */
    mark?: BridgeMark;
    facts?: PyCellFacts;
    /** The tables the cell read with `ml.table`, in order, for the run's log (`inputTables`). */
    read?: { src: string; answer: TableAnswer }[];
    /** The compiles of the call's step (sw-view-exec.ts), made for this one try or approved run of the cell: a cell that falls
     *  out of the dialect drops them, and the approved run's are new. Absent: the cell has no `ml.view.compile`. */
    views?: PyViews;
    /** The views an attached cell made, once it ended ({@link pyCellViews}). */
    made?: ViewRecord[];
    /** Remember a Sheet the person approved on a nested ask for the rest of the run (the store the card's sheets go to). */
    approveSheet?: (id: string) => void;
}

/** What the worker saw of one python_exec cell (docs/spec/CELL_FACTS.md): the `ml` members it called over the wire, whether it
 *  set the outside mark, for an inside try the sandbox answered, whether its worker already carried the mark, and which
 *  names it set, as they came (session/step-names.ts checks them). */
export interface PyCellFacts { wire?: { member: string; calls: number }[]; markSet?: boolean; workerKnown?: boolean; markedWorker?: boolean; names?: unknown }

const runs = new Map<string, RunCtx>();   // state: plumbing — per run, dropped with its local tools

/**
 * What `ml.table` reads for one cell of a run: the run's tab, fetch cache and page reader, and the cell's own approval, or
 * undefined for a run with no worker tools (one the worker did not build, or one whose tools were dropped).
 * @param runId the run
 * @param grant the approval of the call the cell came from (its wire client's); absent, nothing is approved
 */
export function tableCtxOf(runId: string, grant: PyGrant | undefined): Pick<RunCtx, "tabId" | "tabUrl" | "cache" | "pyCall" | "media"> | undefined {
    const ctx = runs.get(runId);
    return ctx && { tabId: ctx.tabId, tabUrl: ctx.tabUrl, cache: ctx.cache, media: ctx.media, pyCall: grant };
}

/** What a run's worker tools have spent on model calls so far, by the run's own meter. */
export function workerSpend(runId: string): SubcallUsage | undefined {
    const ctx = runs.get(runId);
    return ctx && (ctx.meter.total() ?? { prompt: 0, completion: 0, calls: 0 });
}

/**
 * Give a run the worker-tool state its worker-side model calls need, when it has none: a run with none of the
 * worker tools still makes vision sub-calls here (the verify after an action).
 * @param runId the run
 * @param tabId its tab
 * @param tabUrl its tab's URL
 */
export function ensureRunState(runId: string, tabId: number, tabUrl: () => string): void {
    if (!runs.has(runId)) runs.set(runId, newRunCtx(runId, tabId, tabUrl, false));
}

/** Fresh worker-tool state for a run. */
const newRunCtx = (runId: string, tabId: number, tabUrl: () => string, python: boolean): RunCtx =>
    ({ runId, tabId, tabUrl, python, cache: new Map(), meter: callSpend(), consented: new Set(), credOnce: new Set(), origins: new Set() });

/**
 * End a body the read cap cut where it splits no registered value. `data` is the caller's own, given to nobody yet, so a
 * call that was stopped meanwhile changes nothing outside itself.
 * @returns whether the end could be placed; false when the secrets were not read
 */
async function endCappedBody(data: FetchResult): Promise<boolean> {
    if (!data.truncated || typeof data.text !== "string") return true;
    const end = await headCutRead(data.text);
    if (end !== null) data.text = data.text.slice(0, end);
    return end !== null;
}

/**
 * What every fetch a run makes in the worker does once its body is in: a capped body's end, the Markdown distillation,
 * the derived fields, and the run's fetch cache (the page's cache rule, the same function), keyed as the fetch was judged
 * so `ml.table(url)` finds it by the absolute URL.
 * @param ctx the run
 * @param data the fetch's result, completed in place
 * @param key the absolute URL it was judged as
 * @param mode the mode it was fetched in
 * @param stopped whether the call was stopped: it then leaves nothing in the cache
 * @returns `data`
 */
async function settleFetch(ctx: RunCtx, data: FetchResult, key: string, mode: { credentials: boolean; rendered: boolean; format: "html" | "markdown" }, stopped: StopCheck): Promise<FetchResult> {
    // Before anything is derived from its text. A body whose cut could not be placed is not kept: the next read fetches and cuts it.
    const placed = await endCappedBody(data);
    const md = data.type === "html" && typeof data.text === "string" && data.markdown === undefined ? await htmlToMarkdownOffscreen(data.text) : undefined;
    derivedFetchFields(data, { markdown: () => md, python: ctx.python });
    if (placed && !stopped() && fetchIsCacheable(data, mode)) ctx.cache.set(key, cacheCopy(data));
    return data;
}

/**
 * Whether a fetch made from a cell's code is covered for this run with no ask (ML_TABLE.md; PF-1's narrow rule): no policy
 * asks about or refuses it, and the person approved exactly this URL in this run, or one of their own policies allows it.
 * Narrower than `fetch_url`'s choke point: an origin grant does not cover it, and neither does the page the run is on.
 * @param runId the run
 * @param url the absolute URL
 * @param spelled the URL as the call wrote it, when that differs: a deny or an ask naming that spelling still applies
 */
export function cellFetchCovered(runId: string, url: string, spelled?: string): boolean {
    const ctx = runs.get(runId);
    if (!ctx) return false;
    const j = judgeCall(runId, "fetch", fetchFacts(url, { spelled }));
    if (j.decision === "ask" || j.decision === "deny") return false;
    return ctx.consented.has(fetchKey(url)) || (j.decision === "allow" && !!j.by && j.by !== "builtin");
}

/**
 * Finish a fetch a cell's code made through `fetchUrlFor`: as {@link settleFetch} does for the run's own fetches.
 * @param runId the run
 * @param data the result
 * @param key the absolute URL it was judged as
 * @param format the format it was fetched in
 * @param stopped whether the cell's call was stopped
 * @returns the result, or undefined when the run has no worker tools here
 */
export async function settleCellFetch(runId: string, data: FetchResult, key: string, format: "html" | "markdown", stopped: StopCheck): Promise<FetchResult | undefined> {
    const ctx = runs.get(runId);
    return ctx ? settleFetch(ctx, data, key, { credentials: false, rendered: false, format }, stopped) : undefined;
}

/** A successful default-mode fetch this run already made, for a read-only survey's `ml.fetch` (never egresses). */
export function workerFetchCached(runId: string, url: string): FetchResult | undefined {
    return runs.get(runId)?.cache.get(fetchKey(url));
}

/**
 * Record the person's approval of this run's worker-side `fetch_url`. The RUN's, never the tab's: a grant on the tab is
 * one any script on it could spend through its own `FETCH_URL` while the run is there (on an approved site, which may
 * send it), or spend first, racing the worker's call for a one-time as-you read.
 * @param runId the run
 * @param url the approved URL
 * @param credentials an as-you fetch: one call, never remembered
 * @returns false when this worker holds no state for the run, and nothing was granted
 */
export function grantRunFetch(runId: string, url: string, credentials: boolean): boolean {
    const ctx = runs.get(runId);
    if (!ctx) return false;
    (credentials ? ctx.credOnce : ctx.consented).add(fetchKey(url));
    return true;
}

/**
 * Record the person's approval of a navigate to `origin`: an as-you grant for any URL under it, read by this run's
 * worker-side fetch (`runMl`). The RUN's, never the tab's, as {@link grantRunFetch}'s are.
 * @param runId the run
 * @param origin the origin the person approved (`URL.origin`)
 * @returns false when this worker holds no state for the run, and nothing was granted
 */
export function grantRunOrigin(runId: string, origin: string): boolean {
    const ctx = runs.get(runId);
    if (!ctx || !origin || origin === "null") return false;
    ctx.origins.add(origin);
    return true;
}

/** The sets a yes grants this run its URLs and origins in, so one whose call never began can be taken back (sw-run-host.ts); empty when this worker holds no state for the run. */
export function runGrantSets(runId: string): Set<string>[] {
    const ctx = runs.get(runId);
    return ctx ? [ctx.consented, ctx.credOnce, ctx.origins] : [];
}

/** The origins the person approved this run a navigate to ({@link grantRunOrigin}), kept across its turns. */
export const runOrigins = (runId: string): string[] => [...(runs.get(runId)?.origins ?? [])];

/** Whether `url` is under an origin the person approved this run a navigate to ({@link grantRunOrigin}). */
export function runOriginGranted(runId: string, url: string): boolean {
    const ctx = runs.get(runId);
    return !!ctx && originGranted(ctx, url);
}

/** Whether `url`'s origin is one of the run's origin grants. Exact origin: a subdomain is another origin. */
const originGranted = (ctx: RunCtx, url: string): boolean => { try { return ctx.origins.has(new URL(url).origin); } catch { return false; } };

/** Whether an origin grant covers this fetch: `url` is under one, and no policy asks about or refuses the fetch. `spelled`:
 *  the URL as the call wrote it, when not canonical (`fetchFacts`). */
function originCovers(ctx: RunCtx, url: string, mode: { credentials: boolean; rendered: boolean }, spelled?: string): boolean {
    if (!originGranted(ctx, url)) return false;
    const d = judgeCall(ctx.runId, "fetch", fetchFacts(url, { ...mode, spelled })).decision;
    return d !== "ask" && d !== "deny";
}

/** Name the step seq of the fetch_url call about to run in the worker, for its task and run-log records; `undefined`
 *  clears it, only while it still names `held` when that is given (as {@link pyGrantHeld}). Read once, as the call starts. */
export function noteRunFetchSeq(runId: string, seq: number | undefined, held?: number): void {
    const ctx = runs.get(runId);
    if (ctx && (held === undefined || ctx.fetchSeq === held)) ctx.fetchSeq = seq;
}

/** Grant the python_exec call about to run in the worker what its approval covers, and the step it runs in (its `ml`
 *  calls' asks are shown there); `null` ends the call's grant, asked only while {@link pyGrantHeld}. `bridges`: a person approved the cell with the
 *  card's JavaScript-bridge line showing (bridge-names.ts), so it runs with that refusal lifted. Returns the grant written. */
export function grantRunPython(runId: string, grant: { sheets: string[]; code: string | null; step?: { seq: number; local: { step: number; seq: number } }; trySeq?: number; turn?: AbortSignal; approved?: boolean; inside?: boolean; bridges?: boolean; mark?: BridgeMark; approveSheet?: (id: string) => void; views?: PyViews } | null): PyGrant | undefined {
    const ctx = runs.get(runId);
    if (!ctx) return undefined;
    return ctx.pyCall = grant ? { sheets: new Set(grant.sheets), code: grant.code, ...(grant.step ? { step: grant.step } : {}), ...(grant.trySeq !== undefined ? { trySeq: grant.trySeq } : {}), ...(grant.turn ? { turn: grant.turn } : {}), ...(grant.approved ? { approved: true as const } : {}), ...(grant.mark ? { mark: grant.mark } : {}), ...(grant.inside ? { inside: true } : {}), ...(grant.bridges && grant.code !== null ? { bridges: true } : {}), ...(grant.approveSheet ? { approveSheet: grant.approveSheet } : {}), ...(grant.views ? { views: grant.views } : {}) } : undefined;
}

/** Whether the run's Python grant is still `grant`, the one this call was given. A stopped turn's call ends whenever its
 *  tool answers, which can be after the next turn's call was granted: it must not end that one's. */
export function pyGrantHeld(runId: string, grant: PyGrant | undefined): boolean {
    return grant !== undefined && runs.get(runId)?.pyCall === grant;
}

// state: cache — "" once this worker's Python sandbox runs cells inside the dialect, else why it cannot; asked once
let pyDialectReady: Promise<string> | null = null;

/**
 * Whether the sandbox can run a cell inside the dialect at all, asked once per worker life with an empty cell and no
 * inputs: a core without the predicate (the stock one) then never has a call's page table or screenshot read for a try
 * that could only be refused. A probe that cannot be answered is not remembered, so the next try asks again.
 * @param runId the run whose sandbox answers
 * @returns "" when it can, else the reason every cell asks
 */
export function pythonDialectReady(runId: string): Promise<string> {
    const ctx = runs.get(runId);
    if (!ctx) return Promise.resolve("the run's tools are not built here");
    return pyDialectReady ??= runPython({ code: "pass" }, `wpy-${crypto.randomUUID()}`, {
        ownSurface: false, tabId: ctx.tabId, disclose: false, untrusted: async () => true, runGated: true, inside: true, wireRun: ctx.runId, tabUrl: ctx.tabUrl,
    }).then((r) => {
        const why = (r.data as { notInDialect?: unknown; marked?: unknown } | undefined)?.notInDialect;
        if (r.error !== undefined) { pyDialectReady = null; return `the sandbox did not answer (${r.error})`; }
        // A MARKED worker's refusal is that run's worker's, not the sandbox's: kept, it would make every run ask (py-mark.ts).
        if ((r.data as { marked?: unknown } | undefined)?.marked === true) { pyDialectReady = null; return typeof why === "string" ? why : ""; }
        return typeof why === "string" ? why : "";
    });
}

/**
 * Where the fork refused the inside try of the python_exec call `call` (its `NotInDialect` text), or undefined
 * when the cell ran inside to the end. Read once by the host's read-only try, which then asks the person.
 * @param call the call's own grant, as `grantRunPython` returned it
 * @returns the refusal, or undefined
 */
export function takePyRefusal(call: PyGrant | undefined): string | undefined {
    const r = call?.refused;
    if (call) delete call.refused;
    return r;
}

/**
 * What the worker saw of the python_exec cell `call` granted (`PyCellFacts`), for its recorded facts. Read by no decision.
 * @param call the call's own grant, as `grantRunPython` returned it
 * @returns the facts, or undefined
 */
export function takePyFacts(call: PyGrant | undefined): PyCellFacts | undefined {
    const f = call?.facts;
    if (call) delete call.facts;
    return f;
}

/**
 * The views the python_exec cell `call` granted made (`ml.view.compile`), for its step: none for a cell that fell out of the
 * dialect, failed to answer, was stopped or detached. A read of the call's own grant, which ends with the call.
 * @param call the call's own grant, as `grantRunPython` returned it
 * @returns the views' records
 */
export const pyCellViews = (call: PyGrant | undefined): ViewRecord[] => call?.made ?? [];

/** Whether this run's worker-side fetch_url was already approved for `url` (a new one goes to the gate). */
export function runFetchConsented(runId: string, url: string): boolean | undefined {
    return runs.get(runId)?.consented.has(fetchKey(url));
}

/** Whether a person's policy (not the built-in default) allows this run an uncredentialed fetch of `url`. */
function policyAllows(runId: string, url: string, spelled?: string): boolean {
    const j = judgeCall(runId, "fetch", fetchFacts(url, { spelled }));
    return j.decision === "allow" && j.by !== "builtin";
}

/** Forget a run's worker-tool state, with its local tools. */
export function dropWorkerTools(runId: string): void { runs.delete(runId); }

/** The tab a run's worker tools act on now: the one they were built for, until the run host moves them
 *  ({@link retabWorkerRun}). */
export const workerRunTab = (runId: string): number | undefined => runs.get(runId)?.tabId;

/**
 * Point a run's worker tools at the tab the run is on now (MOVE_RUN.md): a run the worker built has them registered
 * once, at its start, so a move or a replaced tab reaches them only through this. The run host calls it at each turn's
 * start and from the turn's tab cell.
 * @param runId the run
 * @param to the tab it is on now
 */
export function retabWorkerRun(runId: string, to: number): void {
    const ctx = runs.get(runId);
    if (ctx) ctx.tabId = to;
}

/**
 * Send one model request for a run's worker tool and count what it spent, in the run's meter and for the call it belongs to: the one path
 * every worker-side sub-call takes (fetch_url's reader, the vision calls), so each lands in `subUsage` the same way.
 * @param ctx the run's worker-tool state
 * @param payload the request, as a page would send it in FETCH_LLM
 * @param spend the tool call's own count
 * @returns the reply's text
 */
async function meteredChat(ctx: RunCtx, payload: FetchLlmPayload, spend?: CallSpend, signal?: AbortSignal): Promise<string> {
    // The utility reader (fetch_url's ASK mode, python's `ml.chat(.., {extend:"utility"})`) is handed text the run read,
    // and a model that reads an image is handed the run's words beside it: no registered value goes with either.
    if (Array.isArray(payload.messages) && (payload.extend === "utility" || payload.messages.some((m) => m.images?.length))) payload = { ...payload, messages: await forModelMessages(payload.messages) };
    const r = await fetchLLM(payload, signal) as { content?: string | null; model?: string | null; usage?: TokenUsage | null };
    // The call itself, as the page's meter keeps it (bus.ts): spend reads its price snapshot and raw usage from here.
    const one = { model: r.model || payload.model || "unknown", ts: Date.now(), ms: r.usage?.genMs ?? 0, prompt: r.usage?.promptTokens || 0, completion: r.usage?.completionTokens || 0, ...spendOf(r.usage) };
    ctx.meter.count(one);
    spend?.count(one);
    return String(r.content ?? "");
}

/**
 * {@link meteredChat} for a run by id: a request built elsewhere (the vision sub-calls' `oneShotRequest`), counted for
 * the tool call it belongs to.
 * @param runId the run
 * @param payload the request
 * @param spend the tool call's own count; without one, nothing reports what the request spent
 * @returns the reply's text
 * @throws when this worker holds no worker-tool state for the run (never sent unmetered)
 */
export function runChat(runId: string, payload: FetchLlmPayload, spend?: CallSpend): Promise<string> {
    const ctx = runs.get(runId);
    if (!ctx) return Promise.reject(new Error(`no worker state for run ${runId}: its model call was not sent.`));
    return meteredChat(ctx, payload, spend);
}

/**
 * The `ml` a worker tool of one run is given: `fetch` through the same consent checks a page's would pass (the run's
 * approval minted them for its tab), its derived fields with Markdown from the offscreen document, and `chat` for
 * `fetch_url`'s reader, counted for the tool call it is given to.
 * @param ctx the run's worker-tool state
 * @param spend that call's own count
 * @param signal its lease's abort
 */
function runMl(ctx: RunCtx, spend?: CallSpend, signal?: AbortSignal): MlApi {
    return {
        defineTool,
        fetch: async (url: string, opts: { credentials?: boolean | "include" | "omit"; rendered?: boolean; format?: string } = {}): Promise<FetchResult> => {
            const refusal = credentialsRefusal(opts.credentials);
            if (refusal) throw new Error(refusal);
            // Its lease's abort, which a Stop reaches only while the call is attached; else its turn's.
            const turn = signal ?? turnSignal(ctx.runId, ctx.fetchSeq);
            const credentials = asPerson(opts.credentials), rendered = !!opts.rendered;
            const format = opts.format === "html" ? "html" : "markdown";
            const tabUrl = ctx.tabUrl();
            // A SESSION RENDER OF THE PAGE THE RUN IS ON: what the page's own `ml.fetch` answers from its live DOM, with
            // no request and no grant (injected.ts). The worker asks the page for that document's HTML, as plain data,
            // and runs the rest of the tool here, so an `ask` over it is the worker's model call, not the page's.
            // A relative URL names the page the run is on as its absolute form does (fetchTarget).
            const target = fetchTarget(String(url), tabUrl);
            if (credentials && rendered && tabUrl && "url" in target && isCurrentPage(target.url, tabUrl)) {
                if (!ctx.media?.document) throw new Error("the page the run is on cannot be read here.");
                const text = await ctx.media.document(tabUrl, () => turn?.aborted === true);
                const live: FetchResult = { url: tabUrl, status: 200, ok: true, type: "html", typeByHeader: null, typeByContent: "html",
                    typeByExtension: typeFromExtension(tabUrl), contentType: "text/html", text, rendered: true, live: true };
                const md = await htmlToMarkdownOffscreen(text).catch(() => undefined);
                derivedFetchFields(live, { markdown: () => md, python: ctx.python });
                return live;
            }
            // A run with no tab is on no page (TABLESS_RUN.md): the page it was on is no sender, so neither its site's
            // self-approval nor its origin frees the fetch here. Its URL still resolves a relative spelling (`tabUrl`).
            const noTab = isNoTab(ctx.tabId);
            const trust = noTab ? "untrusted" : await senderTrust({ tab: { id: ctx.tabId, url: tabUrl } as chrome.tabs.Tab, url: tabUrl });
            const r = await fetchUrlFor({ url: String(url), credentials, rendered, format }, {
                tabId: ctx.tabId, ...(noTab ? {} : { frameUrl: tabUrl }), tabUrl, untrusted: trust === "untrusted", disclose: false,
                // The run's own approvals, which no page can reach (grantRunFetch), and its policies (sw-policies.ts), judged
                // here again at the choke point rather than trusted from the gate's earlier answer.
                // An origin the person approved a navigate to covers every URL under it, as you or not, and is not spent;
                // an `ask` or a `deny` over the fetch withdraws it, as it withdraws a tab's remembered consent.
                consented: (u, spelled) => ctx.consented.has(fetchKey(u)) || originCovers(ctx, u, { credentials, rendered }, spelled) || policyAllows(ctx.runId, u, spelled),
                takeCred: (u, spelled) => ctx.credOnce.delete(fetchKey(u)) || originCovers(ctx, u, { credentials, rendered }, spelled),
                ...(signal ? { signal } : {}),
            });
            if (r.error || !r.data) throw new Error(r.error || `the fetch of "${url}" returned nothing`);
            return settleFetch(ctx, r.data, "url" in target ? target.url : String(url), { credentials, rendered, format }, () => turn?.aborted === true);
        },
        // No page here: python_exec's selector warning finds nothing (a send naming a selector goes to the page).
        _queryAll: () => [],
        // fetch_url's whole body past its preview, kept in the value store for the pointer the step mints.
        _keepText: storeText satisfies KeepText,
        pythonExec: (code: string, opts: { image?: unknown; margin?: number; keep?: boolean; onStdout?: (chunk: string, ts?: number) => void; expectMs?: number; onAsk?: unknown; late?: (r: Record<string, unknown>) => Promise<TaskOutcome> } = {}) => workerPython(ctx, code, opts),
        // A cast's token goes into the page's registry, where a click resolves it (python-tool.ts `MintToken`).
        _mintToken: ((q, documentId, ofTask) => {
            if (!ctx.media) return Promise.reject(new Error("no page to mint the token in."));
            // A detached cell's late result is formatted after its turn, which a Stop of that turn does not end.
            const turn = ofTask ? undefined : ctx.pyCall?.turn ?? turnSignal(ctx.runId, ctx.pyCall?.step?.seq);
            return ctx.media.mint(q, documentId, () => turn?.aborted === true);
        }) satisfies MintToken,
        // With `images` (python_exec's verify, asking a vision reader about a chart) it is the vision chat look uses.
        chat: (prompt: string, opts: { model?: string | null; extend?: "utility" | null; numCtx?: number | null; images?: string[]; maxTokens?: number | null } = {}): Promise<string> => opts.images?.length
            ? workerVisionChat(ctx.runId, prompt, { images: opts.images, model: opts.model ?? null, maxTokens: opts.maxTokens ?? null, numCtx: opts.numCtx ?? null }, spend)
            : meteredChat(ctx, {
            messages: [{ role: "user", content: prompt }], model: opts.model ?? null, extend: opts.extend ?? null,
            numCtx: opts.numCtx ?? null, think: false, hint: { use: "agent", session: hintSession(ctx.runId) },
        }, spend, signal),
    } as unknown as MlApi;
}

/** What a run's `ml.table` reader needs beyond the run's own tools: its pointers, its attached files, and how a Sheet the
 *  person has not approved is put to them (or refused). */
export interface TableReadDeps {
    /** The run's pointer resolver; absent before the loop has handed it over. */
    deref?: RunDeref;
    /** Resolve an `@file:` reference against the run's attached files. */
    file(ref: string): FileResolution;
    /** Whether a stored value is held by this run. */
    holds(key: string): Promise<boolean>;
    /** The text of a stored value this run holds. */
    stored(key: string): Promise<string>;
    /** The language of the calling code. A refusal suggests code to Python alone: the JavaScript sandbox's `ml.table` takes
     *  a source string and never a list, so nothing suggested there could run. */
    lang: "js" | "python";
    /** Whether the cell runs outside the dialect, where `open` is there to suggest. */
    approved?: boolean;
    /** A Sheet this call was not approved for: resolves when the person allows it, throws why when not. */
    sheet(id: string, url: string): Promise<void>;
    /** The check of the turn the cell belongs to, read as the page is asked for a table: false for a detached task's cell. */
    stopped: StopCheck;
    /** Whether the run offers `propose_files_rule`, so a hidden file's sentence may name it. */
    offersFilesRule?: boolean;
}

type Cell = string | number | boolean | null;

/** The longest source string `ml.table` reads: a CSS selector or a URL, never a document. */
export const TABLE_SRC_MAX = 4096;

/**
 * One `ml.table(src)` read for a run the worker built, judged exactly as a `tables` source was (ML_TABLE.md, ruling 70):
 * a selector or `"current"` is the page's table, read by the page from its DOM and checked here (worker-page-read.ts); a
 * URL (or a path on the tab's site, `sitePathUrl`) is read from the run's fetch cache and never fetched; a Google Sheet,
 * an external one or `"current"` on a Sheet's page, is read with the person's cookies only on a site that approves its
 * own actions or once this call or the person approved it; an `@tool:` pointer is its table, the stored whole when the
 * pointer holds a preview; an `@file:` pointer is its `/files/attached/` path (ruling 107); and a `/files/` path is read
 * by the offscreen document through the run's own reader (table-answer.ts), so a hidden file is refused there.
 * @param ctx the run's tab, fetch cache, python_exec grant and page reader
 * @param src the source
 * @param opts `raw`, `delimiter`, `header`
 * @param deps the run's pointers, files and Sheet approval
 * @returns the answer the sandbox builds its DataFrame from
 * @throws a sentence naming what is wrong and what to pass instead
 */
export async function workerTableRead(ctx: Pick<RunCtx, "tabId" | "tabUrl" | "cache" | "pyCall" | "media">, src: unknown, opts: TableReadOpts, deps: TableReadDeps): Promise<TableAnswer> {
    if (typeof src !== "string" || !src.trim()) throw new Error(`ml.table takes a source string (a CSS selector, "current", a URL, "@tool:<id>", "@file:<id>" or a /files/ path), got ${src === "" ? "an empty string" : typeof src}.`);
    if (src.length > TABLE_SRC_MAX) throw new Error(`ml.table: a source is a selector, a URL or a pointer, at most ${TABLE_SRC_MAX} characters; this one is ${src.length}.`);
    const s = src.trim();
    const raw = !!opts.raw;
    const delimited = { ...(opts.delimiter !== undefined ? { delimiter: opts.delimiter } : {}), ...(opts.header !== undefined ? { header: opts.header } : {}) };
    const notDelimited = (what: string): void => {
        if (opts.delimiter !== undefined || opts.header !== undefined) throw new Error(`ml.table: ${what} names its own columns, so delimiter and header do not apply. Drop them, or read a CSV.`);
    };
    // An attached file is its path, so one file has one judgement and one set of bytes (ruling 107).
    if (s.startsWith(FILE_PREFIX)) {
        const r = deps.file(s);
        if (!r.file) throw new Error(r.error);
        // The name is the person's; normalized like any /files path, so a name with `..` in it cannot point the read elsewhere.
        // Every refusal names the source as written, never the path built from the stored name (FILE_ATTACHMENTS.md,
        // "Names under `/files`", rule 5).
        const unreadable = `ml.table(${JSON.stringify(s)}): that file's name is not one it can be read under; read it at its /files/ path.`;
        let path: string;
        try { path = filesTablePath(`/files/attached/${r.file.id}/${r.file.name}`); } catch { throw new Error(unreadable); }
        if (!path.startsWith(`/files/attached/${r.file.id}/`)) throw new Error(unreadable);
        return { source: { kind: "file", label: `${FILE_PREFIX}${r.file.id}`, ...(deps.offersFilesRule ? { offersFilesRule: true } : {}) }, data: { kind: "file", path, ...(raw ? { raw } : {}), ...delimited } };
    }
    if (/^\/files(\/|$)/.test(s)) {
        const path = filesTablePath(s);
        return { source: { kind: "file", label: path, ...(deps.offersFilesRule ? { offersFilesRule: true } : {}), ...(deps.approved ? { opens: true } : {}) }, data: { kind: "file", path, ...(raw ? { raw } : {}), ...delimited } };
    }
    const notRecords = (call: string): void => { if (raw || Object.keys(delimited).length) throw new Error(`${call}: ${RECORDS_OPTIONS}`); };
    if (s.startsWith("@tool:")) {
        if (!deps.deref) throw new Error(`ml.table(${JSON.stringify(s)}): a pointer is read only once the run's loop holds its pointers, which it does not yet.`);
        const read = deps.deref(s);
        const t = read.meta?.table;
        if (!t && read.meta?.kind === "json") {
            const call = `ml.table(${JSON.stringify(s)})`, key = read.meta.value;
            notRecords(call);
            if (key && !(await deps.holds(key))) throw new Error(`${call}: that stored value is not held by this run.`);
            const text = key ? await deps.stored(key) : withoutModelNotes(read.value);
            // No code is suggested where it would fail: the cell reads the pointer with any note still in it, which
            // `json.loads` refuses, and a value past the wire's cap comes back as a pointer (the margin is for its meta).
            const readsWhole = (key || text === read.value.trimEnd()) && JSON.stringify(text).length + 4096 <= WIRE_VALUE_CAP;
            const host = deps.lang === "python" && readsWhole ? recordsHost({ pointer: s }, "python") : null;
            let value: unknown;
            // The parser's message quotes the text it stopped at, so it is not passed on.
            try { value = JSON.parse(text); } catch { throw new Error(`${call}: that pointer does not hold one whole JSON value, so nothing from it was used.`); }
            const r = readRecords(value, call, host);
            return { source: { kind: "pointer", label: `@tool:${read.meta.id}${read.meta.label ? ` (${JSON.stringify(read.meta.label)})` : ""}` }, data: { kind: "rows", columns: r.columns, rows: r.rows } };
        }
        notDelimited(`a pointer's table`);
        if (!t) throw new Error(read.meta ? `ml.table(${JSON.stringify(s)}): that pointer is ${read.meta.kind}, not a table. Read it with ml.dereference.` : read.value);
        const label = `@tool:${read.meta!.id}${read.meta!.label ? ` (${JSON.stringify(read.meta!.label)})` : ""}`;
        const total = t.shape?.[0];
        const preview = t.truncated || (typeof total === "number" && total > t.rows.length);
        const key = read.meta!.value;
        if (preview && key) {
            if (!(await deps.holds(key))) throw new Error(`ml.table(${JSON.stringify(s)}): that stored table is not held by this run.`);
            return { source: { kind: "pointer", label }, preview: t.rows as Cell[][], ...(typeof total === "number" ? { rowCount: total } : {}),
                data: { kind: "value", key, label, columns: [...t.columns], ...(t.delimiter ? { delimiter: t.delimiter } : {}), ...(t.headerless ? { headerless: true } : {}) } };
        }
        if (preview) throw new Error(`ml.table(${JSON.stringify(s)}): that pointer holds ${t.rows.length.toLocaleString("en-US")} of ${typeof total === "number" ? total.toLocaleString("en-US") : "more"} rows, a preview rather than the whole table. Read the URL fetch_url read, ml.table("<the url>"), for the whole parsed table.`);
        return { source: { kind: "pointer", label }, data: { kind: "rows", columns: [...t.columns], rows: t.rows as Cell[][] } };
    }
    // `current` on a Google Sheet's page is that sheet, as the page's reader reads it (ml-python.ts `hoistTable`).
    const sheetPage = s === "current" && googleSheetCsvUrl(ctx.tabUrl()) ? ctx.tabUrl() : null;
    // A path on the tab's site is that URL, by the page's own rule (`sitePathUrl`), and is then read from the run's
    // fetches only, as a full URL is: never fetched here, never sent to the DOM reader as a selector.
    const url = sheetPage ?? sitePathUrl(s, ctx.tabUrl()) ?? s;
    const csvUrl = /^https?:\/\//i.test(url) ? googleSheetCsvUrl(url) : null;
    if (csvUrl) {
        const id = googleSheetId(url);
        // A Sheet is read with the person's login, so the call must have been approved for it: the gate approves the
        // ones the code names as literals (dom.ts externalSheetIds), and any other asks here, on a trusted page too, since
        // a source the code COMPUTES is seen by no gate. The page's own Sheet (`current` on a Sheet's tab) is the page.
        // With no tab the Sheet the run was on is not the page it is on: it asks as any other Sheet does.
        if ((!sheetPage || isNoTab(ctx.tabId)) && !(id && ctx.pyCall?.sheets.has(id))) {
            await deps.sheet(id ?? url, url);
            refuseIfStopped(deps.stopped);   // no await between this and the writes: a stopped call remembers no Sheet and reads none
            if (id) { ctx.pyCall?.sheets.add(id); ctx.pyCall?.approveSheet?.(id); }
        }
        const { csv, name: sheetName } = await fetchSheetCsv(csvUrl);
        const sheet = wholeSheet(tableFromDelimited(csv, { delimiter: opts.delimiter ?? ",", raw, ...(opts.header !== undefined ? { header: opts.header } : {}) }), `ml.table(${JSON.stringify(s)})`);
        return { source: sheetPage ? { kind: "sheet-current", label: "current sheet" } : { kind: "sheet-external", label: id || url, name: sheetName }, data: { kind: "rows", columns: sheet.columns, rows: sheet.rows } };
    }
    // A page table: read by the page from its own DOM, the one thing about this call it is asked.
    if (!/^https?:\/\//i.test(url)) {
        notDelimited("a page table");
        if (!ctx.media?.table) throw new Error(`ml.table(${JSON.stringify(url)}) is a page table, and this run cannot read the page here.`);
        const t = await ctx.media.table(url, raw, deps.stopped);
        return { source: { kind: "dom", label: t.label }, data: t.data };
    }
    const cached = ctx.cache.get(fetchKey(url));
    if (cached?.table) {
        const call = `ml.table(${JSON.stringify(url)})`, source = { kind: "fetch" as const, label: cached.url };
        const t = fetchedTable(cached as FetchResult & { table: TableLike }, call, { raw, ...delimited });
        if (t.kind === "rows") return { source, data: { kind: "rows", columns: t.table.columns, rows: t.table.rows } };
        // The cache holds a prefix: the stored whole body is read, under the check a pointer to it passes.
        if (!(await deps.holds(t.key))) throw new Error(`${call}: it was not read whole, so nothing from it was used: its whole copy is no longer held by this run. Fetch it again, then read it here.`);
        return { source, preview: t.preview as Cell[][], ...(t.rowCount !== undefined ? { rowCount: t.rowCount } : {}),
            data: { kind: "value", key: t.key, label: cached.url, columns: t.columns, ...(t.delimiter ? { delimiter: t.delimiter } : {}), ...(t.headerless ? { headerless: true } : {}), ...(t.raw ? { raw: true } : {}) } };
    }
    if (cached?.type === "json" && (cached.truncated || cached.json !== undefined)) {
        const call = `ml.table(${JSON.stringify(url)})`;
        if (cached.truncated) throw new Error(`${call}: it was not read whole, so nothing from it was used: the JSON was cut at the size a fetch reads.`);
        notRecords(call);
        const r = readRecords(cached.json, call, deps.lang === "python" ? recordsHost({ url }, "python") : null);
        return { source: { kind: "fetch", label: cached.url }, data: { kind: "rows", columns: r.columns, rows: r.rows } };
    }
    throw new Error(cached
        ? `ml.table(${JSON.stringify(url)}): it was fetched but is not a table (type: ${cached.type}). Only a CSV/TSV or a JSON list of records reads as a table.`
        : `ml.table(${JSON.stringify(url)}): it is not among this run's fetches held now (a fetch with credentials or rendered is never held, and none outlives a restart of the extension). Fetch it, then read it here.`);
}

/**
 * A `/files/` source as the one path the reader is asked for: `.` and `..` resolved, and refused when it climbs out of
 * `/files/` or names the folder itself. Whether it exists, is hidden or is a directory is the reader's to say.
 * @param src the source, starting `/files`
 * @returns the normalized path
 * @throws when it does not stay under `/files/`
 */
export function filesTablePath(src: string): string {
    const out: string[] = [];
    for (const part of src.split("/").slice(2)) {
        if (part === "" || part === ".") continue;
        if (part === "..") { if (!out.length) throw new Error(`ml.table(${JSON.stringify(src)}): that path climbs out of /files/.`); out.pop(); continue; }
        out.push(part);
    }
    if (!out.length) throw new Error(`ml.table(${JSON.stringify(src)}): that is the /files/ folder, not a file. List it with os.listdir("/files").`);
    return `/files/${out.join("/")}`;
}

/** `ml.pythonExec` for a run's python_exec in the worker: `runPython` with the run as the caller (a cell outside the
 *  dialect only for the code this call was approved for), live stdout straight to the call's output. The cell reads its
 *  tables itself, with `ml.table` (sw-ml-table.ts), and each one it read is listed with the result. */
async function workerPython(ctx: RunCtx, code: string, opts: { image?: unknown; margin?: number; keep?: boolean; onStdout?: (chunk: string, ts?: number) => void; expectMs?: number; onAsk?: unknown; late?: (r: Record<string, unknown>) => Promise<TaskOutcome> }) {
    // The kernel is held while the run's detached cell runs (sw-python-task.ts): one more cell waits for it below, before
    // anything of it is sent, and a further one is refused now. Cells inside the dialect included.
    const full = pyQueueFull(ctx.runId);
    if (full) throw new Error(full);
    // The call's own approval, taken now: everything the cell does is judged on it, and a late answer's facts land on it.
    const pyCall = ctx.pyCall;
    // The image first, as the page's pythonExec shoots it before loading its tables: from the worker's own capture.
    const turn = pyCall?.turn ?? turnSignal(ctx.runId, pyCall?.step?.seq);
    const stopped: StopCheck = () => turn?.aborted === true;
    let shot: { image: string; imageBox: ShotBox | null; documentId: string } | null = null;
    if (opts.image != null && opts.image !== "") {
        if (typeof opts.image !== "string") throw new Error("python_exec image — pass a CSS selector or an @pt:/@box: token.");
        if (!ctx.media) throw new Error("python_exec image — no screenshot can be taken for this run here.");
        shot = await ctx.media.image(opts.image, typeof opts.margin === "number" && Number.isFinite(opts.margin) ? opts.margin : 0, stopped);
    }
    // Filled by the cell's own `ml.table` calls as it runs (`runTable`); a late result reads the same list.
    const loaded: { src: string; answer: TableAnswer }[] = pyCall ? (pyCall.read = []) : [];
    // Not derived from anything the page knows (the run id reaches it): a stream id it cannot name.
    const requestId = `wpy-${crypto.randomUUID()}`;
    // A LEASED cell: the tool handed its own formatter (`late`) for a result that arrives after the call detached. Its id
    // is the stream's: one this worker made, which nothing outside it can name.
    const leased = typeof opts.late === "function";
    // The person's cap on a detached task (DevTools Settings), read at the call and sent with the cell.
    const detachedMaxMs = leased ? await detachedCapMs() : undefined;
    let attached = true;
    // The cell's wire client, marked as the task's at the detach: its later asks are the task's, not the step's.
    let wireHandle: string | undefined;
    // The cell as a waiter on the run's tasks (`ml.tasks`): what it read is settled when it ends, or by its task's end.
    let waiter: CodeCell | undefined;
    // The task the cell became, once it did; and what it left running when it returned (null: as many as it may are kept).
    let ownTask: string | undefined, left: PyKeptCell | null | undefined;
    let sentMs = Date.now();
    const isTask = (task: string): void => { ownTask = task; if (wireHandle) markWireTask(wireHandle, task); if (waiter) cellDetached(waiter, task); };
    const onStdout = opts.onStdout && ((chunk: string, ts?: number) => { if (attached) opts.onStdout!(chunk, ts); });
    const cuts = answerCuts();
    const untrusted = async () => isNoTab(ctx.tabId) || (await senderTrust({ tab: { id: ctx.tabId, url: ctx.tabUrl() } as chrome.tabs.Tab, url: ctx.tabUrl() })) === "untrusted";
    // The cell's own hold on the bridge mark: queued as a task, it outlives the call's.
    const mark = pyCall?.mark?.hold();
    const ended = (): void => { void mark?.release(); };
    // Send the cell: as its call's, or, `queued`, as the task it became while it waited for the kernel. A task's cell is
    // its own from the start: no turn's Stop reaches its calls, its asks are the task's, and an approval no one gave (a
    // setting's, a policy's) does not count again.
    const send = (queued?: { task: string; stopped: StopCheck }) => runPython({
        code, image: shot?.image ?? null, stream: !!opts.onStdout, ...(opts.keep === true ? { keep: true } : {}),
    }, requestId, {
        ownSurface: false, tabId: ctx.tabId, disclose: false,
        // A run with no tab is on no page: the site it was on lends the cell no trust.
        untrusted,
        pyCodeOk: (c) => pyCall?.code === c && (!queued || pyCall.approved === true), runGated: true, edits: true,
        wireRun: ctx.runId, tabUrl: ctx.tabUrl, ...(pyCall?.step ? { wireStep: pyCall.step } : {}), ...(pyCall ? { wireGrant: pyCall } : {}), ...(turn && !queued ? { wireTurn: turn } : {}),
        cuts,
        ...(pyCall?.views ? { views: pyCall.views.host } : {}),
        ...(onStdout ? { stream: onStdout } : {}),
        ...(pyCall?.inside ? { inside: true } : {}),
        ...(pyCall?.bridges ? { bridges: true } : {}),
        stopped: queued ? queued.stopped : stopped,
        ...(mark ? { onSend: mark.sent } : {}),
        ...(leased ? { cell: requestId, detachedMaxMs, onLeft: (l: PyKeptCell | null) => { left = l; }, onWire: (h: string) => { sentMs = Date.now(); wireHandle = h; waiter = wireCell(h); if (queued) isTask(queued.task); } } : {}),
        ...(pyCall ? { onCellFacts: (f: { wire: { member: string; calls: number }[]; markSet: boolean; names?: unknown }) => { pyCall.facts = { ...pyCall.facts, wire: f.wire, ...(f.markSet ? { markSet: true } : {}), ...(f.names !== undefined ? { names: f.names } : {}) }; } } : {}),
    });
    // What the cell answered, as the tool reads it. A late one's (once detached) is read with the call's grant gone, so
    // what it needs from the run is taken now (`pyCall`, above).
    const shape = (r: Awaited<ReturnType<typeof send>>) => {
        const res = pythonShape(r, pyCall, shot, loaded), cutsLine = cuts.text();
        return cutsLine ? { ...res, cutsLine } : res;
    };
    /**
     * Make a task of what the returned cell left running, and say so; work whose turn was stopped, or whose own task has
     * ended, is cancelled instead. Synchronous, and called after the cell's last await, so nothing comes between.
     * @param made how many views its step already has
     * @returns the line its result carries, "" for none
     */
    const leaves = (made: number): string => {
        if (!left) return left === null ? PY_LEFT_MANY : "";
        const kept = left, was = ownTask;
        if (was === undefined ? stopped() || !runInboxes.has(ctx.runId) : taskCallEnded(ctx.runId, was)) { void kept.cancel(); return ""; }
        const views = pyCall?.views;
        const id = detachPyLeft(kept, { runId: ctx.runId, code, ...(seq !== undefined ? { seq } : {}), startedMs: sentMs, capMs: clampDetachedMs(detachedMaxMs), onAsk: opts.onAsk, ...(was !== undefined ? { was } : {}),
            ...(views ? { views: async () => (await views.end()).slice(made) } : {}) });
        if (was !== undefined) goesOnAs(ctx.runId, was, id);
        // What it read before the return was settled with its result, or is its first task's to settle.
        if (waiter) waiter.task = id;
        return pyLeftText(id);
    };
    // An ATTACHED cell's result, or its error: it ends with a line for each task result the cell read, or, when the cell
    // did not end well, those results go to the model on their own.
    const attachedEnd = async (r: Promise<Awaited<ReturnType<typeof send>>>) => {
        let res: ReturnType<typeof shape> | undefined;
        try { res = shape(await r); } finally { if (!res && waiter) cellEnded(waiter, false); }
        // Its views go on the step (`pyCellViews`), unless a Stop ended it. A detached cell never comes here: its
        // step is already answered, and its views come with its task's end (`late`, below).
        if (pyCall?.views && !stopped()) pyCall.made = await pyCall.views.end();
        const collectedLine = waiter ? cellEnded(waiter, (res as { ok?: unknown }).ok !== false) : "";
        const leftLine = leaves(pyCall?.made?.length ?? 0);
        return { ...res, ...(leftLine ? { leftLine } : {}), ...(collectedLine ? { collectedLine } : {}) };
    };
    const seq = pyCall?.step?.seq ?? pyCall?.trySeq;
    const expectMs = typeof opts.expectMs === "number" && Number.isFinite(opts.expectMs) && opts.expectMs > 0 ? Math.floor(opts.expectMs) : null;
    const late = async (x: Awaited<ReturnType<typeof send>>): Promise<TaskOutcome> => {
        // The step is final: which names the cell set goes with the task's end, to its own event (sw-step-names.ts).
        const names = pyCall?.facts?.names;
        const kept = names !== undefined ? { names } : {};
        let res: Record<string, unknown>;
        try { res = { ...shape(x), ofTask: true }; } catch (e) { return { status: "failed", text: (e as Error)?.message || String(e), result: null, ...kept }; }
        // Its views go to its step with the task's end (`TaskOutcome.views`): the step itself was answered at the detach.
        const views = pyCall?.views ? await pyCall.views.end() : [], leftLine = leaves(views.length);
        const out = await opts.late!(leftLine ? { ...res, leftLine } : res);
        return { ...out, ...kept, ...(views.length ? { views } : {}) };
    };
    const waited = await takeKernel({
        runId: ctx.runId, cell: requestId, code, ...(seq !== undefined ? { seq } : {}), expectMs, onAsk: opts.onAsk, ...(detachedMaxMs !== undefined ? { detachedMaxMs } : {}),
        // Privacy mode turned on during the wait covers the run's page, and what this cell was handed of it. No policy
        // decides a Python cell; one that does is read again here (ASYNC_CALLS.md, "Python work that outlives its cell", the cell queue).
        recheck: async () => {
            if (await runCovered(ctx.runId, ctx.tabId)) return `Not run: ${privacyRefusal("delegate", { tabId: ctx.tabId, runId: ctx.runId })}`;
            if (pyCall?.approved) return null;
            if (pyCall?.inside ? !(await getConfig()).autoApprovePython : !pythonCellInDialect(code) && await untrusted()) return notRunText("it needed no approval when it was queued, and now needs the person's approval");
            return null;
        },
        send: ({ task, stopped: held }) => { attached = false; return send({ task, stopped: held }); },
        late: async (x) => {
            const out = await late(x);
            // Outside the dialect: its try is discarded whole. No card is raised with no turn to show it in.
            return pyCall?.inside && pyCall.refused !== undefined ? { status: "failed", text: notRunText(`it is outside the read-only dialect (${pyCall.refused}), so it needs the person's approval`), result: null } : out;
        },
        ended,
    }).catch((e) => { ended(); throw e; });
    if (waited) return waited;
    const call = send();
    void call.then(ended, ended);
    if (!leased) return attachedEnd(call);
    const r = await leaseCell({ runId: ctx.runId, cell: requestId, code, ...(seq !== undefined ? { seq } : {}), expectMs, onAsk: opts.onAsk, ...(detachedMaxMs !== undefined ? { detachedMaxMs } : {}), call, onDetach: (task) => { attached = false; isTask(task); }, late })
        .catch((e) => attachedEnd(Promise.reject(e)));
    return (r as PyDetached).detached ? r as PyDetached : attachedEnd(Promise.resolve(r as Awaited<typeof call>));
}

/** A sandbox answer as python_exec reads it: a refusal or failure thrown, the cell's inputs and its stored table added. */
function pythonShape(r: { data?: unknown; error?: string }, pyCall: RunCtx["pyCall"], shot: { image: string; imageBox: ShotBox | null; documentId: string } | null, loaded: { src: string; answer: TableAnswer }[]): Record<string, unknown> {
    if (r.error !== undefined) throw new Error(r.error);
    // Outside the dialect: nothing of the try reaches the model (its output is discarded); the host reads the refusal.
    const outside = (r.data as { notInDialect?: unknown } | undefined)?.notInDialect;
    // Whether the worker the inside try reached carried the outside mark: the class of the cell's worker (ruling 102).
    if (pyCall?.inside && r.data) pyCall.facts = { ...pyCall.facts, workerKnown: true, markedWorker: (r.data as { marked?: unknown }).marked === true };
    if (pyCall?.inside && typeof outside === "string") { pyCall.refused = outside; throw new Error(`Not in the Python dialect: ${outside}`); }
    const { edits, ...res } = (r.data ?? {}) as { table?: { columns: string[]; rows: unknown[][] }; valueKey?: string; edits?: CellEdits } & Record<string, unknown>;
    const extra: Record<string, unknown> = {};
    // The cell's edits reach the model only as their line (masked paths, counts from the fakes); the rows stay out.
    const filesLine = cellEditsLine(edits);
    if (filesLine) extra.filesLine = filesLine;
    // The person's rows of them, cut once here for the step's `edits` field; the tool puts them on the attached result
    // only (a late result's task text carries the line alone).
    const forStep = stepEdits(edits);
    if (forStep) extra.stepEdits = forStep;
    // What the sandbox saw, the crop transform a cast projects through, and the document a cast mints its token in.
    if (shot) { extra.inputImage = shot.image; extra.imageDocument = shot.documentId; if (shot.imageBox) extra.imageBox = shot.imageBox; }
    const table = pythonTable(res?.table);
    if (table) extra.resultTable = { ...table, ...(res.valueKey ? { value: res.valueKey } : {}) };
    if (loaded.length) extra.inputTables = loaded.map(({ src, answer: l }) => ({
        name: src, source: l.source,
        ...previewRows(l),
    }));
    return { ...res, ...extra };
}

/**
 * Build the worker tools a run offers, each from the page's own factory.
 * @param runId the run
 * @param tabId its tab
 * @param tabUrl the tab's URL now (read at each call: the run navigates)
 * @param names the run's tool names; only those in {@link WORKER_TOOL_NAMES} are built
 * @param media python_exec's image and cast in the worker (none: an `image` is refused)
 * @param shell the run was started with the shell (its payload's `shell`)
 * @returns the tools to register as the run's local tools
 */
export function buildWorkerTools(runId: string, tabId: number, tabUrl: () => string, names: readonly string[], media?: WorkerPyMedia, shell = false): MlTool[] {
    const wanted = names.filter((n) => WORKER_TOOL_NAMES.has(n));
    if (!wanted.length) return [];
    const ctx: RunCtx = runs.get(runId) ?? newRunCtx(runId, tabId, tabUrl, false);
    // State made earlier (by ensureRunState, for a verify) learns the run's tools here.
    ctx.tabId = tabId; ctx.tabUrl = tabUrl; ctx.python = names.includes("python_exec");
    ctx.shell = shell;
    if (media) ctx.media = media;
    runs.set(runId, ctx);
    // The tool that runs checks its arguments against its own schema, so it knows the `on_ask` an attended run is offered.
    return withOnAsk(makeWorkerTools(runId, ctx, wanted), false);
}

/**
 * The descriptions and parameters of the worker tools a run offers, built by the factories {@link buildWorkerTools}
 * runs, on the same `ml`: what a run the worker drives must read of them (sw-run-host.ts, `workerFacing`). Builds the
 * tools only for their texts: no run state is made or changed.
 * @param runId the run
 * @param names the run's tool names; only those in {@link WORKER_TOOL_NAMES} are built
 * @param shell the run was started with the shell (its payload's `shell`)
 * @returns the tools, as built, to read their texts from
 */
export function workerToolTexts(runId: string, names: readonly string[], shell = false): MlTool[] {
    const wanted = names.filter((n) => WORKER_TOOL_NAMES.has(n));
    if (!wanted.length) return [];
    const ctx = newRunCtx(runId, -1, () => "", names.includes("python_exec"));
    ctx.shell = shell;
    return makeWorkerTools(runId, ctx, wanted);
}

/**
 * fetch_url as a worker-built run's model is offered it: `expect_ms` in its schema, and each call run under its lease
 * (sw-fetch-task.ts) with its own abort signal, so a detached one is cancelled whole. A late result is the tool's own
 * result, scrubbed and labelled as an attached one would be, its kept whole and JSON kind carried to the task's pointer.
 * @param ctx the run
 * @param ml the run's `ml`, for the tool's texts
 */
function leasedFetchTool(ctx: RunCtx, ml: MlApi): MlTool {
    const base = withFetchLease([fetchTool.call(ml)])[0]!;
    return {
        ...base,
        run: async (args: Record<string, unknown> = {}, tctx?: ToolContext) => {
            const { expect_ms, ...rest } = args;
            const seq = ctx.fetchSeq;
            const r = await leaseFetch<string | ToolResult>({
                runId: ctx.runId, url: String(rest.url ?? ""), ...(seq !== undefined ? { seq } : {}), expectMs: fetchExpectMs(expect_ms),
                run: async (signal) => await fetchTool.call(runMl(ctx, tctx?.spend, signal)).run(rest, tctx) as string | ToolResult,
                late: (res) => fetchOutcome(res),
            });
            return typeof r === "object" && r && "detached" in r ? r.detached.text : r;
        },
    };
}

/**
 * python_exec as a worker-built run's model is offered it, each call on an `ml` of its own, so a verify's vision call is
 * counted for the cell that asked for it.
 * @param ctx the run
 * @param ml the run's `ml`, for the tool's texts
 */
function countedPythonTool(ctx: RunCtx, ml: MlApi): MlTool {
    return { ...pythonTool.call(ml), run: (args, tctx) => pythonTool.call(runMl(ctx, tctx?.spend)).run(args, tctx) };
}

/** A finished fetch_url's result as its task's outcome: an `Error:` text is a failure. */
function fetchOutcome(res: string | ToolResult): TaskOutcome {
    const text = typeof res === "string" ? res : res.content ?? "";
    const failed = /^Error:/.test(text);
    if (typeof res === "string" || typeof res.textValue !== "string") return { status: failed ? "failed" : "done", text, result: null };
    return { status: failed ? "failed" : "done", text, result: null, value: res.textValue, ...(typeof res.textChars === "number" ? { chars: res.textChars } : {}), ...(res.textKind === "json" ? { kind: "json" as const } : {}) };
}

/** {@link buildWorkerTools}' factories over `ctx`'s `ml`, one tool per wanted name. */
function makeWorkerTools(runId: string, ctx: RunCtx, wanted: readonly string[]): MlTool[] {
    const ml = runMl(ctx);
    // agent_api_docs reads the shortcut and the config here, where the page would have asked for them by message.
    const docs = { invocation: invocationInfo, config: async () => publicConfig(await getConfig(), await senderSelfApproves({ url: ctx.tabUrl() })), freeSettings: () => isWorkerRun(runId), hasCurrent: () => runReadsCurrent(runId), jsNames: () => isWorkerRun(runId) };
    // answer keeps the run's set here, with the page's descriptor (what the model is shown); worker-answer.ts.
    const pageAnswer = () => makeDomTools(defineTool).find((t) => t.name === "answer")!;
    // `look` and `locate` are none of these: the run host builds them for each call (worker-look.ts, worker-locate.ts).
    return wanted.map((n) => (n === "fetch_url" ? leasedFetchTool(ctx, ml) : n === "python_exec" ? countedPythonTool(ctx, ml) : n === "agent_api_docs" ? apiDocsTool(defineTool, docs) : n === "answer" ? workerAnswerTool(runId, pageAnswer())
        : n === "propose_policy" ? proposePolicyTool(defineTool, { check: (a) => checkProposals(a, { shell: ctx.shell === true }), added: (q) => runPolicies(runId).find((r) => r.consumer === q.consumer && r.source === q.source && r.effect === q.effect)?.label }, { shell: ctx.shell === true })
        : n === "task" ? taskTool(defineTool, { act: (a) => taskAction(runId, a) })
        : n === "propose_manifest" ? proposeManifestTool(defineTool, { outcome: (a) => isLibraryDraft(a) ? libraryOutcome(runId, a) : proposalOutcome(runId, a) })
        : n === "propose_files_rule" ? proposeFilesRuleTool(defineTool, { outcome: (a) => filesRuleOutcome(runId, a) })
        : n === "python_install" ? pythonInstallTool(defineTool, { outcome: (a) => installOutcome(runId, a) })
        : n === "change_setting" ? changeSettingTool(defineTool, { write: (a) => changeSettingApproved(runId, a) })
        // The descriptor only: a call is answered by the run host at its own step (sw-run-host.ts); a preview reads this.
        : n === "compile_view" ? compileViewTool(defineTool)
        : null)).filter((t): t is MlTool => !!t);
}
