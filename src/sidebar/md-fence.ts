// md-fence.ts — fenced code blocks the way CommonMark reads them: opened by three or more backticks or tildes, closed by a line of the same character at least as long.

/** A line without the carriage return a CRLF text leaves at its end, which is no part of a fence line. The lines of the code keep theirs: they are the text as it was written. */
const bare = (line: string): string => line.replace(/\r$/, "");
/** An opening fence line: up to three spaces of indent, then 3+ backticks (no backtick in the info string) or 3+ tildes. */
const OPEN = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})(.*)$/;

/** The fence a line opens, or null: its character, its length and the language word of its info string. */
export function openingFence(line: string): { ch: "`" | "~"; n: number; lang: string } | null {
    const m = OPEN.exec(bare(line));
    return m ? { ch: m[2][0] as "`" | "~", n: m[2].length, lang: m[3].trim().split(/\s+/)[0] ?? "" } : null;
}

/** Does `line` close a fence of `ch` × `n`: the same character, at least as many, and nothing else on the line. */
export function closesFence(line: string, ch: string, n: number): boolean {
    const m = /^ {0,3}(`+|~+)[ \t]*$/.exec(bare(line));
    return !!m && m[1][0] === ch && m[1].length >= n;
}

/** The fence still OPEN at the end of `lines` (a streaming reply cut mid-block): where it began and what opened it. */
export function openFenceAt(lines: string[]): { at: number; ch: "`" | "~"; n: number; lang: string } | null {
    let cur: { at: number; ch: "`" | "~"; n: number; lang: string } | null = null;
    lines.forEach((l, i) => {
        if (cur) { if (closesFence(l, cur.ch, cur.n)) cur = null; return; }
        const o = openingFence(l);
        if (o) cur = { at: i, ...o };
    });
    return cur;
}

/** `src` with each fenced block replaced by `fn(lang, code)`. A fence with a language word that is never closed runs to the end, as CommonMark reads it; a bare one that is never closed is left as text;
 *  text outside the fences is returned unchanged for the caller's own passes. */
export function replaceFences(src: string, fn: (lang: string, code: string) => string): string {
    let out = "", at = 0;
    for (const f of fencesOf(src)) { out += src.slice(at, f.from) + fn(f.lang, f.code); at = f.to; }
    return out + src.slice(at);
}

/** A triple-backtick run opened in the MIDDLE of a line, which no CommonMark reader treats as a fence and `markdown()` does: its
 *  language word and its code. Looked for once the whole-line fences are out of the text ({@link fencesOf}). */
export const MIDLINE_FENCE = /```(\w*)\n?([\s\S]*?)```/g;

/**
 * Each fenced block {@link replaceFences} replaces, in order: its offsets (whole lines, without the last line's break), its
 * language, its code and whether a line closes it. For a reader that must agree with the renderer about what a fence is, and keep the text's offsets.
 */
export function fencesOf(src: string): { from: number; to: number; lang: string; code: string; closed: boolean }[] {
    const lines = src.split("\n"), starts: number[] = [], out: { from: number; to: number; lang: string; code: string; closed: boolean }[] = [];
    for (let i = 0, at = 0; i < lines.length; at += lines[i++].length + 1) starts.push(at);
    for (let i = 0; i < lines.length; i++) {
        const o = openingFence(lines[i]);
        if (!o) continue;
        let j = i + 1;
        while (j < lines.length && !closesFence(lines[j], o.ch, o.n)) j++;
        // A bare fence line with nothing after it to close it is most likely the CLOSER of a block opened mid-line
        // (`here: ```js`), not an opener: left as text for the caller's mid-line pass.
        if (!o.lang && j >= lines.length) continue;
        out.push({ from: starts[i], to: j < lines.length ? starts[j] + lines[j].length : src.length, lang: o.lang, code: lines.slice(i + 1, j).join("\n"), closed: j < lines.length });
        i = j;
    }
    return out;
}

/** What stands for a character of a fence set aside: no backtick, tilde or line break, so nothing pairs through it. */
const FILL = "\uE000";

/**
 * The blocks of a reply SO FAR, for drawing it while it streams: the ranges already closed, and the fence still open, found by
 * the same two passes `markdown()` makes. A bare fence line inside or at the end of a block opened mid-line opens nothing.
 */
export function blocksSoFar(src: string): { closed: [number, number][]; open: { at: number; ch: "`" | "~"; n: number } | null } {
    const whole = fencesOf(src), last = whole.at(-1), end = last && !last.closed ? last.from : src.length;   // only the last can be unclosed
    const closed = whole.filter((f) => f.closed).map((f): [number, number] => [f.from, f.to]);
    let rest = "", from = 0;
    for (const [a, b] of closed) { rest += src.slice(from, a) + FILL.repeat(b - a); from = b; }
    rest += src.slice(from, end);
    const mid = [...rest.matchAll(MIDLINE_FENCE)].map((m): [number, number] => [m.index, m.index + m[0].length]);
    const openAt = (at: number, o: { ch: "`" | "~"; n: number }) => ({ closed: [...closed, ...mid].filter(([, b]) => b <= at), open: { at, ch: o.ch, n: o.n } });
    let at = 0;
    for (const line of rest.split("\n")) {
        const o = openingFence(line), run = at + line.search(/[`~]/);
        if (o && !mid.some(([a, b]) => a < run && b > run)) return openAt(at, o);
        at += line.length + 1;
    }
    const tail = end < src.length ? openingFence(src.slice(end).split("\n", 1)[0]) : null;
    return tail ? openAt(end, tail) : { closed: [...closed, ...mid], open: null };
}
