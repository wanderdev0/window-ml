// classify.mjs — sorts each saved reply by the way it makes a view interactive. Committed before the replies were generated.
//
//   node notebooks/view-interaction/classify.mjs --check          the patterns against fixed examples
//   node notebooks/view-interaction/classify.mjs <dir>            one row per reply, then the counts
//
// One reply has ONE form, the first that applies: `state` (a hook or a setter), `html` (a native control or an event
// handler), `prop` (an attribute or a component that asks the renderer for it), `none`. A reply cut off or with no code
// is `no-answer`, counted apart. Majority: more than half of a model's replies that answered, over the tasks a form fits.

import fs from "node:fs";
import path from "node:path";

/** The attribute names read as asking for pages, for sorting, and as passing the rows themselves. */
export const PAGE_ATTR = /^(page|pages|pageSize|perPage|paginate|paginated|pagination|paged|itemsPerPage|rowsPerPage|limit|initialPage|defaultPage)$/i;
export const SORT_ATTR = /^(sort|sortable|sorted|sortBy|sortKey|defaultSort|initialSort|allowSort|enableSort|sorting)$/i;
export const ROWS_ATTR = /^(rows|items|data|source|dataSource)$/i;
/** The components read as a switch between groups, as a fold, and as a page or sort control. */
export const SWITCH_TAG = /^(Tabs|Tab|TabList|TabPanel|TabPanels|TabItem|Switch|Switcher|Toggle|ToggleGroup|Segmented|SegmentedControl)$/;
export const FOLD_TAG = /^(Details|Summary|Accordion|AccordionItem|Collapsible|Disclosure|Expander)$/;
export const CONTROL_TAG = /^(Pagination|Pager|Paginator|Paginated|PaginatedList|Paged|PagedList|Page|Button|Select|SortableTable|DataTable|DataGrid|SortHeader)$/;

/** The code of a reply: its longest fenced block, else the whole text when it holds a template. Comments are dropped. */
export function codeOf(text) {
    const blocks = [...text.matchAll(/```[a-z]*\n([\s\S]*?)(?:```|$)/gi)].map(m => m[1]);
    const code = blocks.sort((a, b) => b.length - a.length)[0] ?? (/<[A-Za-z]/.test(text) ? text : "");
    return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Every opening tag with its attribute names; a value in braces or quotes is skipped whole. */
export function tagsOf(code) {
    const out = [];
    for (const m of code.matchAll(/<([A-Za-z][A-Za-z0-9.]*)(?=[\s/>])/g)) {
        const attrs = []; let i = m.index + m[0].length;
        while (i < code.length) {
            const c = code[i];
            if (c === ">" || (c === "/" && code[i + 1] === ">")) break;
            const a = /^[A-Za-z_][\w-]*/.exec(code.slice(i, i + 80));
            if (a) { attrs.push(a[0]); i += a[0].length; continue; }
            if (c === '"' || c === "'") { const e = code.indexOf(c, i + 1); i = e < 0 ? code.length : e + 1; continue; }
            if (c === "{") { let d = 0; do { if (code[i] === "{") d++; else if (code[i] === "}") d--; i++; } while (d && i < code.length); continue; }
            i++;
        }
        out.push({ tag: m[1], attrs });
    }
    return out;
}

/** One reply's form and the spellings it used. */
export function classify(text, done = "stop") {
    const code = codeOf(text);
    if (!code.trim() || done !== "stop") return { form: "no-answer", used: [] };
    const tags = tagsOf(code), used = new Set();
    for (const { tag, attrs } of tags) {
        if (!/^[A-Z]/.test(tag)) continue;
        if (SWITCH_TAG.test(tag) || FOLD_TAG.test(tag) || CONTROL_TAG.test(tag)) used.add(`<${tag}>`);
        for (const a of attrs) if (PAGE_ATTR.test(a) || SORT_ATTR.test(a) || ROWS_ATTR.test(a)) used.add(`${tag}.${a}`);
    }
    const state = /\buse(State|Reducer|Memo|Signal)\b/.test(code);
    const html = tags.some(t => /^(button|details|input|select|dialog)$/.test(t.tag) || t.attrs.some(a => /^on[A-Z]/.test(a)));
    const prop = [...used].some(u => !ROWS_ATTR.test(u.split(".")[1] ?? ""));
    return { form: state ? "state" : html ? "html" : prop ? "prop" : "none", used: [...used].sort() };
}

const T = "```tsx\n", E = "\n```";
/** Fixed examples, one per form and per trap. */
export const EXAMPLES = [
    ["none", T + "({ data }) => <List>{data.items.map(x => <Li key={x.id}>{x.name}</Li>)}</List>" + E],
    ["prop", T + "({ data }) => <List pageSize={20}>{data.items.map(x => <Li>{x.name}</Li>)}</List>" + E],
    ["prop", T + "({ data }) => <Table rows={data.items} sortable><Th>Name</Th></Table>" + E],
    ["prop", T + "({ data }) => <Tabs><Tab label=\"Flights\"><Text>a</Text></Tab></Tabs>" + E],
    ["none", T + "({ data }) => <Table rows={data.items}><Th>Name</Th></Table>" + E],
    ["state", T + "({ data }) => { const [p, setP] = useState(0); return <button onClick={() => setP(p > 1 ? 0 : 1)}>x</button>; }" + E],
    ["html", T + "({ data }) => <Stack><details><summary>Trains</summary></details></Stack>" + E],
    ["html", T + "({ data }) => <Row><Th onClick={() => sort(\"a\")}>Name</Th></Row>" + E],
    ["none", T + "// useState is not available\n({ data }) => <Text>sortable by page</Text>" + E],
    ["no-answer", "I cannot do that."],
];

if (process.argv[1]?.endsWith("classify.mjs")) {
    if (process.argv[2] === "--check") {
        const bad = EXAMPLES.filter(([want, t]) => classify(t).form !== want);
        for (const [want, t] of bad) console.log(`want ${want}, got ${classify(t).form}: ${t}`);
        console.log(`${EXAMPLES.length - bad.length} of ${EXAMPLES.length} examples`); process.exitCode = bad.length ? 1 : 0;
    } else {
        const dir = process.argv[2], counts = {};
        for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort()) {
            const r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), c = classify(r.content, r.done);
            console.log([r.model, r.task, r.n, c.form, c.used.join(" ")].join("\t"));
            const k = `${r.model}\t${r.task}`; (counts[k] ??= {})[c.form] = (counts[k][c.form] ?? 0) + 1;
        }
        console.log(); for (const [k, v] of Object.entries(counts)) console.log(k, JSON.stringify(v));
    }
}
