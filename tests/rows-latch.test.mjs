// rows-latch.test.mjs — privacy mode's latch over the session rows that leave the worker (src/session/rows-latch.ts,
// docs/spec/PRIVACY_MODE.md "Session rows"): the closed shape, which pass opens it, and the row an archive move stores.
// The worker's wiring is tests/privacy-rows-latch-sw.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";

const { RowsLatch, closedRow, archivedSummary } = await import("../src/session/rows-latch.ts");

const row = (hash, page, currentPage) => ({ id: { runtime: "r", hash }, kind: "agent", status: "idle", task: "t", lastTs: 1, ...(page ? { page } : {}), ...(currentPage ? { currentPage } : {}) });

// --- the closed shape ---

test("a closed row names no page: page keeps only its tab, currentPage goes, and no field is added", () => {
    const r = row("a", { url: "https://vault.example/x", title: "Vault", tabId: 4 }, { url: "https://vault.example/y", title: "Y" });
    const c = closedRow(r);
    assert.deepEqual(c.page, { url: "", tabId: 4 });
    assert.equal("currentPage" in c, false);
    assert.deepEqual(Object.keys(c).sort(), Object.keys(r).filter((k) => k !== "currentPage").sort(), "no new field");
    assert.deepEqual(closedRow(row("b", { url: "https://x.example/" })).page, { url: "" }, "a row with no tab");
    const none = row("c");
    assert.equal(closedRow(none), none, "a row naming no page is the same row");
    assert.equal(r.page.url, "https://vault.example/x", "the index's copy is not changed");
});

// --- which pass opens it ---

test("the latch starts closed and opens only when the pass begun last completes", () => {
    const l = new RowsLatch();
    assert.equal(l.closed(), true, "closed from the start");
    const a = l.begin();
    assert.equal(l.closed(), true);
    l.complete(a);
    assert.equal(l.closed(), false);
});

test("two switch changes: the older pass finishing last opens nothing, and finishing first opens nothing either", () => {
    const l = new RowsLatch();
    l.complete(l.begin());
    const older = l.begin(), newer = l.begin();
    l.complete(older);
    assert.equal(l.closed(), true, "the older pass judged a switch no longer in force");
    l.complete(newer);
    assert.equal(l.closed(), false);
    l.complete(older);
    assert.equal(l.closed(), false, "a stale completion after the newer one changes nothing");
});

test("a pass that never completes (it failed) leaves the latch closed, and a later pass opens it", () => {
    const l = new RowsLatch();
    l.complete(l.begin());
    l.begin();   // fails: complete is never called
    assert.equal(l.closed(), true);
    l.begin();   // fails again
    assert.equal(l.closed(), true, "a second failure stays closed");
    l.complete(l.begin());
    assert.equal(l.closed(), false);
});

test("rows are sent closed while it is closed; opening says whether any were, so they are sent again", () => {
    const l = new RowsLatch();
    const r = row("a", { url: "https://x.example/", tabId: 1 });
    assert.deepEqual(l.shown(r).page, { url: "", tabId: 1 });
    assert.equal(l.complete(l.begin()), true, "a row went out closed: send again");
    assert.equal(l.shown(r), r, "open: the row as it is");
    l.begin();
    assert.equal(l.complete(l.begin()), false, "nothing went out closed: nothing to send again");
    l.begin();
    l.shown(row("n"));
    assert.equal(l.complete(l.begin()), false, "a row naming no page sent while closed is not a reason to resend");
});

// --- the row an archive move stores ---

const X = "https://vault.example/secret", Y = "https://open.example/doc";

test("an archive move while the pass is in flight stores the index's row once it completes: withheld when covered", async () => {
    const l = new RowsLatch();
    l.complete(l.begin());
    const pass = l.begin();
    let finish;
    const settled = new Promise((r) => { finish = r; });
    const held = new Map([["a", row("a", { url: "", tabId: 3 })], ["b", row("b", { url: Y, tabId: 5 })]]);
    const put = archivedSummary(row("a", { url: X, tabId: 3 }), { latch: l, settled: () => settled, held: (h) => held.get(h), boundMs: 60_000 });
    const put2 = archivedSummary(row("b", { url: Y, tabId: 5 }, { url: Y }), { latch: l, settled: () => settled, held: (h) => held.get(h), boundMs: 60_000 });
    l.complete(pass);
    finish(true);
    assert.deepEqual((await put).page, { url: "", tabId: 3 }, "the pass withheld it: stored withheld");
    const b = await put2;
    assert.equal(b.page.url, Y, "control: an uncovered row keeps its page");
    assert.equal(b.currentPage, undefined, "the index's copy is the newer one");
});

test("an archive move whose pass fails stores the row closed, never open", async () => {
    const l = new RowsLatch();
    l.begin();
    const out = await archivedSummary(row("a", { url: X, tabId: 3 }, { url: X }), { latch: l, settled: () => Promise.reject(new Error("pass failed")), held: () => undefined, boundMs: 60_000 });
    assert.deepEqual(out.page, { url: "", tabId: 3 });
    assert.equal(out.currentPage, undefined);
});

test("an archive move whose pass never ends is not hung: after the bound it stores the row closed", async () => {
    const l = new RowsLatch();
    l.begin();
    const out = await archivedSummary(row("a", { url: X }), { latch: l, settled: () => new Promise(() => {}), held: () => undefined, boundMs: 20 });
    assert.deepEqual(out.page, { url: "" });
});

test("an archive move with the latch open and the row gone from the index stores it as it is", async () => {
    const l = new RowsLatch();
    l.complete(l.begin());
    const r = row("a", { url: Y });
    assert.equal(await archivedSummary(r, { latch: l, settled: () => Promise.resolve(), held: () => undefined, boundMs: 20 }), r);
});
