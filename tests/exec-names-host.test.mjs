// exec-names-host.test.mjs — names that last across a run's execs, through the real worker on one worker-built run per
// path (isolated-harness.mjs): the route, the refusals and what the model reads (docs/spec/ONE_EXECUTOR.md section 9).

import test from "node:test";
import assert from "node:assert/strict";
import { runOn, SITE_URL } from "./isolated-harness.mjs";

const T = { timeout: 30000 };
const NONE = { fetches: [] };
const iso = (js) => ({ name: "exec", script: () => js, world: "isolated" });
const plain = (js) => ({ name: "exec", script: () => js });
const page = (js) => ({ name: "exec", script: () => js, world: "page" });
const value = (r) => r.split("\n\n(Ran in")[0];

// --- names persist ---

for (const path of ["userScripts", "cdp"]) {
    test(`${path}: a later exec uses, changes and deletes an earlier one's names, and runs isolated for it with no world named`, T, async () => {
        const { results, log } = await runOn(path, [
            iso("let rows = [1, 2]; const add = (x) => rows.push(x); rows.length"),
            plain("add(3); rows.length"),
            plain("rows = [9]; rows[0]"),
            plain("delete add; typeof add"),
            plain("typeof rows"),
        ], NONE);
        assert.deepEqual(results.map(value), ["2", "3", "9", "undefined", "object"], results.join("\n---\n"));
        assert.deepEqual(log.map((l) => `${l.kind}:${l.reason}`), ["exec-isolated:requested", ...Array(4).fill("exec-isolated:kept-name")]);
    });

    test(`${path}: a script that throws leaves what it had set`, T, async () => {
        const { results } = await runOn(path, [iso("const a = 1; null.x; const b = 2"), plain("a")], NONE);
        assert.match(results[0], /TypeError/);
        assert.equal(value(results[1]), "1");
    });
}

// --- refused before it runs ---

test("a kept name with world page, a delete of a name nobody left and one the script declares are refused, and nothing ran", T, async () => {
    const { results, log } = await runOn("userScripts", [
        iso("const rows = [1]"),
        page("rows.push(2)"),
        plain("delete cols"),
        plain("rows.push(3); { const x = 1 } const y = 1; delete y"),
        plain("rows.length"),
    ], NONE);
    assert.match(results[1], /^Error: `rows` is kept from an earlier exec, and world: "page" has no such names\. Nothing ran\./);
    assert.match(results[2], /^Error: `delete cols`: no earlier exec left a name `cols`\. Nothing ran\./);
    assert.match(results[3], /^Error: `delete y`: this script declares `y`/);
    assert.equal(value(results[4]), "1");
    assert.equal(log.filter((l) => l.kind === "exec-main").length, 0);
});

test("after a navigation the next exec is told once, and one that uses a lost name is refused until it is declared again", T, async () => {
    const { results } = await runOn("userScripts", [
        iso("const rows = [1], el = 2"),
        iso("1 + 1"),
        plain("rows.length"),
        iso("typeof rows"),
        iso("const rows = [1, 2, 3]"),
        plain("rows.length"),
    ], { ...NONE, between: (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); } });
    assert.match(results[1], /^2\n/);
    assert.match(results[1], /The page changed: names from earlier execs are gone \(`rows`, `el`\)\./);
    assert.match(results[2], /^Error: `rows` from an earlier exec is gone: the page changed\. Nothing ran\. Declare it again\./);
    for (const r of results.slice(2)) assert.doesNotMatch(r, /names from earlier execs are gone/);
    assert.equal(value(results[5]), "3");
});

// --- the page's world and read-only scripts ---

test("a plain exec on an approved page runs in the page's world, and a name it declared is hinted at when it is missing", T, async () => {
    const { results, log } = await runOn("userScripts", [plain("const total = 5; return total"), plain("return total"), iso("total"), plain("return other")], NONE);
    const hint = /`total` was declared in the page's world, which keeps no names\. Declare it again\./;
    assert.equal(results[0], "value: 5");
    assert.match(results[1], /^Error: total is not defined/);
    assert.match(results[1], hint);
    assert.match(results[2], hint, "an isolated exec that looks for it is told the same");
    assert.doesNotMatch(results[3], /was declared in the page's world/);
    assert.deepEqual(log.map((l) => l.kind), ["exec-main", "exec-main", "exec-isolated", "exec-main"]);
});

/** A run whose read-only execs are answered with no prompt, on a browser that has an isolated world: every survey the
 *  page is sent, and every script a person was asked about. The first script is outside the dialect, so it is asked. */
async function surveyed(scripts, between) {
    const asked = [];
    const out = await runOn("userScripts", [iso("const rows = [1, 2]; globalThis.mark = 1; rows.length"), ...scripts],
        { ...NONE, between, configExtra: { autoApproveReadonly: true }, onApproval: (e) => { asked.push(e.arguments?.js); return true; } });
    const pageSurveys = out.log.filter((l) => l.kind === "readonly-page").length;
    return { ...out, asked: asked.length, pageSurveys };
}

test("a read-only script that uses a kept name is asked for, and is not surveyed by the page", T, async () => {
    const control = await surveyed([plain("document.title")]);
    assert.ok(control.pageSurveys > 0, `positive control: a survey that needs the page is sent there: ${JSON.stringify(control.log)}`);
    const { results, asked, pageSurveys } = await surveyed([plain("rows.length + document.title.length * 0")]);
    assert.equal(pageSurveys, 0);
    assert.equal(asked, 2, results.join("\n---\n"));
});

test("a read-only script that uses a lost name is refused, and is not surveyed by the page, where an element's id answers to it", T, async () => {
    const { results, asked, pageSurveys } = await surveyed([plain("rows.length")], (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); });
    assert.match(results[1], /^Error: `rows` from an earlier exec is gone: the page changed\./);
    assert.deepEqual([asked, pageSurveys], [1, 0]);
});
