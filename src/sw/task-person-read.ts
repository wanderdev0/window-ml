// task-person-read.ts — a running task's output as the PERSON reads it in the task's detail (TASK_TAIL): more of what is kept than the model's tail shows, masked the same, with line times and a revision.

import { shiftMarks, type TimeMark } from "../agent/kept-output";
import { personSnapshot, type PersonSnapshot } from "./sw-scrub";

/** The most characters of a Python cell's or an exec's output the person's detail shows, from the end. */
export const PERSON_TAIL_CHARS = 48 * 1024;

/** The same for each of an `ml.sh` call's two streams. */
export const PERSON_STREAM_CHARS = 24 * 1024;

/** One output as an executor keeps it: raw, with whether output before it is gone. Or a sentence of the executor's own. */
export type KeptPart = {
    label: string;
    text: string;
    dropped: boolean;
    marks?: TimeMark[];
    /** the most characters shown */
    cap: number;
    /** the heading, told how many lines stand below it when that is not all of them; absent: the label and the lines */
    head?: (last: number | null) => string;
} | { notice: string };

/** What an executor answers for the person's read: its parts, raw, and a text that changes whenever they do. */
export interface KeptRead { parts: KeptPart[]; rev: string }

/** What the detail is answered for a running task whose output can be read. */
export type PersonRead = { same: true } | { text: string; earlier?: true; marks?: TimeMark[]; rev?: string };

/** How near a cut a line start must be for the shown text to begin there. */
const LINE_NEAR = 200;

/**
 * One part masked and cut, under its heading.
 * @param p the part
 * @param s the secrets, read once for the whole answer
 */
function shownPart(p: KeptPart, s: PersonSnapshot): { text: string; earlier: boolean; changed: boolean; marks: TimeMark[]; bare: boolean } {
    if ("notice" in p) return { text: p.notice, earlier: false, changed: false, marks: [], bare: false };
    if (!p.text && !p.dropped) return { text: `${p.label}: nothing printed yet`, earlier: false, changed: false, marks: [], bare: false };
    const c = s.clip(p.text, p.cap, p.dropped);
    const earlier = p.dropped || c.from > 0;
    // On the masked text, so neither cut can fall inside a value: no marker holds a newline.
    let skip = 0;
    if (c.from > 0) {
        const nl = c.text.indexOf("\n");
        skip = nl >= 0 && nl < LINE_NEAR ? nl + 1 : (c.text.charCodeAt(0) & 0xFC00) === 0xDC00 ? 1 : 0;
    }
    const body = c.text.slice(skip).replace(/\r?\n$/, "");
    const lines = body ? body.split("\n").length : 0;
    const head = `${p.head ? p.head(earlier ? lines : null) : `${p.label} (${earlier ? "last " : ""}${lines} lines so far)`}:\n`;
    const marks = c.changed ? [] : shiftMarks(shiftMarks(p.marks ?? [], -(c.from + skip), body.length), head.length, head.length + body.length);
    return { text: head + body, earlier, changed: c.changed, marks, bare: !body };
}

/**
 * A running task's output for the person, read-only: the executor's kept output, masked as `forModel` masks it, in one
 * read of the secrets made AFTER the output was read. Where the kept output does not begin where the output did, the
 * first `hidden` characters are read by the scrub and never shown (docs/spec/CHAT_PAGE.md, "The data: TASK_TAIL").
 * @param read the executor's read, told how many characters are never shown
 * @param key what the revision is of, so two tasks never share one
 * @param rev the revision the asker holds
 * @returns the answer; null when the executor has nothing to read, and then its own sentence says why
 */
export async function personRead(read: (hidden: number) => KeptRead | null | Promise<KeptRead | null>, key: string, rev?: unknown): Promise<PersonRead | null> {
    const kept = await read((await personSnapshot()).hidden);
    if (!kept) return null;
    const s = await personSnapshot();
    const now = `${s.gen}:${key}:${kept.rev}`;
    if (rev === now) return { same: true };
    if (s.failed !== undefined) return { text: s.failed, rev: now };
    const parts = kept.parts.map((p) => shownPart(p, s));
    const earlier = parts.some((p) => p.earlier);
    if (earlier && parts.every((p) => p.bare)) return { text: "", earlier: true, rev: now };
    let text = "";
    const marks: TimeMark[] = [];
    for (const p of parts) {
        if (text) text += "\n";
        for (const [o, t] of p.marks) marks.push([o + text.length, t]);
        text += p.text;
    }
    return { text, ...(earlier ? { earlier: true as const } : {}), ...(marks.length && !parts.some((p) => p.changed) ? { marks } : {}), rev: now };
}
