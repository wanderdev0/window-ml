// shown-file-name.test.mjs — an attached file's name as a model is shown it, for a sentence that cannot wait: the worker's file shelf (`FileShelf.nameShown`, sw-scrub.ts `shownNameNow`).
// What the vision reader's request carries is in tests/worker-media.test.mjs; the sentence itself in tests/dereference.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { FileShelf, fileId } from "../src/pointers/file-pointer.ts";

// Set up BEFORE sw-runs is imported, since it restores its runs at import.
const listeners = [], sync = {};
const area = (store) => ({
    get: async (keys) => {
        const list = keys == null ? Object.keys(store) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return { ...(keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {}), ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])) };
    },
    set: async (o) => { Object.assign(store, structuredClone(o)); },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
globalThis.chrome = {
    storage: { local: area({}), session: area({}), sync: area(sync), onChanged: { addListener: (fn) => listeners.push(fn) } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};
globalThis.indexedDB = new IDBFactory();   // the key the stored values are encrypted under
const runs = await import("../src/sw/sw-runs.ts");
const scrub = await import("../src/sw/sw-scrub.ts");
const registry = await import("../src/sw/sw-secret-registry.ts");

const VALUE = "hunter2-db-secret", NAME = `${VALUE}.pdf`;
const file = { id: fileId("aaaa0001", 1), name: NAME, type: "application/pdf", sha256: "h1", bytes: 3, pages: 1, read: 1, turn: 1, data: "v1", doc: "v1", chars: 1, figures: [], scans: [] };

// --- a worker run's shelf ---

test("a shelf nobody told how to show a name shows none", () => {
    assert.equal(new FileShelf().nameShown("report.pdf"), undefined);
});

test("a worker run's shelf shows a name with a registered value masked, from the moment the value is registered", async () => {
    await runs.hydrationDone;
    try {
        registry._setRegistryForTest([]);
        runs.bgRuns.set("shown", { p: { runId: "shown", task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files: [file] }, tabId: 1, messages: [] });
        const shelf = runs.sessionTokens("shown").files;
        assert.equal(shelf.all().length, 1, "restored from the run's payload");
        await scrub.warmShownNames();
        assert.equal(shelf.nameShown(NAME), NAME, "nothing is registered: the name as it is");
        const done = await registry.secretRegistryOp({ op: "add", name: "DB_PASSWORD", value: VALUE });
        assert.ok(done.data, JSON.stringify(done));
        assert.ok(!(shelf.nameShown(NAME) ?? "").includes(VALUE), "the first name after it");
        await scrub.warmShownNames();
        assert.equal(shelf.nameShown(NAME), "[REDACTED:DB_PASSWORD].pdf");
    } finally { runs.bgRuns.delete("shown"); registry._setRegistryForTest([]); }
});

// --- secrets that changed or cannot be read ---

test("after a secret setting changes there is no name until the settings are read again, and the new key is masked then", async () => {
    registry._setRegistryForTest([]);
    await scrub.warmShownNames();
    assert.equal(scrub.shownNameNow("sk-abcdef0123456789.pdf"), "sk-abcdef0123456789.pdf");
    sync.apiKey = "sk-abcdef0123456789";
    for (const fn of listeners) fn({ apiKey: { newValue: sync.apiKey } }, "sync");
    assert.equal(scrub.shownNameNow("sk-abcdef0123456789.pdf"), undefined);
    await scrub.warmShownNames();
    const shown = scrub.shownNameNow("sk-abcdef0123456789.pdf");
    assert.ok(shown && !shown.includes("sk-abcdef0123456789"), shown);
    delete sync.apiKey;
});

test("secrets that cannot be read leave no name, and a later read that works brings it back", async () => {
    registry._setRegistryForTest([]);
    for (const fn of listeners) fn({ apiKey: {} }, "sync");
    const get = chrome.storage.sync.get;
    chrome.storage.sync.get = async () => { throw new Error("no storage"); };
    try {
        await scrub.warmShownNames();
        assert.equal(scrub.shownNameNow("report.pdf"), undefined);
    } finally { chrome.storage.sync.get = get; }
    await scrub.warmShownNames();
    assert.equal(scrub.shownNameNow("report.pdf"), "report.pdf");
});

// --- reads of the secrets that overlap a change, or start by themselves ---

const KEY = "sk-abcdef0123456789", KEYED = `${KEY}.pdf`;
/** The worker is told that a secret setting changed. */
const settingChanged = () => { for (const fn of listeners) fn({ apiKey: {} }, "sync"); };
/** Wait until `holds()` is true, at most 10 s. */
const until = async (what, holds) => {
    for (const end = Date.now() + 10_000; !holds();) {
        assert.ok(Date.now() < end, `never: ${what}`);
        await new Promise((r) => setTimeout(r, 1));
    }
};

test("a key saved while the settings are being read is masked once that read ends, though the read itself saw the old one", async () => {
    registry._setRegistryForTest([]);
    delete sync.apiKey;
    settingChanged();
    const get = chrome.storage.sync.get;
    let release, held = false;
    const gate = new Promise((r) => { release = r; });
    // The first read takes its values now, and hands them over only when released.
    chrome.storage.sync.get = async (keys) => { const got = await get(keys); if (!held) { held = true; await gate; } return got; };
    try {
        const warm = scrub.warmShownNames();
        await until("the settings read is under way", () => held);
        sync.apiKey = KEY;
        settingChanged();
        release();
        await warm;
        const shown = scrub.shownNameNow(KEYED);
        assert.ok(shown && !shown.includes(KEY), String(shown));
    } finally { release(); chrome.storage.sync.get = get; delete sync.apiKey; settingChanged(); }
});

test("asking for a name after a change starts the read that brings it back", async () => {
    registry._setRegistryForTest([]);
    await scrub.warmShownNames();
    settingChanged();
    const get = chrome.storage.sync.get;
    let reads = 0;
    chrome.storage.sync.get = (keys) => { reads++; return get(keys); };
    try {
        assert.equal(scrub.shownNameNow("report.pdf"), undefined);
        // Asking again would start a read too, so the read is seen first and the name asked for after.
        await until("the ask started a read", () => reads > 0);
        await until("the name is back", () => scrub.shownNameNow("report.pdf") === "report.pdf");
    } finally { chrome.storage.sync.get = get; }
});

test("reading ahead twice leaves a later change able to be read", async () => {
    registry._setRegistryForTest([]);
    await scrub.warmShownNames();
    await scrub.warmShownNames();
    settingChanged();
    await scrub.warmShownNames();
    assert.equal(scrub.shownNameNow("report.pdf"), "report.pdf");
});

test("a new run's shelf reads the secrets ahead: its first name is there with nothing asked before", async () => {
    await runs.hydrationDone;
    registry._setRegistryForTest([]);
    await scrub.warmShownNames();
    settingChanged();
    const get = chrome.storage.sync.get;
    let reads = 0;
    chrome.storage.sync.get = (keys) => { reads++; return get(keys); };
    try {
        runs.bgRuns.set("ahead", { p: { runId: "ahead", task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files: [file] }, tabId: 1, messages: [] });
        const shelf = runs.sessionTokens("ahead").files;
        await until("the shelf started a read", () => reads > 0);
        await until("the name is there", () => shelf.nameShown("report.pdf") === "report.pdf");
    } finally { chrome.storage.sync.get = get; runs.bgRuns.delete("ahead"); }
});
