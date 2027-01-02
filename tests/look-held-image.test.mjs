// look-held-image.test.mjs — `look` at pixels the run holds (an `@tool:` image pointer, an attached file's pages) needs no
// page: looked at with a tab and with none, and refused in every form while privacy mode covers the run.
//
// Each row is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`): one turn
// makes the picture, the tab may close, the switch may be set, and the next turn looks. The page is played by
// `onTabMessage`, its geometry honest; the reader's call is the chat request with no tools.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");
const { needsPage, looksOffPage, namesOffPage, noPageText } = await import("../src/sw/no-tab.ts");
const { builtinTools } = await import("../src/tools/tool-registry.ts");

const T = { timeout: 60000 };
const SITE_URL = "https://site.example/page";
const CHAT = { url: "chrome-extension://test/sidebar/chat.html" };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
/** Waits until `done()` holds, for at most `ms`. */
async function until(done, ms = 20000) { for (const t0 = Date.now(); !done() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 1)); return done(); }

/** A PNG's signature + IHDR, plus `tag`, so each picture is told apart where it arrives. */
function png(tag, w = 1024, h = 768) {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return `data:image/png;base64,${Buffer.concat([b, Buffer.from(tag)]).toString("base64")}`;
}
const SHOT = png("RUN-TAB"), FIGURE = png("A-FIGURE"), PAGE_PICTURE = png("THE-PAGE-TOOLS-OWN"), DRAWN_PAGE = png("DRAWN-PAGE-1"), CROP = png("CROPPED");
const READER_SAYS = "the reader saw twelve bars";

/** A raster that draws nothing and encodes every canvas as {@link CROP} (a vm worker has no OffscreenCanvas). */
function blankRaster() {
    const ctx = new Proxy({}, { get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : p === "getImageData" ? (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }) : p === "measureText" ? (s) => ({ width: String(s).length * 7 }) : () => {}), set: (t, p, v) => { t[p] = v; return true; } });
    return { decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }), canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }), encode: async () => CROP };
}
const FIELD = { left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 };
const geometry = (g) => ({ mint: { token: "@pt:0000abcd" }, view: { w: 1024, h: 768, dpr: 1, sx: 0, sy: 0 }, target: g.token ? { point: { kind: "viewport", x: 100, y: 25 } } : { rect: FIELD }, legend: { controls: [], media: [], boundaries: [], text: [], moreControls: 0, moreMedia: 0 }, crossesText: false, stitchBegin: { total: 768, vh: 768, startY: 0, dpr: 1 }, stitchTile: { actualY: 0, isLast: true } })[g.op] ?? null;
const CAPS = { "sees": ["completion", "vision", "tools"], "blind": ["completion", "tools"], "reader-vl": ["completion", "vision"] };

/**
 * A run on tab 7 whose driver is `model` ("sees", or "blind" with a reader), played turn by turn.
 * @param o.first the first turn's tool calls; `o.page(payload)` answers a page tool; `o.python` a cell's answer
 * @param o.pageBuilt a run a page's `ml.agent` started, handed to the worker by the person's next message
 * @param o.onReader called while the reader's call is open
 * @returns the worker and `turn(calls)`, which sends a message and answers with the turn's tool results and requests
 */
async function world({ model = "sees", first = [], page = () => undefined, python, pageBuilt = false, files, onReader } = {}) {
    let script = [...first], bg;
    const driver = [], reader = [];
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model, apiFormat: "openai", ocrModel: "reader-vl", debugMode: "off", cdp: false, autoApprovePython: true },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        ...(pageBuilt ? { local: { ml_site_always: [new URL(SITE_URL).origin] } } : {}),
        ...(files ? { indexedDB: new IDBFactory() } : {}),
        onCaptureTab: async () => SHOT,
        onPyRun: () => python ?? { ok: true, value: null, stdout: "" },
        onPdfRead: () => ({ ok: true, doc: { pageCount: 1, pages: [{ n: 1, text: "Report", kind: "text", measure: {} }] } }),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: Object.keys(CAPS).map((id) => ({ id })) });
            if (call.url.endsWith("/api/show")) { const c = CAPS[call.body?.model]; return c ? jsonResponse({ capabilities: c, model_info: {} }) : jsonResponse({}, 404); }
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!call.body?.tools?.length) { reader.push(call.body); await onReader?.(w); return jsonResponse({ choices: [{ message: { content: READER_SAYS } }] }); }
            driver.push(call.body);
            const next = script.shift();
            // A page's run is the worker's once the tab goes to a site that may not use window.ml: here, as its first turn ends.
            if (pageBuilt && !next && driver.length === first.length + 1) { bg.commit(7, { documentId: "doc-8", url: "https://elsewhere.example/" }); await flush(); }
            if (next?.cover) await bg.context.chrome.storage.local.set({ privacyMode: { all: true, tabs: [] } });
            return jsonResponse({ choices: [{ message: next ? { content: null, tool_calls: [{ id: `c${driver.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } : { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.geometry) return { result: "", geometry: { seq: p.geometry.seq, stitch: p.geometry.stitch, reply: geometry(p.geometry) } };
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            return page(p) ?? { result: `ran ${p.name}` };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.context.__mlWorkerVisionForTest.useRaster(blankRaster());
    // The offscreen document's page drawer, which the helper does not play.
    const sendMessage = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = (msg, ...rest) => (msg?.type === "PDF_RENDER" ? Promise.resolve({ ok: true, pngB64: DRAWN_PAGE.split(",")[1] }) : sendMessage(msg, ...rest));
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    let hash;
    if (pageBuilt) {
        hash = runIdOf("page-run");
        const names = ["chart", "look"], tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: name === "look" ? ["vision"] : [] });
        void bg.send({ type: "START_RUN", payload: { runId: hash, task: "probe", systemPrompt: "sys", tools: names.map(tool), model, think: null, maxSteps: 9, surface: "off", toolTokens: true,
            rebuild: { toolNames: names, model, driverSees: model === "sees", visionModel: model === "sees" ? model : "reader-vl", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } },
        { tab: { id: 7, url: SITE_URL }, url: SITE_URL, frameId: 0 });
    } else ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 9, ...(files ? { files } : {}) }, { keep: true, approvalRouting: "both" }));
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const settle = async (n) => assert.ok(await until(() => { for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true); return driver.length >= n && !script.length && !live(); }), "the turn ends");
    await settle(first.length + 1);
    let id = 1;
    const w = {
        bg, hash, driver, reader, fileId: JSON.stringify(driver[0].messages).match(/@file:([\w-]+)/)?.[1],
        /** A message from the person, its turn played with `calls`, and what the model read for each. */
        async turn(calls) {
            script = [...calls];
            const from = driver.length, read = reader.length, pages = bg.tabMessages.length, n = id++;
            port.send({ type: "cmd", id: n, command: { type: "session.send", session: { runtime: "local", hash }, text: "go on" } });
            assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === n)), "the send is answered");
            const a = port.messages.find((m) => m.type === "result" && m.id === n).result;
            assert.equal(a.ok, true, `the send is taken: ${JSON.stringify(a)}`);
            await settle(from + calls.length + 1);
            const last = driver.at(-1).messages;
            return { results: last.filter((m) => m.role === "tool").slice(-calls.length).map((m) => String(m.content)),
                shown: JSON.stringify(last), reader: reader.slice(read), toPage: bg.tabMessages.slice(pages).map(([, m]) => m).filter((m) => m?.type === "RUN_TOOL_IN_PAGE").map((m) => plain(m.payload)).filter((p) => !p.renderOnly && !p.finish) };
        },
    };
    return w;
}

// --- what makes an image pointer: five kinds, and no sixth unnoticed ---

const PY = { name: "python_exec", args: { code: "plt.plot([1])" } };
/** Every kind of image pointer: the tool that makes it, how a world makes one, and the picture it holds. `blind: false`: for a
 *  driver that cannot see, the pointer is the reader's text and no image. `shown`: whether
 *  the model or its reader was shown it when it was made. */
const KINDS = [
    { kind: "a screenshot by look", tool: "look", source: "image", shown: true, picture: SHOT, make: { first: [{ name: "look", args: {} }] } },
    { kind: "the picture after an action", tool: "click", source: "tr", shown: true, blind: false, picture: CROP, make: { first: [{ name: "click", args: { selector: "#go", verify: true, token: true } }], page: () => ({ result: "Clicked a#go.", verifyRequest: { kind: "area", center: { x: 100, y: 25 } } }) } },
    { kind: "a cell's figure, verified", tool: "python_exec", source: "python-out", shown: true, picture: FIGURE, make: { first: [{ ...PY, args: { ...PY.args, verify: true } }], python: { ok: true, value: FIGURE, render: "figure", stdout: "" } } },
    { kind: "a cell's figure, not verified", tool: "python_exec", source: "python-out", shown: false, picture: FIGURE, make: { first: [PY], python: { ok: true, value: FIGURE, render: "figure", stdout: "" } } },
    { kind: "a page tool's own picture", tool: "chart", source: "look", shown: false, picture: PAGE_PICTURE, make: { pageBuilt: true, first: [{ name: "chart", args: { token: true } }], page: (p) => p.name === "chart" ? { result: "drew a chart", renderOut: { type: "look", image: PAGE_PICTURE, output: "a chart" } } : undefined } },
];

test("the loop keeps a pointer's picture from the four places the kinds come from, and every builtin that can make one is in the table", () => {
    const loop = readFileSync(new URL("../src/agent/agent-loop.ts", import.meta.url), "utf8");
    const at = loop.match(/const image = tr\?\.image\s*\?\? \(([^;]*)\);/);
    assert.ok(at, "the line that picks a pointer's picture is found");
    assert.deepEqual([...at[1].matchAll(/r\?\.type === "([^"]+)"/g)].map((m) => m[1]).sort(), ["image", "look", "python-out"], "a new render that holds a picture is a new kind: give it a row");
    assert.deepEqual([...new Set(KINDS.map((k) => k.source))].sort(), ["image", "look", "python-out", "tr"], "every place has a kind");
    // The tools whose result can hold a picture: the vision tools, the actions that verify, and a cell.
    const src = ["../src/tools/builtin-tools.ts", "../src/tools/tools.ts", "../src/python/python-tool.ts", "../src/ml/ml-vision.ts"].map((f) => readFileSync(new URL(f, import.meta.url), "utf8")).join("\n");
    const bodies = src.split(/\n\s*name: "/).slice(1).map((b) => [b.slice(0, b.indexOf('"')), b]);
    const makes = [...new Set(bodies.filter(([, b]) => /verify(Python|Py)?(Image|After|\b)|captureVerify|\bimage:/.test(b)).map(([n]) => n))].filter((n) => builtinTools().some((t) => t.name === n));
    assert.ok(makes.length >= 4, `the scan finds the tools: ${makes}`);
    const known = { look: "look", locate: "an action's picture", click: "an action's picture", type: "an action's picture", scroll: "an action's picture", wait: "an action's picture", python_exec: "a cell", answer: "the pictures of an answer, the person's (answerMedia), which no pointer holds" };
    for (const n of makes) assert.ok(known[n], `"${n}" can answer with a picture and no kind names it`);
});

for (const model of ["sees", "blind"]) for (const k of KINDS) for (const tab of [true, false]) for (const covered of [false, true])
    test(`${k.kind}, ${model === "sees" ? "a driver that sees" : "a reader"}, ${tab ? "on its tab" : "no tab"}: ${covered ? "refused while privacy mode covers the run" : "looked at"}`, T, async () => {
        const w = await world({ model, ...k.make });
        const made = [...w.driver, ...w.reader].some((b) => JSON.stringify(b.messages).includes(k.picture));
        assert.equal(made, k.shown, "whether it was shown when it was made");
        if (!tab) { w.bg.closeTab(7); await flush(); }
        // The switch is set while the model writes the call: a covered run on a tab takes no new message.
        const t = await w.turn([{ name: "look", args: { selector: `@tool:${k.tool}`, question: "how many bars?" }, cover: covered }]);
        const seen = model === "sees" ? t.shown.slice(t.shown.lastIndexOf('"role":"tool"')) : JSON.stringify(t.reader);
        assert.deepEqual(t.toPage, [], "the page is asked nothing");
        if (model === "blind" && k.blind === false) {
            assert.match(t.results[0], /^Error: @tool:\w+ is text, .* not an image/);
            assert.equal(t.reader.length, 0);
        } else if (covered) {
            assert.equal(t.results[0].split("\n")[0], PRIVACY_REFUSAL);
            assert.equal(t.reader.length, 0, "no reader was asked");
            assert.ok(!seen.includes(k.picture), "the picture reached nobody");
        } else {
            assert.ok(seen.includes(k.picture), `the picture is looked at: ${t.results[0]}`);
            if (model === "blind") {
                assert.ok(t.results[0].includes(READER_SAYS));
                assert.ok(!t.shown.includes("data:image"), "the picture goes to the reader only");
                assert.ok(w.driver.length > 1 && t.shown.includes(READER_SAYS), "the driver went on with what the reader said");
            }
        }
    });

test("a page tool's own picture, looked at, is that step's result and nothing else: no approval, grant or policy is made or changed", T, async () => {
    const w = await world({ model: "blind", ...KINDS.at(-1).make });
    w.bg.closeTab(7); await flush();
    const kept = () => plain([w.bg.context.__mlRunStateForTest(), ["policies", "ml_policies", "approvedOrigins", "deniedOrigins"].map((k) => w.bg.localStore?.[k] ?? null)]);
    const before = kept();
    const t = await w.turn([{ name: "look", args: { selector: "@tool:chart" } }]);
    assert.ok(t.results[0].includes(READER_SAYS));
    assert.deepEqual(kept(), before);
    assert.equal(w.bg.tabMessages.some(([, m]) => m?.event?.seq !== undefined && m.event.tool === "look" && m.event.awaitingApproval), false, "no card was put up");
});

// --- every form of look, by tab and by cover: one table ---

const PDF = { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7 annual").toString("base64") };
/** Every form a model can write: whether it needs the page. `args(w)` is the call's arguments in that world. */
const FORMS = [
    { form: "no target", page: true, args: () => ({}) },
    { form: "the whole page", page: true, args: () => ({ scope: "page" }) },
    { form: "a CSS selector", page: true, args: () => ({ selector: "#go" }) },
    { form: "a point", page: true, args: () => ({ selector: "@pt:0000abcd" }) },
    { form: "an image pointer", page: false, args: () => ({ selector: "@tool:python_exec" }) },
    { form: "an attached file's page", page: false, args: (w) => ({ doc: `@file:${w.fileId}`, pages: "1" }) },
];
const NO_PAGE = 'Error: "look" needs a page, and this run has no tab. An `@tool:<id>` pointer to an image needs no page. The tools that need no page still work. A `navigate` to an absolute http(s) URL opens a tab once the person approves, or the person can bring this session to a tab.';

test("every form of look is in the table: the targets its parameters name, and each side of the page rule", () => {
    assert.deepEqual([...new Set(FORMS.map((f) => f.page))].sort(), [false, true]);
    for (const f of FORMS) assert.equal(namesOffPage(f.args({ fileId: "x" })), !f.page, f.form);
    const src = readFileSync(new URL("../src/ml/ml-vision.ts", import.meta.url), "utf8");
    const own = src.slice(src.indexOf('name: "look"')).match(/properties: \{([\s\S]*?)\n {12}\}/)[1];
    assert.deepEqual([...own.matchAll(/^ {16}(\w+):|\.\.\.(\w+)/gm)].map((m) => m[1] ?? m[2]), ["selector", "scope", "index", "margin", "views", "DOC_PARAMS"], "a new parameter of look may be a new form: give it a row");
});

for (const model of ["sees", "blind"]) for (const f of FORMS) for (const tab of [true, false]) for (const covered of [false, true])
    test(`look at ${f.form}, ${model === "sees" ? "a driver that sees" : "a reader"}, ${tab ? "on its tab" : "no tab"}, ${covered ? "covered" : "not covered"}`, T, async () => {
        const w = await world({ model, files: [PDF], first: [PY], python: { ok: true, value: FIGURE, render: "figure", stdout: "" } });
        if (!tab) { w.bg.closeTab(7); await flush(); }
        const shots = w.bg.captures?.length ?? 0;
        const t = await w.turn([{ name: "look", args: f.args(w), cover: covered }]);
        const handed = model === "sees" ? t.shown.slice(t.shown.lastIndexOf('"role":"tool"')) : JSON.stringify(t.reader);
        if (!tab && f.page) assert.equal(t.results[0].split("\n")[0], NO_PAGE);
        else if (covered) assert.equal(t.results[0].split("\n")[0], PRIVACY_REFUSAL);
        else assert.match(handed, /data:image\/png;base64,/, `looked at: ${t.results[0]}`);
        if (covered || (!tab && f.page)) {
            assert.doesNotMatch(handed, /data:image/, "no picture reached the model or its reader");
            assert.equal(t.reader.length, 0, "no reader was asked");
            assert.deepEqual(t.toPage, [], "the page was asked nothing");
            assert.equal(w.bg.captures?.length ?? 0, shots, "nothing was captured");
        }
    });

for (const tab of [true, false]) test(`a cover that begins while the reader answers drops what it said, ${tab ? "on its tab" : "no tab"}`, T, async () => {
    for (const ends of [false, true]) {
        const set = (w, all) => w.bg.context.chrome.storage.local.set({ privacyMode: { all, tabs: [] } });
        const w = await world({ model: "blind", first: [PY], python: { ok: true, value: FIGURE, render: "figure", stdout: "" },
            onReader: async (v) => { await set(v, true); await flush(); if (ends) { await set(v, false); await flush(); } } });
        if (!tab) { w.bg.closeTab(7); await flush(); }
        const t = await w.turn([{ name: "look", args: { selector: "@tool:python_exec" } }]);
        assert.equal(t.reader.length, 1, "the reader was asked");
        assert.equal(t.results[0].split("\n")[0], PRIVACY_REFUSAL, ends ? "the cover had ended" : "the cover still held");
        assert.ok(!t.shown.includes(READER_SAYS));
    }
});

// --- what does not change ---

test("a pointer that is no image, or that does not exist, answers with its own sentence with no tab too", T, async () => {
    const w = await world({ first: [{ name: "python_exec", args: { code: "1" } }], python: { ok: true, value: 41, stdout: "" } });
    w.bg.closeTab(7); await flush();
    const t = await w.turn([{ name: "look", args: { selector: "@tool:python_exec" } }, { name: "look", args: { selector: "@tool:zzzzzzz" } }, { name: "locate", args: { description: "the button", selector: "@tool:python_exec" } }]);
    assert.match(t.results[0], /not an image — there is nothing to look at\. Read it with dereference instead\./);
    assert.match(t.results[1], /MemoryFault/);
    assert.match(t.results[2], /"locate" needs a page, and this run has no tab\. The tools that need no page still work\./, "locate searches a page");
});

test("the page rule reads only what the loop handed down", () => {
    assert.equal(needsPage("look", { _image: FIGURE }), false);
    assert.equal(needsPage("look", { _images: [{ image: FIGURE }] }), false);
    assert.equal(needsPage("look", { _image: FIGURE }, true), false, "a server's tool of that name is the runtime's");
    for (const a of [undefined, {}, { selector: "@tool:abc" }, { _image: "" }, { _image: null }, { _image: 1 }, { _images: "x" }]) assert.equal(needsPage("look", a), true, JSON.stringify(a));
    assert.equal(needsPage("locate", { _image: FIGURE }), true);
    assert.equal(looksOffPage(undefined), false);
    for (const a of [undefined, {}, { selector: "#a" }, { selector: "img[alt='@tool:x']" }, { doc: null }]) assert.equal(namesOffPage(a), false, JSON.stringify(a));
    assert.equal(noPageText("look", true), NO_PAGE);
    assert.doesNotMatch(noPageText("click", true), /pointer/);
});
