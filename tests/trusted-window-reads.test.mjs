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

// --- the two reads of POLICIES: no op, and `session` ---

/** The ops a handler compares `p.op` with. It throws at any other use of the op, or of `p` as a whole: an op read there could not be listed. */
function opsOf(node) {
    const ops = new Set();
    const cannot = (n) => { throw new Error(`an op read in a way this row cannot list: ${n.getText()}`); };
    const look = (n) => {
        if (ts.isTypeNode(n)) return;
        const at = n.parent;
        if (ts.isIdentifier(n) && n.text === "p" && !(ts.isVariableDeclaration(at) && at.name === n) && !(ts.isPropertyAccessExpression(at) && at.expression === n)) cannot(at);
        if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === "op") {
            const c = at.parent, compared = at.getText() === "p.op" && ts.isBinaryExpression(c) && c.left === at && /^[!=]==$/.test(c.operatorToken.getText());
            if (!compared || !(ts.isStringLiteral(c.right) || c.right.getText() === "undefined")) cannot(c);
            if (ts.isStringLiteral(c.right)) ops.add(c.right.text);
        }
        ts.forEachChild(n, look);
    };
    look(node);
    return ops;
}

test("the ops of a handler: every one it compares is listed, a hyphen included, and an op read any other way is an error", () => {
    const of = (code) => [...opsOf(ts.createSourceFile("x.ts", `const p = (message.payload || {}) as { op?: unknown }; ${code}`, ts.ScriptTarget.Latest, true))];
    assert.deepEqual(of('if (p.op === "remove") go();'), ["remove"], "a plain ===");
    assert.deepEqual(of('if (p.op === "remove-all") go();'), ["remove-all"], "a hyphen");
    assert.deepEqual(of('if (p.op !== undefined && p.op !== "list") go();'), ["list"], "!== and undefined");
    for (const code of ['if (["remove", "x"].includes(p.op as string)) go();', 'switch (p.op) { case "remove": go(); }', 'if ("remove" === p.op) go();', 'if (p.op == "remove") go();', "if (p.op === OP) go();",
        "const op = p.op;", "const { op } = p;", 'if (p["op"] === "remove") go();', 'if (p?.op === "remove") go();', 'if ((p as X).op === "remove") go();', "const q = p;", "go(p);", "go({ ...p });"])
        assert.throws(() => of(code), /an op read in a way this row cannot list/, code);
});

test("POLICIES: only no op and the exact word `session` are reads; every other op its handler knows, or does not, is a decision", () => {
    const ops = opsOf(branchOf("POLICIES"));
    assert.deepEqual([...ops].sort(), ["add", "addFiles", "edit", "list", "remove", "removeChecked", "removeFiles", "session"], "an op that is new here: say whether it writes, and class it in READS");
    const beside = Object.fromEntries(KEYS.POLICIES.rest.map((k) => [k, "x"]));
    const read = (payload) => isRead({ type: "POLICIES", payload });
    for (const more of [{}, { hash: "h1" }, beside, { ...beside, confirm: true }]) {
        assert.equal(read({ ...more }), true, "no op");
        for (const op of ops) assert.equal(read({ ...more, op }), op === "session", op);
        for (const op of [false, null, "", 0, true, ["session"], { toString: () => "session" }, new String("session"), "Session", "session ", "a_new_op"]) assert.equal(read({ ...more, op }), false, `${typeof op} ${String(op)}`);
    }
    for (const type of ["MANIFESTS", "LIBRARIES", "SECRET_REGISTRY"]) assert.equal(isRead({ type, payload: { op: "session" } }), false, type);
});

test("POLICIES: neither read touches storage, whatever stands beside it", async () => {
    const saved = { id: "g1", scope: "global", consumer: "fetch", effect: "deny", source: "(c) => true", label: "saved", origin: "person", created: 1 };
    const bg = loadBackground({ local: { ml_policies_global: [saved] } });
    const ours = { url: "chrome-extension://test/sidebar.html", tab: { id: 1 }, frameId: 3 };
    const before = await started(bg);
    const beside = { hash: "h1", id: "g1", confirm: true, effect: "allow", source: "(c) => true", label: "x", consumer: "fetch" };
    const list = await bg.send({ type: "POLICIES", payload: beside }, ours), one = await bg.send({ type: "POLICIES", payload: { ...beside, op: "session" } }, ours);
    assert.ok(list.data.global.some((p) => p.id === "g1") && one.data.rows.some((r) => r.entry.id === "g1"), "control: both answer");
    assert.equal(JSON.stringify(bg.localStore), before);
    await bg.send({ type: "POLICIES", payload: { ...beside, op: "removeChecked" } }, ours);
    assert.notEqual(JSON.stringify(bg.localStore), before, "control: another op with the same payload writes");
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

// --- what made a decision is read while its event is handled ---

/** The helpers that read the event being handled, with the arguments they take before the one that names it: called with no more, they read it now. */
const READ_NOW = { made: 0, saysMade: 0, mayDecide: 0, whyNotDecide: 0, sendDecision: 1, withMade: 1 };
const LATER = /\.(then|catch|finally|addListener)$|sendMessage$|^(setTimeout|setInterval|queueMicrotask|requestAnimationFrame|useEffect|useLayoutEffect|effect|Promise)$/;

/** Each such call of a source, and whether it can run after its event is over: behind an await, or in a callback that runs later. */
function readsOfTheEvent(name, text) {
    const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS), found = [];
    walk(file, (call) => {
        if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !Object.hasOwn(READ_NOW, call.expression.text) || call.arguments.length > READ_NOW[call.expression.text]) return;
        let late = false;
        for (let fn = call.parent; fn; fn = fn.parent) {
            if (!ts.isFunctionLike(fn)) continue;
            const awaited = (n) => { if (ts.isFunctionLike(n)) return; if (ts.isAwaitExpression(n) && n.end <= call.getStart()) late = true; ts.forEachChild(n, awaited); };
            if (fn.body) ts.forEachChild(fn.body, awaited);
            if (ts.isCallExpression(fn.parent) && fn.parent.arguments.includes(fn) && LATER.test(fn.parent.expression.getText())) late = true;
        }
        found.push({ at: `${name}:${file.getLineAndCharacterOfPosition(call.getStart()).line + 1}`, late });
    });
    return found;
}

test("every place our UI reads what made a decision reads it while the event is handled, never after an await or in a later callback", () => {
    const dir = path.join(SRC, "sidebar"), all = [];
    for (const f of fs.readdirSync(dir, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/gen\.ts$|^made\.ts$/.test(f))) all.push(...readsOfTheEvent(f, fs.readFileSync(path.join(dir, f), "utf8")));
    assert.ok(all.length >= 60, `the walk sees the calls: ${all.length}`);
    assert.deepEqual(all.filter((c) => c.late).map((c) => c.at), []);
    for (const [src, late] of [["async function f() { await g(); void sendDecision({}); }", true], ["g().then(() => withMade({}))", true], ["setTimeout(() => { if (x) mayDecide(); })", true], ["useEffect(() => { made(); })", true], ["async function f() { await g(); send({ ...saysMade() }); }", true], ["async function f() { const by = made(); await g(); send({ ...saysMade(by) }); }", false],
        ["async function f() { const by = made(); await g(); void sendDecision({}, by); }", false], ["async function f() { if (!(await mayDecide())) return; }", false], ["const f = () => withMade({})", false]])
        assert.deepEqual(readsOfTheEvent("x.ts", src).map((c) => c.late), [late], `control: ${src}`);
});

// --- what our UI writes to its own databases, folder and keys, it asks the worker about first ---

/** What the UI's files take from the modules that hold the keys and the archive folder: what only reads, and what writes. A name in neither is refused by the row. */
const STORE_READS = new Set(["loadFolder", "loadFolderPin", "canPickFolder", "monthKeyCounts", "readMonthHead", "regrantCount", "writableFolder", "idbKeyringStore", "keyringState", "loadKeyring", "backupSlotFile"]);
const STORE_WRITES = new Set(["saveFolder", "saveFolderPin", "pickFolder", "regrantFolder", "adoptKeyring", "changePassphrase", "forgetRetiredKey", "setupKeyring", "copyIntoBackupSlot", "removeBackupSlot"]);
/** The writes that ask nothing where they stand, each with why. */
const UNASKED = {
    "settings/archive-section.tsx: saveFolderPin(toPin)": "a refresh sets it from what the folder holds, for no one's input",
    "settings/archive-section.tsx: saveFolderPin(k.keyId)": "after the worker took the form, which carries what made it",
    "settings/backup-section.tsx: saveFolderPin(keyId)": "pinAdoptedBackupKey: its one caller asks first",
    "settings/backup-section.tsx: setupKeyring(mem, pass)": "a key in memory; `keyring.create` stores it",
    "settings/backup-section.tsx: removeBackupSlot(\"out\")": "the scratch copy of a file already handed over",
    "settings/backup-section.tsx: removeBackupSlot(\"in\")": "the scratch copy of a file picked to restore",
    "settings/backup-section.tsx: copyIntoBackupSlot(\"in\", file)": "a scratch copy; restoring it is the worker's to take",
};

test("a key or folder our UI writes itself is written only after the same handler asked the worker", () => {
    const dir = path.join(SRC, "sidebar"), open = [], unknown = []; let asked = 0;
    for (const f of fs.readdirSync(dir, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/gen\.ts$/.test(f))) {
        const text = fs.readFileSync(path.join(dir, f), "utf8"), file = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        for (const s of file.statements) if (ts.isImportDeclaration(s) && /\/(archive-folder|backup-keyring|backup-opfs)$/.test(s.moduleSpecifier.text) && !s.importClause?.isTypeOnly)
            for (const e of s.importClause?.namedBindings?.elements ?? []) if (!e.isTypeOnly && !STORE_READS.has(e.name.text) && !STORE_WRITES.has(e.name.text)) unknown.push(`${f}: ${e.name.text}`);
        walk(file, (call) => {
            if (!ts.isCallExpression(call) || !(STORE_WRITES.has(call.expression.getText()) || /\bkeyring(\(\))?\.(create|replace)$/.test(call.expression.getText()))) return;
            let fn = call.parent; while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
            if (fn && /\bawait (whyNotDecide|mayDecide)\(/.test(text.slice(fn.getStart(), call.getStart()))) asked++;
            else open.push(`${f.split(path.sep).join("/")}: ${call.getText()}`);
        });
    }
    assert.deepEqual(unknown, [], "a name new here: say whether it writes");
    assert.deepEqual(open.sort(), Object.keys(UNASKED).sort());
    assert.ok(asked >= 9, `the walk sees the ones that ask: ${asked}`);
});
