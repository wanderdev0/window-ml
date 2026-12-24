"use strict";
// describeElement's SEALED-shadow discovery (tools.ts): a `>>>` path into a closed/declarative shadow root a page
// selector can't enter is handed to the worker in a run the worker drives, and refused for any other caller.
//
// makeDomTools reads the global `document`; point it at jsdom before each call. defineTool is identity — we
// only need the returned tool's `run`.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { makeDomTools, sealedDescribe } from "../src/tools/tools.ts";
import { setCdpEnabled, verifyInWorker } from "../src/tools/builtin-tools.ts";
import { iframeStats } from "../src/dom/dom.ts";
import { pageContext } from "../src/util.ts";

function mount(html, url) {
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`, url ? { url } : undefined);
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.location = dom.window.location;
    Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { get() { return this.textContent; }, configurable: true });
    return dom.window.document;
}
// A rendered box promotes a hyphenated, light-empty host from "empty" to "sealed" (isSealedHost / firstHopSealed).
const paint = (el) => { el.getBoundingClientRect = () => ({ left: 10, top: 10, width: 40, height: 20, right: 50, bottom: 30 }); };
const defineTool = (t) => ({ ...t });
const describeTool = () => makeDomTools(defineTool).find(t => t.name === "describeElement");
/** The context of a call in a run the worker drives. */
const workerCtx = () => { const ctx = { hasTool: () => true }; verifyInWorker(ctx); return ctx; };
const sealedBox = () => paint(mount(`<sealed-box id="s"></sealed-box>`).getElementById("s"));
const REFUSED = '"sealed-box >>> .inner" points inside a sealed (closed or declarative) shadow root that this run\'s tools cannot enter.';

// --- describeElement and a sealed shadow root ---

test("describeElement: a `>>>` into a sealed root, in a run the worker drives, asks the worker to resolve it", () => {
    sealedBox();
    assert.deepEqual(describeTool().run({ selector: "sealed-box >>> .inner" }, workerCtx()), { content: "", cdpShadowResolve: { selector: "sealed-box >>> .inner" } });
});

test("describeElement: any other caller is told the root cannot be entered, and locate is named only when the run offers it and a point can be acted on", () => {
    sealedBox();
    const say = (ctx) => describeTool().run({ selector: "sealed-box >>> .inner" }, ctx);
    assert.equal(say(undefined), REFUSED);
    assert.equal(say({ hasTool: (n) => n !== "locate" }), REFUSED);
    assert.equal(say({ hasTool: () => true }), REFUSED, "a run the page hosts, or the debugger setting off: no point reaches in");
    setCdpEnabled(true);
    try {
        assert.equal(say({ hasTool: (n) => n !== "locate" }), REFUSED);
        assert.equal(say({ hasTool: () => true }), `${REFUSED} Find it with locate, then act on the @pt it returns.`);
    } finally { setCdpEnabled(false); }
});

test("sealedDescribe: what the worker resolved is listed with indices and how to act on one, or the setting is named", () => {
    const listed = sealedDescribe("sealed-box >>> .inner", [{ line: 'button.inner "Go"' }, { line: 'span "x"' }]);
    assert.match(listed, /reached via the debugger/, "flags the CDP reach");
    assert.match(listed, /#0: button\.inner "Go"/);
    assert.match(listed, /#1: span "x"/);
    assert.match(listed, /click\(\{ selector: "sealed-box >>> \.inner", index: N \}\)/);
    assert.match(sealedDescribe("sealed-box >>> .inner", null), /SEALED[\s\S]*Debugger-based actions \(CDP\)/);
});

test("describeElement: describing a SEALED HOST itself hints at the `>>>` path only in a run the worker drives", () => {
    sealedBox();
    const own = String(describeTool().run({ selector: "sealed-box" }, workerCtx()).content);
    assert.match(own, /SEALED shadow host/, "flags that describeSkeleton stopped at the boundary");
    assert.match(own, /describeElement\(\{ selector: "sealed-box >>> \*" \}\)/, "offers the `>>>` inspect path");
    assert.doesNotMatch(String(describeTool().run({ selector: "sealed-box" }, { hasTool: () => true }).content), /SEALED shadow host/, "no advice that would only be refused");
});

test("describeElement: an ordinary miss (no sealed host in the path) stays a plain 'no match'", async () => {
    mount(`<div id="d"></div>`);
    const res = await describeTool().run({ selector: ".nope" });
    assert.match(String(res), /No element matches/, "no sealed host in the path");
});

// --- a cross-origin iframe: no selector enters it, but its page can be READ ---
// In the shadowcut sweep (docs/spec/PROMPT_BUDGET.md) every model that read a cross-origin widget fetched the frame's
// src, and every one that tried only `locate` gave up; so both places that flag such a frame name its page.

/** Make frames read as a browser shows a cross-origin one: jsdom loads none, so each has an about:blank document. */
const walledOff = (...ids) => ids.forEach((id) => Object.defineProperty(document.getElementById(id), "contentDocument", { get: () => null }));

const CROSS = `<iframe id="partner" src="http://other.test:9/widget"></iframe><iframe id="local" srcdoc="<p>x</p>"></iframe>`;

test("a cross-origin frame's page URL is named by describeElement and, with fetch_url, by the page orientation", async () => {
    mount(CROSS, "http://site.test/frames");
    walledOff("partner");
    assert.deepStrictEqual(iframeStats().crossSrc, ["http://other.test:9/widget"], "an http(s) src is listed; a srcdoc frame has none");
    const desc = (await describeTool().run({ selector: "#partner" })).content;
    assert.match(desc, /CROSS-ORIGIN iframe/);
    assert.match(desc, /To READ its text, fetch its page: http:\/\/other\.test:9\/widget\./);
    assert.match(pageContext((n) => n === "fetch_url"), /READ one's text by fetch_url on its page: http:\/\/other\.test:9\/widget/);
    assert.doesNotMatch(pageContext(() => false), /fetch_url/, "without fetch_url the orientation names no tool it lacks");
});

test("a cross-origin frame with no fetchable src (about:, data:, javascript:) gets no read advice", async () => {
    mount(`<iframe id="d" src="data:text/html,hi"></iframe>`, "http://site.test/");
    walledOff("d");
    const desc = (await describeTool().run({ selector: "#d" })).content;
    assert.match(desc, /CROSS-ORIGIN iframe/);
    assert.doesNotMatch(desc, /To READ its text/);
    assert.deepStrictEqual(iframeStats().crossSrc, []);
});
