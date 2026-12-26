// visible-site-reason.test.mjs — a site's reason for asking (src/site-requests.ts): stored exactly as sent, marked at every place that draws it, and read nowhere else.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { ts } from "../scripts/refactor/project.mjs";
import { JSDOM } from "jsdom";
const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let h, render, doc, win, RequestRow, site;

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.HTMLElement = dom.window.HTMLElement;
    doc = dom.window.document;
    win = dom.window;
    ({ h, render } = require_("preact"));
    ({ RequestRow } = await import("../src/sidebar/settings/requests-section.tsx"));
    site = await import("../src/site-requests.ts");
});
after(() => { render(null, doc.getElementById("root")); doc.defaultView.close(); });

const ask = (reason) => site.askAccess({ v: site.REQUESTS_SCHEMA, entries: [] }, { always: [], session: [], denied: [], agents: {}, selfApprove: [] }, { reason },
    { origin: "https://a.example", domain: "a.example", gesture: true, sitesMayAsk: true, openedByAgent: false, now: 1_000_000 }).created;
const tick = () => new Promise((r) => setTimeout(r, 0));
const marks = (el) => [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);

/** A reason with an override, a zero-width space and a lone surrogate, and beside them the marker typed as plain words. */
const HIDDEN = "a\u202eb\u200bc\ud800d \u27e8U+202E\u27e9";
const SHOWN = "The site says: “a⟨U+202E⟩b⟨U+200B⟩c⟨U+D800⟩d ⟨U+202E⟩”";
const MARKS = ["⟨U+202E⟩", "⟨U+200B⟩", "⟨U+D800⟩"];

/** Draws one waiting request as Settings does, and gives its row. */
const row = (r) => {
    const root = doc.getElementById("root");
    render(null, root);
    render(h(RequestRow, { r: { ...r, allowed: false } }), root);
    return root.querySelector(".req-row");
};

// --- the stored text ---

test("a reason is trimmed and cut at 200 characters with no marker in the count, and the cut never splits a surrogate pair", () => {
    assert.equal(ask(`  a\u202eb  `).reason, "a\u202eb");
    assert.equal(ask("\u202e".repeat(500)).reason, "\u202e".repeat(site.REASON_MAX));
    const pair = "\u{1F600}";
    assert.equal(ask("x".repeat(site.REASON_MAX - 1) + pair).reason, "x".repeat(site.REASON_MAX - 1), "a pair across the cut is left out whole");
    assert.equal(ask("x".repeat(site.REASON_MAX - 2) + pair + "y").reason, "x".repeat(site.REASON_MAX - 2) + pair, "a pair that just fits is kept");
    assert.equal(ask("a\ud800b").reason, "a\ud800b", "a half the site sent is kept as sent");
});

// --- the two draws in Settings (the popup's two: tests/popup-whitelist.test.js) ---

test("Settings: a request row marks the hidden characters of the reason, and a marker the site typed is not one", () => {
    const says = row(ask(HIDDEN)).querySelector(".req-says");
    assert.equal(says.textContent, SHOWN);
    assert.deepEqual(marks(says), MARKS);
});

test("Settings: the self-approval confirmation marks the hidden characters of the reason", async () => {
    const el = row({ ...ask(HIDDEN), kind: "selfApprove" });
    el.querySelector(".req-buttons button").dispatchEvent(new win.MouseEvent("click", { bubbles: true }));
    await tick(); await tick();
    const says = doc.querySelector(".req-confirm .req-says");
    assert.equal(says.textContent, SHOWN);
    assert.deepEqual(marks(says), MARKS);
});

test("an entry an older build stored, its markers already written as text, is read and drawn as those words", () => {
    const old = { v: 1, entries: [{ origin: "https://a.example", domain: "a.example", kind: "access", agents: false, reason: "a⟨U+202E⟩b", at: 5, state: "pending", asks: 1 }] };
    const [entry] = site.readStore(JSON.parse(JSON.stringify(old))).entries;
    assert.deepEqual(entry, old.entries[0]);
    const says = row(entry).querySelector(".req-says");
    assert.equal(says.textContent, "The site says: “a⟨U+202E⟩b”");
    assert.deepEqual(marks(says), []);
});

// --- who reads it ---

test("the reason is read only by the two files that draw it, and entries are handled only by the files listed here", () => {
    const cfg = ts.parseJsonConfigFileContent(ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile).config, ts.sys, ROOT);
    const files = cfg.fileNames.filter((f) => f.startsWith(path.join(ROOT, "src") + path.sep));
    const service = ts.createLanguageService({
        getCompilationSettings: () => cfg.options, getScriptFileNames: () => files, getScriptVersion: () => "1",
        getScriptSnapshot: (f) => (ts.sys.fileExists(f) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(f)) : undefined),
        getCurrentDirectory: () => ROOT, getDefaultLibFileName: ts.getDefaultLibFilePath,
        fileExists: ts.sys.fileExists, readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory, directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
    });
    const file = path.join(ROOT, "src/site-requests.ts");
    const source = service.getProgram().getSourceFile(file);
    const entry = source.statements.find((s) => ts.isInterfaceDeclaration(s) && s.name.text === "AccessRequest");
    const reason = entry.members.find((m) => m.name.getText(source) === "reason");
    /** Every use of the name declared at `node`, counted by file. */
    const uses = (node) => {
        const n = {};
        for (const r of service.findReferences(file, node.getStart(source)).flatMap((x) => x.references)) {
            const f = path.relative(ROOT, r.fileName).split(path.sep).join("/");
            if (f !== "src/site-requests.ts") n[f] = (n[f] ?? 0) + 1;
        }
        return n;
    };
    // A new reader: mark the reason where it is drawn, add a row that reads its DOM, then list it. Never a model or a page.
    assert.deepEqual(uses(reason.name), { "src/popup/waiting.tsx": 5, "src/sidebar/settings/requests-section.tsx": 4 });
    const handlers = new Set(["AccessRequest", "WaitingRequest", "RequestStore"].flatMap((name) =>
        Object.keys(uses(source.statements.find((s) => ts.isInterfaceDeclaration(s) && s.name.text === name).name))));
    assert.deepEqual([...handlers].sort(), ["src/popup/waiting.tsx", "src/sidebar/settings/requests-section.tsx", "src/sw/sw-access-requests.ts", "src/sw/sw-badge.ts"]);
});
