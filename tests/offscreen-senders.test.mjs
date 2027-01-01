// offscreen-senders.test.mjs — who the offscreen document answers (src/offscreen.ts): only the extension's own worker and
// pages, never a content script or another extension; a page of ours in a tab asks the worker instead. Every listener the document registers is found, not listed here, and
// each is given every message type the document names, so a new listener or a new type is held to it with no edit.
// The document is imported for real under a mocked `chrome` and a fake `Worker`, as offscreen-archive-sender.test.mjs does.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// The document arms reap timers on its workers; mocked, so none keeps the process alive.
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const EVENTS = ["onMessage", "onConnect", "onMessageExternal", "onConnectExternal"];
const registered = [];   // { event, fn }, every runtime listener the document adds
const effects = [];      // everything it did outside itself
globalThis.Worker = class {
    constructor(url) { effects.push(`worker ${url}`); }
    postMessage() { effects.push("post"); }
    terminate() { effects.push("terminate"); }
};
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: (m) => { effects.push(`send ${m?.type}`); return Promise.resolve(undefined); },
        ...Object.fromEntries(EVENTS.map((event) => [event, { addListener: (fn) => registered.push({ event, fn }) }])),
    },
};
await import("../src/offscreen.ts");

const source = readFileSync(`${ROOT}src/offscreen.ts`, "utf8");
const TYPES = [...new Set([...source.matchAll(/\btype\s*[!=]==\s*"([A-Z][A-Z_]+)"/g)].map((m) => m[1]))];
const T = { timeout: 20000 };

/** The sender the service worker's messages carry. */
const OWN = { id: "test", url: "chrome-extension://test/background.js", origin: "chrome-extension://test" };
const REFUSED = [
    ["a content script on a web page", { id: "test", tab: { id: 4, url: "https://evil.example/" }, url: "https://evil.example/", origin: "https://evil.example", frameId: 0 }],
    ["a page of ours open in a tab", { id: "test", tab: { id: 6, url: "chrome-extension://test/chat.html" }, url: "chrome-extension://test/chat.html", origin: "chrome-extension://test", frameId: 0 }],
    ["another extension", { id: "another-extension", url: "chrome-extension://another-extension/background.js", origin: "chrome-extension://another-extension" }],
    ["another extension's content script", { id: "another-extension", tab: { id: 5, url: "https://evil.example/" }, url: "https://evil.example/" }],
];

/** What a message is known by: a listener may read these to see whether it is its own before it reads the sender. */
const NAMES = ["type", "run", "client"];

/** A message of `type`, recording which fields other than {@link NAMES} are read: a refusal reads none of them. */
function probe(type) {
    const reads = [];
    const msg = new Proxy({ type, run: "r1", client: "c1" }, { get: (t, k) => { if (!NAMES.includes(k)) reads.push(String(k)); return t[k]; } });
    return { msg, reads };
}

/** Give one listener one message: what it read, answered and did, and whether it kept the channel open. */
function give(fn, type, sender) {
    const { msg, reads } = probe(type);
    const answers = [];
    const before = effects.length;
    const kept = fn(msg, sender, (r) => answers.push(r)) === true;
    return { reads, answers, kept, did: effects.slice(before) };
}

// --- every listener is found ---

test("the offscreen document listens for its own extension's messages alone, and every listener in its bundle is one the rows below ran", T, async () => {
    const out = await build({ absWorkingDir: ROOT, entryPoints: ["src/offscreen.ts"], bundle: true, write: false, metafile: true, format: "iife", logLevel: "silent", outdir: "x" });
    const files = Object.keys(out.metafile.inputs).filter((f) => f.startsWith("src/"));
    assert.ok(files.includes("src/offscreen.ts") && files.length > 1, "positive control: the scan reads the document and what it imports");
    const written = files.flatMap((f) => [...readFileSync(`${ROOT}${f}`, "utf8").matchAll(/\b(onMessage|onConnect|onMessageExternal|onConnectExternal)\??\.addListener\b/g)].map((m) => m[1]));
    assert.ok(written.length > 0, "a scan that finds no listener proves nothing");
    assert.equal(registered.length, written.length, "a listener added after the document loads would escape the rows below");
    assert.deepEqual([...new Set(registered.map((r) => r.event))], ["onMessage"], "a port or an external listener needs rows of its own");
    assert.ok(TYPES.length > 0, "a scan that finds no message type proves nothing");
});

// --- a sender other than the extension's own worker and pages is refused ---

for (const [who, sender] of REFUSED) {
    test(`no listener answers ${who}, whatever the message type: nothing of it used, no worker, no post, no answer`, T, () => {
        assert.ok(registered.length > 0 && TYPES.length > 0, "zero listeners or types found");
        for (const [i, { fn }] of registered.entries()) for (const type of [...TYPES, "NOT_A_TYPE"]) {
            assert.deepEqual(give(fn, type, sender), { reads: [], answers: [], kept: false, did: [] }, `listener ${i + 1}, ${type}`);
        }
    });
}

// --- the control: the same messages from the service worker are taken (last, since they start workers) ---

test("control: each listener takes at least one of the same messages from the service worker", T, () => {
    process.on("unhandledRejection", () => { /* a message with no fields fails inside its handler, which is past the check */ });
    for (const [i, { fn }] of registered.entries()) {
        const taken = TYPES.some((type) => {
            let r;
            try { r = give(fn, type, OWN); } catch { return true; }
            return r.kept || r.reads.length > 0 || r.answers.length > 0 || r.did.length > 0;
        });
        // Two do nothing this can see: one empties a cache, one passes an answer to a cell that is not running. Their check
        // is read from their text instead, where it returns before either act.
        if (!taken) {
            const text = fn.toString().replace(/\s+/g, "");
            assert.match(text, /FILES_HIDE_CHANGED|ML_ANSWER/, `listener ${i + 1} takes nothing, so its refusals above show nothing`);
            const act = text.search(/\.forget\(|sendResponse\(/);
            const check = text.indexOf("if(sender.id!==chrome.runtime.id||sender.tab)return");
            assert.ok(check >= 0 && check < act, `listener ${i + 1} reads the sender before it acts`);
        }
    }
});
