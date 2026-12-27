// task-line.tsx — a detached call's result as the calm surfaces draw it: one quiet line in the run's flow, which opens to
// the exact text the model got (docs/spec/ASYNC_CALLS.md, mode 1).

import { OMITTED_NOTE } from "../../session/fit-event";
import { Disclosure } from "../disclosure";
import { ClickableImg } from "../ui-kit";

/** How a task ended, as `agent-task-say` carries it. */
export interface TaskEndView { status: string; ms: number; code: number | null }

/** The line's words: a mark, the task, how it ended, how long it ran, and the exit code when there is one. */
export function taskLineText(task: string, end?: TaskEndView): string {
    if (!end) return `task ${task} finished`;
    const mark = end.status === "done" ? "✓" : end.status === "failed" ? "✗" : "–";
    const verb = end.status === "done" ? "finished" : end.status;
    // Under a second reads "<1 s", never "0 s": a task that detached with a small expectMs can end that soon.
    return [`${mark} task ${task} ${verb}`, end.ms < 1000 ? "<1 s" : `${Math.round(end.ms / 1000)} s`, ...(end.code !== null ? [`exit ${end.code}`] : [])].join(" · ");
}

/** A DETACHED CALL'S RESULT on the calm surfaces (the chat page's calm view, the HUD card): one quiet line in the style
 *  of the worker's notes, never a bubble on the person's side, with no Copy or Edit. It opens to the exact text the run
 *  inbox gave the model, with the picture the model was given beside it under the text (checked by the reducer, never
 *  here: `image` is drawn as handed in). The dev view draws the labelled `UserBubble` instead; CSS hides one of the two (`.task-line`,
 *  sidebar.css).
 *  @group sidebar/transcript
 *  @gallery done {"task": "t1a2b3c", "text": "[task t1a2b3c done after 47 s: ml.sh exit 0, ok; stdout empty; stderr empty]", "end": {"status": "done", "ms": 47000, "code": 0}}
 *  @gallery-flow picture tests/gallery-flows/TaskResultLine.mjs {"task": "t7b8c9d", "text": "[task t7b8c9d done after 52 s: Returned an image.]", "end": {"status": "done", "ms": 52000, "code": null}, "image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAABHUlEQVR4nO3OWUpDURCE4V6d8zxbzhpnbeet1CJEREREREREJIiIiLvoTdgEkWvEmNx7Es/Dgf+xi/5Ejy2qRE8sqkRPLapEzyyqRM8tqkQvLKpELy2qRK8sqkSvLapEbyyqRG/tt/qJAWKQGCKGiRqXARO9s6p6iF6ij6gCjRCjxJjLfkwCJnpv2bqJP0Hjbvq+Cpjog33VRdQJmnBTZhiqI0L00bwOopNoCDRJwFmVeZAOiQqobO1EbtCUm8pWvAPiE9RGFARNu+nJirRPBAbNuOnZ8rVHNAU066YXa6gdYpdoImiOmHfWq9UV0SLQgpverHbbftNK0CKxRJT867tl2yA2iS3i30DLxAqxSqwR60QCJVACJVAC5QB9ADmtF2/6Wzm7AAAAAElFTkSuQmCC"}
 *  @gallery failed {"task": "t9f8e7d", "text": "[task t9f8e7d failed after 3 s: Failed: ml.sh: the host went away]", "end": {"status": "failed", "ms": 3000, "code": null}}
 *  @gallery cancelled {"task": "t4c5d6e", "text": "[task t4c5d6e cancelled after 12 s: ml.sh exit SIGTERM, not ok; stdout empty; stderr empty]", "end": {"status": "cancelled", "ms": 12000, "code": null}} */
export function TaskResultLine({ task, text, end, image, omitted }: { task: string; text: string; end?: TaskEndView; image?: string; /** what a hub left out of the event (fit-event.ts) */ omitted?: string[] | "all" }) {
    return (
        <div class="arun-note task-line" data-task={task}>
            <Disclosure label={taskLineText(task, end)}>
                <pre class="task-line-raw">{text}</pre>
                {image ? <div class="r-image"><ClickableImg src={image} alt={`Image from task ${task}`} /></div> : null}
                {omitted ? <div class="dim">{OMITTED_NOTE}</div> : null}
            </Disclosure>
        </div>
    );
}
