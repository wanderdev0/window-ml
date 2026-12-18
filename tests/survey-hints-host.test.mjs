// survey-hints-host.test.mjs — the run host's own notes that name a survey tool (sw-run-host.ts, slice 1b of
// docs/spec/FUNCTION_SURFACE.md) read the run's offer: the worker's verify after an action, the note after a call the page
// navigated away from (`afterNav`), and the note after a navigation that did not load (`where`). Each is run through a
// whole run the worker builds, with the switch on (findByText and pageInfo not offered) and off (today's text).
//
// The harness is tests/review-verify.test.mjs's: the built worker in node:vm, the page played by `onTabMessage`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 40000 };
const SITE_URL = "https://site.example/page";
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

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
    const ctx = new Proxy({}, { get: (t, p) => (p in t ? t[p] : typeof p === "symbol" ? undefined : p === "getImageData" ? (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }) : p === "measureText" ? (s) => ({ width: String(s).length * 7 }) : () => {}), set: (t, p, v) => { t[p] = v; return true; } });
    return { decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }), canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }), encode: async () => `data:image/png;base64,CROP${++n}` };
}

/** The page's answers to the worker's geometry questions: a viewport, a point, and a legend naming one control. */
function geometry(g) {
    switch (g.op) {
        case "view": return { w: 1024, h: 768, dpr: 1, sx: 0, sy: 0 };
        case "mint": return { token: "@pt:0000abcd" };
        case "target": return { point: { x: 360, y: 220 } };
        case "legend": return { controls: [{ name: "Save", role: "button", selector: "#save" }], media: [], boundaries: [], text: [], moreControls: 0, moreMedia: 0 };
        case "crossesText": return false;
        default: return null;
    }
}

/**
 * A run the worker builds on tab 7 with a driver that sees, `functionSurface` as given, its model making `calls` in turn.
 * `page(payload, bg)` answers each tool call the page is sent (undefined: "ran <name>"); `tab` adds to the tab's fields;
 * `geo` answers the worker's geometry questions.
 * @returns the tools the model was first offered, and the text of every tool result it was sent
 */
async function hostRun({ functionSurface, calls, page = () => undefined, tab = {}, geo = geometry }) {
    const bodies = [];
    let bg;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "vlm-driver", apiFormat: "openai", ocrModel: "", debugMode: "off", cdp: false, autoApproveReadonly: true, functionSurface },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site", ...tab }],
        onCaptureTab: async () => png(1024, 768),
        onDebuggerCommand: (m) => (m === "Page.captureScreenshot" ? { data: png(1024, 768).split(",")[1] } : undefined),
        onFetch: async (c) => {
            if (c.url.endsWith("/api/show")) return c.body?.model === "vlm-driver" ? jsonResponse({ capabilities: ["completion", "vision", "tools"], model_info: {} }) : jsonResponse({}, 404);
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (!(Array.isArray(c.body?.tools) && c.body.tools.length)) return jsonResponse({ choices: [{ message: { content: "A menu opened." } }] });
            bodies.push(c.body);
            const next = calls[bodies.length - 1];
            return next ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: "tool_calls" }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.geometry) return { result: "", geometry: { seq: p.geometry.seq, reply: geo(p.geometry) } };
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry) return { result: "" };
            const r = await page(p, bg);
            return r !== undefined ? r : { result: `ran ${p.name}` };
        },
    });
    bg.context.__mlWorkerVisionForTest.useRaster(blankRaster());
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    await bg.context.__mlStartUserRunForTest(7, { task: "do it", surface: "hud", maxSteps: 10 }, { approvalRouting: "both" });
    for (let i = 0; i < 9000 && bodies.length <= calls.length; i++) {
        for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
        await new Promise((r) => setTimeout(r, 2));
    }
    const offered = (bodies[0]?.tools ?? []).map((t) => t.function?.name ?? t.name);
    const results = (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));
    return { offered, results };
}

// --- the worker's verify after an action ---

test("the worker's verify after a click: its legend names findByText only when the run is offered it", T, async () => {
    const page = (p) => (p.name === "click" ? { result: "Clicked button#save.", verifyRequest: { kind: "area", center: { x: 360, y: 220 } } } : undefined);
    for (const functionSurface of [true, false]) {
        const { offered, results } = await hostRun({ functionSurface, calls: [{ name: "click", args: { selector: "#save", verify: true } }], page });
        assert.equal(offered.includes("findByText"), !functionSurface, `the offer, switch ${functionSurface}: ${offered}`);
        const r = results.find((t) => t.startsWith("Clicked button#save.")) ?? "";
        assert.ok(r.includes(functionSurface ? "DOM in view (use these selectors with click/type, or in exec):" : "DOM in view (use these selectors with click/type/findByText):"), `switch ${functionSurface}: ${JSON.stringify(results)}`);
    }
});

test("the worker's verify of a field it cannot shoot, with no area to fall back on: the note names findByText only when the run is offered it", T, async () => {
    // The page asks for the field it typed into and gives no center; the field has no box when the worker looks for it.
    const page = (p) => (p.name === "type" ? { result: "Typed into input#name.", verifyRequest: { kind: "element", selector: "#name" } } : undefined);
    const geo = (g) => (g.op === "target" ? { err: "nomatch", count: 0 } : geometry(g));
    for (const functionSurface of [true, false]) {
        const { results } = await hostRun({ functionSurface, geo, calls: [{ name: "type", args: { selector: "#name", text: "Ada", verify: true } }], page });
        const r = results.find((t) => t.startsWith("Typed into input#name.")) ?? "";
        assert.equal(r, functionSurface ? "Typed into input#name. Re-run look or survey again in exec to see the result." : "Typed into input#name. Re-run look/findByText to see the result.", `switch ${functionSurface}: ${JSON.stringify(results)}`);
    }
});

// --- a call the page navigated away from ---

test("after a call the page navigated away from: the note names findByText only when the run is offered it", T, async () => {
    // The page navigates out from under the click: it closes the channel, and the new document re-adopts the run.
    const page = (p, bg) => {
        if (p.name !== "click") return undefined;
        setTimeout(() => { void bg.send({ type: "RUN_READOPTED", payload: { runId: p.runId, pageInfo: "URL: https://site.example/next\nTitle: Next" } }, { tab: { id: 7 } }); }, 0);
        throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received.");
    };
    for (const functionSurface of [true, false]) {
        const { results } = await hostRun({ functionSurface, calls: [{ name: "click", args: { selector: "#go" } }], page });
        const r = results.find((t) => t.startsWith("The page navigated while running \"click\"")) ?? "";
        assert.ok(r.includes(functionSurface ? "Verify the CURRENT page (look, or survey it in exec)" : "Verify the CURRENT page (look / findByText)"), `switch ${functionSurface}: ${JSON.stringify(results)}`);
    }
});

// --- a navigation that did not load ---

test("a navigation that did not load: the note names pageInfo only when the run is offered it, else the exec form", T, async () => {
    // The destination never commits: the browser still holds it as the tab's pendingUrl after NAV_COMMIT_MS (6 s).
    const tab = { pendingUrl: "https://site.example/next" };
    for (const functionSurface of [true, false]) {
        const { offered, results } = await hostRun({ functionSurface, tab, calls: [{ name: "navigate", args: { url: "https://site.example/next" } }] });
        assert.ok(offered.includes("navigate"), `navigate is offered: ${offered}`);
        assert.equal(offered.includes("pageInfo"), !functionSurface, `the offer, switch ${functionSurface}`);
        const r = results.find((t) => t.includes("did not load")) ?? "";
        assert.ok(r.endsWith(functionSurface ? "check where you are (`document.URL` in exec) before acting." : "check where you are (pageInfo) before acting."), `switch ${functionSurface}: ${JSON.stringify(results)}`);
    }
});
