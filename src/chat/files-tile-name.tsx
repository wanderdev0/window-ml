// files-tile-name.tsx — a grid tile's name on up to two lines, with the ending of one too long for two kept on screen (docs/spec/FILE_ATTACHMENTS.md, "The files panel").

import { Fragment } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { cursorTipPlain } from "../sidebar/ui-kit";
import { markedParts, visibleControlsLine } from "../agent/security";
import { Name } from "../sidebar/visible-text";

/** How a tile draws its name, in the order tried: broken at a space, `_`, `-` or `.`, then anywhere, then cut to its start and its ending.
 *  `keep` is how many characters the ending has; `fits` and `over` are the most seen to fit its line and the fewest seen not to. */
type Fit = { how: "words" | "anywhere" } | { how: "cut"; keep: number; fits: number; over: number };
type Part = { text: string; mark?: true };

/** The most characters an ending starts from, before it is measured: more than a line of the widest tile holds. */
const END_MAX = 40;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** Where a name may break without halving a word, beside a space: after `_` or `-`, and before `.`, so an extension stays whole. */
const BREAKS = /(?<=[_-])|(?=\.)/;

const draw = (parts: Part[]) => parts.map((p, i) => (p.mark ? <span key={i} class="ctl-mark">{p.text}</span> : p.text));

/** A name's parts, cut before its last `keep` characters. A character is never halved, and a control character's marker
 *  counts as one, so half of it is never left reading as plain text. */
function cutName(parts: Part[], keep: number): { rest: Part[]; end: Part[] } {
    const rest = parts.slice(), end: Part[] = [];
    for (let left = keep; left > 0 && rest.length;) {
        const p = rest.pop()!;
        const chars = p.mark ? [p.text] : Array.from(graphemes.segment(p.text), (s) => s.segment);
        const kept = chars.slice(-left);
        left -= kept.length;
        end.unshift({ ...p, text: kept.join("") });
        if (kept.length < chars.length) rest.push({ text: chars.slice(0, -kept.length).join("") });
    }
    return { rest, end };
}

/** The first line of a cut name: what stands before the ending, cut by the browser's ellipsis. The first marker in it is
 *  drawn whole after the text it follows, which gives way to it: a marker is a warning, so the cut may not take it away. */
function NameStart({ rest }: { rest: Part[] }) {
    const at = rest.findIndex((p) => p.mark);
    // `dir="auto"` on the line itself: it skips the text of a <bdi>, and a right-to-left name would then show its end here.
    return (
        <span class="fp-name-start" dir="auto">
            <span class="fp-name-cut">{(at < 0 ? rest : rest.slice(0, at)).map((p) => p.text).join("")}</span>
            {at < 0 ? null : draw([rest[at]])}
            {at < 0 || at === rest.length - 1 ? null : <span class="fp-name-gap">…</span>}
        </span>
    );
}

/**
 * A tile's name. A cut name is there a second time, whole and out of sight, which is what a screen reader reads. Every
 * step is measured before the browser paints. Give it a `key` of the name: a new name is measured from the start.
 * @group chat
 * @gallery {"text": "quarterly-report.pdf", "tip": "quarterly-report.pdf"}
 * @param text the name, as the listing shows it
 * @param tip what the tip says while the name is cut
 */
export function TileName({ text, tip }: { text: string; tip: string }) {
    const el = useRef<HTMLSpanElement>(null);
    const end = useRef<HTMLSpanElement>(null);
    const width = useRef(0);
    const [fit, setFit] = useState<Fit>({ how: "words" });   // state: ui (how the name fits the tile's width)
    useLayoutEffect(() => {
        const box = el.current!;
        width.current = box.clientWidth;
        if (fit.how !== "cut") {
            // Sideways too: a marker does not break, so one wider than the tile makes no third line.
            if (box.scrollHeight > box.clientHeight || box.scrollWidth > box.clientWidth) setFit(fit.how === "words" ? { how: "anywhere" } : { how: "cut", keep: END_MAX, fits: 0, over: END_MAX + 1 });
            return;
        }
        // Halving, not in proportion: a marker is one character and several wide, so a proportion gives up more than it must.
        const fitsNow = end.current!.scrollWidth <= end.current!.clientWidth;
        const fits = fitsNow ? fit.keep : fit.fits, over = fitsNow ? fit.over : fit.keep;
        const keep = over - fits > 1 ? Math.floor((fits + over) / 2) : Math.max(1, fits);
        if (keep !== fit.keep) setFit({ how: "cut", keep, fits, over });
    }, [fit]);
    useEffect(() => {
        if (typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver(() => { if (el.current && el.current.clientWidth !== width.current) setFit({ how: "words" }); });
        ro.observe(el.current!);
        return () => ro.disconnect();
    }, []);
    const parts = markedParts(text, "prose", true);
    const cut = fit.how === "cut" ? cutName(parts, fit.keep) : null;
    return (
        <span ref={el} class="fp-name" data-fit={fit.how} {...cursorTipPlain(visibleControlsLine(tip), { delayMs: 500, onlyIf: () => !!cut })}>
            {cut ? <>
                <span class="fp-name-whole"><Name text={text} /></span>
                <span aria-hidden="true">
                    <NameStart rest={cut.rest} />
                    <span ref={end} class="fp-name-end"><bdi>{draw(cut.end)}</bdi></span>
                </span>
            </> : <bdi>{parts.map((p, i) => <Fragment key={i}>
                {i > 0 ? <wbr /> : null}
                {p.mark ? draw([p]) : p.text.split(BREAKS).map((w, j) => <Fragment key={j}>{j > 0 ? <wbr /> : null}{w}</Fragment>)}
            </Fragment>)}</bdi>}
        </span>
    );
}
