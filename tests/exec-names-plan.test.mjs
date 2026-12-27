// exec-names-plan.test.mjs — what a run's kept names mean for its next exec: the refusals, the loss lines, the record
// after an exec, and its store (src/sw/js-names-plan.ts, sw-js-names.ts; docs/spec/ONE_EXECUTOR.md section 9).

import test from "node:test";
import assert from "node:assert/strict";
import { scriptNames } from "../src/sw/js-names.ts";
import { afterExec, afterPageExec, afterSurvey, emptyRecord, keptNameIn, lose, namesRefusal, notKeptLine, pageNameHint, readRecord, placeOf, settle, surveyReach, tellLost, usedNames } from "../src/sw/js-names-plan.ts";
import { CopyShelf, readCopies } from "../src/sw/js-names-copies.ts";
import { buildCopy, takeCopy, COPY_ALL_MAX, COPY_MAX } from "../src/readonly-exec/name-copy.ts";
import { routeExec, surveyMayEnterPage, pageGlobalHint } from "../src/sw/exec-routing.ts";

const HOME = { documentId: "D1", how: "userScripts" };
/** The record after a script ran to its end in the home world. */
const after = (r, js, step = 1, world = HOME) => {
    const s = scriptNames(js), kept = s.declared.map((d) => d.name);
    const held = [...new Set([...Object.keys(r.names), ...kept])].filter((n) => !s.deletes.includes(n));
    return afterExec(r, s, { kept, full: [], held }, { world, step });
};
const refusal = (js, r) => namesRefusal(scriptNames(js), r);

// --- the record ---

test("a declaration, an assignment and a delete each move the record; a read or a change in place does not", () => {
    let r = after(emptyRecord(), "const rows = [], f = () => 1", 1);
    assert.deepEqual({ ...r.names }, { rows: { kind: "const", step: 1 }, f: { kind: "const", step: 1 } });
    r = after(r, "rows.push(1); f()", 2);
    assert.equal(r.names.rows.step, 1);
    r = after(after(r, "let n = 1", 3), "n++", 4);
    assert.equal(r.names.n.step, 4);
    r = after(r, "delete f", 5);
    assert.deepEqual(Object.keys(r.names), ["rows", "n"]);
});

test("a name another exec left while this one ran is not dropped by this one's older report", () => {
    const r = after(emptyRecord(), "const late = 1", 2);
    const s = scriptNames("const slow = 1");
    const out = afterExec(r, s, { kept: ["slow"], full: [], held: ["slow"] }, { world: HOME, step: 1 });
    assert.deepEqual(Object.keys(out.names).sort(), ["late", "slow"]);
});

test("a stored record is read back; anything else is a record of nothing", () => {
    const r = after(emptyRecord(), "const constructor = 1");
    assert.deepEqual(readRecord(JSON.parse(JSON.stringify(r))), r);
    for (const v of [undefined, null, 3, {}, { v: 2, names: {}, lost: {}, untold: [], page: [] }]) assert.deepEqual(readRecord(v), emptyRecord());
    assert.equal(keptNameIn(scriptNames("toString; hasOwnProperty"), emptyRecord()), undefined);
});

// --- names that went ---

test("another document or another mechanism loses the names; the same world does not", () => {
    const r = after(emptyRecord(), "const rows = 1");
    assert.equal(settle(r, HOME), r);
    assert.equal(settle(r, { ...HOME, documentId: "D2" }).lost.rows, "page");
    assert.equal(settle(r, { ...HOME, how: "cdp" }).lost.rows, "world");
    assert.equal(settle(emptyRecord(), HOME).untold.length, 0);
});

test("the next exec is told once, by reason, at most eight names, and not of one it declares", () => {
    const names = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const r = lose(after(emptyRecord(), `let ${names.join(", ")}`), "page");
    const { lines, record } = tellLost(r, scriptNames("const n0 = 1"));
    assert.deepEqual(lines, ["The page changed: names from earlier execs are gone (`n1`, `n2`, `n3`, `n4`, `n5`, `n6`, `n7`, `n8`, and 3 more)."]);
    assert.deepEqual(tellLost(record, null).lines, []);
    const one = after(emptyRecord(), "const rows = 1");
    assert.deepEqual(tellLost(lose(one, "world"), null).lines, ["The isolated world was replaced: names from earlier execs are gone (`rows`)."]);
    assert.deepEqual(tellLost(lose(one, { idleMin: 30 }), null).lines, ["Idle for 30 min: names from earlier execs are gone (`rows`)."]);
});

test("a script that uses a lost name is refused; typeof alone, a declaration and a declared one after are not", () => {
    const r = lose(after(emptyRecord(), "const el = 1"), "page");
    assert.equal(refusal("el.click()", r), "Error: `el` from an earlier exec is gone: the page changed. Nothing ran. Declare it again.");
    assert.equal(refusal("el.click()", tellLost(r, null).record), "Error: `el` from an earlier exec is gone: the page changed. Nothing ran. Declare it again.", "still refused once told");
    assert.equal(refusal("typeof el", r), null);
    assert.equal(refusal("const el = 2; el", r), null);
    const back = after(r, "const el = 2");
    assert.equal(refusal("el", back), null);
    assert.deepEqual([Object.keys(back.lost), back.untold], [[], []]);
});

// --- delete ---

test("delete of a kept name runs; of a name nobody left, or one the script declares, is refused", () => {
    const r = after(emptyRecord(), "const rows = 1");
    assert.equal(refusal("delete rows", r), null);
    assert.equal(refusal("delete cols", r), "Error: `delete cols`: no earlier exec left a name `cols`. Nothing ran.");
    assert.equal(refusal("const rows = 1; delete rows", r), "Error: `delete rows`: this script declares `rows`, and delete drops only a name from an earlier exec. Nothing ran. Put it inside { } to not keep it.");
    assert.equal(refusal("delete obj.key", r), null);
});

// --- the route ---

test("a kept name sends an exec to the isolated world, or it is refused; it never enters the page's", () => {
    const r = after(emptyRecord(), "const rows = 1"), js = "rows.length", keptName = keptNameIn(scriptNames(js), r);
    const both = { userScripts: true, cdp: true }, none = { userScripts: false, cdp: false };
    assert.equal(keptName, "rows");
    assert.deepEqual(routeExec(js, true, both, { keptName }), { where: "isolated", how: "userScripts", reason: "kept-name" });
    assert.equal(routeExec(js, true, both, { keptName, world: "page" }).result, "Error: `rows` is kept from an earlier exec, and world: \"page\" has no such names. Nothing ran. Omit world, or declare it again.");
    assert.equal(routeExec(js, true, none, { keptName }).result, "Error: `rows` is kept from an earlier exec, and no isolated world is available to read it in. Nothing ran. Declare it again.");
    for (const world of [undefined, "page", "isolated"]) for (const defaultWorld of ["page", "isolated"]) for (const iso of [both, none, { userScripts: false, cdp: true }])
        for (const approved of [true, false]) for (const src of [js, "rows + @tool:abc1234", "ml.sh.run(rows)"])
            assert.notEqual(routeExec(src, approved, iso, { keptName, world, defaultWorld }).where, "main", JSON.stringify([src, world, defaultWorld, iso, approved]));
    assert.equal(surveyMayEnterPage(js, false, keptName), false);
    assert.equal(surveyMayEnterPage(js), true);
});

test("a pointer script that uses a kept name has no fallback to the page's world", () => {
    const none = { userScripts: false, cdp: false };
    assert.equal(routeExec("rows + @tool:abc1234", true, none, { keptName: "rows" }).where, "refused");
    assert.equal(routeExec("@tool:abc1234", true, none, {}).where, "main", "without the name it falls back as before");
});

test("a page global missing in a script moved for a kept name gets the hint that fits it", () => {
    const route = { where: "isolated", reason: "kept-name" };
    assert.equal(pageGlobalHint(route, "The exec threw: ReferenceError: jQuery is not defined"), "Page globals need world: \"page\", which has no names from earlier execs.");
    assert.equal(pageGlobalHint(route, "The exec threw: TypeError: Cannot read properties of undefined"), "");
});

test("a name declared in the page's world is hinted at after a ReferenceError, until it is kept", () => {
    const r = afterPageExec(emptyRecord(), scriptNames("const rows = 1"));
    const err = "The exec threw: ReferenceError: rows is not defined";
    assert.equal(pageNameHint(err, r), "`rows` was declared in the page's world, which keeps no names. Declare it again.");
    for (const as of ["Error: rows is not defined (line 1)", "Error: The exec threw (via CDP): ReferenceError: rows is not defined"])
        assert.match(pageNameHint(as, r), /^`rows` was declared/, as);
    assert.equal(pageNameHint("ReferenceError: other is not defined", r), "");
    assert.equal(pageNameHint(err, after(r, "const rows = 1")), "");
    assert.equal(afterPageExec(r, scriptNames("1 + 1")), r);
});

test("a name there was no room for is named", () => {
    assert.equal(notKeptLine([]), "");
    assert.equal(notKeptLine(["rows"]), "Not kept for later execs: `rows` (256 names are kept already; delete one).");
});

// --- what read-only execs leave ---

const copyOf = (v) => takeCopy(v, COPY_MAX).copy;
const shelf = (copies = {}, elsewhere = 0) => new CopyShelf(copies, elsewhere);
/** The run after a survey that left `put` (values), could not keep `not` (name to why) and deleted `deleted`. */
const surveyed = (r, js, { put = {}, not = {}, deleted = [], step = 1, copies = shelf(), reach } = {}) =>
    afterSurvey(r, scriptNames(js), { put: Object.fromEntries(Object.entries(put).map(([n, v]) => [n, copyOf(v)])), not, deleted }, { step, reach }, copies);

test("a page or mechanism that goes takes the home names and leaves the read-only ones", () => {
    const r = surveyed(after(emptyRecord(), "const el = 1"), "const rows = [1]", { put: { rows: [1] }, step: 2 }).record;
    const gone = settle(r, { ...HOME, documentId: "D2" });
    assert.deepEqual([Object.keys(gone.names), Object.keys(gone.lost), gone.untold], [["rows"], ["el"], ["el"]]);
    assert.equal(refusal("rows.length", gone), null);
});

test("a read-only exec that declares or deletes a home name leaves the world's old one to be dropped, until it is", () => {
    const r = after(emptyRecord(), "const rows = 1, cols = 2, f = 3");
    const s = surveyed(r, "const rows = [2]; delete cols", { put: { rows: [2] }, deleted: ["cols"], step: 2 }).record;
    assert.deepEqual([s.stale.sort(), s.names.rows, "cols" in s.names], [["cols", "rows"], { kind: "const", step: 2, data: true }, false]);
    const js = scriptNames("f"), end = (held) => ({ kept: [], full: [], held });
    assert.deepEqual(afterExec(s, js, end(["f"]), { world: HOME, step: 3 }).stale, [], "dropped there");
    assert.deepEqual(afterExec(s, js, end(["f", "rows"]), { world: HOME, step: 3 }).stale, ["rows"], "a script that began before the survey still holds it");
});

test("a name declared again where it cannot be kept is no longer the old one", () => {
    const r = after(emptyRecord(), "const rows = 1");
    for (const [what, out] of [["an element", surveyed(r, "const rows = 0", { not: { rows: "kind" } }).record], ["over the bound", surveyed(r, "const rows = 0", { not: { rows: "large" } }).record]]) {
        assert.equal("rows" in out.names, false, what);
        assert.deepEqual(out.stale, ["rows"], what);
    }
    assert.match(pageNameHint("ReferenceError: rows is not defined", surveyed(r, "const rows = 0", { not: { rows: "kind" } }).record), /^`rows` was an element or a function in a read-only exec, which keeps only data\. Declare it again\./);
});

test("an approved exec makes a read-only name it was given live, unless a survey wrote it meanwhile", () => {
    const r = surveyed(emptyRecord(), "let rows = [1]", { put: { rows: [1] }, step: 1 }).record;
    const js = scriptNames("rows.push(2)"), end = { kept: [], full: [], held: ["rows"] }, at = { world: HOME, step: 3, given: new Map([["rows", 1]]) };
    assert.deepEqual(afterExec(r, js, end, at).names.rows, { kind: "let", step: 1 });
    const later = surveyed(r, "rows = [5]", { put: { rows: [5] }, step: 2 }).record, out = afterExec(later, js, end, at);
    assert.deepEqual([out.names.rows, out.stale], [{ kind: "let", step: 2, data: true }, ["rows"]]);
});

test("an approved exec's end refreshes the copies of the home names, and one with none any more loses its old one", () => {
    const copies = shelf();
    const run = (r, js, held, took, step) => afterExec(r, scriptNames(js), { kept: scriptNames(js).declared.map((d) => d.name), full: [], held, copies: took }, { world: HOME, step }, copies);
    let r = run(emptyRecord(), "const a = {}, b = []", ["a", "b"], [["a", copyOf({})], ["b", copyOf([])]], 1);
    assert.deepEqual(Object.keys(copies.copies), ["a", "b"]);
    r = run(r, "a.f = () => 1; b.push(1)", ["a", "b"], [["b", copyOf([1])]], 2);
    assert.deepEqual([Object.keys(copies.copies), buildCopy(copies.copies.b.copy)], [["b"], [1]]);
});

test("a full run says which names had no room, and a read-only name takes a home copy's room before it is refused", () => {
    const big = "x".repeat(200 * 1024), copies = shelf();
    let r = after(emptyRecord(), "const a = 0, b = 0, c = 0, d = 0");
    for (const n of ["a", "b", "c", "d"]) assert.equal(copies.put(n, copyOf(big)), true);
    r = surveyed(r, "const rows = ''", { put: { rows: big }, copies }).record;
    assert.equal(r.names.rows.data, true);
    let out;
    for (const n of ["r2", "r3", "r4", "r5", "r6"]) { out = surveyed(r, `const ${n} = ''`, { put: { [n]: big }, copies }); r = out.record; }
    assert.deepEqual([out.large, "r6" in r.names, Object.keys(copies.copies)], [["r6"], false, ["rows", "r2", "r3", "r4", "r5"]]);
    assert.equal(notKeptLine([], ["r6"]), "Not kept for later execs: `r6` (too large).");
    const full = after(emptyRecord(), `let ${Array.from({ length: 256 }, (_, i) => `n${i}`).join(", ")}`);
    assert.deepEqual(surveyed(full, "const one = 1", { put: { one: 1 } }).full, ["one"]);
    assert.deepEqual(surveyed(full, "const n3 = 1", { put: { n3: 1 } }).full, [], "a name it has already is no new one");
    assert.equal(shelf({}, COPY_ALL_MAX).put("a", copyOf(1)), false, "every run's copies share one bound");
    assert.deepEqual(Object.keys(readCopies({ a: { copy: copyOf(1), bytes: 9 }, b: 3, c: null })), ["a"]);
});

// --- where a name's data may go ---

test("a page's data enters only pages of its place; a home name's or ml's enters none; plain data any", () => {
    const names = { home: { kind: "const", step: 1 }, plain: { kind: "const", step: 1, data: true }, a: { kind: "const", step: 1, data: true, reach: "https://a" }, b: { kind: "const", step: 1, data: true, reach: "https://b" }, none: { kind: "const", step: 1, data: true, reach: "none" } };
    const r = { ...emptyRecord(), names };
    const at = (js) => { const q = surveyReach(scriptNames(js), r); return [q.mayEnter("https://a"), q.leaves(), q.leaves("https://a")]; };
    assert.deepEqual(at("1"), [true, undefined, "https://a"]);
    assert.deepEqual(at("plain"), [true, undefined, "https://a"]);
    assert.deepEqual(at("a + plain"), [true, "https://a", "https://a"]);
    assert.deepEqual(at("b").slice(0, 2), [false, "https://b"]);
    assert.deepEqual(at("a + b").slice(0, 2), [false, "none"]);
    assert.deepEqual(at("home").slice(0, 2), [false, "none"]);
    assert.deepEqual(at("none").slice(0, 2), [false, "none"]);
    assert.deepEqual(at("ml.config()").slice(0, 2), [true, "none"]);
    assert.deepEqual(usedNames(scriptNames("a; delete b; zz"), r), ["a"]);
    assert.deepEqual([placeOf("https://a/x?y", "D1"), placeOf("file:///x", "D1"), placeOf("file:///x", undefined), placeOf("", undefined)], ["https://a", "document D1", "none", "none"]);
});
