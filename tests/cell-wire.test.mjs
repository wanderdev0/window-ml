// tests/cell-wire.test.mjs — a Python worker's open `ml` calls (cell-wire.ts): which cell each goes out as, and who gets its answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeCellWire, NO_CELL } from "../src/python/cell-wire.ts";

/** A wire whose running cell the test sets, with everything it posted and entered. */
function rig() {
    const posted = [], entered = [], bound = [];
    let now = 0;
    const w = makeCellWire({ cellNow: () => now, enter: (n) => { entered.push(n); now = n; }, post: (m, o) => posted.push({ ...m, moved: o?.transfer.length ?? 0 }), bytesOut: (b) => b });
    const open = (n) => w.open(n, { bind: (buf, name) => bound.push([n, name, buf.byteLength]), carried: () => {} });
    const call = async (seq, name = "sh.run", bytes) => JSON.parse(await w.send(JSON.stringify({ seq, call: name, args: [] }), bytes));
    return { w, posted, entered, bound, open, call, as: (n) => { now = n; } };
}

// --- whose call it is ---

test("a call goes out as the cell whose code runs, and its answer runs as that cell", async () => {
    const r = rig();
    r.open(7); r.open(8);
    r.as(7);
    const seven = r.call(1);
    r.as(8);
    const eight = r.call(1);
    assert.deepEqual(r.posted.map((m) => m.id), [7, 8]);
    r.w.answer({ seq: r.posted[0].mlCall.seq, answer: { seq: r.posted[0].mlCall.seq, value: "for seven" } });
    r.w.answer({ seq: r.posted[1].mlCall.seq, answer: { seq: r.posted[1].mlCall.seq, value: "for eight" } });
    assert.deepEqual(r.entered, [7, 8]);
    assert.deepEqual([await seven, await eight], [{ seq: 1, value: "for seven" }, { seq: 1, value: "for eight" }], "each has its own answer, under the seq it asked with");
});

test("two cells' calls with one seq go out under two", () => {
    const r = rig();
    r.open(7); r.open(8);
    r.as(7); void r.call(3);
    r.as(8); void r.call(3);
    assert.equal(new Set(r.posted.map((m) => m.mlCall.seq)).size, 2);
});

test("a call with no cell, or of a cell that has ended, is refused and nothing is posted", async () => {
    const r = rig();
    r.open(7);
    const refused = { seq: 4, error: { code: "Refused", message: NO_CELL } };
    r.as(0);
    assert.deepEqual(await r.call(4), refused);
    r.w.close(7);
    r.as(7);
    assert.deepEqual(await r.call(4), refused);
    assert.deepEqual(r.posted, []);
    assert.equal(`${refused.error.code}: ${refused.error.message}`, "Refused: this call could not be tied to a cell. Make it from a cell's own code.");
});

test("a cell's end drops its open calls and leaves another cell's", async () => {
    const r = rig();
    r.open(7); r.open(8);
    r.as(7); void r.call(1);
    r.as(8); const eight = r.call(1);
    assert.deepEqual([r.w.waiting(7), r.w.waiting(8)], [true, true]);
    r.w.close(7);
    assert.deepEqual([r.w.waiting(7), r.w.waiting(8)], [false, true]);
    r.w.answer({ seq: r.posted[0].mlCall.seq, answer: { value: 1 } });
    assert.deepEqual(r.entered, [], "nobody goes on for an answer to a cell that ended");
    r.w.answer({ seq: r.posted[1].mlCall.seq, answer: { seq: r.posted[1].mlCall.seq, value: 2 } });
    assert.equal((await eight).value, 2);
});

// --- a table's bytes ---

test("a table's bytes go into the namespace of the cell that asked, whichever cell runs when they arrive", async () => {
    const r = rig();
    r.open(7); r.open(8);
    r.as(7);
    const got = r.call(1, "table");
    r.as(8);
    const seq = r.posted[0].mlCall.seq;
    r.w.answer({ seq, answer: { seq, value: { data: { kind: "value" } } }, buffer: new ArrayBuffer(5) });
    assert.deepEqual(r.bound, [[7, `_ml_wbuf_${seq}`, 5]]);
    assert.equal((await got).value.data.buf, `_ml_wbuf_${seq}`);
});

test("a table a call carries is moved out with it", () => {
    const r = rig();
    r.open(7); r.as(7);
    void r.call(1, "vars.set", new ArrayBuffer(3));
    assert.equal(r.posted[0].moved, 1);
    assert.equal(r.posted[0].mlCall.table.byteLength, 3);
});

// --- what cannot be read ---

test("an unreadable request and one with no seq fail without going out", async () => {
    const r = rig();
    r.open(7); r.as(7);
    assert.equal(JSON.parse(await r.w.send("{")).error.message, "the request was not readable");
    assert.equal(JSON.parse(await r.w.send("{}")).error.message, "the request carried no seq");
    assert.deepEqual(r.posted, []);
});
