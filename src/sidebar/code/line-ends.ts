// line-ends.ts — where a language ends a line at a character other than a line feed, and the text with a line feed after each, so code is drawn with the lines its engine reads.

import { lineMapBetween } from "../../line-map";
import { quotedStrings } from "./js-tokens";

/** A line end that is no line feed and not the first half of CRLF: for JavaScript, and for Python. */
const LONE_JS = /\r(?!\n)|[\u2028\u2029]/g, LONE_PY = /\r(?!\n)/g;   // state: fixed
const LONE: Readonly<Record<string, RegExp>> = { javascript: LONE_JS, js: LONE_JS, jsx: LONE_JS, typescript: LONE_JS, ts: LONE_JS, tsx: LONE_JS, python: LONE_PY, py: LONE_PY };   // state: fixed

/** Whether `text` ends a line, in `lang`, at a character that is not a line feed nor part of CRLF. */
export const hasLoneLineEnd = (text: string, lang?: string): boolean => text.search(LONE[lang ?? ""] ?? /$^/) >= 0;

/**
 * Where a line feed goes for every line of `text` to be drawn on its own: after each carriage return with no line feed
 * behind it and, in JavaScript, each U+2028 and U+2029 outside a quoted string (in one of those the two are text).
 * @param text the code
 * @param lang the language it is drawn in; one without such line ends has none
 * @returns offsets into `text`, ascending
 */
export function lineEndBreaks(text: string, lang?: string): number[] {
    if (!hasLoneLineEnd(text, lang)) return [];
    const ends = [...text.matchAll(LONE[lang!])].map((m) => m.index);
    if (LONE[lang!] === LONE_PY) return ends.map((at) => at + 1);
    const strings = quotedStrings(text);
    return ends.filter((at) => text[at] === "\r" || !strings.some(([from, to]) => at >= from && at < to)).map((at) => at + 1);
}

/** `text` with a line feed at each of `breaks` ({@link lineEndBreaks}). */
export function withBreaks(text: string, breaks: readonly number[]): string {
    if (!breaks.length) return text;
    return [0, ...breaks].map((from, i) => text.slice(from, breaks[i])).join("\n");
}

/**
 * The engine's line → the drawn line, for an error or a mark that names a line of `text`; null where none moved, or where a
 * reflow is not the same code. An engine counts every line end, one inside a quoted string too, where no break is drawn.
 * @param text the code as written
 * @param shown the code as drawn (`displaySource`)
 * @param lang the language it is drawn in
 */
export function shownLineMap(text: string, shown: string, lang?: string): number[] | null {
    if (shown === text && !hasLoneLineEnd(text, lang)) return null;
    if (!hasLoneLineEnd(text, lang)) return lineMapBetween(text, shown);
    const breaks = new Set(lineEndBreaks(text, lang)), map: number[] = [];
    map[1] = 1;
    let drawn = 1;
    for (const m of text.matchAll(LONE[lang!] === LONE_PY ? /\r\n|[\n\r]/g : /\r\n|[\n\r\u2028\u2029]/g)) {
        if (m[0].endsWith("\n") || breaks.has(m.index + 1)) drawn++;
        map.push(drawn);
    }
    return map;
}

/** A span of `text`, moved to where {@link withBreaks} puts it: a break at its start comes before it, one at its end after it. */
export function spanWithBreaks<T extends { start: number; end: number }>(span: T, breaks: readonly number[]): T {
    return { ...span, start: span.start + breaks.filter((b) => b <= span.start).length, end: span.end + breaks.filter((b) => b < span.end).length };
}
