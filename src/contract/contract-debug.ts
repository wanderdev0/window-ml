// contract-debug.ts — the DEBUG EVENT STREAM: every shape the core emits about a session as it runs.
//
// One event per thing that happened, each extending DebugBase, together forming the MlDebugEvent union. This
// is what the sidebar, the DevTools panel, the chat page and the session index all read, and what `run.json`
// carries as `session.events` — so a field added here is a field four surfaces may render and an export may
// promise. Types only; erased at build. Re-exported from contract.ts, which stays the address everything
// imports from.
// Type-only, so the cycle with contract.ts (which re-exports this file) erases at build entirely.
import type { JsonSchema } from "../contract";
import type { ExtendProfile, NeutralMessage, TokenUsage, GenPhase, Sampling } from "./contract-chat";
import type { RemoteToolTarget, RemoteTiming, ShCallSpan, ShPolicyRefusal, PersistGrant, ReusedGrant, StartAsk } from "./contract-agent";
import type { RenderDescriptor, ToolFeedback, AnswerMedia } from "./contract-render";
import type { CellFacts } from "../agent/cell-facts";

/** Groups turns of one createChat conversation; `turn` is the 0-based index. */
export interface SessionRef {
    hash: string;
    turn: number;
    /**
     * On a fork's events (`handle.fork()`, `history.fork()`): the hash of the session it was forked from. The page's
     * claim; the session index keeps it as `SessionSummary.forkedFrom` only when that session is on the same tab.
     */
    forkOf?: string;
}

/** What was ASKED of the model on one chat turn, as the sidebar and the exports replay it: the messages that
 *  went out, the images with them, and which model was named before the config resolved it. */
export interface DebugChatRequest {
    model: string | null;
    /** so a pending turn can resolve its model from the config before the result lands */
    extend: ExtendProfile | null;
    messages: NeutralMessage[];
    images: string[] | null;
    toolIds: string[] | null;
    schema: boolean;
    think: boolean | null;
    maxTokens: number | null;
    /** the sampling settings sent with the call; absent when none were */
    sampling?: Sampling | null;
}

/** The session's creation config — the options passed to createChat (à la
 *  `ml.createChat({ think: true })`). This is what the sidebar shows as the
 *  "options" block, kept distinct from the per-turn request + message history
 *  (full history is a separate export feature).
 *
 *  @unstable INTERNAL, and reachable from the published JSON export — a new variant/member may
 *  appear in any release, so the generated `docs/spec/export.schema.json` marks it open rather
 *  than pinning it. Adding to it is NOT a breaking export change. */
export interface DebugSessionConfig {
    system: string | null;
    model: string | null;
    think: boolean | null;
    schema: boolean;
    toolIds: string[] | null;
    maxTokens: number | null;
    /** the sampling settings the chat was created with; absent when none were */
    sampling?: Sampling | null;
    save: boolean;
}

interface DebugBase {
    /** correlates start ↔ result/error */
    id: string;
    ts: number;
    save: boolean;
    session: SessionRef;
    /** What a hub left out of this event so it fits one hub message (fit-event.ts): `"images"` for every picture, a
     *  field's name for that field, or `"all"` for the stub that keeps only which event it is. Set on the WIRE to a
     *  remote device only; never in the store, an export or what the model reads. Absent: the event is whole. */
    omitted?: string[] | "all";
    /** On a run's start and its ends as the worker writes them: a page was refused an end of this run once, so the worker
     *  tells every end of it and a page's is dropped (sw-answer-gate.ts). Read only off the worker's own events. */
    workerEnds?: true;
}

/** A chat turn STARTED. Emitted before the request goes out, so a turn is visible while it is still running
 *  and a run that never returns still shows what it was doing. */
export interface DebugChatStart extends DebugBase {
    kind: "chat"; streaming: boolean; request: DebugChatRequest; config: DebugSessionConfig;
    /** how the user message is shown when attached files were folded into it (contract-run.ts); the message itself,
     *  in `request.messages`, stays exactly what the model got */
    display?: import("./contract-run").PromptDisplay;
    /** What KIND of call this session holds, when it is not an ordinary chat. `ml.embed()` reports through
     *  this same event — it is a model call that occupies VRAM and takes time, and reusing the machinery
     *  costs no new event kind — but it is not a chat, and labelling it one is a claim about something that
     *  never happened. Absent means chat. */
    sessionKind?: "embed";
}

/** A chat turn ANSWERED. Carries the resolved model (not the one requested) and the usage, which is the only
 *  place a delegated sub-call's token spend can be counted -- the agent loop never sees these. */
export interface DebugChatResult extends DebugBase { kind: "chat-result"; content: string; sources: unknown[] | null; structured: boolean; model: string | null; extend: ExtendProfile | null; reasoning: string | null; usage: TokenUsage | null; }

/** A chat turn FAILED. The turn is terminal either way, so a reader that saw the `chat` is not left waiting. */
export interface DebugChatError extends DebugBase { kind: "chat-error"; error: string; }

/** A chat turn's reply SO FAR, while it streams (a `chat` with `streaming: true`). The chat counterpart of
 *  `agent-stream`: `id` is the turn's, and `content`/`reasoning` are ACCUMULATED, so a surface REPLACES rather than
 *  appends and a dropped or repeated event still converges. Transient: the turn's `chat-result` or `chat-error`
 *  supersedes every one of them and carries the authoritative text. */
export interface DebugChatStream extends DebugBase { kind: "chat-stream"; content?: string; reasoning?: string;
    /** Characters dropped from the FRONT of `reasoning` and `content` together by a hub's live preview, exactly as
     *  on `agent-stream`. Absent means nothing was dropped. */
    elided?: number; }

/** The agent run's resolved setup — for the sidebar's "agent options" block.
 *
 *  @unstable INTERNAL, and reachable from the published JSON export — a new variant/member may
 *  appear in any release, so the generated `docs/spec/export.schema.json` marks it open rather
 *  than pinning it. Adding to it is NOT a breaking export change. */
export interface DebugAgentConfig {
    /** the resolved system prompt the model actually received */
    system: string;
    /** caller supplied their own `system` (vs the built-in preamble) */
    customSystem: boolean;
    /** description/parameters let the sidebar show the FULL tool definitions (a JSON tree), not just names.
     *
     *  The run's resolved toolset. `remote` is present when a tool dispatches somewhere else — the single
     *  most important fact about one in a RECORD of a run, since an export listing it beside the local tools
     *  cannot otherwise say that its arguments left the machine. */
    tools: { name: string; requiresApproval: boolean; vision?: boolean; description?: string; parameters?: JsonSchema; summary?: string; remote?: RemoteToolTarget }[];
    maxSteps: number;
    think: boolean | null;
    /** the sampling settings sent with every step; absent when none were */
    sampling?: Sampling | null;
    env: boolean;
    /** the `vision` option AS PASSED (true=forced native · false=off · string=forced reader · null=auto) */
    vision: boolean | string | null;
    /** RESOLVED: does the driver's own model see the pixels natively this run (native vs delegated look)? */
    driverSees?: boolean;
    /** RESOLVED: the vision reader a delegated sub-call uses (equals the driver when native; null = none) */
    visionModel?: string | null;
    systemAppend: string | null;
    /** scripting run: kept out of the in-page HUD (the card reads this to stay hidden) */
    silent?: boolean;
    /** headless run: approval-gated calls are refused (no human to approve) */
    unattended?: boolean;
    /** may this run navigate to other pages (the `navigate` tool + cross-page persistence)? false = off */
    navigate?: boolean;
    /** may this run navigate to OTHER SITES (different origins)? true only when opted in */
    crossOrigin?: boolean;
    /** where privileged gates are resolved: "ui" (default) · "both" (UI + __mlApprovals IPC) · "external" (IPC only) */
    approvalRouting?: "ui" | "both" | "external";
    /** did this run STREAM the model's thinking/reply live (opt-in `stream:true`)? Shown in the agent-options
     *  block so you can tell whether a step's "thinking" was live or only landed at the turn's end. */
    stream?: boolean;
}

/** Live model output DURING a step, before the turn resolves — only when the run opted into `stream:true`.
 *  Carries the ACCUMULATED-so-far reasoning/content (the UI REPLACES, not appends, so a dropped/duplicated
 *  event still converges). Lets a long "thinking" phase show its text live instead of a frozen token count. */
export interface DebugAgentStream extends DebugBase { kind: "agent-stream"; step: number; localStep?: number; reasoning?: string; content?: string;
    /** The ENGINE's running count of tokens generated so far this call — thinking, answer and a tool call's
     *  arguments alike. Absent when the server does not send one (then a surface estimates from the text). */
    tokens?: number;
    /** The same running count, frozen when the call LEFT its thinking phase: how many tokens the thinking took.
     *  Present once a count arrived during thinking; it stops moving when the answer or a tool call starts. */
    reasoningTokens?: number;
    /** Characters dropped from the FRONT of `reasoning` and `content` together, because this event crossed a HUB: a
     *  remote live preview carries a bounded tail rather than everything so far (`LivePreview`, session-relay.ts).
     *  Absent means nothing was dropped, which is every event on the runtime's own surfaces. A reader shows what it
     *  has and says it is a tail; the authoritative text arrives in the step, as it always did. */
    elided?: number;
    /** Tool calls the model is still WRITING, as far as their arguments have arrived, in call order. Display only:
     *  what runs is the parsed call in the step that follows, and a call that never completes simply disappears with
     *  this preview. Absent while no call has begun, and on a wire that delivers calls whole. */
    calls?: LiveToolCall[]; }

/** One tool call as far as the model has written it: its name, once the stream has said it, and the argument TEXT so
 *  far, which is JSON cut off anywhere (`parseLooseJson` with `keepOpenString` reads it). */
export interface LiveToolCall {
    /** Its position among the turn's calls. */
    index: number;
    /** The tool, once its first fragment has named it. */
    name?: string;
    /** The argument text so far. Absent when a hub left it out to bound the preview (`chars` still says how much). */
    args?: string;
    /** How many characters of arguments have arrived. */
    chars: number;
    /** How many pieces of argument text have arrived, counted where the stream is read, however few of them a surface got
     *  to draw (the live view is throttled, and a loaded page draws less often). Absent from an older runtime. */
    fragments?: number;
}

/** A model call is UNDERWAY. Emitted the instant the turn's request goes out, and again whenever the
 *  generation changes phase, so a surface can draw the call while it is happening instead of back-dating a
 *  finished block over memory it already drew.
 *
 *  Its own event rather than a flag on `agent-stream`, for two reasons. It must fire on a NON-streaming run
 *  too (there is otherwise no stamp anywhere for "the model started"), and a turn that emits only a tool call
 *  produces no content or reasoning deltas at all — so `agent-stream` never fires and the longest span on a
 *  local box would stay invisible. `ts` is when the call started; a later event for the same `step`
 *  supersedes the earlier one. Cleared when the step lands. */
export interface DebugAgentTurn extends DebugBase { kind: "agent-turn"; step: number; localStep?: number; phases?: GenPhase[]; }

/** One tool a page offered a run (`ml.offerTools`): the fields the run keeps, the page's own words. */
export interface DebugOfferedTool {
    name: string;
    description?: string;
    summary?: string;
    parameters?: JsonSchema;
    capabilities?: string[];
}

/** The tools a page offered a run the person started on it, and the origin of the document that offered them. Page text
 *  throughout `tools`, with registered secrets replaced: draw it as data, never as markup. */
export interface DebugPageTools {
    origin: string;
    tools: DebugOfferedTool[];
}

/** ml.agent runs: a run-start, one event per step (a thought OR a tool call +
 *  result), then a result. `elements` is a COUNT — real DOM nodes can't cross the
 *  window bus (they reach the console via onStep instead).
 *
 *  `pageUrl`/`pageTitle` are where the run STARTED. Recorded because "which page" is close to a primary
 *  key when comparing runs, and was otherwise recoverable only by regexing it back out of the system
 *  prompt — prose, and only present when `env` was on. A run that navigates ends somewhere else. */
export interface DebugAgentStart extends DebugBase { kind: "agent"; /** what the page offered this run, as a session keeps it; only the worker writes it, and only when there was an offer */ pageTools?: DebugPageTools; task: string; images?: string[]; /** how the task is shown when it is not what the person typed (contract-run.ts) */ display?: import("./contract-run").PromptDisplay; model: string | null; maxSteps: number; config: DebugAgentConfig; resumed?: boolean; pageUrl?: string; pageTitle?: string; }

/** Where a nested ask stands. `unattended`: the run had nobody to ask, so it was refused at once; `timeout`: nobody
 *  answered in time; `ended`: the run's turn ended while it waited; `limit`: the step had already asked too often; `moved`: its cell detached while it waited, and the
 *  same ask (same id) went on waiting as its task's.
 *  @unstable INTERNAL, and reachable from the published JSON export — a newer runtime may add a state, which a reader
 *  shows as "Ended." with no buttons; the generated `docs/spec/export.schema.json` marks it open rather than pinning it.
 *  Adding to it is NOT a breaking export change. */
export type AskState = "pending" | "allowed" | "denied" | "cancelled" | "timeout" | "unattended" | "ended" | "limit" | "moved";

/** One name an earlier `exec` of the run left that a script uses. */
export interface UsedName {
    name: string;
    /** The session-wide number of the step that last wrote it (`AgentStep.seq`); null when it is not known. */
    step: number | null;
}

/** Why a call asks: a policy that used to cover it is gone, or a Python cell is outside the read-only dialect or in a run
 *  with auto-approval of Python off. `line` for
 *  the approval card, `detail` the sentence the model read in the tool result (so the tooltip and the export show what
 *  the model saw). */
export interface AskWhy {
    line: string;
    detail: string;
    /** Why it asks, as a slug: why the policy is gone (`archived`, `removed`, `narrowed`), `outside-dialect`, `ask-policy`
     *  (an `ask` policy matched, and the card offers no "remember"), `nav-only` (a read of an origin a policy lets the run go
     *  to, not read), `start-left` (a read of the start origin once the tab has left it), or `reveals` (a call whose program shows other
     *  processes and is not in `shellRevealsAllow`, and would otherwise run unasked), `sandbox-marked` (a python_exec
     *  cell not tried inside the dialect because an earlier cell ran outside it in the same worker), `auto-approval-off` (a
     *  python_exec cell of a run with auto-approval of Python off, where every cell asks), or `broken-policy` (a
     *  `deny` or an `ask` policy would not run, so the call asks and the card offers no "remember" but an edit of that policy). */
    cause: string;
    /** The gone policy's label, or for `ask-policy` the policy that asks; absent when no policy is involved. */
    policy?: string;
    /** `broken-policy` only: the id of the policy that would not run, for the card's "Edit policy". */
    policyId?: string;
    /** `reveals` only: the program "Always allow" adds to `shellRevealsAllow`, the manifest's `program`. */
    program?: string;
    /** `outside-dialect` and `auto-approval-off` only: an earlier cell of the run ran with the JavaScript bridges lifted, so this cell's namespace
     *  can hold what it took (the card shows `JS_BRIDGE_KEPT_LINE`). */
    bridged?: true;
    /** `outside-dialect` only: where the refused code is, from the refusal itself. Absent when it has no place in the cell or none is known. */
    at?: RefusedAt;
}

/** Where a dialect refusal stands in a cell (docs/spec/CELL_FACTS.md, "Where the refusal is"), counted as {@link AskSite}: lines
 *  from 1, columns from 0 in UTF-16 units, the end exclusive, in the cell's own text as the model wrote it. `col`, `endLine`
 *  and `endCol` come all three or not at all. Set by the checker or evaluator that refused, never by the cell or a page, and
 *  checked by the run's loop in the worker (`whyOfCall`, src/refused-at.ts) and again where it is read (`refusedAtOf`).
 *  No decision reads it. */
export interface RefusedAt { line: number; col?: number; endLine?: number; endCol?: number }

/** The ask a run raises when its tab arrives on a page an `ask` policy asks about (src/sw/nav-arrival.ts): Approve lets
 *  the run act on the page, Deny takes the tab back. */
export const ARRIVAL_ASK = "arrival";
/** The ask a run raises when its tab arrives on a page a `deny` policy denies: its two answers are Go back (allowed) and
 *  End run (denied). */
export const ARRIVAL_DENIED = "arrival-denied";

/** Where in a cell's code a call that asks was made: the exact expression, so a surface can show where the cell paused
 *  (a debugger's arrow, the line tinted, the expression boxed). Lines are 1-based and columns 0-based UTF-16 units, in the
 *  cell's OWN text as the model wrote it (a Python cell's prefix and indent are not in them); the end is exclusive. Set by
 *  the runtime that runs the cell, never by the cell. A DISPLAY HINT: no decision, gate or policy reads it, no model reads
 *  it, and neither export carries it. Checked by `askSiteOf` (src/ask-site.ts) wherever it crosses, and the worker keeps it only when its span, in the code it holds for the step, is a call of the member that asks by its written name (`askSiteIn`); an alias, a comment, a string or another call drops it. RESIDUAL: with two calls of the same member in one cell, the cell can still point at the other one; the card's arguments are what the person approves, the marks only show where. LIMIT: lines are split on `\n`, so a cell whose text contains `\r` or `\x0c` (which Python also counts as line ends) may have its marks placed wrong. */
export interface AskSite { line: number; col: number; endLine: number; endCol: number }

/** What ended a task ask first, as its `ended` record says ({@link StepAsk.taskEnd}).
 *  @unstable INTERNAL, and reachable from the published JSON export — a newer runtime may add a value, which a reader
 *  shows as "Ended."; the generated `docs/spec/export.schema.json` marks it open rather than pinning it. Adding to it is
 *  NOT a breaking export change. */
export type TaskAskEnd = "finished" | "cancelled" | "run-ended" | "page-left" | "restart" | "ask-lost";

/** One nested ask as a step event carries it (docs/spec/ML_WIRE.md, "Per-call asking"). Plain data: every surface draws
 *  it, both exports record it, and its `facts` are the policy's `c` for the call. */
export interface StepAsk {
    id: string;
    /** What kind of call (`sh`), which picks how a surface draws `facts`; an unknown kind is drawn as its facts. */
    kind: string;
    /** The policy's `c` for the call, built in the worker from what it resolved, never from what a script or page said. */
    facts: Record<string, unknown>;
    state: AskState;
    /** Why the call asks when a policy that used to allow it is gone; text only, as on a gate's step. */
    why?: AskWhy;
    raisedAt: number;
    answeredAt?: number;
    /** The person's note on a denial, or why the ask ended without them. */
    note?: string;
    /** The run routes approvals to the external channel only: surfaces show the ask without buttons. */
    external?: true;
    /** What an allowed call reported once it ran, as its consumer recorded it (`sh`: the sandbox applied and the
     *  protected names that changed during it, `ShOutcome`); absent until it ran, or when it reported nothing. */
    outcome?: Record<string, unknown>;
    /** Only on an ask a DETACHED task raised: which task, the step it was detached from (`seq` the offset seq the ask is
     *  keyed and answered under, `${runId}:${seq}#${id}`; `step` the cumulative one, the reveal key; `localStep` the
     *  per-turn number shown), and when it was detached (epoch ms). `seq` is absent on an ask stored before it. */
    task?: { id: string; seq?: number; step: number; localStep: number; detachedAt: number };
    /** Answered with "Deny the rest": `state` is `denied`, and the task's later calls that would ask are refused. */
    rest?: true;
    /** A task ask refused WITHOUT a card, settled when it was raised: by the task's `on_ask` "refuse", by an earlier
     *  Deny the rest, or for a limit: past the task's own ask limit, or with the run's most task asks already waiting.
     *  `state` is `denied` and `note` the reason the cell received. */
    refused?: "option" | "rest" | "limit";
    /** Only on a task's ONE closing record past its ask limit: how many of its calls were refused past it, this
     *  record standing for all of them. */
    refusedCount?: number;
    /** Only on a task ask: when it settles "nobody answered in time" (epoch ms), the call's arrival plus the wait. Set
     *  once by the worker, for the card and the export; the model never reads it. */
    expiresAt?: number;
    /** Only with `state` "ended" on a task ask: what ended it first. `finished`, `cancelled`, `run-ended`: the task
     *  ended; `page-left`: the run's page changed and the task, bound to the old page, was cancelled (confirmed or not);
     *  `restart`: the task did not survive a worker restart; `ask-lost`: the task survived and only the ask was lost. */
    taskEnd?: TaskAskEnd;
    /** Set when a policy added or changed while the ask waited answered it (`state` "allowed" or "denied"): the policy's
     *  label as stored, kept through the same scrub as `note`. Only the worker sets it, from its own re-judge; drawn on the
     *  card and recorded in both exports; the call's outcome (`AskOutcome`) says only that a policy answered,
     *  never which. */
    by?: { policy: string };
    /** Where in the step's code the call was made, while the ask waits; absent when the runtime could not tell (JavaScript
     *  cells, a call made from a frame that is not the cell's). DISPLAY ONLY ({@link AskSite}). Drawn, for a python_exec
     *  cell, by the sidebar's step card and the chat page (one shared component); the phone app ignores it for now, though the
     *  event crosses the hub with it. */
    site?: AskSite;
    /** What the cell's sandbox reported, at the call, of the variables the call's arguments use: masked, then cut, by the
     *  worker, at most six, only beside a `site`, and never in a run privacy mode covers. DISPLAY ONLY, and the cell's own
     *  claim: `facts` is what is approved. Never in anything the model reads. Drawn after the call's last line while the
     *  ask waits; the Markdown export labels them "values the code reported at the call, not shown to the model". */
    values?: { name: string; text: string }[];
    /** Where the cell is stopped now, while the ask waits: the `await` it waits at, or the call itself when it waits in
     *  place. The newest position the cell's sandbox reported, held by the worker to the code it recorded
     *  (`stoppedSiteIn`); null when the cell is running or it could not be told, absent from a sandbox that does not say.
     *  DISPLAY ONLY, like `site`; gone once the ask is answered, and in neither export nor anything a page or the model reads. */
    at?: AskSite | null;
}

/** ONE step of an agent run: a thought, or a tool call together with its result. One event, not three -- the
 *  phases inside it are how the event lane draws where the time went, and splitting them is the arithmetic
 *  that comes out wrong in three places every time. */
export interface DebugAgentStep extends DebugBase {
    kind: "agent-step"; step: number;
    /** The PER-TURN step number (1-based, resets each run()), for the "STEP x/maxSteps" display — `step`
     *  is offset cumulatively across turns so the sidebar's turn groups don't collide, but maxSteps is a
     *  per-turn budget, so the pill must show this local count (turn 2 starts at 1/N again, not 18/20). */
    localStep?: number;
    /** How long the tool itself RAN, in ms — measured around the dispatch, so it excludes the approval gate
     *  (a human deciding is not the tool being slow). Absent when nothing was executed: a denial, a
     *  doomed-action skip, or a step that only carried a thought. */
    toolMs?: number;
    /** How long the approval gate was OPEN, in ms — a human deciding, which is the step's wall time but not
     *  the machine's work. Absent when nothing was gated (auto-approved, read-only, denied without a prompt). */
    approveMs?: number;
    /** PLUMBING: the gap between the model call returning and the tool starting, in ms — parsing the call,
     *  validating its arguments, building the context, the hop to the page on a delegated run. Excludes the
     *  approval gate, which is `approveMs` and its own phase; counting it here would draw the same seconds
     *  twice. It exists because the timeline reconstructs a block's start by subtracting the parts it knows
     *  about, so an unmeasured part does not merely go unlabelled — it shifts the whole block later than the
     *  work happened, against an axis shared with the memory trace. */
    dispatchMs?: number;
    /** A REMOTE executor's own measurement, when the tool ran somewhere else. `toolMs` above is OUR wall
     *  clock around the whole dispatch, so it contains the network and the far end's overhead too; this is
     *  what lets the timeline draw those apart instead of charging the difference to the tool. */
    remoteMs?: RemoteTiming;
    /** The `ml.sh` calls this step made, in the order they finished. Absent when it made none. */
    shCalls?: ShCallSpan[];
    /** The `ml.sh` calls of this step a policy refused, in the order they were refused. Absent when there were none. */
    shRefused?: ShPolicyRefusal[];
    /** How many more were refused than `shRefused` lists. Absent when it lists them all. */
    shRefusedMore?: number;
    /** What the cell did (exec / python_exec), recorded by the worker; never model-facing (docs/spec/CELL_FACTS.md). */
    cell?: CellFacts;
    /** Which names a python_exec cell set (docs/spec/CELL_FACTS.md, "The names a cell set"), checked by the worker; never
     *  model-facing. A cell that detached gets them by {@link DebugAgentStepNames} instead. Absent means unknown. */
    names?: import("../session/step-names").StepNames;
    /** A monotonic id per TOOL-call step in a run, so the sidebar can correlate the in-flight START
     *  (pending: true, no result yet) with the completed DONE and patch the row in place. Thoughts
     *  have no seq. `pending` marks the START (render "running…" until the DONE arrives). */
    seq?: number; pending?: boolean;
    /** The result was written by the RESUME, not by the tool: the call was in flight when the run stopped (an eviction, a
     *  restart), and `result` is the line the model was given in its place (`CUT_RESULT`, cut-call.ts). The call may or may
     *  not have taken effect. Absent on every other step, and on every event older code wrote. */
    resumeResult?: true;
    /** The calls of the cut reply that never started, by tool name, in order: no result, and left out of what the model
     *  was sent after the resume (docs/dev/architecture.md, "The cut call"). On the resume's step for the cut, or on a
     *  step of its own (no `seq`) when no call was in flight. */
    neverStarted?: string[];
    /** In a CHAT session, the chat turn this tool call belongs to: that turn's `chat` event `id`. A step there carries
     *  `step` and `seq` as the session's count of tool calls (SESSION_CONTRACT.md, "Session events"). Absent in an
     *  agent run. */
    turn?: string;
    /** Design A:a pending step whose background-hosted tool is BLOCKED on the human gate. The sidebar
     *  renders approve/deny controls (instead of "running…") and posts the decision back via SET_APPROVAL. */
    awaitingApproval?: boolean;
    /** A gate a hub sent as the stub (`omitted: "all"`, fit-event.ts) in place of `awaitingApproval`: its arguments are
     *  not here, so it is answered on the computer, and a client draws no buttons for it. */
    approvalOnComputer?: true;
    /** `thought` = the assistant's user-facing PROSE (content); `reasoning` = its separate thinking
     *  channel (reasoning_content / message.thinking), rendered as a collapsible "think" section. */
    thought?: string; reasoning?: string | null; tool?: string; arguments?: Record<string, unknown>; result?: string;
    /** What the model ACTUALLY saw as the tool result when it differs from `result` — i.e. `result` PLUS an
     *  appended `@tool:<id>` token line. Kept so the log's raw view stays complete (the AGENTS raw-view rule);
     *  the pretty Out shows `result`, a collapsed "raw · as the model saw it" shows this. */
    modelResult?: string;
    /** Where the worker's scrub cut a registered secret out of `result` (and so of `modelResult`, which only appends):
     *  `[start, name]`, `start` in UTF-16 code units of `result`. Only the worker writes it; a page's event has it removed
     *  (event-admission.ts). A view draws a pill only here (SECRET_HANDLES.md, "Where the scrub cut"). */
    redactions?: import("../secret-registry").RedactionCut[];
    /** How many registered values the worker's scrub took out of what crossed into the step's SCRIPT (an `ml.sh` stream's
     *  head, an `ml.sh.read`), per name: no position, since the script decided what reached `result`. The view draws one
     *  line of names beside the output, never in its text. Same trust as `redactions` (SECRET_HANDLES.md, "Where no
     *  position can be carried"). */
    strippedInside?: Record<string, number>;
    /** The person's rows of what a python_exec cell changed under `/files/agent/` (step-edits.ts; FILE_ATTACHMENTS.md, "A
     *  cell's edits as diffs"), cut once when the step is stored. Only the worker writes it; a page's event has it removed
     *  (event-admission.ts), a hub's wire and a page's dump never carry it, and no model reads it. */
    edits?: import("../session/step-edits").StepEdits;
    /** The views this step compiled (`compile_view`, or `ml.view.compile` in its cell): written by the worker's run host
     *  only, removed from a page's events (event-admission.ts), and drawn by a `| view:` embed only when the id is what
     *  `viewId` mints from the record (docs/spec/PROVENANCE_TEMPLATES.md, "State"). */
    views?: import("./contract-view").ViewRecord[];
    /** The text a `| view:` embed over this step draws against, where the result's own text is not it: a fetched JSON body
     *  without its "Fetched" line, a piped dereference's reduction without its header (ToolResult.viewCopy). Written by
     *  the loop, scrubbed as the Out render is. */
    viewCopy?: string;
    /** A fetched JSON whole's length past the panel's copy (`UI_OUT_CAP`), so a view over it is too large to draw. */
    viewCopyChars?: number;
    /** LIVE partial output streamed by the tool as it runs (`ctx.stream` — console.log / print), for the
     *  in-flight Jupyter-style Out. A delta emit carries ONLY `{ step, seq, streamOutput }` (no `tool`) so the
     *  reducer patches it additively onto the pending row; the DONE (with `result`) supersedes it. */
    streamOutput?: string;
    /** When each streamed chunk was PRODUCED, as `[offsetInStreamOutput, epochMs]` marks — supplied by the
     *  executor (see ToolContext.stream), never inferred here. The UI reads the mark at or before a line's
     *  offset to show its time; absent → no timestamps to show (a non-streamed result has none). */
    streamMarks?: [number, number][];
    /** Stop landed while this call ran and its result was not waited for. A survey was ended; any other call may still be
     *  running. `streamOutput` then holds the kept part of what it had printed, which the person saw and the model was not given. */
    stoppedMidCall?: true;
    /** the `@tool:<id>` this step was MINTED (opt-in `token:true` on a citable call). The answer renderer matches
     *  it EXACTLY to resolve a `[label](@tool:<id>)` citation — no re-derivation, so it can't drift. */
    token?: string;
    elements?: number;
    /** rich render for the In slot (the call) — else the raw args */
    renderIn?: RenderDescriptor;
    /** rich render for the Out slot (the result) — else the raw result */
    renderOut?: RenderDescriptor;
    /** what this tool fed into the model's context (locate's snap-inject) — the sidebar + export show a
     *  "sent to the model" section (the crop / description + why) */
    feedback?: ToolFeedback;
    /** A picture that came with this step is left out, and why: not a format a transcript draws ("type"), or too large ("size"). */
    imageRefused?: "type" | "size";
    /** JSON-Schema mismatches between the args and the tool's parameters */
    argIssues?: string[];
    /** How an approval-gated tool call was decided (undefined for tools that don't
     *  require approval). The sidebar renders it as a green/red provenance badge —
     *  and it's the slot a future interactive-approval control resolves into.
     *  `refused`: the call did not run and no person's Deny decided it. `denied`: a person's or the approvals
     *  channel's answer. */
    approval?: "readonly" | "sandbox" | "same-origin" | "consented" | "self-source" | "user" | "denied" | "refused" | "skipped" | "cancelled";
    /** button #3: the persistable egress grants this call would establish (its `ml.fetch` literal URLs),
     *  extracted background-side. Present on a pending approval step when there's ≥1 — the surface showing it then
     *  offer an "Approve + remember" control and unfurl exactly this list (what's shown IS what persists). */
    grants?: PersistGrant[];
    /** On a pending approval step: why this call asks when a policy that used to allow it is gone (archived, removed,
     *  edited). Text for the card; it never changed the decision. */
    askWhy?: AskWhy;
    /** On an `exec` step: the names earlier execs left that the script uses or deletes, each with the step that had last
     *  written it before this one ran. The worker's own word; not shown on the approval card. */
    usesNames?: UsedName[];
    /** NESTED ASKS: calls made from inside this step while it ran that needed the person (an `ml.sh` from an approved
     *  exec), each answered like a gate under `${runId}:${seq}#${id}` (src/sw/sw-asks.ts). Every event of the step
     *  from the first ask on carries the whole list, its history included, so the DONE keeps what was asked. */
    asks?: StepAsk[];
    /** transparency: prior grants this step REUSED (so it auto-ran without a prompt) — a cached `ml.fetch`
     *  URL a read-only `exec` re-read, an already-approved Google Sheet a `python_exec` reused. The sidebar
     *  shows a collapsed "reused a grant you approved" note in the In area, so a no-prompt run explains itself. */
    reused?: ReusedGrant[];
    /** Token counts for this step's driver call, when the server reports them. Each
     *  step re-sends the full growing history, so the LATEST step's usage is the run's
     *  current context occupancy (not a sum across steps — see TokenUsage). */
    usage?: TokenUsage | null;
    /** Running tally (this turn) of tokens spent by DELEGATED vision sub-calls — the auto-wired
     *  look/locate/verify make their own ml.chat() calls the loop never sees. Separate SPEND, not
     *  context occupancy (a different context, gone after the call). Shown beside the UI usage bar. */
    subUsage?: SubcallUsage;
}

/** Delegated-sub-call token tally (look/locate/verify's own vision calls). See DebugAgentStep.subUsage.
 *  `byModel` breaks the aggregate down per vision model, for chat_metadata's "which model cost what". */
export interface SubcallUsageByModel { model: string; prompt: number; completion: number; calls: number; }

/** ONE delegated sub-call: a vision reader, or (when it lands) a background embedding. `ts` is when it
 *  FINISHED and `ms` how long it took, so it can be drawn as a span nested under the step that spawned it —
 *  a total tells you what the reader cost, but not when, or inside which step. */
export interface SubcallRecord { model: string; ts: number; ms: number; prompt: number; completion: number;
    /** What spend needs beyond the counts, as the call's own usage carried it (`TokenUsage`): the server's numbers
     *  verbatim, the price snapshot and the electricity price. Absent where the call reported none. */
    raw?: import("./contract-chat").TokenUsage["raw"];
    prices?: import("./contract-chat").TokenUsage["prices"];
    electricity?: import("./contract-chat").TokenUsage["electricity"]; }

/** What a run spent on model calls it made on its own behalf (a delegated look, locate or verify), totalled,
 *  and optionally broken down by model and by individual call. Separate from the run's own usage because the
 *  loop never sees these turns, so nothing else can add them up. */
export interface SubcallUsage { prompt: number; completion: number; calls: number; byModel?: SubcallUsageByModel[];
    /** The individual calls behind `byModel`. Named `calls_` because `calls` is already the COUNT. */
    calls_?: SubcallRecord[]; }

/** What one tool call's own model calls have spent, counted for that call alone. */
export interface CallSpend {
    /** Count one model call of it. */
    count(one: SubcallRecord): void;
    /** What it has spent so far; undefined when it made no model call. */
    total(): SubcallUsage | undefined;
}

/** An agent run ENDED, and how: an answer, the step cap, a cancel, or an error. Every run emits exactly one,
 *  which is what lets a reader tell a finished run from one whose page went away. */
export interface DebugAgentResult extends DebugBase { kind: "agent-result"; summary: string; steps: number; hitCap: boolean; cancelled?: boolean; error?: string | null; answerMedia?: AnswerMedia[];
    /** The refusal the page that started this turn was given in place of its answer, when it might no longer have it as the
     *  turn ended (sw-answer-gate.ts). The worker writes it, and that page may write no end of its own for the turn. */
    withheld?: string;
    /** the curated answer SET resolved to markdown (AgentResult.answer) — the card renders it when it carries a
     *  `@tool:` citation (a designated tool output, e.g. a table/image), which the plain summary can't show. */
    answer?: string; }

/** A handle raised the step cap mid-run (a.maxSteps = N) — every surface showing the run updates its
 *  "STEP x/N" display. */
export interface DebugAgentCap extends DebugBase { kind: "agent-cap"; maxSteps: number; }

/** The run's sub-call spend, when a call's own model calls were counted after its step was reported: past its turn's
 *  end, or by a call that had detached. The worker writes it,
 *  with the whole total and never the part that was added, so the same event twice changes nothing. Folded onto the run's
 *  last step, where every surface and both exports read the total. */
export interface DebugAgentSpend extends DebugBase { kind: "agent-spend"; subUsage: SubcallUsage; }

/** The worker's record of what a page-built run sends the model: the system prompt and tools after its own rewrite (a
 *  tool named like a builtin gets the extension's texts), which the page's `agent` start event cannot know. Folded over
 *  the session's `agentConfig`, so the tool cards and both exports carry what the model saw. */
export interface DebugAgentConfigWire extends DebugBase {
    kind: "agent-config"; config: Pick<DebugAgentConfig, "system" | "tools">;
    /** The first user message as the worker sent it (the page context in front, a page's turn marked as the page's), when it
     *  differs from the task the page announced. The session keeps the page's text as what was typed. */
    task?: string;
}

/** A handle inserted a user message into a RUNNING loop (a.say(text)) — shown immediately (pending), even
 *  though the model only sees it at the next step boundary. */
export interface DebugAgentSay extends DebugBase { kind: "agent-say"; text: string; images?: string[]; sayId?: string; /** how `text` is shown when it is not what the person typed */ display?: import("./contract-run").PromptDisplay; }

/** The agent's loop DRAINED a queued steer at a step boundary — flips the bubble's "seen" indicator.
 *  Keyed by `sayId` to the originating `agent-say`; may arrive before OR after it (cross-page replay
 *  reorders), so the reducer converges either way. */
export interface DebugAgentSaySeen extends DebugBase { kind: "agent-say-seen"; sayId: string; }

/**
 * A saved session picked up again on a different page (`session.resume`). The FIRST event of the new turn, and a
 * fact about the session rather than something anybody said: the log draws it as a divider, and the model is told
 * the same thing in its own transcript, because everything in its context describes the old page.
 *
 * It is SESSION-level rather than chat- or agent-level, and it is the only kind that is: a chat and a run resume
 * for the same reasons and lose the same things. That is also why it never creates a session — a note about a
 * session nobody holds is not a session, and the index refuses it.
 */
export interface DebugSessionResumed extends DebugBase {
    kind: "session-resumed";
    /** the page it is resuming ON; absent for a resume with NO tab (TABLESS_RUN.md, "Resuming with no page") */
    url?: string;
    /** the page it last ran on, when that is known */
    fromUrl?: string;
    /** how long it had been idle, in ms, so a reader sees "after two days" rather than doing arithmetic */
    afterMs: number;
    /** what did not survive, in words a person reads (the divider, the exports; never sent to the model): "the page's state object", "cached fetches",
     *  "tools a page script defined", "approval grants". Never empty — something is always dropped. */
    dropped: string[];
    /** The run's policies the session carried across the resume, by label (sw-policies.ts). Absent when none. */
    kept?: string[];
    /** What the run's Python namespace kept (TABLESS_RUN.md, "As built, part 6"). Absent when the run does not offer
     *  `python_exec` or never called it, or the event was written by older code: never "nothing kept". */
    python?: SessionResumedPython;
    /** Resumed with no tab because the tab it ran on, still open, shows another page. That page is never named. */
    tabMoved?: true;
}

/**
 * A resumed run's Python namespace, as the resume divider says it: `kept`, held in the offscreen document (`count` of
 * names, absent when not reported); `reset`, not held, with the session's stored drop record (its names scrubbed, at
 * most 50, `total` counting all); `gone`, not held, with no record of why, for a run that called `python_exec`
 * (`at`, of a session archived with no record: what tells the loss as told, never a time to show).
 */
export type SessionResumedPython =
    | { kept: { count?: number } }
    | { reset: { at: number; reason: string; names?: string[]; total?: number } }
    | { gone: true; at?: number };

/**
 * What the divider and the exports say of a resume with NO tab, and why when it was not that the tab closed.
 * @param r the resume
 * @returns the line, naming no page
 */
export const noTabResumeText = (r: { tabMoved?: boolean }): string =>
    r.tabMoved ? "resumed with no tab: its tab is now on another page" : "resumed with no tab";

/** The event stream injected.js emits over window.postMessage for the sidebar.
 *
 *  Every event the debug stream carries about a session: a chat's turns, an agent run's lifecycle and live previews. */
export type MlDebugEvent = DebugChatStart | DebugChatResult | DebugChatError | DebugChatStream
    | DebugAgentStart | DebugAgentStep | DebugAgentResult | DebugAgentCap | DebugAgentConfigWire | DebugAgentSay | DebugAgentSaySeen | DebugAgentStream | DebugAgentTurn
    | DebugSessionResumed;

/** A site asks the person to start, widen or keep driving its agent (docs/spec/SITE_ACCESS_SLICE3.md 1.1): the start
 *  card. Worker-only: a page may never write it (event-admission.ts `WORKER_ONLY_KINDS`). */
export interface DebugStartAsk extends DebugBase { kind: "agent-start-ask"; ask: StartAsk; }

/** A start ask was answered, or will never be: the card clears, or shows "expired". */
export interface DebugStartDecided extends DebugBase { kind: "agent-start-decided"; requestId: string; outcome: "allowed" | "denied" | "expired"; }

/** This run was started by a site (`site` is its origin): its page-sent turns carry that name, and its tool gates take no
 *  focus and no Enter shortcut of their own (Q15). */
export interface DebugAgentSite extends DebugBase { kind: "agent-site"; site: string; }

/** This run was started by the PERSON (built by the worker): its tool gates may take the card's focus and Enter. */
export interface DebugAgentPerson extends DebugBase { kind: "agent-person"; }

/** The site ended its turn waiting for the person (Q2b): the reply box opens under its prompt, labelled as the site's. */
export interface DebugAgentWait extends DebugBase { kind: "agent-wait"; prompt: string; site: string; }

/** A page-sent turn of a site's run, shown with the site's name (Q2a). */
export interface DebugAgentSiteSay extends DebugBase { kind: "agent-site-say"; text: string; site: string; sayId?: string; }

/** A detached call's result, as the run inbox carried it to the model (docs/spec/ASYNC_CALLS.md, mode 1): a user-role
 *  message no one typed, drawn as the task's and never as the person's. Worker-only: a page may never write it. */
export interface DebugAgentTaskSay extends DebugBase {
    kind: "agent-task-say"; text: string; task: string;
    /** How it ended, how long it ran (ms) and its exit code (null when not known), for the calm view's short line. */
    status: "running" | "done" | "failed" | "cancelled" | "orphaned"; ms: number; code: number | null;
    /** The picture the model was given with `text`, as it was given: a raster `data:image` URL (`rasterDataUrl`,
     *  raster.ts). Absent when the model was given none, or one that is not a raster data URL. Set by the worker only. */
    image?: string;
    /** A picture came with the result and is left out, and why the check refused it (`rasterRefusal`, raster.ts): not a
     *  picture format a transcript draws, or too large. Never beside `image`. Set by the worker only. */
    imageRefused?: "type" | "size";
}

/** The sources of a line the worker says to a run's model (`agent-notice-say`): a closed set. "files": files the run was
 *  writing that were discarded unsaved (sw-files-lost.ts). A new member is a decision of its own, not a string to add. */
export const NOTICE_SOURCES = ["files"] as const;

/** A line the worker said to the run's model, as the run inbox carried it (no one's message): `text` is exactly what the
 *  model read, already masked and quoted, and nothing else of what it names rides along. Worker-only: a page may never
 *  write it. */
export interface DebugAgentNoticeSay extends DebugBase { kind: "agent-notice-say"; text: string; source: (typeof NOTICE_SOURCES)[number]; }

/** A run's background tasks as a list or a card marks them: `running` are detached calls still running, `waiting` are
 *  ended ones whose result no turn has read yet. `noTab` is set when the run has no open tab to start a turn on, so a
 *  result waits until the person brings the session to one; it may stand alone, with both counts 0, for a run that never
 *  had a task. `releaseAt` is set only while a release deadline is set. Present when `backgroundOf` says so, else absent. */
export type TaskBackground = {
    running: number; waiting: number; noTab?: true;
    /** Of `waiting`, how many ended by the person's own Stop from the task list (`personStopped`): never more than
     *  `waiting`, absent when 0. Not news to the person, so a notification counts `waiting - stopped`; the card's mark
     *  and the model read `waiting` as it is. A runtime that predates it sends none, read as 0. */
    stopped?: number;
    /** When the run's release deadline falls (epoch ms); absent while none is set. */
    releaseAt?: number;
};

/**
 * THE one presence rule for `TaskBackground`: what a row, a setter or a card holds is this function's answer. Undefined when
 * nothing is true (both counts 0, no `noTab`, no `releaseAt`); otherwise a normalised copy with only the true fields,
 * `stopped` clamped to `waiting`.
 * @param b a candidate marker, or null or undefined for none
 * @returns the marker to carry, or undefined for no field
 */
export function backgroundOf(b: TaskBackground | null | undefined): TaskBackground | undefined {
    if (!b) return undefined;
    const count = (n: unknown) => (typeof n === "number" && n > 0 ? Math.floor(n) : 0);
    const running = count(b.running), waiting = count(b.waiting);
    const releaseAt = typeof b.releaseAt === "number" && Number.isFinite(b.releaseAt) ? b.releaseAt : undefined;
    if (running + waiting === 0 && !b.noTab && releaseAt === undefined) return undefined;
    const stopped = Math.min(count(b.stopped), waiting);
    return { running, waiting, ...(stopped ? { stopped } : {}), ...(b.noTab ? { noTab: true as const } : {}), ...(releaseAt !== undefined ? { releaseAt } : {}) };
}

/** A run's background-task counts changed (`null`: it has none now), for the card's mark. Worker-only: a page that could
 *  write one would put a task on a run that has none. A live notice: not kept in the session index or the exports. */
export interface DebugAgentTasks extends DebugBase { kind: "agent-tasks"; background: TaskBackground | null; }

/** One state of a detached task's ask (ASYNC_CALLS.md, "Where a task ask is stored"): each state is its own event, and the latest for an `ask.id` stands. Worker-only: a page that could write one could draw a card the worker never raised, or show a task's ask answered when the person never answered it. */
export interface DebugAgentTaskAsk extends DebugBase { kind: "agent-task-ask"; ask: StepAsk & { task: NonNullable<StepAsk["task"]> } }

/** Whether the session's last turn ended on a page crash on this surface's tab (`SessionSummary.crashed`), for the line
 *  and the Reload under its answer: `crashed: true` names the tab, `false` clears it (the next turn, a move, a load
 *  commit). Worker-only, through the DevTools and side-panel feed alone: never a page's window, the session index or the
 *  exports. Sent again from the summary on each feed's init, since it is not kept. */
export interface DebugAgentCrashed extends DebugBase { kind: "agent-crashed"; crashed: boolean; tabId?: number; }

/** Which names a detached python_exec cell set, for the finished step with this `seq` and once: its result comes after the
 *  step is final. Worker-only, as a step's own `names` are. It adds no step and changes nothing else of one. */
export interface DebugAgentStepNames extends DebugBase { kind: "agent-step-names"; step: number; names: import("../session/step-names").StepNames; }

/** One quiet line in a run's step list, written by the worker: a start a page this run opened asked for (Q17). */
export interface DebugAgentNote extends DebugBase { kind: "agent-note"; text: string; site?: string; }

/** The views a DETACHED call compiled, for the step it was made in (`seq`), sent once when its task ends: that step was
 *  answered at the detach, so its own event could not carry them. Added to the step, never a step of its own. Worker-only: a
 *  page that could write one could have its own text drawn with the copied-value mark. */
export interface DebugAgentStepViews extends DebugBase { kind: "agent-step-views"; seq: number; views: import("./contract-view").ViewRecord[]; }

/** The events only the worker writes about a run: a site's agent (its start card, outcome, mark, turns, wait and notes)
 *  a detached call's result, a detached task's ask, a line the worker said to the model and a late sub-call total. Kept out of `MlDebugEvent`,
 *  since a page may never write one (event-admission.ts). The session index keeps `agent-site`, `agent-site-say`,
 *  `agent-task-say`, `agent-notice-say` and `agent-step-views`, and the exports carry the three says and the views; the rest are live notices for the
 *  surfaces that show the run. */
export type SiteRunEvent = DebugAgentSpend | DebugStartAsk | DebugStartDecided | DebugAgentSite | DebugAgentPerson | DebugAgentWait | DebugAgentSiteSay | DebugAgentTaskSay | DebugAgentNoticeSay | DebugAgentTasks | DebugAgentTaskAsk | DebugAgentStepNames | DebugAgentNote | DebugAgentCrashed | DebugAgentStepViews;

/** Window-bus envelopes between the core (main world) and the sidebar. */
export interface MlDebugMessage { __mlDebug: MlDebugEvent; }

/** The sidebar app saying it has mounted and will now receive events live. Until it does, the core BUFFERS
 *  rather than dropping, so a run started before the panel opened is not half-missing from the transcript. */
export interface MlSidebarReady { __mlSidebar: "ready"; }

/** One background task as the task list draws it. Built by the worker from the task table; never from a page.
 *  The worker's feed is sw-task-feed.ts (TASK_LIST); the UI's rules over it are src/chat/task-rows.ts. */
export interface TaskRow {
    /** the task id the model uses ("t3") */
    id: string;
    /** What runs it. The UI maps it to the tool's name: sh → ml.sh, python → python_exec, exec → exec, fetch → fetch. */
    kind: "sh" | "python" | "exec" | "fetch";
    lifetime: "overran" | "background" | "survives";
    /** One line saying what it runs, scrubbed for a page (ruling 134), whitespace collapsed, at most 120 characters with
     *  "…". Model-written: drawn as text, never as markup or a link. Shown in the app's lists, never in a notification. */
    summary: string;
    /** `orphaned`: the cancel was not confirmed, or the worker lost the call. A process the host keeps (5b) is `running`
     *  with lifetime `survives`, never `orphaned`. */
    status: "running" | "done" | "failed" | "cancelled" | "orphaned";
    startedMs: number;
    /** The id of the task this one waits for, while `status` is `running`: nothing of it has run, and `startedMs` is when it
     *  was queued. Absent once it starts or ends. A field rather than a status, so a client that does not know it still
     *  reads the row. */
    queuedBehind?: string;
    /** `session` is the runtime:hash key (split on the LAST ':'). A live session's header reads its title from the session
     *  list; when `gone`, the header uses `title`, the last known title, drawn as text, null if none was known. */
    owner: { session: string; run: string; step: number | null; gone: boolean; title: string | null };
    /** set once ended */
    end?: { ms: number; code: number | null };
    /** its result has not reached the model yet */
    waiting: boolean;
    /** What Stop really does; the UI owns the words. */
    stopCost: "kills-process" | "may-reset-python" | "aborts-request" | "stops-waiting";
}

/** What the person's Stop on one task answers (TASK_CANCEL). `owed`: the client sent `ifQueued` (it skipped the confirm
 *  because its row showed the task queued) and the task had started by the time the worker read it, so nothing was stopped
 *  and the confirm is still to be asked. An older worker never sends it. */
export interface TaskStopAnswer { confirmed: boolean; owed?: "may-reset-python" }

/** What the feed answers: every task the runtime holds, sorted by session then newest start first, and the runtime's clock
 *  when it answered (epoch ms). */
export interface TaskFeed { rows: TaskRow[]; at: number }

/** One task's output as the person's detail reads it (TASK_TAIL): `text` is the last part of a running task's output or an
 *  ended task's stored result, masked as the model's is; null when there is none, and then `absent` is the executor's own
 *  sentence for that (omitted when the executor has none). Model-written text: drawn as text, never as markup. */
export interface TaskTailText {
    status: TaskRow["status"];
    text: string | null;
    absent?: string;
    /** Output before `text` is not in the answer. `text` may be "" with it. */
    earlier?: true;
    /** `[offset in UTF-16 units of text, epoch ms]`, ascending: when what follows was printed. Absent: no times. Read them
     *  through `readMarks` (agent/kept-output.ts). */
    marks?: [number, number][];
    /** Only while the task runs. Opaque: compare it for equality and send it back. */
    rev?: string;
    same?: undefined;
}

/** What TASK_TAIL answers: the task's output, or that nothing changed since the revision the asker sent. */
export type TaskTailAnswer = TaskTailText | { status: TaskRow["status"]; same: true };
