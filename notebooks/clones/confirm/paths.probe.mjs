// paths.probe.mjs — the differential test behind paths.md: manifest-proposal's `normal` against sh-call's `normalPath`.
// A RECORD of the 2026-12-06 confirmation, not a guard: both bodies below are pasted copies from before #2282, which
// deleted `normal` and made manifest-proposal call `normalPath`. It tests nothing in src/ now; the live tests are in
// tests/manifest-proposal.test.mjs and tests/sh-call.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
// Module-private: bodies copied VERBATIM.
// src/shell/manifest-proposal.ts:73-77
const normal = (p) => {
    const out = [];
    for (const c of p.split("/")) { if (!c || c === ".") continue; if (c === "..") out.pop(); else out.push(c); }
    return "/" + out.join("/");
};
// src/shell/sh-call.ts:68-75
const normalPath = (p) => {
    const out = [];
    for (const c of p.split("/")) {
        if (c === "" || c === ".") continue;
        if (c === "..") out.pop(); else out.push(c);
    }
    return "/" + out.join("/");
};
// src/shell/stored-manifests.ts:73 (a third sibling: does NOT resolve "..")
const normalRoot = (p) => "/" + p.split("/").filter((c) => c && c !== ".").join("/");
const inputs = ["", "/", ".", "..", "a/../..", "/a/./b", "//a//b/", "a/b/../../../c", "/a/b/", "a/", "~", "~/x", "/~/x", "a\\..\\b", "/a\\b/..", "%2e%2e/", "/%2e%2e/x", "/a/%2e%2e/b",
    "‥/x", "/․․/x", "/a/．．/b", "/a/..​/b", "/a\0/../b", "/a/b\0", "\0", "/a/.../b", "/a/..b/c", "/" + "a/".repeat(50000) + "../x", "../".repeat(10000) + "x", "/../../etc", "/a/b/../../../../c"];
test("differential normal vs normalPath", () => {
    let diffs = 0;
    for (const i of inputs) { const a = normal(i), b = normalPath(i); if (a !== b) { diffs++; console.log("DIFF", JSON.stringify(i.slice(0,40)), a, b); } }
    console.log("inputs", inputs.length, "diffs", diffs);
    // fuzz
    const al = ["a", "b", ".", "..", "", "~", "%2e", "\0", "\\"]; let n = 0;
    for (let k = 0; k < 200000; k++) { const len = k % 9; const p = Array.from({length: len}, () => al[Math.random()*al.length|0]).join("/"); if (normal(p) !== normalPath(p)) n++; }
    console.log("fuzz diffs", n);
    assert.equal(diffs, 0); assert.equal(n, 0);
});
test("normalRoot differs on '..' (record)", () => {
    const rows = inputs.filter((i) => i.length < 60).filter((i) => normalRoot(i) !== normal(i)).map((i) => [JSON.stringify(i), normalRoot(i), normal(i)]);
    console.log("normalRoot vs normal:"); for (const r of rows) console.log(" ", r.join("  |  "));
});
