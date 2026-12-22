// page-ask-card.tsx — the facts of the card for a call to a tool a page offered, drawn from the worker's rows (src/page-ask.ts).

// Every part the page wrote (the origin, the tool's name, the arguments, a secret's name) is a text node inside <code>: no
// markdown, no markup, no tooltip that renders either. The page's own `render` is not here, because the worker never reads it.

import { cursorTipPlain } from "../ui-kit";
import { IconWarn } from "../icons";
import { services } from "../services";
import { surface, codeLineNumbers } from "../store";
import { CodeBlock } from "../code-block";
import { pageCardLines, type PageCardLine, type PageCardPart } from "../../page-ask";
import type { StepAsk } from "../../contract";

/** Whether `text` is JSON, so the block is highlighted as JSON; "text" is the highlighter's escaped plain form (no `lang` would auto-detect). */
const argsLang = (text: string): "json" | "text" => { try { JSON.parse(text); return "json"; } catch { return "text"; } };

/**
 * The arguments as a code block in the person's code style, the text exactly as given. `CodeBlock`, never ui-kit's `Code`: `Code` makes an
 * address or `@tool:` pointer clickable, and text the page wrote must not become a control.
 */
const ArgsBlock = ({ text = "", json }: { text?: string; json: boolean }) => <div class="page-ask-json"><CodeBlock text={text} lang={argsLang(text)} lineNumbers={codeLineNumbers.value} visible={json ? "json" : "prose"} /></div>;

/** One row's parts: our words as they are, the page's as a text node in <code>. */
const Parts = ({ parts }: { parts: PageCardPart[] }) => <>{parts.map((p, i) => (p.page ? <code key={i} class="page-ask-page">{p.text}</code> : <span key={i}>{p.text}</span>))}</>;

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
 * @group approval
 * @param a the ask
 */
export function PageAskFacts({ a }: { a: StepAsk }) {
    const rows: PageCardLine[] = pageCardLines(a.facts, a.why);
    // Arguments that are one string are drawn as that string, not as JSON (`pageCardLines`).
    const json = typeof a.facts?.args !== "string";
    return (
        <div class="page-ask">
            {rows.map((l, i) => {
                if (l.key === "args") return (
                    <div key={i} class="page-ask-args">
                        <div class="page-ask-label">{l.label}</div>
                        <ArgsBlock text={l.shown} json={json} />
                        {l.fullLabel ? <details><summary>{l.fullLabel}</summary><ArgsBlock text={l.full} json={json} /></details> : null}
                    </div>
                );
                if (l.key === "link") return canMakePolicy()
                    ? <div key={i}><button type="button" class="test-btn page-ask-link" onClick={() => services().openAddress?.(l.route!)}>{l.parts[0].text}</button></div>
                    : null;
                if (l.key === "why") return <div key={i} class="appr-note" {...(l.tip ? cursorTipPlain(l.tip) : {})}><IconWarn /><span>{l.parts[0].text}</span></div>;
                return <div key={i} class={`page-ask-row page-ask-${l.key}`}><Parts parts={l.parts} /></div>;
            })}
        </div>
    );
}
