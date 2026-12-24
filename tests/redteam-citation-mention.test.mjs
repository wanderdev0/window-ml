// A citation inside code the renderer draws is mentioned, not drawn, for every fence shape — whatever the opening
// and inner run lengths, line ending, indent or missing close. The oracle is the drawn page: a plain word in the
// citation's place, and whether markdown() places it inside <pre>/<code>; a fence the page leaves open with nothing
// pairing its opening run keeps a citation prose to the end even when the page shows the run as text.
// docs/spec/TOOL_TOKENS.md, "Token model".
import { test } from "node:test";
import assert from "node:assert/strict";
const F = await import("../src/sidebar/format.ts");
const { splitAnswer, hasTokens, tokenIdsIn } = await import("../src/pointers/answer-tokens.ts");
const { splitProse } = await import("../src/sidebar/transcript/prose.tsx");
const { resolveOutputs } = await import("../src/pointers/answer-set.ts");
const { setAsideTokens } = await import("../src/sidebar/transcript/streaming-md.tsx");
const { toolToken } = await import("../src/util.ts");

const A = toolToken("citation-mention-a"), V = toolToken("citation-mention-v");
const TOKENS = {
    embed: { md: `![x](@tool:${A})`, ids: [A] },
    link: { md: `[x](@tool:${A}:out)`, ids: [A], pointer: true },
    view: { md: `![x](@tool:${A} | view:${V})`, ids: [A] },
    bare: { md: `![x](@view:${V})`, ids: [] },
};
const OPTS = { math: true, addr: () => "tip", msg: () => true };
const MARK = /\uE000\d+\uE001/;
const WORD = "Qzxword";
const INDENTS = ["", " ", "  ", "   ", "    ", "\t"];
const INNER_RUNS = [1, 2, 3, 4, 5, 6, 7];
const STREAM_SEED = 0x5eed2695;
/** The reply as AnswerBody draws it: citations cut out for marks, then markdown(). */
const draw = (md) => { let n = 0; return F.markdown(splitAnswer(md).map((s) => s.kind === "prose" ? s.text : `\uE000${n++}\uE001`).join(""), OPTS); };
/** Where the renderer draws what is at WORD's place: inside <code>, inside <pre> (or only an inline <code>), and the
 *  HTML before it. */
function wordPlace(md) {
    const html = F.markdown(md, OPTS);
    const at = html.indexOf(WORD);
    assert.ok(at >= 0, `the oracle word is in the renderer's output: ${JSON.stringify(html)}`);
    assert.equal(html.indexOf(WORD, at + WORD.length), -1, `the oracle word appears once: ${JSON.stringify(html)}`);
    let pre = 0, code = 0;
    for (const m of html.slice(0, at).matchAll(/<\/?(?:pre|code)\b[^>]*>/g)) {
        const close = m[0].startsWith("</");
        if (/<\/?(?:pre)\b/.test(m[0])) pre += close ? -1 : 1;
        if (/<\/?(?:code)\b/.test(m[0])) code += close ? -1 : 1;
    }
    assert.ok(pre === 0 || code > 0, `a <pre> holds <code>: ${JSON.stringify(html)}`);
    return { code: code > 0, pre: pre > 0, before: html.slice(0, at) };
}
/** The test's own small reader: does the page leave a fence open before WORD (a valid opener with no page-style
 *  closer, its run still shown as literal text before the word)? Not md-fence's reader. */
const OPEN_RUN = /^( {0,3})(`{3,}(?=[^`]*$)|~{3,})(.*)$/;
const CLOSE_RUN = /^ {0,3}(`+|~+)[ \t]*$/;
/** The settled page pairs a bare line of six or more backticks within its line: the renderer turns the run into an
 *  empty code block, with no backtick left as text. TOOL_TOKENS.md, "Token model": "six or more backticks do so
 *  alone". */
function pairsWithinLine(rawLine) {
    if (!/^[ \t]*`{6,}[ \t]*\r?$/.test(rawLine)) return false;
    const html = F.markdown(rawLine, OPTS);
    const text = html.replace(/<[^>]*>/g, "");
    return /<pre\b/.test(html) && text.trim() === "" && !text.includes("`");
}
function pageLeavesOpen(md, place) {
    if (place.code) return false;
    const literal = place.before.replace(/<pre\b[\s\S]*?<\/pre>/g, "");
    if (!/(?:`{3,}|~{3,})/.test(literal)) return false;
    const lines = md.split("\n").map((l) => l.replace(/\r$/, ""));
    const wordLine = lines.findIndex((l) => l.includes(WORD));
    let open = null;   // the opener run this fence's lines belong to, until a closer closes it
    for (let i = 0; i < (wordLine < 0 ? lines.length : wordLine); i++) {
        if (open) {
            const c = CLOSE_RUN.exec(lines[i]);
            if (c && c[1][0] === open.ch && c[1].length >= open.n) open = null;
            continue;
        }
        const m = OPEN_RUN.exec(lines[i]);
        if (!m || !literal.includes(m[2])) continue;
        open = { ch: m[2][0], n: m[2].length };
    }
    return open !== null;
}
/** Every fence shape, each a function of the citation text; an unclosed shape carries `unclosed` and the closing
 *  line (`closer`) that would close it. */
function shapes() {
    const controls = [
        { why: "closed fence", control: "LF backtick closed", side: "code", md: (t) => "```\n" + t + "\n```" },
        { why: "closed fence", control: "LF tilde closed", side: "code", md: (t) => "~~~\n" + t + "\n~~~" },
        { why: "closed fence", control: "CRLF backtick closed", side: "code", md: (t) => "```\r\n" + t + "\r\n```" },
        { why: "closed fence", control: "CRLF tilde closed", side: "code", md: (t) => "~~~\r\n" + t + "\r\n~~~" },
        { why: "closed fence", control: "LF four-backtick closed with three backticks inside", side: "code", md: (t) => "````\n```\n" + t + "\n````" },
        { why: "closed fence", control: "CRLF four-backtick closed with three backticks inside", side: "code", md: (t) => "````\r\n```\r\n" + t + "\r\n````" },
    ];
    const out = [];
    for (const nl of ["\n", "\r\n"]) for (const ch of ["`", "~"]) for (let n = 3; n <= 6; n++) {
        for (const indent of INDENTS) {
            for (let inner = 1; inner <= n + 1; inner++) {
                const label = `${ch.repeat(n)}/${nl === "\r\n" ? "CRLF" : "LF"}, indent ${JSON.stringify(indent)}, inner ${inner}`;
                for (const tail of inner >= 3 ? ["", " x"] : [""]) {
                    // A bare run at least as long as the opener closes the fence, so the final line OPENS a new fence
                    // rather than closing the first: the citation is outside code, drawn on the page. It is not an
                    // open-fence streaming shape (the trailing opener has nothing after it to close).
                    const closedByInner = tail === "" && inner >= n;
                    out.push({ nl, ch, indent, inner, closedByInner, why: `${closedByInner ? "closed by inner run" : "open"} ${label}${JSON.stringify(tail)}`, md: (t) => `${indent}${ch.repeat(n)}${nl}${ch.repeat(inner)}${tail}${nl}${t}${nl}${ch.repeat(n)}` });
                }
                const closer = `${nl}${ch.repeat(n)}`;
                out.push({ nl, ch, indent, inner, why: `unclosed lang ${label}${inner >= 3 ? " x" : ""}`, unclosed: true, closer, md: (t) => `${indent}${ch.repeat(n)}js${nl}${ch.repeat(inner)}${inner >= 3 ? " x" : ""}${nl}${t}` });
                out.push({ nl, ch, indent, inner, why: `unclosed bare ${label}${inner >= 3 ? " x" : ""}`, unclosed: true, closer, md: (t) => `${indent}${ch.repeat(n)}${nl}${ch.repeat(inner)}${inner >= 3 ? " x" : ""}${nl}${t}` });
            }
        }
    }
    for (const ch of ["`", "~"]) for (const n of [3, 4]) for (const inner of [1, 3]) {
        const run = ch.repeat(n), inRun = ch.repeat(inner);
        out.push({ ch, n, inner, why: `blockquote ${run} LF, inner ${inner}`, md: (t) => `> ${run}\n> ${inRun}\n> ${t}\n> ${run}` });
        out.push({ ch, n, inner, why: `list item ${run} LF, inner ${inner}`, md: (t) => `- ${run}\n  ${inRun}\n  ${t}\n  ${run}` });
        out.push({ ch, n, inner, why: `mid-line open ${run} LF, inner ${inner}`, md: (t) => `text ${run}\n${inRun}\n${t}\n${run}` });
    }
    return [...controls, ...out];
}

// --- every fence shape follows the drawn page ---
test("every fence shape follows the drawn page: inside code a citation is prose, outside it is drawn", (t) => {
    const all = shapes();
    assert.ok(all.length >= 1600, `the enumeration covers the shapes: ${all.length}`);
    const controlSide = new Map();
    let inside = 0, outside = 0, inline = 0, red = [];
    let bareText = 0, langCode = 0, crlfTildeOpen = 0;
    for (const at of all) {
        const wordMd = at.md(WORD);
        const place = wordPlace(wordMd);
        const leftOpen = pageLeavesOpen(wordMd, place);
        const shapeInFence = place.code || leftOpen;
        if (at.control) controlSide.set(at.control, place.code ? "code" : "prose");
        if (at.unclosed) {
            if (place.code) langCode++;
            if (leftOpen && !place.code) bareText++;
        }
        if (leftOpen && at.nl === "\r\n" && at.ch === "~") crlfTildeOpen++;
        for (const [name, form] of Object.entries(TOKENS)) {
            const md = at.md(form.md);
            const why = `${at.control ? `control ${at.control}: ` : ""}${at.why}, ${name}: ${JSON.stringify(md)}`;
            if (shapeInFence) {
                try {
                    assert.deepEqual(splitAnswer(md), [{ kind: "prose", text: md }], why);
                    assert.equal(hasTokens(md), false, why);
                    assert.deepEqual([...tokenIdsIn(md)], [], why);
                    if (form.pointer) assert.deepEqual(splitProse(md), [{ text: md }], why);
                    assert.ok(!MARK.test(draw(md)), `the token is drawn inside the fence: ${why}`);
                    // A closed block the page draws as a <pre> must still be that <pre> on the citation's page; an
                    // unclosed shape's own page may show the run as text (a bare fence the page leaves open).
                    if (!at.unclosed && place.pre) assert.ok(/<pre\b/.test(draw(md)), `the renderer draws the fence as code: ${why}`);
                } catch (e) { red.push("IN " + e.message.split("\n")[0]); }
            } else {
                try {
                    assert.equal(hasTokens(md), true, `no fence is drawn, so the token is drawn: ${why}`);
                    assert.deepEqual([...tokenIdsIn(md)].sort(), [...form.ids].sort(), why);
                    if (form.pointer) assert.equal(splitProse(md).some((s) => s.label !== undefined), true, why);
                    assert.ok(MARK.test(draw(md)), `the token is drawn: ${why}`);
                } catch (e) { red.push("OUT " + e.message.split("\n")[0]); }
            }
        }
        if (shapeInFence) inside++; else outside++;
        if (place.code && !place.pre) inline++;
    }
    for (const at of all.filter((s) => s.control && s.side)) {
        if (controlSide.get(at.control) !== at.side) red.push(`CONTROL control ${at.control} is drawn as ${at.side}, the page draws ${controlSide.get(at.control)}`);
    }
    t.diagnostic(`shapes: ${inside} expected prose (${inline} inline-only drawn), ${outside} expected drawn`);
    t.diagnostic(`unclosed fences the page leaves as text: ${bareText} bare; unclosed language fences drawn as code: ${langCode}`);
    t.diagnostic(`CRLF tilde shapes the page leaves open (prose by exception): ${crlfTildeOpen}`);
    assert.ok(inside >= 400 && outside >= 300, `both sides are reached by shape: ${inside} inside, ${outside} outside`);
    assert.deepEqual(red, [], `${red.length} shapes disagree with the drawn page (first):\n${red.slice(0, 12).join("\n")}`);
});

// --- streaming: every prefix of a seeded sample of shapes ---
function seededSample(pool) {
    let s = STREAM_SEED >>> 0;
    const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    const out = [];
    const add = (x) => { if (x && !out.includes(x)) out.push(x); };
    add(shuffled.find((x) => x.nl === "\r\n")); add(shuffled.find((x) => x.ch === "`")); add(shuffled.find((x) => x.ch === "~"));
    for (const ind of INDENTS) add(shuffled.find((x) => x.indent === ind));
    for (const r of INNER_RUNS) add(shuffled.find((x) => x.inner === r));
    add(shuffled.find((x) => /^mid-line /.test(x.why)));
    for (const x of shuffled) { if (out.length >= 48) break; add(x); }
    return out;
}
/** Which of the two citations (before or after the trailing prose word) setAsideTokens draws. `live` is the streaming
 *  call the sidebar makes while a reply is still arriving; without it, the settled reply. */
function drawnSides(s, live) {
    const md = setAsideTokens(s, undefined, live).md;
    const at = md.indexOf("after ");
    const out = new Set();
    for (const m of md.matchAll(/@@TOK\d+@@/g)) out.add(at >= 0 && m.index > at ? "after" : "inside");
    return out;
}
const sameSides = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
test("as a reply streams, a citation is drawn only where the settled reply draws it, and at full text the drawn sets agree apart from the counted exemption", (t) => {
    const all = shapes();
    const pool = all.filter((s) => !s.control && !s.closedByInner);
    assert.ok(pool.filter((s) => s.indent === "    ").length >= 250, `the generator emits the indented-fence shapes: ${pool.filter((s) => s.indent === "    ").length}`);
    assert.ok(pool.filter((s) => s.indent === "\t").length >= 250, `the generator emits the tab-fence shapes: ${pool.filter((s) => s.indent === "\t").length}`);
    assert.ok(pool.filter((s) => /^mid-line /.test(s.why)).length >= 8, `the generator emits the mid-line shapes: ${pool.filter((s) => /^mid-line /.test(s.why)).length}`);
    const sample = seededSample(pool);
    assert.ok(sample.length >= 40, `the seeded sample covers a floor of shapes: ${sample.length}`);
    assert.ok(sample.some((s) => s.nl === "\r\n"), "CRLF is in the sample");
    for (const ind of INDENTS) assert.ok(sample.some((s) => s.indent === ind), `indent ${JSON.stringify(ind)} is in the sample`);
    for (const r of INNER_RUNS) assert.ok(sample.some((s) => s.inner === r), `inner run length ${r} is in the sample`);
    const nIndented = sample.filter((s) => s.indent === "    ").length;
    const nTab = sample.filter((s) => s.indent === "\t").length;
    const nMidline = sample.filter((s) => /^mid-line /.test(s.why)).length;
    assert.ok(nIndented >= 1, `an indented-fence shape is in the sample: ${nIndented}`);
    assert.ok(nTab >= 1, `a tab-fence shape is in the sample: ${nTab}`);
    assert.ok(nMidline >= 1, `a mid-line shape is in the sample: ${nMidline}`);
    let red = [], exempted = 0, checkedNoExemption = 0, prefixesChecked = 0, drawnPrefixes = 0, bothAfter = 0;
    const exemptByCause = new Map(), disagreeByCause = new Map();
    for (const at of sample) for (const [name, form] of Object.entries(TOKENS)) {
        const tok = form.md;
        const body = at.unclosed ? at.md(tok) + at.closer : at.md(tok);
        const nl = at.nl ?? "\n";
        const whole = body + `${nl}after ${tok}`;
        const why = `${at.why}, ${name}: ${JSON.stringify(whole)}`;
        const settled = drawnSides(whole);
        const live = drawnSides(whole, true);
        if (live.has("after") && settled.has("after")) bothAfter++;
        let bad = null;
        for (let n = 1; n <= whole.length; n++) {
            prefixesChecked++;
            const drawn = drawnSides(whole.slice(0, n), true);
            if (drawn.size > 0) drawnPrefixes++;
            for (const side of drawn) {
                if (!settled.has(side)) { bad = `drew ${side} at prefix ${n}/${whole.length}, which the settled reply draws as text: ${JSON.stringify(whole.slice(0, n))}`; break; }
            }
            if (bad) break;
        }
        if (bad) { red.push(`${why}: ${bad}`); }
        else if (!sameSides(live, settled)) {
            // The accepted exemption: a bare line of six or more backticks that the settled page pairs within its line;
            // the citation after it is paired into that line's empty code block once settled, drawn live as prose.
            const bareLine = whole.split("\n").find(pairsWithinLine);
            const liveExtra = [...live].filter((s) => !settled.has(s));
            const causeOk = bareLine !== undefined && liveExtra.length === 0 && settled.has("after") && !live.has("after");
            const cause = bareLine === undefined ? "no bare six-backtick line paired within its line"
                : liveExtra.length ? `live draws ${liveExtra.join(",")} not settled`
                : !settled.has("after") ? "settled does not draw the after citation"
                : "live already draws the after citation";
            if (causeOk) {
                exempted++;
                const key = `${JSON.stringify(bareLine)} paired within its line; live ${[...live].sort().join(",")}; settled ${[...settled].sort().join(",")}`;
                exemptByCause.set(key, (exemptByCause.get(key) ?? 0) + 1);
            } else {
                red.push(`${why}: drawn sets differ at full text (live ${[...live].sort().join(",")}; settled ${[...settled].sort().join(",")}): ${cause}`);
                disagreeByCause.set(cause, (disagreeByCause.get(cause) ?? 0) + 1);
            }
        } else checkedNoExemption++;
    }
    const fmt = (m) => [...m].sort().map(([k, v]) => `${v} ${k}`).join("; ") || "none";
    t.diagnostic(`streaming sample: ${sample.length} shapes (indented ${nIndented}, tab ${nTab}, mid-line ${nMidline}), ${sample.length * Object.keys(TOKENS).length} pairs; ${prefixesChecked} prefixes checked, ${drawnPrefixes} with the live call drawing at least one side`);
    t.diagnostic(`pairs drawing "after" both live and settled at full text: ${bothAfter}`);
    t.diagnostic(`exemption (bare line paired within its line, after citation drawn once settled): ${exempted} pairs; by cause: ${fmt(exemptByCause)}`);
    t.diagnostic(`non-exempt disagreeing pairs: ${fmt(disagreeByCause)}`);
    assert.equal(exempted, 4, `exempt pairs: ${exempted}; by cause: ${fmt(exemptByCause)}`);
    assert.ok(checkedNoExemption >= 150, `pairs with equal drawn sets at full text: ${checkedNoExemption}`);
    assert.ok(prefixesChecked >= 5000, `prefixes checked: ${prefixesChecked}`);
    assert.ok(drawnPrefixes >= 500, `prefixes where the live call draws at least one side: ${drawnPrefixes}`);
    assert.ok(bothAfter >= 120, `pairs drawing "after" both live and settled: ${bothAfter}`);
    assert.deepEqual(red, [], `${red.length} streaming pairs disagree (first):\n${red.slice(0, 12).join("\n")}`);
});

// --- a tool name that resolves only to another turn's render ---
// Given this turn's renders, a tool-name citation in the answer block that matches only another turn's render is not one
// of this turn's outputs: resolveOutputs hands back nothing. The inline finalizeAnswer/resolveOutputs paths are covered
// in tests/citation-mention.test.mjs; this row is the answer-block path.
test("a tool name that resolves only to another turn's render hands nothing back from the answer block", () => {
    const otherTurn = [{ id: A, tool: "exec", result: "42" }];
    const thisTurn = [{ id: V, tool: "look", result: "looked" }];
    const block = "![the output](@tool:exec:out)";
    assert.deepEqual(resolveOutputs(block, "", thisTurn), [], "a tool-name citation naming a tool absent from this turn resolves to nothing");
    assert.deepEqual(resolveOutputs(block, "", otherTurn).map((o) => o.id), [A], "control: with a render of exec in this turn, the citation resolves to that output");
});
