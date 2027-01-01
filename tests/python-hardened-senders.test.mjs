// python-hardened-senders.test.mjs — no product code starts a Python worker without the lockdown.
// A message that leaves `hardened` out gets the locked worker (src/offscreen.ts reads it as `!== false`), so what is held
// here is that no message in src/ sets it to anything but a literal `true`. The source is parsed, not searched as text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ts } from "../scripts/refactor/project.mjs";   // the 6.x compiler the refactor tools use: 7.x has no JS API

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const STARTS = new Set(["PY_RUN", "PY_PREWARM"]);   // the messages whose `hardened` chooses the worker

/** What one source says: the start messages it builds, and every `hardened` a message or a payload sets to another value than `true`. */
function scan(text, name) {
    const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const starts = [], loose = [];
    const at = (node) => `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    const named = (p, want) => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === want;
    const visit = (node) => {
        if (ts.isObjectLiteralExpression(node)) {
            const type = node.properties.find((p) => ts.isPropertyAssignment(p) && named(p, "type"))?.initializer;
            const start = !!type && ts.isStringLiteral(type) && STARTS.has(type.text);
            if (start) starts.push(at(node));
            for (const p of node.properties.filter((x) => named(x, "hardened"))) {
                const value = ts.isPropertyAssignment(p) ? p.initializer : null;   // null: shorthand, its value is not in the text
                if (value?.kind === ts.SyntaxKind.FalseKeyword || (start && value?.kind !== ts.SyntaxKind.TrueKeyword)) loose.push(at(p));
            }
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === "hardened") loose.push(at(node));
        ts.forEachChild(node, visit);
    };
    visit(file);
    return { starts, loose };
}

// --- the senders in src/ ---

test("every message that starts a Python worker asks for the locked one", () => {
    const found = readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f)).map((f) => scan(readFileSync(`${SRC}${f}`, "utf8"), f));
    assert.ok(found.flatMap((f) => f.starts).length > 0, "no sender found: the scan reads nothing");
    assert.deepEqual(found.flatMap((f) => f.loose), []);
});

// --- the scan itself ---

test("the scan reports a false, a computed, a shorthand and an assigned `hardened`, and passes a true or a missing one", () => {
    const loose = (text) => scan(text, "x.ts").loose.length;
    assert.equal(loose('send({ type: "PY_RUN", hardened: false })'), 1);
    assert.equal(loose('send({ type: "PYTHON_EXEC", payload: { hardened: false } })'), 1);
    assert.equal(loose('send({ type: "PY_RUN", hardened: !full })'), 1);
    assert.equal(loose('send({ type: "PY_PREWARM", hardened })'), 1);
    assert.equal(loose('const m = { type: "PY_RUN" }; m.hardened = false; send(m)'), 1);
    assert.equal(loose('send({ type: "PY_RUN", hardened: true }); send({ type: "PY_RUN" })'), 0);
});
