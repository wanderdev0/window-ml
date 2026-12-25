// files-tile-name.tsx — a grid tile's name on up to two lines, with the ending of one too long for two kept on screen (docs/spec/FILE_ATTACHMENTS.md, "The files panel").

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { cursorTipPlain } from "../sidebar/ui-kit";
import { markedParts, visibleControlsLine } from "../agent/security";
import { Name, VisibleText } from "../sidebar/visible-text";

/** How a tile draws its name, in the order tried: broken between words, then anywhere, then cut to its start and its ending. */
type Fit = { how: "words" | "anywhere" } | { how: "cut"; keep: number };

/** The most characters an ending starts from, before it is measured: more than a line of the widest tile holds. */
const END_MAX = 40;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The last `keep` characters of a name as they are drawn: a character is never halved, and a control character's marker
 *  is one character, in its `.ctl-mark` element, so a cut cannot leave half of it reading as plain text.
 *  @group chat
 *  @gallery none text alone, as `VisibleText` draws it */
export function NameEnd({ text, keep }: { text: string; keep: number }) {
    const parts = markedParts(text, "prose", true);
    const out: { text: string; mark?: true }[] = [];
    for (let i = parts.length - 1, left = keep; i >= 0 && left > 0; i--) {
        const p = parts[i];
        const chars = p.mark ? [p.text] : Array.from(graphemes.segment(p.text), (s) => s.segment);
        const kept = chars.slice(-left);
        left -= kept.length;
        out.unshift({ ...p, text: kept.join("") });
    }
    return <bdi>{out.map((p, i) => (p.mark ? <span key={i} class="ctl-mark">{p.text}</span> : p.text))}</bdi>;
}

/**
 * A tile's name. The first line of a cut name holds the WHOLE name and the ellipsis is the browser's, so that is what a
 * screen reader reads; the ending under it is hidden from one. Every step is measured before the browser paints.
 * Give it a `key` of the name: a new name is measured from the start.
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
            if (box.scrollHeight > box.clientHeight) setFit(fit.how === "words" ? { how: "anywhere" } : { how: "cut", keep: END_MAX });
            return;
        }
        const { scrollWidth: need, clientWidth: room } = end.current!;
        if (need > room && fit.keep > 1) setFit({ how: "cut", keep: Math.max(1, Math.min(fit.keep - 1, Math.floor((fit.keep * room) / need))) });
    }, [fit]);
    useEffect(() => {
        if (typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver(() => { if (el.current && el.current.clientWidth !== width.current) setFit({ how: "words" }); });
        ro.observe(el.current!);
        return () => ro.disconnect();
    }, []);
    const cut = fit.how === "cut";
    return (
        <span ref={el} class="fp-name" data-fit={fit.how} {...cursorTipPlain(visibleControlsLine(tip), { delayMs: 500, onlyIf: () => cut })}>
            {cut ? <>
                {/* Not a `Name`: `dir="auto"` skips the text of a <bdi>, and a right-to-left name would then show its end here. */}
                <span class="fp-name-start" dir="auto"><VisibleText text={text} line /></span>
                <span ref={end} class="fp-name-end" aria-hidden="true"><NameEnd text={text} keep={fit.keep} /></span>
            </> : <Name text={text} />}
        </span>
    );
}
