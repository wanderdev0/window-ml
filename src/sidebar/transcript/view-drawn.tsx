// view-drawn.tsx — a compiled view drawn in an answer: the reference render's tree as elements, each value copied from
// the output marked as copied, and the frame line under it naming the output it was drawn from.

// docs/spec/PROVENANCE_TEMPLATES.md, "Value classes", "Applying a compiled view" and "The component vocabulary". The
// mark is the CELL's class (view-render.ts), never anything in the text: text the model wrote in the template draws
// as plain text however it reads, so it cannot pass for a copied value. Every string here goes into a text node or an
// attribute, never into HTML. Image draws as its alt text linking its source until the photo rule lands (the spec's "A
// photo in the data"): it fetches nothing.

import type { ComponentChildren } from "preact";
import type { Drawn, DrawnAttr, DrawnEl } from "../../view/view-render";
import { isHttpUrl } from "../../view/view-compile";

/** A drawn attribute's text, and whether it was copied from the output. */
const attrText = (a: DrawnAttr | undefined): { text: string; copied: boolean } | null =>
    !a || a.cls === "absent" ? null : { text: a.text, copied: a.cls === "verbatim" };

/** One drawn node as elements. */
function node(n: Drawn, key: number): ComponentChildren {
    if (!("name" in n)) {
        switch (n.cls) {
            case "literal": return n.text;
            case "verbatim": return <span key={key} class="view-v" data-chain={n.chain}>{n.text}</span>;
            case "absent": return <span key={key} class="view-absent" data-chain={n.chain}>absent</span>;
            case "capped": return <span key={key} class="view-capped">{`${n.drawn} of ${n.of} drawn`}</span>;
        }
    }
    return element(n, key);
}

/** A drawn element as the component it names. */
function element(n: DrawnEl, key: number): ComponentChildren {
    const kids = n.children.map((c, i) => node(c, i));
    switch (n.name) {
        case "Stack": return <div key={key} class="view-stack">{kids}</div>;
        case "Row": return <div key={key} class="view-row">{kids}</div>;
        case "Text": return <p key={key} class="view-text">{kids}</p>;
        case "List": return <ul key={key} class="view-list">{kids}</ul>;
        case "Li": return <li key={key}>{kids}</li>;
        case "Link": {
            const href = attrText(n.attrs.href);
            // The check admitted only an http(s) URL; checked again here, where it becomes a link.
            if (!href || !isHttpUrl(href.text)) return <span key={key} class="view-link-dead">{kids}</span>;
            return <a key={key} class={`view-link${href.copied ? " view-href-v" : ""}`} href={href.text} target="_blank" rel="noopener noreferrer">{kids}</a>;
        }
        case "Image": {
            const src = attrText(n.attrs.src), alt = attrText(n.attrs.alt);
            const label = alt?.text || "image";
            if (src && isHttpUrl(src.text)) return <a key={key} class={`view-image view-link${src.copied ? " view-href-v" : ""}`} href={src.text} target="_blank" rel="noopener noreferrer">{label}</a>;
            return <span key={key} class="view-image">{label}</span>;
        }
        default: return <span key={key}>{kids}</span>;
    }
}

/**
 * A compiled view, drawn: its tree with each copied value marked, and the frame line naming the output it was drawn
 * from.
 * @param props.drawn the reference render's tree
 * @param props.frame the frame line: which output, which step
 *  @gallery hotels {"frame": "view of @tool:3c9e41a · fetch_url · step 2", "drawn": {"name": "List", "attrs": {}, "children": [{"name": "Li", "attrs": {}, "children": [{"name": "Link", "attrs": {"href": {"cls": "verbatim", "text": "https://example.com/a", "chain": "h.url"}}, "children": [{"cls": "verbatim", "text": "Ambra", "chain": "h.name", "scalar": "string"}]}, {"cls": "literal", "text": " from "}, {"cls": "verbatim", "text": "89", "chain": "h.price", "scalar": "number"}]}, {"name": "Li", "attrs": {}, "children": [{"name": "Link", "attrs": {"href": {"cls": "verbatim", "text": "https://example.com/b", "chain": "h.url"}}, "children": [{"cls": "verbatim", "text": "Borgo", "chain": "h.name", "scalar": "string"}]}, {"cls": "literal", "text": " from "}, {"cls": "verbatim", "text": "120", "chain": "h.price", "scalar": "number"}]}, {"cls": "capped", "chain": "data.hotels", "drawn": 2, "of": 3}]}}
 *  @group answer
 */
export function ViewDrawn({ drawn, frame }: { drawn: Drawn; frame: string }) {
    return <div class="view-drawn">
        <div class="view-body">{node(drawn, 0)}</div>
        <div class="view-frame">{frame}</div>
    </div>;
}

/**
 * The line under an embed drawn as plain output instead of as its view: why.
 * @param props.why the reason, plain text
 *  @gallery not in session {"why": "view @view:a59a260 is not in this session, shown as plain output"}
 *  @group answer
 */
export function ViewFallback({ why }: { why: string }) {
    return <div class="view-frame view-fallback">{why}</div>;
}
