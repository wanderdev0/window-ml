// task-line.tsx — a detached call's result as the calm surfaces draw it: one quiet line in the run's flow, which opens to
// the exact text the model got (docs/spec/ASYNC_CALLS.md, mode 1).

import { imageRefusedNote } from "../../raster";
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
 *  @gallery-flow picture tests/gallery-flows/TaskResultLine.mjs {"task": "t7b8c9d", "text": "[task t7b8c9d done after 52 s: Returned an image.]", "end": {"status": "done", "ms": 52000, "code": null}, "image": "data:image/png;base64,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fPkKMDxovnz58uUrwALsQfPly5evAAuwB82XL1++fAVYgD1ovnz58hVgAfag+fLly5evAAswX758+fIVYAH2oPny5cuXrwB70Hz58uXLV4AF2IPmy5cvXwGGB82XL1++fAVYgD1ovnz58hVgAfag+fLly5evAAuwB82XL1++AizAHjRfvnz58hVgAebLly9fvgIswB40X758+fIVYA+aL1++fPkKsAB70Hz58uUrwLrrQfPly5cvXwEWYA+aL1++fAVYgD1ovnz58uUrwALsQfPly5evAAuwB82XL1++fAVYgPny5cuX7zcBNjBfvnz58uUrwAbmy5cvX74CbGC+fPny5ctXgA3Mly9fvnwF2MB8+fLly5evAHvQfPny5ctXgA3Mly9fvnz5CjBfvnz58uUrwAbmy5cvX74CbGC+fPny5ctXgA3Mly9fvnwF2MB8+fLly5evABuYL1++fPkKsIH58uXLly9fAfag+fLly5evABuYL1++fPnyFWC+fPny5ctXgA3Mly9fvnwF2MB8+fLly5evABuYL1++fPkKsIH58uXLly9fATYwX758+fIVYAPz5cuXL1++Amxgvnz58uUrwAbmy5cvX758BZgvX758+fIVYAPz5cuXL18BNjBfvnz58uUrwAbmy5cvX74CbGC+fPny5ctXgA3Mly9fvnwF2MB8+fLly5evABuYL1++fPkKsIH58uXLly9fAebLly9fvnwF2MB8+fLly1eADcyXL1++fPkKsIH58uXLl68AG5gvX758+fIVYAPz5cuXL18BNjBfvnz58uUrwAbmy5cvX74CbGC+fPny5ctXgPny5cuXL18BNjBfvnz58hVgA/Ply5cvX74CbGC+fPny5SvABubLly9fvnwF2MB8+fLly1eADcyXL1++fPkKsIH58uXLl68AG5gvX758+fIVYA+aL1++fPkKsIH58uXLl68AG5gvX758+fIVYAPz5cuXL18BNjBfvnz58uUrwAbmy5cvX74CbGC+fPny5ctXgA3Mly9fvnwF2MB8+fLly5evAHvQfPny5ctXgA3Mly9fvnwF2MB8+fLly5evABuYL1++fPkKsIH58uXLly9fATYwX758+fIVYAPz5cuXL1++Amxgvnz58uUrwAbmy5cvX758BdiD5suXL1++Amxgvnz58uUrwAbmy5cvX758BdjAfPny5ctXgA3Mly9fvnz5CrCB+fLly5evABuYL1++fPnyFWAD8+XLly9fATYwX758+fLlK8AeNF++fPnyFWAD8+XLly9fATYwX758+fLlK8AG5suXL1++Amxgvnz58uXLV4ANzJcvX758BdjAfPny5cuXrwAbmC9fvnz5CrCB+fLly5cvXwH2oPny5cuXrwAbmC9fvnz58hVgvnz58uXLV4ANzJcvX758BdjAfPny5cuXrwAbmC9fvnz5CrCB+fLly5cvXwE2MF++fPnyFWAD8+XLly9fvgLsQfPly5cvXwE2MF++fPny5VssQRma+4T73pgAAAAASUVORK5CYII="}
 *  @gallery-flow refused tests/gallery-flows/TaskResultLineRefused.mjs {"task": "t2e3f4a", "text": "[task t2e3f4a done after 9 s: Returned an image.]", "end": {"status": "done", "ms": 9000, "code": null}, "imageRefused": "type"}
 *  @gallery failed {"task": "t9f8e7d", "text": "[task t9f8e7d failed after 3 s: Failed: ml.sh: the host went away]", "end": {"status": "failed", "ms": 3000, "code": null}}
 *  @gallery cancelled {"task": "t4c5d6e", "text": "[task t4c5d6e cancelled after 12 s: ml.sh exit SIGTERM, not ok; stdout empty; stderr empty]", "end": {"status": "cancelled", "ms": 12000, "code": null}} */
export function TaskResultLine({ task, text, end, image, imageRefused, omitted }: { task: string; text: string; end?: TaskEndView; image?: string; /** why the model's picture is not kept */ imageRefused?: "type" | "size"; /** what a hub left out of the event (fit-event.ts) */ omitted?: string[] | "all" }) {
    return (
        <div class="arun-note task-line" data-task={task}>
            <Disclosure label={taskLineText(task, end)}>
                <pre class="task-line-raw">{text}</pre>
                {image ? <div class="r-image"><ClickableImg src={image} alt={`Image from task ${task}`} /></div> : null}
                {imageRefused ? <div class="dim">{imageRefusedNote(imageRefused)}</div> : null}
                {omitted ? <div class="dim">{OMITTED_NOTE}</div> : null}
            </Disclosure>
        </div>
    );
}
