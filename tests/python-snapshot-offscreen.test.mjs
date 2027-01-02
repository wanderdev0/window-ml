// python-snapshot-offscreen.test.mjs — a run's saved Python state in the offscreen document: what its worker is posted, in what order, and what the next cell says.

// The real document (src/offscreen.ts) over a fake `Worker`, fake IndexedDB and mocked timers, as python-reap.test.mjs.
// The worker's own half is tests/snapshot-worker.test.mjs. docs/spec/PYTHON_SNAPSHOT.md.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";

mock.timers.enable({ apis: ["setTimeout"] });
const listeners = [], sent = [], workers = [];
class FakeWorker {
    constructor() { this.posts = []; this.terminated = false; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() { this.terminated = true; }
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
globalThis.chrome = { runtime: { id: "test", getURL: (p) => `x://${p}`, onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: (m) => { sent.push(m); return Promise.resolve(undefined); } } };
let build = { "python-worker.js": "a" };
globalThis.fetch = async (u) => { assert.equal(u, "x://python-build.json"); return { json: async () => build }; };
Object.defineProperty(globalThis.navigator, "userAgentData", { value: { getHighEntropyValues: async () => ({ architecture: "arm", platform: "macOS", fullVersionList: [{ brand: "Other", version: "9" }, { brand: "Chromium", version: "1.2.3.4" }] }) }, configurable: true });
await import("../src/offscreen.ts");

const send = (msg) => new Promise((resolve) => { for (const fn of listeners) if (fn(msg, { id: "test" }, resolve) === true) return; resolve(undefined); });
/** How many reads, hashes and key operations are under way: they end on other threads, after however many turns a loaded machine takes. */
let under = 0;
const counted = (on, name) => { const was = on[name]; Object.defineProperty(on, name, { configurable: true, writable: true, value: async function (...a) { under++; try { return await was.apply(this, a); } finally { under--; } } }); };
for (const k of ["digest", "sign", "verify", "encrypt", "decrypt", "generateKey"]) counted(crypto.subtle, k);
counted(Blob.prototype, "arrayBuffer");
/** Until nothing is under way and nothing has begun for 60 turns. */
const settle = async () => { for (let quiet = 0; quiet < 60; quiet++) { await new Promise((r) => setImmediate(r)); if (under) quiet = -1; } };
const STATE = { on: true, libraries: [] };
let n = 0;
/** Post a run's cell; resolves with what it is waiting on. */
async function cell(run, over = {}) {
    const answer = send({ type: "PY_RUN", code: "pass", hardened: true, principal: `run:${run}`, turnLive: true, wire: { client: `c${++n}`, run }, state: STATE, ...over });
    await settle();
    return { w: workers.at(-1), answer };
}
const last = (w) => w.posts.at(-1);
/** Answer the cell a worker was posted. Another last post would leave the cell unanswered for good, so it fails here. */
const finish = async ({ w, answer }, result = {}) => { assert.equal(kinds(w).at(-1), "cell"); w.reply({ id: last(w).id, ok: true, stdout: "", ...result }); return answer; };
const image = (loads = []) => ({ state: {}, seed: 1, loads, notes: { ns: "x", cells: 1, dialect: true, completer: false } });
/** Let the run's worker go idle and answer the reap; `saved` is its answer to `takeImage`. */
async function idle(w, saved = { image: image(), packed: new Blob(["heap"]) }) {
    mock.timers.tick(24 * 3600_000);
    assert.equal(last(w).takeDropped, true);
    w.reply({ id: last(w).id, ok: true, stdout: "" });
    await settle();
    if (last(w).takeImage) { w.reply({ id: last(w).id, ok: true, stdout: "", saved }); await settle(); }
    return w;
}
const notes = (run) => sent.filter((m) => m.type === "HOUSEKEEPING_REPORT" && m.payload.key === run).map((m) => [m.payload.kind, m.payload.reason]);
const kinds = (w) => w.posts.map((m) => ["interruptBuffer", "filesShared", "restore", "takeImage", "takeDropped", "deleteRun"].find((k) => k in m) ?? "cell").filter((k) => k !== "interruptBuffer" && k !== "filesShared");
/** A run with one cell run and its state saved. */
async function savedRun(run, over) { const c = await cell(run, over); await finish(c); await idle(c.w); assert.ok(c.w.terminated); return c.w; }

// --- a save and its restore ---

test("an idle worker is asked for its state, and the run's next one is given it before its first cell, which says so once", async () => {
    await savedRun("a");
    assert.equal(sent.find((m) => m.type === "PY_REAPED" && m.run === "a").saving, true, "the person is told it is being saved, not that the names are gone");
    const c = await cell("a");
    assert.deepEqual(kinds(c.w), ["restore"]);
    const { restore } = last(c.w);
    assert.equal(restore.run, "a");
    assert.equal(Buffer.from(restore.packed).toString(), "heap");
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    assert.deepEqual(kinds(c.w), ["restore", "cell"]);
    const r = await finish(c, { stdout: "1", nsRestored: { line: "forged" } });
    assert.match(r.stdout, /^Python names restored as of \S+Z\. Files outside \/files and open file handles are not restored\.\n1$/);
    assert.equal(r.nsReset, undefined);
    assert.deepEqual(r.nsRestored, { line: r.stdout.split("\n")[0], bridged: false });
    assert.equal((await finish(await cell("a"), { stdout: "2", nsRestored: { line: "forged" } })).stdout, "2");
    assert.deepEqual(notes("a"), []);
});

test("a restored worker of a marked image takes no inside cell, and no worker is asked to", async () => {
    await savedRun("m");   // its cell ran outside the dialect, so the worker was marked
    const c = await cell("m", { inside: true });
    assert.deepEqual(kinds(c.w), ["restore"]);
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
    const r = await c.answer;
    assert.ok(r.notInDialect); assert.equal(r.marked, true);
    assert.deepEqual(kinds(c.w), ["restore"]);
    assert.match((await finish(await cell("m"))).stdout, /^Python names restored as of \S+\. Files/, "the line waits for the cell that runs, and the refused try is not a cell since the save");
});

test("a restored worker that only refused a cell goes idle and is saved like any other, and is still marked after the second restore", async () => {
    await savedRun("m2");
    for (let i = 0; i < 2; i++) {
        const c = await cell("m2", { inside: true });
        assert.deepEqual(kinds(c.w), ["restore"]);
        c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
        assert.equal((await c.answer).marked, true);
        await idle(c.w);
        assert.ok(c.w.terminated);
        assert.deepEqual(kinds(c.w), ["restore", "takeDropped", "takeImage"], "no cell of this worker could have marked it again");
    }
    assert.match((await (async () => { const c = await cell("m2"); c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } }); await settle(); return finish(c); })()).stdout, /^Python names restored as of \S+Z\. Files/);
});

test("the worker's own probe of the sandbox takes neither line, and is not a cell since the save", async () => {
    await savedRun("p1");
    const c = await cell("p1", { probe: true });
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    const probe = await finish(c);
    assert.equal(probe.stdout, ""); assert.equal(probe.nsRestored, undefined);
    assert.match((await finish(await cell("p1"))).stdout, /^Python names restored as of \S+\. Files/);

    const lost = await cell("p2", { state: undefined });
    await finish(lost); await idle(lost.w);
    const again = await finish(await cell("p2", { state: undefined, probe: true }));
    assert.equal(again.stdout, ""); assert.equal(again.nsResetAt, undefined);
    assert.match((await finish(await cell("p2", { state: undefined }), { stdout: "1" })).stdout, /^namespace reset at \S+: idle/);
    assert.equal((await finish(await cell("p2", { state: undefined }), { stdout: "2" })).stdout, "2");
});

test("two cells sent together keep their order behind one restore", async () => {
    await savedRun("o");
    const a = await cell("o", { code: "1" }), b = await cell("o", { code: "2" });
    assert.equal(a.w, b.w);
    a.w.reply({ id: last(a.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    assert.deepEqual(a.w.posts.slice(-2).map((m) => m.code), ["1", "2"]);
});

// --- no restore ---

test("a refused or half-done restore: the cell runs in a fresh worker and reads today's loss line", async () => {
    for (const [run, reply, reason] of [["r1", { ok: true, restore: { refused: "layout", why: "x" } }, "layout"], ["r2", { ok: false, error: "x", fatal: true }, "restore-unfinished"]]) {
        await savedRun(run);
        const c = await cell(run);
        c.w.reply({ id: last(c.w).id, stdout: "", ...reply });
        await settle();
        const fresh = workers.at(-1);
        assert.ok(c.w.terminated); assert.ok(fresh !== c.w);
        assert.deepEqual(kinds(fresh), ["cell"]);
        const r = await finish({ w: fresh, answer: c.answer });
        assert.match(r.stdout, /^namespace reset at /);
        assert.equal(r.nsRestored, undefined);
        assert.deepEqual(notes(run), [["snapshot-refused", reason]]);
    }
});

test("another build, or the setting turned off: the image is deleted and nothing is given to the worker", async () => {
    await savedRun("b1"); await savedRun("b2");
    build = { "python-worker.js": "b" };
    try { assert.deepEqual(kinds((await cell("b1")).w), ["cell"]); } finally { build = { "python-worker.js": "a" }; }
    assert.deepEqual(kinds((await cell("b2", { state: { on: false, libraries: [] } })).w), ["cell"]);
    assert.deepEqual([notes("b1"), notes("b2")], [[["snapshot-refused", "build"]], [["snapshot-refused", "setting-off"]]]);
});

test("a run the service worker said nothing of is neither saved nor restored", async () => {
    const c = await cell("s", { state: undefined });
    await finish(c); await idle(c.w);
    assert.deepEqual(kinds(c.w), ["cell", "takeDropped"]);
    await savedRun("t");
    assert.deepEqual(kinds((await cell("t", { state: undefined })).w), ["cell"]);
});

test("a content script's message restores nothing", async () => {
    await savedRun("p");
    for (const fn of listeners) fn({ type: "PY_RUN", code: "", hardened: true, principal: "run:p", wire: { client: "q", run: "p" }, state: STATE }, { id: "test", tab: { id: 1 } }, () => {});
    await settle();
    assert.ok(!kinds(workers.at(-1)).includes("restore"));
});

// --- the last good image ---

test("a worker that dies leaves the image before it: the next one is given that, and the line says it is older", async () => {
    await savedRun("g");
    const c = await cell("g", { code: "y = 1" });
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    await finish(c);
    const d = await cell("g", { code: "x = 2" });
    d.w.reply({ id: last(d.w).id, ok: false, error: "died", fatal: true });   // the interpreter dies in the middle of the cell
    await d.answer; await settle();
    assert.ok(d.w.terminated);
    const e = await cell("g");
    assert.notEqual(e.w, d.w);
    assert.equal(Buffer.from(last(e.w).restore?.packed ?? "").toString(), "heap", "the image taken before both cells");
    e.w.reply({ id: last(e.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    assert.match((await finish(e)).stdout, /^Python names restored as of \S+Z, before your last 2 cells: names they bound or changed are missing or have their old values\. Files outside /);
    assert.deepEqual(notes("g"), []);
});

test("a save past its time gives no image: the worker ends, a record says why, and the next one is given the image before it", async () => {
    await savedRun("slow");
    const c = await cell("slow");
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle(); await finish(c);
    mock.timers.tick(24 * 3600_000);
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "" });
    await settle();
    const take = last(c.w);
    assert.ok(take.takeImage);
    mock.timers.tick(59_999); await settle();
    assert.equal(c.w.terminated, false, "control: it has its whole time");
    mock.timers.tick(1); await settle();
    assert.equal(c.w.terminated, true);
    c.w.reply({ id: take.id, ok: true, stdout: "", saved: { image: image(), packed: new Blob(["late"]) } });
    await settle();
    assert.deepEqual(notes("slow"), [["snapshot-skip", "time"]]);
    const next = await cell("slow");
    assert.deepEqual(kinds(next.w), ["restore"]);
    assert.equal(Buffer.from(last(next.w).restore.packed).toString(), "heap", "the image before it, never the late answer");
    next.w.reply({ id: last(next.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    assert.match((await finish(next)).stdout, /before your last cell/, "and the line says it is older");
});

// --- a cell or an end that crosses a save ---

test("a cell that comes while the state is being taken keeps the worker, and nothing is written", async () => {
    const c = await cell("x"); await finish(c);
    mock.timers.tick(24 * 3600_000);
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "" });
    await settle();
    const take = last(c.w), next = await cell("x");
    assert.ok(take.takeImage);
    c.w.reply({ id: take.id, ok: true, stdout: "", saved: { image: image(), packed: new Blob(["old"]) } });
    await settle();
    assert.equal(c.w.terminated, false);
    await finish(next);
    c.w.onerror({ message: "crash" });
    assert.deepEqual(kinds((await cell("x")).w), ["cell"], "there is no image to restore");
});

test("a session deleted or archived takes its image with it, one released does not", async () => {
    for (const [run, reason, kept] of [["d1", "deleted", false], ["d2", "archived", false], ["d3", undefined, false], ["d4", "tab-closed", true], ["d5", "person", true]]) {
        await savedRun(run);
        assert.equal((await send({ type: "PY_DELETE_RUN", run, principal: `run:${run}`, ...(reason ? { reason } : {}) })).ok, true);
        assert.deepEqual(kinds((await cell(run)).w), [kept ? "restore" : "cell"], String(reason));
        assert.deepEqual(notes(run), []);
    }
});

test("a session deleted during its restore: the names it brought back go too, and the cell that waited does not run", async () => {
    await savedRun("e");
    const c = await cell("e"), gone = send({ type: "PY_DELETE_RUN", run: "e", principal: "run:e", reason: "deleted" });
    await settle();
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "", restore: { restored: true } });
    await settle();
    assert.ok(kinds(c.w).includes("deleteRun"));
    assert.ok(!kinds(c.w).includes("cell"));
    c.w.reply({ id: last(c.w).id, ok: true, stdout: "" });
    assert.equal((await gone).ok, true);
    assert.equal((await c.answer).ok, false);
    assert.equal((await send({ type: "PY_HAS_RUN", run: "e" })).held, false);
});

// --- the key ---

test("no message to any worker of this file carries a key", () => {
    const keys = [];
    const walk = (v, at, seen = new Set()) => {
        if (!v || typeof v !== "object" || seen.has(v)) return;
        seen.add(v);
        if (v instanceof CryptoKey) keys.push(at);
        for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`, seen);
    };
    const posts = workers.flatMap((w) => w.posts);
    assert.ok(posts.some((m) => m.restore) && posts.some((m) => m.takeImage), "control: saves and restores are among them");
    for (const m of posts) walk(m, "post");
    assert.deepEqual(keys, []);
});
