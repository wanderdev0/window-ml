// python-load-record.test.mjs — the list of what one Python worker loaded, which a saved image is bound to
// (docs/spec/PYTHON_SNAPSHOT.md, Conditions 2; slice 1).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadRecord, trackLibraries } from "../src/python/load-record.ts";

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

// --- one script, several libraries ---

const LIBS = [{ name: "a", sha256: "a1" }, { name: "b", sha256: "b2" }, { name: "c", sha256: "c3" }];

test("load record: of one script's libraries, those that loaded are listed under OUR names and hashes, whatever the answer calls them", async () => {
    const r = loadRecord();
    const text = JSON.stringify([{ name: "x", why: "" }, { name: "b", why: "refused" }, { name: "a", why: "", sha256: "ff" }]);
    assert.equal(await trackLibraries(r, LIBS, async () => text), text);
    assert.deepEqual(r.list(), [{ kind: "library", name: "a", sha256: "a1" }, { kind: "library", name: "c", sha256: "c3" }]);
});

test("load record: an answer that cannot be read, is short or is of another shape lists nothing it does not say loaded", async () => {
    for (const text of ["not json", "null", "[]", "{}", "[null, 1]", '[{"name":"a"}]', '[{"name":"a","why":null}]', undefined]) {
        const r = loadRecord();
        assert.equal(await trackLibraries(r, LIBS, async () => text), text);
        assert.deepEqual(r.list(), [], String(text));
    }
});

test("load record: a library script that throws is passed on and lists nothing", async () => {
    const r = loadRecord();
    await assert.rejects(trackLibraries(r, LIBS, async () => { throw new Error("cut off"); }), /cut off/);
    assert.deepEqual(r.list(), []);
});

// --- the worker's own loads ---

test("load record: every load in the worker goes through its record", () => {
    const src = fs.readFileSync(new URL("../src/python/python-worker.ts", import.meta.url), "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    const count = (re) => src.match(re)?.length ?? 0;
    assert.equal(count(/\.loadPackage\(/g), 0, "a package loads through loadInOrder or startPackages");
    assert.equal(count(/\bloadInOrder\(/g), 2);
    assert.equal(count(/\bloadInOrder\(py, PY_LAZY_LOADS, recorded\)/g), 2, "at the start, and in complete()");
    assert.equal(count(/^ {8}\}, recorded\);$/gm), 1, "startPackages");
    assert.equal(count(/packages!\.put\(/g), 1);
    assert.equal(count(/loads\.track\(\{ kind: "wheel", name: w\.filename, sha256: w\.sha256 \}, \(\) => \{ packages!\.put\(/g), 1);
    assert.equal(count(/\blibraryLoad\(/g), 1, "a library loads through loadLibraries");
    assert.equal(count(/trackLibraries\(loads, libs, \(\) => ownRun\(py, libraryLoad\(/g), 1);
});
