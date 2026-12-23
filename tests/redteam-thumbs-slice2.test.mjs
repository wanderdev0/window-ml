// redteam-thumbs-slice2.test.mjs — RED TEAM for thumbnails slice 2 (#2602, docs/spec/FILE_THUMBNAILS.md, "What the
// panel may ask for, and a file that is hidden or gone"): the grid's files.thumbnail requests name only a path the
// current listing of the open folder shows as a visible raster file, and a picture is never drawn or kept for an
// entry hidden, masked or gone. Written failing-first against 12883e78 (the spec), so the rows go green when the chat
// page's grid draws thumbnails; the FakeHost seams are its own (holdThumbnails, FakeFsNode.thumb, data-thumb,
// img.fp-thumb, HTMLImageElement.decode, IntersectionObserver).
//
// Every row drives the real FilesPanel over ChatStore and FakeHost; nothing reads source text or a cache variable.
// The cache is observed only by behaviour: after a re-scroll or re-listing the panel either asks again or does not,
// and a picture node is present or not.
//
//  T1  only the visible image of the listing is asked (hidden, masked, non-image, folder, another folder's file: not).
//  T1b the tree and list views and a closed folder ask nothing; the grid asks only its open folder's visible images.
//  T2  only the raster extensions the spec lists are asked; the rest are not.
//  T3  a path named in page text (a link, a model line) outside the current listing is never asked.
//  T4  after a folder change no request names a path from the previous listing.
//  T5  after a session or runtime switch no request names the previous session's path.
//  T6  no fileThumbnails capability, or an unsupported/failed answer: no picture, no notice, icon stays, no retry.
//  T7  a file hidden after its picture was drawn loses the picture and the cache entry at the next listing.
//  T8  the same when a listing marks the entry masked.
//  T9  a deleted file's picture is gone; a new file at its path asks again and never draws the old picture first.
//  T9b a rename by listing: the old path draws nothing, the new path asks fresh and is not served from the old entry.
//  T10 (todo) a deleted attachment's transcript slot draws no thumbnail — waits on the file-actions build.
//  T11 a late answer for a file hidden meanwhile draws nothing and is not cached.
//  T12 the same for masked.
//  T13 the same for deleted.
//  T14 the same for renamed: the new path asks its own answer.
//  T15 at most four files.thumbnail commands are outstanding per runtime until answers are released.
//  T16 (todo) the person's own hide/rename/delete drops the picture on the action's answer — waits on the file-actions
//     build (FakeHost has no files.delete or files.rename yet).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://extension.test/" });
Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle,
    HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot,
    MutationObserver: dom.window.MutationObserver,
});
// jsdom decodes no image: a picture is accepted as soon as its decode resolves.
dom.window.HTMLImageElement.prototype.decode = () => Promise.resolve();

// Every IntersectionObserver reports its targets as intersecting, and revealAll() reports them again (a re-scroll).
const observers = new Set();
class StubIntersectionObserver {
    constructor(cb) { this.cb = cb; this.targets = new Set(); observers.add(this); }
    observe(target) { this.targets.add(target); queueMicrotask(() => this.fire([...this.targets])); }
    unobserve(target) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); observers.delete(this); }
    takeRecords() { return []; }
    fire(targets) {
        const live = targets.filter((t) => this.targets.has(t));
        if (!live.length) return;
        this.cb(live.map((target) => ({ target, isIntersecting: true, intersectionRatio: 1, boundingClientRect: target.getBoundingClientRect?.() ?? {}, intersectionRect: {}, rootBounds: null, time: 0 })), this);
    }
}
dom.window.IntersectionObserver = globalThis.IntersectionObserver = StubIntersectionObserver;
const revealAll = () => { for (const o of [...observers]) o.fire([...o.targets]); };

const { h, render } = createRequire(import.meta.url)("preact");
const { FilesPanel, filesMode } = await import("../src/chat/files-panel.tsx");

const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const frame = () => new Promise((r) => setTimeout(r, 60));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(done, cap = 3000) {
    const end = Date.now() + cap;
    for (;;) { if (done()) return true; if (Date.now() >= end) return !!done(); await wait(20); }
}

const KEY = "r:aaaa0001";
const grants = [{ scope: "view" }, { scope: "drive" }];
const rt = (id = "r", caps = {}) => ({
    id, name: id, kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION,
    capabilities: { chat: true, agent: true, fileThumbnails: true, ...caps }, grants,
});
const summary = (runtime, hash) => ({
    id: { runtime, hash }, kind: "agent", status: "idle", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true,
});
const file = (name, over = {}) => ({ name, size: 2048, mtimeMs: 1795100000000, ...over });
const img = (name, over = {}) => file(name, over);
const dir = (name, children) => ({ name, children });

let host, store, root;
/** One FakeHost, one ChatStore over it, one mount root. `files` maps a session key to its `/files/` tree. */
async function setup(files, runtimes = [rt()]) {
    const sessions = Object.keys(files).map((k) => {
        const [runtime, hash] = k.split(":");
        return { summary: summary(runtime, hash) };
    });
    host = new FakeHost({ runtimes, sessions });
    for (const [k, tree] of Object.entries(files)) host.setFiles(k, tree);
    store = new ChatStore(host);
    store.start();
    await flush();
    root = document.createElement("div");
    document.body.innerHTML = "";
    document.body.appendChild(root);
}
const open = async (key = KEY) => { store.open(key); await flush(); };
async function mountMode(mode = "grid", key = KEY) {
    filesMode.value = mode;
    render(h(FilesPanel, { store, sessionKey: key }), root);
    await frame();
    revealAll();
    await flush(8);
}
const mountGrid = (key = KEY) => mountMode("grid", key);
const unmount = () => render(null, root);

const thumbs = () => host.commands.filter((c) => c.type === "files.thumbnail");
const thumbPaths = () => thumbs().map((c) => c.path);
const countFor = (path) => thumbPaths().filter((p) => p === path).length;
const tiles = () => [...root.querySelectorAll(".fp-tilewrap")];
const tileOf = (label) => tiles().find((w) => w.querySelector(".fp-name")?.textContent === label) ?? null;
const stateOf = (label) => {
    const w = tileOf(label);
    if (!w) return null;
    const marked = w.querySelector("[data-thumb]");
    const picture = w.querySelector("img.fp-thumb");
    return { thumb: marked?.getAttribute("data-thumb") ?? null, img: picture, icon: !!w.querySelector(".fp-kind-icon") };
};
const drawn = (label) => { const s = stateOf(label); return !!s && s.thumb === "drawn" && !!s.img && s.img.getAttribute("alt") === "" && !s.icon; };
const iconOnly = (label) => { const s = stateOf(label); return !!s && !s.img; };
const pictures = () => [...root.querySelectorAll("img.fp-thumb")];
const notices = () => [...root.querySelectorAll("[role=alert], .fp-error")].map((el) => el.textContent ?? "").filter(Boolean);

beforeEach(() => { if (root) unmount(); filesMode.value = "tree"; });

// --- T1, T1b: only a visible raster file of the open folder's grid is asked ---

test("RED TEAM (THUMBNAILS slice 2): the grid asks only for the visible image of its listing — never hidden, masked, a non-image, a folder or another folder's file", async () => {
    await setup({ [KEY]: [
        img("visible.png"), img("hidden.png", { hidden: true }), img("[REDACTED:secret].png"),
        file("notes.txt"), dir("folder", [img("deep.png")]),
    ] });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("visible.png")), "control: the visible image's pictures did not draw");
    await wait(120);
    assert.deepEqual(thumbPaths(), ["visible.png"], "a path outside the visible raster images of the listing was asked");
    assert.equal(thumbs()[0].session.hash, "aaaa0001");
    assert.equal(thumbs()[0].session.runtime, "r");
});

test("RED TEAM (THUMBNAILS slice 2): the tree and list views and a closed folder ask nothing; only the open folder's grid asks", async () => {
    await setup({ [KEY]: [img("root.png"), dir("folder", [img("inside.png")])] });
    await open();
    await mountMode("tree");
    await wait(150);
    assert.equal(thumbs().length, 0, "the tree view asked for a thumbnail");
    unmount();
    await mountMode("list");
    await wait(150);
    assert.equal(thumbs().length, 0, "the list view asked for a thumbnail");
    unmount();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("root.png")), "control: the grid's own visible image did not draw");
    await wait(120);
    assert.deepEqual(thumbPaths(), ["root.png"], "a closed folder's image was asked");
});

// --- T2: the extensions ---

test("RED TEAM (THUMBNAILS slice 2): the grid asks only the decodable raster extensions the spec lists, never svg, heic, tif, tiff, avif or ico", async () => {
    const raster = ["a.png", "b.jpg", "c.jpeg", "d.gif", "e.webp", "f.bmp"];
    const other = ["g.svg", "h.heic", "i.tif", "j.tiff", "k.avif", "l.ico"];
    await setup({ [KEY]: [...raster, ...other].map((n) => img(n)) });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => thumbPaths().length >= raster.length, 1500), "the raster images were not asked");
    await wait(150);
    assert.deepEqual([...thumbPaths()].sort(), [...raster].sort(), "the asked paths are not exactly the listed raster extensions");
});

// --- T3: paths named outside the current listing ---

test("RED TEAM (THUMBNAILS slice 2): a path named in a rendered link or model text is never asked unless the current listing shows it", async () => {
    await setup({ [KEY]: [img("visible.png"), dir("agent", [img("linked.png"), img("mentioned.png"), img("transcript.png")])] });
    await open();
    // The page carries a link and model-style text naming images that are NOT in the listing being drawn.
    const text = document.createElement("div");
    text.innerHTML = '<a href="/files/agent/linked.png">chart</a> see agent/mentioned.png and ![x](/files/agent/transcript.png)';
    document.body.appendChild(text);
    await mountGrid();
    assert.ok(await waitFor(() => drawn("visible.png")), "control: the listed visible image did not draw");
    await wait(150);
    assert.deepEqual(thumbPaths(), ["visible.png"], "a path named outside the current listing was asked");
});

// --- T4, T5: folder, session and runtime changes ---

test("RED TEAM (THUMBNAILS slice 2): after a folder change no files.thumbnail request names a path from the previous listing", async () => {
    await setup({ [KEY]: [dir("one", [img("one.png")]), dir("two", [img("two.png")])] });
    await open();
    await mountGrid();
    await wait(120);
    assert.equal(thumbs().length, 0, "the root holds no image yet a thumbnail was asked");
    const click = async (el, type = "click") => { assert.ok(el, `missing element in: ${root.innerHTML.slice(0, 300)}`); el.dispatchEvent(new dom.window.Event(type, { bubbles: true })); await frame(); revealAll(); await flush(8); };
    await click(tileOf("one")?.querySelector("button, .fp-tile"), "dblclick");
    assert.ok(await waitFor(() => tileOf("one.png")), "control: a double click on folder one did not change the listing");
    assert.ok(await waitFor(() => drawn("one.png")), "control: the first folder's image did not draw");
    assert.deepEqual(thumbPaths(), ["one/one.png"]);
    await click(root.querySelector(".fp-up"));
    assert.ok(await waitFor(() => tileOf("two")), "the way up did not return to the root");
    await click(tileOf("two")?.querySelector("button, .fp-tile"), "dblclick");
    assert.ok(await waitFor(() => tileOf("two.png")), "control: a double click on folder two did not change the listing");
    assert.ok(await waitFor(() => drawn("two.png")), "the second folder's image did not draw");
    await wait(120);
    assert.deepEqual([...thumbPaths()].sort(), ["one/one.png", "two/two.png"], "a request named a path from the previous listing");
    assert.equal(countFor("one/one.png"), 1);
});

test("RED TEAM (THUMBNAILS slice 2): after a session or runtime switch no request names a path of the previous session, and each command carries the shown session", async () => {
    const KB = "r:bbbb0002", KC = "r2:cccc0003";
    await setup({ [KEY]: [img("alpha.png")], [KB]: [img("beta.png")], [KC]: [img("gamma.png")] }, [rt(), rt("r2")]);
    await open(KEY);
    await mountGrid(KEY);
    assert.ok(await waitFor(() => drawn("alpha.png")), "control: the first session's image did not draw");
    unmount();
    await open(KB);
    await mountGrid(KB);
    assert.ok(await waitFor(() => drawn("beta.png")), "control: the second session's image did not draw");
    unmount();
    await open(KC);
    await mountGrid(KC);
    assert.ok(await waitFor(() => drawn("gamma.png")), "control: the other runtime's image did not draw");
    await wait(120);
    assert.deepEqual([...thumbPaths()].sort(), ["alpha.png", "beta.png", "gamma.png"], "a request named a path from the previous session");
    assert.deepEqual(thumbs().map((c) => `${c.session.runtime}:${c.session.hash}:${c.path}`), [
        `r:aaaa0001:alpha.png`, `r:bbbb0002:beta.png`, `r2:cccc0003:gamma.png`,
    ]);
});

// --- T6: no capability, and unsupported/failed answers ---

test("RED TEAM (THUMBNAILS slice 2): a runtime without fileThumbnails is asked nothing, and an unsupported or failed answer keeps the icon with no notice and no retry", async () => {
    const noCap = rt();
    delete noCap.capabilities.fileThumbnails;
    await setup({ [KEY]: [img("a.png")] }, [noCap]);
    await open();
    await mountGrid();
    await wait(250);
    assert.equal(thumbs().length, 0, "a runtime that does not list fileThumbnails was asked");
    const s = stateOf("a.png");
    assert.ok(s && s.icon && !s.img, "the tile did not keep its kind icon");
    assert.deepEqual(notices(), [], "the panel showed a notice");

    unmount();
    await setup({ [KEY]: [img("refuse.png", { thumb: "refuse" }), img("bad.png", { thumb: "error" }), img("ok.png")] });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("ok.png")), "control: the visible image drawn normally did not draw");
    assert.ok(await waitFor(() => countFor("refuse.png") >= 1 && countFor("bad.png") >= 1), "the refused and failed tiles were not asked");
    await wait(120);
    for (const [name, label] of [["refuse.png", "refused"], ["bad.png", "failed"]]) {
        const st = stateOf(name);
        assert.ok(st && st.icon && !st.img && st.thumb !== "drawn", `the ${label} tile drew a picture or lost its icon`);
    }
    assert.deepEqual(notices(), [], "an unsupported or failed answer showed a notice");
    const before = countFor("refuse.png") + countFor("bad.png");
    revealAll();
    await wait(200);
    assert.equal(countFor("refuse.png"), 1, "a refused file was asked again on re-scroll");
    assert.equal(countFor("bad.png"), 1, "a failed file was asked again on re-scroll");
    assert.ok(before >= 2);
});

// --- T7, T8: hidden and masked after the picture was drawn ---

test("RED TEAM (THUMBNAILS slice 2): a file hidden after its picture was drawn loses the picture and the cache entry at the next listing", async () => {
    await setup({ [KEY]: [img("pic.png")] });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("pic.png")), "control: the picture drew");
    assert.equal(countFor("pic.png"), 1);
    host.setFiles(KEY, [img("pic.png", { hidden: true })]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => !drawn("pic.png") && iconOnly("pic.png")), "the picture stayed after the listing marked the file hidden");
    assert.equal(countFor("pic.png"), 1, "a hidden entry was asked");
    revealAll();
    await wait(150);
    assert.equal(countFor("pic.png"), 1, "re-scrolling asked a hidden entry");
    // The cache entry is gone: showing the file again asks anew and draws only after that answer.
    host.setFiles(KEY, [img("pic.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("pic.png") === 2 && drawn("pic.png")), "showing the file again did not ask anew (the dropped picture was cached)");
});

test("RED TEAM (THUMBNAILS slice 2): an entry a listing marks masked loses its picture and its cache entry, and is never asked while masked", async () => {
    await setup({ [KEY]: [img("pic.png")] });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("pic.png")), "control: the picture drew");
    assert.equal(countFor("pic.png"), 1);
    host.setFiles(KEY, [img("[REDACTED:secret].png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => tileOf("[REDACTED:secret].png") && pictures().length === 0), "the picture stayed after the listing marked the entry masked");
    assert.ok(iconOnly("[REDACTED:secret].png"), "the masked tile did not draw its kind icon");
    revealAll();
    await wait(150);
    assert.equal(thumbPaths().filter((p) => p.includes("REDACTED")).length, 0, "a masked entry was asked");
    assert.equal(countFor("pic.png"), 1);
    host.setFiles(KEY, [img("pic.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("pic.png") === 2 && drawn("pic.png")), "showing the file unmasked again did not ask anew (the dropped picture was cached)");
});

// --- T9, T9b: deleted and renamed by listing ---

test("RED TEAM (THUMBNAILS slice 2): a deleted file's picture is gone, and a new file at its path asks again and never draws the old picture first", async () => {
    await setup({ [KEY]: [img("pic.png")] });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("pic.png")), "control: the picture drew");
    assert.equal(countFor("pic.png"), 1);
    host.setFiles(KEY, [img("other.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => tileOf("pic.png") === null), "the deleted file's tile stayed");
    assert.equal(tileOf("pic.png"), null);
    // A new file at the same path with a new size/time: hold its answer and check the old picture is not served first.
    const release = host.holdThumbnails();
    host.setFiles(KEY, [img("pic.png", { size: 9999, mtimeMs: 1795100099000 })]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("pic.png") === 2), "the new file at the same path was not asked");
    await wait(180);
    assert.equal(drawn("pic.png"), false, "the old picture was drawn for the new file before its own answer");
    release();
    assert.ok(await waitFor(() => drawn("pic.png")), "the new answer's picture did not draw");
});

test("RED TEAM (THUMBNAILS slice 2): a rename by listing draws nothing under the old path, and the new path asks fresh and is not served from the old entry", async () => {
    await setup({ [KEY]: [img("old.png")] });
    await open();
    await mountGrid();
    assert.ok(await waitFor(() => drawn("old.png")), "control: the picture drew");
    assert.equal(countFor("old.png"), 1);
    host.setFiles(KEY, [img("renamed.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => drawn("renamed.png")), "the renamed file did not draw");
    assert.equal(tileOf("old.png"), null, "the old path still has a tile");
    assert.equal(countFor("old.png"), 1, "the old path was asked again after the rename");
    assert.equal(countFor("renamed.png"), 1, "the new path did not ask fresh for its own picture");
    assert.equal(pictures().length, 1);
});

// --- T10 (deferred) ---

test("RED TEAM (THUMBNAILS slice 2): a deleted attachment's transcript slot draws no thumbnail", { todo: "deferred to the file-actions build: FakeHost has no files.delete and no attachment transcript slot exists to render yet (FILE_MANAGE.md, 'A deleted attachment that history still shows')" }, () => {
    assert.fail("write this row with the file-actions build");
});

// --- T11 to T14: a late answer for an entry that is hidden, masked, deleted or renamed meanwhile ---

test("RED TEAM (THUMBNAILS slice 2): a held answer for a file hidden meanwhile draws nothing and is not cached; an uninterrupted answer draws and is cached", async () => {
    await setup({ [KEY]: [img("pic.png"), img("control.png")] });
    await open();
    const release = host.holdThumbnails();
    await mountGrid();
    assert.ok(await waitFor(() => countFor("pic.png") === 1 && countFor("control.png") === 1), "the visible images were not asked");
    host.setFiles(KEY, [img("pic.png", { hidden: true }), img("control.png")]);
    host.filesChanged(KEY);
    await frame();
    release();
    assert.ok(await waitFor(() => drawn("control.png")), "control: the uninterrupted answer did not draw");
    await wait(150);
    assert.equal(drawn("pic.png"), false, "the released answer drew a picture for a hidden entry");
    assert.ok(iconOnly("pic.png"), "the hidden tile lost its kind icon");
    // Showing it again asks anew and never serves the released picture; the control stays cached.
    host.setFiles(KEY, [img("pic.png"), img("control.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("pic.png") === 2 && drawn("pic.png")), "showing the file again did not ask anew (the late answer was cached)");
    assert.equal(countFor("control.png"), 1, "the control's cached picture was asked again");
});

test("RED TEAM (THUMBNAILS slice 2): a held answer for an entry turned masked meanwhile draws nothing and is not cached", async () => {
    await setup({ [KEY]: [img("pic.png"), img("control.png")] });
    await open();
    const release = host.holdThumbnails();
    await mountGrid();
    assert.ok(await waitFor(() => countFor("pic.png") === 1 && countFor("control.png") === 1), "the visible images were not asked");
    host.setFiles(KEY, [img("[REDACTED:secret].png"), img("control.png")]);
    host.filesChanged(KEY);
    await frame();
    release();
    assert.ok(await waitFor(() => drawn("control.png")), "control: the uninterrupted answer did not draw");
    await wait(150);
    assert.equal(pictures().length, 1, "the released answer drew a picture for a masked entry or an absent path");
    assert.ok(iconOnly("[REDACTED:secret].png"), "the masked tile lost its kind icon");
    host.setFiles(KEY, [img("pic.png"), img("control.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("pic.png") === 2 && drawn("pic.png")), "showing the file again did not ask anew (the late answer was cached)");
    assert.equal(countFor("control.png"), 1, "the control's cached picture was asked again");
});

test("RED TEAM (THUMBNAILS slice 2): a held answer for a file deleted meanwhile draws nothing and is not cached", async () => {
    await setup({ [KEY]: [img("pic.png"), img("control.png")] });
    await open();
    const release = host.holdThumbnails();
    await mountGrid();
    assert.ok(await waitFor(() => countFor("pic.png") === 1 && countFor("control.png") === 1), "the visible images were not asked");
    host.setFiles(KEY, [img("control.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => tileOf("pic.png") === null), "the deleted file's tile stayed");
    release();
    assert.ok(await waitFor(() => drawn("control.png")), "control: the uninterrupted answer did not draw");
    await wait(150);
    assert.equal(pictures().length, 1, "the deleted file's released answer drew a picture");
    host.setFiles(KEY, [img("pic.png"), img("control.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("pic.png") === 2 && drawn("pic.png")), "the deleted file's path back asked nothing (the late answer was cached)");
    assert.equal(countFor("control.png"), 1, "the control's cached picture was asked again");
});

test("RED TEAM (THUMBNAILS slice 2): a held answer for a renamed file draws nothing under the old path, and the new path asks its own answer", async () => {
    await setup({ [KEY]: [img("old.png"), img("control.png")] });
    await open();
    const release = host.holdThumbnails();
    await mountGrid();
    assert.ok(await waitFor(() => countFor("old.png") === 1 && countFor("control.png") === 1), "the visible images were not asked");
    host.setFiles(KEY, [img("renamed.png"), img("control.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("renamed.png") === 1), "the new path was not asked");
    await wait(120);
    assert.equal(drawn("renamed.png"), false, "the new path drew before its own answer (the old entry's picture)");
    release();
    assert.ok(await waitFor(() => drawn("renamed.png") && drawn("control.png")), "the new path's own answer or the control did not draw");
    assert.equal(pictures().length, 2);
    host.setFiles(KEY, [img("old.png"), img("renamed.png"), img("control.png")]);
    host.filesChanged(KEY);
    assert.ok(await waitFor(() => countFor("old.png") === 2 && drawn("old.png")), "the old path back did not ask anew (the late answer was cached)");
    assert.equal(countFor("renamed.png"), 1, "the renamed file's cached picture was asked again");
    assert.equal(countFor("control.png"), 1, "the control's cached picture was asked again");
});

// --- T15: four outstanding per runtime ---

test("RED TEAM (THUMBNAILS slice 2): at most four files.thumbnail commands are outstanding per runtime until answers are released", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `img${String(i).padStart(2, "0")}.png`);
    await setup({ [KEY]: names.map((n) => img(n)) });
    await open();
    const release = host.holdThumbnails();
    await mountGrid();
    assert.ok(await waitFor(() => thumbs().length >= 4, 1500), "no thumbnail was asked");
    await wait(200);
    assert.equal(thumbs().length, 4, "the panel sent more than four outstanding thumbnail commands for one runtime");
    for (let i = 0; i < 12 && thumbs().length < names.length; i++) { release(); await wait(100); }
    assert.ok(await waitFor(() => thumbs().length === names.length, 1500), `only ${thumbs().length} of ${names.length} were asked after releasing`);
    release();
    await wait(150);
    assert.deepEqual([...thumbPaths()].sort(), [...names].sort(), "the released tiles' paths are not the twelve listed images, once each");
});

// --- T16 (deferred) ---

test("RED TEAM (THUMBNAILS slice 2): the person's own hide, rename or delete drops the picture and cache entry on the action's answer", { todo: "deferred to the file-actions build: FakeHost has no files.delete or files.rename yet, so the panel's own action cannot be driven" }, () => {
    assert.fail("write this row with the file-actions build");
});
