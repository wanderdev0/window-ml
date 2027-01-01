// send-refused-composer.test.mjs — a chat page send answered `ok: false` (a run that changed tabs under it, or a Stop that
// took the message back) leaves the session composer holding what was typed, pasted and attached, so a second Send sends
// all of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const dom = new JSDOM("<!doctype html><body><div id='root'></div></body>", { pretendToBeVisual: true, url: "https://extension.test/" });
const win = dom.window;
Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, HTMLElement: win.HTMLElement, FileReader: win.FileReader, getComputedStyle: win.getComputedStyle, Event: win.Event, localStorage: win.localStorage });
// What the whole chat page reads of its window.
Object.assign(globalThis, { location: win.location, history: win.history, innerWidth: win.innerWidth, innerHeight: win.innerHeight });
for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"]) globalThis[name] = win[name].bind(win);
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
win.matchMedia = globalThis.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
globalThis.ResizeObserver = win.ResizeObserver = globalThis.IntersectionObserver = win.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };

const { h, render } = require("preact");
const services = await import("../src/sidebar/services.ts");
const ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
const drafts = await import("../src/sidebar/drafts.ts");
const { Composer } = await import("../src/sidebar/transcript/composer.tsx");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { FakeHost } = await import("../src/chat/fake-host.ts");
const { hostServices } = await import("../src/chat/host-services.ts");
const { webPlatform } = await import("../src/chat/platform.ts");
const { ChatApp } = await import("../src/chat/chat-app.tsx");
const { SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { view } = await import("../src/sidebar/store.ts");

const settle = () => new Promise((r) => setTimeout(r, 30));
const SENTENCE = "This session changed tabs while your message was being sent, so the message was not sent. Send it again.";
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const FILES = [{ name: "notes.txt", type: "text/plain", text: "line one\n" }, { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7").toString("base64") }];

/** The draft a box opens with: typed text, a pasted image and a text file. */
function saveComposed(key) {
    drafts.saveDraft(key, "read these");
    drafts.saveDraftImages(key, [PIXEL]);
    drafts.saveDraftFiles(key, [FILES[0]]);
}
/** The PDF goes in through the file input, as a person attaches it. */
async function attachPdf(root) {
    const input = root.querySelector('input[type="file"]');
    Object.defineProperty(input, "files", { configurable: true, value: [new win.File(["%PDF-1.7"], "report.pdf", { type: "application/pdf" })] });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    await settle();
}

// --- a run that changed tabs under the send ---

test("a send refused because the run changed tabs puts the text, the image and the files back, and Send sends them all again", async () => {
    const sends = [];
    services.installServices({
        ...ext, acceptsFiles: () => true, acceptsPdf: () => true, stillLive: () => false,
        sendToSession: async (_key, text, images, files) => { sends.push(structuredClone({ text, images, files })); return sends.length === 1 ? { ok: false, error: SENTENCE } : { ok: true }; },
    });
    const key = "local:aaaa0001";
    saveComposed(key);
    const root = document.getElementById("root");
    const s = { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] };
    render(h(Composer, { s }), root);
    await settle();
    await attachPdf(root);
    const press = async () => { root.querySelector('button[aria-label="Send"]').click(); await settle(); await settle(); };
    await press();
    assert.equal(sends.length, 1);
    assert.deepEqual({ text: sends[0].text, images: sends[0].images.length, files: sends[0].files.map((f) => f.name) }, { text: "read these", images: 1, files: ["notes.txt", "report.pdf"] }, "control: the first send carried all of it");
    assert.equal(root.querySelector("textarea, input.cinput").value, "read these", "the text is back in the box");
    await press();
    assert.deepEqual(sends[1], sends[0], "the second Send sends the same text, image and files");
    render(null, root);
});

// --- a picture an older build stored, put back into a box that is open ---

test("UPGRADE: a stored SVG put back by a refused send is shown and kept as a PNG", async () => {
    const DRAWN = "data:image/png;base64,iVBORw0KGgoDRAWN";
    const svg = `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`;
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN;
    globalThis.Image = class { naturalWidth = 4; naturalHeight = 3; set src(_url) { setTimeout(() => this.onload(), 0); } };
    const root = document.getElementById("root");
    try {
        services.installServices({ ...ext, stillLive: () => false });
        const key = "local:aaaa0009";
        render(h(Composer, { s: { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] } }), root);
        // The box hears of a put-back draft from an effect, which runs after its first draw.
        await settle();
        await settle();
        drafts.putBackDraft(key, "", [PIXEL, svg], []);
        for (let i = 0; i < 20 && !drafts.loadDraftImages(key).includes(DRAWN); i++) await settle();
        assert.deepEqual([...root.querySelectorAll(".cthumb img")].map((i) => i.getAttribute("src")), [PIXEL, DRAWN]);
        assert.deepEqual(drafts.loadDraftImages(key), [PIXEL, DRAWN]);
    } finally {
        render(null, root);
        Object.assign(proto, { getContext, toDataURL });
        globalThis.Image = Real;
    }
});

test("UPGRADE: a box draws a stored picture on its first draw and on a session switch, and one restored over adds nothing", async () => {
    const DRAWN = "data:image/png;base64,iVBORw0KGgoDRAWN";
    const svg = (body) => `data:image/svg+xml;base64,${Buffer.from(`<svg>${body}</svg>`).toString("base64")}`;
    const [first, left, next] = [svg("first"), svg("broken"), svg("next")];
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN;
    // Each drawing ends when the row says so.
    const drawing = new Map();
    globalThis.Image = class {
        naturalWidth = 4;
        naturalHeight = 3;
        set src(url) { drawing.set(url, () => (url === left ? this.onerror() : this.onload())); }
    };
    const root = document.getElementById("root");
    const shown = () => [...root.querySelectorAll(".cthumb img")].map((i) => i.getAttribute("src"));
    const show = async (key) => {
        render(h(Composer, { s: { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] } }), root);
        await settle();
        await settle();
    };
    const finish = async (url) => { drawing.get(url)(); await settle(); await settle(); };
    try {
        services.installServices({ ...ext, stillLive: () => false });
        const [a, b, c] = ["local:aaaa0011", "local:aaaa0012", "local:aaaa0013"];
        drafts.saveDraftImages(a, [PIXEL, first]);
        drafts.saveDraftImages(b, [PIXEL, left]);
        drafts.saveDraftImages(c, [next]);
        await show(a);
        assert.deepEqual(shown(), [PIXEL]);
        assert.deepEqual(drafts.loadDraftImages(a), [PIXEL, first], "kept as stored while it is drawn");
        await finish(first);
        assert.deepEqual(shown(), [PIXEL, DRAWN]);
        assert.deepEqual(drafts.loadDraftImages(a), [PIXEL, DRAWN]);
        await show(b);
        assert.deepEqual(shown(), [PIXEL]);
        await show(c);
        assert.deepEqual(shown(), []);
        await finish(left);
        assert.equal(root.querySelectorAll(".file-pill").length, 0, "the picture of the session left behind says nothing here");
        await finish(next);
        assert.deepEqual(shown(), [DRAWN]);
        assert.deepEqual(drafts.loadDraftImages(c), [DRAWN]);
        assert.deepEqual(drafts.loadDraftImages(b), [PIXEL, left]);
    } finally {
        render(null, root);
        Object.assign(proto, { getContext, toDataURL });
        globalThis.Image = Real;
    }
});

// --- a picture that is left out ---

test("the session composer says what was left out and why, for an attached picture by its name and for a stored one without", async () => {
    const PNG = "data:image/png;base64,iVBORw0KGgo", stored = (body) => `data:image/svg+xml;base64,${Buffer.from(body).toString("base64")}`;
    const [broken, huge] = [stored("<svg>broken</svg>"), stored("<svg>huge</svg>")];
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => PNG + "A".repeat(16_000_000);
    globalThis.Image = class { naturalWidth = 4; naturalHeight = 3; set src(url) { setTimeout(() => (url === broken ? this.onerror() : this.onload()), 0); } };
    const root = document.getElementById("root"), key = "local:aaaa0014";
    const pills = () => [...root.querySelectorAll(".file-pill.refused .el-pill-txt")].map((e) => e.textContent).sort();
    const s = { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] };
    try {
        services.installServices({ ...ext, stillLive: () => false });
        drafts.saveDraftImages(key, [broken, huge]);
        render(h(Composer, { s }), root);
        for (let i = 0; i < 20 && pills().length < 2; i++) await settle();
        assert.deepEqual(pills(), ["A picture was left out: it is too large as a picture.", "A picture was left out: this browser cannot draw it."]);
        // The draft is written in an effect, after the draw that shows the pills.
        for (let i = 0; i < 20 && drafts.loadDraftImages(key).length; i++) await settle();
        assert.deepEqual(drafts.loadDraftImages(key), [], "and neither is kept");
        for (let i = 0; i < 2; i++) { root.querySelector(".file-pill.refused button").click(); await settle(); }
        assert.deepEqual(pills(), [], "control: dismissed");
        const input = root.querySelector('input[type="file"]');
        const file = (body, name) => new win.File([body], name, { type: "image/svg+xml" });
        Object.defineProperty(input, "files", { configurable: true, value: [file("<svg>broken</svg>", "no.svg"), file("<svg>huge</svg>", "big.svg")] });
        input.dispatchEvent(new win.Event("change", { bubbles: true }));
        for (let i = 0; i < 20 && pills().length < 2; i++) await settle();
        assert.deepEqual(pills(), ["big.svg was left out: it is too large as a picture.", "no.svg was left out: this browser cannot draw it."]);
        assert.equal(root.querySelectorAll(".cthumb").length, 0);
    } finally {
        render(null, root);
        Object.assign(proto, { getContext, toDataURL });
        globalThis.Image = Real;
    }
});

// --- a Stop that takes back a message on its way ---

for (const [sentence, hash] of [["Your message was not sent: you stopped all runs.", "aaaa0002"], ["Your message was not sent: you stopped this session.", "aaaa0003"]]) {
    test(`the chat page, "${sentence}": the text, the image and the files are back, the sentence is a notice, and Send sends them all again`, async () => {
        const key = `laptop:${hash}`;
        const host = new FakeHost({
            runtimes: [{ id: "laptop", name: "laptop", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, attachFiles: true, attachPdf: true }, grants: [{ scope: "view" }, { scope: "drive" }] }],
            sessions: [{ summary: { id: { runtime: "laptop", hash }, kind: "agent", status: "done", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true, page: { url: "https://site.example/page", tabId: 7 } }, events: [{ kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 10, config: null }] }],
        });
        const sends = [], real = host.send.bind(host);
        host.send = async (command, opts) => {
            if (command.type !== "session.send") return real(command, opts);
            sends.push(structuredClone(command));
            // `conflict` is the code of a turn the runtime refused before hosting it (session-commands.ts, `TurnRefused`).
            return sends.length === 1 ? { ok: false, error: { code: "conflict", message: sentence } } : { ok: true, data: { mode: "turn" } };
        };
        const store = new ChatStore(host);
        services.installServices(hostServices(store, webPlatform));
        saveComposed(key);
        store.start();
        const root = document.getElementById("root");
        render(h(ChatApp, { store, platform: webPlatform }), root);
        await settle();
        view.value = { name: "detail", hash: key };
        for (let i = 0; i < 5; i++) await settle();
        await attachPdf(root.querySelector(".composer"));
        const press = async () => { root.querySelector('.composer button[aria-label="Send"]').click(); await settle(); await settle(); };
        await press();
        assert.equal(sends.length, 1);
        assert.deepEqual({ text: sends[0].text, images: sends[0].images.length, files: sends[0].files.map((f) => f.name) }, { text: "read these", images: 1, files: ["notes.txt", "report.pdf"] }, "control: the first send carried all of it");
        assert.equal(root.querySelector(".composer .cinput").value, "read these", "the text is back in the box");
        assert.equal(root.querySelectorAll(".composer .cthumbs img").length, 1, "the image is back");
        assert.equal(root.querySelectorAll(".composer .cfiles > *").length, 2, "both files are back");
        const told = (sel) => [...root.querySelectorAll(`${sel} > span`)].map((e) => e.textContent);
        assert.deepEqual(told(".chat-notice:not(.error)").filter((s) => s === sentence), [sentence], "told once, in the plain note");
        assert.deepEqual(told(".chat-notice.error"), [], "and nothing is red");
        await press();
        assert.deepEqual(sends[1], sends[0], "the second Send sends the same text, image and files");
        for (const n of store.notices.value) store.dismiss(n.id);
        render(null, root);
        view.value = { name: "list" };
        store.close();
    });
}

// --- a send waits for what is still being read or drawn, and it stays with its session ---

const PREPARING = "Still preparing what you attached.";
const SLOW_SVG = `<svg>slow</svg>`, DRAWN_LATE = "data:image/png;base64,iVBORw0KGgoLATE";

/** A Composer over a services table that records its sends, with a picture that draws only at `drawn()` and a text file
 *  that reads only at `read()`. `show` turns the same box to a session; `done` undoes the stand-ins. */
function slowBox(multiline) {
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN_LATE;
    const drawings = [], reads = [], sends = [];
    globalThis.Image = class { naturalWidth = 4; naturalHeight = 3; set src(_url) { drawings.push(() => this.onload()); } };
    services.installServices({ ...ext, acceptsFiles: () => true, acceptsPdf: () => false, stillLive: () => false, sendToSession: async (key, text, images, files) => { sends.push(structuredClone({ key, text, images, files: files.map((f) => f.name) })); return { ok: true }; } });
    const root = document.getElementById("root");
    const $ = (sel) => root.querySelector(sel);
    const field = () => $(multiline ? "textarea.cinput" : "input.cinput");
    const give = async (...files) => {
        Object.defineProperty($('input[type="file"]'), "files", { configurable: true, value: files });
        $('input[type="file"]').dispatchEvent(new win.Event("change", { bubbles: true }));
        await settle();
    };
    return {
        root, sends, drawings, give,
        show: async (key) => { render(h(Composer, { multiline, s: { hash: key, kind: "agent", status: "done", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] } }), root); await settle(); },
        picture: () => new win.File([SLOW_SVG], "slow.svg", { type: "image/svg+xml" }),
        textFile: () => {
            const f = new win.File(["a\n"], "slow.txt", { type: "text/plain" });
            Object.defineProperty(f, "arrayBuffer", { value: () => new Promise((res) => reads.push(() => res(new TextEncoder().encode("a\n").buffer))) });
            return f;
        },
        drawn: async () => { drawings.splice(0).forEach((f) => f()); await settle(); await settle(); },
        read: async () => { reads.splice(0).forEach((f) => f()); await settle(); await settle(); },
        type: async (v) => { field().value = v; field().dispatchEvent(new win.Event("input", { bubbles: true })); await settle(); },
        value: () => field().value,
        enter: async () => { field().dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await settle(); },
        click: async () => { $('button[aria-label="Send"]').click(); await settle(); },
        line: () => [...root.querySelectorAll('[role="status"]')].map((e) => e.textContent).filter((t) => t === PREPARING),
        thumbs: () => [...root.querySelectorAll(".cthumb img")].map((i) => i.getAttribute("src")),
        spinners: () => root.querySelectorAll(".cthumb-load").length,
        pills: () => root.querySelectorAll(".file-pill").length,
        done: () => { render(null, root); Object.assign(proto, { getContext, toDataURL }); globalThis.Image = Real; },
    };
}

for (const [surface, multiline, hash] of [["the panel's one-line box", false, "bbbb0001"], ["the chat page's box", true, "bbbb0002"]]) {
    for (const [what, kind, release] of [["picture", "picture", "drawn"], ["text file", "textFile", "read"]]) {
        test(`${surface}: while a ${what} is still being read, Enter and Send send nothing and keep the text; then they send it`, async () => {
            const b = slowBox(multiline);
            try {
                await b.show(`local:${hash}${kind}`);
                await b.type("look at this");
                await b.give(b[kind]());
                assert.deepEqual(b.line(), [PREPARING]);
                await b.enter();
                await b.click();
                assert.deepEqual(b.sends, [], "nothing went");
                assert.equal(b.value(), "look at this");
                await b[release]();
                assert.deepEqual(b.line(), [], "the line is gone");
                assert.deepEqual(b.sends, [], "and nothing went by itself");
                await b.enter();
                assert.equal(b.sends.length, 1);
                assert.equal(b.sends[0].text, "look at this");
                assert.equal(b.sends[0].images.length + b.sends[0].files.length, 1, "with what was attached");
            } finally { b.done(); }
        });
    }
}

for (const [what, kind, release] of [["picture", "picture", "drawn"], ["text file", "textFile", "read"]]) {
    test(`a ${what} still being read when the box turns to another session is not put there, and holds nothing up`, async () => {
        const b = slowBox(false);
        try {
            const [a, c] = [`local:bbbb0011${kind}`, `local:bbbb0012${kind}`];
            await b.show(a);
            await b.give(b[kind]());
            await b.show(c);
            assert.equal(b.spinners(), 0, "no spinner in the other box");
            assert.deepEqual(b.line(), []);
            await b.give(new win.File([Buffer.from(PIXEL.split(",")[1], "base64")], "own.png", { type: "image/png" }));
            assert.deepEqual(b.thumbs(), [PIXEL], "its own picture is not queued behind the other session's");
            await b[release]();
            assert.deepEqual(b.thumbs(), [PIXEL]);
            assert.equal(b.pills(), 0);
            assert.equal(b.spinners(), 0);
            await b.type("mine");
            await b.click();
            assert.deepEqual(b.sends, [{ key: c, text: "mine", images: [PIXEL], files: [] }]);
            assert.deepEqual(drafts.loadDraftImages(c), []);
            assert.deepEqual(drafts.loadDraftFiles(c), []);
        } finally { b.done(); }
    });
}

test("control: a refused send put back into the box while a picture is still being drawn does not drop that picture", async () => {
    const b = slowBox(false);
    try {
        const key = "local:bbbb0021";
        await b.show(key);
        await b.give(b.picture());
        drafts.putBackDraft(key, "back", [PIXEL], []);
        await settle();
        await b.drawn();
        assert.deepEqual(b.thumbs(), [PIXEL, DRAWN_LATE]);
        assert.equal(b.spinners(), 0);
    } finally { b.done(); }
});
