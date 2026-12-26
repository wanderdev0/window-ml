// redteam-files-panel-roots.test.mjs — RED TEAM for the files panel showing a session's folders on disk
// (src/chat/files-panel.tsx, src/chat/files-roots.ts; docs/spec/FILE_ATTACHMENTS.md, "The panel shows the roots"):
// what a runtime and its folder names must NOT get from the page: a root's token in the DOM, an address, an
// export, a log or an error text; a token of one session or one root standing in for another's; a name from disk
// drawn as markup or with its direction-changing characters unmarked, a workbook from a mount's file name, sheet names
// and cell included; and new tokens followed without end when every refusal is below the root's top or of a thumbnail,
// or past the three-in-a-minute bound.
//
// A token is minted by the fake runtime (FakeHost: `fr-<n>-<random>`) and is never known to the page's components:
// the oracle is the command the runtime received (`host.commands`) and the DOM, exports and logs the person can see.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { sameNode } from "./same-node.mjs";
import { ChatStore } from "../src/chat/chat-store.ts";
import { FakeHost } from "../src/chat/fake-host.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { MOUNT_SENTENCE } from "../src/session/files-mount-say.ts";
import { ROOT_GONE } from "../src/chat/files-roots.ts";
import { visibleControlsLine } from "../src/agent/security.ts";
import { serializeSession } from "../src/sidebar/export/export.ts";
import { sessionToJson, serializeSessionJson } from "../src/sidebar/export/export-json.ts";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "https://chat.test/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot, addEventListener: dom.window.addEventListener.bind(dom.window), removeEventListener: dom.window.removeEventListener.bind(dom.window) });
const { h, render } = createRequire(import.meta.url)("preact");
const { FilesPanel, filesMode } = await import("../src/chat/files-panel.tsx");
const { FilePreviewOverlay, filePreviewOpen, previewSteps, closeFilePreview, openFilePreview, noteListing } = await import("../src/chat/file-preview.tsx");
const { cursorTip } = await import("../src/sidebar/ui-kit.tsx");

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
const frame = () => new Promise((r) => setTimeout(r, 60));
async function until(done, cap = 500) { for (let i = 0; i < cap && !done(); i++) await tick(); }
/** Let effects (a frame away in jsdom) and the listings they ask for finish. */
const settle = async () => { for (let i = 0; i < 4; i++) { await frame(); await flush(); } };

// The spec's numbers, written out here rather than imported: this file must load and run against the old code too.
// For that old-head run (77ea8575), tests/same-node.mjs (main #2808) was copied in beside these rows: it did not exist there.
const MAX = 3;
const APART = 60_000;

const KEY = "r:aaaa0001";
const KEY2 = "r:bbbb0002";
const runtime = { id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, filePreview: true, fileThumbnails: true, manageFiles: true, readFiles: true }, grants: [{ scope: "view" }, { scope: "drive" }] };
const summary = { id: { runtime: "r", hash: "aaaa0001" }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const SUMMARY2 = { id: { runtime: "r", hash: "bbbb0002" }, kind: "agent", status: "running", task: "t2", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true };
const file = (name, over = {}) => ({ name, size: 100, mtimeMs: 1795100000000, ...over });
const dir = (name, children) => ({ name, children });
const text = (name, body) => file(name, { preview: { text: body } });

const SHELF = () => [dir("attached", []), dir("agent", [file("shelf.txt")])];
const ROOTS = () => [
    { name: "work", children: [dir("a", [dir("deep", [file("d.txt")])]), dir("b", [file("b1.txt")]), text("read.md", "root text"), file("pic.png")] },
    { name: "notes", children: [file("ideas.md")] },
];
const B_ROOTS = () => [
    { name: "work", children: [file("b-only.txt"), file("pic.png")] },
    { name: "notes", children: [file("b-note.md")] },
];

let host, store, root, over;
afterEach(() => { closeFilePreview(); cursorTip.value = null; if (root) render(null, root); if (over) render(null, over); store?.dispose(); filesMode.value = "tree"; });

async function setup({ roots = ROOTS(), mode = "tree", pageSize, caps = {}, extra = [] } = {}) {
    host = new FakeHost({ runtimes: [{ ...runtime, capabilities: { ...runtime.capabilities, ...caps } }], sessions: [{ summary }, ...extra.map((e) => ({ summary: e.summary }))] });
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

// --- the token lives only in the page's private map ---

test("RED TEAM (panel roots): a root's token never reaches the DOM, an address, an export, a log or an error text", async (t) => {
    const logged = [];
    const orig = {};
    for (const k of ["log", "warn", "error", "info", "debug"]) {
        orig[k] = console[k];
        console[k] = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(" ")); };
    }
    t.after(() => { for (const k in orig) console[k] = orig[k]; });
    // A workbook from the mount, with two sheets: its sheet names and cells are fetched under the root's token too.
    // pin: chat-store.ts's FilesRoots keeps the token and swaps it in at the send; file-preview.tsx and sheet-table.tsx
    // never see it, so the overlay's sheet names and cells carry no token either.
    const sheets = [{ name: "One" }, { name: "Two" }];
    const wb = (i) => ({ sheets, sheet: i, columns: 1, cut: [], rows: [{ n: 1, cells: [i === 0 ? "first-sheet text" : "second-sheet text"] }] });
    const roots = ROOTS();
    roots[0].children.push(file("book.xlsx", { preview: { table: [wb(0), wb(1)] } }));
    await setup({ roots });
    host.handlers["files.list"] = (c) => (c.mount && c.path === "b" ? { ok: false, error: { code: "not-found", message: "no such folder as b" } } : undefined);
    await choose("work");
    await open("a");
    await open("read.md");
    await open("b");
    await open("book.xlsx");
    const pills = [...over.querySelectorAll(".chat-sheet-names button")];
    assert.equal(pills.length, 2, "control: the workbook from the mount shows both sheet names");
    await click(pills[1]); await settle();
    assert.ok(over.textContent.includes("second-sheet text"), "control: the sheet the person picked is drawn");
    assert.equal(host.commands.some((c) => c.type === "files.preview" && c.path === "book.xlsx" && c.sheet === 1 && c.mount && c.mount !== "files"), true, "control: the sheet pick was sent with the root's token");
    await click(rootButton()); await frame();
    assert.ok(items().length >= 2, "control: the root menu is open with the roots' names");
    assert.match(root.querySelector(".fp-body .fp-error")?.textContent ?? "", /no such folder as b/, "control: a refusal is shown in the page");
    const tokens = [...new Set(host.commands.filter((c) => c.mount && c.mount !== "files").map((c) => c.mount))];
    assert.ok(tokens.length > 0, "control: a command carried the runtime's token");
    // The session the page would export, with what the panel was showing at the time.
    const s = {
        hash: "aaaa0001", kind: "agent", model: "default-model", tag: "session", createdTs: 1, lastTs: 2, status: "ok",
        turns: [], task: "probe", answers: [{ text: "root text", ts: 9, atStep: 1, status: "ok" }],
        steps: [{ step: 1, seq: 1, tool: "exec", arguments: { js: "1" }, result: "root text" }],
    };
    const surfaces = {
        dom: document.documentElement.outerHTML,
        text: document.body.textContent,
        attrs: [...document.querySelectorAll("*")].flatMap((e) => [...e.attributes].map((a) => `${a.name}=${a.value}`)).join("\n"),
        address: `${dom.window.location.href} ${dom.window.location.hash} ${document.baseURI} ${JSON.stringify(dom.window.history.state ?? null)} ${document.cookie}`,
        storage: JSON.stringify(Object.entries(dom.window.localStorage)) + JSON.stringify(Object.entries(dom.window.sessionStorage)),
        notices: JSON.stringify(store.notices.value),
        tip: JSON.stringify(cursorTip.value ?? null),
        errors: `${root.querySelector(".fp-error")?.textContent ?? ""} ${note() ?? ""} ${over.textContent}`,
        exportMd: serializeSession(s).md,
        exportJson: serializeSessionJson(s),
        exportDoc: JSON.stringify(sessionToJson(s)),
        log: logged.join("\n"),
    };
    for (const [what, text] of Object.entries(surfaces)) {
        assert.equal(/fr-\d+-[a-z0-9]{4,}/.test(text), false, `${what} holds a token-like string: ${text.slice(0, 300)}`);
        for (const tok of tokens) assert.equal(text.includes(tok), false, `${what} holds the token ${tok}`);
    }
});

// --- a token from one session or root never stands in for another's ---

test("RED TEAM (panel roots): a token minted for one session or one root is never sent for another's", async () => {
    // Each session gets a workbook from its own "books" root, with two sheets: a sheet picked on it is still sent
    // under that session's and that root's own token only.
    // guards: src/chat/files-roots.ts FilesRoots.ask — a mounted workbook preview (sheet included) carries the token of
    // this session's root, never another session's or another root's.
    const sheets = [{ name: "First" }, { name: "Second" }];
    const wb = (tag, i) => ({ sheets, sheet: i, columns: 1, cut: [], rows: [{ n: 1, cells: [`${tag}-${i}`] }] });
    const book = (tag) => file("book.xlsx", { preview: { table: [wb(tag, 0), wb(tag, 1)] } });
    await setup({ extra: [{ summary: SUMMARY2 }], roots: [...ROOTS(), { name: "books", children: [book("a-work")] }] });
    host.setFiles(KEY2, SHELF());
    host.setRoots(KEY2, [...B_ROOTS(), { name: "books", children: [book("b-work")] }]);
    await store.refreshFilesCount(KEY2); await settle();
    const mounts = (from, hash) => [...new Set(host.commands.slice(from).filter((c) => c.session?.hash === hash && c.mount && c.mount !== "files").map((c) => c.mount))];

    let from = host.commands.length;
    await choose("work");
    await open("a");
    await open("read.md");
    assert.ok(over.textContent.includes("root text"), "control: A's own file opened");
    const aWork = mounts(from, "aaaa0001");
    assert.equal(aWork.length, 1, `control: session A's work root was asked under one token: ${JSON.stringify(aWork)}`);
    closeFilePreview(); await settle();

    from = host.commands.length;
    await choose("notes");
    const aNotes = mounts(from, "aaaa0001");
    assert.equal(aNotes.length, 1, `control: session A's notes root was asked under one token: ${JSON.stringify(aNotes)}`);
    assert.notEqual(aNotes[0], aWork[0], "two roots of one session use two tokens");

    // Asking for A's work root by NAME while A's panel is on notes still sends work's own token.
    from = host.commands.length;
    const aw = await store.listFiles(KEY, "", undefined, "work");
    assert.equal(aw.ok, true, JSON.stringify(aw));
    assert.deepEqual(aw.data.entries.map((e) => e.name).sort(), ["a", "b", "pic.png", "read.md"], "control: A's own work root was listed");
    const pv = await store.filePreview(KEY, "read.md", undefined, "work");
    assert.equal(pv.ok, true, JSON.stringify(pv));
    const th = await store.fileThumbnail(KEY, "pic.png", "work");
    assert.equal(th.ok, true, JSON.stringify(th));
    assert.deepEqual(mounts(from, "aaaa0001"), aWork, "list, preview and thumbnail for work carried work's own token, never notes'");

    from = host.commands.length;
    const bw = await store.listFiles(KEY2, "", undefined, "work");
    assert.equal(bw.ok, true, JSON.stringify(bw));
    assert.deepEqual(bw.data.entries.map((e) => e.name), ["b-only.txt", "pic.png"], "control: B's own work root was listed by B's store");
    const bWork = mounts(from, "bbbb0002");
    assert.equal(bWork.length, 1, `control: session B's work root was asked under one token: ${JSON.stringify(bWork)}`);
    assert.equal(bWork[0] === aWork[0] || bWork[0] === aNotes[0], false, "B's work token is neither of A's tokens");

    from = host.commands.length;
    const bn = await store.listFiles(KEY2, "", undefined, "notes");
    assert.equal(bn.ok, true, JSON.stringify(bn));
    assert.deepEqual(bn.data.entries.map((e) => e.name), ["b-note.md"], "control: B's own notes root was listed");
    const bNotes = mounts(from, "bbbb0002");
    assert.equal(bNotes.length, 1, `control: session B's notes root was asked under one token: ${JSON.stringify(bNotes)}`);
    // A workbook from a mount: the sheet the person picks is sent under that session's root's own token.
    from = host.commands.length;
    await choose("books");
    const aBooks = mounts(from, "aaaa0001");
    assert.equal(aBooks.length, 1, `control: session A's books root was asked under one token: ${JSON.stringify(aBooks)}`);
    assert.equal(aWork[0] === aBooks[0] || aNotes[0] === aBooks[0], false, "A's third root has its own token");
    await open("book.xlsx");
    const pills = [...over.querySelectorAll(".chat-sheet-names button")];
    assert.equal(pills.length, 2, "control: the workbook's two sheet names are drawn");
    await click(pills[1]); await settle();
    assert.ok(over.textContent.includes("a-work-1"), "control: the picked sheet's cell is drawn");
    const aSheet = host.commands.slice(from).filter((c) => c.type === "files.preview");
    assert.deepEqual(aSheet.map((c) => [c.session.hash, c.path, c.sheet, c.mount]), [["aaaa0001", "book.xlsx", undefined, aBooks[0]], ["aaaa0001", "book.xlsx", 1, aBooks[0]]], "the default sheet then the picked sheet, each under A's books token only");
    closeFilePreview(); await settle();

    from = host.commands.length;
    const bSheet = await store.filePreview(KEY2, "book.xlsx", 1, "books");
    assert.equal(bSheet.ok, true, JSON.stringify(bSheet));
    assert.equal(bSheet.data.table.rows[0].cells[0], "b-work-1", "control: B's own workbook from books answered");
    const bBooks = mounts(from, "bbbb0002");
    assert.equal(bBooks.length, 1, `control: session B's books root was asked under one token: ${JSON.stringify(bBooks)}`);
    assert.deepEqual(host.commands.slice(from).filter((c) => c.type === "files.preview").map((c) => [c.session.hash, c.path, c.sheet, c.mount]), [["bbbb0002", "book.xlsx", 1, bBooks[0]]], "B's workbook with its sheet was sent under B's books token alone");
    assert.deepEqual(mounts(from, "aaaa0001"), [], "no command under A carried B's workbook or token");
    assert.equal(new Set([aWork[0], aNotes[0], aBooks[0], bWork[0], bNotes[0], bBooks[0]]).size, 6, "six session-root pairs, six distinct tokens");

    // Across the whole run, no command under one session ever carried a token minted for the other, and each
    // session's mounted commands used only its own three tokens.
    const allA = mounts(0, "aaaa0001"), allB = mounts(0, "bbbb0002");
    assert.deepEqual([...allA].sort(), [aWork[0], aNotes[0], aBooks[0]].sort(), `A sent only its own tokens: ${JSON.stringify(allA)}`);
    assert.deepEqual([...allB].sort(), [bWork[0], bNotes[0], bBooks[0]].sort(), `B sent only its own tokens: ${JSON.stringify(allB)}`);
    for (const t of allA) assert.equal(allB.includes(t), false, `a token of A was sent under B: ${t}`);
    for (const t of allB) assert.equal(allA.includes(t), false, `a token of B was sent under A: ${t}`);
});

// --- a name from disk and a root's name are drawn as text ---

test("RED TEAM (panel roots): markup and direction-changing characters in file, folder and root names and in a workbook's file name, sheet names and cell are drawn as text in rows, the path bar, the menu and the overlay", async () => {
    const xss = [];
    dom.window.__xss = () => xss.push(1);
    const ROOTN = "root<img src=x onerror=__xss()>\u202E";
    const DIRN = "dir<svg onload=__xss()>\u2066";
    const FILEN = "file<b>\u200B\u200F\u202A\n.txt";
    const BOOKN = "book<img src=x onerror=__xss()>\u202E.xlsx";
    const SHEETN = "sheet<img src=x onerror=__xss()><b>one</b>";
    const SHEET2 = "two<svg onload=__xss()>";
    const CELLN = "cell<img src=x onerror=__xss()><b>value</b>";
    const BADCH = ["\u202E", "\u2066", "\u200B", "\u200F", "\u202A"];
    const sheets = [{ name: SHEETN }, { name: SHEET2 }];
    const workbook = file(BOOKN, { preview: { table: [
        { sheets, sheet: 0, columns: 1, cut: [], rows: [{ n: 1, cells: ["plain"] }] },
        { sheets, sheet: 1, columns: 1, cut: [], rows: [{ n: 1, cells: [CELLN] }] },
    ] } });
    // guards: sheet-table.tsx SheetGrid and SheetNames draw a sheet name and a cell as text nodes; file-preview.tsx draws
    // the workbook's name from disk through visibleControlsLine, as it does a text file's.
    for (const mode of ["tree", "list", "grid"]) {
        await setup({ mode, roots: [{ name: ROOTN, children: [dir(DIRN, [text(FILEN, "body text"), workbook])] }] });
        // The root menu draws the root's name with its markers and its markup as text.
        await click(rootButton()); await frame();
        const pick = items().find((i) => i.querySelector(".chat-menu-label")?.textContent === visibleControlsLine(ROOTN));
        assert.ok(pick, `${mode}: the menu names the root with its marker and markup as text: ${items().map((i) => i.textContent).join(" | ")}`);
        assert.equal(pick.querySelector(".chat-menu-label").textContent, visibleControlsLine(ROOTN));
        await click(pick); await settle();
        assert.ok(row(visibleControlsLine(DIRN)), `${mode}: the folder row shows its marked name`);
        assert.ok(root.querySelector(".fp-body .fp-name bdi .ctl-mark"), `${mode}: the folder row's marker element`);
        sameNode(row(visibleControlsLine(FILEN)), undefined, `${mode}: the file inside the folder is not listed at the top`);
        await open(visibleControlsLine(DIRN));
        assert.ok(row(visibleControlsLine(FILEN)), `${mode}: the file row shows its marked name`);
        await open(visibleControlsLine(FILEN));

        for (const el of [root, over]) {
            const text = el.textContent;
            for (const ch of BADCH) assert.equal(text.includes(ch), false, `${mode}: a raw U+${ch.codePointAt(0).toString(16).toUpperCase()} is drawn: ${text.slice(0, 300)}`);
            assert.equal(el.querySelectorAll("[onerror], [onload], [onmouseover], [onclick]").length, 0, `${mode}: an event handler attribute was parsed from a name`);
            assert.equal(el.querySelectorAll("img[src=x], script").length, 0, `${mode}: markup from a name became an element`);
            for (const a of el.querySelectorAll("[aria-label], [title], [data-tip]")) {
                const v = `${a.getAttribute("aria-label") ?? ""}${a.getAttribute("title") ?? ""}${a.getAttribute("data-tip") ?? ""}`;
                for (const ch of BADCH) assert.equal(v.includes(ch), false, `${mode}: a raw control character is in ${a.className}'s label`);
            }
        }
        assert.equal(xss.length, 0, `${mode}: a name's script ran`);
        // Each surface draws the raw markup as literal text, and marks every control character.
        assert.equal(root.querySelector(".fp-root-name").textContent, visibleControlsLine(ROOTN), `${mode}: the root button`);
        assert.ok(crumbs().includes(visibleControlsLine(DIRN)), `${mode}: the path bar: ${JSON.stringify(crumbs())}`);
        assert.ok(root.querySelector(".fp-root-name bdi .ctl-mark"), `${mode}: the root's marker element`);
        assert.ok(root.querySelector(".fp-crumb bdi .ctl-mark"), `${mode}: the path bar's marker element`);
        assert.ok(root.querySelector(".fp-body .fp-name bdi .ctl-mark"), `${mode}: a row's marker element`);
        assert.ok(over.querySelector(".chat-overlay-name bdi .ctl-mark"), `${mode}: the overlay's header marker element`);
        assert.equal(over.querySelector(".chat-overlay-name").textContent, visibleControlsLine(FILEN), `${mode}: the overlay header`);
        assert.equal(root.querySelector(".fp-root").getAttribute("aria-label"), visibleControlsLine(`${ROOTN}: choose a folder`), `${mode}: the root button's accessible name`);
        assert.equal(over.querySelector('[role="dialog"]').getAttribute("aria-label"), visibleControlsLine(`File ${FILEN}`), `${mode}: the overlay's accessible name`);
        // The path sent to the runtime keeps the raw name, both the folder's and the file's.
        assert.ok(host.commands.some((c) => c.type === "files.list" && c.path === DIRN), `${mode}: the folder listing keeps the raw name`);
        assert.ok(host.commands.some((c) => c.type === "files.preview" && c.path === `${DIRN}/${FILEN}`), `${mode}: the preview path keeps the raw name`);
        assert.equal(filePreviewOpen.value.path.includes("\u200B"), true, "the overlay's path keeps the raw text");
        closeFilePreview(); await settle();

        // A workbook from the mount: its file name, its sheet names and a cell are drawn as text.
        await open(visibleControlsLine(BOOKN));
        assert.equal(over.querySelector(".chat-overlay-name").textContent, visibleControlsLine(BOOKN), `${mode}: the workbook's overlay header`);
        assert.ok(over.querySelector(".chat-overlay-name bdi .ctl-mark"), `${mode}: the workbook name's marker element`);
        assert.equal(over.querySelector('[role="dialog"]').getAttribute("aria-label"), visibleControlsLine(`File ${BOOKN}`), `${mode}: the workbook overlay's accessible name`);
        const pills = [...over.querySelectorAll(".chat-sheet-names button")];
        assert.equal(pills.length, 2, `${mode}: the workbook shows both sheet names`);
        const sheetNames = pills.map((b) => b.querySelector(".chat-sheet-name"));
        assert.deepEqual(sheetNames.map((n) => n.textContent), [SHEETN, SHEET2], `${mode}: each sheet name is drawn as its literal text`);
        for (const n of sheetNames) assert.equal(n.childElementCount, 0, `${mode}: no element was parsed from a sheet name`);
        assert.equal(over.querySelector(".chat-sheet-cell").textContent, "plain", `${mode}: control: the first sheet's cell`);
        await click(pills[1]); await settle();
        const cells = [...over.querySelectorAll(".chat-sheet-cell")];
        assert.deepEqual(cells.map((c) => c.textContent), [CELLN], `${mode}: the cell is drawn as its literal text`);
        assert.equal(cells[0].childElementCount, 0, `${mode}: no element was parsed from a cell`);
        assert.equal(filePreviewOpen.value.path, `${DIRN}/${BOOKN}`, "the overlay's path keeps the raw workbook name");
        assert.equal(host.commands.some((c) => c.type === "files.preview" && c.path === `${DIRN}/${BOOKN}` && c.sheet === 1 && c.mount && c.mount !== "files"), true, `${mode}: the workbook and the sheet picked were sent with the mount's token`);
        for (const el of [root, over]) {
            const text = el.textContent;
            for (const ch of BADCH) assert.equal(text.includes(ch), false, `${mode}: a raw control character is drawn beside the workbook: ${text.slice(0, 300)}`);
            assert.equal(el.querySelectorAll("[onerror], [onload], [onmouseover], [onclick]").length, 0, `${mode}: an event handler attribute was parsed from the workbook's name, sheet name or cell`);
            assert.equal(el.querySelectorAll("img[src=x], img[onerror], script, b, strong").length, 0, `${mode}: markup from the workbook's name, sheet name or cell became an element`);
        }
        assert.equal(over.querySelectorAll(".chat-overlay-name bdi .ctl-mark").length, 1, `${mode}: only the workbook name's control character is marked`);
        assert.equal(xss.length, 0, `${mode}: a sheet name, a cell or a workbook file name's script ran`);
        closeFilePreview(); render(null, root); render(null, over);
    }
});

test("RED TEAM (panel roots): a name from disk is marked in its tooltip too", async () => {
    const bad = "tip\u202Ename";
    await setup({ roots: [{ name: "work", children: [file(bad)] }] });
    await choose("work");
    const el = row(visibleControlsLine(bad)).querySelector(".fp-name");
    assert.ok(el);
    Object.defineProperty(el, "scrollWidth", { value: 200, configurable: true });
    Object.defineProperty(el, "clientWidth", { value: 50, configurable: true });
    el.dispatchEvent(new dom.window.MouseEvent("pointermove", { bubbles: true, clientX: 10, clientY: 10 }));
    for (let i = 0; i < 80 && !cursorTip.value; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(cursorTip.value, "control: the tooltip is shown on a truncated name");
    assert.equal(cursorTip.value.text, visibleControlsLine(bad), "the tip marks the control character");
    assert.equal(cursorTip.value.text.includes("\u202E"), false, "no raw direction character in the tip");
    el.dispatchEvent(new dom.window.MouseEvent("pointerleave", { bubbles: true }));
    await flush();
});

// --- a root listed under new tokens: the renewals stop ---

/** Refuse each command `when` picks as one whose token is unknown, and forget every token, so the next one is new too.
 *  After 40 it answers, so a panel that would ask for ever fails the row and does not hang it. */
const refuse = (type, when) => {
    const count = { n: 0 };
    host.handlers[type] = (c) => (c.mount && when(c) && count.n < 40 ? (count.n++, host.forgetRoots(), { ok: false, error: { code: "invalid", message: MOUNT_SENTENCE.unknown } }) : undefined);
    return count;
};
/** The panel stops asking by itself, well before the refusals run out. */
const stops = async (count, below = 20) => {
    for (let i = 0; i < 4; i++) await settle();
    const n = host.commands.length;
    await settle();
    assert.ok(count.n > 0 && count.n < below, `${count.n} refusals`);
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
/** The runtime forgets its tokens and the roots are listed again, as after its host's port closed. */
const renew = async (roots) => { if (roots) host.setRoots(KEY, roots); host.forgetRoots(); await store.refreshFilesCount(KEY); await settle(); };
const renewKey = async (key, roots) => { if (roots) host.setRoots(key, roots); host.forgetRoots(); await store.refreshFilesCount(key); await settle(); };

test("RED TEAM (panel roots): a runtime whose new tokens are refused on a folder below a clean top stops after three renewals", async (t) => {
    clock(t);
    await setup();
    await choose("work");
    const from = host.commands.length;
    const count = refuse("files.list", (c) => c.path !== "");
    await open("b");
    await stops(count);
    const ls = listings(from);
    assert.ok((ls.top ?? 0) <= MAX, `the top was listed ${ls.top} times for at most ${MAX} renewals`);
    assert.ok((ls.b ?? 0) <= 2 * (1 + MAX), `folder b was listed ${ls.b} times`);
    assert.deepEqual([...root.querySelectorAll(".fp-body .fp-error")].map((e) => e.textContent), [ROOT_GONE], "what the person reads in the folder");
    assert.ok(row("read.md"), "the top is still listed");
});

test("RED TEAM (panel roots): a runtime whose new tokens are refused on thumbnails of a clean top stops after three renewals", async (t) => {
    const real = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe(el) { queueMicrotask(() => this.cb([{ target: el, isIntersecting: true }])); } disconnect() {} };
    t.after(() => { globalThis.IntersectionObserver = real; });
    clock(t);
    const roots = [{ name: "work", children: [file("one.png"), file("two.png")] }, ROOTS()[1]];
    await setup({ mode: "grid", roots });
    const from = host.commands.length;
    const count = refuse("files.thumbnail", () => true);
    await choose("work");
    await stops(count);
    const ls = listings(from);
    assert.ok((ls.top ?? 0) <= 1 + MAX, `the top was listed ${ls.top} times for its choice and at most ${MAX} renewals`);
    for (const img of ["one.png", "two.png"]) {
        assert.equal(row(img).getAttribute("data-thumb"), "icon", `${img}: the image keeps its kind icon`);
        assert.ok(row(img).querySelector(".fp-kind-icon"), `${img}: the kind icon is drawn`);
    }
});

// CONTROL, not a red-before row: a refused preview is not retried, so renewals stop after three at both heads.
test("RED TEAM (panel roots) CONTROL — a refused preview is not retried, so renewals stop after three", async (t) => {
    clock(t);
    await setup();
    await choose("work");
    const from = host.commands.length;
    const count = refuse("files.preview", () => true);
    await open("read.md");
    await stops(count);
    const ls = listings(from);
    assert.ok((ls.top ?? 0) <= MAX, `the top was listed ${ls.top} times for at most ${MAX} renewals`);
});

test("RED TEAM (panel roots): three renewals under a minute apart are followed and the fourth is not; a blocked one does not move the clock", async (t) => {
    const at = clock(t);
    await setup();
    await choose("work");
    const followedAt = [];
    for (let n = 1; n <= MAX; n++) {
        at.now += APART - 1;
        await renew(only(n));
        assert.deepEqual(names(), [`v${n}.txt`], `renewal ${n} is followed`);
        followedAt.push(at.now);
    }
    // One millisecond under a minute after the last followed renewal: the fourth in a row is not followed.
    at.now = followedAt[MAX - 1] + APART - 1;
    await renew(only(4));
    assert.deepEqual(names(), [`v${MAX}.txt`], "the fourth in a row is not followed");
    // One millisecond later the gap from the last FOLLOWED renewal is exactly a minute: followed, because the blocked one
    // did not move the clock. A new minute starts the count afresh.
    at.now = followedAt[MAX - 1] + APART;
    const from = host.commands.length;
    await renew(only(5));
    assert.deepEqual(names(), ["v5.txt"], "exactly a minute after the last followed renewal, it is followed");
    assert.deepEqual(listings(from), { top: 1 }, "listed again once");
    at.now += APART - 1; await renew(only(6)); assert.deepEqual(names(), ["v6.txt"]);
    at.now += APART - 1; await renew(only(7)); assert.deepEqual(names(), ["v7.txt"]);
    at.now += APART - 1; await renew(only(8)); assert.deepEqual(names(), ["v7.txt"], "the fourth after the fresh start is not followed");
});

test("RED TEAM (panel roots): the panel's clock going backwards does not hand the root another renewal", async (t) => {
    const at = clock(t);
    await setup();
    await choose("work");
    for (let n = 1; n <= MAX; n++) {
        at.now += 1000;
        await renew(only(n));
        assert.deepEqual(names(), [`v${n}.txt`], `renewal ${n} is followed`);
    }
    at.now -= 30_000;
    await renew(only(9));
    assert.deepEqual(names(), [`v${MAX}.txt`], "a clock behind the last followed renewal does not reset the count");
});

test("RED TEAM (panel roots): another session's or another root's renewal neither spends the shown root's count nor resets it", async (t) => {
    const at = clock(t);
    await setup({ extra: [{ summary: SUMMARY2 }] });
    host.setFiles(KEY2, SHELF());
    host.setRoots(KEY2, B_ROOTS());
    await store.refreshFilesCount(KEY2); await settle();
    await choose("work");
    // Change ONLY notes' token in session A's roots listing: work's token stays the same.
    const renewNotesOnly = async (n) => {
        const workTok = host.commands.filter((c) => c.session?.hash === "aaaa0001" && c.type === "files.list" && c.path === "" && c.mount).at(-1)?.mount;
        assert.ok(workTok, "control: a work listing gave its token");
        const prev = host.handlers["files.list"];
        host.handlers["files.list"] = (c) => (c.session?.hash === "aaaa0001" && c.path === "" && !c.mount
            ? { ok: true, data: { entries: [], count: { attached: 0 }, mounts: [{ token: workTok, name: "work" }, { token: `fr-notes-renewed-${n}`, name: "notes" }] } }
            : prev?.(c));
        try { await store.refreshFilesCount(KEY); await settle(); } finally { host.handlers["files.list"] = prev; }
    };
    // Before the shown root is renewed at all: two B renewals and a notes renewal do not spend work's count.
    const before = host.commands.length;
    await renewNotesOnly(1);
    await renewKey(KEY2);
    assert.deepEqual(names(), ["a", "b", "read.md", "pic.png"], "the shown root is unchanged by another root's or session's renewal");
    assert.equal(listed(before).length, 0, "renewing notes or B re-listed nothing of the shown root");
    // Three renewals of the shown root in a row are followed.
    for (let n = 1; n <= MAX; n++) {
        at.now += 1000;
        await renew(only(n));
        assert.deepEqual(names(), [`v${n}.txt`], `renewal ${n} of the shown root is followed`);
    }
    // Interleaved renewals of another root and another session do not reset the count: the fourth is blocked.
    const mid = host.commands.length;
    await renewNotesOnly(2);
    await renewKey(KEY2);
    assert.deepEqual(names(), [`v${MAX}.txt`]);
    assert.equal(listed(mid).length, 0, "neither renewal re-listed the shown root");
    at.now += 1000;
    await renew(only(4));
    assert.deepEqual(names(), [`v${MAX}.txt`], "the fourth in a row is not followed");
});

test("RED TEAM (panel roots): choosing the root again or the session's files and back starts the count afresh", async (t) => {
    const at = clock(t);
    await setup();
    await choose("work");
    for (let n = 1; n <= MAX; n++) {
        at.now += 1000;
        await renew(only(n));
        assert.deepEqual(names(), [`v${n}.txt`], `renewal ${n} is followed`);
    }
    at.now += 1000;
    await renew(only(4));   // the fourth in a row: not followed after the fix
    // Choosing the session's files, then the root again, starts afresh.
    await click(rootButton()); await frame();
    await click(item("Files")); await settle();
    assert.deepEqual(crumbs(), ["Files"]);
    await choose("work");
    at.now += 1000;
    await renew(only(5));
    assert.deepEqual(names(), ["v5.txt"], "choosing the root again starts afresh");
    at.now += 1000; await renew(only(6)); assert.deepEqual(names(), ["v6.txt"]);
    at.now += 1000; await renew(only(7)); assert.deepEqual(names(), ["v7.txt"]);
    at.now += 1000; await renew(only(8)); assert.deepEqual(names(), ["v7.txt"], "the fourth in a row after the fresh start is not followed");
});

test("RED TEAM (panel roots): a refusal that is not the unknown-token sentence is shown as it came, relists nothing and spends no renewal", async (t) => {
    const at = clock(t);
    await setup();
    await choose("work");
    const from = host.commands.length;
    host.handlers["files.list"] = (c) => (c.mount && c.path === "b" ? { ok: false, error: { code: "not-found", message: "no such folder as b" } } : undefined);
    for (let i = 0; i < 5; i++) {
        const r = await store.listFiles(KEY, "b", undefined, "work");
        assert.equal(r.ok, false);
        assert.equal(r.error.message, "no such folder as b");
    }
    await open("b");
    assert.match(root.querySelector(".fp-body .fp-error")?.textContent ?? "", /no such folder as b/, "the runtime's own sentence is shown");
    await settle();
    const relists = host.commands.slice(from).filter((c) => c.type === "files.list" && c.path === "" && !c.mount).length;
    assert.equal(relists, 0, "a refusal that is not the unknown-token sentence made no roots listing");
    assert.ok(host.commands.slice(from).filter((c) => c.type === "files.list" && c.path === "b").length >= 6, "control: the runtime was asked");
    host.handlers["files.list"] = undefined;
    for (let n = 1; n <= MAX; n++) {
        at.now += 1000;
        await renew(only(n));
        assert.deepEqual(names(), [`v${n}.txt`], `renewal ${n} is still followed: the refusals spent nothing`);
    }
});
