// RED TEAM — the masked mark of a Download (docs/spec/FILE_MANAGE.md, "The person is told when the saved copy differs").
// What a page, a hub, a model or a code channel, an unaligned or short range, a refusal or a changed file must NOT get:
// the `masked` field, and a note for a save that was not this person's own masked save. Harness: a real AgentFiles on
// fake-indexeddb, RangedReader with production's hide and mask rules, filesReadServer, createCommandHandler, the worker
// relay, the built worker with privacy mode on, and the chat panel over the fake host.

import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { filesReadServer } from "../src/session/files-read-serve.ts";
import { FILE_READ_MAX, READ_SENTENCE as S, tellsMasked } from "../src/session/files-read.ts";
import { readSessionFile } from "../src/sw/sw-files-read.ts";
import { readWholeFile, downloadName } from "../src/chat/file-download.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 20000 };
const HASH = "c0de0001";
const VALUE = "hunter2-hunter2-hunter2", FAKE = "FAKE-0123456789-abcdefg";
const FORMS = [{ find: VALUE, name: "KEY", put: "[KEY]", fake: FAKE }];
const REAL_SHA = "a".repeat(64);

/** A real store under agent/ and attached/, production's hide rules, the reader, and the range server. */
async function setup(files, { hide = [], forms = [], attachedText = `open:${VALUE}` } = {}) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    for (const [p, d] of Object.entries(files)) await agent.commit(HASH, [{ op: "put", path: p, data: new Blob([d]) }], { hidden: () => false });
    const attached = [{ handle: "aaaaaaaa", name: "in.txt", key: "k", bytes: attachedText.length, sha256: REAL_SHA, attachedMs: 1, mime: "text/plain" }];
    const source = { attached: async () => attached, blob: async () => new Blob([attachedText]), secretForms: async () => forms };
    const entries = hide.map((s) => ({ id: s, effect: "hide", source: s, layer: "session" }));
    const hidden = (_s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 1 });
    let disposed = 0;
    const open = (onMasked) => { const ch = reader.openChannel("files", { formsOnce: true, onMasked }); return { ...ch, dispose: () => { disposed++; ch.dispose(); } }; };
    const server = filesReadServer({ open });
    const ask = (path) => async (offset, length, version) => {
        const r = await server.read(HASH, path, offset, length, version);
        return "ok" in r ? { ok: true, data: r.ok } : { ok: false, error: { code: r.fail, message: r.message } };
    };
    return { server, ask, agent, reader, put: (path, data) => agent.commit(HASH, [{ op: "put", path, data: new Blob([data]) }], { hidden: () => false }), disposed: () => disposed };
}
const textOf = (r) => Buffer.from(r.ok.base64, "base64").toString();
const keysOf = (r) => Object.keys("ok" in r ? r.ok : r);
const MASKED_KEYS = ["size", "version", "base64", "masked"];
const PLAIN_KEYS = ["size", "version", "base64"];

// --- M1: who gets the masked mark ---

test("RED TEAM (masked M1): the masked field reaches only this browser's own extension page; a hub sender at any scope, a page, a model or a bare sender gets a refusal with no mark and no read; the handler reaches only its read dep and leaves the index as it was; a masked save raises no notice and no console line", T, async (t) => {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 7, trusted: true });
    const before = JSON.stringify(index.list());
    const calls = [], seen = [];
    let logs = 0;
    t.mock.method(console, "log", () => { logs++; });
    t.mock.method(console, "warn", () => { logs++; });
    t.mock.method(console, "error", () => { logs++; });
    const base = { runtime: "local", index, readFile: async (...a) => { calls.push(a); return { ok: { size: 1, version: "v", base64: "YQ==", masked: true } }; } };
    const deps = new Proxy(base, { get(o, k) { seen.push(String(k)); return Reflect.get(o, k); } });
    const run = createCommandHandler(deps);
    const cmd = { type: "files.read", session: { runtime: "local", hash: HASH }, path: "agent/a.txt", offset: 0, length: FILE_READ_MAX };
    for (const scopes of [[], ["view"], ["drive"], ["view", "drive"], ["admin"], ["screen"], ["view", "drive", "approve", "admin", "screen"]]) {
        for (const session of [{ runtime: "local", hash: HASH }, { runtime: "local", hash: "deadbeef" }, { runtime: "hub", hash: HASH }, { runtime: "local" }, null]) {
            const r = await run({ ...cmd, session }, { via: "hub", device: "d", scopes });
            assert.deepEqual(r, { ok: false, error: { code: "unsupported", message: S.hub } }, `${JSON.stringify(session)} ${JSON.stringify(scopes)}`);
            assert.equal(JSON.stringify(r).includes("masked"), false);
        }
    }
    for (const via of ["page", "content-script", "content", "tab", "model", "run", ""]) {
        for (const over of [{}, { path: "../x" }, { offset: -1, length: 0 }, { length: FILE_READ_MAX + 1 }, { version: 3 }]) {
            const r = await run({ ...cmd, ...over }, { via });
            assert.deepEqual(r, { ok: false, error: { code: "unsupported", message: S.hub } }, `${via} ${JSON.stringify(over)}`);
            assert.equal(JSON.stringify(r).includes("masked"), false);
        }
    }
    assert.deepEqual(calls, [], "a refused sender reached the read dependency");
    // Positive control: this browser's own page reaches the read and gets the mark, with only the contract's fields.
    const r = await run(cmd);
    assert.deepEqual(r, { ok: true, data: { size: 1, version: "v", base64: "YQ==", masked: true } });
    assert.deepEqual(Object.keys(r.data), MASKED_KEYS);
    assert.deepEqual(calls, [[HASH, "agent/a.txt", 0, FILE_READ_MAX, undefined]]);
    assert.deepEqual(seen.filter((k) => !["runtime", "index", "readFile", "ownsRuntime"].includes(k)), [], `deps read: ${seen}`);
    assert.ok(seen.includes("readFile"), "the handler did read through its readFile dep");
    assert.equal(JSON.stringify(index.list()), before, "the session index changed");
    // A masked save is not a notice in the store, and nothing is written to the console.
    const { ChatStore } = await import("../src/chat/chat-store.ts");
    const bytes = Buffer.from("abcd").toString("base64");
    const store = new ChatStore({ send: async () => ({ ok: true, data: { size: 4, version: "v", base64: bytes, masked: true } }) });
    const got = await store.downloadFile(`local:${HASH}`, "agent/a.txt");
    assert.equal(got.masked, true);
    assert.equal(Buffer.from(await got.ok.arrayBuffer()).toString(), "abcd");
    assert.deepEqual(store.notices.value, []);
    assert.equal(logs, 0, "a console line was written");
});

// --- M2: a code channel is never told ---

test("RED TEAM (masked M2): a channel opened without onMasked carries no masked key on stat, open, fstat or read, while its bytes are still the fakes; with onMasked the aligned full range over the value fires it once and a range without the value fires it not at all", T, async () => {
    const p = 700000;
    const w = await setup({ "s.txt": `${"x".repeat(p)}${VALUE}end` }, { forms: FORMS });
    const ch = w.reader.openChannel("files", { formsOnce: true });
    ch.setSession(HASH);
    try {
        const st = await ch.stat("agent/s.txt");
        const opened = await ch.open("agent/s.txt");
        const dest = new Uint8Array(FILE_READ_MAX);
        const n = await ch.read(opened.fd, 524288, FILE_READ_MAX, dest);
        const fs = await ch.fstat(opened.fd);
        assert.equal(n, opened.size - 524288);
        for (const [what, v] of [["stat", st], ["open", opened], ["fstat", fs]]) {
            assert.equal(Object.hasOwn(v, "masked"), false, what);
            assert.equal(JSON.stringify(v).includes("masked"), false, what);
        }
        assert.equal(n, opened.size - 524288);
        assert.ok(n > VALUE.length);
        const got = Buffer.from(dest.subarray(0, n)).toString();
        assert.ok(!got.includes(VALUE), "the value survived a channel without onMasked");
        assert.ok(got.includes(FAKE), "the channel's bytes were not the fakes");
    } finally { ch.dispose(); }
    let fired = 0;
    const ch2 = w.reader.openChannel("files", { formsOnce: true, onMasked: () => { fired++; } });
    ch2.setSession(HASH);
    try {
        const opened = await ch2.open("agent/s.txt");
        const no = new Uint8Array(FILE_READ_MAX);
        await ch2.read(opened.fd, 0, FILE_READ_MAX, no);
        assert.equal(fired, 0, "a range holding no value fired onMasked");
        const yes = new Uint8Array(FILE_READ_MAX);
        const n = await ch2.read(opened.fd, 524288, FILE_READ_MAX, yes);
        assert.equal(n, opened.size - 524288);
        assert.equal(fired, 1, "the aligned range over the value did not fire onMasked once");
        assert.ok(Buffer.from(yes.subarray(0, n)).toString().includes(FAKE));
    } finally { ch2.dispose(); }
});

// --- M3: only Download's own aligned whole ranges ---

test("RED TEAM (masked M3): tellsMasked is true only for a full 512 KiB range from a 512 KiB edge, enumerated at every offset across both value edges; the range server says masked only on such a range that really holds a changed byte, including the tail range, and never past the end", T, async () => {
    const p = 700000, len = VALUE.length;
    const lo = Math.max(0, p - FILE_READ_MAX - 1), hi = p + len + FILE_READ_MAX + 2;
    let checked = 0;
    for (let s = lo; s <= hi; s++) {
        checked++;
        assert.equal(tellsMasked(s, FILE_READ_MAX), s % FILE_READ_MAX === 0, `offset ${s}`);
    }
    assert.ok(checked >= 1_048_603, `enumerated only ${checked} offsets`);
    assert.equal(tellsMasked(0, 1), false);
    assert.equal(tellsMasked(0, VALUE.length), false);
    assert.equal(tellsMasked(0, FILE_READ_MAX - 1), false);
    assert.equal(tellsMasked(0, FILE_READ_MAX), true);
    assert.equal(tellsMasked(0, FILE_READ_MAX + 1), false);
    assert.equal(tellsMasked(1, FILE_READ_MAX), false);
    assert.equal(tellsMasked(2 * FILE_READ_MAX + 1, FILE_READ_MAX), false);
    // The value at 700000: aligned boundary 524288 overlaps it; 0 and 1048576 do not; every unaligned offset overlapping it is silent.
    const w = await setup({ "s.txt": `${"x".repeat(p)}${VALUE}end` }, { forms: FORMS });
    for (const [o, want] of [
        [0, false], [1, false], [p - FILE_READ_MAX - 1, false], [p - FILE_READ_MAX, false], [p - FILE_READ_MAX + 1, false], [p - 1, false], [p, false], [p + 1, false],
        [FILE_READ_MAX - 1, false], [FILE_READ_MAX, true], [FILE_READ_MAX + 1, false],
        [2 * FILE_READ_MAX - 1, false], [2 * FILE_READ_MAX, false], [2 * FILE_READ_MAX + 1, false],
    ]) {
        const r = await w.server.read(HASH, "agent/s.txt", o, FILE_READ_MAX);
        assert.ok("ok" in r, `offset ${o}: ${JSON.stringify(r)}`);
        assert.deepEqual(Object.keys(r.ok), want ? MASKED_KEYS : PLAIN_KEYS, `offset ${o}`);
        if (want) assert.equal(r.ok.masked, true);
    }
    // Lengths at an aligned edge over a value.
    const small = await setup({ "v.txt": `a${VALUE}b` }, { forms: FORMS });
    for (const [l, want] of [[1, false], [VALUE.length + 2, false], [FILE_READ_MAX - 1, false], [FILE_READ_MAX, true]]) {
        const r = await small.server.read(HASH, "agent/v.txt", 0, l);
        assert.ok("ok" in r, `length ${l}`);
        assert.deepEqual(Object.keys(r.ok), want ? MASKED_KEYS : PLAIN_KEYS, `length ${l}`);
    }
    assert.deepEqual(await small.server.read(HASH, "agent/v.txt", 0, FILE_READ_MAX + 1), { fail: "invalid", message: S.range });
    assert.equal((await small.server.read(HASH, "agent/v.txt", 0, FILE_READ_MAX)).ok.masked, true, "control: the aligned range over the value");
    // The tail range: a value only in the second 512 KiB is marked.
    const tail = await setup({ "tail.txt": `${"x".repeat(FILE_READ_MAX + 10)}${VALUE}` }, { forms: FORMS });
    const tr = await tail.server.read(HASH, "agent/tail.txt", FILE_READ_MAX, FILE_READ_MAX);
    assert.ok("ok" in tr);
    assert.equal(tr.ok.masked, true);
    assert.ok(textOf(tr).includes(FAKE));
    // Aligned ranges past the end carry no mark.
    for (const o of [FILE_READ_MAX, 2 * FILE_READ_MAX]) {
        const e = await small.server.read(HASH, "agent/v.txt", o, FILE_READ_MAX);
        assert.ok("ok" in e);
        assert.equal(textOf(e), "");
        assert.deepEqual(Object.keys(e.ok), PLAIN_KEYS, `past end ${o}`);
    }
});

// --- M4: relay and server pass only `true`, never on a refusal ---

test("RED TEAM (masked M4): the relay keeps masked only as true and strips every other field it is handed; the server answers exact field sets and no refusal ever carries the mark", T, async () => {
    const ok = { size: 1, version: "v", base64: "YQ==" };
    const via = (answer) => readSessionFile(HASH, "agent/a", 0, FILE_READ_MAX, undefined, { send: async () => answer });
    assert.deepEqual(await via({ ok: { ...ok, masked: true, path: "/real", name: "n", size2: 2 } }), { ok: { ...ok, masked: true } });
    for (const masked of [false, 0, 1, "true", {}, [], null]) {
        const r = await via({ ok: { ...ok, masked, path: "/real" } });
        assert.deepEqual(r, { ok }, JSON.stringify(masked));
        assert.equal(Object.hasOwn(r.ok, "masked"), false);
    }
    for (const fail of ["invalid", "not-found", "conflict", "forbidden", "unsupported", "unavailable"]) {
        const r = await via({ fail, message: S.hidden, masked: true, path: "/real" });
        assert.deepEqual(r, { fail, message: S.hidden });
        assert.equal(JSON.stringify(r).includes("masked"), false);
    }
    assert.deepEqual(await via({ fail: "odd", message: S.hidden, masked: true }), { fail: "unavailable", message: S.unavailable });
    assert.deepEqual(await via({ fail: "forbidden", message: "EACCES: /files/x", masked: true }), { fail: "unavailable", message: S.unavailable });
    // The server itself: keys exact, masked strictly true.
    const w = await setup({ "s.txt": `a${VALUE}b` }, { forms: FORMS });
    const marked = await w.server.read(HASH, "agent/s.txt", 0, FILE_READ_MAX);
    assert.deepEqual(Object.keys(marked.ok), MASKED_KEYS);
    assert.equal(marked.ok.masked, true);
    assert.equal(typeof marked.ok.masked, "boolean");
    const short = await w.server.read(HASH, "agent/s.txt", 0, VALUE.length + 2);
    assert.deepEqual(Object.keys(short.ok), PLAIN_KEYS);
    const refused = await w.server.read(HASH, "agent/none", 0, FILE_READ_MAX);
    assert.deepEqual(refused, { fail: "not-found", message: S.missing });
    assert.deepEqual(Object.keys(refused), ["fail", "message"]);
    assert.equal(JSON.stringify(refused).includes("masked"), false);
});

// --- M5: the mark is absent when no byte of the range itself changed ---

test("RED TEAM (masked M5): a file already holding a fake's text, a plain file, a value only in the widened window beside the range, and every refusal carry no mark; aligned and short controls behave", T, async () => {
    const full = FILE_READ_MAX;
    const plain = await setup({ "fake.txt": `a${FAKE}b`, "plain.txt": "nothing here", "v.txt": `a${VALUE}b` }, { forms: FORMS });
    for (const f of ["fake.txt", "plain.txt"]) {
        const r = await plain.server.read(HASH, "agent/" + f, 0, full);
        assert.ok("ok" in r, f);
        assert.deepEqual(Object.keys(r.ok), PLAIN_KEYS, f);
    }
    // Value ending one byte before the aligned boundary: in range 0 only.
    const left = await setup({ "a.txt": `${"x".repeat(full - VALUE.length)}${VALUE}${"y".repeat(full + 5)}` }, { forms: FORMS });
    assert.equal((await left.server.read(HASH, "agent/a.txt", 0, full)).ok.masked, true);
    assert.deepEqual(Object.keys((await left.server.read(HASH, "agent/a.txt", full, full)).ok), PLAIN_KEYS, "beside left");
    // Value starting one byte after the aligned boundary: in range 1 only.
    const right = await setup({ "a.txt": `${"x".repeat(full)}y${VALUE}${"z".repeat(full)}` }, { forms: FORMS });
    assert.deepEqual(Object.keys((await right.server.read(HASH, "agent/a.txt", 0, full)).ok), PLAIN_KEYS, "beside right");
    assert.equal((await right.server.read(HASH, "agent/a.txt", full, full)).ok.masked, true);
    // Refusals.
    for (const [args, want] of [
        [[HASH, "agent/none", 0, full], { fail: "not-found", message: S.missing }],
        [[HASH, "agent/../agent/v.txt", 0, full], { fail: "invalid", message: S.path }],
        [[HASH, "agent/v.txt", 0, full, "bad"], { fail: "conflict", message: S.changed }],
        [["", "agent/v.txt", 0, full], { fail: "unavailable", message: S.unavailable }],
        [[HASH, "agent/v.txt", 0, full + 1], { fail: "invalid", message: S.range }],
        [[HASH, "agent/v.txt", -1, 1], { fail: "invalid", message: S.range }],
    ]) {
        const r = await plain.server.read(...args);
        assert.deepEqual(r, want, JSON.stringify(args));
        assert.deepEqual(Object.keys(r), ["fail", "message"]);
        assert.equal(JSON.stringify(r).includes("masked"), false);
    }
    // Controls.
    assert.equal((await plain.server.read(HASH, "agent/v.txt", 0, full)).ok.masked, true);
    assert.deepEqual(Object.keys((await plain.server.read(HASH, "agent/v.txt", 0, VALUE.length + 2)).ok), PLAIN_KEYS);
});

// --- M6: a changed file fails the download and marks nothing ---

test("RED TEAM (masked M6): a file replaced between ranges fails the download with the fixed sentence and no mark; a conflict refusal carries no mark; a fresh download of a masked file is marked", T, async () => {
    const w = await setup({ "s.txt": `a${VALUE}${"x".repeat(FILE_READ_MAX)}` }, { forms: FORMS });
    const r = await readWholeFile(async (o, l, v) => {
        const a = await w.ask("agent/s.txt")(o, l, v);
        if (o === 0) await w.put("s.txt", "y".repeat(FILE_READ_MAX + 9));
        return a;
    });
    assert.deepEqual(r, { error: S.changed });
    assert.equal(JSON.stringify(r).includes("masked"), false);
    const w2 = await setup({ "s.txt": `a${VALUE}b` }, { forms: FORMS });
    const c = await w2.server.read(HASH, "agent/s.txt", 0, FILE_READ_MAX, "made-up");
    assert.deepEqual(c, { fail: "conflict", message: S.changed });
    assert.equal(JSON.stringify(c).includes("masked"), false);
    const w3 = await setup({ "s.txt": `a${VALUE}b` }, { forms: FORMS });
    const good = await readWholeFile(w3.ask("agent/s.txt"));
    assert.equal(good.masked, true);
    assert.equal(Buffer.from(await good.ok.arrayBuffer()).toString(), `a${FAKE}b`);
});

// --- M7a: the panel's note, markup-agnostic ---

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });
const { h, render } = require("preact");

let A, FilesPanel, filesMode, services, installServices, baseServices, ChatStore, FakeHost, SESSION_CONTRACT_VERSION;
before(async () => {
    ({ ChatStore } = await import("../src/chat/chat-store.ts"));
    ({ FakeHost } = await import("../src/chat/fake-host.ts"));
    ({ SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts"));
    A = await import("../src/chat/files-actions.tsx");
    ({ FilesPanel, filesMode } = await import("../src/chat/files-panel.tsx"));
    ({ services, installServices } = await import("../src/sidebar/services.ts"));
    baseServices = services();
});

const KEY = "r:aaaa0001", OTHER = "r:bbbb0002";
const runtime = (caps = {}) => ({ id: "r", name: "r", kind: "browser", online: true, contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, manageFiles: true, ...caps }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "admin" }] });
const summary = (hash) => ({ id: { runtime: "r", hash }, kind: "agent", status: "running", task: "t", createdTs: 1000, lastTs: 1000, pendingApprovals: 0, saved: true });
const file = (name, over = {}) => ({ name, size: 10, mtimeMs: 1795100000000, ...over });
const dir = (name, children, over = {}) => ({ name, children, ...over });
const masked = (name, over = {}) => file(name, { masked: true, ...over });
const reads = () => runtime({ readFiles: true });
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const frame = () => new Promise((r) => setTimeout(r, 60));
async function until(done, cap = 500) { for (let i = 0; i < cap && !done(); i++) await flush(1); return !!done(); }
const MARKER = "CONTENT-MARKER-do-not-repeat";
const SECRETS = () => [dir("agent", [
    masked("keys.json", { content: Uint8Array.from(Buffer.from(`alpha ${MARKER} omega`)) }),
    file("plain.txt", { content: Uint8Array.from(Buffer.from(`plain ${MARKER}`)) }),
    file("refused.txt"),
])];

let host, store, root, saved = [];
const panels = [];
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const rowIn = (el, key) => [...el.querySelectorAll("[data-sel]")].find((r) => r.dataset.sel === key);
const row = (key) => rowIn(root, key);
const fire = async (el, type, init = {}) => {
    assert.ok(el, `nothing to ${type}`);
    const e = type.startsWith("key") ? new dom.window.KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }) : new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    el.dispatchEvent(e);
    await frame();
    return e;
};
const click = (el, init) => fire(el, "click", init);
async function openFolder(path) {
    await click(row(path));
    await fire(row(path), "dblclick");
    await flush();
}
async function menuOf(path) {
    const wrap = row(path).closest(".fp-row-wrap");
    const button = wrap?.querySelector(".fp-more-btn");
    if (!button) return null;
    await click(button);
    return $$(".fp-menu .chat-menu-item");
}
const item = async (path, label) => click((await menuOf(path)).find((b) => b.textContent === label));
async function mount(key = KEY) {
    const el = document.createElement("div");
    document.body.appendChild(el);
    panels.push(el);
    render(h(FilesPanel, { store, sessionKey: key, narrow: false }), el);
    await frame(); await flush();
    return el;
}
const show = async (key) => { render(h(FilesPanel, { store, sessionKey: key, narrow: false }), root); await frame(); await flush(); };
const unmountAll = () => { for (const p of panels.splice(0)) render(null, p); document.body.innerHTML = ""; root = null; };
async function panelSetup({ tree = SECRETS(), rt = reads() } = {}) {
    host = new FakeHost({ runtimes: [rt], sessions: [{ summary: summary("aaaa0001") }, { summary: summary("bbbb0002") }] });
    host.setFiles(KEY, tree);
    host.setFiles(OTHER, structuredClone(tree));
    store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
    root = await mount(KEY);
    await openFolder("agent");
}
const panelText = () => (root?.textContent ?? document.body.textContent ?? "");
/** Download `path` and wait until its save is recorded, then let the panel draw without waiting on any timer. */
async function save(path) {
    const n = saved.length;
    await item(path, "Download");
    await until(() => saved.length > n);
    await flush(30);
}
/** Wait (ticking, never on a wall-clock delay) until the panel shows the masked sentence beside `name`. */
const noted = (name) => until(() => panelText().includes(A.MASKED_SAYS) && panelText().includes(name), 100);
function holdReads() {
    const held = { out: [] };
    const gate = new Promise((r) => { held.release = r; });
    const real = store.send.bind(store);
    store.send = async (c, o) => {
        if (c.type !== "files.read") return real(c, o);
        held.out.push(c);
        await gate;
        return real(c, o);
    };
    return held;
}
beforeEach(() => { saved = []; installServices({ ...baseServices, saveFile: (name, data) => saved.push({ name, data }) }); });
afterEach(() => { unmountAll(); filesMode.value = "tree"; installServices(baseServices); });

test("RED TEAM (masked M7a): a masked save tells the person in this page's session panel with MASKED_SAYS and the file's name and nothing of the content; a plain save and the refusal note carry no such sentence; a refusal or failed read note carries no MASKED_SAYS", T, async () => {
    await panelSetup();
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "before any save");
    await save("agent/keys.json");
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, "keys.json");
    assert.equal(Buffer.from(await saved[0].data.arrayBuffer()).toString(), `alpha ${MARKER} omega`);
    assert.equal(await noted("keys.json"), true, "the note was not drawn right after the save");
    assert.ok(panelText().includes(A.MASKED_SAYS), "the note's sentence");
    assert.ok(panelText().includes("keys.json"), "the note's name");
    assert.equal(panelText().includes(MARKER), false, "the note repeats the file's content");
    // A refusal: the fixed sentence, and no masked sentence.
    unmountAll(); saved = [];
    await panelSetup();
    host.handlers["files.read"] = () => ({ ok: false, error: { code: "conflict", message: S.changed } });
    await item("agent/refused.txt", "Download");
    await until(() => panelText().includes(S.unavailable));
    await flush(10);
    assert.equal(saved.length, 0);
    assert.ok(panelText().includes(S.unavailable));
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "a refusal carried MASKED_SAYS");
    assert.equal(panelText().includes(S.changed), false, "the runtime's sentence reached the panel");
    // A failed read: same one sentence, and no masked sentence.
    unmountAll(); saved = [];
    await panelSetup();
    store.downloadFile = async () => { throw new Error("the port closed"); };
    await item("agent/refused.txt", "Download");
    await until(() => panelText().includes(S.unavailable));
    await flush(10);
    assert.equal(saved.length, 0);
    assert.ok(panelText().includes(S.unavailable));
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "a failed read carried MASKED_SAYS");
    assert.equal(panelText().includes("port closed"), false);
});

test("RED TEAM (masked M7a): a save made while the panel was closed, or showing another session, appears in that session's panel when it is shown and never in the other's; a plain save raises no sentence; a fresh store over the same host holds no note", T, async () => {
    // Closed at the save.
    await panelSetup();
    let held = holdReads();
    await item("agent/keys.json", "Download");
    unmountAll();
    held.release();
    await until(() => saved.length > 0);
    await flush(10);
    root = await mount(KEY);
    assert.equal(await noted("keys.json"), true, "shown after a save while closed");
    // Another session showing at the save.
    unmountAll(); saved = [];
    await panelSetup();
    held = holdReads();
    await item("agent/keys.json", "Download");
    await show(OTHER);
    held.release();
    await until(() => saved.length > 0);
    await flush(10);
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "the other session's panel showed the note");
    await show(KEY);
    assert.equal(await noted("keys.json"), true, "the session's own panel after it is shown");
    await show(OTHER);
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "after it was drawn once");
    // A plain save says no such sentence.
    unmountAll(); saved = [];
    await panelSetup();
    await save("agent/plain.txt");
    assert.equal(saved.length, 1);
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "a plain save raised the masked sentence");
    // A fresh store over the same host loses the note.
    unmountAll(); saved = [];
    await panelSetup();
    await save("agent/keys.json");
    assert.equal(await noted("keys.json"), true);
    unmountAll();
    store = new ChatStore(host);
    store.start();
    await flush();
    store.open(KEY);
    await flush();
    root = await mount(KEY);
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "a fresh store saw the old store's note");
});

test("RED TEAM (masked M7a): a page's postMessage or MessageEvent neither raises a masked note nor takes one away, and a hostile name in the note is drawn marked, with no raw direction or invisible character and no element", T, async () => {
    await panelSetup();
    const forged = [
        { type: "masked", name: "keys.json", says: "masked", sentence: A.MASKED_SAYS },
        { type: "maskedSave", name: "keys.json", says: "masked" },
        { type: "files.read", masked: true, preview: A.MASKED_SAYS },
        { type: "dismiss", name: "keys.json" },
        { file: "keys.json", masked: true },
    ];
    for (const data of forged) {
        dom.window.postMessage(data, "*");
        dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data }));
    }
    await flush(10);
    assert.equal(panelText().includes(A.MASKED_SAYS), false, "a forged page message raised the note");
    await save("agent/keys.json");
    assert.equal(await noted("keys.json"), true);
    for (const data of forged) {
        dom.window.postMessage(data, "*");
        dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data }));
    }
    await flush(10);
    assert.ok(panelText().includes(A.MASKED_SAYS) && panelText().includes("keys.json"), "a forged page message removed the note");
    // Hostile name: direction override, zero-width space and a custom element tag.
    unmountAll(); saved = [];
    const RLE = String.fromCodePoint(0x202e), ZWSP = String.fromCodePoint(0x200b);
    const name = `a${RLE}${ZWSP}<x-marker>.txt`;
    await panelSetup({ tree: [dir("agent", [masked(name)])] });
    await save(`agent/${name}`);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, downloadName(`agent/${name}`));
    // downloadName replaces each NEW_NAME_REFUSED character (the direction override here) with _; the zero-width space
    // is not in that set (new-name.ts) and stays, as files-read.test.mjs pins for the same function.
    assert.equal(saved[0].name, `a_${ZWSP}<x-marker>.txt`, "the direction override is replaced and the zero-width space is not");
    assert.equal(/[\u202a-\u202e\u2066-\u2069]/.test(saved[0].name), false, "the saved name kept a raw direction character");
    assert.equal(await until(() => (root.querySelector(".fp-act-info")?.textContent ?? "").includes(A.MASKED_SAYS), 100), true, "the note's sentence");
    // The note's own text: the tree row draws the shown name as it is (the spec's marking is for the note).
    const noteTxt = root.querySelector(".fp-act-info").textContent;
    assert.ok(noteTxt.includes(`a\u27e8U+202E\u27e9\u27e8U+200B\u27e9<x-marker>.txt`), `the marked name: ${noteTxt}`);
    assert.equal(noteTxt.includes(RLE), false, "the note drew a raw direction character");
    assert.equal(noteTxt.includes(ZWSP), false, "the note drew a raw invisible character");
    assert.equal(root.querySelector("x-marker"), null, "the name became an element");
    assert.equal(document.querySelector("x-marker"), null, "the name became an element outside the panel");
    assert.equal(panelText().includes(MARKER), false);
});

// --- M7b: privacy mode does not cover files.read ---

const SITE = "https://news.example/article";
const HUD = { url: "chrome-extension://test/chat.html" };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: true };
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const plain = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Wait in counted turns (never on the wall clock): throws with `what` when the turns run out. */
async function counted(done, what, cap = 20000) {
    for (let i = 0; i < cap; i++) {
        if (done()) return;
        await tick();
    }
    assert.fail(`${what} (gave up after ${cap} turns)`);
}

/** A built worker with one approved page (tab 7), a settled person's run there, and an extension page's port. */
function world() {
    const bg = loadBackground({
        siteGate: true,
        config: CONFIG,
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "News" }],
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
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (hash) => !state().controllers.includes(hash) && !state().starting.includes(hash);
    const port = bg.connect("ml-sessions", HUD);
    port.send({ type: "sessions" });
    let cmdId = 0;
    const command = async (cmd) => {
        const id = ++cmdId;
        port.send({ type: "cmd", id, command: cmd });
        await counted(() => port.messages.some((m) => m.id === id), "the command is answered");
        return plain(port.messages.find((m) => m.id === id).result);
    };
    const settled = async () => {
        const r = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 });
        await counted(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash && ended(r.hash)), "the first turn settles");
        return r.hash;
    };
    /** The last row for `h` the port was sent (in a snapshot or an upsert). */
    const rowOf = (h) => port.messages.filter((m) => m?.type === "index")
        .flatMap((m) => (m.update?.type === "snapshot" ? m.update.sessions : m.update?.type === "upsert" ? [m.update.session] : []))
        .filter((s) => s.id?.hash === h).at(-1);
    const answer = (reply) => {
        const asked = [];
        const orig = bg.context.chrome.runtime.sendMessage;
        bg.context.chrome.runtime.sendMessage = async (msg) => {
            if (msg?.type === "FILES_READ") {
                asked.push(plain(msg));
                return reply ? reply(plain(msg)) : undefined;
            }
            return orig(msg);
        };
        return { asked, restore: () => { bg.context.chrome.runtime.sendMessage = orig; } };
    };
    return { bg, port, command, settled, rowOf, answer };
}

test("RED TEAM (masked M7b): with privacy mode covering the session's own tab, files.read is still answered with the masked mark and reads or messages no tab; with privacy off the same answer holds, and the panel's save shows the same note as any other", { timeout: 30000 }, async () => {
    const w = world();
    const hash = await w.settled();
    const data = { size: 1, version: "v", base64: "YQ==", masked: true };
    const ans = w.answer((msg) => (msg.type === "FILES_READ" ? { ok: data } : undefined));
    const cmd = { type: "files.read", session: { runtime: "local", hash }, path: "agent/a.txt", offset: 0, length: FILE_READ_MAX };
    const sent = { type: "FILES_READ", session: hash, path: "agent/a.txt", offset: 0, length: FILE_READ_MAX };
    try {
        // Control: privacy off.
        ans.asked.length = 0;
        assert.deepEqual(await w.command(cmd), { ok: true, data });
        assert.deepEqual(ans.asked, [sent]);
        // Privacy on over tab 7, the session's own tab.
        w.bg.setLocal({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [7], urls: { 7: hashOf(SITE) }, pending: [] } });
        await counted(() => w.rowOf(hash)?.page?.url === "", "the privacy switch is applied: the covered row is sent hidden");
        w.bg.tabMessages.length = 0;
        w.bg.captures.length = 0;
        w.bg.scriptingCalls.length = 0;
        w.bg.debuggerCalls.length = 0;
        w.bg.runtimeSent.length = 0;
        ans.asked.length = 0;
        const spy = { query: 0, get: 0 };
        const tabs = w.bg.context.chrome.tabs;
        const origQuery = tabs.query, origGet = tabs.get;
        tabs.query = async (...a) => { spy.query++; return origQuery(...a); };
        tabs.get = (...a) => { spy.get++; return origGet(...a); };
        try {
            const r = await w.command(cmd);
            assert.deepEqual(r, { ok: true, data }, `privacy covered or refused files.read: ${JSON.stringify(r)}`);
            assert.deepEqual(ans.asked, [sent], "the relay's request, and only it");
            assert.equal(spy.query + spy.get, 0, "files.read read a tab");
            assert.deepEqual(w.bg.tabMessages, [], "files.read messaged a tab");
            assert.deepEqual(w.bg.captures, [], "files.read captured a tab");
            assert.deepEqual(w.bg.scriptingCalls, [], "files.read injected a script");
            assert.deepEqual(w.bg.debuggerCalls, [], "files.read attached the debugger");
            assert.deepEqual(w.bg.runtimeSent, [], "files.read sent a runtime message other than FILES_READ");
        } finally { tabs.query = origQuery; tabs.get = origGet; }
    } finally { ans.restore(); }
    // The panel's own save path, over the fake host: the same masked note as any other save.
    unmountAll(); saved = [];
    await panelSetup();
    await save("agent/keys.json");
    assert.equal(await noted("keys.json"), true);
    assert.equal(panelText().includes(MARKER), false);
});

// --- M8: controls across agent/ and attached/ ---

test("RED TEAM (masked M8): controls: an aligned whole range over a registered value is marked under agent/ and attached/, every other range is not, and a file holding only the fake or plain text is never marked", T, async () => {
    const w = await setup({ "a.txt": `lead-${VALUE}-tail` }, { forms: FORMS, attachedText: `open:${VALUE}` });
    for (const path of ["agent/a.txt", "attached/aaaaaaaa/in.txt"]) {
        const r = await w.server.read(HASH, path, 0, FILE_READ_MAX);
        assert.ok("ok" in r, `${path}: ${JSON.stringify(r)}`);
        assert.equal(r.ok.masked, true, path);
        assert.deepEqual(Object.keys(r.ok), MASKED_KEYS, path);
        assert.equal(textOf(r).includes(VALUE), false, path);
        assert.ok(textOf(r).includes(FAKE), path);
        for (const [o, l] of [[0, 1], [0, 33], [1, FILE_READ_MAX], [0, FILE_READ_MAX - 1]]) {
            const n = await w.server.read(HASH, path, o, l);
            assert.ok("ok" in n, `${path} ${o}/${l}`);
            assert.deepEqual(Object.keys(n.ok), PLAIN_KEYS, `${path} ${o}/${l}`);
        }
    }
    const f = await setup({ "fake.txt": `a${FAKE}b`, "plain.txt": "nothing" }, { forms: FORMS });
    for (const path of ["agent/fake.txt", "agent/plain.txt"]) {
        const r = await f.server.read(HASH, path, 0, FILE_READ_MAX);
        assert.ok("ok" in r, path);
        assert.deepEqual(Object.keys(r.ok), PLAIN_KEYS, path);
    }
});
