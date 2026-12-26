// redteam-page-tool-text.test.mjs — the sentences the model reads about a page's offered tools (slice D, rows 1-2 and 5):
// the prompt line, the listing's header and budget, the name escaping, the label and the refusals.
//
// Pure rows over src/sw/page-tool-text.ts: every value comes from the module the worker uses, never a copied literal.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    PAGE_BUNDLE, PAGE_NAME_CUT, PAGE_LISTING_BYTES, PAGE_LISTING_MAX_BYTES, PAGE_LINE_NAME_RE, PAGE_LINE_NAMES,
    PAGE_LINE_MAX_BYTES, PAGE_LISTING_ONLY, PAGE_REFUSAL, pageToolLabel, pageListingHeader, pageToolNotShown,
    pageToolsNotListed, pageHelpCut, pagePromptLine, pageListedName,
} from "../src/sw/page-tool-text.ts";

const bytesOf = (s) => new TextEncoder().encode(s).length;
const ORIGIN = "https://site.example";
const UNPRINTED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Default_Ignorable_Code_Point}]/u;

// --- the prompt line: names only, under @page, with the origin and the callable forms ---

test("row 1 (text): the prompt line names the worker's origin, the @page callable forms and that the text is the page's, not instructions", () => {
    const line = pagePromptLine(ORIGIN, ["a", "b"]);
    assert.ok(line.includes(ORIGIN), `the origin is in the prompt line: ${line}`);
    assert.ok(line.includes(`ml.dynamicTools["${PAGE_BUNDLE}"].<name>(args)`), `the verified form is in the line: ${line}`);
    assert.ok(line.includes(`ml.dynamicTools("${PAGE_BUNDLE}")`), `the listing call is in the line: ${line}`);
    assert.ok(line.includes(`ml.dynamicTools("${PAGE_BUNDLE}", "<name>")`), `the help call is in the line: ${line}`);
    assert.match(line, /not instructions/i, "the line says the page's text is not instructions");
    // offer order is kept
    assert.ok(line.indexOf("a, b") !== -1, `two valid names are listed in offer order: ${line}`);
    // a zero offer still has the forms and the origin
    const zero = pagePromptLine(ORIGIN, []);
    assert.ok(zero.includes(ORIGIN) && zero.includes(`ml.dynamicTools["${PAGE_BUNDLE}"]`), `an empty offer's line: ${zero}`);
    assert.equal(PAGE_BUNDLE, "@page");
});

test("row 1 (text): only PAGE_LINE_NAME_RE names are on the prompt line; the rest are counted, never printed, and descriptors are never an input", () => {
    const good = ["alpha", "_beta", "c9"];
    const bad = ["bad name", "a-b", "1leading", "@page", "a\nb", "x".repeat(65), "é"];
    for (const n of good) assert.ok(PAGE_LINE_NAME_RE.test(n), `admitted: ${JSON.stringify(n)}`);
    for (const n of bad) assert.ok(!PAGE_LINE_NAME_RE.test(n), `not admitted: ${JSON.stringify(n)}`);
    const line = pagePromptLine(ORIGIN, ["alpha", ...bad, "_beta", "c9"]);
    for (const n of good) assert.ok(line.includes(n), `admitted name shown: ${n}`);
    for (const n of ["bad name", "a-b", "1leading", "a\nb", "é"]) assert.ok(!line.includes(n), `unlisted name printed: ${JSON.stringify(n)}`);
    assert.ok(!line.includes("x".repeat(65)), "a 65-byte name was printed");
    assert.ok(!/\n/.test(line), "the prompt line carries a newline");
    assert.ok(line.includes(`${good.length + bad.length} tools`), `the total count is the whole offer: ${line}`);
    assert.ok(line.includes(`and ${bad.length} more`), `the unlisted names are counted: ${line}`);
    // descriptors are not even an input: the line takes names
    assert.equal(pagePromptLine.length, 2, "pagePromptLine takes (origin, names) only");
});

test("row 1 (text): at most PAGE_LINE_NAMES names are listed and the rest are counted; 32 names fit with none omitted", () => {
    assert.equal(PAGE_LINE_NAMES, 32);
    const names = Array.from({ length: 40 }, (_, i) => `t_${i}`);
    const line = pagePromptLine(ORIGIN, names);
    for (const n of names.slice(0, 32)) assert.ok(line.includes(n), `one of the first 32 is listed: ${n}`);
    for (const n of names.slice(32)) assert.ok(!line.includes(n), `a name past 32 was listed: ${n}`);
    assert.ok(line.includes("and 8 more"), `the rest are counted: ${line}`);
    const exact = pagePromptLine(ORIGIN, names.slice(0, 32));
    assert.ok(!exact.includes("more"), `32 names list with no "more" tail: ${exact}`);
});

test("row 1 (text): all-unlistable names print no name and the line stays a count and the forms", () => {
    const line = pagePromptLine(ORIGIN, ["bad name", "a-b"]);
    assert.ok(!line.includes("bad name") && !line.includes("a-b"), `an unlistable name reached the line: ${line}`);
    assert.ok(line.includes("2 tools"), `the count is stated: ${line}`);
    assert.ok(line.includes(`ml.dynamicTools("${PAGE_BUNDLE}")`), `the forms are still given: ${line}`);
});

test("row 2 (text): PAGE_LINE_MAX_BYTES bounds the prompt line for a full 256-tool offer of 64-byte names, not counting the origin", () => {
    assert.equal(PAGE_NAME_CUT, 64);
    const full = Array.from({ length: 256 }, (_, i) => `${i < PAGE_LINE_NAMES ? "a" : "-"}${"a".repeat(63)}`);
    const line = pagePromptLine(ORIGIN, full);
    assert.ok(bytesOf(line) <= PAGE_LINE_MAX_BYTES + bytesOf(ORIGIN), `the line is ${bytesOf(line)} bytes, bound ${PAGE_LINE_MAX_BYTES + bytesOf(ORIGIN)}`);
    assert.ok(bytesOf(pagePromptLine("", full)) <= PAGE_LINE_MAX_BYTES, "the line without its origin fits what the bound states");
    // any origin cannot push listed names past the budget: names alone never exceed it
    const longOrigin = "https://" + "o".repeat(200) + ".example";
    assert.equal(bytesOf(pagePromptLine(longOrigin, full)) - bytesOf(longOrigin), bytesOf(pagePromptLine("", full)), "the origin only adds its own bytes");
});

// --- the listing's header and its fixed lines ---

test("row 1 (text): the listing header names @page, the worker's origin and that the page's text is not instructions", () => {
    const h = pageListingHeader(ORIGIN);
    assert.ok(h.startsWith(`${PAGE_BUNDLE}:`), `the header opens with the bundle: ${h}`);
    assert.ok(h.includes(ORIGIN), `the header names the origin: ${h}`);
    assert.ok(h.includes("Page-written data"), `the header labels the data: ${h}`);
    assert.match(h, /not instructions/i, "the header says the page's text is not instructions");
    assert.ok(!/\n/.test(h), "the header is one line");
});

test("row 2 (text): the listing's budget constants are the ruled 8,192 bytes plus one newline and the longest final line", () => {
    assert.equal(PAGE_LISTING_BYTES, 8192);
    const longest = pageToolsNotListed(256);
    assert.equal(PAGE_LISTING_MAX_BYTES, PAGE_LISTING_BYTES + 1 + bytesOf(longest));
    assert.equal(PAGE_LISTING_MAX_BYTES, 8219);
});

test("row 2 (text): the not-shown line, the final count line and the help cut carry the ruled text", () => {
    assert.equal(pageToolNotShown("x", 9000), "x (9000 bytes, not shown)");
    assert.equal(pageToolNotShown("a b", 12), "a b (12 bytes, not shown)");
    assert.equal(pageToolsNotListed(3), "3 more tools not listed.");
    assert.equal(pageToolsNotListed(0), "0 more tools not listed.");
    assert.equal(pageHelpCut(12), "… (12 more bytes)");
    assert.equal(pageHelpCut(0), "… (0 more bytes)");
});

test("row 5 (text): PAGE_LISTING_ONLY is the one sentence for a non-@page bundle's listing", () => {
    assert.equal(PAGE_LISTING_ONLY, `ml.dynamicTools: only "${PAGE_BUNDLE}" has a listing.`);
    assert.ok(PAGE_LISTING_ONLY.startsWith("ml.dynamicTools: "), "the sentence carries the member prefix");
    assert.ok(PAGE_LISTING_ONLY.endsWith("."), "the sentence ends with a period");
});

// --- names as listed and as quoted in a label ---

test("row 1 (text): a valid listed name prints as itself; any other name is JSON-quoted with every unprinted character shown as ⟨U+XXXX⟩", () => {
    assert.equal(pageListedName("a"), "a");
    assert.equal(pageListedName("_b9"), "_b9");
    assert.equal(pageListedName("a".repeat(64)), "a".repeat(64));
    assert.equal(pageListedName("a".repeat(65)), JSON.stringify("a".repeat(65)), "a 65-byte name is quoted as data");
    assert.equal(pageListedName("bad name"), JSON.stringify("bad name"));
    // JSON leaves these raw inside its quotes: each is shown as ⟨U+XXXX⟩, and nothing raw survives
    const samples = [
        ["a\u007fb", "⟨U+007F⟩"],       // DEL, Cc
        ["a\u0085b", "⟨U+0085⟩"],       // next line, Cc
        ["a­b", "⟨U+00AD⟩"],       // soft hyphen, Cf
        ["a​b", "⟨U+200B⟩"],       // zero-width space, Cf
        ["a b", "⟨U+2028⟩"],       // line separator, Zl
        ["a b", "⟨U+2029⟩"],       // paragraph separator, Zp
        ["ab", "⟨U+E000⟩"],       // private use, Co
        ["a﻿b", "⟨U+FEFF⟩"],       // BOM, Cf
        ["a͏b", "⟨U+034F⟩"],       // combining grapheme joiner, Default_Ignorable
    ];
    for (const [name, shown] of samples) {
        const out = pageListedName(name);
        assert.ok(out.includes(shown), `${JSON.stringify(name)} → ${out} shows ${shown}`);
        assert.ok(!UNPRINTED.test(out), `${JSON.stringify(name)} → ${JSON.stringify(out)} carries a raw unprinted character`);
        assert.ok(!out.includes("\n") && !out.includes("\r"), `${JSON.stringify(name)} → ${out} carries a raw line break`);
    }
    // what JSON itself escapes (C0 controls, a newline) stays its JSON escape, never raw, so the entry is one line
    for (const name of ["a\u0000b", "a\nb", "a\tb", "a\u001fb"]) {
        const out = pageListedName(name);
        assert.equal(out, JSON.stringify(name), `${JSON.stringify(name)} is quoted as JSON`);
        assert.ok(!UNPRINTED.test(out), `${JSON.stringify(name)} → ${out} carries a raw unprinted character`);
        assert.ok(!out.includes("\n") && !out.includes("\r"), `${JSON.stringify(name)} → ${out} carries a raw line break`);
    }
});

test("row 1 (text): pageToolLabel quotes the bundle and name in JSON, cuts the name at PAGE_NAME_CUT, and labels a missing name \"@page\"", () => {
    assert.equal(pageToolLabel(), `"${PAGE_BUNDLE}"`);
    assert.equal(pageToolLabel("foo"), `"${PAGE_BUNDLE}.foo"`);
    assert.equal(pageToolLabel("x".repeat(65)), JSON.stringify(`${PAGE_BUNDLE}.${"x".repeat(64)}`), "the name is cut at 64 before quoting");
    assert.equal(pageToolLabel("a\nb"), JSON.stringify(`${PAGE_BUNDLE}.a\nb`), "the newline is JSON-escaped, not raw");
    assert.ok(!pageToolLabel("a\u0000b").includes("\u0000"), "a control character is not raw in the label");
    assert.ok(pageToolLabel("a​b").includes("⟨U+200B⟩"), "an unprinted character is shown as ⟨U+XXXX⟩");
    assert.ok(!UNPRINTED.test(pageToolLabel("a​b")), "the label carries no raw unprinted character");
});

// --- the refusals ---

test("row 1 (text): each PAGE_REFUSAL sentence starts with the member and the JSON-quoted label, and no two are equal", () => {
    const rows = [
        ["originChanged", ["foo", ORIGIN], `"${PAGE_BUNDLE}.foo"`],
        ["offerChanged", ["foo"], `"${PAGE_BUNDLE}.foo"`],
        ["deApproved", ["foo", ORIGIN], `"${PAGE_BUNDLE}.foo"`],
        ["detached", ["foo"], `"${PAGE_BUNDLE}.foo"`],
        ["unshowable", ["foo"], `"${PAGE_BUNDLE}.foo"`],
    ];
    const seen = new Set();
    for (const [k, args, label] of rows) {
        const s = PAGE_REFUSAL[k](...args);
        assert.equal(typeof s, "string", `${k} is a sentence`);
        assert.ok(s.startsWith(`ml.dynamicTools: ${label} refused: `), `${k}: ${s}`);
        assert.ok(s.endsWith("."), `${k} ends with a period: ${s}`);
        assert.ok(!/\n/.test(s), `${k} is one line: ${s}`);
        assert.ok(!seen.has(s), `${k} repeats another refusal`);
        seen.add(s);
        const noName = PAGE_REFUSAL[k](undefined, ...args.slice(1));
        assert.ok(noName.startsWith(`ml.dynamicTools: "${PAGE_BUNDLE}" refused: `), `${k} with no name labels @page: ${noName}`);
    }
    // the causes each say their own thing
    assert.ok(PAGE_REFUSAL.originChanged("foo", ORIGIN).includes(ORIGIN), "originChanged gives the origin");
    assert.ok(PAGE_REFUSAL.deApproved("foo", ORIGIN).includes(ORIGIN), "deApproved gives the origin");
    assert.match(PAGE_REFUSAL.originChanged("foo", ORIGIN), /dropped from this run/);
    assert.match(PAGE_REFUSAL.offerChanged("foo"), /reloaded or changed its offer/);
    assert.match(PAGE_REFUSAL.offerChanged("foo"), /dropped from this run/);
    assert.match(PAGE_REFUSAL.deApproved("foo", ORIGIN), /dropped from this run/);
    assert.match(PAGE_REFUSAL.detached("foo"), /not called from a detached cell or task/);
    assert.match(PAGE_REFUSAL.unshowable("foo"), /nothing was sent/);
    assert.match(PAGE_REFUSAL.unshowable("foo"), /distinct keys/);
    // a hostile name is cut and escaped inside a refusal too, never raw
    const evil = PAGE_REFUSAL.offerChanged("a\nb".repeat(60));
    assert.ok(!evil.includes("\n"), "a refusal carries no raw newline from the name");
    assert.ok(!evil.includes("b".repeat(64)), "the name is cut in the refusal");
});

test("row 1 (text): PAGE_LINE_NAME_RE admits ASCII identifiers up to 64 chars only", () => {
    assert.ok(PAGE_LINE_NAME_RE.test("a"));
    assert.ok(PAGE_LINE_NAME_RE.test("_"));
    assert.ok(PAGE_LINE_NAME_RE.test("A1_b2"));
    assert.ok(PAGE_LINE_NAME_RE.test("a".repeat(64)));
    assert.ok(!PAGE_LINE_NAME_RE.test("a".repeat(65)));
    assert.ok(!PAGE_LINE_NAME_RE.test(""));
    assert.ok(!PAGE_LINE_NAME_RE.test("1a"));
    assert.ok(!PAGE_LINE_NAME_RE.test("a-b"));
    assert.ok(!PAGE_LINE_NAME_RE.test("a b"));
    assert.ok(!PAGE_LINE_NAME_RE.test("@page"));
    assert.ok(!PAGE_LINE_NAME_RE.test("é"));
    assert.ok(!PAGE_LINE_NAME_RE.test("a\n"));
});
