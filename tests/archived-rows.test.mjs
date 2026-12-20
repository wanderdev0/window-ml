// archived-rows.test.mjs — the rules for what an archived row may show under privacy mode (src/session/archived-rows.ts):
// a covered row names no page in a list and is left out of a search, a search reads on past covered rows, and a page
// judged while the switch changed is judged again or fails closed. Through the worker: privacy-archived-rows-sw.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";

const { archivedRowsShown, archivedPage } = await import("../src/session/archived-rows.ts");

const X = "https://vault.example/secret", Y = "https://open.example/doc";
const row = (hash, lastTs, url, snippet) => ({ summary: { id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: lastTs - 1, lastTs, pendingApprovals: 0, page: { url, title: "T", tabId: 3 }, currentPage: { url } }, ...(snippet ? { snippet } : {}) });
const coversX = async (s) => s.page?.url === X || s.currentPage?.url === X;
/** An archive of `rows` (newest first), answered as db.ts `listArchived` pages it: last activity before `before`. */
const archive = (rows) => {
    const calls = [];
    return { calls, read: async (o) => { calls.push(o); return rows.filter((r) => r.summary.lastTs < (o.before ?? Infinity)).slice(0, o.limit); } };
};

// --- one batch of rows ---

test("a covered row in a list names no page, with no field added; an uncovered row is as stored", async () => {
    const out = await archivedRowsShown([row("a", 2, X), row("b", 1, Y)], false, coversX);
    assert.deepEqual(out[0].summary.page, { url: "", tabId: 3 });
    assert.equal("currentPage" in out[0].summary, false);
    assert.deepEqual(Object.keys(out[0].summary).sort(), Object.keys(row("a", 2, X).summary).filter((k) => k !== "currentPage").sort());
    assert.deepEqual(out[1], row("b", 1, Y));
});

// --- a page of the archive ---

test("a page judged while a pass began is judged again with the switch as it now is", async () => {
    let begun = 0, covers = Y;
    const a = archive([row("a", 2, X), row("b", 1, Y)]);
    const covered = async (s) => { const c = s.page?.url === covers; if (begun === 0) { begun = 1; covers = X; } return c; };
    const out = await archivedPage({ limit: 5 }, { read: a.read, covered, epoch: () => begun });
    assert.equal(a.calls.length, 2, "read again");
    assert.equal(out.find((r) => r.summary.id.hash === "a").summary.page.url, "", "judged by the switch in force");
    assert.equal(out.find((r) => r.summary.id.hash === "b").summary.page.url, Y);
});

test("a page judged while passes keep beginning fails closed: a list names no page, a search finds nothing", async () => {
    let begun = 0;
    const a = archive([row("a", 2, X), row("b", 1, Y, "«w»")]);
    const covered = async () => { begun++; return false; };
    const listed = await archivedPage({ limit: 5 }, { read: a.read, covered, epoch: () => begun });
    assert.deepEqual(listed.map((r) => r.summary.page.url), ["", ""]);
    assert.equal(listed.some((r) => "snippet" in r), false);
    const searched = await archivedPage({ limit: 5, query: "w" }, { read: a.read, covered, epoch: () => begun });
    assert.deepEqual(searched, []);
});
