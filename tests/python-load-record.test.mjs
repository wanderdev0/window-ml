// python-load-record.test.mjs — the list of what one Python worker loaded, which a saved image is bound to
// (docs/spec/PYTHON_SNAPSHOT.md, Conditions 2; slice 1).

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadRecord } from "../src/python/load-record.ts";

const pkg = (name, sha256 = "a1") => ({ kind: "package", name, sha256 });
const ok = () => true;

// --- what is recorded ---

test("load record: a package, a wheel and a library appear in load order, one entry each", async () => {
    const r = loadRecord();
    const loads = [pkg("jedi"), { kind: "wheel", name: "x-1.0-py3-none-any.whl", sha256: "b2" }, { kind: "library", name: "mylib", sha256: "c3" }];
    for (const e of loads) await r.track(e, ok);
    assert.deepEqual(r.list(), loads);
});

test("load record: a refused load and one that threw leave no entry, and the throw is passed on", async () => {
    const r = loadRecord();
    assert.equal(await r.track(pkg("a"), () => false), false);
    await assert.rejects(r.track(pkg("b"), async () => { throw new Error("no wheel"); }), /no wheel/);
    await assert.rejects(r.track(pkg("c"), () => { throw new Error("sync"); }), /sync/);
    assert.deepEqual(r.list(), []);
});

test("load record: a load that failed and then worked stands where it worked", async () => {
    const r = loadRecord();
    await r.track(pkg("a"), () => false);
    await r.track(pkg("b"), ok);
    await r.track(pkg("a"), ok);
    assert.deepEqual(r.list().map((e) => e.name), ["b", "a"]);
});

test("load record: a repeated load adds nothing; the same name with other bytes, or of another kind, is another load", async () => {
    const r = loadRecord();
    for (const e of [pkg("a"), pkg("b"), pkg("a"), pkg("a", "ff"), { kind: "library", name: "a", sha256: "a1" }]) await r.track(e, ok);
    assert.deepEqual(r.list().map((e) => [e.kind, e.name, e.sha256]), [["package", "a", "a1"], ["package", "b", "a1"], ["package", "a", "ff"], ["library", "a", "a1"]]);
});

// --- order and ownership ---

test("load record: two loads that overlap keep the order of their calls, and one still running is not listed", async () => {
    const r = loadRecord();
    let end;
    const slow = r.track(pkg("slow"), () => new Promise((res) => { end = res; }));
    await r.track(pkg("fast"), ok);
    assert.deepEqual(r.list().map((e) => e.name), ["fast"]);
    end(true);
    await slow;
    assert.deepEqual(r.list().map((e) => e.name), ["slow", "fast"]);
});

test("load record: neither the caller's object nor a listed one changes the record, and two records share nothing", async () => {
    const r = loadRecord(), mine = { ...pkg("a"), extra: "a cell's text" };
    await r.track(mine, ok);
    mine.name = "changed";
    r.list()[0].sha256 = "changed";
    assert.deepEqual(r.list(), [pkg("a")]);
    assert.deepEqual(loadRecord().list(), []);
});
