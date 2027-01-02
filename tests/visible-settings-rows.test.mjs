// visible-settings-rows.test.mjs — the Settings rows a person keeps, edits or removes an entry on (a policy, a hiding rule, a program manifest, a Python library, a secret): outside text is drawn with its control and direction characters visible, and the controls still act on the exact entry.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";   // settings.tsx reaches the bundled stylesheets
const require_ = createRequire(import.meta.url);

let h, render, doc, win, PolicyRow, FilesRuleRow, ManifestRow, LibraryRow, SecretsSectionBody, tip, sec;
const sent = [];

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.ShadowRoot = dom.window.ShadowRoot;   // a dialog asks what kind of root it was opened in
    // What the Settings modules read while they load; jsdom has no matchMedia.
    window.matchMedia = globalThis.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
    globalThis.chrome = {
        runtime: { lastError: undefined, sendMessage: (msg, cb) => { sent.push(structuredClone(msg)); cb?.({ data: { names: [], count: 0 } }); } },
        storage: { onChanged: { addListener() {}, removeListener() {} }, sync: { get: (_k, cb) => cb?.({}) }, local: { get: (_k, cb) => cb?.({}) } },
    };
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    ({ PolicyRow, FilesRuleRow } = await import("../src/sidebar/settings/settings.tsx"));
    ({ ManifestRow } = await import("../src/sidebar/settings/manifests-section.tsx"));
    ({ LibraryRow } = await import("../src/sidebar/settings/libraries-section.tsx"));
    ({ SecretsSectionBody } = await import("../src/sidebar/settings/secrets-section.tsx"));
    ({ cursorTip: tip } = await import("../src/sidebar/ui-kit.tsx"));
    sec = await import("../src/agent/security.ts");
});
after(() => { render(null, doc.getElementById("root")); win.close(); });

/** The code points a row must never draw raw: controls, separators, direction, zero-width, tag, private use, half a pair. */
const POINTS = [0x00, 0x08, 0x0b, 0x0d, 0x1b, 0x7f, 0x85, 0x9f, 0xad, 0x61c, 0x115f, 0x200b, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2060, 0x2066, 0x2067, 0x2068, 0x2069, 0xfe0f, 0xfeff, 0xe000, 0xe0041, 0xd800];
const NASTY = POINTS.map((p) => (p === 0xd800 ? "\ud800" : String.fromCodePoint(p)));
const hex = (p) => p.toString(16).toUpperCase().padStart(4, "0");
/** Every point, each between two letters so no two of them join. */
const HOSTILE = `s${NASTY.join("x")}e`;
const rawIn = (s) => POINTS.filter((p, i) => (p === 0xd800 ? /\p{Cs}/u.test(s) : s.includes(NASTY[i]))).map(hex);

const mount = (el) => { const root = doc.getElementById("root"); render(null, root); tip.value = null; render(el, root); return root; };
const tick = () => new Promise((r) => setTimeout(r, 40));
const press = async (b) => { b.dispatchEvent(new win.MouseEvent("click", { bubbles: true })); await tick(); };
const type = (el, value) => { el.value = value; el.dispatchEvent(new win.Event("input", { bubbles: true })); };
/** The open edit dialog's box under this label, and its button with this word. The dialog is drawn outside the row. */
const box = (label) => [...doc.querySelectorAll(".chat-dialog .pol-field")].find((l) => l.querySelector("span").textContent === label).querySelector("input, textarea");
const dialogButton = (text) => [...doc.querySelectorAll(".chat-dialog button")].find((b) => b.textContent === text);

/** Everything a row shows or speaks: each text node, each spoken or tip attribute, and the tip its buttons raise. */
function drawn(root) {
    const out = [];
    const walk = doc.createTreeWalker(root, win.NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest("textarea")) out.push(["text", walk.currentNode.data]);
    for (const el of root.querySelectorAll("*")) for (const a of ["aria-label", "title", "data-tip", "placeholder", "alt"]) if (el.hasAttribute(a)) out.push([a, el.getAttribute(a)]);
    for (const b of root.querySelectorAll("button")) {
        tip.value = null;
        for (const e of ["pointerenter", "pointerover", "mouseenter", "mouseover", "pointermove", "mousemove", "PointerEnter", "PointerMove"]) b.dispatchEvent(new win.MouseEvent(e, { bubbles: true, clientX: 5, clientY: 5 }));
        if (tip.value?.text) out.push(["tip", tip.value.text]);
    }
    return out;
}

const noop = () => {};
/** A row's source block, as the shared highlighter draws it. */
const codeBlock = (root) => root.querySelector(".pol-row pre.code");
/** Press every closed node and "show all" of a row's manifest tree, until none is left. */
async function openTree(root) {
    for (;;) {
        const shut = [...root.querySelectorAll(".pol-tree .jt-branch")].filter((r) => !r.querySelector(".tri.open"));
        const cut = [...root.querySelectorAll(".pol-tree .jt-more")].filter((b) => b.getAttribute("aria-expanded") !== "true");
        if (!shut.length && !cut.length) return root;
        for (const el of [...shut, ...cut]) await press(el);
    }
}
/** The open tree as the JSON text it reads as, a row a line. */
const treeText = (root) => [...root.querySelectorAll(".pol-tree .jt-row")].map((r) => [...r.childNodes].filter((n) => !n.classList?.contains("jt-more")).map((n) => n.textContent).join("")).join("\n");
const policy = (over = {}) => ({ id: "p1", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => true", label: "fetch a page", origin: "proposed", created: 1760000000000, ...over });
const rule = (over = {}) => ({ id: "f1", scope: "global", consumer: "files", effect: "hide", source: "/w/key-*", label: "hide /w/key-*", origin: "proposed", created: 1760000000000, ...over });
const COMMAND = { effects: ["read"], paths: "operands", flags: {} };
const manifest = (over = {}) => ({ id: "m1", scope: "workspace", root: "/w", manifest: { program: "node", entrypoint: { path: "gen.mjs", sha256: "c".repeat(64) }, command: COMMAND }, origin: "proposed", created: 1760000000000, evidenceFailure: { argv: ["node", "gen.mjs"], why: "it exited 1", at: 1760000000000 }, ...over });
const binary = (over = {}) => manifest({ manifest: { program: "mytool", version: { range: "*", args: [], pattern: "" }, command: COMMAND }, pin: { path: "/bin/mytool", fingerprint: "1:2", inRoot: false, version: "1.0" }, ...over });
const library = (over = {}) => ({ id: "l1", module: "stats", path: "/w/stats.py", root: "/w", sha256: "3".repeat(64), source: "def total(xs):\n    return 1\n", names: [{ name: "total", kind: "def", signature: "xs" }], origin: "proposed", created: 1760000000000, ...over });

/** Each text of each row: how it is set, and the form its marker is written in. */
const TEXTS = {
    "a policy's label": (t) => h(PolicyRow, { policy: policy({ label: t }), onEdit: noop, onRemove: noop }),
    "a policy's source": (t) => h(PolicyRow, { policy: policy({ source: t }), onEdit: noop, onRemove: noop }),
    "why a policy is broken": (t) => h(PolicyRow, { policy: policy(), broken: t, onEdit: noop, onRemove: noop }),
    "a hiding rule's pattern": (t) => h(FilesRuleRow, { policy: rule({ source: t }), onRemove: noop }),
    "a hiding rule's label": (t) => h(FilesRuleRow, { policy: rule({ label: t }), onRemove: noop }),
    "the rules a removal lets decide": (t) => h(FilesRuleRow, { policy: rule(), exposes: ["show /w/a", t], onRemove: noop }),
    "a manifest's program name": (t) => h(ManifestRow, { entry: binary({ manifest: { program: t, version: { range: "*", args: [], pattern: "" }, command: COMMAND } }), onRemove: noop }),
    "a script's path in a manifest": (t) => h(ManifestRow, { entry: manifest({ manifest: { program: "node", entrypoint: { path: t, sha256: "c".repeat(64) }, command: COMMAND } }), onRemove: noop }),
    "a pinned program's path": (t) => h(ManifestRow, { entry: binary({ pin: { path: t, fingerprint: "1:2", inRoot: false } }), onRemove: noop }),
    "a pinned program's version": (t) => h(ManifestRow, { entry: binary({ pin: { path: "/bin/x", fingerprint: "1:2", inRoot: false, version: t } }), onRemove: noop }),
    "the call the evidence failed on": (t) => h(ManifestRow, { entry: manifest({ evidenceFailure: { argv: ["node", t], why: "it exited 1", at: 1760000000000 } }), onRemove: noop }),
    "why the evidence failed": (t) => h(ManifestRow, { entry: manifest({ evidenceFailure: { argv: ["node"], why: t, at: 1760000000000 } }), onRemove: noop }),
    "a library's module": (t) => h(LibraryRow, { entry: library({ module: t }), onRemove: noop }),
    "a library's path": (t) => h(LibraryRow, { entry: library({ path: t }), onRemove: noop }),
    "a library's source": (t) => h(LibraryRow, { entry: library({ source: t }), onRemove: noop }),
    "a library's signature": (t) => h(LibraryRow, { entry: library({ names: [{ name: "f", kind: "def", signature: t }] }), onRemove: noop }),
    "a stored secret's name": (t) => h(SecretsSectionBody, { initial: { names: [t], count: 1 } }),
    "an unreadable secret's name": (t) => h(SecretsSectionBody, { initial: { names: [], count: 1, unreadable: { names: [t], unnamed: 0, whole: false } } }),
};

// --- each text, for every code point of the class ---

for (const [name, draw] of Object.entries(TEXTS)) test(`${name}: each of the 32 listed characters is drawn as a marker, and none is left raw`, () => {
    const root = mount(draw(HOSTILE));
    assert.deepEqual(drawn(root).flatMap(([where, s]) => rawIn(s).map((p) => `${where} ${p}`)), []);
    const marks = new Set([...root.querySelectorAll(".ctl-mark")].map((m) => m.textContent));
    // JSON.stringify writes a control character and half a pair as an escape itself, so the JSON block's marks are the rest.
    const spoken = drawn(root).filter(([where]) => where === "aria-label" || where === "tip").map(([, s]) => s).join("");
    for (const p of POINTS) assert.ok(marks.has(`⟨U+${hex(p)}⟩`) || spoken.includes(`⟨U+${hex(p)}⟩`), `U+${hex(p)} is marked`);
});

test("every member of the product's own class, over 140,000 code points, is drawn as a marker in a library's source, beside the 32 listed here", () => {
    // The class is read from the code (`markedParts`), over all of Unicode, so a member added to it is walked here too.
    const members = [];
    for (let p = 0; p <= 0x10ffff; p++) if (sec.markedParts(String.fromCodePoint(p))[0]?.mark) members.push(p);
    assert.ok(members.length > 140_000, `the class has ${members.length} members`);
    assert.equal(POINTS.length, 32);
    assert.deepEqual(POINTS.filter((p) => !members.includes(p)).map(hex), [], "each of the 32 is a member");
    const text = codeBlock(mount(TEXTS["a library's source"](members.map((p) => String.fromCodePoint(p)).join("x")))).textContent;
    // A library is Python, which ends a line at a carriage return: what follows it is drawn on the next.
    assert.ok(text === members.map((p) => `⟨U+${hex(p)}⟩${p === 0x0d ? "\n" : ""}`).join("x"), "each member is its marker, in order, and nothing else is there");
});

test("a manifest's tree shows such a character as a JSON escape, and its open rows still parse to the stored manifest, every key and value", async () => {
    const m = { program: "node", entrypoint: { path: "a\u202eb\u200bc", sha256: "c".repeat(64) }, command: COMMAND };
    const root = await openTree(mount(h(ManifestRow, { entry: manifest({ manifest: m }), onRemove: noop })));
    sameNode(root.querySelector(".pol-row pre"), null, "a tree, not a block of text");
    assert.deepEqual([...root.querySelectorAll(".pol-tree .ctl-mark")].map((x) => x.textContent), ["\\u202e", "\\u200b"]);
    assert.deepEqual(JSON.parse(treeText(root)), m);
});

test("a manifest's tree with such characters in a key and in a long string: each is marked or escaped, none left raw, and nothing is lost", async () => {
    const m = { program: "mytool", version: { range: "*", args: [HOSTILE], pattern: "p".repeat(300) + HOSTILE }, command: { ...COMMAND, flags: { [HOSTILE]: { effects: [HOSTILE] } } } };
    const root = await openTree(mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop })));
    const tree = root.querySelector(".pol-tree");
    assert.deepEqual(rawIn(tree.textContent), []);
    assert.ok(tree.querySelector(".jt-key .ctl-mark"), "marked in a key");
    assert.ok(tree.querySelector(".jt-string .ctl-mark"), "marked in a string");
    assert.deepEqual(JSON.parse(treeText(root)), m);
});

test("a manifest's tree starts open down to a marked key in a flag, and that flag closed again marks it in its preview", async () => {
    const m = { program: "mytool", version: { range: "*", args: [], pattern: "" }, command: { ...COMMAND, flags: { "--all": { ["a\u202eb"]: 1 } } } };
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    assert.equal(root.querySelector(".pol-tree .jt-key .ctl-mark")?.textContent, "\\u202e", "seen without pressing anything");
    await press([...root.querySelectorAll(".pol-tree .jt-branch")].find((r) => r.textContent.startsWith('"--all":')));
    const preview = root.querySelector(".pol-tree .jt-preview");
    assert.equal(preview.textContent, "{ a\\u202eb }");
    assert.equal(preview.querySelector(".ctl-mark").textContent, "\\u202e");
});

/** The largest shipped manifest, thousands of rows when open. */
const bigManifest = async () => JSON.parse((await import("node:fs")).readFileSync(new URL("../src/shell/manifests/gh.json", import.meta.url), "utf8"));
const treeRows = (root) => root.querySelectorAll(".pol-tree .jt-row").length;

test("a large manifest's tree starts with its top levels open, not as a wall", async () => {
    const m = await bigManifest();
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    assert.ok(treeRows(root) > 20 && treeRows(root) <= 48, `${treeRows(root)} rows`);
});

test("a large manifest's tree opens to a marked string however deep, past the string cut and past the page", async () => {
    const m = await bigManifest();
    const late = "x".repeat(300) + "\u200b";
    m.command.subcommands.api.flags["--cache"].values = [...Array(250).fill("a"), late];
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    assert.equal(root.querySelector(".pol-tree .jt-string .ctl-mark")?.textContent, "\\u200b");
});

test("a small manifest's tree starts whole, down to a flag's effects", () => {
    const m = { program: "mytool", version: { range: "*", args: [], pattern: "" }, command: { ...COMMAND, flags: { "--out": { effects: ["write"] } } } };
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    assert.deepEqual(JSON.parse(treeText(root)), m);
});

// --- one row per renderer: a control, a direction and an invisible character ---

/** A control, a direction and an invisible character. `\u007f` is a control JSON.stringify leaves raw, so the tree marks it. */
const THREE = "a\u007fb\u202ec\u200bd";

test("the manifest tree draws a control, a direction and an invisible character in a flag's string as markers, unpressed, and a character JSON escapes as its escape", () => {
    const m = { program: "mytool", version: { range: "*", args: [], pattern: "" }, command: { ...COMMAND, flags: { "--out": { values: [THREE, "x\u0007y\nz", "x\\u0007y"] } } } };
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    assert.deepEqual([...root.querySelectorAll(".pol-tree .jt-string .ctl-mark")].map((x) => x.textContent), ["\\u007f", "\\u202e", "\\u200b"]);
    const drawn = [...root.querySelectorAll(".pol-tree .jt-string")].map((x) => x.textContent.replace(/,$/, ""));
    assert.ok(drawn.includes('"x\\u0007y\\nz"'), `the two controls are their escapes: ${drawn}`);
    assert.ok(drawn.includes('"x\\\\u0007y"'), `a typed backslash is doubled, so typed text never reads as a control: ${drawn}`);
    assert.doesNotMatch(root.querySelector(".pol-tree").textContent, /[\u0000-\u001f]/, "none is drawn raw");
    assert.deepEqual(rawIn(root.querySelector(".pol-tree").textContent), []);
});

const MARKS = ["⟨U+007F⟩", "⟨U+202E⟩", "⟨U+200B⟩"];
for (const [name, draw, source] of [
    ["a policy's source", (source) => h(PolicyRow, { policy: policy({ source }), onEdit: noop, onRemove: noop }), `// ${THREE}\nconst a = "${THREE}";`],
    ["a library's source", (source) => h(LibraryRow, { entry: library({ source }), onRemove: noop }), `# ${THREE}\na = "${THREE}"`],
]) test(`${name}, highlighted, draws a control, a direction and an invisible character as markers in a comment and in a string`, () => {
    const block = codeBlock(mount(draw(source)));
    for (const kind of ["comment", "string"]) assert.deepEqual([...block.querySelectorAll(`.hljs-${kind} .ctl-mark`)].map((x) => x.textContent), MARKS, kind);
    assert.deepEqual(rawIn(block.textContent), []);
});

// --- the highlighted source of a policy and a library ---

/** A source with a mark inside a comment and inside a string, for each language. */
const CODE_ROWS = {
    "a policy's JavaScript": { source: '// no\u202ete https://example.com/x @tool:abc123\nconst a = (c) => c.host === "a\u200bb";', draw: (source) => h(PolicyRow, { policy: policy({ source }), onEdit: noop, onRemove: noop }) },
    "a library's Python": { source: '# no\u202ete https://example.com/x @tool:abc123\ndef f():\n    return "a\u200bb"', draw: (source) => h(LibraryRow, { entry: library({ source }), onRemove: noop }) },
};
const shownSource = (s) => s.replaceAll("\u202e", "⟨U+202E⟩").replaceAll("\u200b", "⟨U+200B⟩");

for (const [name, { source, draw }] of Object.entries(CODE_ROWS)) test(`${name} is highlighted, whole, with a mark inside its comment and its string, and no link or control`, () => {
    const block = codeBlock(mount(draw(source)));
    assert.ok(block.querySelector(".hljs-keyword"), "keywords are highlighted");
    assert.equal(block.querySelector(".hljs-comment .ctl-mark")?.textContent, "⟨U+202E⟩");
    assert.equal(block.querySelector(".hljs-string .ctl-mark")?.textContent, "⟨U+200B⟩");
    assert.equal(block.textContent, shownSource(source), "the stored source, not reformatted");
    assert.equal(block.querySelectorAll("a, button, input, .tt").length, 0);
});

for (const [name, { source, draw }] of Object.entries(CODE_ROWS)) test(`${name} with line numbers on keeps its marks and its lines`, async () => {
    const { codeLineNumbers } = await import("../src/sidebar/store.ts");
    codeLineNumbers.value = true;
    try {
        const block = codeBlock(mount(draw(source)));
        assert.equal([...block.querySelectorAll(".lcode")].map((l) => l.textContent).join("\n"), shownSource(source));
        assert.ok(block.querySelector(".hljs-comment .ctl-mark") && block.querySelector(".hljs-string .ctl-mark"));
        assert.equal(block.querySelectorAll("a, button, input").length, 0);
    } finally { codeLineNumbers.value = false; }
});

/** The texts drawn as blocks, where a line feed and a tab are layout; every other text is one line. */
const BLOCKS = ["a policy's source", "a library's source"];
/** What a row shows outside its code blocks, whose own lines are real. */
const outsideBlocks = (root) => { const c = root.cloneNode(true); for (const p of c.querySelectorAll("pre")) p.remove(); return c.textContent; };
const ONE_LINE = {
    ...Object.fromEntries(Object.entries(TEXTS).filter(([name]) => !BLOCKS.includes(name))),
    "a library's hash": (t) => h(LibraryRow, { entry: library({ sha256: t }), onRemove: noop }),
};

for (const [name, draw] of Object.entries(ONE_LINE)) test(`${name}: a line feed and a tab in it are marked, on screen and in the spoken label and tip`, () => {
    const root = mount(draw("a\nb\tc"));
    const spoken = drawn(root).filter(([where]) => where !== "text").map(([, s]) => s).join(" ");
    const shown = outsideBlocks(root);
    assert.deepEqual([shown, spoken].map((s) => /[\n\t]/.test(s)), [false, false], "neither is left raw");
    assert.ok(`${shown} ${spoken}`.includes("a⟨U+000A⟩b⟨U+0009⟩c"), "both are marked");
});

for (const name of BLOCKS) test(`${name}: its lines and tabs stay as they are`, () => {
    assert.equal(codeBlock(mount(TEXTS[name]("a\n\tb"))).textContent, "a\n\tb");
});

// --- the whole row at once ---

/** A row with a hostile value in every field a model can write. */
const ROWS = {
    policy: (t) => h(PolicyRow, { policy: policy({ label: t, source: t }), broken: t, onEdit: noop, onRemove: noop }),
    "hiding rule": (t) => h(FilesRuleRow, { policy: rule({ label: t, source: t }), exposes: [t, t], onRemove: noop }),
    "script manifest": (t) => h(ManifestRow, { entry: manifest({ root: t, manifest: { program: t, entrypoint: { path: t, sha256: t }, command: { ...COMMAND, paths: t, flags: { [t]: { effects: [t] } } } }, evidenceFailure: { argv: [t, t], why: t, at: 1760000000000 } }), onRemove: noop }),
    "program manifest": (t) => h(ManifestRow, { entry: binary({ manifest: { program: t, version: { range: t, args: [t], pattern: t }, command: COMMAND }, pin: { path: t, fingerprint: t, inRoot: false, version: t } }), onRemove: noop }),
    library: (t) => h(LibraryRow, { entry: library({ module: t, path: t, root: t, sha256: t, source: t, names: [{ name: t, kind: "def", signature: t }, { name: t, kind: "const" }] }), onRemove: noop }),
    secret: (t) => h(SecretsSectionBody, { initial: { names: [t], count: 2, unreadable: { names: [t], unnamed: 0, whole: false } } }),
};

/** The fewest text nodes, spoken labels and tips a whole row has with plain text in it: a row drawn empty or collapsed has fewer. */
const FLOOR = { policy: [9, 1, 1], "hiding rule": [9, 1, 1], "script manifest": [54, 1, 1], "program manifest": [49, 1, 1], library: [18, 1, 1], secret: [18, 1, 1] };

for (const [name, draw] of Object.entries(ROWS)) test(`${name} row, every field hostile: no text node, spoken label or tip holds a raw character`, () => {
    // Counted with plain text: a marker is a text node of its own, so a hostile row has many more.
    const count = (seen) => ["text", "aria-label", "tip"].map((k) => seen.filter(([where]) => where === k).length);
    const plain = count(drawn(mount(draw("plain"))));
    FLOOR[name].forEach((n, i) => assert.ok(plain[i] >= n, `the walk read ${plain} text nodes, spoken labels and tips; at least ${FLOOR[name]} expected`));
    const seen = drawn(mount(draw(HOSTILE)));
    count(seen).forEach((n, i) => assert.ok(n >= plain[i], "the hostile row draws no less than the plain one"));
    assert.ok(seen.some(([where]) => where === "tip"), "the walk raised a tip");
    assert.ok(seen.some(([where]) => where === "aria-label"), "the walk read a spoken label");
    assert.deepEqual(seen.flatMap(([where, s]) => rawIn(s).map((p) => `${where} ${p}`)), []);
});

/** The fewest text nodes, spoken labels and tips the add dialog and the page's card have with plain text in them. The card
 *  is its title and its sentence. */
const SECRET_ADD_FLOOR = { "the open dialog": [6, 1, 1], "the dialog's error": [8, 1, 1], "the page's card": [2, 0, 0] };

/**
 * The add dialog and the page's card with `t` as an unreadable entry's name and in what the worker refuses with: the dialog
 * as "Enter again" opens it, the dialog after a refused add, and the card for an add refused after the dialog closed. The
 * form refuses such a name itself, so each add is sent under a plain one and the refusal is what says `t`.
 */
async function secretAddStates(t) {
    const real = chrome.runtime.sendMessage;
    let reply = null;
    chrome.runtime.sendMessage = (_msg, cb) => { reply = cb; };
    try {
        const root = mount(h(SecretsSectionBody, { initial: { names: [], count: 1, unreadable: { names: [t], unnamed: 0, whole: false } } }));
        const dialog = () => doc.querySelector(".chat-dialog");
        const send = async () => {
            type(dialog().querySelector(".secrets-name"), "TOKEN");
            type(dialog().querySelector(".secrets-value"), "value-1234567");
            await tick();
            await press(button(dialog(), "Add"));
        };
        const states = {};
        await press(button(root, "Enter again"));
        const field = dialog().querySelector(".secrets-name").value;
        states["the open dialog"] = drawn(dialog());
        await send();
        reply({ error: `No room for ${t}.` });
        await tick();
        states["the dialog's error"] = drawn(dialog());
        await press(button(dialog(), "Add"));
        await press(button(dialog(), "Cancel"));
        reply({ error: `No room for ${t}.` });
        await tick();
        states["the page's card"] = drawn(root.querySelector(".secrets-err"));
        return { field, states };
    } finally { chrome.runtime.sendMessage = real; }
}

test("adding a secret, every outside text hostile: the open dialog, its error and the page's late-failure card hold no raw character", async () => {
    const count = (seen) => ["text", "aria-label", "tip"].map((k) => seen.filter(([where]) => where === k).length);
    const plain = (await secretAddStates("plain")).states;
    for (const [state, floor] of Object.entries(SECRET_ADD_FLOOR)) floor.forEach((n, i) => assert.ok(count(plain[state])[i] >= n, `${state}: the walk read ${count(plain[state])} text nodes, spoken labels and tips; at least ${floor} expected`));
    for (const state of ["the open dialog", "the dialog's error"]) for (const label of ["Name", "Value"]) assert.ok(plain[state].some(([where, s]) => where === "text" && s.trim() === label), `${state}: "${label}" is read as text`);
    const { field, states } = await secretAddStates(HOSTILE);
    // An input keeps the exact text (a text input drops line breaks itself), and its value is not drawn text.
    assert.equal(field, HOSTILE.replace(/[\r\n]/g, ""));
    for (const [state, seen] of Object.entries(states)) {
        count(seen).forEach((n, i) => assert.ok(n >= count(plain[state])[i], `${state}: the hostile one draws no less than the plain one`));
        assert.deepEqual(seen.flatMap(([where, s]) => rawIn(s).map((p) => `${where} ${p}`)), [], state);
    }
});

test("the walk finds a raw character where one is: the edit inputs keep the exact text", async () => {
    const label = "a\u202eb\u200bc";
    const root = mount(h(PolicyRow, { policy: policy({ label, source: label }), onEdit: noop, onRemove: noop }));
    await press([...root.querySelectorAll("button")].find((b) => b.textContent === "Edit"));
    assert.deepEqual(rawIn(box("Label").value), ["200B", "202E"]);
    assert.deepEqual(rawIn(box("Rule").value), ["200B", "202E"]);
    const probe = mount(h("div", null, h("span", { "aria-label": label }, label)));
    assert.deepEqual(drawn(probe).map(([where, s]) => [where, rawIn(s)]), [["text", ["200B", "202E"]], ["aria-label", ["200B", "202E"]]]);
});

// --- plain text, and the controls ---

for (const [name, draw] of Object.entries(TEXTS)) test(`${name}: plain text is drawn as it is, with no marker`, () => {
    const root = mount(draw("plain text ⟨U+202E⟩ é 日本 👩‍💻"));
    assert.equal(root.querySelectorAll(".ctl-mark").length, 0);
    assert.ok(drawn(root).some(([, seen]) => seen.includes("plain text ⟨U+202E⟩ é 日本 👩‍💻")) || root.textContent.includes("plain text ⟨U+202E⟩ é 日本 👩‍💻"), "the text is there whole");
});

test("the evidence line's own date draws no marker in a locale that writes direction marks into a date", () => {
    const real = Date.prototype.toLocaleString;
    Date.prototype.toLocaleString = () => "9\u200f/10\u200f/2025";
    try {
        const root = mount(h(ManifestRow, { entry: manifest(), onRemove: noop }));
        assert.equal(root.querySelectorAll(".ctl-mark").length, 0);
        assert.match(root.querySelector(".pol-broken").textContent, /it exited 1 \(9\u200f?\/10\u200f?\/2025\)/);
    } finally { Date.prototype.toLocaleString = real; }
});

test("a policy whose label holds such characters: Edit saves only what changed, with the exact text, and Remove removes it", async () => {
    const edits = [], removed = [];
    const one = policy({ id: "p1", label: "same\u202e" }), two = policy({ id: "p2", label: "same" });
    const root = mount(h("div", null, [one, two].map((p) => h(PolicyRow, { key: p.id, policy: p, onEdit: (e) => edits.push([p.id, e]), onRemove: () => removed.push(p.id) }))));
    const first = root.querySelector('[data-policy-id="p1"]');
    await press([...first.querySelectorAll("button")].find((b) => b.textContent === "Edit"));
    type(box("Rule"), "(c) => false");
    await tick();
    await press(dialogButton("Save"));
    assert.deepEqual(edits, [["p1", { source: "(c) => false" }]], "the label is not sent back changed");
    await press([...first.querySelectorAll("button")].find((b) => b.textContent === "Edit"));
    type(box("Label"), "other\u202e");
    await tick();
    await press(dialogButton("Save"));
    assert.deepEqual(edits[1], ["p1", { label: "other\u202e" }]);
    await press(first.querySelector(".perm-x"));
    assert.deepEqual(removed, ["p1"]);
});

test("Remove on a hiding rule, a manifest and a library with such characters acts on that entry", async () => {
    const got = [];
    const root = mount(h("div", null,
        h(FilesRuleRow, { policy: rule({ source: "/w/\u202ea", label: "hide /w/\u202ea" }), exposes: ["show \u202e"], onRemove: (c) => got.push(["rule", c]) }),
        h(ManifestRow, { entry: manifest({ manifest: { program: "node", entrypoint: { path: "\u202ea.mjs", sha256: "c".repeat(64) }, command: COMMAND } }), onRemove: () => got.push(["manifest"]) }),
        h(LibraryRow, { entry: library({ module: "st\u200bats" }), onRemove: () => got.push(["library"]) })));
    for (const b of root.querySelectorAll(".perm-x")) await press(b);
    await press([...root.querySelectorAll(".pol-confirm button")].find((b) => b.textContent === "Remove"));
    assert.deepEqual(got, [["rule", false], ["manifest"], ["library"], ["rule", true]]);
});

test("a secret stored under a name the form would refuse is drawn marked, and Remove sends its exact name", async () => {
    const { REGISTRY_NAME } = await import("../src/secret-registry.ts").catch(() => ({}));
    const name = "TO\u202eKEN";
    if (REGISTRY_NAME) assert.ok(!REGISTRY_NAME.test(name), "the form refuses it");
    const root = mount(h(SecretsSectionBody, { initial: { names: [name, "TOKEN"], count: 2 } }));
    assert.deepEqual([...root.querySelectorAll(".secrets-row .pol-label")].map((e) => e.textContent), ["TO⟨U+202E⟩KEN", "TOKEN"]);
    sent.length = 0;
    await press(root.querySelector(".secrets-row .perm-x"));
    assert.deepEqual(sent.map((m) => m.payload), [{ op: "remove", name }]);
});

test("a secret whose entry cannot be read is drawn marked, and Remove and Enter again act on its exact name", async () => {
    const name = "TO\u202eKEN";
    const root = mount(h(SecretsSectionBody, { initial: { names: [], count: 1, unreadable: { names: [name], unnamed: 0, whole: false } } }));
    assert.equal(root.querySelector(".secrets-bad .pol-label code").textContent, "TO⟨U+202E⟩KEN");
    const button = (label) => [...root.querySelectorAll(".secrets-bad button")].find((b) => b.textContent === label);
    await press(button("Enter again"));
    assert.equal(doc.querySelector(".chat-dialog .secrets-name").value, name);
    sent.length = 0;
    await press(button("Remove"));
    assert.deepEqual(sent.map((m) => m.payload), [{ op: "remove", name }]);
});

// --- the shared row header: the name on its own line, the chips under it ---

const HEADERS = {
    policy: [() => h(PolicyRow, { policy: policy(), onEdit: noop, onRemove: noop }), ["allows", "proposed by the model"], ["Edit", "✕"]],
    "hiding rule": [() => h(FilesRuleRow, { policy: rule(), onRemove: noop }), ["hides", "files", "proposed by the model"], ["✕"]],
    manifest: [() => h(ManifestRow, { entry: manifest(), onRemove: noop }), ["Applies under the sandbox only", "proposed by the model"], ["✕"]],
    library: [() => h(LibraryRow, { entry: library(), onRemove: noop }), ["proposed by the model, approved by you"], ["✕"]],
    secret: [() => h(SecretsSectionBody, { initial: { names: ["TOKEN"], count: 1 } }), [], ["✕"]],
};

for (const [name, [draw, chips, buttons]] of Object.entries(HEADERS)) test(`${name} row header: the name's line holds only the name and the buttons, and the chips are one line under it`, () => {
    const head = mount(draw()).querySelector(".row-head");
    assert.deepEqual([...head.children].map((c) => c.classList.contains("row-name") ? "name" : c.classList.contains("row-actions") ? "actions" : c.className), ["name", "actions"]);
    assert.deepEqual([...head.querySelectorAll(".row-actions button")].map((b) => b.textContent), buttons);
    const line = head.nextElementSibling;
    assert.deepEqual(chips.length ? [...line.children].map((c) => c.textContent) : [], chips);
    assert.equal(line?.classList.contains("row-chips") ?? false, chips.length > 0);
});

// --- the warning cards: each title over today's sentence, word for word ---

/** The warning card with this title, or undefined. */
const card = (root, title) => [...root.querySelectorAll(".warn-card")].find((c) => c.querySelector(".warn-title").textContent === title);
const bodies = (c) => [...c.querySelectorAll(".warn-body")].map((b) => b.textContent);
const titles = (root) => [...root.querySelectorAll(".warn-title")].map((t) => t.textContent);
const button = (root, label) => [...root.querySelectorAll("button")].find((b) => b.textContent === label);
const SANDBOX_ONLY = "A script is described under the sandbox only, whoever added it: outside it nothing bounds what the script imports.";
const hints = (root) => [...root.querySelectorAll(".set-hint")].filter((e) => !e.closest(".warn-card")).map((e) => e.textContent);
const when = () => new Date(1760000000000).toLocaleString().replace(/[\u200e\u200f]/g, "");

test("failed evidence is a red card, \"Problem: evidence failed\", with a script's sandbox sentence inside it", () => {
    const root = mount(h(ManifestRow, { entry: manifest(), onRemove: noop }));
    const c = card(root, "Problem: evidence failed");
    assert.ok(c.classList.contains("warn-card-red"));
    assert.deepEqual(bodies(c), [`Evidence failed on node gen.mjs: it exited 1 (${when()}).`, SANDBOX_ONLY]);
    assert.equal(hints(root).some((t) => t.includes("under the sandbox only, whoever")), false);
});

test("a binary's failed evidence is the same card, without the script's sentence", () => {
    const root = mount(h(ManifestRow, { entry: binary(), onRemove: noop }));
    assert.deepEqual(bodies(card(root, "Problem: evidence failed")), [`Evidence failed on node gen.mjs: it exited 1 (${when()}).`]);
});

test("passed or missing evidence and the sandbox sentence are grey facts, not a card", () => {
    const none = mount(h(ManifestRow, { entry: manifest({ evidenceFailure: undefined }), onRemove: noop }));
    sameNode(card(none, "Problem: evidence failed"), undefined);
    assert.ok(hints(none).includes(`No evidence: no call of it was re-run. ${SANDBOX_ONLY}`));
    const passed = mount(h(ManifestRow, { entry: binary({ evidenceFailure: undefined, evidence: { calls: 2, at: 1760000000000 } }), onRemove: noop }));
    assert.equal(passed.querySelectorAll(".warn-card").length, 0);
    assert.ok(hints(passed).some((t) => t.startsWith("Evidence: 2 calls re-run under the sandbox")));
});

test("a script without runs-code has an amber card, \"Warning: runs-code is missing\", with the whole warning", async () => {
    const { SCRIPT_RUNS_CODE_WARNING } = await import("../src/shell/program-manifest.ts");
    const c = card(mount(h(ManifestRow, { entry: manifest(), onRemove: noop })), "Warning: runs-code is missing");
    assert.ok(c.classList.contains("warn-card-amber"));
    assert.deepEqual(bodies(c), [SCRIPT_RUNS_CODE_WARNING]);
});

test("a broken policy has a red card, \"Problem: this policy is broken\"", () => {
    const root = mount(h(PolicyRow, { policy: policy(), broken: "no such field", onEdit: noop, onRemove: noop }));
    const c = card(root, "Problem: this policy is broken");
    assert.ok(c.classList.contains("warn-card-red"));
    assert.deepEqual(bodies(c), ["Broken: no such field. It decides nothing until fixed."]);
    assert.deepEqual(titles(mount(h(PolicyRow, { policy: policy(), onEdit: noop, onRemove: noop }))), []);
});

for (const [exposes, sentence] of [
    [["show /w/a", "show /w/b"], "Removing it lets these decide instead: show /w/a; show /w/b. Remove it?"],
    [[], "Removing it lets the files it hides be read. Remove it?"],
]) test(`a hiding rule's confirmation is an amber card, "Warning: files may become readable", its buttons inside (${exposes.length} rules exposed)`, async () => {
    const got = [];
    const root = mount(h(FilesRuleRow, { policy: rule(), exposes, onRemove: (c) => got.push(c), onCancel: () => got.push("cancel") }));
    const c = card(root, "Warning: files may become readable");
    assert.ok(c.classList.contains("warn-card-amber"));
    assert.deepEqual(bodies(c), [sentence]);
    await press(button(c, "Remove"));
    await press(button(c, "Cancel"));
    assert.deepEqual(got, [true, "cancel"]);
});

test("the whole secrets list unreadable is an amber card, and removing it all asks in a second one with its buttons inside", async () => {
    const root = mount(h(SecretsSectionBody, { initial: { names: [], count: 0, unreadable: { names: [], unnamed: 0, whole: true } } }));
    const c = card(root, "Warning: the list cannot be read");
    assert.ok(c.classList.contains("warn-card-amber"));
    assert.deepEqual(bodies(c), ["The stored list of secrets is in a form this version does not know. A newer version may have written it: update the extension to keep them, or remove them all and enter them again."]);
    await press(button(root, "Remove all"));
    const ask = card(root, "Warning: this cannot be undone");
    assert.ok(ask.classList.contains("warn-card-amber"));
    assert.deepEqual(bodies(ask), ["Remove for good? They cannot be brought back."]);
    sent.length = 0;
    await press(button(ask, "Cancel"));
    sameNode(card(root, "Warning: this cannot be undone"), undefined);
    assert.deepEqual(sent, []);
    await press(button(root, "Remove all"));
    await press(button(card(root, "Warning: this cannot be undone"), "Remove"));
    assert.deepEqual(sent.map((m) => m.payload), [{ op: "drop-unreadable" }]);
});

test("one unreadable secret is an amber \"Cannot be read\" chip under its name, not a card", () => {
    const root = mount(h(SecretsSectionBody, { initial: { names: [], count: 1, unreadable: { names: ["TOKEN"], unnamed: 0, whole: false } } }));
    const row = root.querySelector(".secrets-bad");
    assert.equal(row.querySelector(".row-name").textContent, "TOKEN");
    assert.deepEqual([...row.querySelectorAll(".row-chips > *")].map((e) => [e.textContent, e.classList.contains("row-chip-warn")]), [["Cannot be read", true]]);
    sameNode(row.querySelector(".warn-card"), null);
});

// --- the manifest tree: a marked key past the page, and inert ---

test("a large manifest's tree opens to a marked key however deep, past the page", async () => {
    const m = await bigManifest();
    m.command.subcommands.api.flags["--cache"].extra = Object.fromEntries([...Array(250)].map((_, i) => [`k${i}`, 1]).concat([["late\u200b", 1]]));
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    assert.equal(root.querySelector(".pol-tree .jt-key .ctl-mark")?.textContent, "\\u200b");
});

test("a manifest's tree is inert: no hover card on a string with escapes, a cut string says how much is left, a closed object how many entries", async () => {
    const m = { program: "mytool", version: { range: "*", args: ["a\nb"], pattern: "p".repeat(300) }, command: COMMAND };
    const root = mount(h(ManifestRow, { entry: binary({ manifest: m }), onRemove: noop }));
    sameNode(root.querySelector(".pol-tree .hc"), null);
    assert.ok(treeText(root).includes("… (60 more chars)"), treeText(root));
    await press([...root.querySelectorAll(".pol-tree .jt-branch")].find((r) => r.textContent.startsWith('"version":')));
    assert.equal(root.querySelector(".pol-tree .jt-hidden")?.textContent, "3 entries hidden");
});
