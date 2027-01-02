// sw-run-host.ts — hosting ONE background agent run: the loop runs at the extension origin and every tool is
// delegated back to the page that built the toolset (RUN_TOOL_IN_PAGE), with approval gated through the sidebar.
// This is design A, and it is the whole of it: the router in background.ts only hands a START_RUN / RESUME_RUN
// over and keeps the channel open until the run finishes.

import { authoredFrom, withoutAuthor } from "../agent/message-author";
import { SURVEY_HINTS } from "../tools/survey-hints";
import { notePageBuilt } from "./page-route";
import { runBackgroundAgent, resumableHistory, turnUserMessage, type TurnFailure } from "../agent/agent-host";
import { backendLabel, overheadTokens, resolveChatMeta, residentFromPs } from "../agent/chat-meta";
import { carriedUsages, type UsageSample } from "../agent/current-usage";
import { mayBeBridged, pythonAutoOffWhy, pythonCellInDialect, pythonOutsideWhy } from "../agent/python-dialect";
import { namesJsBridge } from "../python/bridge-names";
import { evalReadonlyInWorker } from "./sw-readonly";
import { surveySh, guardSurvey } from "./sw-survey-sh";
import { type BridgeMark, endPythonTurn, markPythonBridged, pythonNamespace, pythonRunBridged } from "./sw-python";
import { pyKernelBusy, pyQueueFull } from "./sw-python-task";
import { MARKED_AGAIN } from "../python/py-mark";
import { workerReadonlyMl, derefWhole, fakedMember, fakeToken, FORMS_UNREADABLE } from "./worker-readonly-ml";
import { fakeValue } from "../secret-fake";
import { dynamicToolCall } from "./sw-ml-dynamic";
import { sessionFakeForms } from "./sw-fake-key";
import { pipeStages } from "../pointers/token-pipe";
import { maskedReason, recordRunLog, runLogForModel } from "./sw-run-log";
import { registryNeedsRepair, registryReady, registryStateNow, SECRETS_NEED_REPAIR } from "./sw-secret-registry";
import { cutSnapshot, forCurrent, forHistory, forModel, forModel as scrubForModel, forModelHistory, maskSource, forPage, forCodeError, forRunError, forLive, forPerson, forKeptOutput, forStored, forTurn, historyCheck, redactedNote, REQUEST_HELD, stepHeld, withAsIs } from "./sw-scrub";
import { withSecretsPointer, withSecretsAtMark, withSecretsAtTurn } from "../tools/secrets-docs-arm";
import { carryCuts, shiftCuts } from "../secret-registry";
import { execIn, execSource, TEMPLATE_AS_STRING_NOTE } from "./exec-source";
import { namedReads, type PreRead } from "../pointers/named-reads";
import type { CurrentSnapshot } from "../agent/current-context";
import type { ToolMeta, ToolRunResult } from "../agent/agent-loop";
import type { NeutralMessage, ToolCall, TokenUsage } from "../contract/contract-chat";
import { repairCut, isInFlightCall, CUT_RESULT, type CutRepair, type InFlightCall } from "../agent/cut-call";
import { UI_OUT_CAP } from "../contract/contract-chat";
import { clipHeadTail, panelHead, ceilingNote, pageWorldResult } from "../agent/output-clip";
import type { ApprovalDecision } from "../contract/contract-agent";
import { stepBudget } from "../agent/step-budget";
import { grantableOrigin, originOf } from "../site-access";
import type { StartRunPayload, ResumeRunPayload } from "../contract/contract-messages";
import { type MlConfig, modelFilterAllows, defaultExecWorld } from "../contract/contract-config";
import { workerPageContext } from "../agent/site-instructions";
import { asOurBuiltins, builtinTexts, ourToolTexts, toolsRemovedLine } from "./builtin-texts";
import { type RequestHint, hintSession, HASH_RE } from "../contract/contract-run";
import { externalSheetIds, clipOut, clipValue, isCurrentPage } from "../dom/dom";
import { sealedDescribe } from "../tools/tools";
import { sealedRefused } from "../tools/builtin-tools";
import { asksPageWords, callCard, withPageWords } from "./call-card";
import { misplacedAsk, misplacedRefusal, REPLY_ASKS } from "./reply-asks";
import { extractGrants, fetchUrlLiterals, tabGrantsForCall } from "./grant-extract";
import { cdpClick, cdpShadowResolve, cdpKeyType, cdpEval, hasDebuggerPermission, releaseDebugger, releaseDebuggerAfter } from "./sw-cdp";
import { holdCardFocus } from "./card-focus-hold";   // our card leaves the keyboard alone while a trusted click or type is sent
import { clickOwnTarget } from "./trusted-click";   // where a trusted click at an @pt or on a canvas lands
import { grantsFor, dropCallGrants, serverToolKey, pendingApprovals, grantCredFetch, grantOnceFetch, consentFetch, credFetchGrants, onceFetchGrants, fetchConsent, resolveApproval } from "./sw-consent";
import { settingBeforeCard, settingCard, settingMeasureDeps, holdSettingChange, releaseSettingChange, noteSettingDeclined, watchSetting, settingEntries, settingChangedElsewhere, type SettingChange } from "./sw-change-setting";
import { saidLabel, judgedNow, settingFacts, newToRun, ASK_POLICY_CAUSE, BROKEN_POLICY_CAUSE, navOnlyWhy, startLeftWhy, judgeCall, fetchFacts, navigateFacts, actFacts, noteAct, dropActs, actsOf, rememberFetchUrls, withPolicies, addRunPolicy, askWhyOf, askedByPolicy, withoutAsked, takeArchiveNotice } from "./sw-policies";
import { shCallsOf } from "./sh-calls";
import { proposalRender, shCardNote, shRuleCard } from "./sh-card";
import { probeRecordedCalls } from "./sh-proposal";
import { checkProposals, recordedFetches, measureBreadth, breadthNote, measureActBreadth, actBreadthNote, measureSettingBreadth, measureSettingRows, settingBreadthNote, recordedSettingKeys, type PolicyProposal, type SettingBreadth } from "./policy-proposal";
import { approveManifest, checkManifestProposal, draftCardNote, type CheckedManifest } from "./sw-manifest-proposal";
import { approveFilesRule, checkFilesRuleProposal, filesRuleCardFor } from "./sw-files-proposal";
import type { FilesProposal } from "./files-rule-proposal";
import { approveLibrary, checkLibraryProposal, isLibraryDraft, precheckLibrary, type CheckedLibrary } from "./sw-library-proposal";
import { agentRefusal, isExtensionSender, pageRefusal, senderSelfApproves } from "./sw-site-access";
import { relayDebugEvent, BY_WORKER } from "./sw-debug";
import { streamAgentTurn, fetchLLM, getConfig, modelCapabilities, residentModels, fetchOllamaInfo } from "./sw-llm";
import { ensureLocalTools, noteLocalStep, runLocalTool, runsInWorker, workerTexts } from "./sw-local-tools";
import { lookPreviewArgs, workerLook } from "./worker-look";
import { workerLocate } from "./worker-locate";
import { runVision, workerWroteVision, type RunVision } from "./run-vision";
import { withUserWatches } from "./sw-shared-watches";
import { cellDetached, cellEnded, closeTurnTasks, endTurnTasks, hydrateTasks, openTasks, sendTaskViewsTo, taskDrained, turnTasksRunning, withTasks } from "./sw-tasks";
import { filesLostDrained, filesLostHeld, filesLostKept, openFilesLost } from "./sw-files-lost";
import { noteDispatch, refuseIfStopped, TURN_STOPPED, type StopCheck } from "./sw-call-dispatch";
import { EXEC_CANCEL_BOUND_MS, EXEC_EXPECT_IGNORED_NOTE, execStopsUnderWay, leaseExec, withExecLease } from "./sw-exec-task";
import { execExpectMs } from "../agent/exec-lease";
import { withOnAsk } from "./sw-on-ask";
import { cancelRelease, rearmAfterTurn } from "./sw-release";
import { routeExec, execNames, namesDynamicTools, surveyMayEnterPage, withoutWorld, worldCardNote, type ExecRoute } from "./exec-routing";
import { outputCapPrecheck, resolveOutputCap } from "../contract/contract-pointers";
import { pageWorldRefusal, withExecWorld, withJsNames } from "../tools/tool-details";
import { answerFor, answerShapeFor, applyAnswerOps, resetAnswer, setAnswerSelector } from "./worker-answer";
import { answerCallTexts, earlierRenders, finalizeAnswer, type AnswerShapeItem } from "../pointers/answer-set";
import { withEnv } from "./sw-current-env";
import { withRuntime } from "./sw-current-runtime";
import { EXEC_FS_WRITES, namesMounts, withMounts } from "./sw-current-mounts";
import { ISO_DYN_OFF, isolationAvailable, pageApproved, runIsolatedExec } from "./sw-isolated-exec";
import { handOverSettled } from "./nav-handover";
import { fetchTarget } from "./sw-fetch-url";
import { grantRunFetch, grantRunOrigin, runGrantSets, runOriginGranted, runOrigins, runFetchConsented, grantRunPython, pyGrantHeld, noteRunFetchSeq, takePyRefusal, takePyFacts, pyCellViews, pythonDialectReady, type PyViews, retabWorkerRun } from "./worker-tools";
import { gateApproval } from "../agent/approval-outcome";
import { composeCellFacts, sanitizeCellFacts, type CellNote } from "../agent/cell-facts";
import { stepNames as checkedStepNames } from "../session/step-names";
import { autoApprovePython } from "../agent/auto-approve";
import { pyMediaFor, workerAnswerMedia } from "./worker-media";
import { applyLiveMove, moveAfterTurn, takeMovedNote, type LiveTurn } from "./move-run";
import { hostPageTools, promptWithPageTools } from "./page-tool-route";
import { answerCuts } from "./page-tool-text";
import { noCurrentText } from "../ml/ml-member-tools";
import { readsCurrent, endWithheld, withholdEnds, workerTellsEnds, pageToolsDropOf, onSessionRelease, WORKER_ONLY_TOOLS, PAGE_RUN_UNUSABLE_BUILTINS, withoutWorkerOnly, hydrationDone, isWorkerRun, runRebuilds, navBarrier, bgRuns, firstTurnLeftTabs, runControllers, runInboxes, trackRun, persistRun, keptOnRebuild, turnTabCells, bufferReplay, resurrectedRuns, sessionTokens, readoptPageInfo, derefByRun, contextByRun, stepsByRun, pageValueSession, turnByRun, execReads, tabPageUrl, untrackRun, deleteRun, runModelFor, startingControllers, beginStart, endStart, rekeyRunInbox, releaseRunTab } from "./sw-runs";
import { openTally } from "./subcall-tally";
import { lateSpend } from "./sw-late-spend";
import { historiesWritten, ingestSessionEvent, pageMayClaim, refilePageStart, runOriginOf, saveRunHistory, senderPage, sessionServer, sessionsLoaded } from "./sw-sessions";
import { pageParentKey } from "../session/page-session-key";
import { drawStoredPages } from "./sw-attach";
import { claimValue, runMayClaim, valueHolders, readStoredBytes, readStoredColumns, readStoredText, withHeldValuesOnly } from "./sw-values";
import { isoServer, type IsoAnswer, type IsoDeps } from "./iso-channel";
import { surveyVars, varsForExec } from "./sw-vars-door";
import { surveyFs } from "./sw-fs-survey";
import { forgetVars } from "./sw-vars-life";
import { surveyTail, tasksCall, type TasksCall } from "./sw-ml-tasks";
import { TaskCallError, type CodeCell } from "./task-waits";
import { compileView, heldValues, refuseLongValue, viewRecordOf, type HeldValues } from "./sw-view-compile";
import { execViews, type ExecViews } from "./sw-view-exec";
import { compileViewTool, COMPILE_VIEW_NOT_RUN, COMPILE_VIEW_PAGE_RUN } from "../tools/compile-view-tool";
import { defineTool } from "../ml/ml-tool-factories";
import { fetchFieldHint } from "../ml/fetch-field-hint";
import { fsCallFor, withDeletedSaid, withNoSpace } from "./sw-fs-call";
import { shPut, shRead, shRun, takeInnerCuts, takeShRefusals, takeShSpans } from "./sw-shell-call";
import { focusLineFor, namesFocus, withFocus } from "./sw-focus";
import { delegateSend, CHANNEL_GONE, refuseIfCrashed } from "./delegate-send";
import { PageUnreachable } from "./page-reachable";
import { reachabilityNote } from "./page-reachable";
import { beginTurn, crashedThisTurn, endTurn } from "./crash-latch";
import { clearCrashed, markCrashed } from "./sw-crash-rows";
import { NAV_COMMIT_MS } from "./nav-barrier";
import { EMPTY_TEXT } from "../tools/tool-answer";
import { GATED_BUILTINS, pageRealm } from "../tools/tool-registry";
import { runJsCell, endJsRun } from "./sw-js-run";
import { formatReadonlyExec } from "../agent/approval";
import { isNoTab, needsPage, noPageText, NO_TAB, offNoTab, missingInSandbox, namesPage, noTabExecFsReads, noTabExecMissing, noTabExecNoPage, noTabExecOnly as noTabExecOnlyWrap, type NoTabExecOffer, type NoTabSurvey } from "./no-tab";
import { refreshTaskRow } from "./sw-task-rows";
import { navigateFromNoTab, NO_TAB_RELATIVE, noTabNavRender, noTabNavTarget } from "./no-tab-nav";
import { checkVerifyRequest, verifyAsked, verifyVerb, withoutPageVision, workerVerify, VERIFY_REFUSED, VERIFY_WITHHELD, type VerifyOutcome, type WorkerVerify } from "./worker-verify";
import { topDocument } from "./worker-vision";
import { capPageAnswer, capPageContext } from "./page-answer-caps";
import { rasterRefusal } from "../raster";
import { firstUserTurn } from "../agent/run-assembly";
import { hostAsks, hostTaskAsks, raiseAsk, sendUnhostedTaskAsksTo, stepAsks, type StepAsk } from "./sw-asks";
import { ARRIVAL_ASK, ARRIVAL_DENIED } from "../contract";
import { arrivalAnsweredText, arrivalNoBackText, arrivalDeniedText, clickDeniedText, arrivalWaitingText, arrivalHold, arrivalLine, arrivalSettled, arrivalVerdict, clearArrival, holdArrival, judgeTurnStart, unfragmented, watchArrivals, watchBetweenTurns } from "./nav-arrival";
import { adoptOnTab } from "./adopt-run";
import { HANDED_ANSWER } from "./sw-answer-gate";
import { approvalFor, cancelReasons, dropRevoked, gatePageTurn, noteRunEnd, noteRunStart, personClaimed } from "./sw-start-approval";
import { pageTurnText } from "../agent-start";
import { toPageUi } from "./sw-side-panel";
import { checkInstall, installApproved, installRequest, judgeAnswer, MISMATCH_TEXT, noteInstallOutcome, type PkgCheck } from "./sw-pkg-install";
import { coveredNow, PRIVACY_REFUSAL, PrivacyRefused, privacyRefusal, tabCovered } from "./sw-privacy";
import { runCovered, runCoveredNow, shownUrl, warmRunCover } from "./run-covered";
import { keptAskValues } from "./sw-ask-values";
import { changeJsNames, jsNameCopies, jsNamesKey, jsNames } from "./sw-js-names";
import { touchJsNames, usingJsNames } from "./sw-js-idle";
import { scriptNames, type ScriptNames } from "./js-names";
import { NAMES_MAX, afterExec, afterPageExec, afterSurvey, emptyRecord, keptNameIn, namesRefusal, noTabNamesRefusal, notKeptLine, pageNameHint, pageUnchangedLine, placeOf, settle as settleNames, stepNames, surveyReach, tellLost, usedNames, type NamesRecord } from "./js-names-plan";
import type { Copies } from "./js-names-copies";
import type { UsedName } from "../contract";
import type { SurveyLeft, SurveyNames } from "../readonly-exec";
import { checkCopy, type NameCopy } from "../readonly-exec/name-copy";
import { policyNow } from "../readonly-exec/policy-time";
import { namesToPage, readLeft, type NamesToPage } from "../readonly-exec/names-wire";
import type { NamesReport } from "./js-scope";
import { pageUrlShown } from "./page-url-shown";
import { inTabOrder, WORKER_RUN_REFUSED } from "./page-session-map";
import { tabNow, topFrame } from "./top-frame";
import { fetchKey } from "../fetch-canon";
import { cellCodeOf } from "../ask-site";
import { asPerson, credentialsRefusal } from "../fetch-credentials";

/** How long a page's START_RUN or RESUME_RUN waits for the worker to restore its runs before it is refused. */
export const RESTORE_WAIT_MS = 10_000;

/** The answer to a page's START_RUN or RESUME_RUN when the worker's runs are not restored within `RESTORE_WAIT_MS`. */
export const RESTORE_PENDING = "Refused for now: the extension is still restoring its runs. Try again.";

/** A tool call built for a page-built run whose run was handed to the worker before the call was sent. */
class HandedOverMidCall extends Error {
    constructor() { super("The run was handed to the worker before this call reached the page."); }
}

/**
 * Run a delegated call, and build it again from the start when its run was handed to the worker while it was being
 * built for the page (`HandedOverMidCall`): a hand-over is one way, so the second build is the worker's.
 * @param call one build and send of the call
 * @returns what the call returned
 */
async function againIfHandedOver<T>(call: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try { return await call(); } catch (e) { if (!(e instanceof HandedOverMidCall) || attempt >= 2) throw e; }
    }
}

/**
 * Run one tool call and attach the `ml.sh` calls it made to its result, for the event lane, with how many registered
 * values the scrub took out of what crossed into its script (`strippedInside`), and the calls a policy refused
 * (`shRefused`). A call that throws drops all of them, so they are not left for a later step with the same seq (a resumed turn).
 * @param runId the run
 * @param seq the step's offset seq, or undefined for a call with no step
 * @param tool the dispatch
 * @returns the dispatch's result, with `shCalls` when the step made any
 */
async function withShCalls(runId: string, seq: number | undefined, tool: () => Promise<ToolRunResult>): Promise<ToolRunResult> {
    let r: ToolRunResult;
    try { r = await tool(); } catch (e) { if (seq !== undefined) { takeShSpans(runId, seq); takeInnerCuts(runId, seq); takeShRefusals(runId, seq); } throw e; }
    const spans = seq === undefined ? undefined : takeShSpans(runId, seq);
    const inside = seq === undefined ? undefined : takeInnerCuts(runId, seq);
    const refused = seq === undefined ? undefined : takeShRefusals(runId, seq);
    return spans || inside || refused ? { ...r, ...(spans ? { shCalls: spans } : {}), ...(inside ? { strippedInside: inside } : {}), ...(refused ? { shRefused: refused.calls, ...(refused.more ? { shRefusedMore: refused.more } : {}) } : {}) } : r;
}

const STREAM_EMIT_MS = 90;   // min gap between live `agent-stream` deltas — smooth enough to read, not a flood

// A run's detached tasks' asks (docs/spec/ASYNC_CALLS.md, "Asks from a detached cell") are hosted from the run's first
// turn here until the run ends (its session released, the person's Stop and a closed tab's grace included), between turns
// too. Each turn hosts again with what it knows, which replaces the host and nothing else: an ask waiting stays waiting,
// and the sweep a host starts settles only what an earlier worker stored. A worker started since has no host, and the
// run's next turn hosts it, whose sweep settles what the old worker left.
const taskAskHosts = new Map<string, () => void>();   // state: plumbing — each run's latest task-ask host by run id, for its release to end; dies with the worker, and the next turn hosts again
onSessionRelease((runId) => {
    const end = taskAskHosts.get(runId);
    if (!end) return;
    taskAskHosts.delete(runId);
    end();
});

/** How each run's between-turn events reach its surfaces ({@link hostRunTaskAsks}): `shown` is the live fans' copy. */
const runFans = new Map<string, (event: Record<string, unknown>, shown?: Record<string, unknown>) => void>();   // state: plumbing — as `taskAskHosts`: dropped at release, and the next turn sets it again
onSessionRelease((runId) => { runFans.delete(runId); });

// A detached call's views go on its own step once it has ended (`agent-step-views`), in a turn or between turns. A run this
// worker does not host (it restarted, and no turn ran since) has no fan: those views are lost, and an embed of one says so.
// Stamped by this worker's clock, as every message is, and never earlier than the run's newest event: a clock set back must
// not place a view before a message that was already there.
sendTaskViewsTo((runId, seq, views) => {
    const ts = Math.max(Date.now(), sessionServer.index.lastStamp(runId));
    runFans.get(runId)?.({ kind: "agent-step-views", id: runId, ts, save: false, session: { hash: runId, turn: 0 }, seq, views: views.map((v) => ({ ...v, arrived: ts })) });
});

// A settle with no host (a new worker's, before any turn: a release, a row ended on its read-back) ends the old worker's
// card in the session index only: no tab, no panel, no replay. A session the index no longer lists (deleted) is not made
// again, and the event names no tab and no hosting, so the row keeps its page and who hosts it. The index is read only once
// this worker has restored it (`sessionsLoaded`, which never rejects): before then a listed session reads as not listed.
sendUnhostedTaskAsksTo((runId, ev) => {
    void sessionsLoaded.then(() => {
        if (!sessionServer.index.get(runId)) return;
        ingestSessionEvent({ ...ev, id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 } }, { trusted: true, hosts: false });
    }).catch(() => { /* a surface's failure loses its own event: the record is already written */ });
});

/**
 * Host a run's detached tasks' asks, or host them again with this turn's facts. Each task ask is its own event, fanned to the
 * surfaces that show the run, kept by the session index and replayed after a navigation, inside a turn or between turns;
 * never to the page's window (content.ts keeps `ML_DEBUG_TO_PAGE` for the extension's own shell).
 * @param runId the run
 * @param o what this turn knows: its routing, whether nobody is attached, the tab it runs on (the run's tab now is read at
 *   each event), the site that started it, whether it replays across pages, and whether the worker built it
 */
function hostRunTaskAsks(runId: string, o: { routing: "ui" | "both" | "external"; unattended: boolean; tabId: number; origin?: string; crossPage: boolean; byWorker: () => boolean }): void {
    const fan = (event: Record<string, unknown>, shown = event): void => {
        const tabId = bgRuns.get(runId)?.tabId ?? o.tabId;
        toPageUi(tabId, { type: "ML_DEBUG_TO_PAGE", event: shown });
        relayDebugEvent(tabId, BY_WORKER, shown, event);
        ingestSessionEvent(event, { tabId, trusted: true, hosts: o.byWorker(), ...(o.origin ? { origin: o.origin } : {}) });
        if (o.crossPage) bufferReplay(tabId, event);
    };
    runFans.set(runId, fan);
    taskAskHosts.set(runId, hostTaskAsks({
        runId, routing: o.routing, unattended: o.unattended, keep: forStored, values: (sent) => keptAskValues(runId, bgRuns.get(runId)?.tabId ?? o.tabId, sent),
        emit: (ev, live) => {
            const event = { ...ev, id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 } };
            fan(event, { ...event, ask: live });
        },
    }));
}

/**
 * Wait for a `navigate`'s destination to re-adopt the run, and say whether it stalled: nothing re-adopted within
 * NAV_COMMIT_MS, no new document committed, and the browser still holds the destination as the tab's `pendingUrl`.
 * Then the tab is on the page it was leaving, which still holds the run, and the barrier is lifted. Anything else
 * (a commit, a browser that reports no pendingUrl) waits out the barrier as before.
 * @param tabId the run's tab
 * @param sentTo the document the navigate was sent to, when known
 * @returns where the tab is and where it was going, when it stalled
 */
async function navStalled(tabId: number, sentTo: string | undefined): Promise<{ from: string; to: string } | null> {
    const ready = navBarrier.whenReady(tabId);
    const early = await Promise.race([ready.then(() => true), new Promise<false>((r) => setTimeout(() => r(false), NAV_COMMIT_MS))]);
    if (early || !navBarrier.isNavigating(tabId) || sentTo === undefined) { await ready; return null; }
    const doc = navBarrier.currentDocument(tabId);
    const tab = doc === undefined || doc === sentTo ? await tabNow(tabId) : null;
    if (!tab?.pendingUrl) { await ready; return null; }
    navBarrier.noteNoCommit(tabId);
    return { from: tab.url ?? "", to: tab.pendingUrl };
}

/** The tab's main-frame document: the barrier's record of the last commit, else the browser's answer (a worker that was
 *  evicted has no record). Undefined where neither knows, and then a re-adopt is judged on the navigation alone. */
async function documentOn(tabId: number): Promise<string | undefined> {
    const known = navBarrier.currentDocument(tabId);
    if (known) return known;
    const frame = await topFrame(tabId) as { documentId?: string } | null;
    return typeof frame?.documentId === "string" ? frame.documentId : undefined;
}

/** The fields of a page's tool reply that can ask the worker for a target inside a sealed shadow root, one per tool. */
const SEALED_ASKS = ["cdpShadowResolve", "cdpShadowClick", "cdpType"] as const;

/**
 * Whether a page's tool reply asks, by this field, for a target inside a sealed shadow root. The refusal of a page-built run
 * and the branch that resolves the target both ask this, so what one lets through is what the other acts on. A `type` reply
 * asks once it carries a selector, whatever the value: our own page script sends that key only for a sealed target.
 * @param env the page's reply
 * @param field which of {@link SEALED_ASKS}
 */
const asksSealed = <E extends { cdpShadowResolve?: unknown; cdpShadowClick?: unknown; cdpType?: { selector?: unknown } }, K extends typeof SEALED_ASKS[number]>(env: E | null | undefined, field: K): env is E & { [P in K]-?: NonNullable<E[P]> } =>
    field === "cdpType" ? !!env?.cdpType && env.cdpType.selector !== undefined : !!env?.[field];

/**
 * The turn's end for its exec tasks and the debugger: a detached exec of the run is cancelled through the debugger first
 * (sw-exec-task.ts; its cancel pauses and terminates over the attachment), then the attachment is released, which also
 * drops an enable still pending. Bounded: past {@link EXEC_CANCEL_BOUND_MS} it is released anyway, unless a new turn used
 * the debugger in the meantime. With no such task the release is immediate, as before.
 * @param runId the run whose turn ended
 * @param tabId its tab
 */
function endTurnTasksThenRelease(runId: string, tabId: number): void {
    // A Stop is still ending an attached exec's script over the attachment.
    const stops = execStopsUnderWay(runId);
    if (stops) { releaseDebuggerAfter(tabId, Promise.all([stops, endTurnTasks(runId)]), EXEC_CANCEL_BOUND_MS); return; }
    if (!turnTasksRunning(runId)) { releaseDebugger(tabId); return; }
    // Not released if a new turn used the debugger meanwhile: the attachment is then that turn's (releaseDebuggerAfter).
    releaseDebuggerAfter(tabId, endTurnTasks(runId), EXEC_CANCEL_BOUND_MS);
}

/** A thrown value as an execution-log `key`: its message with the registered values replaced, read whole before it is
 *  bounded, so a value the bound splits leaves no fragment; never a throw of its own (a value whose conversion throws
 *  is what made the call fail in the first place). */
function thrownKey(e: unknown): string {
    try { return forPerson(String((e as Error)?.message ?? e)).slice(0, 200); } catch { return "unprintable error"; }
}

/** Resolve the pointer reads an approved `exec` script names, against the run's store: each one's value, or the error
 *  the read raises (a MemoryFault, a bad pipe, a stored text that was evicted), which the page then throws where the
 *  script reads it. For an isolated world a stored text is read whole (`derefWhole`), as a survey of the same script
 *  reads it. For the page's MAIN world it is the preview, as before: a pointer-naming script reaches the main world only
 *  where no isolated world is available (exec-routing.ts, the owner's 2026-10-08 fallback), and a page approved for
 *  window.ml is not thereby approved to read the whole of what a run fetched elsewhere (POINTER_VALUES.md, slice 9).
 * @param whole whether a stored text is read whole, and an attached file read at all: true only for an isolated world
 * @param byWorker whether the worker built the run (exec-source.ts) */
async function preReadsFor(runId: string, js: string, whole: boolean, byWorker: boolean): Promise<PreRead[]> {
    const fn = derefByRun.get(runId);
    if (!fn) return [];
    // The main world's preview is faked as `derefWhole`'s read is (ruling 133); forms that cannot be read fail each read.
    const forms = whole ? null : await sessionFakeForms(runId).catch(() => null);
    return Promise.all(namedReads(execSource(js, byWorker).code).map(async ({ ref, pipe }): Promise<PreRead> => {
        try {
            if (!whole && !forms) throw new Error(FORMS_UNREADABLE);
            const r = whole ? await derefWhole(runId, fn, ref, pipeStages(pipe ?? null)) : fn(ref, pipe, undefined, (v) => fakeToken(v, forms!));
            // What the person attached is not read into the page's own world, for the reason a stored text is not read
            // whole there; the resolver's answer for a file is its description, which must not pass for its text.
            if (!whole && r.meta?.file) return { ref, pipe, error: "An attached file is read only in an isolated world, which this page has none of. Read it with the dereference tool instead." };
            return { ref, pipe, value: r.value, ...(r.warning ? { warning: r.warning } : {}), ...(r.meta ? { meta: r.meta } : {}) };
        } catch (e) { return { ref, pipe, error: (e as Error)?.message || String(e) }; }
    }));
}

/** The run's resolver for an isolated exec's re-pipes: a stored text read whole, as the pre-reads were. */
function wholeDerefFor(runId: string): IsoDeps["deref"] {
    return () => {
        const fn = derefByRun.get(runId);
        return fn && ((ref: string, pipe?: string | string[]) => derefWhole(runId, fn, ref, pipeStages(pipe ?? null)));
    };
}

/**
 * The values a run holds, for a view compile (sw-view-compile.ts): its own pointers by exact id, the stored values under
 * its claim, its session's registered-secret forms, and the scrub a view's name is checked against. A text past
 * `UI_OUT_CAP` is refused, for the tool and for a cell.
 * @param {string} runId The run.
 * @param {boolean} [forTool] For `compile_view`: a tool's name is a handle for its latest output.
 * @returns {HeldValues} What `compileView` reads through.
 */
function runHeldValues(runId: string, forTool?: boolean): HeldValues {
    return { ...heldValues(sessionTokens(runId), (key) => readStoredText(key, runId, refuseLongValue), () => sessionFakeForms(runId), forTool), scrub: scrubForModel };
}

// LIVE tool-output streaming on the BACKGROUND path: the in-flight delegated tool's onStream, keyed by runId.
// The loop delegates tool calls SEQUENTIALLY (one in flight per run), so runId alone correlates a page-posted
// PAGE_TOOL_STREAM chunk to the right callback. Set in delegateTool while a streaming call runs, deleted after.
export const delegateStreams = new Map<string, (chunk: string, ts?: number, skipped?: number) => void>();

/** Host one background agent run for a tab: START_RUN begins one, RESUME_RUN continues a stored one with a
 *  follow-up. The loop runs here (extension origin) and delegates every tool back to the page that built the
 *  toolset; `sendResponse` fires once the whole run finishes, so the caller keeps its channel open. */
export function startBackgroundRun(message: any, sender: chrome.runtime.MessageSender, sendResponse: TurnAnswer): void {
    // sender.tab.id is the delegation + debug-fanout target.
    const tabId = sender.tab?.id;
    if (tabId == null) { sendResponse({ error: `${message.type} must come from a tab (content script).` }); return; }
    const runId = (message.payload as { runId?: unknown } | undefined)?.runId;
    /** A page may not start or continue a turn in a run the worker holds (built, or handed it). Asked here as well as in
     *  the router: the router's check reads the maps as they are, which are empty on a worker this message woke until
     *  the runs are restored from storage. */
    const workerHeld = (): boolean => !isExtensionSender(sender) && isWorkerRun(runId);
    /** A turn of this run is live (its loop holds the controller): a second turn under the same id would replace the
     *  controller and inbox, and whichever turn settled first would unregister the other, leaving it running with no Stop. */
    const running = (): boolean => typeof runId === "string" && runControllers.has(runId);
    const RUNNING = `Run "${String(runId)}" is already running: wait for its turn to end, or cancel it.`;
    // Registered BEFORE the first await: every wait below (the restore, the config, the start card) is a window a
    // CANCEL_RUN must reach, or the person's Stop is dropped and the run starts anyway. Two starts under one id
    // both register (so a stuck restore still reports its own bound to both) and `hostTurn` claims the live
    // controller, which refuses the second. `endStart` on every answer keeps a refused start from lingering.
    const starting = typeof runId === "string" ? beginStart(runId, tabId) : undefined;
    const startCancelled = (): boolean => !!starting?.signal.aborted;
    const endStarting = (): void => { if (typeof runId === "string" && starting) endStart(runId, starting); };
    const answer = (r: unknown): void => { endStarting(); sendResponse(r as Parameters<typeof sendResponse>[0]); };
    /** How a start the person stopped before its loop existed answers: cancelled, like a run that was aborted mid-flight. */
    const cancelledStart = (): { data: { cancelled: true; summary: string } } => ({ data: { cancelled: true, summary: "cancelled before the run started" } });
    /** Host the turn once its input is scrubbed (`scrubTurnInput`, ruling 39). The checks the paths above made are made
     *  again after that wait, and a turn refused then gives back what it spent. A store that cannot be read refuses it. */
    const hostScrubbed = async (msg: any, site?: SiteTurn, refund?: () => Promise<void>): Promise<void> => {
        let s: Awaited<ReturnType<typeof scrubTurnInput>>;
        // With the run's page judged meanwhile, so that the turn's synchronous reads of it find the answer (gate 6).
        try { [s] = await Promise.all([scrubTurnInput(msg, site), warmRunCover(typeof runId === "string" ? runId : undefined, tabId, [msg?.payload?.pageUrl])]); } catch (e) { await refund?.(); answer({ error: (e as Error)?.message || String(e) }); return; }
        if (startCancelled()) { await refund?.(); answer(cancelledStart()); return; }
        if (workerHeld()) { await refund?.(); answer({ error: WORKER_RUN_REFUSED }); return; }
        if (running()) { await refund?.(); answer({ error: RUNNING }); return; }
        endStarting();
        // A covered tab reads as no page in the turn's context (gate 6). This must stay after the last wait before the turn is built.
        const given = s.message.payload;
        const message = site && given?.pageContext && coveredNow(tabId) ? { ...s.message, payload: { ...given, pageContext: workerPageContext("", undefined) } } : s.message;
        hostRun(message, tabId, sendResponse, undefined, s.site, undefined, s.note, () => earlierRendersSite(sender, runId));
    };
    // Bounded, and closed when the bound is hit: judged against maps not yet restored, a run the worker holds would
    // read as nobody's. A restore that never settles answers the page with an error rather than never.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restored = Promise.race([
        hydrationDone.then(() => true, () => true),
        new Promise<false>((resolve) => {
            // Unref'd: this is a BACKSTOP (a start refused as RESTORE_PENDING when hydration is slow), not work
            // the process is waiting on. Every START_RUN raced it and a test that left hydration unsettled held
            // the Node process for the full ten seconds per start. Same as page-reachable's `defaultSleep`.
            timer = setTimeout(() => resolve(false), RESTORE_WAIT_MS) as unknown as ReturnType<typeof setTimeout> & { unref?: () => void };
            (timer as unknown as { unref?: () => void }).unref?.();
        }),
    ]);
    void restored.then(async (done) => {
        clearTimeout(timer);
        if (startCancelled()) { answer(cancelledStart()); return; }
        if (!done) { answer({ error: RESTORE_PENDING }); return; }
        if (workerHeld()) { answer({ error: WORKER_RUN_REFUSED }); return; }
        // A page's turn is a site's turn (docs/spec/SITE_ACCESS_SLICE3.md, PR 2): the start card's gate decides it, and
        // the model reads it as the page's. An extension page (the chat page, a panel) is not a site.
        const site = isExtensionSender(sender) ? null : grantableOrigin({ origin: sender.origin, url: sender.url ?? sender.tab?.url, frameId: sender.frameId });
        if (site && "refused" in site) { answer({ error: `Refused: ${site.refused}.` }); return; }
        const origin = site ? site.origin : null;
        // A run id another origin's session, or the person's, holds is not this page's to start or continue: refused
        // before anything is written for it, with the one answer every such refusal gives (sw-sessions.ts pageMayClaim).
        if (origin && !(await pageMayClaim(String(runId), origin))) { answer({ error: WORKER_RUN_REFUSED }); return; }
        // The page announced this run before its START_RUN arrived, under its own origin's key: that row is the run's.
        if (origin && message.type === "START_RUN") await inTabOrder(tabId, () => refilePageStart(origin, String(runId), tabId, senderPage(sender.tab)));
        if (startCancelled()) { answer(cancelledStart()); return; }
        const docId = typeof sender.documentId === "string" ? sender.documentId : undefined;
        if (message.type !== "START_RUN") {
            if (running()) { answer({ error: RUNNING }); return; }
            if (!origin) return hostScrubbed(message);
            const rp = (message.payload || {}) as ResumeRunPayload;
            const stored = typeof rp.runId === "string" ? bgRuns.get(rp.runId) : undefined;
            // No stored run: the older "no resumable run" text (hostRun) only when the index row for the id is this origin's,
            // so a page whose own saved run was evicted is told to start again. Any other id, unknown included, gets the one
            // refusal: an answer that told an unknown id from another origin's would say whether the id exists.
            if (!stored) {
                if (typeof rp.runId !== "string" || sessionServer.index.get(rp.runId)?.origin !== origin) { answer({ error: WORKER_RUN_REFUSED }); return; }
                endStarting(); hostRun(message, tabId, sendResponse); return;
            }
            return getConfig().then(async (cfg) => {
                if (startCancelled()) { answer(cancelledStart()); return; }
                // The step budget this turn asks for: a raise is a widening, unless the person asked for it (Continue +N).
                const p = { ...stored.p, maxSteps: stepBudget(rp.maxSteps) ?? stored.p.maxSteps };
                const verdict = await gatePageTurn({ type: "RESUME_RUN", runId: rp.runId, tabId, origin, text: typeof rp.task === "string" ? rp.task : "",
                    p, model: stored.p.model || cfg.model || null, pageHistory: false, known: true, personClaimed: personClaimed(message), docId,
                    siteTools: ourToolTexts(stored.p, stored.p.pageUrl ?? "").siteTools });
                if (startCancelled()) { answer(cancelledStart()); return; }
                if ("error" in verdict) { answer({ error: verdict.error }); return; }
                // Again after the wait for the card: a hand-over, or another turn, may have landed meanwhile. A turn refused
                // here gives back what it spent (a page turn, the person's message).
                if (workerHeld()) { await verdict.refund(); answer({ error: WORKER_RUN_REFUSED }); return; }
                if (running()) { await verdict.refund(); answer({ error: RUNNING }); return; }
                // The person's turn runs at the budget they chose, never at one the page named.
                const resumed = verdict.person ? { ...message, payload: { ...rp, maxSteps: verdict.budget } } : message;
                await hostScrubbed(resumed, { origin, person: verdict.person, first: false, docId, ...(verdict.pagePrefix ? { pagePrefix: verdict.pagePrefix } : {}) }, verdict.refund);
            }, (e) => answer({ error: (e as Error)?.message || String(e) }));
        }
        return getConfig().then(async (cfg) => {
            if (startCancelled()) { answer(cancelledStart()); return; }
            // Again after the config read: a hand-over may have landed meanwhile.
            if (workerHeld()) { answer({ error: WORKER_RUN_REFUSED }); return; }
            // A run id another tab holds (running, or settled and resumable) is that tab's: starting a turn under it from
            // here would take over its abort, its inbox and its stored history. Checked after the config read, so a run
            // the other tab started meanwhile counts.
            const owner = typeof runId === "string" ? runInboxes.get(runId)?.tabId ?? bgRuns.get(runId)?.tabId : undefined;
            if (owner != null && owner !== tabId) {
                // The older per-tab text only for this origin's own run; another origin's gets the one refusal.
                const holder = typeof runId === "string" ? runOriginOf(runId) : undefined;
                answer({ error: origin && holder !== origin ? WORKER_RUN_REFUSED : `Run "${String(runId)}" belongs to another tab.` }); return;
            }
            if (running()) { answer({ error: RUNNING }); return; }
            const p = pageStartPayload(message.payload, sender, cfg) as StartRunPayload;
            // A history an extension surface supplies says nothing of who wrote it: that is read from what this worker holds of
            // the run. A page's is replaced below by the worker's own, marks included.
            if (!origin && Array.isArray(p?.resumeMessages)) p.resumeMessages = authoredFrom(p.resumeMessages, bgRuns.get(p.runId)?.messages ?? []);
            if (!origin && typeof p?.runId === "string" && !p.resumeMessages?.length && !bgRuns.has(p.runId)) await forgetVars(p.runId);   // a new run, as below
            if (!origin || !p || typeof p !== "object" || typeof p.runId !== "string" || !Array.isArray(p.tools)) return hostScrubbed({ ...message, payload: p });
            // A fork claim names its parent in the page's own origin's namespace, as a page's events do (docs/dev/state.md).
            if (typeof p.forkOf === "string" && HASH_RE.test(p.forkOf)) p.forkOf = await pageParentKey(origin, p.forkOf, (h) => sessionServer.index.get(h)?.origin === origin);
            const stored = bgRuns.get(p.runId);
            // A tool named like one of ours reads to the model as ours; a site's own tool's text is shown on the card (S2).
            const texts = ourToolTexts(p, p.pageUrl ?? sender.url ?? "");
            p.tools = texts.tools;
            // The model the run would call, after the filter: a start the filter refuses is refused before any card, as the
            // first model call would refuse it, so the card never names a model that cannot run.
            const model = p.model || cfg.model || null;
            const modelRefusal = model && !modelFilterAllows(model, cfg.modelFilter)
                ? `Model "${model}" is blocked by the model filter (/${cfg.modelFilter}/). Only matching models are callable — change or clear the filter in the extension settings.` : null;
            const verdict = await gatePageTurn({ type: "START_RUN", runId: p.runId, tabId, origin, text: typeof p.task === "string" ? p.task : "", p,
                model, pageHistory: Array.isArray(p.resumeMessages) && p.resumeMessages.length > 0, known: !!stored || !!approvalFor(p.runId),
                images: p.images, personClaimed: personClaimed(message), docId, modelRefusal, siteTools: texts.siteTools });
            if (startCancelled()) { answer(cancelledStart()); return; }
            if ("error" in verdict) { answer({ error: verdict.error }); return; }
            // Again after the wait for the card: a hand-over, or another turn, may have landed meanwhile. A turn refused
            // here gives back what it spent (a page turn, the person's message).
            if (workerHeld()) { await verdict.refund(); answer({ error: WORKER_RUN_REFUSED }); return; }
            if (running()) { await verdict.refund(); answer({ error: RUNNING }); return; }
            // The page's context is the worker's to write, from the browser's facts (B1): whatever context the page wrote
            // into its prompt is the site's, shown on the card as its instructions, and a `pageContext` it sent is replaced.
            // Written after the card's snapshot, since the time in it changes every turn.
            p.pageContext = undefined;
            if (p.env !== false) {
                // A covered tab (privacy mode, gate 6) reads as no page: neither its URL nor its title reaches the prompt.
                const covered = await tabCovered(tabId);
                const title = covered ? undefined : (await tabNow(tabId))?.title;
                p.pageContext = workerPageContext(covered ? "" : p.pageUrl ?? sender.url ?? "", title);
            }
            if (verdict.first) await forgetVars(p.runId);   // a new run starts with no `ml.vars`, whatever an earlier one left under this id
            if (startCancelled()) { answer(cancelledStart()); return; }
            // The person's turn runs at the budget they chose (or the approved one), never at one the page named.
            if (verdict.person && verdict.budget) p.maxSteps = verdict.budget;
            // A later turn's history is the worker's, never the page's copy (Q4): what this run said and was told is what
            // the person allowed it, and a page could otherwise hand it a conversation it never had. None held (the worker
            // restarted between turns) is an empty one, which still continues the session rather than restarting it.
            const held = verdict.first ? undefined : bgRuns.get(p.runId);
            const history = verdict.first ? undefined : (held?.messages ?? []);
            // Its steps start after every step the run has taken: a page answered an error for its last turn never advanced
            // the bases it sends, and a call numbered over an earlier one would replace it, its pointer id included.
            p.stepBase = Math.max(Number(p.stepBase) || 0, held?.p.stepBase ?? 0);
            p.seqBase = Math.max(Number(p.seqBase) || 0, held?.p.seqBase ?? 0);
            // Who built it, from the browser's stamp, once: the person's later messages reach a page only there.
            await notePageBuilt(p.runId, tabId, origin, "run");
            await hostScrubbed({ ...message, payload: { ...p, resumeMessages: history } }, { origin, person: verdict.person, first: verdict.first, docId, ...(verdict.pagePrefix ? { pagePrefix: verdict.pagePrefix } : {}) }, verdict.refund);
        }, (e) => answer({ error: (e as Error)?.message || String(e) }));
    }).catch((e) => answer({ error: (e as Error)?.message || String(e) }));
}

/** The builtin tools whose factories set `requiresApproval`: the worker mints grants or consents for their calls, or
 *  acts for them with privileges (a debugger click), so a page's descriptor cannot take them off the gate. Read from the
 *  tool registry (`gated`); a site tool that takes one of these names is gated too. */
export const GATED_TOOL_NAMES: ReadonlySet<string> = GATED_BUILTINS;

/**
 * The keys a page's START_RUN may not set, at the payload's top level and inside its `rebuild` alike: the person's
 * fields and the sender's (`pageStartPayload`). One list for both levels, so a key added here is stripped at each.
 */
export const PAGE_STRIPPED_KEYS = ["builtBy", "display", "files", "deletedFiles", "sends", "origin", "pageOrigin", "pageUrl", "inputScrubbed", "shell", "noTabTold", "nsToldAt", "startedBy", "functionSurface", "pageTools", "pageToolsShown", "pageToolsDropped"] as const;

/**
 * A shallow copy of `o` without any of `PAGE_STRIPPED_KEYS`.
 * @param o a page's payload, or its `rebuild`
 * @returns the copy
 */
function withoutPersonFields<T extends object>(o: T): T {
    const copy = { ...o } as Record<string, unknown>;
    for (const k of PAGE_STRIPPED_KEYS) delete copy[k];
    return copy as T;
}

/**
 * A page's START_RUN payload as the worker may trust it. A page's payload may ask for MORE gating, never less.
 * - Removed, the worker's to set, at the top level and inside `rebuild` alike (`PAGE_STRIPPED_KEYS`): `builtBy`, `display`, `files` (pointers naming value-store rows), `deletedFiles`, `sends`,
 *   `inputScrubbed` (a page's claim would spare a stored session's raw user turns the scrub on resume), `shell`,
 *   `noTabTold` (a page's claim would keep the no-tab note from its model), `nsToldAt` (a page's claim would keep a namespace loss from its model), `startedBy` (a page's claim would make its
 *   run read as the person's, `runStartedBy`), `functionSurface` (a page's claim would read as a run the worker assembled with the function surface on), `pageTools` and `pageToolsShown` (a page's claim would stand for what a tab offered a person's run) and `origin` (the PromptOrigin: a page could stamp its prompt as typed on an extension surface). Only the worker's own `hostRun` call
 *   (sw-run-start.ts) marks a run worker-built, and `makeWorkerRun` hands one over; a page's claim would give its run the
 *   worker's tool routing, grants, vision and answer, and lock the run as the person's.
 * - Removed from `tools`: `propose_policy`, which only a run the worker built offers (a page's run asking the person for
 *   policies would be the page writing the rules its own calls are judged by).
 * - Replaced by the sender's, as the browser stamped it (what the origin gate read): `pageOrigin` seeds the run's
 *   consented origins and `pageUrl` is "the page you are on", so a page naming another site would get navigations and
 *   reads there without a gate. Absent when the sender has none.
 * - Bounded: `maxSteps` goes through `stepBudget`, as on RESUME_RUN. By the worker's config: `autoApprovePython`, `autoApproveReadonly`,
 *   `autoApproveSelfSource` and `selfIntrospection` hold only when the config allows them too (the retired
 *   `autoApproveSameOriginAuth` is dropped); and a tool named in
 *   `GATED_TOOL_NAMES`, or a server tool (`remote`), always `requiresApproval`.
 * @param payload what the page sent
 * @param sender the message's sender
 * @param cfg the worker's config, read as the worker-built path reads it
 * @returns a copy; anything that is not an object, as it came
 */
export function pageStartPayload(payload: unknown, sender: chrome.runtime.MessageSender, cfg: Pick<MlConfig, "autoApprovePython" | "autoApproveReadonly" | "autoApproveSelfSource" | "selfIntrospection">): unknown {
    if (!payload || typeof payload !== "object") return payload;
    const rest = withoutPersonFields(payload as StartRunPayload);
    // The budget RESUME_RUN honours, so a page cannot ask for an unbounded run; an invalid one is no budget, and the loop's default applies.
    const budget = stepBudget(rest.maxSteps);
    if (budget) rest.maxSteps = budget; else delete (rest as { maxSteps?: number }).maxSteps;
    if (rest.rebuild && typeof rest.rebuild === "object") rest.rebuild = withoutPersonFields(rest.rebuild);
    rest.autoApprovePython = !!rest.autoApprovePython && !!cfg.autoApprovePython;
    rest.autoApproveReadonly = !!rest.autoApproveReadonly && !!cfg.autoApproveReadonly;
    delete (rest as { autoApproveSameOriginAuth?: unknown }).autoApproveSameOriginAuth;
    rest.autoApproveSelfSource = !!rest.autoApproveSelfSource && !!cfg.autoApproveSelfSource;
    // Absent is on, for the page's payload as for the config (an older stored config).
    rest.selfIntrospection = rest.selfIntrospection !== false && cfg.selfIntrospection !== false;
    // propose_policy, propose_manifest and propose_files_rule are the worker's to offer: a page naming one would turn its
    // own run into a way to ask for policies, manifests or hiding rules.
    if (Array.isArray(rest.tools)) rest.tools = rest.tools.filter((t) => !(t && typeof t === "object" && WORKER_ONLY_TOOLS.has(t.name)));
    // And a site's own tool named like a builtin a page-built run cannot use (compile_view): dropped, not offered to refuse.
    if (Array.isArray(rest.tools)) rest.tools = rest.tools.filter((t) => !(t && typeof t === "object" && PAGE_RUN_UNUSABLE_BUILTINS.has(t.name)));
    if (Array.isArray(rest.tools)) rest.tools = rest.tools.map((t) => (t && typeof t === "object" && (GATED_TOOL_NAMES.has(t.name) || t.remote) ? { ...t, requiresApproval: true } : t));
    const url = sender.url ?? sender.tab?.url;
    const g = grantableOrigin({ origin: sender.origin, url, frameId: sender.frameId });
    if (!("origin" in g)) return rest;
    return { ...rest, pageOrigin: g.origin, ...(url && originOf(url) === g.origin ? { pageUrl: url } : {}) };
}

/**
 * A START_RUN or RESUME_RUN's input, scrubbed where it becomes a turn (ruling 39, SECRET_HANDLES.md): the task, and a
 * start's page context and display. A site's turn gets the bare `[REDACTED]`; a page's text folded ahead of the
 * person's (`pagePrefix`) is scrubbed apart from the person's words, so `hostTurn` still finds where the person's begin.
 * An extension page's `scrubInput: false` sends it as it is, and its `asIs` tokens the values they name; a page's do not.
 * @param message the message as the start path would host it
 * @param site the site's turn, when a page sent it
 * @returns the message and the site's turn to host, and the note the model reads after the task
 * @throws {TurnUnreadable} the registered secrets could not be read (ruling 44)
 */
async function scrubTurnInput(message: any, site?: SiteTurn): Promise<{ message: any; site?: SiteTurn; note: string }> {
    const payload = message?.payload;
    if (!payload || typeof payload !== "object" || typeof payload.task !== "string") return { message, site, note: "" };
    const sc = await forTurn({ site: !!site, off: !site && payload.scrubInput === false, ...(!site && Array.isArray(payload.asIs) ? { asIs: payload.asIs } : {}) });
    const prefix = site?.pagePrefix;
    let task: string, pagePrefix = prefix;
    if (prefix && payload.task.startsWith(`${prefix}\n\n`)) {
        pagePrefix = sc.text(prefix);
        task = `${pagePrefix}\n\n${sc.text(payload.task.slice(prefix.length + 2))}`;
    } else task = sc.text(payload.task);
    const next = { ...payload, task,
        ...(typeof payload.pageContext === "string" ? { pageContext: sc.text(payload.pageContext) } : {}),
        ...(payload.display && typeof payload.display === "object" ? { display: withAsIs(sc.deep(payload.display), sc) } : {}) };
    delete next.asIs;
    return { message: { ...message, payload: next }, site: site && pagePrefix !== prefix ? { ...site, pagePrefix } : site, note: sc.note() };
}

/** What a turn a SITE sent carries into `hostRun`: the site's origin, whether this turn is the person's own (a message
 *  they sent through the extension that the page relayed, `notePersonTurn`), whether it is the run's first, and the
 *  document that sent it. */
export interface SiteTurn { origin: string; person: boolean; first: boolean; docId?: string; /** the page's own text folded ahead of the person's (an idle `say()`), which stays the page's */ pagePrefix?: string }

/**
 * The site an answered page may be handed an EARLIER turn's cited output for, judged as the answer goes out: approved now, its tab not covered, and the run still its own.
 * @param sender the browser's facts about the page that started the turn
 * @param runId the run
 * @returns the origin, or null for an extension page and a page that may have none
 */
async function earlierRendersSite(sender: chrome.runtime.MessageSender, runId: unknown): Promise<string | null> {
    if (isExtensionSender(sender) || typeof runId !== "string") return null;
    const g = grantableOrigin({ origin: sender.origin, url: sender.url ?? sender.tab?.url, frameId: sender.frameId });
    if ("refused" in g || await pageRefusal("RESUME_RUN", sender) || await agentRefusal("RESUME_RUN", sender)) return null;
    return await pageMayClaim(runId, g.origin) ? g.origin : null;
}

/** Host a START_RUN / RESUME_RUN on `tabId`: the body of `startBackgroundRun`, callable by the worker itself for a run
 *  it built (sw-run-start.ts), where there is no sender. `sendResponse` fires once the whole run finishes. `turnOrigin`
 *  is where a resumed turn's message was typed, and `turnImages` the images it carries: arguments rather than payload
 *  fields, because a page's RESUME_RUN reaches here unfiltered and must not stamp its message as typed somewhere else.
 *  `inputNote` is the line the model reads after the turn's task when registered secrets were taken out of it (`forTurn`,
 *  ruling 39): the caller scrubbed the task, and the transcript shows it without the line. `askerSite` is asked when the
 *  turn ends, for the site that may be handed an earlier turn's cited output; absent, none is. */
export function hostRun(message: any, tabId: number, sendResponse: TurnAnswer, turnOrigin?: import("../contract/contract-run").PromptOrigin, site?: SiteTurn, turnImages?: string[], inputNote?: string, askerSite?: () => Promise<string | null>): void {
    // Whatever the turn's setup throws is answered, never left unhandled with the page waiting on it. What the setup had
    // registered by then is undone inside `hostTurn`, which alone knows how far it got.
    let answered = false;
    const once: TurnAnswer = (r, onWithheld) => { if (answered) return; answered = true; sendResponse(r, onWithheld); };
    try { hostTurn(message, tabId, once, turnOrigin, site, turnImages, inputNote, askerSite); } catch (e) { once({ error: (e as Error)?.message || String(e) }); }
}

/** Answers a turn's caller. `onWithheld` runs just before a page is given a refusal in the answer's place (sw-answer-gate.ts). */
type TurnAnswer = (r: any, onWithheld?: (refusal: string) => unknown) => void;

/** The body of `hostRun`: one turn of one run, from its registrations to its answer. */
function hostTurn(message: any, tabId: number, sendResponse: TurnAnswer, turnOrigin?: import("../contract/contract-run").PromptOrigin, site?: SiteTurn, turnImages?: string[], inputNote?: string, askerSite?: () => Promise<string | null>): void {
    // Design A: run an ml.agent loop HERE (extension origin), delegating each tool back to the page
    // (RUN_TOOL_IN_PAGE) and gating approval through the sidebar. Whoever built the run (the page for a console
    // ml.agent, the worker for a run the user started) registered the live builtin tools in the page under runId;
    // we hold only serializable descriptors.
    // RESUME continues a stored run: reuse its original StartRunPayload (deps rebuild from it) + its
    // accumulated history, overriding only the task with the follow-up. Only the owning tab may resume.
    let p: StartRunPayload;
    let resumeMessages: NeutralMessage[] | undefined;
    let priorSub: import("../contract").SubcallUsage | undefined;   // a resumed session's accumulated sub-call spend
    let turnUsages: UsageSample[] = [];             // each model call of this turn, stored with the run; a turn cut by an eviction goes on from its own
    let resumeOriginalTask: string | undefined;   // the run's ORIGINAL task (rp.task is the follow-up; empty on an auto-resume)
    let unsentFrom: string | undefined;           // a resume that runs a site's unsent turn again: the site, whose words the task is
    let cutRepair: CutRepair | undefined;           // a resume's repair of a history cut mid-step (cut-call.ts)
    let cutAt: InFlightCall | undefined;            // the call the snapshot named in flight, as the session's events number it
    let capRaised = false;                        // this resume changed the step budget → say so, since no start event will
    if (message.type === "RESUME_RUN") {
        const rp = message.payload as ResumeRunPayload;
        const stored = bgRuns.get(rp.runId);
        if (!stored) { sendResponse({ error: `No resumable run "${rp.runId}" in the background: it may have been evicted; start a new run.` }); return; }
        if (stored.tabId !== tabId) { sendResponse({ error: `Run "${rp.runId}" belongs to another tab.` }); return; }
        // A budget the person chose overrides the stored one, and because it goes into `p` it is what gets stored
        // again below: raising a cap STICKS. Bounded the same way the loop is, so a bad number from a page cannot
        // ask the worker for an unbounded run.
        const budget = stepBudget(rp.maxSteps);
        // The first turn's images were that turn's (a page's, for a run a site started), and a resumed turn that carried
        // them again would show the model the same pictures as this turn's, unlabelled. This turn's own are the
        // worker's argument, routed for the run's vision (`routeTurnImages`), never a field a page's RESUME_RUN sets.
        // A snapshot with no history is a turn that never reached a request (or one an older build stored before its first
        // reply): the worker's own resume, when it brings no message, runs that turn again from its task and its images. Not
        // one a page relayed (`site`): the stored task would be told as what that page, or the person in it, says now.
        const unsent = !site && !stored.messages.length && !rp.task && !turnImages?.length;
        if (unsent) unsentFrom = runOriginOf(rp.runId);
        p = { ...stored.p, task: unsent ? stored.p.task : rp.task, images: unsent ? stored.p.images : turnImages?.length ? turnImages : undefined, ...(budget ? { maxSteps: budget } : {}), ...(turnOrigin ? { origin: turnOrigin } : {}) };
        capRaised = budget != null && budget !== stored.p.maxSteps;
        resumeOriginalTask = stored.p.task;
        // A run cut mid-step (an eviction, a restart) resumes with its history repaired: the call it was on gets the resume's
        // result, the calls after it are left out of what the model is sent (cut-call.ts). The snapshot's in-flight mark is
        // used once: the turn-start snapshot below stores the repaired history without it, and a repaired call has its result.
        cutAt = isInFlightCall(stored.inFlight) ? stored.inFlight : undefined;
        cutRepair = repairCut(stored.messages, cutAt);
        resumeMessages = cutRepair.messages;
        priorSub = stored.sub;
        if (resurrectedRuns.has(rp.runId)) turnUsages = carriedUsages(stored);
    } else {
        p = message.payload as StartRunPayload;
        // A createAgent handle sends its prior history (control.messages) so the background CONTINUES
        // it — the page stays authoritative across turns, and the updated history rides back below.
        resumeMessages = p.resumeMessages;
        // A handle's 2nd+ turn re-enters via START_RUN (NOT RESUME_RUN), so seed the sub-call tally from
        // the stored run too — else subTally resets to 0 each turn and chat_metadata reports "none" on a
        // continued turn even after prior turns spent thousands (the UI chip hid this: it reads the last
        // non-empty step, which still holds the prior turn's total). First turn → no stored run → 0.
        priorSub = bgRuns.get(p.runId)?.sub;
    }
    const runId = p.runId;
    // One turn per run id: a second start that raced through the same pre-hostRun awaits must not replace the
    // live controller (whichever settled first would be unregistered by the other, leaving it running with no
    // Stop). Same tick as the controller write below, so nothing can interleave between this check and that write.
    if (runControllers.has(runId)) {
        sendResponse({ error: `Run "${String(runId)}" is already running: wait for its turn to end, or cancel it.` });
        return;
    }
    // A start the person cancelled while it was still in its pre-hostRun awaits must not reach the loop. Checked
    // here as well as in `startBackgroundRun`: a worker-built start (`startUserRun`) and a chat-page resume come
    // straight to this function, and a cancel can land in their awaits too.
    const startingSet = startingControllers.get(runId);
    const cancelledEntry = startingSet ? [...startingSet].find((e) => e.ctl.signal.aborted) : undefined;
    if (cancelledEntry) {
        for (const e of startingSet ?? []) endStart(runId, e.ctl);
        sendResponse({ data: { cancelled: true, summary: "cancelled before the run started" } });
        return;
    }
    // A turn a site sent reaches the model marked as the site's, never as the person's (Q2a); the transcript shows the
    // site's words with its name instead. A turn the person sent through the extension, which the page only relayed, is
    // theirs (`site.person`).
    // A turn of images alone is the page's too: its marker is what tells the model whose pictures they are.
    const framedTask = site && site.person && site.pagePrefix ? `${pageTurnText(site.origin, site.pagePrefix)}\n\n${p.task.slice(site.pagePrefix.length + 2)}`
        : site && !site.person && (p.task || p.images?.length) ? pageTurnText(site.origin, p.task || "")
        : unsentFrom ? pageTurnText(unsentFrom, p.task || "") : p.task;
    // The line saying registered secrets were taken out of the task, which the model reads and the bubble does not show.
    const modelTask = inputNote ? `${framedTask}${inputNote}` : framedTask;
    // A history stored before the input scrub (ruling 39) holds the person's turns raw: they are scrubbed on the way to the
    // model, once, and the run is marked so a later resume leaves them (a turn sent with `scrubInput: false` stays as sent).
    // A handle's next turn re-enters via START_RUN with its history: the stored run says whether that history was scrubbed.
    const rescrubUsers = !!resumeMessages?.length && !(p.inputScrubbed ?? bgRuns.get(runId)?.p.inputScrubbed);
    p = { ...p, inputScrubbed: true };
    // A run switched to another model (`session.model`) keeps it, whoever starts its next turn: a handle sends the
    // model it was built with, and a stored snapshot may predate the switch.
    const switched = runModelFor(runId);
    if (switched) p = { ...p, model: switched };
    /** The model for THIS call: a switch made while the loop runs takes effect at its next step. */
    const modelNow = (): string | null => runModelFor(runId) ?? p.model;
    const stepBase = p.stepBase || 0, seqBase = p.seqBase || 0;   // offsets for a handle's continued turns
    let runMaxStep = 0, runMaxSeq = 0;   // this run's max step/seq (raw) → returned so the page advances its bases
    // The session's DELEGATED vision sub-call spend, summed from each delegated tool's envelope delta (the
    // page meters it in bus.ts; the SW can't read that, so each call reports its own). Feeds chat_metadata
    // + the UI "+N sub" chip on the background path, matching the page loop. CUMULATIVE across the session:
    // seeded from the resumed run's stored tally (a per-turn reset would make chat_metadata report "none"
    // on a turn that hadn't yet made a sub-call, even after prior turns spent thousands), persisted below.
    // A spend no step reports counts too (a detached call's, or one that comes after the turn has ended): in the run's live
    // turn, else in the held and the stored run
    // (`lateSpend`).
    const subTally = openTally(runId, priorSub, (spent, total) => lateSpend(runId, tabId, spent, total));
    const addSub = subTally.add, snapSub = subTally.snap;
    // Serialized visuals of `answer`-designated elements (data URLs), accumulated from each delegated
    // answer envelope → attached to the run's result + agent-result for the HUD completion card.
    const runAnswerMedia: import("../contract").AnswerMedia[] = [];
    // Every tool send that names a tool goes through here. A run the worker built (sw-run-start.ts) runs its REMOTE tools
    // and the builtins that never read the page itself (sw-local-tools.ts, worker-tools.ts); everything else, and every
    // run a page built, goes to the page as before.
    /** Replay what a page-side script changed in the worker's answer set; a report it refuses is logged, never applied. */
    const replayOps = async (ops: unknown): Promise<void> => {
        const refused = await applyAnswerOps(runId, ops, turnStopped);
        if (refused && !turnStopped()) recordRunLog(runId, { level: "warn", subsystem: "routing", kind: "answer-ops-refused", reason: maskedReason(refused), detail: {} });
    };
    /** Whether this run's vision is the worker's: it built the run, or was handed it (`makeWorkerRun`), even mid-turn.
     *  Its verifies are taken here, and a page's envelope cannot carry a picture, a reply or a spend into it. A run handed
     *  over during its first turn is not in `bgRuns` yet, so `isWorkerRun` misses it; its rebuild record says so. */
    const workerVision = (): boolean => p.builtBy === "worker" || isWorkerRun(runId) || runRebuilds.get(runId)?.builtBy === "worker";
    /** A page's answer, or a page text the worker folds into a call's answer, held to what the worker takes from a page it
     *  reads itself (pageRead's caps, page-answer-caps.ts): its renders on every kind of run (a render becomes the step's
     *  pointer), its text clipped for the model only while the worker holds the run (`byWorker()` when the answer is in).
     *  Each cut is a `page`/`answer-capped` record in the run's execution log. Declared before `byWorker`, read after. */
    const fromPage = async <T>(env: T, tool: string, args: Record<string, unknown> | undefined): Promise<T> => {
        // The text clip cuts off any value it would split (`cutSnapshot`), as the step's hook will match it (`readFromPage`);
        // the hook masks what is kept and records it.
        const mine = byWorker();
        return capPageAnswer(env, tool, args, (c) => recordRunLog(runId, { level: "warn", subsystem: "page", kind: "answer-capped", reason: c.what,
            detail: { tool, slot: c.slot, field: c.field, from: c.from, to: c.to } }), mine, mine ? await cutSnapshot(readFromPage(tool)) ?? undefined : undefined);
    };
    /** Whether a call's result was read from the page, so its registered values also take the whitespace-tolerant match:
     *  a tool of realm "page" or the site's own (`pageRealm`), sent to a tab (a no-tab exec runs in the worker), and not
     *  a server tool (`remote`, another runtime). Read at the call: the run's tab can change. */
    const readFromPage = (name: string): boolean => pageRealm(name) && !isNoTab(tabId) && !p.tools.some((t) => t.name === name && !!t.remote);
    /** Whether the worker drives this run NOW: it built it, or was handed it, during this turn included (a navigation onto
     *  a site that may not use window.ml, nav-handover.ts; a person's message from such a site, `userRunAction`). Read at
     *  each decision, never from `p`, which is the turn's start payload: everything the worker does for a run it built
     *  (its tools in the worker, the run's grants, its answer set, an isolated exec) applies from the hand-over on. */
    const byWorker = workerVision;
    /** Whether a turn its page started (`p` says the page built the run) is the worker's now: whoever waits on this turn's
     *  answer is that page, which lost the run at the hand-over. */
    const handedThisTurn = (): boolean => p.builtBy !== "worker" && byWorker();
    /** Whether this run may ask the person for a policy (`propose_policy`): one the worker BUILT, whose tools offer it. A
     *  page's run never does (`pageStartPayload`), nor one handed to the worker: within the turn of its hand-over `p` is
     *  still the page's, and after it the stored copy has the tool stripped (`markWorkerRun`). */
    const offersProposals = (): boolean => p.builtBy === "worker" && byWorker() && runsInWorker(p, "propose_policy");
    /** Each `propose_policy` call's `setting` measures, from its precheck to its card: keyed by the call's own arguments
     *  object, so a second call with the same rule is measured again over fresh samples. */
    const settingMeasures = new WeakMap<object, (SettingBreadth | undefined)[]>(); // state: plumbing
    /** The run's messages as the loop holds them, or none. */
    const runMessages = (): readonly import("../contract").NeutralMessage[] => {
        try { return contextByRun.get(runId)?.().messages ?? bgRuns.get(runId)?.messages ?? []; } catch { return []; }
    };
    /** Whether this run may ask the person to store a program manifest (`propose_manifest`): one the worker built, whose
     *  tools offer it (the settings turned ml.sh on when it started). Whether the host answers is the check's. */
    const offersManifests = (): boolean => p.builtBy === "worker" && byWorker() && runsInWorker(p, "propose_manifest");
    /** Whether this run may ask the person to hide or show files (`propose_files_rule`): one the worker built, whose tools
     *  offer it (the settings turned ml.sh on when it started). */
    const offersFilesRules = (): boolean => p.builtBy === "worker" && byWorker() && runsInWorker(p, "propose_files_rule");
    /** Whether this run may ask the person to install a Python package (`python_install`): one the worker built, whose
     *  tools offer it (`OFFER_PYTHON_INSTALL`, sw-run-start.ts). */
    const offersInstall = (): boolean => p.builtBy === "worker" && byWorker() && runsInWorker(p, "python_install");
    /** What makes this run's `ml.current` in the worker, for a survey and an isolated exec alike, or undefined where it has
     *  none: a run a page built (`readsCurrent`), or `selfIntrospection` off. */
    const currentSource = (): ReturnType<typeof contextByRun.get> =>
        readsCurrent(p) && p.selfIntrospection !== false ? contextByRun.get(runId) : undefined;
    /** Whether the run's payload holds a tool by that name. */
    const holdsTool = (name: string): boolean => p.tools.some((t) => t.name === name);
    /** The refusal of an exec whose script names `ml.current` in a run that has none, or null. Said before any page leg or
     *  card: approved, such a script could only fail. */
    const noCurrentRefusal = (js: unknown): string | null =>
        !readsCurrent(p) && typeof js === "string" && execNames(js).current ? `Error: ${noCurrentText(holdsTool)}` : null;
    /** Whether this run may ask to change a setting (`change_setting`): one the worker built, whose tools offer it. */
    const offersSetting = (): boolean => p.builtBy === "worker" && byWorker() && runsInWorker(p, "change_setting");
    /** `p` as the run is stored for a later turn or a worker restart: a run handed to the worker during this turn
     *  (`makeWorkerRun`) stays the worker's. `p` is the turn's start payload, written before the hand-over, and storing
     *  it as it is would give the run back to the page that built it, whose RESUME_RUN would then be honoured. Its tools
     *  lose `propose_policy` as `markWorkerRun`'s copy does, or this write would put it back. */
    const storedP = (): StartRunPayload => {
        const q: StartRunPayload = p.builtBy !== "worker" && isWorkerRun(runId)
            ? { ...p, builtBy: "worker", tools: withoutWorkerOnly(p.tools), ...(p.rebuild ? { rebuild: { ...p.rebuild, builtBy: "worker" } } : {}) } : p;
        // A Python loss a cell of THIS turn told the run (`nsToldAt`, sw-python.ts `told`) is on the held snapshot, not on the turn's start payload.
        const told = bgRuns.get(runId)?.p.nsToldAt;
        return told !== undefined && told !== q.nsToldAt ? { ...q, nsToldAt: told } : q;
    };
    /** `storedP()` with its step and seq bases past every step and seq this turn has emitted so far: what a later turn starts
     *  from, whether that is the next turn or this one resurrected after an eviction. A snapshot written mid-turn with the
     *  turn-start bases would have a resurrected turn number its steps over the cut turn's, and the reducer patches by seq. */
    const reachedP = (): StartRunPayload => ({ ...storedP(), stepBase: stepBase + runMaxStep, seqBase: seqBase + runMaxSeq });
    let lastSnap: Parameters<typeof persistRun>[1] | undefined;   // state: plumbing — the snapshot this turn stored last, which a drop of the run's page tools is written onto
    const checkpointRun = (snap: Parameters<typeof persistRun>[1]): ReturnType<typeof persistRun> => persistRun(runId, lastSnap = snap);
    /** The last snapshot again, without the page tools the run just lost: a worker evicted before the next step does not give them back.
     *  Its files are the turn's as they are NOW: one the person deleted since that snapshot does not come back. */
    const storeDrop = (): void => {
        if (!lastSnap) return;
        const { pageTools: _gone, files: _then, deletedFiles: _before, ...kept } = lastSnap.p;
        const dropped = pageToolsDropOf(runId);
        void checkpointRun({ ...lastSnap, p: { ...kept, ...(p.files ? { files: p.files } : {}), ...(p.deletedFiles ? { deletedFiles: p.deletedFiles } : {}), ...(dropped ? { pageToolsDropped: dropped } : {}) } });
    };
    // Privacy mode (gate 6): a covered tab has no URL here, so nothing resolved against it reaches a result or a fetch.
    const tabUrlNow = (): string => pageUrlShown(runId, tabId, p.pageUrl);
    /** Whether a call's In is drawn by the worker's own copy of the tool, or there is no page to ask. */
    const drawnHere = (name: string): boolean => (byWorker() && runsInWorker(p, name)) || (name === "navigate" && isNoTab(tabId));   // a navigate from no tab opens one: no-tab-nav.ts draws it
    /** The In of a call the page runs, from the call's own arguments (call-card.ts). */
    const cardOf = (name: string, args: Record<string, unknown>): import("../contract").RenderDescriptor =>
        callCard(name, args, { tabUrl: tabUrlNow() || undefined, server: p.tools.find((t) => t.name === name)?.remote?.toolId });
    /** `url` as the browser resolves it on the page the run's tab is on now: the one rule the navigate and fetch_url gates
     *  judge an origin by. A scheme-relative URL takes the page's scheme, and https only when there is no page. Throws on
     *  one that cannot be read. */
    const onPageUrl = (url: string): URL => { const here = tabUrlNow() || undefined; return new URL(url.startsWith("//") && !here ? "https:" + url : url, here); };
    /** A fetch URL as the fetch is judged: a relative one resolved against the page the run is on (`fetchTarget`), since the
     *  choke point's consents, policies and exec literals are all keyed by the resolved URL. One that cannot resolve stays as
     *  spelled, since the call is refused anyway. */
    const fetchJudgedAs = (spelled: string): string => { const t = fetchTarget(spelled, tabUrlNow()); return "url" in t ? t.url : spelled; };
    /** A fetch's facts as the fetch is judged (`fetchJudgedAs`), keeping the spelling a policy written before canonical URLs may name. */
    const fetchJudgedFacts = (spelled: string, o: { credentials?: boolean; rendered?: boolean } = {}): ReturnType<typeof fetchFacts> => fetchFacts(fetchJudgedAs(spelled), { ...o, spelled });
    /** The page's precheck answer for a click or a type, from `actPolicy` to the precheck that follows it in the same call. */
    const precheckOnce = new Map<string, Partial<import("../contract").PageToolEnvelope> | null>();   // state: plumbing — one call's precheck, between the two steps that read it
    const actKey = (tool: string, a: unknown): string => `${tool}\0${JSON.stringify(a)}`;
    /** What the model reads when a click follows a link a policy denies, or undefined: the describe layer of the arrival rule. */
    const clickLinkRefusal = (href: unknown): string | undefined => {
        if (typeof href !== "string") return undefined;
        const j = judgeCall(runId, "fetch", navigateFacts(href));
        const v = arrivalVerdict(href, j);
        if (v.kind !== "deny" || !j.by || j.by === "builtin") return undefined;
        recordRunLog(runId, { subsystem: "policy", kind: "deny", detail: { policy: j.by.id, label: saidLabel(j.by.label), scope: j.by.scope, ...judgedNow(j), tool: "click", url: v.url } });
        return clickDeniedText(v);
    };
    /** What the policies say of a click or a type (the `act` consumer, docs/spec/POLICIES.md), judged on the element the page resolves for it. */
    const judgeAct = async (name: string, a: Record<string, unknown>): Promise<{ decision: "allow" | "deny" | "ask"; label: string; text?: string; now?: string } | undefined> => {
        if (name !== "click" && name !== "type") return undefined;
        const env = await sendTool({ runId, name, args: a, precheck: true }).catch(() => null) as Partial<import("../contract").PageToolEnvelope> | null;
        precheckOnce.set(actKey(name, a), env);
        if (env?.precheckFailed) return undefined;   // doomed: the gate reports why, not a policy
        // The link a click follows is judged first, as the precheck does: an `allow` on the click never lets a denied page through.
        const linkRefused = name === "click" ? clickLinkRefusal(env?.href) : undefined;
        if (linkRefused) return { decision: "deny" as const, label: "", text: linkRefused };
        const url = tabUrlNow();
        const element = env?.element ?? { tag: "", href: null, name: null };
        noteAct(runId, { url, action: name, element });
        const j = judgeCall(runId, "act", actFacts(url, name, element));
        for (const b of j.broken) recordRunLog(runId, { level: "warn", subsystem: "policy", kind: "broken", reason: maskedReason(b.reason), detail: { policy: b.policy.id, tool: name } });
        if (j.decision && j.by && j.by !== "builtin") {
            recordRunLog(runId, { subsystem: "policy", kind: j.brokenAsk ? BROKEN_POLICY_CAUSE : j.decision, detail: { policy: j.by.id, label: saidLabel(j.by.label), scope: j.by.scope, ...judgedNow(j), tool: name, url, element: element.name ?? "" } });
            return { decision: j.decision, label: saidLabel(j.by.label), ...judgedNow(j) };
        }
        // What lets an unmatched act run is named in the act default row's words (`DEFAULT_ROWS`, sw-policies.ts): add one, name it there.
        if (!j.decision && url && await senderSelfApproves({ url }).catch(() => false)) return { decision: "allow" as const, label: "this site is on the self-approval list" };
        return undefined;
    };
    /** Take a verify in the worker, pinned to `doc`, with the run's vision facts (carried in its rebuild config). */
    /** The run's vision facts for the worker's look, locate and verify: the worker's own for a run it built, a handed-over
     *  page-built run's held to what the runtime offers (run-vision.ts). Asked once per driver model. */
    let visionMemo: { model: string | null; facts: Promise<RunVision> } | null = null;
    const visionFacts = (): Promise<RunVision> => {
        const model = modelNow();
        if (!visionMemo || visionMemo.model !== model) visionMemo = { model, facts: runVision(p.rebuild, workerWroteVision(runId), model) };
        return visionMemo.facts;
    };
    /** A worker-run python_exec's `image` and `cast`, through the worker's vision over this run's tab (worker-media.ts). */
    const pyMedia = pyMediaFor(runId, () => tabId);
    /** Whether this run offers a tool: the hints in its results name only what it has (survey-hints.ts). */
    const offered = (name: string): boolean => p.tools.some((t) => t?.name === name);
    const verifyHere = async (doc: string | null | undefined, req: WorkerVerify, verb: string): Promise<VerifyOutcome> =>
        workerVerify(runId, tabId, doc, req, verb, { ...await visionFacts(), hasTool: offered }, tabUrlNow, { stopped: turnStopped, late: subTally.addLate });
    /** Whether a script names `ml.dynamicTools` in a run that has it: one the worker built with the function surface on,
     *  while the setting is still on (docs/spec/FUNCTION_SURFACE.md, "The setting"). The one test behind the exec's
     *  route, what its world binds and the read-only survey. A setting that cannot be read counts as on here: the script
     *  runs isolated, and each call reads the setting again. */
    const callsDynamicTools = async (js: unknown): Promise<boolean> => typeof js === "string" && namesDynamicTools(js) && p.builtBy === "worker" && p.functionSurface === true
        && await getConfig().then((c) => c.functionSurface === true, () => true);
    /** Where an approved exec of this run would go now (exec-routing.ts): the tab's site as the browser reports it, the
     *  isolation it offers, the call's `world`, and the default world (the stored setting, else the build's). */
    const execRoute = async (js: string, world: unknown): Promise<ExecRoute> => {
        const surface = await callsDynamicTools(js);
        const url = (await tabNow(tabId))?.url || tabPageUrl.get(tabId) || "";
        const cfg = await getConfig();
        return routeExec(js, await pageApproved(url), await isolationAvailable(!!cfg.cdp), { world, defaultWorld: defaultExecWorld(cfg.execDefaultWorld), surface, keptName: (await namesFor(js)).keptName });
    };
    /** The names earlier execs of this run left, as one script meets them now (docs/spec/ONE_EXECUTOR.md section 9): what
     *  it does with names, and the record without those of a page or mechanism that is gone. From the worker's own record
     *  only; a covered run's is not read, and a page-built run has none. */
    const namesFor = async (js: string): Promise<{ script: ScriptNames | null; record: NamesRecord; copies: Copies; keptName?: string }> => {
        if (!byWorker() || await runCovered(runId, tabId)) return { script: null, record: emptyRecord(), copies: {} };
        const script = scriptNames(execSource(js, true).code);
        let record = await jsNames(runId);
        if (record.world) {
            const documentId = await documentOn(tabId), iso = await isolationAvailable(!!(await getConfig()).cdp);
            // With no mechanism now, the names are where they were and the route says why they cannot be read.
            const how = iso.userScripts ? "userScripts" as const : iso.cdp ? "cdp" as const : record.world.how;
            if (documentId) record = await changeJsNames(runId, (r) => (turnStopped() ? r : settleNames(r, { documentId, how })));
        }
        const keptName = keptNameIn(script, record), copies = await jsNameCopies(runId);
        return { script, record, copies, ...(keptName !== undefined ? { keptName } : {}) };
    };
    /** The lines an exec about to run is told of names that went; each is told once. */
    const lostLines = async (script: ScriptNames | null): Promise<string[]> => {
        let lines: string[] = [];
        await changeJsNames(runId, (r) => {
            if (turnStopped()) return r;   // nobody reads this call's lines: the next exec is told
            const t = tellLost(r, script);
            lines = t.lines;
            return t.record;
        });
        return lines;
    };
    /** Copies as they came from a script's world, rebuilt, with every registered secret in them faked as a read's is. One
     *  that is no copy, or any when the secrets cannot be read, is left out. */
    const checkedCopies = async (raw: Iterable<readonly [string, unknown]>): Promise<[string, NameCopy][]> => {
        const forms = await sessionFakeForms(runId).catch(() => null), out: [string, NameCopy][] = [];
        if (forms) for (const [name, c] of raw) { const copy = checkCopy(c, forms.length ? (t) => fakeValue(t, forms, false) : undefined); if (copy) out.push([name, copy]); }
        return out;
    };
    /**
     * Keep what an answered survey left, and say what it could not.
     * @param n the script and its names (`namesFor`)
     * @param left what it left, unchecked
     * @param step the call's step
     * @param place the page it ran in; undefined in the worker
     * @returns the lines its result ends with
     */
    const keepSurveyNames = async (n: { script: ScriptNames | null; record: NamesRecord }, left: SurveyLeft | undefined, step: number | null, place?: string): Promise<string[]> => {
        const script = n.script;
        const lost = await lostLines(script);
        // Asked again: the tab may have been covered while it ran.
        if (!script || !left || await runCovered(runId, tabId)) return lost;
        const put: SurveyLeft["put"] = Object.assign(Object.create(null), Object.fromEntries(await checkedCopies(Object.entries(left.put))));
        const not: SurveyLeft["not"] = Object.assign(Object.create(null), left.not);
        for (const name of Object.keys(left.put)) if (!(name in put)) not[name] = "kind";
        const reach = surveyReach(script, n.record).leaves(place);
        let room = "", wrote = false;
        await changeJsNames(runId, (r, copies) => {
            // guards: a call that was stopped writes nothing after its stop. This check and the write are in one synchronous
            // section (`changeJsNames` awaits nothing between them), so no stop lands between the two.
            if (turnStopped()) return r;
            wrote = true;
            const done = afterSurvey(r, script, { put, not, deleted: left.deleted }, { step, reach }, copies);
            room = notKeptLine(done.full, done.large);
            return done.record;
        });
        if (wrote) void touchJsNames(runId);
        return [...lost, room].filter(Boolean);
    };
    // The envelopes the worker made itself, by running the tool here (runLocalTool). Only these may name a stored text
    // body (`textValue`): a page's answer is deserialized, so it can never be one of them, and a copy made on the way
    // (a verify's) is not one either, which fails closed. state: plumbing
    const workerEnvelopes = new WeakSet<object>();
    /** Whether an approved policy of the person's (proposed or person, never a builtin) allows a navigate to `url`. */
    const personAllowsNav = (url: string): boolean => {
        let dest: URL | undefined;
        try { dest = onPageUrl(url); } catch { return false; }
        const j = judgeCall(runId, "fetch", navigateFacts(dest.href));
        return j.decision === "allow" && !!j.by && j.by !== "builtin" && (j.by.origin === "proposed" || j.by.origin === "person");
    };
    /** Whether THIS turn is stopped, for its sends: never a later turn's, whose own host has its own. */
    const turnStopped: StopCheck = () => abortCtl.signal.aborted;
    const sendTool = async (payload: { runId: string; name: string; args: Record<string, unknown>; stream?: boolean; renderOnly?: boolean; readonlyTry?: boolean; precheck?: boolean; reads?: PreRead[]; answerShape?: AnswerShapeItem[]; crossOriginWord?: true; names?: NamesToPage; survey?: string }, onStream?: (chunk: string, ts?: number) => void, documentId?: string, pageRouted = false): Promise<unknown> => {
        // A worker-built run's REMOTE tool never goes to the page, which has no such tool. If this worker does not hold
        // it (rehydrated after an eviction, or a resumed session), it is rebuilt first.
        const tabUrl = tabUrlNow;
        // An exec is routed here, so no message of any kind tells the page which world it asked for (withoutWorld).
        if (payload.name === "exec" && payload.args) payload = { ...payload, args: withoutWorld(payload.args) };
        // Nothing goes to the tab while a navigation's hand-over is undecided (nav-handover.ts): the send is routed by it.
        await handOverSettled(tabId);
        // Nor while the run is held on the page its tab holds (nav-arrival.ts): a preview, a precheck or a survey is not
        // asked of it, and a call is answered by the hold (a call reaching here past `withArrival` arrived meanwhile).
        await arrivalSettled(tabId);
        const held = arrivalHold(runId);
        if (held) {
            if (payload.renderOnly || payload.precheck || payload.readonlyTry) throw new Error("the run is held on this page");
            return { result: held.kind === "deny" ? arrivalDeniedText(held) : arrivalWaitingText(held) };
        }
        // A navigate from NO tab is the worker's (no-tab-nav.ts): its card is drawn here, and the call opens the tab the run
        // moves onto at its next step. It reached here past the gate: a card (`navNeedsConsent`), or a person's `allow` policy.
        if (isNoTab(tabId) && payload.name === "navigate") {
            if (payload.renderOnly) return { renderIn: await noTabNavRender(String(payload.args?.url ?? "")) };
            if (payload.precheck || payload.readonlyTry) throw new Error("the run has no page");
            return navigateFromNoTab(runId, String(payload.args?.url ?? ""), turnStopped);
        }
        // Nor anything at all for a run with NO tab (no-tab.ts): a page tool is answered with how the run gets a page, and
        // stays in the tool list so the model learns there is one (TABLESS_RUN.md). The worker's own tools run as ever.
        if (isNoTab(tabId) && needsPage(payload.name, payload.args, p.tools.some((t) => t.name === payload.name && !!t.remote))) {
            if (payload.renderOnly || payload.precheck || payload.readonlyTry) throw new Error("the run has no page");
            return { result: noPageText(payload.name, p.tools.some((t) => t.name === "navigate")) };
        }
        // Nor anything to a tab privacy mode covers (PRIVACY_MODE.md, gate 1): the same shape as a run with no tab, answered
        // with the fixed text. The worker's own tools run as ever. `delegateSend` decides again at the send and on the answer.
        // Judged by the run's recorded pages too (`runCovered`), so a stale tab id reaches no tab and no page.
        if (!isNoTab(tabId) && needsPage(payload.name, payload.args, p.tools.some((t) => t.name === payload.name && !!t.remote)) && await runCovered(runId, tabId)) {
            if (payload.renderOnly || payload.precheck || payload.readonlyTry) throw new PrivacyRefused("delegate");
            return { result: privacyRefusal("delegate", { tabId, runId }) };
        }
        // A call built for the page-built run, whose run is the worker's now: built again (`againIfHandedOver`).
        const handedSince = (): void => { if (pageRouted && byWorker()) throw new HandedOverMidCall(); };
        handedSince();
        // At the send itself, decided again from the lists as they are then: a send held meanwhile (a navigation's wait, a
        // tab rebuilt) must not go out on a decision made before a revoke whose storage event this worker has not acted on.
        const decidedAtSend = async (): Promise<void> => {
            if (pageRouted) await handOverSettled(tabId);
            handedSince();
            await arrivalSettled(tabId);
            if (arrivalHold(runId)) throw new Error("the tab arrived on a page this run is held on");
            // A site's run is held to its agent level as it is stored now, as it is when the lists' own event is heard: that
            // stops it, and `delegateSend` asks whether it was stopped right after this.
            if (site && !byWorker()) await dropRevoked();
        };
        // A run that may not cross origins is let cross by the person's word: THIS navigate's destination is allowed by an
        // approved policy (origin `proposed` or `person`, never a builtin), judged now, at the send (POLICIES.md, "The person's word").
        if (payload.name === "navigate" && !p.crossOrigin && !payload.renderOnly && !payload.precheck && !payload.readonlyTry && personAllowsNav(String(payload.args.url ?? ""))) payload = { ...payload, crossOriginWord: true };
        // `look` of a run whose vision is the worker's runs here (worker-look.ts), pinned to the document the tab holds
        // once any navigation settles; the page is asked geometry only. A preview it still draws (the target's label) is
        // sent the target alone, never the question. A run that does not offer `look` never gets here with a call (the
        // loop answers a name outside its toolset itself); with no vision facts, workerLook captures nothing.
        // `locate` likewise (worker-locate.ts), with the run's reader and grounding model from the worker's own copy of its
        // rebuild; its preview is sent the target alone too, never the description.
        if ((payload.name === "look" || payload.name === "locate") && workerVision()) {
            if (payload.renderOnly || payload.precheck || payload.readonlyTry) payload = { ...payload, args: lookPreviewArgs(payload.args) };
            else {
                noteLocalStep(runId, payload.name);
                // Pages of an attached document (the loop drew them, `_images`) are not on the tab: nothing to wait for.
                const pages = payload.name === "look" && Array.isArray(payload.args?._images);
                // A renderer that died while the tab navigated never re-adopts: say so now, not after the barrier's bound.
                if (!pages) { await refuseIfCrashed(tabId, { payload }); await navBarrier.whenReady(tabId); }
                const doc = pages ? null : await topDocument(tabId);
                const vision = await visionFacts();
                return payload.name === "look"
                    ? workerLook(runId, tabId, doc, payload.args, { ...vision, hasTool: offered }, tabUrl, { stopped: turnStopped, late: subTally.addLate })
                    : workerLocate(runId, tabId, doc, payload.args, { ...vision, hasTool: offered }, tabUrl, { stopped: turnStopped, late: subTally.addLate });
            }
        }
        // An attached document's drawn pages never go to the page: its run's `look` is the worker's (files are on worker-built runs only).
        if (payload.name === "look" && payload.args?._images && !payload.renderOnly && !payload.precheck && !payload.readonlyTry)
            return { result: "Error: an attached file's pages are looked at only by a run the browser started, which this one is not." };
        // To the page. The call itself of a run whose vision is the worker's is told so (its verify comes back as a
        // request), and what the page answers is held to that (`withoutPageVision`).
        const toPage = async (pin?: string): Promise<unknown> => {
            const vis = workerVision();
            const call = vis && !payload.renderOnly && !payload.precheck && !payload.readonlyTry;
            // Asked again at the send itself, after any navigation's wait: a revoke decided meanwhile keeps the call here.
            const env = await delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: call ? { ...payload, verifyInWorker: true } : payload }, pin, decidedAtSend, turnStopped);
            // Asked again on the answer: a run the person took over while the call was in flight is the worker's now.
            const seen = vis || workerVision() ? withoutPageVision(env) : env;
            // Nor a stored-value key this run may not claim: the render it rides is read by key in the sidebar.
            const held = await withHeldValuesOnly(seen, runId, runMayClaim(byWorker() ? null : pageValueSession(tabId)));
            // Nor more than the worker takes from a page it reads itself (`fromPage`).
            return await fromPage(held, payload.name, payload.args);
        };
        if (byWorker() && runsInWorker(p, payload.name)) {
            await ensureLocalTools(runId, p, tabId, tabUrl, pyMedia).catch(() => { /* answered below */ });
            const local = await runLocalTool(payload, onStream, turnStopped, subTally.addLate);
            if (local) { workerEnvelopes.add(local); return local; }
            // Nowhere else to run: a remote tool has no page side, and a worker builtin sent to the page would put what
            // it reads there and have the page send for it (site access part 5), so neither falls back to the page.
            if (p.tools.some((t) => t.name === payload.name && t.remote))
                return { result: `Error: the server tool "${payload.name}" is not available any more (the server no longer lists it).` };
            // `look` and `locate` are not built here (each call is, above): only their preview reaches this, and the page
            // draws it from the target alone (`lookPreviewArgs`).
            if (payload.name === "look" || payload.name === "locate") return toPage();
            return { result: `Error: "${payload.name}" could not be set up for this run. Try again.` };
        }
        const local = await runLocalTool(payload, onStream, turnStopped, subTally.addLate);
        if (local) { workerEnvelopes.add(local); return local; }
        return toPage(documentId);
    };
    /**
     * The page's words beside a card that is already up: asked of the page without running the call, and shown by emitting
     * the same step again while its gate still waits. The card states the call either way (call-card.ts). A line that moves
     * the card's buttons starts their hold again (docs/spec/ASYNC_CALLS.md, "The hold").
     * @param key the gate
     * @param shown the step as it was emitted
     * @param emit emits a step
     */
    const addPageWords = async (key: string, tool: string, args: Record<string, unknown>, shown: Record<string, unknown>, emit: (ev: Record<string, unknown>) => void): Promise<void> => {
        if (isNoTab(tabId) || !shown.renderIn || !asksPageWords(tool, { server: p.tools.find((t) => t.name === tool)?.remote?.toolId })) return;
        const reply = await sendTool({ runId, name: tool, args, renderOnly: true }).catch(() => null) as { renderIn?: unknown } | null;
        // Masked before the words are cut, so a cut never leaves part of a registered value, and once more after: taking
        // characters out of a word can make one whole.
        const said = reply?.renderIn ? await forStored(reply.renderIn).catch(() => undefined) : undefined;
        const card = withPageWords(shown.renderIn as import("../contract").RenderDescriptor, said);
        if (card === shown.renderIn || !pendingApprovals.has(key)) return;
        const renderIn = await forStored(card).catch(() => undefined);
        if (renderIn && pendingApprovals.has(key)) emit({ ...shown, renderIn });
    };
    const abortCtl = new AbortController();   // CANCEL_RUN aborts this → the loop resolves { cancelled }
    // This turn sent a cell to the JS sandbox: its end (and its Stop) ends the run's JS worker (sw-js-run.ts `endJsRun`).
    let jsCellRan = false, jsEnded = false;
    const endJs = (): void => { if (jsCellRan && !jsEnded) { jsEnded = true; endJsRun(runId); } };
    abortCtl.signal.addEventListener("abort", endJs, { once: true });
    // Set once this run's page navigates: the page-side caller that normally emits the lifecycle
    // agent/agent-result (overlay/devtools) is then GONE (its context died with the old document), so the
    // BACKGROUND must fan the terminal result to the destination page instead — else the run finishes but
    // no surface ever learns it did (the observer/HUD sat on "running"). See emitLifecycle below.
    let hasNavigated = false;
    /** Ends the run's registration on its tab's page, when no caller there will: the worker holds the run (it built it or was
     *  handed it: a navigation onto an unapproved site, a revoke, nav-handover.ts), or the turn navigated. `ifLeft`: a
     *  navigation can stay in its document (a fragment), whose waiting caller assembles the answer from that record and
     *  ends it itself, so there the page keeps it. Carries the run id and nothing of the run: no summary, which the page's world would read. Sent and not awaited: nothing the page
     *  answers is read, and a page that never answers (content.ts waits two minutes) would hold the run's result and its
     *  next turn. A next turn's adopt goes out behind it on the same channel, so the page ends the old registration first. */
    const endOnPage = (): void => {
        if ((byWorker() || hasNavigated) && !arrivalHold(runId)) void delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: { runId, finish: true, ...(byWorker() ? {} : { ifLeft: true }) } }, undefined, undefined, null).catch(() => null);
    };
    // Undoes what this turn registered: run when the turn settles, and when its setup throws before the loop starts.
    let unhostAsks: (() => void) | undefined;   // set once the run's steps may raise nested asks (sw-asks.ts)
    let unwatchArrivals: (() => void) | undefined;   // set once the run judges its tab's arrivals (nav-arrival.ts)
    let rewatchArrivals: (() => void) | undefined;   // the same judge, moved to the turn's tab now
    const settle = (): void => { subTally.settle(); endJs(); turnTabCells.delete(runId); unhostAsks?.(); unwatchArrivals?.(); if (unwatchArrivals) watchBetweenTurns(tabId, runId); cancelReasons.delete(runId); noteRunEnd(runId); const crashTab = crashedThisTurn(runId); endTurn(runId); if (crashTab !== undefined) markCrashed(runId, crashTab); dropActs(runId); runControllers.delete(runId); runInboxes.delete(runId); closeTurnTasks(runId); void rearmAfterTurn(runId); untrackRun(tabId, runId); deleteRun(runId); endPythonTurn(runId); void touchJsNames(runId); endTurnTasksThenRelease(runId, tabId); moveAfterTurn(runId); };   // detach the run's CDP debugger (attached once, reused across execs/clicks); the turn's end: the run's Python namespace stays, the shared full worker's dict goes
    /** Ends the run's session on every surface when the setup throws after its start event went out; set once the fan exists. */
    let endSession: ((error: string) => void) | undefined;
    try {
        runControllers.set(runId, abortCtl);
        void touchJsNames(runId);
        // A crash ends the turn it happened in (crash-latch.ts): this turn starts with none and records one only until its
        // settle, and a tab still crashed is met again by its first page call.
        beginTurn(runId);
        clearCrashed(runId);
        // A site's start the page announced after the START_RUN was checked: the run's now, so it goes in the run's row.
        if (site) void inTabOrder(tabId, () => refilePageStart(site.origin, runId, tabId));
        // A turn runs on a tab: a release deadline its tab's closing set is void (a turn's end sets a new one if it ends tabless).
        void cancelRelease(runId);
        // The live controller takes over from any start registration: from here a CANCEL_RUN finds this one.
        for (const e of startingSet ?? []) endStart(runId, e.ctl);
        runInboxes.set(runId, { tabId, queue: [] });   // a.say() steering lands here while the run is live
        // The turn's TAB CELL (MOVE_RUN.md, shape (b)): every send below reads `tabId` as it sends, so re-pointing the
        // binding moves them; what holds the old tab by value is moved here. Only `rekeyRunInbox` calls it.
        // A run the worker built registered its worker tools once, at its start: they follow the run to the tab it is on
        // now, at this turn's start (a move between turns) and through the cell (a move or a replace during it).
        retabWorkerRun(runId, tabId);
        turnTabCells.set(runId, (to) => {
            if (to === tabId) return;
            const from = tabId;
            tabId = to;
            retabWorkerRun(runId, to);
            releaseDebugger(from);
            rewatchArrivals?.();
        });
        // Register the run against its tab so the navigation sensor watches it — UNLESS the run opted out of
        // cross-page persistence (navigate: false), in which case a nav simply ends it (no barrier, no adopt).
        if (p.crossPage !== false) trackRun(tabId, runId, p.rebuild);
        // `remote` has to survive into the loop's ToolMeta: it is what makes a remote tool's output CITABLE
        // (`meta?.remote` in agent-loop), and it cannot be recovered from the name — the name is generated
        // from the server's own bundle, so no hardcoded list can hold it. Dropping it here made the whole
        // feature page-path-only, silently: the tool ran, streamed and rendered exactly as it should, and
        // only reading the pointer back faulted with "nothing has been captured in this run".
        const toolMetas: ToolMeta[] = p.tools.map(t => ({ name: t.name, requiresApproval: t.requiresApproval, capabilities: t.capabilities, ...(t.remote ? { remote: t.remote } : {}) }));
        // exec's `world` is offered only to a run the worker drives as this turn starts (withExecWorld): a page-built run's
        // exec runs in its page's world and nowhere else. The start event below carries the same list, so the export holds
        // what the model was sent.
        /** What the model is offered while the worker does, or does not, drive the run. The worker's: each builtin-named tool
         *  under our text or withheld (`asOurBuiltins`), its worker tools' texts from the tools that run (workerTexts), and
         *  for a run it did not mint, every other builtin's text from the factories, never the stored one, which a page
         *  wrote. Computed at the turn's start and again when the worker takes the run during it (`reoffer`). */
        const offerFor = (worker: boolean): { worker: boolean; withheld: string[]; tools: StartRunPayload["tools"] } => {
            if (!worker) return { worker, withheld: [], tools: p.tools };
            const mine = workerTexts(runId, p);
            const facts = { crossOrigin: !!p.crossOrigin, toolTokens: !!p.toolTokens, docs: p.tools.some((t) => t?.name === "agent_api_docs"),
                exec: p.tools.some((t) => t?.name === "exec"), driverSees: !!p.rebuild?.driverSees };
            const theirs = p.startedBy === "person" && p.builtBy === "worker" ? undefined : builtinTexts(tabUrlNow(), facts);
            const stored = new Map(p.tools.map((t) => [t.name, t]));
            // A run the person started was assembled by the worker: its stored texts are ours already.
            const o = asOurBuiltins(p.tools, (name) => mine.get(name) ?? (theirs ? theirs.get(name) : stored.get(name)));
            // fetch_url's lease (`expect_ms`) needs nothing here: the worker's own text for it, which `asOurBuiltins` prefers,
            // is built by `leasedFetchTool` and already carries it, and a run the worker does not drive returned above.
            const leased = withOnAsk(withExecLease(withExecWorld(withJsNames(o.tools))), !!p.unattended);
            return { worker, withheld: o.withheld, tools: leased };
        };
        const defsOf = (tools: StartRunPayload["tools"]) => tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
        let offer = offerFor(byWorker());
        const offerWorld = offer.worker;
        let modelTools = offer.tools;
        let toolDefs = defsOf(modelTools);
        /** The tools as the start event and an `agent-config` carry them: what the model is sent, for the surfaces and exports. */
        const configTools = () => modelTools.map(t => ({ name: t.name, requiresApproval: t.requiresApproval, vision: t.capabilities.includes("vision"), description: t.description, parameters: t.parameters, summary: t.summary, ...(t.remote ? { remote: t.remote } : {}) }));
        /** Re-read the offer once the worker has taken the run during this turn (nav-handover.ts): from the next request on
         *  the model is sent the worker's list, and the surfaces are told once, only when it changed.
         *  @returns the names no longer offered, in the order the model was offered them */
        const reoffer = (): string[] => {
            if (offer.worker || !byWorker()) return [];
            const before = modelTools.map((t) => t.name);
            const was = JSON.stringify(toolDefs);
            offer = offerFor(true);
            modelTools = offer.tools;
            toolDefs = defsOf(modelTools);
            if (JSON.stringify(toolDefs) === was) return [];
            fanEvent({ kind: "agent-config", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, config: { system: startEvent.config.system, tools: configTools() } });
            const now = new Set(modelTools.map((t) => t.name));
            return before.filter((n) => !now.has(n));
        };
        // A bench variant's turn note also carries the pointer to the Secrets section (`atmark`); the same text as `modelTask` in what ships.
        const turnTask = inputNote ? `${framedTask}${withSecretsAtTurn(inputNote, modelTools)}` : framedTask;
        // Durable resume: snapshot the run NOW (before the first step) + after each step (the checkpoint dep),
        // so an SW evicted mid-run rehydrates from storage. Cleared when the run settles (finally). It holds this turn's
        // message as the model is sent it: the page's re-adopt brings an empty task, so a message not stored here would be
        // lost. A first turn's system prompt is left out, since a resume builds it anew from what the page offers then.
        checkpointRun({ p: storedP(), tabId, messages: [...(resumeMessages || []), ...turnUserMessage({ task: turnTask, pageContext: p.pageContext, images: p.images, resumeMessages })], sub: snapSub(), usages: [...turnUsages], ...keptOnRebuild(runId) });
        const approvedSheets = new Set<string>();   // external sheets approved this run (isSheetApproved)
        // state: plumbing — takes back what the last yes granted its call (a URL, an origin, a sheet), until that call begins:
        // a stopped call's grants end at its stop, and one stopped before it began was given them for nothing.
        let undoYes: (() => void) | undefined;
        abortCtl.signal.addEventListener("abort", () => { undoYes?.(); undoYes = undefined; }, { once: true });
        // state: plumbing — why this run's python_exec cell was not run inside the dialect, by its exact source: written by the
        // read-only try, read once by the gate's why-asks line. A cell with no entry (edited, or never tried) is outside.
        const pyOutside = new Map<string, string>();
        // state: plumbing — what the worker noted about each exec and python_exec cell of this turn, by the step's seq, for the
        // cell's recorded facts (docs/spec/CELL_FACTS.md): written by the inside tries and the approved call, taken once by
        // `cellFacts` after the step's result is final. No decision reads it.
        const cellNotes = new Map<number, CellNote>();
        const noteCell = (seq: number | undefined, note: CellNote | undefined): void => {
            if (seq === undefined || !note) return;
            const was = cellNotes.get(seq) ?? {};
            cellNotes.set(seq, { ...was, ...note, ...(was.workerKnown && !note.workerKnown ? { workerKnown: true, markedWorker: was.markedWorker } : {}), ...(was.markSet || note.markSet ? { markSet: true } : {}) });
        };
        /** A python_exec cell's facts as the worker saw them (worker-tools.ts `PyCellFacts`), as its note. */
        const pyNote = (f: ReturnType<typeof takePyFacts>): CellNote | undefined => f && {
            ...(f.wire ? { wire: f.wire } : {}), ...(f.markSet ? { markSet: true } : {}), ...(f.workerKnown ? { workerKnown: true, markedWorker: f.markedWorker === true } : {}),
            ...(f.names !== undefined ? { names: f.names } : {}),
        };
        // Cross-origin navigation consent: origins this run may navigate to WITHOUT re-prompting — seeded
        // with the start origin, and each cross-origin nav the user approves is added (so repeat navs to it
        // skip the gate). A run that didn't opt into crossOrigin never gates (its tool refuses cross-origin).
        // An origin the person approved in an earlier turn is theirs for the rest of the run, in both modes (POLICIES.md,
        // "One consent, scoped by the origin"): the worker's grant outlives the turn, so the turn starts from it.
        const consentedOrigins = new Set<string>(runOrigins(runId));
        if (p.pageOrigin) consentedOrigins.add(p.pageOrigin);
        // What a move the person makes while this turn runs re-points (move-run.ts `applyLiveMove`): the destination becomes
        // the turn's start page, as a move between turns makes it the run's (MOVE_RUN.md, step 4).
        const liveTurn: LiveTurn = {
            tabId: () => tabId,
            page: () => ({ title: p.pageTitle, url: tabUrlNow() }),
            rebuild: () => (p.crossPage === false ? undefined : runRebuilds.get(runId) ?? p.rebuild),
            onPage: ({ origin, url, title }, judged) => { p = { ...offNoTab(p), pageOrigin: origin, pageUrl: url, pageTitle: title }; if (!judged && origin) consentedOrigins.add(origin); },
            stopped: turnStopped,
            // The tab a navigate from no tab opened: its named page passes, any other is judged as an arrival (`judgeHere`).
            arrived: (url, named) => { namedNav = named; judgeHere(url); return !!arrivalHold(runId); },
        };
        // Origins an `allow` row let an arrival reach: consented for NAVIGATION only (POLICIES.md, ruling (b) as built). The
        // FETCH_URL choke point does not count them, so the gate does not either: a read there goes to its card.
        const navOnlyOrigins = new Set<string>();
        // The turn's ask and its grants, readable by the state inspector (`run.input`, `grants.turn`) for as long as the turn runs.
        const turnStarted = Date.now();
        turnByRun.set(runId, () => ({ task: p.task, images: p.images?.length ?? 0, origin: p.origin ?? null, startedTs: turnStarted,
            origins: [...consentedOrigins], sheets: [...approvedSheets], payload: p }));
        /** Where a navigate to `url` goes, resolved against the page the tab is on now; undefined when it cannot be read. */
        const navDest = (url: string): URL | undefined => {
            try { return onPageUrl(url); } catch { return undefined; }
        };
        /** Whether `url` is on the origin of the page the run's tab is on now. A run with no tab is on no page
         *  (TABLESS_RUN.md): the page it was on is shown, never free. */
        const fetchOnPageOrigin = (url: string): boolean => {
            if (isNoTab(tabId)) return false;
            const here = pageUrlShown(runId, tabId, p.pageUrl) || undefined;
            try { return !!here && new URL(url, here).origin === new URL(here).origin; } catch { return false; }
        };
        /** Whether a read of the start origin still counts as consented: the tab is on that origin, or the person granted it. */
        const startOriginRead = (url: string): boolean => fetchOnPageOrigin(url) || (byWorker() && runsInWorker(p, "fetch_url") && runOriginGranted(runId, url));
        const navNeedsConsent = (url: string): boolean => {
            // From NO tab every destination is another site, whatever `crossOrigin` says: there is no site for it to be the
            // same as, and no origin consented before counts (TABLESS_RUN.md). One it refuses (a relative URL) never gets here (`unrunnable`).
            if (isNoTab(tabId)) return true;
            if (!p.crossOrigin) return false;   // can't cross origins → tool refuses cross-origin; same-site fine → no gate
            try {
                // Judged on where the browser goes, never on the spelling: a backslash, a scheme with too few slashes and a
                // leading space each reach another authority from a string that does not look absolute.
                const dest = onPageUrl(url);
                if (dest.protocol !== "http:" && dest.protocol !== "https:") return false;   // the tool refuses it; no pointless gate
                if (tabUrlNow() && dest.origin === new URL(tabUrlNow()).origin) return false;   // the page's own origin
                return !consentedOrigins.has(dest.origin) && !navOnlyOrigins.has(dest.origin);   // a NEW cross-origin → gate; an already-consented one → no
            } catch { return false; }   // unparseable → the tool will error; no pointless gate
        };
        // Debug fan-out for this run → the active surface.
        //  · overlay: re-post to the PAGE window (ML_DEBUG_TO_PAGE → content.js → the shell → the iframe
        //    app), where the overlay app is mounted.
        //  · devtools: there's no iframe app on the page — fan straight to the panel via relayDebugEvent
        //    (→ the ml-devtools ports + the per-tab replay buffer, so a panel opened mid-run catches up).
        //    The page-emitted `agent`/`agent-result` events already reach the panel via the shell's
        //    __mlDebug→ML_DEBUG_EVENT forward; this covers the background-emitted agent-STEP events.
        // Fan a run's step events to the page. overlay AND off both stream to the page window
        // (ML_DEBUG_TO_PAGE → the shell → the iframe app) — off renders them in the corner CARD, a
        // curated view of the same data; devtools fans to the panel. The card mounts itself lazily on the
        // first of these (which reach the shell over chrome.runtime, never the page) and self-reveals for a pending gate / the
        // final answer, so a no-approval off run streams to a hidden, cheap-to-mount card.
        // The last event of each step that carried its tool, by RAW seq: a nested ask re-emits it with the step's asks, so
        // the ask rides the event every surface already renders (sw-asks.ts). A turn's own; gone with it.
        const lastStepEv = new Map<number, Record<string, unknown>>();   // state: plumbing — one turn's step events, for re-emitting a step with its asks
        // By RAW seq, the kept names each exec's script uses, as the record stood before that script's own writes. Every
        // event of the step carries them, whatever let it run: a card, a policy or the read-only path.
        const namesByStep = new Map<number, UsedName[]>();   // state: plumbing — one turn's, put on its steps' events; gone with it
        const noteUsedNames = (rawSeq: number | undefined, n: { script: ScriptNames | null; record: NamesRecord }): void => {
            if (rawSeq !== undefined) namesByStep.set(rawSeq, stepNames(n.script, n.record));
        };
        const emitStep = (ev: Record<string, unknown>, liveAsks?: StepAsk[]): void => {
            // Once the run is aborted (CANCEL_RUN) only one thing more is said of a step: how the call that was already
            // shown as running, or as waiting for its answer, ended. Without it the turn's result settles that row with no
            // result, which reads as a call that succeeded and printed nothing. It re-opens nothing (`stepReopens`,
            // run-seal.ts). A call that never started, a live delta and a second end are dropped.
            if (abortCtl.signal.aborted && (ev.tool == null || ev.pending || !lastStepEv.get(ev.seq as number)?.pending)) return;
            // Offset this turn's step/seq past the handle's prior turns so the sidebar's turn groups stay
            // distinct (the background twin of the page loop's control.stepBase/seqBase). Track the raw max
            // so the page can advance its bases for the next turn (returned in the response below).
            const rawStep = (ev.step as number) || 0;
            if (rawStep > runMaxStep) runMaxStep = rawStep;
            const rawSeq = ev.seq as number | undefined;
            if (rawSeq != null && rawSeq > runMaxSeq) runMaxSeq = rawSeq;
            const step = stepBase + rawStep;
            const seq = rawSeq != null ? seqBase + rawSeq : rawSeq;
            if (rawSeq != null && ev.tool != null) { const { asks: _asks, ...rest } = ev; lastStepEv.set(rawSeq, rest); }
            // A step that raised asks carries them on every later event too (its DONE included), so no surface, export
            // or saved session sees the step without what it asked.
            const later = seq != null && ev.asks === undefined && ev.tool != null;
            const asks = later ? stepAsks(runId, seq) : undefined;
            // A waiting ask's raw facts, for the card the person answers from: only the live fans below get them. What is
            // kept (the session server, the store, both buffers, so both exports) gets the scrubbed asks (sw-asks.ts).
            const live = later ? stepAsks(runId, seq, true) : liveAsks;
            const usesNames = rawSeq != null && ev.tool === "exec" ? namesByStep.get(rawSeq) : undefined;
            const event = {
                kind: "agent-step", id: runId, ts: Date.now(), save: false,
                session: { hash: runId, turn: step }, ...ev, ...(asks?.length ? { asks } : {}), ...(usesNames?.length ? { usesNames } : {}), step, localStep: rawStep, seq,
                // Running delegated-sub-call tally for the SESSION (seeded from the stored run's, so it carries across
                // turns), so the UI "+N sub" chip works on the background path too (the page path attaches
                // subcallUsage() the same way). Omit when nothing delegated.
                ...(subTally.calls() ? { subUsage: snapSub() } : {}),
            };
            // Always fan to the PAGE (overlay / off card). For devtools ALSO fan to the panel — and the
            // page fan lets the optional corner card coexist with the panel (agentHudInDevtools); the
            // shell drops the page copy when no card is mounted, and never loops it back to the panel.
            const shown = live?.length ? { ...event, asks: live } : event;
            toPageUi(tabId, { type: "ML_DEBUG_TO_PAGE", event: shown });
            // ALWAYS feed a connected DevTools panel (no-op if none). A background-hosted run is the SOLE source
            // of its events — the shell receives them over chrome.runtime and never re-forwards them as ML_DEBUG_EVENT, so
            // this can't double-relay. Gating on `surface === "devtools"` left an off/card run's panel (if the
            // user also has one open) stuck on the connect-time replay — the "panel stopped updating" bug.
            relayDebugEvent(tabId, BY_WORKER, shown, event);
            ingestSessionEvent(event, { tabId, trusted: true, hosts: byWorker(), ...(site ? { origin: site.origin } : {}) });
            // Cross-page: remember this step so a fresh page after a nav can rebuild the card mid-run.
            if (p.crossPage !== false) bufferReplay(tabId, event);
        };
        /** A site-run notice (contract-debug.ts `SiteRunEvent`) to every surface showing the run, and into the replay a
         *  re-adopting page's shell rebuilds the card from. */
        const siteNotice = (event: Record<string, unknown>): void => {
            toPageUi(tabId, { type: "ML_DEBUG_TO_PAGE", event });
            relayDebugEvent(tabId, BY_WORKER, event);
            if (p.crossPage !== false) bufferReplay(tabId, event);
            // The site's mark and its turns reach the session index too (it takes them from the worker only), so the chat
            // page names the site on its turns as every other surface does.
            if (event.kind === "agent-site" || event.kind === "agent-site-say") ingestSessionEvent(event, { tabId, trusted: true, hosts: byWorker(), ...(site ? { origin: site.origin } : {}) });
        };
        // Fan a lightweight run event verbatim (no step/seq offset) to every surface — used for the
        // "seen" indicator (agent-say-seen), which keys off its own id, not a step position.
        const fanEvent = (event: Record<string, unknown>): void => {
            if (abortCtl.signal.aborted) return;
            toPageUi(tabId, { type: "ML_DEBUG_TO_PAGE", event });
            relayDebugEvent(tabId, BY_WORKER, event);   // always feed a connected panel (see emitStep — no double, no-op if none)
            ingestSessionEvent(event, { tabId, trusted: true, hosts: byWorker(), ...(site ? { origin: site.origin } : {}) });
            if (p.crossPage !== false) bufferReplay(tabId, event);
        };
        // A detached call's result, once the inbox carries it: drawn as the task's, never as the person's words. Opened
        // just before the loop starts, after the run's stored task table is read back (`hydrateTasks`), so a result a worker
        // that died parked is queued into this turn's first step.
        const openTaskTable = (): void => openTasks(runId, (text, task, end, given, left) => {
            const refused = given ? rasterRefusal(given) : left;
            fanEvent({ kind: "agent-task-say", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text, task, ...end, ...(refused ? { imageRefused: refused } : given ? { image: given } : {}) });
        });
        // The run's steps may now raise nested asks: a call made from inside a running step that needs the person.
        // The turn's step numbers by offset seq, for a call this turn detaches (sw-tasks.ts stamps its row with them).
        const stepsOf = (seq: number): { step: number; localStep: number } | undefined => {
            const raw = Number(lastStepEv.get(seq - seqBase)?.step);
            return Number.isInteger(raw) && raw >= 0 ? { step: stepBase + raw, localStep: raw } : undefined;
        };
        stepsByRun.set(runId, stepsOf);
        const unhostTurnAsks = hostAsks({
            runId, unattended: !!p.unattended, routing: p.approvalRouting || "ui", signal: abortCtl.signal, keep: forStored, values: (sent) => keptAskValues(runId, bgRuns.get(runId)?.tabId ?? tabId, sent),
            emit: (seq, asks, live) => { const base = lastStepEv.get(seq - seqBase); if (base) emitStep({ ...base, asks }, live); },
            stepOf: (seq) => stepBase + (Number(lastStepEv.get(seq - seqBase)?.step) || 0),
            running: (seq) => !!lastStepEv.get(seq - seqBase)?.pending,
            // The cell's own code, as the run recorded the step's arguments: what a call's site is checked against.
            code: (seq) => cellCodeOf(lastStepEv.get(seq - seqBase)),
        });
        // An offered call crosses as every delegated one does: after a navigation's hand-over and a held arrival, decided again
        // at the send. Only its text is read (page-tool-route.ts), so nothing else of the envelope needs holding back.
        const unhostPageTools = hostPageTools(runId, {
            tabId: () => tabId, storeDrop,
            send: async (call, documentId, stopped) => {
                const settled = async (): Promise<void> => {
                    await handOverSettled(tabId);
                    await arrivalSettled(tabId);
                    const held = arrivalHold(runId);
                    if (held) throw new Error(held.kind === "deny" ? arrivalDeniedText(held) : arrivalWaitingText(held));
                };
                await settled();
                return delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: call }, documentId, settled, stopped);
            },
        });
        unhostAsks = () => { unhostPageTools(); unhostTurnAsks(); if (stepsByRun.get(runId) === stepsOf) stepsByRun.delete(runId); };
        // Its detached tasks' asks: hosted once for the run's life, not for this turn.
        hostRunTaskAsks(runId, { routing: p.approvalRouting || "ui", unattended: !!p.unattended, tabId, ...(site ? { origin: site.origin } : {}), crossPage: p.crossPage !== false, byWorker });
        // Arrivals (nav-arrival.ts, docs/spec/POLICIES.md "judged on arrival"): every page the tab commits while this turn
        // runs is judged as the `fetch` consumer in its interactive mode, before the run re-adopts there. A hold is answered
        // by the person on a card raised under the step running then, or under the next call's step if none is.
        /** The OFFSET seq of the step running now, if any. */
        const runningSeq = (): number | undefined => {
            let raw: number | undefined;
            for (const [s, ev] of lastStepEv) if (ev.pending && (raw === undefined || s > raw)) raw = s;
            return raw === undefined ? undefined : seqBase + raw;
        };
        let denyCarded = false;   // the deny hold's card is up
        // The page the run's own navigate is going to, once it passed its gate (the policy, a card, the consent): its arrival
        // is that navigate's, already judged with the same facts, so it is not judged (or asked about) again. Any other
        // commit, a redirect included, clears it and is judged.
        let namedNav: string | undefined;
        // The ask hold's card, answered once for every call waiting on it: whether the run may act on the page, and what
        // the model reads of the answer.
        let askAnswer: Promise<{ allowed: boolean; text: string }> | undefined;
        // That answer when no call waited on it (the person answered while the step that moved the tab still ran): the
        // next call's result carries it, so the model reads it once.
        let unreadAnswer: string | undefined;
        /**
         * Take the run's tab back a page, for a declined arrival or a deny card's Go back. A tab with no page to go back to
         * (one a navigate from no tab opened: TABLESS_RUN.md, part 3) is left open and untouched, and the run goes on with
         * no tab, as a closed tab leaves it.
         * @returns true when the tab went back; false when the run has no tab now
         */
        const backOrNoTab = async (): Promise<boolean> => {
            const from = tabId;
            const back = await Promise.resolve(chrome.tabs.goBack?.(from)).then(() => true, () => false);
            if (back || isNoTab(from)) return true;
            clearArrival(runId);
            rekeyRunInbox(runId, NO_TAB);
            releaseRunTab(from, runId);
            const snap = bgRuns.get(runId);
            if (snap) snap.tabId = NO_TAB;
            recordRunLog(runId, { subsystem: "tab", kind: "no-tab", reason: "no-back", detail: { wasTab: from } });
            void refreshTaskRow(runId);
            return false;
        };
        /** The deny hold's card: Go back takes the tab back (that arrival is judged in turn), End run stops the run. */
        const raiseDenyCard = (seq = runningSeq()): void => {
            const h = arrivalHold(runId);
            if (h?.kind !== "deny" || denyCarded || seq === undefined) return;
            denyCarded = true;
            const line = arrivalLine(h);
            void raiseAsk(runId, seq, { kind: ARRIVAL_DENIED, outlivesStep: true, facts: { url: h.url }, why: { line, detail: line, cause: "deny-policy", policy: h.label } }).then(async (o) => {
                if (arrivalHold(runId) !== h) return;
                if (o.allowed) { await backOrNoTab(); return; }
                if (o.state === "denied") { endRun(); return; }
                denyCarded = false;   // nobody answered: the next call raises it again
            });
        };
        /** The ask hold's card, raised under `seq`; undefined when nothing is held, or when no step is running to raise it under. */
        const answerArrival = (seq = runningSeq()): Promise<{ allowed: boolean; text: string }> | undefined => {
            const h = arrivalHold(runId);
            if (h?.kind !== "ask") return undefined;
            if (askAnswer || seq === undefined) return askAnswer;
            const line = arrivalLine(h);
            const answered = (a: { allowed: boolean; text: string }) => { unreadAnswer = a.text || undefined; return a; };
            askAnswer = raiseAsk(runId, seq, { kind: ARRIVAL_ASK, outlivesStep: true, facts: { url: h.url }, why: { line, detail: line, cause: h.broken ? BROKEN_POLICY_CAUSE : h.label !== undefined ? ASK_POLICY_CAUSE : "policies-unread", ...(h.label !== undefined ? { policy: h.label } : {}), ...(h.broken ? { policyId: h.broken.id } : {}) } }).then(async (o) => {
                if (arrivalHold(runId) !== h) return { allowed: true, text: "" };   // judged again meanwhile: the new judgement holds or not
                if (o.allowed) {
                    // A person on a card: the origin is consented, and as the person for a fetch the worker runs.
                    consentedOrigins.add(h.origin);
                    if (byWorker() && runsInWorker(p, "fetch_url")) grantRunOrigin(runId, h.origin);
                    // Re-adopted while still held, and the answer kept before the hold goes: a call in between waits on
                    // this answer and carries it, instead of finding neither.
                    const info = await readoptHere();
                    const a = answered({ allowed: true, text: `${arrivalAnsweredText(h, true)}${info ? `\n\nYou are now on the new page:\n${info}` : ""}` });
                    if (arrivalHold(runId) === h) clearArrival(runId);
                    return a;
                }
                const note = o.state === "denied" ? o.note : undefined;
                if (o.state !== "cancelled" && !await backOrNoTab()) return answered({ allowed: false, text: arrivalNoBackText(note) });
                return answered({ allowed: false, text: arrivalAnsweredText(h, false, note) });
            });
            return askAnswer;
        };
        /** Register the run on the page it may now act on, as the re-adopt it was held from would have. */
        const readoptHere = async (): Promise<string | undefined> => {
            const rebuild = runRebuilds.get(runId) ?? p.rebuild;
            if (p.crossPage === false || !rebuild) return undefined;
            const r = await adoptOnTab(tabId, runId, rebuild).catch(() => null);
            return r?.pageInfo ? capPageContext(r.pageInfo, byWorker(), await cutSnapshot() ?? undefined) : undefined;
        };
        /** End the run from its deny card, as Stop does: the controller, and any gate it waits at. A detached task's ask is not the turn's, so it stays (as for Stop). */
        const endRun = (): void => {
            abortCtl.abort();
            for (const [key, entry] of [...pendingApprovals]) if (key.startsWith(`${runId}:`) && !entry.descriptor.task) { pendingApprovals.delete(key); entry.resolve({ approved: false, cancelled: true }); }
        };
        /**
         * What a call meets on a page its run is held on: the deny text at once (and the card, if it is not up), or the
         * ask's answer. Undefined when the run may act on the page; `{ text }` with `allowed` when the person let it.
         * @param seq the OFFSET seq of the call's step
         */
        const passArrival = async (seq?: number): Promise<{ allowed: boolean; text: string } | undefined> => {
            await arrivalSettled(tabId);
            if (turnStopped()) return { allowed: false, text: `Error: ${TURN_STOPPED}.` };
            const h = arrivalHold(runId);
            if (!h) {
                // The person answered an ask no call waited on: the tab is where their answer left it, so the call runs.
                const text = unreadAnswer;
                unreadAnswer = undefined;
                return text ? { allowed: true, text } : undefined;
            }
            if (h.kind === "deny") { raiseDenyCard(seq ?? runningSeq()); return { allowed: false, text: arrivalDeniedText(h) }; }
            const a = await answerArrival(seq ?? runningSeq());
            unreadAnswer = undefined;
            return a ?? { allowed: false, text: arrivalAnsweredText(h, false) };
        };
        /** Run a tool call unless the run is held on its page: refused with the hold's text, or run after the person let
         *  it act there, with their answer ahead of its result. */
        const withArrival = async <T extends { result?: string }>(call: { seq: number } | undefined, run: () => Promise<T>): Promise<T | { result: string }> => {
            const arrived = await passArrival(call ? seqBase + call.seq : undefined);
            if (arrived && !arrived.allowed) return { result: arrived.text };
            const env = await run();
            return arrived?.text ? { ...env, result: `${arrived.text}\n\n${env.result ?? ""}` } : env;
        };
        const judgeHere = (url: string): void => {
            const named = namedNav !== undefined && unfragmented(url) === namedNav;
            namedNav = undefined;
            if (named) { clearArrival(runId); return; }
            const j = judgeCall(runId, "fetch", navigateFacts(url));
            for (const b of j.broken) recordRunLog(runId, { level: "warn", subsystem: "policy", kind: "broken", reason: maskedReason(b.reason), detail: { policy: b.policy.id, tool: "arrival" } });
            const v = arrivalVerdict(url, j);
            if (v.kind === "pass") { clearArrival(runId); return; }
            // An `allow` row lets the run on, and consents the origin for navigation only: never for a read, which the
            // FETCH_URL choke point would refuse, and never as the person, which only a person on a card grants (ruling (b)).
            if (v.kind === "allow") { navOnlyOrigins.add(v.origin); clearArrival(runId); return; }
            const now = arrivalHold(runId);
            if (now?.kind === v.kind && now.url === v.url) return;   // the same page judged again: its card stands
            holdArrival(runId, v);
            denyCarded = false; askAnswer = undefined; unreadAnswer = undefined;
            recordRunLog(runId, { level: "warn", subsystem: "policy", kind: v.kind === "deny" ? "arrival-denied" : "arrival-asks", ...(v.label === undefined ? { reason: "unread" } : {}), detail: { ...(v.label === undefined ? {} : { label: v.label }), ...judgedNow(j), tool: "arrival", url: v.url } });
            if (v.kind === "deny") raiseDenyCard(); else void answerArrival();
        };
        unwatchArrivals = watchArrivals(tabId, runId, judgeHere);
        rewatchArrivals = () => { unwatchArrivals?.(); unwatchArrivals = watchArrivals(tabId, runId, judgeHere); };
        /** "A model call is underway" — the one stamp for it, since the pending step START fires only once a
         *  TOOL is about to run (i.e. after the generation) and a turn that emits nothing but a tool call
         *  produces no stream deltas at all. Re-fired on each phase change with the marks so far. */
        const emitTurn = (rawStep: number, phases?: import("../contract").GenPhase[]): void => {
            const step = stepBase + rawStep;
            fanEvent({ kind: "agent-turn", id: runId, ts: Date.now(), save: false,
                       session: { hash: runId, turn: step }, step, localStep: rawStep, ...(phases?.length ? { phases: phases.slice() } : {}) });
        };
        // OFF mode: the corner card is fed ENTIRELY by this background stream, because the page's own
        // debug bus (bus.ts) stays dormant in off mode — no `present` handshake, so its emitDebug is a
        // no-op and off mode keeps its zero-cost footprint until a privileged run actually starts. So for
        // OFF we emit the run's lifecycle (start + result) here too; overlay gets them from the page's bus
        // and devtools from the panel forward, so emitting them here as well would double up — off only.
        /**
         * @param told the lifecycle event
         * @param o.callerGone a page crash was latched this turn, so the page-side caller of a turn it started may be dead
         *        with its renderer and never emit this result: the worker fans it too, as it does for a run that navigated.
         *        When the caller lived after all, both copies arrive and each surface admits one (result-key.ts) (#2527)
         */
        const emitLifecycle = (told: Record<string, unknown>, o: { callerGone?: boolean } = {}): boolean => {
            const event = workerTellsEnds(runId) ? { ...told, workerEnds: true } : told;
            // Buffer FIRST (before any fan decision) so the replay stream includes the `agent` start + result
            // even on an overlay run where the page-side caller — not this — is what fans them live. Without
            // the start event a re-adopted card can't rebuild the session.
            if (p.crossPage !== false) bufferReplay(tabId, event);
            // "off": the page-side caller emits nothing, so the background always fans lifecycle events.
            // overlay/devtools: the caller normally emits them page-side (incl. the panel, via the shell
            // forwarder) — EXCEPT once the run has navigated, when that caller's context is gone, so the
            // background fans to the destination page instead. UNLIKE per-step events (background-only source),
            // lifecycle is ALSO emitted page-side here, so relaying it below early would DOUBLE in the panel.
            // A run the WORKER built (or was handed: a durable resume, `makeWorkerRun`) has no page-side caller at all, on
            // any surface, so it fans its own from the start.
            // A turn a page crash ended (`callerGone`): the caller's document usually died with its renderer, and without
            // this the panel, the card and the session index would stay on "running". A caller that lived (a reload between
            // the crash and here) sends its own copy too: the same result by its key, which each surface admits once.
            if (p.surface !== "off" && !hasNavigated && !byWorker() && !o.callerGone) return false;
            toPageUi(tabId, { type: "ML_DEBUG_TO_PAGE", event });
            // We're the SOLE fanner in this branch (off, or overlay/devtools post-nav), so feed a connected panel
            // too — regardless of surface. Gating on `devtools` left an off/card run's answer never reaching a
            // connected panel (stuck on "running"). No double (page-side isn't fanning here), except a crash's result, which
            // the reducer and the index admit once (result-key.ts); no-op without a panel.
            relayDebugEvent(tabId, BY_WORKER, event);
            ingestSessionEvent(event, { tabId, trusted: true, hosts: byWorker(), ...(site ? { origin: site.origin } : {}) });
            return true;
        };
        endSession = (error) => emitLifecycle({ kind: "agent-result", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, summary: "", steps: 0, hitCap: false, error }, { callerGone: endWithheld(runId) });
        // Only a FRESH run announces the session start; a RESUME continues an existing sidebar/card
        // session (re-emitting `agent` would wipe its accumulated steps), so it streams new steps + a
        // fresh agent-result under the same hash instead. EXCEPTION (fix C): a run RESURRECTED from storage
        // after an SW respawn has NO surface session anymore (memory + replay buffer were wiped), so it must
        // re-announce — else it drives INVISIBLY with no Stop button (the runaway-run bug). Use the ORIGINAL
        // task (rp.task is the empty auto-resume follow-up), and fanEvent (not emitLifecycle, whose overlay/
        // devtools gate would suppress it) so the row appears on every surface. The reducer's don't-wipe merge
        // makes this safe if a stray session somehow survived.
        const resurrected = resurrectedRuns.has(runId);
        resurrectedRuns.delete(runId);
        // The page the tab holds now is judged before any tool of this turn reaches it, when no judge of this run spoke on it:
        // the tab moved between turns (by hand, a redirect, a timer). Always for a run held, or resurrected after an
        // eviction (its worker forgot the hold, and the page may have moved). A run's first turn is on the person's page.
        void judgeTurnStart(tabId, runId, { first: !resumeMessages, force: resurrected || !!arrivalHold(runId) });
        const systemPrompt = promptWithPageTools(p);
        const startEvent = {
            kind: "agent", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0, ...(p.forkOf && !resurrected && !resumeMessages ? { forkOf: p.forkOf } : {}) },
            // A fresh run's task as the model got it, the page context in front (`firstUserTurn`); the bubble shows the task.
            task: resurrected ? (resumeOriginalTask ?? p.task) : firstUserTurn(turnTask, resumeMessages ? undefined : p.pageContext), model: p.model, maxSteps: p.maxSteps,
            ...(p.display && !resurrected && p.builtBy === "worker" ? { display: p.display }
                : !resurrected && !resumeMessages && (p.pageContext || modelTask !== p.task) ? { display: { typed: p.task, context: [] } } : {}),
            // Built and sent in one go, so every surface, ring and replay gets the start as the switch stands now: a covered run's
            // names no page (PRIVACY_MODE.md, "Session rows").
            ...(runCoveredNow(runId, tabId, [p.pageUrl]) ? {} : { pageUrl: p.pageUrl, pageTitle: p.pageTitle }),
            resumed: resurrected || undefined,   // the sidebar can mark it "resumed after interruption"
            // Named field by field, never a spread: the offer's id stays in the worker. Beside `config`, which an `agent-config` replaces.
            ...(p.pageTools && p.pageToolsShown ? { pageTools: { origin: p.pageToolsShown.origin, tools: p.pageToolsShown.tools } } : {}),
            config: {
                system: systemPrompt, customSystem: false,
                tools: configTools(),
                maxSteps: p.maxSteps, think: p.think, ...(p.sampling ? { sampling: p.sampling } : {}), env: true, vision: null, systemAppend: null, unattended: p.unattended, silent: p.silent,
                stream: p.stream,
            },
        };
        // Which document this run started on, for the navigation rule (sw-start-approval.ts `openedByRun`): the sender's for
        // a site's turn, the tab's for a run the worker starts. A run resurrected after an eviction has none, so no page on
        // its tab passes for its start page.
        if (site) noteRunStart(runId, tabId, site.docId);
        else if (!resurrected) void documentOn(tabId).then((d) => { if (runControllers.get(runId) === abortCtl) noteRunStart(runId, tabId, d); });
        if (!resumeMessages) emitLifecycle(startEvent);
        // A page-built run on the overlay or DevTools surface: the page announced the start with ITS tool texts, which
        // the worker rewrote above (`ourToolTexts`, `withExecWorld`) and the prompt it extended. The surfaces and both
        // exports must carry what the model is sent, so the worker says it after the page's start, on the same gate.
        if (!resumeMessages && p.surface !== "off" && !hasNavigated && !byWorker())
            fanEvent({ kind: "agent-config", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, config: { system: startEvent.config.system, tools: startEvent.config.tools }, ...(startEvent.task !== p.task ? { task: startEvent.task } : {}) });
        else if (resurrected) fanEvent(startEvent);   // resurrected: no page-side caller emitted a start → fan it ourselves
        // A plain resume emits NEITHER, so a cap raised here would reach no surface: the step pill would keep counting
        // against the old number and the next Continue would offer the old budget back. `agent-cap` is the same event
        // a handle's setter fans page-side, and the reducer already folds it into the session.
        else if (capRaised) fanEvent({ kind: "agent-cap", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, maxSteps: p.maxSteps });
        // The cut call's row: the resume's result replaces "running", and the calls that never started are named, on every
        // surface and in both exports. The row keeps the step and seq its START was emitted under. With no call in flight, a
        // resurrected run names the calls that never started on a row of its own; a later resume of the same history does not
        // repeat it.
        if (cutRepair?.cut && cutAt) fanEvent({ kind: "agent-step", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: cutAt.step },
            step: cutAt.step, seq: cutAt.seq, tool: cutAt.tool, result: CUT_RESULT, resumeResult: true, ...(cutRepair.neverStarted.length ? { neverStarted: cutRepair.neverStarted.map((c) => c.name) } : {}) });
        else if (resurrected && cutRepair?.neverStarted.length) fanEvent({ kind: "agent-step", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: stepBase },
            step: stepBase, neverStarted: cutRepair.neverStarted.map((c) => c.name) });
        // A run the person started (the worker built it): its gates may take the card's focus. Every other run's never do,
        // a run whose marker went missing included (Q15).
        if (p.builtBy === "worker") siteNotice({ kind: "agent-person", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 } });
        if (site) {
            // The run is a site's: every surface marks it so (its gates take no focus, Q15), and a later turn is shown as the
            // site's or the person's, which the page's own copy of the message no longer is (event-admission.ts).
            siteNotice({ kind: "agent-site", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, site: site.origin });
            if (!site.first && p.task) {
                if (site.person && site.pagePrefix) {
                    siteNotice({ kind: "agent-site-say", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: site.pagePrefix, site: site.origin });
                    fanEvent({ kind: "agent-say", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: p.task.slice(site.pagePrefix.length + 2) });
                } else if (site.person) fanEvent({ kind: "agent-say", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: p.task });
                else siteNotice({ kind: "agent-site-say", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: p.task, site: site.origin });
            }
        }
        /**
         * `ml.current` as this host completes it, the same for a survey and an approved exec: the loop's snapshot, then what
         * only the worker knows (the route's label, the person's watches, the environment, the runtime, policies, tasks),
         * then what is read only for a script that names it (`mounts`, `focus`).
         */
        const hostCurrent = async (snap: NonNullable<ReturnType<typeof contextByRun.get>>, log: import("../agent/current-context").ModelRunLog, js: unknown): Promise<CurrentSnapshot> => {
            const cfg = await getConfig().catch(() => null);
            const made = snap({ model: modelNow(), log, backend: cfg ? backendLabel(cfg.apiFormat, cfg.chatUrl || "") : null, overhead: overheadTokens(systemPrompt, p.tools) });
            const inEnv = withRuntime(await withEnv(await withUserWatches(made), tabId, !!p.autoApproveReadonly, !byWorker(), runId));
            const listed = await withMounts(await withTasks(withPolicies(inEnv, runId), runId), runId, byWorker() && namesMounts(js));
            return withFocus(listed, runId, tabId, namesFocus(js));
        };
        // A run the worker built keeps its curated answer here (worker-answer.ts): a new turn starts it empty (a run resurrected
        // after an eviction continues its turn, so keeps it), and its `answer` tool asks this tab for a selector's elements.
        // Only a run that has `answer` has a set to send: without it `ml.answer` is absent (ml-member-tools.ts), and a shape
        // would hand the page script an `AnswerLog` the run never offered. A page-built run's set is the page's until the run is
        // handed to the worker (nav-handover.ts), when this one takes over: so it is set up, empty, for that run's turn too.
        const hasAnswer = p.tools.some((t) => t.name === "answer");
        const workerAnswer = (): boolean => hasAnswer && byWorker();
        if (hasAnswer) {
            if (!resurrected) resetAnswer(runId);
            // The page captures nothing for it (`mediaInWorker`): each element's media is cropped by the worker from its own
            // capture of the document the page answered in (worker-media.ts), pinned to it.
            setAnswerSelector(runId, async (a) => {
                const doc = await topDocument(tabId);
                const env = await delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: { runId, name: "answer", args: {}, answerSelect: { ...a, mediaInWorker: true } } }, doc ?? undefined, undefined, turnStopped)
                    .catch((e) => ({ result: `Error: ${(e as Error)?.message || e}` })) as Partial<import("../contract").PageToolEnvelope> | null;
                const got = env?.answerSelection ?? { count: 0, error: String(env?.result || "the page did not answer").replace(/^Error: /, "") };
                return { ...got, documentId: doc };
            }, (doc, selector, index, media) => workerAnswerMedia(runId, tabId, doc, selector, index, media, { stopped: turnStopped }));
        }
        let historyScrubbed = false;   // the resumed history has crossed `forModel` (callModel's first call)
        // Each request's history, masked again when the registry changed since the last one (`historyCheck`). A resumed one was
        // masked under a list nobody kept, so its first request masks it. Run right before every send, retries included.
        let stepAsked = 0;   // the step whose request is being sent
        // One that cannot be masked ends the turn as a failed model call does, so Retry asks the same step again; a page is
        // told only that nothing was sent.
        const checkHistory = historyCheck(resumeMessages?.length ? null : registryStateNow(), {
            masked: (count) => recordRunLog(runId, { subsystem: "secrets", kind: "history-masked", detail: { step: stepAsked, messages: count } }),
            held: () => {
                recordRunLog(runId, { level: "warn", subsystem: "secrets", kind: "step-held", reason: "registry-unreadable", detail: { step: stepAsked } });
                return p.builtBy === "worker" ? stepHeld() : REQUEST_HELD;
            },
        });
        /**
         * A python_exec cell, tried INSIDE the read-only dialect before the gate (docs/spec/PYTHON_DIALECT.md, "Membership
         * replaces `mode`"): run under the fork's gate in the worker, it is the call's result with no card. Refused (a
         * module, call, attribute or node outside the dialect, or its budget or memory cap), its output is discarded,
         * `pyOutside` says where, and the call goes to the person, whose approval runs it on the full path. Only a run the
         * worker drives, with Python auto-approval on and every other gate of `autoApprovePython` passed.
         */
        const tryPythonInside = async (args: Record<string, unknown>, seq?: number): Promise<import("../agent/agent-loop").ToolRunResult | null> => {
            const code = String((args as { code?: unknown }).code ?? "");
            pyOutside.delete(code);
            await handOverSettled(tabId);
            // A cell that can neither run nor wait is refused before a person is asked about it.
            const full = pyQueueFull(runId);
            if (full) return { result: `Error: ${full}` };
            const declined = (why: string, note?: CellNote): null => { if (!turnStopped()) { pyOutside.set(code, why); noteCell(seq, note); } return null; };
            if (!p.autoApprovePython) return null;   // every cell asks, and `askWhy` says so
            if (!byWorker() || !runsInWorker(p, "python_exec")) return declined("this run's Python runs on the page, where nothing is tried inside the dialect", { why: { kind: "routing" } });
            if (!autoApprovePython(args, { autoApprovePython: true }, (id) => approvedSheets.has(id), () => true)) return declined("it asks for something the dialect does not decide (an unapproved sheet, a raised output cap, or hidden characters)", { why: { kind: "argument" } });
            await ensureLocalTools(runId, p, tabId, tabUrlNow, pyMedia);
            // A sandbox that cannot judge membership (the stock core) refuses every cell, so none of the call's inputs is read.
            const unready = await pythonDialectReady(runId);
            if (unready) return declined(unready);
            // It would wait behind the run's detached cell. A sandbox that ran, or is running, a cell outside the dialect runs
            // none inside, so the person is asked now, in this turn, and not told after the wait that it was not run.
            if (pyKernelBusy(runId) && (await pythonNamespace(runId)).marked) return declined(MARKED_AGAIN, { why: { kind: "marked" }, workerKnown: true, markedWorker: true });
            // Stamped as a dispatched call is, so a cell that detaches is judged by when it was handed on.
            const trySeq = seq === undefined ? undefined : seqBase + seq;
            if (!noteDispatch(runId, trySeq, abortCtl.signal)) return { result: `Error: ${TURN_STOPPED}.` };
            const pyGrant = grantRunPython(runId, { sheets: [...approvedSheets, ...externalSheetIds(args)], approveSheet: (id) => { if (!turnStopped()) approvedSheets.add(id); }, code: null, ...(trySeq !== undefined ? { trySeq } : {}), turn: abortCtl.signal, inside: true, ...pyViews(seq) });
            let env: Partial<import("../contract").PageToolEnvelope> | null;
            let refused: string | undefined;
            let facts: CellNote | undefined;
            let made: ReturnType<typeof pyCellViews> = [];
            try { env = await sendTool({ runId, name: "python_exec", args }) as Partial<import("../contract").PageToolEnvelope> | null; }
            finally { refused = takePyRefusal(pyGrant); facts = pyNote(takePyFacts(pyGrant)); made = pyCellViews(pyGrant); if (pyGrantHeld(runId, pyGrant)) grantRunPython(runId, null); }
            // guards: a call that was stopped writes nothing after its stop.
            const stopped = turnStopped();
            if (!stopped) noteCell(seq, facts);
            if (refused !== undefined) {
                if (!stopped) recordRunLog(runId, { subsystem: "routing", kind: "python-outside", reason: "not-in-dialect", detail: { tool: "python_exec", where: refused } });
                // The fork's refusal is text: its kind is what the worker knows (the mark), and its name waits for the fork to carry one.
                return declined(refused, { why: { kind: facts?.markedWorker ? "marked" : "not-in-dialect" } });
            }
            if (!env) return declined("the worker did not run it");
            if (!stopped) recordRunLog(runId, { subsystem: "routing", kind: "python-inside", reason: "in-dialect", detail: { tool: "python_exec" } });
            return { result: env.result || "", ...(made.length ? { views: made } : {}), renderIn: env.renderIn, renderOut: env.renderOut, feedback: env.feedback, image: env.image, imageLabel: env.imageLabel, images: env.images, ...(env && workerEnvelopes.has(env as import("../contract").PageToolEnvelope) && typeof env.textValue === "string" ? { textValue: env.textValue, ...(typeof env.textChars === "number" ? { textChars: env.textChars } : {}), ...(env.textKind === "json" ? { textKind: "json" as const } : {}), ...(typeof env.viewCopy === "string" ? { viewCopy: env.viewCopy } : {}), ...(typeof env.viewCopyChars === "number" ? { viewCopyChars: env.viewCopyChars } : {}) } : {}), ...(env && workerEnvelopes.has(env as import("../contract").PageToolEnvelope) && env.redactions?.length ? { redactions: env.redactions } : {}), ...(env && workerEnvelopes.has(env as import("../contract").PageToolEnvelope) && env.scrubbed ? { scrubbed: env.scrubbed } : {}), ...(env && workerEnvelopes.has(env as import("../contract").PageToolEnvelope) && typeof env.cite === "string" && env.cite ? { cite: env.cite } : {}), ...(env && workerEnvelopes.has(env as import("../contract").PageToolEnvelope) && env.edits ? { edits: env.edits } : {}) };
        };
        // What a run with no tab is offered that its exec texts may name (no-tab.ts `NoTabExecOffer`): `ml.sh` only when the
        // run was offered it at its start (the prompt's own condition), and `python_exec` only when its tools hold it.
        const noTabExecOffer = (): NoTabExecOffer => ({ sh: !!p.shell, python: p.tools.some((t) => t.name === "python_exec"), ar: !!p.autoApproveReadonly });
        // With NO tab an exec is the worker's read-only survey, the JS sandbox once the person approves, or nothing
        // (JS_SANDBOX.md, "What happens to tier 1's refusal"): a script that reaches for a page, a world it cannot have, a
        // hold or a throw reads C2 here, before any gate; a `null` (outside the dialect, or `autoApproveReadonly` off)
        // goes on to the gate. Any other call, and an exec of a run on a tab, is the try as it was.
        type ReadonlyTry = NonNullable<Parameters<typeof runBackgroundAgent>[1]["tryReadonly"]>;
        // The answer for one of those outcomes: C2 (no-tab.ts `noTabExecNoPage`), drawn with the script as its In.
        const noTabAnswer = (_t: NoTabSurvey, args: Record<string, unknown>): ToolRunResult =>
            ({ result: noTabExecNoPage(noTabExecOffer()), ...(typeof args.js === "string" ? { renderIn: execIn(args.js, byWorker()) } : {}) });
        // The wrapper itself is no-tab.ts `noTabExecOnly`: never a throw for an exec while the run has no tab.
        const noTabExecOnly = (inner: ReadonlyTry): ReadonlyTry => noTabExecOnlyWrap(() => isNoTab(tabId), inner, noTabAnswer,
            (e) => recordRunLog(runId, { level: "warn", subsystem: "routing", kind: "no-tab-exec-threw", key: thrownKey(e), detail: { tool: "exec" } }));
        /** `ml.view.compile` for the exec at a step of this run, whichever route it takes (sw-view-exec.ts). */
        const stepViews = (seq: number): ExecViews => execViews({ runHash: runId, seq: seqBase + seq }, runHeldValues(runId), scrubForModel,
            async (e) => (await forPage({ error: (e as Error)?.message || String(e) })).error);
        /** Why nothing may be compiled now for a survey or a Python cell: the run is covered by privacy mode. Null: it may. */
        const viewGate = async (): Promise<string | null> => !isNoTab(tabId) && await runCovered(runId, tabId) ? PRIVACY_REFUSAL : null;
        /** `ml.view.compile` for a python_exec cell at a step of a run the worker built; none for any other run (sw-ml-view.ts). */
        const pyViews = (seq: number | undefined): { views?: PyViews } => {
            if (seq === undefined || !byWorker()) return {};
            const v = stepViews(seq);
            return { views: { host: v.survey(viewGate), end: async () => (await v.end("")).views } };
        };
        /**
         * The run's read-only try of a call (the loop's `tryReadonly`): a python_exec cell inside the dialect, or an exec's
         * survey in the worker, then on the page. Null sends the call on to the gate.
         * @param approved the person approved this exec already: surveyed even with `autoApproveReadonly` off (a run with
         *   no tab, JS_SANDBOX.md "With `autoApproveReadonly` off")
         */
        const readonlyTry = async (name: string, args: Record<string, unknown>, live?: Parameters<ReadonlyTry>[2], call?: Parameters<ReadonlyTry>[3], approved = false): Promise<ToolRunResult | null> => {
        // A run held on its page (nav-arrival.ts) surveys nothing there, and runs no cell: the call goes on to its hold.
            await arrivalSettled(tabId);
            if (arrivalHold(runId)) return isNoTab(tabId) && name === "exec" ? noTabAnswer({ kind: "held" }, args) : null;
            if (name === "python_exec") return tryPythonInside(args, call?.seq);
            // With `autoApproveReadonly` off, only an exec the person approved is surveyed (a run with no tab, after its card).
            if (name !== "exec" || !(p.autoApproveReadonly || approved)) return null;
            const noCurrent = noCurrentRefusal(args.js);
            if (noCurrent) { if (!turnStopped()) noteCell(call?.seq, { realm: "worker", why: { kind: "routing" } }); return { result: noCurrent, renderIn: execIn(args.js as string, byWorker()), renderOut: { type: "exec-out", error: noCurrent.replace(/^Error: /, "") } }; }
            // Every decision below reads `byWorker()`: a navigation's hand-over must be decided first, as delegateTool does.
            await handOverSettled(tabId);
            // A call that names its world: one it cannot have goes to the precheck, which says why, and one that asked
            // for an isolated world is answered in the worker or not at all, never in the page's (the page leg below).
            // Nor one the DEFAULT world isolates: the page would see its script and could answer for it.
            const world = (args as { world?: unknown }).world ?? undefined;   // null is omitted
            // A page-built run's exec runs in the page's world or not at all: a world it cannot have is refused in the
            // precheck below, never surveyed by the page.
            const routed = (): ToolRunResult | null => { if (!turnStopped()) noteCell(call?.seq, { why: { kind: "routing" } }); return isNoTab(tabId) ? noTabAnswer({ kind: "world-refused" }, args) : null; };
            if (!byWorker() && pageWorldRefusal(world)) return routed();
            const worldAsked = byWorker() && world !== undefined;
            if (worldAsked && (typeof args.js !== "string" || (await execRoute(args.js, world)).where === "refused")) return routed();
            // Nor one policy isolates for what the SCRIPT names (`ml.sh`, `ml.current`, a pointer), on any setting.
            // A page-built run keeps its page leg for any script: its approved exec is never routed and runs in the
            // page's world too (`js` above, in the tool call), so the survey answers where the exec would.
            // Nor one that uses a name that went (the page would find an element of that id under it), or an earlier exec's
            // that has no copy: an element, a function, or data over the bound.
            const named = byWorker() && typeof args.js === "string" ? await namesFor(args.js) : undefined;
            if (named && !turnStopped()) noteUsedNames(call?.seq, named);
            const used = named ? usedNames(named.script, named.record) : [];
            const namesNo = named ? namesRefusal(named.script, named.record) : null;
            if (namesNo && isNoTab(tabId)) return { result: namesNo, renderIn: execIn(args.js as string, byWorker()) };
            if (named && (namesNo || used.some((n) => !(n in named.copies)))) return routed();
            /** The names as one leg's survey has them: each leg fills its own `left`. */
            const surveyNames = (): SurveyNames | undefined => named?.script ? {
                declared: named.script.declared.map((d) => d.name),
                given: new Map(used.map((n) => [n, { copy: named.copies[n].copy, home: !named.record.names[n].data, isConst: named.record.names[n].kind === "const" }])),
                deletes: named.script.deletes.filter((n) => n in named.record.names),
            } : undefined;
            const nameStep = call ? seqBase + call.seq : null;
            /** A survey's result with the lines about names under it. A stopped one kept nothing, and nobody reads it. */
            const withNames = async (result: string, left: SurveyLeft | undefined, place?: string): Promise<string> => {
                if (!named || abortCtl.signal.aborted) return result;
                const lines = await keepSurveyNames(named, left, nameStep, place);
                return lines.length ? `${result}\n\n${lines.join("\n")}` : result;
            };
            const dynamic = await callsDynamicTools(args.js);
            const scriptLegOk = !byWorker() || typeof args.js !== "string" || surveyMayEnterPage(args.js, dynamic);
            let pageLegOk = !worldAsked || world === "page";
            if (pageLegOk && !worldAsked && byWorker() && typeof args.js === "string" && defaultExecWorld((await getConfig()).execDefaultWorld) === "isolated") {
                const r = await execRoute(args.js, undefined);
                // A kept name is why such a script is isolated before the default is asked: the default closes the page to it too.
                pageLegOk = !(r.where === "isolated" && (r.reason === "default" || r.reason === "kept-name"));
            }
            // The WORKER first (docs/spec/SITE_ACCESS.md slice 2): a survey that reads only the run and the box is
            // answered here, where the run's context and pointers live, and never enters the page. One that reaches
            // for the page comes back `needs-page` and goes there only when its page leg is open above (for a run the
            // worker built, a script naming none of `ml.sh`, `ml.current` or a pointer); otherwise it reaches the person.
            // `selfIntrospection` off: no `ml.current` at all, so a survey naming it reaches the person (its script closes
            // the page leg). A run that never has the member was answered above, and `hidden` answers the spellings that miss.
            const snap = currentSource();
            const wantsLog = typeof args.js === "string" && /\bcurrent\b/.test(args.js);
            const log = snap && wantsLog ? await runLogForModel(runId) : undefined;
            // Made once, here, only for a script that names `current`: the person's shared watches are evaluated
            // into it (sw-shared-watches.ts), which is async, and the evaluator asks for the snapshot synchronously.
            // A snapshot that cannot be made is not the run's end: the survey falls through to the person.
            let current: import("../agent/current-context").CurrentSnapshot | undefined;
            try { current = snap && log ? await hostCurrent(snap, log, args.js) : undefined; } catch (e) {
                if (!turnStopped()) recordRunLog(runId, { level: "warn", subsystem: "routing", kind: "current-failed", reason: maskedReason(e instanceof Error ? e.message || e.name : String(e)), detail: { tool: name } });
                return isNoTab(tabId) ? noTabAnswer({ kind: "declined" }, args) : null;
            }
            // ml.sh, for a script that names it: bound to THIS run and the step it runs in, never to anything the script says (the
            // isolated route's binding, above). A script that has STARTED a program is never run again on any leg: see `stoppedAfterCalls`.
            // Only for a run the worker built (as the isolated route is): a page-built run keeps its page leg, where there is no ml.sh.
            const sh = typeof args.js === "string" && call && byWorker() && execNames(args.js).sh
                ? surveySh({ runId, seq: seqBase + call.seq, local: call, signal: abortCtl.signal, tokens: sessionTokens(runId), origin: () => turnByRun.get(runId)?.()?.origin })
                : undefined;
            // ml.tasks.tail, for a script that names ml.tasks: this run's tasks only, and it writes nothing, so the script may run again.
            const tail = typeof args.js === "string" && call && byWorker() && execNames(args.js).tasks
                ? surveyTail({ cell: { runId, key: `survey-${seqBase + call.seq}`, signal: abortCtl.signal }, step: { step: call.step, seq: call.seq }, tokens: sessionTokens(runId) })
                : undefined;
            // ml.vars, for a script that names it: this run's kept values, its changes held back until the script has ended for good.
            const vars = typeof args.js === "string" && call && byWorker() && execNames(args.js).vars ? surveyVars(runId) : undefined;
            // ml.view.compile, for a script that names ml.view: this run's own outputs, minted at this step as an approved exec's are. What it
            // makes is kept only for an answered survey (below). A run covered meanwhile compiles nothing, as in the isolated route's channel.
            const views = typeof args.js === "string" && call && byWorker() && execNames(args.js).view ? stepViews(call.seq) : undefined;
            // ml.fs, for a script that names it: the reads of THIS run's files, on a channel of this script's own, closed when it ends.
            const files = typeof args.js === "string" && call && byWorker() && execNames(args.js).fs ? surveyFs(runId, viewGate) : undefined;
            // The prompt's own condition for naming `ml.sh` (a run the worker built, offered it at its start): a budget trip then names it.
            const shellOffered = byWorker() && !!p.shell;
            // What the survey's members serve reaches it faked (ruling 133), with this run's session's fakes.
            const surveyForms = await sessionFakeForms(runId).catch(() => null);
            // Each clip of the result cuts off any value it would split; the step's hook masks the model's text, `forStored` the render.
            const cut = await cutSnapshot();
            const inWorker = surveyNames();
            const w = await guardSurvey(sh, () => evalReadonlyInWorker(args, {
                ...(snap ? { current: () => current ?? snap({ model: modelNow(), log }) } : {}),
                // ml.settings: a free read, only in a run the worker built (decided from its record, never the script).
                ml: { ...workerReadonlyMl(shownUrl(runId, tabId, tabPageUrl.get(tabId) ?? ""), derefByRun.get(runId), runId, surveyForms, byWorker()), ...(sh ? { sh: sh.host } : {}), ...(tail ? { tasks: { tail: fakedMember("tasks.tail", tail, surveyForms) } } : {}), ...(vars ? { vars: vars.host } : {}), ...(files ? { fs: files.host } : {}), ...(views ? { view: views.survey(viewGate) } : {}) },
                // With no tab no approved exec is given the member either, so nothing is put to the person for it.
                ...(dynamic && !isNoTab(tabId) ? { asking: new Set(["dynamicTools"]) } : {}),
                ...(readsCurrent(p) ? {} : { hidden: new Map([["current", noCurrentText(holdsTool)]]) }),
                live,
                signal: abortCtl.signal,
                ...(shellOffered ? { shell: true } : {}),
                ...(byWorker() ? { byWorker: true } : {}),
                ...(cut ? { cut } : {}),
                ...(inWorker ? { names: inWorker } : {}),
            })).catch(async (e: unknown) => { await vars?.drop(); throw e; }).finally(() => files?.end());
            // A stopped turn keeps nothing, whatever the script answered, nor does a script that goes on from here.
            const ended = (w.kind === "answered" || w.kind === "stopped") && !turnStopped();
            const varsSaid = ended ? await vars?.keep(w.kind === "stopped", turnStopped) : (await vars?.drop(), "");
            const withVars = (result: string): string => varsSaid ? `${result}\n(${varsSaid})` : result;
            // guards: a call that was stopped writes nothing after its stop. Read after the wait for `ml.vars` above.
            const stopped = turnStopped();
            if (w.kind === "stopped") {
                if (!stopped) recordRunLog(runId, { subsystem: "routing", kind: "readonly-sh-stopped", reason: w.why, detail: { tool: name, calls: sh?.started.length ?? 0 } });
                const result = withVars(w.result.result);
                return { ...w.result, result, renderIn: execIn(args.js as string, byWorker()), renderOut: { type: "exec-out", error: result.replace(/^Error: /, "") } };
            }
            if (w.kind !== "needs-page") {
                if (!stopped) {
                    recordRunLog(runId, { subsystem: "routing", kind: "readonly-worker", reason: w.kind === "answered" ? "no-page-reads" : "out-of-dialect", detail: { tool: name } });
                    noteCell(call?.seq, w.cell);
                }
                if (w.kind === "answered") {
                    // As an approved exec's step carries them, and none for a script a budget or a Stop ended.
                    const made = views && !w.cell?.stopped ? await views.end(w.result) : undefined;
                    const notes = made ? [...(execSource(args.js as string, true).templates.length ? [TEMPLATE_AS_STRING_NOTE] : []), ...(made.unread ? [made.unread] : [])] : [];
                    const said = await withNames(files ? files.said(w.result) : w.result, inWorker?.left);
                    return { result: withVars(notes.length ? `${said}\n\n${notes.join("\n")}` : said), renderIn: w.renderIn, renderOut: w.renderOut, ...(made?.views.length && !abortCtl.signal.aborted ? { views: made.views } : {}) };
                }
                // With no tab an approved one runs in the JS sandbox: a script that uses the page or a name the sandbox lacks would
                // fail there, so nobody is asked about it. One that uses an earlier exec's name goes on, and reads that name's own refusal.
                const alone = isNoTab(tabId) && named?.keptName === undefined ? named?.script ?? null : null;
                if (namesPage(alone)) return noTabAnswer({ kind: "needs-page" }, args);
                const missing = missingInSandbox(alone);
                if (missing.length) {
                    const text = noTabExecMissing(missing, noTabExecOffer());
                    if (!turnStopped()) recordRunLog(runId, { subsystem: "routing", kind: "no-tab-missing-name", reason: "sandbox-lacks", detail: { tool: name, names: missing.length } });
                    return { result: text, renderIn: execIn(args.js as string, byWorker()), renderOut: { type: "exec-out", error: text.replace(/^Error: /, "") } };
                }
                // That sandbox has no `ml.fs` either, so nobody is asked about a script that names it.
                if (files && isNoTab(tabId)) {
                    const text = noTabExecFsReads(noTabExecOffer());
                    if (!turnStopped()) recordRunLog(runId, { subsystem: "routing", kind: "no-tab-fs", reason: "sandbox-lacks", detail: { tool: name } });
                    return { result: text, renderIn: execIn(args.js as string, byWorker()), renderOut: { type: "exec-out", error: text.replace(/^Error: /, "") } };
                }
                // Outside the dialect: to the gate, with a tab or without.
                return null;
            }
            // Nor a page leg with no tab.
            if (isNoTab(tabId)) return noTabAnswer({ kind: "needs-page" }, args);
            // Names go into the page's heap only as that page's own data, and only into the document its place was read of.
            const here = async (): Promise<{ doc: string | undefined; place: string }> => {
                // Both of one read: an address read apart from the document could be the next page's.
                const f = await topFrame(tabId) as { documentId?: string; url?: string } | null;
                return { doc: f?.documentId, place: placeOf(f?.url || "", f?.documentId) };
            };
            const all = surveyNames(), inPage = all && (all.given.size || all.declared.length || all.deletes.length) ? all : undefined;
            const at = inPage ? await here() : undefined;
            if (inPage?.given.size && !(at?.doc && surveyReach(named!.script!, named!.record).mayEnter(at.place))) pageLegOk = false;
            // guards: a call that was stopped writes nothing after its stop.
            if (turnStopped()) return null;
            if (!scriptLegOk || !pageLegOk) {
                recordRunLog(runId, { subsystem: "routing", kind: "readonly-worker", reason: scriptLegOk ? "world-isolated" : "script-isolated", detail: { tool: name } });
                noteCell(call?.seq, { realm: "worker", why: { kind: "routing" } });
                return null;
            }
            // The page evaluates it from here: of what it reports, the cell's facts keep only what the worker decides.
            noteCell(call?.seq, { realm: "page" });
            // Live console lines reach the loop's fan the way a delegated tool's do (delegateStreams). Dropped
            // BEFORE returning, so a chunk still in flight from a refused try cannot land after the loop's
            // discard: it finds no sink.
            if (live) delegateStreams.set(runId, live.push);
            // STOP reaches the survey in the page too: the loop has stopped waiting for it (agent-loop.ts
            // `orStopped`), and the page halts its interpreter at the next await. Fire-and-forget: a tab that
            // cannot be told has a survey bounded by its own budget, whose answer nothing reads.
            const tell = (only?: { survey: string }): void => { void chrome.tabs.sendMessage(tabId, { type: "CANCEL_TOOL_IN_PAGE", payload: { runId, ...only } }).catch(() => {}); };
            const tellStop = (): void => tell();
            abortCtl.signal.addEventListener("abort", tellStop, { once: true });
            // The worker waits for this survey no longer than the silence cap (page-reachable.ts). Past it the call asks the
            // person, as a refused one does, and the page is told to end THIS survey: nobody stopped the run.
            const survey = crypto.randomUUID();
            let silent = false;
            try {
                const answerShape = workerAnswer() ? await answerShapeFor(runId) : undefined;
                const env = await sendTool({ runId, name, args: byWorker() ? withoutWorld(args) : args, readonlyTry: true, stream: !!live, survey, ...(answerShape ? { answerShape } : {}), ...(inPage ? { names: namesToPage(inPage) } : {}) }, live?.push, inPage?.given.size ? at?.doc : undefined)
                    .catch((e: unknown) => { silent = e instanceof PageUnreachable && e.state === "silent"; return null; }) as Partial<import("../contract").PageToolEnvelope> | null;
                // Only an answered survey's changes count: a refused try leaves nothing behind, as on the page.
                // Nor a survey's that answered after Stop: the loop stopped reading it (agent-loop.ts `orStopped`).
                if (answerShape && env?.readonly && env.answerOps !== undefined && !abortCtl.signal.aborted) await replayOps(env.answerOps);
                if (silent) {
                    tell({ survey });
                    if (!turnStopped()) noteCell(call?.seq, { realm: "page", why: { kind: "no-answer" } });
                }
                if (!turnStopped()) recordRunLog(runId, { subsystem: "routing", kind: "readonly-page", reason: env?.readonly ? "reads-page" : silent ? "page-silent" : "refused-in-page", detail: { tool: name } });
                if (!env?.readonly) return null;
                // A page that changed meanwhile: what it left is of neither place for certain.
                const left = inPage ? readLeft(env.names, inPage) : undefined;
                const place = at && (await here()).doc === at.doc ? at.place : "none";
                return { result: await withNames(env.result || "", left, place), renderIn: env.renderIn, renderOut: env.renderOut, reused: env.reused };
            } finally {
                abortCtl.signal.removeEventListener("abort", tellStop);
                if (live && delegateStreams.get(runId) === live.push) delegateStreams.delete(runId);
            }
        };
        /**
         * An APPROVED exec of a run with no tab (JS_SANDBOX.md, "What happens to tier 1's refusal"). With
         * `autoApproveReadonly` off it was not classified before its card, so it is here, once: a script inside the
         * dialect is the survey's, one that needs a page reads C2 without running. Anything else, and every approved exec
         * with the setting on (classified before the gate: a second survey would repeat its effects), runs in the JS
         * sandbox, as the script the card showed. The cell's `ml` has no page URL: nothing is free as a current page.
         */
        const noTabExec = async (args: Record<string, unknown>, live: Parameters<ReadonlyTry>[2], call: Parameters<ReadonlyTry>[3]): Promise<ToolRunResult> => {
            const js = args.js;
            if (typeof js !== "string") return { result: `Error: invalid arguments for "exec": "js" must be a string.` };
            if (!p.autoApproveReadonly) {
                const surveyed = await noTabExecOnly((n, a, l, c) => readonlyTry(n, a, l, c, true))("exec", args, live, call);
                if (surveyed) return surveyed;
            }
            const named = await namesFor(js), namesNo = namesRefusal(named.script, named.record) ?? noTabNamesRefusal(named.keptName);
            // guards: a call that was stopped writes nothing after its stop. No wait stands between this check and the cell's start.
            if (turnStopped()) return { result: `Error: ${TURN_STOPPED}.` };
            noteUsedNames(call?.seq, named);
            if (namesNo) return { result: namesNo, renderIn: execIn(js, byWorker()) };
            noteCell(call?.seq, { realm: "sandbox" });
            jsCellRan = true;
            const cell = runJsCell({ run: runId, script: js, stopped: turnStopped, ...(call ? { step: { seq: seqBase + call.seq, local: { step: call.step, seq: call.seq } } } : {}) });
            // The run's Stop ends the cell where it is (`endJs` on abort); the loop's `orStopped` already ends the step without
            // waiting for this answer, so nothing here races it again.
            const r = await cell;
            if (!turnStopped()) noteCell(call?.seq, { realm: "sandbox", wire: r.wire });
            // Scrubbed BEFORE the cut, as one text each: a registered value split by the cut would leave its prefix behind.
            // The loop's `forModel` hook then finds nothing left to cut, so what it would carry is owed here: where each
            // cut landed (`redactions`, SECRET_HANDLES.md "Cuts made inside a tool") and its execution-log record.
            const counts: Record<string, number> = {};
            let changed = false;
            const scrub = async (t: string): Promise<{ text: string; cuts: import("../secret-registry").RedactionCut[] }> => {
                const o = await forModel(t);
                for (const [k, n] of Object.entries(o.counts)) counts[k] = (counts[k] ?? 0) + n;
                if (o.changed) changed = true;
                return { text: o.text, cuts: o.cuts };
            };
            /** The step's result from its parts, each scrubbed or each as the cell wrote it. */
            const shape = (logs: { text: string; cuts?: import("../secret-registry").RedactionCut[] }[], body: { text: string; cuts?: import("../secret-registry").RedactionCut[] }) => {
                const lines = logs.map((l) => l.text);
                const logCuts = { console: logs.map((l) => l.cuts) };
                if (r.ok) {
                    const f = formatReadonlyExec(body.text, lines, undefined, r.droppedLogChars, args.maxChars, { ...logCuts, value: body.cuts });
                    return { result: f.result, ...(f.render ? { render: f.render } : {}), redactions: f.redactions ?? [] };
                }
                const c = lines.length ? formatReadonlyExec("", lines, undefined, r.droppedLogChars, args.maxChars, logCuts) : undefined;
                const f = c ? c.result.replace(/\n\nvalue: $/, "") : "";
                const head = f ? `${f}\n\nError: ` : "Error: ";
                return { result: `${head}${body.text}`, render: { type: "exec-out", error: body.text } as import("../contract").RenderDescriptor, redactions: [...(c?.redactions ?? []), ...shiftCuts(body.cuts, head.length)] };
            };
            const raw = { logs: r.logs.map((l) => ({ text: l.text })), body: { text: r.ok ? (r.value === undefined ? "(undefined)" : typeof r.value === "string" ? r.value : (() => { try { return JSON.stringify(r.value) ?? String(r.value); } catch { return String(r.value); } })()) : r.message + (r.stop === "threw" ? fetchFieldHint(r.message, js) : "") } };
            const shaped = shape(await Promise.all(raw.logs.map((l) => scrub(l.text))), await scrub(raw.body.text));
            // The execution-log record is the hook's (its `forModel` below), one for the call: this scrub's names and key
            // ride to it on the result, and the hook adds what its own scrub cut (a value spanning two parts). The key is
            // built from parts that crossed `forPerson` whole, before the clip, so a value the clip splits leaves no prefix.
            const key = () => forPerson(shape(raw.logs.map((l) => ({ text: forPerson(l.text) })), { text: forPerson(raw.body.text) }).result);
            const note = redactedNote(counts);
            return { result: note ? `${shaped.result}${note}` : shaped.result, renderIn: execIn(js, byWorker()), ...(shaped.render ? { renderOut: shaped.render } : {}), ...(shaped.redactions.length ? { redactions: shaped.redactions } : {}), ...(changed ? { scrubbed: { counts, key: key() } } : {}) };
        };
        // The discarded writes parked while no turn ran (sw-files-lost.ts) are queued beside the parked task results.
        Promise.all([hydrateTasks(runId).catch(() => { /* an unreadable table starts empty */ }), openFilesLost(runId).catch(() => { /* none parked */ })]).then(() => { openTaskTable(); return runBackgroundAgent(
            { task: turnTask, systemPrompt, pageContext: p.pageContext, tools: toolMetas, model: p.model, think: p.think, ...(p.sampling ? { sampling: p.sampling } : {}), maxSteps: p.maxSteps, autoApprovePython: p.autoApprovePython, autoApproveSelfSource: p.autoApproveSelfSource, unattended: p.unattended, toolTokens: p.toolTokens, stream: p.stream, ...(p.origin ? { origin: p.origin } : {}), runId, seqBase, callUsages: turnUsages, tokenStore: sessionTokens(runId), renderSite: () => originOf(tabPageUrl.get(tabId) ?? site?.origin) ?? undefined, labelMatch: p.labelMatch, resumeMessages, images: p.images,
              // A resumed turn follows a PERSON (a follow-up, Continue, Retry) — except a run resurrected after the
              // worker was evicted, where nobody was waited on.
              ...(resumeMessages && !resurrected ? { after: "human" as const } : {}) },
            {
                callModel: async (messages, opts) => {
                    stepAsked = stepBase + ((opts?.step as number) || 0);
                    // A worker just started has not read the registry yet, which is not one that cannot be read.
                    await registryReady().catch(() => { /* the check below says what that means for this send */ });
                    // First of all, before the resumed history's own scrub below withholds results it cannot check: a held step
                    // leaves the history as it was, for the Retry after the repair. The send checks again.
                    checkHistory(messages);
                    // The run's page URL is read through privacy's answer for it (gate 6): filled here, before each request,
                    // so the step's synchronous reads find it.
                    const warm = warmRunCover(runId, tabId, [p.pageUrl]);
                    if (warm) await warm;
                    // A resumed history was written before this run, perhaps before the scrub or under another config: its
                    // tool results reach the model again here, so they cross `forModel` too, once, in place (and are stored so).
                    if (!historyScrubbed) {
                        historyScrubbed = true;
                        if (resumeMessages?.length) await forModelHistory(messages, rescrubUsers ? await forTurn({ site: !!site }) : undefined);
                        // A session that comes back after an archive is told once, before its first step, that its run policies went. A SYSTEM
                        // message, never a user one: the note is the worker's, and must not read as the person's words.
                        // Only a resume the person started (`builtBy` is the worker's to set): a page naming a hash must not be told, or consume, another origin's note.
                        const gone = resumeMessages?.length && p.builtBy === "worker" ? takeArchiveNotice(runId) : undefined;
                        if (gone) { (messages as { role: string; content: string }[]).push({ role: "system", content: gone }); recordRunLog(runId, { subsystem: "policy", kind: "archive-told", reason: "archived" }); }
                        // A run the person moved to another tab since its last turn is told so, the same way (move-run.ts).
                        const moved = resumeMessages?.length && p.builtBy === "worker" ? takeMovedNote(runId) : undefined;
                        if (moved) (messages as { role: string; content: string }[]).push({ role: "system", content: moved });
                    }
                    // A move the person asked for while this turn ran lands HERE (MOVE_RUN.md, shape (b), slice 2): every call
                    // of the previous step has answered and this request has not gone out, so nothing in flight points at the
                    // old tab. The model is told as a move between turns tells it, with the new page's context as an arrival's.
                    const liveMove = await applyLiveMove(runId, liveTurn);
                    refuseIfStopped(turnStopped);   // stopped while the tab took the tools: no request goes out
                    if (liveMove) {
                        const info = liveMove.pageInfo ? `\n\nYou are now on the new page:\n${capPageContext(liveMove.pageInfo, byWorker(), await cutSnapshot() ?? undefined)}` : "";
                        (messages as { role: string; content: string }[]).push({ role: "system", content: liveMove.note + info });
                    }
                    // WHAT THIS REQUEST IS FOR: an agent step, in this run's session (see RequestHint).
                    const hint: RequestHint = { use: "agent", session: hintSession(runId), ...(opts?.after ? { after: opts.after } : {}) };
                    // Thread the run's abort signal so a CANCEL_RUN kills a slow in-flight generation, not
                    // just stops at the next step boundary.
                    if (p.stream) {
                        // Opt-in streaming: emit the thinking/reply LIVE (throttled) so a long reasoning phase
                        // shows its text instead of a frozen token count. streamAgentTurn accumulates tool_calls
                        // too, so the loop still gets its authoritative { content, tool_calls } at the end.
                        const rawStep = (opts?.step as number) || 0, step = stepBase + rawStep;
                        let last = 0;
                        let tokens: number | undefined, reasoningTokens: number | undefined;
                        let calls: import("../contract").LiveToolCall[] | undefined;
                        const flush = (acc: { reasoning: string; content: string; tokens?: number; reasoningTokens?: number; calls?: import("../contract").LiveToolCall[] }): void => {
                            if (abortCtl.signal.aborted) return;
                            last = Date.now();
                            if (acc.tokens != null) tokens = acc.tokens;
                            if (acc.reasoningTokens != null) reasoningTokens = acc.reasoningTokens;
                            fanEvent({ kind: "agent-stream", id: runId, ts: last, save: false, session: { hash: runId, turn: step }, step, localStep: rawStep,
                                ...(acc.reasoning ? { reasoning: acc.reasoning } : {}), ...(acc.content ? { content: acc.content } : {}),
                                ...(tokens != null ? { tokens } : {}), ...(reasoningTokens != null ? { reasoningTokens } : {}),
                                // The call being WRITTEN, so a long argument (a script, a document) is watched arriving
                                // rather than appearing whole when the model stops.
                                ...(acc.calls?.length ? { calls: acc.calls } : {}) });
                        };
                        const r = await streamAgentTurn({ messages, tools: toolDefs, model: modelNow(), think: p.think, ...(p.sampling ? { sampling: p.sampling } : {}), hint },
                            (acc) => {
                                // Kept even when this delta is throttled away, so the next one out — or the final
                                // flush — carries the newest count rather than the last one that happened to fan.
                                if (acc.tokens != null) tokens = acc.tokens;
                                if (acc.reasoningTokens != null) reasoningTokens = acc.reasoningTokens;
                                if (acc.calls) calls = acc.calls;
                                // A phase CHANGE goes out immediately and unthrottled — there are a handful per
                                // turn, and it is the edge the live bar draws its divider at. Text deltas stay
                                // throttled; they are continuous.
                                if (acc.phaseChanged) emitTurn(rawStep, acc.phases);
                                if (Date.now() - last >= STREAM_EMIT_MS) flush(acc);
                            }, abortCtl.signal, checkHistory);
                        // Final: land the last delta even if throttled. The calls as last written go too, so the preview holds until
                        // the step that runs them replaces it rather than blinking out in the gap before it.
                        flush({ reasoning: r.reasoning || "", content: r.content || "", ...(calls ? { calls } : {}) });
                        return { content: r.content, tool_calls: r.tool_calls, reasoning: r.reasoning, usage: r.usage };
                    }
                    const r = await fetchLLM({ messages, tools: toolDefs, model: modelNow(), think: p.think, ...(p.sampling ? { sampling: p.sampling } : {}), raw: true, hint }, abortCtl.signal, checkHistory) as { content: string | null; tool_calls: ToolCall[]; reasoning: string | null; usage: TokenUsage | null };
                    return { content: r.content, tool_calls: r.tool_calls, reasoning: r.reasoning, usage: r.usage };
                },
                // Every result crosses into the model's context here, without the config's secrets; the text as the tool
                // wrote it goes to the execution log's `key`, which the person reads and the model never does.
                // The `key` keeps the backend's own secrets for the person, never a registered value (forPerson).
                forModel: async (name, result, inner, innerScrub) => {
                    const loose = readFromPage(name);
                    const r = await forModel(result, loose);
                    // One record for the call, whichever scrubs cut: a scrub inside the tool (`innerScrub`) brings its names
                    // and its key, the text as the tool wrote it before either scrub.
                    const names = Object.keys({ ...innerScrub?.counts, ...r.counts }).sort();
                    const registered = names.length > 0;
                    if (r.changed || innerScrub) recordRunLog(runId, { level: "warn", subsystem: "tool", kind: "scrubbed", reason: registered ? "registered-secret" : "config-secret", key: innerScrub?.key ?? forPerson(result, loose), detail: { tool: name, ...(registered ? { names: names.join(",") } : {}), ...(r.spread ? { spread: r.spread } : {}) } });
                    // The cuts ride beside the text (the count line only appends, so they hold for it): the views draw a pill
                    // only where the scrub recorded one (SECRET_HANDLES.md, "Where the scrub cut").
                    // A scrub inside the tool cut first (`inner`, SECRET_HANDLES.md "Cuts made inside a tool"): this one steps
                    // over its markers, and its cuts are carried into this text beside this scrub's own.
                    // A bench variant's count line names the Secrets section (secrets-docs-arm.ts); unchanged in what ships.
                    // A hand-over decided during this call changes what the model is offered from its next request: the names it
                    // lost are said once, here, in the result of the call it happened in (`reoffer`).
                    await handOverSettled(tabId);
                    const removed = toolsRemovedLine(reoffer());
                    // A pipe over masked text (fetch_url's, dereference's) leaves this scrub nothing to find: the markers its output
                    // shows (`innerScrub.shown`, at most what its mask took) are counted in the line as this scrub's own are.
                    const noted = { ...r.counts };
                    for (const [n, c] of Object.entries(innerScrub?.shown ?? {})) noted[n] = (noted[n] ?? 0) + c;
                    // Only the person can put the store right, so the model is told who can. A run a page built keeps the plain
                    // sentence: its page may read the result, and learns nothing about the store.
                    const repair = r.failed && registryNeedsRepair() && p.builtBy === "worker" && byWorker() ? ` ${SECRETS_NEED_REPAIR}` : "";
                    const text = r.text + repair + withSecretsAtMark(r.text, withSecretsPointer(redactedNote(noted), modelTools), modelTools, name);
                    return { text: removed ? `${text}\n\n${removed}` : text, redactions: carryCuts(inner, result, r.text, r.cuts) };
                },
                scrubText: (text, live, printed) => live ? forLive(text, printed) : forPerson(text),
                scrubStored: forStored,
                // Judged when the step is written: a tab covered while the call ran keeps none of its lines (PRIVACY_MODE.md).
                keepOutput: async (printed) => await runCovered(runId, isNoTab(tabId) ? null : tabId) ? undefined : forKeptOutput(printed),
                // A call routed for the page-built run it was, whose run is handed to the worker before it is sent (a revoke while
                // it was being built, nav-handover.ts), is built again as the worker's run: never sent to the page as it was.
                // A page the run is held on (nav-arrival.ts) runs nothing of it: the call is answered by the hold, or waits for
                // the person's answer and carries it (`withArrival`).
                // Stamped here, with its turn's abort read in the same step: a call of a stopped turn goes no further (sw-call-dispatch.ts).
                delegateTool: (name, args, onStream, call) => !noteDispatch(runId, call ? seqBase + call.seq : undefined, abortCtl.signal) ? Promise.resolve({ result: `Error: ${TURN_STOPPED}.` }) : name === "exec" && isNoTab(tabId) ? noTabExec(args, undefined, call) : withArrival(call, () => withShCalls(runId, call ? seqBase + call.seq : undefined, () => againIfHandedOver(async () => {
                    // This call's own key for the grants it mints on the tab (sw-consent.ts): another run on the same tab
                    // ending its call drops only its own.
                    const callKey = {};
                    // Every routing decision below reads `byWorker()`: a navigation's hand-over must be decided first.
                    await handOverSettled(tabId);
                    // compile_view is answered here, for a run the worker built only, minted at this call's step (the one
                    // compile ml.view's exec path reaches, sw-view-compile.ts). A page-built run's start drops the name
                    // (PAGE_RUN_UNUSABLE_BUILTINS); the refusal below is the backstop, and never reaches the worker's values.
                    if (name === "compile_view") {
                        if (!byWorker()) return { result: COMPILE_VIEW_PAGE_RUN };
                        if (!call) return { result: COMPILE_VIEW_NOT_RUN };
                        if (turnStopped()) return { result: `Error: ${TURN_STOPPED}.` };
                        const mint = { runHash: runId, seq: seqBase + call.seq, n: 0 };
                        // A tool's name is a handle here, bound to its latest output's id (the record keeps that id, `r.handle`),
                        // and a value past the panel's copy is refused.
                        const held = runHeldValues(runId, true);
                        // The step's saved record of the view, for the sidebar's `| view:` embed (ViewRecord): written here only.
                        let record: Promise<import("../contract").ViewRecord | null> = Promise.resolve(null);
                        try {
                            const result = await compileViewTool(defineTool, { compile: async (t, h, name) => { const r = await compileView(t, h, mint, held, name); refuseIfStopped(turnStopped); record = viewRecordOf(r, t, "handle" in r ? r.handle : h, 0, scrubForModel, name); return r; } }).run(args) as string;
                            const v = await record;
                            return { result, ...(v ? { views: [v] } : {}) };
                        }
                        catch (e) { return { result: `Error: ${(await forRunError({ error: (e as Error)?.message || String(e) })).error}` }; }
                    }
                    // Routed for the page that built the run: sent only while the run is still the page's (`sendTool`).
                    const pageRouted = !byWorker();
                    // Where an approved exec of a run the worker built runs (exec-routing.ts): the page's world, an isolated
                    // world on the same tab (sw-isolated-exec.ts), or nowhere. Decided before any grant is minted on the tab.
                    const js = name === "exec" && byWorker() && typeof (args as { js?: unknown }).js === "string" ? (args as { js: string }).js : undefined;
                    let execNote: string | undefined, execDoc: string | undefined, pageNamed: NamesRecord | undefined, pageScript: ScriptNames | null = null;
                    // The route is decided here, so the page is not told which world was asked for: it sees the call only when
                    // the call runs in its world, where that is no news.
                    const pageArgs = name === "exec" ? withoutWorld(args as Record<string, unknown>) : args;
                    // A page-built run's exec runs in its page's world or not at all. Unpinned on purpose: it stands in front of an
                    // approval's edited `arguments` (`args = d.arguments` in agent-loop.ts), which no resolve path produces today.
                    if (name === "exec" && !byWorker()) { const refused = pageWorldRefusal((args as { world?: unknown }).world); if (refused) return { result: refused }; }
                    if (js !== undefined) {
                        // The document FIRST, then its URL: the call is pinned to that document, so a navigation after this
                        // read makes the send fail instead of landing on the next page, whatever the URL then says. The URL
                        // is the browser's, not the run's start page (a worker that restarted has no navigation record).
                        execDoc = await documentOn(tabId);
                        // Again after the approval, which may have waited long enough for the page to change.
                        const named = await namesFor(js), namesNo = namesRefusal(named.script, named.record);
                        if (!turnStopped()) noteUsedNames(call?.seq, named);
                        if (namesNo) return { result: namesNo, renderIn: execIn(js, byWorker()) };
                        const route = await execRoute(js, (args as { world?: unknown }).world);
                        recordRunLog(runId, { subsystem: "routing", kind: `exec-${route.where}`, reason: route.reason, detail: { tool: name, ...(route.where === "isolated" ? { how: route.how } : {}) } });
                        if (route.where === "refused") return { result: route.result, renderIn: execIn(js, byWorker()) };
                        if (route.where === "isolated") {
                            const snap = currentSource();
                            // Never unpinned: what it is given is the run's, so with no document to hold it to, it does not run.
                            if (!execDoc) return { result: "Error: could not tell which page the tab holds now, so this exec was not run. Run it again.", renderIn: execIn(js, byWorker()) };
                            const reads = await preReadsFor(runId, js, true, true);
                            // ml.sh, for a script that names it: bound to THIS run and the step it runs in, never to anything the
                            // script says. Each call is judged by a policy or asked of the person inside the step (sw-shell-call.ts).
                            const shCtx = execNames(js).sh && call ? { runId, seq: seqBase + call.seq, local: call, signal: abortCtl.signal, tokens: sessionTokens(runId), origin: () => turnByRun.get(runId)?.()?.origin } : undefined;
                            // Under its lease (sw-exec-task.ts): past it the call answers "detached" and the exec runs on as a task of
                            // this turn. Its served ml.sh calls have leases of their own, so their time is not charged to it.
                            const expectMs = execExpectMs((args as { expect_ms?: unknown }).expect_ms);
                            const canDebug = route.how === "cdp" || (!!(await getConfig()).cdp && await hasDebuggerPermission());
                            const docNow = execDoc;
                            const lost = await lostLines(named.script);
                            // The task this exec became at its detach, set by the lease alone: a served call after it asks as that
                            // task's (sw-asks.ts `AskRequest.task`), stamped when it reached the worker.
                            let isoTask: string | undefined;
                            // This exec as a waiter on the run's tasks, for a script that names ml.tasks: made when it starts, told of
                            // its own detach, and settled below when it ends attached (its task's end settles it otherwise).
                            let isoCell: CodeCell | undefined;
                            const taskNow = (): { task?: { id: string; arrivedAt: number } } => isoTask !== undefined ? { task: { id: isoTask, arrivedAt: Date.now() } } : {};
                            const leased = await usingJsNames(runId, () => leaseExec<Awaited<ReturnType<typeof runIsolatedExec>> & { views?: import("../contract").ViewRecord[] }>({ runId, tabId, code: js, ...(call ? { seq: seqBase + call.seq } : {}), expectMs, onAsk: (args as { on_ask?: unknown }).on_ask, how: route.how, canDebug, onStream, onDetach: (task) => { isoTask = task; if (isoCell) cellDetached(isoCell, task); },
                                late: (r) => ({ status: r.result.startsWith("Error:") ? "failed" : "done", text: r.result, result: null, ...(r.views?.length ? { views: r.views } : {}) }),
                                run: async (ctl) => {
                            ctl.onBody(null);   // nothing of the script is in the page yet
                            let shWaited = 0;
                            const sh = shCtx ? async (c: "run" | "read" | "put", a: unknown[]) => {
                                const ctx = { ...shCtx, ...taskNow() };
                                const r = await ctl.inner(() => c === "run" ? shRun(ctx, a) : c === "put" ? shPut(ctx, a) : shRead(ctx, a));
                                // The script's world shares the page's DOM: an error's text crosses scrubbed, as a page's would.
                                if ("error" in r) return { ...r, error: (await forPage({ error: r.error })).error };
                                const w = "ok" in r ? (r.ok as { waitedMs?: unknown } | null)?.waitedMs : undefined;
                                if (typeof w === "number") shWaited += w;
                                return r;
                            } : undefined;
                            // ml.tasks, for a script that names it: THIS run's tasks (sw-ml-tasks.ts). Not under `ctl.inner`: a wait is the
                            // exec's own time, so past its lease the exec detaches and waits on as a task. Its answer crosses faked, its
                            // error scrubbed; the fakes are read first, since a wait whose answer could not cross would have claimed it.
                            const cell: CodeCell | undefined = execNames(js).tasks && call ? { runId, key: `exec-${ctl.tag}`, signal: ctl.signal } : undefined;
                            isoCell = cell;
                            const tasks = cell && call ? async (c: TasksCall, a: unknown[]): Promise<IsoAnswer> => {
                                if (!forms) return { error: FORMS_UNREADABLE };
                                try { return { ok: fakeValue(await tasksCall({ cell, step: { step: call.step, seq: call.seq }, tokens: sessionTokens(runId) }, c, a), forms, true) }; }
                                catch (e) {
                                    const error = (await forPage({ error: (e as Error)?.message || String(e) })).error;
                                    return e instanceof TaskCallError ? { error, code: e.code, ...(e.task ? { task: e.task } : {}) } : { error };
                                }
                            } : undefined;
                            // ml.fs, for a script that names it: reads of THIS run's session, on a channel of this exec's own
                            // in the offscreen document (sw-fs-call.ts), closed when the exec ends.
                            const fsCall = execNames(js).fs ? fsCallFor(runId) : undefined;
                            // ml.vars, for a script that names it in a run the worker built: THIS run's values (sw-vars-door.ts).
                            const vars = execNames(js).vars && p.builtBy === "worker" ? varsForExec(runId) : undefined;
                            // ml.view, for a script that names it: compiles against THIS run's own handles, minted at this step
                            // (sw-view-compile.ts). Its answer carries no value; an error crosses scrubbed, as ml.sh's does.
                            // Each view the cell compiles is recorded on the step (ViewRecord), by this host only (sw-view-exec.ts).
                            const view = execNames(js).view && call ? stepViews(call.seq) : undefined;
                            // What the worker serves the script reaches it faked (ruling 133): its stored columns and settings.
                            const forms = await sessionFakeForms(runId).catch(() => null);
                            // ml.dynamicTools, for a script that names it in a run the worker built with the function surface on, while it
                            // is still on (docs/spec/FUNCTION_SURFACE.md, "The setting"):
                            // the run's own server tools, each call asked of the person inside THIS step (sw-ml-dynamic.ts). Its
                            // answer crosses faked, its error scrubbed, as ml.sh's does.
                            const dynOn = !!call && await callsDynamicTools(js);
                            const cuts = dynOn ? answerCuts() : undefined;
                            const dyn = dynOn && call ? async (a: readonly unknown[]): Promise<IsoAnswer> => {
                                const at = taskNow();
                                // The switch at the CALL, as the wire reads it (sw-ml-wire.ts): turned off while the exec runs, no
                                // card is raised and nothing is sent. A setting that cannot be read is off.
                                if (!await getConfig().then((c) => c.functionSurface === true, () => false)) return { error: ISO_DYN_OFF, code: ISO_DYN_OFF };
                                try {
                                    // A run resumed after a worker restart holds its server tools' descriptors only: rebuilt here,
                                    // as a top-level call rebuilds them (python_exec, a worker tool, has them rebuilt before its cell).
                                    await ensureLocalTools(runId, p, tabId, tabUrlNow, pyMedia).catch(() => { /* the call answers that the tool is not the run's */ });
                                    const text = await ctl.inner(() => dynamicToolCall({ runId, step: { seq: seqBase + call.seq }, ...at, ...(cuts ? { cuts } : {}), stopped: turnStopped, charge: () => {} }, a));
                                    if (!forms) return { error: FORMS_UNREADABLE };
                                    return { ok: fakeValue(text, forms, true) };
                                } catch (e) { return { error: (await forCodeError({ error: (e as Error)?.message || String(e) }, (e as { code?: unknown })?.code)).error, ...(typeof (e as { code?: unknown })?.code === "string" ? { code: (e as { code: string }).code } : {}) }; }
                            } : undefined;
                            // Each clip of the console cuts off any value it would split; the step's hook masks the model's text, `forStored` the render.
                            const cut = await cutSnapshot();
                            const script = named.script;
                            let left: NamesReport | undefined;
                            // The read-only execs' names it uses become variables of its world.
                            const give = usedNames(script, named.record).filter((n) => named.record.names[n].data && n in named.copies)
                                .map((name) => ({ name, copy: named.copies[name].copy, isConst: named.record.names[name].kind === "const" }));
                            const given = new Map(give.map((g) => [g.name, named.record.names[g.name].step]));
                            const out = await runIsolatedExec({
                                ...(script ? { names: { names: script, key: await jsNamesKey(runId), scoped: named.keptName !== undefined, max: NAMES_MAX - Object.values(named.record.names).filter((n) => n.data).length + give.length, give, drop: named.record.stale } } : {}),
                                onNames: async (end) => {
                                    left = end;
                                    const copies = await checkedCopies(end.copies ?? []);
                                    return changeJsNames(runId, (r, shelf) => afterExec(r, script!, { ...end, copies }, { world: { documentId: docNow, how: route.how, tabId }, step: call ? seqBase + call.seq : null, given }, shelf));
                                },
                                maxChars: (args as { maxChars?: unknown }).maxChars,
                                ...(cut ? { cut } : {}), ...(cuts ? { cuts } : {}),
                                tabId, runId, js, how: route.how, reason: route.reason, reads, onStream: ctl.stream, tag: ctl.tag, onContext: ctl.onContext, onBody: ctl.onBody, atStop: ctl.atStop, stopped: ctl.stopped, documentId: docNow, sh: !!sh, tasks: !!tasks, fs: !!fsCall, vars: !!vars, view: !!view, dynamicTools: !!dyn,
                                // What the world may ask for while it runs: re-pipes of what it was sent, those stored tables, ml.sh, ml.tasks, ml.fs, ml.vars and ml.view.
                                serve: ctl.guard((view?.noted ?? ((x) => x))(isoServer(runId, reads, { deref: wholeDerefFor(runId), holders: valueHolders, columns: (key, names, opts, plan) => readStoredColumns(key, names, opts, forms, plan), ...(sh ? { sh } : {}), ...(tasks ? { tasks } : {}), ...(fsCall ? { fs: fsCall.fs, fsWrites: EXEC_FS_WRITES } : {}), ...(vars ? { vars } : {}), ...(view ? { view: view.serve } : {}), ...(dyn ? { dyn } : {}) }))),
                                // Made only for a script that names it, as a survey's is (tryReadonly below).
                                // The person's settings, read now, for a script that names them in a run the worker built.
                                ...(p.builtBy === "worker" && execNames(js).settings ? { settings: fakedMember("settings", async () => settingEntries(await getConfig()), forms) as () => Promise<Record<string, unknown>> } : {}),
                                ...(snap && execNames(js).current ? { current: async () => hostCurrent(snap, await runLogForModel(runId), js) } : {}),
                            }).finally(() => fsCall?.end());
                            // A reading taken after a wait for the person is not simultaneous with one taken before: say so.
                            // A compile the script did not wait for is still finished here, so its view or its refusal is not lost.
                            const { views: made, unread } = view ? await view.end(out.result) : { views: [], unread: "" };
                            // With the result of a run privacy mode covers, its views are dropped too.
                            const views = made.length && await runCovered(runId, tabId) ? [] : made;
                            const nameLines = [...lost, notKeptLine(left?.full ?? []), out.result.startsWith("Error:") ? pageNameHint(out.result, named.record) : ""].filter(Boolean);
                            if (nameLines.length) out.result = `${out.result}\n\n${nameLines.join("\n")}`;
                            const spaced = { ...out, result: withDeletedSaid(withNoSpace(out.result, fsCall?.noSpace()), fsCall?.deletedSaid() ?? []) + (unread ? `\n${unread}` : ""), ...(views.length ? { views } : {}) };
                            return shWaited >= 1000 ? { ...spaced, result: `${spaced.result}\n(ml.sh waited ${Math.round(shWaited / 1000)} s for the person to approve.)` } : spaced;
                                },
                            })).catch((e) => { if (isoCell) cellEnded(isoCell, false); throw e; });
                            if ("detached" in leased) return { result: leased.detached.text, renderIn: execIn(js, byWorker()), ...(leased.detached.redactions ? { redactions: leased.detached.redactions } : {}) };
                            // What it read is not delivered again when it ended well; a failed or stopped one hands it back.
                            const collected = isoCell ? cellEnded(isoCell, !leased.result.startsWith("Error:") && !abortCtl.signal.aborted) : "";
                            return collected ? { ...leased, result: `${leased.result}\n\n${collected}` } : leased;
                        }
                        execNote = route.note;
                        const lost = await lostLines(named.script);
                        if (lost.length) execNote = [execNote, ...lost].filter(Boolean).join("\n");
                        pageNamed = named.record;
                        if (route.where === "main") pageScript = named.script;
                        // A page's-world exec never detaches: an estimate it was given is said to be ignored.
                        if (execExpectMs((args as { expect_ms?: unknown }).expect_ms) !== null) execNote = execNote ? `${execNote}\n${EXEC_EXPECT_IGNORED_NOTE}` : EXEC_EXPECT_IGNORED_NOTE;
                    }
                    // Reaching here means the call is AUTHORIZED (approved / auto / cached alike). Mint the
                    // choke-point grants for the privileged sub-ops this tool will make, bound to the exact
                    // resources in its args — an untrusted page's FETCH_SHEET / full PYTHON_EXEC checks them.
                    // Scoped to this delegation: cleared in `finally`, so a later call needs its own approval.
                    // An APPROVED exec may fetch inline (ml.fetch) the URLs its code spells out: the person saw them. Only
                    // those, parsed here: the page shares the tab, and an open grant lent it every URL while any exec ran.
                    // The pointer reads an approved script names, resolved here and sent with it: the page answers only
                    // those, so it cannot read the rest of the run's store while the call is in flight (named-reads.ts).
                    const reads = name === "exec" && typeof (args as { js?: unknown }).js === "string" ? await preReadsFor(runId, (args as { js: string }).js, false, byWorker()) : undefined;
                    // A remote tool's args LEAVE THE MACHINE, so the grant is minted for the exact call the
                    // human saw — never for the tool in general. The identity comes from the tool's declared
                    // `remote` target rather than its name, which is what keeps the approval card and the
                    // grant reading the same thing: a friendly name cannot make the card say one callable
                    // while the grant authorises another.
                    const remote = p.tools.find(t => t.name === name)?.remote;
                    // A python_exec the WORKER runs gets its grants as the RUN's call grant (worker-tools.ts): on the tab
                    // they were a sheet read with the person's cookies, and outside-the-dialect Python, that any script on the
                    // page could use while the call ran. Every python_exec of a run the worker drives runs there (an image
                    // and a page table are asked of the page as data, worker-media.ts, worker-page-read.ts); only a
                    // page-built run's still runs on its page, an approved site's, and mints the tab's.
                    const pyInWorker = name === "python_exec" && byWorker() && runsInWorker(p, name);
                    // A fetch_url the worker runs is leased (sw-fetch-task.ts): its task and run-log records name this step.
                    const fetchInWorker = name === "fetch_url" && byWorker() && runsInWorker(p, name);
                    let outsideCode: string | null = null, bridges = false, bridgeMark: BridgeMark | undefined;
                    if (pyInWorker) {
                        await ensureLocalTools(runId, p, tabId, tabUrlNow, pyMedia).catch(() => { /* nothing granted: fails closed */ });
                        const pyCode = String((args as { code?: unknown }).code ?? "");
                        outsideCode = pythonCellInDialect(pyCode) ? null : pyCode;
                        // The JavaScript bridges only for a cell a PERSON approved with the card's line showing (bridge-names.ts).
                        bridges = outsideCode !== null && call?.person === true && namesJsBridge(outsideCode);
                        if (bridges && !turnStopped()) bridgeMark = await markPythonBridged(runId);
                    }
                    // What this call puts on the TAB for its own sub-ops (tabGrantsForCall, grant-extract.ts): an exec's literal
                    // fetch URLs, a server tool's exact call, and a page-built run's python_exec's outside-the-dialect code and sheets.
                    // Minted only when there is something to mint, so a call with none holds no entry.
                    const minted = tabGrantsForCall({ name, args: args as Record<string, unknown>, builtByWorker: byWorker(), pyInWorker, fetchJudgedAs,
                        ...(remote ? { remoteKey: serverToolKey(remote.toolId, remote.fn, args as Record<string, unknown>) } : {}) });
                    // Every wait is above. The stop is read once more here, and all the call's state is written in this same
                    // synchronous step: a call that was stopped writes nothing after its stop.
                    if (turnStopped()) { const notRun = { result: `Error: ${TURN_STOPPED}.` }; return bridgeMark ? bridgeMark.release().then(() => notRun) : notRun; }
                    undoYes = undefined;   // the call begins: what its yes granted stands
                    // Live output: register this call's stream sink under the runId so a PAGE_TOOL_STREAM chunk
                    // the page posts mid-run reaches the loop's throttled fan. Cleared in the finally below.
                    if (onStream) delegateStreams.set(runId, onStream);
                    if (reads) execReads.set(runId, reads);
                    // Not waited for: no wait comes between the stop's check and the send.
                    if (pageScript) void changeJsNames(runId, (r) => afterPageExec(r, pageScript));
                    if (fetchInWorker && call) noteRunFetchSeq(runId, seqBase + call.seq);
                    const pyGrant = pyInWorker ? grantRunPython(runId, { sheets: [...approvedSheets, ...externalSheetIds(args)], approveSheet: (id) => { if (!turnStopped()) approvedSheets.add(id); }, code: outsideCode, turn: abortCtl.signal, ...(call?.person || call?.external ? { approved: true } : {}), ...(call ? { step: { seq: seqBase + call.seq, local: { seq: call.seq, step: call.step } } } : {}), ...(bridges ? { bridges: true } : {}), ...(bridgeMark ? { mark: bridgeMark } : {}), ...pyViews(call?.seq) }) : undefined;
                    // The tab its grants are put on, kept for their drop: a live move changes the run's tab while the call runs.
                    const grantTab = tabId;
                    // What it was given ends with its turn: at the Stop, not once its own wait has ended.
                    const dropGiven = (): void => {
                        dropCallGrants(grantTab, callKey);
                        if (reads && execReads.get(runId) === reads) execReads.delete(runId);
                    };
                    abortCtl.signal.addEventListener("abort", dropGiven, { once: true });
                    if (minted.fetchUrls) grantsFor(grantTab, callKey).fetchUrls = new Set(minted.fetchUrls);
                    if (minted.serverTools.length || minted.sheets.length || minted.pyCode.length) {
                        const g = grantsFor(grantTab, callKey);
                        for (const k of minted.serverTools) g.serverTools.add(k);
                        for (const id of minted.sheets) g.sheets.add(id);
                        for (const code of minted.pyCode) g.pyCode.add(code);
                    }
                    try {
                        // A delegated call can race a NAVIGATION — the tool's own action submits a form / follows a
                        // link, or the page redirects mid-call (common after an approval gate holds the call: e.g.
                        // google.com settling while `type` waited to be approved). The content script's channel then
                        // closes and Chrome's raw "message channel closed…" error is useless to the model. RECOGNISE
                        // it as a navigation: wait for the new document to settle (re-adopt) and hand back the new
                        // page's context — actionable, and safe (no blind retry that could double-submit a form).
                        let env: Partial<import("../contract").PageToolEnvelope>;
                        let workerMade = false;   // the worker wrote this result itself (the page could not be reached, or navigated)
                        // The document this call goes to: if the call navigates, that document stays alive a moment and
                        // still knows the run id, and its re-adopt must not pass for the destination's. Unknown while a
                        // navigation is in flight (the call then goes to whichever document re-adopts); never a wait of
                        // its own, since the barrier's timeout releases a waiter without ending the navigation.
                        const sentTo = navBarrier.isNavigating(tabId) ? undefined : await documentOn(tabId);
                        if (name === "navigate") { const to = navDest(String((args as { url?: unknown }).url ?? "")); namedNav = to ? unfragmented(to.href) : undefined; }
                        /** The destination's pageInfo, unless it came from the document this call left. */
                        const takeInfo = async (): Promise<string | undefined> => {
                            if (turnStopped()) return undefined;   // left for the call it is for
                            const r = readoptPageInfo.get(tabId); readoptPageInfo.delete(tabId);
                            // The destination's own text, folded into this call's result: held as the call's answer is.
                            if (!r || (sentTo !== undefined && r.doc === sentTo)) return undefined;
                            const info = capPageContext(r.info, byWorker(), await cutSnapshot() ?? undefined);
                            if (info !== undefined && info !== r.info) recordRunLog(runId, { level: "warn", subsystem: "page", kind: "answer-capped", reason: "result",
                                detail: { tool: "pageInfo", slot: "envelope", field: "pageInfo", from: r.info.length, to: UI_OUT_CAP } });
                            return info;
                        };
                        try {
                            // A worker-built run's answer set is the worker's: the script is sent its shape, and what it changed
                            // comes back to be replayed (worker-answer.ts).
                            const answerShape = js !== undefined && workerAnswer() ? await answerShapeFor(runId) : undefined;
                            env = await sendTool({ runId, name, args: pageArgs as Record<string, unknown>, stream: !!onStream, ...(reads ? { reads } : {}), ...(answerShape ? { answerShape } : {}) }, onStream, execDoc, pageRouted) as Partial<import("../contract").PageToolEnvelope>;
                            // A reply asks for a debugger action only where the call takes one (reply-asks.ts). One that does not is not
                            // used at all, so this comes before anything of it is read.
                            if (misplacedAsk(name, args as Record<string, unknown>, env)) { env = { result: misplacedRefusal(name) }; workerMade = true; }
                            if (answerShape && env?.answerOps !== undefined && !turnStopped()) await replayOps(env.answerOps);
                        } catch (e) {
                            if (e instanceof HandedOverMidCall) throw e;
                            const emsg = turnStopped() ? TURN_STOPPED : (e as Error)?.message || String(e);
                            // Privacy mode (gate 1), decided at the send or on the answer: the fixed text ALONE. Wrapped as
                            // "could not reach the page" it would read as a passing fault and invite the retry it forbids.
                            // `delegateSend` already logged the refusal.
                            if (e instanceof PrivacyRefused) { env = { result: emsg }; workerMade = true; }
                            else if (emsg === TURN_STOPPED) { env = { result: `Error: ${TURN_STOPPED}.` }; workerMade = true; }
                            else if (!CHANNEL_GONE.test(emsg)) {
                                env = { result: `Error: could not reach the page to run "${name}" (${emsg}).` }; workerMade = true;
                            } else {
                                // The page navigated out from under the call. Its pageInfo may already be here (a fast
                                // re-adopt beat us); else engage the barrier and wait for it (bounded by the barrier's
                                // own timeout, then a generic "still loading" note).
                                let info = await takeInfo();
                                if (turnStopped()) return { result: `Error: ${TURN_STOPPED}.` };
                                if (!info) { navBarrier.noteNavigating(tabId, sentTo); await navBarrier.whenReady(tabId); info = await takeInfo(); }
                                const arrived = await passArrival(call ? seqBase + call.seq : undefined);
                                if (arrived) info = arrived.text;
                                hasNavigated = true;   // the run moved pages → the terminal result must fan to the new page
                                workerMade = true;
                                env = { result: `The page navigated while running "${name}" — the action triggered a navigation, or the page redirected mid-call.${info ? `\n\nYou are now on the new page:\n${info}` : " The new page is still loading — wait, then look."}\n\nNOTE: "${name}" may NOT have taken effect on the previous page. ${SURVEY_HINTS.afterNav(offered)} and re-run "${name}" here if the change didn't happen.` };
                            }
                        }
                        addSub(env?.subUsage);   // this tool's own delegated vision sub-call spend (look/locate)
                        const answered = (): ToolRunResult => ({ result: (typeof env?.result === "string" ? env.result || (execNote ? EMPTY_TEXT : "") : `Error: the page returned nothing for tool "${name}".`) + (execNote ? `\n\n${execNote}` : ""), renderIn: env?.renderIn, renderOut: env?.renderOut, feedback: env?.feedback, image: env?.image, imageLabel: env?.imageLabel, images: env?.images, remoteMs: env?.remoteMs, ...(env && workerEnvelopes.has(env) && typeof env.textValue === "string" ? { textValue: env.textValue, ...(typeof env.textChars === "number" ? { textChars: env.textChars } : {}), ...(env.textKind === "json" ? { textKind: "json" as const } : {}), ...(typeof env.viewCopy === "string" ? { viewCopy: env.viewCopy } : {}), ...(typeof env.viewCopyChars === "number" ? { viewCopyChars: env.viewCopyChars } : {}) } : {}), ...(env && workerEnvelopes.has(env) && env.redactions?.length ? { redactions: env.redactions } : {}), ...(env && workerEnvelopes.has(env) && env.scrubbed ? { scrubbed: env.scrubbed } : {}), ...(env && workerEnvelopes.has(env) && typeof env.cite === "string" && env.cite ? { cite: env.cite } : {}), ...(env && workerEnvelopes.has(env) && env.edits ? { edits: env.edits } : {}) });
                        // Past its spend, nothing below is done for a call stopped while it was out. One that answered in the same turn as
                        // the Stop did finish, and its answer is its step's (agent-loop.ts `orStopped`, which drops a later one); a reply
                        // that asks for a debugger action has not acted yet, and now does not.
                        if (turnStopped()) return REPLY_ASKS.some((field) => env?.[field] !== undefined) ? { result: `Error: ${TURN_STOPPED}.` } : answered();
                        // The document a verify of this call is pinned to: the one the call was sent to, else (a navigation was in
                        // flight) the tab's top document once the answer is in. A navigation the action itself caused lands the
                        // verify on a document it does not describe, which the vision host refuses (worker-verify.ts).
                        const actionDoc = async (): Promise<string | null> => sentTo ?? await topDocument(tabId);
                        /** A ring-back verify after an action the worker did through the debugger: taken here for a run whose
                         *  vision is the worker's, else the page takes it (`payload`). */
                        const ringVerify = async (req: WorkerVerify | null, verb: string, payload: Record<string, unknown>): Promise<{ vres: string; vimg?: string; vimgLabel?: string; vfeedback?: import("../contract").ToolFeedback }> => {
                            if (workerVision()) {
                                if (!req) return { vres: VERIFY_REFUSED };
                                const v = await verifyHere(await actionDoc(), req, verb);
                                addSub(v.subUsage);
                                return { vres: v.content, vimg: v.image, vimgLabel: v.imageLabel, vfeedback: v.feedback };
                            }
                            const venv = await fromPage(await delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload: { runId, ...payload } }, undefined, undefined, turnStopped).catch(() => null), name, args) as Partial<import("../contract").PageToolEnvelope> | null;
                            if (!venv) return { vres: "" };
                            addSub(venv.subUsage);
                            return { vres: venv.result || "", vimg: venv.image, vimgLabel: venv.imageLabel, vfeedback: venv.feedback };
                        };
                        if (env?.answerMedia?.length) runAnswerMedia.push(...env.answerMedia);   // answer's element visuals → HUD card
                        // Cross-page: the `navigate` tool DEFERS the real location change a tick, so its result
                        // returns before the document unloads. Engage the barrier NOW — not only via the async
                        // webNavigation.onCommitted, which can lose the race to the loop's next (fast, local)
                        // model call + tool delegation, letting the next tool fire into the dying document.
                        // The next delegateSend then waits for the new page to re-adopt. Skip an errored nav.
                        // From NO tab the worker opened the tab and waited for its load (no-tab-nav.ts): no tab of the run's navigates.
                        if (name === "navigate" && !isNoTab(tabId) && !String(env?.result || "").startsWith("Error")) {
                            navBarrier.noteNavigating(tabId, sentTo); hasNavigated = true;
                            // Orient-on-nav: WAIT for the new document to re-adopt, then fold its pageInfo into
                            // THIS tool's result — so the model's next turn already knows where it landed instead
                            // of spending a look()/pageInfo turn to find out. The barrier's own timeout is the
                            // fallback (a nav that never re-adopts → whenReady resolves, no pageInfo → plain result).
                            if (env) {
                                // A destination that has sent nothing in NAV_COMMIT_MS is said so, and the run stays where it is,
                                // instead of a 15 s wait that ends with the model reading the old page as the new one.
                                const stalled = await navStalled(tabId, sentTo);
                                if (stalled) {
                                    recordRunLog(runId, { level: "warn", subsystem: "page", kind: "no-commit", reason: "navigate", ms: NAV_COMMIT_MS, detail: { tab: tabId, tool: name } });
                                    env.result = `Error: the navigation to ${stalled.to} did not load: nothing arrived within ${Math.round(NAV_COMMIT_MS / 1000)}s, so this tab is still on ${stalled.from}. It may still load later; ${SURVEY_HINTS.where(offered)}.`;
                                }
                                // Where it landed may hold the run (nav-arrival.ts): the model reads the hold, or the person's answer.
                                const arrived = stalled ? undefined : await passArrival(call ? seqBase + call.seq : undefined);
                                const info = arrived || stalled ? undefined : await takeInfo();
                                if (arrived) env.result = `${env.result || ""}\n\n${arrived.text}`;
                                if (info) env.result = `${env.result || ""}\n\nYou are now on the new page:\n${info}`;
                                // verify → fold a view of the DESTINATION page into the result, captured on the NEW
                                // page after re-adopt (same await path as the click/type verify). "viewport" (or
                                // legacy true) = a SCREENSHOT (vision inline / a delegated description for a text
                                // driver); "text" / "text-all" = the page distilled to MARKDOWN (fetch_url's HTML→MD;
                                // cheaper, no vision — "text" strips nav/chrome, "text-all" keeps it). Best-effort.
                                const rawVerify = (args as { verify?: unknown })?.verify;
                                const verify = rawVerify === true ? "viewport" : typeof rawVerify === "string" ? rawVerify : null;
                                // `pipe` scans the text-verify Markdown (text/text-all only) — threaded to the page.
                                const navPipe = typeof (args as { pipe?: unknown })?.pipe === "string" ? (args as { pipe: string }).pipe : undefined;
                                if (verify && !stalled && !navBarrier.isNavigating(tabId)) {
                                    const text = verify === "text" || verify === "text-all";
                                    const payload = verify === "text" ? { runId, verifyText: "strip" as const, verifyPipe: navPipe }
                                        : verify === "text-all" ? { runId, verifyText: "all" as const, verifyPipe: navPipe }
                                        : { runId, verifyViewport: true };
                                    // A screenshot of the destination for a run whose vision is the worker's is taken here, pinned to
                                    // the document the tab holds now: the one the navigation landed on and that re-adopted the run.
                                    // The Markdown is still the page's, and is all a page answer may carry into this run.
                                    const v = !text && workerVision()
                                        ? await verifyHere(await topDocument(tabId), { kind: "viewport" }, "navigated").then((o) => ({ result: o.content, image: o.image, imageLabel: o.imageLabel, feedback: o.feedback, subUsage: o.subUsage }), () => null)
                                        : await delegateSend(tabId, { type: "RUN_TOOL_IN_PAGE", payload }, undefined, undefined, turnStopped).then((e) => fromPage(workerVision() ? withoutPageVision(e) : e, name, args), () => null) as Partial<import("../contract").PageToolEnvelope> | null;
                                    if (v && (v.image || v.feedback || v.result)) {
                                        if (v.result) env.result = `${env.result || ""}\n\n${v.result}`;
                                        env.image = v.image; env.imageLabel = v.imageLabel; env.feedback = v.feedback;
                                        addSub(v.subUsage);
                                    }
                                }
                                // `pipe` only filters the TEXT verify — if it was passed WITHOUT verify:"text"/"text-all"
                                // (a "viewport" screenshot, or no verify at all), say so instead of silently dropping it.
                                if (navPipe && verify !== "text" && verify !== "text-all" && env)
                                    env.result = `${env.result || ""}\n\n(Note: your \`pipe\` was NOT applied — it filters only the verify:"text"/"text-all" Markdown. ${verify === "viewport" ? "You requested a \"viewport\" screenshot, which can't be piped." : "You didn't request a text verify."} Re-navigate with verify:"text" to use it.)`;
                            }
                        }
                        // RESERVED-surface click: the page couldn't synth-click a cross-origin iframe / sealed
                        // shadow target and handed back a CDP-click coordinate. The click was ALREADY approved
                        // above, and the trusted background performs the CDP click (the page can't). Gated on
                        // the `cdp` flag (on by default; cdpClick() itself checks the debugger permission).
                        // describeElement into a SEALED shadow root, for a run the worker drives: the worker resolves the MODEL's
                        // selector through the debugger and writes the result (tools.ts `sealedDescribe`). A run a
                        // page built resolves nothing in a sealed root, for any of the three tools: see `sealedAsk` below.
                        const sealedAsk = SEALED_ASKS.some((field) => asksSealed(env, field));
                        // What is resolved in a sealed root is the MODEL's selector and index, the call that was judged: the page's
                        // reply says only that the first hop is sealed. A call with no `>>>` path is never answered with one (reply-asks.ts).
                        const own = args as { selector?: unknown; index?: unknown };
                        const ownPath = typeof own.selector === "string" && own.selector.split(">>>").filter((h) => h.trim()).length >= 2 ? own.selector : "";
                        const ownIndex = Number(own.index ?? 0);
                        const offersLocate = p.tools.some((t) => t.name === "locate");
                        const ownSelector = typeof own.selector === "string" ? own.selector.trim() : "";
                        if (sealedAsk && !byWorker()) {
                            const sel = typeof (args as { selector?: unknown }).selector === "string" ? (args as { selector: string }).selector : "";
                            return { result: sealedRefused(sel), renderIn: env!.renderIn, renderOut: env!.renderOut };
                        }
                        if (asksSealed(env, "cdpShadowResolve")) {
                            // A `>>>` path is all the worker can check: whether its first hop is sealed is the page's DOM's to say.
                            const r = (await getConfig()).cdp ? await cdpShadowResolve(tabId, ownPath, turnStopped) : null;
                            env = { ...env, result: sealedDescribe(ownPath, r && "matches" in r ? r.matches : null) };
                            delete env.cdpShadowResolve;
                        }
                        if (env?.cdpClick) {
                            const cfg = await getConfig();
                            if (!cfg.cdp) return { result: `${env.result || ""}\n\nThis needs a debugger (CDP) click, which is OFF — enable "Debugger-based actions (CDP)" in window.ml Settings → Advanced (cross-origin iframes / sealed shadow roots).`, renderIn: env.renderIn, renderOut: env.renderOut };
                            // Where it lands is the worker's to say: the reply's own point is never read (trusted-click.ts).
                            const release = await holdCardFocus(tabId);
                            const r = await clickOwnTarget({ runId, tabId, selector: ownSelector, index: ownIndex, byWorker: byWorker(), locate: offersLocate }, turnStopped).finally(release);
                            if ("error" in r) return { result: r.error, renderIn: env.renderIn, renderOut: env.renderOut };
                            // The click succeeded. If `verify` was asked, ring the PAGE back to capture the area at
                            // the click point NOW (it couldn't run inline — the click was deferred to us). Merge its
                            // image/description/feedback so the model gets the result in THIS step, not a stray look().
                            // Whether to verify is the MODEL's word for a run whose vision is the worker's, never the page's flag.
                            const wantVerify = workerVision() ? verifyAsked(name, args as Record<string, unknown>) : !!env.cdpClick.verify;
                            const { vres = "", vimg, vimgLabel, vfeedback } = wantVerify
                                ? await ringVerify({ kind: "area", center: { x: r.x, y: r.y } }, "clicked", { verifyAt: { x: r.x, y: r.y } })
                                : { vres: "" };
                            // Append the page-side stuck-loop re-snap nudge (a repeat @pt click) to the SUCCESS result.
                            const tail = wantVerify ? "" : " Re-run look to see the result.";
                            return { result: `Clicked the reserved target at (${r.x}, ${r.y}) via the debugger.${r.note}${tail}${env.cdpClick.hint || ""}${vres}`, image: vimg, imageLabel: vimgLabel, feedback: vfeedback, renderIn: env.renderIn, renderOut: env.renderOut };
                        }
                        // SEALED-SHADOW click: a `>>>` selector targeted content inside a closed/declarative shadow
                        // root the page couldn't enter. The click was ALREADY approved above; the trusted background
                        // RESOLVES the selector via CDP (which pierces closed roots) to a viewport coordinate, then
                        // CDP-clicks it — so a sealed root never dead-ends at locate/@pt. Same `cdp`-flag gate + verify
                        // ring-back as the reserved cdpClick path above.
                        if (asksSealed(env, "cdpShadowClick")) {
                            const cfg = await getConfig();
                            if (!cfg.cdp) return { result: `${env.result || ""}\n\nReaching a sealed shadow root needs a debugger (CDP) click, which is OFF — enable "Debugger-based actions (CDP)" in window.ml Settings → Advanced.`, renderIn: env.renderIn, renderOut: env.renderOut };
                            const resolved = await cdpShadowResolve(tabId, ownPath, turnStopped);
                            if ("error" in resolved) return { result: `${env.result || ""}\n\n${resolved.error}`, renderIn: env.renderIn, renderOut: env.renderOut };
                            const m = resolved.matches[ownIndex];
                            if (!m) return { result: `${env.result || ""}\n\nThe debugger couldn't reach "${ownPath}" inside the sealed shadow root (no match). Check the selector, or fall back to locate/@pt.`, renderIn: env.renderIn, renderOut: env.renderOut };
                            const release = await holdCardFocus(tabId);
                            const r = await cdpClick(tabId, m.cx, m.cy, turnStopped).finally(release);
                            if (!("ok" in r)) return { result: (r as { error: string }).error, renderIn: env.renderIn, renderOut: env.renderOut };
                            const wantVerify = workerVision() ? verifyAsked(name, args as Record<string, unknown>) : !!env.cdpShadowClick.verify;
                            const { vres = "", vimg, vimgLabel, vfeedback } = wantVerify
                                ? await ringVerify({ kind: "area", center: { x: m.cx, y: m.cy } }, "clicked", { verifyAt: { x: m.cx, y: m.cy } })
                                : { vres: "" };
                            const tail = wantVerify ? "" : " Re-run look to see the result.";
                            return { result: `Clicked ${m.line} inside a sealed shadow root via the debugger (at ${m.cx}, ${m.cy}).${tail}${vres}`, image: vimg, imageLabel: vimgLabel, feedback: vfeedback, renderIn: env.renderIn, renderOut: env.renderOut };
                        }
                        // TRUSTED KEYBOARD: type into a canvas / WebGL / remote-desktop surface or a sealed field
                        // via CDP (real, isTrusted key events synthetic KeyboardEvents can't produce). Focus modes:
                        // a sealed `>>>` selector (CDP-resolve → click to focus) · an `@pt` (CDP-click to focus) ·
                        // or NEITHER (the page's current focus). Same `cdp`-flag gate + verify ring-back as cdpClick.
                        if (env?.cdpType) {
                            const cfg = await getConfig();
                            if (!cfg.cdp) return { result: `${env.result || ""}\n\nTrusted keyboard input (for a canvas / WebGL / remote-desktop / sealed target) needs a debugger (CDP), which is OFF — enable "Debugger-based actions (CDP)" in window.ml Settings → Advanced.`, renderIn: env.renderIn, renderOut: env.renderOut };
                            const t = env.cdpType;
                            // WHAT is typed is the MODEL's: `args.text` and `args.submit`, the call the human approved. The
                            // page's reply only says WHERE (focus / a point / a sealed selector); its `text`/`submit` are an
                            // echo the page could change, so they are never read. The page's type tool hands `text` over
                            // verbatim, so an honest page types exactly the same keys.
                            const typing = args as { text: string; submit?: unknown };   // a string: reply-asks.ts lets no other call type
                            const text = typing.text, submit = typing.submit === true;
                            let fx: number | undefined, fy: number | undefined, where = "the page's current focus", note = "";
                            // The frame of another origin the call's own click went into, and whether the run may be sent to an @pt.
                            const into = { frame: null as number | null, points: byWorker() && offersLocate };
                            const release = await holdCardFocus(tabId);   // one hold: the click that gives the focus, and the keys
                            try {
                                if (asksSealed(env, "cdpType")) {
                                    const resolved = await cdpShadowResolve(tabId, ownPath, turnStopped);
                                    if ("error" in resolved) return { result: `${env.result || ""}\n\n${resolved.error}`, renderIn: env.renderIn, renderOut: env.renderOut };
                                    const m = resolved.matches[ownIndex];
                                    if (!m) return { result: `${env.result || ""}\n\nThe debugger couldn't reach "${ownPath}" inside the sealed shadow root (no match).`, renderIn: env.renderIn, renderOut: env.renderOut };
                                    fx = m.cx; fy = m.cy; where = `${m.line} (sealed shadow root)`;
                                    const c = await cdpClick(tabId, fx, fy, turnStopped);   // a TRUSTED click establishes the focus
                                    if ("error" in c) return { result: c.error, renderIn: env.renderIn, renderOut: env.renderOut };
                                } else if (ownSelector !== "" && ownSelector !== "@focus") {
                                    // An @pt or a canvas: found and clicked by the worker, as the click tool's is.
                                    const c = await clickOwnTarget({ runId, tabId, selector: ownSelector, index: ownIndex, byWorker: byWorker(), locate: offersLocate }, turnStopped);
                                    if ("error" in c) return { result: c.error, renderIn: env.renderIn, renderOut: env.renderOut };
                                    fx = c.x; fy = c.y; into.frame = c.frame; note = c.note; where = `the target at (${fx}, ${fy})`;
                                }
                                const typed = await cdpKeyType(tabId, text, submit, into, turnStopped);
                                if (!("ok" in typed)) return { result: (typed as { error: string }).error, renderIn: env.renderIn, renderOut: env.renderOut };
                            } finally { release(); }
                            const wantVerify = workerVision() ? verifyAsked(name, args as Record<string, unknown>) : !!t.verify;
                            let verified: { vres: string; vimg?: string; vimgLabel?: string; vfeedback?: import("../contract").ToolFeedback } = { vres: "" };
                            if (wantVerify) {
                                // The verify PICTURE: the whole element (selector/canvas → verifyElement), the focused
                                // element (@focus → verifyFocus), else the point crop (an @pt / sealed field, by coords).
                                const payload = t.verifyElement ? { verifyElement: t.verifyElement }
                                    : t.verifyFocus ? { verifyFocus: true }
                                    : typeof fx === "number" && typeof fy === "number" ? { verifyAt: { x: fx, y: fy } }
                                    : { verifyViewport: true };
                                // In the worker the target is the call's own: `@focus` is the focused element, a page-named element
                                // must be the call's selector and index (checkVerifyRequest), a point is where the worker typed.
                                const sel = String((args as { selector?: unknown }).selector ?? "").trim();
                                const req: WorkerVerify | null = sel === "@focus" || sel === "" ? { kind: "focus" }
                                    : t.verifyElement !== undefined ? checkVerifyRequest({ kind: "element", selector: t.verifyElement, index: (args as { index?: unknown }).index ?? 0 }, { name, args: args as Record<string, unknown> })
                                    : typeof fx === "number" && typeof fy === "number" ? checkVerifyRequest({ kind: "area", center: { x: fx, y: fy } }, { name, args: args as Record<string, unknown> })
                                    : { kind: "viewport" };
                                // A point keeps the page ring-back's verb ("clicked"): the model is shown what it was shown before.
                                verified = await ringVerify(req, req?.kind === "area" ? "clicked" : "typed", payload);
                            }
                            const { vres, vimg, vimgLabel, vfeedback } = verified;
                            const shown = text.length > 60 ? text.slice(0, 60) + "…" : text;
                            const tail = wantVerify ? "" : " Re-run look to see the result.";
                            return { result: `Typed "${shown}" into ${where} via the debugger (trusted keyboard, additive).${submit ? " Submitted (Enter)." : ""}${note}${tail}${vres}`, image: vimg, imageLabel: vimgLabel, feedback: vfeedback, renderIn: env.renderIn, renderOut: env.renderOut };
                        }
                        // STRICT-PAGE exec: main-world eval was CSP/TT-blocked and the page handed back a cdpExec
                        // signal. UNFORGEABLE: we re-run the exact source the human APPROVED — `args.js`, from the
                        // gate above — NEVER the page-echoed `env.cdpExec.source`, so this can only ever execute
                        // the approved code; and there is no page-reachable CDP-exec message, so the ONLY path is
                        // here, after the approval. No approved `js` → refuse (never CDP-eval a page value).
                        if (env?.cdpExec) {
                            const approvedSource = typeof (args as { js?: unknown })?.js === "string" ? (args as { js: string }).js : null;
                            if (!approvedSource) return { result: env.result || "", renderIn: env.renderIn, renderOut: env.renderOut };
                            const cfg = await getConfig();
                            if (!cfg.cdp) return { result: `${env.result || ""}\n\nRunning it needs Debugger-based actions (CDP), which are OFF — enable them in window.ml Settings → Advanced (the debugger clears the page's CSP/Trusted-Types), or fall back to a read-only survey / ml.fetch.`, renderIn: env.renderIn, renderOut: env.renderOut };
                            // Pinned to the document the exec was routed to (or sent to): the page can force this path and then
                            // navigate, and the approved code must not run, with a user gesture, on whatever document is next.
                            const cdpDoc = execDoc ?? sentTo;
                            if (!cdpDoc) return { result: `${env.result || ""}\n\nThe exec was not run through the debugger: could not tell which page the tab holds now. Run it again.`, renderIn: env.renderIn, renderOut: env.renderOut };
                            const r = await cdpEval(tabId, cdpDoc, approvedSource, onStream, (args as { maxChars?: unknown }).maxChars, turnStopped);
                            if ("ok" in r) {
                                // Rebuild the Out cell from the CDP run's own console/value. `env.renderOut` is
                                // the page's CSP-BLOCKED render (an exec-out carrying that error), so forwarding
                                // it would show a red "this page blocks eval" next to a successful result — and
                                // would wipe the output the user just watched stream in.
                                const kept = r.logs.join("\n");
                                const stdout = r.dropped ? `${kept}\n${ceilingNote(r.dropped)}` : kept;   // past the ceiling, its last line says so
                                // The panel's clips cut where they split no secret, as the console's clip in `cdpEval` did.
                                const cut = (await cutSnapshot()) ?? undefined;
                                // The cap `cdpEval` cut the model's copy at, so the panel marks where that copy ended.
                                const { cap } = resolveOutputCap("exec", (args as { maxChars?: unknown }).maxChars);
                                const seen = kept.length > cap && cut ? cut(kept, cap, "head") : Math.min(kept.length, cap);
                                const v = clipValue(r.value, cap, UI_OUT_CAP, cut);
                                // The main-world fallback never detaches either: an estimate it was given is said to be ignored.
                                const ignored = byWorker() && execExpectMs((args as { expect_ms?: unknown }).expect_ms) !== null ? `\n\n${EXEC_EXPECT_IGNORED_NOTE}` : "";
                                return { result: r.text + ignored, renderIn: env.renderIn, ...(r.redactions ? { redactions: r.redactions } : {}), ...(r.scrubbed ? { scrubbed: r.scrubbed } : {}),
                                    // No console, no `stdout`: an empty one would stand before `value` as the copy the pointer keeps (`fullerOutCopy`).
                                    renderOut: { type: "exec-out", ...(stdout ? { stdout: clipHeadTail(stdout, UI_OUT_CAP, panelHead(cap), cut), seen } : {}), ...(stdout.length > UI_OUT_CAP ? { capture: clipOut(stdout, UI_OUT_CAP, cut) } : {}), value: v.ui, ...(v.seen != null ? { valueSeen: v.seen } : {}) } };
                            }
                            // An error the page's world shaped (the script threw in it) carries the page-world heading like a result does.
                            const failure = `${env.result || ""}\n\n${r.error}${fetchFieldHint(r.error, approvedSource)}`;
                            return { result: "pageShaped" in r && r.pageShaped ? pageWorldResult(failure) : failure, renderIn: env.renderIn, renderOut: env.renderOut };
                        }
                        // The verify of a click/type/wait in a run whose vision is the worker's: the page asked for it as data, and
                        // the worker takes it, pinned to the document the action ran in. A request the model did not ask for is
                        // dropped; a malformed one skips the verify with a fixed note.
                        // A page that sends no request for a verify the model asked for gets the fixed note, never silence.
                        if (env && !workerMade && workerVision() && verifyAsked(name, args as Record<string, unknown>)) {
                            if (env.verifyRequest !== undefined) {
                                const req = checkVerifyRequest(env.verifyRequest, { name, args: args as Record<string, unknown> });
                                const v = req ? await verifyHere(await actionDoc(), req, verifyVerb(name)) : { content: VERIFY_REFUSED } as VerifyOutcome;
                                addSub(v.subUsage);
                                env = { ...env, result: (env.result || "") + v.content, image: v.image, imageLabel: v.imageLabel, feedback: v.feedback };
                            } else env = { ...env, result: (env.result || "") + VERIFY_WITHHELD };
                        }
                        const made = pyCellViews(pyGrant);
                        // The page already computed the rendered In/Out slots (descriptorFor) — forward them so
                        // the sidebar shows the rich view. `image` rides along for INLINE VISION (native look):
                        // the loop injects it into the model's next turn (pushToolImages).
                        const nameHint = pageNamed && typeof env?.result === "string" ? pageNameHint(env.result, pageNamed) : "";
                        if (nameHint) execNote = execNote ? `${execNote}\n${nameHint}` : nameHint;
                        const stayed = pageNamed ? pageUnchangedLine(pageNamed, pageScript) : "";
                        if (stayed) execNote = execNote ? `${execNote}\n${stayed}` : stayed;
                        return made.length ? { ...answered(), views: made } : answered();
                    } finally {
                        abortCtl.signal.removeEventListener("abort", dropGiven);
                        dropGiven();   // grants were for THIS approved call's sub-ops only; another run's call on the tab keeps its own
                        // Each is cleared only while it is still THIS call's: after a Stop the loop does not wait for the call
                        // (agent-loop.ts `orStopped`), so this can run once the next turn's call has set its own.
                        if (pyInWorker) noteCell(call?.seq, pyNote(takePyFacts(pyGrant)));
                        if (pyGrantHeld(runId, pyGrant)) grantRunPython(runId, null);
                        if (fetchInWorker && call) noteRunFetchSeq(runId, undefined, seqBase + call.seq);
                        if (onStream && delegateStreams.get(runId) === onStream) delegateStreams.delete(runId);   // the call is done — stop routing live chunks to it
                        await bridgeMark?.release();   // its cell was never sent: the mark it set goes
                    }
                }))),
                // Pre-run In render for a PENDING step (streaming runs): ask the page to compute the tool's
                // In descriptor without running it, so a step you watch stream shows exec's beautified JS /
                // python's code cell from the start instead of raw JSON args. Best-effort — raw args on failure.
                renderFor: async (name, args) => {
                    // exec's In is pure (the page draws it with the same function), so the worker draws it: the script is
                    // the model's text and may carry what it read elsewhere, which a step that never runs there should not
                    // lend the page (docs/spec/SITE_ACCESS.md slice 2).
                    if (name === "exec") return typeof args.js === "string" ? execIn(args.js, byWorker()) : undefined;
                    // A call that can wait for the person states its own arguments (call-card.ts), before its card as on it.
                    if (!drawnHere(name) && p.tools.some((t) => t.name === name && t.requiresApproval)) return cardOf(name, args);
                    const env = await sendTool({ runId, name, args, renderOnly: true })
                        .catch(() => null) as { renderIn?: import("../contract").RenderDescriptor } | null;
                    return env?.renderIn;
                },
                // Read-only try (exec only, and only when the user enabled autoApproveReadonly): ask the
                // page to run the call through the mediated interpreter — side-effect-free, so if it's
                // in-dialect it BOTH auto-approves AND returns the result, and the human gate is skipped.
                // Keep this run's pointer resolver: a survey reads it here (worker-readonly-ml.ts), and an approved exec
                // gets the reads its script names resolved by it (preReadsFor). Dropped in the run's finally.
                tokenSink: (fn) => { derefByRun.set(runId, fn); },
                // The live context, for `ml.current` and the state inspector (contextByRun). Per turn, like the resolver.
                contextSink: (fn) => { contextByRun.set(runId, (extra) => { const s = fn(extra); return { ...s, messages: forCurrent(s.messages) }; }); },
                // A pointer to a stored table: this session holds it until the session is released. The key is read off the
                // step's render, which a page's answer writes, so only a value this run may hold is claimed (runMayClaim).
                claimValue: (key) => claimValue(key, runId, runMayClaim(byWorker() ? null : pageValueSession(tabId))),
                // The whole of a stored text the run's pointer names, for the dereference tool. Only a value this run holds.
                readText: (key) => readStoredText(key, runId),
                // A dereference pipe reads the masked source, as fetch_url's does (`ToolContext.mask`, sw-local-tools.ts).
                pipeMask: maskSource,
                // Pages of an attached PDF this run holds, drawn for `look` at a document. Only a value this run holds.
                renderPages: async (key, pages) => drawStoredPages(await readStoredBytes(key, runId), pages),
                tryReadonly: p.autoApproveReadonly || p.autoApprovePython ? noTabExecOnly(readonlyTry) : undefined,
                // A tool call that threw (a page's malformed answer, odd arguments) became an error result in the loop; the
                // execution log is where the person sees what threw. The message is free text, so it goes in `key`, which the
                // model's view of the log never carries.
                // A page call of this turn met a crashed renderer: the loop ends the turn after the step, with the crash's own sentence.
                pageCrashed: () => (crashedThisTurn(runId) !== undefined ? reachabilityNote("crashed", 0) : null),
                toolThrew: (name, phase, e) => recordRunLog(runId, { level: "error", subsystem: "tool", kind: "threw", reason: phase,
                    key: thrownKey(e), detail: { tool: name } }),
                // A cell's recorded facts (docs/spec/CELL_FACTS.md): composed from the step's approval and what this worker
                // noted, crossed through the stored-text scrub, checked by enumeration, and kept once in the execution log.
                cellFacts: async (name, seq, approval) => {
                    const note = cellNotes.get(seq);
                    cellNotes.delete(seq);
                    const cell = sanitizeCellFacts(await forStored(composeCellFacts(name === "exec" ? "js" : "python", approval, note)));
                    if (cell) recordRunLog(runId, { subsystem: "cell", kind: "facts", detail: { seq: seqBase + seq, cell } });
                    return cell ?? undefined;
                },
                // Which names a python_exec cell set (CELL_FACTS.md, "The names a cell set"), checked against the source its
                // step stores: a name the scrub masked there is not in it, and the record is dropped whole. Asked before
                // `cellFacts`, which takes the note. A stopped turn's cell has none.
                cellNames: async (seq, args) => {
                    const raw = cellNotes.get(seq)?.names;
                    if (raw === undefined || abortCtl.signal.aborted) return undefined;
                    const names = checkedStepNames(raw, await forStored(args.code));
                    return abortCtl.signal.aborted ? undefined : names;
                },
                // Doomed-action precheck (click/type): ask the page to resolve the target side-effect-free.
                // A non-null error → the gate is SKIPPED and the error returned. Only delegated for tools
                // that HAVE a precheck (avoids a useless round-trip on every gated call).
                precheck: async (name, args) => {
                    await arrivalSettled(tabId);
                    if (arrivalHold(runId)) return null;   // nothing is asked of a page the run is held on
                    // A proposal is checked in the worker: one that does not run, or a run that does not offer the tool, is
                    // told to the model and never shown to the person as a card.
                    if (name === "propose_policy") {
                        if (!offersProposals()) return `Error: propose_policy is not offered in this run.`;
                        // "sh" only in a run the worker started with the shell (`shell` is stripped from a page's payload).
                        // One reading of the clock for the whole check, so no two of its measures see two times.
                        const now = policyNow();
                        const c = checkProposals(args, { shell: p.shell === true, now });
                        if ("error" in c) {
                            // Only the cause and the atom count: never a token of the rule (sh-proposal.ts).
                            if (c.log) recordRunLog(runId, { level: "warn", subsystem: "policy", kind: c.log.kind, reason: c.log.kind, detail: c.log.detail });
                            return c.error;
                        }
                        // An sh rule's derivation is tested on the calls this run made too, before its card counts them.
                        for (const q of c.proposals) {
                            const d = q.sh && probeRecordedCalls(q.sh, shCallsOf(runId).calls, now);
                            if (d) { recordRunLog(runId, { level: "warn", subsystem: "policy", kind: d.log.kind, reason: d.log.kind, detail: d.log.detail }); return d.error; }
                        }
                        // A `setting` row is measured here, once: an allow that frees nothing, or a rule too costly to measure,
                        // is refused before any card, and the measure that passed is the one the card shows (`settingMeasures`).
                        if (c.proposals.some((q) => q.consumer === "setting")) {
                            const m = measureSettingRows(c.proposals, await settingMeasureDeps(), recordedSettingKeys(runMessages()), undefined, now);
                            if ("error" in m) return m.error;
                            settingMeasures.set(args, m.measures);
                        }
                        return null;
                    }
                    // A manifest draft is resolved through the host and checked as the store would; nothing runs.
                    if (name === "propose_manifest") {
                        if (!offersManifests()) return `Error: propose_manifest is not offered in this run.`;
                        // A library's file is resolved, never read, before the card: the read is the card's own step's call.
                        if (isLibraryDraft(args)) return precheckLibrary({ runId, seq: seqBase }, args);
                        const c = await checkManifestProposal({ runId, seq: seqBase }, args);
                        return "error" in c ? c.error : null;
                    }
                    // A files rule is checked as the worker would add it: what it would not add is told to the model with no card.
                    if (name === "propose_files_rule") {
                        if (!offersFilesRules()) return `Error: propose_files_rule is not offered in this run.`;
                        const c = await checkFilesRuleProposal(runId, args);
                        return "error" in c ? c.error : null;
                    }
                    // A package request is checked in the worker; a refusal is still a card (it says why), so only bad
                    // arguments and a run that does not offer the tool are told to the model without one.
                    if (name === "python_install") {
                        if (!offersInstall()) return `Error: python_install is not offered in this run.`;
                        const r = installRequest(args);
                        return typeof r === "string" ? r : null;
                    }
                    if (name === "exec") { const refused = noCurrentRefusal(args.js); if (refused) return refused; }
                    // A worker-built run's exec is checked here, never on the page: its checks need nothing of the page's, and
                    // the page is not shown a call that may run in another world. A `world` it cannot have is refused before
                    // the person is asked to approve it (a call without one is routed after approval, as before).
                    if (name === "exec" && byWorker()) {
                        // Not routed, so not run: a call whose source is no string would otherwise go to the page as it came.
                        if (typeof args.js !== "string") return `Error: invalid arguments for "exec": "js" must be a string.`;
                        const n = await namesFor(args.js), namesNo = namesRefusal(n.script, n.record);
                        if (namesNo) return namesNo;
                        // With `autoApproveReadonly` off nothing was surveyed yet: the approved script may still be read-only.
                        if (isNoTab(tabId) && p.autoApproveReadonly) { const no = noTabNamesRefusal(n.keptName); if (no) return no; }
                        if (args.world != null || (n.keptName !== undefined && !isNoTab(tabId))) { const r = await execRoute(args.js, args.world); if (r.where === "refused") return r.result; }
                        return outputCapPrecheck("exec", args);
                    }
                    if (name === "exec") { const refused = pageWorldRefusal(args.world); if (refused) return refused; }
                    if (name === "fetch_url" && byWorker() && runsInWorker(p, "fetch_url")) { const no = credentialsRefusal(args.credentials); return no && `Error: ${no}`; }
                    if (!p.tools.some((t) => t.name === name && t.precheck)) return null;
                    // A click or a type was just prechecked by `actPolicy` (the loop asks it first): that answer is used once.
                    const key = actKey(name, args);
                    const env = precheckOnce.has(key) ? precheckOnce.get(key) ?? null
                        : await sendTool({ runId, name, args, precheck: true }).catch(() => null) as Partial<import("../contract").PageToolEnvelope> | null;
                    precheckOnce.delete(key);
                    if (env && env.precheckFailed) return env.result || "";
                    // A click on a link a policy denies is refused before the click: the describe layer of the arrival rule.
                    return name === "click" ? clickLinkRefusal(env?.href) ?? null : null;
                },
                // A page tool of a run with no tab: answered before the gate, which would ask on a card no tab shows.
                unrunnable: (name, args) => (!isNoTab(tabId) ? null
                    // `exec` with no tab goes on to the gate (JS_SANDBOX.md): approved, it is the survey's or the JS sandbox's
                    // (`noTabExec` in delegateTool). `needsPage` keeps it a page tool for every other check.
                    : name === "exec" && !p.tools.some((t) => t.name === name && !!t.remote) ? null
                    : needsPage(name, args, p.tools.some((t) => t.name === name && !!t.remote)) ? noPageText(name, p.tools.some((t) => t.name === "navigate"))
                    // A navigate from no tab to a URL it cannot go to (a relative one) is refused before any card (no-tab-nav.ts).
                    : name === "navigate" && !noTabNavTarget(String(args.url ?? "")) ? NO_TAB_RELATIVE : null),
                approve: async ({ tool, arguments: args, seq, step, askWhy: gateWhy }) => {
                    // A call that was stopped puts up no approval card.
                    const cancelledCard = (held?: SettingChange): ApprovalDecision => {
                        if (held) releaseSettingChange(runId, held.key);
                        return { approved: false, cancelled: true };
                    };
                    // A page the run is held on is answered first (nav-arrival.ts): this call's card follows only if the
                    // person lets the run act there.
                    const arrived = await passArrival(seq != null ? seqBase + seq : undefined);
                    if (arrived && !arrived.allowed) return { approved: false, feedback: arrived.text };
                    // Ask the page to compute the In render for THIS call (without running the tool) so the
                    // blocking approval shows a pretty In — exec's beautified JS, python's code cell — not
                    // raw args. Best-effort: raw args on any failure. (Out has nothing to render pre-run.)
                    let renderIn: unknown = tool === "exec" && typeof args.js === "string" ? execIn(args.js, byWorker()) : undefined;
                    // propose_policy's card is the worker's alone: the code as sent, led by its breadth, measured here over
                    // the run's own fetch_url calls and a probe of unrelated sites, never anything the model said of it. What
                    // the person approves is `proposal`, and only that is added (the resolve below).
                    let proposal: PolicyProposal[] | undefined;
                    if (tool === "propose_policy") {
                        const now = policyNow();   // the card's time, for every line of it
                        const c = offersProposals() ? checkProposals(args, { shell: p.shell === true, now }) : undefined;
                        if (c && "proposals" in c) {
                            proposal = c.proposals;
                            const messages = runMessages();
                            const calls = recordedFetches(messages);
                            // The precheck's measure of this very call; measured here only if no precheck ran. A setting changed
                            // since does not change what the card says: the judge decides at the call.
                            const measured = settingMeasures.get(args);
                            settingMeasures.delete(args);
                            const settings = !measured && proposal.some((q) => q.consumer === "setting") ? await settingMeasureDeps() : undefined;
                            const shCalls = shCallsOf(runId);
                            // One card, each rule its own section with its own measured note; one answer adds them all.
                            // A repeat inside the call is drawn once, and a rule the session holds says that nothing is added for it.
                            const drawn = newToRun(runId, proposal), at = drawn.map((d) => proposal!.indexOf(d.rule));
                            renderIn = proposalRender(drawn.map((d) => d.rule), (q, i) => q.consumer === "act" ? actBreadthNote(q, measureActBreadth(q, actsOf(runId), undefined, now))
                                : q.consumer === "setting" ? settingBreadthNote(q, measured?.[at[i]] ?? measureSettingBreadth(q, settings!, recordedSettingKeys(messages), undefined, now))
                                : q.consumer === "sh" ? shCardNote(q, shCalls, now)
                                : breadthNote(q, measureBreadth(q, calls, undefined, now)), (q) => q.consumer === "sh" ? shRuleCard(q, shCalls, now) : undefined, drawn.map((d) => d.held));
                        } else renderIn = { type: "code", text: "", lang: "javascript", note: "This proposal cannot be added: the run does not offer propose_policy, or it does not run." };
                    }
                    // propose_manifest's card is the worker's too: the draft pinned to what the host resolved, led by how it
                    // reads this run's own calls of the program (DERIVED: the host resolved them, nothing ran). What the
                    // person approves is `manifest`, and only that is stored (the resolve below).
                    let manifest: CheckedManifest | undefined;
                    // A library's card: its source as read by this step's recorded cat, under the shape rule's derived note.
                    let library: CheckedLibrary | undefined;
                    if (tool === "propose_manifest" && isLibraryDraft(args)) {
                        const local = { step: step ?? 0, seq: seq ?? 0 };
                        const c = offersManifests() ? await checkLibraryProposal({ runId, seq: seq != null ? seqBase + seq : seqBase, local, signal: abortCtl.signal, tokens: sessionTokens(runId) }, args) : undefined;
                        if (c && "request" in c) { library = c; renderIn = { type: "code", text: c.request.source, lang: "python", note: c.note }; }
                        else renderIn = { type: "code", text: "", lang: "python", note: c ? `This library cannot be stored: ${c.error.replace(/^Error: /, "")}` : "This library cannot be stored: the run does not offer propose_manifest, or ml.sh is not set up." };
                    } else if (tool === "propose_manifest") {
                        const owner = { runId, seq: seq != null ? seqBase + seq : seqBase };
                        const c = offersManifests() ? await checkManifestProposal(owner, args) : undefined;
                        if (c && "request" in c) {
                            manifest = c;
                            renderIn = { type: "code", text: JSON.stringify(c.request.manifest, null, 2), lang: "json", note: await draftCardNote(owner, c) };
                        } else renderIn = { type: "code", text: "", lang: "json", note: c ? `This manifest cannot be stored: ${c.error.replace(/^Error: /, "")}` : "This manifest cannot be stored: the run does not offer propose_manifest, or ml.sh is not set up." };
                    }
                    // propose_files_rule's card: checked again against the store as it is now, then frozen; what the person
                    // approves is `filesRule`, and only that is stored, at the scope they picked (the resolve below).
                    let filesRule: { p: FilesProposal; card: import("../contract").FilesRuleCard } | undefined;
                    if (tool === "propose_files_rule" && offersFilesRules()) {
                        const c = await checkFilesRuleProposal(runId, args);
                        if (!("error" in c)) { filesRule = { p: c, card: await filesRuleCardFor(runId, c, async (t) => (await forModel(t)).text) }; renderIn = filesRule.card; }
                    }
                    // python_install's card: the verdict frozen here, its rows what the person approves (the resolve below).
                    let pkg: PkgCheck | undefined;
                    if (tool === "python_install" && offersInstall()) {
                        const r = installRequest(args);
                        if (typeof r !== "string") {
                            // Each index request is in the run log, so the person can see which names left the machine. A
                            // throw here sends no request.
                            pkg = await checkInstall(r, runId, (url) => { if (turnStopped()) throw new Error("stopped"); recordRunLog(runId, { subsystem: "python", kind: "pkg-index", detail: { tool, url } }); }).catch(() => undefined);
                            if (turnStopped()) return cancelledCard();
                            if (pkg) {
                                renderIn = { type: "packages", ecosystem: "pypi", request: pkg.request, verdict: pkg.card };
                                recordRunLog(runId, { subsystem: "python", kind: "pkg-card", reason: pkg.card.ok ? "ok" : pkg.card.reason, detail: { tool, files: pkg.card.ok ? pkg.card.files.length : 0 } });
                            }
                        }
                        if (!pkg) renderIn = { type: "code", text: "", lang: "json", note: "This package cannot be checked: the core's lock could not be read." };
                    }
                    // change_setting's card is the worker's: checked again here, drawn from the facts and the Settings text,
                    // and the change held as the one the person answers. One that no longer passes never becomes a card.
                    let setting: SettingChange | undefined;
                    if (tool === "change_setting") {
                        const c = offersSetting() ? await settingCard(runId, args) : { error: "Error: change_setting is not offered in this run." };
                        if ("error" in c) return { approved: false, source: "worker", feedback: c.error.replace(/^Error: /, "") };
                        setting = c.change; renderIn = c.card;
                    }
                    // A tool the worker runs is drawn by the worker's own copy of it. Any other card states the call's own
                    // arguments, and what the page says about the call is asked once the card is up (`addPageWords` below).
                    const stated = !renderIn && !drawnHere(tool);
                    if (stated) renderIn = cardOf(tool, args);
                    else if (!renderIn) try {
                        const env = await sendTool({ runId, name: tool, args, renderOnly: true }) as { renderIn?: unknown };
                        renderIn = env?.renderIn;
                    } catch { /* no preview: the raw args */ }
                    // A `world` that moves this exec away from where the default would run it is said on the card: under an
                    // isolated default, a page that steers the model to its own world is then seen by the person approving.
                    if (tool === "exec" && byWorker() && typeof args.js === "string" && args.world != null && renderIn && typeof renderIn === "object") {
                        const note = worldCardNote(await execRoute(args.js, args.world), await execRoute(args.js, undefined));
                        const prev = (renderIn as { note?: string }).note;
                        if (note) renderIn = { ...renderIn, note: prev ? `${prev}. ${note}` : note };
                    }
                    // The card's In is stored and exported with the step, so it crosses the stored scrub first.
                    // With no tab, a fetch_url spelled other than absolute (`/x`, `//host/x`, `?q=1`) names, in the card's own URL slot, the
                    // canonical URL it resolves to: the one its approval is stored and matched under (`grantRunFetch` keys
                    // `fetchJudgedAs` through `fetchKey`), so the person approves what they are shown. An absolute spelling is
                    // left as it is, and so is the site its credentialed line names unless the spelling named none. With a tab the card shows
                    // the spelling, as it always did.
                    if (tool === "fetch_url" && isNoTab(tabId) && typeof args.url === "string" && !/^[a-z][a-z0-9+.-]*:/i.test(args.url.trim()) && renderIn && typeof renderIn === "object" && (renderIn as { verb?: unknown }).verb === "fetch") {
                        const href = fetchKey(fetchJudgedAs(args.url));
                        if (/^https?:\/\//i.test(href)) {
                            const r = renderIn as { asYou?: unknown };
                            renderIn = { ...renderIn, target: href, ...(r.asYou !== undefined ? { asYou: new URL(href).host } : {}) };
                        }
                    }
                    if (renderIn) try { renderIn = await forStored(renderIn); } catch { renderIn = undefined; }
                    // Key by the OFFSET seq — the same value the app sees on the emitted step (emitStep
                    // offsets raw→seqBase+raw) and echoes back in SET_APPROVAL. Keying by the raw seq meant a
                    // follow-up turn (seqBase>0) never matched → the gate hung forever ("stuck on Approve" on
                    // turn 2+). Turn 1 worked only because seqBase==0. (Mirror emitStep's null-guard exactly.)
                    const gateSeq = seq != null ? seqBase + seq : seq;
                    const key = `${runId}:${gateSeq}`;
                    // button #3: statically extract the persistable egress grants (e.g. this exec's inline
                    // ml.fetch literals) ONCE, background-side. The SAME list feeds the descriptor/step the
                    // human reviews AND the persistence below, so what's shown IS what's remembered.
                    // A call an `ask` policy raised offers nothing to remember, and an exec's fetch literals an `ask` policy
                    // matches are not offered: the only result of remembering them would be an `allow` the `ask` overrides.
                    const byAsk = askedByPolicy(gateWhy);
                    const offered = byAsk ? { grants: [] } : withoutAsked(runId, extractGrants(tool, args, byWorker()), fetchJudgedAs);
                    const grants = offered.grants;
                    let askWhy = gateWhy ?? offered.why;
                    // A cell not run inside the dialect, in a run whose earlier cell ran with the bridges lifted: its card says what that
                    // cell may have kept. Read here, where a wait is allowed: the mark outlives an evicted worker (sw-python.ts).
                    if (tool === "python_exec" && askWhy && mayBeBridged(askWhy) && await pythonRunBridged(runId)) askWhy = { ...askWhy, bridged: true };
                    if (turnStopped()) return cancelledCard(setting);
                    if (askWhy?.cause === BROKEN_POLICY_CAUSE) recordRunLog(runId, { subsystem: "policy", kind: BROKEN_POLICY_CAUSE, reason: askWhy.cause, detail: { tool, policy: askWhy.policy ?? "", id: askWhy.policyId ?? "" } });
                    else if (askWhy?.policy !== undefined && !askedByPolicy(askWhy)) recordRunLog(runId, { subsystem: "policy", kind: "lapsed", reason: maskedReason(askWhy.cause), detail: { tool, policy: askWhy.policy, ...(tool === "fetch_url" ? { url: String((args as { url?: unknown }).url ?? "") } : {}) } });
                    // A worker tool's approval is granted to the run's state in this worker (worker-tools.ts), rebuilt here
                    // if an eviction took it, so the decision below has somewhere to put it.
                    if (byWorker() && runsInWorker(p, tool)) await ensureLocalTools(runId, p, tabId, tabUrlNow, pyMedia).catch(() => { /* nothing granted: fails closed */ });
                    // The names of earlier execs the script uses, and which step wrote each: their values are not in its text.
                    if (tool === "exec" && typeof args.js === "string") await namesFor(args.js).then((n) => noteUsedNames(seq, n), () => { /* unknown: the step lists none */ });
                    // A setting's card closes when the setting changes anywhere else first: the answer would be to a change
                    // the card no longer shows.
                    let stopWatch: (() => void) | undefined;
                    if (turnStopped()) return cancelledCard(setting);   // no wait between this and the gate
                    return new Promise<ApprovalDecision>((resolve) => {
                        pendingApprovals.set(key, {
                            resolve: (decision) => {
                                stopWatch?.();
                                // An answer to a call that was stopped approves nothing, so nothing below is kept for it.
                                if (turnStopped() && !(typeof decision === "object" && decision?.cancelled)) decision = { approved: false, cancelled: true };
                                // A package card stands only on the rows it showed: any other approval is refused, by the worker.
                                if (tool === "python_install" && (decision === true || (typeof decision === "object" && !!decision && decision.approved && !decision.cancelled))) {
                                    const j = pkg && offersInstall() ? judgeAnswer(pkg, typeof decision === "object" ? decision.files : undefined) : { ok: false as const, reason: "no-check" as const, why: "the run does not offer python_install, or its card could not be checked" };
                                    if (j.ok) { const check = pkg; if (check) noteInstallOutcome(runId, args, installApproved(check, runId, abortCtl.signal).catch(() => "Not installed: the install failed before it changed anything.")); }
                                    else {
                                        recordRunLog(runId, { level: "warn", subsystem: "python", kind: "pkg-card-mismatch", reason: j.reason, detail: { tool, seq: gateSeq ?? seqBase, why: j.why } });
                                        decision = { approved: false, source: "mismatch", feedback: MISMATCH_TEXT[j.reason] };
                                    }
                                }
                                const ok = decision === true || (typeof decision === "object" && !!decision && decision.approved && decision.source !== "worker" && decision.source !== "mismatch");
                                // A setting change not approved is not written; a guarded one the PERSON declined is not asked again this run.
                                if (setting && ok && typeof decision === "object" && decision.source === "policy") holdSettingChange(runId, setting, "policy");
                                if (setting && !ok) {
                                    releaseSettingChange(runId, setting.key);
                                    const d = typeof decision === "object" && decision ? decision : undefined;
                                    if (setting.class === "guarded" && !d?.cancelled && d?.source !== "worker" && d?.source !== "policy") void noteSettingDeclined(runId, setting.key);
                                    if (d?.source === "worker") recordRunLog(runId, { subsystem: "setting", kind: "card-closed", reason: "worker", detail: { key: setting.key } });
                                }
                                // What a decision remembers (consents, grants) is read from the model's arguments, which can be
                                // anything: a throw there must not leave the gate hanging, so the decision is still delivered.
                                // A grant that was not minted fails closed: the call it was for is refused.
                                const grantSets = () => [consentedOrigins, approvedSheets, fetchConsent.get(tabId), credFetchGrants.get(tabId), onceFetchGrants.get(tabId), ...runGrantSets(runId)];
                                const had = grantSets().map((s) => new Set(s));
                                try {
                                    if (ok && tool === "python_exec") for (const id of externalSheetIds(args)) approvedSheets.add(id);
                                    // Approving a cross-origin nav consents to that ORIGIN for the rest of the run
                                    // (repeat navs to it then skip the gate).
                                    // It is also an as-you grant for that origin, in every mode (docs/spec/POLICIES.md, "One consent,
                                    // scoped by the origin"), held by the run in the worker, never on the tab: a script on the tab could
                                    // spend a tab's grant. A page-built run's fetch runs in the page and keeps its per-URL approvals.
                                    if (ok && tool === "navigate") {
                                        const dest = navDest(String((args as { url?: unknown }).url ?? ""));
                                        if (dest) { consentedOrigins.add(dest.origin); if (byWorker() && runsInWorker(p, "fetch_url")) grantRunOrigin(runId, dest.origin); }
                                    }
                                    // Approving a fetch_url: a CREDENTIALED one (fetch-as-the-user — raw cookies, or a
                                    // rendered load in your session) mints a ONE-TIME grant, NEVER persisted, so it
                                    // always re-prompts. An UNCREDENTIALED one (a raw uncredentialed GET, or an
                                    // INCOGNITO rendered load — no session, lower risk) consents to that EXACT url for
                                    // the session (repeat fetches auto-approve — the rememberable path).
                                    if (ok && tool === "fetch_url") {
                                        // Keyed by the URL the fetch will be judged as, so a relative one's grant is the one the worker looks up.
                                        const u = fetchJudgedAs(String((args as { url?: unknown }).url ?? ""));
                                        const cred = asPerson((args as { credentials?: unknown }).credentials);
                                        // A worker-built run's fetch_url runs in the worker: its approval is the RUN's, so no
                                        // script on the tab can use it (worker-tools.ts `grantRunFetch`), and it is NEVER minted
                                        // on the tab, even when this worker lost the run's state (an eviction): then nothing is
                                        // granted and the call is refused, rather than lent to the page. Else the tab's.
                                        if (u && byWorker() && runsInWorker(p, "fetch_url")) grantRunFetch(runId, u, cred);
                                        // A fetch an `ask` policy raised is approved for this one call: the tab remembers nothing.
                                        else if (u) { if (cred) grantCredFetch(tabId, u); else if (byAsk) grantOnceFetch(tabId, u); else consentFetch(tabId, u); }
                                    }
                                    // button #3: "Approve + remember" — the exec's static ml.fetch literals become RUN
                                    // policies (sw-policies.ts), one per URL the person saw: kept with the session, and
                                    // never lent to the tab, so the page's own FETCH_URL does not get them.
                                    if (ok && typeof decision === "object" && decision.persist)
                                        for (const g of grants) if (g.kind === "fetch-url") rememberFetchUrls(runId, g.urls.map(fetchJudgedAs));
                                    // A proposed policy is added HERE, from the person's answer, and only the proposal the card
                                    // showed; the tool's own run only reports whether it is there.
                                    // A proposed manifest is stored HERE, from the person's answer, and only the one the card showed;
                                    // its evidence run follows, and the tool's own run reports both.
                                    if (ok && tool === "propose_manifest" && manifest && offersManifests())
                                        approveManifest({ runId, seq: gateSeq ?? seqBase, signal: abortCtl.signal }, manifest);
                                    // A proposed library: loaded under the gate, and stored only if that load agrees.
                                    if (ok && tool === "propose_manifest" && library && offersManifests()) approveLibrary(runId, library);
                                    // A files rule: only the rule the card showed, and "Always" only where the card offered it.
                                    // An answer a policy gave stores nothing: only a person's does.
                                    if (ok && tool === "propose_files_rule" && filesRule && offersFilesRules() && (typeof decision !== "object" || decision.source !== "policy"))
                                        approveFilesRule(runId, filesRule.card, filesRule.p, typeof decision === "object" && !!decision.persist);
                                    if (ok && tool === "propose_policy" && proposal && offersProposals()) {
                                        const group = proposal.length > 1 ? `prop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` : undefined;
                                        // Judged at the answer: a rule may have been added since the card was drawn. With nothing new
                                        // the answer stores nothing; a held rule beside a new one joins its group and is not logged as added.
                                        const rules = newToRun(runId, proposal), anyNew = rules.some((d) => !d.held);
                                        for (const { rule: q, held } of anyNew ? rules : []) {
                                            // The store keeps main's fields: an sh rule's tree, breadth and the place of its text are the card's, never stored.
                                            const { sh: _card, written: _place, ...stored } = q;
                                            const added = addRunPolicy(runId, { ...stored, origin: "proposed", proposal: group });
                                            if (!held) recordRunLog(runId, { subsystem: "policy", kind: "added", detail: { policy: added.id, label: saidLabel(added.label), effect: added.effect, tool, ...(group ? { proposal: group } : {}) } });
                                        }
                                    }
                                } catch (e) {
                                    recordRunLog(runId, { level: "error", subsystem: "tool", kind: "threw", reason: "approve", key: thrownKey(e), detail: { tool } });
                                }
                                // Only what THIS yes added: a URL or an origin an earlier one granted stays. What the person had
                                // stored (a policy, a rule, a manifest) is their own choice and is not taken back.
                                const added = grantSets().flatMap((s, i) => [...(s ?? [])].filter((k) => !had[i].has(k)).map((k) => [s, k] as const));
                                undoYes = added.length ? () => { for (const [s, k] of added) s?.delete(k); } : undefined;
                                // Clear the gate on EVERY surface the INSTANT it's decided — not only when the
                                // tool's DONE lands (which for a slow fetch is seconds off). Without this, a
                                // second UI (the other of DevTools panel / HUD card) kept showing approve/deny
                                // until the tool finished. This patches the pending step to non-awaiting on all
                                // surfaces (same seq); the DONE later fills the result. Fired BEFORE resolve() so
                                // it precedes the tool run.
                                // A CANCEL (Stop) resolves the gate with `{ cancelled:true }` — show "cancelled",
                                // not "denied", so a Stop doesn't flash a false accusation before the loop's own
                                // cancelled DONE lands.
                                const cancelledDecision = typeof decision === "object" && !!decision && !!decision.cancelled;
                                emitStep({ step, seq, pending: true, awaitingApproval: false, approval: cancelledDecision ? "cancelled" : gateApproval(ok, typeof decision === "object" ? decision?.source : undefined), tool, arguments: args });
                                resolve(decision);
                            },
                            // What the external approver sees when it enumerates gates (the UI shows the same
                            // via the emitStep below). args are already sanitized page-side for the render.
                            descriptor: ((base) =>
                                // An uncredentialed fetch_url the worker runs is a call a policy may decide, so the card
                                // is judged again when one changes (`rejudgePending`): its facts, resolved here.
                                tool === "fetch_url" && !asPerson((args as { credentials?: unknown }).credentials) && byWorker() && runsInWorker(p, "fetch_url")
                                    ? { ...base, consumer: "fetch" as const, facts: fetchJudgedFacts(String((args as { url?: unknown }).url ?? ""), { rendered: !!(args as { rendered?: unknown }).rendered }) }
                                    // An ordinary setting's card too; a guarded one's is the person's alone (no facts, never judged again).
                                    : setting?.class === "ordinary" ? { ...base, consumer: "setting" as const, facts: settingFacts(setting) }
                                    : base)({ key, runId, seq: gateSeq ?? -1, step: step ?? -1, tool, arguments: args, ts: Date.now(), routing: p.approvalRouting || "ui" }),
                        });
                        // Patch the pending step to show approve/deny (awaitingApproval) + the In preview. ALL
                        // three surfaces render it identically from this one step: overlay/off in the page
                        // iframe (slide-out panel vs corner card), devtools in the panel. The off-mode card
                        // reveals ITSELF on this step — no separate modal message — and the decision returns via
                        // the same origin-authed SET_APPROVAL, so the gate is unforgeable across every surface.
                        // approvalRouting "external" SUPPRESSES the UI buttons (the gate still blocks — only the
                        // __mlApprovals channel resolves it); "ui"/"both" show them as before.
                        if (setting) { const k = setting.key; stopWatch = watchSetting(k, () => { resolveApproval(key, { approved: false, source: "worker", feedback: settingChangedElsewhere(k) }); }); }
                        const shown = { step, seq, pending: true, awaitingApproval: p.approvalRouting !== "external", approvalExternal: p.approvalRouting === "external" || undefined, tool, arguments: args, renderIn, grants: grants.length ? grants : undefined, askWhy };
                        emitStep(shown);
                        if (stated) void addPageWords(key, tool, args, shown, emitStep);
                    });
                },
                isSheetApproved: (id) => approvedSheets.has(id),
                navNeedsConsent,   // cross-origin nav → gate; same-site / already-consented → auto (see consentedOrigins)
                // A page a policy denies runs no call of the run: refused without a card, and the deny card is put up.
                arrivalRefused: () => {
                    const h = arrivalHold(runId);
                    if (h?.kind !== "deny") return undefined;
                    raiseDenyCard();
                    return arrivalDeniedText(h);
                },
                // A click or a type is the `act` consumer, judged on the element the page resolves for it (docs/spec/POLICIES.md,
                // "Acting on a page is a consumer"). The self-approval list is the builtin `allow`, and any row beats it.
                // change_setting: checked, then judged as the `setting` consumer, before any card (sw-change-setting.ts).
                settingPolicy: (a) => offersSetting() ? settingBeforeCard(runId, a) : Promise.resolve({ refused: "Error: change_setting is not offered in this run." }),
                actPolicy: async (name, a) => {
                    const v = await judgeAct(name, a);
                    // An answer that decides ends the call before its precheck runs: nothing is left for a later, identical call to reuse.
                    if (v && v.decision !== "ask") precheckOnce.delete(actKey(name, a));
                    return v;
                },
                // A navigate is the `fetch` consumer in its interactive mode: a policy over a host or a URL governs it as it
                // governs the fetch. An `allow` covers a navigate whoever built the run: its arrival is judged again there.
                navPolicy: (url) => {
                    const dest = navDest(url);
                    if (!dest) return undefined;   // unparseable → the tool will error
                    const j = judgeCall(runId, "fetch", navigateFacts(dest.href));
                    if (j.decision === "ask" && !j.by) return "unknown";
                    for (const b of j.broken) recordRunLog(runId, { level: "warn", subsystem: "policy", kind: "broken", reason: maskedReason(b.reason), detail: { policy: b.policy.id, tool: "navigate" } });
                    if (!j.decision || !j.by || j.by === "builtin") return undefined;
                    if (!j.brokenAsk) recordRunLog(runId, { subsystem: "policy", kind: j.decision, detail: { policy: j.by.id, label: saidLabel(j.by.label), scope: j.by.scope, ...judgedNow(j), tool: "navigate", url: dest.href } });
                    return { decision: j.decision, label: saidLabel(j.by.label), ...judgedNow(j) };
                },
                fetchNeedsConsent: (spelled) => { const url = fetchJudgedAs(spelled); return !(runFetchConsented(runId, url) ?? fetchConsent.get(tabId)?.has(url)); },   // a NEW url → gate; an already-approved one → auto
                // The person's policies (sw-policies.ts), judged here in the worker over facts the worker resolved. A `deny`
                // refuses any run's fetch; an `allow` answers only a fetch the worker itself runs, since only there does
                // the fetch's own choke point (worker-tools.ts `consented`) consult the same policies.
                // Why a fetch_url that asks is asking: a policy that would have allowed it is gone. Text only (judgeCall's `lapsed`).
                askWhy: (name, a) => {
                    // With auto-approval off every Python cell asks, and the try may never have been offered. With it on, a cell asks
                    // because it is outside the dialect: where the inside try left it, keyed by its source.
                    if (name === "python_exec") return !p.autoApprovePython ? pythonAutoOffWhy() : pythonOutsideWhy(pyOutside.get(String(a.code ?? "")));
                    if (name === "navigate") {
                        const dest = navDest(String(a.url ?? ""));
                        const j = dest ? judgeCall(runId, "fetch", navigateFacts(dest.href)) : undefined;
                        return j?.decision === "ask" ? askWhyOf(j) : undefined;
                    }
                    if (name !== "fetch_url") return undefined;
                    const j = judgeCall(runId, "fetch", fetchJudgedFacts(String(a.url ?? ""), { credentials: asPerson(a.credentials), rendered: !!a.rendered }));
                    // An `ask` policy is named for any fetch_url the loop gates; a policy that is GONE only for an uncredentialed
                    // fetch the worker runs, the only kind an `allow` ever covered.
                    if (j.decision === "ask") return askWhyOf(j);
                    const lapsed = asPerson(a.credentials) || !byWorker() || !runsInWorker(p, "fetch_url") ? undefined : askWhyOf(j);
                    if (lapsed) return lapsed;
                    // An origin an `allow` row let the run go to, and no further: the read is a separate permission.
                    const o = originOf(String(a.url ?? ""));
                    if (o && navOnlyOrigins.has(o) && !consentedOrigins.has(o)) return navOnlyWhy(o);
                    // The origin the run started on, once the tab has left it: the gate no longer counts it (fetchSameOrigin).
                    return o && !asPerson(a.credentials) && o === p.pageOrigin && !startOriginRead(String(a.url ?? "")) ? startLeftWhy(o) : undefined;
                },
                fetchPolicy: (spelled, o) => {
                    const url = fetchJudgedAs(spelled);
                    const j = judgeCall(runId, "fetch", fetchJudgedFacts(spelled, o));
                    if (j.decision === "ask" && !j.by) return "unknown";   // not loaded yet: the call asks, free tiers included
                    for (const b of j.broken) recordRunLog(runId, { level: "warn", subsystem: "policy", kind: "broken", reason: maskedReason(b.reason), detail: { policy: b.policy.id, tool: "fetch_url" } });
                    if (!j.decision || !j.by || j.by === "builtin") return undefined;
                    // An `ask` policy puts the call to the person where a free tier or a remembered consent would run it; it
                    // judges any run the loop gates, as a `deny` does.
                    if (j.decision === "allow" && !(byWorker() && runsInWorker(p, "fetch_url"))) return undefined;
                    if (!j.brokenAsk) recordRunLog(runId, { subsystem: "policy", kind: j.decision, detail: { policy: j.by.id, label: saidLabel(j.by.label), scope: j.by.scope, ...judgedNow(j), tool: "fetch_url", url } });
                    return { decision: j.decision, label: saidLabel(j.by.label), ...judgedNow(j) };
                },
                // An UNCREDENTIALED fetch to an origin the run is at / has been consented to (relative, or in
                // consentedOrigins — seeded with the start origin) is FREE: the page can already fetch its own
                // origin, so it's no escalation. Used by the auto-approve (no prompt), like a same-origin navigate.
                // The page the run's tab is on NOW (not where it started — a run navigates). Only skips a prompt:
                // the FETCH_URL handler still judges an as-you read against the sender's real frame URL, so a
                // stale entry here can at worst ask for nothing or be refused there, never grant a read.
                fetchIsCurrentPage: (url: string): boolean => {
                    // A run with no tab is on no page: the page it was on is judged as any other.
                    if (isNoTab(tabId)) return false;
                    const here = pageUrlShown(runId, tabId, p.pageUrl) || undefined;
                    return !!here && isCurrentPage(url, here);
                },
                fetchOnPageOrigin,
                fetchOriginGranted: (url: string): boolean => byWorker() && runsInWorker(p, "fetch_url") && runOriginGranted(runId, url),
                fetchSameOrigin: (url: string): boolean => {
                    try {
                        // Resolved as the FETCH_URL choke point resolves it, never read off the spelling.
                        const dest = onPageUrl(url);
                        if (dest.protocol !== "http:" && dest.protocol !== "https:") return true;   // the choke point refuses it
                        if (fetchOnPageOrigin(dest.href)) return true;   // the page's own origin
                        const o = dest.origin;
                        // The start origin is consented for navigation, and read free while the tab is on it. Once the tab
                        // has left, the FETCH_URL choke point no longer counts it (it judges the sender's frame), so the gate
                        // does not either and the read cards (POLICIES.md, "Ruled 2026-10-27"). A later approved navigate or
                        // arrival grants the origin as any other.
                        if (o === p.pageOrigin && !startOriginRead(url)) return false;
                        return consentedOrigins.has(o);
                    } catch { return false; }
                },
                checkpoint: (messages, inFlight) => {
                    // As a call starts to run, past its gate: the snapshot names the call the run is on (its tool's name, never its arguments) and
                    // nothing else changes, so the saved session's history is not written again. The name is the one the
                    // history's call carries, unscrubbed as the snapshot's messages are, since the resume matches the two.
                    // A drained discard line is in `messages` now: its parked entries leave storage once this snapshot is stored.
                    if (inFlight) {
                        void filesLostHeld(runId, checkpointRun({ p: reachedP(), tabId, messages, sub: snapSub(), usages: [...turnUsages], ...keptOnRebuild(runId), inFlight: { tool: inFlight.tool, step: stepBase + inFlight.step, seq: seqBase + inFlight.seq } }));
                        return;
                    }
                    void filesLostHeld(runId, checkpointRun({ p: reachedP(), tabId, messages, sub: snapSub(), usages: [...turnUsages], ...keptOnRebuild(runId) }));   // durable resume snapshot per step
                    // And the same history where a SAVED session keeps it. The snapshot above dies with the run
                    // (it is deleted on settle, and is stale after five minutes); this one lives as long as the
                    // session does, which is what `session.resume` needs from a run that ended yesterday.
                    saveRunHistory(runId, { messages, payload: reachedP(), sub: snapSub() });
                },
                // This turn's delegated vision sub-call tally (accumulated from each delegated tool's envelope
                // delta in delegateTool) — so chat_metadata reports the real number on the background path too.
                subcallTokens: () => snapSub(),
                emit: (ev) => emitStep(ev as Record<string, unknown>),
                // "The model started" — see DebugAgentTurn. Fires on every run, streamed or not; the
                // streaming path re-fires it on each phase change with the marks so far.
                emitTurn: (ev) => emitTurn(ev.step, ev.phases),
                drainInbox: () => {   // a.say() steering (INJECT_MESSAGE); draining flips the "seen" indicator
                    // A task's result is drawn as the model reads it: here, never when it was queued. One an await
                    // already answered is dropped, so the model never reads it twice.
                    // A task's result and a notice are masked as they join the history (`forHistory`), before either is drawn.
                    const items = (runInboxes.get(runId)?.queue || []).splice(0).map(forHistory).filter((it) => !it.task || taskDrained(runId, it.task, it.text, it.images?.[0]));
                    for (const it of items) if (it.id) fanEvent({ kind: "agent-say-seen", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, sayId: it.id });
                    // The discarded writes' line is drawn as the model reads it, as the worker's; its entries leave storage at the
                    // step's checkpoint, once the snapshot holds the line (sw-files-lost.ts `filesLostHeld`).
                    for (const it of items) if (it.notice === "files") { fanEvent({ kind: "agent-notice-say", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, text: it.text, source: "files" }); filesLostDrained(runId, it.lost ?? []); }
                    // Each says where it was typed, so a run steered from another surface reports THAT one.
                    // A task's result is no one's typing: it carries its id and leaves the run's latest origin standing.
                    return items.map(it => (it.notice ? { text: it.text, notice: it.notice } : it.task ? { text: it.text, task: it.task, ...(it.value ? { value: it.value, chars: it.chars, ...(it.kind ? { kind: it.kind } : {}) } : {}), ...(it.images ? { images: it.images } : {}) } : it.origin || it.images ? { text: it.text, ...(it.origin ? { origin: it.origin } : {}), ...(it.images ? { images: it.images } : {}) } : it.text));
                },
                signal: abortCtl.signal,
                // chat_metadata: the run's model FACTS from the SW's caches (the loop supplies the live
                // token/message counts). The SW can also read the URL → name the backend. Degrades to null.
                chatMeta: async () => {
                    const config = await getConfig();
                    return resolveChatMeta({
                        model: modelNow() || null, apiFormat: config.apiFormat, chatUrl: config.chatUrl || "", systemPrompt, tools: p.tools,
                        capabilities: (m) => modelCapabilities(config, m),
                        resident: async () => (await residentModels(config)).map(residentFromPs),
                        info: () => fetchOllamaInfo(),
                        // Coarse: the run executes through this tab's page, which reads what the tool answers.
                        userFocus: () => focusLineFor(runId, tabId, "coarse"),
                    });
                },
            },
        ); })
            .then(async ({ result: res, messages }) => {
                // Cancelled because its site lost the agent level (Q9): the result says so.
                const reason = cancelReasons.get(runId);
                if (reason && res.cancelled) res.summary = reason;
                // Keep the run resumable: stash its full history + payload (deps rebuild from it) so a later
                // RESUME_RUN can continue it. Overwrites the prior turn's snapshot (same runId). SW-eviction
                // may drop this — resume then reports an actionable error (see bgRuns). `sub` carries the
                // cumulative sub-call tally so a resumed turn's chat_metadata keeps reporting the session total.
                // ADVANCE the stored step/seq base past THIS turn's extents: a follow-up that routes through
                // RESUME_RUN (a HUD composer follow-up AFTER the run navigated — the page handle died, so it goes
                // agentRegistry.resume → RESUME_RUN, not the page's control.stepBase path) must continue AFTER the
                // prior turns. Without this it reused base 0 and the new turn's steps collided at step/seq 1 with
                // turn 1's — the reducer patches by seq, so the follow-up's tool steps OVERWROTE turn 1's and
                // vanished from the sidebar/panel (and scrambled the export's chat-log order).
                // A run handed to the worker while this turn ran stays the worker's (`storedP`).
                const resumeP = reachedP();
                bgRuns.set(runId, { p: resumeP, tabId, messages, sub: snapSub(), ...keptOnRebuild(runId) });
                firstTurnLeftTabs.delete(runId);
                // The same snapshot `bgRuns` holds, where it outlives the run: `resumeP` so a later turn continues
                // AFTER this one's steps rather than colliding with them.
                saveRunHistory(runId, { messages, payload: resumeP, sub: snapSub() });
                subTally.settle();
                // A line the turn's last step drained is in no snapshot (the last step has no checkpoint): its entries leave
                // storage once this history is written; a failed turn does the same with the history it reached (below).
                void filesLostHeld(runId, historiesWritten);
                let answerMedia = runAnswerMedia.length ? runAnswerMedia : undefined;
                // Close the inbox FIRST: a message sent from here to the end of the turn must not be reported as a steer into
                // an inbox nothing reads any more (it reads as "busy", and the person sends it again).
                runInboxes.delete(runId);
                await handOverSettled(tabId);
                const workerNow = byWorker();
                endOnPage();
                const own = workerNow ? await answerFor(runId) : undefined;
                const answer = own ? (finalizeAnswer(own, res.summary, [...earlierRenders(sessionTokens(runId), [res.summary, own.toMarkdown()], res.tokenRenders ?? [], () => true), ...(res.tokenRenders ?? [])]) || undefined) : undefined;
                if (own) { const m = own.media(); answerMedia = m.length ? m : undefined; }
                // No liveness probe: a reload between the crash and here reads as a live tab whose caller is gone. Every latched
                // crash fans, and a live caller's own copy is the same result by its key, admitted once by each surface.
                const callerGone = endWithheld(runId) || crashedThisTurn(runId) !== undefined;
                const end = {
                    kind: "agent-result", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: res.steps },
                    summary: res.summary, steps: res.steps, hitCap: !!res.hitCap, cancelled: !!res.cancelled, answerMedia,
                    ...(answer ? { answer } : {}),
                };
                emitLifecycle(end, { callerGone });
                // Sync the run's final history back so a createAgent handle's control.messages stays live,
                // + this run's step/seq extents so the page advances its bases for the NEXT turn's offset. The
                // answer element visuals ride on `res` too, so the page-side caller's own agent-result carries them.
                // A turn the page started whose run was handed to the worker meanwhile (a revoke, nav-handover.ts): the page
                // waiting on this answer is the one that lost the run, so it is told so and given nothing the worker did.
                if (handedThisTurn()) { sendResponse({ error: HANDED_ANSWER }); return; }
                // An earlier turn's call the answer cites goes back with this turn's, alone, and only to the site it ran for.
                const cites = [res.summary, ...answerCallTexts(res.transcript)];
                const wanted = earlierRenders(sessionTokens(runId), cites, res.tokenRenders ?? [], (s) => !!s);
                const askedBy = wanted.length ? await askerSite?.() ?? null : null;
                // The wait above is a window for a hand-over: asked again, and nothing awaited after it.
                if (handedThisTurn()) { sendResponse({ error: HANDED_ANSWER }); return; }
                const earlier = askedBy ? earlierRenders(sessionTokens(runId), cites, res.tokenRenders ?? [], (s) => s === askedBy) : [];
                sendResponse({ data: { ...res, ...(earlier.length ? { tokenRenders: [...earlier, ...(res.tokenRenders ?? [])] } : {}), answerMedia }, messages: messages.map(withoutAuthor), stepCount: runMaxStep, seqCount: runMaxSeq },
                    // The page that would tell our surfaces how the turn ended is refused it, so the worker does, and that
                    // page tells no end of the run from now on (`endWithheld`). Told already, it is the same end by its key, and still
                    // says to the page's shell that the page was refused.
                    (refusal) => { const kept = withholdEnds(runId); emitLifecycle({ ...end, withheld: refusal }, { callerGone: true }); return kept; });
            })
            .catch((err) => {
                // Kept resumable as a turn that ended is, from the history the failed turn reached: without it a first turn
                // that failed was in no `bgRuns`, and its Retry was refused as a page that is gone. That history holds every
                // finished step and not the call that failed, so Retry asks that call again and runs no tool twice.
                const reached = resumableHistory((err as TurnFailure | undefined)?.turnHistory);
                if (reached) {
                    const resumeP = { ...storedP(), stepBase: stepBase + runMaxStep, seqBase: seqBase + runMaxSeq };
                    bgRuns.set(runId, { p: resumeP, tabId, messages: reached, sub: snapSub(), ...keptOnRebuild(runId) });
                    firstTurnLeftTabs.delete(runId);
                    saveRunHistory(runId, { messages: reached, payload: resumeP, sub: snapSub() });
                    subTally.settle();
                    // The history it reached holds a line its steps drained: its entries leave storage once that history is.
                    void filesLostHeld(runId, historiesWritten);
                } else filesLostKept(runId);   // no history kept: a line drained in the failed turn stays parked, for the next turn
                endOnPage();
                // A fatal loop error — surface it to the off-mode card (the page's bus is dormant there,
                // so injected can't), then reject the round-trip (injected re-throws → ml.agent rejects).
                const failed = {
                    kind: "agent-result", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 },
                    summary: "", steps: 0, hitCap: false, error: err?.message || String(err),
                };
                // A crash latched before the failure: fanned for a caller that may be dead, with its error as the page's own
                // copy has it (the router's `forPage`), so a live caller's copy carries the same key and one is admitted.
                const callerGone = endWithheld(runId) || crashedThisTurn(runId) !== undefined;
                let told = false;
                if (callerGone) void forPage(failed).then((e) => emitLifecycle(e, { callerGone: true }));
                else told = emitLifecycle(failed);
                sendResponse({ error: handedThisTurn() ? HANDED_ANSWER : err?.message || String(err) },
                    async (refusal) => { const kept = withholdEnds(runId); emitLifecycle({ ...(told ? failed : await forPage(failed)), withheld: refusal }, { callerGone: true }); await kept; });
            })
            .finally(settle);
    } catch (e) {
        // A throw in the setup, before the loop owns the run: nothing else will undo the registrations above.
        const error = (e as Error)?.message || String(e);
        try { endSession?.(error); } catch { /* the answer below still goes out */ }
        settle();
        sendResponse({ error });
    }
}
