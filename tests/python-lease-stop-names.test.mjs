// python-lease-stop-names.test.mjs — what the model is told of the run's names after a stop that is not its own, beside what
// the sandbox really holds then (docs/spec/ASYNC_CALLS.md, ruling (b)).

// The service worker's half (the lease, the task table, the stops) and the offscreen document are both the real ones,
// joined by the mocked `chrome.runtime`; only the Python worker is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20_000 };

// --- the two real halves around a fake Python worker ---

const workers = [];
globalThis.Worker = class {
    constructor() { this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
    get flag() { return this.posts.find((p) => p.interruptBuffer)?.interruptBuffer; }
};
// Timers of a minute or more (the idle reap, the detached ceiling) must not hold this process open.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };

const listeners = [], session = {};
const url = (p) => `chrome-extension://test/${p}`;
let started = () => {};
const toDocument = (m) => new Promise((resolve) => {
    for (const fn of listeners) if (fn(m, { id: "test" }, resolve) === true) return;
    resolve(undefined);
});
globalThis.chrome = {
    runtime: {
        id: "test", lastError: undefined, getURL: url, onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async (m) => (m.type === "PY_STARTED" ? started(m, { id: "test", url: url("offscreen.html") }) : toDocument(m)),
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
await import("../src/offscreen.ts");
const { leaseCell } = await import("../src/sw/sw-python-task.ts");
started = (await import("../src/sw/sw-python.ts")).pythonStarted;
const { openTasks, endTasks, stopTaskByPerson, cancelLevelLostTasks } = await import("../src/sw/sw-tasks.ts");
const { runControllers, runInboxes } = await import("../src/sw/sw-runs.ts");

const tick = () => new Promise((r) => setImmediate(r));

/** Send one cell of the run to the document: the worker that got it, its post, and the document's answer. */
async function post(run, extra = {}) {
    const before = new Map(workers.map((w) => [w, w.posts.length]));
    const answer = toDocument({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: `run:${run}`, wire: { client: `c-${run}`, run }, ...extra });
    let w;
    for (let i = 0; i < 50 && !w; i++) { await tick(); w = workers.find((x) => x.posts.slice(before.get(x) ?? 0).some((p) => typeof p.id === "number")); }
    return { w, answer, id: w.posts.filter((p) => typeof p.id === "number").at(-1).id };
}

let n = 0;
/** A run that holds the name `kept`, with a second cell running as a background task. */
async function running() {
    const run = `stop-${++n}`, cell = `${run}-cell`;
    const first = await post(run);
    first.w.reply({ id: first.id, ok: true, stdout: "", bench: { id: "b", vars: [{ name: "kept", type: "int" }] } });
    await first.answer;
    runControllers.set(run, new AbortController());
    runInboxes.set(run, { tabId: 7, queue: [] });
    openTasks(run, () => {});
    const c = await post(run, { cell });
    assert.equal(c.w, first.w, "control: the run's cells share one sandbox");
    const answer = leaseCell({ runId: run, cell, expectMs: 20, call: c.answer, onDetach: () => {}, late: async () => ({ status: "done", text: "out", result: null }) });
    c.w.reply({ id: c.id, started: true });
    const { detached } = await answer;
    assert.ok(detached, "control: it runs in the background");
    return { run, w: c.w, id: c.id, task: detached.id, line: () => runInboxes.get(run).queue.map((x) => x.text).join("\n"),
        end: async () => { runControllers.delete(run); await endTasks(run); runInboxes.delete(run); } };
}
const held = async (run) => (await toDocument({ type: "PY_HAS_RUN", run })).held;

// --- the words beside the next cell's names ---

for (const [who, stop, words] of [
    ["the person's Stop", (r) => stopTaskByPerson(r.run, r.task), "the person stopped it from the task list"],
    ["a site's lost agent level", (r) => cancelLevelLostTasks(r.run), "this site may no longer start agents"],
]) {
    test(`${who} that ends the sandbox says the names are lost, and the run's next cell starts with none`, T, async () => {
        const r = await running();
        assert.equal(await held(r.run), true, "control: the names are there before the stop");
        await stop(r);   // nothing answers the interrupt, so the sandbox is ended
        assert.match(r.line(), new RegExp(`cancelled: ${words}; this run's names are lost\\.\\]$`));
        assert.equal(r.w.terminated, true);
        assert.equal(await held(r.run), false, "no name of the run is held");
        const next = await post(r.run);
        assert.notEqual(next.w, r.w, "the next cell runs in another sandbox");
        next.w.reply({ id: next.id, ok: true, stdout: "" });
        assert.match(JSON.stringify((await next.answer).nsReset), /stopped/, "and it is told of the reset");
        await r.end();
    });

    test(`${who} whose interrupt lands says nothing is lost, and the names are still held`, T, async () => {
        const r = await running();
        const stopping = stop(r);
        for (let i = 0; i < 50 && Atomics.load(r.w.flag, 0) !== 2; i++) await tick();
        Atomics.store(r.w.flag, 0, 0);
        r.w.reply({ id: r.id, ok: false, stdout: "", error: "KeyboardInterrupt", bench: { id: "b", vars: [{ name: "kept", type: "int" }] } });
        await stopping;
        assert.ok(r.line().includes(words), "control: the stop's own words are there");
        assert.doesNotMatch(r.line(), /names are lost/);
        assert.equal(r.w.terminated, false);
        assert.equal(await held(r.run), true);
        await r.end();
    });
}
