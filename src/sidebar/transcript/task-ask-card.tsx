// task-ask-card.tsx — a detached cell's ask on the panel: its settled line and the counted lines of calls refused without a card, in the opened step that detached the cell, and whether one waits for the person.

// A task ask (docs/spec/ASYNC_CALLS.md, "Asks from a detached cell") is a call a DETACHED cell made that needs the person,
// raised after the step that started the cell has returned, often after its turn has ended. It is not on any step's
// event: it arrives as its own `agent-task-ask` events, folded to one entry per ask id (`foldTaskAsk`, task-asks.ts), and
// is answered under `task.seq` (`taskSeqOf`). Its outcome is the worker's event alone. The card a waiting ask is answered
// on (the deck) is not drawn yet; no product caller raises a task ask until the wiring PR.

import { ASK_ID } from "../../approval-key";
import { decidedSteps, askKey } from "../ui-kit";
import { TASK_ASK_LOST, taskAskLine, taskCardLook, taskRefusedLines, taskSeqOf, type HeldTaskAsk } from "../../task-asks";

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
    return !!asks?.some((a) => taskCardLook(a, { live: true, now, expired: false }) === "waiting" && answerable(a, hash));
}

/** What a step draws of its task asks: the settled line of each the person was shown, and the counted lines of the refused. */
function stepRows(asks: readonly HeldTaskAsk[], live: boolean): { lines: { id: string; text: string }[]; refused: string[] } {
    const now = Date.now();
    const lines = asks.filter((a) => !a.refused).map((a) => {
        const look = taskCardLook(a, { live, now, expired: false });
        return { id: a.id, text: look === "waiting" || look === "expired" ? null : look === "lost" ? TASK_ASK_LOST : taskAskLine(a, look) };
    }).filter((l): l is { id: string; text: string } => !!l.text);
    return { lines, refused: taskRefusedLines(asks) };
}

/**
 * How many of a step's task asks {@link TaskAskStepLines} says something of: one per settled line, and every call refused
 * without a card, which its counted line stands for. A waiting one is not counted.
 * @param asks the run's held task asks at this step
 * @param live whether the run is live on this surface
 * @returns the count, 0 when there is nothing to draw
 */
export function taskAskStepCount(asks: readonly HeldTaskAsk[], live: boolean): number {
    return stepRows(asks, live).lines.length + asks.filter((a) => a.refused).length;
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
    const { lines, refused } = stepRows(asks, live);
    if (!lines.length && !refused.length) return null;
    return (
        <div class="task-ask-lines">
            {lines.map((l) => <div key={l.id} class="task-ask-line">{l.text}</div>)}
            {refused.map((t, i) => <div key={`r${i}`} class="task-ask-refused">{t}</div>)}
        </div>
    );
}
