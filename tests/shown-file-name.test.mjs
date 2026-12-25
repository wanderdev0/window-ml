// shown-file-name.test.mjs — an attached file's name as a model is shown it, for a sentence that cannot wait: the worker's file shelf (`FileShelf.nameShown`, sw-scrub.ts `shownNameNow`).
// What the vision reader's request carries is in tests/worker-media.test.mjs; the sentence itself in tests/dereference.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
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
