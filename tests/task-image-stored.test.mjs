// task-image-stored.test.mjs — a finished task's large image is kept in the value store and its row holds the key
// (src/sw/sw-tasks.ts `finish` and `hydrateTasks`, src/sw/sw-values.ts `storeTaskImage`; docs/spec/ASYNC_CALLS.md, "A
// large image is stored outside the row"): which images go, what the store may evict for one, what a worker started later
// reads back, what the row says when the image is gone, and that its key opens nothing to a script.
//
// The real sw-tasks.ts and value store over fake-indexeddb under a mocked `chrome`; the last section drives the built
// worker through tests/isolated-harness.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runOn } from "./isolated-harness.mjs";

const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;

const T = { timeout: 30_000 };
const session = {};
let budgetMB = 50;
let room = Infinity;   // the most characters a task table may take, as a full quota refuses a larger one
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => null },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { for (const [k, v] of Object.entries(o)) if (k.startsWith("ml_tasks:") && JSON.stringify(v).length > room) throw new Error("QUOTA_BYTES quota exceeded"); Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}), valueStoreBudgetMB: budgetMB }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { detachTask, dropAllTaskMemory, endTasks, hydrateTasks, openTasks, taskAction, taskDrained, taskRowsOf, IMAGE_IN_ROW_MAX } = await import("../src/sw/sw-tasks.ts");
const { lighterTables } = await import("../src/sw/lighter-tasks.ts");
const { claimValue, readStoredText, releaseFileKeys, releaseSessionValues, storeText } = await import("../src/sw/sw-values.ts");
const { ValueStore, ValueMissing } = await import("../src/pointers/value-store.ts");
const { taskRowOf } = await import("../src/sw/sw-task-feed.ts");
const { workerTableRead } = await import("../src/sw/worker-tools.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
_setRegistryForTest([]);

const GONE = "Its image is no longer kept.";
const NOT_KEPT = "Its image was not kept: the browser's storage was full.";
const HEAD = "data:image/png;base64,iVBORw0KGgo";   // a PNG's first bytes: an image that is no picture is not kept at all
/** An image whose data URL is `n` characters long. */
const image = (n, fill = "A") => HEAD + fill.repeat(n - HEAD.length);

let runs = 0;
const newRun = () => `run-image-${++runs}`;
const storedRow = (r, id) => (session[`ml_tasks:${r}`] ?? []).find((x) => x.id === id);
const valuesOf = async (r) => (await globalThis.__mlValues.rows()).filter((v) => v.sessions.includes(r));
/** Wait until `f` answers something, two seconds at most. */
async function until(f, what) {
    for (let i = 0; i < 400; i++) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
    assert.fail(`never: ${what}`);
}
/** One detached task that ended with `outcome`, its row stored. */
async function ended(runId, outcome) {
    const t = task(runId);
    t.end({ status: "done", text: "drew it", result: null, ...outcome });
    await until(() => storedRow(runId, t.id)?.status === "done", "the row is stored as ended");
    return t.id;
}
function task(runId, cancel = async () => ({ confirmed: true, text: "cancelled" })) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "ml.sh", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 1, ref: { kind: "sh" },
        exec: { pageBound: false, turnBound: false, cancel, tail: () => "", tailAbsent: "", settled } });
    return { id, end };
}
/** What the run's next turn finds in its inbox; `read`: the model reads it. */
function nextTurn(runId, read = true) {
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const items = runInboxes.get(runId).queue.filter((m) => !read || taskDrained(runId, m.task, m.text));
    runInboxes.delete(runId);
    return items;
}
/** A worker started later: memory gone, the table read back, and what that changed stored. */
async function restart(runId) { dropAllTaskMemory(); await hydrateTasks(runId); for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); }
async function over(runId) { budgetMB = 50; room = Infinity; await endTasks(runId); releaseSessionValues(runId); await until(async () => !(await valuesOf(runId)).length, "the run's values are released"); }

// --- which images leave the row ---

test("an image of 65,536 characters stays in the row and one of 65,537 goes to the store; a later worker reads both back whole", T, async () => {
    const runId = newRun();
    try {
        assert.equal(IMAGE_IN_ROW_MAX, 65_536);
        const small = image(65_536), large = image(65_537, "B");
        const a = await ended(runId, { image: small }), b = await ended(runId, { image: large });
        assert.equal(storedRow(runId, a).image, small);
        assert.equal("imageKey" in storedRow(runId, a), false);
        assert.equal("image" in storedRow(runId, b), false);
        assert.ok(storedRow(runId, b).imageKey);
        assert.deepEqual((await valuesOf(runId)).map((v) => [v.key, v.source, v.bytes]), [[storedRow(runId, b).imageKey, `image of task ${b}`, 65_537]]);
        await restart(runId);
        const items = nextTurn(runId);
        assert.deepEqual(items.map((m) => [m.task, m.images]), [[a, [small]], [b, [large]]]);
        assert.ok(items.every((m) => !m.text.includes(GONE) && !m.text.includes(NOT_KEPT)));
    } finally { await over(runId); }
});

test("memory keeps a stored image: the turn of the same worker carries it with no read of the store", T, async () => {
    const runId = newRun(), get = ValueStore.prototype.get;
    try {
        const large = image(100_000);
        await ended(runId, { image: large });
        ValueStore.prototype.get = async () => { throw new Error("read"); };
        assert.deepEqual(nextTurn(runId).map((m) => m.images), [[large]]);
    } finally { ValueStore.prototype.get = get; await over(runId); }
});

test("a row read back keeps its key when the table is written again", T, async () => {
    const runId = newRun();
    try {
        const id = await ended(runId, { image: image(100_000) });
        const key = storedRow(runId, id).imageKey;
        assert.ok(key);
        await restart(runId);
        await ended(runId, {});   // a second task's end writes the whole table
        assert.equal(storedRow(runId, id).imageKey, key);
        assert.equal("image" in storedRow(runId, id), false);
    } finally { await over(runId); }
});

// --- what the store may evict for one ---

test("a full store refuses the image before it evicts what the run holds, an unread task's text or this result's own; the image stays in the row", T, async () => {
    const runId = newRun();
    try {
        budgetMB = 0.3;   // 314,572 bytes
        const held = await storeText("h".repeat(60_000), "a value the run holds");
        claimValue(held, runId);
        await until(async () => (await valuesOf(runId)).length === 1, "the run holds its value");
        const other = await ended(runId, { text: "cut", whole: "u".repeat(60_000) });
        const unread = storedRow(runId, other).value;
        assert.ok(unread, "positive control: the unread text is stored, with no holder");
        const large = image(180_000);
        const id = await ended(runId, { text: "cut", whole: "w".repeat(60_000), image: large });
        assert.equal(storedRow(runId, id).image, large);
        assert.equal("imageKey" in storedRow(runId, id), false);
        const keys = (await globalThis.__mlValues.rows()).map((r) => r.key);
        for (const [what, k] of [["held", held], ["unread", unread], ["its own text", storedRow(runId, id).value]]) assert.ok(keys.includes(k), `${what} is still stored`);
    } finally { await over(runId); }
});

test("control: an older value of another run makes room, and the image is stored", T, async () => {
    const runId = newRun(), elsewhere = newRun();
    try {
        const old = await storeText("o".repeat(200_000), "another run's value");
        claimValue(old, elsewhere);
        await until(async () => (await valuesOf(elsewhere)).length === 1, "the other run holds it");
        budgetMB = 0.3;
        const id = await ended(runId, { image: image(180_000) });
        assert.ok(storedRow(runId, id).imageKey);
        assert.equal((await globalThis.__mlValues.rows()).some((r) => r.key === old), false);
    } finally { await over(runId); await over(elsewhere); }
});

// --- an image that is gone at the read-back ---

for (const how of ["evicted", "unreadable"]) test(`an image that is ${how} at the read-back: the row ends with one sentence, still one after a second read-back, and drops its key`, T, async () => {
    const runId = newRun(), get = ValueStore.prototype.get;
    try {
        const id = await ended(runId, { image: image(100_000) });
        if (how === "evicted") await releaseFileKeys(runId, [storedRow(runId, id).imageKey]);
        else ValueStore.prototype.get = async () => { throw new Error("the disk"); };
        await restart(runId);
        ValueStore.prototype.get = get;
        for (let i = 0; i < 2; i++) {
            assert.equal(storedRow(runId, id).text, `drew it ${GONE}`);
            assert.equal("imageKey" in storedRow(runId, id) || "image" in storedRow(runId, id), false);
            await restart(runId);
        }
        const [item] = nextTurn(runId);
        assert.ok(item.text.includes(`drew it ${GONE}`), item.text);
        assert.equal(item.images, undefined);
    } finally { ValueStore.prototype.get = get; await over(runId); }
});

test("a row never has both sentences: one whose image a smaller copy left out has no key, and one with a key keeps it in every smaller copy", T, async () => {
    const runId = newRun();
    try {
        budgetMB = 0;   // no room in the store: the image is the row's
        room = 60_000;
        const id = await ended(runId, { image: image(100_000) });
        assert.equal(storedRow(runId, id).text, `drew it ${NOT_KEPT}`);
        await restart(runId); await restart(runId);
        assert.equal(storedRow(runId, id).text, `drew it ${NOT_KEPT}`);
        assert.equal("imageKey" in storedRow(runId, id), false);
    } finally { await over(runId); }
    const row = { v: 1, id: "t000001", tool: "ml.sh", startedMs: 1, leaseMs: 1, expectMs: null, status: "done", result: null, text: "x".repeat(6_000), delivered: false, code: 0, imageKey: "v1" };
    const copies = lighterTables([row]);
    assert.ok(copies.length, "positive control: its text is left out");
    for (const c of copies) { assert.equal(c.rows[0].imageKey, "v1"); assert.equal(c.rows[0].text.includes("image"), false); }
    // A text that is only the sentence that replaced it, with one about its image, is not output to leave out again.
    const said = { ...row, imageKey: undefined, text: `its output was not kept: the browser's storage was full. ${GONE}` };
    assert.deepEqual(lighterTables([said]), []);
});

for (const why of ["type", "size"]) {
    test(`a short text that ends with the sentence about a left-out image (${why}) gives no smaller copy, and a long one keeps the sentence`, () => {
        const row = { v: 1, id: "t000003", tool: "python_exec", startedMs: 1, leaseMs: 1, expectMs: null, status: "done", result: null, text: `drew it ${leftOut(why)}`, delivered: false, code: null, imageRefused: why };
        assert.deepEqual(lighterTables([row]), []);
        const texts = (r) => lighterTables([r]).map((c) => c.rows[0].text);
        const lost = "its output was not kept: the browser's storage was full.";
        assert.deepEqual(texts({ ...row, text: `${"x".repeat(6_000)} ${leftOut(why)}` }), [`${lost} ${leftOut(why)}`]);
        assert.deepEqual(texts({ ...row, text: "x".repeat(6_000), imageRefused: undefined }), [lost], "positive control: a long text is left out");
    });
}

test("a table whose only removable part is a running cell's code gives one smaller copy", () => {
    const row = { v: 1, id: "t000002", tool: "python_exec", startedMs: 1, leaseMs: 1, expectMs: null, status: "running", result: null, text: null, delivered: false, code: null, cell: "x = 1" };
    assert.deepEqual(lighterTables([row]).map((c) => c.reason), ["quota-cells-dropped"]);
});

// --- a table an older build stored ---

test("UPGRADE: a large image an older build stored in its row is read back and handed over as it was", T, async () => {
    const runId = newRun();
    try {
        const large = image(200_000);
        session[`ml_tasks:${runId}`] = [{ v: 1, id: "tabcdef", tool: "python_exec", startedMs: Date.now() - 5_000, leaseMs: 15_000, expectMs: null, status: "done", result: null, text: "1 figure", delivered: false, endedMs: Date.now() - 1_000, code: null, image: large }];
        await restart(runId);
        const [item] = nextTurn(runId);
        assert.deepEqual(item.images, [large]);
        assert.equal(item.text.includes(GONE), false);
        assert.deepEqual(await valuesOf(runId), []);
    } finally { await over(runId); }
});

// --- the run's end ---

test("a release keeps an unread row with no key and no image, and its values go; one that comes while the image is stored leaves nothing behind", T, async () => {
    const runId = newRun(), late = newRun(), put = ValueStore.prototype.put;
    try {
        const id = await ended(runId, { image: image(100_000) });
        await endTasks(runId, "released:tab-closed", { keepUndelivered: true });
        await until(() => storedRow(runId, id)?.releasedAt, "the kept row is stored");
        assert.equal("imageKey" in storedRow(runId, id) || "image" in storedRow(runId, id), false);
        releaseSessionValues(runId);
        await until(async () => !(await valuesOf(runId)).length, "its values are released");

        // Stored only after the run has ended and released its values.
        let go, reached, stored;
        const waiting = new Promise((r) => { reached = r; }), gate = new Promise((r) => { go = r; });
        ValueStore.prototype.put = async function (...a) { reached(); await gate; const row = await put.apply(this, a); stored = row.key; return row; };
        const t = task(late);
        t.end({ status: "done", text: "drew it", result: null, image: image(100_000, "C") });
        await waiting;
        await endTasks(late); releaseSessionValues(late);
        go();
        await until(() => stored, "the image is stored");
        await until(async () => !(await globalThis.__mlValues.rows()).some((r) => r.key === stored), "the image stored for an ended run is gone");
        assert.equal(session[`ml_tasks:${late}`], undefined);
    } finally { ValueStore.prototype.put = put; await over(runId); await over(late); }
});

test("the run ends while the image is stored and the task's cancel has not answered: the image is released at once", T, async () => {
    const runId = newRun(), put = ValueStore.prototype.put;
    let answer;
    try {
        let go, reached, stored;
        const waiting = new Promise((r) => { reached = r; }), gate = new Promise((r) => { go = r; });
        ValueStore.prototype.put = async function (...a) { reached(); await gate; const row = await put.apply(this, a); stored = row.key; return row; };
        const t = task(runId, () => new Promise((r) => { answer = () => r({ confirmed: true, text: "cancelled" }); }));
        t.end({ status: "done", text: "drew it", result: null, image: image(100_000) });
        await waiting;
        let ended = false;
        const end = endTasks(runId).then(() => { ended = true; });
        go();
        await until(() => stored, "the image is stored");
        await until(async () => !(await globalThis.__mlValues.rows()).some((r) => r.key === stored), "its image is released");
        assert.ok(answer, "control: the run's end asked the task to stop");
        assert.equal(ended, false, "control: the cancel has not answered");
        answer();
        await end;
    } finally { ValueStore.prototype.put = put; answer?.(); await over(runId); }
});

test("the tab-closed release comes while a later worker reads the image back: the unread row is kept, with its text and the release's time", T, async () => {
    const runId = newRun(), get = ValueStore.prototype.get;
    try {
        const id = await ended(runId, { image: image(100_000) });
        dropAllTaskMemory();
        let go, reached;
        const waiting = new Promise((r) => { reached = r; }), gate = new Promise((r) => { go = r; });
        ValueStore.prototype.get = async function (...a) { reached(); await gate; return get.apply(this, a); };
        const read = hydrateTasks(runId);
        await waiting;
        const end = endTasks(runId, "released:tab-closed", { keepUndelivered: true });
        for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
        go();
        await Promise.all([read, end]);
        await until(() => storedRow(runId, id)?.releasedAt, "the kept row is stored");
        assert.equal(storedRow(runId, id).text, "drew it");
    } finally { ValueStore.prototype.get = get; await over(runId); }
});

test("a cancel that comes while the image is stored changes nothing: the task's own end came first, and its row names the image", T, async () => {
    const runId = newRun(), put = ValueStore.prototype.put;
    try {
        let go, reached;
        const waiting = new Promise((r) => { reached = r; }), gate = new Promise((r) => { go = r; });
        ValueStore.prototype.put = async function (...a) { const row = await put.apply(this, a); reached(row.key); await gate; return row; };
        const t = task(runId);
        t.end({ status: "done", text: "drew it", result: null, image: image(100_000) });
        const key = await waiting;
        const cancel = taskAction(runId, { op: "cancel", id: t.id });
        ValueStore.prototype.put = put;
        go();
        await cancel;
        await until(() => taskRowsOf(runId)[0].status !== "running", "the task has ended");
        assert.deepEqual([taskRowsOf(runId)[0].status, taskRowsOf(runId)[0].imageKey], ["done", key]);
        assert.deepEqual((await valuesOf(runId)).map((v) => v.key), [key]);
    } finally { ValueStore.prototype.put = put; await over(runId); }
});

// --- who sees it ---

test("the task list's row is the same for a stored image as for one in the row, and withholds the summary of a covered run", T, async () => {
    const runId = newRun();
    try {
        const a = await ended(runId, { image: image(1_000) }), b = await ended(runId, { image: image(100_000) });
        const owner = { session: `local:${runId}`, run: runId, step: 1, gone: false, title: null };
        const shown = (id, hidden) => { const { id: _i, startedMs: _s, end: _e, ...rest } = taskRowOf(taskRowsOf(runId).find((r) => r.id === id), owner, hidden); return rest; };
        for (const hidden of [false, true]) assert.deepEqual(shown(b, hidden), shown(a, hidden));
        assert.equal(shown(b, true).summary, "");
        assert.equal(JSON.stringify(taskRowOf(taskRowsOf(runId).find((r) => r.id === b), owner, false)).includes(storedRow(runId, b).imageKey), false);
    } finally { await over(runId); }
});

test("another run that names the key is told the value is not there", T, async () => {
    const runId = newRun();
    try {
        const large = image(100_000);
        const key = storedRow(runId, await ended(runId, { image: large })).imageKey;
        await assert.rejects(readStoredText(key, newRun()), ValueMissing);
        assert.equal(await readStoredText(key, runId), large, "control: the run that holds it reads it");
    } finally { await over(runId); }
});

test("a cell's ml.table given the key asks the page for a table by that selector, and never the store", T, async () => {
    const asked = [], never = (what) => () => { throw new Error(`asked the store: ${what}`); };
    const ctx = { tabId: 7, tabUrl: () => "https://site.example/page", cache: new Map(), media: { table: async (sel) => { asked.push(sel); throw new Error("no such table"); } } };
    await assert.rejects(workerTableRead(ctx, "v0123456789abcdef", {}, { holds: never("holds"), stored: never("stored"), deref: never("deref"), file: never("file"), sheet: never("sheet"), lang: "python" }), /no such table/);
    assert.deepEqual(asked, ["v0123456789abcdef"]);
});

/** What each reader a script has is asked with the stored image's key `k`, by where the script runs. */
const READERS = {
    userScripts: (k) => [`await ml.dereference(${k})`, `await ml.dereference("@tool:" + ${k})`, `await ml.view.compile(${k})`],
    readonly: (k) => [`ml.dereference(${k})`, `ml.dereference("@tool:" + ${k})`, `ml.view.compile(${k})`],
};
READERS.cdp = READERS.userScripts;

for (const path of Object.keys(READERS)) test(`run.values lists the image by its task, and a script that hands its key to each reader gets no data URL (${path})`, T, async () => {
    const MARK = "TUFSS0VSTUFSS0VS";
    let key, id, listed, hash;
    const { results } = await runOn(path, [
        { name: "exec", args: { js: "1 + 1", ...(path === "readonly" ? {} : { world: "isolated" }) } },
        ...READERS[path]("K").map((_, i) => ({ name: "exec", script: () => READERS[path](JSON.stringify(key))[i], ...(path === "readonly" ? {} : { world: "isolated" }) })),
    ], {
        fetches: [], ticks: 8000,
        onStep: (_bg, e) => { hash ??= e.id; },
        between: async (i, { bg }) => {
            if (i !== 1) return;
            const t = bg.context.__mlDetachTaskForTest(hash, "ml.sh");
            id = t.id;
            t.finish({ text: "drew it", image: HEAD + MARK.repeat(8_000) });
            await until(() => (key = bg.sessionStore[`ml_tasks:${hash}`]?.find((r) => r.id === id)?.imageKey), "the image is stored");
            listed = JSON.parse(JSON.stringify(await bg.context.__mlValues.rows())).filter((r) => r.sessions.includes(hash));
        },
    });
    assert.deepEqual(listed.map((r) => [r.key, r.source]), [[key, `image of task ${id}`]]);
    assert.equal(results.length, 1 + READERS[path]("K").length, JSON.stringify(results).slice(0, 600));
    for (const r of results.slice(1)) { assert.equal(r.includes(MARK), false, r.slice(0, 300)); assert.match(r, /^Error: /); }
});

// --- what the surfaces are handed beside the text (`openTasks`' line) ---

/** The pictures the run's surfaces are handed as its next turn reads each parked result. */
function pictures(runId) {
    runInboxes.set(runId, { tabId: 7, queue: [] });
    const got = [];
    openTasks(runId, (_text, id, _end, picture) => got.push([id, picture]));
    for (const m of [...runInboxes.get(runId).queue]) taskDrained(runId, m.task, m.text, m.images?.[0]);
    runInboxes.delete(runId);
    return got;
}

test("a released task's result hands the surfaces no picture, and neither does one whose stored image is gone", T, async () => {
    const released = newRun(), gone = newRun(), kept = newRun(), refused = newRun();
    try {
        const small = image(100), large = image(100_000);
        const k = await ended(kept, { image: small });
        assert.deepEqual(pictures(kept), [[k, small]], "positive control: a result with its image hands it over");
        const a = await ended(released, { image: small });
        await endTasks(released, "released:tab-closed", { keepUndelivered: true });
        assert.deepEqual(pictures(released), [[a, undefined]]);
        // The sentence in its text stays; the field beside it goes with the picture's.
        const c = await ended(refused, { image: SVG() });
        assert.equal(storedRow(refused, c).imageRefused, "type", "positive control");
        await endTasks(refused, "released:tab-closed", { keepUndelivered: true });
        await until(() => storedRow(refused, c)?.releasedAt, "the kept row is stored");
        assert.equal("imageRefused" in storedRow(refused, c), false);
        assert.equal(storedRow(refused, c).text, `drew it ${leftOut("type")}`);
        const b = await ended(gone, { image: large });
        await releaseFileKeys(gone, [storedRow(gone, b).imageKey]);
        await restart(gone);
        assert.deepEqual(pictures(gone), [[b, undefined]]);
    } finally { await over(kept); await over(released); await over(gone); await over(refused); }
});

// --- a picture the check refuses ---

const CAP = 16_000_000;
const WHY = { type: "it is not a PNG, JPEG, GIF or WebP", size: "it is too large" };
const leftOut = (why) => `An image came with this result. You were not given it: ${WHY[why]}.`;
const SVG = (n = 0) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${"<g/>".repeat(n)}</svg>`).toString("base64")}`;
const REFUSED = {
    "an SVG": [() => SVG(), "type"],
    "an SVG long enough for the store": [() => SVG(20_000), "type"],
    "markup labelled as a PNG": [() => `data:image/png;base64,${Buffer.from("<svg/>").toString("base64")}`, "type"],
    "a PNG one character past the cap": [() => image(CAP + 1), "size"],
};
/** What the run's surfaces are handed beside each parked result as its next turn reads it: the picture, and why there is none. */
function handed(runId) {
    runInboxes.set(runId, { tabId: 7, queue: [] });
    const got = [];
    openTasks(runId, (text, _id, _end, picture, why) => got.push([text, picture, why]));
    for (const m of [...runInboxes.get(runId).queue]) { assert.equal("images" in m, !!m.images); taskDrained(runId, m.task, m.text, m.images?.[0]); }
    runInboxes.delete(runId);
    return got;
}

for (const [what, [make, why]] of Object.entries(REFUSED)) {
    test(`${what} is in neither the row, the store nor the inbox, and the text says so once`, T, async () => {
        const runId = newRun();
        try {
            const id = await ended(runId, { image: make() });
            const row = storedRow(runId, id);
            assert.deepEqual([row.image, row.imageKey, row.imageRefused, row.text], [undefined, undefined, why, `drew it ${leftOut(why)}`]);
            assert.deepEqual(await valuesOf(runId), []);
            await restart(runId);
            assert.equal(storedRow(runId, id).text, `drew it ${leftOut(why)}`, "read back, it is not said again");
            assert.deepEqual(handed(runId).map(([t, p, w]) => [t.endsWith(`: drew it ${leftOut(why)}]`), p, w]), [[true, undefined, why]]);
        } finally { await over(runId); }
    });

    test(`an await is answered without ${what}, whether it waited or came later`, T, async () => {
        const runId = newRun();
        try {
            const t = task(runId);
            const waiting = taskAction(runId, { op: "await", id: t.id, timeout_ms: 5_000 });
            await new Promise((r) => setTimeout(r, 20));
            t.end({ status: "done", text: "drew it", result: null, image: make() });
            const later = await ended(runId, { image: make() });
            for (const a of [await waiting, await taskAction(runId, { op: "await", id: later, timeout_ms: 1_000 })]) {
                assert.equal(typeof a === "string" ? undefined : a.image, undefined);
                assert.ok((typeof a === "string" ? a : a.content).includes(`drew it ${leftOut(why)}`), JSON.stringify(a).slice(0, 300));
            }
        } finally { await over(runId); }
    });

    test(`UPGRADE: ${what} an older build stored is not handed over, and the text says so once`, T, async () => {
        const runId = newRun();
        try {
            // The older build's row: made from one of today's, with the image put where that build kept it.
            const id = await ended(runId, {}), picture = make();
            const key = picture.length > IMAGE_IN_ROW_MAX && why === "type" ? await storeText(picture, `image of task ${id}`) : undefined;
            if (key) { await claimValue(key, runId); assert.equal((await valuesOf(runId)).length, 1, "the store holds the old image"); }
            Object.assign(storedRow(runId, id), key ? { imageKey: key } : { image: picture });
            await restart(runId);
            const row = storedRow(runId, id);
            assert.deepEqual([row.image, row.imageKey, row.imageRefused, row.text], [undefined, undefined, why, `drew it ${leftOut(why)}`]);
            if (key) await until(async () => !(await valuesOf(runId)).length, "the stored image is released");
            await restart(runId);
            assert.deepEqual(handed(runId).map(([t, p, w]) => [t.endsWith(`: drew it ${leftOut(why)}]`), p, w]), [[true, undefined, why]]);
        } finally { await over(runId); }
    });
}

test("control: a PNG of exactly the cap is handed over whole, awaited or read by the next turn, and nothing is said", T, async () => {
    const runId = newRun();
    try {
        const png = image(CAP);
        const a = await ended(runId, { image: png });
        const got = await taskAction(runId, { op: "await", id: a, timeout_ms: 1_000 });
        assert.ok(got.image === png); assert.equal(got.content.includes("You were not given it"), false);
        await ended(runId, { image: png });
        const [[text, picture, why]] = handed(runId);
        assert.ok(picture === png); assert.deepEqual([text.includes("You were not given it"), why], [false, undefined]);
    } finally { await over(runId); }
});

test("a live turn reads the sentence and never the picture, and its event says why; control: a PNG goes to both", T, async () => {
    const said = [], ids = [];
    const pictures = [SVG(), image(200)];
    const { bg } = await runOn("userScripts", pictures.concat("end").map((_, i) => ({ name: "exec", script: () => `${i} + 1`, world: "isolated" })), {
        fetches: [], ticks: 8000,
        onEvent: (e) => { if (e.kind === "agent-task-say") said.push(JSON.parse(JSON.stringify(e))); },
        between: async (i, { bg }) => {
            if (i >= pictures.length) return;
            const hash = bg.context.__mlRunStateForTest().controllers[0];
            const t = bg.context.__mlDetachTaskForTest(hash, "ml.sh");
            ids.push(t.id);
            t.finish({ text: "drew it", image: pictures[i] });
            await until(() => bg.sessionStore[`ml_tasks:${hash}`]?.find((r) => r.id === t.id)?.status === "done", "the task ended");
        },
    });
    const sent = JSON.stringify(bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1).body.messages);
    assert.deepEqual([sent.includes(leftOut("type")), sent.includes(pictures[0]), sent.includes(pictures[1])], [true, false, true]);
    assert.deepEqual(said.map((e) => [e.task, e.image, e.imageRefused]), [[ids[0], undefined, "type"], [ids[1], pictures[1], undefined]]);
});
