// redteam-step-image.test.mjs — A step's image is shown, exported and sent to the model only when it is a raster image within the size cap.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

// --- the chat page's DOM: a session pane rendered in jsdom (as tests/chat-step-address.test.mjs does) ---
const chatDom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
const cw = chatDom.window;
cw.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
cw.ResizeObserver = Observer;
cw.Element.prototype.scrollTo = function () {};
cw.Element.prototype.getAnimations = () => [];
cw.Element.prototype.scrollIntoView = function () {};
for (const k of Object.getOwnPropertyNames(cw)) if (!(k in globalThis)) { try { globalThis[k] = cw[k]; } catch { /* a getter jsdom refuses */ } }
for (const k of ["window", "document", "navigator", "location", "history", "localStorage", "Event", "CustomEvent", "addEventListener", "removeEventListener", "getComputedStyle"]) {
    const v = k === "window" ? cw : typeof cw[k] === "function" && /Listener|Style/.test(k) ? cw[k].bind(cw) : cw[k];
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");
const { h, render } = require("preact");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { TokenStore, derefPipe } = await import("../src/pointers/token-pipe.ts");
const { pointerRow } = await import("../src/agent/state-rows.ts");
const { rasterRefusal, rasterDataUrl } = await import("../src/raster.ts");
const { withStepImages, stepImageLine, stepImageNote } = await import("../src/step-images.ts");
const { PAGE_TABLE_CAPS } = await import("../src/table/page-table-caps.ts");
const { descriptorFor } = await import("../src/tools/render-descriptor.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
const { fitEvent, jsonBytes } = await import("../src/session/fit-event.ts");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { SessionPane } = await import("../src/chat/chat-app.tsx");
const { setCalm } = await import("../src/chat/view-mode.tsx");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
const { validate } = await import("./helpers-validate.mjs");

after(closeSidebarWorlds);

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const GIF = `data:image/gif;base64,${btoa("GIF89a\x01\0\x01\0\0\0\0;")}`;
const JPEG = `data:image/jpeg;base64,${btoa("\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01")}`;
const WEBP_IMG = `data:image/webp;base64,${btoa("RIFF\x10\0\0\0WEBPVP8 ")}`;
const PNG_HEAD = btoa("\x89PNG\r\n\x1a\n\x00\x00\x00\r");
const WEB = "https://pictures.test/a.png";
const SVG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://pictures.test/b.png"/></svg>')}`;
const LONG = `data:image/png;base64,${PNG_HEAD}${"A".repeat(PAGE_TABLE_CAPS.html)}`;
const LONG_MARK = `${PNG_HEAD}AAAA`;
const REFUSED = { "an https URL": [WEB, "type"], "an SVG data URL": [SVG, "type"], "a picture over the size cap": [LONG, "size"] };
/** Every field a tool's answer can carry a picture in, as the step event reads it. */
const FIELDS = {
    "image": (src) => ({ image: src }),
    "images[0].image": (src) => ({ images: [{ image: src, label: "bad" }] }),
    "feedback.image": (src) => ({ feedback: { reason: "r", via: "image", image: src, text: "kept", prompt: "p" } }),
    "renderIn python-in": (src) => ({ renderIn: { type: "python-in", mode: "script", code: "1", image: src } }),
    "renderOut image": (src) => ({ renderOut: { type: "image", src, label: "shot" } }),
    "renderOut look": (src) => ({ renderOut: { type: "look", image: src, model: "m", output: "o" } }),
    "renderOut python-out": (src) => ({ renderOut: { type: "python-out", image: src, stdout: "s" } }),
    "renderOut locate": (src) => ({ renderOut: { type: "locate", mode: "grid", model: "m", substeps: [{ label: "s", prompt: "p", output: "o", image: src, rawImage: src }] } }),
};
const has = (x, src) => JSON.stringify(x ?? null).includes(JSON.stringify(src).slice(1, 60));
const leaks = (text) => text.includes("pictures.test") || text.includes("data:image/svg") || text.includes(LONG_MARK);

// --- the check against a hostile shape ---

test("A1: a declared raster type over non-raster bytes is refused", () => {
    const payloads = {
        "an svg with an external image": '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://pictures.test/b.png"/></svg>',
        "html with a script": "<html><script>alert(1)</script></html>",
        "plain text": "just some text",
    };
    for (const mime of ["png", "jpeg", "gif", "webp"]) for (const [what, bytes] of Object.entries(payloads)) {
        const v = `data:image/${mime};base64,${btoa(bytes)}`;
        assert.equal(rasterRefusal(v), "type", `${mime} over ${what}`);
        assert.equal(rasterDataUrl(v), null, `${mime} over ${what}`);
    }
});

test("A2: a declared type outside PNG, JPEG, GIF and WebP is refused even over real raster bytes", () => {
    for (const type of ["bmp", "avif", "tiff", "x-icon", "svg+xml", "heic", "apng", "jxl"]) {
        assert.equal(rasterRefusal(`data:image/${type};base64,${PNG.slice(22)}`), "type", type);
    }
    for (const type of ["text/html", "application/octet-stream", "text/plain", "application/json"]) {
        assert.equal(rasterRefusal(`data:${type};base64,${PNG.slice(22)}`), "type", type);
    }
});

test("A3: a raster data URL is admitted only in the exact grammar; every other text shape and non-string is refused", () => {
    const p = PNG.slice(22);
    const admitted = {
        "an upper-case scheme and type": `DATA:IMAGE/PNG;BASE64,${p}`,
        "mixed case": `DaTa:Image/PnG;BaSe64,${p}`,
        "missing padding": `data:image/png;base64,${p.replace(/=+$/, "")}`,
        "a payload shorter than twelve bytes that opens with the PNG signature": "data:image/png;base64,iVBORw0KGgo=",
        "twelve base64 characters opening with the PNG signature": "data:image/png;base64,iVBORw0KGgoA",
        "only the twelve-byte header": `data:image/png;base64,${PNG_HEAD}`,
    };
    for (const [what, v] of Object.entries(admitted)) assert.equal(rasterRefusal(v), null, what);
    const refused = {
        "a charset parameter": `data:image/png;charset=utf-8;base64,${p}`,
        "a space inside the payload": `data:image/png;base64,${p.slice(0, 10)} ${p.slice(10)}`,
        "a newline inside the payload": `data:image/png;base64,${p.slice(0, 10)}\n${p.slice(10)}`,
        "a url-safe alphabet": `data:image/png;base64,${p.replace("+", "-").replace(/\//g, "_")}`,
        "padding beyond two characters": `data:image/png;base64,${p}==`,
        "a character after the padding": `data:image/png;base64,${p}A`,
        "an empty payload": "data:image/png;base64,",
        "a second comma": `data:image/png;base64,${p},x`,
        "a trailing newline": `${PNG}\n`,
        "a leading space": ` ${PNG}`,
        "an https URL": WEB,
        "a String object": new String(PNG),
        "an array holding one": [PNG],
        "an object whose toString gives one": { toString: () => PNG },
        "a number": 5,
        "null": null,
        "undefined": undefined,
        "a URL": new URL(WEB),
    };
    for (const [what, v] of Object.entries(refused)) assert.equal(rasterRefusal(v), "type", what);
});

test("A4: the size cap holds on both sides of PAGE_TABLE_CAPS.html and a twice-cap string is refused without throwing", () => {
    const cap = PAGE_TABLE_CAPS.html;
    const at = `data:image/png;base64,${PNG_HEAD}${"A".repeat(cap - 22 - PNG_HEAD.length)}`;
    assert.equal(at.length, cap);
    assert.equal(rasterRefusal(at), null, "at the cap");
    assert.equal(rasterDataUrl(at), at, "at the cap");
    assert.equal(rasterRefusal(`${at}A`), "size", "one character past the cap");
    assert.equal(rasterRefusal(LONG), "size", "a valid tiny raster with a long tail past the cap");
    assert.equal(rasterRefusal(`data:image/png;base64,${PNG_HEAD}${"A".repeat(cap * 2)}`), "size", "twice the cap");
});

test("A5: each of the four signatures keeps its value on the first twelve bytes, and a sniff-passing tail draws without throwing", async () => {
    for (const [what, v] of Object.entries({ PNG, JPEG, GIF, WebP: WEBP_IMG })) {
        assert.equal(rasterRefusal(v), null, what);
        assert.equal(rasterDataUrl(v), v, what);
    }
    const sniffed = [`data:image/png;base64,${PNG_HEAD}`, `data:image/png;base64,${PNG_HEAD}${btoa("text bytes after the header")}`];
    for (const v of sniffed) {
        assert.equal(rasterRefusal(v), null, "a PNG head with any tail is admitted");
        const r = await drawnSidebar({ renderOut: { type: "image", src: v, label: "shot" } });
        assert.deepEqual(r.pretty.srcs, [v]);
    }
});

// --- a tool's answer: every field, the model, the pointer ---

/** One tool call that answers `answer`, then a reply: the pictures the model was sent, the step, the results, the calls. */
async function looped(answer, { turns: givenTurns } = {}) {
    const turns = givenTurns ?? [{ content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js: "1", token: true } }] }, { content: "done", tool_calls: [] }];
    const sent = [], steps = [], results = [], calls = [], tokenStore = new TokenStore();
    let i = 0;
    const res = await runAgentLoop("x", { tools: [{ name: "exec" }, { name: "look" }], runHash: "h1", toolTokens: true, tokenStore }, {
        callModel: async () => turns[i++],
        runTool: async (name, args) => { calls.push({ name, args }); return name === "exec" ? { result: "ok", ...answer } : { result: "looked" }; },
        approve: async () => true, autoApprove: () => "readonly",
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => { results.push(result); m.push({ role: "tool", tool_call_id: call.id, content: result }); },
        pushToolImages: (m, images) => sent.push(...images.map((x) => x?.image)),
        emit: (ev) => { if (ev.tool && !ev.pending) steps.push(ev); },
    });
    return { sent, step: steps.at(-1), result: results[0], results, calls, tokenStore, res };
}

/** A run that mints a pointer from the tool's answer, then the model calls `look` at that pointer. */
async function pointerLoop(answer) {
    const turns = [
        { content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js: "1", token: true } }] },
        { content: "", tool_calls: [{ id: "c2", name: "look", arguments: { selector: "@tool:exec", question: "what is this?" } }] },
        { content: "done", tool_calls: [] },
    ];
    const r = await looped(answer, { turns });
    return { ...r, lookCalls: r.calls.filter((c) => c.name === "look") };
}

test("B1: a refused picture in image or images[] is absent from the step and the model's request; a valid entry beside it stays", async () => {
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        for (const ans of [{ image: src, imageLabel: "shot" }, { images: [{ image: src, label: "shot" }] }, { image: src, images: [{ image: src }] }]) {
            const r = await looped(ans);
            assert.deepEqual(r.sent, [], what);
            assert.ok(r.result.includes(stepImageLine(why)), `${what}: the model is told`);
            assert.equal(r.step.imageRefused, why, what);
            assert.equal(has(r.step, src), false, what);
            assert.equal(has(r.tokenStore.all(), src), false, what);
        }
        const mixed = await looped({ image: PNG, imageLabel: "good", images: [{ image: src, label: "bad" }, { image: GIF, label: "gif" }] });
        assert.deepEqual(mixed.sent, [PNG, GIF], what);
        assert.equal(mixed.step.imageRefused, why, what);
        assert.equal(has(mixed.step, src), false, what);
        const top = await looped({ image: src, imageLabel: "bad-label", images: [{ image: PNG, label: "good" }] });
        assert.deepEqual(top.sent, [PNG], what);
        assert.equal(has(top.step, src), false, what);
        assert.equal(has(top.step, "bad-label"), false, "the label of a refused top-level image goes with it");
    }
});

test("B2: a refused feedback image is dropped with its text, prompt, reason and via kept", async () => {
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const r = await looped({ feedback: { reason: "a point", via: "image", image: src, text: "kept text", prompt: "kept prompt" } });
        assert.equal(has(r.step, src), false, what);
        assert.equal(r.step.imageRefused, why, what);
        assert.deepEqual(r.step.feedback, { reason: "a point", via: "image", text: "kept text", prompt: "kept prompt" }, what);
        assert.ok(r.result.includes(stepImageLine(why)), what);
        assert.deepEqual(r.sent, [], what);
    }
    const good = await looped({ feedback: { reason: "a point", via: "image", image: PNG, text: "t" } });
    assert.equal(good.step.feedback.image, PNG);
});

const DESCRIPTORS = {
    "an image render": (src) => ({ type: "image", src, label: "shot" }),
    "a python-in render": (src) => ({ type: "python-in", mode: "script", code: "1", image: src, imageToken: "t1" }),
    "a python-out render": (src) => ({ type: "python-out", image: src, token: "t2", stdout: "kept" }),
    "a look render": (src) => ({ type: "look", image: src, model: "m", output: "kept" }),
    "a locate substep": (src) => ({ type: "locate", mode: "grid", model: "m", substeps: [{ label: "Cell pick", prompt: "p", output: "kept", image: src, rawImage: src }] }),
};

test("B3: a refused picture in renderIn, renderOut or a ToolResult render is dropped; the other descriptor fields stay", async () => {
    for (const [shape, make] of Object.entries(DESCRIPTORS)) for (const [what, [src, why]] of Object.entries(REFUSED)) for (const slot of ["renderIn", "renderOut"]) {
        const { kept, refused } = withStepImages({ result: "kept", [slot]: make(src) });
        const tag = `${shape} ${what} ${slot}`;
        assert.equal(refused, why, tag);
        assert.equal(has(kept, src), false, tag);
        assert.equal(kept.result, "kept", tag);
        const d = kept[slot];
        if (shape === "an image render") assert.equal(d, undefined, `${tag}: the descriptor is dropped whole`);
        else if (shape === "a python-in render") assert.equal(d.code, "1", tag);
        else if (shape === "a python-out render") assert.equal(d.stdout, "kept", tag);
        else if (shape === "a look render") assert.equal(d.output, "kept", tag);
        else if (shape === "a locate substep") {
            assert.equal(d.substeps[0].label, "Cell pick", tag);
            assert.equal(d.substeps[0].output, "kept", tag);
            assert.equal("image" in d.substeps[0] || "rawImage" in d.substeps[0], false, tag);
        }
    }
    for (const [what, [src]] of Object.entries(REFUSED)) {
        const r = await looped({ render: { type: "image", src, label: "shot" } });
        assert.equal(has(r.step, src), false, what);
        assert.deepEqual(r.sent, [], what);
        assert.equal(has(r.tokenStore.all(), src), false, what);
    }
});

test("B4: a page-side descriptor derived from a refused ToolRenderInput image, images[].image, render or tool.render is refused", () => {
    const tool = { name: "peek", render: (input) => ({ type: "image", src: input.image }) };
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const inputs = [
            ["input.image", { image: src, imageLabel: "shot" }, { name: "peek" }],
            ["input.images[0]", { images: [{ image: src, label: "shot" }] }, { name: "peek" }],
            ["input.render", { render: { type: "image", src, label: "shot" } }, { name: "peek" }],
            ["input.render locate", { render: DESCRIPTORS["a locate substep"](src) }, { name: "peek" }],
            ["tool.render", { image: src }, tool],
        ];
        for (const [which, input, t] of inputs) {
            const d = descriptorFor(t, input, {});
            const { kept, refused } = withStepImages({ renderIn: d.in, renderOut: d.out });
            assert.equal(refused, why, `${which} ${what}`);
            assert.equal(has(kept, src), false, `${which} ${what}`);
        }
    }
    const ok = withStepImages({ renderOut: descriptorFor({ name: "peek" }, { image: PNG, imageLabel: "shot" }, {}).out });
    assert.deepEqual(ok.kept.renderOut, { type: "image", src: PNG, label: "shot" });
});

let n = 0;

test("B5: a refused answerMedia image is blanked in the reduced result with its label kept; a valid one stays", () => {
    const hh = `rtans${++n}`;
    onDebug(agentStart(hh, "x", "m"));
    onDebug({
        ...agentResult(hh, "done", 1),
        answerMedia: [
            { image: PNG, label: "good", mode: "inline" },
            ...Object.values(REFUSED).map(([image], i) => ({ image, label: `bad-${i}`, selector: "#c", kind: "image", mode: "inline" })),
        ],
    });
    const s = sessionMap.get(hh);
    assert.equal(s.answerMedia.length, 1 + Object.keys(REFUSED).length);
    assert.deepEqual(s.answerMedia[0], { image: PNG, label: "good", mode: "inline" });
    for (const [i, [what, [src]]] of Object.values(REFUSED).entries()) {
        const m = s.answerMedia[1 + i];
        assert.equal(m.image, "", what);
        assert.equal(m.label, `bad-${i}`, what);
        assert.equal(m.selector, "#c", what);
        assert.equal(has(m, src), false, what);
    }
});

test("B6: a known picture slot in the wrong shape is dropped from the step", async () => {
    const WRONG = {
        "a locate substeps field that is an object": (src) => ({ renderOut: { type: "locate", mode: "grid", substeps: { image: src } } }),
        "feedback as an array": (src) => ({ feedback: [{ image: src }] }),
        "feedback as a string": (src) => ({ feedback: src }),
    };
    for (const [what, make] of Object.entries(WRONG)) for (const [label, [src]] of Object.entries(REFUSED)) {
        const r = await looped(make(src));
        assert.equal(has(r.step, src), false, `${what} ${label} on the step`);
        assert.equal(has(sessionToJson(sessionMap.get(storedRun(make(src)))), src), false, `${what} ${label} in the JSON export`);
    }
});

// pin: no surface reads an unknown slot as a picture
test("B6: an unknown descriptor type or an extra key on a substep stays on the step as text, and no surface draws, requests or exports it as a picture", async () => {
    const UNKNOWN = {
        "an unknown descriptor type": (src) => ({ renderOut: { type: "weird", image: src } }),
        "an extra key on a locate substep": (src) => ({ renderOut: { type: "locate", mode: "grid", substeps: [{ label: "s", output: "o", extra: src }] } }),
    };
    for (const [what, make] of Object.entries(UNKNOWN)) for (const [label, src] of Object.entries({ "an https URL": WEB, "an SVG data URL": SVG })) {
        const s = sessionMap.get(storedRun(make(src)));
        const json = sessionToJson({ ...s, agentConfig: undefined });
        const slot = (step) => (what === "an unknown descriptor type" ? step?.renderOut?.image : step?.renderOut?.substeps?.[0]?.extra);
        assert.equal(slot(json.session.steps[0]), src, `${what} ${label}: kept as text in its slot in the JSON export`);
        const side = await drawnSidebar(make(src), { spy: spyWindow });
        assert.deepEqual(side.hits, [], `${what} ${label}: the sidebar made no request`);
        assert.deepEqual([...side.pretty.srcs, ...side.raw.srcs], [], `${what} ${label}: no src is set`);
        const { md, images } = serializeSession(s);
        assert.deepEqual(images, [], `${what} ${label}: the Markdown sidecar`);
        assert.equal(/!\[|<img/.test(md), false, `${what} ${label}: the Markdown export writes no picture`);
        const html = sessionToHtml(s, "run");
        assert.equal(/<img/.test(html), false, `${what} ${label}: the HTML export writes no picture`);
    }
});

test("B6: a non-array images field neither throws the run nor reaches the model or the step", async () => {
    for (const [what, images] of Object.entries({ "an object": { image: WEB }, "a number": 5, "a string": WEB })) {
        let r;
        try { r = await looped({ images }); }
        catch (e) { assert.fail(`${what}: the run threw ${e.message}`); }
        assert.equal(r.sent.length, 0, `${what}: nothing reaches the model`);
        assert.equal(r.sent.every((x) => x == null), true, `${what}: no empty picture entry is sent`);
        assert.equal(has(r.step, WEB), false, `${what}: nothing refused on the step`);
        assert.equal(has(r.tokenStore.all(), WEB), false, `${what}: nothing refused on the token`);
    }
    const none = await looped({ images: null });
    assert.deepEqual(none.sent, []);
});

test("B7: a refused picture is not stored on the token or pointer row, and look at the pointer is refused without invoking look", async () => {
    for (const [what, [src]] of Object.entries(REFUSED)) {
        for (const answer of [{ image: src, imageLabel: "shot", renderOut: { type: "image", src } }, { renderOut: { type: "look", image: src, model: "m", output: "o" } }, { renderOut: { type: "python-out", image: src, stdout: "s" } }]) {
            const r = await pointerLoop(answer);
            const v = r.tokenStore.all()[0];
            assert.ok(v, `${what}: the exec token exists`);
            assert.equal(v.image, undefined, what);
            assert.equal(pointerRow(v, null).image, false, what);
            assert.equal(has(r.tokenStore.all(), src), false, what);
            assert.equal(r.lookCalls.length, 0, `${what}: look is never invoked with a refused pointer`);
            assert.equal(has(r.results[1], src), false, `${what}: the error result holds no address`);
            assert.equal(has(r.sent, src), false, what);
        }
    }
    const ok = await pointerLoop({ image: PNG, imageLabel: "shot", renderOut: { type: "image", src: PNG } });
    const v = ok.tokenStore.all()[0];
    assert.equal(v.image, PNG);
    assert.equal(pointerRow(v, null).image, true);
    assert.equal(ok.lookCalls.length, 1);
    assert.equal(ok.lookCalls[0].args._image, PNG);
});

test("B8: a python_exec return or locate substep with a refused picture is stripped like any other tool's answer", async () => {
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const py = await looped({ renderOut: { type: "python-out", image: src, token: "t", stdout: "kept" } });
        assert.equal(py.step.imageRefused, why, what);
        assert.equal(has(py.step, src), false, what);
        assert.equal(py.step.renderOut.stdout, "kept", what);
        assert.deepEqual(py.sent, [], what);
        assert.ok(py.result.includes(stepImageLine(why)), what);
        const loc = await looped({ renderOut: { type: "locate", mode: "grid", model: "m", substeps: [{ label: "good", prompt: "p", output: "o", image: PNG, rawImage: PNG }, { label: "bad", prompt: "p", output: "o", image: src, rawImage: src }] } });
        assert.equal(loc.step.imageRefused, why, what);
        assert.equal(has(loc.step, src), false, what);
        assert.deepEqual(loc.sent, [], what);
        assert.equal(loc.step.renderOut.substeps[0].image, PNG, "the valid substep stays");
        assert.equal("image" in loc.step.renderOut.substeps[1] || "rawImage" in loc.step.renderOut.substeps[1], false, what);
    }
});

test("B9: the model's next request carries the valid pictures and nothing of a refused one", async () => {
    const good = await looped({ image: PNG, imageLabel: "a", images: [{ image: GIF, label: "b" }] });
    assert.deepEqual(good.sent, [PNG, GIF]);
    assert.equal("imageRefused" in good.step, false);
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const one = await looped({ image: PNG, images: [{ image: src, label: "bad" }, { image: GIF, label: "b" }] });
        assert.deepEqual(one.sent, [PNG, GIF], what);
        const none = await looped({ image: src, images: [{ image: src }] });
        assert.deepEqual(none.sent, [], what);
        assert.ok(none.result.includes(stepImageLine(why)), what);
    }
});

// --- the surfaces that draw, relay or export a step ---

/** The sidebar's transcript with its one step open: what the document holds, pretty and raw, and any request or decode made. */
const spyWindow = (win) => {
    const hits = [];
    win.fetch = (...a) => { hits.push(["fetch", String(a[0])]); return Promise.reject(new Error("no network in this test")); };
    const Orig = win.Image;
    win.Image = function (...a) { hits.push(["Image", a[0] === undefined ? "" : String(a[0])]); return new Orig(...a); };
    return hits;
};
async function drawnSidebar(fields, { spy } = {}) {
    const hh = `rtstep${++n}`, w = await loadSidebarWorld({});
    const hits = spy ? spy(w.window) : [];
    await w.dispatch(agentStart(hh, "look at it", "m"));
    await w.dispatch(agentStep(hh, 1, { seq: 1, tool: "peek", arguments: { a: 1 }, result: "the text", ...fields }));
    await w.dispatch(agentResult(hh, "done", 1));
    await w.flush();
    w.shadow.querySelector(".row").click();
    await w.flush();
    for (let k = 0; k < 3; k++) {
        for (const head of w.window.document.querySelectorAll(".astep.tool:not(.open) .astep-head, details:not([open]) > summary")) head.click();
        await w.flush();
    }
    const doc = w.window.document;
    const read = () => ({ srcs: [...doc.querySelectorAll("img")].map((i) => i.getAttribute("src")), text: doc.body.textContent, html: doc.body.innerHTML });
    const pretty = read();
    for (const b of [...doc.querySelectorAll(".rr-toggle button")]) if (b.textContent.trim() === "raw") b.click();
    await w.flush();
    return { pretty, raw: read(), hits };
}

/** The finished run's HUD card: the gallery, then the work list opened. */
async function drawnCard(events, { spy } = {}) {
    const w = await loadSidebarWorld({ sync: { debugMode: "off" } });
    const hits = spy ? spy(w.window) : [];
    w.window.postMessage = () => {};
    await w.raw({ __mlSidebarSurface: "card" });
    for (const ev of events) await w.dispatch(ev);
    await w.flush();
    const doc = w.window.document;
    const read = () => ({ srcs: [...doc.querySelectorAll("img")].map((i) => i.getAttribute("src")), text: doc.body.textContent, html: doc.body.innerHTML });
    const before = read();
    const toggle = doc.querySelector(".card-work-toggle");
    if (toggle) { toggle.click(); await w.flush(); }
    for (let k = 0; k < 3; k++) {
        for (const head of doc.querySelectorAll(".astep.tool:not(.open) .astep-head, details:not([open]) > summary")) head.click();
        await w.flush();
    }
    return { before, afterWork: read(), hits };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async () => { for (let i = 0; i < 12; i++) await tick(); };
function quietHost() {
    return {
        status: (fn) => { fn({ state: "online" }); return () => {}; },
        runtimes: (fn) => { fn([{ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, grants: [{ scope: "control" }], capabilities: { chat: true } }]); return () => {}; },
        sessions: () => () => {},
        events: () => () => {},
        send: async () => ({ ok: false, error: { code: "unsupported", message: "no" } }),
    };
}
/** The chat page's session pane over `events`: every step opened, calm or dev, narrow or wide. */
async function drawnChat(events, { narrow, calmOn }, { spy } = {}) {
    setCalm(calmOn);
    sessionMap.clear();
    const host = quietHost();
    const subs = [];
    host.events = (id, listener) => { const s = { id, listener }; subs.push(s); return () => { s.off = true; }; };
    const hits = [], realFetch = globalThis.fetch, RealImage = cw.Image;
    if (spy) {
        globalThis.fetch = (...a) => { hits.push(["fetch", String(a[0])]); return Promise.reject(new Error("no network in this test")); };
        cw.fetch = globalThis.fetch;
        cw.Image = globalThis.Image = function (...a) { hits.push(["Image", a[0] === undefined ? "" : String(a[0])]); return new RealImage(...a); };
    }
    const store = new ChatStore(host, {});
    store.start?.();
    try {
        const key = "laptop:c0ffee12", id = { runtime: "laptop", hash: "c0ffee12" };
        store.open(key);
        const listener = subs[0].listener;
        let cursor = 0;
        for (const ev of events) listener({ type: "event", v: SESSION_CONTRACT_VERSION, session: id, epoch: "e1", cursor: ++cursor, event: ev });
        listener({ type: "backfilled", session: id, epoch: "e1", cursor, truncated: false, from: 0 });
        await ticks();
        const root = document.createElement("div");
        document.body.appendChild(root);
        render(h(SessionPane, { store, sessionKey: key, narrow }), root);
        await ticks();
        for (let k = 0; k < 5; k++) {
            for (const b of [...root.querySelectorAll("button, [role=button], summary, [data-astep-seq]")]) {
                const t = (b.textContent || "").toLowerCase();
                if (b.hasAttribute("data-astep-seq") || /show work|step|show more|details|peek|work|think|tool/.test(t)) b.click();
            }
            await ticks();
        }
        const out = { srcs: [...root.querySelectorAll("img")].map((i) => i.getAttribute("src")), html: root.innerHTML, text: root.textContent, hits };
        render(null, root);
        root.remove();
        return out;
    } finally {
        store.dispose?.();
        if (spy) { globalThis.fetch = realFetch; cw.fetch = realFetch; cw.Image = RealImage; globalThis.Image = RealImage; }
    }
}

/** A raw stored-event stream: every field with every refused value, then a mixed step and a result with answer pictures. */
function surfaceEvents() {
    const hash = "c0ffee12";
    const ev = [agentStart(hash, "look at it", "m")];
    let seq = 0;
    for (const [what, make] of Object.entries(FIELDS)) for (const [label, [src]] of Object.entries(REFUSED)) {
        seq++;
        ev.push(agentStep(hash, seq, { seq, tool: "peek", arguments: { a: 1 }, result: `the text ${what}`, ...make(src) }));
    }
    seq++;
    ev.push(agentStep(hash, seq, { seq, tool: "peek", arguments: {}, result: "mixed", renderOut: { type: "locate", mode: "grid", model: "m", substeps: [{ label: "good", prompt: "p", output: "o", image: PNG, rawImage: PNG }, { label: "bad", prompt: "p", output: "o", image: WEB, rawImage: SVG }] } }));
    ev.push({
        ...agentResult(hash, "done", seq),
        answerMedia: [
            { image: PNG, label: "good-img", selector: "#c", kind: "image", mode: "inline" },
            { image: WEB, label: "evil-img", selector: "#c", kind: "image", mode: "inline" },
            { image: SVG, label: "svg-img", selector: "#c", kind: "image", mode: "inline" },
            { image: LONG, label: "long-img", selector: "#c", kind: "image", mode: "inline" },
        ],
    });
    return ev;
}

test("C1: the developer view draws no refused picture or address, in the pretty or raw view, for any field", async () => {
    for (const [field, make] of Object.entries(FIELDS)) for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const r = await drawnSidebar(make(src));
        for (const [view, got] of Object.entries({ pretty: r.pretty, raw: r.raw })) {
            assert.deepEqual(got.srcs, [], `${field} ${what} ${view}`);
            assert.equal(leaks(got.html), false, `${field} ${what} ${view}`);
            for (const s of got.srcs) assert.equal(rasterDataUrl(s), s, `${field} ${what} ${view}`);
        }
        if (field !== "image" && field !== "images[0].image") assert.ok(r.pretty.text.includes(stepImageNote(why)), `${field} ${what}: the note is shown`);
    }
    const mixed = await drawnSidebar({ renderOut: { type: "locate", mode: "grid", model: "m", substeps: [{ label: "good", prompt: "p", output: "o", image: PNG, rawImage: PNG }, { label: "bad", prompt: "p", output: "o", image: WEB, rawImage: SVG }] } });
    assert.deepEqual(mixed.pretty.srcs, [PNG]);
    assert.equal(leaks(mixed.pretty.html), false);
    assert.ok(mixed.pretty.text.includes(stepImageNote("type")));
});

test("C2: the chat page draws no refused picture or address, in calm or dev view, at narrow or wide width", async () => {
    const events = surfaceEvents();
    for (const narrow of [false, true]) for (const calmOn of [true, false]) {
        const r = await drawnChat(events, { narrow, calmOn });
        const tag = `narrow=${narrow} calm=${calmOn}`;
        assert.equal(leaks(r.html), false, tag);
        for (const s of r.srcs) assert.equal(rasterDataUrl(s), s, `${tag}: only a passing picture has a src`);
        if (!calmOn || narrow) {
            assert.ok(r.srcs.includes(PNG), `${tag}: the valid picture is drawn`);
            assert.ok(r.text.includes(stepImageNote("type")), `${tag}: the note is shown`);
        }
    }
});

test("C3: the HUD card's answer gallery and its work list draw no refused picture", async () => {
    const r = await drawnCard(surfaceEvents());
    for (const [view, got] of Object.entries({ gallery: r.before, workList: r.afterWork })) {
        assert.equal(leaks(got.html), false, view);
        for (const s of got.srcs) assert.equal(rasterDataUrl(s), s, view);
    }
    assert.deepEqual(r.before.srcs, [PNG], "the valid answer picture is drawn and no other");
    for (const label of ["evil-img", "svg-img", "long-img"]) assert.ok(r.before.text.includes(label), `the label of a refused picture stays: ${label}`);
    assert.ok(r.afterWork.text.includes("renderOut look"), "the work list shows the steps");
});

test("C4: a step coming back over the phone relay draws and exports no refused picture, and a trimmed event carries no refused data URL", () => {
    for (const [field, make] of Object.entries(FIELDS)) for (const [what, [src]] of Object.entries(REFUSED)) {
        const raw = agentStep("relay01", 1, { seq: 1, tool: "peek", arguments: {}, result: "the text", ...make(src) });
        const relayed = fitEvent(raw, 64 * 1024);
        assert.ok(relayed, `${field} ${what}: the event fits its budget`);
        const hh = `rtrelay${++n}`;
        onDebug(agentStart(hh, "x", "m"));
        onDebug(relayed);
        onDebug(agentResult(hh, "done", 1));
        const s = sessionMap.get(hh);
        assert.equal(has(s.steps[0], src), false, `${field} ${what}: on the reduced step`);
        const { md, images } = serializeSession(s), html = sessionToHtml(s, "run"), json = sessionToJson(s);
        assert.deepEqual(images, [], `${field} ${what}`);
        assert.equal(leaks(md) || leaks(html) || has(json, src), false, `${field} ${what}: in the exports`);
        const tight = fitEvent(raw, jsonBytes(raw) - 1);
        assert.ok(tight, `${field} ${what}: the trimmed event fits`);
        assert.equal(has(tight, src), false, `${field} ${what}: a trimmed event carries no refused picture`);
        assert.equal(JSON.stringify(tight).includes("data:image/"), false, `${field} ${what}: a trimmed event carries no data URL`);
    }
});

test("C5: the Markdown export writes no refused picture and no sidecar for any field", () => {
    for (const [field, make] of Object.entries(FIELDS)) for (const [what, [src]] of Object.entries(REFUSED)) {
        const { md, images } = serializeSession(sessionMap.get(storedRun(make(src))));
        assert.deepEqual(images, [], `${field} ${what}`);
        assert.equal(/!\[|<img/.test(md) || leaks(md) || has(md, src), false, `${field} ${what}`);
    }
    const good = serializeSession(sessionMap.get(storedRun(FIELDS["renderOut image"](PNG))));
    assert.ok(good.images.length > 0 && good.md.includes("!["), "positive control");
});

test("C6: the HTML export writes no refused picture for any field", () => {
    for (const [field, make] of Object.entries(FIELDS)) for (const [what, [src]] of Object.entries(REFUSED)) {
        const html = sessionToHtml(sessionMap.get(storedRun(make(src))), "run");
        assert.equal(/<img/.test(html) || leaks(html) || has(html, src), false, `${field} ${what}`);
    }
    assert.ok(sessionToHtml(sessionMap.get(storedRun(FIELDS["renderOut image"](PNG))), "run").includes(`<img src="${PNG}"`), "positive control");
});

test("C7: the JSON export holds no refused picture in any field and validates against the export schema", () => {
    const schema = buildSchema();
    for (const [field, make] of Object.entries(FIELDS)) for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const s = sessionMap.get(storedRun(make(src)));
        const json = sessionToJson({ ...s, agentConfig: undefined });
        assert.equal(has(json, src), false, `${field} ${what}`);
        assert.deepEqual(validate(json, schema), [], `${field} ${what}`);
        const step = json.session.steps[0];
        assert.equal(step.result, "the text", `${field} ${what}`);
        if (field === "image" || field === "images[0].image") assert.equal("imageRefused" in step, false, `${field} ${what}`);
        else assert.equal(step.imageRefused, why, `${field} ${what}`);
    }
    assert.ok(JSON.stringify(sessionToJson(sessionMap.get(storedRun(FIELDS["renderOut image"](PNG))))).includes(PNG), "positive control");
});

test("C8: a pipe read of the step's pointer sends and draws no refused picture in its in or out slot", async () => {
    for (const [what, [src]] of Object.entries(REFUSED)) {
        const r = await pointerLoop({ image: src, renderOut: { type: "image", src } });
        const v = r.tokenStore.all()[0];
        for (const slot of ["in", "out"]) {
            const text = derefPipe(v, slot);
            assert.equal(text.includes(src.slice(0, 24)), false, `${what} ${slot}`);
        }
        assert.throws(() => derefPipe(v, "out", "img"), /isn't an image/, what);
        assert.throws(() => derefPipe(v, "in", "img"), /isn't an image/, what);
        assert.equal(has(r.results, src), false, what);
    }
    const ok = await pointerLoop({ image: PNG, renderOut: { type: "image", src: PNG } });
    assert.match(derefPipe(ok.tokenStore.all()[0], "out", "img"), /base64 image data/, "positive control");
});

// --- stored steps and opening one ---

/** A run whose one step is stored with `fields`, read back by this build's reducer. */
function storedRun(fields) {
    const hh = `rtold${++n}`;
    onDebug(agentStart(hh, "look at it", "m"));
    onDebug(agentStep(hh, 1, { seq: 1, tool: "peek", arguments: { a: 1 }, result: "the text", ...fields }));
    onDebug(agentResult(hh, "done", 1));
    return hh;
}

test("D1: a stored step with a refused picture in any field reads back without it on the reducer, the chat page, the phone relay and every export", async () => {
    for (const [field, make] of Object.entries(FIELDS)) for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const s = sessionMap.get(storedRun(make(src)));
        const step = s.steps[0];
        const render = field !== "image" && field !== "images[0].image";
        assert.equal(has(step, src), false, `${field} ${what}: the reduced step`);
        if (render) assert.equal(step.imageRefused, why, `${field} ${what}`);
        else assert.equal("imageRefused" in step, false, `${field} ${what}`);
        assert.equal(has(sessionToJson({ ...s, agentConfig: undefined }), src), false, `${field} ${what}: JSON export`);
        const { md, images } = serializeSession(s);
        assert.equal(images.length === 0 && !has(md, src) && !leaks(md), true, `${field} ${what}: Markdown export`);
        const html = sessionToHtml(s, "run");
        assert.equal(!has(html, src) && !leaks(html), true, `${field} ${what}: HTML export`);
        if (render) assert.ok(md.includes(stepImageNote(why)) && html.includes(stepImageNote(why)), `${field} ${what}: the note`);
        const raw = agentStep("relay02", 1, { seq: 1, tool: "peek", arguments: {}, result: "the text", ...make(src) });
        const relayed = fitEvent(raw, 64 * 1024);
        const h2 = `rtph${++n}`;
        onDebug(agentStart(h2, "x", "m"));
        onDebug(relayed);
        onDebug(agentResult(h2, "done", 1));
        assert.equal(has(sessionMap.get(h2).steps[0], src), false, `${field} ${what}: the phone's reduced step`);
    }
    const chat = await drawnChat(surfaceEvents(), { narrow: true, calmOn: false });
    assert.equal(leaks(chat.html), false, "the chat page");
    for (const s of chat.srcs) assert.equal(rasterDataUrl(s), s, "the chat page draws only passing pictures");

    const hh = `rtans1${++n}`;
    onDebug(agentStart(hh, "x", "m"));
    onDebug({
        ...agentResult(hh, "done", 1),
        answerMedia: [{ image: PNG, label: "good", mode: "inline" }, { image: WEB, label: "evil", mode: "inline" }, { image: SVG, label: "svgel", mode: "inline" }],
    });
    const sa = sessionMap.get(hh);
    assert.equal(has(sa.answerMedia, WEB) || has(sa.answerMedia, SVG), false);
    assert.equal(sa.answerMedia[0].image, PNG);
    assert.equal(sa.answerMedia[1].label, "evil");
    assert.equal(has(sessionToJson(sa), WEB), false);
});

test("D2: opening or exporting a step holding a loadable refused address issues no request, no Image decode and sets no src", async () => {
    const LOADABLE = { "an https URL": WEB, "an SVG data URL with an external image": SVG };
    for (const [label, src] of Object.entries(LOADABLE)) for (const [field, make] of Object.entries(FIELDS)) {
        const side = await drawnSidebar(make(src), { spy: spyWindow });
        assert.deepEqual(side.hits, [], `${field} ${label}: the sidebar made no request or decode`);
        assert.equal(side.pretty.srcs.length + side.raw.srcs.length, 0, `${field} ${label}: no src is set`);
        assert.equal(leaks(side.pretty.html) || leaks(side.raw.html), false, `${field} ${label}`);
    }
    const chat = await drawnChat(surfaceEvents(), { narrow: true, calmOn: false }, { spy: true });
    assert.deepEqual(chat.hits, [], "the chat page made no request or decode");
    assert.equal(leaks(chat.html), false);
    const card = await drawnCard(surfaceEvents(), { spy: spyWindow });
    assert.deepEqual(card.hits, [], "the HUD card made no request or decode");
    assert.equal(leaks(card.before.html) || leaks(card.afterWork.html), false);

    const hits = [], realFetch = globalThis.fetch, RealImage = cw.Image;
    globalThis.fetch = (...a) => { hits.push(["fetch", String(a[0])]); return Promise.reject(new Error("no network in this test")); };
    globalThis.Image = function (...a) { hits.push(["Image", a[0] === undefined ? "" : String(a[0])]); return new RealImage(...a); };
    try {
        for (const src of Object.values(LOADABLE)) for (const make of Object.values(FIELDS)) {
            const raw = agentStep("net0001", 1, { seq: 1, tool: "peek", arguments: {}, result: "the text", ...make(src) });
            const hh = `rtnet${++n}`;
            onDebug(agentStart(hh, "x", "m"));
            onDebug(fitEvent(raw, 64 * 1024));
            onDebug(agentResult(hh, "done", 1));
            const s = sessionMap.get(hh);
            serializeSession(s);
            sessionToHtml(s, "run");
            sessionToJson(s);
        }
    } finally {
        globalThis.fetch = realFetch;
        globalThis.Image = RealImage;
    }
    assert.deepEqual(hits, [], "the phone relay and exports made no request or decode");
});
