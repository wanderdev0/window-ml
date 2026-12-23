// view-compile.ts — the view language's level-1 check: a parsed template walked against the admitted node kinds.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "The admitted node kinds" and "What is refused, and what the error says". The
// closed list of kinds is the whitelist: a node of any other kind is an error naming the construct, and the walk goes
// on, so one compile reports every refusal in position order. Chains read inside a refused construct are still
// collected, because the level-2 check (against the value) runs on every chain it can read. Pure: no value, no I/O.

import { parseTemplate, ViewParseStop, type PNode } from "./view-parse";
import { requiresOf, outlineOf } from "./view-outline";
import { typeRefusal } from "./view-type";
import { METHODS_BY_KIND, MUTATING_METHODS } from "../readonly-exec/policy";
import {
    VIEW_COMPONENTS, VIEW_DOCUMENTED, VIEW_LATER_COMPONENTS, VIEW_HTML_LATER, VIEW_HTML_EXCLUDED, VIEW_EXCLUDED_REASON, VIEW_REFUSED_ATTRS,
    VIEW_MAX_CHARS, VIEW_MAX_DEPTH, VIEW_TABLE_SECTIONS,
    type Chain, type ChainNeed, type ChainPart, type ChainUse, type ComponentSpec, type Level1, type ViewAttr,
    type ViewError, type ViewNode,
} from "./view-node";

const SHAPE = "write `({ data }) => ( ... )`";

/** Each method the readonly dialect runs on a JSON value (policy.ts, METHODS_BY_KIND: a string's, a number's, an array's,
 *  and `toString`), and what a view's refusal asks of its receiver: the one kind that has it, or any when both do
 *  (`slice`, `includes`). Slice 6's evaluator is that dialect in a view realm, so each is refused now by its own name.
 *  `toSorted` is the one more: the spec's sort section admits it where the dialect has only the in-place `sort`. */
const METHOD_NEEDS: Readonly<Record<string, ChainNeed>> = (() => {
    const scalar = new Set([...METHODS_BY_KIND.string, ...METHODS_BY_KIND.number, "toString"]);
    const array = new Set([...METHODS_BY_KIND.array, "toSorted"]);
    const out: Record<string, ChainNeed> = Object.create(null);
    for (const m of scalar) out[m] = array.has(m) ? "any" : "scalar";
    for (const m of array) out[m] ??= "array";
    return Object.freeze(out);
})();

/** The refusal text of a dialect method (METHOD_NEEDS): in place, by locale, or the slice-6 reason by its receiver. */
function methodRefusal(m: string): string {
    if (m === "sort") return ".sort is not in the view language; it sorts in place";
    if (m === "reverse") return ".reverse is not in the view language; it reverses in place";
    if (MUTATING_METHODS.has(m)) return `.${m} is not in the view language; it changes the data in place`;
    if (/^toLocale/.test(m) || m === "localeCompare") return `.${m} is not in the view language; it depends on the machine's locale`;
    if (m === "join") return `.join is not in the view language; iterate with <List>`;
    return METHOD_NEEDS[m] === "scalar"
        ? `.${m} is not in the view language; slots draw the value as stored`
        : `.${m} is not in the view language; a slot draws a value of the output`;
}
/** Bidi controls: in LITERAL text they would reorder what is drawn around them (the spec's class d). */
const BIDI = /[؜‎‏‪-‮⁦-⁩]/;
const IDENT_KEY = /^[A-Za-z_$][\w$]*$/;
const INDEX = /^(0|[1-9][0-9]*)$/;

/** The components a "flow" component (an Li) holds beside its text and slots. */
const FLOW: readonly string[] = ["Link", "Text", "Row", "Stack"];

/** What a `<Th>` answers to a slot, a link or any element in it: a column's name is the model's own words. */
const HEAD_WORDS = "<Th> holds your words only, the column's name; a value or a link stands in a <Td>";

/** A table section tag's spec: no attribute besides `key`. */
const NO_ATTRS: ComponentSpec = { children: "table", iterates: true, attrs: {}, required: [] };

/** What a parent's child rule asks of an element standing in it. */
const parentOf = (rule: ComponentSpec["children"] | null): ParentRule => rule === "items" || rule === "blocks" || rule === "row" ? rule : null;

/** What the place an element stands in asks of it: `root`, a Stack's or Row's children (`blocks`), a List's (`items`), a
 *  Table's rows (`rows`), a Tr's cells (`row`); null where its parent already said what is wrong, or asks nothing. */
type ParentRule = "root" | "blocks" | "items" | "rows" | "row" | null;

/** The components that stand in one parent only: the rule of that parent, and the error anywhere else. */
const ONE_PARENT: Readonly<Record<string, { rule: ParentRule; text: string; construct: string }>> = Object.freeze({
    Li: { rule: "items", text: "<Li> stands in a <List>", construct: "li-outside-list" },
    Th: { rule: null, text: "<Th> stands in a <Table>, before its rows", construct: "th-outside-table" },
    Tr: { rule: "rows", text: "<Tr> stands in a <Table>", construct: "tr-outside-table" },
    Td: { rule: "row", text: "<Td> stands in a <Tr>", construct: "td-outside-row" },
});

/** One `.map` scope: its item parameter, its index parameter, and the chain it iterates. */
interface Scope { param: string; index: string | null; over: Chain }
/** The `over` of a scope whose source is refused: never recorded, since chains under it are muted. */
const UNNAMED: Chain = Object.freeze({ root: "", parts: [], text: "", line: 0, col: 0, endLine: 0, endCol: 0 }) as Chain;

/** The walk's state: errors, chains, and the `.map` scopes around the node being checked. */
class Checker {
    errors: ViewError[] = [];
    chains: ChainUse[] = [];
    depthReported = false;
    /** Above zero while checking inside a scope whose source is refused (a `.map` over a refused receiver, an arrow
     *  outside a `.map`): its chains are checked and their errors reported, but none is recorded for level 2, since
     *  the value they would be read against cannot be named. */
    mute = 0;
    /** Each erased form, by key, once per node (the spec's kinds 11 and 13): the bench counts them beside refusals. */
    erased: { construct: string; line: number; col: number }[] = [];
    private erasedSeen = new WeakSet<PNode>();

    /** Report an error spanning node `n` (a parser node, a JSX name or a chain: each knows where it ends). */
    err(n: { line: number; col: number; endLine: number; endCol: number }, text: string, construct?: string): void {
        const at = { line: n.line, col: n.col, endLine: n.endLine, endCol: n.endCol };
        this.errors.push(construct ? { ...at, text, construct } : { ...at, text });
    }

    // --- the root ---

    root(r: PNode): ViewNode | undefined {
        let root = r;
        while (root.type === "Paren") root = root.expr;
        if (root.type !== "Arrow") { this.err(root, `a view is one arrow function; ${SHAPE}`, "not-an-arrow"); this.collectAll(root, []); return; }
        if (root.isAsync) this.err(root, `an async function is not in the view language; ${SHAPE}`, "async");
        if (root.optParam) this.err(root, `an optional parameter is not in the view language; ${SHAPE}`, "parameter");
        this.arrowTypes(root);
        const p = root.params;
        const ok = p.length === 1 && p[0].type === "ObjPat" && p[0].props.length === 1 && p[0].props[0].type === "PatProp"
            && p[0].props[0].shorthand && !p[0].props[0].computed && !p[0].props[0].dflt
            && p[0].props[0].key.type === "Ident" && p[0].props[0].key.name === "data" && !p[0].props[0].key.escaped;
        if (!ok) this.err(p[0] ?? root, `the one parameter is \`{ data }\`; ${SHAPE}`, "parameter");
        // a default would run wherever data is missing: code the view's author wrote, outside every check
        else if (p[0].dflt) this.err(p[0].dflt, `a default on the parameter is not in the view language; ${SHAPE}`, "parameter");
        if (root.block) { this.err(root.body, `a block body is not in the view language; a view is one expression with no state; ${SHAPE}`, "block-body"); return; }
        const body = this.erase(root.body);
        if (body.type !== "JSXElement" && body.type !== "JSXFragment") {
            this.err(body, `the body of a view is one JSX element; ${SHAPE}`, "body-not-jsx");
            this.collectAll(body, []);
            return;
        }
        if (body.type === "JSXFragment") {
            // A fragment at the root lays its children out as a Stack does, and takes what a Stack takes.
            const kids = this.children(body.children, VIEW_COMPONENTS.Stack, "<>", [], 1);
            return { k: "el", name: "<>", attrs: {}, children: kids, line: body.line, col: body.col };
        }
        return this.element(body, [], 1, "root");
    }

    // --- elements ---

    /** The spec of a tag name, or null after reporting why it is not in the view language. */
    tagSpec(n: PNode): ComponentSpec | null {
        const nm = n.name;
        if (nm.kind === "member") { this.err(nm, `<${nm.text}> is not in the view language; a tag is one plain name`, "member-tag"); return null; }
        if (nm.kind === "ns") { this.err(nm, `<${nm.text}> is not in the view language; a tag is one plain name`, "namespaced-tag"); return null; }
        const t: string = nm.text;
        if (VIEW_DOCUMENTED.includes(t)) return VIEW_COMPONENTS[t];
        if (VIEW_TABLE_SECTIONS.includes(t)) { this.err(nm, `<${t}> stands in a <Table>`, `${Object.hasOwn(VIEW_HTML_LATER, t) ? "html-later" : "section-outside-table"}:${t}`); return null; }
        const list = VIEW_DOCUMENTED.join(" ");
        const later = `<${t}> is not in the view language; the components are ${list}`;
        if (Object.hasOwn(VIEW_COMPONENTS, t) || Object.hasOwn(VIEW_LATER_COMPONENTS, t)) { this.err(nm, later, `later:${t}`); return null; }
        if (Object.hasOwn(VIEW_HTML_EXCLUDED, t)) {
            const cls = VIEW_HTML_EXCLUDED[t];
            this.err(nm, `<${t}> is not in the view language; ${VIEW_EXCLUDED_REASON[cls]}`, `html-${cls}:${t}`);
            return null;
        }
        if (Object.hasOwn(VIEW_HTML_LATER, t)) {
            const alias = VIEW_HTML_LATER[t];
            this.err(nm, alias && VIEW_DOCUMENTED.includes(alias) ? `<${t}> is not in the view language; write <${alias}>` : later, `html-later:${t}`);
            return null;
        }
        const lower = t.toLowerCase();
        const near = VIEW_DOCUMENTED.find(c => c.toLowerCase() === lower)
            ?? (Object.hasOwn(VIEW_HTML_LATER, lower) || Object.hasOwn(VIEW_HTML_EXCLUDED, lower) ? lower : undefined);
        if (near) { this.err(nm, `unknown tag <${t}>; did you mean <${near}>? (the components are ${list})`, `unknown:${t}`); return null; }
        this.err(nm, `unknown component ${t} (the components are ${list})`, `unknown:${t}`);
        return null;
    }

    /** Check one element; returns its checked node (or a placeholder when it is refused, so the walk goes on). */
    element(n: PNode, scope: Scope[], depth: number, parentRule: ParentRule): ViewNode {
        const name: string = n.name.text;
        if (depth > VIEW_MAX_DEPTH) {
            if (!this.depthReported) this.err(n, `the template nests deeper than ${VIEW_MAX_DEPTH} levels (the cap)`, "depth-cap");
            this.depthReported = true;
            return { k: "el", name, attrs: {}, children: [], line: n.line, col: n.col };
        }
        const spec = this.tagSpec(n);
        if (spec && parentRule === "items" && name !== "Li") this.err(n.name, `<List> holds <Li> elements or one .map to <Li>, not <${name}>`, "list-child");
        if (spec && parentRule === "rows" && name !== "Tr") this.err(n.name, `a .map in a <Table> returns <Tr>, not <${name}>`, "table-child");
        if (spec && parentRule === "row" && name !== "Td") this.err(n.name, name === "Th"
            ? "a <Th> stands before the rows; a row under the header holds <Td> only"
            : `<Tr> holds <Td> only; put <${name}> inside a <Td>`, "row-child");
        const only = Object.hasOwn(ONE_PARENT, name) ? ONE_PARENT[name] : null;
        if (spec && only && (parentRule === "blocks" || (parentRule === "root" && name !== "Li"))) this.err(n.name, only.text, only.construct);
        const attrs = this.attributes(n, spec, scope);
        const children = spec?.children === "table" ? this.table(n, scope, depth) : this.children(n.children, spec, name, scope, depth);
        return { k: "el", name, attrs, children, line: n.line, col: n.col };
    }

    /**
     * Check a Table's children: its headers, then its rows. The header is `Th` elements directly in the Table or in one
     * first `Tr`; a `thead` or `tbody` around any of it draws nothing. The checked children are always the `Th` first,
     * then the rows, however the header was written, so the outline and the render know one shape. A row holds as many
     * `Td` as there are `Th` (the spec's "The `Table` shape rule").
     */
    table(t: PNode, scope: Scope[], depth: number): ViewNode[] {
        const heads: ViewNode[] = [], rows: ViewNode[] = [];
        const counted: { at: PNode; src: PNode; row: ViewNode }[] = [];
        let headerRow = false, body = false, bad = false;
        const isTh = (c: PNode) => c.type === "JSXElement" && c.name.kind === "ident" && c.name.text === "Th";
        const blank = (c: PNode) => (c.type === "JSXText" && !c.value.trim()) || (c.type === "JSXExpr" && !c.expr);
        // a row written as a header: elements only, every one a Th (a fragment in it is a body row's to report)
        const isHeaderRow = (c: PNode) => { const kids = c.children.filter((k: PNode) => !blank(k)); return kids.length > 0 && kids.every(isTh); };
        // elements only, through fragments: a `{...}` or words in a row has its own error, and a count beside it would mislead
        const elementsOnly = (kids: PNode[]): boolean => kids.every(k => blank(k) || (k.type === "JSXFragment" ? elementsOnly(k.children) : k.type === "JSXElement"));
        const misplaced = (at: PNode, text: string) => { this.err(at, text, "header-after-rows"); bad = true; };
        const walk = (kids: PNode[], d: number): void => {
            for (const c of kids) {
                if (blank(c)) continue;
                if (c.type === "JSXText") { this.err(c, "text stands in a <Th> or a <Td>, not directly in <Table>", "text-in-block"); continue; }
                const section = c.type === "JSXElement" && c.name.kind === "ident" && VIEW_TABLE_SECTIONS.includes(c.name.text);
                if (c.type === "JSXFragment" || section) {
                    if (d + 1 > VIEW_MAX_DEPTH) {
                        if (!this.depthReported) this.err(c, `the template nests deeper than ${VIEW_MAX_DEPTH} levels (the cap)`, "depth-cap");
                        this.depthReported = true;
                        bad = true;
                        continue;
                    }
                    if (section) this.attributes(c, NO_ATTRS, scope);
                    walk(c.children, d + 1);
                    continue;
                }
                if (c.type === "JSXElement") {
                    const name: string = c.name.text;
                    if (isTh(c)) {
                        if (body || headerRow) misplaced(c.name, "a <Th> stands before the rows, in one header");
                        heads.push(this.element(c, scope, d + 1, null));
                    } else if (c.name.kind === "ident" && name === "Tr") {
                        if (isHeaderRow(c)) {
                            if (body || headerRow || heads.length) misplaced(c.name, "a <Table> has one header, before its rows; a row under it holds <Td>");
                            headerRow = true;
                            this.attributes(c, VIEW_COMPONENTS.Tr, scope);
                            for (const k of c.children) if (isTh(k)) heads.push(this.element(k, scope, d + 2, null));
                        } else {
                            body = true;
                            const row = this.element(c, scope, d + 1, "rows");
                            rows.push(row);
                            counted.push({ at: c.name, src: c, row });
                        }
                    } else {
                        if (c.name.kind === "ident" && VIEW_DOCUMENTED.includes(name)) this.err(c.name, `<Table> holds <Th>, then <Tr> or a .map to <Tr>, not <${name}>`, "table-child");
                        this.element(c, scope, d + 1, null);
                    }
                    continue;
                }
                if (c.type === "JSXSpreadChild") {
                    this.err(c, "a spread child is not in the view language; name each value in its own slot", "spread-child");
                    this.collectAll(c.arg, scope);
                    continue;
                }
                const e = this.erase(c.expr);
                if (isMapCall(e)) {
                    if (e.typeArgs) this.genericCall(e);
                    body = true;
                    const m = this.map(e, scope, d, "rows");
                    if (!m) { bad = true; continue; }
                    rows.push(m);
                    if (m.k === "map") counted.push({ at: e.callee.prop, src: this.erase(e.args[0].body), row: m.body });
                    continue;
                }
                if (e.type === "Str") this.err(e, "text stands in a <Th> or a <Td>, not directly in <Table>", "text-in-block");
                else if (this.isChainShape(e)) {
                    this.chain(e, scope, "scalar");
                    this.err(e, "a slot stands in a <Td>, not directly in <Table>", "slot-in-block");
                } else this.refuse(e, scope, "scalar");
            }
        };
        walk(t.children, depth);
        if (!heads.length) { if (!bad) this.err(t.name, "<Table> starts with its headers, one <Th> per column: <Th>Name</Th>", "table-without-header"); }
        else if (!bad) for (const { at, src, row } of counted) {
            if (row.k !== "el" || row.name !== "Tr" || !elementsOnly(src.children)) continue;
            const n = row.children.filter(c => c.k === "el" && c.name === "Td").length;
            if (n !== heads.length && n === row.children.length) this.err(at, `<Tr> holds ${n} <Td>; the <Table> has ${heads.length} <Th>`, "row-shape");
        }
        return [...heads, ...rows];
    }

    attributes(n: PNode, spec: ComponentSpec | null, scope: Scope[]): Record<string, ViewAttr> {
        const out: Record<string, ViewAttr> = {};
        const tag: string = n.name.text;
        const seen = new Set<string>();
        for (const a of n.attrs) {
            if (a.type === "JSXSpreadAttr") {
                this.err(a, "a spread attribute is not in the view language; name each value in its own slot", "spread-attribute");
                this.collectAll(a.arg, scope);
                continue;
            }
            const an: string = a.name.text;
            if (a.name.kind !== "ident") { this.err(a.name, `the attribute ${an} is not in the view language`, "namespaced-attribute"); this.collectValue(a.value, scope); continue; }
            if (seen.has(an)) { this.err(a.name, `the attribute ${an} is written twice`, "duplicate-attribute"); this.collectValue(a.value, scope); continue; }
            seen.add(an);
            if (an === "key") { this.key(a, scope); continue; }
            if (/^on/i.test(an) && an.length > 2) { this.err(a.name, `${an} is not in the view language; a view has no behaviour`, "event-handler"); this.collectValue(a.value, scope); continue; }
            if (Object.hasOwn(VIEW_REFUSED_ATTRS, an)) { this.err(a.name, `${an} is not in the view language; ${VIEW_REFUSED_ATTRS[an]}`, `attribute:${an}`); this.collectValue(a.value, scope); continue; }
            if (!spec) { this.collectValue(a.value, scope); continue; }
            const kind = Object.hasOwn(spec.attrs, an) ? spec.attrs[an] : undefined;
            if (!kind) {
                const takes = Object.keys(spec.attrs);
                this.err(a.name, `<${tag}> takes no attribute ${an}${takes.length ? ` (it takes ${takes.join(", ")})` : ""}`, `attribute:${an}`);
                this.collectValue(a.value, scope);
                continue;
            }
            const v = this.attrValue(a, an, kind, scope);
            if (v) out[an] = v;
        }
        if (spec) for (const r of spec.required) {
            if (!n.attrs.some((a: PNode) => a.type === "JSXAttr" && a.name.text === r)) this.err(n.name, `<${tag}> needs ${r}`, `missing:${r}`);
        }
        return out;
    }

    /** `key`: drawn nothing; a string, a chain, or the index parameter. */
    key(a: PNode, scope: Scope[]): void {
        const v = a.value;
        if (v?.type === "JSXStr") return;
        if (v?.type === "JSXExpr" && v.expr) {
            const e = this.erase(v.expr);
            if (e.type === "Ident" && !e.escaped && scope.some(s => s.index === e.name)) return;
            if (this.isChainShape(e)) { this.chain(e, scope, "any"); return; }
        }
        this.err(a, "key holds a chain or the index parameter", "key");
        this.collectValue(v, scope);
    }

    /** The value of `href`, `src` or `alt`, by what the attribute takes. */
    attrValue(a: PNode, an: string, kind: "url" | "image" | "literal", scope: Scope[]): ViewAttr | null {
        const v = a.value;
        if (v === null) { this.err(a.name, `${an} needs a value`, `missing:${an}`); return null; }
        if (v.type === "JSXElement" || v.type === "JSXFragment") { this.err(v, `an element as the value of ${an} is not in the view language`, "element-attribute"); this.collectAll(v, scope); return null; }
        if (v.type === "JSXStr") {
            if (BIDI.test(v.value)) { this.err(v, "a bidi control character is not in the view language; a view cannot reorder drawn text", "bidi"); return null; }
            if (kind === "literal") return { k: "lit", text: v.value };
            if (kind === "image") {
                this.err(v, "a string src is not in the view language; a view draws images from the data, src={...}", "literal-src");
                return null;
            }
            if (!isHttpUrl(v.value)) { this.err(v, `href="${clip(v.value)}" is not an http(s) URL`, "href-scheme"); return null; }
            return { k: "lit", text: v.value };
        }
        // a JSXExpr
        if (!v.expr) { this.err(v, `${an} needs a value`, `missing:${an}`); return null; }
        const e = this.erase(v.expr);
        if (kind === "literal") {
            this.err(v, `${an} holds a LITERAL only; a slot stands only where text is drawn: write ${an}="..."`, `slot-in-${an}`);
            this.collectAll(e, scope);
            return null;
        }
        if (this.isChainShape(e)) {
            const c = this.chain(e, scope, kind === "url" ? "url" : "image");
            return c ? { k: "chain", chain: c } : null;
        }
        if (e.type === "Str") {
            this.err(v, kind === "url" ? `write the URL as ${an}="..." without braces` : "a string src is not in the view language; a view draws images from the data, src={...}", kind === "url" ? "braced-href" : "literal-src");
            return null;
        }
        if (e.type === "Tpl" || (e.type === "Binary" && e.op === "+")) {
            this.err(e, `a URL is one chain or one http(s) string, never a template literal or a concatenation`, "built-url");
            this.collectAll(e, scope);
            return null;
        }
        this.refuse(e, scope, kind === "url" ? "url" : "image");
        return null;
    }

    // --- children ---

    /** Check the children of an element (or a fragment) against what its spec lets stand inside it. */
    children(kids: PNode[], spec: ComponentSpec | null, tag: string, scope: Scope[], depth: number): ViewNode[] {
        const rule = spec ? spec.children : null;
        const out: ViewNode[] = [];
        for (const c of kids) {
            if (c.type === "JSXText") {
                if (rule === "cells" || rule === "flow" || rule === "words" || rule === null) {
                    if (!c.value) continue;
                    if (BIDI.test(c.value)) { this.err(c, "a bidi control character is not in the view language; a view cannot reorder drawn text", "bidi"); continue; }
                    pushLit(out, c.value);
                } else if (c.value.trim()) {
                    this.err(c, rule === "none" ? `<${tag}> takes no children` : rule === "row" ? "text stands in a <Td>, not directly in <Tr>" : `text stands in <Text>, not directly in <${tag}>`, "text-in-block");
                }
                continue;
            }
            if (c.type === "JSXFragment") {
                if (depth + 1 > VIEW_MAX_DEPTH) {
                    if (!this.depthReported) this.err(c, `the template nests deeper than ${VIEW_MAX_DEPTH} levels (the cap)`, "depth-cap");
                    this.depthReported = true;
                    continue;
                }
                out.push(...this.children(c.children, spec, tag, scope, depth + 1));
                continue;
            }
            if (c.type === "JSXSpreadChild") {
                this.err(c, "a spread child is not in the view language; name each value in its own slot", "spread-child");
                this.collectAll(c.arg, scope);
                continue;
            }
            if (c.type === "JSXElement") {
                if (rule === "words") { this.err(c, HEAD_WORDS, "element-in-header"); this.element(c, scope, depth + 1, null); continue; }
                if (rule === "none") { this.err(c, `<${tag}> takes no children`, "image-children"); this.element(c, scope, depth + 1, null); continue; }
                // an Li holds what an HTML <li> does: text, slots, links and blocks, mixed; an unknown tag names itself
                if (rule === "flow") {
                    const inner: string = c.name.text;
                    if (c.name.kind === "ident" && VIEW_DOCUMENTED.includes(inner) && !FLOW.includes(inner))
                        this.err(c, `<${tag}> holds text, slots, <Link>, <Text>, <Row> and <Stack>; ${inner === "Li" ? "an <Li> stands in a <List>" : Object.hasOwn(ONE_PARENT, inner) ? ONE_PARENT[inner].text : `put <${inner}> inside a <Stack> in the <${tag}>`}`, "element-in-text");
                    out.push(this.element(c, scope, depth + 1, null));
                    continue;
                }
                if (rule === "cells") {
                    const inner: string = c.name.text;
                    // an inline link stands in Text and Li, among the text and slots (Shane, 2026-12-08); never in a Link
                    if (inner === "Link" && c.name.kind === "ident" && tag !== "Link") { out.push(this.element(c, scope, depth + 1, null)); continue; }
                    if (inner === "Link" && tag === "Link") this.err(c, "a <Link> inside a <Link> is not in the view language; a link holds text and slots only", "link-in-link");
                    else this.err(c, tag === "Link"
                        ? `<Link> holds text and slots only; put <${inner}> beside it in a <Row> or <Stack>`
                        : `<${tag}> holds text, slots and <Link> only; put <${inner}> beside it in a <Row> or <Stack>`, "element-in-text");
                    this.element(c, scope, depth + 1, null);
                    continue;
                }
                out.push(this.element(c, scope, depth + 1, parentOf(rule)));
                continue;
            }
            // a JSXExpr
            if (!c.expr) continue; // a comment: nothing drawn
            // value-neutral syntax around what stands here is erased (Shane, 2026-12-07); what it holds is checked as written
            const e = this.erase(c.expr);
            if (isMapCall(e)) {
                if (e.typeArgs) this.genericCall(e);
                if (spec && !spec.iterates) {
                    this.err(e.callee.prop, `iteration stands in a <Stack>, <Row>, <List> or <Table>, not in <${tag}>`, "map-placement");
                }
                const m = this.map(e, scope, depth, parentOf(rule));
                if (m && (!spec || spec.iterates)) out.push(m);
                continue;
            }
            if (e.type === "Str") {
                if (rule === "cells" || rule === "flow" || rule === "words" || rule === null) {
                    if (BIDI.test(e.value)) { this.err(e, "a bidi control character is not in the view language; a view cannot reorder drawn text", "bidi"); continue; }
                    pushLit(out, e.value);
                } else this.err(e, rule === "row" ? "text stands in a <Td>, not directly in <Tr>" : `text stands in <Text>, not directly in <${tag}>`, "text-in-block");
                continue;
            }
            if (this.isChainShape(e)) {
                const ch = this.chain(e, scope, "scalar");
                if (rule === "cells" || rule === "flow" || rule === null) { if (ch) out.push({ k: "slot", chain: ch }); }
                else if (rule === "words") this.err(e, HEAD_WORDS, "slot-in-header");
                else this.err(e, `a slot stands only in a text-bearing component (Text, Li, Td, Link), not directly in <${tag}>`, "slot-in-block");
                continue;
            }
            this.refuse(e, scope, "scalar");
        }
        return out;
    }

    /** A `.map` iteration: the callee chain, the callback's parameters, and its body checked as a child. */
    map(e: PNode, scope: Scope[], depth: number, parentRule: ParentRule): ViewNode | null {
        const callee = this.erase(e.callee);
        let ok = true;
        if (e.optional || callee.optional || chainHasOptional(callee.object)) {
            this.err(callee.prop, "a .map over an optional chain is not in the view language; make the chain required", "optional-map");
            ok = false;
        }
        const over = this.isChainShape(callee.object) ? this.chain(callee.object, scope, "array") : (this.refuse(callee.object, scope, "array"), null);
        const fn = e.args[0];
        if (e.args.length !== 1 || !fn || fn.type !== "Arrow" || fn.isAsync || fn.optParam || fn.block
            || fn.params.length < 1 || fn.params.length > 2 || fn.params.some((p: PNode) => p.type !== "Ident" || p.escaped || p.dflt)) {
            this.err(fn ?? callee.prop, "the .map callback is `item => <El>...</El>` or `(item, i) => <El>...</El>`", "map-callback");
            for (const a of e.args) this.collectAll(a, scope);
            return null;
        }
        this.arrowTypes(fn);
        const [p, ix] = fn.params;
        if (p.name === "data" || ix?.name === "data") { this.err(p.name === "data" ? p : ix, "a .map parameter named data hides the view's data; name it item", "shadow-data"); ok = false; }
        if (ix && ix.name === p.name) { this.err(ix, "the .map parameters need two names", "map-callback"); ok = false; }
        const body = this.erase(fn.body);
        if (body.type !== "JSXElement") {
            this.err(body, "the .map body is one JSX element", "map-body");
            this.collectAll(fn, scope); // the body with the callback's parameters bound

            return null;
        }
        // a refused receiver does not hide the body: it is checked as written, its chains muted (one pass reports all)
        const inner: Scope[] = [...scope, { param: p.name, index: ix ? ix.name : null, over: over ?? UNNAMED }];
        if (!over) this.mute++;
        try {
            const checked = this.element(body, inner, depth + 1, parentRule);
            return ok && over ? { k: "map", over, param: p.name, index: ix ? ix.name : null, body: checked } : null;
        } finally { if (!over) this.mute--; }
    }

    // --- chains ---

    /** Is `e` a member chain's shape (a name, then members, with erasable syntax anywhere)? Whether it is admitted is
     *  `chain`'s to say. */
    isChainShape(e: PNode): boolean {
        for (;;) {
            e = strip(e);
            if (e.type !== "Member") return e.type === "Ident";
            e = e.object;
        }
    }

    /** `e` with the value-neutral syntax around it erased: parentheses, `as` and `satisfies` with a type of the admitted
     *  form (a type outside it is reported), and the non-null `!` (Shane's decision, 2026-12-07). What it holds is not
     *  admitted by the erasing: the caller checks it as written. */
    erase(e: PNode): PNode {
        for (;;) {
            if (e.type === "Paren" || e.type === "TSNonNull") { this.noteErased(e); e = e.expr; }
            else if (e.type === "TSAs") { this.noteErased(e); this.checkType(e.ty, e.kw); e = e.expr; }
            else return e;
        }
    }

    /** Record an erased form once: `paren`, `non-null`, `as`, `satisfies`, `param-type`, `return-type`. Parentheses
     *  around a JSX element are the formatter's (`=> (<Stack>...</Stack>)`), not a form a model chose, so are not counted. */
    noteErased(n: PNode, key?: string): void {
        if (this.erasedSeen.has(n)) return;
        this.erasedSeen.add(n);
        if (n.type === "Paren" && (strip(n).type === "JSXElement" || strip(n).type === "JSXFragment")) return;
        const k = key ?? (n.type === "Paren" ? "paren" : n.type === "TSNonNull" ? "non-null" : n.kw === "satisfies" ? "satisfies" : "as");
        this.erased.push({ construct: `erased:${k}`, line: n.line, col: n.col });
    }

    /** Report a type written outside the admitted form (`typeRefusal`), at its place. */
    checkType(ty: PNode | null | undefined, kw = ":"): void {
        if (!ty) return;
        const r = typeRefusal(ty.text);
        if (!r) return;
        const where = kw === ":" ? "a :" : kw;
        this.err(ty, `this type is not in the view language: ${r.text}; after ${where}, write a name, a keyword, an object type or a union of them`, `type:${r.form}`);
    }

    /** The parameter and return types of an arrow, each held to the admitted form and erased. */
    arrowTypes(fn: PNode): void {
        for (const p of fn.params) { if (p.ptype) this.noteErased(p.ptype, "param-type"); this.checkType(p.ptype); }
        if (fn.rtype) this.noteErased(fn.rtype, "return-type");
        this.checkType(fn.rtype);
    }

    /** Check a member chain (kind 10) and record its use; returns null after reporting why it is not admitted. */
    chain(e: PNode, scope: Scope[], need: ChainNeed): Chain | null {
        const parts: ChainPart[] = [];
        const head = this.erase(e);
        let n = head, ok = true, closed = false;
        while (n.type === "Member") {
            const prop = n.prop;
            if (n.optional && closed) {
                // `(data?.a).b`: the parentheses end the optional chain, so TSX throws where `a` is missing
                this.err(n, "an optional link inside parentheses with more links after them is not in the view language; write data?.a.b without the parentheses", "paren-ends-optional");
                ok = false;
            }
            if (!n.computed) {
                if (prop.escaped) { this.err(prop, "a name written with an escape is not in the view language; names are plain", "escaped-name"); ok = false; }
                parts.unshift({ key: prop.name, optional: n.optional });
            } else {
                let k = prop;
                while (k.type === "Paren") k = k.expr;
                if (k.type === "Num" && INDEX.test(k.raw)) parts.unshift({ key: Number(k.raw), optional: n.optional });
                else if (k.type === "Str") parts.unshift({ key: k.value, optional: n.optional });
                else {
                    this.err(k, "a computed member is not in the view language; index with a number or a string literal", "computed-member");
                    this.collectAll(k, scope);
                    ok = false;
                }
            }
            // parentheses anywhere between two links end an optional chain (`(data?.a)!.b`); a `!` alone does not
            // (`data?.a!.b` is `data?.a.b`, as tsc emits it)
            // (`as` and `satisfies` bind looser than a member, so one stands before a link only inside parentheses,
            // which already close the chain: the walk need not pass through them)
            for (let w = n.object; w.type === "Paren" || w.type === "TSNonNull"; w = w.expr) if (w.type === "Paren") closed = true;
            n = this.erase(n.object);
        }
        const root = n;
        if (root.type === "This") { this.err(root, "this is not in the view language; a chain starts at data or a .map parameter", "free-name:this"); return null; }
        if (root.type !== "Ident") { this.refuse(root, scope, "any"); return null; }
        if (root.escaped) { this.err(root, "a name written with an escape is not in the view language; names are plain", "escaped-name"); return null; }
        const name: string = root.name;
        const inScope = name === "data" || scope.some(s => s.param === name);
        if (!inScope) {
            if (scope.some(s => s.index === name)) this.err(root, `the index parameter ${name} is used only in key`, "index-outside-key");
            else this.err(root, `${name} is not in the view language; a chain starts at data or a .map parameter`, `free-name:${name}`);
            return null;
        }
        if (!ok) return null;
        if (this.mute) return null;
        const whole = head;
        const c: Chain = { root: name, parts, text: chainText(name, parts), line: root.line, col: root.col, endLine: whole.endLine, endCol: whole.endCol };
        this.chains.push({ chain: c, need, scope: scopeFor(name, scope) });
        return c;
    }

    // --- refused constructs ---

    /** Report a construct that is not admitted where a value is drawn, naming it; collect the chains inside it. */
    refuse(e: PNode, scope: Scope[], need: ChainNeed): void {
        const before = this.errors.length;
        this.refuseOnce(e, scope, need);
        // A refused construct always says so: a slot that compiles with no error and draws nothing is the worst outcome.
        // No input reaches this today: every expression type the parser builds has a case in refuseOnce that reports,
        // and no caller hands refuse an admitted chain (each tests isChainShape first). It guards a case added later.
        if (this.errors.length === before) this.err(e, "this construct is not in the view language", `other:${e.type}`);
    }

    /** `refuse`'s cases, by the construct's type. */
    refuseOnce(e: PNode, scope: Scope[], need: ChainNeed): void {
        const say = (n: PNode, text: string, key: string) => this.err(n, text, key);
        switch (e.type) {
            case "Binary": {
                const op: string = e.op;
                if (op === "+" && (isText(e.left) || isText(e.right))) say(e, `concatenation is not in the view language; write the words as JSX text beside the slot`, "concatenation");
                else if (["+", "-", "*", "/", "%", "**"].includes(op)) say(e, `arithmetic is not in the view language; a slot draws one value; put the result in a tool's output`, "arithmetic");
                else if (op === "&&" || op === "||") say(e, `${op} is not in the view language; a view does not branch on data`, op === "&&" ? "and" : "or");
                else if (op === "??") say(e, "a default value (??) is not in the view language; write data.x?.y to draw ABSENT where it is missing", "default-value");
                else if (["===", "!==", "==", "!=", "<", ">", "<=", ">="].includes(op)) say(e, `a comparison is not in the view language; a view does not branch on data`, "comparison");
                else say(e, `the operator ${op} is not in the view language; a slot draws one value`, `operator:${op}`);
                this.collectAll(e, scope);
                return;
            }
            case "Cond": say(e, `a ternary is not in the view language; a view does not branch on data`, "ternary"); this.collectAll(e, scope); return;
            case "Tpl": say(e, `a template literal is not in the view language; write the words as JSX text beside the slot`, "template-literal"); this.collectAll(e, scope); return;
            case "TaggedTpl": say(e, "a tagged template is not in the view language", "tagged-template"); this.collectAll(e, scope); return;
            case "Call": this.refuseCall(e, scope); return;
            case "New": {
                const c = e.callee;
                if (c.type === "Ident" && c.name === "Date") say(e, "the clock is not in the view language; a view draws the same on every machine and every redraw", "clock");
                else say(e, "new is not in the view language; a slot draws a value of the output", "new");
                this.collectAll(e, scope);
                return;
            }
            case "Object": say(e, "an object literal is not in the view language; name each value in its own slot", "object-literal"); this.collectAll(e, scope); return;
            case "Array": say(e, "an array literal is not in the view language; name each value in its own slot", "array-literal"); this.collectAll(e, scope); return;
            case "Arrow": say(e, "a function is not in the view language; an arrow stands only as the callback of .map", "function"); this.collectAll(e, scope); return;
            case "Assign": case "Update": say(e, "an assignment is not in the view language; a view changes nothing", "assignment"); this.collectAll(e, scope); return;
            case "Unary": say(e, `the operator ${e.op} is not in the view language; a slot draws one value`, `operator:${e.op}`); this.collectAll(e, scope); return;
            case "Seq": say(e, "the comma operator is not in the view language; a slot draws one value", "comma"); this.collectAll(e, scope); return;
            case "Num": say(e, "a number in braces is not in the view language; write it as JSX text", "number-literal"); return;
            case "Str": say(e, "a string here is not in the view language; write the text as JSX text", "string-literal"); return;
            case "Regex": say(e, "a regular expression is not in the view language", "regex"); return;
            case "This": say(e, "this is not in the view language; a chain starts at data or a .map parameter", "free-name:this"); return;
            // erased syntax never admits what it holds: the construct inside is refused by its own name
            case "Paren": case "TSAs": case "TSNonNull": this.refuse(this.erase(e), scope, need); return;
            case "JSXElement": case "JSXFragment":
                say(e, "an element in braces is not in the view language; write it without braces", "element-in-braces");
                this.collectAll(e, scope);
                return;
            case "Member": case "Ident": this.chain(e, scope, need); return; // a chain whose root is refused
            // unreachable today for the same reason as refuse's own guard: Spread and Hole stand only in a list of
            // arguments or items, Unknown only as the second expression, Block only as an arrow's body
            default: say(e, "this construct is not in the view language", `other:${e.type}`); this.collectAll(e, scope);
        }
    }

    /** Name a call's type arguments (`.map<Item>(...)`, `f<T>()`); the caller goes on to check the call without them. */
    genericCall(e: PNode): void {
        this.err(e.typeArgs, "a type argument on a call is not in the view language; write the call without <...>", "generic-call");
    }

    /** A call where a value is drawn: name the method or function, and record what its receiver needs. */
    refuseCall(e: PNode, scope: Scope[]): void {
        const callee = this.erase(e.callee);
        // `.toFixed<T>(2)`, `f<T>()`: the type arguments are named for themselves, and the call is then checked as the
        // same call without them, so one pass also names the method or function (the name is never read as a data key)
        if (e.typeArgs) this.genericCall(e);
        if (callee.type === "Member" && !callee.computed) {
            const m: string = callee.prop.name;
            const obj = this.erase(callee.object);
            const recv = (need: ChainNeed) => { if (this.isChainShape(obj)) this.chain(obj, scope, need); else this.collectAll(obj, scope); };
            const args = () => { for (const a of e.args) this.collectAll(a, scope); };
            // A method on something that is not a chain (`new Date().getFullYear()`): the receiver's construct is the
            // one to name, since it is what the model must remove.
            if (!this.isChainShape(obj) && !(obj.type === "Ident")) { this.refuse(obj, scope, "any"); args(); return; }
            if (obj.type === "Ident" && obj.name === "Math" && m === "random") {
                this.err(callee.prop, "randomness is not in the view language; a view draws the same on every machine and every redraw", "random");
                args(); return;
            }
            if (Object.hasOwn(METHOD_NEEDS, m) && m !== "map") { this.err(callee.prop, methodRefusal(m), m); recv(METHOD_NEEDS[m]); args(); return; }
            if (m === "map") { this.err(callee.prop, "a .map stands as a child of a <Stack>, <Row> or <List>", "map-placement"); recv("array"); args(); return; }
            this.err(callee.prop, /^toLocale/.test(m) ? methodRefusal(m) : `the method .${m} is not in the view language; slots draw the value as stored`, `method:${m}`);
            recv("any"); args();
            return;
        }
        if (callee.type === "Ident" && /^use[A-Z]/.test(callee.name)) this.err(callee, `${callee.name} is not in the view language; a view is one expression with no state`, "hook");
        else if (callee.type === "Ident") this.err(callee, `the function ${callee.name} is not in the view language; a view calls no functions`, `call:${callee.name}`);
        else this.err(e, "a call is not in the view language; a view calls no functions", "call");
        this.collectAll(e, scope);
    }

    /** Collect every chain rooted at `data` or a `.map` parameter inside a refused subtree, needing "any". */
    collectAll(e: PNode | null | undefined, scope: Scope[]): void {
        if (!e || typeof e !== "object") return;
        if (e.type === "Member" || e.type === "Ident") {
            let r = e;
            while (r.type === "Member") r = strip(r.object);
            if (r.type === "Ident" && (r.name === "data" || scope.some(s => s.param === r.name)) && this.chainQuiet(e)) {
                const c = this.chainQuiet(e)!;
                if (!this.mute) this.chains.push({ chain: c, need: "any", scope: scopeFor(c.root, scope) });
                return;
            }
        }
        // JSX inside a refused construct is checked as JSX, so one compile reports what stands behind the refusal too
        if (e.type === "JSXElement") { this.element(e, scope, 0, null); return; }
        if (e.type === "JSXFragment") { this.children(e.children, null, "<>", scope, 0); return; }
        // an arrow outside a .map's place binds its parameters: what its body reads of them is checked, never recorded
        if (e.type === "Arrow") {
            const names: string[] = [];
            for (const p of e.params) bindingNames(p, names, d => this.collectAll(d, scope));
            const inner: Scope[] = [...scope, ...names.map(n => ({ param: n, index: null, over: UNNAMED }))];
            this.mute++;
            try { this.collectAll(e.body, inner); } finally { this.mute--; }
            return;
        }
        for (const [k, v] of Object.entries(e)) {
            if (k === "line" || k === "col" || k === "type") continue;
            if (Array.isArray(v)) v.forEach(x => this.collectAll(x, scope));
            else if (v && typeof v === "object" && typeof v.type === "string") this.collectAll(v, scope);
        }
    }

    /** A chain without reporting anything: null when it is not one the check admits. `e` is a Member or an Ident
     *  (collectAll's only call), so erased syntax stands only between its links. */
    chainQuiet(e: PNode): Chain | null {
        const parts: ChainPart[] = [];
        let n = e;
        while (n.type === "Member") {
            const p = n.prop;
            if (!n.computed) { if (p.escaped) return null; parts.unshift({ key: p.name, optional: n.optional }); }
            else if (p.type === "Num" && INDEX.test(p.raw)) parts.unshift({ key: Number(p.raw), optional: n.optional });
            else if (p.type === "Str") parts.unshift({ key: p.value, optional: n.optional });
            else return null;
            n = strip(n.object);
        }
        if (n.type !== "Ident" || n.escaped) return null;
        const whole = strip(e);
        return { root: n.name, parts, text: chainText(n.name, parts), line: n.line, col: n.col, endLine: whole.endLine, endCol: whole.endCol };
    }

    collectValue(v: PNode | null, scope: Scope[]): void {
        if (v && v.type === "JSXExpr") this.collectAll(v.expr, scope);
        else if (v) this.collectAll(v, scope);
    }
}

/** The chain as text: `data.a?.b[0]`, `row["unit price"]`. */
export function chainText(root: string, parts: ChainPart[]): string {
    let s = root;
    for (const p of parts) {
        const q = p.optional ? "?." : "";
        if (typeof p.key === "number") s += `${q}[${p.key}]`;
        else if (IDENT_KEY.test(p.key)) s += `${q || "."}${p.key}`;
        else s += `${q}[${JSON.stringify(p.key)}]`;
    }
    return s;
}

function scopeFor(root: string, scope: Scope[]): { param: string; over: Chain }[] {
    if (root === "data") return [];
    const i = scope.map(s => s.param).lastIndexOf(root);
    return scope.slice(0, i + 1).map(s => ({ param: s.param, over: s.over }));
}

function chainHasOptional(e: PNode): boolean {
    for (let n = strip(e); n.type === "Member"; n = strip(n.object)) if (n.optional) return true;
    return false;
}

/** The names a binding pattern binds (a name, `{ a, b: c }`, `[x, ...y]`), in order; its defaults and computed keys go
 *  to `other`, since they are expressions read outside the binding. */
function bindingNames(p: PNode | null | undefined, out: string[], other: (e: PNode) => void): void {
    if (!p) return;
    if (p.dflt) other(p.dflt);
    switch (p.type) {
        case "Ident": out.push(p.name); return;
        case "Rest": bindingNames(p.arg, out, other); return;
        case "ArrPat": for (const x of p.items) bindingNames(x, out, other); return;
        case "ObjPat":
            for (const q of p.props) {
                if (q.type === "Rest") { bindingNames(q.arg, out, other); continue; }
                if (q.computed) other(q.key);
                if (q.dflt) other(q.dflt);
                if (q.value) bindingNames(q.value, out, other);
                else if (q.key.type === "Ident") out.push(q.key.name);
            }
            return;
        default: other(p);
    }
}

/** `e` without the value-neutral syntax around it, nothing reported: parentheses, `as`/`satisfies`, `!`. */
function strip(e: PNode): PNode {
    while (e.type === "Paren" || e.type === "TSAs" || e.type === "TSNonNull") e = e.expr;
    return e;
}

function isMapCall(e: PNode): boolean {
    if (e.type !== "Call") return false;
    const c = strip(e.callee);
    return c.type === "Member" && !c.computed && c.prop.name === "map";
}

function isText(e: PNode): boolean { return e.type === "Str" || e.type === "Tpl"; }

function pushLit(out: ViewNode[], text: string): void {
    const last = out[out.length - 1];
    if (last?.k === "lit") last.text += text;
    else out.push({ k: "lit", text });
}

/** Does the string parse as an http(s) URL? The whole string is the URL. */
export function isHttpUrl(s: string): boolean {
    try { const u = new URL(s); return (u.protocol === "http:" || u.protocol === "https:") && s.trim() === s; } catch { return false; }
}

function clip(s: string): string { return s.length > 40 ? s.slice(0, 40) + "…" : s; }

/**
 * The level-1 check of a view template: parse it, walk it against the admitted node kinds, and answer every error in
 * position order, the checked tree when there are none, and every chain the level-2 check can try.
 *
 * @param {string} src The template text.
 * @returns {Level1} The errors, the tree (when there are no errors), and the chains with what each needs.
 */
export function checkTemplate(src: string): Level1 {
    const all = { line: 1, col: 1, ...endOf(src) };
    const depthCap = (): Level1 => ({ errors: [{ ...all, text: `the template nests deeper than ${VIEW_MAX_DEPTH} levels (the cap)`, construct: "depth-cap" }], chains: [] });
    if (src.length > VIEW_MAX_CHARS)
        return { errors: [{ ...all, text: `the template is ${src.length} characters; the cap is ${VIEW_MAX_CHARS}`, construct: "size-cap" }], chains: [] };
    let parsed: ReturnType<typeof parseTemplate>;
    try { parsed = parseTemplate(src); }
    catch (e) {
        // a syntax stop is a place, not a span: the parser cannot say how far the unreadable text runs
        if (e instanceof ViewParseStop) return { errors: [{ line: e.line, col: e.col, endLine: e.line, endCol: e.col, text: e.text, construct: "syntax" }], chains: [] };
        if (e instanceof RangeError) return depthCap();
        throw e;
    }
    if (parsed.statement) {
        const s = parsed.statement;
        const word: string = s.name;
        const text = word === "import" || word === "export"
            ? `${word} is not in the view language; a view is one expression with no state`
            : word === "function"
                ? `a function component is not in the view language; ${SHAPE}`
                : `a statement (${word}) is not in the view language; a view is one expression: ${SHAPE}`;
        return { errors: [{ line: s.line, col: s.col, endLine: s.endLine, endCol: s.endCol, text, construct: `statement:${word}` }], chains: [] };
    }
    const ck = new Checker();
    let tree: ViewNode | undefined;
    try { tree = ck.root(parsed.root!); }
    catch (e) {
        if (e instanceof RangeError) return depthCap();
        throw e;
    }
    if (parsed.extra) {
        ck.err(parsed.extra, "a second top-level expression is not in the view language; a view is one expression", "second-expression");
        ck.collectAll(parsed.extra, []);
    }
    const req = requiresOf(ck.chains);
    const errors = [...ck.errors, ...req.errors].sort((a, b) => a.line - b.line || a.col - b.col);
    const erased = ck.erased.sort((a, b) => a.line - b.line || a.col - b.col).map(e => e.construct);
    if (errors.length || !tree) return { errors, chains: ck.chains, erased };
    return { errors, tree, chains: ck.chains, erased, requires: req.text, draws: outlineOf(tree) };
}

/** The position just past the last character of `src`, in `ViewError`'s units. */
function endOf(src: string): { endLine: number; endCol: number } {
    let line = 1, start = 0;
    for (let k = 0; k < src.length; k++) {
        const c = src[k];
        if (c === "\n" || c === "\u2028" || c === "\u2029" || (c === "\r" && src[k + 1] !== "\n")) { line++; start = k + 1; }
    }
    return { endLine: line, endCol: src.length - start + 1 };
}
