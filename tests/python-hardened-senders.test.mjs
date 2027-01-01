// python-hardened-senders.test.mjs — no product code starts a Python worker without the lockdown.
// Two halves: a message that leaves `hardened` out gets the locked worker (the offscreen document, imported for real under
// a mocked `chrome` and a fake `Worker`), and no message and no direct call in src/ asks for anything but the locked one.
// The source is parsed, not searched as text.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ts } from "../scripts/refactor/project.mjs";   // the 6.x compiler the refactor tools use: 7.x has no JS API

// The document arms reap timers on its workers; mocked, so none keeps the process alive.
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

const listeners = [];
const started = [];   // the `name` each worker was started with, which tells it whether to lock its realm
globalThis.Worker = class {
    constructor(url, options) { if (url.endsWith("python-worker.js")) started.push(options?.name); }
    postMessage() {}
    terminate() {}
};
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: () => Promise.resolve(undefined),
        onMessage: { addListener: (fn) => listeners.push(fn) },
    },
};
await import("../src/offscreen.ts");

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const STARTS = new Set(["PY_RUN", "PY_PREWARM"]);   // the messages whose `hardened` chooses the worker

const DIRECT = { ensureWorker: 1, runInWorker: 2 };   // the offscreen document's own calls that start a worker, and which argument locks it
const K = ts.SyntaxKind;
const bare = (node) => { while (ts.isParenthesizedExpression(node)) node = node.expression; return node; };

/**
 * What one source says: the start messages it builds, the direct calls that start a worker, and every place a worker
 * could be asked for unlocked: a `hardened` that is not a literal `true`, a spread that could replace it, a direct call
 * whose argument is not locked.
 */
function scan(text, name) {
    const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const starts = [], loose = [], calls = [];
    const at = (node) => `${name}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
    const keyOf = (n) => n && (ts.isComputedPropertyName(n) ? keyOf(bare(n.expression)) : ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : undefined);
    const named = (p, want) => keyOf(p.name) === want;
    /** The object literals a spread can only be (`{…}`, or a conditional between them), or null when it can be anything. */
    const literals = (node) => {
        const n = bare(node);
        if (ts.isObjectLiteralExpression(n)) return [n];
        if (!ts.isConditionalExpression(n)) return null;
        const [yes, no] = [literals(n.whenTrue), literals(n.whenFalse)];
        return yes && no && [...yes, ...no];
    };
    /** A start message's properties, spread literals included: nothing but a literal true, and no spread of unknown content after the last one. */
    const startMessage = (node) => {
        const sure = node.properties.findLastIndex((p) => ts.isPropertyAssignment(p) && named(p, "hardened") && p.initializer.kind === K.TrueKeyword);
        node.properties.forEach((p, i) => {
            if (ts.isSpreadAssignment(p)) {
                const inner = literals(p.expression);
                if (inner) inner.forEach(startMessage); else if (i > sure) loose.push(at(p));
            } else if (named(p, "hardened") && !(ts.isPropertyAssignment(p) && p.initializer.kind === K.TrueKeyword)) loose.push(at(p));
        });
    };
    /** Whether a direct call's argument locks the worker: `true`, `msg.hardened !== false`, or the enclosing function's own `hardened`. */
    const locks = (arg) => {
        if (!arg) return false;
        if (arg.kind === K.TrueKeyword) return true;
        if (ts.isBinaryExpression(arg)) return arg.getText() === "msg.hardened !== false";
        if (!ts.isIdentifier(arg) || arg.text !== "hardened") return false;
        let fn = arg.parent;
        while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
        return !!fn?.parameters.some((p) => p.name.getText() === "hardened");
    };
    const visit = (node) => {
        if (ts.isObjectLiteralExpression(node)) {
            const type = node.properties.find((p) => ts.isPropertyAssignment(p) && named(p, "type"))?.initializer;
            if (type && ts.isStringLiteralLike(type) && STARTS.has(type.text)) { starts.push(at(node)); startMessage(node); }
            for (const p of node.properties) if (named(p, "hardened") && ts.isPropertyAssignment(p) && p.initializer.kind === K.FalseKeyword) loose.push(at(p));
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === K.EqualsToken) {
            const to = bare(node.left);
            if ((ts.isPropertyAccessExpression(to) && to.name.text === "hardened") || (ts.isElementAccessExpression(to) && keyOf(bare(to.argumentExpression)) === "hardened" && ts.isStringLiteralLike(bare(to.argumentExpression)))) loose.push(at(node));
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && Object.hasOwn(DIRECT, node.expression.text)) {
            calls.push(node.expression.text);
            if (!locks(node.arguments[DIRECT[node.expression.text]])) loose.push(at(node));
        }
        ts.forEachChild(node, visit);
    };
    visit(file);
    return { starts, calls, loose: [...new Set(loose)] };
}

// --- a message that does not say ---

test("a start message that leaves `hardened` out gets the locked worker, and only a literal false gets the other", async () => {
    const startedBy = async (msg) => {
        started.length = 0;
        for (const fn of listeners) if (fn(msg, { id: "test" }, () => {}) === true) break;
        for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
        return [...started];
    };
    for (const type of STARTS) {
        const msg = { type, code: "pass", tables: null };
        assert.deepEqual(await startedBy({ ...msg, principal: `${type}-absent` }), ["readonly"], `${type}, absent`);
        assert.deepEqual(await startedBy({ ...msg, principal: `${type}-odd`, hardened: 0 }), ["readonly"], `${type}, a falsy value that is not false`);
        assert.deepEqual(await startedBy({ ...msg, principal: `${type}-false`, hardened: false }), ["full"], `${type}, positive control: the other worker can be told apart`);
    }
});

// --- the senders in src/ ---

test("every message and every direct call that starts a Python worker asks for the locked one", () => {
    const found = readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f)).map((f) => scan(readFileSync(`${SRC}${f}`, "utf8"), f));
    assert.ok(found.flatMap((f) => f.starts).length > 0, "no sender found: the scan reads nothing");
    for (const call of Object.keys(DIRECT)) assert.ok(found.some((f) => f.calls.includes(call)), `no call of ${call} found: the scan reads nothing`);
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

test("the scan reads a computed and an element-access `hardened`, and a spread that could replace it", () => {
    const loose = (text) => scan(text, "x.ts").loose.length;
    assert.equal(loose('send({ type: "PY_RUN", ["hardened"]: false })'), 1);
    assert.equal(loose('const m = { type: "PY_RUN" }; m["hardened"] = false; send(m)'), 1);
    assert.equal(loose('send({ type: "PY_RUN", hardened: true, ...(payload?.options ?? {}) })'), 1);
    assert.equal(loose('send({ type: "PY_RUN", hardened: true, ...(a ? { b: 1 } : rest) })'), 1);
    assert.equal(loose('send({ type: "PY_RUN", hardened: true, ...(a ? { hardened: b } : {}) })'), 1);
    assert.equal(loose('send({ type: "PY_RUN", ...rest })'), 1, "no `hardened` of its own: the spread may bring one");
    assert.equal(loose('send({ type: "PY_RUN", ...rest, hardened: true })'), 0, "a spread before it is replaced");
    assert.equal(loose('send({ type: "PY_RUN", hardened: true, ...(a ? { b: 1 } : {}), ...{ c: 2 } })'), 0);
});

test("the scan reads the argument that locks a worker in each direct call", () => {
    const loose = (text) => scan(text, "x.ts").loose.length;
    for (const arg of ["false", "msg.hardened", "!full", "hardened"]) {
        assert.equal(loose(`ensureWorker(p, ${arg})`), 1, `ensureWorker, ${arg}`);
        assert.equal(loose(`runInWorker(code, null, ${arg})`), 1, `runInWorker, ${arg}`);
    }
    assert.equal(loose("ensureWorker(p)"), 1, "no argument");
    for (const arg of ["true", "msg.hardened !== false"]) {
        assert.equal(loose(`ensureWorker(p, ${arg})`), 0, `ensureWorker, ${arg}`);
        assert.equal(loose(`runInWorker(code, null, ${arg})`), 0, `runInWorker, ${arg}`);
    }
    assert.equal(loose("function f(p, hardened) { ensureWorker(p, hardened); }"), 0, "the function's own parameter passed on");
});
