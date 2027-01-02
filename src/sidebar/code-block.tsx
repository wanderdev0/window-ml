// code-block.tsx — a code block as the panel draws one: highlighted (highlight() returns safe token HTML), `format`
// beautifying JS first (exec source), numbered, marked and annotated. Apart from ui-kit so a page with no panel (the
// bench's) draws the same block; ui-kit's `Code` passes in the panel's line-number setting and cursor tooltip.

import { ApprovalSurface, VisibleText, visibleHtml } from "./visible-text";
import type { MarkForm } from "../agent/security";
import { useContext, useMemo, useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import type { ComponentChildren, RefObject } from "preact";
import type { AskSite } from "../contract";
import type { RefusedAt } from "../contract/contract-debug";
import { refusalMarkIn } from "../refused-at";
import type { AskValue } from "../ask-values";
import { paddingRows, templateSites, templateSources, type Templates } from "./code/code-templates";
import { TemplatePreview } from "./code/code-template-preview";
import { highlight, beautifyJs, htmlLines, mdInline } from "./format";
import { lineEndBreaks, shownLineMap, spanWithBreaks, withBreaks } from "./code/line-ends";
import { useCopy } from "./copy-hash";
import { IconCopy, IconCheck } from "./icons";
import { morphInto } from "./transcript/code-morph";
import { linkifyHtml, codeLinkHandlers, type CodeLinks } from "./code-links";

/** A span of `text` that was substituted for something the author did not write, with the original for a
 *  tooltip — `exec`'s expanded pointer macros. */
export interface CodeMark { start: number; end: number; from: string }

/**
 * Highlight `text`, wrapping each marked range so a reader can see WHICH part is not what was typed and
 * hover it for the original.
 *
 * Segment-by-segment rather than post-processing the highlighted HTML, because highlighting rewrites the
 * string and the offsets no longer index it. That is safe here for a specific reason: the macro never
 * expands inside a string or a comment, so every boundary falls at a token boundary and no segment can cut
 * a literal in half.
 *
 * Beautification is skipped when there are marks, for the same offset reason — reformatting moves
 * everything after the first change. Losing it costs a little on code a model wrote (usually already
 * formatted); guessing at shifted offsets would underline the wrong text, which is worse than plain.
 */
function markedHtml(text: string, lang: string | undefined, marks: CodeMark[]): string {
    const ordered = [...marks].filter(m => m.start >= 0 && m.end <= text.length && m.end > m.start).sort((a, b) => a.start - b.start);
    let out = "", at = 0;
    for (const m of ordered) {
        if (m.start < at) continue;   // overlapping marks: keep the first, never emit crossed spans
        out += highlight(text.slice(at, m.start), lang);
        // The panel's own tooltip, not the browser's `title`: a native tooltip cannot render the pointer as
        // code, waits half a second before appearing, and looks like an OS artefact rather than part of the
        // panel. `.tt-pop` is display:none and read into the floating layer on hover (see .tt-layer), so its
        // prose is never selected along with the code it annotates.
        out += `<span class="tt tt-code expanded">`
            // `wrap`, because a pointer is exactly the unbreakable long token the nowrap default clips: a
            // generated remote tool name reaches 40 characters, and the end of it is the part you hovered for.
            + `<span class="tt-pop wrap">Expanded from <code>${escapeAttr(m.from)}</code></span>`
            + `${highlight(text.slice(m.start, m.end), lang)}</span>`;
        at = m.end;
    }
    return out + highlight(text.slice(at), lang);
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The text a `Code` block will actually DRAW. Exported because the annotator has to number the same
 *  lines the reader sees: JS is beautified inside the component, so a caller reasoning about line numbers
 *  cannot get them from the text it passed in. A line the language ends at a character other than a line feed is
 *  given one (code/line-ends.ts), so the drawn lines are the engine's. */
export function displaySource(text: string, lang?: string, format?: boolean, marks?: CodeMark[]): string {
    const shown = reflowedSource(text, lang, format, marks);
    return withBreaks(shown, lineEndBreaks(shown, lang));
}

/** {@link displaySource} before its line breaks, for a view that hands the text on to something that adds them: a second
 *  pass would break after U+2028 and U+2029 twice, as they stay in the text. */
export function reflowedSource(text: string, lang?: string, format?: boolean, marks?: CodeMark[]): string {
    return format && !marks?.length && (lang === "javascript" || lang === "js") ? beautifyJs(text) : text;
}

/** What a screen reader is told of the arrow in the gutter where a cell paused. */
export const PAUSED_AT_LABEL = "Paused here, waiting for your approval";

/** What a screen reader is told of the code the read-only dialect refused. */
export const REFUSED_LABEL = "Outside the read-only dialect";

/** What a block marks as refused, in the drawn text's own lines (1-based) and columns (0-based, the end exclusive):
 *  a span where it has columns, else whole lines. */
export interface RefusedMark { line: number; endLine: number; col?: number; endCol?: number }

/** A refusal's mark as whole lines of the text drawn; `map` is written line → drawn line, null when no line moved. */
export function refusedLinesOf(m: RefusedMark, map: number[] | null): RefusedMark {
    // A span that ends at a line's column 0 holds nothing of that line.
    const last = m.endCol === 0 && m.endLine > m.line ? m.endLine - 1 : m.endLine;
    return { line: map?.[m.line] ?? m.line, endLine: map?.[last] ?? last };
}

/** JavaScript's refusal in the text drawn (`shown`, from `text`; `written` is the model's own): the span only where the two
 *  are the same, else its lines through the reflow's line map, else nothing. */
export function refusedOnShown(at: RefusedAt | undefined, written: unknown, text: string, shown: string): RefusedMark | undefined {
    if (!at || typeof written !== "string") return undefined;
    const m = refusalMarkIn(written, at);
    if (!m) return undefined;
    if (m.col !== undefined && shown === written) return m;
    const map = shownLineMap(text, shown, "javascript");
    if (shown !== text && !map) return undefined;
    if (written !== text && written.split("\n").length !== text.split("\n").length) return undefined;
    return refusedLinesOf(m, map);
}

/** Why a code block marks a line, each with the row's class and what a screen reader is told of its arrow. One line of a
 *  block is marked at a time; the numbered boxes of the waiting calls stand beside it. */
const LINE_MARKS = { stopped: { row: "cline-paused", says: PAUSED_AT_LABEL }, refused: { row: "cline-paused", says: REFUSED_LABEL } } as const;
/** The line a block marks: what kind of mark, its first line (the arrow's) and its last, in the block's own numbers. */
export interface LineMark { kind: keyof typeof LINE_MARKS; line: number; endLine: number }

/**
 * The marks of a block's paused calls. One line where the sandbox says where the cell is stopped (`PauseSite.at`), none
 * where it says the cell is running, and the lines of every waiting call where it does not say.
 * @param pause the waiting calls of ONE cell
 * @returns the lines to mark
 */
export function lineMarksOf(pause: readonly PauseSite[]): LineMark[] {
    const said = pause.filter((p) => p.at !== undefined);
    const spans = said.length ? said.flatMap((p) => p.at ?? []).slice(0, 1) : pause;
    // A span that ends at a line's column 0 holds nothing of that line.
    return spans.map((p) => ({ kind: "stopped", line: p.line, endLine: p.endCol === 0 && p.endLine > p.line ? p.endLine - 1 : p.endLine }));
}

/** How long after the person last moved a block's scroll the block leaves it where they put it. */
export const MARK_SCROLL_WAIT_MS = 3000;

/**
 * Bring the marked line into view inside the code block's OWN scroller, when it has one and the line is out of it. The
 * transcript is never scrolled, and a block the person has just scrolled is left alone.
 * @param pre the block
 * @param line the marked line, or undefined for none
 * @param drawn which lines are drawn, for a block that opens from a slice to the whole: the two may start at the same line
 */
function useMarkInView(pre: RefObject<HTMLPreElement>, line: number | undefined, drawn: string): void {
    const touched = useRef(-Infinity);   // state: plumbing (when the person last moved this block's scroll)
    useEffect(() => {
        const el = pre.current?.closest<HTMLElement>(".action-codeblk") ?? pre.current;
        if (!el) return;
        const mine = () => { touched.current = Date.now(); }, on = ["wheel", "touchmove", "pointerdown", "keydown"];
        for (const t of on) el.addEventListener(t, mine, { passive: true });
        return () => { for (const t of on) el.removeEventListener(t, mine); };
    }, []);
    useLayoutEffect(() => {
        const row = line === undefined ? null : pre.current?.querySelector(".cline-pause-arrow")?.closest<HTMLElement>(".cline");
        if (!row || Date.now() - touched.current < MARK_SCROLL_WAIT_MS) return;
        const box = [pre.current!, pre.current!.closest<HTMLElement>(".action-codeblk")].find((b) => b && b.scrollHeight > b.clientHeight + 1);
        if (!box) return;
        const seen = box.getBoundingClientRect(), at = row.getBoundingClientRect();
        if (at.top >= seen.top && at.bottom <= seen.bottom) return;
        box.scrollTop += at.top - seen.top - (box.clientHeight - at.height) / 2;
    }, [line, drawn]);
}

/** What a screen reader is told of a number on a paused call and on its card, ahead of "n of m": the pair that tie them. */
export const PAUSE_CALL_WORD = "Waiting call";
/** The same for a call a detached cell made: its numbers are the deck's, not the step's, and its badge is an outline. */
export const PAUSE_TASK_CALL_WORD = "Waiting call of an earlier cell";

/** The ask whose card the pointer or focus is on, so the code boxes ITS call (`.site-box.is-hot`) and no other. */
// state: ui — which waiting ask's card is hovered or focused
export const hotAsk = signal<string | null>(null);

/** Where one waiting ask's call is in the code: its span, the ask it belongs to, and (only with 2+ asks waiting) its number among them. */
export interface PauseSite { line: number; col: number; endLine: number; endCol: number; ask?: string; n?: number; of?: number;
    /** where the cell is stopped while this call waits (`StepAsk.at`): null when it is running, absent when its sandbox does not say */ at?: AskSite | null;
    /** the call is a detached cell's, so its number is the task deck's and its badge is told apart */ task?: boolean;
    /** what the call's variables held, as the cell reported it (`StepAsk.values`, through `askValuesOf`): drawn after the call's last line */ values?: AskValue[];
    /** where this card draws the ask's facts from the code, for the values' tip */ factsAt?: "above" | "below" }

/** One paused call's values, with its number when 2+ asks wait. */
export interface PausedValues { values: AskValue[]; n?: number; of?: number; task?: boolean; factsAt?: "above" | "below" }

/**
 * What a paused call's variables held, after the call's last line, as a debugger shows values beside the code. The cell's
 * own claim, so muted and no part of the code: unselectable, not counted by find, in no copy. Every name and text is from
 * outside: a text node on one line with its control, direction and invisible characters marked. DISPLAY ONLY.
 * @group approval
 * @gallery {"calls": [{"values": [{"name": "urls", "text": "[\"https://a.example/1\", … 4 more]"}, {"name": "i", "text": "3"}], "factsAt": "below"}]}
 * @gallery two calls on one line {"calls": [{"values": [{"name": "a", "text": "\"x\u202ey\""}], "n": 1, "of": 2}, {"values": [{"name": "b", "text": "{\"k\": 1}"}], "n": 2, "of": 2}]}
 * @param calls the calls ending on this line, in call order
 */
export function PauseValues({ calls, tip }: { calls: PausedValues[]; /** the panel's cursor tooltip (`Code` passes it); absent, the words are the group's description alone */ tip?: (text: string) => Record<string, unknown> }) {
    const says = calls[0]?.factsAt === "above" ? "As the code reports them. The facts above are what you approve." : "As the code reports them. The facts below are what you approve.";
    return (
        <span class="pause-values" {...tip?.(says)} aria-description={says}>
            {calls.map((c, i) => [
                c.n != null && c.of != null && calls.length > 1 ? <PauseBadge key={`n${i}`} n={c.n} of={c.of} task={c.task} /> : null,
                ...c.values.map((v, j) => [
                    <span class="pause-value" key={`${i}.${j}`}><bdi><VisibleText text={v.name} line /></bdi>{" = "}<bdi><VisibleText text={v.text} line /></bdi></span>,
                    " ",
                ]),
            ])}
        </span>
    );
}

const escAttr = (v: string): string => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * The small number that ties a paused call in the code to its card: drawn on both when 2+ asks of a cell wait, never for one.
 * @param n its place among the waiting asks, from 1
 * @param of how many wait
 * @param task the call is a detached cell's
 * @returns the badge as markup, for the highlighted HTML a code line is cut from; nothing unless both are whole numbers, 1 <= n <= of, of >= 2
 */
export function pauseBadgeHtml(n: number, of: number, task?: boolean): string {
    if (!Number.isSafeInteger(n) || !Number.isSafeInteger(of) || n < 1 || of < 2 || n > of) return "";   // markup from numbers only
    return `<span class="pause-badge${task ? " task" : ""}" role="img" aria-label="${task ? PAUSE_TASK_CALL_WORD : PAUSE_CALL_WORD} ${n} of ${of}">${n}</span>`;
}

/** A paused call's number, on its card. The same badge the code carries (`pauseBadgeHtml`). */
export const PauseBadge = ({ n, of, task }: { n: number; of: number; task?: boolean }) =>
    <span class={`pause-badge${task ? " task" : ""}`} role="img" aria-label={`${task ? PAUSE_TASK_CALL_WORD : PAUSE_CALL_WORD} ${n} of ${of}`}>{n}</span>;

/**
 * Box a range of one highlighted line: the text between columns `from` and `to` wrapped in `.site-box`, where the markup
 * allows. Highlighted HTML nests tags, so the box is closed before each tag and reopened after it, which leaves the same
 * text in several adjacent pieces rather than a crossed tree; the first piece carries `site-box-first` and the last
 * `site-box-last` (when this row holds the range's own start or end), which is where the box's side edges are drawn.
 * A character entity counts as one column, and a mark's hidden tooltip (`.tt-pop`) counts as none: it is not the code's text.
 * @param html one line of highlighted HTML
 * @param from first column boxed
 * @param to column the box ends before
 * @param startsHere the range begins on this row (draw its left edge)
 * @param endsHere the range ends on this row (draw its right edge)
 * @param who the ask the box belongs to (`data-ask`), whether it is lit (`is-hot`), and its number: where the box ends on this
 *   row the badge follows it, as markup that adds columns, so a row's boxes are cut from the rightmost end to the leftmost.
 *   `cls` is the box's class when it is not a paused call's; `tpl` makes the box the control of that template's preview, named `label`
 * @returns the line with the box in it; unchanged when no text falls in the range
 */
export function boxLineHtml(html: string, from: number, to: number, startsHere: boolean, endsHere: boolean, who?: { ask?: string; hot?: boolean; n?: number; of?: number; task?: boolean; cls?: string; label?: string; tpl?: number }): string {
    const cls = who?.cls ?? "site-box";
    // The piece the range starts on is the control; the others only name their template, so a click on any of them is its.
    const control = (first: boolean) => who?.tpl == null ? "" : ` data-tpl="${who.tpl}"${first && startsHere ? ` role="button" tabindex="0" aria-haspopup="dialog" aria-expanded="false" aria-label="${escAttr(who.label ?? "")}"` : ""}`;
    const tag = (first: boolean, last: boolean) => `<span class="${cls}${first ? ` ${cls}-first` : ""}${last ? ` ${cls}-last` : ""}${who?.hot ? " is-hot" : ""}"${who?.ask ? ` data-ask="${escAttr(who.ask)}"` : ""}${control(first)}>`;
    const parts: string[] = [];
    const pieces: number[] = [];   // where each opening of the box sits in `parts`
    let open = false, col = 0, i = 0;
    const close = () => { if (open) { parts.push("</span>"); open = false; } };
    while (i < html.length) {
        if (html[i] === "<") {
            let e = html.indexOf(">", i);
            close();
            // A tooltip's prose (`markedHtml`) is copied whole: its text is not columns of the code.
            if (html.startsWith('<span class="tt-pop', i)) { const k = html.indexOf("</span>", i); if (k >= 0) e = k + "</span>".length - 1; }
            parts.push(html.slice(i, e < 0 ? html.length : e + 1));
            i = e < 0 ? html.length : e + 1;
            continue;
        }
        let ch = html[i];
        if (ch === "&") { const e = html.indexOf(";", i); if (e > i && e - i <= 8) ch = html.slice(i, e + 1); }
        if (col >= from && col < to) {
            if (!open) { pieces.push(parts.length); parts.push(tag(false, false)); open = true; }
        } else close();
        parts.push(ch);
        i += ch.length;
        col++;
    }
    close();
    if (!pieces.length) return html;
    if (startsHere) parts[pieces[0]] = tag(true, false);
    if (endsHere) parts[pieces[pieces.length - 1]] = tag(pieces.length === 1 && startsHere, true);
    if (endsHere && who?.n != null && who.of != null) {
        const closeAt = parts.indexOf("</span>", pieces[pieces.length - 1]);
        if (closeAt >= 0) parts.splice(closeAt + 1, 0, pauseBadgeHtml(who.n, who.of, who.task));
    }
    return parts.join("");
}

/**
 * One highlighted row cut to the columns `[s, e)` of its text, so the kept text is coloured as it is in the whole row. A tag
 * costs no column and an entity (`&lt;`) is one, as in {@link boxLineHtml}, so a cut never splits either. The tags open at
 * the window's start are opened again at its head, and the tags open at its end are closed. An ellipsis stands outside any
 * tag at each end that was cut.
 * @param html one line of highlighted HTML (balanced, as `htmlLines` gives it)
 * @param s first column kept
 * @param e column the window ends before
 * @returns the row's HTML for that window
 */
export function cutLineHtml(html: string, s: number, e: number): string {
    const out: string[] = [], open: string[] = [];
    let col = 0, started = false, ended = false, i = 0;
    const start = () => { started = true; if (s > 0) out.push("…"); out.push(...open); };
    const end = () => { ended = true; out.push("</span>".repeat(open.length), "…"); };
    while (i < html.length) {
        if (!started && col >= s) start();
        if (started && !ended && col >= e && html[i] !== "<") end();
        if (html[i] === "<") {
            const close = html.indexOf(">", i), tag = html.slice(i, close < 0 ? html.length : close + 1);
            i += tag.length;
            if (tag[1] === "/") open.pop(); else if (!tag.endsWith("/>")) open.push(tag);
            if (started && !ended) out.push(tag);
            continue;
        }
        let w = 1;
        if (html[i] === "&") { const k = html.indexOf(";", i); if (k > i && k - i <= 8) w = k - i + 1; }
        if (started && !ended) out.push(html.slice(i, i + w));
        i += w;
        col++;
    }
    if (!started) start();
    return out.join("");
}

/** The props `Code` and `CodeBlock` share: the source and how to mark it. */
export interface CodeProps { text: string; lang?: string; format?: boolean; marks?: CodeMark[]; lineIds?: string; markLine?: number | null; markTitle?: string; notes?: Map<number, string>;
    /** where the cell paused, in THIS text's own lines (1-based) and columns (0-based, the end exclusive), already held to it:
     *  the span boxed, and an arrow in the gutter of the line the cell is stopped on, its rows tinted ({@link lineMarksOf}). A list when several asks wait. Display only. */ pause?: PauseSite | PauseSite[];
    /** the model's unquoted JSX templates, with offsets into `text`: each literal that stands for one is boxed, with no arrow, tint or gutter of its own, and the box opens the model's source in a preview. Display only. */ templates?: Templates;
    /** where the read-only dialect refused the code, drawn as a paused call is: its lines and the arrow, and a box where the span is known. A waiting call (`pause`) is drawn instead of it. Never with `slice`. Display only. */ refused?: RefusedMark;
    onMap?: (map: number[] | null) => void;
    /** draw only lines `first`.. of `text` (1-based), line `first + i` cut to the columns `cuts[i]` = `[s, e)` of its raw text with an ellipsis at each end that was cut. The WHOLE text is highlighted, so the kept tokens are coloured as in the whole text; the gutter keeps the text's own numbers, and `pause`, `markLine` and `lineIds` name lines of the whole text, `pause` columns being the DRAWN row's (an ellipsis is one). Display only. */
    slice?: { first: number; cuts: { s: number; e: number }[] };
    /** what makes an address or `@tool:` pointer in the code clickable; absent, none is (a page with no panel) */ links?: CodeLinks;
    /** show control, direction and invisible characters, in this form (visible-text.tsx): for text a person approves, and a returned value; absent, an `ApprovalSurface` round the block decides */ visible?: MarkForm }

/** The style a numbered block's `code` takes so that its line-number column holds `last`, its highest number: nothing
 *  under 1000, which the stylesheet's own width holds. Every cell of the block widens alike, so the code keeps one
 *  column. */
export const lnoWidth = (last: number): preact.JSX.CSSProperties | undefined =>
    last < 1000 ? undefined : { "--lno-w": `calc(${String(last).length}ch + 9px)` };

/** A CODE BLOCK — syntax-highlighted, optionally line-numbered, and the one place a line can be MARKED
 *  (a failure), ANNOTATED (a margin note from `explain`), or pointed at from elsewhere (`lineIds` makes
 *  each row addressable). Beautifies JS itself and hands back the line MAP through `onMap`, because
 *  reformatting moves line numbers and a stack trace's whole content is a line number.
 *
 *  Everything the panel's setting and tooltip decide comes in as props (`lineNumbers`, `markTip`), so a page with no
 *  panel draws the same block; `Code` is the panel's, with both filled in. */
export const CodeBlock = ({ text, lang, format, marks: marksIn, lineIds, markLine, markTitle, notes, pause: pauseIn, refused: refusedIn, templates, onMap, slice, links, lineNumbers = false, markTip, visible: visibleIn }: CodeProps & { lineNumbers?: boolean; markTip?: (text: string) => Record<string, unknown> }) => {
    const surface = useContext(ApprovalSurface);
    const visible: MarkForm | undefined = visibleIn ?? (surface ? (lang === "json" ? "json" : "prose") : undefined);
    const src = displaySource(text, lang, format, marksIn);
    // The marks' offsets are the given text's: a break drawn before one moves it.
    const marks = useMemo(() => { const at = marksIn?.length ? lineEndBreaks(text, lang) : []; return at.length ? marksIn!.map((m) => spanWithBreaks(m, at)) : marksIn; }, [text, lang, marksIn]);
    const pause = pauseIn ? (Array.isArray(pauseIn) ? pauseIn : [pauseIn]) : [];
    // One line of a block is marked at a time: where the cell is stopped comes before where it was refused.
    const refused = pause.length ? undefined : refusedIn;
    const lineMarks: LineMark[] = refused ? [{ kind: "refused", ...refusedLinesOf(refused, null) }] : lineMarksOf(pause);
    const lit = hotAsk.value;
    const tpls = useMemo(() => templateSites(text, src, templates), [text, src, templates]);
    // Blank rows the template rewrite left: not drawn. The numbering keeps them, so every line-keyed mark is where it was.
    const padding = useMemo(() => paddingRows(text, src, templates), [text, src, templates]);
    const drawn = (n: number) => !padding.has(n) || n === markLine || !!notes?.has(n);
    const refusedSpan = refused?.col !== undefined && refused.endCol !== undefined ? [{ line: refused.line, endLine: refused.endLine, col: refused.col, endCol: refused.endCol, who: {} }] : [];
    // BEAUTIFYING MOVES LINE NUMBERS, and js-beautify hands back no map — so one is derived from the two
    // texts (see line-map.ts). Without it a JS stack trace read against this block names a line that has
    // since moved, which is the same silent disagreement the Python side had.
    const lineMap = useMemo(() => shownLineMap(text, src, lang), [text, src, lang]);
    useEffect(() => { onMap?.(lineMap); }, [lineMap, onMap]);
    // A reformatted script that replaces a live call's packed text flies into its new layout (code-morph.ts), once, on mount.
    const preRef = useRef<HTMLPreElement>(null);
    useLayoutEffect(() => { if (format && preRef.current) morphInto(preRef.current); }, []);
    useMarkInView(preRef, lineMarks[0]?.line, slice ? `${slice.first}+${slice.cuts.length}` : "all");
    // An expansion is a single call and never contains a newline, so a marked span cannot straddle one —
    // which is what lets the line-number path below split this HTML as it always has.
    // The markers go in last: they add columns, and the pause boxes and links read the source's own.
    const lk = (h: string) => { const l = links ? linkifyHtml(h, (id) => !!links.step(id)) : h; return visible ? visibleHtml(l, visible) : l; };
    const on = links ? codeLinkHandlers(links) : {};
    const html = marks?.length ? markedHtml(src, lang, marks) : highlight(src, lang);
    // The per-line form is also used when a line is being POINTED AT: you cannot mark a line in a block that
    // has no lines, and a traceback saying "line 3" with nothing numbered leaves the reader counting. So a
    // `markLine` turns the gutter on for that block regardless of the preference — the preference is about
    // wanting numbers in general, not about wanting them withheld when something is referring to one.
    // Notes turn the gutter on for the same reason a `markLine` does: a margin note is keyed to a line,
    // and a line the reader cannot number is one they have to count to.
    // And ONE line is never numbered by the preference alone: the gutter is there so you can find a line that
    // something else names, and nothing names line 1 of `23`. A lone "1" beside a one-line value or snippet is
    // noise. A mark or a note still numbers it, since those do name the line.
    const oneLine = !src.replace(/\n+$/, "").includes("\n");
    const plain = (!lineNumbers || oneLine) && markLine == null && !notes?.size && !pause.length && !refused && !slice;
    // The preview is the block's sibling, so it is wherever the block is: a step's code, an approval card.
    const withPreview = (block: preact.JSX.Element) => !tpls.length ? block : <>
        {block}
        <TemplatePreview pre={preRef} items={templateSources(templates).map((t) => ({ title: t.label, from: t.from }))}
            render={(from) => <CodeBlock text={from} lang="jsx" links={links} visible={visible} />} />
    </>;
    const off = slice ? slice.first - 1 : 0;
    // The last line a paused call holds anything of: one that ends at a line's column 0 ends on the line before.
    const lastLine = (p: PauseSite): number => (p.endCol === 0 && p.endLine > p.line ? p.endLine - 1 : p.endLine);
    let rows = plain && !tpls.length ? [] : htmlLines(html);   // a plain block is drawn whole
    let rawLines = pause.length || tpls.length || refused ? src.split("\n") : [];
    if (slice) {
        const all = src.split("\n");
        rows = slice.cuts.map((c, i) => cutLineHtml(rows[off + i] ?? "", c.s, c.e));
        rawLines = slice.cuts.map((c, i) => { const t = all[off + i] ?? ""; return (c.s > 0 ? "…" : "") + t.slice(c.s, c.e) + (c.e < t.length ? "…" : ""); });
    }
    // Box what the row holds of each paused call and each template, before the links are laid over the text. The rightmost
    // box is cut first: a badge adds columns, and nothing left of it moves.
    const boxRow = (ln: string, i: number): string => {
        const n = i + 1 + off;
        const text = rawLines[i] ?? "";
        const indent = text.length - text.trimStart().length;
        const here = [
            ...refusedSpan,
            ...pause.map((p) => ({ ...p, who: { ask: p.ask, hot: p.ask != null && p.ask === lit, n: p.n, of: p.of, task: p.task } })),
            ...tpls.map((t) => ({ ...t, who: { cls: "tpl-box", label: t.label, tpl: t.i } })),
        ].filter((p) => n >= p.line && n <= p.endLine);
        if (!here.length) return ln;
        const endCol = (p: typeof here[number]) => n === p.endLine ? p.endCol : text.length;
        return here.sort((a, b) => endCol(b) - endCol(a)).reduce((h, p) => boxLineHtml(h, n === p.line ? p.col : indent, endCol(p), n === p.line, n === p.endLine, p.who), ln);
    };
    // A block with no gutter keeps none for a template's sake.
    if (plain) return withPreview(<pre class="code" ref={preRef}><code class="hljs" {...on} dangerouslySetInnerHTML={{ __html: tpls.length ? rows.map(boxRow).filter((_, i) => drawn(i + 1 + off)).map(lk).join("\n") : lk(html) }} /></pre>);
    return withPreview(
        <pre class={`code numbered${notes?.size ? " noted" : ""}`} ref={preRef}><code class="hljs" style={lnoWidth(rows.length + off)} {...on}>
            {rows.map(boxRow).map(lk).map((ln, i) => !drawn(i + 1 + off) ? null : [
                // `lineIds` makes each row addressable, so a traceback elsewhere on the page can point AT a
                // line rather than at the block containing it.
                // The marked line carries the panel's own tooltip rather than a native `title`: the native
                // one waits about a second, which on a mark you are hovering to find out what it MEANS is
                // long enough to have given up. `.tt` makes the row the trigger; the pop is read into the
                // shared floating layer.
                <span class={`cline${markLine === i + 1 + off ? " cline-fail" : ""}${[...new Set(lineMarks.filter((m) => i + 1 + off >= m.line && i + 1 + off <= m.endLine).map((m) => ` ${LINE_MARKS[m.kind].row}`))].join("")}`} key={i}
                    {...(markLine === i + 1 + off && markTitle && markTip ? markTip(markTitle) : {})}
                    {...(lineIds ? { "data-line": String(i + 1 + off) } : {})}>
                    <span class="lno">{lineMarks.filter((m) => m.line === i + 1 + off).slice(0, 1).map((m) => <span class="cline-pause-arrow" role="img" aria-label={LINE_MARKS[m.kind].says} />)}{i + 1 + off}</span>
                    {(() => {
                        const calls = pause.filter((p) => p.values?.length && lastLine(p) === i + 1 + off) as PausedValues[];
                        // The one element that takes the line's HTML, whether the row holds values or not.
                        const code = (cls?: string) => <span class={cls} key="c" dangerouslySetInnerHTML={{ __html: ln || " " }} />;
                        // Keyed apart: a row that loses its values is a new element, never one holding both kinds of content.
                        return calls.length ? <span class="lcode" key="v">{code()}<PauseValues calls={calls} tip={markTip} /></span> : code("lcode");
                    })()}
                    {/* The marked line's explanation FOLLOWS THE CURSOR (see cursorTip): a code line is as
                        wide as the block, so an anchored tip can sit half a panel from the pointer that
                        summoned it. Kept in the DOM as well so it is readable without a pointer at all. */}
                    {markLine === i + 1 + off && markTitle ? <span class="tt-pop cline-why" role="tooltip">{markTitle}</span> : null}
                </span>,
                /* A model-written gloss, drawn UNDER its line rather than to the right of it: the panel is
                   often 400px wide and a true right margin would sit off the end of a horizontally
                   scrolled block. It is a sibling of the line, never part of it — the source keeps its
                   own numbering and the line map is untouched.
                   WHAT WRITES IT (ruling 163): the Explain utility model's reply only (summaries.tsx, `codeNotes`);
                   its prompt carries 600 characters of the step's output, which a page can write. So it is
                   Markdown for its formulas, with links and images off: a link is the one actionable thing a
                   hostile output could put beside the code. */
                notes?.get(i + 1 + off) ? <span class="lnote" key={`n${i}`}><span class="lnote-mark" aria-hidden="true">↳</span><span class="lnote-txt" dangerouslySetInnerHTML={{ __html: ((n: string) => (visible ? visibleHtml(n) : n))(mdInline(notes.get(i + 1 + off)!, undefined, { links: false })) }} /></span> : null,
            ])}
        </code></pre>
    );
};

/** A command or snippet to paste: the code block with a copy button in its corner (the transcript's toolbar corner), for
 *  pages that hand someone a line to run, such as the bench page's held-run menu.
 *  `block` is for a line long enough to WRAP, such as an installer's: the button sits in the top-right corner and stays
 *  lit, where the one-line form centres it and (on the chat page) shows it only while the pointer is over the block. */
export const CopyableCode = ({ text, lang = "bash", block, tip = "copy", extra }: { text: string; lang?: string; block?: boolean; tip?: string;
    /** a control for the toolbar, drawn beside the copy button (a view toggle) */ extra?: ComponentChildren }) => {
    const { copied, copy } = useCopy();
    return (
        <div class={`code-block copyable-code${block ? " corner" : ""}${extra ? " has-extra" : ""}`}>
            <CodeBlock text={text} lang={lang} />
            <div class="code-tools">
                {extra}
                <button class="icon-btn tt" aria-label={tip} onClick={() => copy(text)}>
                    {copied ? <IconCheck /> : <IconCopy />}
                    <span class="tt-pop left" role="tooltip">{copied ? "copied!" : tip}</span>
                </button>
            </div>
        </div>
    );
};
