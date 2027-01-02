// py-traceback.ts — a cell's traceback as the model reads it: the worker says which pieces are frames, the host cuts whole library frames first.
//
// The worker's harness formats the exception (PY_TRACEBACK) and sends, beside the text, `[length, kind]` pairs taken
// from the traceback's own frame records, so the host never reads a frame out of the text: a message can spell
// `File "<python_exec>", line 1` or the note below and it stays message text. The pairs come from a sandbox that ran
// the cell's code, so they are untrusted: used only when they are non-negative whole lengths that cover the text
// exactly, else the text is cut as head and end.

import type { RawCut } from "../dom/dom";

/** A piece's kind: a frame of a file that is not the cell's. */
export const LIBRARY_FRAME = 0;
/** A piece's kind: a frame of the cell's own file. */
export const CELL_FRAME = 1;
/** A piece's kind: anything else (the header, a message, a chain separator). */
export const OTHER_TEXT = 2;

/** One piece of an error's text: its length in UTF-16 units, and its kind. */
export type ErrorPiece = [length: number, kind: number];

/** A span the scrub will mask: where it starts and ends in the raw text, and the length of what replaces it. */
export type MaskSpan = [start: number, end: number, masked: number];

/** The least room the error's own message is bounded into before the whole text is cut instead. */
const ERROR_ROOM = 400;

/** Higher is kept longer: a masked span that crosses pieces belongs to the one of these it touches. */
const KEEP = [0, 2, 1];

/** `pieces` when they are well formed and cover `text` exactly, else null. */
function readPieces(pieces: unknown, text: string): ErrorPiece[] | null {
    if (!Array.isArray(pieces)) return null;
    let at = 0;
    for (const p of pieces) {
        if (!Array.isArray(p) || p.length !== 2 || !Number.isSafeInteger(p[0]) || p[0] < 0 || ![LIBRARY_FRAME, CELL_FRAME, OTHER_TEXT].includes(p[1])) return null;
        at += p[0];
    }
    return at === text.length ? pieces as ErrorPiece[] : null;
}

/** The pieces' boundaries (each start, then the text's end) moved off every span, so no span is in two pieces. */
function offSpans(pieces: readonly ErrorPiece[], spans: readonly MaskSpan[]): number[] {
    const at = [0];
    for (const [n] of pieces) at.push(at[at.length - 1] + n);
    for (const [start, end] of spans) {
        let first = 0;
        while (first < pieces.length && at[first + 1] <= start) first++;
        let last = first, best = first;
        while (last + 1 < pieces.length && at[last + 1] < end) {
            last++;
            if (KEEP[pieces[last][1]] > KEEP[pieces[best][1]]) best = last;
        }
        for (let i = first + 1; i <= last; i++) at[i] = i <= best ? Math.min(at[i], start) : Math.max(at[i], end);
    }
    return at;
}

/** The length `text.slice(from, to)` has once masked; no span crosses `from` or `to`. */
const maskedLength = (spans: readonly MaskSpan[], from: number, to: number): number =>
    spans.reduce((n, [s, e, put]) => (s >= from && e <= to ? n + put - (e - s) : n), to - from);

/**
 * The pieces of the text the scrub returns for `text`, so they still cover it: the router's scrub of a page's answer.
 * @returns the masked pieces, or null when `pieces` did not cover `text`
 */
export function maskedPieces(text: string, pieces: unknown, spans: readonly MaskSpan[]): ErrorPiece[] | null {
    const read = readPieces(pieces, text);
    if (!read) return null;
    const at = offSpans(read, spans);
    return read.map(([, kind], i) => [maskedLength(spans, at[i], at[i + 1]), kind]);
}

/**
 * The pieces for a text the worker rewrote after formatting: kept when the rewrite left everything up to the last frame
 * as it was, the rest then one piece of other text.
 * @returns the pieces for `now`, or null when an earlier part changed
 */
export function repiece(was: string, now: string, pieces: unknown): ErrorPiece[] | null {
    const read = readPieces(pieces, was);
    if (!read || was === now) return read;
    const frames = read.map(([, kind]) => kind !== OTHER_TEXT).lastIndexOf(true) + 1;
    const kept = read.slice(0, frames), upTo = kept.reduce((n, [len]) => n + len, 0);
    return now.startsWith(was.slice(0, upTo)) ? [...kept, [now.length - upTo, OTHER_TEXT]] : null;
}

/** The start and the end of `text` in at most `cap` masked characters, with today's cut note between; unchanged if it fits. */
function headAndEnd(text: string, cap: number, cut?: RawCut): string {
    if (maskedLength(cut?.spans?.(text) ?? [], 0, text.length) <= cap) return text;
    const note = (to: number): string => `… [first ${to} of ${text.length} chars]\n`;
    const room = Math.max(0, cap - note(text.length).length);
    const head = Math.floor(room / 4), tail = room - head;
    const to = cut ? cut(text, head, "head") : head;
    let from = Math.max(to, cut ? cut(text, tail, "tail") : text.length - tail);
    if ((text.charCodeAt(from) & 0xFC00) === 0xDC00) from++;
    return `${text.slice(0, to)}${note(to)}${text.slice(from)}`;
}

/**
 * The model's copy of a cell's traceback, at most `cap` characters once masked. Whole when it fits. Past that, every run
 * of library frames longer than its note becomes that note; if it is still too long, the error's message (all after the last frame) keeps its
 * head and end; if the cell's own frames leave it no room, the whole text does. Without usable pieces, head and end.
 * The kept text is raw: the scrub it crosses next masks it, and no cut or note divides a value that scrub will mask.
 * @param error the traceback as the worker sent it
 * @param pieces the worker's `errorPieces`, untrusted
 * @param cap the most characters
 * @param cut the scrub's cut, with its spans; absent, lengths are the raw ones
 */
export function cutTraceback(error: string, pieces: unknown, cap: number, cut?: RawCut): string {
    const spans = cut?.spans?.(error) ?? [];
    if (maskedLength(spans, 0, error.length) <= cap) return error;
    const read = readPieces(pieces, error);
    if (!read) return headAndEnd(error, cap, cut);
    const at = offSpans(read, spans);
    // The text with each run of library frames replaced; `lastFrame` is where what follows the last frame starts in it.
    let out = "", lastFrame = 0;
    for (let i = 0; i < read.length;) {
        const kind = read[i][1];
        let end = i + 1;
        if (kind === LIBRARY_FRAME) while (end < read.length && (read[end][1] === LIBRARY_FRAME || at[end + 1] === at[end])) end++;
        const run = error.slice(at[i], at[end]);
        const length = maskedLength(spans, at[i], at[end]);
        const note = `[… ${length} characters of library frames left out …]${run.endsWith("\n") ? "\n" : ""}`;
        out += kind === LIBRARY_FRAME && length > note.length ? note : run;
        if (kind !== OTHER_TEXT && run) lastFrame = out.length;
        i = end;
    }
    const masked = (s: string): number => maskedLength(cut?.spans?.(s) ?? [], 0, s.length);
    if (masked(out) <= cap) return out;
    const frames = out.slice(0, lastFrame), room = cap - masked(frames);
    return room >= ERROR_ROOM ? frames + headAndEnd(out.slice(lastFrame), room, cut) : headAndEnd(out, cap, cut);
}

/**
 * Python that defines `_ml_make_traceback`, for the lockdown's harness. The maker is handed what it calls, and returns
 * two functions. `format_traceback()` takes the place of `traceback.format_exc()`: the same text, keeping its
 * `[length, kind]` pieces in a place no name reaches. `take()` hands them to the run once. A frame's kind comes from its
 * record's file name, compared exactly with `<python_exec>`, and is carried to the chunk by the order the stack's
 * formatter is read in, never by what a chunk says. Should any of it raise, the text is `format_exc`'s, with no pieces.
 */
export const PY_TRACEBACK = /* python */ `
def _ml_make_traceback(exception, format_exc, TracebackException, te_format, stack_format, frame_format, type_, id_, len_, encode, BaseException_):
    last = [None]
    def pieces_of(exc):
        te = TracebackException(type_(exc), exc, exc.__traceback__, compact=True)
        kinds = {}
        now = [${OTHER_TEXT}]   # the kind of the chunk te_format is yielding: it re-indents each, so the object is another
        def mark(stack):
            def frame(fs, **kw):
                s = frame_format(stack, fs, **kw)
                if s is not None:
                    kinds[id_(s)] = (s, ${CELL_FRAME} if fs.filename == "<python_exec>" else ${LIBRARY_FRAME})
                return s
            def whole(**kw):
                out = stack_format(stack, **kw)
                def one_by_one():
                    last_kind = ${OTHER_TEXT}
                    for s in out:
                        hit = kinds.get(id_(s))
                        if hit is not None and hit[0] is s:
                            last_kind = hit[1]
                        now[0] = last_kind   # "[Previous line repeated ...]" goes with its frame
                        yield s
                        now[0] = ${OTHER_TEXT}
                return one_by_one()
            stack.format_frame_summary = frame
            stack.format = whole
        seen = set()
        todo = [te]
        while todo:
            x = todo.pop()
            if x is None or id_(x) in seen:
                continue
            seen.add(id_(x))
            mark(x.stack)
            todo.append(x.__cause__)
            todo.append(x.__context__)
            todo.extend(getattr(x, "exceptions", None) or ())
        chunks = []
        pieces = []
        for s in te_format(te):
            chunks.append(s)
            pieces.append([len_(encode(s, "utf-16-le", "surrogatepass")) // 2, now[0]])
        return "".join(chunks), pieces
    def format_traceback():
        last[0] = None
        try:
            text, last[0] = pieces_of(exception())
            return text
        except BaseException_:
            pass
        return format_exc()
    def take():
        pieces, last[0] = last[0], None
        return pieces
    return format_traceback, take
`;
