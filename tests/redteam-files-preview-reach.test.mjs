// redteam-files-preview-reach.test.mjs — RED TEAM for who can reach `files.preview` in the built worker (ml-fs slice
// 3, PR B; docs/spec/FILE_ATTACHMENTS.md "The preview"): no page, page relay, model tool or ml.fs op leads to it; an
// extension page's own port reaches it with a preview that reads no tab and writes nothing; the offscreen listener
// answers the service worker only. Written failing-first at 94b96ab6, where the command has no handler yet: the rows
// that demand an answer fail on their own assertion, while the guards that assert an absence hold as they would have
// before the command existed.
// The command's refusals are in redteam-files-preview-command.test.mjs; the reader and relay are in
// redteam-files-preview-serve.test.mjs; the renderer's whole text form is in redteam-files-preview-renderer.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";

import { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES, PAGE_RELAYED_EXTRA, RUN_CONTROL_TYPES } from "../src/page-relay.ts";
import { FS_READ_OPS, FS_WRITE_OPS } from "../src/ml/ml-fs.ts";
import { builtinTools } from "../src/tools/tool-registry.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const ALPHABET = "BFGHJLPQSUVWXYZ";
const fresh = (len = 16) => Array.from(randomBytes(len), (b) => ALPHABET[b % ALPHABET.length]).join("");
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 8000) {
    const end = Date.now() + cap;
    while (!done()) { if (Date.now() > end) return false; await tick(); }
    return true;
}
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));

const SITE = "https://news.example/article";
const UNAPPROVED = "https://unapproved.example/x";
const HUD = { url: "chrome-extension://test/chat.html" };
const PAGE = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://news.example", frameId: 0 };
const PAGE_UNNAPPROVED = { tab: { id: 9, url: UNAPPROVED }, url: UNAPPROVED, origin: "https://unapproved.example", frameId: 0 };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: true };
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const PATH = "attached/h1/notes.txt";

/** A built worker with two tabs (one approved page, one unapproved), a settled person's run on tab 7, and an extension port. */
function world() {
    const bg = loadBackground({
        siteGate: true,
        config: CONFIG,
        openTabs: [
            { id: 7, windowId: 3, active: true, url: SITE, title: "News" },
            { id: 9, windowId: 3, active: false, url: UNAPPROVED, title: "Unapproved" },
        ],
        local: { ml_site_schema: 2, ml_site_always: ["https://news.example"], ml_site_agents: {} },
        session: { privacyModeSession: true },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit(7, { documentId: "doc-7", url: SITE });
    bg.commit(9, { documentId: "doc-9", url: UNAPPROVED });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (hash) => !state().controllers.includes(hash) && !state().starting.includes(hash);
    const port = bg.connect("ml-sessions", HUD);
    port.send({ type: "sessions" });
    let cmdId = 0;
    const command = async (cmd) => {
        const id = ++cmdId;
        port.send({ type: "cmd", id, command: cmd });
        assert.ok(await until(() => port.messages.some((m) => m.id === id)), "the command is answered");
        return plain(port.messages.find((m) => m.id === id).result);
    };
    /** Settle a person's run on tab 7; its session is the one this worker holds. */
    const settled = async () => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 });
        assert.ok(await until(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash && ended(r.hash))), "the first turn settles");
        return r.hash;
    };
    /** Answer FILES_PREVIEW in the worker with `reply(msg)` and record every message the relay sent. */
    const answer = (reply) => {
        const asked = [];
        const orig = bg.context.chrome.runtime.sendMessage;
        bg.context.chrome.runtime.sendMessage = async (msg) => {
            if (msg?.type === "FILES_PREVIEW") {
                asked.push(plain(msg));
                return reply ? reply(plain(msg)) : undefined;
            }
            return orig(msg);
        };
        return { asked, restore: () => { bg.context.chrome.runtime.sendMessage = orig; } };
    };
    const previewCmd = (hash, path = PATH, extra = {}) => ({ type: "files.preview", session: { runtime: "local", hash }, path, ...extra });
    return { bg, port, command, settled, answer, previewCmd, ended };
}

// --- R1: no page relay, no model tool, no ml.fs op, no page sender reaches it ---

test("RED TEAM (preview R1): no page-relayed type, no page-started type, no builtin tool name and no ml.fs op names a preview", () => {
    const relayNames = [
        ...Object.keys(HANDLE_MAP),
        ...Object.values(HANDLE_MAP).flatMap((e) => [e?.type, e?.responseType]),
        ...PAGE_STARTED_TYPES, ...PAGE_UNGATED_TYPES, ...PAGE_RELAYED_EXTRA, ...RUN_CONTROL_TYPES,
    ].filter((n) => typeof n === "string");
    assert.ok(relayNames.length > 10, "the relay's lists were read");
    assert.deepEqual(relayNames.filter((n) => /preview/i.test(n)), [], "a page-relayed or page-started type names a preview");
    const toolNames = builtinTools().map((d) => d.name);
    assert.ok(toolNames.includes("exec") && toolNames.includes("python_exec"), "the tool registry was read");
    assert.deepEqual(toolNames.filter((n) => /preview/i.test(n)), [], "a builtin tool name names a preview");
    const opNames = [...FS_READ_OPS, ...FS_WRITE_OPS];
    assert.ok(opNames.includes("read") && opNames.includes("open"), "the ml.fs ops were read");
    assert.deepEqual(opNames.filter((n) => /preview/i.test(n)), [], "an ml.fs op names a preview");
});

test("RED TEAM (preview R1): a page's port is disconnected, and a page posting files.preview or FILES_PREVIEW gets no answer and starts no read; an extension page reaches it", { ...T }, async () => {
    const w = world();
    const hash = await w.settled();
    const MARKER = `marker-${fresh(18)}`;
    const text = `preview ${MARKER}`;
    const ans = w.answer(() => ({ ok: { size: text.length, text, read: text.length, stopped: false } }));
    try {
        // A page's port: disconnected, nothing sent through it is answered, nothing reaches the offscreen doc.
        const pagePort = w.bg.connect("ml-sessions", PAGE);
        assert.equal(pagePort.wasDisconnected(), true, "a page's ml-sessions port was not disconnected");
        pagePort.send({ type: "cmd", id: 1, command: w.previewCmd(hash) });
        await new Promise((r) => setTimeout(r, 40));
        assert.deepEqual(pagePort.messages, [], "a page's port got an answer");
        assert.deepEqual(ans.asked, [], "a page's port reached the offscreen document");
        // A page's runtime message naming the command or the offscreen type: no ok answer, no relay, no runtime send.
        for (const sender of [PAGE, PAGE_UNNAPPROVED]) {
            const before = w.bg.runtimeSent.length;
            for (const msg of [
                { type: "FILES_PREVIEW", session: hash, path: PATH, max: 64 },
                { type: "files.preview", session: hash, path: PATH, max: 64 },
                { type: "CMD", command: w.previewCmd(hash) },
                { type: "cmd", id: 77, command: w.previewCmd(hash) },
            ]) {
                const { kept, answered } = w.bg.sendKept(msg, sender);
                let a, got = false;
                answered.then((v) => { a = plain(v); got = true; });
                await new Promise((r) => setTimeout(r, 25));
                assert.notEqual(kept, true, `a page's message kept a response channel open: ${JSON.stringify(msg)}`);
                assert.equal(got && a?.ok === true, false, `a page's message was answered ok: ${JSON.stringify(a)}`);
                assert.equal(String(a?.data?.text ?? "").includes(MARKER), false, "a page's message carried the preview");
            }
            assert.equal(w.bg.runtimeSent.length, before, "a page's message sent a runtime message");
            assert.deepEqual(ans.asked, [], "a page's message reached the offscreen document");
        }
        // Positive control: this extension's own page reaches the preview and gets its text.
        const r = await w.command(w.previewCmd(hash, PATH, { max: 64 }));
        assert.deepEqual(r, { ok: true, data: { size: text.length, text, read: text.length, stopped: false } }, JSON.stringify(r));
        assert.deepEqual(ans.asked, [{ type: "FILES_PREVIEW", session: hash, path: PATH, max: 64 }], "the relay sent the contract message, and only for the extension page");
    } finally {
        ans.restore();
    }
});

// --- Q1: ungated — privacy mode on over the session's own tab, the preview still works and touches no tab ---

test("RED TEAM (preview Q1): with privacy mode covering the session's own tab, the preview is answered and reads or messages no tab", { ...T }, async () => {
    const w = world();
    const hash = await w.settled();
    const MARKER = `priv-${fresh(18)}`;
    const text = `visible ${MARKER}`;
    const ans = w.answer((msg) => (msg.session === hash && msg.path === PATH
        ? { ok: { size: text.length, text, read: text.length, stopped: false } }
        : { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }));
    try {
        // Cover tab 7 (the session's own tab) with its URL hash held; the session marker is set, so no restart match runs.
        w.bg.setLocal({
            privacyModeSalt: SALT,
            privacyMode: { all: false, tabs: [7], urls: { 7: hashOf(SITE) }, pending: [] },
        });
        await new Promise((r) => setTimeout(r, 20));
        // Clear and wrap every tab, capture, injection and debugger touch after the run settled.
        w.bg.tabMessages.length = 0;
        w.bg.captures.length = 0;
        w.bg.scriptingCalls.length = 0;
        w.bg.debuggerCalls.length = 0;
        w.bg.runtimeSent.length = 0;
        const spy = { query: 0, get: 0 };
        const tabs = w.bg.context.chrome.tabs;
        const origQuery = tabs.query, origGet = tabs.get;
        tabs.query = async (...a) => { spy.query++; return origQuery(...a); };
        tabs.get = (...a) => { spy.get++; return origGet(...a); };
        try {
            const r = await w.command(w.previewCmd(hash, PATH, { max: 64 }));
            assert.deepEqual(r, { ok: true, data: { size: text.length, text, read: text.length, stopped: false } }, `privacy covered the preview or refused it: ${JSON.stringify(r)}`);
            assert.deepEqual(ans.asked, [{ type: "FILES_PREVIEW", session: hash, path: PATH, max: 64 }], "the relay's request");
            assert.equal(spy.query + spy.get, 0, "the preview read a tab");
            assert.deepEqual(w.bg.tabMessages, [], "the preview messaged a tab");
            assert.deepEqual(w.bg.captures, [], "the preview captured a tab");
            assert.deepEqual(w.bg.scriptingCalls, [], "the preview injected a script");
            assert.deepEqual(w.bg.debuggerCalls, [], "the preview attached the debugger");
            assert.deepEqual(w.bg.runtimeSent, [], "the preview sent a runtime message other than FILES_PREVIEW");
            assert.equal(JSON.stringify({ local: w.bg.localStore, session: w.bg.sessionStore, stored: w.bg.stored }).includes(MARKER), false, "the preview's text reached storage");
            const keys = [...Object.keys(w.bg.localStore), ...Object.keys(w.bg.sessionStore)];
            assert.equal(keys.some((k) => k.includes(hash) || k.includes(PATH) || k.includes("attached/h1")), false, `a storage key concatenates the session or path: ${JSON.stringify(keys.filter((k) => k.includes(hash) || k.includes("attached")))}`);
        } finally {
            tabs.query = origQuery;
            tabs.get = origGet;
        }
    } finally {
        ans.restore();
    }
});

// --- R10/R10b/R14: drawn and dropped; no preview byte in storage, log, console or a refusal's text ---

test("RED TEAM (preview R10/R10b/R14): a preview's bytes and a refusing reader's own text reach no storage, log, console or error answer, and no key concatenates the session or path", { ...T }, async () => {
    const w = world();
    const hash = await w.settled();
    const A = `ok-${fresh(18)}`;
    const B = `raw-${fresh(18)}`;
    const spoken = [];
    const c = w.bg.context.console;
    const origConsole = {};
    for (const k of ["log", "info", "warn", "error", "debug"]) {
        origConsole[k] = c[k];
        c[k] = (...a) => { spoken.push([k, ...a]); };
    }
    const localKeys = Object.keys(w.bg.localStore).sort();
    const sessionKeys = Object.keys(w.bg.sessionStore).sort();
    const ans = w.answer((msg) => msg.path === PATH
        ? { ok: { size: A.length, text: A, read: A.length, stopped: false } }
        : { fail: "forbidden", message: `${B} ${msg.path} ${PREVIEW_SENTENCE.noSuchFile}` });
    try {
        // Positive control: a successful preview reaches the client and writes nothing.
        const good = await w.command(w.previewCmd(hash, PATH));
        assert.deepEqual(good, { ok: true, data: { size: A.length, text: A, read: A.length, stopped: false } }, JSON.stringify(good));
        // A refusal carrying the reader's own text is scrubbed to the kind's fixed sentence before the client sees it.
        const bad = await w.command(w.previewCmd(hash, `attached/h1/bad-${fresh(8)}.txt`));
        assert.deepEqual(bad, { ok: false, error: { code: "forbidden", message: PREVIEW_SENTENCE.hidden } }, JSON.stringify(bad));
        assert.equal(JSON.stringify(bad).includes(B), false, "the reader's text reached the client");
        ans.restore();
        // An answer that is not a valid ok shape is a fixed refusal, carrying none of its fields.
        const invalid = w.answer(() => ({ ok: { size: -1, text: B, read: 1, stopped: false } }));
        let inv;
        try { inv = await w.command(w.previewCmd(hash, PATH)); } finally { invalid.restore(); }
        assert.equal(inv?.ok, false, `an invalid ok answer was passed through: ${JSON.stringify(inv)}`);
        assert.ok(["invalid", "not-found", "forbidden", "unsupported", "failed", "unavailable"].includes(inv?.error?.code), `the refusal's kind: ${JSON.stringify(inv)}`);
        assert.ok(Object.values(PREVIEW_SENTENCE).includes(inv?.error?.message), `the refusal's sentence: ${JSON.stringify(inv)}`);
        assert.equal(JSON.stringify(inv).includes(B), false, "the invalid answer's marker reached the client");
        // An answer with no reply at all: unavailable, fixed sentence.
        const none = w.answer(() => undefined);
        let no;
        try { no = await w.command(w.previewCmd(hash, PATH)); } finally { none.restore(); }
        assert.deepEqual(no, { ok: false, error: { code: "unavailable", message: PREVIEW_SENTENCE.unavailable } }, `no reply: ${JSON.stringify(no)}`);
        assert.equal(JSON.stringify(no).includes(B), false, "the missing reply's marker reached the client");
        const scans = [
            ["storage", JSON.stringify({ local: w.bg.localStore, session: w.bg.sessionStore, stored: w.bg.stored })],
            ["console", JSON.stringify(spoken)],
            ["runtime messages", JSON.stringify(w.bg.runtimeSent)],
            ["tab messages", JSON.stringify(w.bg.tabMessages)],
        ];
        for (const [where, text] of scans) {
            assert.equal(text.includes(A), false, `the preview text reached ${where}`);
            assert.equal(text.includes(B), false, `the refusal's raw text reached ${where}`);
        }
        assert.equal(spoken.length, 0, `the preview spoke to the console: ${JSON.stringify(spoken)}`);
        assert.deepEqual(Object.keys(w.bg.localStore).sort(), localKeys, "a preview added or removed a local storage key");
        assert.deepEqual(Object.keys(w.bg.sessionStore).sort(), sessionKeys, "a preview added or removed a session storage key");
        const keys = [...Object.keys(w.bg.localStore), ...Object.keys(w.bg.sessionStore)];
        assert.equal(keys.some((k) => k.includes(hash) || k.includes(PATH) || k.includes("attached/h1")), false, "a storage key concatenates the session or path");
    } finally {
        for (const k of Object.keys(origConsole)) c[k] = origConsole[k];
        ans.restore();
    }
});

// --- the offscreen listener answers the service worker only ---

const listeners = [];
const sentOut = [];
globalThis.Worker = class { postMessage() {} terminate() {} };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentOut.push(m); return Promise.resolve(undefined); },
    },
};
await import("../src/offscreen.ts");

test("RED TEAM (preview): the offscreen listener ignores FILES_PREVIEW from a tab, another extension or a bare sender, and answers the service worker's own message with an open channel", () => {
    const msg = { type: "FILES_PREVIEW", session: "c0ffee7e57", path: PATH, max: 64 };
    assert.ok(listeners.length > 0, "the offscreen listener registered");
    for (const sender of [
        { id: "test", tab: { id: 7 } },
        { id: "other-extension" },
        { tab: { id: 7 } },
        {},
        { id: "test", url: "chrome-extension://test/sidebar.html", tab: { id: 7 } },
        { id: "test", tab: { id: 0 } },
    ]) {
        sentOut.length = 0;
        let answered = false;
        for (const fn of listeners) {
            const r = fn(msg, sender, () => { answered = true; });
            assert.notEqual(r, true, `no async channel kept open for ${JSON.stringify(sender)}`);
        }
        assert.equal(answered, false, `no answer to ${JSON.stringify(sender)}`);
        assert.deepEqual(sentOut, [], `a forged sender made the offscreen document send: ${JSON.stringify(sentOut)}`);
    }
    // Positive control: the service worker's own message keeps the channel open.
    const mine = listeners.map((fn) => fn(msg, { id: "test" }, () => {}));
    assert.ok(mine.includes(true), "the service worker's own FILES_PREVIEW keeps the channel open");
});
