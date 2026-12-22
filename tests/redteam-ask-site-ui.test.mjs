// redteam-ask-site-ui.test.mjs — what a cell's text or a forged/bad `site` must NOT get from the step card's reader
// (#2432, ui/ask-site): no markup or script in the boxed HTML, no markup or text from extra or non-number site fields on a
// waiting ask (one waiting ask or several), no lost card and no crash from a bizarre site, and the formatted-code reader
// reads the four numbers alone. The same transcript components draw the sidebar and the chat page.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { siteInFormatted } from "../src/line-map.ts";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const ID = "a0123456789abcdef01234567";
const ID2 = "a1123456789abcdef01234567";
const ID3 = "a2123456789abcdef01234567";
const FACTS = {
    argv: ["echo", "hi"], program: { path: "/bin/echo", inRoot: false }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false,
    effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox",
};
const ask = (over = {}) => ({ id: ID, kind: "sh", facts: FACTS, state: "pending", raisedAt: 1000, ...over });
const CALL = "ml.sh.run(['echo', 'hi'])";
const CODE = `a = 1\nr = await ${CALL}\nz = 2`;
/** The span of `needle` in `code`. */
function spanOf(code, needle) {
    const at = (i) => { const b = code.slice(0, i).split("\n"); return { line: b.length, col: b[b.length - 1].length }; };
    const i = code.indexOf(needle);
    const a = at(i), z = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: z.line, endCol: z.col };
}
const step = (hash, code, asks) => agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: false, approval: "user", tool: "python_exec", arguments: { code }, renderIn: { type: "python-in", mode: "script", code }, asks });

async function show(hash, code, asks) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "pause"));
    await w.dispatch(step(hash, code, asks));
    w.shadow.querySelector(".row").click();
    await w.tick();
    return w;
}
const boxText = (w) => [...w.shadow.querySelectorAll(".r-py-in .site-box")].map((e) => e.textContent).join("");
const marks = (w) => ({ rows: w.shadow.querySelectorAll(".r-py-in .cline-paused").length, boxes: w.shadow.querySelectorAll(".r-py-in .site-box").length, arrows: w.shadow.querySelectorAll(".r-py-in .cline-pause-arrow").length });
const badges = (w, where = "*") => [...w.shadow.querySelectorAll(`${where} .pause-badge`)];
/** Elements or attributes a cell's or a site's text must never build: images, scripts, embeds, event handlers, javascript: urls. */
function builtMarkup(root) {
    const bad = [];
    for (const el of root.querySelectorAll("img,script,iframe,object,embed")) bad.push(`<${el.tagName.toLowerCase()}>`);
    for (const el of root.querySelectorAll("*")) for (const a of el.attributes) {
        if (/^on/i.test(a.name)) bad.push(`${el.tagName.toLowerCase()}[${a.name}]`);
        if (/javascript:/i.test(a.value)) bad.push(`${el.tagName.toLowerCase()}[${a.name}=javascript:]`);
    }
    return bad;
}

// --- the cell's own text: markup and script stay text ---

const PAYLOADS = [
    "<img src=x onerror=window.__xss=1>",
    "<script>window.__xss=1</script>",
    "</span><svg onload=window.__xss=1>",
    '"><img src=x onerror=window.__xss=2>',
    "'><img src=x onerror=window.__xss=3>",
    "&lt;img src=x&gt; &amp; &#60;b&#62;",
    '<a href="javascript:window.__xss=4">x</a>',
    "<img src=x onerror=alert(1)",
    "</span></span><span class='pause-badge'>99</span>",
];

test("U1: markup or script in the cell's own text never becomes an element or runs, and the box stays the literal call", async () => {
    const bad = [];
    for (const [i, payload] of PAYLOADS.entries()) {
        const call = `ml.sh.run([${JSON.stringify(payload)}])`;
        const code = `r = await ${call}`;
        const w = await show(`rtx1_${i}`, code, [ask({ site: spanOf(code, call) })]);
        const blk = w.shadow.querySelector(".r-py-in");
        if (!blk) { bad.push(`${payload}: code block missing`); continue; }
        if (blk.querySelectorAll("img,script,svg,a").length) bad.push(`${payload}: an element was built from the text`);
        for (const el of blk.querySelectorAll("*")) for (const attr of el.attributes) {
            if (/^on/i.test(attr.name)) bad.push(`${payload}: handler attribute ${attr.name}`);
            if (/javascript:/i.test(attr.value)) bad.push(`${payload}: javascript: url in ${attr.name}`);
        }
        if (w.window.__xss !== undefined) bad.push(`${payload}: script ran`);
        if (boxText(w) !== call) bad.push(`${payload}: box is ${JSON.stringify(boxText(w))}`);
        const shown = [...blk.querySelectorAll(".lcode")].map((e) => e.textContent).join("\n");
        if (shown !== code) bad.push(`${payload}: shown text is ${JSON.stringify(shown)}`);
    }
    assert.deepEqual(bad, [], `cell text reached the DOM as markup:\n${bad.join("\n")}`);
});

// --- extra fields on a site the reader did not build: no markup from them ---
// An event from a hub or a stored session carries an ask's `site` as it is (src/session/fit-event.ts keeps `asks` whole), so
// the READER must hold a site to four whole numbers and draw nothing from any other field.

const EXTRAS = [
    ["n markup", { n: '"><img src=x onerror=alert(1)>', of: 1 }],
    ["of markup", { n: 1, of: "<img src=x onerror=alert(1)>" }],
    ["script and svg", { n: "<script>alert(1)</script>", of: "<svg onload=alert(1)>" }],
    ["closing the span", { n: "</span><img src=x onerror=alert(1)>", of: "</span><script>alert(1)</script>" }],
    ["strings that are numbers", { n: "1", of: "1" }],
    ["objects and arrays", { n: { a: 1 }, of: [] }],
    ["nulls", { n: null, of: null }],
    ["booleans", { n: true, of: false }],
];

test("U2 (red): extra fields on one waiting ask's site draw no markup and no badge", async () => {
    const bad = [];
    for (const [i, [why, extra]] of EXTRAS.entries()) {
        const w = await show(`rtx2_${i}`, CODE, [ask({ site: { ...spanOf(CODE, CALL), ...extra } })]);
        const blk = w.shadow.querySelector(".r-py-in");
        const card = w.shadow.querySelector(".astep-approve.ask");
        if (!card?.querySelector(".appr-btn.yes") || !card?.querySelector(".appr-btn.no")) { bad.push(`${why}: card lost`); continue; }
        if (!blk) { bad.push(`${why}: code lost`); continue; }
        const built = [...builtMarkup(blk).map((x) => `code:${x}`), ...builtMarkup(card).map((x) => `card:${x}`)];
        if (built.length) bad.push(`${why}: markup was built from the extra field (${built.join(", ")})`);
        if (badges(w).length) bad.push(`${why}: a badge was drawn for one waiting ask (${badges(w).map((b) => b.outerHTML).join(" ").slice(0, 160)})`);
        if (boxText(w) !== CALL) bad.push(`${why}: box is ${JSON.stringify(boxText(w))}`);
    }
    assert.deepEqual(bad, [], `extra site fields reached the DOM:\n${bad.join("\n")}`);
});

test("U2b: with two waiting asks, extra fields on either site draw no markup and the badges read 1 of 2 and 2 of 2", async () => {
    const code = "a = 1\nr = await ml.sh.run(['one'])\nr2 = await ml.sh.run(['two'])";
    const one = "ml.sh.run(['one'])", two = "ml.sh.run(['two'])";
    const payload = '"><img src=x onerror=alert(1)>';
    const w = await show("rtx2b", code, [
        ask({ site: { ...spanOf(code, one), n: payload, of: `<script>alert(1)</script>` } }),
        ask({ id: ID2, raisedAt: 1001, site: { ...spanOf(code, two), n: "<svg onload=alert(1)>", of: payload } }),
    ]);
    const blk = w.shadow.querySelector(".r-py-in");
    assert.ok(blk, "code block drew");
    const card = w.shadow.querySelector(".astep-approve.ask");
    assert.ok(card, "the ask cards drew");
    assert.equal(blk.querySelectorAll("img,script,svg,a,iframe,object,embed").length, 0, "no element was built in the code from the extra fields");
    assert.deepEqual([...builtMarkup(blk), ...builtMarkup(card)], [], "no markup from the extra fields");
    assert.equal(boxText(w), one + two, "both boxes, covering the calls alone");
    assert.deepEqual(badges(w, ".r-py-in").map((b) => b.textContent), ["1", "2"], "the code's badges are 1 and 2");
    assert.deepEqual(badges(w, ".r-py-in").map((b) => b.getAttribute("aria-label")), ["Waiting call 1 of 2", "Waiting call 2 of 2"]);
    assert.deepEqual(badges(w, ".astep-approve.ask").map((b) => b.textContent), ["1", "2"], "the cards' badges are 1 and 2");
});

// --- a bizarre site never takes the card away or breaks the panel ---

const BAD_SITES = [
    ["null", null], ["string", "ml.sh.run(['echo', 'hi'])"], ["number", 42], ["boolean", true], ["array", [1, 2, 3, 4]], ["empty object", {}],
    ["string line", { line: "2", col: 10, endLine: 2, endCol: 30 }], ["fractional col", { line: 2, col: 10.5, endLine: 2, endCol: 30 }],
    ["huge line", { line: 1e9, col: 0, endLine: 1e9, endCol: 1 }], ["start col past the line", { line: 2, col: 1e9, endLine: 2, endCol: 1e9 }],
    ["negative line", { line: -1, col: 0, endLine: 1, endCol: 2 }], ["line 0", { line: 0, col: 0, endLine: 1, endCol: 2 }],
    ["end before start", { line: 2, col: 20, endLine: 2, endCol: 12 }], ["end line before start", { line: 2, col: 0, endLine: 1, endCol: 0 }],
    ["NaN", { line: NaN, col: 0, endLine: 1, endCol: 2 }], ["Infinity", { line: 1, col: Infinity, endLine: 1, endCol: 2 }],
    ["empty span", { line: 2, col: 14, endLine: 2, endCol: 14 }],
    ["extra fields and no span", { n: "1", of: '"><img src=x>' }],
    ["prototype-carried numbers", JSON.parse('{"__proto__":{"line":2,"col":10,"endLine":2,"endCol":30}}')],
];

test("U3: a bizarre site never loses the ask card or the code, draws no marks, and never throws in the panel", async () => {
    for (const [i, [why, site]] of BAD_SITES.entries()) {
        const w = await show(`rtx3_${i}`, CODE, [ask({ site })]);
        const card = w.shadow.querySelector(".astep-approve.ask");
        assert.ok(card, `the ask card renders for ${why}`);
        assert.ok(card.querySelector(".appr-btn.yes"), `Approve button for ${why}`);
        assert.ok(card.querySelector(".appr-btn.no"), `Deny button for ${why}`);
        assert.ok(w.shadow.querySelector(".r-py-in").textContent.includes("ml.sh.run"), `code shown for ${why}`);
        assert.deepEqual(marks(w), { rows: 0, boxes: 0, arrows: 0 }, `no marks for ${why}`);
    }
});

test("U3b: one ask with a hostile site beside a plain one keeps both cards and the valid one's box", async () => {
    const w = await show("rtx3b", CODE, [ask({ id: ID3, site: null }), ask({ site: spanOf(CODE, CALL) })]);
    assert.equal(w.shadow.querySelectorAll(".astep-approve.ask").length, 2, "both cards");
    assert.equal(boxText(w), CALL, "the valid ask's box");
    assert.deepEqual([marks(w).rows, marks(w).arrows], [1, 1]);
});

// --- the formatted-code reader reads only the four numbers ---

test("U4: the formatted-code reader reads only the four numbers: extra fields change nothing, anything else is null", () => {
    const code = "r = await " + CALL;
    const own = spanOf(code, CALL);
    assert.deepEqual(siteInFormatted(code, code, own), own, "control: the plain site maps to itself");
    assert.deepEqual(siteInFormatted(code, code, { ...own, n: '"><img src=x onerror=alert(1)>', of: 1, extra: "<script>", ask: "x" }), own, "extra fields are ignored");
    assert.deepEqual(Object.keys(siteInFormatted(code, code, { ...own, n: "x" }) ?? {}).sort(), ["col", "endCol", "endLine", "line"], "and it returns the four numbers alone");
    for (const [why, site] of [
        ["string line", { ...own, line: "2" }], ["fractional col", { ...own, col: own.col + 0.5 }], ["NaN", { ...own, line: NaN }],
        ["Infinity", { ...own, endCol: Infinity }], ["negative col", { ...own, col: -1 }], ["line 0", { ...own, line: 0 }],
        ["line past the code", { ...own, line: 9 }], ["end line before start", { line: 2, col: 0, endLine: 1, endCol: 0 }],
        ["end before start", { line: 1, col: 25, endLine: 1, endCol: 10 }], ["huge line", { ...own, line: 1e9, endLine: 1e9 }],
        ["no numbers at all", { n: 1, of: 2 }],
    ]) assert.equal(siteInFormatted(code, code, site), null, why);
});
