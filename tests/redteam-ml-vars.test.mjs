// redteam-ml-vars.test.mjs — what a hostile page, another run, a registered secret and a declined or stopped script must
// NOT get from `ml.vars` (src/sw/sw-ml-vars.ts, src/sw/exec-routing.ts, src/python/cell-vars.ts, src/pointers/vars-store.ts;
// docs/spec/ONE_EXECUTOR.md, section 4). A script naming `ml.vars` is never given the page's world, no main-world
// fallback included; a registered secret never comes back through a value, a pipe, bytes, a table, a listing or a sentence;
// one run's names are neither read nor changed nor dropped by another; a script put to the person and declined keeps
// nothing; the run's 256 names and 64 MiB hold in a loop, across two scripts of one session and through churn; a run a
// page built and a site loop have no `ml.vars` member at all; a name guessed from another run is refused in the same
// bytes as one that never existed.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { ValueStore, ValueMissing } from "../src/pointers/value-store.ts";
import { VARS_NAMES, VARS_RUN_BYTES, VarsStore } from "../src/pointers/vars-store.ts";
import { VarsBuffer, changesSaid, commitVars, varsDelete, varsGet, varsKeys, varsSet } from "../src/sw/sw-ml-vars.ts";
import { execNames, routeExec, surveyMayEnterPage } from "../src/sw/exec-routing.ts";
import { CellVars } from "../src/python/cell-vars.ts";
import { runOn } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");

// The wire door reads `chrome` and `indexedDB`: one mock for this file (the same as tests/ml-vars-wire.test.mjs). The
// direct rows build their own store, and runOn's vm contexts pass their own `indexedDB`.
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
globalThis.indexedDB = new IDBFactory();
await import("../src/sw/sw-asks.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");
const { varsStore } = await import("../src/sw/sw-values.ts");
const { bgRuns, isWorkerRun, runControllers, runInboxes, workerRunsStarting } = await import("../src/sw/sw-runs.ts");

const SECRET = "hunter2-hunter2", FAKE = "RDCTabcdefghijk";
const FORMS = [{ name: "token", index: 0, find: SECRET, fake: FAKE }];
const make = () => {
    let now = 3_600_000;
    const values = new ValueStore({ idb: new IDBFactory(), budgetBytes: () => 1e12, now: () => now });
    const store = new VarsStore(values, () => now);
    return { values, store, call: (o = {}) => ({ store, run: "r1", forms: [], ...o }) };
};
const json = (v) => ({ kind: "json", text: JSON.stringify(v) });
const says = (code, message) => (e) => { assert.equal(e.message, message); assert.equal(e.code, code); return true; };
const arrow = (cols) => { const u = tableToIPC(tableFromArrays(cols), "stream"); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); };
const RUN_T = { timeout: 60000 };
const valueOf = (r) => JSON.parse(r.split("\n\n(Ran in")[0]);

/** The var rows the run holds in `values`' database, and how many blobs the whole database keeps. */
const heldBy = async (values, run) => {
    const db = await values.open();
    const tx = db.transaction(["rows", "blobs"]);
    const all = await new Promise((res, rej) => { const r = tx.objectStore("rows").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const blobs = await new Promise((res, rej) => { const r = tx.objectStore("blobs").count(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return { rows: all.filter((r) => r.vars && r.sessions.includes(run)).length, blobs };
};

// --- the route: ml.vars is never the page's world ---

test("RED TEAM: every spelling of ml.vars is forced out of the page's world, and no missing isolation falls back to it", () => {
    const spellings = ["return ml.vars.keys()", "return ml . vars.keys()", 'await ml\n\t.vars.get("a")', "const v = ml.vars; return v.keys()"];
    for (const js of spellings) {
        assert.equal(execNames(js).vars, true, js);
        assert.equal(surveyMayEnterPage(js, true), false, `a survey naming ml.vars may enter the page's world: ${js}`);
        for (const iso of [{ userScripts: true, cdp: false }, { userScripts: false, cdp: true }]) {
            const r = routeExec(js, true, iso);
            assert.deepEqual([r.where, r.reason], ["isolated", "vars"], js);
        }
        const page = routeExec(js, true, { userScripts: true, cdp: true }, { world: "page" });
        assert.deepEqual([page.where, page.reason], ["refused", "vars"], `world "page" was granted to: ${js}`);
        const none = routeExec(js, true, { userScripts: false, cdp: false });
        assert.deepEqual([none.where, none.reason], ["refused", "vars"], `with no isolated world a script naming ml.vars ran: ${js}`);
        assert.match(none.result, /uses the run's values through ml\.vars, which only an isolated world is given/);
        const unapproved = routeExec(js, false, { userScripts: true, cdp: true });
        assert.deepEqual([unapproved.where, unapproved.reason], ["isolated", "unapproved-page"], `an unapproved page's script naming ml.vars left the page's main world: ${js}`);
        const unapprovedNone = routeExec(js, false, { userScripts: false, cdp: false });
        assert.deepEqual([unapprovedNone.where, unapprovedNone.reason], ["refused", "unapproved-page"], js);
    }
});

test("RED TEAM: ml.vars wins over a pointer (no main-world fallback) and over ml.dynamicTools, and never gets the page's world", () => {
    const both = "return (await ml.vars.keys()).length + @tool:probe.length";
    const no = routeExec(both, true, { userScripts: false, cdp: false });
    assert.equal(no.where, "refused", "ml.vars + a pointer fell back to the page's main world");
    assert.equal(no.reason, "vars");
    assert.equal(no.note, undefined, "the pointer fallback note was given to a script naming ml.vars");
    for (const iso of [{ userScripts: true, cdp: false }, { userScripts: false, cdp: true }]) {
        const r = routeExec(both, true, iso);
        assert.deepEqual([r.where, r.reason], ["isolated", "vars"], "a pointer took the route from ml.vars");
    }
    const dyn = 'await ml.vars.set("a", 1); return ml.dynamicTools.srv.search({ q: "x" })';
    assert.equal(execNames(dyn).vars, true);
    for (const iso of [{ userScripts: true, cdp: false }, { userScripts: false, cdp: true }]) {
        const r = routeExec(dyn, true, iso, { surface: true });
        assert.deepEqual([r.where, r.reason], ["isolated", "vars"], "ml.dynamicTools took the route from ml.vars");
    }
    const none = routeExec(dyn, true, { userScripts: false, cdp: false }, { surface: true });
    assert.deepEqual([none.where, none.reason], ["refused", "vars"], "with no isolated world ml.vars + ml.dynamicTools ran");
    assert.equal(surveyMayEnterPage(dyn, true), false, "a survey naming ml.vars and ml.dynamicTools may enter the page");
});

test("RED TEAM: a survey naming ml.vars runs on the worker and the page is asked to evaluate nothing", RUN_T, async () => {
    const r = await runOn("readonly", [() => 'await ml.vars.set("x", 1); return await ml.vars.keys();'], { fetches: [], configExtra: { autoApproveReadonly: true } });
    const tries = r.bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload.readonlyTry);
    assert.deepEqual(tries, [], "the page was asked to evaluate a script naming ml.vars");
    assert.deepEqual(r.log.filter((e) => e.kind === "readonly-page"), [], "the run log says the page surveyed a script naming ml.vars");
    assert.deepEqual(valueOf(r.results[0]), ["x"]);
});

test("RED TEAM: a script put to the person for ml.dynamicTools keeps nothing when declined, and its ml.vars changes wait for the end", RUN_T, async () => {
    let cards = 0;
    const r = await runOn("userScripts", [
        "await ml.vars.set(\"first\", 1); return 1;",
        "await ml.vars.set(\"no\", 2); return typeof ml.dynamicTools;",
        "return await ml.vars.keys();",
        "const had = await ml.vars.keys(); await ml.vars.set(\"yes\", had.length); localStorage.getItem(\"x\"); return had;",
        "return [await ml.vars.keys(), await ml.vars.get(\"yes\")];",
    ].map((s) => () => s), { fetches: [], configExtra: { autoApproveReadonly: true, functionSurface: true }, onApproval: () => { cards++; return cards > 1; } });
    assert.equal(cards, 2, "neither the declined nor the approved script was put to the person");
    assert.deepEqual(valueOf(r.results[2]), ["first"], "the declined script's ml.vars.set was kept");
    assert.deepEqual(valueOf(r.results[4]), [["first", "yes"], 1], "the approved run did not keep its change once");
    assert.deepEqual(r.log.filter((e) => e.kind === "readonly-page"), [], "the page surveyed a script naming ml.vars");
    const tries = r.bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload.readonlyTry);
    assert.deepEqual(tries, [], "the page was asked to evaluate a script naming ml.vars");
});

// --- a registered secret through ml.vars ---

test("RED TEAM: a registered secret never comes back through ml.vars: not in a value, a pipe, bytes, a listing or a sentence", async () => {
    const s = make(), before = s.call(), after = s.call({ forms: FORMS });
    await varsSet(before, `k-${SECRET}`, json({ [SECRET]: SECRET, list: [SECRET, `x ${SECRET}`], nested: { [`n-${SECRET}`]: { [SECRET]: 1 } } }));
    await varsSet(before, "obj", json({ a: SECRET, [SECRET]: { b: SECRET } }));
    await varsSet(before, "b", { kind: "bytes", bytes: new TextEncoder().encode(`pre ${SECRET} post`) });
    await varsSet(before, "clash", json({ [SECRET]: { [SECRET]: 1, [FAKE]: 2 } }));
    const keys = await varsKeys(after);
    assert.deepEqual(keys, ["b", "clash", `k-${FAKE}`, "obj"].sort(), "the listing is not the shown forms alone");
    assert.ok(!JSON.stringify(keys).includes(SECRET), "the listing held the secret");
    for (const name of [`k-${SECRET}`, `k-${FAKE}`]) {
        const got = await varsGet(after, name);
        assert.deepEqual(got, { [FAKE]: FAKE, list: [FAKE, `x ${FAKE}`], nested: { [`n-${FAKE}`]: { [FAKE]: 1 } } });
        assert.ok(!JSON.stringify(got).includes(SECRET), "a value read through ml.vars held the secret");
    }
    assert.equal(await varsGet(after, "obj", `grep -c ${SECRET}`), "0", "a pipe searched the stored text before faking");
    assert.equal(await varsGet(after, "obj", `grep -c ${FAKE}`), "1", "positive control: a pipe searched the faked text");
    const bytes = await varsGet(after, "b");
    assert.ok(bytes instanceof Uint8Array);
    assert.equal(new TextDecoder().decode(bytes), `pre ${FAKE} post`);
    await assert.rejects(varsGet(after, `nope-${SECRET}`), (e) => {
        assert.equal(e.code, "NotFound");
        assert.ok(!e.message.includes(SECRET), e.message);
        assert.match(e.message, /nope-RDCT/);
        return true;
    });
    await assert.rejects(varsGet(after, "clash"), (e) => {
        assert.equal(e.code, "Failed");
        assert.ok(!e.message.includes(SECRET), e.message);
        assert.match(e.message, /two keys at \.RDCT/);
        return true;
    });
    assert.equal(changesSaid({ changes: new Map([[`k-${SECRET}`, { op: "set" }]]) }, FORMS), `set "k-${FAKE}"`);
    assert.equal(changesSaid({ changes: new Map([[`k-${SECRET}`, { op: "set" }], [`d-${SECRET}`, { op: "delete" }]]) }, null), "1 name set, 1 deleted");
});

// --- a cell: a table, a lost worker ---

test("RED TEAM: a cell's table is faked or refused, and neither its bytes nor its sentence carries a registered secret", async () => {
    const { store } = make();
    const cell = new CellVars({ store: () => store, forms: async () => FORMS }, "r1", "c1", true);
    const tableKey = await store.stage("r1", new Blob([arrow({ a: [`x ${SECRET}`, SECRET] })]), "table");
    const got = await cell.getTable({ seq: 1, table: { key: tableKey, name: '"t"' } });
    assert.ok(got.buffer, JSON.stringify(got.answer));
    const t = tableFromIPC(new Uint8Array(got.buffer));
    assert.deepEqual([...t.getChild("a")], [`x ${FAKE}`, FAKE], "the cell's table was not faked");
    assert.ok(!Buffer.from(got.buffer).includes(SECRET), "the cell's table bytes still hold the secret");
    const namedKey = await store.stage("r1", new Blob([arrow({ [`c-${SECRET}`]: [1] })]), "table");
    const refused = await cell.getTable({ seq: 2, table: { key: namedKey, name: '"n"' } });
    assert.equal(refused.answer?.error?.code, "Failed", "a column named with the secret was read");
    assert.ok(!refused.answer.error.message.includes(SECRET), refused.answer.error.message);
    assert.ok(refused.answer.error.message.includes(FAKE), refused.answer.error.message);
    assert.equal(refused.buffer, undefined, "the refused table's bytes were handed to the cell");
});

test("RED TEAM: a cell's restart sentence names only shown forms or counts, and an errored or committed change is not said as lost", async () => {
    const { store } = make();
    const okAns = { seq: 1, value: null };
    const cell = new CellVars({ store: () => store, forms: async () => FORMS }, "r1", "commit-1", true);
    cell.heard("vars.set", `e-${SECRET}`, { seq: 0, error: { code: "TooLarge", message: "no" } });
    assert.equal(await cell.lost(), "", "an errored set was said as lost");
    cell.heard("vars.set", `k-${SECRET}`, okAns);
    cell.heard("vars.delete", `d-${SECRET}`, okAns);
    const said = await cell.lost();
    assert.equal(said, `The extension's worker restarted while this cell ran, so these changes to ml.vars were not kept: set "k-${FAKE}", delete "d-${FAKE}". Run them again.`);
    assert.equal(await cell.lost(), "", "the sentence was said twice");
    const noForms = new CellVars({ store: () => store, forms: async () => null }, "r1", "commit-2", true);
    noForms.heard("vars.set", `k-${SECRET}`, okAns);
    assert.equal(await noForms.lost(), "The extension's worker restarted while this cell ran, so these changes to ml.vars were not kept: 1 name set. Run them again.");
    const key = await store.stage("r1", new Blob(["1"]), "json");
    await store.applyOps("r1", [{ op: "set", name: "landed", key, kind: "json" }], "commit-3");
    const landed = new CellVars({ store: () => store, forms: async () => FORMS }, "r1", "commit-3", true);
    landed.heard("vars.set", "landed", okAns);
    assert.equal(await landed.lost(), "", "a commit that landed was said as lost");
});

// --- one run's values are not another run's ---

test("RED TEAM: another run's ml.vars cannot be read, overwritten, deleted, committed or dropped", async () => {
    const { store, call } = make();
    const r1 = call({ run: "run-a", forms: [] }), r2 = call({ run: "run-b", forms: [] });
    await varsSet(r1, "secretish", json("a's own"));
    assert.deepEqual(await varsKeys(r2), [], "run B listed run A's names");
    await assert.rejects(varsGet(r2, "secretish"), says("NotFound", 'ml.vars has no "secretish" in this session. Nothing has been set.'));
    await varsSet(r2, "secretish", json("b's own"));
    await varsDelete(r2, "secretish");
    assert.equal(await varsGet(r1, "secretish"), "a's own", "run B changed or deleted run A's name");
    assert.deepEqual(await varsKeys(r2), []);
    const key = await store.stage("run-a", new Blob(["1"]), "json");
    await assert.rejects(store.applyOps("run-b", [{ op: "set", name: "stolen", key, kind: "json" }], "id-b"), (e) => e instanceof ValueMissing);
    assert.deepEqual(await varsKeys(r2), [], "a staged row of run A was named in run B");
    await store.drop("run-b", [key]);
    await store.applyOps("run-a", [{ op: "set", name: "mine", key, kind: "json" }], "id-a");
    assert.equal(await varsGet(r1, "mine"), 1, "run B's drop deleted run A's staged row");
});

// --- the run's limits hold against a hostile script ---

test("RED TEAM: the 256-name limit holds in a loop, across two scripts of one session and through set-then-delete churn", async () => {
    const { values, store, call } = make();
    const tooMany = (wanted) => `ml.vars would hold ${wanted} names in this session, past the ${VARS_NAMES} it may. Nothing was set. Delete a name first.`;

    // A hostile loop past the limit: exactly 256 names stay, the 257th is refused, and nothing is left staged.
    const c1 = call({ run: "names-loop", forms: [] });
    const refused = [];
    for (let i = 0; i < 300; i++) await varsSet(c1, `n${i}`, json(i)).catch((e) => refused.push(e));
    assert.equal(refused.length, 44, "the loop past 256 names was not refused");
    for (const e of refused) {
        assert.equal(e.code, "TooLarge");
        assert.equal(e.message, tooMany(257), e.message);
    }
    const looped = await varsKeys(c1);
    assert.equal(looped.length, VARS_NAMES, "the loop held more names than the run may");
    assert.ok(looped.includes("n255") && !looped.includes("n256"), "the refused 257th name is listed");
    assert.equal((await store.list("names-loop")).names.length, VARS_NAMES);
    assert.equal((await heldBy(values, "names-loop")).rows, VARS_NAMES, "refused sets left staged rows behind");

    // Two scripts (buffers) of one session, opened before either commits: each holds 200 names, under the limit alone;
    // the first commit keeps its 200 and the second commit is refused whole.
    const b1 = new VarsBuffer(), b2 = new VarsBuffer();
    const s1 = call({ run: "names-race", forms: [], buffer: b1 }), s2 = call({ run: "names-race", forms: [], buffer: b2 });
    for (let i = 0; i < 200; i++) await varsSet(s1, `a${i}`, json(i));
    for (let i = 0; i < 200; i++) await varsSet(s2, `b${i}`, json(i));
    assert.deepEqual([b1.changes.size, b2.changes.size], [200, 200], "a buffer of 200 names was refused before any commit");
    await commitVars(call({ run: "names-race", forms: [] }), b1);
    await assert.rejects(commitVars(call({ run: "names-race", forms: [] }), b2), (e) => {
        assert.equal(e.code, "TooLarge");
        assert.equal(e.message, tooMany(400), e.message);
        return true;
    });
    const raced = await varsKeys(call({ run: "names-race", forms: [] }));
    assert.deepEqual(raced, Array.from({ length: 200 }, (_, i) => `a${i}`).sort(), "the refused second script changed the session's names");
    assert.equal(b2.changes.size, 0, "the refused buffer kept its changes");
    assert.equal((await heldBy(values, "names-race")).rows, 200, "the refused commit left its staged rows behind");

    // A session already holding 256: a second script's 257th is refused in its buffer; deleting one in the same buffer
    // makes room, and its commit lands as the 256-name session.
    const fullRun = call({ run: "names-full", forms: [] });
    for (let i = 0; i < VARS_NAMES; i++) await varsSet(fullRun, `f${i}`, json(i));
    const b3 = new VarsBuffer(), s3 = call({ run: "names-full", forms: [], buffer: b3 });
    await assert.rejects(varsSet(s3, "extra", json(1)), (e) => { assert.equal(e.code, "TooLarge"); assert.equal(e.message, tooMany(257)); return true; });
    assert.equal(b3.changes.size, 0, "the refused set changed the buffer");
    await varsSet(s3, "f0", json(0));
    await varsDelete(s3, "f0");
    await varsSet(s3, "extra", json(1));
    await commitVars(call({ run: "names-full", forms: [] }), b3);
    const fullKeys = await varsKeys(call({ run: "names-full", forms: [] }));
    assert.equal(fullKeys.length, VARS_NAMES);
    assert.ok(fullKeys.includes("extra") && !fullKeys.includes("f0"), "delete-then-set in the buffer did not swap the name");

    // Set-then-delete churn: 300 names cycled through a run leave no names, no rows and no bytes.
    const churn = call({ run: "names-churn", forms: [] }), before = (await heldBy(values, "names-churn")).blobs;
    for (let i = 0; i < 300; i++) { await varsSet(churn, `c${i}`, json(i)); await varsDelete(churn, `c${i}`); }
    assert.deepEqual(await varsKeys(churn), [], "churn left names behind");
    assert.deepEqual(await heldBy(values, "names-churn"), { rows: 0, blobs: before }, "churn left rows or bytes behind");
});

test("RED TEAM: the 64 MiB limit holds at its exact edge, across two scripts of one session and through set-then-delete churn", async () => {
    const { values, store, call } = make();
    const BIG = 8 * 1024 * 1024;
    const tooMany = (wanted) => `ml.vars would hold ${wanted.toLocaleString("en-US")} bytes in this session, past the ${VARS_RUN_BYTES.toLocaleString("en-US")} it may. Nothing was set. Delete a name first.`;
    const put = async (run, name) => {
        const key = await store.stage(run, new Blob([new Uint8Array(BIG)]), "table");
        await varsSet(call({ run, forms: [] }), name, { kind: "table", key, bytes: BIG });
    };
    const total = async (run) => (await store.list(run)).names.reduce((a, n) => a + n.bytes, 0);

    // Exactly the cap (8 x 8 MiB) is kept; one more is refused and its staged row is let go.
    for (let i = 0; i < 8; i++) await put("bytes-edge", `m${i}`);
    assert.equal((await store.list("bytes-edge")).names.length, 8);
    assert.equal(await total("bytes-edge"), VARS_RUN_BYTES, "exactly 64 MiB was not kept");
    const over = await store.stage("bytes-edge", new Blob([new Uint8Array(BIG)]), "table");
    await assert.rejects(varsSet(call({ run: "bytes-edge", forms: [] }), "m8", { kind: "table", key: over, bytes: BIG }), (e) => {
        assert.equal(e.code, "TooLarge");
        assert.equal(e.message, tooMany(9 * BIG), e.message);
        return true;
    });
    assert.equal((await store.list("bytes-edge")).names.length, 8, "a value past 64 MiB was kept");
    assert.equal((await heldBy(values, "bytes-edge")).rows, 8, "the refused set left its staged row behind");

    // Deleting a name frees its bytes for the next one.
    await varsDelete(call({ run: "bytes-edge", forms: [] }), "m0");
    assert.equal((await store.list("bytes-edge")).names.length, 7);
    await put("bytes-edge", "m8");
    assert.equal((await store.list("bytes-edge")).names.length, 8);
    assert.equal(await total("bytes-edge"), VARS_RUN_BYTES, "deleting a name did not free its bytes");

    // Two scripts of one session, 40 MiB and 32 MiB (both under the cap alone): the second commit past the cap is refused whole.
    const st = "bytes-race", b1 = new VarsBuffer(), b2 = new VarsBuffer();
    const buf = (buffer) => call({ run: st, forms: [], buffer });
    for (let i = 0; i < 5; i++) { const key = await store.stage(st, new Blob([new Uint8Array(BIG)]), "table"); await varsSet(buf(b1), `a${i}`, { kind: "table", key, bytes: BIG }); }
    for (let i = 0; i < 4; i++) { const key = await store.stage(st, new Blob([new Uint8Array(BIG)]), "table"); await varsSet(buf(b2), `b${i}`, { kind: "table", key, bytes: BIG }); }
    assert.deepEqual([b1.changes.size, b2.changes.size], [5, 4], "a buffer under 64 MiB was refused before any commit");
    await commitVars(call({ run: st, forms: [] }), b1);
    await assert.rejects(commitVars(call({ run: st, forms: [] }), b2), (e) => {
        assert.equal(e.code, "TooLarge");
        assert.equal(e.message, tooMany(9 * BIG), e.message);
        return true;
    });
    assert.deepEqual(await varsKeys(call({ run: st, forms: [] })), ["a0", "a1", "a2", "a3", "a4"], "the refused second script changed the session's names");
    assert.equal((await heldBy(values, st)).rows, 5, "the refused commit left its staged rows behind");

    // Set-then-delete churn: 10 x 8 MiB cycled through one name (80 MiB, past the cap in all) leaves no row and no blob.
    const ch = "bytes-churn", before = (await heldBy(values, ch)).blobs;
    for (let i = 0; i < 10; i++) { await put(ch, "churn"); await varsDelete(call({ run: ch, forms: [] }), "churn"); }
    assert.deepEqual(await varsKeys(call({ run: ch, forms: [] })), [], "churn left a name behind");
    assert.deepEqual(await heldBy(values, ch), { rows: 0, blobs: before }, "churn left rows or bytes behind");
});

// --- a page's run, a site loop: no ml.vars at all ---

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html", origin: "chrome-extension://test" };
let wireSeq = 0;
const wireCall = (runId, c, name, ...args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: c.handle, run: runId, seq: ++wireSeq, call: `vars.${name}`, args }, OFFSCREEN, res));

test("RED TEAM: a run a page built and a site loop get no ml.vars member on the wire, whatever realm or buffer they come with", async () => {
    const pageRun = "page-built-vars-1";
    // A page's START_RUN is hosted by the worker with no `builtBy: "worker"` (the page's payload is stripped of it).
    bgRuns.set(pageRun, { p: { runId: pageRun, messages: [] }, tabId: 1, messages: [] });
    const loopRun = "site-loop-vars-1";   // the page's own in-page loop: a run the worker never built
    const worker = "worker-vars-1";
    runInboxes.set(worker, { tabId: 1, queue: [] });
    runControllers.set(worker, new AbortController());
    workerRunsStarting.add(worker);
    try {
        assert.deepEqual([isWorkerRun(pageRun), isWorkerRun(loopRun), isWorkerRun(worker)], [false, false, true]);
        // Positive control: a run the worker built has the members, in both realms.
        for (const over of [{}, { realm: "readonly", vars: new VarsBuffer() }]) {
            const c = openWireClient({ from: { kind: "offscreen" }, run: worker, realm: "full", ...over });
            try { assert.deepEqual((await wireCall(worker, c, "keys")).value, []); } finally { c.close(); }
        }
        for (const runId of [pageRun, loopRun]) {
            for (const over of [{}, { vars: new VarsBuffer() }, { realm: "readonly" }, { realm: "readonly", vars: new VarsBuffer() }]) {
                const c = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", ...over });
                try {
                    for (const [name, ...args] of [["keys"], ["get", "a"], ["set", "a", 1], ["delete", "a"]]) {
                        const a = await wireCall(runId, c, name, ...args);
                        assert.equal(a.error?.code, "Absent", `${runId} ${name} ${JSON.stringify(over)}: ${JSON.stringify(a)}`);
                        assert.match(a.error.message, new RegExp(`^ml\\.vars\\.${name} is not available here`));
                        const have = a.error.message.split("this code has ")[1] ?? "";
                        assert.doesNotMatch(have, /\bvars\b/, `${runId}'s refusal lists ml.vars as a member: ${a.error.message}`);
                    }
                } finally { c.close(); }
            }
            assert.deepEqual((await varsStore().list(runId)).names, [], `${runId} left a name in the worker's store`);
        }
        // A page-built client naming a worker-built run in the request is refused, never lent that run's values.
        const pc = openWireClient({ from: { kind: "offscreen" }, run: pageRun, realm: "full" });
        try { assert.equal((await wireCall(worker, pc, "keys")).error?.code, "Refused"); } finally { pc.close(); }
    } finally {
        workerRunsStarting.delete(worker);
    }
});

test("RED TEAM: an isolated world is never given ml.vars unless the worker bound it, and the channel refuses it unbound", async () => {
    const { isolatedWrapper } = await import("../src/sw/sw-isolated-exec.ts");
    const { isoServer, ISO_REFUSED } = await import("../src/sw/iso-channel.ts");
    const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
    const asked = [];
    const ctx = vm.createContext({ console: QUIET, __ask: async (req) => { asked.push(req); return { ok: null }; } });
    const out = await vm.runInContext(isolatedWrapper(`{ try { await ml.vars.keys(); return ["ran"]; } catch (e) { return [e.message]; } }`, { reads: [] }, "N1", "", "__ask"), ctx);
    const v = JSON.parse(out.v);
    assert.match(v[0], /^ml\.vars is not available in this exec/, "an unbound isolated world ran ml.vars");
    assert.equal(asked.length, 0, "an unbound isolated world asked the worker for ml.vars");
    const DEPS = { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }) };
    assert.deepEqual(await isoServer("page-run", [], DEPS)({ op: "vars", call: "keys", args: [] }), { error: ISO_REFUSED.noVars }, "the channel served vars with no binding");
});

const SITE = { id: 7, url: "https://site.example/page", title: "Site" };
const OLD_CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", cdp: false };
/** A run the PAGE built (START_RUN from the site) whose model sends each call in `calls` to the page's own exec tool. */
async function pageBuiltRun(calls, { autoRO = false } = {}) {
    let n = 0, bg, approvals = 0;
    const isolatedExecs = [];
    const ctx = vm.createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, document: { title: "Site" } });
    vm.runInContext("globalThis.window = globalThis", ctx);
    bg = loadBackground({
        config: { ...OLD_CONFIG, autoApproveReadonly: autoRO }, openTabs: [SITE],
        userScripts: { available: true, execute: async () => { isolatedExecs.push(1); return null; } },
        local: { ml_site_always: ["https://site.example"] },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const c = calls[n++];
            return c === undefined
                ? jsonResponse({ choices: [{ message: { content: "done" } }] })
                : jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "exec", arguments: JSON.stringify(c) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) { approvals++; void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }); }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck) return {};
            if (msg.payload.readonlyTry) return { readonly: true, result: "value: \"SURVEYED IN THE PAGE\"" };
            return { result: "value: \"FROM THE PAGE\"" };
        },
    });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    const hash = runIdOf("pagerun-vars-1");
    const sender = { tab: { id: 7, url: SITE.url }, url: SITE.url, origin: new URL(SITE.url).origin, frameId: 0 };
    const tools = [{ name: "exec", description: "exec", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] }];
    void bg.send({ type: "START_RUN", payload: { runId: hash, task: "calls", systemPrompt: "sys", tools, model: "m", think: null, maxSteps: 20, surface: "off", autoApproveReadonly: autoRO,
        rebuild: { toolNames: ["exec"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, sender);
    for (let i = 0; i < 400 && n <= calls.length; i++) await new Promise((r) => setTimeout(r, 0));
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
    const execMsgs = bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload.name === "exec").map(([, m]) => JSON.parse(JSON.stringify(m.payload)));
    const ran = execMsgs.filter((p) => !p.renderOnly && !p.precheck && !p.readonlyTry);
    const tries = execMsgs.filter((p) => p.readonlyTry);
    const results = bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1).body.messages.filter((m) => m.role === "tool").map((m) => m.content);
    const log = JSON.parse(JSON.stringify((await bg.context.__mlRunLog.all()).filter((r) => r.run === hash && r.subsystem === "routing")));
    return {
        approvals, ran, tries, results, isolatedExecs,
        execLog: log.filter((r) => /^exec-/.test(r.kind)).map((r) => [r.kind, r.reason]),
        roLog: log.filter((r) => /^readonly-/.test(r.kind)).map((r) => [r.kind, r.reason]),
    };
}

test("RED TEAM: a run the page built is never bound ml.vars: its exec runs in the page's world, its survey keeps the page leg, and no isolated world executes", RUN_T, async () => {
    const js = "return await ml.vars.keys()";
    const approved = await pageBuiltRun([{ js }], { autoRO: false });
    assert.equal(approved.approvals, 1, "the approved exec never reached the gate");
    assert.equal(approved.ran.length, 1, "the approved exec was not run in the page's world");
    assert.deepEqual(approved.execLog, [], "a page-built run's exec was routed");
    assert.deepEqual(approved.isolatedExecs, [], "a page-built run's exec reached an isolated world");
    assert.match(approved.results[0], /FROM THE PAGE/);
    const survey = await pageBuiltRun([{ js }], { autoRO: true });
    assert.equal(survey.approvals, 0);
    assert.equal(survey.tries.length, 1, "the survey was not sent to the page");
    assert.deepEqual(survey.roLog, [["readonly-page", "reads-page"]], "a page-built run's survey of ml.vars ran in the worker");
    assert.deepEqual(survey.isolatedExecs, [], "a page-built run's survey reached an isolated world");
    assert.deepEqual(survey.execLog, []);
});

// --- a guessed name resolves to nothing, as one that never existed ---

test("RED TEAM: a name guessed from another session resolves to nothing and is refused in the same bytes as a name that never existed", async () => {
    const { store, call } = make();
    const a = call({ run: "guess-a", forms: [] }), b = call({ run: "guess-b", forms: [] }), c = call({ run: "guess-c", forms: [] });
    await varsSet(a, "hunter-guess", json("a's"));
    const refusal = async (caller, name, pipe) => {
        try { await varsGet(caller, name, pipe); assert.fail(`run ${caller.run} read ${name}`); }
        catch (e) { return { code: e.code, message: e.message }; }
    };
    // Run B guesses run A's name; run C never had such a name anywhere. The refusals are the same bytes.
    const guessed = await refusal(b, "hunter-guess"), never = await refusal(c, "hunter-guess");
    assert.deepEqual(guessed, { code: "NotFound", message: 'ml.vars has no "hunter-guess" in this session. Nothing has been set.' });
    assert.equal(JSON.stringify(guessed), JSON.stringify(never), "a guessed name's refusal differs from a never-existing name's");
    for (const pipe of ["head 1", "grep hunter-guess"]) assert.deepEqual(await refusal(b, "hunter-guess", pipe), await refusal(c, "hunter-guess", pipe), "a pipe changed the refusal");
    assert.deepEqual(await varsKeys(b), [], "run B listed a name only run A has");
    // Same with each run holding a name of its own: the refusal lists only the caller's own names.
    const d = call({ run: "guess-d", forms: [] }), e = call({ run: "guess-e", forms: [] });
    await varsSet(d, "own", json(1)); await varsSet(e, "own", json(2));
    const inD = await refusal(d, "hunter-guess"), inE = await refusal(e, "hunter-guess");
    assert.deepEqual(inD, { code: "NotFound", message: 'ml.vars has no "hunter-guess" in this session. It has: "own".' });
    assert.equal(JSON.stringify(inD), JSON.stringify(inE));
    assert.deepEqual(await varsKeys(d), ["own"]);
    // A guessed name is not a handle: deleting or setting it in B changes nothing in A, and A still reads its own value.
    await varsDelete(b, "hunter-guess");
    await varsSet(b, "hunter-guess", json("b's"));
    assert.equal(await varsGet(a, "hunter-guess"), "a's", "run B's guess changed run A's value");
    assert.deepEqual(await varsKeys(a), ["hunter-guess"]);
});
