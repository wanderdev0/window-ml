// files-panel-roots.test.mjs — the files panel showing a session's folders on disk (src/chat/files-panel.tsx, files-roots.ts) over the fake host:
// choosing one from the path bar, what its rows offer, its preview and thumbnails, names from disk, a refused cursor, and a root listed under a new token.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { MOUNT_SENTENCE } from "../src/session/files-mount-say.ts";
import { ROOT_GONE, RENEWALS_APART_MS, RENEWALS_MAX } from "../src/chat/files-roots.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window) });
const { h, render } = createRequire(import.meta.url)("preact");
const { FilesPanel, filesMode } = await import("../src/chat/files-panel.tsx");
const { FilePreviewOverlay, filePreviewOpen, previewSteps, closeFilePreview, openFilePreview, noteListing } = await import("../src/chat/file-preview.tsx");
const { requestFileGoTo } = await import("../src/sidebar/transcript/file-goto.ts");

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
const frame = () => new Promise((r) => setTimeout(r, 60));
async function until(done, cap = 500) { for (let i = 0; i < cap && !done(); i++) await tick(); }
/** Let effects (a frame away in jsdom) and the listings they ask for finish. */
const settle = async () => { for (let i = 0; i < 4; i++) { await frame(); await flush(); } };

const KEY = "r:aaaa0001";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true, fileThumbnails: true, manageFiles: true, readFiles: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const dir = (name, children) => ({ name, children });
const text = (name, body) => file(name, { preview: { text: body } });

const SHELF = () => [dir("attached", []), dir("agent", [file("shelf.txt")])];
const ROOTS = () => [
    { name: "work", children: [dir("a", [dir("deep", [file("d.txt")])]), dir("b", [file("b1.txt")]), text("read.md", "root text"), file("pic.png")] },
    { name: "notes", children: [file("ideas.md")] },
];

let host, store, root, over;
afterEach(() => { closeFilePreview(); if (root) render(null, root); if (over) render(null, over); store?.dispose(); filesMode.value = "tree"; });

async function setup({ roots = ROOTS(), mode = "tree", pageSize, caps = {} } = {}) {
    host = new FakeHost({ runtimes: [{ ...runtime, capabilities: { ...runtime.capabilities, ...caps } }], sessions: [{ summary }] });
    host.setFiles(KEY, SHELF());
    host.setRoots(KEY, roots);
    if (pageSize) host.filesPageSize = pageSize;
    store = new ChatStore(host);
    store.start(); await flush();
    store.open(KEY); await flush();
    filesMode.value = mode;
    document.body.innerHTML = "";
    root = document.createElement("div"); over = document.createElement("div");
    document.body.append(root, over);
    render(h(FilesPanel, { store, sessionKey: KEY }), root);
    render(h(FilePreviewOverlay, { store }), over);
    await settle();
}

const fire = async (el, type, init = {}) => {
    assert.ok(el, `nothing to ${type} in: ${root.textContent.slice(0, 300)}`);
    const E = type.startsWith("key") ? dom.window.KeyboardEvent : dom.window.MouseEvent;
    el.dispatchEvent(new E(type, { bubbles: true, cancelable: true, ...init }));
    await flush();
};
const click = (el) => fire(el, "click");
/** A row or tile by the name it shows. */
const row = (label) => [...root.querySelectorAll(".fp-body [data-sel]")].find((r) => r.querySelector(".fp-name")?.textContent === label);
const names = () => [...root.querySelectorAll(".fp-body .fp-name")].map((n) => n.textContent);
const open = async (label) => { await click(row(label)); await fire(row(label), "dblclick"); await settle(); };
const rootButton = () => root.querySelector(".fp-root");
const items = () => [...root.querySelectorAll('.fp-root-menu [role="menuitemradio"]')];
const item = (label) => items().find((i) => i.querySelector(".chat-menu-label").textContent === label);
const choose = async (label) => { await click(rootButton()); await frame(); await click(item(label)); await settle(); };
const crumbs = () => [...root.querySelectorAll(".fp-crumb")].map((c) => c.textContent);
/** The `files.list` commands since `from`, as `[path, mount]`, the store's own one-entry roots listings left out. */
const listed = (from = 0) => host.commands.slice(from).filter((c) => c.type === "files.list" && c.limit !== 1).map((c) => c.path);
const note = () => root.querySelector(".fp-path-err")?.textContent ?? null;

// --- choosing a root from the path bar ---

test("with no roots the path bar's root segment is the plain \"Files\" button", async () => {
    await setup({ roots: [] });
    assert.equal(rootButton(), null);
    assert.deepEqual(crumbs(), ["Files"]);
});

test("the root segment opens a menu of Files and each root, the current one checked; choosing a root lists it by token", async () => {
    await setup();
    assert.equal(rootButton().getAttribute("aria-haspopup"), "menu");
    await click(rootButton()); await frame();
    assert.deepEqual(items().map((i) => i.querySelector(".chat-menu-label").textContent), ["Files", "work", "notes"]);
    assert.deepEqual(items().map((i) => i.getAttribute("aria-checked")), ["true", "false", "false"]);
    assert.equal(document.activeElement, items()[0], "focus is on the current choice");
    await fire(items()[0], "keydown", { key: "ArrowDown" });
    assert.equal(document.activeElement, items()[1]);
    await fire(items()[1], "keydown", { key: "Escape" });
    assert.equal(items().length, 0, "Escape closes");
    assert.equal(document.activeElement, rootButton(), "and gives the focus back");

    const from = host.commands.length;
    await choose("work");
    assert.deepEqual(crumbs(), ["work"]);
    assert.deepEqual(names(), ["a", "b", "read.md", "pic.png"]);
    const sent = host.commands.slice(from).find((c) => c.type === "files.list");
    assert.ok(sent.mount && sent.mount !== "work", "the command carries the runtime's token");
    assert.equal(document.body.innerHTML.includes(sent.mount), false, "and no token is drawn");
    await click(rootButton()); await frame();
    assert.deepEqual(items().map((i) => i.getAttribute("aria-checked")), ["false", "true", "false"]);
});

test("choosing another root starts at its top with a fresh history and a fresh tree", async () => {
    await setup({ mode: "list" });
    await choose("work");
    await open("a");
    assert.equal(root.querySelector('[aria-label="Back"]').disabled, false);
    await choose("notes");
    assert.deepEqual(crumbs(), ["notes"]);
    assert.deepEqual(names(), ["ideas.md"]);
    assert.equal(root.querySelector('[aria-label="Back"]').disabled, true);
    await choose("work");
    assert.deepEqual(crumbs(), ["work"], "at its top again");
    await click(root.querySelector('[aria-label="Tree view"]')); await settle();
    assert.equal(row("deep"), undefined, "nothing is still open");
});

test("a chosen root that leaves the listing goes back to the session's files and says so", async () => {
    await setup();
    await choose("work");
    await open("read.md");
    assert.ok(filePreviewOpen.value);
    host.setRoots(KEY, ROOTS().filter((r) => r.name !== "work"));
    await store.refreshFilesCount(KEY);
    await settle();
    assert.deepEqual(crumbs(), ["Files"]);
    assert.equal(note(), "work is not available now");
    assert.match(over.textContent, /no longer listed/, "its open file ends too");
    assert.equal(over.textContent.includes("root text"), false);
});

test("a \"go to\" request while a root is shown switches to the session's files first", async () => {
    await setup();
    await choose("work");
    requestFileGoTo("aaaa0001", "agent/shelf.txt");
    await until(() => filePreviewOpen.value, 1500);
    await settle();
    assert.deepEqual(crumbs(), ["Files", "agent"]);
    assert.equal(filePreviewOpen.value.mount, undefined);
});

// --- a root is read-only ---

test("a root's rows offer no menu, rename, delete, drag or drop, in the tree, the list and the grid", async () => {
    for (const mode of ["tree", "list", "grid"]) {
        await setup({ mode });
        await choose("work");
        assert.equal(root.querySelectorAll(".fp-more-btn").length, 0, `${mode}: no row menu`);
        assert.equal(root.querySelectorAll("[draggable=true]").length, 0, `${mode}: nothing is dragged`);
        assert.equal(root.querySelectorAll("[data-drop]").length, 0, `${mode}: nothing takes a drop`);
        await click(row("read.md"));
        for (const what of ["Move to…", "Delete…", "Download"]) assert.equal(root.querySelector(`.fp-selbar [aria-label="${what}"]`), null, `${mode}: ${what}`);
        const from = host.commands.length;
        await fire(row("read.md"), "keydown", { key: "F2" });
        await fire(row("read.md"), "keydown", { key: "Delete" });
        assert.equal(root.querySelector(".fp-body input"), null, `${mode}: no rename field`);
        assert.equal(document.querySelector('[role="dialog"], [role="alertdialog"]'), null, `${mode}: no dialog`);
        assert.equal(host.commands.length, from, `${mode}: nothing sent`);
        render(null, root); render(null, over);
    }
});

// --- preview and thumbnails ---

test("a root's file opens in the overlay by its root: the command carries the token, and the shelf's file of that path is another", async () => {
    await setup();
    host.setFiles(KEY, [text("read.md", "shelf text")]);
    await choose("work");
    await open("read.md");
    assert.equal(filePreviewOpen.value.mount, "work");
    assert.match(over.textContent, /root text/);
    const sent = host.commands.filter((c) => c.type === "files.preview").at(-1);
    assert.ok(sent.mount && sent.mount !== "work");
    for (const what of ["Download", "Delete…", "Rename…", "Move to…"]) assert.equal(over.querySelector(`[aria-label="${what}"]`), null, what);
    assert.equal(previewSteps.value.mount, "work", "stepping is within the root");
    const next = over.querySelector('[aria-label="Next file"]');
    await click(next); await settle();
    assert.equal(filePreviewOpen.value.mount, "work", "a step stays in it");
    openFilePreview(KEY, "read.md", "read.md", "work"); await settle();
    noteListing(KEY, "read.md", undefined);
    assert.equal(filePreviewOpen.value.gone, undefined, "a shelf listing says nothing of a root's file");
    openFilePreview(KEY, "read.md", "read.md"); await settle();
    assert.match(over.textContent, /shelf text/);
    assert.equal(over.textContent.includes("root text"), false);
});

test("a root's image tile asks for its thumbnail by token", async (t) => {
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { queueMicrotask(() => this.cb([{ target: el, isIntersecting: true }])); } disconnect() {} };
    t.after(() => { globalThis.IntersectionObserver = real; });
    await setup({ mode: "grid" });
    await choose("work");
    const asked = () => host.commands.filter((c) => c.type === "files.thumbnail");
    await until(() => asked().length);
    assert.equal(asked()[0].path, "pic.png");
    assert.ok(asked()[0].mount && asked()[0].mount !== "work");
});

test("a root listed by a runtime without fileThumbnails, as over the hub, is asked no thumbnail: its image is the kind icon", async (t) => {
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { queueMicrotask(() => this.cb([{ target: el, isIntersecting: true }])); } disconnect() {} };
    t.after(() => { globalThis.IntersectionObserver = real; });
    await setup({ mode: "grid", caps: { fileThumbnails: undefined } });
    await choose("work");
    await settle();
    assert.ok(row("pic.png"), "the image is listed");
    assert.equal(host.commands.filter((c) => c.type === "files.thumbnail").length, 0);
    assert.equal(row("pic.png").getAttribute("data-thumb"), "icon");
    assert.equal(row("pic.png").querySelector("img"), null);
    assert.ok(row("pic.png").querySelector(".fp-kind-icon"), "the kind icon");
});

// --- names from disk ---

test("an invisible or direction-changing character in a name is marked in rows, the path bar, the menu, tips and the overlay", async () => {
    const bad = "x\u202Ey";
    for (const mode of ["tree", "list", "grid"]) {
        await setup({ mode, roots: [{ name: bad, children: [dir(bad, [text(`${bad}.md`, "t")])] }] });
        await choose("x⟨U+202E⟩y");
        await open("x⟨U+202E⟩y");
        await open("x⟨U+202E⟩y.md");
        for (const el of [root, over]) {
            assert.equal(el.textContent.includes("\u202E"), false, `${mode}: drawn text`);
            for (const a of el.querySelectorAll("[aria-label], [data-tip]")) assert.equal(`${a.getAttribute("aria-label")}${a.getAttribute("data-tip")}`.includes("\u202E"), false, `${mode}: ${a.className}`);
        }
        assert.ok(over.querySelector(".chat-overlay-name bdi .ctl-mark"), `${mode}: the header`);
        assert.ok(root.querySelector(".fp-crumb bdi .ctl-mark"), `${mode}: the path bar`);
        assert.ok(root.querySelector(".fp-body .fp-name bdi .ctl-mark"), `${mode}: the row`);
        assert.equal(filePreviewOpen.value.path.includes("\u202E"), true, "the path keeps the raw text");
        closeFilePreview(); render(null, root); render(null, over);
    }
});

// --- a cursor the runtime refuses ---

test("a refused cursor lists the folder again from its start, once, with no row twice", async () => {
    await setup({ pageSize: 2 });
    await choose("work");
    assert.deepEqual(names(), ["a", "b"]);
    host.rootCursors.clear();
    const from = host.commands.length;
    await click(root.querySelector(".fp-more")); await settle();
    assert.deepEqual(names(), ["a", "b", "read.md", "pic.png"]);
    assert.equal(host.commands.slice(from).filter((c) => c.type === "files.list").length, 3, "the refused page, then both from the start");
});

test("a runtime that refuses every cursor is asked once more and then its sentence is shown", async () => {
    await setup({ pageSize: 2 });
    await choose("work");
    host.handlers["files.list"] = (c) => (c.cursor ? { ok: false, error: { code: "invalid", message: MOUNT_SENTENCE.cursor } } : undefined);
    const from = host.commands.length;
    await click(root.querySelector(".fp-more")); await settle();
    assert.equal(host.commands.slice(from).filter((c) => c.type === "files.list").length, 3);
    assert.match(root.textContent, /this cursor is not one this listing gave/);
});

// --- a root listed under a new token ---

/** `work` after something else changed it: `a` gone, `b` with other files, a new file at the top. */
const CHANGED = () => [{ name: "work", children: [dir("b", [file("b2.txt")]), file("new.txt")] }, ROOTS()[1]];
/** The runtime forgets its tokens and the roots are listed again, as after its host's port closed. */
const renew = async (roots) => { if (roots) host.setRoots(KEY, roots); host.forgetRoots(); await store.refreshFilesCount(KEY); await settle(); };

for (const mode of ["tree", "list"]) {
    test(`renewed token, ${mode}: only the new content is drawn, each folder listed once, and a late answer changes nothing`, async () => {
        const roots = ROOTS();
        roots[0].children.push(dir("c", [file("old-c.txt")]));
        await setup({ mode, roots });
        await choose("work");
        if (mode === "tree") { await open("a"); await open("b"); } else await open("b");
        // an answer of the old listing, still on its way
        const release = host.holdLists();
        if (mode === "tree") await open("c"); else { await click(root.querySelector(".fp-up")); await settle(); await open("c"); }
        host.listGate = null;
        if (mode === "list") { await click(root.querySelector('[aria-label="Back"]')); await settle(); await click(root.querySelector('[aria-label="Back"]')); await settle(); }
        const from = host.commands.length;
        await renew(CHANGED());
        const paths = listed(from).sort();
        assert.deepEqual(paths, mode === "tree" ? ["", "b"] : ["", "b"], "each folder that is left, once");
        const want = mode === "tree" ? ["b", "b2.txt", "new.txt"] : ["b2.txt"];
        assert.deepEqual(names(), want);
        release(); await settle();
        assert.deepEqual(names(), want, "the late answer adds nothing");
        assert.equal(root.querySelector(".fp-error"), null);
    });
}

test("renewed token: an open folder that is gone is not opened again and draws nothing; one still there comes back", async () => {
    await setup();
    await choose("work");
    await open("a"); await open("b");
    const from = host.commands.length;
    await renew(CHANGED());
    assert.equal(row("a"), undefined);
    assert.equal(listed(from).includes("a"), false, "it is not asked for");
    assert.equal(root.querySelector('[data-path="a"]'), null);
    assert.equal(root.querySelectorAll(".fp-error").length, 0);
    assert.equal(note(), null);
    assert.equal(root.querySelectorAll(".fp-level").length, 2, "the root's and b's alone");
    assert.ok(row("b2.txt"), "the control: b is open with what it holds now");
});

test("renewed token: the person stays in their folder, or goes to the nearest one above that is left", async () => {
    await setup({ mode: "list" });
    await choose("work");
    await open("a"); await open("deep");
    assert.deepEqual(crumbs(), ["work", "a", "deep"]);
    await renew();
    assert.deepEqual(crumbs(), ["work", "a", "deep"], "still there");
    assert.deepEqual(names(), ["d.txt"]);
    await renew([{ name: "work", children: [dir("a", [file("only.txt")])] }, ROOTS()[1]]);
    assert.deepEqual(crumbs(), ["work", "a"]);
    assert.deepEqual(names(), ["only.txt"]);
});

test("renewed token found by the tree's own request: no row is drawn twice", async () => {
    await setup();
    await choose("work");
    await open("a");
    host.forgetRoots();
    await open("b");
    await settle();
    assert.deepEqual(names(), ["a", "deep", "b", "b1.txt", "read.md", "pic.png"]);
});

test("renewed token: an open file that is listed no more ends, as after any listing", async () => {
    await setup();
    await choose("work");
    await open("b");
    await open("b1.txt");
    await renew(CHANGED());
    assert.match(over.textContent, /no longer listed/);
});

test("a runtime that forgets every token it gives is not asked for ever", async () => {
    await setup();
    await choose("work");
    host.handlers["files.list"] = (c) => (c.mount ? (host.forgetRoots(), { ok: false, error: { code: "invalid", message: MOUNT_SENTENCE.unknown } }) : undefined);
    const from = host.commands.length;
    await click(root.querySelector('[aria-label="Tree view"]'));
    await open("a");
    await settle(); await settle();
    const n = host.commands.length;
    await settle();
    assert.equal(host.commands.length, n, "it stops");
    assert.ok(n - from < 40, `${n - from} commands`);
    assert.equal(root.querySelector(".fp-body .fp-error")?.textContent, ROOT_GONE, "what the person reads then");
});

/** Refuse each command `when` picks as one whose token is unknown, and forget every token, so the next one is new too.
 *  After 40 it answers, so a panel that would ask for ever fails the row and does not hang it. */
const refuse = (type, when) => {
    const count = { n: 0 };
    host.handlers[type] = (c) => (c.mount && when(c) && count.n < 40 ? (count.n++, host.forgetRoots(), { ok: false, error: { code: "invalid", message: MOUNT_SENTENCE.unknown } }) : undefined);
    return count;
};
/** The panel stops asking by itself, well before the refusals run out. */
const stops = async (count) => {
    for (let i = 0; i < 4; i++) await settle();
    const n = host.commands.length;
    await settle();
    assert.ok(count.n > 0 && count.n < 20, `${count.n} refusals`);
    assert.equal(host.commands.length, n, "it stops");
};
/** The panel's clock, moved by hand: `at.now += ms`. */
const clock = (t) => { const at = { now: Date.now() }; t.mock.method(Date, "now", () => at.now); return at; };
/** How many listings of a folder on disk the runtime received since `from`, by folder. */
const listings = (from) => {
    const out = {};
    for (const c of host.commands.slice(from)) if (c.type === "files.list" && c.mount) out[c.path || "top"] = (out[c.path || "top"] ?? 0) + 1;
    return out;
};
const only = (n) => [{ name: "work", children: [file(`v${n}.txt`)] }, { name: "notes", children: [file(`n${n}.md`)] }];

test("a runtime whose every new token lists the top and is refused on an open folder is not asked for ever", async (t) => {
    clock(t);
    await setup();
    await choose("work");
    const from = host.commands.length;
    const count = refuse("files.list", (c) => c.path !== "");
    await open("b");
    await stops(count);
    assert.deepEqual(listings(from), { top: RENEWALS_MAX, b: 2 * (1 + RENEWALS_MAX) }, "the top once for each token followed; b as it was opened and once for each, each asked twice");
    assert.ok(row("read.md"), "the top is listed");
    assert.deepEqual([...root.querySelectorAll(".fp-body .fp-error")].map((e) => e.textContent), [ROOT_GONE], "what the person reads in the folder");
});

test("a runtime whose every new token lists the folder and is refused on a thumbnail is not asked for ever", async (t) => {
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { queueMicrotask(() => this.cb([{ target: el, isIntersecting: true }])); } disconnect() {} };
    t.after(() => { globalThis.IntersectionObserver = real; });
    clock(t);
    await setup({ mode: "grid" });
    const from = host.commands.length;
    const count = refuse("files.thumbnail", () => true);
    await choose("work");
    await stops(count);
    assert.deepEqual(listings(from), { top: 1 + RENEWALS_MAX }, "as it was chosen, and once for each token followed");
    assert.equal(row("pic.png").getAttribute("data-thumb"), "icon", "what the person sees of the image");
    assert.ok(row("pic.png").querySelector(".fp-kind-icon"));
});

test("a runtime whose every new token lists the folder and is refused on the open file is not asked for ever", async (t) => {
    clock(t);
    await setup();
    await choose("work");
    const count = refuse("files.preview", () => true);
    await open("read.md");
    await stops(count);
});

test("new tokens a minute apart are each read afresh, however many", async (t) => {
    const at = clock(t);
    await setup();
    await choose("work");
    for (let n = 1; n <= RENEWALS_MAX + 2; n++) {
        at.now += RENEWALS_APART_MS;
        const from = host.commands.length;
        await renew(only(n));
        assert.deepEqual(names(), [`v${n}.txt`]);
        assert.deepEqual(listings(from), { top: 1 }, "listed again once for it");
    }
});

for (const [apart, followed] of [[RENEWALS_APART_MS - 100, false], [RENEWALS_APART_MS, true]]) {
    test(`after ${RENEWALS_MAX} new tokens in a row, one ${apart / 1000} s after the last is ${followed ? "read afresh" : "not followed"}, by the panel's own clock`, async (t) => {
        const at = clock(t);
        await setup();
        await choose("work");
        for (let n = 1; n <= RENEWALS_MAX; n++) {
            at.now += RENEWALS_APART_MS - 100;
            await renew(only(n));
            assert.deepEqual(names(), [`v${n}.txt`], "the control: followed");
        }
        at.now += apart;
        await renew(only(9));
        assert.deepEqual(names(), [followed ? "v9.txt" : `v${RENEWALS_MAX}.txt`]);
        if (followed) return;
        await choose("notes"); await choose("work");
        assert.deepEqual(names(), ["v9.txt"], "choosing the root again starts afresh");
    });
}

test("the count is per root: one that was stopped does not stop another's listing", async (t) => {
    clock(t);
    await setup();
    await choose("work");
    for (let n = 1; n <= RENEWALS_MAX + 1; n++) await renew(only(n));
    assert.deepEqual(names(), [`v${RENEWALS_MAX}.txt`], "the control: work is stopped");
    await choose("notes");
    for (let n = 5; n < 5 + RENEWALS_MAX; n++) {
        await renew(only(n));
        assert.deepEqual(names(), [`n${n}.md`], "notes is followed");
    }
});
