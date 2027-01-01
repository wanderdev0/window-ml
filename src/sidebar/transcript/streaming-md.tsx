// streaming-md.tsx — a reply drawn WHILE IT STREAMS: each new word fades in instead of appearing with a jump.
//
// Every update renders the whole reply again (its open Markdown closed first, stream-close.ts, so the text only ever
// grows), and then marks the words. Each word is remembered by its POSITION in the text, with the moment it first
// appeared; a word still inside its fade is wrapped in a span whose animation delay is how far into the fade it already
// is (negative), so drawing the reply again does not restart it.
//
// A finished block is KEPT: an update replaces only the top-level blocks whose HTML changed, or that were still fading
// (`drawBlocks`). So a selection, a scrolled code block or a drawn diagram above the last line stands while the rest arrives.
//
// New words are also PACED: the stream arrives in bursts, and a burst of twelve words fading in together reads as a
// block appearing. Each word starts a little after the one before, never more than `FADE_LAG_MS` behind the stream.

import { useLayoutEffect, useRef } from "preact/hooks";
import { markdown } from "../format";
import { linkKeys, linkTipFor } from "../links";
import { linkClick, msgOpt, type MsgLinker } from "./msg-links";
import { fileOpt } from "./file-links";
import { cssDurationMs } from "../use-close";
import { closeStreaming } from "./stream-close";
import { splitAnswer } from "../../pointers/answer-tokens";
import { escapeHtml, placeholderBase } from "../format";
import { useDrawnWithHistory } from "./history-paint";

/** The elements that draw a box of their own around the words in them, which fade with their first word (`b-in`). */
const BOXES = "pre, code, blockquote, table";

/** How long after the previous word a new one starts fading, while a burst is being spread out. */
export const FADE_STEP_MS = 24;
/** The most a word may be held back behind the stream to keep the pace even. */
export const FADE_LAG_MS = 150;

/** A top-level block of a drawn reply: its node, the HTML it was drawn from, and how many words that holds. */
export interface DrawnBlock { node: ChildNode; html: string; words: number }

/** The text nodes of a block in order, itself when it is one. A word is counted in each it has a part in. */
function textsIn(n: ChildNode): Text[] {
    if (n.nodeType === 3) return [n as Text];
    const walker = n.ownerDocument!.createTreeWalker(n, 4 /* NodeFilter.SHOW_TEXT */), out: Text[] = [];
    for (let t = walker.nextNode(); t; t = walker.nextNode()) out.push(t as Text);
    return out;
}

/** A node's HTML, or a text node's text. */
const sourceOf = (n: ChildNode): string => (n.nodeType === 1 ? (n as Element).outerHTML : `#${n.textContent}`);

/**
 * Draw `html` into `root`, keeping the blocks at its start that are as they were drawn: the same HTML, still in place, and
 * nothing in them still fading. Everything from the first other block on is replaced. What is drawn is what a wholesale
 * replacement draws.
 * @param root the reply's element
 * @param html the whole reply's HTML
 * @param before what the last call returned, empty at first
 * @returns the blocks as they now stand, and how many of them, from the first, were kept
 */
export function drawBlocks(root: Element, html: string, before: readonly DrawnBlock[]): { blocks: DrawnBlock[]; kept: number } {
    const next = root.ownerDocument.createElement("template");
    next.innerHTML = html;
    const fresh = [...next.content.childNodes];
    const fading = (n: ChildNode): boolean => n.nodeType === 1 && ((n as Element).matches(".w-in, .b-in") || !!(n as Element).querySelector(".w-in, .b-in"));
    const sources = fresh.map(sourceOf);
    let kept = 0;
    while (kept < fresh.length && kept < before.length && before[kept].html === sources[kept] && root.childNodes[kept] === before[kept].node && !fading(before[kept].node)) kept++;
    while (root.childNodes.length > kept) root.lastChild!.remove();
    const blocks = [...before.slice(0, kept), ...fresh.slice(kept).map((node, i) => ({ node, html: sources[kept + i], words: textsIn(node).reduce((n, t) => n + (t.data.match(/\S+/g)?.length ?? 0), 0) }))];
    root.append(...fresh.slice(kept));
    return { blocks, kept };
}

/**
 * Mark the words under `root` that are still fading. `starts[k]` is when the k-th word of the text first appeared;
 * a word seen for the first time is given a start now (paced after the previous new word), or, when `live` is false,
 * none at all (`-Infinity`: it was already there, as on a reply redrawn after it settled). A word whose fade is over
 * is left as plain text. A block of `kept` ({@link drawBlocks}) is not marked: its words are past their fade, and they
 * count as the number it was drawn with, whatever has been drawn in their place since (a diagram).
 */
export function fadeWords(root: Element, starts: number[], now: number, fadeMs: number, live = true, kept: readonly DrawnBlock[] = []): void {
    const doc = root.ownerDocument;
    const texts: Text[] = [];
    let k = 0;
    for (const b of kept) k += b.words;
    for (let n = kept.length ? kept[kept.length - 1].node.nextSibling : root.firstChild; n; n = n.nextSibling) texts.push(...textsIn(n));
    const boxes = new Map<Element, number>();
    let last = starts.length ? Math.max(...starts.filter(Number.isFinite), -Infinity) : -Infinity;
    for (const t of texts) {
        const pieces = t.data.match(/\s+|\S+\s*/g);
        if (!pieces) continue;
        let fading = false;
        const ages: number[] = [];
        for (const p of pieces) {
            if (!/\S/.test(p)) { ages.push(Infinity); continue; }
            if (starts[k] === undefined) {
                starts[k] = live ? Math.min(Math.max(now, last + FADE_STEP_MS), now + FADE_LAG_MS) : -Infinity;
                if (live) last = starts[k];
            }
            const age = now - starts[k++];
            ages.push(age);
            if (age < fadeMs) fading = true;
        }
        // THE BOX FADES WITH ITS FIRST WORD. A code span or block, a quote and a table draw their own background and border
        // the moment the HTML is placed, while the words inside are still at nothing: the outline stood there empty for a
        // moment before any text came. Each such element is given the fade of the first word inside it, which is when its
        // box should arrive (`b-in`, the words' own animation, so the two read as one thing appearing).
        const first = pieces.findIndex((p) => /\S/.test(p));
        if (first >= 0) for (let a = t.parentElement; a && a !== root; a = a.parentElement) if (a.matches(BOXES) && !boxes.has(a)) boxes.set(a, ages[first]);
        if (!fading) continue;
        const frag = doc.createDocumentFragment();
        let plain = "";
        pieces.forEach((p, i) => {
            if (ages[i] >= fadeMs) { plain += p; return; }
            if (plain) { frag.appendChild(doc.createTextNode(plain)); plain = ""; }
            const span = doc.createElement("span");
            span.className = "w-in";
            span.style.animationDelay = `${Math.round(-ages[i])}ms`;
            span.textContent = p;
            frag.appendChild(span);
        });
        if (plain) frag.appendChild(doc.createTextNode(plain));
        t.replaceWith(frag);
    }
    for (const [el, age] of boxes) {
        if (age >= fadeMs) continue;
        el.classList.add("b-in");
        (el as HTMLElement).style.animationDelay = `${Math.round(-age)}ms`;
    }
}

/** The Markdown of a streaming reply with each finished `@tool:` citation set aside, and the HTML to put back in its
 *  place. The citations are resolved only once the answer settles (`AnswerBody`); until then an EMBED is its label,
 *  quiet, where the value will be, and a LINK is its label as text. Inline, both: a short value settles inline in the
 *  sentence (`42`), and which values are short is not known until they are resolved. Without this the plain renderer drew
 *  the literal `![label](@tool:…)` for the whole stream and then swapped it for the embed. `live`: `src` is still arriving, so its open
 *  Markdown is closed first, and a citation is set aside only if `src` as it stands draws it too: never one the settled reply shows as text. */
export function setAsideTokens(src: string, isAlias?: (name: string) => boolean, live = false): { md: string; restore: (html: string) => string } {
    const kept: string[] = [];
    const base = placeholderBase(src);
    const text = splitAnswer(live ? closeStreaming(src) : src, isAlias, live ? src : undefined).map((seg) => {
        if (seg.kind === "prose") return seg.text;
        const label = escapeHtml(seg.label || (seg.bare ? `@view:${seg.view}` : `@tool:${seg.id}`));
        kept.push(`<span class="${seg.embed ? "tok-streaming" : "tok-streaming-link"}">${label}</span>`);
        return `@@TOK${base + kept.length - 1}@@`;
    }).join("");
    const restore = (html: string): string => html.replace(/@@TOK(\d+)@@/g, (m, i: string) => kept[+i - base] ?? m);
    return { md: text, restore };
}

// state: ui (when each run last drew a live answer, by run hash; a page reload loses it, and then nothing is animating)
const liveAnswerAt = new Map<string, number>();
/** How soon after its last live frame a run's final answer counts as the same answer settling. */
const CONTINUES_MS = 2000;

/** A run drew its answer live just now. Called while the live bubble renders (agent-detail.tsx, `LiveStream`). */
export const noteLiveAnswer = (hash: string, now = Date.now()): void => { liveAnswerAt.set(hash, now); };

/** Is the answer mounting now the one that was just streaming? An agent's live bubble and its finished answer are
 *  different elements, so without this the answer the reader watched stream in vanished and grew back in from nothing
 *  (reply.tsx, `useReplyArrival`). */
export const continuesLiveAnswer = (hash: string | undefined, now = Date.now()): boolean => {
    const at = hash ? liveAnswerAt.get(hash) : undefined;
    return at != null && now - at < CONTINUES_MS;
};

/** A reply's Markdown, drawn as it streams in. `live` is whether text arriving now is arriving in front of the reader:
 *  false once the reply has settled, so a redraw (unfolding it, say) shows it at once. A surface opts in with
 *  `--word-fade-ms`; one that sets none draws each update in one frame, as before. */
export function StreamingMd({ content, live, msg }: { content: string; live: boolean; msg?: MsgLinker }) {
    const ref = useRef<HTMLDivElement>(null);
    // state: ui (which word of THIS bubble appeared when; dies with the bubble, and a redraw then shows it at once)
    const starts = useRef<number[]>([]);
    // What had streamed before the chat was opened was not watched arriving: it stands, and only what comes next fades in.
    const drawn = useDrawnWithHistory(true);
    const painted = useRef(false);
    // state: ui (the blocks of THIS bubble as last drawn, so the next update keeps the finished ones)
    const blocks = useRef<DrawnBlock[]>([]);
    const { md, restore } = setAsideTokens(content, undefined, live);
    const html = restore(markdown(md, { math: true, addr: linkTipFor, msg: msgOpt(msg), file: fileOpt(msg) }));
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const now = drawBlocks(el, html, blocks.current);
        blocks.current = now.blocks;
        const ms = cssDurationMs(el, "--word-fade-ms");
        if (ms) fadeWords(el, starts.current, performance.now(), ms, live && !(drawn && !painted.current), now.blocks.slice(0, now.kept));
        painted.current = true;
    }, [html, live]);
    // `md-live`: a ```mermaid fence that closes in here closes in front of the reader, so it is drawn with its states
    // (mermaid-client.ts); anywhere else it simply appears drawn.
    return <div class={live ? "md md-live" : "md"} ref={ref} onClick={linkClick(msg)} {...linkKeys} />;
}
