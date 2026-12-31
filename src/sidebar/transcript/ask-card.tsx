// ask-card.tsx — a step's nested asks: the card for each one still waiting for the person, and a line for each answered.

// A nested ask (src/sw/sw-asks.ts) is a call made from INSIDE a running step that needs the person: an `ml.sh` from an
// approved exec. It rides the step's own event, so this draws wherever a step is drawn (the sidebar, the DevTools panel,
// the chat page, the phone). The card shows the call's resolved FACTS, never the script that computed them: approving a
// script is not approving every call it can build (docs/spec/SHELL.md, "Approval").

import { AskJson } from "./ask-json";
import type { AgentStep } from "../store";
import { rev, focusMode, notTaken } from "../store";
import { ARRIVAL_ASK, ARRIVAL_DENIED, type AskSite, type StepAsk } from "../../contract";
import { ASK_ID } from "../../approval-key";
import { askSiteOf } from "../../ask-site";
import { answeredByPolicy } from "../../task-asks";
import { WhyText } from "../policy-name";
import { decidedSteps, sendApproval, askKey, cursorTipOn, cursorTipPlain } from "../ui-kit";
import { services } from "../services";
import { CopyableCode, PauseBadge, hotAsk, type PauseSite } from "../code-block";
import { ApprovalRow } from "./approval-row";
import { AnswerScope, mayAnswerNow } from "./answer-scope";
import { ApprovalSurface, VisibleText } from "../visible-text";
import { visibleControls } from "../../agent/security";
import { IconWarn } from "../icons";
import { REVEALS_CAUSE, shCardLines, type ShCardLine, type ShFacts } from "../../shell/sh-call";
import { isCallAsk } from "../../shell/sh-entries";
import { useEffect, useRef, useState } from "preact/hooks";
import { putCardLines, putSubject, type PutFacts } from "../../shell/sh-put";
import { serverCardLines } from "../../tools/server-ask";
import { PAGE_ASK_KIND, pageCardLines } from "../../page-ask";
import { PageAskFacts, pageAskGuard } from "./page-ask-card";
import { made } from "../made";
import { Disclosure } from "../disclosure";
import { foldFacts } from "./fact-fold";

/** What each kind of ask is, said as the card's question. A kind this build does not know is asked about plainly. */
const ASK_TITLE: Readonly<Record<string, string>> = {
    sh: "While it runs, this step wants to start a program:",
    put: "While it runs, this step wants to write a file you attached to this machine:",
    server: "While it runs, this step wants to send data off this machine:",
};

/** How an answered ask reads on its line, by state. */
const ASK_DONE: Record<StepAsk["state"], string> = {
    pending: "waiting", allowed: "allowed", denied: "denied", cancelled: "cancelled", timeout: "nobody answered in time",
    unattended: "refused: nobody to ask", ended: "the turn ended first", limit: "refused: asked too often",
    moved: "moved to its task; it is answered there",
};

/**
 * Whether an ask is waiting for the person HERE, which is what the card draws buttons for: still `pending`, and not just
 * answered from this surface (`decidedSteps`, before the worker's event lands). The one reading, shared by the card and the
 * code's pause marks.
 * @param a the ask
 * @param hash the run, absent where the run cannot be answered from here
 * @param seq the step's seq
 * @returns true when it waits
 */
export function askWaiting(a: StepAsk, hash: string | undefined, seq: number | undefined): boolean {
    return a.state === "pending" && !(hash && seq != null && decidedSteps.has(askKey(hash, seq, a.id)));
}

/**
 * Where a step's code paused: the site of the first of its asks that is waiting ({@link askWaiting}) on a run the runtime
 * still holds. An ask left `pending` on a run that ended or was stopped points at nothing: the card beside the code says
 * so, and the code does not claim the opposite. DISPLAY ONLY (`AskSite`): the code block draws it, and nothing decides on it.
 * @param st the step
 * @param hash the run
 * @param live whether the runtime still holds the run's gates (`stillLive`, the card's own `live`)
 * @returns the site, or undefined
 */
export function pausedSite(st: AgentStep, hash: string | undefined, live: boolean): AskSite | undefined {
    if (!live) return undefined;
    for (const a of st.asks ?? []) { const site = askWaiting(a, hash, st.seq) ? askSiteOf(a.site) : undefined; if (site) return site; }
    return undefined;
}

/** What ties an ask's card to its box in the code: the ask within its STEP, since the wire counter restarts per cell and two steps can carry equal ids. */
const markKey = (st: AgentStep, id: string): string => `${st.step}:${st.seq}:${id}`;

/**
 * Where a step's code paused, for EVERY ask of it that is waiting ({@link askWaiting}) on a run the runtime still holds, as a
 * debugger shows every paused point. Each site carries its ask and, with 2+ asks waiting, its number among them: the order
 * `AskList` lists the cards in, which count a waiting ask with no site too, so a badge and its card always agree.
 * DISPLAY ONLY, like {@link pausedSite}.
 * @param st the step
 * @param hash the run
 * @param live whether the runtime still holds the run's gates
 * @returns the sites, in the cards' order; none when the run is not live
 */
export function pausedSites(st: AgentStep, hash: string | undefined, live: boolean): PauseSite[] {
    if (!live) return [];
    const waiting = (st.asks ?? []).filter((a) => askWaiting(a, hash, st.seq));
    const several = waiting.length > 1;
    // The four numbers only (`askSiteOf`), never the stored object spread: a site read from storage or a hub can carry any
    // other key, `n` and `of` included, and those reach the badge's markup. The number is computed here, never read.
    return waiting.flatMap((a, i) => { const site = askSiteOf(a.site); return site ? [{ ...site, ask: markKey(st, a.id), ...(several ? { n: i + 1, of: waiting.length } : {}) }] : []; });
}

/**
 * The lines a card shows for an ask's facts: a shell call's own (argv, program, cwd, sandbox, paths, effects), or for a
 * kind this build does not know, each fact as it is.
 * @param a the ask
 * @returns the lines
 */
export function askLines(a: StepAsk): ShCardLine[] {
    if (a.kind === "sh") {
        try { return shCardLines(a.facts as unknown as ShFacts); } catch { /* facts of another shape: drawn as they are */ }
    }
    if (a.kind === "put") {
        try { return putCardLines(a.facts as unknown as PutFacts); } catch { /* facts of another shape: drawn as they are */ }
    }
    if (a.kind === "server") {
        const lines = serverCardLines(a.facts);
        if (lines) return lines;
    }
    // A page tool's rows as text, for a place that draws no card of its own (the card itself is `PageAskFacts`).
    if (a.kind === PAGE_ASK_KIND) return pageCardLines(a.facts, a.why).filter((l) => l.key !== "link").map((l) => ({ label: "", value: l.key === "args" ? l.shown! : l.parts.map((p) => p.text).join("") }));
    return Object.entries(a.facts ?? {}).map(([label, v]) => ({ label, value: typeof v === "string" ? v : JSON.stringify(v) }));
}

/** The object or array a line's text is the JSON of, so it can be drawn as JSON; undefined for any other line. */
function jsonOf(l: ShCardLine, facts: Readonly<Record<string, unknown>> | undefined): object | undefined {
    const v = facts && Object.hasOwn(facts, l.label) ? facts[l.label] : undefined;
    return v && typeof v === "object" && JSON.stringify(v) === l.value ? v : undefined;
}

/** The class of a fetch's list whose first line is the call itself (its method and address), drawn as the card's subject. */
export const callCls = (a: StepAsk, lines: ShCardLine[]): string =>
    a.kind === "fetch" && typeof a.facts?.method === "string" && lines[0]?.label === a.facts.method ? "ask-call" : "ask-facts";

/** The facts an ask's card keeps in sight, as its list. */
export function ShownFacts({ a }: { a: StepAsk }) {
    const lines = shownLines(a);
    return <FactList lines={lines} cls={callCls(a, lines)} trees={a.facts} />;
}

/** An ask's lines as the card's definition list. The COMMAND line is not a fact: it is drawn above them as the code it is
 *  (a script as the lines it was written in, with a copy button), and a line with a `tip` explains itself on hover.
 *  @param lines the lines
 *  @param cls the list's class, so a surface can size it its own way
 *  @param skipCommand leave the command out, where the caller has drawn it already */
export function FactList({ lines, cls = "ask-facts", skipCommand, trees, folded }: { lines: ShCardLine[]; cls?: string; skipCommand?: boolean;
    /** The facts the lines were made of: a line that is the JSON of an object or array among them is drawn by {@link AskJson}. */
    trees?: Readonly<Record<string, unknown>>;
    /** The list is inside a fold: a tree may start with its large parts closed. Outside one, a tree draws every member. */
    folded?: boolean }) {
    return (
        <ApprovalSurface.Provider value={true}>
            {skipCommand ? null : lines.filter((l) => l.command).map((l, i) => (
                <div key={`cmd${i}`} class="ask-cmd">
                    <CopyableCode text={l.script ?? l.value} block lang="bash" tip="copy the command" />
                    {l.script != null ? <div class="shc-via">run as <code><VisibleText text={l.value.match(/^\S+ -\w*c(?= )/)?.[0] ?? "a shell"} line /> …</code></div> : null}
                </div>
            ))}
            <dl class={`ask-facts ${cls}`}>
                {lines.filter((l) => !l.command).map((l, i) => { const json = jsonOf(l, trees); return (
                    <div key={i} class={l.warn ? "warn" : undefined}>
                        <dt>{l.warn ? <IconWarn /> : null}<VisibleText text={l.label} line /></dt>
                        <dd class={[l.tip && "has-tip", l.said && "said", json && "json"].filter(Boolean).join(" ") || undefined} {...(l.tip ? { tabIndex: 0, ...cursorTipPlain(visibleControls(l.tip)) } : {})}>
                            {json ? <AskJson v={json} text={l.value} folded={folded} /> : <VisibleText text={l.value} />}
                        </dd>
                    </div>
                ); })}
            </dl>
        </ApprovalSurface.Provider>
    );
}

/** The lines an ask's card keeps in sight: a fetch's by `foldFacts`, every other ask's in full. */
export const shownLines = (a: StepAsk): ShCardLine[] => a.kind === "fetch" ? foldFacts(a.kind, a.facts).shown : askLines(a);

/**
 * The closed "Details" of an ask's card: the facts its visible lines already say or that are the plain default. It goes
 * ABOVE the answers: a deck stands on its bottom and a transcript is kept at its end, so what opens above them leaves them
 * where they are. Nothing for an ask that folds nothing.
 * @param a the ask
 * @gallery {"a":{"id":"a0123456789abcdef01234567","kind":"fetch","state":"pending","raisedAt":0,"facts":{"kind":"fetch","url":"https://example.com/a?b=c","host":"example.com","method":"GET","credentials":false,"rendered":false,"interactive":false,"effects":[{"op":"read","res":{"kind":"net","host":"example.com"}}]}}}
 * @group approval
 */
export function AskDetails({ a }: { a: StepAsk }) {
    const { folded } = foldFacts(a.kind, a.facts);
    return folded.length ? <div class="ask-details"><Disclosure label="Details"><FactList lines={folded} trees={a.facts} folded /></Disclosure></div> : null;
}

/** The handlers that light a card's own box in the code while the pointer or focus is on the card. */
function hotOn(id: string): Record<string, () => void> {
    const on = () => { hotAsk.value = id; }, off = () => { if (hotAsk.value === id) hotAsk.value = null; };
    return { onPointerEnter: on, onPointerLeave: off, onFocusIn: on, onFocusOut: off };
}

/** How long a card that was just answered takes to leave, in the calm view: the footer's count has ticked by then. */
const LEAVE_MS = 520;

/**
 * A step's nested asks that need a person, each a card, in the order they were raised. An answered ask of a call
 * (`ml.sh`) is not drawn here: it joins the step's footer of calls (sh-calls.tsx), and in the calm view its card
 * eases away rather than vanishing, so what you just did visibly goes somewhere. An answered ask of another kind (an
 * arrival) stays the one line it was.
 * @gallery {"st":{"step":3,"seq":3,"tool":"exec","pending":true,"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":0,"facts":{"argv":["git","--no-pager","status"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":["the program's version was not reported"],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}}]},"hash":"r1","live":true}
 * @gallery two waiting {"st":{"step":3,"seq":3,"tool":"exec","pending":true,"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":0,"facts":{"argv":["git","--no-pager","status"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":["the program's version was not reported"],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}},{"id":"a1123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":0,"facts":{"argv":["git","--no-pager","log"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":["the program's version was not reported"],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}}]},"hash":"r1","live":true}
 * @gallery-flow answered the card eases away tests/gallery-flows/AskListAnswer.mjs {"st":{"step":3,"seq":3,"tool":"exec","pending":true,"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":0,"facts":{"argv":["git","--no-pager","status"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":["the program's version was not reported"],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}}]},"hash":"r1","live":true}
 * @group approval
 * @param st the step
 * @param hash the run, for answering; absent where the run cannot be answered from here
 * @param live whether the runtime still holds the run's gates
 */
export function AskList({ st, hash, live }: { st: AgentStep; hash?: string; live: boolean }) {
    const asks = st.asks ?? [];
    const seq = st.seq;
    const isWaiting = (a: StepAsk): boolean => askWaiting(a, hash, seq);
    const waitingNow = asks.filter(isWaiting);
    // The cards that WERE waiting a render ago and are not now, kept on screen for the length of their exit. Only a
    // call's ask, and only in the calm view: elsewhere a card answered is a card gone, as it always was.
    const was = useRef<Map<string, StepAsk>>(new Map());
    // state: ui — the cards on their way out and when each is due to go
    const leave = useRef<{ a: StepAsk; until: number }[]>([]);
    const [, bump] = useState(0);
    const calm = focusMode.value;
    // SUBSCRIBED TO `rev` TOO, and the read is kept in the output. Reading `focusMode` makes @preact/signals memoize this
    // component on its props, which stops the parent's cascade reaching it, and that cascade is how an answer given here
    // (`decidedSteps`, a plain Set) takes the card away. Without this the card stayed until the worker's event landed.
    void rev.value;
    // Worked out IN the render that takes the card away, not in an effect after it: an effect put the exit card on screen one
    // frame later, and for that frame there was neither card.
    const now = Date.now();
    const gone = [...was.current.values()].filter((p) => !waitingNow.some((w) => w.id === p.id) && isCallAsk(p.kind));
    was.current = new Map(waitingNow.map((a) => [a.id, a]));
    if (gone.length && calm) leave.current = [...leave.current, ...gone.map((a) => ({ a, until: now + LEAVE_MS }))];
    leave.current = leave.current.filter((l) => l.until > now);
    const leaving = leave.current.map((l) => l.a);
    useEffect(() => {
        if (!leave.current.length) return;
        const t = setTimeout(() => bump((n) => n + 1), Math.max(...leave.current.map((l) => l.until)) - Date.now() + 20);
        return () => clearTimeout(t);
    });
    if (!asks.length && !leaving.length) return null;
    return (
        <>
            {leaving.filter((l) => !asks.some((a) => a.id === l.id && isWaiting(a))).map((a) => (
                // THE CARD AS IT WAS, buttons held in their place unseen, so its first frame is as tall as its last: a copy that
                // dropped the note and the buttons was 40px shorter than the card it replaced, and the exit began with a jump.
                <div key={`leave-${a.id}`} class="astep-approve ask leaving" aria-hidden="true">
                    <span class="appr-ask">{Object.hasOwn(ASK_TITLE, a.kind) ? ASK_TITLE[a.kind] : <VisibleText text={String(a.kind)} line />}</span>
                    {a.why ? <div class="appr-note"><IconWarn /><span><VisibleText text={a.why.line} line /></span></div> : null}
                    <ShownFacts a={a} />
                    <AnswerScope session={hash}><div class="ask-leave-row" inert><ApprovalRow grants={false} decide={() => {}} /></div></AnswerScope>
                </div>
            ))}
            {asks.map((a) => {
                const key = hash && seq != null ? askKey(hash, seq, a.id) : "";
                const waiting = isWaiting(a);
                const arrival = a.kind === ARRIVAL_ASK ? "ask" as const : a.kind === ARRIVAL_DENIED ? "deny" as const : undefined;
                if (!waiting) return isCallAsk(a.kind) ? null : <AskDone key={a.id} a={a} session={hash} />;
                return (
                    <div key={a.id} class="astep-approve ask" {...hotOn(markKey(st, a.id))}>
                        {live && waitingNow.length > 1 ? <PauseBadge n={waitingNow.indexOf(a) + 1} of={waitingNow.length} /> : null}
                        {arrival
                            // An arrival's card is its line: the page, and the policy that holds the run there.
                            ? <span class="appr-ask">{a.why ? <WhyText why={a.why} session={hash} /> : <VisibleText text={String(a.facts?.url ?? "")} line />}</span>
                            : <>
                                <span class="appr-ask">{Object.hasOwn(ASK_TITLE, a.kind) ? ASK_TITLE[a.kind] : <>While it runs, this step asks for <b><VisibleText text={String(a.kind)} line /></b>:</>}</span>
                                {a.kind === PAGE_ASK_KIND
                                    // The reason is one of its rows, so it is drawn once.
                                    ? <PageAskFacts a={a} session={hash} />
                                    : <>
                                        {a.why ? <div class="appr-note" {...cursorTipPlain(visibleControls(a.why.detail))}><IconWarn /><span><WhyText why={a.why} session={hash} /></span></div> : null}
                                        <ShownFacts a={a} />
                                        <AskDetails a={a} />
                                    </>}
                            </>}
                        {!live
                            ? <span class="appr-dead">This run ended before anyone answered, so there is nothing left to approve.</span>
                            // An ask without a well-formed id has nothing to answer: its answer would name no ask,
                            // which the worker reads as the step's own gate.
                            : a.external || !hash || seq == null || typeof a.id !== "string" || !ASK_ID.test(a.id)
                                ? <span class="appr-dead">Waiting for the run's external approver.</span>
                                : <AnswerScope session={hash}><ApprovalRow grants={false} arrival={arrival} guard={a.kind === PAGE_ASK_KIND ? pageAskGuard(a.id) : undefined} decide={(ok, _persist, feedback) => {
                                    if (!mayAnswerNow(hash)) return;
                                    decidedSteps.add(key);
                                    rev.value++;
                                    sendApproval(hash, seq, ok, false, feedback, a.id);
                                }} always={alwaysOf(a, (program) => {
                                    // Listed first, then approved: the run's next call reads the list as written.
                                    if (!mayAnswerNow(hash)) return;
                                    const by = made();   // the approval goes after the list is written
                                    decidedSteps.add(key);
                                    rev.value++;
                                    void services().revealsAllow?.(program).catch(() => undefined).then(() => sendApproval(hash, seq, true, false, undefined, a.id, undefined, undefined, by));
                                })} /></AnswerScope>}
                    </div>
                );
            })}
            {hash && seq != null && waitingNow.length && notTaken.get(`${hash}:${seq}`)?.ask ? <div class="card-cmp-err" role="status">{notTaken.get(`${hash}:${seq}`)!.text}</div> : null}
        </>
    );
}

/**
 * The "Always allow" answer of an ask that asks only because its program reveals other processes, on a surface that can
 * write the list (`services().revealsAllow`); undefined for every other ask.
 * @param a the ask
 * @param allow what pressing it does, given the program
 */
export function alwaysOf(a: StepAsk, allow: (program: string) => void): { program: string; allow: () => void } | undefined {
    const program = a.kind === "sh" && a.why?.cause === REVEALS_CAUSE ? a.why.program : undefined;
    return typeof program === "string" && program && services().revealsAllow ? { program, allow: () => allow(program) } : undefined;
}

/** One answered ask, as a line under its step. */
function AskDone({ a, session }: { a: StepAsk; session?: string }) {
    if (a.kind === ARRIVAL_ASK || a.kind === ARRIVAL_DENIED) {
        const outcome = a.kind === ARRIVAL_DENIED && a.state === "allowed" ? "went back" : a.kind === ARRIVAL_DENIED && a.state === "denied" ? "ended the run"
            : Object.hasOwn(ASK_DONE, a.state) ? ASK_DONE[a.state] : String(a.state);
        return <div class={`astep-ask-done ${a.state === "allowed" ? "ok" : "no"}`}>{a.why ? <WhyText why={a.why} session={session} /> : String(a.facts?.url ?? "")}: {outcome}</div>;
    }
    const argv = a.kind === "put" ? putSubject(a.facts) : Array.isArray(a.facts?.argv) ? (a.facts.argv as unknown[]).map(String).join(" ") : a.kind;
    const waited = a.answeredAt != null ? ` after ${Math.max(0, Math.round((a.answeredAt - a.raisedAt) / 1000))} s` : "";
    const policy = a.state === "allowed" ? answeredByPolicy(a) : undefined;
    // The label is the person's text: a text node, never markup.
    const outcome = policy !== undefined ? <>allowed by the policy "{policy}"</>
        : a.state === "pending" ? "answered, waiting for the run" : Object.hasOwn(ASK_DONE, a.state) ? ASK_DONE[a.state] : String(a.state);
    return (
        <div class={`astep-ask-done ${a.state === "allowed" ? "ok" : "no"}`}>
            Asked to {a.kind === "put" ? "write" : "run"} <code>{argv}</code>: {outcome}{waited}{a.note ? <> — “{a.note}”</> : null}
        </div>
    );
}
