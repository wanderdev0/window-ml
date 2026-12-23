// view-tsx-parity.test.mjs — LITERAL text drawn by the view language equals what TSX draws, case by case against tsc's
// own emit (docs/spec/PROVENANCE_TEMPLATES.md, "The governing rule"; "Slice 1's level 1, as built"). The direction is
// one way: whatever the level-1 check ACCEPTS, TSX draws the same text; what it refuses is the refusal rows'.
//
// Each case is JSX text, a string in braces, or an `alt` string, written into one .tsx file that tsc emits with the
// classic `React.createElement` transform; the emitted module runs against a recording `createElement`, and its string
// children are compared with the LITERAL text of our checked tree. Character references (every name in VIEW_ENTITIES,
// numeric ones at the edges), JSX's whitespace rule across line breaks, and a string literal's escapes are enumerated.
// The reference RENDER (a template bound to a value) is PR 2's: this file covers only what level 1 decides alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { checkTemplate } = await import("../src/view/view-compile.ts");
const { VIEW_ENTITIES } = await import("../src/view/view-parse.ts");

const TSC = path.resolve(import.meta.dirname, "../node_modules/.bin/tsc");

/** The cases: each the inside of a `<Text>` (`text`) or the value of a literal `href` attribute string (`href`): an
 *  attribute string decodes the same way whichever attribute holds it (Image's alt held them until Image left the language). */
function cases() {
    const out = [];
    for (const name of Object.keys(VIEW_ENTITIES)) out.push({ text: `a&${name};b` });
    for (const cp of [0x20, 0x41, 0xA0, 0xE9, 0x2028, 0xD7FF, 0xE000, 0xFFFD, 0x1F600, 0x10FFFF, 0x110000, 0])
        out.push({ text: `a&#${cp};b` }, { text: `a&#x${cp.toString(16)};b` }, { text: `a&#x${cp.toString(16).toUpperCase()};b` });
    for (const t of [
        "  a  b  ", "a\nb", "a\n  b", "  a\n\n  b  ", "\n  a\n", "a \n b", "a\r\nb", "a\tb", "\ta\t\n\tb\t", "a\u00A0\nb",
        "a&nbsp;\n  b", "&nbsp;\n", "\n\n\n", "a &amp;\n &lt; b", "x&#10;y", "x&#x20;\n y", "a{\" \"}b", "a{\"\\n\"}b",
        "{\"a\\tb\\u00e9\\x41\\u{1F600}\"}", "{'it\\'s'}", "{\"  \"}", "line one\n    line two\n\n    line three",
        "a&amp;b&lt;c&gt;d&quot;e&apos;f", "&copy; 2026", "a&notanentity;b", "a&a_b;b", "a&#xD800;b", "a&constructor;b",
    ]) out.push({ text: t });
    // `&nbsp;` mid-path: a trailing one would leave a URL ending in a space, refused as no URL before any decode is compared
    for (const a of ["a&amp;b", "a  b", "a\nb", "&copy; x", "a&#x41;b", "a&#X41;b", "a&bogus;b", "a&nbsp;b"]) out.push({ href: `https://a.example/${a}` });
    return out;
}

/** What tsc's emit draws for each case: the string children of the Text, or the href prop. */
function tscDraws(list) {
    const dir = mkdtempSync(path.join(tmpdir(), "view-parity-"));
    try {
        const body = list.map((c, i) => c.href !== undefined
            ? `export const c${i} = <Link href=${JSON.stringify(c.href).replace(/\\n/g, "\n")}>x</Link>;`
            : `export const c${i} = <Text>${c.text}</Text>;`).join("\n");
        writeFileSync(path.join(dir, "p.tsx"), `declare const React: any; declare const Text: any; declare const Link: any;\n${body}\n`);
        try {
            execFileSync(TSC, ["p.tsx", "--jsx", "react", "--target", "es2022", "--module", "es2022", "--skipLibCheck"], { cwd: dir, encoding: "utf8", stdio: "pipe" });
        } catch { /* type diagnostics (no JSX namespace) do not stop the emit; a missing p.js does */ }
        const js = path.join(dir, "p.js");
        assert.ok(existsSync(js), "tsc emitted the module");
        const src = readFileSync(js, "utf8").replace(/^/, "const React = { createElement: (t, p, ...k) => ({ props: p, kids: k }) }; const Text = 'Text', Link = 'Link';\n");
        writeFileSync(path.join(dir, "p.mjs"), src);
        return import(pathToFileURL(path.join(dir, "p.mjs")).href).then(m => list.map((c, i) => {
            const el = m[`c${i}`];
            return c.href !== undefined ? el.props.href : el.kids.join("");
        })).finally(() => rmSync(dir, { recursive: true, force: true }));
    } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
}

/** What the level-1 check draws for a case, or null when it refuses the template. */
function oursDraws(c) {
    const src = c.href !== undefined
        ? `({ data }) => <Link href=${JSON.stringify(c.href).replace(/\\n/g, "\n")}>x</Link>`
        : `({ data }) => <Text>${c.text}</Text>`;
    const r = checkTemplate(src);
    if (r.errors.length) return null;
    if (c.href !== undefined) return r.tree.attrs.href.text;
    return r.tree.children.map(n => { assert.equal(n.k, "lit", `${src}: only LITERAL text`); return n.text; }).join("");
}

// --- LITERAL text: what the check accepts, TSX draws the same ---

test("every accepted text, string-in-braces and href case draws what tsc's emit draws", async () => {
    const list = cases();
    const theirs = await tscDraws(list);
    let compared = 0;
    const refused = [];
    list.forEach((c, i) => {
        const ours = oursDraws(c);
        if (ours === null) { refused.push(c.text ?? c.href); return; }
        compared++;
        assert.equal(ours, theirs[i], `${JSON.stringify(c)}: ours ${JSON.stringify(ours)}, tsc ${JSON.stringify(theirs[i])}`);
    });
    // the comparison is not vacuous: every entity in the list and most of the rest are accepted and compared
    assert.ok(compared >= Object.keys(VIEW_ENTITIES).length + 40, `compared ${compared}; refused ${JSON.stringify(refused)}`);
});

test("the cases the check refuses are the documented ones: unknown names, &#X, surrogates, bidi, out of range", () => {
    const refusedOk = /&(notanentity|a_b|constructor|bogus);|&#X|&#(55296|1114112|8232);|&#x([dD]800|110000|2028);/;
    for (const c of cases()) {
        if (oursDraws(c) !== null) continue;
        const s = c.text ?? c.href;
        assert.match(s, refusedOk, `refused without a documented reason: ${JSON.stringify(s)}`);
    }
});
