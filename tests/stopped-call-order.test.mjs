// stopped-call-order.test.mjs — every write of a delegated call that follows a wait reads the turn's stop in between.

// Stop does not wait for the call that is running, so any `await` in the worker's `delegateTool` (sw-run-host.ts) may be
// the one a stop lands in. This reads the source: each write after a wait has `turnStopped()` (or `refuseIfStopped`)
// between the two, or is counted below by name. A new write fails here until it has the check or is counted.
//
// What it does not see:
// - Flow. It reads order in the text, so a check in a branch the write does not pass through still counts.
// - A write whose name it does not know. It knows WRITE_CALL, WRITE_METHOD, and an assignment to something the call did
//   not declare.
// - What a called function writes after its own waits, but for the two fetch functions read below.
// What the checks give is driven in stopped-call-writes.test.mjs and stopped-call-runs.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import tsm from "@ts-morph/common";

const { ts } = tsm;
const SOURCE = readFileSync(new URL("../src/sw/sw-run-host.ts", import.meta.url), "utf8");
const WRITE_METHOD = /^(set|add|delete|push|clear|unshift|splice)$/;
const WRITE_CALL = /^(note|mark|grant|drop|set|hold|clear|take|record|remember|add|put|save|store|register|release|raise|pass|replay|forget|start|end|open|close|queue|mint|change)[A-Z]/;

const HOST_CHECK = /^(turnStopped\(\)|refuseIfStopped\(turnStopped\))$/;
/**
 * The writes of one function that follow a wait of a function they are in.
 * @param source the module
 * @param name the function
 * @param check what a stop check is written as there
 * @returns how many, their names, and those with no stop check in between, by name and count
 */
function writesAfterWaits(source, name = "delegateTool", check = HOST_CHECK) {
    const file = ts.createSourceFile("host.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let fn;
    const find = (n) => { if (ts.isPropertyAssignment(n) && n.name.getText() === name && ts.isFunctionLike(n.initializer)) fn = n.initializer; else if (ts.isVariableDeclaration(n) && n.name.getText() === name && n.initializer && ts.isArrowFunction(n.initializer)) fn = n.initializer; else if (ts.isFunctionDeclaration(n) && n.name?.text === name) fn = n; ts.forEachChild(n, find); };
    find(file);
    assert.ok(fn, `${name} is in the source`);
    const own = new Set(), waits = [], checks = [];
    const declare = (b) => { if (ts.isIdentifier(b)) own.add(b.text); else for (const e of b.elements) if (e.name) declare(e.name); };
    const scan = (n) => {
        // What a named function is handed is not its own: a write to it is a write.
        if (ts.isVariableDeclaration(n) || (ts.isParameter(n) && !(ts.isFunctionDeclaration(fn) && n.parent === fn))) declare(n.name);
        if (ts.isAwaitExpression(n)) waits.push(n);
        if (ts.isCallExpression(n) && check.test(n.getText())) checks.push(n);
        ts.forEachChild(n, scan);
    };
    scan(fn);
    const root = (e) => { while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) || ts.isCallExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression; return e.getText(); };
    const hostOf = (n) => { do n = n.parent; while (n !== fn && !ts.isFunctionLike(n)); return n; };
    const within = (n, host) => { for (; n; n = n.parent) if (n === host) return true; return false; };
    let after = 0; const unchecked = {}, names = new Set();
    const write = (n, name) => {
        // A change made by a function it is handed (`changeJsNames`) is written as that function ends: its check is in there.
        const by = ts.isCallExpression(n) ? n.arguments.filter((a) => ts.isFunctionLike(a)) : [];
        const at = n.getStart(), inside = checks.some((c) => by.some((f) => within(c, f)));
        const wait = Math.max(-1, ...waits.filter((w) => w.end <= at && within(n, hostOf(w))).map((w) => w.end));
        if (wait < 0) return;
        after++;
        names.add(name);
        if (!inside && !checks.some((c) => c.getStart() > wait && c.end <= at && within(n, hostOf(c)))) unchecked[name] = (unchecked[name] ?? 0) + 1;
    };
    const walk = (n) => {
        if (ts.isCallExpression(n)) {
            const c = n.expression, name = ts.isPropertyAccessExpression(c) ? c.name.text : ts.isIdentifier(c) ? c.text : "";
            if (ts.isPropertyAccessExpression(c) && WRITE_METHOD.test(name)) { if (!own.has(root(c.expression))) write(n, `${root(c.expression)}.${name}`); }
            else if (WRITE_CALL.test(name) && !own.has(name)) write(n, name);
        }
        if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment && !own.has(root(n.left))) write(n, `${root(n.left)} =`);
        ts.forEachChild(n, walk);
    };
    walk(fn);
    return { after, names, unchecked };
}

// --- the writes of delegateTool ---

test("every write of a delegated call after a wait reads the turn's stop in between, or is counted here", () => {
    const { after, names, unchecked } = writesAfterWaits(SOURCE);
    assert.ok(after > 20, `control: the writes are found (${after})`);
    assert.ok(names.has("markPythonBridged"), "control: the run's bridge mark is one of them");
    assert.deepEqual(unchecked, {
        "delegateStreams.delete": 1, "hasNavigated =": 1, "namedNav =": 1, addSub: 5, changeJsNames: 1, grantRunPython: 1, holdCardFocus: 3, noteCell: 1,
        noteRunFetchSeq: 1, passArrival: 2, recordRunLog: 3, takePyFacts: 1,
    });
});

test("control: a write added after a wait is found, one with the check is not, and a dropped check is", () => {
    const line = "await handOverSettled(tabId);";
    const before = writesAfterWaits(SOURCE), at = SOURCE.indexOf(line, SOURCE.indexOf("delegateTool: (name")) + line.length;
    const put = (more) => writesAfterWaits(`${SOURCE.slice(0, at)} ${more}${SOURCE.slice(at)}`);
    assert.equal(put("someMap.set(runId, 1);").unchecked["someMap.set"], 1);
    assert.equal(put("noteSomething(runId);").unchecked.noteSomething, 1);
    assert.equal(put("someLatch = true;").unchecked["someLatch ="], 1);
    assert.deepEqual(put("if (!turnStopped()) someMap.set(runId, 1);").unchecked, before.unchecked);
    assert.notDeepEqual(writesAfterWaits(SOURCE.replaceAll("turnStopped()", "false")).unchecked, before.unchecked);
});

// --- the writes of a read-only try, in the functions that make them ---

test("every write of a read-only try after a wait reads the turn's stop in between", () => {
    const seen = {};
    for (const name of ["readonlyTry", "tryPythonInside", "keepSurveyNames", "namesFor", "replayOps", "noTabExec"]) {
        const { names, unchecked } = writesAfterWaits(SOURCE, name);
        seen[name] = unchecked;
        assert.ok(names.size, `control: ${name} has a write after a wait`);
    }
    // Counted: `noteDispatch` reads the turn's signal itself, and a cell's grant is given in the same turn as its yes; the
    // other calls end or empty what is the call's own (its live sink, its grant), and `replayOps` is read by its own name.
    assert.deepEqual(seen, {
        readonlyTry: { "delegateStreams.delete": 1, replayOps: 1 },
        tryPythonInside: { grantRunPython: 2, noteDispatch: 1, takePyFacts: 1, takePyRefusal: 1 },
        keepSurveyNames: {}, namesFor: {}, replayOps: {}, noTabExec: {},
    });
});

// --- the writes of a fetch, in the functions that make them ---

const read = (file) => readFileSync(new URL(`../src/sw/${file}`, import.meta.url), "utf8");
test("a fetch's writes after a wait read the call's stop in between: its cache entry, and the approval of its ask", () => {
    const settle = writesAfterWaits(read("worker-tools.ts"), "settleFetch", /^stopped\(\)$/);
    assert.ok(settle.names.has("ctx.set"), [...settle.names].join());
    assert.deepEqual(settle.unchecked, {});
    const call = writesAfterWaits(read("sw-ml-fetch.ts"), "fetchCall", /^refuseEnded\(\)$/);
    assert.ok(call.names.has("grantRunFetch"), [...call.names].join());
    assert.deepEqual(call.unchecked, { recordRunLog: 1 }, "the run log's record of the fetch, counted");
});
