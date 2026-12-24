// visible-settings-rows.test.mjs — the Settings rows a person keeps, edits or removes an entry on (a policy, a hiding rule, a program manifest, a Python library, a secret): outside text is drawn with its control and direction characters visible, and the controls still act on the exact entry.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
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
    // What the Settings modules read while they load; jsdom has no matchMedia.
    window.matchMedia = globalThis.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {} });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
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
    const text = mount(TEXTS["a library's source"](members.map((p) => String.fromCodePoint(p)).join("x"))).querySelector(".pol-code").textContent;
    assert.ok(text === members.map((p) => `⟨U+${hex(p)}⟩`).join("x"), "each member is its marker, in order, and nothing else is there");
});

test("a manifest's JSON block shows such a character as a JSON escape, and the block still parses to the stored manifest", () => {
    const m = { program: "node", entrypoint: { path: "a\u202eb\u200bc", sha256: "c".repeat(64) }, command: COMMAND };
    const code = mount(h(ManifestRow, { entry: manifest({ manifest: m }), onRemove: noop })).querySelector("pre.pol-code");
    assert.deepEqual([...code.querySelectorAll(".ctl-mark")].map((x) => x.textContent), ["\\u202e", "\\u200b"]);
    assert.deepEqual(JSON.parse(code.textContent), m);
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
    assert.equal(mount(TEXTS[name]("a\n\tb")).querySelector(".pol-code").textContent, "a\n\tb");
});

// --- the whole row at once ---

/** A row with a hostile value in every field a model can write. */
const ROWS = {
    policy: (t) => h(PolicyRow, { policy: policy({ label: t, source: t }), broken: t, onEdit: noop, onRemove: noop }),
    "hiding rule": (t) => h(FilesRuleRow, { policy: rule({ label: t, source: t }), exposes: [t, t], onRemove: noop }),
    "script manifest": (t) => h(ManifestRow, { entry: manifest({ root: t, manifest: { program: t, entrypoint: { path: t, sha256: t }, command: { ...COMMAND, paths: t, flags: { [t]: { effects: [t] } } } }, evidenceFailure: { argv: [t, t], why: t, at: 1760000000000 } }), onRemove: noop }),
    "program manifest": (t) => h(ManifestRow, { entry: binary({ manifest: { program: t, version: { range: t, args: [t], pattern: t }, command: COMMAND }, pin: { path: t, fingerprint: t, inRoot: false, version: t } }), onRemove: noop }),
    library: (t) => h(LibraryRow, { entry: library({ module: t, path: t, root: t, sha256: t, source: t, names: [{ name: t, kind: "def", signature: t }, { name: t, kind: "const" }] }), onRemove: noop }),
    secret: (t) => h(SecretsSectionBody, { initial: { names: [t], count: 1 } }),
};

/** The fewest text nodes, spoken labels and tips a whole row has with plain text in it: a row drawn empty or collapsed has fewer. */
const FLOOR = { policy: [9, 1, 1], "hiding rule": [9, 1, 1], "script manifest": [10, 1, 1], "program manifest": [9, 1, 1], library: [18, 1, 1], secret: [13, 4, 2] };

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

test("the walk finds a raw character where one is: the edit inputs keep the exact text", async () => {
    const label = "a\u202eb\u200bc";
    const root = mount(h(PolicyRow, { policy: policy({ label, source: label }), onEdit: noop, onRemove: noop }));
    await press([...root.querySelectorAll("button")].find((b) => b.textContent === "Edit"));
    assert.deepEqual(rawIn(root.querySelector("[aria-label=Label]").value), ["200B", "202E"]);
    assert.deepEqual(rawIn(root.querySelector("[aria-label=Source]").value), ["200B", "202E"]);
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
    type(first.querySelector("[aria-label=Source]"), "(c) => false");
    await tick();
    await press([...first.querySelectorAll("button")].find((b) => b.textContent === "Save"));
    assert.deepEqual(edits, [["p1", { source: "(c) => false" }]], "the label is not sent back changed");
    await press([...first.querySelectorAll("button")].find((b) => b.textContent === "Edit"));
    type(first.querySelector("[aria-label=Label]"), "other\u202e");
    await tick();
    await press([...first.querySelectorAll("button")].find((b) => b.textContent === "Save"));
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
