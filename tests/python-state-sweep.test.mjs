// THE START-UP SWEEP of saved Python states (docs/spec/PYTHON_SNAPSHOT.md, "The sweep"): what an extension or browser
// update made useless goes, each with its record, and nothing else does. The restore's own checks: snapshot-host.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { AgentFiles, PYTHON_STATE } from "../src/session/agent-files.ts";
import { joinSnapshot } from "../src/python/snapshot-file.ts";
import { sweepPythonStates } from "../src/sw/sw-python-sweep.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 20000 };
const BUILD = { "python-worker.js": "aa", "pyodide.asm.wasm": "bb" };
const BROWSER = { version: "151.0.1.2", os: "macOS", arch: "arm" };
const image = (record) => joinSnapshot(new TextEncoder().encode(typeof record === "string" ? record : JSON.stringify(record)), new Uint8Array(32), new Uint8Array([1, 2, 3]));
const good = { v: 1, build: BUILD, browser: BROWSER };

/** Store the given files, one a session, run one pass, and say what is left and what was recorded. */
async function pass(byName, over = {}) {
    const was = globalThis.indexedDB;
    globalThis.indexedDB = new IDBFactory();
    try {
        const files = new AgentFiles(), records = [];
        for (const [s, blob] of Object.entries(byName)) assert.ok(await files.systemPut(s, PYTHON_STATE, blob, null));
        const deps = { files, build: async () => BUILD, browser: async () => BROWSER, record: (r) => records.push(r), ...(typeof over === "function" ? over(files) : over) };
        const threw = await sweepPythonStates(deps).then(() => false, () => true);
        return { left: (await files.system()).map((n) => n.session).sort(), records, threw };
    } finally { globalThis.indexedDB = was; }
}

// --- what goes ---

test("an image of another build, of another browser, and one whose record cannot be read go, each with its own reason; this build's stays", T, async () => {
    const bad = {
        core: [{ ...good, build: { ...BUILD, "pyodide.asm.wasm": "cc" } }, "build-changed"],
        fewer: [{ ...good, build: { "python-worker.js": "aa" } }, "build-changed"],
        more: [{ ...good, build: { ...BUILD, "extra.js": "dd" } }, "build-changed"],
        nobuild: [{ v: 1, browser: BROWSER }, "build-changed"],   // as a build before the row wrote it
        version: [{ ...good, browser: { ...BROWSER, version: "152.0.0.0" } }, "browser"],
        os: [{ ...good, browser: { ...BROWSER, os: "Windows" } }, "browser"],
        arch: [{ ...good, browser: { ...BROWSER, arch: "x86" } }, "browser"],
        nobrowser: [{ v: 1, build: BUILD }, "browser"],
        words: ["not json", "unreadable"], nothing: ["null", "unreadable"], layout: [{ ...good, v: 2 }, "unreadable"],
    };
    const raw = { junk: new Blob(["junk"]), cut: image(good).slice(0, 40) };
    const files = { ...Object.fromEntries(Object.entries(bad).map(([k, [r]]) => [k, image(r)])), ...raw, keep: image(good) };
    const { left, records } = await pass(files);
    assert.deepEqual(left, ["keep"]);
    const want = { ...Object.fromEntries(Object.entries(bad).map(([k, [, why]]) => [k, why])), junk: "unreadable", cut: "unreadable" };
    assert.deepEqual(Object.fromEntries(records.map((r) => [r.key, r.reason])), want);
    for (const r of records) assert.deepEqual({ ...r, reason: 0 }, { subsystem: "pyodide", kind: "snapshot-sweep", reason: 0, key: r.key, bytes: files[r.key].size });
});

// --- what does not ---

test("a browser that cannot be read deletes nothing for the browser, and still deletes for the build", T, async () => {
    const { left, records } = await pass({ a: image({ ...good, browser: { ...BROWSER, arch: "x86" } }), b: image({ ...good, build: {} }) }, { browser: async () => null });
    assert.deepEqual(left, ["a"]);
    assert.deepEqual(records.map((r) => r.reason), ["build-changed"]);
});

test("a build list or a file that cannot be read deletes nothing", T, async () => {
    const old = { a: image({ ...good, build: {} }) };
    const noList = await pass(old, { build: async () => { throw new Error("no list"); } });
    assert.deepEqual([noList.left, noList.records, noList.threw], [["a"], [], true]);
    const noBytes = await pass(old, (files) => ({ files: { system: () => files.system(), systemDelete: (...a) => files.systemDelete(...a), blob: async () => { throw new Error("no bytes"); } } }));
    assert.deepEqual([noBytes.left, noBytes.records, noBytes.threw], [["a"], [], false]);
});

test("an image saved while the pass runs stays, with no record", T, async () => {
    const { left, records } = await pass({ a: image({ ...good, build: {} }) }, (files) => ({ files: {
        system: () => files.system(), systemDelete: (...a) => files.systemDelete(...a),
        blob: async (b) => { const old = await files.blob(b); const [n] = await files.system("a"); assert.ok(await files.systemPut("a", PYTHON_STATE, image(good), n.version)); return old; },
    } }));
    assert.deepEqual([left, records], [["a"], []]);
});

test("with no image neither the build nor the browser is read", T, async () => {
    const no = async () => assert.fail("not read");
    assert.equal((await pass({}, { build: no, browser: no })).threw, false);
});
