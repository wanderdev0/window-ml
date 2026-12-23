// view-drawn.tsx — a compiled view drawn in an answer: the reference render's tree as elements, each value copied from
// the output marked as copied, and the frame line under it naming the output it was drawn from.

// docs/spec/PROVENANCE_TEMPLATES.md, "Value classes", "Applying a compiled view" and "The component vocabulary". The
// mark is the CELL's class (view-render.ts), never anything in the text: text the model wrote in the template draws
// as plain text however it reads, so it cannot pass for a copied value. Every string here goes into a text node or an
// attribute, never into HTML. Image draws as its alt text linking its source until the photo rule lands (the spec's "A
// photo in the data"): it fetches nothing.

import type { ComponentChildren } from "preact";
import type { ComputedFrom, Drawn, DrawnAttr, DrawnEl } from "../../view/view-render";
import { isHttpUrl } from "../../view/view-compile";
import { cursorTipOn } from "../ui-kit";
import { CODE_LANG } from "./summaries";

/** What a COMPUTED mark's tip and click need of the step the value came from, which only the caller can read from the
 *  stored step: the cell's source, and the jump to the step (`scrollToStepSeq`). Neither comes from the template. */
export interface ViewSource { code?: string; jump?: (seq: number) => void }

/** The longest cell source a COMPUTED tip shows, in UTF-16 code units. */
const TIP_CODE_MAX = 600;

/** A drawn attribute's text, and whether it was copied from the output (VERBATIM) or made by the run's code (COMPUTED). */
const attrText = (a: DrawnAttr | undefined): { text: string; copied: boolean; computed: boolean } | null =>
    !a || a.cls === "absent" ? null : { text: a.text, copied: a.cls === "verbatim", computed: a.cls === "computed" };

/** The step a COMPUTED tip names: ` · <tool> step <n>`, ` · step <n>` with no tool, or nothing when neither is known. */
const stepLabel = (from: ComputedFrom | undefined): string => {
    const at = from?.step !== undefined ? `step ${from.step}` : "";
    const label = [from?.tool || "", at].filter(Boolean).join(" ");
    return label ? ` · ${label}` : "";
};

/** The tip of a COMPUTED leaf. From a code cell (`exec`, `python_exec`): that the run's code made the value, the step,
 *  and the cell's source as TEXT. From any other step (`look`, `locate`, `dereference`, a step with no tool): that the
 *  value is not a direct copy of a tool's output, and the step, with no source. Which one is read from the step's tool,
 *  never from the template or the value. */
function ComputedTip({ from, src }: { from: ComputedFrom | undefined; src: ViewSource | undefined }) {
    const codeCell = !!from?.tool && from.tool in CODE_LANG;
    const code = codeCell && src?.code ? (src.code.length > TIP_CODE_MAX ? `${src.code.slice(0, TIP_CODE_MAX)}…` : src.code) : "";
    return <div class="view-computed-tip">
        <div>{`${codeCell ? "Made by the run's code, not copied from a tool output" : "Not a direct copy of a tool's output"}${stepLabel(from)}`}</div>
        {from?.seq !== undefined && src?.jump ? <div>Click to go to the step</div> : null}
        {code ? <pre class="view-computed-code"><code>{code}</code></pre> : null}
    </div>;
}

/** One drawn node as elements. */
function node(n: Drawn, key: number, src?: ViewSource): ComponentChildren {
    if (!("name" in n)) {
        switch (n.cls) {
            case "literal": return n.text;
            case "verbatim": return <span key={key} class="view-v" data-chain={n.chain}>{n.text}</span>;
            case "computed": {
                const seq = n.from?.seq, jump = src?.jump;
                return <span key={key} class="view-c" data-chain={n.chain} {...cursorTipOn(<ComputedTip from={n.from} src={src} />)}
                    {...(seq !== undefined && jump ? { role: "button", tabIndex: 0, onClick: () => jump(seq), onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter") jump(seq); } } : {})}>{n.text}</span>;
            }
            case "absent": return <span key={key} class="view-absent" data-chain={n.chain}>absent</span>;
            case "capped": return <span key={key} class="view-capped">{`${n.drawn} of ${n.of} drawn`}</span>;
        }
    }
    return element(n, key, src);
}

/** Whether a table cell holds one number and nothing else: it is set right, as the table grid sets its numbers, so a
 *  column compares by eye. A number beside words (`EUR 89`) reads as text and stays left. */
const numberCell = (td: Drawn | undefined): boolean => {
    const only = td && "name" in td && td.children.length === 1 ? td.children[0] : undefined;
    return !!only && "cls" in only && (only.cls === "verbatim" || only.cls === "computed") && only.scalar === "number";
};

/** A drawn element as the component it names. */
function element(n: DrawnEl, key: number, src?: ViewSource): ComponentChildren {
    const kids = n.children.map((c, i) => node(c, i, src));
    switch (n.name) {
        case "Stack": return <div key={key} class="view-stack">{kids}</div>;
        case "Row": return <div key={key} class="view-row">{kids}</div>;
        case "Text": return <p key={key} class="view-text">{kids}</p>;
        case "List": return <ul key={key} class="view-list">{kids}</ul>;
        case "Li": return <li key={key}>{kids}</li>;
        case "Table": {
            // the check puts the headers first (view-compile.ts `table`), so the rows are everything after them
            const heads = n.children.filter(c => "name" in c && c.name === "Th").length;
            // "n of N drawn" is a cell of the renderer's own: alone in the body it needs a row to stand in
            const rows = n.children.slice(heads).map((c, i) => "name" in c ? kids[heads + i] : <tr key={heads + i}><td colSpan={heads}>{kids[heads + i]}</td></tr>);
            const trs = n.children.filter((c): c is DrawnEl => "name" in c && c.name === "Tr");
            // a header stands over its cells: right where every row's cell is a number
            const ths = n.children.slice(0, heads).map((c, i) => <th key={i} scope="col" class={trs.length && trs.every(r => numberCell(r.children[i])) ? "view-num" : undefined}>{"name" in c ? c.children.map((w, j) => node(w, j, src)) : null}</th>);
            return <table key={key} class="view-table"><thead><tr>{ths}</tr></thead><tbody>{rows}</tbody></table>;
        }
        case "Tr": return <tr key={key}>{kids}</tr>;
        case "Td": return <td key={key} class={numberCell(n) ? "view-num" : undefined}>{kids}</td>;
        case "Link": {
            const href = attrText(n.attrs.href);
            // The check admitted only an http(s) URL; checked again here, where it becomes a link.
            if (!href || !isHttpUrl(href.text)) return <span key={key} class="view-link-dead">{kids}</span>;
            return <a key={key} class={`view-link${href.copied ? " view-href-v" : href.computed ? " view-href-c" : ""}`} href={href.text} target="_blank" rel="noopener noreferrer">{kids}</a>;
        }
        case "Image": {
            const src = attrText(n.attrs.src), alt = attrText(n.attrs.alt);
            const label = alt?.text || "image";
            if (src && isHttpUrl(src.text)) return <a key={key} class={`view-image view-link${src.copied ? " view-href-v" : src.computed ? " view-href-c" : ""}`} href={src.text} target="_blank" rel="noopener noreferrer">{label}</a>;
            return <span key={key} class="view-image">{label}</span>;
        }
        default: return <span key={key}>{kids}</span>;
    }
}

/**
 * A compiled view, drawn: its tree with each copied value marked, each value the run's code made marked as computed
 * (a tip naming the step and its source, a click to the step), and the frame line naming the output it was drawn from.
 * @param props.drawn the reference render's tree
 * @param props.source the step a computed value came from: its cell's source and the jump to it
 * @param props.frame the frame line: which output, which step
 *  @gallery hotels {"frame": "view of @tool:3c9e41a · fetch_url · step 2", "drawn": {"name": "List", "attrs": {}, "children": [{"name": "Li", "attrs": {}, "children": [{"name": "Link", "attrs": {"href": {"cls": "verbatim", "text": "https://example.com/a", "chain": "h.url"}}, "children": [{"cls": "verbatim", "text": "Ambra", "chain": "h.name", "scalar": "string"}]}, {"cls": "literal", "text": " from "}, {"cls": "verbatim", "text": "89", "chain": "h.price", "scalar": "number"}]}, {"name": "Li", "attrs": {}, "children": [{"name": "Link", "attrs": {"href": {"cls": "verbatim", "text": "https://example.com/b", "chain": "h.url"}}, "children": [{"cls": "verbatim", "text": "Borgo", "chain": "h.name", "scalar": "string"}]}, {"cls": "literal", "text": " from "}, {"cls": "verbatim", "text": "120", "chain": "h.price", "scalar": "number"}]}, {"cls": "capped", "chain": "data.hotels", "drawn": 2, "of": 3}]}}
 *  @gallery table {"frame": "view of @tool:3c9e41a · fetch_url · step 2", "drawn": {"name": "Table", "attrs": {}, "children": [{"name": "Th", "attrs": {}, "children": [{"cls": "literal", "text": "SKU"}]}, {"name": "Th", "attrs": {}, "children": [{"cls": "literal", "text": "Units"}]}, {"name": "Tr", "attrs": {}, "children": [{"name": "Td", "attrs": {}, "children": [{"cls": "verbatim", "text": "A1", "chain": "r.sku", "scalar": "string"}]}, {"name": "Td", "attrs": {}, "children": [{"cls": "verbatim", "text": "30", "chain": "r.units", "scalar": "number"}]}]}, {"name": "Tr", "attrs": {}, "children": [{"name": "Td", "attrs": {}, "children": [{"cls": "verbatim", "text": "B2", "chain": "r.sku", "scalar": "string"}]}, {"name": "Td", "attrs": {}, "children": [{"cls": "verbatim", "text": "5", "chain": "r.units", "scalar": "number"}]}]}, {"cls": "capped", "chain": "data.rows", "drawn": 2, "of": 5000}]}}
 *  @gallery computed {"frame": "view of @tool:5d2f80c · exec · step 3", "source": {"code": "return { total: 128 }"}, "drawn": {"name": "Stack", "attrs": {}, "children": [{"name": "Text", "attrs": {}, "children": [{"cls": "literal", "text": "Total: "}, {"cls": "computed", "text": "128", "chain": "data.total", "scalar": "number", "from": {"tool": "exec", "step": 3, "seq": 6}}]}]}}
 *  @group answer
 */
export function ViewDrawn({ drawn, frame, source }: { drawn: Drawn; frame: string; source?: ViewSource }) {
    return <div class="view-drawn">
        <div class="view-body">{node(drawn, 0, source)}</div>
        <div class="view-frame">{frame}</div>
    </div>;
}

/**
 * The line under an embed drawn as plain output instead of as its view: why.
 * @param props.why the reason, plain text
 *  @gallery not in session {"why": "view @view:a59a260 is not in this session, shown as plain output"}
 *  @gallery too large {"why": "this output is 20,000 characters, too large to draw here, so view @view:a59a260 is shown as plain output"}
 *  @gallery saved copy not whole JSON {"why": "this output's saved copy is not one whole JSON value, so view @view:a59a260 is shown as plain output"}
 *  @group answer
 */
export function ViewFallback({ why }: { why: string }) {
    return <div class="view-frame view-fallback">{why}</div>;
}
