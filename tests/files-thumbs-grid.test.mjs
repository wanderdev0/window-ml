// files-thumbs-grid.test.mjs — the files panel's GRID asking for thumbnails over the fake host (src/chat/files-views.tsx,
// files-panel.tsx; docs/spec/FILE_THUMBNAILS.md, "The chat page" and "What the panel may ask for"): what it asks, how many
// at once, when a tile swaps its icon for a picture, and what a hidden or removed file does to one.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { thumbKey } from "../src/chat/files-thumbs.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });
// The page's image decoding and viewport watching, as a test drives them: a decode the test settles, and every tile reported in view.
const decodes = [];
let decodeMode = "ok";
const held = [];   // decodeMode "hold": the decodes the test has not settled yet, each `{ ok, fail }`
dom.window.HTMLImageElement.prototype.decode = function () {
    decodes.push(this.getAttribute("src"));
    if (decodeMode === "hold") return new Promise((ok, fail) => held.push({ ok, fail }));
    return decodeMode === "ok" ? Promise.resolve() : Promise.reject(new Error("bad"));
};
globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { queueMicrotask(() => this.cb([{ target: el, isIntersecting: true }])); } disconnect() {} };
const { h, render } = createRequire(import.meta.url)("preact");
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const frame = () => new Promise((r) => setTimeout(r, 60));
// Wait for what the grid does after a frame, polling with a cap: under load a frame outlasts a fixed wait, and a miss still
// fails on its own assertion.
async function until(done, cap = 400) { for (let i = 0; i < cap && !done(); i++) await flush(1); }

let FilesPanel, FilesPanelView, FilesTree, setFilesMode;
before(async () => { ({ FilesPanel, FilesPanelView, FilesTree, setFilesMode } = await import("../src/chat/files-panel.tsx")); });

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, fileThumbnails: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });

let host, store, root;
async function setup(children, opts = {}) {
    decodeMode = "ok"; decodes.length = 0; held.length = 0;
    host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }], ...opts });
    host.setFiles(KEY, [{ name: "agent", children }]);
    store = new ChatStore(host);
    store.start(); await flush();
    store.open(KEY); await flush();
    root = document.createElement("div");
    document.body.innerHTML = ""; document.body.appendChild(root);
    setFilesMode("grid");
    render(h(FilesPanel, { store, sessionKey: KEY, narrow: false }), root);
    await frame(); await flush();
    // open the folder the grid shows
    const go = [...root.querySelectorAll(".fp-tile")].find((t) => t.textContent.includes("agent"));
    go.dispatchEvent(new dom.window.Event("dblclick", { bubbles: true }));
    await frame(); await flush(20);
}
const asked = () => host.commands.filter((c) => c.type === "files.thumbnail").map((c) => c.path);
const tile = (name) => [...root.querySelectorAll(".fp-tile")].find((t) => t.querySelector(".fp-name")?.textContent === name);
const state = (name) => tile(name)?.dataset.thumb;
const relist = async () => { store.filesChanged(KEY, { dirs: ["agent"] }); await frame(); await flush(30); };

// --- what the grid asks for, and what a tile shows ---

test("a tile asks only for an image file it may, and shows the kind icon until the picture decodes, then the picture alone", async () => {
    await setup([file("a.png"), file("b.jpg"), file("c.svg"), file("d.txt"), file("e.png", { hidden: true }), file("[REDACTED:key].png"), file("sub.png", { children: [] })]);
    await until(() => state("a.png") === "drawn" && state("b.jpg") === "drawn");
    assert.deepEqual(asked().sort(), ["agent/a.png", "agent/b.jpg"]);
    for (const n of ["c.svg", "d.txt", "e.png", "[REDACTED:key].png", "sub.png"]) assert.equal(state(n), "icon", n);
    assert.equal(state("a.png"), "drawn");
    const t = tile("a.png");
    assert.ok(t.querySelector("img.fp-thumb"), "the picture");
    assert.equal(t.querySelector(".fp-kind-icon"), null, "and no icon under it");
    assert.equal(t.querySelector("img").getAttribute("alt"), "");
    assert.equal(tile("d.txt").querySelector("img"), null);
});

test("the icon stays until the decode resolves, and stays for good when it fails; no notice either way", async () => {
    await setup([], {});
    host.filesThumbnails = true;
    decodeMode = "fail";
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png")] }]);
    await relist();
    await until(() => decodes.length > 0); await flush(10);   // the tile's effect runs on a timer: wait for the decode to be tried, not a fixed time
    assert.equal(state("a.png"), "icon");
    assert.equal(decodes.length > 0, true);
    assert.equal(tile("a.png").querySelector("img"), null);
    assert.equal(root.querySelector("[role=alert]"), null);
    assert.equal(store.notices?.value?.length ?? 0, 0);
});

test("a tile is the icon, with no picture, while its decode is pending, and the picture once it resolves", async () => {
    await setup([]);
    decodeMode = "hold";
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png")] }]);
    await relist();
    await until(() => held.length > 0);
    assert.equal(asked().length > 0, true, "the picture was fetched");
    assert.equal(held.length, 1, "and its decode is out");
    assert.equal(state("a.png"), "icon");
    assert.equal(tile("a.png").querySelector("img"), null);
    assert.ok(tile("a.png").querySelector(".fp-kind-icon"), "the icon stays under it");
    held[0].ok(); await flush(10);
    assert.equal(state("a.png"), "drawn");
    assert.ok(tile("a.png").querySelector("img.fp-thumb"));
});

test("a failed decode is held as a refusal: a relist and a fresh render of the grid do not decode it again", async () => {
    await setup([]);
    decodeMode = "fail";
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png")] }]);
    await relist();
    await until(() => decodes.length > 0); await flush(10);
    assert.equal(state("a.png"), "icon");
    const n = decodes.length, m = asked().length;
    assert.ok(n > 0);
    await relist();
    // leave the folder and come back: the tile is drawn afresh, and what the cache holds decides whether it decodes again
    root.querySelector(".fp-up").dispatchEvent(new dom.window.Event("click", { bubbles: true }));
    await frame(); await flush(20);
    assert.equal(tile("a.png"), undefined, "out of the folder");
    [...root.querySelectorAll(".fp-tile")].find((t) => t.textContent.includes("agent")).dispatchEvent(new dom.window.Event("dblclick", { bubbles: true }));
    await frame(); await flush(30);
    assert.equal(state("a.png"), "icon");
    assert.equal(decodes.length, n, "decoded once, not again");
    assert.equal(asked().length, m, "and not asked for again");
});

test("a refused or failed file keeps its icon with no message, and is not asked again on a later render", async () => {
    await setup([file("a.png", { thumb: "refuse" }), file("b.png", { thumb: "error" }), file("c.png")]);
    await until(() => asked().length === 3 && state("c.png") === "drawn");   // every tile's effect has run and every answer is in
    assert.equal(state("a.png"), "icon");
    assert.equal(state("b.png"), "icon");
    assert.equal(state("c.png"), "drawn");
    assert.equal(root.querySelector("[role=alert]"), null);
    await relist();
    assert.deepEqual(asked().sort(), ["agent/a.png", "agent/b.png", "agent/c.png"], "the relist asked for nothing again: the entries did not change");
});

test("a runtime without the capability is asked nothing and its grid looks as before; one that answers unsupported keeps every icon", async () => {
    await setup([file("a.png")], { thumbnails: false });
    assert.deepEqual(asked(), []);
    assert.equal(state("a.png"), "icon");
    assert.equal(tile("a.png").querySelector(".fp-tile-icon").className, "fp-tile-icon", "the same box as every other tile, with no state-dependent class");
    // a runtime that lists the capability but answers `unsupported`
    await setup([file("b.png")]);
    host.handlers["files.thumbnail"] = () => ({ ok: false, error: { code: "unsupported", message: "this runtime draws no thumbnails" } });
    host.setFiles(KEY, [{ name: "agent", children: [file("c.png")] }]);
    await relist();
    assert.equal(state("c.png"), "icon");
});

test("at most four requests are out at once, and the tiles after them are asked as answers come", async (t) => {
    const files = Array.from({ length: 9 }, (_, i) => file(`p${i}.png`));
    decodeMode = "ok";
    host = null;
    await setup([]);
    const release = host.holdThumbnails();
    t.after(release);   // a failed assertion must not leave the hold on the shared per-runtime lane
    host.setFiles(KEY, [{ name: "agent", children: files }]);
    await relist();
    await until(() => asked().length >= 4); await flush(10);
    assert.equal(asked().length, 4);
    assert.equal(host.thumbsMaxOut, 4);
    release(); await until(() => asked().length === 9 && files.every((f) => state(f.name) === "drawn"));
    assert.equal(asked().length, 9);
    assert.ok(host.thumbsMaxOut <= 4);
    for (const f of files) assert.equal(state(f.name), "drawn", f.name);
});

// --- a file hidden, deleted or renamed while its picture or its request is out ---

test("a file hidden after its picture was drawn goes back to its icon at the next listing, before any request", async () => {
    await setup([file("a.png")]);
    await until(() => state("a.png") === "drawn");   // the tile's effect runs on a timer: wait for it, not a fixed time
    assert.equal(state("a.png"), "drawn");
    const before = asked().length;
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png", { hidden: true })] }]);
    await relist();
    assert.equal(state("a.png"), "icon");
    assert.equal(tile("a.png").querySelector("img"), null);
    assert.equal(asked().length, before);
});

test("a request in flight when its file is hidden or deleted draws nothing and leaves nothing in the cache", async (t) => {
    await setup([]);
    const release = host.holdThumbnails();
    t.after(release);
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png"), file("b.png")] }]);
    await relist();
    await until(() => asked().length >= 2);
    assert.deepEqual(asked().sort(), ["agent/a.png", "agent/b.png"]);
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png", { hidden: true })] }]);   // a hidden, b deleted
    await relist();
    release(); await flush(30);
    assert.equal(state("a.png"), "icon");
    assert.equal(tile("b.png"), undefined);
    const tree = [...root.querySelectorAll("img.fp-thumb")];
    assert.equal(tree.length, 0, "no picture anywhere in the panel");
    // shown again later: it has to be asked for again, nothing was kept from the discarded answer
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png")] }]);
    const n = asked().length;
    await relist();
    assert.ok(asked().length > n, "asked again");
});

test("a renamed file is asked for under its new path", async () => {
    await setup([file("a.png")]);
    host.setFiles(KEY, [{ name: "agent", children: [file("b.png")] }]);
    await relist();
    await until(() => state("b.png") === "drawn");   // the tile's effect runs on a timer: wait for it, not a fixed time
    assert.equal(state("b.png"), "drawn");
    assert.deepEqual(asked(), ["agent/a.png", "agent/b.png"]);
});

test("a file whose size or time moved is asked for again, one that did not is not", async () => {
    await setup([file("a.png"), file("b.png")]);
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png", { size: 999 }), file("b.png")] }]);
    await relist();
    await until(() => asked().length >= 3);   // the tile's effect runs on a timer: wait for it, not a fixed time
    assert.deepEqual(asked().sort(), ["agent/a.png", "agent/a.png", "agent/b.png"]);
});

test("only the grid asks: the list and the tree draw no picture and send no command", async () => {
    await setup([file("a.png")]);
    await until(() => state("a.png") === "drawn");   // the tile's effect runs on a timer: wait for it, not a fixed time, so the count below is final
    const n = asked().length;
    setFilesMode("list"); await flush(20);
    assert.equal(root.querySelector("img.fp-thumb"), null);
    setFilesMode("tree"); await flush(20);
    assert.equal(root.querySelector("img.fp-thumb"), null);
    assert.equal(asked().length, n);
});

// --- a one-file handle folder under attached/ is drawn as its file, and its picture asked for by the file's path ---

test("a handle folder's one image file is asked for under the handle folder's path, and its tile draws", async () => {
    await setup([]);
    host.setFiles(KEY, [{ name: "attached", readonly: true, children: [{ name: "3fa91c2", readonly: true, children: [{ name: "photo.png", size: 100, readonly: true }] }] }, { name: "agent", children: [] }]);
    store.filesChanged(KEY, { dirs: [""] }); await frame(); await flush(30);
    // back to the root of the files, then into attached/
    const up = [...root.querySelectorAll("button, [role=button]")].find((b) => /up|root|files/i.test(b.getAttribute("aria-label") ?? "") );
    if (up) { up.dispatchEvent(new dom.window.Event("click", { bubbles: true })); await frame(); await flush(20); }
    const go = [...root.querySelectorAll(".fp-tile")].find((t) => t.textContent.includes("attached"));
    assert.ok(go, "the root is shown: " + root.textContent.slice(0, 200));
    go.dispatchEvent(new dom.window.Event("dblclick", { bubbles: true }));
    await frame(); await flush(30);
    await until(() => state("photo.png") === "drawn");   // the tile's effect runs on a timer: wait for it, not a fixed time
    assert.deepEqual(asked(), ["attached/3fa91c2/photo.png"]);
    assert.equal(state("photo.png"), "drawn");
    assert.ok(tile("photo.png").querySelector("img.fp-thumb"));
});

// --- the panel's own tree: a mount, a closed folder, a changed session, a tile that scrolls away ---
// These drive a FilesTree and the grid drawn from it (the panel's two halves), so a test can read its loader: what waits, what is cached.

let tree, draw, watched, release;
/** A tree over the fake host, its grid drawn in `agent`. The viewport is a recorded one: every tile reports in view when watched,
 *  and a test can report one out of view through `watched`. `hold` keeps every thumbnail answer back until `release()`. */
async function treeSetup(t, children, { mount, hold = false } = {}) {
    const realIO = globalThis.IntersectionObserver;
    watched = [];
    globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { watched.push({ el, cb: this.cb }); queueMicrotask(() => this.cb([{ target: el, isIntersecting: true }])); } disconnect() {} };
    t.after(() => { globalThis.IntersectionObserver = realIO; release(); });   // and any hold, so a failed row leaves none on the shared lane
    decodeMode = "ok"; decodes.length = 0; held.length = 0;
    host = new FakeHost({ runtimes: [runtime], sessions: [{ summary }] });
    host.setFiles(KEY, [{ name: "agent", children }]);
    release = hold ? host.holdThumbnails() : () => undefined;
    store = new ChatStore(host);
    store.start(); await flush();
    store.open(KEY); await flush();
    root = document.createElement("div");
    document.body.innerHTML = ""; document.body.appendChild(root);
    tree = new FilesTree(store, KEY, mount);
    draw = () => render(h(FilesPanelView, { dirs: Object.fromEntries(tree.dirs.value), mode: "grid", cwd: "agent", mount, thumbs: tree.thumbs }), root);
    tree.open(""); tree.open("agent");
    await settle(() => { const d = tree.dirs.value.get("agent"); return !!d && !d.loading; });
}
/** `until`, drawing the grid again at each step so the tiles follow the tree. */
const settle = (done, cap = 400) => until(() => { draw?.(); return done(); }, cap);
const cached = (name, over = {}) => tree.thumbs.cache.has(thumbKey(`agent/${name}`, over.size ?? 100, over.mtimeMs ?? 1795100000000));

test("a mount listed in the grid is asked no thumbnail even from a runtime that draws them: each tile is the kind icon", async (t) => {
    await treeSetup(t, [file("a.png"), file("b.jpg")], { mount: "files" });
    assert.equal(runtime.capabilities.fileThumbnails, true);
    await settle(() => !!tile("a.png") && !!tile("b.jpg"));
    assert.ok(tile("a.png") && tile("b.jpg"), "both tiles are drawn");
    // nothing must happen: poll a bounded stretch (long enough for the tiles' effects to run) that ends early only if a request goes out
    await settle(() => asked().length > 0);
    assert.deepEqual(asked(), [], "no thumbnail request");
    assert.equal(tree.thumbs.inFlight, 0);
    assert.deepEqual(tree.thumbs.waiting, []);
    for (const n of ["a.png", "b.jpg"]) {
        assert.equal(state(n), "icon", n);
        assert.equal(tile(n).querySelector("img"), null, n);
        assert.ok(tile(n).querySelector(".fp-kind-icon"), `${n} is the kind icon`);
    }
});

test("closing a folder withdraws its queued requests and drops the pictures it held", async (t) => {
    await treeSetup(t, [file("a.png")]);
    await settle(() => state("a.png") === "drawn");
    assert.ok(cached("a.png"), "a picture is held");
    release = host.holdThumbnails();
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png"), ...Array.from({ length: 6 }, (_, i) => file(`p${i}.png`))] }]);
    tree.relist(["agent"]);
    await settle(() => asked().length === 5 && tree.thumbs.waiting.length === 2);
    assert.equal(asked().length, 5, "a.png and the four in the window");
    assert.equal(tree.thumbs.waiting.length, 2, "two more are queued");
    tree.close("agent");
    assert.deepEqual(tree.thumbs.waiting, [], "the queued requests are withdrawn");
    assert.equal(cached("a.png"), false, "and the picture is no longer held");
    release();
    await settle(() => tree.thumbs.inFlight === 0);
    assert.equal(asked().length, 5, "a withdrawn request is never sent");
    for (let i = 0; i < 6; i++) assert.equal(cached(`p${i}.png`), false, `p${i}.png`);
});

test("clearing the tree (the session or the runtime changed) drops its pictures and discards an answer still on its way", async (t) => {
    await treeSetup(t, [file("a.png")]);
    await settle(() => state("a.png") === "drawn");
    assert.ok(cached("a.png"), "a picture is held");
    release = host.holdThumbnails();
    host.setFiles(KEY, [{ name: "agent", children: [file("a.png"), file("p.png")] }]);
    tree.relist(["agent"]);
    await settle(() => asked().includes("agent/p.png") && tree.thumbs.inFlight === 1);
    assert.equal(tree.thumbs.inFlight, 1, "p.png is in flight");
    tree.clear();
    assert.equal(cached("a.png"), false, "the picture is no longer held");
    // the same folder listed again, so the late answer's path is shown once more and only the tree's generation can refuse it
    tree.open(""); tree.open("agent");
    await settle(() => { const d = tree.dirs.value.get("agent"); return !!d && !d.loading; });
    release();
    await settle(() => tree.thumbs.inFlight === 0);
    assert.equal(cached("p.png"), false, "nothing was cached from the answer that was on its way");
    assert.equal(state("p.png") === "drawn", false, "and nothing is drawn from it");
    assert.equal(asked().filter((p) => p === "agent/p.png").length, 1);
});

test("a tile that leaves the scroll box before its request is sent is withdrawn from the queue and never sent", async (t) => {
    const files = Array.from({ length: 5 }, (_, i) => file(`p${i}.png`));
    await treeSetup(t, files, { hold: true });
    await settle(() => asked().length === 4 && tree.thumbs.waiting.length === 1);
    assert.deepEqual(tree.thumbs.waiting, ["agent/p4.png"], "the fifth waits for a slot");
    const w = watched.findLast((o) => o.el.querySelector(".fp-name")?.textContent === "p4.png");
    assert.ok(w, "its tile is watched");
    w.cb([{ target: w.el, isIntersecting: false }]);
    assert.deepEqual(tree.thumbs.waiting, [], "it left the box: no longer waiting");
    release();
    await settle(() => ["p0", "p1", "p2", "p3"].every((n) => state(`${n}.png`) === "drawn"));
    await settle(() => asked().includes("agent/p4.png"), 40);
    assert.deepEqual(asked().sort(), ["agent/p0.png", "agent/p1.png", "agent/p2.png", "agent/p3.png"], "p4.png was never sent");
});
