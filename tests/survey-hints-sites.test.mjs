// survey-hints-sites.test.mjs — each site that words a survey hint (slice 1b of docs/spec/FUNCTION_SURFACE.md) run with
// an offer that lacks `findByText`: the text it returns names only what the run has. tests/survey-hints.test.mjs pins
// the hint functions themselves; these rows pin that every site hands them the run's offer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { buildClickTool, buildTypeTool, buildLookTool, buildLocateTool, captureVerify, captureVerifyElement } from "../src/tools/builtin-tools.ts";
import { makeDomTools } from "../src/tools/tools.ts";
import { defineTool } from "../src/ml/ml-tool-factories.ts";
import { buildNativeLookTool } from "../src/ml/ml-vision.ts";

/** The run's offer: everything but `findByText` (the function surface dropped it; `exec` stays). */
const LACKS = (n) => n !== "findByText";
const ctxLacking = () => ({ hasTool: LACKS });
const LEGEND_LACKING = "DOM in view (use these selectors with click/type, or in exec):";
const LEGEND_ALL = "DOM in view (use these selectors with click/type/findByText):";
const SAVE = { left: 300, top: 200, width: 120, height: 40 };
const rect = (r) => ({ ...r, right: r.left + r.width, bottom: r.top + r.height });
const LEGEND = { controls: [{ name: "Save", role: "button", selector: "#save" }], media: [], boundaries: [], text: [], moreControls: 0, moreMedia: 0 };
const text = (r) => (typeof r === "string" ? r : r?.content ?? "");

/** A jsdom page on the globals the page tools read, for `fn`; taken away after. */
async function onPage(html, fn) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { pretendToBeVisual: true });
    const win = dom.window;
    win.scrollTo = () => {}; win.scrollBy = () => {};
    Object.defineProperty(win.HTMLElement.prototype, "innerText", { get() { return this.textContent; }, configurable: true });
    win.HTMLElement.prototype.scrollIntoView = () => {};
    const globals = { window: win, document: win.document, MutationObserver: win.MutationObserver, getComputedStyle: win.getComputedStyle.bind(win), Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node, ShadowRoot: win.ShadowRoot, NodeFilter: win.NodeFilter, CSS: win.CSS };
    const before = Object.fromEntries(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    try { return await fn(win.document); }
    finally {
        for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
        win.close();
    }
}

/** A VisionHost with no DOM: geometry from `answers`, every shot one token, the reader's reply `reply`. */
function fakeHost(answers, reply = "A blue Save button.") {
    const op = (name) => async (q) => { const a = answers[name]; if (a === undefined) throw new Error(`unexpected geo.${name}`); return typeof a === "function" ? a(q) : a; };
    const geo = Object.fromEntries(["view", "target", "marks", "snap", "cell", "mint", "legend", "crossesText", "focus", "stitchBegin", "stitchTile", "stitchEnd"].map((n) => [n, op(n)]));
    const blank = { decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }), canvas: (w, h) => ({ width: w, height: h, getContext: () => new Proxy({}, { get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : p === "getImageData" ? (_x, _y, w2, h2) => ({ data: new Uint8ClampedArray(Math.max(1, w2 * h2 * 4)) }) : p === "measureText" ? (s) => ({ width: String(s).length * 7 }) : () => {}), set: (t, p, v) => { t[p] = v; return true; } }) }), encode: async () => "data:image/png;base64,RASTER" };
    return { capture: async () => ({ dataUrl: "data:image/png;base64,SHOT" }), geo, shoot: async () => "data:image/png;base64,SHOT", chat: async (prompt) => (typeof reply === "function" ? reply(prompt) : reply), raster: blank, memory: null };
}

// --- the page's own tool bodies, each run with an offer that lacks findByText ---

/** Each site: how to run it with a context, and the hint it must return with findByText missing and exec offered. */
const SITES = [
    { site: "click", html: `<button id="b">Go</button>`, run: (ctx) => buildClickTool({ defineTool }).run({ selector: "#b" }, ctx), hint: " Re-run look or survey again in exec to see the result.", all: " Re-run look/findByText to see the result." },
    { site: "type", html: `<input id="q">`, run: (ctx) => buildTypeTool({ defineTool }).run({ selector: "#q", text: "hi" }, ctx), hint: " Re-run look or survey again in exec to see the result.", all: " Re-run look/findByText to see the result." },
    { site: "scroll", html: `<p>x</p>`, run: (ctx) => makeDomTools(defineTool).find((t) => t.name === "scroll").run({ to: "top" }, ctx), hint: "Re-run look/countMatches or survey again in exec to see any newly loaded content.", all: "Re-run look/countMatches/findByText to see any newly loaded content." },
    { site: "wait (selector)", html: `<p id="p">x</p>`, run: (ctx) => makeDomTools(defineTool).find((t) => t.name === "wait").run({ selector: "#p", timeout: 50 }, ctx), hint: " Re-run look or survey again in exec to see the updated page.", all: " Re-run look/findByText to see the updated page." },
    { site: "wait (ms)", html: ``, run: (ctx) => makeDomTools(defineTool).find((t) => t.name === "wait").run({ ms: 1 }, ctx), hint: " Re-run look or survey again in exec to see any updates.", all: " Re-run look/findByText to see any updates." },
    { site: "look's legend", html: ``, run: (ctx) => buildLookTool({ defineTool }, { model: "reader-vl", host: fakeHost({ target: { rect: rect(SAVE) }, legend: LEGEND }) }).run({ selector: "#save" }, ctx), hint: LEGEND_LACKING, all: LEGEND_ALL },
    { site: "native look's legend", html: ``, run: (ctx) => buildNativeLookTool({ defineTool }, { host: fakeHost({ target: { rect: rect(SAVE) }, legend: LEGEND }) }).run({ selector: "#save" }, ctx), hint: LEGEND_LACKING, all: LEGEND_ALL },
    { site: "locate's legend", html: ``, run: (ctx) => buildLocateTool({ defineTool }, { model: "reader-vl", groundingModel: "ground-vl", groundingRange: 1000, host: fakeHost({ view: { w: 1024, h: 768, dpr: 1, sx: 0, sy: 0 }, snap: { marks: [{ ref: 1, id: 1, role: "button", name: "Save", selector: "#save", rect: rect(SAVE) }], opaque: null }, target: { rect: rect(SAVE) }, legend: LEGEND }, (p) => (p.startsWith("Locate") ? "300,300,400,400" : "A blue Save button.")) }).run({ description: "the Save button", strategy: "grounding", verify: true }, { ...ctx, driverSees: true }), hint: LEGEND_LACKING, all: LEGEND_ALL },
    { site: "captureVerify's legend", html: ``, run: (ctx) => captureVerify(fakeHost({ mint: { token: "@pt:abc" }, legend: LEGEND }), { ...ctx, driverSees: true, visionModel: "vlm" }, { x: 360, y: 220 }, "clicked"), hint: LEGEND_LACKING, all: LEGEND_ALL },
    { site: "captureVerify, no vision", html: ``, run: (ctx) => captureVerify(fakeHost({}), { ...ctx, driverSees: false, visionModel: null }, { x: 1, y: 1 }, "clicked"), hint: " — read it with look or an exec survey next.)", all: " — read it with look/findByText next.)" },
    { site: "captureVerifyElement, no vision", html: ``, run: (ctx) => captureVerifyElement(fakeHost({}), { ...ctx, driverSees: false, visionModel: null }, "#q", "typed into"), hint: " — read it with look or an exec survey next.)", all: " — read it with look/findByText next.)" },
];

test("each page-side site words its hint from the run's offer: findByText missing → the exec form; everything offered → today's text", async () => {
    for (const s of SITES) {
        const lacking = text(await onPage(s.html, () => s.run(ctxLacking())));
        assert.ok(lacking.includes(s.hint), `${s.site}, findByText not offered: ${JSON.stringify(lacking)}`);
        assert.doesNotMatch(lacking, /findByText/, `${s.site} names a tool the run lacks`);
        const all = text(await onPage(s.html, () => s.run({ hasTool: () => true })));
        assert.ok(all.includes(s.all), `${s.site}, everything offered: ${JSON.stringify(all)}`);
    }
    assert.equal(SITES.length, 11);
});
