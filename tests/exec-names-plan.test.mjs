// exec-names-plan.test.mjs — what a run's kept names mean for its next exec: the refusals, the loss lines, the record
// after an exec, and its store (src/sw/js-names-plan.ts, sw-js-names.ts; docs/spec/ONE_EXECUTOR.md section 9).

import test from "node:test";
import assert from "node:assert/strict";
import { scriptNames } from "../src/sw/js-names.ts";
import { afterExec, afterPageExec, emptyRecord, keptNameIn, lose, namesRefusal, notKeptLine, pageNameHint, readRecord, settle, tellLost } from "../src/sw/js-names-plan.ts";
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
    assert.equal(surveyMayEnterPage(js, keptName), false);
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
