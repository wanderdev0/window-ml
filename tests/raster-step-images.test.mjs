// raster-step-images.test.mjs — a step's image is shown, exported and sent to the model only when it is a raster image within
// the size cap (src/step-images.ts): what the loop hands on from a tool's answer, what the views draw, what each export
// writes, and a stored step from before the check.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { runAgentLoop } from "../src/agent/agent-loop.ts";
import { TokenStore } from "../src/pointers/token-pipe.ts";
import { withStepImages, stepImageLine, stepImageNote } from "../src/step-images.ts";
import { PAGE_TABLE_CAPS } from "../src/table/page-table-caps.ts";
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
const { sessionMap } = await import("../src/sidebar/store.ts");
import { buildSchema } from "../scripts/gen-export-schema.mjs";
import { validate } from "./helpers-validate.mjs";
import { drawnFormats } from "../src/raster.ts";
const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadDomWorld, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

after(closeSidebarWorlds);

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const GIF = `data:image/gif;base64,${btoa("GIF89a\x01\0\x01\0\0\0\0;")}`;
const WEB = "https://pictures.test/a.png";
const SVG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://pictures.test/b.png"/></svg>')}`;
const LONG = PNG + "A".repeat(PAGE_TABLE_CAPS.html);
/** What a refused picture is, and the reason the step then carries. */
const REFUSED = { "an https URL": [WEB, "type"], "an SVG": [SVG, "type"], "a picture over the size cap": [LONG, "size"] };
/** Every part of a step that can hold a picture, filled with `src`. */
const SHAPES = {
    "an image render": (src) => ({ renderOut: { type: "image", src, label: "shot" } }),
    "an image render of the call": (src) => ({ renderIn: { type: "image", src } }),
    "a look": (src) => ({ renderOut: { type: "look", image: src, model: "m", output: "a red square" } }),
    "a cell's input image": (src) => ({ renderIn: { type: "python-in", mode: "script", code: "1", image: src } }),
    "a cell's returned image": (src) => ({ renderOut: { type: "python-out", image: src, stdout: "kept" } }),
    "a locate's substep": (src) => ({ renderOut: { type: "locate", mode: "grid", model: "m", substeps: [{ label: "Cell pick", prompt: "p", output: "12", image: src, rawImage: src }] } }),
    "what was sent back to the model": (src) => ({ feedback: { reason: "a point", via: "image", image: src } }),
};
const has = (x, src) => JSON.stringify(x ?? null).includes(JSON.stringify(src).slice(1, 60));

// --- the check ---

for (const [shape, make] of Object.entries(SHAPES)) test(`${shape}: a refused picture is left out, the rest of the step stays, and one that passes is untouched`, () => {
    const good = make(PNG);
    const same = withStepImages(good);
    assert.equal(same.kept, good, "a step with nothing refused is handed on as it is");
    assert.equal(same.refused, undefined);
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const given = make(src), before = JSON.stringify(given).length;
        const { kept, refused } = withStepImages(given);
        assert.equal(refused, why, what);
        assert.equal(has(kept, src), false, what);
        assert.equal(JSON.stringify(given).length, before, "the step it was given is not changed");
    }
});

test("only the refused one of several pictures goes, and an empty field is no refused picture", () => {
    const { kept, refused } = withStepImages({ image: PNG, imageLabel: "one", images: [{ image: PNG }, { image: WEB }, { image: GIF }] });
    assert.deepEqual([kept.image, kept.imageLabel, kept.images.map((i) => i.image), refused], [PNG, "one", [PNG, GIF], "type"]);
    const out = withStepImages({ image: WEB, imageLabel: "one", renderOut: { type: "python-out", image: PNG } });
    assert.deepEqual([out.kept.image, out.kept.imageLabel, out.kept.renderOut.image], [undefined, undefined, PNG]);
    assert.equal(withStepImages({ renderOut: { type: "look", output: "x" }, image: "" }).refused, undefined);
});

/** Picture slots in a shape no view reads: none of them is kept, and what stands beside them is. */
const UNREADABLE = {
    "a descriptor that is a string": [{ renderOut: WEB }, {}],
    "a descriptor that is a list": [{ renderIn: [{ type: "image", src: WEB }] }, {}],
    "a locate whose stages are an object": [{ renderOut: { type: "locate", mode: "grid", substeps: { image: WEB } } }, { renderOut: { type: "locate", mode: "grid", substeps: [] } }],
    "a locate with a stage that is a string": [{ renderOut: { type: "locate", mode: "grid", substeps: [WEB, { label: "s" }] } }, { renderOut: { type: "locate", mode: "grid", substeps: [{ label: "s" }] } }],
    "feedback that is a list": [{ feedback: [{ image: WEB }] }, {}],
    "feedback that is a string": [{ feedback: WEB }, {}],
};
test("two pictures refused for different reasons: the first one's reason is the one given", () => {
    assert.equal(withStepImages({ images: [{ image: LONG }, { image: SVG }] }).refused, "size");
    assert.equal(withStepImages({ images: [{ image: SVG }, { image: LONG }] }).refused, "type");
});

test("`images` with every entry refused is no list at all, not an empty one", () => {
    assert.equal(withStepImages({ images: [{ image: SVG }, { image: WEB }] }).kept.images, undefined);
});

test("a picture slot in a shape no view reads is not kept, on its own or beside a refused picture", () => {
    for (const [what, [given, left]] of Object.entries(UNREADABLE)) {
        const before = JSON.stringify(given);
        const alone = withStepImages({ ...given, token: "t1" });
        assert.deepEqual([JSON.parse(JSON.stringify(alone.kept)), alone.refused], [{ ...left, token: "t1" }, undefined], what);
        const beside = withStepImages({ ...given, image: WEB, token: "t1" });
        assert.deepEqual([JSON.parse(JSON.stringify(beside.kept)), beside.refused], [{ ...left, token: "t1" }, "type"], what);
        assert.equal(JSON.stringify(given), before, `${what}: the step it was given is not changed`);
    }
});

// --- the loop: what the model, the step and a pointer get ---

/** One tool call that answers `answer`, then a reply: the pictures and results the model was sent, the step, the pointers. */
async function looped(answer) {
    const turns = [{ content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js: "1", token: true } }] }, { content: "done", tool_calls: [] }];
    const sent = [], steps = [], results = [], tokenStore = new TokenStore();
    let i = 0;
    const res = await runAgentLoop("x", { tools: [{ name: "exec" }], runHash: "h1", toolTokens: true, tokenStore }, {
        callModel: async () => turns[i++],
        runTool: async () => ({ result: "ok", ...answer }),
        approve: async () => true, autoApprove: () => "readonly",
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, call, result) => { results.push(result); m.push({ role: "tool", tool_call_id: call.id, content: result }); },
        pushToolImages: (m, images) => sent.push(...images.map((x) => x.image)),
        emit: (ev) => { if (ev.tool && !ev.pending) steps.push(ev); },
    });
    return { sent, step: steps.at(-1), result: results[0], tokenStore, res };
}

test("a tool's picture slot in a shape no view reads is dropped from the step, with no line for the model, and the other fields stay", async () => {
    const r = await looped({ feedback: WEB, renderOut: { type: "locate", mode: "grid", model: "m", substeps: { image: WEB } } });
    assert.deepEqual([r.step.feedback, r.step.imageRefused, r.result.includes(stepImageLine("type"))], [undefined, undefined, false]);
    assert.deepEqual(r.step.renderOut, { type: "locate", mode: "grid", model: "m", substeps: [] });
});

test("an `images` that is no list is left out: the run goes on, the model gets no picture and is told", async () => {
    for (const images of [{ image: WEB }, WEB, 5, true]) {
        const { kept, refused } = withStepImages({ images });
        assert.deepEqual([kept.images, refused], [undefined, "type"], JSON.stringify(images));
        const r = await looped({ images });
        assert.deepEqual(r.sent, [], JSON.stringify(images));
        assert.ok(r.result.includes(stepImageLine("type")), r.result);
        assert.equal(has(r.step, WEB), false, JSON.stringify(images));
    }
    assert.equal(withStepImages({ images: null }).refused, undefined, "none is no refused one");
});

test("the model is sent a tool's pictures that pass", async () => {
    const r = await looped({ image: PNG, imageLabel: "a", images: [{ image: GIF, label: "b" }] });
    assert.deepEqual(r.sent, [PNG, GIF]);
    assert.doesNotMatch(r.result, /An image came with this result/);
    assert.equal("imageRefused" in r.step, false);
});

for (const [what, [src, why]] of Object.entries(REFUSED)) test(`${what}: the model is not sent it and its result says so, and neither the step nor a pointer holds it`, async () => {
    const r = await looped({ image: src, images: [{ image: src }], renderOut: { type: "image", src }, feedback: { reason: "r", via: "image", image: src } });
    assert.deepEqual(r.sent, []);
    assert.ok(r.result.includes(stepImageLine(why)), r.result.slice(0, 300));
    assert.equal(r.step.imageRefused, why);
    for (const [where, x] of Object.entries({ step: r.step, result: r.res, pointers: [...r.tokenStore.all?.() ?? []] })) assert.equal(has(x, src), false, where);
});

// --- the views ---

let n = 0;
/** The run's transcript with its one step open, then every image address in the document. */
async function drawn(fields) {
    const h = `stepimg${++n}`, w = await loadSidebarWorld({});
    await w.dispatch(agentStart(h, "look at it", "m"));
    await w.dispatch(agentStep(h, 1, { seq: 1, tool: "peek", arguments: { a: 1 }, result: "the text", ...fields }));
    await w.dispatch(agentResult(h, "done", 1));
    await w.flush();
    w.shadow.querySelector(".row").click();
    await w.flush();
    for (let k = 0; k < 3; k++) {
        for (const head of w.window.document.querySelectorAll(".astep.tool:not(.open) .astep-head, details:not([open]) > summary")) head.click();
        await w.flush();
    }
    const doc = w.window.document;
    return { srcs: [...doc.querySelectorAll("img")].map((i) => i.getAttribute("src")), text: doc.body.textContent, html: doc.body.innerHTML };
}

for (const [shape, make] of Object.entries(SHAPES)) test(`${shape}: the transcript draws a picture that passes; a refused one is no image, and the step says why`, async () => {
    const good = await drawn(make(PNG));
    assert.ok(good.srcs.includes(PNG), "positive control: the opened step draws it");
    assert.ok(!good.text.includes("This step came with an image"), "a step whose picture is drawn has no such line");
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const r = await drawn(make(src));
        assert.deepEqual(r.srcs, [], what);
        assert.ok(r.text.includes(stepImageNote(why)), what);
        assert.ok(!r.html.includes("pictures.test"), what);
    }
});

test("a finished run's card draws an answer's picture only when it passes", async () => {
    const card = async (image) => {
        const h = `stepcard${++n}`, w = await loadSidebarWorld({ sync: { debugMode: "off" } });
        w.window.postMessage = () => {};
        await w.raw({ __mlSidebarSurface: "card" });
        await w.dispatch(agentStart(h, "x", "m"));
        await w.dispatch({ ...agentResult(h, "done", 1), answerMedia: [{ image, label: "chart", selector: "#c", kind: "image", mode: "inline" }] });
        await w.flush();
        return { srcs: [...w.window.document.querySelectorAll("img")].map((i) => i.getAttribute("src")), text: w.window.document.body.textContent };
    };
    assert.deepEqual((await card(PNG)).srcs, [PNG], "positive control");
    for (const [src] of Object.values(REFUSED)) {
        const r = await card(src);
        assert.deepEqual(r.srcs, []);
        assert.match(r.text, /chart/, "the element is still named");
    }
});

test("an answer's <img> whose picture does not pass is shown by its crop, and one that passes by its own picture", async () => {
    const w = loadDomWorld('<img id="pic" alt="a">');
    for (const [own, want] of [[SVG, GIF], [PNG, PNG]]) {
        w.ml._imageToDataUrl = async () => own;
        w.ml.screenshot = async () => GIF;
        const { media } = await w.ml.domTools.find((t) => t.name === "answer").selectAnswer("#pic");
        assert.equal(media[0].image, want);
    }
});

// --- the exports, and a step stored before the check ---

/** A run whose one step is stored with `fields`, read back by this build's reducer. */
function stored(fields) {
    const h = `stepold${++n}`;
    onDebug(agentStart(h, "look at it", "m"));
    onDebug(agentStep(h, 1, { seq: 1, tool: "peek", arguments: { a: 1 }, result: "the text", ...fields }));
    onDebug(agentResult(h, "done", 1));
    return sessionMap.get(h);
}

for (const [shape, make] of Object.entries(SHAPES)) test(`${shape}: every export writes a picture that passes, and only the sentence for a refused one`, () => {
    const good = stored(make(PNG));
    if (shape !== "an image render of the call") {   // no export but the JSON one draws this shape at all
        assert.ok(serializeSession(good).images.length > 0, "positive control: Markdown");
        assert.ok(sessionToHtml(good, "run").includes(`<img src="${PNG}"`), "positive control: HTML");
    }
    assert.ok(JSON.stringify(sessionToJson(good)).includes(PNG), "positive control: JSON");
    for (const [what, [src, why]] of Object.entries(REFUSED)) {
        const s = stored(make(src));
        const { md, images } = serializeSession(s), html = sessionToHtml(s, "run"), json = sessionToJson(s);
        assert.deepEqual(images, [], what);
        assert.doesNotMatch(md, /!\[|<img|pictures\.test/, what);
        assert.doesNotMatch(html, /<img|pictures\.test/, what);
        assert.equal(has(json, src), false, what);
        assert.ok(md.includes(stepImageNote(why)) && html.includes(stepImageNote(why)), what);
        assert.equal(json.session.steps[0].imageRefused, why, what);
        assert.equal(json.session.steps[0].result, "the text", "the text is still there");
    }
});

test("UPGRADE: a stored step's other fields read as before when its picture is left out", () => {
    const look = sessionToJson(stored(SHAPES["a look"](WEB))).session.steps[0];
    assert.deepEqual(look.renderOut, { type: "look", model: "m", output: "a red square" });
    const cell = sessionToJson(stored(SHAPES["a cell's returned image"](SVG))).session.steps[0];
    assert.deepEqual(cell.renderOut, { type: "python-out", stdout: "kept" });
    const none = sessionToJson(stored({ renderOut: { type: "code", text: "1" } })).session.steps[0];
    assert.deepEqual([none.renderOut, "imageRefused" in none], [{ type: "code", text: "1" }, false]);
});

test("the reason stays on the row when a later event of the same call carries no picture", () => {
    const h = `stepmerge${++n}`;
    onDebug(agentStart(h, "x", "m"));
    onDebug(agentStep(h, 1, { seq: 1, tool: "peek", arguments: {}, pending: true, renderIn: { type: "image", src: WEB } }));
    onDebug(agentStep(h, 1, { seq: 1, tool: "peek", arguments: {}, result: "Denied by the user." }));
    assert.equal(sessionMap.get(h).steps[0].imageRefused, "type");
    onDebug(agentStep(h, 2, { seq: 2, tool: "peek", arguments: {}, result: "ok", imageRefused: "<b>x</b>" }));
    assert.equal("imageRefused" in sessionMap.get(h).steps[1], false, "a reason that is neither of the two is not kept");
});

for (const why of ["type", "size"]) test(`a live step that comes with no picture and the reason "${why}" keeps the reason on its row`, () => {
    const h = `stepreason${++n}`;
    onDebug(agentStart(h, "x", "m"));
    onDebug(agentStep(h, 1, { seq: 1, tool: "peek", arguments: {}, result: "ok", imageRefused: why }));
    const row = sessionMap.get(h).steps[0];
    assert.equal(row.imageRefused, why);
    assert.equal(sessionToJson(sessionMap.get(h)).session.steps[0].imageRefused, why, "and the export says it");
});

test("UPGRADE: an export written before this still validates, and so does one whose look has no picture", () => {
    const exported = (src) => sessionToJson({ ...stored(SHAPES["a look"](src)), agentConfig: undefined });
    const before = exported(PNG);
    before.session.steps[0].renderOut.image = SVG;   // what an earlier export may hold
    assert.equal("imageRefused" in before.session.steps[0], false);
    assert.deepEqual(validate(before, buildSchema()), []);
    const now = exported(SVG);
    assert.deepEqual(["image" in now.session.steps[0].renderOut, now.session.steps[0].imageRefused], [false, "type"]);
    assert.deepEqual(validate(now, buildSchema()), []);
});

// --- the two sentences ---

test("the model's line and the person's note name the formats the check reads, are one line with single spaces, and hold only our words", () => {
    const because = { type: `it is not a ${drawnFormats()}`, size: "it is too large" };
    for (const why of ["type", "size"]) {
        assert.equal(stepImageLine(why), `[An image came with this result. You were not given it: ${because[why]}.]`);
        assert.equal(stepImageNote(why), `This step came with an image that is not shown: ${because[why]}.`);
        for (const text of [stepImageLine(why), stepImageNote(why)]) assert.doesNotMatch(text, / {2}|\n/);
    }
    assert.equal(drawnFormats(), "PNG, JPEG, GIF or WebP");
});
