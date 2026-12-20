// scrub-fold-sites.test.mjs — the worker sites that rewrite a page's text (fold control characters, collapse whitespace,
// cut to a cap) before the scrub a tool's result crosses after it returns: each masks the registered values FIRST, from
// one read of the registry, then rewrites, then cuts without splitting a marker, so a value the rewrite would change or
// the cap would split reaches neither the model nor the person as a fragment. One section per site; the page-error site
// (worker-page-read.ts `pageError`) is tests/worker-page-read.test.mjs's, beside its run harness.
//
// Two harnesses: the sites' own functions in this process (geometry-check.ts `checkGeometry`, worker-verify.ts
// `checkVerifyRequest`) with the registry set directly, and the built worker in node:vm (tests/helpers.js
// `loadBackground`) running `workerLocate` over the real page geometry on a jsdom page, its registry seeded in storage.
// What the model reads is the site's output after the scrub (sw-scrub.ts `forModel`) the result crosses next.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: "sk-config-key-0123456789" };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { _setRegistryForTest, registryReady } = await import("../src/sw/sw-secret-registry.ts");
const { forModel, forPerson } = await import("../src/sw/sw-scrub.ts");
const { checkGeometry, TEXT_CAPS } = await import("../src/sw/geometry-check.ts");
const { checkVerifyRequest } = await import("../src/sw/worker-verify.ts");
const { entryRefusal } = await import("../src/secret-registry.ts");
const { truncate, elLine } = await import("../src/dom/dom.ts");
const { pageGeometry, answerGeometry } = await import("../src/dom/page-geometry.ts");

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };

/** The characters every value below is made of, and that no filler, header or marker holds: any of them in what the
 *  model reads is a fragment of a value. */
const ALPHABET = "§¶¤¦©®°±µ";
const leaks = (text) => [...text].some((c) => ALPHABET.includes(c));
/** One value per character a site's rewrite changes: a newline and a tab (control characters, and whitespace), a
 *  zero-width space (a format character, not whitespace), a run of spaces (whitespace, not a control character), a
 *  BEL (a control character, not whitespace). The registry admits each (the entryRefusal row below). */
const SHAPES = {
    newline: { name: "SEC_NL", value: "§¶¤¦\n©®°±" },
    tab: { name: "SEC_TAB", value: "§¶¤¦\t©®°±" },
    "zero-width space": { name: "SEC_ZW", value: "§¶¤¦\u200b©®°±" },
    "run of spaces": { name: "SEC_SP", value: "§¶¤¦   ©®°±" },
    "control character": { name: "SEC_CC", value: "§¶¤¦\u0007©®°±" },
};
/** A value with nothing a rewrite changes, for the rows about the cap. */
const PLAIN = { name: "SEC_PLAIN", value: "§¶¤¦©®°±µ§¶¤" };
/** A short value whose marker is far longer than it: it fits under a cap whole where its marker does not. */
const SHORT = { name: "SEC_SHORT_WITH_A_MARKER_LONGER_THAN_IT", value: "µ°µ°µ°µ°" };
const ENTRIES = [...Object.values(SHAPES), PLAIN, SHORT];
const marker = (e) => `[REDACTED:${e.name}]`;
/** Every `[REDACTED:` in `text` opens a whole marker of a registered name. */
const markersWhole = (text) => [...text.matchAll(/\[REDACTED:/g)].every((m) => ENTRIES.some((e) => text.startsWith(marker(e), m.index)));

_setRegistryForTest(ENTRIES);
await registryReady();
/** What the model reads of a site's output: the output after the scrub a tool's result crosses. */
const seen = async (text) => (await forModel(text)).text;

/** The rewrite geometry-check.ts and worker-verify.ts made before this change, for the rows that pin an output unchanged. */
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;
const folded = (s, cap) => s.replace(CONTROL, " ").slice(0, cap);

const R = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });
/** The geometry-check fields a page writes display text into, each with its cap and how to read it back. */
const FIELDS = {
    "a mark's name": { cap: TEXT_CAPS.name, op: "marks", reply: (s) => ({ total: 1, marks: [{ ref: 1, id: 1, role: "button", name: s, selector: "#b", rect: R(1, 1, 9, 9) }], allOpaque: false, opaque: null }), read: (v) => v.marks[0].name },
    "a selector error's message": { cap: TEXT_CAPS.msg, op: "target", reply: (s) => ({ err: "selector", msg: s }), read: (v) => v.msg },
    "a legend control's name": { cap: TEXT_CAPS.legendName, op: "legend", reply: (s) => legendOf({ controls: [{ name: s, role: "button", selector: "#b" }] }), read: (v) => v.controls[0].name },
    "a legend image's name": { cap: TEXT_CAPS.legendName, op: "legend", reply: (s) => legendOf({ media: [{ kind: "img", name: s, selector: "#i" }] }), read: (v) => v.media[0].name },
    "a legend text line": { cap: TEXT_CAPS.legendText, op: "legend", reply: (s) => legendOf({ text: [{ text: s, selector: "#t" }] }), read: (v) => v.text[0].text },
};
function legendOf(o) { return { controls: [], media: [], boundaries: [], text: [], moreControls: 0, moreMedia: 0, ...o }; }
const geo = (f, s) => { const r = checkGeometry(f.op, f.reply(s)); assert.equal(r.ok, true, `the reply passes: ${JSON.stringify(f.reply(s)).slice(0, 200)}`); return f.read(r.value); };

const TYPE = { name: "type", args: { selector: "#q", verify: true } };
const line = (s) => { const r = checkVerifyRequest({ kind: "element", selector: "#q", line: s }, TYPE); assert.ok(r && r.kind === "element", "the request passes"); return r.line ?? ""; };

// --- the registry admits every value shape the rows use ---

test("entryRefusal admits a value holding a newline, a tab, a zero-width space, a run of spaces or a control character (unchanged by this change)", () => {
    for (const e of [...Object.values(SHAPES), PLAIN, SHORT]) assert.equal(entryRefusal([], e), null, JSON.stringify(e));
});

// --- 7a: geometry-check.ts `text`, every field a page writes display text into ---

for (const [field, f] of Object.entries(FIELDS)) {
    for (const [shape, e] of Object.entries(SHAPES)) {
        const title = shape === "run of spaces"
            ? `geometry check, ${field}: the worker's rewrite on raw input leaves no fragment of a value holding a ${shape} (a guard: the fold leaves spaces as they are)`
            : `geometry check, ${field}: the worker's rewrite on raw input leaves no fragment of a value holding a ${shape}`;
        test(title, async () => {
            const out = geo(f, `Name ${e.value} end`);
            assert.ok(!leaks(await seen(out)), `the model reads: ${JSON.stringify(await seen(out))}`);
            assert.ok(!leaks(forPerson(out)), `the person reads: ${JSON.stringify(forPerson(out))}`);
        });
    }
    test(`geometry check, ${field}: a value straddling the cap is not split into a fragment`, async () => {
        const out = geo(f, `${"a".repeat(f.cap - 5)}${PLAIN.value}`);
        assert.ok(out.length <= f.cap, `within the cap: ${out.length}`);
        assert.ok(!leaks(await seen(out)), `the model reads: ${JSON.stringify(await seen(out))}`);
    });
    test(`geometry check, ${field}: a marker straddling the cap is dropped whole, never cut inside`, () => {
        const out = geo(f, `${"a".repeat(f.cap - SHORT.value.length - 1)}${SHORT.value}`);
        assert.ok(out.length <= f.cap, `within the cap: ${out.length}`);
        assert.ok(markersWhole(out) && !out.includes("[REDACTED"), `no part of a marker: ${JSON.stringify(out)}`);
        assert.equal(out, "a".repeat(f.cap - SHORT.value.length - 1));
    });
    test(`geometry check, ${field}: the fold leaves a marker byte-identical`, () => {
        const out = geo(f, `\u0001${PLAIN.value}\u200b«${SHAPES.newline.value}»`);
        assert.ok(out.includes(marker(PLAIN)) && out.includes(marker(SHAPES.newline)), JSON.stringify(out));
    });
    test(`geometry check, ${field}: text holding no registered value reads exactly as before (control)`, () => {
        for (const s of ["Save", "Save\n\tdraft\u200b now", "  spaced   out  ", "x".repeat(f.cap + 30), `[REDACTED:NOT_A_NAME] ${"y".repeat(f.cap)}`]) {
            assert.equal(geo(f, s), folded(s, f.cap), JSON.stringify(s));
        }
    });
}

test("geometry check with nothing registered: every field reads exactly as before, the fold and the old cap", () => {
    _setRegistryForTest([]);
    try {
        for (const [field, f] of Object.entries(FIELDS)) {
            for (const s of [`Name ${SHAPES.newline.value} end`, `${"a".repeat(f.cap - 5)}${PLAIN.value}`, `\u0001${PLAIN.value}`]) assert.equal(geo(f, s), folded(s, f.cap), `${field}: ${JSON.stringify(s)}`);
        }
    } finally { _setRegistryForTest(ENTRIES); }
});

// --- 7b: worker-verify.ts, the element line a page's verify request names ---

for (const [shape, e] of Object.entries(SHAPES)) {
    const title = shape === "run of spaces"
        ? `verify request line: the worker's rewrite on raw input leaves no fragment of a value holding a ${shape} (a guard: the fold leaves spaces as they are)`
        : `verify request line: the worker's rewrite on raw input leaves no fragment of a value holding a ${shape}`;
    test(title, async () => {
        const out = line(`input#q "${e.value}"`);
        assert.ok(!leaks(await seen(out)), `the model reads: ${JSON.stringify(await seen(out))}`);
    });
}
test("verify request line: a value straddling the cap is not split into a fragment", async () => {
    const out = line(`${"a".repeat(TEXT_CAPS.line - 5)}${PLAIN.value}`);
    assert.ok(out.length <= TEXT_CAPS.line);
    assert.ok(!leaks(await seen(out)), `the model reads: ${JSON.stringify(await seen(out))}`);
});
test("verify request line: a marker straddling the cap is dropped whole, never cut inside", () => {
    const keep = "a".repeat(TEXT_CAPS.line - SHORT.value.length - 1);
    assert.equal(line(`${keep}${SHORT.value}`), keep);
});
test("verify request line: the fold leaves a marker byte-identical", () => {
    const out = line(`\u0001${PLAIN.value}\u200b${SHAPES.tab.value}`);
    assert.ok(out.includes(marker(PLAIN)) && out.includes(marker(SHAPES.tab)), JSON.stringify(out));
});
test("verify request line: a line holding no registered value reads exactly as before (control), and with nothing registered", () => {
    const lines = [`input#q "Search"`, "input#q \"two\n\tlines\u200b\"", "z".repeat(TEXT_CAPS.line + 40)];
    for (const s of lines) assert.equal(line(s), folded(s, TEXT_CAPS.line), JSON.stringify(s));
    _setRegistryForTest([]);
    try { for (const s of [...lines, `input#q "${SHAPES.tab.value}"`]) assert.equal(line(s), folded(s, TEXT_CAPS.line), JSON.stringify(s)); }
    finally { _setRegistryForTest(ENTRIES); }
});

// --- the page: a jsdom document on the globals the page geometry reads ---

/** Put a jsdom page holding `body` on the globals the page geometry reads, for `fn`. Each element listed in `placed`
 *  gets a rect. */
async function onPage(body, placed, fn) {
    const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { pretendToBeVisual: true, url: "https://site.example/" });
    const win = dom.window, doc = win.document;
    const els = [];
    for (const [sel, r] of placed) {
        const el = doc.querySelector(sel);
        el.getBoundingClientRect = () => ({ ...R(r.left, r.top, r.width, r.height), x: r.left, y: r.top, toJSON() {} });
        el.getClientRects = () => [el.getBoundingClientRect()];
        els.push(el);
    }
    doc.elementFromPoint = (x, y) => els.find((el) => { const r = el.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; }) || doc.body;
    doc.elementsFromPoint = (x, y) => [doc.elementFromPoint(x, y)];
    win.scrollTo = () => {};
    const globals = { window: win, document: doc, getComputedStyle: win.getComputedStyle.bind(win), Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node, ShadowRoot: win.ShadowRoot, NodeFilter: win.NodeFilter, HTMLIFrameElement: win.HTMLIFrameElement, HTMLImageElement: win.HTMLImageElement, CSS: win.CSS, location: win.location };
    const before = Object.fromEntries(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    try { return await fn({ doc, win }); }
    finally {
        for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
        win.close();
    }
}

const attr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// --- 7g: locate quoting the reader's reply, and listing its candidates (builtin-tools.ts), in the worker ---

/** A PNG's signature + IHDR for a `w`×`h` image: enough for the worker to read its size. */
function png(w, h) {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return `data:image/png;base64,${b.toString("base64")}`;
}
/** A Raster with no pixels: the worker draws its crops and badges on it. */
function raster() {
    let n = 0;
    const ctx = new Proxy({}, {
        get(t, p) {
            if (p in t) return t[p];
            if (p === "getImageData") return (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h });
            if (p === "measureText") return (s) => ({ width: String(s).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            if (typeof p === "symbol") return undefined;
            return () => {};
        },
        set(t, p, v) { t[p] = v; return true; },
    });
    return { decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }), canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }), encode: async () => `data:image/png;base64,RASTER${++n}` };
}

const BUTTONS = `<button id="save">Save</button><button id="del">Delete</button>`;
const PLACED = [["#save", { left: 100, top: 100, width: 80, height: 30 }], ["#del", { left: 250, top: 100, width: 80, height: 30 }]];

/**
 * One `locate` call in the built worker, with the registry `entries` in its storage, over the real page geometry of a
 * jsdom page with two buttons (unless `marks` answers the marks op), the reader answering `reply`, or `cell` when the
 * prompt is the grid's cell pick (it names no badge). Returns what the model reads (after the scrub) and the tool's own text.
 */
async function locate(args, reply, { entries = ENTRIES, marks, body = BUTTONS, cell } = {}) {
    return onPage(body, PLACED, async () => {
        const g = pageGeometry();
        const bg = loadBackground({
            config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", cdp: false },
            local: { ml_secret_registry: entries },
            openTabs: [{ id: 3, windowId: 1, active: true, url: "https://site.example/" }],
            onCaptureTab: async () => png(1024, 768),
            onFetch: (c) => jsonResponse({ model: "reader-vl", choices: [{ message: { content: cell !== undefined && !/badge/i.test(JSON.stringify(c.body?.messages ?? "")) ? cell : reply } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }),
            onTabMessage: async (_t, msg) => {
                if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
                if (msg.type !== "RUN_TOOL_IN_PAGE" || !msg.payload?.geometry) return undefined;
                const q = JSON.parse(JSON.stringify(msg.payload.geometry));
                if (q.op === "marks" && marks) return { result: "", geometry: { seq: q.seq, reply: { total: marks.length, marks, allOpaque: false, opaque: null } } };
                const a = await answerGeometry(g, q);
                return JSON.parse(JSON.stringify(a ? { result: "", geometry: a } : { result: "Error: unknown op" }));
            },
        });
        const wv = bg.context.__mlWorkerVisionForTest;
        wv.seedRun("run-1", 3);
        const env = await wv.workerLocate("run-1", 3, "doc-3", args, { driverSees: false, visionModel: "reader-vl" }, () => "https://site.example/", { raster: raster() });
        const own = String(env.result ?? "");
        return { own, model: await seen(own) };
    });
}

/** Each of locate's three quotes of the reader's reply: the arguments that reach it, the grid's cell pick before it
 *  (when it has one), and the sentence it sits in. */
const QUOTES = {
    "a grid with no cell matched": { args: { description: "the Save button", strategy: "grid", gridSize: 2 }, says: "matched no grid cell" },
    "a grid cell's candidates with none matched": { args: { description: "the Save button", strategy: "grid", gridSize: 2 }, cell: "1", says: "candidates matched" },
    "marks with no badge matched": { args: { description: "the Save button", strategy: "marks" }, says: "No badge matched" },
};
const quoted = (own) => { const m = /replied "([^"]*)"/.exec(own); return m ? m[1] : null; };

for (const [site, q] of Object.entries(QUOTES)) {
    for (const [shape, e] of Object.entries(SHAPES)) {
        test(`locate, ${site}: the reply quoted back holding a value with a ${shape} reaches the model as its marker, never as a fragment`, T, async () => {
            const r = await locate(q.args, `NONE ${e.value}`, { cell: q.cell });
            assert.ok(r.own.includes(q.says), `positive control, the quote's branch ran: ${r.own.slice(0, 300)}`);
            assert.ok(!leaks(r.model), `the model reads: ${JSON.stringify(quoted(r.model))}`);
            assert.ok(quoted(r.own)?.includes(marker(e)), `the quote holds the marker: ${JSON.stringify(quoted(r.own))}`);
        });
    }
    test(`locate, ${site}: a value straddling the quote's cap is not split into a fragment`, T, async () => {
        const r = await locate(q.args, `NONE ${"a".repeat(30)}${PLAIN.value}`, { cell: q.cell });
        assert.ok(r.own.includes(q.says), r.own.slice(0, 300));
        assert.ok(!leaks(r.model), `the model reads: ${JSON.stringify(quoted(r.model))}`);
    });
    test(`locate, ${site}: a marker straddling the quote's cap is dropped whole, never cut inside`, T, async () => {
        const keep = `NONE ${"a".repeat(40 - 5 - SHORT.value.length - 1)}`;
        const r = await locate(q.args, `${keep}${SHORT.value}`, { cell: q.cell });
        assert.ok(r.own.includes(q.says), r.own.slice(0, 200));
        assert.equal(quoted(r.own), `${keep}…`);
    });
    test(`locate, ${site}: the whitespace fold leaves a marker byte-identical`, T, async () => {
        const r = await locate(q.args, ` NONE\n${PLAIN.value}\t `, { cell: q.cell });
        assert.ok(r.own.includes(q.says), r.own.slice(0, 200));
        assert.equal(quoted(r.own), `NONE ${marker(PLAIN)}`);
    });
    test(`locate, ${site}: a reply holding no registered value is quoted exactly as before (control)`, T, async () => {
        for (const reply of ["NONE of these", "NONE\n\tof   these\u200b", `NONE ${"z".repeat(60)}`]) {
            const r = await locate(q.args, reply, { cell: q.cell });
            assert.ok(r.own.includes(q.says), `positive control, the quote's branch ran: ${r.own.slice(0, 200)}`);
            assert.equal(quoted(r.own), truncate(reply, 40), JSON.stringify(reply));
        }
    });
}

/** The candidate list's line for a mark named `name`. */
const listed = (own) => own.split("\n").find((l) => l.startsWith("#1 ")) ?? "";
const named = (name) => [{ ref: 1, id: 1, role: "button", name, selector: "#save", rect: R(100, 100, 80, 30) }, { ref: 2, id: 2, role: "button", name: "Delete", selector: "#del", rect: R(250, 100, 80, 30) }];
const MARKS = { description: "the Save button", strategy: "marks" };

for (const [shape, e] of Object.entries(SHAPES)) {
    test(`locate's candidate list: a mark name holding a value with a ${shape} reaches the model as its marker, never as a fragment`, T, async () => {
        const r = await locate(MARKS, "NONE", { marks: named(`Pay ${e.value} now`) });
        assert.ok(listed(r.own).startsWith("#1 [button] \"Pay"), `positive control, the list names the mark: ${listed(r.own)}`);
        assert.ok(!leaks(listed(r.model)), `the model reads: ${listed(r.model)}`);
    });
}
test("locate's candidate list: a value straddling the name's cap is not split into a fragment", T, async () => {
    const r = await locate(MARKS, "NONE", { marks: named(`${"a".repeat(45)}${PLAIN.value}`) });
    assert.ok(listed(r.own).startsWith("#1 [button] \"aaa"), listed(r.own));
    assert.ok(!leaks(listed(r.model)), `the model reads: ${listed(r.model)}`);
});
test("locate's candidate list: a marker straddling the name's cap is dropped whole, never cut inside", T, async () => {
    const keep = "a".repeat(50 - SHORT.value.length - 1);
    const r = await locate(MARKS, "NONE", { marks: named(`${keep}${SHORT.value}`) });
    assert.ok(listed(r.own).startsWith(`#1 [button] "${keep}…"`), listed(r.own));
});
test("locate's candidate list: a name holding no registered value is listed exactly as before (control)", T, async () => {
    for (const name of ["Save", "Save   the\u200b draft", "q".repeat(80)]) {
        const r = await locate(MARKS, "NONE", { marks: named(name) });
        assert.ok(listed(r.own).startsWith(`#1 [button] "${truncate(folded(name, TEXT_CAPS.name), 50)}" → #save`), `${JSON.stringify(name)}: ${listed(r.own)}`);
    }
});
test("locate in the worker with nothing registered: the reply and the candidate list read exactly as before", T, async () => {
    const reply = `NONE ${SHAPES.tab.value} ${"z".repeat(40)}`;
    const r = await locate(MARKS, reply, { entries: [], marks: named(`Pay ${SHAPES.newline.value}`) });
    assert.equal(quoted(r.own), truncate(reply, 40));
    assert.ok(listed(r.own).startsWith(`#1 [button] "${truncate(folded(`Pay ${SHAPES.newline.value}`, TEXT_CAPS.name), 50)}"`), listed(r.own));
});

// --- the real page path: what the page's own code writes, checked by the worker ---

for (const shape of ["zero-width space", "control character"]) {
    const e = SHAPES[shape];
    test(`real page path, geometry check: a button whose accessible name holds a value with a ${shape} reaches the model as its marker in locate's candidate list, never as a fragment`, T, async () => {
        const r = await locate(MARKS, "NONE", { body: `<button id="save" aria-label="${attr(`Pay ${e.value}`)}">x</button><button id="del">Delete</button>` });
        assert.ok(listed(r.own).startsWith("#1 [button] \"Pay"), `positive control, the page named the button: ${listed(r.own)}`);
        assert.ok(!leaks(listed(r.model)), `the model reads: ${listed(r.model)}`);
    });
    test(`real page path, verify request line: an element line the page's elLine writes, holding a value with a ${shape}, reaches the model as its marker, never as a fragment`, async () => {
        await onPage(`<span id="q">Total ${e.value}</span>`, [], async ({ doc }) => {
            const written = elLine(doc.querySelector("#q"));
            assert.ok(written.includes(e.value), `positive control, the page's line holds the value as it is: ${JSON.stringify(written)}`);
            const out = line(written);
            assert.ok(!leaks(await seen(out)), `the model reads: ${JSON.stringify(await seen(out))}`);
        });
    });
}
