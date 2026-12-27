// The JSON TREE (DevTools-console style), in its own module so the tool renderers (render-panel.tsx) can draw a value
// as a tree without importing agent-detail.tsx, which imports them. Moved here from agent-detail.tsx, which
// re-exports it.
import { useState } from "preact/hooks";
import { Fragment, type ComponentChildren } from "preact";
import { IconChevron, IconCopy } from "../icons";
import { fmtAge } from "../timestamps";
import { cursorTipOn, cursorTipPlain, openCtxMenu, type CtxItem } from "../ui-kit";
import { copyText } from "../clipboard";
import { HoverCard } from "../hover-card";
import { VisibleText } from "../visible-text";
import { markedParts } from "../../agent/security";
import { entriesHidden, moreCharsMark } from "../../page-ask";

/** Marks where a CUT-OFF value ended: a JSON value whose text was clipped is drawn as the part that arrived, and this
 *  sentinel, placed as the last member of the innermost container open at the cut, draws a "truncated" row there. */
export const JT_CUT: object = Object.freeze({});

/** Marks where the MODEL's copy of a value ended: the panel keeps more of a value than the model received, and this
 *  sentinel, placed in the container open at that point, draws a "not sent to the model" row there. Members after it
 *  (at every depth up to the root) are drawn dimmed, through the `unsent` map passed to the tree. */
export const JT_SEEN: object = Object.freeze({});

/** How many members an open container draws before a "show more" row, so a returned array of 50,000 rows does not
 *  mount 50,000 rows the moment you expand it. */
export const JT_PAGE = 200;

/** How many characters of a string a tree row shows before "show all", as the browser console cuts a long string. */
export const JT_STR_CUT = 240;

/** Does `s` hold a character the JSON text shows as an escape (a newline, a tab, any other control)? Those are the strings
 *  worth reading with the escapes applied. */
export const hasEscapes = (s: string): boolean => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s);

/** Where a cut of `s` after `n` characters ends: `n`, one less when that would split a surrogate pair. */
function cutEnd(s: string, n: number): number {
    let end = Math.min(n, s.length);
    if (end < s.length && end > 0 && /[\ud800-\udbff]/.test(s[end - 1])) end--;
    return end;
}

/** The JSON text of the first `n` characters of `s`, left open (`"abc`), never splitting a surrogate pair. */
export function cutString(s: string, n: number = JT_STR_CUT): string {
    return JSON.stringify(s.slice(0, cutEnd(s, n))).slice(0, -1);
}

/**
 * A string value in the tree. A long one is cut after {@link JT_STR_CUT} characters with the count to show all of it, and
 * "show less" folds it back; the choice is this row's own, so folding the container it is in and opening it again starts
 * cut. `allOpen` (the raw In view, which exists so Ctrl+F reaches everything) never cuts. One with something hidden from the row (escapes
 * in it, or the cut itself) opens a HOVER CARD with the whole text as it reads, the escapes applied.
 */
function StrLeaf({ s, cls, sep, allOpen, inert, whole }: { s: string; cls: string; sep: ComponentChildren; allOpen?: boolean; inert?: boolean; whole?: boolean }) {
    const [full, setFull] = useState(() => !!whole && drawsMark(s));
    const long = !allOpen && s.length > JT_STR_CUT;
    const json = (t: string) => <VisibleText text={t} form="json" />;
    // Inert: a cut ends in the page-ask card's own marker, and no hover card opens (below).
    const text = long && !full ? <>{json(cutString(s))}{inert ? moreCharsMark(s.length - cutEnd(s, JT_STR_CUT)) : "…"}</> : json(JSON.stringify(s));
    const val = <>{text}{sep}</>;
    // One closing newline would draw a blank last line in the card.
    const cardText = s.replace(/\r?\n$/, "");
    const more = long ? <button class="jt-more" aria-expanded={full} onClick={(e) => { e.stopPropagation(); setFull(!full); }}>{full ? "show less" : `show all ${s.length.toLocaleString()} chars`}</button> : null;
    return <>
        {!inert && (hasEscapes(s) || (long && !full))
            ? <HoverCard class={cls} card={<pre class="hc-text"><VisibleText text={cardText} /></pre>}>{val}</HoverCard>
            : <span class={cls}>{val}</span>}
        {more}
    </>;
}

/** The highlight.js token a primitive is drawn as in the text view, so the tree takes its colour from the code theme (which sets
 *  `.hljs-*` globally) and the two views of one value never disagree. `.jt-<type>` keeps the panel's own colour only until a
 *  theme says otherwise. */
const HLJS_OF: Record<string, string> = { string: "hljs-string", number: "hljs-number", boolean: "hljs-literal", null: "hljs-literal" };

/** Does the cut marker sit anywhere under `v`? It is always a LAST member, so only the chain of last members is walked,
 *  and a folded container can say "cut" in its preview without drawing its children. */
function holdsCut(v: unknown): boolean {
    for (let n = v, i = 0; n && typeof n === "object" && i < 256; i++) {
        const vals = Array.isArray(n) ? n : Object.values(n);
        const last = vals[vals.length - 1];
        if (last === JT_CUT) return true;
        n = last;
    }
    return false;
}

/** Does the tree draw a marker for this text: a key or a string, as the JSON text it is shown as. */
const drawsMark = (s: string): boolean => markedParts(JSON.stringify(s), "json").some((p) => p.mark);

/** Does a value, or anything under it (keys included), draw a marker. */
const holdsMark = (v: unknown): boolean => typeof v === "string" ? drawsMark(v)
    : !!v && typeof v === "object" && Object.entries(v).some(([k, x]) => (!Array.isArray(v) && drawsMark(k)) || holdsMark(x));

/**
 * Which containers of a value a tree starts with open, so that it reads without being a wall: level by level from the
 * root while the tree stays within `rows` rows, and every container with a marked character somewhere in it, however
 * deep and however long that makes the tree. Given to {@link JsonNode} as `opened`.
 * @param v the value the tree draws
 * @param rows how many rows the unmarked part may take; the root opens whatever its size
 */
export function jtOpenSet(v: unknown, rows: number): WeakSet<object> {
    const open = new WeakSet<object>();
    const queue: object[] = v && typeof v === "object" ? [v] : [];
    let used = 1;
    for (let i = 0; i < queue.length; i++) {
        const node = queue[i], members = Object.values(node);
        // An open container adds its members and its closing row to the one row it had closed.
        if (i > 0 && used + members.length + 1 > rows && !holdsMark(node)) continue;
        open.add(node);
        used += members.length + 1;
        for (const x of members) if (x && typeof x === "object" && Object.keys(x).length) queue.push(x);
    }
    return open;
}

// A zero-dep collapsible JSON tree (DevTools-console style): objects/arrays fold with a one-line
// preview, primitives render inline + typed. Used to inspect the agent's full tool definitions.
export function jtPreview(v: object, unsent = false): string {
    const cut = (holdsCut(v) ? ", cut" : "") + (unsent ? ", partly not sent" : "");
    if (Array.isArray(v)) {
        const n = v.filter(x => x !== JT_CUT && x !== JT_SEEN).length;
        return v.length ? `[ ${n} item${n === 1 ? "" : "s"}${cut} ]` : "[ ]";
    }
    const all = Object.keys(v), keys = all.filter(k => (v as Record<string, unknown>)[k] !== JT_CUT && (v as Record<string, unknown>)[k] !== JT_SEEN);
    if (!all.length) return "{ }";
    const names = [...keys.slice(0, 4), ...(keys.length > 4 ? ["…"] : []), ...(cut ? [cut.slice(2)] : [])];
    return `{ ${names.join(", ")} }`;
}
// A JSON-schema node (as much as we read of it): its own `description`, and children by `properties`
// (object) or `items` (array). Passed alongside a value so JsonNode can annotate keys with their schema
// description — at ANY depth, not just the top level (nested-object args get tooltips too).
export interface JsonSchemaNode { description?: string; properties?: Record<string, JsonSchemaNode>; items?: JsonSchemaNode; }
// A JSON key. When the schema gives it a description, it becomes a hoverable tooltip (same .tt/.tt-pop as
// elsewhere) + a dotted underline under the field name alone (not the quotes or colon) so you can tell which keys carry docs — a debugging affordance over raw args.
export function JtKey({ name: raw, desc, unknown }: { name: string; desc?: string; unknown?: boolean }) {
    const shown = (t: string) => <VisibleText text={t} form="json" />;
    const label = keyLabel(raw), name = shown(label);
    if (unknown) return <span class="tt jt-key jt-key-unknown" tabIndex={0}><span class="jt-key-text hljs-attr">{name}</span>:<span class="tt-pop left" role="tooltip">Not in this tool's parameter schema — likely a hallucinated argument, so the tool will ignore it or error.</span></span>;
    // The description comes from the tool's own JSON Schema, which may be a server's or a site's (a server-bundle tool,
    // a site's registered tool), and nothing here says which: drawn as text (ruling 160), backticks and all.
    if (desc) return <span class="tt jt-key jt-key-doc" tabIndex={0}><span class="jt-key-text hljs-attr">"<span class="jt-key-name">{shown(label.slice(1, -1))}</span>"</span>:<span class="tt-pop left" role="tooltip"><span><VisibleText text={desc} /></span></span></span>;
    return <span class="jt-key"><span class="jt-key-text hljs-attr">{name}</span>:</span>;
}
/** A key as the tree prints it: always quoted as a JSON string, so every key reads the same and one with a space,
 *  a colon or nothing in it does not read as part of the syntax around it. */
export const keyLabel = (key: string): string => JSON.stringify(key);
/** The JSONPath (RFC 9535) of a member: `[i]` for an array index, `.name` for a key that is an identifier, `["key"]`
 *  for any other key. What a watch takes, so a copied path can be pasted in as one. */
export const childPath = (path: string, key: string, arr: boolean): string =>
    arr ? `${path}[${key}]` : /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;

/** The keys this codebase gives a time: `ts`, `t`, `since`, and anything ending `Ts` or `At` (`startedTs`, `createdAt`). */
const TIME_KEY = /^(?:ts|t|since)$|Ts$|At$/;
/** Is this member a time: a time's key holding epoch milliseconds between 2001 and 2100. Both, so a count named `t` or
 *  a byte size under `createdAt` is never drawn as a date. */
export const isTimeField = (k: string | undefined, v: unknown): v is number =>
    k != null && TIME_KEY.test(k) && typeof v === "number" && Number.isFinite(v) && v > 1e12 && v < 4.1e12;
/** A time as a reader wants it: the clock time and how long ago (`15:21:04 · 2m ago`). */
export const timeLabel = (v: number, now: number = Date.now()): string =>
    `${new Date(v).toLocaleTimeString()} · ${v <= now ? `${fmtAge(now - v)} ago` : "ahead"}`;

/** A value as text to paste: a string as itself, anything else as indented JSON. */
export const copyableValue = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? String(v));

/** The tree's right-click menu for one node: its value, and the path that reaches it. */
const copyMenu = (v: unknown, path: string): CtxItem[] => [
    { label: "Copy value", icon: <IconCopy />, run: () => { void copyText(copyableValue(v)).catch(() => {}); } },
    { label: "Copy path", run: () => { void copyText(path).catch(() => {}); } },
];

/** A JSON value written on ONE line, never folded, in the tree's colours and with its marked characters: what a place
 *  with room for the whole value draws instead of a {@link JsonNode}. The caller decides that there is room.
 *  @group primitives
 *  @gallery {"v": [{"op": "read", "res": {"kind": "net", "host": "exa\u200bmple.com"}}]}
 *  @param v a value that came from JSON */
export function JsonLine({ v }: { v: unknown }) {
    const punct = (t: string) => <span class="jt-brace">{t}</span>;
    if (v && typeof v === "object") {
        const arr = Array.isArray(v);
        return <>{punct(arr ? "[" : "{")}{Object.entries(v).map(([k, x], i) => (
            <Fragment key={k}>{i ? punct(", ") : null}{arr ? null : <><JtKey name={k} />{" "}</>}<JsonLine v={x} /></Fragment>
        ))}{punct(arr ? "]" : "}")}</>;
    }
    const t = v === null ? "null" : typeof v;
    return <span class={`jt-val jt-${t} ${HLJS_OF[t] ?? ""}`}>{t === "string" ? <VisibleText text={JSON.stringify(v)} form="json" line />
        : t === "boolean" || t === "null" ? <span class="hljs-keyword">{String(v)}</span> : String(v)}</span>;
}

/** A JSON TREE — the raw args, a tool's parameter schema. Control, direction and invisible characters in its keys, strings,
 *  previews and hover card are shown (visible-text.tsx); what a menu copies is the exact value. Collapsible by default; `allOpen` makes it
 *  non-collapsible at EVERY depth, which is what the raw In view passes so nothing can be folded away
 *  from a Ctrl+F. Keys carry their schema `description` as a tooltip, and one not in the schema is
 *  flagged as a likely hallucinated argument.
 *
 *  @gallery empty root array {"v": []}
 *  @gallery empty root object {"v": {}}
 *  @gallery empty nested {"v": {"items": [], "meta": {}, "nested": {"a": [], "b": {}, "c": 1}, "rows": [[], {}, 2]}, "defaultOpen": true}
 *
 *  @gallery-flow strings cut, expand and read tests/gallery-flows/JsonTreeStrings.mjs {"v": {"title": "Release notes", "note": "short and plain", "multi": "line one\nline two\n\tindented with a tab", "long": "The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. The quick brown fox jumps over the lazy dog. ", "script": "echo step 1\necho step 2\necho step 3\necho step 4\necho step 5\necho step 6\necho step 7\necho step 8\necho step 9\necho step 10\necho step 11\necho step 12\necho step 13\necho step 14\necho step 15\necho step 16\necho step 17\necho step 18\necho step 19\necho step 20\necho step 21\necho step 22\necho step 23\necho step 24\necho step 25\necho step 26\necho step 27\necho step 28\necho step 29\necho step 30"}, "defaultOpen": true} */
export function JsonNode({ k, v, depth = 0, defaultOpen, opened, schema, desc, unknown, allOpen, cut, unsent, dim, path, label, trail, times, menuExtra, comma, inert, memberName, closedName }: { k?: string; v: unknown; depth?: number; defaultOpen?: boolean; schema?: JsonSchemaNode; desc?: string; unknown?: boolean; allOpen?: boolean; cut?: string;
    /** For a value from OUTSIDE (a page's arguments): nothing a value says becomes a control. No hover card, a long string cut with `… (N more chars)` and its
     *  show-all, and a collapsed node says how many entries it hides (a list in its preview, an object after it). The collapse toggles are the only controls. */ inert?: boolean;
    /** Which containers start open, here and in every member ({@link jtOpenSet}); its marked strings start whole and its pages reach them. */ opened?: WeakSet<object>;
    /** What to call each DIRECT member of this container while it is closed (a list of tools: each one's name); undefined names nothing. */ memberName?: (v: unknown) => string | undefined;
    /** This node's name while it is closed, from its container's `memberName`: outside text, drawn as one marked line. */ closedName?: string;
    /** Another member follows this one in its container: the row ends in a `,`, as the JSON would. */ comma?: boolean;
    /** Container → index of its first member the model was NOT sent (see JT_SEEN). */ unsent?: WeakMap<object, number>;
    /** This member was not sent to the model: drawn dimmed. */ dim?: boolean;
    /** This node's JSONPath. Given, every row offers a right-click menu: copy its value, copy its path. */ path?: string;
    /** Drawn instead of the key on THIS row (not its members'): a caller's own name for the root. */ label?: ComponentChildren;
    /** Drawn at the end of THIS row: a caller's chips and buttons, so a root takes one line. */ trail?: ComponentChildren;
    /** Show a TIME (an epoch-ms number under a time's key: {@link isTimeField}) as a clock time and an age, here and in
     *  every member. The value itself is untouched: hover shows it exact, and copying copies the number. */ times?: boolean;
    /** More right-click items for a row, after the copies (the Run state panel's "Watch this"). Only with `path`. */
    menuExtra?: (path: string, v: unknown) => CtxItem[] }) {
    const branch = !!v && typeof v === "object";
    const menu = path != null && v !== JT_CUT && v !== JT_SEEN ? (e: MouseEvent) => { e.stopPropagation(); openCtxMenu(e, [...copyMenu(v, path), ...(menuExtra?.(path, v) ?? [])], { mark: e.currentTarget as Element }); } : undefined;
    const [open, setOpen] = useState(allOpen || (opened ? branch && opened.has(v as object) : defaultOpen ?? depth < 1));   // allOpen → expanded at EVERY depth (the raw In view)
    // With `opened`, the first page runs on to the last member that holds a mark.
    const [shown, setShown] = useState(() => !opened || !branch ? JT_PAGE : Object.entries(v as object).reduce((n, [mk, x], i) => (drawsMark(mk) || holdsMark(x) ? Math.max(n, i + 1) : n), JT_PAGE));
    const pad = { paddingLeft: `${depth * 13}px` };
    // Where the text was cut. Its own row, in the container that was still open, so the reader sees exactly
    // which member is the last one that arrived. `cut` is the sentence; the tree's caller writes it.
    const dimCls = dim ? " jt-unsent" : "";
    // A chevron's width with no chevron. In a tree that folds, a row under the root that has none keeps it, so a member
    // stands one step right of its parent's key and a closing bracket lines up with it.
    const space = <span class="tri jt-tri-space" aria-hidden="true"><IconChevron /></span>;
    const nest = !allOpen && depth > 0 ? space : null;
    const sep = comma ? <span class="jt-comma">,</span> : null;
    if (v === JT_CUT) return <div class={`jt-row jt-cut${dimCls}`} style={pad}>{nest}{cut ?? "… truncated here"}</div>;
    // Where the MODEL's copy ended. Everything after this row, here and in every enclosing container, it never read.
    if (v === JT_SEEN) return <div class="jt-row jt-seen-end" style={pad}
        {...cursorTipOn("The panel kept more of this value than the tool's output cap let through. The model read up to here, and none of what follows.")}>
        {nest}↓ not sent to the model</div>;
    // An empty array or object has nothing to open: it is a leaf that reads `[]` / `{}`, never a node with a chevron and a closing row.
    const empty = branch && (Array.isArray(v) ? (v as unknown[]).length === 0 : Object.keys(v as object).length === 0);
    if (!branch || empty) {
        const t = v === null ? "null" : typeof v;
        return <div class={`jt-row${dimCls}`} style={pad} onContextMenu={menu}>
            {/* A labelled root with no chevron keeps the chevron's width, so its name lines up with a branch's. */}
            {label != null ? space : nest}
            {label ?? (k != null ? <JtKey name={k} desc={desc} unknown={unknown} /> : null)}
            {times && isTimeField(k, v)
                ? <span class="jt-val jt-number jt-time" {...cursorTipPlain(`${new Date(v).toISOString()} (${v})`)}>{timeLabel(v)}{sep}</span>
                : typeof v === "string"
                    ? <StrLeaf s={v} cls={`jt-val jt-${t} ${HLJS_OF[t] ?? ""}`} sep={sep} allOpen={allOpen} inert={inert} whole={!!opened} />
                    // highlight.js draws `true`, `false` and `null` as a literal WRAPPING a keyword, and a theme colours the inner one
                    // (purple, where the literal's own colour is blue): the same two spans here, or the tree and the text disagree.
                    : empty ? <span class="jt-val jt-brace jt-empty">{Array.isArray(v) ? "[]" : "{}"}{sep}</span>
                    : <span class={`jt-val jt-${t} ${HLJS_OF[t] ?? ""}`}>{t === "boolean" || t === "null" ? <span class="hljs-keyword">{String(v)}</span> : String(v)}{sep}</span>}
            {trail}
        </div>;
    }
    const arr = Array.isArray(v);
    const entries: [string, unknown][] = arr
        ? (v as unknown[]).map((x, i) => [String(i), x])
        : Object.entries(v as Record<string, unknown>);
    // Resolve each child's schema node: an array's elements share `items`; an object's are `properties[key]`.
    const childOf = (ck: string): JsonSchemaNode | undefined => arr ? schema?.items : schema?.properties?.[ck];
    // Only flag "not in schema" when this node's schema actually DEFINES its keys (a real `properties` map) —
    // otherwise we don't know the allowed shape and mustn't false-flag. Arrays have no per-key schema.
    const props = !arr && schema?.properties && typeof schema.properties === "object" ? schema.properties as Record<string, unknown> : null;
    // allOpen (the raw In view) is non-collapsible → drop the chevron, so the opening brace isn't pushed
    // right of the closing one and keys indent cleanly under it.
    const collapsible = !allOpen;
    const from = unsent?.get(v as object);
    // The last REAL member takes no comma; a marker (JT_CUT, JT_SEEN) is a row of its own and never takes one.
    let lastReal = entries.length - 1;
    while (lastReal >= 0 && (entries[lastReal][1] === JT_CUT || entries[lastReal][1] === JT_SEEN)) lastReal--;
    return <div class={`jt-node${dimCls}`}>
        <div class={`jt-row jt-branch${collapsible ? " jt-clickable" : ""}`} style={pad} role={collapsible ? "button" : undefined} onClick={collapsible ? () => setOpen(o => !o) : undefined} onContextMenu={menu}>
            {collapsible ? <span class={`tri${open ? " open" : ""}`} aria-hidden="true"><IconChevron /></span> : null}
            {label ?? (k != null ? <JtKey name={k} desc={desc} unknown={unknown} /> : null)}
            {!open && closedName ? <span class="jt-name"><VisibleText text={closedName} line /></span> : null}
            {open ? <span class="jt-brace">{arr ? "[" : "{"}</span> : <span class="jt-preview"><VisibleText text={jtPreview(v as object, from != null)} form="json" line /></span>}
            {open ? null : sep}
            {/* A list's preview already says its size. */}
            {!open && inert && !arr ? <span class="jt-hidden">{entriesHidden(entries.length)}</span> : null}
            {trail}
        </div>
        {open ? <>
            {/* allOpen (the raw In view) draws every member: it exists so Ctrl+F can reach all of them. */}
            {(allOpen ? entries : entries.slice(0, shown)).map(([ek, ev], i) => {
                const mark = ev === JT_CUT || ev === JT_SEEN;
                return <JsonNode key={ek} k={arr || mark ? undefined : ek} v={ev} depth={depth + 1} schema={childOf(ek)} desc={arr ? undefined : childOf(ek)?.description} unknown={!!props && !mark && !(ek in props)} allOpen={allOpen} cut={cut} inert={inert} opened={opened} closedName={mark ? undefined : memberName?.(ev)}
                    // Only at the boundary: opacity compounds, so a dimmed container's own members are not dimmed again.
                    unsent={unsent} dim={from != null && i >= from} path={path != null && !mark ? childPath(path, ek, arr) : undefined} times={times} menuExtra={menuExtra} comma={!mark && i < lastReal} />;
            })}
            {!allOpen && entries.length > shown
                ? <div class="jt-row" style={{ paddingLeft: `${(depth + 1) * 13}px` }}>{allOpen ? null : space}<button class="jt-more" onClick={() => setShown(n => n + JT_PAGE)}>show {Math.min(JT_PAGE, entries.length - shown)} more of {entries.length - shown}</button></div>
                : null}
            <div class="jt-row" style={pad}>{nest}<span class="jt-brace">{arr ? "]" : "}"}</span>{sep}</div>
        </> : null}
    </div>;
}
