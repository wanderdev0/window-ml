// task-ask-card.tsx — a detached cell's ask on the panel: the card at the bottom of the run while it waits, and its settled line and the counted lines of calls refused without a card on the step that detached the cell.

// A task ask (docs/spec/ASYNC_CALLS.md, "Asks from a detached cell") is a call a DETACHED cell made that needs the person,
// raised after the step that started the cell has returned, often after its turn has ended. It is not on any step's
// event: it arrives as its own `agent-task-ask` events, folded to one entry per ask id (`foldTaskAsk`, task-asks.ts). So
// it is drawn where the run is going on, at the bottom of the transcript, and answered under `task.seq` (`taskSeqOf`).
// Its outcome is the worker's event alone: past `expiresAt` the card loses its buttons and says nothing more until the
// worker's timeout lands. No product caller raises a task ask until the wiring PR.

import { useEffect } from "preact/hooks";
import { rev } from "../store";
import { ASK_ID } from "../../approval-key";
import { decidedSteps, sendApproval, askKey, cursorTipPlain } from "../ui-kit";
import { ApprovalRow } from "./approval-row";
import { FactList, askLines } from "./ask-card";
import { IconWarn } from "../icons";
import {
    TASK_ASK_HEADER, TASK_ASK_LOST, TASK_ASK_TIPS, armTaskExpiry, taskAskExpiryLine, taskAskLine, taskAskSubline, taskCardLook,
    taskRefusedLines, taskSeqOf, type HeldTaskAsk,
} from "../../task-asks";

// state: ui — task asks whose card's own expiry timer has fired here: a latch, so a clock set backwards does not bring the buttons back
const expiredHere = new Set<string>();

/** Whether this surface can answer the ask: a seq to answer under, a well-formed id, not external, not answered here. */
function answerable(a: HeldTaskAsk, hash: string | undefined): hash is string {
    const seq = taskSeqOf(a);
    return !!hash && seq !== undefined && !a.external && typeof a.id === "string" && ASK_ID.test(a.id) && !decidedSteps.has(askKey(hash, seq, a.id));
}

/**
 * Whether a run has a task ask waiting that this surface can answer: what makes the HUD prefer it, as a waiting nested ask
 * does (`hasPendingGate`, card-state.ts). A settled ask, one refused without a card, and one this surface cannot answer do
 * not count.
 * @param asks the run's held task asks
 * @param hash the run
 */
export function taskAskWaiting(asks: readonly HeldTaskAsk[] | undefined, hash: string): boolean {
    const now = Date.now();
    return !!asks?.some((a) => taskCardLook(a, { live: true, now, expired: expiredHere.has(a.id) }) === "waiting" && answerable(a, hash));
}

/**
 * A run's waiting task asks, each a card, in the order they were raised, below everything else in the run.
 * @gallery one task ask waiting {"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":1766137260000,"expiresAt":4102444800000,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":1766137200000},"facts":{"argv":["git","--no-pager","status"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":["the program's version was not reported"],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}}],"hash":"r1","live":true}
 * @gallery past its expiry, waiting for the worker {"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"pending","raisedAt":1766137260000,"expiresAt":1766137560000,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":1766137200000},"facts":{"argv":["git","--no-pager","status"],"program":{"path":"/usr/bin/git","inRoot":false},"cwd":{"path":"/Users/me/src/proj","inRoot":true},"env":{"set":[],"free":true},"secrets":[],"paths":[],"repo":{"root":"/Users/me/src/proj","reasons":[]},"repoConfigRunsCode":false,"effects":"unknown","described":false,"why":[],"runner":false,"mode":"host","sandboxed":true,"placement":"host-sandbox"}}],"hash":"r1","live":true}
 * @group approval
 * @param asks the run's held task asks
 * @param hash the run, for answering; absent where the run cannot be answered from here
 * @param live whether the run is live on this surface
 */
export function TaskAskCards({ asks, hash, live }: { asks: readonly HeldTaskAsk[]; hash?: string; live: boolean }) {
    void rev.value;   // an answer given here (`decidedSteps`, a plain Set) and a fired timer take the card away through `rev`
    const now = Date.now();
    const shown = asks.filter((a) => {
        const look = taskCardLook(a, { live, now, expired: expiredHere.has(a.id) });
        if (look !== "waiting" && look !== "expired") return false;
        const seq = taskSeqOf(a);
        return !(hash && seq !== undefined && decidedSteps.has(askKey(hash, seq, a.id)));
    });
    if (!shown.length) return null;
    return <>{shown.map((a) => <TaskAskCard key={a.id} a={a} hash={hash} live={live} now={now} />)}</>;
}

/** One waiting task ask's card. */
function TaskAskCard({ a, hash, live, now }: { a: HeldTaskAsk; hash?: string; live: boolean; now: number }) {
    const look = taskCardLook(a, { live, now, expired: expiredHere.has(a.id) });
    const expiresAt = typeof a.expiresAt === "number" && Number.isFinite(a.expiresAt) ? a.expiresAt : undefined;
    // ONE timer per card, to its own expiresAt; cleared when the card goes (an answer, a settle, an unmount).
    useEffect(() => {
        if (look !== "waiting" || expiresAt === undefined) return;
        return armTaskExpiry(expiresAt, Date.now, () => { expiredHere.add(a.id); rev.value++; });
    }, [a.id, look, expiresAt]);
    const expiry = taskAskExpiryLine(a, now);
    const seq = taskSeqOf(a);
    const canAnswer = look === "waiting" && answerable(a, hash) && seq !== undefined;
    const answer = (ok: boolean, feedback?: string, rest?: true): void => {
        if (!hash || seq === undefined) return;
        decidedSteps.add(askKey(hash, seq, a.id));
        rev.value++;
        sendApproval(hash, seq, ok, false, feedback, a.id, undefined, rest);
    };
    return (
        <div class="astep-approve ask task-ask-card">
            <span class="appr-ask">{TASK_ASK_HEADER}</span>
            <span class="task-ask-sub">{taskAskSubline(a, now)}</span>
            {a.why ? <div class="appr-note" {...cursorTipPlain(a.why.detail)}><IconWarn /><span>{a.why.line}</span></div> : null}
            <FactList lines={askLines(a)} />
            {expiry ? <span class="task-ask-expiry">{expiry}</span> : null}
            {canAnswer
                ? <ApprovalRow grants={false} tips={TASK_ASK_TIPS} decide={(ok, _persist, feedback) => answer(ok, feedback)} rest={() => answer(false, undefined, true)} />
                : null}
        </div>
    );
}

/**
 * A step's task asks once they no longer wait: the settled line of each the person was shown (the worker's own state, in
 * the spec's words), a waiting one whose run is not live as lost, and one counted line per cause for the calls refused
 * without a card. On the step that detached the cell, where the Markdown export prints them too.
 * @gallery settled and refused lines {"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"denied","rest":true,"raisedAt":0,"answeredAt":1,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":0},"facts":{}},{"id":"a1123456789abcdef01234567","kind":"sh","state":"denied","refused":"rest","note":"refused","raisedAt":2,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":0},"facts":{}},{"id":"a2123456789abcdef01234567","kind":"sh","state":"denied","refused":"rest","note":"refused","raisedAt":3,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":0},"facts":{}}],"live":true}
 * @group approval
 * @param asks the run's held task asks at this step
 * @param live whether the run is live on this surface
 */
export function TaskAskStepLines({ asks, live }: { asks: readonly HeldTaskAsk[]; live: boolean }) {
    if (!asks.length) return null;
    const now = Date.now();
    const lines = asks.filter((a) => !a.refused).map((a) => {
        const look = taskCardLook(a, { live, now, expired: expiredHere.has(a.id) });
        return { id: a.id, text: look === "waiting" || look === "expired" ? null : look === "lost" ? TASK_ASK_LOST : taskAskLine(a, look) };
    }).filter((l): l is { id: string; text: string } => !!l.text);
    const refused = taskRefusedLines(asks);
    if (!lines.length && !refused.length) return null;
    return (
        <div class="task-ask-lines">
            {lines.map((l) => <div key={l.id} class="task-ask-line">{l.text}</div>)}
            {refused.map((t, i) => <div key={`r${i}`} class="task-ask-refused">{t}</div>)}
        </div>
    );
}
