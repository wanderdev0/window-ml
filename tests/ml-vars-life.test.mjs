// ml-vars-life.test.mjs — how long a run's `ml.vars` last (src/sw/sw-vars-life.ts and the places that call it): gone with a
// deleted or archived session and before a new run under the same id, kept through everything else, swept when unheld.
//
// The hooks run in the built worker (tests/helpers.js), over a database this file writes as the worker does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { ValueStore } from "../src/pointers/value-store.ts";
import { VARS_STAGED_MS, VarsStore } from "../src/pointers/vars-store.ts";
import { wireCall, wireRun } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const HANDLE = runIdOf("handle1");
const T = { timeout: 30000 };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const flush = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const over = (idb, now = Date.now) => new VarsStore(new ValueStore({ idb, budgetBytes: () => 1e12, now }), now);
const put = async (vars, run, name = "rows") => vars.applyOps(run, [{ op: "set", name, key: await vars.stage(run, new Blob(["[1]"]), "json"), kind: "json" }], `c-${run}-${name}`);
const names = async (vars, run) => (await vars.list(run)).names.map((n) => n.name);
const until = async (f, what) => { for (let i = 0; i < 300; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail(`never: ${what}`); };

// --- the sweep's own rules ---

globalThis.indexedDB = new IDBFactory();
const { forgetVars, sweepVars } = await import("../src/sw/sw-vars-life.ts");
const { readState } = await import("../src/state-registry.ts");

test("the sweep drops the names of a session nothing holds, asked at the moment of each delete, and keeps the rest", T, async () => {
    const vars = over(new IDBFactory());
    for (const r of ["a", "b", "c"]) await put(vars, r);
    const live = new Set(["b"]);
    await sweepVars(async () => (s) => { if (s === "a") live.add("c"); return live.has(s); }, vars);
    assert.deepEqual([await names(vars, "a"), await names(vars, "b"), await names(vars, "c")], [[], ["rows"], ["rows"]]);
});

test("a sweep that cannot tell what is live drops no name, and still drops a stored row no name took", T, async () => {
    let now = 1e12;
    const idb = new IDBFactory(), vars = over(idb, () => now);
    await put(vars, "a");
    await vars.stage("a", new Blob(["left"]), "table");
    now += VARS_STAGED_MS + 1;
    await sweepVars(async () => { throw new Error("no store"); }, vars);
    assert.deepEqual(await names(vars, "a"), ["rows"]);
    assert.equal((await new ValueStore({ idb, budgetBytes: () => 1e12 }).rows()).length, 1);
});

// --- the state inspector ---

test("run.vars lists names, kinds and sizes for a person only, never a value, and nothing for a run with none", T, async () => {
    const vars = over(globalThis.indexedDB);
    await put(vars, "seen");
    const read = async (runId, who) => (await readState({ runId }, who, "worker")).find((e) => e.id === "run.vars");
    const { names: [n], restored } = (await read("seen", "human")).value;
    assert.deepEqual([{ ...n, setAt: 0 }, restored], [{ name: "rows", kind: "json", bytes: 3, setAt: 0, held: true }, false]);
    assert.equal((await read("empty", "human"))?.value, undefined);
    assert.equal(await read("seen", "model"), undefined);
    await forgetVars("seen");
    assert.equal((await read("seen", "human"))?.value, undefined);
});

// --- the session's own ends, in the worker ---

const PAGE = { url: "chrome-extension://test/chat.html" };
const command = (bg, type, hash) => {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type, session: { runtime: "local", hash } } });
    return () => port.messages.find((m) => m.type === "result" && m.id === 1);
};

test("a run's end keeps what its code set, and deleting its session deletes it before the deletion answers", T, async () => {
    let run;
    const idb = new IDBFactory();
    const { bg } = await wireRun(async (wire, b) => { run = wire.run; assert.equal((await wireCall(b, wire, "vars.set", ["rows", [1]])).value, null); }, { idb, keep: true });
    const vars = over(idb);
    await until(async () => (await names(vars, run)).length === 1, "the name kept at the cell's end");
    await flush(20);
    assert.deepEqual(await names(vars, run), ["rows"]);
    const done = command(bg, "session.delete", run);
    await until(() => done(), "the deletion answered");
    assert.deepEqual(await names(vars, run), []);
});

test("a session brought back from the archive has no names, and is marked so a read says why", T, async () => {
    const idb = new IDBFactory(), now = Date.now();
    const summary = { id: { runtime: "local", hash: "arch0042" }, kind: "agent", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true };
    const events = [{ kind: "agent-start", hash: "arch0042", ts: now, task: "t", save: true }];
    const bg = loadBackground({ config: { ...config, sessionArchive: true }, indexedDB: idb,
        onArchiveOp: async (m) => ({ ok: true, result: m.op === "read" && m.args?.hash === "arch0042" ? { summary, events, history: null } : m.op === "list" ? [] : null }) });
    await flush(20);
    const done = command(bg, "session.unarchive", "arch0042");
    await until(() => done(), "the restore answered");
    assert.equal((await over(idb).list("arch0042")).restored, true);
});

test("a session the store deletes or archives by itself takes its names with it; one it kept has them still", T, async () => {
    const had = globalThis.chrome, nothing = { get: async () => ({}), set: async () => {}, remove: async () => {}, getKeys: async () => [] };
    globalThis.chrome = { runtime: { id: "test", getURL: (p) => p, onMessage: { addListener() {} }, sendMessage: async () => undefined }, storage: { local: nothing, sync: nothing, session: nothing, onChanged: { addListener() {} } } };
    try {
        const { sessionStore } = await import("../src/sw/sw-sessions.ts");
        const { varsStore } = await import("../src/sw/sw-values.ts");
        assert.ok(varsStore(), "the worker has a store");
        const vars = over(globalThis.indexedDB);
        for (const [hash, outcome] of [["ev000001", "deleted"], ["ev000002", "archived"], ["ev000003", "kept"]]) {
            await put(vars, hash);
            sessionStore.opts.onEvicted({ hash, reason: "retention", outcome, bytes: 1, idleMs: 1 });
            if (outcome !== "kept") await until(async () => !(await names(vars, hash)).length, `${outcome}: the names gone`);
        }
        await flush(20);
        assert.deepEqual(await names(vars, "ev000003"), ["rows"]);
    } finally { globalThis.chrome = had; }
});

// --- a new run under an id used before ---

const SITE_URL = "https://site.example/page";
const page = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-7" };
const start = (o = {}) => ({ type: "START_RUN", payload: { runId: HANDLE, task: "do it", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 3, autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...o } });

test("a page's first turn under an id starts with no names, and its next turn keeps what the first set", T, async () => {
    const idb = new IDBFactory(), vars = over(idb);
    const bg = loadBackground({ config, indexedDB: idb, siteGate: true, local: { ml_site_always: ["https://site.example"] }, openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: (c) => (c.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})) });
    await flush(20);
    await put(vars, HANDLE, "earlier");
    const first = (await bg.send(start(), page)).data;
    assert.ok(first, "the first turn ran");
    assert.deepEqual(await names(vars, HANDLE), []);
    await put(vars, HANDLE, "mine");
    const second = await bg.send(start({ task: "next", resumeMessages: first.messages, stepBase: first.stepCount, seqBase: first.seqCount }), page);
    assert.ok(second.data, JSON.stringify(second));
    assert.deepEqual(await names(vars, HANDLE), ["mine"]);
});

test("a run one of our own surfaces starts under an id used before begins with no names, and its next turn keeps what it set", T, async () => {
    const idb = new IDBFactory(), vars = over(idb);
    const bg = loadBackground({ config, indexedDB: idb, siteGate: true, local: { ml_site_always: ["https://site.example"] }, openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: (c) => (c.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})) });
    const ours = { tab: { id: 7, url: SITE_URL }, url: "chrome-extension://test/sidebar.html" };
    await flush(20);
    await put(vars, HANDLE, "earlier");
    const first = await bg.send(start(), ours);
    assert.ok(first.data, JSON.stringify(first));
    assert.deepEqual(await names(vars, HANDLE), []);
    await put(vars, HANDLE, "mine");
    const second = await bg.send(start({ task: "next", resumeMessages: first.data.messages, stepBase: first.data.stepCount, seqBase: first.data.seqCount }), ours);
    assert.ok(second.data, JSON.stringify(second));
    assert.deepEqual(await names(vars, HANDLE), ["mine"]);
});

test("a run the person starts begins with no names, should its new id be one used before", T, async () => {
    const idb = new IDBFactory(), vars = over(idb);
    const bg = loadBackground({ config, indexedDB: idb, openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onTabMessage: (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        onFetch: (c) => (c.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})) });
    await flush(20);
    // Every id the worker mints from here is one this session's store already has names under.
    bg.context.crypto.getRandomValues = (a) => a.fill(0x11);
    const taken = "11".repeat(16);
    await put(vars, taken, "earlier");
    await put(vars, "other", "kept");
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "go", surface: "hud" });
    assert.equal(hash, taken, "the start took the used id");
    assert.deepEqual(await names(vars, hash), []);
    assert.deepEqual(await names(vars, "other"), ["kept"]);
});

// --- the sweep, at a worker's start ---

test("a worker that starts drops the names of a session it does not have", T, async () => {
    const idb = new IDBFactory();
    loadBackground({ config, indexedDB: idb });
    await flush(20);
    const vars = over(idb);
    await put(vars, "gone0001");
    loadBackground({ config, indexedDB: idb });
    await until(async () => !(await names(vars, "gone0001")).length, "the sweep");
});
