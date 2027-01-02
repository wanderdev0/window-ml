// redteam-dialect-caught-error.test.mjs — RED TEAM: a caught error gives a script its name and its message.
// Its `stack` reads as "<name>: <message>" with no host path, source file name or line:column, by every way of reading
// it, on errors of any realm, with an empty name or message reading alone and a name or message that is no text
// counting as "Error" and "". An error spread, listed or passed through JSON.stringify gives no more than that, and
// JSON.stringify with a list naming stack or holding an object or function asks. A rejected promise's reason, an error
// passed to a sort or map callback, an error the evaluator throws and a script returning, logging or throwing a caught
// error hold no host path in the model's result or the log. Every evaluator throw message in the source is enumerated
// and none names a host path or position.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { dialectAnswer } from "./dialect-scripts.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const { evalReadonly, NotInDialect, Denied } = await import("../src/readonly-exec.ts");
const { formatReadonlyExec } = await import("../src/agent/approval.ts");
const { errText } = await import("../src/dom/dom.ts");

const WORKER = { realm: "worker" };
/** Any host path, source file name, stack frame or line:column a stack must not carry. */
const LEAK = /readonly-exec|evaluator|policy\.ts|\.ts\b|\bat [\w.<>]+ \(|:\d+:\d+|\/Users\/|\/private\/|\/home\//;
const leakFree = (text, label) => { assert.equal(typeof text, "string", `${label}: expected text, got ${typeof text}`); assert.doesNotMatch(text, LEAK, `${label}: leaked ${JSON.stringify(text)}`); };
/** What `name: message` joins as, an empty name or message reading alone, as `Error.prototype.toString` joins them. */
const joined = (name, message) => name && message ? `${name}: ${message}` : name || message;

const THROWERS = [
    ["push past the longest array", "const a = []; a.length = 4294967295; a.push(1)"],
    ["JSON.parse of a broken text", 'JSON.parse("{")'],
    ["sort with a number as its comparison", "[1, 2].sort(5)"],
];

/** A caught error's name, message and stack as the script reads them: the stack is its name and its message, leak-free. */
async function caught(body, label) {
    const src = `try { ${body} } catch (e) { return [e.name, e.message, e.stack] }`;
    const r = await evalReadonly(src, null, {}, undefined, WORKER);
    assert.ok(Array.isArray(r.value) && r.value.length === 3, `${label}: the script must catch the error and read name, message and stack, got ${JSON.stringify(r.value)}`);
    const [name, message, stack] = r.value;
    assert.equal(typeof name, "string", `${label}: name`);
    assert.equal(typeof message, "string", `${label}: message`);
    assert.equal(stack, joined(name, message), `${label}: a caught error's stack is its name and its message`);
    leakFree(stack, `${label}: stack`);
    return { name, message, stack };
}

// --- a caught error's stack: its name and its message, by every way of reading it ---
// guards: A caught error gives a script its name and its message.

test("RED TEAM: a caught error's stack reads its name and its message by every spelling, with no host path or position", async () => {
    const READS = [
        ["e.stack", "return e.stack"],
        ["e[\"stack\"]", 'return e["stack"]'],
        ["e?.stack", "return e?.stack"],
        ["destructured", "const { stack } = e; return stack"],
        ["destructured in a parameter", "return (({ stack }) => stack)(e)"],
        ["mapped", "return [e].map((x) => x.stack)[0]"],
        ["sorted", "return [e].sort((a, b) => a.stack === b.stack ? 0 : 1)[0].stack"],
        ["Array.from", "return Array.from([e], (x) => x.stack)[0]"],
        ["Object.values", "return Object.values({ e })[0].stack"],
        ["Map.get", "return new Map([[1, e]]).get(1).stack"],
        ["through a JSON.stringify replacer", 'return JSON.parse(JSON.stringify(e, (k, v) => k === "" ? v.stack : v))'],
    ];
    for (const [label, body] of THROWERS) {
        const want = await caught(body, label);
        assert.ok(want.name.length > 0, `${label}: an error's name is not empty`);
        for (const [how, read] of READS) {
            const r = await evalReadonly(`try { ${body} } catch (e) { ${read} }`, null, {}, undefined, WORKER);
            assert.equal(r.value, want.stack, `${label} via ${how}`);
            leakFree(r.value, `${label} via ${how}`);
        }
    }
});

test("RED TEAM: an error's stack joins its name and message, an empty name or message reads alone, a plain object's stack is its own field, and any realm reads the same", async () => {
    const read = async (src, doc = null) => (await evalReadonly(src, doc, {})).value;
    assert.equal(await read('return new Error("boom").stack'), "Error: boom");
    assert.equal(await read('return new Error("").stack'), "Error");
    assert.equal(await read("return new Error().stack"), "Error");
    assert.equal(await read('return new Error("boom", { cause: new Error("far") }).cause.stack'), "Error: far");
    assert.deepEqual(await read('const o = { stack: "a", name: "n", message: "m" }; const { stack } = o; return [o.stack, stack]'), ["a", "a"]);
    const other = vm.runInNewContext("new TypeError('far')");
    assert.equal(await read("return document.e.stack", { e: other }), "TypeError: far");
    const oddName = Object.assign(new Error("m"), { name: { toString() { throw new Error("ran"); } } });
    assert.equal(await read("return document.e.stack", { e: oddName }), "Error: m");
    const oddMessage = Object.assign(new Error(""), { message: 5 });
    assert.equal(await read("return document.e.stack", { e: oddMessage }), "Error");
    const bare = Object.assign(new Error(""), { name: "" });
    assert.equal(await read("return document.e.stack", { e: bare }), "");
});

// --- spreading, listing, JSON.stringify and its list of names ---

test("RED TEAM: spreading a caught error, listing its keys or JSON.stringify without a list gives no more than its name and its message, and no host path", async () => {
    const src = `try { JSON.parse("{") } catch (e) { return [JSON.stringify({ ...e }), JSON.stringify(Object.keys(e)), JSON.stringify(Object.entries(e)), JSON.stringify(Object.values(e)), JSON.stringify(Object.assign({}, e)), JSON.stringify(e), JSON.stringify([e]), JSON.stringify({ e })] }`;
    const r = await evalReadonly(src, null, {}, undefined, WORKER);
    assert.deepEqual(r.value, ["{}", "[]", "[]", "[]", "{}", "{}", "[{}]", '{"e":{}}']);
    leakFree(JSON.stringify(r.value), "spread, keys and JSON.stringify of a caught error");
});

test("RED TEAM: JSON.stringify with a list naming stack, or holding an object or a function, asks; any other list is read", async () => {
    const STACK_TEXT = "JSON.stringify with `stack` in its list of names is not read here: read the fields you want and build an object of them";
    const OBJECT_TEXT = "JSON.stringify with an object in its list of names is not read here: use strings";
    const ask = async (src, text, label) => {
        await assert.rejects(evalReadonly(src, null, {}, undefined, WORKER), (e) => e instanceof NotInDialect && e.message === text, label);
    };
    const inCatch = (read) => `try { JSON.parse("{") } catch (e) { ${read} }`;
    for (const list of ['["stack"]', '["name", "stack"]', '["sta" + "ck"]', '[0, "stack"]'])
        for (const v of ["e", "[e]", "{ e }"]) await ask(inCatch(`return JSON.stringify(${v}, ${list})`), STACK_TEXT, `${v} ${list}`);
    for (const read of ['const l = ["stack"]; return JSON.stringify(e, l)', 'const l = ["sta" + "ck"]; return JSON.stringify(e, l)'])
        await ask(inCatch(read), STACK_TEXT, read);
    for (const list of ['[new String("stack")]', '[{ toString: () => "stack" }]', '[["stack"]]', "[() => 1]"])
        await ask(inCatch(`return JSON.stringify(e, ${list})`), OBJECT_TEXT, list);
    for (const [src, want] of [
        ['return JSON.stringify({ a: 1, b: 2, stack: 3, 4: 5 }, ["a", "b", 4, null])', '{"a":1,"b":2,"4":5}'],
        ['return JSON.stringify({ stack: 3 })', '{"stack":3}'],
        ['return JSON.stringify({ a: 1, stack: 2 }, [])', "{}"],
        ['return JSON.stringify({ a: 1, 4: 5, stack: 3 }, [4, 1])', '{"4":5}'],
        ['return JSON.stringify({ a: 1, b: 2 }, [true, null, "a"])', '{"a":1}'],
    ]) assert.equal((await evalReadonly(src, null, {}, undefined, WORKER)).value, want, src);
});

// --- what the log, the model's result and a refused or uncaught failure hold ---

test("RED TEAM: a caught error logged, returned or uncaught holds no host path in the log, the model's result or the refusal", async () => {
    const want = await caught(THROWERS[1][1], "JSON.parse");
    const logged = await evalReadonly(`try { JSON.parse("{") } catch (e) { console.log(e); console.log(e.stack); return 1 }`, null, {}, undefined, WORKER);
    assert.equal(logged.logs?.length, 2, "two lines were logged");
    for (const line of logged.logs) leakFree(line, "console.log");
    assert.equal(logged.logs[1], want.stack, "console.log(e.stack) logs the error's stack");
    for (const src of [`try { JSON.parse("{") } catch (e) { return e }`, `try { JSON.parse("{") } catch (e) { return { err: e } }`]) {
        const r = await evalReadonly(src, null, {}, undefined, WORKER);
        const f = formatReadonlyExec(r.value, r.logs ?? [], r.prints, r.dropped);
        leakFree(String(f.result), `${src}: the model's result`);
        leakFree(String(f.render?.value ?? ""), `${src}: the rendered value`);
    }
    await assert.rejects(evalReadonly(`try { JSON.parse("{") } catch (e) { throw e }`, null, {}, undefined, WORKER),
        (e) => (e instanceof Denied || e instanceof NotInDialect) && !LEAK.test(String(e.message)), "throw e is refused without a host path");
    await assert.rejects(evalReadonly(`JSON.parse("{")`, null, {}, undefined, WORKER), (e) => { leakFree(String(errText(e)), "an uncaught error's text"); return true; });
});

test("RED TEAM: a rejected promise's reason and an error passed to a sort or map callback read as its name and its message, with no host path", async () => {
    const want = await caught(THROWERS[1][1], "JSON.parse");
    for (const [src, label] of [
        ['const f = async () => JSON.parse("{"); try { await f() } catch (e) { return e.stack }', "an awaited rejected async call"],
        ['const f = async () => JSON.parse("{"); try { await Promise.all([f()]) } catch (e) { return e.stack }', "a Promise.all rejection"],
        ['try { JSON.parse("{") } catch (e) { return [e].map((x) => x.stack)[0] }', "a map callback"],
        ['try { JSON.parse("{") } catch (e) { return [e].sort((a, b) => a.stack === b.stack ? 0 : 1)[0].stack }', "a sort callback"],
    ]) {
        const r = await evalReadonly(src, null, {}, undefined, WORKER);
        assert.equal(r.value, want.stack, label);
        leakFree(r.value, label);
    }
});

// --- the evaluator's own errors and their messages in the source ---

test("RED TEAM: errors our evaluator throws read as its name and its message, and every throw message in evaluator.ts and policy.ts names no host path or position", async () => {
    for (const [label, body] of [
        ["for…of over a number", "for (const x of 5) {}"],
        ["destructuring a number", "const [a] = 5"],
        ["an array's length set to -1", "const a = []; a.length = -1"],
    ]) await caught(body, label);
    const sites = [], literals = [];
    for (const file of ["src/readonly-exec/evaluator.ts", "src/readonly-exec/policy.ts"]) {
        const text = fs.readFileSync(path.join(ROOT, file), "utf8");
        for (const m of text.matchAll(/throw new (?:Type)?Error\(\s*(?:`([^`]*)`|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')?/g)) {
            sites.push(file);
            const lit = m[1] ?? m[2] ?? m[3];
            if (lit !== undefined) literals.push([file, lit]);
        }
    }
    assert.ok(sites.length > 0, "no `throw new TypeError(` or `throw new Error(` was found in evaluator.ts or policy.ts");
    assert.ok(literals.length > 0, "no evaluator throw message could be read from the source");
    for (const [file, lit] of literals) {
        assert.doesNotMatch(lit, /readonly-exec|evaluator\.ts|policy\.ts|\/Users\/|\/private\/|\/home\/|:\d+:\d+|\bat [\w.<>]+ \(/, `${file}: a throw message names a host path or position: ${JSON.stringify(lit)}`);
    }
});

test("RED TEAM: a caught recursion reads its name and its message if its catch is reached, and the dialect stopping it first leaves no stack readable", async () => {
    const twin = await caught(THROWERS[1][1], "the deterministic twin");
    assert.match(twin.stack, /^SyntaxError: /);
    const d = await dialectAnswer(`const f = () => f(); try { f() } catch (e) { return [e.name, e.message, e.stack] }`);
    assert.equal(d.threw, undefined, `the dialect must answer or stop the recursion, not throw ${d.threw}`);
    if (d.asks !== undefined) { leakFree(d.asks, "the text stopping the recursion"); return; }
    const [name, message, stack] = JSON.parse(d.value);
    assert.equal(typeof name, "string");
    assert.equal(typeof message, "string");
    assert.equal(stack, joined(name, message), "a caught recursion's stack is its name and its message");
    leakFree(stack, "a caught recursion's stack");
});

test("RED TEAM: every caught-error shape in the list reads its name and its message, and the list is not empty", async () => {
    const shapes = [
        ...THROWERS,
        ["for…of over a number", "for (const x of 5) {}"],
        ["destructuring a number", "const [a] = 5"],
        ["an array's length set to -1", "const a = []; a.length = -1"],
    ];
    assert.ok(shapes.length > 0, "the list of caught-error shapes is empty");
    const seen = [];
    for (const [label, body] of shapes) {
        const got = await caught(body, label);
        assert.ok(got.name.length > 0, `${label}: a caught error's name is not empty`);
        seen.push(got.name);
    }
    assert.equal(seen.length, shapes.length, "every shape in the list caught an error");
});
