// stopped-call-order.test.mjs — every write of a delegated call that follows a wait reads the turn's stop in between.

// Stop does not wait for the call that is running, so any `await` in the worker's `delegateTool` (sw-run-host.ts) may be
// the one a stop lands in. This reads the source: each write after a wait has `turnStopped()` (or `refuseIfStopped`)
// between the two, or is counted below by name. A new write fails here until it has the check or is counted.
//
// What it does not see:
// - Flow. It reads order in the text, so a check in a branch the write does not pass through still counts.
// - A write whose name it does not know. It knows WRITE_CALL, WRITE_METHOD, and an assignment to something the call did
//   not declare.
// - What a called function writes after its own waits. That is that function's to check.
// What the checks give is driven in stopped-call-writes.test.mjs and stopped-call-runs.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import tsm from "@ts-morph/common";

const { ts } = tsm;
const SOURCE = readFileSync(new URL("../src/sw/sw-run-host.ts", import.meta.url), "utf8");
const WRITE_METHOD = /^(set|add|delete|push|clear|unshift|splice)$/;
const WRITE_CALL = /^(note|mark|grant|drop|set|hold|clear|take|record|remember|add|put|save|store|register|release|raise|pass|replay|forget|start|end|open|close|queue|mint)[A-Z]/;

/** The writes of `delegateTool` in `source` that follow a wait of a function they are in: how many, and those with no stop check in between, by name and count. */
function writesAfterWaits(source) {
    const file = ts.createSourceFile("host.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    let fn;
    const find = (n) => { if (ts.isPropertyAssignment(n) && n.name.getText() === "delegateTool") fn = n.initializer; ts.forEachChild(n, find); };
    find(file);
    assert.ok(fn, "delegateTool is in the source");
    const own = new Set(), waits = [], checks = [];
    const declare = (b) => { if (ts.isIdentifier(b)) own.add(b.text); else for (const e of b.elements) if (e.name) declare(e.name); };
    const scan = (n) => {
        if (ts.isVariableDeclaration(n) || ts.isParameter(n)) declare(n.name);
        if (ts.isAwaitExpression(n)) waits.push(n);
        if (ts.isCallExpression(n) && /^(turnStopped\(\)|refuseIfStopped\(turnStopped\))$/.test(n.getText())) checks.push(n);
        ts.forEachChild(n, scan);
    };
    scan(fn);
    const root = (e) => { while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) || ts.isCallExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression; return e.getText(); };
    const hostOf = (n) => { do n = n.parent; while (n !== fn && !ts.isFunctionLike(n)); return n; };
    const within = (n, host) => { for (; n; n = n.parent) if (n === host) return true; return false; };
    let after = 0; const unchecked = {};
    const write = (n, name) => {
        const at = n.getStart();
        const wait = Math.max(-1, ...waits.filter((w) => w.end <= at && within(n, hostOf(w))).map((w) => w.end));
        if (wait < 0) return;
        after++;
        if (!checks.some((c) => c.getStart() > wait && c.end <= at && within(n, hostOf(c)))) unchecked[name] = (unchecked[name] ?? 0) + 1;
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
    return { after, unchecked };
}

// --- the writes of delegateTool ---

test("every write of a delegated call after a wait reads the turn's stop in between, or is counted here", () => {
    const { after, unchecked } = writesAfterWaits(SOURCE);
    assert.ok(after > 20, `control: the writes are found (${after})`);
    assert.deepEqual(unchecked, {
        "delegateStreams.delete": 1, "hasNavigated =": 1, "namedNav =": 1, addSub: 5, grantRunPython: 1, holdCardFocus: 3, noteCell: 1,
        noteRunFetchSeq: 1, noteViewAsks: 1, passArrival: 2, recordRunLog: 3, takePyFacts: 1,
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
