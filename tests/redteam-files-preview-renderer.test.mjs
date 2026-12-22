// redteam-files-preview-renderer.test.mjs — RED TEAM for the renderers' `whole text` form (ml-fs slice 3, PR B;
// docs/spec/FILE_ATTACHMENTS.md "One contract, two input forms", "Diff or whole file", "The first renderer: CSV and
// TSV"): CSV and TSV declare the form and take a cut text; a whole-text grid draws line 1 as its header and each line
// after as one record, nothing marked and no count; a cut inside a quoted field returns nothing; the renderer reads
// only its input's data and extension. Written failing-first at b0f962ca, where CSV_RENDERER declares the `rows` form
// only and returns null for every whole-text input.
// The preview's reader and relay are in redteam-files-preview-serve.test.mjs; the command and reach are in
// redteam-files-preview-command.test.mjs and redteam-files-preview-reach.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { renderFile, FILE_RENDERERS } = await import("../src/sidebar/transcript/file-renderers.ts");
const { CSV_RENDERER } = await import("../src/sidebar/transcript/csv-renderer.tsx");

const ALPHABET = "BFGHJLPQSUVWXYZ";
const fresh = (len = 16) => Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
const flush = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Draw a VNode into a fresh element. */
async function drawn(node) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    render(node, el);
    await flush();
    return { el, done: () => { render(null, el); el.remove(); } };
}
const cellsOf = (tr) => [...tr.querySelectorAll("td")].slice(1).map((td) => td.textContent);
const whole = (text, ext = "csv", cut = false) => ({ form: "whole text", text, ext, cut });

// --- the declared form and a plain grid ---

test("RED TEAM (preview renderer R12): CSV and TSV declare the whole text form and take a cut text, and a whole-text CSV draws line 1 as its header, each line after as one record, nothing marked and no count", async () => {
    const csv = FILE_RENDERERS.find((r) => r.exts.includes("csv"));
    assert.ok(csv, "no renderer declares csv");
    assert.ok(csv.forms.includes("rows"), "the rows form is not declared");
    assert.ok(csv.forms.includes("whole text"), "the whole text form is not declared");
    assert.equal(csv.takesCut, true, "the CSV renderer does not declare that it takes a cut text");
    assert.ok(CSV_RENDERER.exts.includes("csv") && CSV_RENDERER.exts.includes("tsv"), "the CSV renderer's extensions");
    assert.equal(CSV_RENDERER.takesCut, true);
    const view = renderFile("csv", whole("id,qty,note\na,1,ok\nb,2,ok\n"));
    assert.ok(view, "a whole-text CSV drew nothing");
    const { el, done } = await drawn(view);
    try {
        assert.ok(el.querySelector(".r-df-scroll > .r-df-table"), "no grid");
        assert.deepEqual([...el.querySelectorAll("thead th")].slice(1).map((t) => t.textContent), ["id", "qty", "note"], "line 1 is not the header");
        const trs = [...el.querySelectorAll("tbody tr")];
        assert.deepEqual(trs.map(cellsOf), [["a", "1", "ok"], ["b", "2", "ok"]], "the records are not the lines after line 1");
        assert.equal(el.querySelectorAll(".csvr-rep, .csvr-cell-diff, .csvr-del, .csvr-add, .csvr-gap").length, 0, "a whole-text record was marked as a change or a gap");
        for (const tr of trs) {
            const cls = tr.querySelectorAll("td");
            assert.equal([...cls].some((td) => td.hasAttribute("data-tip") || /diff|rep|del|add/.test(td.className)), false, `a whole-text cell is marked: ${tr.outerHTML}`);
        }
        assert.ok(trs[0].querySelectorAll("td")[2].classList.contains("r-td-num"), "a number is not right-aligned as the grid draws it");
        assert.equal(/\brecords?\b/i.test(el.textContent), false, `the whole-text grid states a record count: ${el.textContent}`);
        assert.equal(/\b(stopped|cut)\b/i.test(el.textContent), false, `the whole-text grid draws the preview's cut line: ${el.textContent}`);
        // TSV in the whole-text form, with CRLF line ends.
        const tsv = renderFile("tsv", whole("id\tqty\r\na\t1\r\nb\t2\r\n", "tsv"));
        assert.ok(tsv, "a whole-text TSV drew nothing");
        const t = await drawn(tsv);
        try {
            assert.deepEqual([...t.el.querySelectorAll("thead th")].slice(1).map((x) => x.textContent), ["id", "qty"]);
            assert.deepEqual([...t.el.querySelectorAll("tbody tr")].map(cellsOf), [["a", "1"], ["b", "2"]]);
        } finally { t.done(); }
    } finally { done(); }
});

// --- R12: a cut inside a quoted field ---

test("RED TEAM (preview renderer R12): a cut inside a quoted CSV field leaves an unterminated quote and the renderer returns nothing, drawing no partial record", () => {
    for (const text of [
        'id,note\na,1\nb,"part',
        'id,note\na,1\nb,"two, three',
        'id,note\na,"first\nsecond',
        'id,note\na,"first\n',
    ]) {
        assert.equal(renderFile("csv", whole(text, "csv", true)), null, `a cut inside a quoted field drew a grid: ${JSON.stringify(text)}`);
    }
    assert.equal(renderFile("tsv", whole('id\tnote\na\t1\nb\t"part', "tsv", true)), null, "a TSV cut inside a quoted field drew a grid");
    // Positive control: the same file cut at a line break, whole records only, draws them.
    const ok = renderFile("csv", whole('id,note\na,1\nb,2\n', "csv", true));
    assert.ok(ok, "a cut at a line break between whole records drew nothing");
});

// --- a cut at a record boundary, and the records it draws ---

test("RED TEAM (preview renderer): a cut text at a record boundary draws exactly the complete records it holds and no record count, and line 1 is always the header", async () => {
    const text = "id,qty\na,1\nb,2\nc,3\n";
    const view = renderFile("csv", whole(text, "csv", true));
    assert.ok(view, "a cut at a line break drew nothing");
    const { el, done } = await drawn(view);
    try {
        assert.deepEqual([...el.querySelectorAll("thead th")].slice(1).map((t) => t.textContent), ["id", "qty"], "line 1 is not the header of a cut text");
        assert.deepEqual([...el.querySelectorAll("tbody tr")].map(cellsOf), [["a", "1"], ["b", "2"], ["c", "3"]], "a cut text did not draw its complete records exactly");
        assert.equal(/\brecords?\b/i.test(el.textContent), false, `the cut text's grid states a record count: ${el.textContent}`);
        assert.equal(el.querySelectorAll(".csvr-gap").length, 0, "a cut text drew a gap marker");
    } finally { done(); }
    // The same text uncut draws the same records.
    const uncut = renderFile("csv", whole(text, "csv", false));
    assert.ok(uncut, "the uncut text drew nothing");
    const u = await drawn(uncut);
    try {
        assert.deepEqual([...u.el.querySelectorAll("tbody tr")].map(cellsOf), [["a", "1"], ["b", "2"], ["c", "3"]]);
    } finally { u.done(); }
});

// --- when the text cannot be drawn truthfully ---

test("RED TEAM (preview renderer): a record whose column count differs from the header, a one-column file, a record spanning lines and a stray quote each return nothing", () => {
    for (const [why, text] of [
        ["a record with more columns than the header", "id,qty\na,1,extra\nb,2\n"],
        ["a record with fewer columns than the header", "id,qty\na\nb,2\n"],
        ["a header with more columns than the records", "id,qty,note\na,1\nb,2\n"],
        ["a one-column file", "justone\na\nb\n"],
        ["a record spanning lines", 'id,note\na,"x\ny"\nb,2\n'],
        ["an unclosed quote", 'id,note\na,"x\n\nb,2\n'],
        ["a stray quote in a cell", 'id,note\na,1"2\nb,2\n'],
    ]) {
        assert.equal(renderFile("csv", whole(text)), null, `${why} drew a grid`);
    }
    assert.ok(renderFile("csv", whole("id,qty\na,1\nb,2\n")), "the positive control drew nothing");
});

// --- masking happens before the renderer; broken structure gives nothing, a quoted mask keeps its columns ---

test("RED TEAM (preview renderer): masked text that breaks a record's shape gives no grid, and a masked value quoted inside a record keeps its column count and draws as stars", async () => {
    // An unquoted mask that swallowed a delimiter splits one cell into two: column count differs from the header.
    assert.equal(renderFile("csv", whole("id,note\na,***,***\n")), null, "a mask that split a cell drew a grid");
    assert.equal(renderFile("csv", whole("id,note\na,1\nb,2,3\n")), null, "a split record drew a grid");
    // A masked value quoted inside its record draws as stars, with no real byte and nothing marked.
    const MARK = "******".slice(0, 6);
    const view = renderFile("csv", whole(`id,note\na,"${MARK}"\nb,"x,y"\n`));
    assert.ok(view, "a quoted masked value drew nothing");
    const { el, done } = await drawn(view);
    try {
        const trs = [...el.querySelectorAll("tbody tr")];
        assert.deepEqual(trs.map(cellsOf), [["a", MARK], ["b", "x,y"]], "a quoted masked value or a quoted delimiter changed the record's shape");
        assert.equal(el.querySelectorAll(".csvr-cell-diff").length, 0, "a masked cell was marked");
    } finally { done(); }
});

// --- the renderer reads only its input's data and extension ---

test("RED TEAM (preview renderer): extra fields naming a session, path, step, surface or caller change nothing drawn and appear nowhere", async () => {
    const text = "id,qty\na,1\nb,2\n";
    const SESSION = `sess-${fresh(14)}`;
    const PATH = `attached/${fresh(8)}/table.csv`;
    const CALLER = `caller-${fresh(10)}`;
    const extras = { form: "whole text", text, ext: "csv", cut: false, session: SESSION, path: PATH, step: 7, surface: "preview", caller: CALLER };
    const plainView = renderFile("csv", whole(text));
    const extraView = renderFile("csv", extras);
    assert.ok(plainView && extraView, "whole-text CSV drew nothing");
    const a = await drawn(plainView);
    const b = await drawn(extraView);
    try {
        assert.equal(b.el.innerHTML, a.el.innerHTML, "extra fields changed what the renderer drew");
        const html = b.el.outerHTML;
        for (const [what, v] of [["session", SESSION], ["path", PATH], ["caller", CALLER], ["step", "7"], ["surface", "preview"]]) {
            assert.equal(html.includes(v), false, `the renderer put ${what} into the grid`);
        }
    } finally { a.done(); b.done(); }
});

// --- no grid for another type, a binary, or a malformed whole-text input ---

test("RED TEAM (preview renderer): a type with no renderer and a malformed whole-text input draw nothing, and no renderer is asked for a binary type", () => {
    for (const ext of ["txt", "png", "pdf", "json", "bin"]) {
        assert.equal(renderFile(ext, whole("id,qty\na,1\n", ext)), null, `a ${ext} file drew a grid`);
    }
    assert.equal(renderFile("csv", { form: "whole text", text: undefined, ext: "csv", cut: false }), null, "a missing text reached the caller as a throw");
    assert.equal(renderFile("csv", { form: "whole text", text: 42, ext: "csv", cut: false }), null, "a non-string text reached the caller as a throw");
});
