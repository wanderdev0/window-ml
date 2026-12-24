// trusted-window-reads.test.mjs — the messages of our own UI that pass while trusted input is sent decide nothing, held against what the worker's handlers read (src/trusted-window-rules.ts, READS).
//
// A read whose payload can also act is a predicate. Every key the worker's handler reads of that payload is taken from the
// handler's own source here and must be named below, as one that acts or as one that does not: a handler that gains a key
// turns a row red until it is named, and a key named as acting must be refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { READS, isRead } from "../src/trusted-window-rules.ts";

const require = createRequire(import.meta.url);
const { ts } = require("@ts-morph/common");
const { loadBackground, jsonResponse } = require("./helpers");
const SRC = path.join(import.meta.dirname, "../src");

// --- the keys a handler reads, from its source ---

/** Every function declared at the top of a worker file, by file and name, and the exported ones by name. */
const own = new Map(), exported = new Map();
let router;
for (const f of ["background.ts", ...fs.readdirSync(path.join(SRC, "sw")).filter((f) => f.endsWith(".ts")).map((f) => `sw/${f}`)]) {
    const file = ts.createSourceFile(f, fs.readFileSync(path.join(SRC, f), "utf8"), ts.ScriptTarget.Latest, true);
    const here = new Map(); own.set(f, here);
    const add = (s, name, fn) => { here.set(name, fn); if (s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) exported.set(name, fn); };
    for (const s of file.statements) {
        if (ts.isFunctionDeclaration(s) && s.name) add(s, s.name.text, s);
        if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.initializer && ts.isArrowFunction(d.initializer)) add(s, d.name.getText(), d.initializer);
    }
    if (f === "background.ts") router = file;
}
/** The keys a worker is seen to write: its own start is over once its first writes have stopped coming. */
async function started(bg) {
    for (let i = 0, last = "", same = 0; ; i++) {
        if (i > 500) throw new Error("the worker's own start never settled");
        await new Promise((r) => setTimeout(r, 2));
        const is = JSON.stringify(bg.localStore);
        if ((same = is === last ? same + 1 : 0) >= 10 && is.includes("ml_site_schema")) return is;
        last = is;
    }
}
const walk = (n, f) => { f(n); ts.forEachChild(n, (c) => walk(c, f)); };

/** The body of the worker's `if (message.type === "<type>")`. */
function branchOf(type) {
    const found = [];
    walk(router, (n) => { if (ts.isIfStatement(n) && n.expression.getText() === `message.type === "${type}"`) found.push(n.thenStatement); });
    assert.equal(found.length, 1, `one handler for ${type}`);
    return found[0];
}

/** What stands for the payload: `message.payload` itself, a cast or a default of it, or a name bound to it. */
function keysOf(node, names) {
    const keys = new Set();
    const bare = (e) => { while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || (ts.isBinaryExpression(e) && ["||", "??"].includes(e.operatorToken.getText()))) e = ts.isBinaryExpression(e) ? e.left : e.expression; return e; };
    const isPayload = (e) => { const b = bare(e); return /^message\??\.payload$/.test(b.getText()) || (ts.isIdentifier(b) && names.has(b.text)); };
    walk(node, (n) => { if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && isPayload(n.initializer)) names.add(n.name.text); });
    walk(node, (n) => {
        if (ts.isPropertyAccessExpression(n) && isPayload(n.expression)) keys.add(n.name.text);
        else if (ts.isElementAccessExpression(n) && isPayload(n.expression)) throw new Error(`a key this row cannot read: ${n.getText()}`);
        else if (ts.isVariableDeclaration(n) && n.initializer && ts.isObjectBindingPattern(n.name) && isPayload(n.initializer)) for (const b of n.name.elements) keys.add((b.propertyName ?? b.name).getText());
        else if (ts.isSpreadAssignment(n) && isPayload(n.expression)) throw new Error(`the payload is spread: ${n.getText()}`);
        else if (ts.isCallExpression(n)) n.arguments.forEach((a, i) => {
            if (!isPayload(a)) return;
            const name = n.expression.getText(), to = own.get(n.getSourceFile().fileName)?.get(name) ?? exported.get(name);
            assert.ok(to, `the payload goes to ${n.expression.getText()}, which this row cannot read`);
            const p = to.parameters[i].name;
            if (ts.isIdentifier(p)) for (const k of keysOf(to.body, new Set([p.text]))) keys.add(k);
            else for (const b of p.elements) keys.add((b.propertyName ?? b.name).getText());
        });
    });
    return keys;
}

// --- every key named, and every key that acts refused ---

/** Per predicate: the payload that reads, the keys that act, and the keys that act only beside one of those. */
const KEYS = {
    DUMP_RUN_LOG: { read: {}, acts: ["clear"], rest: ["run"] },
    DUMP_HOUSEKEEPING: { read: {}, acts: ["clear"], rest: [] },
    SITE_ACCESS: { read: {}, acts: ["edit", "dismissUpgradeNotice"], rest: ["origin"] },
    ACCESS_REQUESTS: { read: {}, acts: ["decision"], rest: ["origin"] },
    POLICIES: { read: {}, acts: ["op"], rest: ["id", "hash", "confirm", "effect", "source", "label", "consumer"] },
    MANIFESTS: { read: {}, acts: ["op"], rest: ["id", "scope", "root", "manifest"] },
    LIBRARIES: { read: {}, acts: ["op"], rest: ["id"] },
    SECRET_REGISTRY: { read: {}, acts: ["op"], rest: ["name", "value"] },
    SHELL_STATUS: { read: {}, acts: ["refresh", "probe"], rest: [] },
    ARCHIVE_FOLDER: { read: { action: "state" }, acts: ["action"], rest: ["form"] },
};
const VALUES = [true, 1, "x", "add", "remove", "list", {}, [], null, 0, ""];

test("the predicates are the ones named here, and every other read is one whatever its payload says", () => {
    const always = READS.GET_CONFIG;
    assert.deepEqual(Object.keys(READS).filter((t) => READS[t] !== always).sort(), [...Object.keys(KEYS), "FETCH_LLM"].sort());
});

for (const [type, { read, acts, rest }] of Object.entries(KEYS)) test(`${type}: every key its handler reads is named, and one that acts makes it a decision, whatever stands beside it`, () => {
    assert.deepEqual([...keysOf(branchOf(type), new Set())].sort(), [...acts, ...rest].sort(), "a key that is new here: name it, and refuse it in READS if it writes");
    const beside = Object.fromEntries(rest.map((k) => [k, "x"]));
    assert.equal(isRead({ type, payload: read }), true, "control: the read passes");
    assert.equal(isRead({ type, payload: { ...beside, ...read } }), true, "control: and with the keys that do not act alone");
    for (const key of acts) for (const v of VALUES) for (const more of [{}, beside]) assert.equal(isRead({ type, payload: { ...read, ...more, [key]: v } }), false, `${key}: ${JSON.stringify(v)}`);
});

test("the keys said not to act alone write nothing in the worker, and one that acts does", async () => {
    const ours = { url: "chrome-extension://test/sidebar.html", tab: { id: 1 }, frameId: 3 };
    for (const [type, { read, rest }] of Object.entries(KEYS)) {
        const bg = loadBackground({});
        const before = await started(bg), native = bg.nativeConnects.length;
        for (const key of rest) for (const v of VALUES) await bg.send({ type, payload: { ...read, [key]: v } }, ours);
        await bg.send({ type, payload: { ...Object.fromEntries(rest.map((k) => [k, "https://a.test"])), ...read } }, ours);
        assert.equal(JSON.stringify(bg.localStore), before, type);
        assert.equal(bg.nativeConnects.length, native, `${type}: no host is started`);
    }
    const bg = loadBackground({});
    const before = await started(bg);
    await bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "add", list: "always", origin: "https://a.test" } } }, ours);
    assert.notEqual(JSON.stringify(bg.localStore), before, "control: a key that acts is seen to write");
});

// --- a text to the model and its answer ---

/** Send one message to a worker whose backend answers, and report what it asked of the backend and what else it did. */
async function asked(message) {
    const bodies = [];
    const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", embeddingModel: "m" }, onFetch: (call) => { bodies.push(call); return jsonResponse({ choices: [{ message: { content: "yo" } }], embeddings: [[1]], embedding: [1] }); } });
    const before = await started(bg);
    const answer = await bg.send(message, { url: "chrome-extension://test/sidebar.html", tab: { id: 1 }, frameId: 3 });
    return { bg, answer, bodies, stored: JSON.stringify(bg.localStore) !== before };
}
const quiet = ({ bg, stored }) => {
    assert.equal(stored, false, "nothing is stored");
    assert.deepEqual([bg.pyRuns.length, bg.nativeConnects.length, bg.debuggerCalls.length, bg.tabMessages.length, bg.tabsCreated.length], [0, 0, 0, 0, 0], "no tool, host, debugger or tab is reached");
};

test("FETCH_LLM as our UI sends it costs tokens only: it stores nothing and reaches no tool; with toolIds it is a decision", async () => {
    const payload = { messages: [{ role: "user", content: "hi" }], extend: "utility", maxTokens: 20, think: false, schema: { type: "object" }, hint: { session: "s" } };
    assert.equal(isRead({ type: "FETCH_LLM", payload }), true);
    const r = await asked({ type: "FETCH_LLM", payload });
    assert.ok(r.bodies.length >= 1, "control: the model was asked");
    for (const { body } of r.bodies) assert.equal(body?.tool_ids, undefined);
    quiet(r);
    for (const v of [["t"], [], "t", null]) assert.equal(isRead({ type: "FETCH_LLM", payload: { ...payload, toolIds: v } }), false, JSON.stringify(v));
    const withTool = await asked({ type: "FETCH_LLM", payload: { ...payload, extend: undefined, toolIds: ["t"] } });
    assert.ok(withTool.bodies.some(({ body }) => body?.tool_ids?.includes("t")), "control: toolIds does reach the server");
});

test("EMBED costs tokens only: it stores nothing and reaches no tool, whatever else its payload says", async () => {
    const payload = { inputs: ["test"], model: "m", toolIds: ["t"], op: "add", edit: {} };
    assert.equal(isRead({ type: "EMBED", payload }), true);
    assert.deepEqual([...keysOf(branchOf("EMBED"), new Set())].sort(), ["inputs", "model"]);
    const r = await asked({ type: "EMBED", payload });
    assert.ok(r.bodies.length >= 1, "control: the server was asked");
    for (const { body } of r.bodies) assert.equal(body?.tool_ids, undefined);
    quiet(r);
});
