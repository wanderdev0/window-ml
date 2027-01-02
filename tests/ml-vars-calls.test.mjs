// What one `ml.vars` call does, whichever door made it (src/sw/sw-ml-vars.ts): each sentence whole, each limit, names
// found by the form code sees, and the buffer a read-only script's changes wait in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { ValueStore, IDLE_MS, TOMBSTONE_MS } from "../src/pointers/value-store.ts";
import { VarsStore, VARS_NAMES, VARS_RUN_BYTES, VARS_STAGED_MS } from "../src/pointers/vars-store.ts";
import { VarsBuffer, VAR_TABLES_WAITING, commitVars, dropVars, varsDelete, varsGet, varsKeys, varsSet } from "../src/sw/sw-ml-vars.ts";
import { keepVars } from "../src/sw/sw-vars-door.ts";
import { changesSaid, quoteName } from "../src/pointers/vars-said.ts";
import { VAR_BYTES, VAR_JSON_BYTES } from "../src/ml/ml-vars.ts";

const SECRET = "hunter2-hunter2", FAKE = "RDCTabcdefghijk";
const FORMS = [{ name: "token", index: 0, find: SECRET, fake: FAKE }];
const make = () => {
    let now = 3_600_000, budget = 1e12;
    const values = new ValueStore({ idb: new IDBFactory(), budgetBytes: () => budget, now: () => now });
    const store = new VarsStore(values, () => now);
    const call = (o = {}) => ({ store, run: "r1", forms: [], ...o });
    return { values, store, call, tick: (ms) => { now += ms; }, budget: (b) => { budget = b; } };
};
const json = (v) => ({ kind: "json", text: JSON.stringify(v) });
const says = (code, message) => (e) => { assert.equal(e.message, message); assert.equal(e.code, code); return true; };
const rows = async (values) => { const db = await values.open(); return new Promise((res) => { const r = db.transaction("rows").objectStore("rows").count(); r.onsuccess = () => res(r.result); }); };
const tableRow = async (s, run = "r1", text = "arrow") => ({ kind: "table", key: await s.store.stage(run, new Blob([text]), "table"), bytes: text.length });

// --- a value set and read ---

test("JSON comes back as data, a `__proto__` key included, and bytes as bytes", async () => {
    const s = make(), c = s.call();
    const v = JSON.parse('{"__proto__":{"a":1},"list":[1,null,"x"]}');
    await varsSet(c, "v", { kind: "json", text: JSON.stringify(v) });
    await varsSet(c, "b", { kind: "bytes", bytes: new Uint8Array([0, 255, 7]) });
    const got = await varsGet(c, "v");
    assert.deepEqual(Object.keys(got), ["__proto__", "list"]);
    assert.equal(Object.getPrototypeOf(got), Object.prototype);
    assert.deepEqual([...await varsGet(c, "b")], [0, 255, 7]);
    assert.deepEqual(await varsKeys(c), ["b", "v"]);
});

test("a pipe runs over a string as it is and over other JSON as its text; bytes and a table refuse one", async () => {
    const s = make(), c = s.call();
    await varsSet(c, "log", json("one\ntwo\nthree"));
    await varsSet(c, "rows", json({ a: [1, 2, 3] }));
    await varsSet(c, "b", { kind: "bytes", bytes: new Uint8Array(1) });
    await varsSet(c, "t", await tableRow(s));
    assert.equal(await varsGet(c, "log", "grep t | head 1"), "two");
    assert.equal(await varsGet(c, "rows", ".a | count"), "3");
    await assert.rejects(varsGet(c, "b", "head 1"), says("BadRequest", '"b" holds bytes, and a pipe reads text. Read it without a pipe.'));
    await assert.rejects(varsGet(c, "t", "head 1"), says("BadRequest", '"t" holds a table, which a pipe does not read. Read it without a pipe, then use its col or records.'));
    await assert.rejects(varsGet(c, "t"), says("Absent", '"t" holds a table, which this code cannot read. Read it in a Python cell.'));
    assert.equal(await varsGet({ ...c, table: async ({ key }) => (await s.store.read({ key })).text() }, "t"), "arrow");
});

test("a read is charged to the caller's budget before the value is made", async () => {
    const s = make();
    await varsSet(s.call(), "v", json("x".repeat(100)));
    const charged = [];
    await varsGet(s.call({ limits: { charge: (n) => charged.push(n) } }), "v");
    assert.deepEqual(charged, [102]);
    await assert.rejects(varsGet(s.call({ limits: { charge: () => { throw new Error("over"); } } }), "v"), /^Error: over$/);
});

// --- the sentences, whole ---

test("a name that is not set says what this run has, and nothing of another run's", async () => {
    const s = make(), c = s.call();
    await varsSet(s.call({ run: "r2" }), "theirs", json(1));
    await assert.rejects(varsGet(c, "rows"), says("NotFound", 'ml.vars has no "rows" in this session. Nothing has been set.'));
    await varsSet(c, "b", json(1));
    await varsSet(c, "a", json(1));
    await assert.rejects(varsGet(c, "rows"), says("NotFound", 'ml.vars has no "rows" in this session. It has: "a", "b".'));
    for (let i = 10; i < 31; i++) await varsSet(c, `n${i}`, json(1));
    await assert.rejects(varsGet(c, "rows"), (e) => e.message.endsWith('"n27" and 3 more.'));
});

test("an evicted value says why, while the store remembers, and leaves the listing", async () => {
    const s = make(), c = s.call();
    await varsSet(c, "rows", json("x"));
    s.tick(IDLE_MS + 1);
    await s.values.sweep();
    assert.deepEqual(await varsKeys(c), []);
    await assert.rejects(varsGet(c, "rows"), says("Evicted", '"rows" was set in this session, but its value was evicted after going unread for a day. Set it again.'));
    s.tick(TOMBSTONE_MS + 1);
    await s.values.sweep();
    await assert.rejects(varsGet(c, "rows"), says("Evicted", '"rows" was set in this session, but its value is no longer stored. Set it again.'));
    await varsSet(c, "rows", json("again"));
    assert.equal(await varsGet(c, "rows"), "again");
});

test("a value as large as a set accepts is read back whole, and a pipe that writes more than that is refused", async () => {
    const s = make(), c = s.call(), text = "x".repeat(VAR_JSON_BYTES - 2);
    await varsSet(c, "rows", json(text));
    assert.equal(await varsGet(c, "rows"), text);
    assert.equal(await varsGet(c, "rows", "head 1"), text);
    await varsSet(c, "ones", { kind: "json", text: `[${Array.from({ length: 2_000_000 }, () => 1).join(",")}]` });
    assert.equal((await varsGet(c, "ones")).length, 2_000_000);
    await assert.rejects(varsGet(c, "ones", "."), (e) => { assert.match(e.message, /^What the pipe leaves of "ones" is [\d,]+ characters, past the 8,388,608 one read may answer\. Narrow the pipe\.$/); return e.code === "TooLarge"; });
});

test("after a restore, a name that is not set says its session's names did not come back", async () => {
    const s = make(), c = s.call();
    await s.store.markRestored("r1");
    const first = 'This session was restored from the archive and its ml.vars did not come back with it, so "rows" is not set. Set it again.';
    await assert.rejects(varsGet(c, "rows"), says("NotFound", first));
    await varsSet(c, "new", json(1));
    await assert.rejects(varsGet(c, "rows"), says("NotFound", `${first} It has: "new".`));
});

// --- hostile names ---

test("a quoted name is one line of JSON: cut at 64 characters, every unseen character written as its escape", () => {
    assert.equal(quoteName('a"b\nc'), '"a\\"b\\nc"');
    assert.equal(quoteName("a\u202eb\u200bc\ufeff\u2028\ufe0f\u0085"), '"a\\u202eb\\u200bc\\ufeff\\u2028\\ufe0f\\u0085"');
    assert.equal(quoteName("\u{e0041}"), '"\\udb40\\udc41"');
    assert.equal(quoteName("\ud800"), '"\\ud800"');
    assert.equal(quoteName("x".repeat(65)), `"${"x".repeat(64)}…"`);
});

test("a set refuses a name that is empty, too long, or has an unseen character; a get may be handed one", async () => {
    const s = make(), c = s.call();
    await assert.rejects(varsSet(c, "", json(1)), says("BadRequest", "ml.vars.set: a name has at least one character. Nothing was set."));
    await assert.rejects(varsSet(c, "x".repeat(129), json(1)), says("BadRequest", `ml.vars.set: "${"x".repeat(64)}…" is 129 characters, past the 128 a name may have. Nothing was set.`));
    for (const ch of ["\n", "\u0000", "\u007f", "\u200b", "\u200d", "\ufeff", "\u202e", "\ufe0f", "\u2028", "\u2029", "\ud800", "\u00ad"])
        await assert.rejects(varsSet(c, `a${ch}`, json(1)), (e) => { assert.equal(e.message, `ml.vars.set: ${quoteName(`a${ch}`)} has a control, direction or invisible character, which a name may not have. Nothing was set.`); return !e.message.includes(ch); });
    await assert.rejects(varsGet(c, "a\u202eb"), says("NotFound", 'ml.vars has no "a\\u202eb" in this session. Nothing has been set.'));
    await assert.rejects(varsSet(c, { toString: () => "x" }, json(1)), says("BadRequest", "ml.vars: a name is a string"));
    for (const n of ["__proto__", "constructor", "é", "e\u0301", "x".repeat(128)]) await varsSet(c, n, json(n));
    for (const n of await varsKeys(c)) assert.equal(await varsGet(c, n), n);
    assert.equal((await varsKeys(c)).length, 5);
});

// --- a registered secret ---

test("a secret registered after the set is faked in the listing, the value and a sentence, and the listed form finds the name", async () => {
    const s = make(), before = s.call(), after = s.call({ forms: FORMS });
    await varsSet(before, `k-${SECRET}`, json({ [SECRET]: `v ${SECRET}` }));
    await varsSet(before, "b", { kind: "bytes", bytes: new TextEncoder().encode(SECRET) });
    assert.deepEqual(await varsKeys(after), ["b", `k-${FAKE}`]);
    assert.deepEqual(await varsGet(after, `k-${FAKE}`), { [FAKE]: `v ${FAKE}` });
    assert.equal(new TextDecoder().decode(await varsGet(after, "b")), FAKE);
    await assert.rejects(varsGet(after, "nope"), says("NotFound", `ml.vars has no "nope" in this session. It has: "b", "k-${FAKE}".`));
    assert.equal(await varsGet(after, `k-${FAKE}`, `grep -c ${SECRET}`), "0", "a pipe searches the faked text");
    await varsSet(after, `k-${FAKE}`, json("new"));
    assert.equal((await s.store.list("r1")).names.length, 2, "the set wrote to the name already shown so");
    assert.equal(await varsGet(after, `k-${FAKE}`), "new");
});

test("a new name is stored as it is shown, so the store keeps no registered value in a name", async () => {
    const s = make();
    await varsSet(s.call({ forms: FORMS }), `k-${SECRET}`, json(1));
    assert.deepEqual((await s.store.list("r1")).names.map((n) => n.name), [`k-${FAKE}`]);
});

test("a form that stands for two names is refused by get, set and delete, and changes nothing", async () => {
    const s = make(), before = s.call();
    await varsSet(before, "aaaa", json(1));
    await varsSet(before, "bbbb", json(2));
    const c = s.call({ forms: [{ name: "one", index: 0, find: "aaaa" }, { name: "two", index: 0, find: "bbbb" }] });
    const [shown, ...rest] = await varsKeys(c);
    assert.deepEqual([shown, rest], ["****", []]);
    const no = says("Refused", '"****" stands for more than one name in ml.vars, because a registered secret is hidden in each. Nothing was read or changed. Use a new name.');
    await assert.rejects(varsGet(c, shown), no);
    await assert.rejects(varsSet(c, shown, json(3)), no);
    await assert.rejects(varsDelete(c, shown), no);
    assert.deepEqual([await varsGet(before, "aaaa"), await varsGet(before, "bbbb")], [1, 2]);
});

test("with no forms every call is refused, and a table's stored row goes", async () => {
    const s = make();
    await varsSet(s.call(), "a", json(1));
    const c = s.call({ forms: null }), t = await tableRow(s);
    const no = says("Failed", "ml.vars: the registered secrets could not be read, so this read is withheld.");
    for (const p of [() => varsGet(c, "a"), () => varsKeys(c), () => varsDelete(c, "a"), () => varsSet(c, "t", t)]) await assert.rejects(p, no);
    assert.equal(await rows(s.values), 1);
});

// --- the limits ---

test("one value's limit: 8 MiB of JSON, 768 KiB of bytes", async () => {
    const s = make(), c = s.call();
    await varsSet(c, "j", { kind: "json", text: `"${"x".repeat(VAR_JSON_BYTES - 2)}"` });
    await assert.rejects(varsSet(c, "j2", { kind: "json", text: `"${"x".repeat(VAR_JSON_BYTES - 1)}"` }), says("TooLarge", '"j2" is 8,388,609 bytes of JSON, past the 8,388,608 one such value may have. Nothing was set.'));
    await varsSet(c, "b", { kind: "bytes", bytes: new Uint8Array(VAR_BYTES) });
    await assert.rejects(varsSet(c, "b2", { kind: "bytes", bytes: new Uint8Array(VAR_BYTES + 1) }), says("TooLarge", '"b2" is 786,433 bytes, past the 786,432 one such value may have. Nothing was set. Larger bytes go in a file under /files/agent.'));
    assert.deepEqual(await varsKeys(c), ["b", "j"]);
});

for (const buffered of [false, true]) test(`the run's limits, ${buffered ? "in a buffer" : "at once"}: 256 names and 64 MiB, and a refused set leaves no row`, async () => {
    const s = make(), c = s.call(buffered ? { buffer: new VarsBuffer() } : {});
    const big = await tableRow(s);
    // The row's own size is what the commit counts, so the figure is only claimed where the buffer adds it up.
    if (buffered) {
        await varsSet(c, "t", { ...big, bytes: VARS_RUN_BYTES });
        await assert.rejects(varsSet(c, "more", json(1)), says("TooLarge", "ml.vars would hold 67,108,865 bytes in this session, past the 67,108,864 it may. Nothing was set. Delete a name first."));
        await varsDelete(c, "t");
    } else await s.store.drop("r1", [big.key]);
    for (let i = 0; i < VARS_NAMES; i++) await varsSet(c, `n${i}`, json(i));
    const at = await rows(s.values);
    const t = await tableRow(s);
    await assert.rejects(varsSet(c, "one-more", t), says("TooLarge", "ml.vars would hold 257 names in this session, past the 256 it may. Nothing was set. Delete a name first."));
    assert.equal(await rows(s.values), at);
    await varsSet(c, "n0", json("a name already set fits"));
});

// --- a stored row that cannot be deleted ---

/** From now on, every delete of a stored row fails, as when the browser's database refuses a write. */
const noDrops = (s) => { s.store.drop = async () => { throw new Error("the database refused"); }; };

test("a table past the run's total is refused, its row deleted, and the name stays unset", async () => {
    const s = make(), half = new Blob([new Uint8Array(VARS_RUN_BYTES / 2 + 1)]);
    const table = async () => ({ kind: "table", key: await s.store.stage("r1", half, "table"), bytes: half.size });
    await varsSet(s.call(), "a", await table());
    await assert.rejects(varsSet(s.call(), "b", await table()), says("TooLarge", "ml.vars would hold 67,108,866 bytes in this session, past the 67,108,864 it may. Nothing was set. Delete a name first."));
    assert.deepEqual(await varsKeys(s.call()), ["a"]);
    assert.equal(await rows(s.values), 1);
});

for (const buffered of [false, true]) test(`a refused table whose row cannot be deleted leaves the name unset and the row stored, and the refusal keeps its sentence, ${buffered ? "in a buffer" : "at once"}`, async () => {
    const s = make(), c = s.call(buffered ? { buffer: new VarsBuffer() } : {});
    for (let i = 0; i < VARS_NAMES; i++) await varsSet(s.call(), `n${i}`, json(i));
    const t = await tableRow(s), drop = s.store.drop;
    noDrops(s);
    await assert.rejects(varsSet(c, "one-more", t), says("TooLarge", "ml.vars would hold 257 names in this session, past the 256 it may. Nothing was set. Delete a name first."));
    assert.equal((await varsKeys(c)).includes("one-more"), false);
    assert.equal(await rows(s.values), VARS_NAMES + 1, "the row is still stored, so the store's own budget counts it");
    s.store.drop = drop;
    s.tick(VARS_STAGED_MS + 1);
    assert.equal(await s.store.sweep(), 1, "and the sweep takes it");
});

test("a table set over one still waiting is kept, though the old one's row cannot be deleted", async () => {
    const s = make(), buffer = new VarsBuffer(), c = s.call({ buffer });
    await varsSet(c, "t", await tableRow(s, "r1", "old"));
    const next = await tableRow(s, "r1", "new");
    const drop = s.store.drop.bind(s.store);
    s.store.drop = async (run, keys) => { if (!keys.includes(next.key)) throw new Error("the database refused"); return drop(run, keys); };
    await varsSet(c, "t", next);
    await commitVars(c, buffer);
    const [n] = (await s.store.list("r1")).names;
    assert.equal(await (await s.store.read(n)).text(), "new");
});

// --- the buffer of a read-only script ---

test("a buffered set and delete are seen by the script's own calls, and by the store only after the commit", async () => {
    const s = make(), now = s.call(), buffer = new VarsBuffer(), c = s.call({ buffer });
    await varsSet(now, "old", json("old"));
    await varsSet(c, "new", json("new"));
    await varsSet(c, "old", json("changed"));
    await varsDelete(c, "old");
    assert.deepEqual([await varsKeys(c), await varsKeys(now)], [["new"], ["old"]]);
    assert.equal(await varsGet(c, "new"), "new");
    await assert.rejects(varsGet(c, "old"), says("NotFound", 'ml.vars has no "old" in this session. It has: "new".'));
    assert.equal(await varsGet(now, "old"), "old");
    await commitVars(now, buffer);
    assert.deepEqual(await varsKeys(now), ["new"]);
    assert.equal(await rows(s.values), 1);
});

test("a dropped buffer leaves the store as it was, its tables' rows gone", async () => {
    const s = make(), buffer = new VarsBuffer(), c = s.call({ buffer });
    await varsSet(s.call(), "a", json(1));
    await varsSet(c, "a", json(2));
    await varsSet(c, "t", await tableRow(s));
    await varsSet(c, "t", await tableRow(s, "r1", "arrow2"));
    assert.equal(await rows(s.values), 2, "a table set again let its earlier row go");
    await dropVars(c, buffer);
    assert.equal(await rows(s.values), 1);
    assert.equal(await varsGet(s.call(), "a"), 1);
    await commitVars(c, buffer);
    assert.equal(await varsGet(s.call(), "a"), 1, "nothing is left to commit");
});

test("a commit the run's limits no longer hold applies nothing and leaves no row", async () => {
    const s = make(), buffer = new VarsBuffer(), c = s.call({ buffer });
    for (let i = 0; i < VARS_NAMES - 1; i++) await varsSet(s.call(), `n${i}`, json(i));
    await varsSet(c, "mine", json(1));
    await varsSet(s.call(), "theirs", json(1));
    await assert.rejects(commitVars(c, buffer), says("TooLarge", "ml.vars would hold 257 names in this session, past the 256 it may. Nothing was set. Delete a name first."));
    assert.equal((await varsKeys(s.call())).includes("mine"), false);
    assert.equal(await rows(s.values), VARS_NAMES);
});

test("a buffer holds at most 16 stored tables, and the refused one's row goes", async () => {
    const s = make(), c = s.call({ buffer: new VarsBuffer() });
    for (let i = 0; i < VAR_TABLES_WAITING; i++) await varsSet(c, `t${i}`, await tableRow(s, "r1", `arrow ${i}`));
    await assert.rejects(varsSet(c, "t-more", await tableRow(s)), says("TooLarge", "This code has set 16 tables in ml.vars that are not kept until it ends, the most it may. Nothing was set."));
    assert.equal(await rows(s.values), VAR_TABLES_WAITING);
    await varsSet(c, "t0", await tableRow(s));
});

test("what a buffer changed is said in the form code sees, or as counts when the forms cannot be read", async () => {
    const s = make(), buffer = new VarsBuffer(), c = s.call({ buffer });
    await varsSet(s.call(), "gone", json(1));
    await varsSet(c, `k-${SECRET}`, json(1));
    await varsDelete(c, "gone");
    assert.equal(changesSaid(buffer, FORMS), `set "k-${FAKE}", delete "gone"`);
    assert.equal(changesSaid(buffer, null), "1 name set, 1 deleted");
});

test("a turn stopped while its script's changes are on their way to the store keeps none of them, and says nothing", async () => {
    for (const stop of [true, false]) {
        const s = make(), now = s.call(), buffer = new VarsBuffer(), c = s.call({ buffer });
        await varsSet(c, "v", json(1));
        await varsSet(c, "t", await tableRow(s));
        let asked = 0;
        const line = await keepVars(now, buffer, true, () => { asked++; return stop; });
        assert.equal(asked, 1);
        assert.equal(buffer.changes.size, 0);
        assert.deepEqual(await varsKeys(now), stop ? [] : ["t", "v"]);
        assert.equal(line === "", stop);
        assert.equal(await rows(s.values), stop ? 0 : 2);
    }
});
