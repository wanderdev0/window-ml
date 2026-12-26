// task-output.tsx — a task's output in its open detail: the reads that feed it (TASK_TAIL) and the box that draws it. docs/spec/CHAT_PAGE.md, "The data: TASK_TAIL".

import { useState, useEffect, useRef } from "preact/hooks";
import { TaskTailText, type TaskRow, type TaskTailAnswer } from "../contract";
import { services } from "../sidebar/services";
import { rowKey } from "./task-rows";

/** How often the open detail asks for the task's output again while it is on screen and the task runs. A push feed replaces it. */
export const TASK_TAIL_MS = 1000;

/** What the output box says for one answer of `taskTail`: the text, or the executor's own sentence where there is none. */
function outputState(a: TaskTailText): TaskOutputState {
    return a.text ? { kind: "text", text: a.text } : { kind: "absent", sentence: a.absent ?? "" };
}

/**
 * One task's output for its open detail: `taskTail` asked now and every {@link TASK_TAIL_MS}, only while the detail is open AND the
 * document is visible AND the task runs. It stops when the detail closes, when the document is hidden (and asks again as it is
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
    // A different task, or the same one shown again, starts from "Reading output…", not from what it said before.
    useEffect(() => { setState({ kind: "loading" }); }, [key, open]);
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
            try { answer = await read(row.owner.session, row.owner.run, row.id); } catch { answer = null; }
            if (!live || mine !== latest) return;
            const again = next();
            if (!answer) setState({ kind: "error", retrying: again });
            else if (!answer.same) setState(outputState(answer));   // `same`: what is drawn stands
            if (again) timer = setTimeout(() => void once(), TASK_TAIL_MS);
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
    | { kind: "text"; text: string }
    | { kind: "absent"; sentence: string }
    | { kind: "error"; retrying: boolean };

/** The output box's words for the states that carry none of their own. */
export const OUTPUT_WORDS = { queued: "Nothing of it has run yet.", loading: "Reading output…", errorRetrying: "Could not read the output; trying again.", error: "Could not read the output." };

/**
 * The output as typed, in a box that stays at its newest line while the task runs, unless the person scrolled up in it (they
 * are back at the bottom again when they scroll down to it).
 */
export function OutputText({ text, follow }: { text: string; follow: boolean }) {
    const box = useRef<HTMLPreElement>(null);
    const pinned = useRef(true);   // state: plumbing — whether the box was at its end before the text last changed
    useEffect(() => {
        const el = box.current;
        if (el && follow && pinned.current) el.scrollTop = el.scrollHeight;
    }, [text, follow]);
    const onScroll = () => {
        const el = box.current;
        if (el) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
    };
    return <pre class="task-out" ref={box} onScroll={onScroll}>{text}</pre>;
}
