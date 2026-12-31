// page-ask-card.tsx — the facts of the card for a call to a tool a page offered, drawn from the worker's rows (src/page-ask.ts).

// Every part the page wrote (the origin, the tool's name, the arguments, a secret's name) is a text node inside <code>: no
// markdown, no markup, no tooltip that renders either. The page's own `render` is not here, because the worker never reads it.

import { useLayoutEffect, useMemo, useState } from "preact/hooks";
import { cursorTipPlain } from "../ui-kit";
import { IconWarn } from "../icons";
import { services } from "../services";
import { surface, codeLineNumbers } from "../store";
import { CodeBlock } from "../code-block";
import { JsonNode } from "./json-tree";
import { VisibleText } from "../visible-text";
import { WhyText } from "../policy-name";
import { visibleControls } from "../../agent/security";
import { argsTreeValue, pageCardLines, PAGE_ARGS_VIEW, type PageCardLine, type PageCardPart } from "../../page-ask";
import type { StepAsk } from "../../contract";

/** Whether `text` is JSON, so the block is highlighted as JSON; "text" is the highlighter's escaped plain form (no `lang` would auto-detect). */
const argsLang = (text: string): "json" | "text" => { try { JSON.parse(text); return "json"; } catch { return "text"; } };

/**
 * The arguments as a code block in the person's code style, the text exactly as given. `CodeBlock`, never ui-kit's `Code`: `Code` makes an
 * address or `@tool:` pointer clickable, and text the page wrote must not become a control.
 */
const ArgsBlock = ({ text = "", json }: { text?: string; json: boolean }) => <div class="page-ask-json"><CodeBlock text={text} lang={argsLang(text)} lineNumbers={codeLineNumbers.value} visible={json ? "json" : "prose"} /></div>;

/**
 * What the card remembers of a press, per ask: the answer button the last pointer press began on. A layout move (the view toggle, a
 * show-all) forgets it, so a press begun before the move answers nothing. Read by the card's answers ({@link pageAskGuard}); an
 * entry goes when its card does.
 */
interface PagePress { began?: Element }
export const pageAskPresses = new Map<string, PagePress>();   // state: ui — per waiting page ask: where the last press began (forgotten when the layout moves); removed when the card unmounts

/** The layout of ask `id`'s card moved: a press that began before it answers nothing, and nor does one begun on anything but an answer button. */
export const pageAskMoved = (id: string): void => { pageAskPresses.set(id, {}); };

/**
 * The gate on the page ask's answers (`ApprovalRow`'s `guard`): a POINTER press answers only when it began on the very button it
 * ends on and the layout has not moved since it began. Silent: a refused press does nothing and says nothing. A keyboard press
 * (detail 0) answers the button that has focus, so it always answers, and takes the mark away.
 * @param id the ask
 */
export const pageAskGuard = (id: string): { down: (e: PointerEvent) => void; ok: (e: MouseEvent) => boolean } => ({
    down: (e) => { pageAskPresses.set(id, { began: e.currentTarget as Element }); },
    ok: (e) => {
        const press = pageAskPresses.get(id);
        if (e.detail === 0) { pageAskPresses.delete(id); return true; }
        if (!press) return false;
        const began = press.began;
        press.began = undefined;
        return began !== undefined && began === e.currentTarget;
    },
});

/**
 * The arguments row: the exact text by default, with a toggle (the person's click only) to a collapsible tree when the tree
 * would draw exactly that text. The tree is inert: nothing a value says becomes a control. Any click inside the row, the toggle
 * and the show-all included, marks the card's layout as moved.
 */
function ArgsRow({ a, l }: { a: StepAsk; l: PageCardLine }) {
    // Arguments that are one string are drawn as that string, not as JSON (`pageCardLines`).
    const json = typeof a.facts?.args !== "string";
    const [asTree, setAsTree] = useState(false);
    const tv = useMemo(() => argsTreeValue(a.facts?.args, l.shown, !!l.fullLabel), [a.facts?.args, l.shown, l.fullLabel]);
    const label = asTree ? PAGE_ARGS_VIEW.toText : PAGE_ARGS_VIEW.toTree;
    return (
        <div class="page-ask-args" onClickCapture={() => pageAskMoved(a.id)}>
            <div class="page-ask-label">{l.label}</div>
            {tv ? <button type="button" class={`code-tool page-ask-view${asTree ? " on" : ""}`} aria-pressed={asTree} aria-label={label} {...cursorTipPlain(label)} onClick={() => setAsTree((v) => !v)}>{asTree ? PAGE_ARGS_VIEW.text : PAGE_ARGS_VIEW.tree}</button> : null}
            {tv && asTree ? <div class="page-ask-json"><div class="code"><div class="hljs page-ask-tree"><JsonNode v={tv.value} inert /></div></div></div> : <ArgsBlock text={l.shown} json={json} />}
            {l.fullLabel ? <details><summary>{l.fullLabel}</summary><ArgsBlock text={l.full} json={json} /></details> : null}
        </div>
    );
}

/** One row's parts: our words as they are, the page's as a text node in <code>. */
const Parts = ({ parts }: { parts: PageCardPart[] }) => <>{parts.map((p, i) => (p.page ? <code key={i} class="page-ask-page"><VisibleText text={p.text} line /></code> : <span key={i}>{p.text}</span>))}</>;

/**
 * Whether this surface can open the add form with a rule filled in. Not the HUD card, whose only way to a panel view is an
 * address, and an address cannot carry one.
 */
const canMakePolicy = (): boolean => !!services().openAddress && surface.value !== "card";

/**
 * The rows of a page-tool ask: where it comes from, the tool's name, the arguments as the page receives them, the secrets
 * they stand for, why it asks, and a link to make a policy from it.
 * @gallery {"a":{"id":"a0123456789abcdef01234567","kind":"page","state":"pending","raisedAt":0,"facts":{"origin":"https://shop.example","tool":"add_item","builtinName":false,"args":{"sku":"A-100","qty":2,"token":"RDCTkq3Zp0Wm8Ls1Vb7Nx5Hc2Jd9Fa4Gt6Yu"},"secrets":[{"name":"SHOP_TOKEN","fake":"RDCTkq3Zp0Wm8Ls1Vb7Nx5Hc2Jd9Fa4Gt6Yu"}],"rule":{"consumer":"page","origin":"https://shop.example","tool":"add_item","descriptor":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}}}
 * @gallery builtin name, markup held as text {"a":{"id":"a0123456789abcdef01234567","kind":"page","state":"pending","raisedAt":0,"facts":{"origin":"https://shop.example","tool":"<b>exec</b>","builtinName":true,"args":{"note":"**not bold** <img src=x onerror=alert(1)>"},"secrets":[]}}}
 * @gallery-flow the arguments as a tree, opened by a click tests/gallery-flows/PageAskFactsTree.mjs {"a":{"id":"a0123456789abcdef01234567","kind":"page","state":"pending","raisedAt":0,"facts":{"origin":"https://shop.example","tool":"add_item","builtinName":false,"args":{"sku":"A-100","qty":2,"opts":{"gift":true,"note":"window-ml:settings/extension/permissions/policies and https://evil.example/x and @tool:t"},"lines":[1,2,3]},"secrets":[]}}}
 * @group approval
 * @param a the ask
 */
export function PageAskFacts({ a, session }: { a: StepAsk; session?: string }) {
    // A layout effect, so the cleanup exists the moment the card is drawn, even for a card answered before the first paint.
    useLayoutEffect(() => () => { pageAskPresses.delete(a.id); }, [a.id]);
    const rows: PageCardLine[] = pageCardLines(a.facts, a.why);
    return (
        <div class="page-ask">
            {rows.map((l, i) => {
                if (l.key === "args") return <ArgsRow key={i} a={a} l={l} />;
                if (l.key === "link") return canMakePolicy()
                    ? <div key={i}><button type="button" class="test-btn page-ask-link" onClick={() => services().openAddress?.(l.route!)}>{l.parts[0].text}</button></div>
                    : null;
                if (l.key === "why") return <div key={i} class="appr-note" {...(l.tip ? cursorTipPlain(visibleControls(l.tip)) : {})}><IconWarn /><span>{a.why?.line === l.parts[0].text ? <WhyText why={a.why} session={session} /> : <VisibleText text={l.parts[0].text} line />}</span></div>;
                return <div key={i} class={`page-ask-row page-ask-${l.key}`}><Parts parts={l.parts} /></div>;
            })}
        </div>
    );
}
