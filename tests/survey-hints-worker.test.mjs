// survey-hints-worker.test.mjs — the DOM legend of a `look` or `locate` the worker runs (worker-look.ts, worker-locate.ts)
// words its hint from the run's offer (slice 1b of docs/spec/FUNCTION_SURFACE.md): with `findByText` not offered it does
// not name it, and with every tool offered it reads as on main, byte for byte. First the worker's own calls with the
// run's offer handed in; then whole runs, where the run host hands its offer to them.
//
// The harness is tests/worker-vision-host.test.mjs's: the built worker in node:vm, the page answering geometry from its
// real page geometry over a jsdom document.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { pageGeometry, answerGeometry } from "../src/dom/page-geometry.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const LACKS = (n) => n !== "findByText";
const LEGEND_LACKING = "DOM in view (use these selectors with click/type, or in exec):";
const LEGEND_ALL = "DOM in view (use these selectors with click/type/findByText):";
const SAVE = { left: 300, top: 200, width: 120, height: 40 };
const DEL = { left: 500, top: 200, width: 120, height: 40 };
const rect = (r) => ({ ...r, right: r.left + r.width, bottom: r.top + r.height });

/** A PNG's first 24 bytes (signature + IHDR) for a `w`×`h` image: enough for the worker to read its size. */
function png(w, h) {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return `data:image/png;base64,${b.toString("base64")}`;
}

/** A Raster with no pixels (a vm worker has no OffscreenCanvas). */
function blankRaster() {
    let n = 0;
    const ctx = new Proxy({}, { get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : p === "getImageData" ? (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }) : p === "measureText" ? (s) => ({ width: String(s).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }) : () => {}), set: (t, p, v) => { t[p] = v; return true; } });
    return { decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }), canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }), encode: async () => `data:image/png;base64,RASTER${++n}` };
}

/** A jsdom page with a Save and a Delete button on the globals the page geometry reads, for `fn`. */
async function onPage(fn) {
    const dom = new JSDOM(`<!doctype html><html><body><button id="save">Save</button><button id="del">Delete</button></body></html>`, { pretendToBeVisual: true });
    const win = dom.window, doc = win.document;
    const placed = [];
    for (const [sel, r] of [["#save", SAVE], ["#del", DEL]]) {
        const el = doc.querySelector(sel);
        el.getBoundingClientRect = () => ({ ...rect(r), x: r.left, y: r.top, toJSON() {} });
        el.getClientRects = () => [el.getBoundingClientRect()];
        placed.push(el);
    }
    doc.elementFromPoint = (x, y) => placed.find((el) => { const r = el.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; }) || doc.body;
    doc.elementsFromPoint = (x, y) => [doc.elementFromPoint(x, y)];
    Object.defineProperty(doc.documentElement, "scrollHeight", { value: 2000, configurable: true });
    win.scrollTo = () => {};
    const globals = { window: win, document: doc, getComputedStyle: win.getComputedStyle.bind(win), Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node, ShadowRoot: win.ShadowRoot, NodeFilter: win.NodeFilter, HTMLIFrameElement: win.HTMLIFrameElement, HTMLImageElement: win.HTMLImageElement, CSS: win.CSS, location: win.location };
    const before = Object.fromEntries(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    try { return await fn(); }
    finally {
        for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
        win.close();
    }
}

/** The page answering a worker's geometry question from its real page geometry, or undefined for any other message. */
async function geometryAnswer(geo, msg) {
    if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
    if (msg.type !== "RUN_TOOL_IN_PAGE" || !msg.payload?.geometry) return undefined;
    const a = await answerGeometry(geo, JSON.parse(JSON.stringify(msg.payload.geometry)));
    return JSON.parse(JSON.stringify(a ? { result: "", geometry: a } : { result: "Error: unknown op" }));
}

const sq = (v) => Math.round(v * 1000 / 1024);
/** A model that answers each prompt by its kind: a grounding box around Save, else a description. */
const reply = (prompt) => (prompt.startsWith("Locate") ? `${sq(305)},${sq(205)},${sq(415)},${sq(235)}` : "A blue Save button.");
const promptIn = (body) => { const m = body.messages.at(-1); return typeof m.content === "string" ? m.content : m.content.filter((p) => p.type === "text").map((p) => p.text).join("\n"); };

/** The built worker with run-1's tab 3 on document doc-3, its model answering by `reply`. */
function world() {
    const geo = pageGeometry();
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", cdp: false },
        openTabs: [{ id: 3, windowId: 1, active: true, url: "https://site.example/" }],
        onCaptureTab: async () => png(1024, 768),
        onFetch: (c) => jsonResponse({ model: "reader-vl", choices: [{ message: { content: c.body?.messages ? reply(promptIn(c.body)) : "" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }),
        onTabMessage: async (_t, msg) => geometryAnswer(geo, msg),
    });
    const wv = bg.context.__mlWorkerVisionForTest;
    wv.seedRun("run-1", 3);
    return { wv };
}

// --- the worker's look and locate, handed the run's offer ---

const NATIVE = { driverSees: true, visionModel: "vlm-driver" };
const READER = { driverSees: false, visionModel: "reader-vl" };
const GROUND = { driverSees: false, visionModel: "reader-vl", groundingModel: "ground-vl", groundingRange: 1000 };
const CALLS = [
    { what: "worker look, native vision", call: (wv, vision) => wv.workerLook("run-1", 3, "doc-3", {}, { ...NATIVE, ...vision }, () => "https://site.example/", { raster: blankRaster() }) },
    { what: "worker look, a reader", call: (wv, vision) => wv.workerLook("run-1", 3, "doc-3", { selector: "#save" }, { ...READER, ...vision }, () => "https://site.example/", { raster: blankRaster() }) },
    { what: "worker locate", call: (wv, vision) => wv.workerLocate("run-1", 3, "doc-3", { description: "a blue button labelled Save", strategy: "grounding", verify: true }, { ...GROUND, ...vision }, () => "https://site.example/", { raster: blankRaster() }) },
];

test("the worker's look and locate: findByText not offered → the legend does not name it; every tool offered → the legend main gives, byte for byte", T, async () => {
    await onPage(async () => {
        for (const c of CALLS) {
            const lacking = (await c.call(world().wv, { hasTool: LACKS })).result;
            assert.ok(lacking.includes(LEGEND_LACKING), `${c.what}, findByText not offered: ${JSON.stringify(lacking)}`);
            assert.doesNotMatch(lacking, /findByText/, `${c.what} names a tool the run lacks`);
            // Main hands these calls no offer: the text they give with none is main's, and the full offer gives it too.
            const main = (await c.call(world().wv, {})).result;
            const full = (await c.call(world().wv, { hasTool: () => true })).result;
            assert.ok(main.includes(LEGEND_ALL), `${c.what}, as on main: ${JSON.stringify(main)}`);
            assert.equal(full.replace(/@pt:[0-9a-z]+/g, "@pt:…"), main.replace(/@pt:[0-9a-z]+/g, "@pt:…"), `${c.what}: every tool offered reads as main`);
        }
    });
    assert.equal(CALLS.length, 3);
});

test("worker look with native vision and every tool offered gives main's text, literally", T, async () => {
    await onPage(async () => {
        const env = await CALLS[0].call(world().wv, { hasTool: () => true });
        assert.equal(env.result, "Screenshot of the viewport captured — shown to you in the next message.\n\nDOM in view (use these selectors with click/type/findByText):\n• controls: «Save» `#save` · «Delete» `#del`");
    });
});

// --- whole runs: the run host hands its offer to the worker's look ---

/**
 * A run the worker builds on tab 7 with a driver that sees and a grounding model, `functionSurface` as given, whose model
 * makes `call` once.
 * @returns the text of the call's tool result the model was sent, and the tools it was offered
 */
async function lookRun(functionSurface, call = { name: "look", args: {} }) {
    const geo = pageGeometry();
    const bodies = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "vlm-driver", apiFormat: "openai", ocrModel: "", groundingEnabled: true, groundingModel: "ground-vl", debugMode: "off", cdp: false, autoApproveReadonly: true, functionSurface },
        openTabs: [{ id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" }],
        onCaptureTab: async () => png(1024, 768),
        onFetch: async (c) => {
            if (c.url.endsWith("/api/show")) return ["vlm-driver", "ground-vl"].includes(c.body?.model) ? jsonResponse({ capabilities: ["completion", "vision", "tools"], model_info: {} }) : jsonResponse({}, 404);
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: ["vlm-driver", "ground-vl"].map((id) => ({ id })) });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            // A sub-call (the grounding model's box) carries no tools; the driver's turns do.
            if (!(Array.isArray(c.body?.tools) && c.body.tools.length)) return jsonResponse({ model: "ground-vl", choices: [{ message: { content: reply(promptIn(c.body)) } }], usage: { prompt_tokens: 10, completion_tokens: 1 } });
            bodies.push(c.body);
            return bodies.length === 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: "tool_calls" }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            const g = await geometryAnswer(geo, msg);
            if (g !== undefined) return g;
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry || msg.payload.finish ? { result: "" } : { result: `ran ${msg.payload.name}` };
        },
    });
    bg.context.__mlWorkerVisionForTest.useRaster(blankRaster());
    bg.commit?.(7, { documentId: "doc-7", url: "https://site.example/page" });
    await bg.context.__mlStartUserRunForTest(7, { task: "look", surface: "hud", maxSteps: 5 }, { approvalRouting: "both" });
    for (let i = 0; i < 4000 && bodies.length < 2; i++) await new Promise((r) => setTimeout(r, 2));
    const offered = (bodies[0]?.tools ?? []).map((t) => t.function?.name ?? t.name);
    const result = (bodies[1]?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    return { offered, result };
}

test("a run with the switch on: its worker look's legend does not name findByText, which it is not offered", T, async () => {
    await onPage(async () => {
        const { offered, result } = await lookRun(true);
        assert.ok(offered.includes("look") && offered.includes("exec") && !offered.includes("findByText"), `the offer: ${offered}`);
        assert.ok(result.includes(LEGEND_LACKING), `the look's result: ${JSON.stringify(result)}`);
        assert.doesNotMatch(result, /findByText/);
    });
});

test("a run with the switch off reads the legend it reads on main", T, async () => {
    await onPage(async () => {
        const { offered, result } = await lookRun(false);
        assert.ok(offered.includes("findByText"), `the offer: ${offered}`);
        assert.ok(result.includes(`${LEGEND_ALL}\n• controls: «Save» \`#save\` · «Delete» \`#del\``), `the look's result: ${JSON.stringify(result)}`);
    });
});

test("a run with the switch on: its worker locate's legend does not name findByText; with it off, the legend main gives", T, async () => {
    const locate = { name: "locate", args: { description: "a blue button labelled Save", strategy: "grounding", verify: true } };
    await onPage(async () => {
        const on = await lookRun(true, locate);
        assert.ok(on.offered.includes("locate") && !on.offered.includes("findByText"), `the offer: ${on.offered}`);
        assert.ok(on.result.includes(LEGEND_LACKING), `the locate's result: ${JSON.stringify(on.result)}`);
        assert.doesNotMatch(on.result, /findByText/);
        const off = await lookRun(false, locate);
        assert.ok(off.result.includes(LEGEND_ALL), `the locate's result, switch off: ${JSON.stringify(off.result)}`);
    });
});
