// Design A — the BACKGROUND agent host. Assembles the world-agnostic loop (runAgentLoop, agent-loop.ts)
// with the format-neutral message builders + the TRUSTED auto-approve decision, leaving the truly
// chrome-specific capabilities injected: the model call (background fetchLLM), tool delegation to the
// page (RUN_TOOL_IN_PAGE — run-delegation.ts on the page side), the approval gate (the sidebar), and
// the debug emitter (agent-step fan-out). background.ts provides those; this module is chrome/DOM-free
// so the assembly + message handling unit-test standalone (dist/agent-host.js).
//
// Why the auto-approve lives HERE (trusted) and not in the injected delegateTool: `autoApprovePython`
// is the decision that lets a privileged python_exec SKIP the human gate. It must be made where the
// page can't forge it — the whole point of design A. So the host makes it; the page only ever EXECUTES
// what the host already decided to run.  (exec's read-only fast-path is deliberately NOT here — exec is
// page-context, so a forged "it's read-only" gains nothing the page couldn't already do; it stays a
// page-side concern of the delegated exec path. See principle-adding-a-privileged-tool.)
import type { AuthoredMessage } from "./message-author";
import type { InFlightCall, TryCall } from "./cut-call";
import type { NeutralMessage, ToolCall } from "../contract/contract-chat";
import type { AgentResult, ApprovalDecision, ReusedGrant } from "../contract/contract-agent";
import type { DerefRead } from "../pointers/token-pipe";
import type { PipeLimits } from "../pointers/text-pipe";
import { runAgentLoop, shotTurnMessage } from "./agent-loop";
import type { ToolMeta, AgentLoopDeps, ToolRunResult, LiveOutput } from "./agent-loop";
import { autoApprovePython } from "./auto-approve";
import { firstUserTurn } from "./run-assembly";
import { externalSheetIds } from "../dom/dom";
import { isSelfSourceUrl } from "./self-source";
import { policyRefusal } from "../policy-refusal";
import { BUILD_INFO } from "../build-info.gen";
import { asPerson } from "../fetch-credentials";

/** The run's resolved setup, sent from ml.agent's START_RUN shim. The system prompt is built PAGE-SIDE
 *  (it needs page context + the vision/answer/compute clauses + the toolset), so the background receives
 *  it ready-made; the tools are serializable descriptors only (their run() stays on the page). */
export interface RunAgentConfig {
    task: string;
    systemPrompt: string;
    /** the page's context, at the front of a FRESH run's first user message (`firstUserTurn`); a resume has it already */
    pageContext?: string;
    tools: ToolMeta[];
    model?: string | null;
    think?: boolean | null;
    sampling?: import("../contract/contract-chat").Sampling | null;
    maxSteps?: number;
    autoApprovePython?: boolean;   // the trusted config flag, read background-side
    autoApproveSelfSource?: boolean;       // default on: auto-approve an uncredentialed read of the agent's OWN repo source
    unattended?: boolean;          // headless run: refuse any call that reaches the human gate (see ml.agent's `unattended`)
    toolTokens?: boolean;          // surface `@tool:<id>` on rich tool results (see ml.agent's `toolTokens`)
    stream?: boolean;              // opt-in live streaming: the model's thinking AND each tool's live output (ctx.stream)
    runId?: string;                // the run's hash — seeds the deterministic tool-token ids
    seqBase?: number;              // per-turn seq offset so a multi-turn run mints globally-unique token ids (see AgentLoopOptions.seqBase)
    callUsages?: import("./current-usage").UsageSample[];   // this turn's calls so far, which the loop adds to — see AgentLoopOptions.callUsages
    tokenStore?: import("../pointers/token-pipe").TokenStore;
    labelMatch?: import("../contract").LexicalMetric;   // which lexical metric ranks a near-miss on a pointer label   // the SESSION's `@tool:` pointer store, so pointers span a handle's turns
    renderSite?: () => string | undefined;   // the site the run's tab is on (see AgentLoopOptions.renderSite)
    after?: "human";               // this turn's first request follows a person (a follow-up, Continue, Retry) — see AgentLoopOptions.after
    resumeMessages?: NeutralMessage[];   // RESUME: continue this prior history (+ `task` as a new user turn) instead of a fresh system+task
    origin?: import("../contract/contract-run").PromptOrigin | null;   // where this turn's prompt was typed: stamped on the task's `meta` and what `chat_metadata` reports until a steer says otherwise
    images?: string[];   // native-vision composer attachments (data URLs) → attached to THIS turn's user message. The OCR fallback for a text-only driver already folded into `task` page-side.
}

export interface RunAgentHostDeps {
    // One model turn (background fetchLLM) → a normalized assistant message.
    callModel(
        messages: NeutralMessage[],
        opts: { tools: ToolMeta[]; model?: string | null; think?: boolean | null; sampling?: import("../contract/contract-chat").Sampling | null; step: number; after?: "human" | "tool" },
    ): Promise<{ content?: string | null; tool_calls?: ToolCall[]; usage?: unknown; reasoning?: unknown }>;
    // Delegate a tool call to the page (RUN_TOOL_IN_PAGE) → its serializable result string. Reached for
    // a requiresApproval tool ONLY after the gate — the untrusted execution point.
    // `onStream` (opt-in streaming) is forwarded to the PAGE tool as its ctx.stream, so live output
    // (console.log / print) streams back while the delegated tool runs. Omitted → no live output.
    /** `call.person`: a person approved the call on its card; trusted only where the loop is the worker's own (sw-run-host.ts). */
    delegateTool(name: string, args: Record<string, unknown>, onStream?: (text: string, ts?: number) => void, call?: { seq: number; step: number; person?: boolean; external?: boolean }): Promise<ToolRunResult>;
    /** A step's result as the model may read it (agent-loop.ts `forModel`; sw-scrub.ts takes the config's secrets out). */
    forModel?: AgentLoopDeps["forModel"];
    /** The same crossing for a live output's view and the loop's appended lines (agent-loop.ts `scrubText`). */
    scrubText?: AgentLoopDeps["scrubText"];
    /** The same crossing for the Out render and a pointer's fuller capture (agent-loop.ts `scrubStored`). */
    scrubStored?: AgentLoopDeps["scrubStored"];
    /** What a stopped call had printed, as its step may keep it (agent-loop.ts `keepOutput`). */
    keepOutput?: AgentLoopDeps["keepOutput"];
    /** What an exec or python_exec cell did, once its step is final (agent-loop.ts `cellFacts`). */
    cellFacts?: AgentLoopDeps["cellFacts"];
    /** Which names a python_exec cell set (agent-loop.ts `cellNames`). */
    cellNames?: AgentLoopDeps["cellNames"];
    /** Whether a page call of this turn met a crashed renderer (agent-loop.ts `pageCrashed`). */
    pageCrashed?: AgentLoopDeps["pageCrashed"];
    // Self-introspection (chat_metadata): the run's model + its context window + capability list, from the
    // SW's caches. The loop supplies the token/message counts; this only adds the model facts. Optional.
    chatMeta?(): Promise<{ model: string | null; contextWindow: number | null; capabilities: string[] | null } | null>;
    // This turn's delegated vision sub-call tally (look/locate/verify's own calls) — accumulated background-
    // side from each delegated tool's envelope delta, so chat_metadata reports the real number here too.
    subcallTokens?: AgentLoopDeps["subcallTokens"];
    // Read-only try (exec only): page-delegated attempt via the mediated interpreter. A non-null result
    // means it ran safely (no mutation) → skip the gate. Wired only when autoApproveReadonly is on.
    // `call.firstEffect`: to await before the try's first effect outside itself, so a resume after a cut there says the call may have taken effect.
    tryReadonly?(name: string, args: Record<string, unknown>, live?: LiveOutput, call?: TryCall): Promise<ToolRunResult | null>;
    /** Receives this run's pointer resolver at start, so the host can answer a page-side `ml.dereference`
     *  (the loop, and the store, live here; the tool runs in the page). See background's derefByRun. */
    tokenSink?(resolve: (ref: string, pipe?: string | string[], limits?: PipeLimits, mask?: (v: import("../pointers/token-pipe").TokenValue) => import("../pointers/token-pipe").TokenValue) => DerefRead): void;
    /** Receives the run's context snapshot function (agent-loop.ts `contextSink`), for `ml.current` in a read-only
     *  survey evaluated in the worker (sw-readonly.ts). */
    contextSink?(snapshot: (extra?: import("./current-context").CurrentExtra) => import("./current-context").CurrentSnapshot): void;
    /** Hold a stored value for this run's session (the value store; see AgentLoopOptions.claimValue). */
    claimValue?(key: string): void;
    /** The whole of a stored text this run holds (see AgentLoopOptions.readText). */
    readText?(key: string): Promise<string>;
    /** Masks the text a dereference pipe reads (see AgentLoopOptions.pipeMask). */
    pipeMask?: import("../contract").SourceMask;
    /** Draw pages of a stored PDF this run holds (see AgentLoopOptions.renderPages). */
    renderPages?(key: string, pages: number[]): Promise<({ image: string } | { failed: string })[]>;
    // Pre-run In render for a PENDING step (streaming runs) — the page computes the tool's In descriptor
    // without running it, so a watched streaming step shows a pretty In, not raw JSON args.
    renderFor?: AgentLoopDeps["renderFor"];
    precheck?(name: string, args: Record<string, unknown>): Promise<string | null>;   // doomed-action skip (click/type)
    unrunnable?(name: string, args: Record<string, unknown>): string | null;   // a call the host cannot run at all (a page tool with no tab): answered, never gated
    /** A tool's dispatch threw and the loop turned it into an error result (agent-loop.ts `toolThrew`): the host records it. */
    toolThrew?: AgentLoopDeps["toolThrew"];
    // The approval gate — the sidebar, in design A (origin-authed; the decision never crosses the page).
    approve(req: { tool: string; arguments: Record<string, unknown>; seq?: number; step?: number; askWhy?: import("../contract").AskWhy }): Promise<ApprovalDecision>;
    /** Why a call that asks is asking, when a policy that used to allow it is gone (sw-policies.ts `lapsed`). */
    askWhy?(name: string, args: Record<string, unknown>): import("../contract").AskWhy | undefined;
    // Whether an external Google spreadsheet was already approved this run (trusted, background-side) —
    // lets a repeat python_exec on the same sheet skip the re-prompt without re-escalating.
    isSheetApproved?(id: string): boolean;
    // Cross-origin navigation consent: true → this `navigate` leaves the run's consented origins, so it must
    // GATE (a page can't silently send the agent to another site); false → same-site (or an already-consented
    // origin) → auto-approve. Trusted (background-decided from the tab's real origin), not page-forgeable.
    navNeedsConsent?(url: string): boolean;
    /** What the person's policies say about a navigate to `url`, judged as the `fetch` consumer in its interactive mode
     *  (sw-policies.ts `navigateFacts`), or undefined when none decides. A `deny` refuses it without a card, an `ask`
     *  always shows the card, an `allow` skips the card a cross-origin navigate would show. */
    navPolicy?(url: string): { decision: "allow" | "deny" | "ask"; label: string; now?: string } | "unknown" | undefined;
    /** What the person's policies say of the click or type about to be gated (sw-policies.ts `actFacts`), judged on the element
     *  the page resolves for it: a `deny` refuses it without a card, an `allow` skips the card, an `ask` shows it. Undefined when
     *  none decides. */
    actPolicy?(tool: string, args: Record<string, unknown>): Promise<{ decision: "allow" | "deny" | "ask"; label: string; text?: string; now?: string } | undefined>;
    /** What the worker says of a `change_setting` call before any card (docs/spec/MODEL_SETTINGS.md): `refused` when the
     *  key or value is refused, the key was declined earlier in the run, or a `deny` policy covers it; `allow` (the policy's
     *  label) when an `allow` frees an ordinary key's change; undefined when the person is asked. */
    settingPolicy?(args: Record<string, unknown>): Promise<{ refused: string } | { allow: string; now?: string } | undefined>;
    /** The model's text when the run is held on a page a `deny` policy denies (sw/nav-arrival.ts): every call is refused
     *  with it, without a card; undefined when the run may act on its page. */
    arrivalRefused?(): string | undefined;
    // ml.fetch consent: true → this exact URL hasn't been approved on this tab yet → GATE; false → already
    // approved this session → auto-approve (no re-prompt). Trusted (background-side, per-URL), not forgeable.
    fetchNeedsConsent?(url: string): boolean;
    /** What the person's policies say about a fetch_url call (sw-policies.ts), or undefined when none decides. A `deny`
     *  refuses it without a card; an `allow` skips the card for an uncredentialed fetch only; an `ask` always shows the card. */
    fetchPolicy?(url: string, opts: { credentials: boolean; rendered: boolean }): { decision: "allow" | "deny" | "ask"; label: string; now?: string } | "unknown" | undefined;
    // true → this UNCREDENTIALED fetch is same-origin as the run (its own / consented origins) → FREE (no
    // prompt), like a same-origin navigate: the page could fetch its own origin itself. Background-decided.
    fetchSameOrigin?(url: string): boolean;
    // true → `url` is the page the run's tab is on NOW → every mode is free, as-you included (the page already
    // holds it and can fetch its own URL with its own cookies). Prompt-only: FETCH_URL re-judges against the
    // sender's real frame URL.
    fetchIsCurrentPage?(url: string): boolean;
    // true → `url` is on the ORIGIN of the page the run's tab is on now → an as-you fetch of it is free, as navigating
    // there is (docs/spec/POLICIES.md, "One free tier"). Prompt-only: FETCH_URL re-judges against the sender's frame URL.
    fetchOnPageOrigin?(url: string): boolean;
    // true → the person approved a navigate to `url`'s origin this run, an as-you grant for that origin in every mode.
    // Prompt-only: the worker's fetch choke point reads the same grant (worker-tools.ts `grantRunOrigin`).
    fetchOriginGranted?(url: string): boolean;
    // Debug fan-out (agent-step events: the pending START then the DONE).
    emit?: AgentLoopDeps["emit"];
    // Debug fan-out for a model call being UNDERWAY (agent-turn).
    emitTurn?: AgentLoopDeps["emitTurn"];
    // Durable resume: called with the run's live message array at the step's thought and after each tool result is in it,
    // so the background can snapshot it to storage: a re-spawned SW (MV3 evicts ~30s idle) can then rehydrate an in-flight
    // run. Also with `inFlight` as each call starts to run, past its gate, or a read-only try has its first effect outside
    // itself (cut-call.ts): a resume after a cut there writes that call a result saying it may or may not have taken effect.
    // Returns the write with `inFlight`, for what waits until the mark is stored.
    checkpoint?(messages: NeutralMessage[], inFlight?: InFlightCall): void | Promise<unknown>;
    // Mid-run steering (a.say() → INJECT_MESSAGE): the run's SW-side inbox, drained at each step boundary.
    drainInbox?: AgentLoopDeps["drainInbox"];
    signal?: AbortSignal | null;
}

/** The record that a policy allowed a call: its label, and the UTC instant it was judged at when a policy read the time. */
const policyGrant = (label: string, now?: string): ReusedGrant => ({ kind: "policy", detail: label, ...(now ? { now } : {}) });

/** The origin of `url` for a "reused a grant" note, or the URL itself when it has none. */
const originOf = (url: string): string => { try { return new URL(url).origin; } catch { return url; } };

/**
 * This turn's user message as the model is sent it, with its images: a fresh run's first turn (the page context, then the
 * task), or what a resumed turn adds to its history. The worker stores the same message as the turn starts
 * (sw-run-host.ts), so a run evicted before its first reply still has it.
 * @param cfg the turn: its task, images and page context, and the history it continues, if any
 * @returns the one message, or none when there is neither text nor an image (a.run() with no arg runs over what say() queued)
 */
export function turnUserMessage(cfg: Pick<RunAgentConfig, "task" | "pageContext" | "images" | "resumeMessages">): NeutralMessage[] {
    const text = cfg.resumeMessages?.length ? cfg.task || "" : firstUserTurn(cfg.task || "", cfg.pageContext);
    return (text || cfg.images?.length)
        ? [{ role: "user", content: text, ...(cfg.images?.length ? { images: cfg.images } : {}) } as NeutralMessage] : [];
}

/** Run one agent task in the background, delegating tool execution to the page. This is the design-A
 *  counterpart of the page-side ml.agent loop; both share runAgentLoop's gate-before-execute invariant. */
// Returns AgentResult WITHOUT `hash` (see runAgentLoop): the page-side ml.agent caller owns the
// run's hash (runHash) and stamps it onto the result it hands back — the background never mints one.
export function runBackgroundAgent(cfg: RunAgentConfig, deps: RunAgentHostDeps): Promise<{ result: Omit<AgentResult, "hash">; messages: NeutralMessage[] }> {
    // Format-neutral message plumbing — the background's fetchLLM (callModel) converts to the wire form
    // per API format, so the host only deals in NeutralMessage.
    // `built` retains the run's message array so the caller can persist the final history for a RESUME
    // (the loop mutates it in place). A resume seeds it with the prior turns + the new task; a fresh run
    // starts with system + task.
    let built: NeutralMessage[] = [];
    const buildMessages = (task: string): NeutralMessage[] => {
        const resume = !!cfg.resumeMessages?.length;
        const userTurn = turnUserMessage({ ...cfg, task });
        built = resume && cfg.resumeMessages
            // Continue the handle's prior history. Ensure a system prompt heads it (an idle say() before the
            // first run() has none).
            ? [
                ...(cfg.resumeMessages[0]?.role === "system" ? [] : [{ role: "system", content: cfg.systemPrompt } as NeutralMessage]),
                ...cfg.resumeMessages,
                ...userTurn,
            ]
            : [{ role: "system", content: cfg.systemPrompt }, ...userTurn];
        return built;
    };
    const pushAssistant = (messages: NeutralMessage[], msg: { content?: string | null; tool_calls?: ToolCall[]; reasoning?: unknown }): void => {
        // The thinking rides only a turn that called tools: that is where a thinking-mode server wants it back.
        const reasoning = msg.tool_calls?.length && typeof msg.reasoning === "string" && msg.reasoning ? msg.reasoning : undefined;
        messages.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls, ...(reasoning ? { reasoning } : {}) });
    };
    const pushToolResult = (messages: NeutralMessage[], call: ToolCall, result: string): void => {
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
        // The call's result is in the history: the snapshot holds it, and no longer names the call in flight.
        deps.checkpoint?.(built);
    };
    // Inline vision: a tool RESULT can't carry an image, but a user turn can — so a native `look`
    // screenshot reaches the (vision-capable) driver model on its next turn. Mirrors the page loop.
    const pushToolImages = (messages: NeutralMessage[], images: { image: string; label: string }[]): void => {
        messages.push({
            role: "user",
            content: shotTurnMessage(images.map(p => p.label).join(", "), images.length),
            images: images.map(p => p.image),
            by: "worker",
        } satisfies AuthoredMessage as NeutralMessage);
    };

    const loopDeps: AgentLoopDeps = {
        callModel: (messages, o) => deps.callModel(messages as NeutralMessage[], { tools: o.tools, model: cfg.model, think: cfg.think, ...(cfg.sampling ? { sampling: cfg.sampling } : {}), step: o.step, ...(o.after ? { after: o.after } : {}) }),
        // Live tool output on the background path: `onStream` rides to the PAGE tool as its ctx.stream
        // (RUN_TOOL_IN_PAGE `stream` → the page posts PAGE_TOOL_STREAM chunks back, correlated by runId).
        // The call is in flight from here: past its gate, about to run. A call at its gate, refused there, or in a read-only
        // try that has had no effect outside itself is not named, so a cut there leaves it out as never started.
        runTool: (name, args, onStream, call) => {
            if (call) deps.checkpoint?.(built, { tool: name, step: call.step, seq: call.seq });
            return deps.delegateTool(name, args, onStream, call);
        },
        tryReadonly: deps.tryReadonly && ((name, args, live, call) => {
            let marked: Promise<unknown> | undefined;
            const firstEffect = (): Promise<unknown> => marked ??= Promise.resolve(deps.checkpoint?.(built, { tool: name, step: call!.step, seq: call!.seq }));
            return deps.tryReadonly!(name, args, live, call && { ...call, firstEffect });
        }),
        forModel: deps.forModel,
        scrubText: deps.scrubText,
        scrubStored: deps.scrubStored,
        keepOutput: deps.keepOutput,
        cellFacts: deps.cellFacts,
        cellNames: deps.cellNames,
        pageCrashed: deps.pageCrashed,
        renderFor: deps.renderFor,
        precheck: deps.precheck,
        unrunnable: deps.unrunnable,
        approve: deps.approve,
        askWhy: deps.askWhy,
        // Trusted auto-approve: only python_exec today; a tool not modelled here simply always asks
        // (friction, never less safety — see auto-approve.ts).
        autoApprove: (name, args) => {
            const held = deps.arrivalRefused?.();
            if (held) return { approval: "refused", refused: held };
            if (name === "python_exec") {
                const isApproved = deps.isSheetApproved || (() => false);
                const prov = autoApprovePython(args, { autoApprovePython: !!cfg.autoApprovePython }, isApproved);
                if (!prov) return null;
                // Parity with the page loop (injected.ts): surface which already-approved external sheet(s)
                // this call REUSED as a "reused a grant" note — else the background path silently drops it.
                const reusedSheets = externalSheetIds(args).filter(id => isApproved(id));
                return reusedSheets.length ? { approval: prov, reused: reusedSheets.map(id => ({ kind: "sheet" as const, detail: id })) } : prov;
            }
            // click and type: the `act` consumer. An `allow` row (or the self-approval list) skips the card; anything else asks as before.
            if (name === "click" || name === "type") {
                return (deps.actPolicy?.(name, args) ?? Promise.resolve(undefined)).then((pol) => {
                    if (pol?.decision === "deny") return { approval: "refused" as const, refused: pol.text ?? policyRefusal(pol.label, `the ${name}`) };
                    return pol?.decision === "allow" ? { approval: "consented" as const, reused: [policyGrant(pol.label, pol.now)] } : null;
                });
            }
            // change_setting: the `setting` consumer. Refused without a card, freed by an `allow` (ordinary keys only), or asked.
            if (name === "change_setting") {
                return (deps.settingPolicy?.(args) ?? Promise.resolve(undefined)).then((v) => {
                    if (v && "refused" in v) return { approval: "refused" as const, refused: v.refused };
                    return v ? { approval: "consented" as const, reused: [policyGrant(v.allow, v.now)] } : null;
                });
            }
            // navigate: the interactive mode of a fetch as you (docs/spec/POLICIES.md, "Navigate is a fetch"). A POLICY first,
            // as for fetch_url: a `deny` wins over the free same-origin navigate, an `ask` shows the card. Then a cross-origin
            // nav that needs consent GATES, unless an `allow` covers it; same-site (or already-consented) auto-approves.
            if (name === "navigate") {
                const url = String((args as { url?: unknown }).url ?? "");
                const pol = deps.navPolicy?.(url);
                if (pol === "unknown") return null;
                if (pol?.decision === "deny") return { approval: "refused", refused: `Refused by the policy "${pol.label}", without asking. Do not navigate there; the person set this rule.` };
                if (pol?.decision === "ask") return null;
                if (!deps.navNeedsConsent?.(url)) return "same-origin";
                if (pol?.decision === "allow") return { approval: "consented", reused: [policyGrant(pol.label, pol.now)] };
                return null;
            }
            // fetch_url: a CREDENTIALED (fetch-as-the-user — raw cookies, or a rendered load in the user's
            // session) call ALWAYS gates — never auto-approved, never remembered. An UNCREDENTIALED url (a raw
            // GET, or an INCOGNITO rendered load — no session, lower risk) already approved this session
            // auto-approves; a new one gates once, then is remembered.
            // Each branch here that lets a call run is named in the fetch default row's words (`DEFAULT_ROWS`, sw-policies.ts): add one, name it there.
            if (name === "fetch_url") {
                const url = String((args as { url?: unknown }).url ?? "");
                const given = (args as { credentials?: unknown }).credentials;
                // A POLICY first: a `deny` wins over every free tier below, as it wins over any `allow`.
                const pol = deps.fetchPolicy?.(url, { credentials: asPerson(given), rendered: !!(args as { rendered?: unknown }).rendered });
                // The saved policies are not read yet (a worker that just woke): a `deny` may exist, so nothing below
                // may answer for the person, and the call asks.
                if (pol === "unknown") return null;
                if (pol?.decision === "deny") return { approval: "refused", refused: `Refused by the policy "${pol.label}", without asking. Do not retry this fetch; the person set this rule.` };
                // An `ask` policy matched: the person is asked, and nothing below answers for them (the page you are on, a
                // same-origin fetch, the self-source setting, a URL approved earlier, an `allow` policy).
                if (pol?.decision === "ask") return null;
                if (deps.fetchIsCurrentPage?.(url)) return "same-origin";   // the page you are on: any mode, no prompt
                const sameOrigin = !!deps.fetchSameOrigin?.(url);
                if (asPerson(given)) {
                    // CREDENTIALED (as-you): free on the origin of the page the run is on, as navigating there is, and on an
                    // origin the person approved a navigate to this run (an origin grant). Anything else asks.
                    if (deps.fetchOnPageOrigin?.(url)) return "same-origin";
                    return deps.fetchOriginGranted?.(url) ? { approval: "consented", reused: [{ kind: "origin", detail: originOf(url) }] } : null;
                }
                // Uncredentialed same-origin → free (a plain GET, or an incognito render). Cross-origin gates.
                if (sameOrigin) return "same-origin";
                // ...UNLESS it's an uncredentialed read of the agent's OWN repo source (code / structural API,
                // NOT a prose endpoint) — free via the Self-source setting. Plain GET only (a rendered load asks).
                if (cfg.autoApproveSelfSource && !(args as { rendered?: unknown }).rendered && isSelfSourceUrl(url, BUILD_INFO.repoUrl)) return "self-source";
                // An `allow` policy covers an uncredentialed fetch (the credentialed branch above always asks).
                if (pol?.decision === "allow") return { approval: "consented", reused: [policyGrant(pol.label, pol.now)] };
                if (deps.fetchOriginGranted?.(url)) return { approval: "consented", reused: [{ kind: "origin", detail: originOf(url) }] };
                return deps.fetchNeedsConsent?.(url) ? null : "consented";
            }
            return null;
        },
        buildMessages: buildMessages as AgentLoopDeps["buildMessages"],
        pushAssistant: pushAssistant as AgentLoopDeps["pushAssistant"],
        pushToolResult: pushToolResult as AgentLoopDeps["pushToolResult"],
        pushToolImages: pushToolImages as AgentLoopDeps["pushToolImages"],
        // Mid-run steering: drain the SW-side inbox (a.say() → INJECT_MESSAGE) and inject as user turns.
        drainInbox: deps.drainInbox,
        pushUser: (messages, text, images, by) => (messages as NeutralMessage[]).push({ role: "user", content: text, ...(images?.length ? { images } : {}), ...(by ? { by } : {}) } satisfies AuthoredMessage as NeutralMessage),
        // Wrap emit to checkpoint the live history at the step's thought (an emit with no seq: the reply is not pushed yet).
        // The call in flight is named by `runTool`, once the call runs; a result's checkpoint is `pushToolResult`'s. The
        // START, the DONE and a stream delta (all carry a seq) write nothing.
        emit: (deps.emit || deps.checkpoint) ? ((ev) => {
            deps.emit?.(ev);
            if (deps.checkpoint && ev.step != null && ev.seq == null && !ev.pending) deps.checkpoint(built);
        }) : undefined,
        emitTurn: deps.emitTurn,
        chatMeta: deps.chatMeta,   // resolve model/caps/window SW-side (background provides the caches)
        toolThrew: deps.toolThrew,
        subcallTokens: deps.subcallTokens,   // this turn's delegated vision sub-call tally (background-accumulated)
    };
    return runAgentLoop(cfg.task, { tools: cfg.tools, maxSteps: cfg.maxSteps, signal: deps.signal, unattended: cfg.unattended, toolTokens: cfg.toolTokens, runHash: cfg.runId, seqBase: cfg.seqBase, callUsages: cfg.callUsages, after: cfg.after, stream: cfg.stream, ...(cfg.origin ? { origin: cfg.origin } : {}), tokenStore: cfg.tokenStore, renderSite: cfg.renderSite, labelMatch: cfg.labelMatch, tokenSink: deps.tokenSink, contextSink: deps.contextSink, claimValue: deps.claimValue, readText: deps.readText, pipeMask: deps.pipeMask, renderPages: deps.renderPages }, loopDeps)
        .then(result => ({ result, messages: built }), (err) => { throw withTurnHistory(err, built); });
}

/** The history a failed turn reached, carried on its error: every finished step is in it (a tool's result included)
 *  and the call that failed is not, so storing it makes Retry ask that call again without running a step twice. */
export interface TurnFailure extends Error { turnHistory?: NeutralMessage[] }

/** A failed turn's history when a resume may start from it, else undefined. It may when it ends where a model call
 *  was next: on the person's message or a tool's result. A history ending on a tool call whose result is missing (a
 *  throw while a tool ran) is not resumable: the server would refuse a call with no answer. */
export function resumableHistory(messages: NeutralMessage[] | undefined): NeutralMessage[] | undefined {
    const last = messages?.[messages.length - 1];
    if (!messages || !last || (last.role !== "user" && last.role !== "tool")) return undefined;
    // Every call of the last step answered: as many tool results after it as it made calls.
    let i = messages.length - 1, results = 0;
    while (i >= 0 && messages[i].role === "tool") { results++; i--; }
    const calls = results ? messages[i]?.tool_calls?.length ?? 0 : 0;
    if (results && calls !== results) return undefined;
    return messages.slice();
}

/** Put the history a turn reached on the error it failed with, so the host can keep the run resumable. A non-Error is
 *  wrapped; an error that cannot take a property is returned as is. */
export function withTurnHistory(err: unknown, messages: NeutralMessage[]): unknown {
    const e = err instanceof Error ? err : new Error(String(err));
    try { Object.defineProperty(e, "turnHistory", { value: messages, enumerable: false, configurable: true }); } catch { return err; }
    return e;
}
