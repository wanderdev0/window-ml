// python-load-record.test.mjs — the list of what one Python worker loaded, which a saved image is bound to
// (docs/spec/PYTHON_SNAPSHOT.md, Conditions 2; slice 1).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { loadRecord, trackLibraries, trackWheel } from "../src/python/load-record.ts";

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

test("load record: a load that throws marks the record unsure for good; a refused one and a good one do not", async () => {
    const r = loadRecord();
    await r.track(pkg("a"), () => false);
    await r.track(pkg("b"), ok);
    assert.equal(r.unsure(), false);
    await assert.rejects(r.track(pkg("c"), () => { throw new Error("half written"); }));
    assert.equal(r.unsure(), true);
    await r.track(pkg("c"), ok);
    assert.equal(r.unsure(), true, "a later success does not say what the first one left");
    assert.deepEqual(r.list().map((e) => e.name), ["b", "c"]);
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

const sha = (t) => createHash("sha256").update(t, "utf8").digest("hex");
const LIBS = ["a", "b", "c"].map((name) => ({ name, source: `X = "é${name}"\n`, sha256: sha(`X = "é${name}"\n`) }));
const entry = ({ name, sha256, names = [] }) => ({ kind: "library", name, sha256, names });

test("load record: of one script's libraries, those that loaded are listed under OUR names and hashes, whatever the answer calls them", async () => {
    const r = loadRecord();
    const text = JSON.stringify([{ name: "x", why: "" }, { name: "b", why: "refused" }, { name: "a", why: "", sha256: "ff" }]);
    assert.deepEqual(await trackLibraries(r, LIBS, async () => text), [{ name: "a", why: "" }, { name: "b", why: "refused" }, { name: "c", why: "" }]);
    assert.deepEqual(r.list(), [entry(LIBS[0]), entry(LIBS[2])]);
    assert.equal(r.unsure(), false, "a refusal is an answer");
});

test("load record: a source that does not match its pin never reaches the script, and the others keep their own answers", async () => {
    const r = loadRecord(), given = [];
    const libs = [LIBS[0], { ...LIBS[1], sha256: "0".repeat(64) }, LIBS[2]];
    const out = await trackLibraries(r, libs, async (l) => { given.push(...l); return JSON.stringify([{ why: "refused" }, { why: "" }]); });
    assert.deepEqual(given, [LIBS[0], LIBS[2]]);
    assert.deepEqual(out.map((o) => o.why), ["refused", "its source does not match its sha256 pin", ""]);
    assert.deepEqual(r.list(), [entry(LIBS[2])]);
    assert.equal(r.unsure(), false);
    await trackLibraries(r, [libs[1]], async () => assert.fail("nothing is left to load"));
});

test("load record: an answer that cannot be read, is short or is of another shape lists nothing it does not say loaded, and is unsure", async () => {
    for (const text of ["not json", "null", "[]", "{}", "[null, 1]", '[{"name":"a"}]', '[{"name":"a","why":null}]', undefined]) {
        const r = loadRecord();
        for (const { why } of await trackLibraries(r, LIBS, async () => text)) assert.match(why, /did not say/, String(text));
        assert.deepEqual(r.list(), [], String(text));
        assert.equal(r.unsure(), true, String(text));
    }
});

test("load record: a library script that throws is passed on, lists nothing and is unsure", async () => {
    const r = loadRecord();
    await assert.rejects(trackLibraries(r, LIBS, async () => { throw new Error("cut off"); }), /cut off/);
    assert.deepEqual(r.list(), []);
    assert.equal(r.unsure(), true);
});

// --- a wheel ---

test("load record: a wheel refused for a clash leaves no entry and no mark; a failure during the write leaves the mark", async () => {
    const r = loadRecord(), w = { filename: "x-1.0-py3-none-any.whl", sha256: "b2" };
    const clash = Object.assign(new Error("already there"), { clash: true }), cut = new Error("disk");
    assert.deepEqual(await trackWheel(r, w, () => { throw clash; }), { error: clash, clash: true });
    assert.deepEqual([r.list(), r.unsure()], [[], false]);
    assert.deepEqual(await trackWheel(r, w, () => { throw cut; }), { error: cut, clash: false });
    assert.deepEqual([r.list(), r.unsure()], [[], true]);
    assert.equal(await trackWheel(r, w, () => {}), null);
    assert.deepEqual([r.list(), r.unsure()], [[{ kind: "wheel", name: w.filename, sha256: "b2" }], true]);
});

// --- the worker's own loads ---

test("load record: every load in the worker goes through its record", () => {
    const src = fs.readFileSync(new URL("../src/python/python-worker.ts", import.meta.url), "utf8").replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    const count = (re) => src.match(re)?.length ?? 0;
    assert.equal(count(/\.loadPackage\(/g), 0, "a package loads through loadInOrder or startPackages");
    assert.equal(count(/\bloadInOrder\(/g), 2);
    assert.equal(count(/\bloadInOrder\(py, PY_LAZY_LOADS, recorded\)/g), 2, "at the start, and in complete()");
    assert.equal(count(/^ {8}\}, recorded\);$/gm), 1, "startPackages");
    assert.equal(count(/if \(!READONLY\) await loadInOrder\(/g), 1, "after its start a readonly worker loads no package: a cell has run by then");
    assert.equal(count(/packages!\.put\(/g), 1);
    assert.equal(count(/trackWheel\(loads, w, \(\) => packages!\.put\(unpacked\.files\)\)/g), 1);
    assert.equal(count(/\blibraryLoad\(/g), 1, "a library loads through loadLibraries");
    assert.equal(count(/trackLibraries\(loads, libs, \(given\) => ownRun\(py, libraryLoad\(given,/g), 1);
});

test("a library's names are our message's at the load that took effect: a repeat with others changes nothing, and the answer names none", async () => {
    const r = loadRecord(), lib = { ...LIBS[0], names: ["X", "y"] };
    const answer = async (given) => JSON.stringify(given.map((l) => ({ name: l.name, why: "", names: ["forged"] })));
    await trackLibraries(r, [lib], answer);
    for (const names of [["X"], ["X", "y", "z"]]) await trackLibraries(r, [{ ...lib, names }], answer);
    assert.deepEqual(r.list(), [entry(lib)]);
    // One refused first decides nothing.
    const s = loadRecord();
    await trackLibraries(s, [{ ...lib, names: ["X"] }], async () => JSON.stringify([{ name: "a", why: "refused" }]));
    await trackLibraries(s, [lib], answer);
    assert.deepEqual(s.list(), [entry(lib)]);
});
