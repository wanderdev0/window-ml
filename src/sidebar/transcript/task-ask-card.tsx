// task-ask-card.tsx — a detached cell's ask on the panel: its line on the step that detached the cell (settled ones and counted refusals in the opened step only), and whether one waits for the person.

// A task ask (docs/spec/ASYNC_CALLS.md, "Asks from a detached cell") is a call a DETACHED cell made that needs the person,
// raised after the step that started the cell has returned, often after its turn has ended. It is not on any step's
// event: it arrives as its own `agent-task-ask` events, folded to one entry per ask id (`foldTaskAsk`, task-asks.ts), and
// is answered under `task.seq` (`taskSeqOf`). Its outcome is the worker's event alone. The card a waiting ask is answered
// on (the deck) is not drawn yet; no product caller raises a task ask until the wiring PR.

import { ASK_ID } from "../../approval-key";
import { decidedSteps, askKey } from "../ui-kit";
import { TASK_ASK_ELSEWHERE, TASK_ASK_LOST, taskAskLine, taskAskWaitsElsewhere, taskCardLook, taskRefusedLines, taskSeqOf, type HeldTaskAsk } from "../../task-asks";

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

/** What a step draws of its task asks: a line for each the person was shown, marked where its cell still waits on it
 *  (`taskAskWaitsElsewhere`), and the counted lines of the refused. */
function stepRows(asks: readonly HeldTaskAsk[], live: boolean, tasksRun: boolean | undefined): { lines: { id: string; text: string; waits: boolean }[]; refused: string[] } {
    const now = Date.now();
    const lines = asks.filter((a) => !a.refused).map((a) => {
        const look = taskCardLook(a, { live, now, expired: false });
        const waits = look === "lost" && taskAskWaitsElsewhere(a, { tasksRun, now });
        return { id: a.id, waits, text: look === "waiting" || look === "expired" ? null : look !== "lost" ? taskAskLine(a, look) : waits ? TASK_ASK_ELSEWHERE : TASK_ASK_LOST };
    }).filter((l): l is { id: string; text: string; waits: boolean } => !!l.text);
    return { lines, refused: taskRefusedLines(asks) };
}

/**
 * How many of a step's ended task asks {@link TaskAskStepLines} says something of: one per line, and every call refused
 * without a card, which its counted line stands for. One that still waits is not counted.
 * @param asks the run's held task asks at this step
 * @param live whether the run is live on this surface
 * @param tasksRun whether the runtime reports a running task for the run
 * @returns the count, 0 when there is nothing to draw
 */
export function taskAskStepCount(asks: readonly HeldTaskAsk[], live: boolean, tasksRun?: boolean): number {
    return stepRows(asks, live, tasksRun).lines.filter((l) => !l.waits).length + asks.filter((a) => a.refused).length;
}

/**
 * A step's task asks once they no longer wait: the settled line of each the person was shown (the worker's own state, in
 * the spec's words), a waiting one whose run is not live as lost, or as still waiting when its cell does
 * (`taskAskWaitsElsewhere`), and one counted line per cause for the calls refused without a card. On the step that detached the cell, where the Markdown export prints them too.
 * @gallery settled and refused lines {"asks":[{"id":"a0123456789abcdef01234567","kind":"sh","state":"denied","rest":true,"raisedAt":0,"answeredAt":1,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":0},"facts":{}},{"id":"a1123456789abcdef01234567","kind":"sh","state":"denied","refused":"rest","note":"refused","raisedAt":2,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":0},"facts":{}},{"id":"a2123456789abcdef01234567","kind":"sh","state":"denied","refused":"rest","note":"refused","raisedAt":3,"task":{"id":"t1","step":3,"localStep":2,"seq":7,"detachedAt":0},"facts":{}}],"live":true}
 * @group approval
 * @param asks the run's held task asks at this step
 * @param live whether the run is live on this surface
 * @param tasksRun whether the runtime reports a running task for the run (`services().tasksRun`)
 * @param only `waiting`: just the lines of those the cell still waits on; `ended`: everything else; absent: all
 */
export function TaskAskStepLines({ asks, live, tasksRun, only }: { asks: readonly HeldTaskAsk[]; live: boolean; tasksRun?: boolean; only?: "waiting" | "ended" }) {
    const { lines: all, refused: counted } = stepRows(asks, live, tasksRun);
    const lines = only ? all.filter((l) => l.waits === (only === "waiting")) : all;
    const refused = only === "waiting" ? [] : counted;
    if (!lines.length && !refused.length) return null;
    return (
        <div class="task-ask-lines">
            {lines.map((l) => <div key={l.id} class="task-ask-line">{l.text}</div>)}
            {refused.map((t, i) => <div key={`r${i}`} class="task-ask-refused">{t}</div>)}
        </div>
    );
}
