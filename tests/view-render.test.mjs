// view-render.test.mjs — the reference render against TSX: a generated corpus of templates and values, each drawn by
// renderView and by tsc's own emit of the same template run on the same value (docs/spec/PROVENANCE_TEMPLATES.md,
// "Repository rules this carries": the conformance test's reference-render half, the coordinator's ruling D).
//
// The corpus is seeded, so a failure names a case that reproduces. tsc emits the classic `React.createElement`
// transform; the emitted module runs against a recording createElement, and what it draws is read as React draws
// children: a string or a number as text, null, undefined and booleans as nothing. The spec departs from that in
// exactly two places, each asserted where it happens: a VERBATIM null or boolean draws its JSON text (TSX draws
// nothing), and an ABSENT chain draws the ABSENT marker (TSX draws nothing). Everything else must be equal: the
// elements, their order, every drawn attribute, and the text of each element.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const V = { cls: "verbatim" };   // a direct tool call's output: these rows draw the template, the class is view-origin.test.mjs's
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { renderView } = await import("../src/view/view-render.ts");

const TSC = path.resolve(import.meta.dirname, "../node_modules/.bin/tsc");
const CASES = 300;

// --- the generator: a value, then a template that reads it ---

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

const WORDS = ["Total", "a  b", "Region:", "&amp; more", "café", "x&lt;y", "line\n   two", " lead", "trail ", "😀 ok", "{\" \"}"];
const STRINGS = ["EU", "", " spaced  out ", "<b>x</b>", "a&amp;b", "naïve", "😀", "null", "0", "line\nbreak"];
const NUMBERS = [0, -1, 19.5, 1e21, 1 / 3, -0, 42, 2 ** 53];
const URLS = ["https://a.example/x?y=1&z=2", "http://b.example/", "https://c.example/p q"];
const IMAGES = ["https://img.example/p.png", "data:image/png;base64,AAAA"];

/** A random value with a fixed vocabulary of keys, deep enough for chains, iterations and optional links. */
function makeValue(r) {
    const scalar = () => { const k = r(); return k < 0.5 ? STRINGS[Math.floor(r() * STRINGS.length)] : k < 0.85 ? NUMBERS[Math.floor(r() * NUMBERS.length)] : k < 0.93 ? null : r() < 0.5; };
    const item = () => ({ name: scalar(), price: scalar(), url: URLS[Math.floor(r() * URLS.length)], tags: Array.from({ length: Math.floor(r() * 3) }, scalar) });
    const v = {
        title: scalar(), region: scalar(), "unit price": scalar(), constructor: scalar(),
        link: URLS[Math.floor(r() * URLS.length)], photo: IMAGES[Math.floor(r() * IMAGES.length)],
        meta: { a: scalar(), b: { c: scalar() } },
        items: Array.from({ length: Math.floor(r() * 4) }, item),
    };
    if (r() < 0.5) v.discount = r() < 0.5 ? null : { amount: scalar() };
    return v;
}

const pick = (r, a) => a[Math.floor(r() * a.length)];
/** A chain into the value's top level, as a template writes it. */
function topChain(r, v) {
    return pick(r, ["data.title", "data.region", `data["unit price"]`, "data.constructor", "data.meta.a", "data.meta.b.c", "data.meta?.b.c",
        ...("discount" in v ? ["data.discount?.amount"] : ["data.discount?.amount", "data.discount?.amount"])]);
}
/** The cells of a text-bearing component: JSX text, slots and `{" "}`, and in Text and Li an inline Link. */
function cells(r, chain, inline = true) {
    const n = 1 + Math.floor(r() * 4), out = [];
    for (let i = 0; i < n; i++) {
        const k = r();
        out.push(inline && k < 0.15 ? `<Link href={data.link}>${cells(r, chain, false)}</Link>` : k < 0.55 ? pick(r, WORDS) : `{${chain()}}`);
    }
    return out.join(r() < 0.3 ? "\n    " : "");
}
function block(r, v, depth) {
    const k = r();
    const chain = () => topChain(r, v);
    if (k < 0.3 || depth > 2) return `<Text>${cells(r, chain)}</Text>`;
    if (k < 0.4) return `<Link href={data.link}>${cells(r, chain, false)}</Link>`;
    if (k < 0.45) return `<Link href="https://lit.example/a">${pick(r, WORDS)}</Link>`;
    if (k < 0.5) return `<Text>${pick(r, ["a photo", "x &amp; y", "café"])}</Text>`;
    if (k < 0.65) return `<List>{data.items.map(item => <Li>${cells(r, () => pick(r, ["item.name", "item.price", "data.region"]))}</Li>)}</List>`;
    if (k < 0.72) return `<List><Li>${cells(r, chain)}</Li><Li>${pick(r, WORDS)}</Li></List>`;
    if (k < 0.8) return `<Stack>{data.items.map((item, i) => <Row key={i}><Link href={item.url}>{item.name}</Link><List>{item.tags.map(t => <Li>{t}</Li>)}</List></Row>)}</Stack>`;
    const kids = Array.from({ length: 1 + Math.floor(r() * 3) }, () => block(r, v, depth + 1)).join(r() < 0.5 ? "\n  " : "");
    return r() < 0.5 ? `<Stack>${kids}</Stack>` : `<Row>${kids}</Row>`;
}
function corpus() {
    const r = rng(20261208), out = [];
    for (let i = 0; i < CASES; i++) {
        const value = makeValue(r);
        out.push({ src: `({ data }) => (\n  <Stack>${block(r, value, 0)}${block(r, value, 0)}</Stack>\n)`, value });
    }
    return out;
}

// --- both renders, as one comparable form ---

/** What TSX draws, React's way: per element, its name, href/src/alt, and its children (text runs and elements). */
async function tsxDraws(list) {
    const dir = mkdtempSync(path.join(tmpdir(), "view-render-"));
    try {
        const body = list.map((c, i) => `export const c${i} = ${c.src};`).join("\n");
        writeFileSync(path.join(dir, "r.tsx"), `declare const React: any; declare const Stack: any, Row: any, Text: any, List: any, Li: any, Link: any, Image: any;\n${body}\n`);
        try { execFileSync(TSC, ["r.tsx", "--jsx", "react", "--target", "es2022", "--module", "es2022", "--skipLibCheck"], { cwd: dir, stdio: "pipe" }); }
        catch { /* type diagnostics do not stop the emit; a missing r.js does */ }
        assert.ok(existsSync(path.join(dir, "r.js")), "tsc emitted the module");
        const names = "Stack Row Text List Li Link Image".split(" ");
        const js = `const React = { createElement: (t, p, ...k) => ({ t, p: p ?? {}, k }) }; ${names.map(n => `const ${n} = "${n}";`).join(" ")}\n` + readFileSync(path.join(dir, "r.js"), "utf8");
        writeFileSync(path.join(dir, "r.mjs"), js);
        const m = await import(pathToFileURL(path.join(dir, "r.mjs")).href);
        return list.map((c, i) => m[`c${i}`]({ data: c.value }));
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** React's children: flatten arrays; strings and numbers are text; null, undefined and booleans draw nothing. */
function reactForm(el) {
    const kids = [];
    const add = (c) => {
        if (Array.isArray(c)) { c.forEach(add); return; }
        if (c === null || c === undefined || typeof c === "boolean") return;
        if (typeof c === "string" || typeof c === "number") {
            const s = String(c);
            if (typeof kids.at(-1) === "string") kids[kids.length - 1] += s; else kids.push(s);
            return;
        }
        kids.push(reactForm(c));
    };
    el.k.forEach(add);
    const attrs = {};
    for (const a of ["href", "src", "alt"]) if (a in el.p) attrs[a] = el.p[a];
    return { name: el.t, attrs, kids: kids.filter(k => k !== "") };
}

/** Our drawn view in the same form, with the spec's two departures from React undone, each counted. */
function oursForm(d, seen) {
    const kids = [];
    for (const c of d.children) {
        let text = null;
        if ("name" in c) { if (c.name === "Link" && (d.name === "Text" || d.name === "Li")) seen.inline++; kids.push(oursForm(c, seen)); continue; }
        if (c.cls === "absent") { seen.absent++; text = ""; }
        else if (c.cls === "verbatim" && (c.scalar === "null" || c.scalar === "boolean")) { seen.jsonText++; text = ""; }
        else text = c.text;
        if (typeof kids.at(-1) === "string") kids[kids.length - 1] += text; else kids.push(text);
    }
    const attrs = {};
    for (const [k, a] of Object.entries(d.attrs)) attrs[k] = a.cls === "absent" ? undefined : a.text;
    return { name: d.name, attrs, kids: kids.filter(k => k !== "") };
}

// --- the comparison ---

test("the reference render draws what tsc's emit draws, over a seeded corpus, but for the spec's two departures", async () => {
    const list = corpus();
    const theirs = await tsxDraws(list);
    const seen = { absent: 0, jsonText: 0, compared: 0, items: 0, inline: 0 };
    list.forEach((c, i) => {
        const l1 = checkTemplate(c.src);
        assert.deepEqual(l1.errors, [], `case ${i}: the generator writes admitted templates\n${c.src}`);
        const l2 = checkAgainst(l1, c.value);
        assert.deepEqual(l2.errors, [], `case ${i}: level 2 accepts the generated value\n${c.src}\n${JSON.stringify(c.value)}`);
        const ours = oursForm(renderView(l1.tree, c.value, V), seen);
        assert.deepEqual(ours, reactForm(theirs[i]), `case ${i}\n${c.src}\n${JSON.stringify(c.value)}`);
        seen.compared++;
        seen.items += c.value.items.length;
    });
    // not vacuous: the corpus reaches iterations, ABSENT, the JSON text of null and booleans, and inline links
    assert.equal(seen.compared, CASES);
    assert.ok(seen.absent > 20 && seen.jsonText > 20 && seen.items > 200 && seen.inline > 50, JSON.stringify(seen));
});

test("the two departures, stated once each: null and booleans draw their JSON text; ABSENT draws the marker", () => {
    const one = (src, value) => { const l1 = checkTemplate(src); assert.deepEqual(checkAgainst(l1, value).errors, []); return renderView(l1.tree, value, V); };
    const d = one("({ data }) => <Text>{data.a} {data.b} {data.c?.x} {data.n}</Text>", { a: null, b: false, n: 19.5 });
    assert.deepEqual(d.children.filter(c => c.cls !== "literal").map(c => [c.cls, c.text ?? null]),
        [["verbatim", "null"], ["verbatim", "false"], ["absent", null], ["verbatim", "19.5"]]);
    assert.deepEqual(JSON.parse(JSON.stringify(one('({ data }) => <Link href={data.u}>go</Link>', { u: "https://a.example" }).attrs)),
        { href: { cls: "verbatim", text: "https://a.example", chain: "data.u" } });
});

test("an inline link keeps the JSX whitespace around it: on one line the spaces are drawn, across lines they are not", () => {
    const one = (src) => { const l1 = checkTemplate(src); assert.deepEqual(l1.errors, [], src); return renderView(l1.tree, { u: "https://a.example/", n: 3 }, V); };
    const flat = (d) => d.children.map(c => "name" in c ? `<${c.name} ${c.attrs.href.text}>${flat(c)}</${c.name}>` : c.text).join("|");
    assert.equal(flat(one("({ data }) => <Text>at <Link href={data.u}>{data.n}</Link> now</Text>")), "at |<Link https://a.example/>3</Link>| now");
    assert.equal(flat(one("({ data }) => <Text>\n  at\n  <Link href={data.u}>here</Link>\n  now\n</Text>")), "at|<Link https://a.example/>here</Link>|now");
    assert.equal(flat(one('({ data }) => <Text>at{" "}<Link href={data.u}>here</Link></Text>')), "at |<Link https://a.example/>here</Link>");
    // the inline link's href is the same mark as a top-level Link's: VERBATIM, with its chain
    const d = one("({ data }) => <Text>at <Link href={data.u}>here</Link></Text>");
    assert.deepEqual(JSON.parse(JSON.stringify(d.children[1].attrs)), { href: { cls: "verbatim", text: "https://a.example/", chain: "data.u" } });
});

test("a fragment draws as a Stack at the root, and its children stand in place when it is nested", () => {
    const shape = (d) => "name" in d ? `${d.name}[${d.children.map(shape).join(",")}]` : d.text ?? d.cls;
    const one = (src) => { const l1 = checkTemplate(src); assert.deepEqual(checkAgainst(l1, { n: 1 }).errors, [], src); return shape(renderView(l1.tree, { n: 1 }, V)); };
    assert.equal(one("({ data }) => <><Text>a</Text><Text>{data.n}</Text></>"), "Stack[Text[a],Text[1]]");
    assert.equal(one("({ data }) => <Stack><><Text>a</Text><Text>b</Text></></Stack>"), "Stack[Text[a],Text[b]]");
    assert.equal(one("({ data }) => <><Text>a</Text><><Text>b</Text></></>"), "Stack[Text[a],Text[b]]");
});

test("the render refuses to draw past a failed level 2, never drawing a partial view", () => {
    const l1 = checkTemplate("({ data }) => <Text>{data.a}</Text>");
    for (const v of [{}, { a: { b: 1 } }, { a: [1] }]) assert.throws(() => renderView(l1.tree, v), /the level-2 check did not pass/);
});
