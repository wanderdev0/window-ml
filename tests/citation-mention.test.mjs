// When a citation in a reply is only MENTIONED, and so stays the text it was written as: inside code, or inside an outer
// `[…](` or `![…](` (docs/spec/TOOL_TOKENS.md, "Token model"). Every row that draws runs the real renderer, markdown().
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const F = await import("../src/sidebar/format.ts");
const { splitAnswer, hasTokens, tokenIdsIn } = await import("../src/pointers/answer-tokens.ts");
const { splitProse } = await import("../src/sidebar/transcript/prose.tsx");
const { setAsideTokens } = await import("../src/sidebar/transcript/streaming-md.tsx");
const { blocksSoFar } = await import("../src/sidebar/md-fence.ts");
const { toolToken } = await import("../src/util.ts");
const { answerWithoutShown } = await import("../src/pointers/answer-tokens.ts");
const { AnswerSet, answerItemFromString, finalizeAnswer, resolveOutputs } = await import("../src/pointers/answer-set.ts");
const { markdown } = F;

const A = toolToken("citation-mention-a"), B = toolToken("citation-mention-b"), V = toolToken("citation-mention-v");
/** Every token form, as the model writes it. */
const TOKENS = { embed: `![x](@tool:${A})`, link: `[x](@tool:${A}:out)`, view: `![x](@tool:${A} | view:${V})`, bare: `![x](@view:${V})` };
/** A target for each form the renderer draws. The FORMS are the renderer's own (`DRAWN_LINKS`); the row below fails for one with no target here. */
const TARGETS = { web: "https://example.com/a", msg: "msg:-1", address: "window-ml:settings", file: "/files/agent/a.txt" };
const FORMS = Object.keys(F.DRAWN_LINKS ?? {});
const OPTS = { math: true, addr: () => "tip", msg: () => true, file: (path) => ({ path, tip: "tip" }) };
/** The mark a cut-out citation leaves in the text the renderer gets (a private-use pair, as AnswerBody's). */
const MARK = /\uE000\d+\uE001/;
/** The reply as AnswerBody draws it: citations cut out for marks, then markdown(). */
const draw = (md) => { let n = 0; return markdown(splitAnswer(md).map((s) => s.kind === "prose" ? s.text : `\uE000${n++}\uE001`).join(""), OPTS); };
const page = new JSDOM("").window.document.createElement("template");
/** The inside of every link or button drawn: a web link is an `<a>`, the others are a `<span role="button">` with the link's class. */
const linked = (html) => { page.innerHTML = html; return [...page.content.querySelectorAll(".md-link, a, button")].map((el) => el.innerHTML); };
/** One link of each form, in a paragraph of its own. */
const CONTROLS = ["msg", "address", "file", "web"].map((form) => `[control ${form}](${TARGETS[form]})`).join(" ") + "\n\n";
/** The inside of every link `md` draws, for a row that says there is none, or none with a citation in it. It is drawn
 *  after {@link CONTROLS}, which must be found: a helper that no longer knows the renderer's markup fails here. And it is
 *  drawn alone, which must give the same links. */
const linksIn = (md) => {
    const found = linked(draw(CONTROLS + md));
    assert.deepEqual(found.slice(0, 4), ["control msg", "control address", "control file", "control web"], `the controls are found on the page of ${JSON.stringify(md)}`);
    const links = linked(draw(md));
    assert.deepEqual(links, found.slice(4), `the controls change nothing in ${JSON.stringify(md)}`);
    return links;
};
const tokens = (md) => splitAnswer(md).filter((s) => s.kind === "token");
const prose = (md, why = md) => {
    assert.deepEqual(splitAnswer(md), [{ kind: "prose", text: md }], why);
    assert.equal(hasTokens(md), false, `hasTokens: ${why}`);
    assert.deepEqual([...tokenIdsIn(md)], [], `tokenIdsIn: ${why}`);
};

// --- the rule against every form the renderer draws ---

test("every form the renderer draws as a link has a target here, and is drawn with it", () => {
    assert.ok(FORMS.length >= 3, "format.ts exports the patterns markdown() draws links from");
    for (const form of FORMS) {
        assert.ok(TARGETS[form], `a new drawn form, ${form}: give it a target, so the rows below cover it`);
        assert.deepEqual(linked(markdown(`[see this](${TARGETS[form]})`, OPTS)), ["see this"], form);
    }
});

test("a citation in the label of any drawn link or image stays prose, and no citation is drawn inside a link", () => {
    for (const form of FORMS) for (const bang of ["", "!"]) for (const [name, tok] of Object.entries(TOKENS)) {
        for (const label of [tok, `see ${tok} here`, `see ${tok} and ${tok}`, `a [b] ${tok}`, `a [b ${tok} c] d`]) {
            const md = `${bang}[${label}](${TARGETS[form]})`;
            prose(md, `${form}, ${name}: ${md}`);
            assert.ok(!linksIn(md).some((h) => MARK.test(h)), md);
        }
    }
});

test("the target does not matter: an outer form the renderer does not draw keeps its citation as prose too", () => {
    for (const to of ["url", "a.png", "/files/a.txt", "mailto:person@example.com", ""]) for (const tok of Object.values(TOKENS)) prose(`[see ${tok}](${to})`);
});

// --- which brackets count ---

test("an outer bracket that closes nothing is text: the citation after it is drawn, under its own label", () => {
    for (const before of ["on [0, 1) there are ", "[note: ", "a [b [c ", "[1] and ", "see [docs](https://example.com/a), "]) for (const tok of Object.values(TOKENS)) {
        const segs = splitAnswer(`${before}${tok} roots`);
        assert.deepEqual(segs.map((s) => s.kind), ["prose", "token", "prose"], before + tok);
        assert.equal(segs[0].text, before);
        assert.equal(segs[1].label, "x", "the label starts at its own bracket");
    }
    assert.equal(tokens(`[a ${TOKENS.embed} b] (https://example.com/a)`).length, 1, "a space before the target: no link");
    assert.equal(tokens(`[a ${TOKENS.embed} b][ref]`).length, 1, "a reference link is not drawn");
});

test("a bracket inside code or math does not count, and an escaped one does", () => {
    const T = TOKENS.embed, to = "](https://example.com/a)";
    for (const skip of ["`a]`", "`[b`", "$(0,1]$", "$$(0,1]$$", "$$x\n\n(0,1]$$", "\\((0,1]\\)", "\\[ (0,1] \\]"]) {
        prose(`[see ${skip} ${T}${to}`);
        assert.equal(tokens(`${skip} ${T} b${to}`).length, 1, `${skip}: opens no outer link`);
    }
    prose(`[a \\[ ${T} b${to}`, "an escaped [ opens");
    assert.equal(tokens(`[a \\] ${T} b${to}`).length, 1, "an escaped ] closes, so the last ] closes nothing");
    assert.deepEqual(linksIn(`[a \\] ${T} b${to}`), [], "the renderer draws no link there");
    assert.match(draw(`[a \\] ${T} b${to}`), MARK, "the citation is drawn, outside any link");
});

test("a citation inside code is mentioned", () => {
    for (const tok of Object.values(TOKENS)) { prose(`\`${tok}\``); prose(`\`\`\`\n${tok}\n\`\`\``); }
});

// --- where a paragraph ends ---

/** A label's two halves on the two sides of each block boundary the renderer has. `T` is the citation, `u` the closing bracket and target. */
const SPLIT = {
    "a blank line": (T, u) => `[a ${T}\n\nb${u}`, "a line of spaces": (T, u) => `[a ${T}\n \t \nb${u}`, "a CRLF blank line": (T, u) => `[a ${T}\r\n\r\nb${u}`,
    "an empty quote line": (T, u) => `> [a ${T}\n>\n> b${u}`, "an empty quote line in a list": (T, u) => `- > [a ${T}\n  >\n  > b${u}`,
    "a list item": (T, u) => `- [a ${T}\n- b${u}`, "an ordered item": (T, u) => `1. [a ${T}\n2. b${u}`, "a nested item": (T, u) => `- [a ${T}\n  - b${u}`, "an item's second paragraph": (T, u) => `- [a ${T}\n\n  b${u}`,
    "a heading after": (T, u) => `[a ${T}\n# b${u}`, "a heading before": (T, u) => `# [a ${T}\nb${u}`,
    "a table row": (T, u) => `| h | i |\n| - | - |\n| [a ${T} | x |\n| b${u} | y |`, "a table cell": (T, u) => `| h | i |\n| - | - |\n| [a ${T} | b${u} |`, "a table head": (T, u) => `| [a ${T} | i |\n| - | - |\n| b${u} | y |`,
    "a rule": (T, u) => `[a ${T}\n---\nb${u}`, "a fence": (T, u) => `[a ${T}\n\`\`\`js\nx\n\`\`\`\nb${u}`, "a tilde fence": (T, u) => `[a ${T}\n~~~\nx\n~~~\nb${u}`, "a fence within a line": (T, u) => `[a ${T} \`\`\`x\ny\`\`\` b${u}`,
    "leaving a quote": (T, u) => `> [a ${T}\nb${u}`, "entering a quote": (T, u) => `[a ${T}\n> b${u}`, "a line break": (T, u) => `[a ${T}\nb${u}`,
};
/** The boundaries of {@link SPLIT} that end a paragraph for the rule: the citation before one is drawn. */
const ENDS = ["a blank line", "a line of spaces", "a CRLF blank line", "an empty quote line", "an empty quote line in a list", "an item's second paragraph"];

test("no drawn link spans a block boundary, so ending the pairing at a paragraph's end is safe", () => {
    for (const [name, at] of Object.entries(SPLIT)) for (const form of FORMS)
        assert.deepEqual(linksIn(at("tok", `](${TARGETS[form]})`)), [], `${name}, ${form}`);
});

test("a citation is drawn when only a paragraph's end parts it from the closing bracket, and stays prose across any other line break", () => {
    for (const [name, at] of Object.entries(SPLIT)) for (const tok of Object.values(TOKENS))
        assert.equal(tokens(at(tok, "](https://example.com/a)")).length, ENDS.includes(name) ? 1 : 0, `${name}: ${tok}`);
});

test("a label over the joined lines of a quote, or over math holding a blank line, is one link: its citation stays prose", () => {
    const T = TOKENS.embed, u = "](https://example.com/a)";
    for (const at of [(t) => `> [a ${t}\n> b${u}`, (t) => `> > [a ${t}\n> >\n> > b${u}`, (t) => `[a ${t} $$x\n\ny$$ b${u}`]) {
        assert.equal(linked(markdown(at("tok"), OPTS)).length, 1, `the renderer draws ${JSON.stringify(at("tok"))}`);
        prose(at(T));
    }
});

test("a backtick or `$$` pairs only where the renderer pairs it: not into the next line, another table cell or past a fence", () => {
    const T = TOKENS.embed, u = "](https://example.com/a)", tick = "`";
    const shapes = [
        (t) => "[" + t + tick + u + "\n> " + tick,
        (t) => tick + tick + "[" + t + u + "|" + tick + "\n- ",
        (t) => "[" + t + tick + u + tick.repeat(8),
        (t) => "[$$" + t + "\n" + tick.repeat(3) + "\n$$" + u,
        (t) => "[" + t + " " + tick + "|]" + tick + " " + tick + u + "\n> " + tick,   // a `|` inside a span, outside a table
        (t) => "> [" + t + " " + tick + "a]\n> b" + tick + u,                          // a span over two quote lines
    ];
    for (const at of shapes) {
        assert.equal(linked(markdown(at("tok"), OPTS)).length, 1, `the renderer draws ${JSON.stringify(at("tok"))}`);
        prose(at(T));
    }
});

// --- a fence is the renderer's fence ---

test("a citation in a long fence stays prose past a shorter run, another character's run or a closer with words on it", () => {
    const f = (n, c = "`") => c.repeat(n);
    for (const tok of Object.values(TOKENS)) for (const [open, inner, close] of [
        [f(4), f(3), f(4)], [f(5), f(4), f(6)], [f(4, "~"), f(3, "~"), f(4, "~")], [f(3, "~"), f(3), f(3, "~")],
        [f(4) + "md", f(3) + "js", f(4)], [f(3), f(3) + "js", f(3)],
    ]) {
        prose(`${open}\n${inner}\n${tok}\n${close}`);
        prose(`${open}\n${inner}\n${tok}\n${inner}\n${close}\n\nafter`);
        assert.equal(tokens(`${open}\n${inner}\n${close}\n\n${tok}`).length, 1, "the citation after the fence is drawn");
    }
});

test("a fence with CRLF line endings is the fence it is with LF: on the page, for a citation, and while it streams", () => {
    const code = (md) => /<(pre|code)\b[^>]*>(?:(?!<\/\1>)[\s\S])*WORD/.test(markdown(md, OPTS));
    const streamed = (md) => /@@TOK/.test(setAsideTokens(md, undefined, true).md);
    let shapes = 0, shown = 0, hidden = 0;
    for (const tok of Object.values(TOKENS)) for (const f of ["```", "~~~", "````", "~~~~"]) for (const lang of ["", "js"]) for (const indent of ["", "   ", "    ", "\t"]) {
        for (const at of [(t) => `${indent}${f}${lang}\n${t}`, (t) => `${indent}${f}${lang}\n${t}\n${f}`, (t) => `${indent}${f}${lang}\na\n${f.slice(1)}\n${t}\n${f}`, (t) => `${indent}${f}${lang}\na\n${f}\n\n${t}`]) {
            const lf = at(tok), crlf = lf.replace(/\n/g, "\r\n"), word = at("WORD");
            assert.equal(code(word.replace(/\n/g, "\r\n")), code(word), JSON.stringify(crlf));
            assert.equal(tokens(crlf).length, tokens(lf).length, JSON.stringify(crlf));
            for (let n = 1; n <= crlf.length; n++) {
                const cut = crlf.slice(0, n), on = streamed(cut);
                assert.equal(on, streamed(cut.replace(/\r\n?/g, "\n").slice(0, cut.endsWith("\r") ? -1 : undefined)), `streaming: ${JSON.stringify(cut)}`);
                if (on) shown++; else hidden++;
            }
            shapes++;
        }
        if (indent.length < 4 && indent !== "\t") prose(`${indent}${f}${lang}\r\n${tok}\r\n${f}`);
    }
    assert.ok(shapes >= 500 && shown > 400 && hidden > 15_000, `every shape, and both sides of the stream: ${shapes} shapes, ${shown} prefixes drawn, ${hidden} not`);
    for (const f of ["```", "~~~"]) assert.ok(markdown(`${f}\r\n1\r\n2\r\n${f}`, OPTS).replace(/<[^>]+>/g, "").includes("1\r\n2"), "the code's own lines are the text as it was written");
});

test("a citation after a bare fence nothing closes stays prose, and one before it, or after a block opened mid-line, is drawn", () => {
    for (const tok of Object.values(TOKENS)) for (const nl of ["\n", "\r\n"]) for (const f of ["```", "~~~", "````"]) {
        prose(`${f}${nl}${tok}`);
        prose(`${f}js${nl}${tok}`);
        prose(`text${nl}${nl}${f}${nl}a${nl}${nl}${tok}`);
        assert.equal(tokens(`${tok}${nl}${nl}${f}${nl}${tok}`).length, 1);
        assert.equal(tokens(`here: \`\`\`js${nl}x${nl}\`\`\`${nl}${nl}${tok}`).length, 1);
    }
});

test("over any mixture of fences, a citation is drawn exactly when the renderer puts its place outside a code block and no fence is left open before it", () => {
    let seed = 95;
    const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
    const bits = ["\n```\n", "\n````\n", "\n`````\n", "\n~~~\n", "\n~~~~\n", "\n```js\n", "\n````md\n", "\n~~~~ md\n", "\n   ```\n", "\n    ```\n", "\n    ~~~\n", "```", "\n", "\n\n", " a ", TOKENS.embed, TOKENS.embed, TOKENS.view];
    let code = 0, drawn = 0, cut = 0;
    for (let i = 0; i < 20_000; i++) {
        const lf = Array.from({ length: 2 + rnd(9) }, () => bits[rnd(bits.length)]).join(""), md = i % 4 ? lf : lf.replace(/\n/g, "\r\n");
        let n = 0;
        const found = [...md.matchAll(/!\[x\]\([^)]*\)/g)], html = markdown(md.replace(/!\[x\]\([^)]*\)/g, () => `cite${n++}z`), OPTS);
        const outside = html.replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, "");
        const expect = found.filter((_, k) => outside.includes(`cite${k}z`)).map((m) => m[0]);
        const got = tokens(md);
        if (got.length !== expect.length) {   // only what follows a fence left open, which the renderer shows as text
            const lost = found.filter((_, k) => outside.includes(`cite${k}z`))[got.length], before = md.slice(0, lost?.index ?? 0);
            assert.ok(got.length < expect.length && /^ {0,3}(`{3,}[^`\n]*|~{3,}[^\n]*)$/m.test(before) && /```|~~~/.test(outside), `${JSON.stringify(md)}\n${html}`);
            cut++;
        }
        drawn += got.length; code += found.length - got.length;
    }
    assert.ok(code > 1000 && drawn > 1000 && cut > 100, `the mixtures reach every side: ${code} not drawn, ${drawn} drawn, ${cut} after an open fence`);
});

// --- the other readers of a reply ---

test("model prose (a step's note) follows the same rule for its pointer links", () => {
    const L = TOKENS.link;
    assert.deepEqual(splitProse(`on [0, 1) see ${L} now`), [{ text: "on [0, 1) see " }, { label: "x", id: A, slot: "out" }, { text: " now" }]);
    assert.deepEqual(splitProse(`[see ${L} now](https://example.com/a)`), [{ text: `[see ${L} now](https://example.com/a)` }]);
});

test("the streaming reply sets aside exactly what the settled one draws", () => {
    assert.equal(setAsideTokens(`[see ${TOKENS.embed}](https://example.com/a)`).md, `[see ${TOKENS.embed}](https://example.com/a)`);
    assert.match(setAsideTokens(`on [0, 1) see ${TOKENS.link}`).md, /^on \[0, 1\) see @@TOK\d+@@$/);
});

test("as a reply streams, a citation in a fence still open is text and stays so once the fence closes; one written after the closing line is drawn", () => {
    for (const tok of Object.values(TOKENS)) for (const f of ["```", "~~~", "````"]) {
        const open = `see:\n\n${f}\ncode\n${tok}\n`, whole = `${open}${f}\n\nand ${tok} here`, after = whole.lastIndexOf(tok) + tok.length;
        for (let n = 1; n <= whole.length; n++) {
            const { md } = setAsideTokens(whole.slice(0, n), undefined, true);
            assert.equal((md.match(/@@TOK/g) ?? []).length, n >= after ? 1 : 0, JSON.stringify(whole.slice(0, n)));
        }
        prose(open);
        assert.deepEqual(splitAnswer(whole).map((s) => s.kind), ["prose", "token", "prose"]);
        assert.ok(splitAnswer(whole)[0].text.includes(tok), "the one in the block is still its text");
    }
});

test("as a reply streams, a block opened mid-line or by an indented run is the block the settled page draws", () => {
    const streamed = (md) => (setAsideTokens(md, undefined, true).md.match(/@@TOK/g) ?? []).length;
    let inside = 0, after = 0;
    for (const tok of Object.values(TOKENS)) for (const nl of ["\n", "\r\n"]) for (const lead of ["    ", "\t", "here: ", "- a "]) for (const lang of ["", "js"]) {
        const f = "```", block = `${lead}${f}${lang}${nl}${tok}${nl}${f}`;
        for (const whole of [block, `${lead}${f}${lang}${nl}a${nl}${nl}${tok}${nl}${f}`, `${lead}${f}${lang}${nl}x${nl}${f}${nl}${nl}${tok}${nl}${f}`]) {
            assert.equal(streamed(whole), tokens(whole).length, JSON.stringify(whole)); inside++;
        }
        const whole = `${block}${nl}${nl}and ${tok}`, end = whole.length;
        for (let n = block.length; n <= end; n++) { assert.equal(streamed(whole.slice(0, n)), n === end ? 1 : 0, JSON.stringify(whole.slice(0, n))); after++; }
    }
    assert.ok(inside >= 190 && after > 1000, `${inside} whole replies, ${after} prefixes`);
});

test("over any mixture of fences whose last block is closed, the streaming reply draws the citations the settled one does", () => {
    let seed = 2695, same = 0, drawn = 0;
    const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
    const bits = ["\n```\n", "\n````\n", "\n~~~\n", "\n```js\n", "\n   ```\n", "\n    ```\n", "\n\t```js\n", "```", "\n", "\n\n", " a ", TOKENS.embed, TOKENS.embed, TOKENS.view];
    for (let i = 0; i < 20_000; i++) {
        const lf = Array.from({ length: 2 + rnd(9) }, () => bits[rnd(bits.length)]).join("") + "\n\nend", md = i % 4 ? lf : lf.replace(/\n/g, "\r\n");
        if (blocksSoFar(md).open) continue;
        const want = tokens(md).length;
        assert.equal((setAsideTokens(md, undefined, true).md.match(/@@TOK/g) ?? []).length, want, JSON.stringify(md));
        same++; drawn += want;
    }
    assert.ok(same > 5000 && drawn > 3000, `${same} mixtures with nothing open, ${drawn} citations drawn`);
});

test("while a reply streams, a citation is never drawn that the same text settled shows as text", () => {
    const T = TOKENS.embed;
    for (const md of [`\n\t\`\`\`js\n${T}\n\`\`\`\n\`\`\`js`, `[${T}\`](https`, `\`\n\n${T}\``, `[*${T}$$](`]) {
        assert.equal(tokens(md).length, 0, md);
        assert.equal((setAsideTokens(md, undefined, true).md.match(/@@TOK/g) ?? []).length, 0, JSON.stringify(md));
    }
});

test("over every prefix of 4,000 random replies, the stream draws no citation the settled text does not", () => {
    let seed = 7;
    const rnd = (k) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % k; };
    const marks = ["\n```\n", "\n``````\n", "\n~~~\n", "\n~~~~ x\n", "\n    ```js\n", "```", "`", "$$", "$", "\\[", "\\]", "[", "](", "](https://e.x/a)", ")", "\n", "\n\n", "\n> ", "|", "**", "*"];
    const cites = Object.values(TOKENS), bits = [...marks, " a ", ...cites];
    /** The citations the stream sets aside, by label. Each one written has a label of its own, so the two readers are compared by WHICH they draw. */
    const streamed = (text) => { const { md, restore } = setAsideTokens(text, undefined, true); return [...restore((md.match(/@@TOK\d+@@/g) ?? []).join("")).matchAll(/>(c\d+)</g)].map((m) => m[1]); };
    const seen = Object.fromEntries(marks.map((m) => [m, 0])), broken = [];
    let n = 0, drawn = 0, waits = 0, halfLink = 0, halfCite = 0, openFence = 0;
    for (let i = 0; i < 4000; i++) {
        let k = 0, end = 0;
        const parts = Array.from({ length: 2 + rnd(8) }, () => bits[rnd(bits.length)]).map((bit) => {
            const text = (cites.includes(bit) ? bit.replace("[x]", () => `[c${k++}]`) : bit).replace(/\n/g, i % 4 ? "\n" : "\r\n");
            return { bit, text, end: end += text.length };
        });
        const md = parts.map((p) => p.text).join("");
        for (let at = 1; at <= md.length; at++) {
            const text = md.slice(0, at);
            if (!text.includes("](@")) continue;
            const on = streamed(text), settled = new Set(tokens(text).map((t) => t.label));
            if (!on.every((c) => settled.has(c))) broken.push(text);
            n++; drawn += on.length; if (on.length < settled.size) waits++;
            if (/\]\((?:h[^)]*)?$/.test(text)) halfLink++;
            if (/\]\(@[^)]*$/.test(text)) halfCite++;
            if (blocksSoFar(text).open) openFence++;
            for (const m of new Set(parts.filter((p) => p.end <= at).map((p) => p.bit))) if (m in seen) seen[m]++;
        }
    }
    assert.deepEqual(broken.sort((x, y) => x.length - y.length).slice(0, 5), [], `${broken.length} of ${n} prefixes draw one the settled text does not; the shortest`);
    const got = { n, drawn, waits, halfLink, halfCite, openFence };
    for (const [what, least] of Object.entries({ n: 80_000, drawn: 30_000, waits: 5000, halfLink: 4000, halfCite: 40_000, openFence: 20_000 })) assert.ok(got[what] >= least, `${what}: ${JSON.stringify(got)}`);
    for (const m of marks) assert.ok(seen[m] >= 5000, `prefixes holding ${JSON.stringify(m)}: ${seen[m]}`);
});

test("settled, a backtick run indented past a fence opens a block at the next run, and an indented tilde run opens nothing", () => {
    const place = (md) => /<(pre|code)\b[^>]*>(?:(?!<\/\1>)[\s\S])*WORD/.test(markdown(md, OPTS));
    for (const tok of Object.values(TOKENS)) for (const nl of ["\n", "\r\n"]) for (const lead of ["    ", "\t"]) for (const lang of ["", "js"]) {
        const at = (f, t) => `${lead}${f}${lang}${nl}${t}${nl}${f}`;
        assert.equal(place(at("```", "WORD")), true);
        prose(at("```", tok));
        assert.deepEqual(splitAnswer(`${at("```", tok)}${nl}after ${tok}`).map((s) => s.kind), ["prose", "token"], "only the one after the block");
        assert.equal(place(at("~~~", "WORD")), false);
        assert.deepEqual(splitAnswer(`${at("~~~", tok)}${nl}after ${tok}`).map((s) => s.kind), ["prose", "token", "prose"], "the one before the fence nothing closes");
    }
});

test("a bare line of six backticks: the settled reply draws the citation after it, and the stream shows it as text until then", () => {
    for (const tok of Object.values(TOKENS)) for (const nl of ["\n", "\r\n"]) for (const f of ["``````", "```````"]) {
        const md = `a${nl}${f}${nl}${tok}`, closed = `${md}${nl}${f}`;
        assert.equal(tokens(md).length, 1, JSON.stringify(md));
        assert.ok(!/<(pre|code)\b[^>]*>(?:(?!<\/\1>)[\s\S])*WORD/.test(markdown(md.replace(tok, "WORD"), OPTS)), "the page has its place outside code");
        assert.equal((setAsideTokens(md, undefined, true).md.match(/@@TOK/g) ?? []).length, 0);
        prose(closed);
    }
});

test("tokenIdsIn names the citations drawn, one by tool name included, and not the one mentioned beside them", () => {
    assert.deepEqual([...tokenIdsIn(`[a ![x](@tool:${A})](https://example.com/a) and ![y](@tool:${B})`)], [B]);
    assert.deepEqual([...tokenIdsIn("on [0, 1) see ![y](@tool:python_exec) and `![z](@tool:exec)`")], [], "a name nothing confirms is no citation");
    assert.deepEqual([...tokenIdsIn("on [0, 1) see ![y](@tool:python_exec) and `![z](@tool:exec)`", (n) => n === "python_exec")], ["python_exec"]);
});

test("a tool that never ran does not change which outputs count as shown", () => {
    const md = `on [the total is $![x](@tool:${A}) and ![US$](@tool:nope) now`, ran = (n) => n === "exec";
    const drawn = splitAnswer(md, ran).filter((s) => s.kind === "token").map((s) => s.id);
    assert.deepEqual([...tokenIdsIn(md, ran)], drawn);
    const kept = drawn.includes(A) ? "" : `![t](@tool:${A}:out)`;
    assert.equal(answerWithoutShown(`![t](@tool:${A}:out)`, md, (id) => id === A ? "step" : null, ran), kept);
    const renders = [{ id: A, tool: "exec", result: "42" }], set = new AnswerSet();
    set.add(answerItemFromString(`@tool:${A}:out`));
    assert.equal(finalizeAnswer(set, md, renders).includes(A), !drawn.includes(A), "the designated output is dropped only when the prose shows it");
    assert.equal(resolveOutputs("", md, renders).length, drawn.length);
    assert.equal(resolveOutputs(md, "", renders).length, drawn.length, "the same when the answer block holds it");
});

test("an output cited by the name of a tool that ran counts as shown, and is handed back", () => {
    const renders = [{ id: A, tool: "exec", result: "42" }], set = new AnswerSet();
    set.add(answerItemFromString("@tool:exec:out"));
    assert.equal(finalizeAnswer(set, "the total is ![x](@tool:exec)", renders), "", "not repeated under the reply");
    assert.notEqual(finalizeAnswer(set, "the total is ![x](@tool:look)", renders), "");
    assert.deepEqual(resolveOutputs("", "the total is ![x](@tool:exec)", renders).map((o) => o.id), [A]);
    assert.deepEqual(resolveOutputs("", "the total is ![x](@tool:abc123)", [{ id: "abc123", tool: "exec", result: "42" }]).map((o) => o.id), ["abc123"], "an id not of the minted shape");
});

test("the name of a site's own tool that ran only in another turn shows nothing of this one: no output is dropped or handed back for it", () => {
    const earlier = { id: A, tool: "site_tool", result: "41" }, now = { id: B, tool: "look", result: "42" }, md = "the total is ![x](@tool:site_tool)";
    const answer = (renders) => { const set = new AnswerSet(); set.add(answerItemFromString("@tool:site_tool:out")); set.add(answerItemFromString(`@tool:${B}:out`)); return finalizeAnswer(set, md, renders); };
    assert.ok(answer([now]).includes("@tool:site_tool"), "it did not run in this turn");
    assert.ok(!answer([earlier, now]).includes("@tool:site_tool"), "the other side: it did");
    for (const renders of [[now], [earlier, now]]) assert.ok(answer(renders).includes(B), "an output the reply does not cite is kept either way");
    assert.deepEqual(resolveOutputs("", md, [now]), []);
    assert.deepEqual(resolveOutputs("", md, [earlier, now]).map((o) => o.id), [A]);
});

// --- any mixture ---

test("no mixture of brackets, code, math, quotes and links draws a citation inside a link", () => {
    let seed = 2614;
    const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
    const bits = ["[", "[", "![", "]", "](https://e.co)", "](https://e.co)", "](msg:-1)", "](window-ml:settings)", "](/files/agent/a.txt)", "](url)", "`", "``", "$", "$", "$$", "\\[", "\\]", "\\(", "\\)", " ", " a ", "b", "\n", "\n\n", "\n> ", "\n>\n> ", "> ", "\n- ", "|", "```", "\n```\n", "~~~", "*", "1",
        ...Object.values(TOKENS), ...Object.values(TOKENS), `![$q](@tool:${A})`, `[\`q](@tool:${A})`, `![q$](@tool:${B})`, `![a\nb](@tool:${A})`, `![US$](@tool:nope)`, `[\`n](@tool:nope)`, `![$e](@tool:exec)`];
    const ran = (n) => n === "exec";
    let drawn = 0, inLink = 0;
    for (let i = 0; i < 40_000; i++) {
        const md = Array.from({ length: 3 + rnd(12) }, () => bits[rnd(bits.length)]).join("");
        const html = draw(md);
        if (MARK.test(html)) drawn++;
        const found = linksIn(md);
        if (found.length) inLink++;
        assert.ok(!found.some((h) => MARK.test(h)), `drawn inside a link: ${JSON.stringify(md)}`);
        const ids = new Set(tokens(md).filter((t) => t.id).map((t) => t.id));
        assert.deepEqual([...tokenIdsIn(md)].sort(), [...ids].sort(), `tokenIdsIn disagrees: ${JSON.stringify(md)}`);
        assert.equal(hasTokens(md), tokens(md).length > 0);
        assert.deepEqual([...tokenIdsIn(md, ran)].sort(), [...new Set(splitAnswer(md, ran).filter((s) => s.id).map((s) => s.id))].sort(), `with a tool name: ${JSON.stringify(md)}`);
    }
    assert.ok(drawn > 1000 && inLink > 1000, `the mixtures reach both sides: ${drawn} with a citation drawn, ${inLink} with a link`);
});

test("a long run of brackets is read in linear time", () => {
    const t = performance.now();
    for (const md of ["[".repeat(200_000) + TOKENS.embed, `[${TOKENS.embed} `.repeat(4000) + "](https://e.co)".repeat(4000), "$".repeat(50_000) + TOKENS.embed, `![$q](@tool:${A})$ ](u) [`.repeat(3000)]) hasTokens(md);
    assert.ok(performance.now() - t < 5000, `${Math.round(performance.now() - t)} ms`);
});
