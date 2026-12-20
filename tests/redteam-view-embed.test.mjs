// redteam-view-embed.test.mjs — red-team rows a–j for the `| view:` answer embed (docs/spec/PROVENANCE_TEMPLATES.md,
// "Applying a compiled view"): what a hostile answer, value, page, handed-over run or template must not get from it.
// Each row fails first under a mutant that removes the guard it names.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult, openRun } = require("./sidebar-helpers");

const { splitAnswer, tokenIdsIn } = await import("../src/pointers/answer-tokens.ts");
const { toolToken } = await import("../src/util.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { findViewRecord, drawViewEmbed, viewNotInSession, VIEW_EMBEDS_PER_ANSWER, VIEW_WHY_MAX_CHARS } = await import("../src/view/view-embed.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { checkAgainst } = await import("../src/view/view-value.ts");
const { errorLine } = await import("../src/view/view-outline.ts");

after(closeSidebarWorlds);

const RUN = "a1b2c3d4", OUT = "abcdef5";
const H = toolToken(RUN, 2);
const TPL_MISSING = "({ data }) => <Text>{data.nope}</Text>";

/** A compile record for this run, at seq 3, place 0, over `handle`. */
const rec = (template, seq = 3, handle = `@tool:${OUT}`, n = 0) => ({ view: viewId({ runHash: RUN, seq, n }, template, handle), template, handle, n });
const idOf = (r) => r.view.slice("@view:".length);
/** The quoted check error inside a "does not fit" fallback line. */
const quotedOf = (why) => why.slice(why.indexOf("(") + 1, why.lastIndexOf(")"));
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** A generated value that never appears as a literal in this file. */
const secret = () => randomBytes(12).toString("hex");
const answerEl = (w) => [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);

/** A one-run sidebar world: a fetch output `value`, a compile at seq 2 carrying `views`, and the answer. */
async function viewRun(answer, { value = "{}", views = [], hash = RUN } = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "row"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, tool: "fetch_url", token: OUT, result: value }));
    await w.dispatch(agentStep(hash, 2, { seq: 2, tool: "compile_view", arguments: { template: TPL_MISSING, tokens: [`@tool:${OUT}`] }, result: "compiled", views }));
    await w.dispatch(agentResult(hash, answer, 2));
    await w.flush();
    await openRun(w);
    return w;
}

// --- row i: the fallback line quotes the first check error cut at 200 chars, no value in it ---

// 6a has no separate run-log record or answer echo for a view fallback: the person-facing "does not fit this output"
// line is the surface that carries the reason, and it is the one asserted here.

test("row i: a hostile value's keys are quoted in the fallback line at most VIEW_WHY_MAX_CHARS + 1, and no value appears in it", () => {
    const r = rec(TPL_MISSING);
    const values = [secret(), secret(), secret()];
    const value = {
        [`${"k".repeat(60)}<img src=x>`]: values[0],
        [`line\nbreak\u202e${"k".repeat(40)}`]: values[1],
        other: values[2],
    };
    const out = drawViewEmbed(r, idOf(r), JSON.stringify(value));
    assert.ok("why" in out, "the hostile value does not fit");
    assert.match(out.why, /^view @view:[0-9a-f]{7} does not fit this output \(.*\), shown as plain output$/s);
    const q = quotedOf(out.why);
    assert.ok(q.length > 0 && q.length <= VIEW_WHY_MAX_CHARS + 1, `quoted length ${q.length}`);
    for (const v of values) assert.ok(!out.why.includes(v), `value appears in the line: ${out.why}`);
    assert.ok(!LONE_SURROGATE.test(q), "no lone surrogate in the line");
});

test("row i: the line carries the FIRST check error only, and a long key name is cut, not echoed whole", () => {
    const tpl = "({ data }) => <Stack><Text>{data.aaa}</Text><Text>{data.bbb}</Text></Stack>";
    const r = rec(tpl);
    // Two missing keys: the first error names aaa; bbb belongs to the second error and is not printed.
    let out = drawViewEmbed(r, idOf(r), JSON.stringify({}));
    assert.ok("why" in out);
    assert.ok(quotedOf(out.why).includes("aaa"), out.why);
    assert.ok(!quotedOf(out.why).includes("bbb"), out.why);
    // A value whose key list runs past the cap: the quoted part is exactly the first error cut at VIEW_WHY_MAX_CHARS,
    // plus its ellipsis, never longer, and no key is echoed whole (formatKeyName caps each name at 64 chars).
    const key = "k".repeat(VIEW_WHY_MAX_CHARS + 40);
    const value = { [key]: 1, ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${key}${i}`, i])) };
    const full = errorLine(checkAgainst(checkTemplate(tpl), value).errors[0]);
    assert.ok(full.length > VIEW_WHY_MAX_CHARS + 1, `fixture too short: ${full.length}`);
    out = drawViewEmbed(r, idOf(r), JSON.stringify(value));
    assert.ok("why" in out);
    const q = quotedOf(out.why);
    assert.equal(q, `${full.slice(0, VIEW_WHY_MAX_CHARS)}…`);
});

test("row i: the cap never splits a surrogate pair; a high surrogate at the cap's edge moves the cut back one unit", () => {
    const tpl = TPL_MISSING;
    const r = rec(tpl);
    const emojiKey = `${"k".repeat(12)} \u{1F600}${"z".repeat(20)}`;
    const keys = ["A".repeat(70), ...Array.from({ length: 16 }, (_, i) => `s${i}`), emojiKey];
    const value = Object.fromEntries(keys.map((k, i) => [k, i]));
    // The fixture's own claim: the uncut first check error has its high surrogate at index 199 and runs past 200.
    const l1 = checkTemplate(tpl);
    const l2 = checkAgainst(l1, value);
    assert.ok(l2.errors.length);
    const full = errorLine(l2.errors[0]);
    assert.ok(full.length > VIEW_WHY_MAX_CHARS, `uncut length ${full.length}`);
    const hi = full.charCodeAt(VIEW_WHY_MAX_CHARS - 1);
    const lo = full.charCodeAt(VIEW_WHY_MAX_CHARS);
    assert.ok(hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff, `no pair at the edge: ${hi.toString(16)} ${lo.toString(16)}`);
    const out = drawViewEmbed(r, idOf(r), JSON.stringify(value));
    assert.ok("why" in out);
    const q = quotedOf(out.why);
    assert.equal(q, `${full.slice(0, VIEW_WHY_MAX_CHARS - 1)}…`);
    assert.equal(q.length, VIEW_WHY_MAX_CHARS);
    assert.ok(!LONE_SURROGATE.test(q), "a lone surrogate was cut at the cap");
    for (const v of Object.values(value)) assert.ok(!out.why.includes(`"${v}"`));
});

test("row i: in the sidebar the fallback line is that capped text, drawn as text: no element from a hostile key, no value", async () => {
    const r = rec(TPL_MISSING, 2);
    const secretValue = secret();
    const key = `${"k".repeat(60)}<img src=x onerror="alert(1)">`;
    const value = JSON.stringify({ [key]: secretValue });
    const w = await viewRun(`![h](@tool:${OUT} | view:${idOf(r)})`, { value, views: [r] });
    const a = answerEl(w);
    assert.ok(a, "the answer is rendered");
    const fb = a.querySelector(".view-fallback");
    assert.ok(fb, a.innerHTML.slice(0, 400));
    assert.match(fb.textContent, /^view @view:[0-9a-f]{7} does not fit this output \(.*\), shown as plain output$/s);
    const q = quotedOf(fb.textContent);
    assert.ok(q.length <= VIEW_WHY_MAX_CHARS + 1, `${q.length}`);
    assert.ok(!fb.textContent.includes(secretValue), "the value appears in the fallback line");
    assert.equal(fb.children.length, 0, "the line is plain text, no element built from a key");
    assert.equal(a.querySelector("img"), null, "a hostile key became markup");
    await w.flush();
});
