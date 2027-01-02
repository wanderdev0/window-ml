// Utility-model summaries + code/intent helpers — the plain-English glosses shown above an approval's
// code or intent (ApprovalBody) and the on-demand "Explain this code" button in the Show-work trace
// (ToolStep). Extracted from app.tsx so both the HUD-card and the agent-detail views can share it
// without a cycle. Depends only on store / ui-kit / format.
import { config, rev, noteAside } from "../store";
import { services, splitStepKey } from "../services";
import type { AgentStep } from "../store";
import { stepKey } from "../ui-kit";
import { truncate } from "../format";
import { IconWarn } from "../icons";
import { VisibleText } from "../visible-text";
import { localHostOf } from "../../local-address";
import { asPerson } from "../../fetch-credentials";
import { matchIndex } from "../../match-index";
import type { PageWords, RenderDescriptor } from "../../contract/contract-render";
import { WORKER_CARD_TOOLS, fetchNote, navigateStated, ownCard, pageWordsOf, statedAddress } from "./call-statement";
import { NOTES_SCHEMA, notesMessages, parseNotes, type LineNote } from "../code/annotate";

// Utility-model auto-summaries (card title, code/action approval summaries) are gated on BOTH the host being able
// to make a side call about the session AND the "summarise with the utility model" toggle (config.autoTitles).
export const utilitySummariesOn = (session: string) => config.value.autoTitles && services().sideCalls(session);

// Plain-English summary of a CODE approval's snippet, via the utility model — so the human reads "sums
// every quarter and finds the top rep" ABOVE the actual code (which still shows, as the consent
// surface). Keyed per step; opt-in on a utility model, best-effort (the code alone suffices without).
export const codeSummaries = new Map<string, string>();
/** Steps we have already asked the utility model to gloss — one attempt each, success or not, so a
 *  refusal is not retried on every render. */
export const codeSummaryTried = new Set<string>();
// The actual fetch — needs only a utility model (used directly by the on-demand "Explain" button in the
// Show-work trace, which the user explicitly clicked, so it isn't gated on the auto-summarise toggle).
// `output` (present only in the Show-work trace, where the code has ALREADY run) lets the gloss describe
// what it actually DID/found, not just what it would do — the approval-card path passes none (pre-run).
export function fetchCodeSummary(hash: string, seq: number, lang: string, code: string, output?: string): void {
    if (!services().sideCalls(hash) || !code.trim()) return;
    const key = stepKey(hash, seq);
    if (codeSummaryTried.has(key)) return;
    codeSummaryTried.add(key);
    const messages = output && output.trim()
        ? [
            { role: "system", content: "You explain what a code snippet DID in ONE plain-English sentence (≤ 22 words) for a non-programmer, USING its output to say what it found/produced. State the effect and the result. No preamble, no code, no restating the language." },
            { role: "user", content: `Explain what this ${lang} code did.\n\nCode:\n${truncate(code, 1200)}\n\nOutput:\n${truncate(output, 400)}` },
        ]
        : [
            { role: "system", content: "You explain what a code snippet DOES in ONE plain-English sentence (≤ 22 words) for a non-programmer about to approve running it. State the effect and any data it touches. No preamble, no code, no restating the language." },
            { role: "user", content: `Explain what this ${lang} code does:\n\n${truncate(code, 1400)}` },
        ];
    fetchUtilityLine(messages, key);
}
// AUTO path (the approval card's gloss) — additionally gated on the auto-summarise toggle.
export function ensureCodeSummary(hash: string, seq: number, lang: string, code: string): void {
    if (utilitySummariesOn(hash)) fetchCodeSummary(hash, seq, lang, code);
}
// The on-demand "Explain this Python/JS" affordance in the Show-work trace (card surface only). Lazy —
// ONE utility-model call, only when clicked; shows the gloss inline once it lands.
export function CodeExplain({ hash, seq, lang, code, result }: { hash: string; seq: number; lang: string; code: string; result?: string }) {
    const rv = rev.value;   // subscribe: the gloss lands on a rev bump (ToolStep is signal-memoized → won't); retained via data-rev
    const summary = codeSummaries.get(stepKey(hash, seq));
    if (summary) return <div class="step-explain ml-reveal" data-rev={rv}><span class="step-explain-ic" aria-hidden="true">💡</span><span>{summary}</span></div>;
    if (!code.trim()) return null;
    return <button class="step-explain-btn" data-discloses data-rev={rv} onClick={() => fetchCodeSummary(hash, seq, lang, code, result)}>💡 Explain this {lang === "python" ? "Python" : "JavaScript"}</button>;
}
// ---------------------------------------------------------------- line notes
// The "Explain" affordance on a rendered code block: a utility model annotates the interesting LINES and
// the panel draws each note in the margin beside its line (never inserted — see annotate.ts). Opt-in per
// block, never automatic: it spends tokens, and unlike the approval gloss nobody is waiting on it to
// decide anything.
export const codeNotes = new Map<string, LineNote[]>();
/** "loading" while the call is out, "error" when it came back with nothing usable. A block with neither
 *  and no notes has simply never been asked. */
export const notesState = new Map<string, "loading" | "error">();
/** Blocks whose notes are currently hidden (the show/hide toggle). Hidden, not discarded — turning them
 *  back on must not cost a second call. */
export const notesHidden = new Set<string>();

/** Ask for the notes on one block. `src` MUST be the text as drawn (reflowed), because the model keys its
 *  answer to the line numbers it is given and the panel draws them against what is on screen. */
export function fetchLineNotes(key: string, lang: string, src: string, output?: string): void {
    if (!services().sideCalls(splitStepKey(key).session) || !src.trim()) return;
    if (notesState.get(key) === "loading" || codeNotes.has(key)) return;
    notesState.set(key, "loading");
    notesHidden.delete(key);
    rev.value++;
    const lineCount = src.split("\n").length;
    // ON THE TIMELINE, as an ASIDE. It spent tokens on this box and it takes visible time, so hiding it
    // would be dishonest — but it is not the agent's work, and charging it to the run would make two runs
    // incomparable on the strength of how much someone poked at one. Recorded on the SESSION, with no
    // usage, so the run's own totals are untouched. See store.ts `Aside`.
    const { session: hash, seq } = splitStepKey(key);   // the LAST `:`: a session key may itself be `runtime:hash`
    const started = Date.now();
    // A side task about THIS session (the host tags the request with the session's id).
    void services().sideCall({ purpose: "explain", session: hash, messages: notesMessages(lang, src, output), schema: NOTES_SCHEMA, maxTokens: 700 })
        .then((r) => {
            const notes = r.ok ? parseNotes(r.content, lineCount) : [];
            notesState.delete(key);
            // No usable notes is an ERROR STATE, not an empty success: a button that visibly does nothing
            // reads as broken, and the reader has no way to tell a model that declined from a call that
            // never went out.
            if (notes.length) codeNotes.set(key, notes); else notesState.set(key, "error");
            noteAside(hash, { t: started, ms: Date.now() - started, label: "annotating the code",
                              model: config.value.utilityModel || undefined, seq, requestId: r.ok ? r.requestId : undefined });
            rev.value++;
        });
}

/** Show/hide without re-asking. */
export function toggleLineNotes(key: string): void {
    if (notesHidden.has(key)) notesHidden.delete(key); else notesHidden.add(key);
    rev.value++;
}

// A tool with NO deterministic intent (a custom approval-gated tool, no `action` render) still gets a
// human description — the utility model paraphrases the call. Same cache/plumbing as the code summary.
export function ensureActionSummary(hash: string, seq: number, tool: string, args: Record<string, unknown>): void {
    if (!utilitySummariesOn(hash) || !tool) return;
    const key = stepKey(hash, seq);
    if (codeSummaryTried.has(key)) return;
    codeSummaryTried.add(key);
    const messages = [
        { role: "system", content: "In ONE short plain-English sentence (≤ 18 words), tell a non-programmer what this tool call will DO, so they can approve it. State the effect. No preamble, no JSON, no tool name." },
        { role: "user", content: `Tool: ${tool}\nArguments: ${truncate(JSON.stringify(args ?? {}), 800)}` },
    ];
    fetchUtilityLine(messages, key);
}
// Shared: run a short utility-model call and store the one-line reply as the step's summary.
export function fetchUtilityLine(messages: { role: string; content: string }[], key: string): void {
    const started = Date.now();
    // `key` is a stepKey (`<session key>:<seq>`): the gloss is a side task about that session.
    const { session, seq } = splitStepKey(key);
    void services().sideCall({ purpose: "summary", session, messages, maxTokens: 70 }).then((r) => {
        if (!r.ok) return;
        const line = r.content.trim().split("\n").map(s => s.trim()).filter(Boolean)[0] || "";
        const s = truncate(line.replace(/^["'`*]+|["'`*]+$/g, "").trim(), 160);
        if (session) noteAside(session, { t: started, ms: Date.now() - started, label: "summarising",
                                          model: config.value.utilityModel || undefined, seq, requestId: r.requestId });
        if (s) { codeSummaries.set(key, s); rev.value++; }
    });
}

// The code tools, and the language each one's source is drawn in.
export const CODE_LANG: Record<string, string> = { exec: "javascript", python_exec: "python" };
/** WHAT RUNNING A CODE TOOL MEANS, in the sentence form every other gate uses. A code call carries no `action`
 *  descriptor to derive an intent from, and it once fell through to "Approve running `exec`?" — one gate in a run
 *  phrased as a question about a tool while the gate above it said what the agent wanted to do. Two wordings for one
 *  decision, which is the thing `IntentSentence` exists to stop.
 *
 *  The sentence cannot say what the code DOES — that is what the code block under it and the utility model's gloss
 *  are for — so it says the other half: WHERE it runs. That is the real difference between the two code tools, and
 *  the fact a person is actually judging when they read which one is asking. */
export const CODE_INTENT: Record<string, { verb: string; kind: string }> = {
    exec: { verb: "Run", kind: "JavaScript on the page" },
    python_exec: { verb: "Run", kind: "Python in the sandbox" },
};
/** WHAT A PENDING CALL WILL DO, from the call's own arguments: the verb, what it acts on, and the facts that change what
 *  approving it MEANS (going out as the user, reaching this machine or network, leaving this machine). `page` is what the
 *  page says about it, drawn apart. */
export interface Intent {
    verb: string; kind?: string; target?: string; selector?: string; index?: number; input?: string; note?: string; submit?: boolean;
    offMachine?: string; asYou?: string; link?: boolean; local?: string; page?: PageWords;
    /** Code, whose sentence says where it runs. */
    code?: boolean;
    /** A click or a type: the sentence names the element by the call's own selector. */
    element?: boolean;
    /** Any other tool, by its name: the sentence says only that it runs, so its arguments are shown with it. */
    tool?: string;
}

/**
 * THE URL AN APPROVAL IS ABOUT, as a real link.
 *
 * It was a `<span>`, which is the one thing a URL must not be on a consent card: checking where something goes
 * before allowing it is the whole gesture, and a span gives no hover, no right-click "open in new tab", and no
 * long-press menu on a phone. An anchor gives all three from the platform, in each platform's own idiom.
 *
 * The click is INTERCEPTED rather than followed, because this surface is the client: navigating it away drops the
 * hub connection. It goes to `services().openLink`, which opens a tab in a browser and hands the URL to the system
 * browser from the phone app — whose WebView refuses outside navigation entirely, so an un-intercepted link there
 * does nothing at all. `href` is still set, because that is what the platform's own menus read.
 */
function ActionLink({ url }: { url: string }) {
    return (
        <a class="action-link" href={url} target="_blank" rel="noopener noreferrer"
            onClick={(e) => { e.preventDefault(); services().openLink(url); }}><VisibleText text={url} line /></a>
    );
}

/** The element a click or a type names, by the call's own selector and index. */
function ElementName({ intent }: { intent: Intent }) {
    const sel = intent.selector || "";
    const kind = /^@pt:/.test(sel) ? "point" : /^@box:/.test(sel) ? "region" : "";
    if (!sel || sel === "@focus") return <>{!sel && intent.verb !== "Type" ? "an element it did not name" : "the focused element"}</>;
    return <>{kind ? `the ${kind} ` : null}<b class="action-target action-selector"><VisibleText text={sel} line /></b>{intent.index && intent.index > 0 ? ` (match ${intent.index + 1})` : null}</>;
}

/**
 * What the page says about a call, named as the page's word: the only place on a card where its words stand. Plain text,
 * never markdown.
 * @group approval
 * @gallery kind and name {"page": {"kind": "button", "name": "Search"}}
 * @gallery a frame {"page": {"kind": "point", "frame": "pay.example.net"}}
 */
export function PageLine({ page }: { page?: PageWords }) {
    if (!page) return null;
    const { kind, name, frame } = page;
    return (
        <div class="action-page">
            {kind || name
                ? <div>The page calls it: {kind ? <VisibleText text={kind} line /> : null}{kind && name ? " " : null}{name ? <>“<VisibleText text={name} line />”</> : null}.</div>
                : null}
            {frame ? <div class="action-xorigin"><IconWarn /><span>The page says this click lands in an embedded frame from <b class="xorigin-host"><VisibleText text={frame} line /></b>. It uses a real debugger click and your session on that site.</span></div> : null}
        </div>
    );
}

/**
 * WHAT THE AGENT WANTS TO DO, in a sentence — "Agent wants to fetch <url>", "Agent wants to click <selector>" — with the
 * part a person actually judges picked out.
 *
 * The consent surface's one job is to be READ, and a question naming the TOOL ("Approve running `fetch_url`?")
 * fails at it: the tool is the least interesting thing about the call. The host, the element, the text being typed
 * — those are what someone says yes or no to.
 *
 * Shared by both approval surfaces (the off-mode card and the transcript's step), because two wordings for one
 * decision is how the quieter one ends up being the one nobody reads.
 * @group approval
 * @gallery a click {"intent": {"verb": "Click", "element": true, "selector": "#search > button.primary", "page": {"kind": "button", "name": "Search"}}}
 * @gallery type and submit {"intent": {"verb": "Type", "element": true, "selector": "input[name=q]", "input": "Lisbon", "submit": true}}
 */
export function IntentSentence({ intent }: { intent: Intent }) {
    const verb = <span class="action-verb"><VisibleText text={intent.verb.toLowerCase()} line /></span>;
    const target = intent.target || "";
    return (
        <div class="action-sentence">
            {intent.tool !== undefined
                ? <>Agent wants to run the tool “<b class="action-target"><VisibleText text={intent.tool} line /></b>”</>
                : intent.code
                ? <>Agent wants to {verb} the <VisibleText text={intent.kind || ""} line /></>
                : intent.link
                ? <>Agent wants to {verb} {/^https?:\/\//i.test(target) ? <ActionLink url={target} /> : <b class="action-target"><VisibleText text={target} line /></b>}</>
                : <>Agent wants to {verb}
                    {intent.verb === "Type" ? <> “<b class="action-target"><VisibleText text={truncate(intent.input || "", 100)} line /></b>” into</> : null}
                    {" "}<ElementName intent={intent} />
                    {intent.submit ? <> and <span class="action-submit">submit</span> it</> : null}</>}
            {intent.note ? <span class="action-note"> · <VisibleText text={intent.note} line /></span> : null}.
            <PageLine page={intent.page} />
            {/* FETCHING AS THE USER changes what a yes means: it spends their identity on that site, so the agent
                reads whatever they can read while signed in there. It used to ride the trailing note, which is
                DIMMED — the faintest thing on the card carrying the most consequential fact on it. It is its own
                line now, like the other facts that change the meaning of approving. */}
            {intent.asYou
                ? <div class="action-xorigin"><IconWarn /><span><b>This runs as you</b> — it sends your cookies for <b class="xorigin-host"><VisibleText text={intent.asYou} line /></b>, so it reads whatever you can read there while signed in.</span></div>
                : null}
            {intent.local ? <LocalAddressLine host={intent.local} /> : null}
            {/* A REMOTE call. The risk is not "this might change your page" but "this sends your data somewhere", which has no
                read-only version to auto-approve, so it has its own warning. */}
            {intent.offMachine ? <div class="action-xorigin"><IconWarn /><span><b>These arguments leave this machine</b> — they are sent to <b class="xorigin-host"><VisibleText text={intent.offMachine} line /></b> on the configured server, which runs the tool and can act on them.</span></div> : null}
        </div>
    );
}

/**
 * The card's line for a fetch whose URL names this machine or a local network: such a target is fetched like any other
 * approved URL, under the extension's host permissions, so it reaches what the page itself cannot. Drawn on the
 * approval and on the step's In render.
 * @group approval
 * @gallery {"host": "127.0.0.1:8080"}
 */
export function LocalAddressLine({ host }: { host: string }) {
    return <div class="action-xorigin"><IconWarn /><span><b>This reaches your machine or local network</b>: <b class="xorigin-host"><VisibleText text={host} line /></b> is not a public address.</span></div>;
}

/** The host of an address, or `fallback` where it has none. */
const hostOf = (url: string, fallback: string): string => { try { return new URL(url).host || fallback; } catch { return fallback; } };

/**
 * What a waiting call will do, from its own arguments: the render gives only what the page says about it, drawn apart.
 * Null for a tool whose card the worker draws whole.
 * @param st the step
 * @returns the intent, or null
 */
export function intentFor(st: AgentStep): Intent | null {
    const tool = st.tool || "";
    if (!tool || WORKER_CARD_TOOLS.has(tool)) return null;
    const args: Record<string, unknown> = st.arguments || {};
    const page = pageWordsOf(st);
    const ci = Object.hasOwn(CODE_INTENT, tool) ? CODE_INTENT[tool] : undefined;
    if (ci) return { verb: ci.verb, kind: ci.kind, code: true, page };
    const str = (x: unknown): string => (typeof x === "string" ? x : x == null ? "" : String(x));
    if (tool === "click" || tool === "type") {
        const index = matchIndex(args.index) || undefined;
        return { verb: tool === "click" ? "Click" : "Type", element: true, selector: str(args.selector).trim(), index, page,
            ...(tool === "type" ? { input: str(args.text), submit: !!args.submit } : {}) };
    }
    if (tool === "navigate") return { ...navigateStated(args, st.renderIn), target: statedAddress(tool, args, st.renderIn), link: true, page };
    if (tool === "fetch_url") {
        const target = statedAddress(tool, args, st.renderIn);   // the lines beside it name this address too
        return { verb: "fetch", target, link: true, note: fetchNote(args), page,
            ...(asPerson(args.credentials) ? { asYou: hostOf(target, "that site") } : {}), local: localHostOf(target) || undefined };
    }
    const off = st.renderIn?.type === "action" && typeof st.renderIn.offMachine === "string" ? st.renderIn.offMachine : undefined;
    return { verb: "run", tool, offMachine: off, page };
}
/**
 * What the In of a step that waits for approval draws: for a call that is not the worker's own card, what the arguments
 * say, with the page's words in `page`. Undefined draws the raw arguments.
 * @param st the step
 * @returns the descriptor, or undefined
 */
export function waitingIn(st: AgentStep): RenderDescriptor | undefined {
    const tool = st.tool || "", d = st.renderIn;
    if (!d || WORKER_CARD_TOOLS.has(tool)) return d;
    const args: Record<string, unknown> = st.arguments || {};
    if (tool === "exec") return d.type === "code" ? ownCard(tool, d) : typeof args.js === "string" ? { type: "code", text: args.js, lang: "javascript", format: true } : undefined;
    if (tool === "python_exec") return d.type === "python-in" && d.code === args.code ? d : typeof args.code === "string" ? { type: "python-in", mode: "script", code: args.code } : undefined;
    const intent = intentFor(st);
    if (!intent || intent.tool !== undefined) return undefined;
    const focused = !intent.selector || intent.selector === "@focus";
    return {
        type: "action", verb: intent.verb, page: intent.page,
        ...(intent.element
            ? { ...(focused ? { kind: "focused element" } : { selector: intent.selector }), index: intent.index, input: intent.input }
            : { target: intent.target, ...(tool === "fetch_url" ? { note: intent.note } : {}),   // a navigate's note stands by the answers
                ...(tool === "fetch_url" && typeof args.ask === "string" && args.ask.trim() ? { ask: args.ask.trim() } : {}),
                ...(tool === "fetch_url" && typeof args.pipe === "string" && args.pipe.trim() ? { pipe: args.pipe.trim() } : {}) }),
    };
}
// For a CODE tool, the actual source — the consent surface (you can't approve code you can't see). It is the call's
// argument; for `exec` the worker's own `code` render of it is drawn, formatted and with its templates.
export function codeOf(st: AgentStep): { text: string; lang: string } | null {
    const lang = CODE_LANG[st.tool || ""];
    if (!lang) return null;
    const ri = st.renderIn;
    if (st.tool === "exec" && ri && ri.type === "code" && typeof ri.text === "string") return { text: ri.text, lang };
    const src = st.tool === "exec" ? st.arguments?.js : st.arguments?.code;
    return { text: typeof src === "string" ? src : "", lang };
}
