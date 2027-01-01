// task-output.tsx — a task's output in its open detail: the reads that feed it (TASK_TAIL) and the box that draws it. docs/spec/CHAT_PAGE.md, "The data: TASK_TAIL".

import type { ComponentChildren } from "preact";
import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { readMarks, type TimeMark } from "../agent/kept-output";
import { TaskTailText, type TaskRow, type TaskTailAnswer } from "../contract";
import { Portal } from "../sidebar/dialog";
import { IconClose, IconExpand, IconSearch, IconTimer } from "../sidebar/icons";
import { services } from "../sidebar/services";
import { codeLineNumbers, OUTTS_KEY, showOutTimes } from "../sidebar/store";
import { revealSideways, TimedOutput, useFind } from "../sidebar/transcript/render-panel";
import { cursorTip, cursorTipOn } from "../sidebar/ui-kit";
import { keepMatch, restorePlace, takePlace, type Place } from "./keep-place";
import { OverlayShell } from "./overlay-shell";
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
 * The box's place when there is no text to draw: the reading or failed-read words, or the executor's own sentence. Nothing for an empty sentence.
 * @group chat
 * @gallery {"output":{"kind":"loading"}}
 */
export function OutputNote({ output }: { output: Exclude<TaskOutputState, { kind: "text" }> }) {
    if (output.kind === "absent" && !output.sentence) return null;
    return <p class="task-out task-out-note">{output.kind === "loading" ? OUTPUT_WORDS.loading
        : output.kind === "absent" ? output.sentence
        : output.retrying ? OUTPUT_WORDS.errorRetrying : OUTPUT_WORDS.error}</p>;
}

/** How many of the output's last lines a phone's row shows. */
export const PEEK_LINES = 4;

/** The last {@link PEEK_LINES} lines of `text`, a final newline not counted as a line. */
const lastLines = (text: string): string => text.replace(/\n$/, "").split("\n").slice(-PEEK_LINES).join("\n");

/**
 * The page-wide pane a phone reads a task's output in: the task's summary, a close button, and the output. Esc, Back and
 * the close button ask `onClose`. It puts one history entry under itself, so Back closes it and not the view beneath,
 * and takes the entry away when closed another way.
 */
function OutputPane({ name, onClose, children }: { name: string; onClose: () => void; children: ComponentChildren }) {
    const closeButton = useRef<HTMLButtonElement>(null);
    const ask = useRef(onClose);   // state: plumbing — the latest `onClose`, for the listeners added once
    ask.current = onClose;
    useLayoutEffect(() => {
        const mark = crypto.getRandomValues(new Uint32Array(2)).join("-");   // random: `history.state` outlives a reload, so a count would meet its own old marks
        history.pushState({ mlPane: mark }, "");
        const ours = () => history.state?.mlPane === mark;
        const onPop = () => { if (!ours()) ask.current(); };
        // Capture, and stopped here: a dialog or a sheet under the pane listens for Escape too and would close with it.
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            // An open find takes its own Escape first (OutputText).
            if ((e.target as Element).closest?.(".task-outwrap")?.querySelector(".r-find")) return;
            e.preventDefault(); e.stopPropagation();
            ask.current();
        };
        addEventListener("popstate", onPop);
        addEventListener("keydown", onKey, true);
        closeButton.current?.focus();
        return () => {
            removeEventListener("popstate", onPop);
            removeEventListener("keydown", onKey, true);
            if (ours()) history.back();
        };
    }, []);
    return (
        <OverlayShell cls="chat-overlay-task" label="Task output" name={name} onClose={onClose}
            controls={<button ref={closeButton} type="button" class="hbtn" aria-label="Close" {...cursorTipOn("Close (Esc)")} onClick={onClose}><IconClose /></button>}>
            {children}
        </OverlayShell>
    );
}

/**
 * A task's output where its detail stands. On a wide or mouse-driven window, the box ({@link OutputText}), or the "Output"
 * heading over the sentence that stands for it. On a phone, the
 * last {@link PEEK_LINES} lines and one button that opens the box in a pane over the page, where its find and time switch
 * are. An open pane stays open if the window stops being a phone's (a rotated screen).
 * @param name the task's summary, the pane's title; from outside, so a text node only
 * @param phone the window has the phone layout (narrow.ts `useLayout`)
 * @group chat
 * @gallery none draws by the window's layout; `TaskRowView`'s detail variants draw the box
 */
export function TaskOutput({ name, output, running, phone }: { name: string; output: TaskOutputState; running: boolean; phone: boolean }) {
    const [open, setOpen] = useState(false);
    const opener = useRef<HTMLButtonElement>(null);
    const box = output.kind === "text"
        ? <OutputText text={output.text} marks={output.marks} earlier={output.earlier} follow={running} />
        : null;
    const note = output.kind === "text" ? null : <OutputNote output={output} />;
    if (!phone && !open) return box ?? <><h4 class="task-detail-h">Output</h4>{note}</>;
    const close = () => { cursorTip.value = null; setOpen(false); opener.current?.focus({ preventScroll: true }); };
    return (
        <div class="task-outwrap">
            <div class="task-out-head">
                <h4 class="task-detail-h">Output</h4>
                {output.kind === "text" || open ? (
                    <button ref={opener} type="button" class="tt hbtn task-out-btn task-out-open" aria-label="Open output" aria-haspopup="dialog" aria-expanded={open}
                        {...cursorTipOn("Open the output")} onClick={() => { cursorTip.value = null; setOpen(true); }}><IconExpand /></button>
                ) : null}
            </div>
            {output.kind !== "text" ? note
                : <div class="task-outbox">
                    {output.text
                        ? <div class="task-out task-out-peek"><TimedOutput text={lastLines(output.text)} visible="prose" /></div>
                        : output.earlier ? <p class="task-out-earlier">{EARLIER_WORDS}</p> : null}
                </div>}
            {open ? <Portal><OutputPane name={name} onClose={close}>{box ?? note}</OutputPane></Portal> : null}
        </div>
    );
}

/**
 * A task's output as typed (an http(s) address a link, a control, direction or invisible character its marker), in a box that follows its newest line while the task runs unless the person scrolled up in it.
 * A redraw keeps the reader's place (keep-place.ts). With usable line times it has the toggle for them, the same setting as
 * Settings → Appearance; it has a find over the output, by its button or Ctrl/Cmd+F.
 * @group chat
 * @gallery none needs a tasks surface around it; `TaskRowView`'s detail variants draw it
 */
export function OutputText({ text, marks, earlier = false, follow }: { text: string; marks?: TimeMark[] | null; earlier?: boolean; follow: boolean }) {
    const box = useRef<HTMLDivElement>(null);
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
    return (
        <div class="task-outwrap" onKeyDown={onKeyDown}>
            <div class="task-out-head">
                <h4 class="task-detail-h">Output</h4>
                {marks ? (
                    <button type="button" class="tt hbtn task-out-btn task-out-times" aria-pressed={times}
                        aria-label={times ? "Hide the time each line was printed" : "Show the time each line was printed"}
                        {...cursorTipOn(times ? "The time each line was **printed**. Click to hide it." : "Timestamps are **hidden**. Click to show when each line was printed.")}
                        onClick={() => { cursorTip.value = null; showOutTimes.value = !times; services().savePref(OUTTS_KEY, !times); }}>
                        <IconTimer off={!times} />
                    </button>
                ) : null}
                <button type="button" class="tt hbtn task-out-btn task-out-find" aria-label="Find in output" aria-expanded={find.findOpen}
                    {...cursorTipOn("Find in this output")} onClick={() => { cursorTip.value = null; if (find.findOpen) closeFind(); else find.open(); }}><IconSearch /></button>
            </div>
            {find.bar}
            <div class="task-outbox">
                {earlier ? <p class="task-out-earlier">{EARLIER_WORDS}</p> : null}
                <div class="task-out" ref={box} tabIndex={0} aria-label="Task output" role="region" onScroll={onScroll}>
                    {text ? <TimedOutput text={text} marks={marks ?? undefined} visible="prose" /> : null}
                </div>
            </div>
        </div>
    );
}
