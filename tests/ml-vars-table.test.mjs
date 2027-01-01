// ml-vars-table.test.mjs — a DataFrame kept in `ml.vars` (docs/spec/ONE_EXECUTOR.md, section 4): the offscreen document's relay
// of its bytes (cell-vars.ts), and what the worker and a script see of it.

// The Python side, on a real interpreter, is ml-vars-readonly-python.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { tableFromArrays, tableFromIPC, tableToIPC } from "apache-arrow";
import { runOn } from "./isolated-harness.mjs";
import { wireCall } from "./ml-wire-harness.mjs";
const { ValueStore } = await import("../src/pointers/value-store.ts");
const { VarsStore, VARS_RUN_BYTES } = await import("../src/pointers/vars-store.ts");
const { CellVars } = await import("../src/python/cell-vars.ts");
const { WIRE_UNKNOWN_CLIENT } = await import("../src/sw/ml-wire-serve.ts");
const { VAR_TABLES_WAITING } = await import("../src/sw/sw-ml-vars.ts");

const HT = { timeout: 30000 };
const arrow = (cols) => { const u = tableToIPC(tableFromArrays(cols), "stream"); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); };
const storeOver = (idb = new IDBFactory()) => { const values = new ValueStore({ idb, budgetBytes: () => 1e12 }); return { values, vars: new VarsStore(values) }; };
const rows = async (values) => { const db = await values.open(); return new Promise((res) => { const r = db.transaction("rows").objectStore("rows").count(); r.onsuccess = () => res(r.result); }); };
const relay = (over = {}) => {
    const s = storeOver();
    return { ...s, cell: new CellVars({ store: () => s.vars, forms: async () => over.forms === undefined ? [] : over.forms }, "r1", "handle", over.waits ?? true) };
};
const ok = (seq) => ({ seq, value: null });

// --- the relay: a table's bytes in ---

test("a table is stored for the cell's run before the call, and its row is deleted when the call is refused or lost", async () => {
    const { cell, values, vars } = relay();
    let sent;
    await cell.setTable(1, arrow({ a: [1] }), async (t) => { sent = t; assert.equal(await rows(values), 1); return ok(1); });
    assert.deepEqual((await vars.read({ key: sent.key })).size, sent.bytes);
    await cell.setTable(2, arrow({ a: [2] }), async () => ({ seq: 2, error: { code: "Refused", message: "no" } }));
    assert.equal(await rows(values), 1);
    await assert.rejects(cell.setTable(3, arrow({ a: [3] }), async () => { throw new Error("gone"); }));
    assert.equal(await rows(values), 1);
});

test("an answer lost after the set landed deletes nothing: a name holds the row", async () => {
    const { cell, vars } = relay();
    await assert.rejects(cell.setTable(1, arrow({ a: [1] }), async ({ key }) => { await vars.applyOps("r1", [{ op: "set", name: "t", key, kind: "table" }], "c"); throw new Error("gone"); }));
    assert.equal((await vars.list("r1")).names[0].held, true);
});

test("bytes past the run's limit are never stored, and many sets at once store one row at a time", async () => {
    const { cell, values } = relay();
    const big = await cell.setTable(1, new ArrayBuffer(VARS_RUN_BYTES + 1), async () => assert.fail("sent"));
    assert.equal(big.error.code, "TooLarge");
    assert.equal(await rows(values), 0);
    const most = [];
    await Promise.all(Array.from({ length: 6 }, (_, i) => cell.setTable(i, arrow({ a: [i] }), async () => { most.push(await rows(values)); return { seq: i, error: { code: "TooLarge", message: "" } }; })));
    assert.deepEqual(most, [1, 1, 1, 1, 1, 1]);
    assert.equal(await rows(values), 0);
});

// --- the relay: a table's bytes out ---

test("a table is answered as bytes with no key, and one that is gone, not Arrow, or whose forms cannot be read is a sentence", async () => {
    const { cell, vars } = relay();
    const key = await vars.stage("r1", new Blob([arrow({ a: [1, 2] })]), "table"), bad = await vars.stage("r1", new Blob(["not arrow"]), "table");
    const got = await cell.getTable({ seq: 4, table: { key, name: '"t"' } });
    assert.deepEqual(got.answer, { seq: 4, table: { name: '"t"' } });
    assert.equal(tableFromIPC(new Uint8Array(got.buffer)).numRows, 2);
    const gone = await cell.getTable({ seq: 5, table: { key: "nope", name: '"t"' } });
    assert.equal(gone.answer.error.message, '"t" was set in this session, but its value is no longer stored. Set it again.');
    const none = relay({ forms: null });
    assert.match((await none.cell.getTable({ seq: 6, table: { key, name: '"t"' } })).answer.error.message, /secrets could not be read/);
    const junk = await cell.getTable({ seq: 7, table: { key: bad, name: '"t"' } });
    assert.ok(junk.answer.error ? /not a valid Arrow table/.test(junk.answer.error.message) : junk.buffer, "with no forms to look for, the cell's own reader refuses it");
});

// --- the relay: a worker that restarted ---

test("changes a restarted worker held back are said once, by name; a commit that landed first says nothing", async () => {
    const { cell } = relay();
    cell.heard("vars.set", "rows", ok(1));
    cell.heard("vars.set", "bad", { seq: 2, error: { code: "TooLarge", message: "" } });
    cell.heard("vars.delete", "old\u202e", ok(3));
    assert.equal(await cell.lost(), 'The extension\'s worker restarted while this cell ran, so these changes to ml.vars were not kept: set "rows", delete "old\\u202e". Run them again.');
    assert.equal(await cell.lost(), "");
    const landed = relay();
    landed.cell.heard("vars.set", "rows", ok(1));
    await landed.vars.applyOps("r1", [{ op: "set", name: "rows", key: await landed.vars.stage("r1", new Blob(["1"]), "json"), kind: "json" }], "handle");
    assert.equal(await landed.cell.lost(), "");
    const direct = relay({ waits: false });
    direct.cell.heard("vars.set", "rows", ok(1));
    assert.equal(await direct.cell.lost(), "", "an approved cell's changes were kept at once");
    const unread = relay({ forms: null });
    unread.cell.heard("vars.set", "secret-name", ok(1));
    assert.match(await unread.cell.lost(), /not kept: 1 name set\. Run/);
});

test("only the worker's own refusal of an unknown client reads as a restart", () => {
    assert.equal(CellVars.forgotten({ seq: 1, error: { code: "Refused", message: WIRE_UNKNOWN_CLIENT } }), true);
    assert.equal(CellVars.forgotten({ seq: 1, error: { code: "Refused", message: "\"a\" stands for more than one name" } }), false);
    assert.equal(CellVars.forgotten({ seq: 1, value: WIRE_UNKNOWN_CLIENT }), false);
});

// --- in the worker: a cell's table, and a script's read of it ---

const cell = (code) => ({ name: "python_exec", args: { code } });

/** A run whose cells are played, `call(name, args, table)` being one wire call, and `stage(cols)` what the offscreen document does first. */
async function go(plays, steps, path = "readonly") {
    let bg;
    const play = async (msg) => {
        if (!plays[msg.code]) return { ok: true, value: null, stdout: "" };
        const vars = new VarsStore(new ValueStore({ idb: bg.context.indexedDB, budgetBytes: () => 1e12 }));
        const stage = async (cols) => { const b = cols instanceof ArrayBuffer ? cols : arrow(cols); return { key: await vars.stage(msg.wire.run, new Blob([b]), "table"), bytes: b.byteLength }; };
        const call = (name, args, table) => wireCall(bg, msg.wire, name, args, table ? { table } : {});
        return (await plays[msg.code]({ call, stage, vars, msg })) ?? { ok: true, value: null, stdout: "" };
    };
    return runOn(path, steps, { fetches: [], pyInside: play, onPyRun: play, onBg: (b) => { bg = b; }, configExtra: { autoApprovePython: true } });
}
const big = { n: Array.from({ length: 500 }, (_, i) => i), s: Array.from({ length: 500 }, (_, i) => `row ${i}`) };
const READ = () => `const t = await ml.vars.get("t"); const n = await t.col("n"); const r = await t.head(2).records(); return [t.columns, t.shape, t.rows.length, n.length, n[499], r[1].s];`;
const SEEN = [["n", "s"], [500, 2], 200, 500, 499, "row 1"];

for (const path of ["readonly", "userScripts"]) test(`a script reads a cell's table: its columns, count and first rows, and every row of a column on request (${path})`, HT, async () => {
    const r = await go({ put: async ({ call, stage }) => { const a = await call("vars.set", ["t"], await stage(big)); assert.equal(a.error, undefined, JSON.stringify(a)); } }, [cell("put"), READ], path);
    assert.deepEqual(JSON.parse(r.results[1].split("\n")[0]), SEEN, r.results[1]);
});

test("a cell reads a table back as its row, never as a value, and stored data shaped like that answer is data", HT, async () => {
    const seen = [];
    await go({ put: async ({ call, stage }) => {
        const t = await stage(big);
        await call("vars.set", ["t"], t);
        const got = await call("vars.get", ["t"]);
        seen.push(got.table?.key === t.key, got.table?.name, "value" in got);
        for (const v of [{ table: t }, { data: { kind: "value", key: t.key } }]) { await call("vars.set", ["fake", v]); const f = await call("vars.get", ["fake"]); seen.push(f.table, f.value); }
        seen.push((await call("vars.get", ["t", { pipe: ".n" }])).error.code);
        seen.push(t);
    } }, [cell("put")]);
    const t = seen.pop();
    assert.deepEqual(seen, [true, '"t"', false, undefined, { table: t }, undefined, { data: { kind: "value", key: t.key } }, "BadRequest"]);
});

test("a script's own data shaped like a table's answer opens no row", HT, async () => {
    const r = await go({ put: async ({ call, stage }) => { const t = await stage(big); await call("vars.set", ["t"], t); await call("vars.set", ["fake", { $: { $table: { key: t.key, like: { columns: ["n"], rows: [], shape: [500, 1] } } } }]); } },
        [cell("put"), () => `const f = await ml.vars.get("fake"); return [Object.keys(f), typeof f.col];`], "userScripts");
    assert.deepEqual(JSON.parse(r.results[1].split("\n")[0]), [["$table"], "undefined"], r.results[1]);
});

test("a value beside a table is refused, and bytes that are not Arrow are a sentence where a script reads them", HT, async () => {
    const seen = [];
    const r = await go({ put: async ({ call, stage }) => {
        seen.push((await call("vars.set", ["t", 1], await stage(big))).error.code);
        await call("vars.set", ["bad"], await stage(new TextEncoder().encode("junk junk junk").buffer));
    } }, [cell("put"), () => `return await ml.vars.get("bad");`]);
    assert.deepEqual(seen, ["BadRequest"]);
    assert.match(r.results[1], /"bad" cannot be read: what was stored under it is not a valid Arrow table\. Set it again\./);
});

test(`a read-only cell has at most ${VAR_TABLES_WAITING} tables waiting, and its refused try leaves no row behind`, HT, async () => {
    let vars, tried;
    await go({ many: async ({ call, stage, vars: v, msg }) => {
        if (!msg.inside) return undefined;
        vars = v;
        tried = [];
        for (let i = 0; i <= VAR_TABLES_WAITING; i++) tried.push((await call("vars.set", [`t${i}`], await stage({ a: [i] }))).error?.code);
        return { ok: false, stdout: "", notInDialect: "not in dialect: import 'os' (line 1)" };
    } }, [cell("many")]);
    assert.deepEqual(tried, [...Array(VAR_TABLES_WAITING).fill(undefined), "TooLarge"]);
    assert.equal(await rows(vars.values), 0);
});

test("a script that sets a table is told it cannot yet, and that its rows are kept as a list", HT, async () => {
    const r = await go({ put: async ({ call, stage }) => { await call("vars.set", ["t"], await stage(big)); } },
        [cell("put"), () => `const t = await ml.vars.get("t"); await ml.vars.set("u", t);`, () => `const t = await ml.vars.get("t"); await ml.vars.set("u", await t.records()); return (await ml.vars.get("u")).length;`]);
    assert.match(r.results[1], /the value is a table, which JavaScript cannot set yet\. ml\.vars\.set\(name, await t\.records\(\)\) keeps a list of rows instead, and Python then reads a list, not a DataFrame\. Nothing was set\./);
    assert.equal(r.results[2], "500");
});

test("a stored list longer than a free script may build, alone or inside a value, and an object of more keys, are answered whole", HT, async () => {
    const list = `[${Array(1_100_000).fill("1").join(",")}]`;
    const chars = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).filter((c) => c !== '"' && c !== "\\");
    const keys = [];
    for (let n = 0; keys.length < 1_010_000; n++) { let k = ""; for (let v = n; ; v = Math.floor(v / 92) - 1) { k += chars[v % 92]; if (v < 92) break; } keys.push(`"${k}":1`); }
    const values = { alone: list, inObject: `{"a":${list}}`, inList: `[${list}]`, keys: `{${keys.join(",")}}` };
    const put = async ({ vars, msg }) => {
        for (const [name, json] of Object.entries(values)) {
            const key = await vars.stage(msg.wire.run, new Blob([json]), "json");
            await vars.applyOps(msg.wire.run, [{ op: "set", name, key, kind: "json" }], name);
        }
    };
    const r = await go({ put }, [cell("put"),
        () => `const v = await ml.vars.get("alone"); v.pop(); return [v.length, v.slice(0, 2)];`,
        () => `const v = await ml.vars.get("inObject"); return [v.a.length, v.a[1099999]];`,
        () => `const v = await ml.vars.get("inList"); return [v[0].length, v[0].slice(0, 2)];`,
        () => `const v = await ml.vars.get("keys"); return [v["!"], v["~~"]];`]);
    assert.deepEqual(r.results.slice(1).map((s) => JSON.parse(s.split("\n")[0])), [[1099999, [1, 1]], [1100000, 1], [1100000, [1, 1]], [1, 1]]);
});
