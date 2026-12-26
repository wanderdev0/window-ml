// tab-send-sites.test.mjs — every send by tab id is listed with its kind: the sources are walked through the compiler and compared with a declared list, so a send that is not on it fails.
//
// The list is tests/fixtures/tab-send-sites.json, one row for each file, enclosing function and send: how many there are,
// the kind (a list when it is more than one), and `at` when a send written there narrows the tab (a frame, a document).
// Listed: every direct send, and each call of a wrapper whose caller gives what is sent, or that is named in the
// finder's `ACTS`.
//
// What the finder does not see:
// 1. a send made through a function received as a value (a sender passed in as a parameter);
// 2. a port that is not looked up in a `Map<number, …Port…>` or a port-typed field, a reply on a port just connected included;
// 3. a call of a function that finds the tab itself (from a run's hash, say) rather than taking it as a parameter;
// 4. a wrapper whose tab parameter has a name outside the finder's `TAB_PARAM`;
// 5. `tabs.update`, `tabs.reload`, `tabs.captureVisibleTab` and `debugger.detach`, which are not counted as sends;
// 6. a send moved within one function: rows carry counts, not line numbers.
// A function that sends something fixed is a wrapper only when `ACTS` names it: a call of another one is not listed.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { findSends, sourcesUnder, rows, KIND, ACTS } from "./tab-send-finder.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SOURCES = sourcesUnder(ROOT);
const DECLARED = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures/tab-send-sites.json"), "utf8"));
const FOUND = findSends(SOURCES);

/** The uses of the watched chrome members that the finder cannot follow, each a line it reports. */
const NOT_FOLLOWED = [
    // The gallery's stand-in for the browser, which it builds when there is none.
    "src/gallery/gallery.tsx (top): a chrome namespace used as a value: page.chrome",
];

/** What differs between the sends found and the rows declared, one line for each. */
function differences(found, declared) {
    const line = ({ count: _, ...row }) => JSON.stringify(row);
    const want = new Map(declared.map((r) => [line(r), r.count])), have = new Map(rows(found).map((r) => [line(r), r.count]));
    const out = [];
    for (const [row, n] of have) if (n !== want.get(row)) out.push(`found ${n}, listed ${want.get(row) ?? 0}: ${row}`);
    for (const [row, n] of want) if (!have.has(row)) out.push(`found 0, listed ${n}: ${row}`);
    return out;
}

// --- the sources against the list ---

test("every send by tab id is listed with its kind", () => {
    assert.deepEqual(differences(FOUND.sites, DECLARED), [],
        "tests/fixtures/tab-send-sites.json differs from src/. A send that is found and not listed: add its row with its kind and count. A row that is found no more: remove it or set its count.");
});

test("every use of the watched chrome members is one the finder follows", () => {
    assert.deepEqual(FOUND.unknown, NOT_FOLLOWED, "write the send as a call of the chrome member, or of a constant holding its namespace");
});

test("every kind listed is one of the finder's kinds, and every one of them is used", () => {
    assert.deepEqual([...new Set(DECLARED.flatMap((r) => r.kind))].sort(), Object.values(KIND).sort());
});

test("each wrapper counted by name is still a function that takes a tab", () => {
    assert.deepEqual(ACTS.filter((name) => !FOUND.wrappers.includes(name)), [], "a renamed or removed function is renamed or removed in ACTS");
});

test("a send added to a copy of a source is named as not listed", () => {
    const file = "src/sw/sw-side-panel.ts";
    const added = findSends({ ...SOURCES, [file]: `${SOURCES[file]}\nexport function addedHere(tabId: number): void { toPageUi(tabId, {}); void chrome.tabs.sendMessage(tabId, {}, { frameId: 0 }); }\n` });
    assert.deepEqual(differences(added.sites, DECLARED), [
        `found 1, listed 0: ${JSON.stringify({ file, in: "addedHere", send: "chrome.tabs.sendMessage", kind: KIND.message, at: "top frame" })}`,
        `found 1, listed 0: ${JSON.stringify({ file, in: "addedHere", send: "toPageUi", kind: KIND.message })}`,
    ]);
});

// --- the finder, on small sources ---

/** What the finder says of one small source, or of several. */
const of = (source, acts) => findSends(typeof source === "string" ? { "src/a.ts": source } : source, acts);
const sends = (source) => of(source).sites.map((s) => s.send);

test("a source with no send has none", () => {
    const r = of(`export async function f(tabId: number) { await chrome.tabs.query({}); await chrome.tabs.get(tabId); chrome.runtime.sendMessage({ tabId }); }
        export function g() { if (chrome.tabs?.sendMessage && typeof chrome.userScripts.execute === "function") return; }`);
    assert.deepEqual([r.sites, r.unknown], [[], []]);
});

const FOLLOWED = {
    "a plain call": `chrome.tabs.sendMessage(1, {});`,
    "a constant holding the namespace": `const t = chrome.tabs; t.sendMessage(1, {});`,
    "a constant holding chrome": `const c = chrome; c.tabs.sendMessage(1, {});`,
    "optional chaining": `chrome?.tabs?.sendMessage?.(1, {});`,
    "through globalThis": `globalThis.chrome.tabs.sendMessage(1, {});`,
    "through a constant holding globalThis": `const g = globalThis as any; g.chrome.tabs.sendMessage(1, {});`,
    "an any cast": `(chrome as any).tabs.sendMessage(1, {}); ((globalThis as any).chrome.tabs as any).sendMessage(1, {});`,
    "element access": `chrome["tabs"]["sendMessage"](1, {}); globalThis["chrome"].tabs["sendMessage"](1, {});`,
};

test("each way of writing a call is found", () => {
    for (const [name, source] of Object.entries(FOLLOWED)) {
        const r = of(source);
        assert.deepEqual(r.unknown, [], name);
        assert.ok(r.sites.length && r.sites.every((s) => s.send === "chrome.tabs.sendMessage"), name);
    }
});

test("each of the other members is found", () => {
    assert.deepEqual(sends(`chrome.tabs.connect(1); chrome.scripting.executeScript({ target: { tabId: 1 } }); chrome.scripting.insertCSS({ target: { tabId: 1 } });
        chrome.scripting.removeCSS({ target: { tabId: 1 } }); chrome.userScripts.execute({ target: { tabId: 1 } }); chrome.debugger.attach({ tabId: 1 }, "1.3"); chrome.debugger.sendCommand({ tabId: 1 }, "A.b");`),
    ["chrome.tabs.connect", "chrome.scripting.executeScript", "chrome.scripting.insertCSS", "chrome.scripting.removeCSS", "chrome.userScripts.execute", "chrome.debugger.attach", "chrome.debugger.sendCommand"]);
});

const NOT_UNDERSTOOD = {
    "a send passed as a value": `declare const run: (f: unknown) => void; run(chrome.tabs.sendMessage);`,
    "a send held in a constant": `const send = chrome.tabs.sendMessage; send(1, {});`,
    "a send called through bind": `chrome.tabs.sendMessage.bind(chrome.tabs)(1, {});`,
    "a namespace passed as a value": `declare const run: (f: unknown) => void; run(chrome.tabs);`,
    "chrome passed as a value": `declare const run: (f: unknown) => void; run(chrome);`,
    "a namespace held in a variable that can change": `let t; t = chrome.tabs; t.sendMessage(1, {});`,
    "a member named by a value": `declare const k: "sendMessage"; chrome.tabs[k](1, {});`,
    "a namespace taken by destructuring": `const { tabs } = chrome; tabs.sendMessage(1, {});`,
    "chrome taken by destructuring": `const { chrome: c } = globalThis as any; c.tabs.sendMessage(1, {});`,
};

test("each way the finder cannot follow is reported", () => {
    for (const [name, source] of Object.entries(NOT_UNDERSTOOD)) assert.ok(of(source).unknown.length, name);
});

test("a call of a function given the tab and what is sent is a send, across files and through an object", () => {
    const r = of({
        "src/a.ts": `export function tell(tabId: number, m: unknown) { return chrome.tabs.sendMessage(tabId, m); }
            export function again(tabId: number, m: object) { tell(tabId, { m }); }
            export function fixed(tabId: number, runId: string) { tell(tabId, { runId }); }`,
        "src/b.ts": `import { tell as say, again, fixed } from "./a";
            interface Deps { mark(tab: number, m: object): void }
            declare function use(d: Deps): void;
            declare const keep: (f: unknown) => void;
            export function g() { say(1, 2); again(3, {}); fixed(4, "r"); keep(say); use({ mark: (tabId, m) => say(tabId, m) }); }
            export function h(d: Deps) { d.mark(4, {}); }`,
    });
    assert.deepEqual(r.wrappers, ["src/a.ts again", "src/a.ts tell", "src/b.ts mark"]);
    assert.deepEqual(rows(r.sites).map((s) => `${s.in} ${s.send}${s.handed ? " handed" : ""} ×${s.count}`),
        ["again tell ×1", "fixed tell ×1", "tell chrome.tabs.sendMessage ×1", "g again ×1", "g tell ×1", "g tell handed ×1", "g>mark tell ×1", "h mark ×1"]);
});

test("a function that sends something fixed is a wrapper only when it is named, and its kinds are a list", () => {
    const source = `export function press(tabId: number) { chrome.tabs.sendMessage(tabId, { type: "A" }); chrome.debugger.attach({ tabId }, "1.3"); }
        export function g() { press(1); }`;
    assert.equal(of(source, []).sites.length, 2);
    const call = of(source, ["src/a.ts press"]).sites.find((s) => s.in === "g");
    assert.deepEqual(call.kind, [KIND.attach, KIND.message]);
});

test("a message posted to a port looked up by tab id is a send", () => {
    const r = of(`const panelPorts = new Map<number, Set<chrome.runtime.Port>>(); const other = new Map<string, chrome.runtime.Port>();
        export function cue(tabId: number) { const ports = panelPorts.get(tabId); for (const p of ports!) p.postMessage(1); other.get("x")!.postMessage(2); }`);
    assert.deepEqual(r.sites.map((s) => [s.send, s.kind]), [["port of panelPorts", KIND.side]]);
});

test("a send that names a frame or a document says so", () => {
    const at = (source) => of(source).sites[0].at;
    assert.equal(at(`chrome.tabs.sendMessage(1, {});`), undefined);
    assert.equal(at(`chrome.tabs.sendMessage(1, {}, { frameId: 0 });`), "top frame");
    assert.equal(at(`declare const documentId: string; chrome.tabs.sendMessage(1, {}, { documentId });`), "one document");
    assert.equal(at(`chrome.scripting.executeScript({ target: { tabId: 1, allFrames: true } });`), "every frame");
    assert.equal(at(`declare const to: object; chrome.tabs.sendMessage(1, {}, to);`), "as a variable says");
});
