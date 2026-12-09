// browser-session.test.mjs — src/sw/browser-session.ts: the one answer, per worker, to "did the browser restart since a
// worker last ran?", read from the `chrome.storage.session` mark that hydrate (sw-runs.ts) and the session index
// (sw-sessions.ts `tabsOfThisBrowser`) share (TABLESS_RUN.md, "A run live when the browser restarted").
import { test } from "node:test";
import assert from "node:assert/strict";

const KEY = "ml_sessions_browser_seen";
let n = 0;

/**
 * A fresh copy of the module (a new worker) over a fake `chrome.storage.session` holding `store`.
 * @param o.store what storage.session holds; o.readFails / o.writeFails make that call reject
 * @returns the module, the store, and the reads and writes made
 */
async function worker({ store = {}, readFails = false, writeFails = false } = {}) {
    const reads = [], writes = [];
    globalThis.chrome = { storage: { session: {
        get: async (k) => { reads.push(k); if (readFails) throw new Error("unavailable"); return k in store ? { [k]: store[k] } : {}; },
        set: async (o) => { writes.push(o); if (writeFails) throw new Error("unavailable"); Object.assign(store, o); },
    } } };
    const m = await import(`../src/sw/browser-session.ts?worker=${++n}`);
    return { m, store, reads, writes };
}

// --- one answer per worker ---

test("no mark: a new browser session, read once and marked once, the same answer to every caller in the worker", async () => {
    const w = await worker();
    const [a, b] = await Promise.all([w.m.browserSession(), w.m.browserSession()]);
    assert.deepEqual(a, { fresh: true, unread: false });
    assert.equal(a, b, "the same answer");
    assert.equal(await w.m.browserSession(), a, "and to a later caller");
    assert.deepEqual([w.reads.length, w.writes.length], [1, 1]);
    assert.equal(w.store[KEY], true, "the mark is set");
});

test("the mark present (a worker started again after an eviction): not a new browser session", async () => {
    const w = await worker({ store: { [KEY]: true } });
    assert.deepEqual(await w.m.browserSession(), { fresh: false, unread: false });
});

test("the next worker after a first one in the same browser session reads \"seen\"", async () => {
    const first = await worker();
    await first.m.browserSession();
    const next = await worker({ store: first.store });
    assert.deepEqual(await next.m.browserSession(), { fresh: false, unread: false });
});

// --- failures answer "new" ---

test("a failed read answers a new browser session, flagged unread", async () => {
    const w = await worker({ store: { [KEY]: true }, readFails: true });
    assert.deepEqual(await w.m.browserSession(), { fresh: true, unread: true });
});

test("a failed write: this worker reads a new session, and the next one does again, since no mark was written", async () => {
    const w = await worker({ writeFails: true });
    assert.deepEqual(await w.m.browserSession(), { fresh: true, unread: false });
    assert.equal(KEY in w.store, false, "no mark");
    const next = await worker({ store: w.store });
    assert.deepEqual(await next.m.browserSession(), { fresh: true, unread: false }, "never \"seen\" from a mark not written");
});

// --- the eviction hook is the reset's only caller ---

test("__resetBrowserSessionForTest is a module export called only by the eviction hook, never put on globalThis or a message path", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files = [];
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx|mjs|js)$/.test(f) && !/\.gen\.ts$/.test(f)) files.push(p); } };   // generated files are not source
    walk(new URL("../src", import.meta.url).pathname);
    const uses = files.flatMap((p) => readFileSync(p, "utf8").split("\n").map((line, i) => ({ p: p.replace(/.*\/src\//, "src/"), i: i + 1, line })).filter((u) => u.line.includes("__resetBrowserSessionForTest")));
    const calls = uses.filter((u) => /__resetBrowserSessionForTest\(\)/.test(u.line) && !/=>/.test(u.line));
    assert.deepEqual(calls.map((u) => u.p), ["src/background.ts"], JSON.stringify(uses));
    assert.ok(uses.every((u) => !/globalThis|\bself\b|type:\s*"/.test(u.line)), JSON.stringify(uses));
    assert.deepEqual([...new Set(uses.map((u) => u.p))].sort(), ["src/background.ts", "src/sw/browser-session.ts"], JSON.stringify(uses));
    // The call sits inside the eviction hook's body.
    const bg = readFileSync(new URL("../src/background.ts", import.meta.url), "utf8");
    const hook = bg.slice(bg.indexOf("__mlEvictForTest = async"), bg.indexOf("};", bg.indexOf("__mlEvictForTest = async")));
    assert.ok(hook.includes("__resetBrowserSessionForTest();"), "called in __mlEvictForTest");
});
