// task-output.tsx — a task's output in its open detail: the reads that feed it (TASK_TAIL) and the box that draws it. docs/spec/CHAT_PAGE.md, "The data: TASK_TAIL".

import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { readMarks, type TimeMark } from "../agent/kept-output";
import { TaskTailText, type TaskRow, type TaskTailAnswer } from "../contract";
import { IconEye, IconEyeOff, IconSearch } from "../sidebar/icons";
import { services } from "../sidebar/services";
import { codeLineNumbers, OUTTS_KEY, showOutTimes } from "../sidebar/store";
import { revealSideways, TimedOutput, useFind } from "../sidebar/transcript/render-panel";
import { cursorTip, cursorTipOn } from "../sidebar/ui-kit";
import { keepMatch, restorePlace, takePlace, type Place } from "./keep-place";
import { rowKey } from "./task-rows";

/** How often the open detail asks for the task's output again while it is on screen and the task runs. A push feed replaces it. */
export const TASK_TAIL_MS = 1000;

/** A read that took longer than this makes the next one wait ten times as long as it took. */
const SLOW_READ_MS = 100;
/** The longest wait between two reads. */
const TASK_TAIL_MAX_MS = 5000;

/** The answer's line times when they can be used: {@link readMarks}'s, and each one a time a clock can show. */
function usableMarks(marks: unknown, text: string): TimeMark[] | null {
    const m = readMarks(marks, text);
    return m && m.every(([, t]) => !Number.isNaN(new Date(t).getTime())) ? m : null;
}

/** What the output box says for one answer of `taskTail`: the text, or the executor's own sentence where there is none. */
function outputState(a: TaskTailText): TaskOutputState {
    return a.text || a.earlier
        ? { kind: "text", text: a.text ?? "", marks: usableMarks(a.marks, a.text ?? ""), earlier: !!a.earlier }
        : { kind: "absent", sentence: a.absent ?? "" };
}

/**
 * One task's output for its open detail: `taskTail` asked now and, {@link TASK_TAIL_MS} after each answer, again (ten times
 * as long as the read took when it took over {@link SLOW_READ_MS}, at most {@link TASK_TAIL_MAX_MS}), only while the detail is open AND the
 * document is visible AND the task runs. Each read sends back the revision of what is drawn, so an unchanged output is not sent again. It stops when the detail closes, when the document is hidden (and asks again as it is
 * shown), and when the task ends, after one last read that gives the stored result. A failed read is `error`, with `retrying`
 * only when a next read is scheduled. Reads, never writes: the worker's answer changes nothing about the task.
 * @param row the task, or null
 * @param open whether its detail is open
 */
export function useTaskOutput(row: TaskRow | null, open: boolean): TaskOutputState {
    const read = services().taskTail;
    const [state, setState] = useState<TaskOutputState>({ kind: "loading" });
    const key = row ? rowKey(row) : "";
    const running = row?.status === "running";
    const rev = useRef<string | undefined>(undefined);   // state: plumbing — the revision of the output drawn, sent with the next read
    // A different task, or the same one shown again, starts from "Reading output…", not from what it said before.
    useEffect(() => { rev.current = undefined; setState({ kind: "loading" }); }, [key, open]);
    useEffect(() => {
        if (!open || !row || !read) return;
        let live = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let latest = 0;   // the newest read: an older one still in flight neither schedules nor overwrites
        const hidden = () => globalThis.document?.hidden === true;
        const next = () => live && running && !hidden();
        const once = async () => {
            clearTimeout(timer);
            const mine = ++latest;
            let answer: TaskTailAnswer | null = null;
            const asked = performance.now();
            try { answer = await read(row.owner.session, row.owner.run, row.id, rev.current); } catch { answer = null; }
            const took = performance.now() - asked;
            if (!live || mine !== latest) return;
            const again = next();
            if (!answer) { rev.current = undefined; setState({ kind: "error", retrying: again }); }
            else if (!answer.same) { rev.current = answer.rev; setState(outputState(answer)); }   // `same`: what is drawn stands
            if (again) timer = setTimeout(() => void once(), took > SLOW_READ_MS ? Math.min(TASK_TAIL_MAX_MS, took * 10) : TASK_TAIL_MS);
        };
        const onVis = () => { if (!hidden()) void once(); else { clearTimeout(timer); latest++; } };
        document.addEventListener("visibilitychange", onVis);
        if (!hidden()) void once();
        return () => { live = false; clearTimeout(timer); document.removeEventListener("visibilitychange", onVis); };
    }, [key, open, running, read]);
    return state;
}

/** What a task's output box holds: still being read, the text, the executor's own sentence for no text, or a failed read. */
export type TaskOutputState =
    | { kind: "loading" }
    /** `marks`: usable line times, else none; `earlier`: output before `text` is not in it, and `text` may be "" */
    | { kind: "text"; text: string; marks?: TimeMark[] | null; earlier?: boolean }
    | { kind: "absent"; sentence: string }
    | { kind: "error"; retrying: boolean };

/** The output box's words for the states that carry none of their own. */
export const OUTPUT_WORDS = { queued: "Nothing of it has run yet.", loading: "Reading output…", errorRetrying: "Could not read the output; trying again.", error: "Could not read the output." };

/** What the box says above an output that does not reach back to the start. */
export const EARLIER_WORDS = "Earlier output is not shown.";

/**
 * A task's output as typed, in a box that follows its newest line while the task runs unless the person scrolled up in it.
 * A redraw keeps the reader's place (keep-place.ts). With usable line times it has the toggle for them, the same setting as
 * Settings → Appearance; it has a find over the output, by its button or Ctrl/Cmd+F.
 * @group chat
 * @gallery none needs a tasks surface around it; `TaskRowView`'s detail variants draw it
 */
export function OutputText({ text, marks, earlier = false, follow }: { text: string; marks?: TimeMark[] | null; earlier?: boolean; follow: boolean }) {
    const box = useRef<HTMLElement>(null);
    const pinned = useRef(true);   // state: plumbing — whether the box was at its end before the text last changed
    // A task that ends while it is read keeps following for its last answer; one opened ended opens at its top.
    const ran = useRef(false);   // state: plumbing — whether this box has drawn a running task
    if (follow) ran.current = true;
    const times = showOutTimes.value, numbered = codeLineNumbers.value;
    const find = useFind(box, (el, r) => {
        const hit = r.getBoundingClientRect();
        el.scrollTop += hit.top - el.getBoundingClientRect().top - el.clientHeight / 3;
        revealSideways(el, r, hit);
    }, undefined, keepMatch);
    const drawing = useMemo(() => ({}), [text, marks, times, numbered]);
    const drawn = useRef<object | null>(null);   // state: plumbing — which drawing is on screen
    const place = useRef<Place | null>(null);   // state: plumbing — the reader's place in the drawing being replaced
    // Read while the old output is still on screen: the render that replaces it has not been committed.
    if (box.current && drawn.current !== drawing) place.current = takePlace(box.current);
    useLayoutEffect(() => {
        drawn.current = drawing;
        const el = box.current, was = place.current;
        place.current = null;
        if (!el) return;
        // Matches in view are being read: the box does not move them away to follow.
        const toEnd = ran.current && pinned.current && !find.matching;
        if (was) restorePlace(el, was, toEnd);
        else if (toEnd) el.scrollTop = el.scrollHeight;
    }, [drawing]);
    const onScroll = () => {
        const el = box.current;
        if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
    };
    const closeFind = () => { find.close(); box.current?.focus({ preventScroll: true }); };
    // Escape ends here while the find is open: the session window and the sheet listen for it further out.
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return find.onKey(e);
        // An Escape the find's own input already took has `defaultPrevented`, and the find may be closed by now: the box
        // can be redrawn between the two listeners.
        if (!find.findOpen && !e.defaultPrevented) return;
        e.stopPropagation();
        if (!e.defaultPrevented) { e.preventDefault(); closeFind(); }
    };
    const timed = !!marks && times;
    const Box = timed ? "div" : "pre";
    return (
        <div class="task-outwrap" onKeyDown={onKeyDown}>
            <div class="task-out-head">
                <h4 class="task-detail-h">Output</h4>
                {marks ? (
                    <button type="button" class="tt bench-times task-out-times" aria-pressed={times}
                        aria-label={times ? "Hide the time each line was printed" : "Show the time each line was printed"}
                        {...cursorTipOn(times ? "The time each line was **printed**. Click to hide it." : "Timestamps are **hidden**. Click to show when each line was printed.")}
                        onClick={() => { cursorTip.value = null; showOutTimes.value = !times; services().savePref(OUTTS_KEY, !times); }}>
                        <span class="bench-times-icon" aria-hidden="true">{times ? <IconEye /> : <IconEyeOff />}</span>
                        timestamps
                    </button>
                ) : null}
                <button type="button" class="tt hbtn task-out-find" aria-label="Find in output" aria-expanded={find.findOpen}
                    {...cursorTipOn("Find in this output")} onClick={() => { cursorTip.value = null; if (find.findOpen) closeFind(); else find.open(); }}><IconSearch /></button>
            </div>
            {find.bar}
            <div class="task-outbox">
                {earlier ? <p class="task-out-earlier">{EARLIER_WORDS}</p> : null}
                <Box class="task-out" ref={box as { current: HTMLDivElement & HTMLPreElement | null }} tabIndex={0} aria-label="Task output" role="region" onScroll={onScroll}>
                    {timed ? <TimedOutput text={text} marks={marks} /> : text}
                </Box>
            </div>
        </div>
    );
}
