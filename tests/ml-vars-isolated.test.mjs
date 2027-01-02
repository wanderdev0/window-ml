// ml-vars-isolated.test.mjs — `ml.vars` from JavaScript in an isolated exec (docs/spec/ONE_EXECUTOR.md, section 4): what
// a script's value becomes before it leaves, the world's member, the channel's `vars` op, and whole runs that set and read.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runOn } from "./isolated-harness.mjs";

const { varToWire, varFromWire, mlVars, VAR_BYTES, VAR_JSON_BYTES } = await import("../src/ml/ml-vars.ts");
const { fromWire, toWire } = await import("../src/sw/ml-wire-serve.ts");
const { isolatedWrapper, isolatedMembers } = await import("../src/sw/sw-isolated-exec.ts");
const { isoServer, ISO_REFUSED, ISO_VARS_ASK_MAX, ISO_ASK_MAX } = await import("../src/sw/iso-channel.ts");

const HT = { timeout: 20000 };
const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
const NOT_KEPT = "cannot be kept. Use strings, finite numbers, booleans, null, arrays and plain objects, or bytes alone. Nothing was set.";

// --- a script's value, copied before it leaves ---

test("plain data and bytes round-trip, tag-shaped objects and a `__proto__` key included", () => {
    const odd = JSON.parse('{"__proto__":{"x":1},"t":{"$bytes":"AA=="},"w":{"$":{"$secret":"s"}},"n":[null,-0.5,"é"]}');
    const back = varFromWire(JSON.parse(JSON.stringify(varToWire(odd))));
    assert.deepEqual(back, odd);
    assert.equal(Object.getPrototypeOf(back), Object.prototype, "the key did not become the prototype");
    assert.deepEqual([...varFromWire(varToWire(new Uint8Array([0, 255, 7]).subarray(1)))], [255, 7], "the bytes the view covers");
    assert.deepEqual(varToWire(new Uint8Array([1]).buffer), { $bytes: "AQ==" });
    for (let n = 0; n < 9; n++) { const b = Uint8Array.from({ length: n }, (_, i) => 251 + i); assert.equal(varToWire(b).$bytes, Buffer.from(b).toString("base64")); assert.deepEqual(varFromWire(varToWire(b)), b, `${n} bytes`); }
});

test("this copy and the wire's agree on what is data and what is a tag", () => {
    for (const v of [1, "s", null, [], {}, { $bytes: "x" }, { $: 1 }, { $: { $: { a: 1 } } }, { a: { $secret: "s" } }, { $a: 1, b: 2 }]) {
        assert.deepEqual(varToWire(v), toWire(v), JSON.stringify(v));
        assert.deepEqual(fromWire(varToWire(v)), v, JSON.stringify(v));
        assert.deepEqual(varFromWire(toWire(v)), v, JSON.stringify(v));
    }
});

test("what cannot be kept is refused by name and place, and no getter or toJSON runs", () => {
    let ran = 0;
    const cyclic = { a: [] }; cyclic.a.push(cyclic);
    class Point { x = 1; }
    const deep = (n) => { let v = 1; for (let i = 0; i < n; i++) v = [v]; return v; };
    for (const [v, said] of [
        [undefined, `is undefined, which`], [NaN, "is NaN, which"], [() => 1, "is a function, which"], [1n, "is a bigint, which"], [Symbol("s"), "is a symbol, which"],
        [new Date(0), "is a Date, which"], [new Map(), "is a Map, which"], [new Float64Array(1), "is a Float64Array, which"], [new Point(), "is a class instance, which"],
        [{ rows: [{ x: undefined }] }, "has undefined at .rows[0].x, which"], [{ a: -Infinity }, "has -Infinity at .a, which"], [[1, , 3], "has a hole at [1], which"],
        [{ get a() { ran++; return 1; } }, "has a getter at .a, which"], [{ toJSON() { ran++; return 1; } }, "has a function at .toJSON, which"],
        [cyclic, "has a cycle at .a[0], which"], [{ b: new Uint8Array(1) }, "has a Uint8Array at .b, which"],
    ]) assert.throws(() => varToWire(v), { name: "TypeError", message: `ml.vars.set: the value ${said} ${NOT_KEPT}` });
    assert.equal(ran, 0);
    varToWire(deep(63));
    assert.throws(() => varToWire(deep(65)), /has more than 64 levels at (\[0\])+…?/);
    const shared = { a: 1 };
    assert.deepEqual(varToWire([shared, shared]), [{ a: 1 }, { a: 1 }], "one object twice is no cycle");
});

test("a value past its limit is refused before it is sent", async () => {
    let sent = 0;
    const v = mlVars(async () => { sent++; });
    await assert.rejects(v.set("a", new Uint8Array(VAR_BYTES + 1)), { message: "ml.vars.set: the value is 786,433 bytes, past the 786,432 one such value may have. Nothing was set. Larger bytes go in a file under /files/agent." });
    await assert.rejects(v.set("a", "x".repeat(VAR_JSON_BYTES)), { message: "ml.vars.set: the value is past the 8,388,608 bytes of JSON one such value may have. Nothing was set." });
    assert.equal(sent, 0);
    await v.set("a", new Uint8Array(VAR_BYTES));
    assert.equal(sent, 1);
});

// --- the member, and what crosses ---

/** Run a script's body in the wrapper with a channel that records each request and answers `answer`. */
async function inWorld(inner, bindings = { reads: [], vars: true }, answer = { ok: null }) {
    const asked = [];
    const ctx = vm.createContext({ console: QUIET, __ask: async (req) => { asked.push(JSON.parse(JSON.stringify(req))); return answer; } });
    const out = await vm.runInContext(isolatedWrapper(`{ ${inner} }`, bindings, "N1", "", "__ask"), ctx);
    return { value: JSON.parse(out.v), asked };
}

test("ml.vars is a member only when the worker bound it; unbound, it throws the sentence and asks the worker nothing", async () => {
    assert.ok(isolatedMembers({ reads: [], vars: true }).includes("vars"));
    assert.ok(!isolatedMembers({ reads: [], sh: true, tasks: true, fs: true, view: true, dynamicTools: true }).includes("vars"), "no other binding brings it");
    const { value, asked } = await inWorld(`try { await ml.vars.keys(); return ["ran"]; } catch (e) { return [e.message]; }`, { reads: [], sh: true });
    assert.match(value[0], /^ml\.vars is not available in this exec/);
    assert.equal(asked.length, 0);
});

test("each call is one request in wire form, only the pipe of get's options crosses, and the member is read-only", async () => {
    const { value, asked } = await inWorld(`await ml.vars.set("a", { $bytes: "x" }); await ml.vars.set("b", new Uint8Array([1])); await ml.vars.get("a", { pipe: "head 1", other: 1 });
        await ml.vars.get("a", {}); await ml.vars.keys(); await ml.vars.delete("a"); ml.vars.get = 1; ml.vars = 1; return [typeof ml.vars.get];`);
    assert.deepEqual(value, ["function"]);
    assert.deepEqual(asked.map(({ op, call, args }) => [op, call, ...args]), [
        ["vars", "set", "a", { $: { $bytes: "x" } }], ["vars", "set", "b", { $bytes: "AQ==" }], ["vars", "get", "a", { pipe: "head 1" }],
        ["vars", "get", "a"], ["vars", "keys"], ["vars", "delete", "a"],
    ]);
});

test("bytes arrive in the world as a Uint8Array, and a refusal throws with its code", async () => {
    assert.deepEqual((await inWorld(`const b = await ml.vars.get("b"); return [b instanceof Uint8Array, b[0]];`, undefined, { ok: { $bytes: "Bw==" } })).value, [true, 7]);
    assert.deepEqual((await inWorld(`try { await ml.vars.get("b"); } catch (e) { return [e.message, e.code]; }`, undefined, { error: "gone", code: "Evicted" })).value, ["gone", "Evicted"]);
});

// --- the channel's op ---

const DEPS = { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }) };

test("the vars op passes a known call with its own arity, and refuses every other shape without calling it", async () => {
    const got = [];
    const serve = isoServer("r1", [], { ...DEPS, vars: async (c, a) => { got.push([c, a.length]); return { ok: 1 }; } });
    for (const [call, args] of [["get", ["a"]], ["get", ["a", {}]], ["set", ["a", 1]], ["keys", []], ["delete", ["a"]]]) assert.deepEqual(await serve({ op: "vars", call, args }), { ok: 1 });
    assert.equal(got.length, 5);
    for (const bad of [{ call: "constructor", args: [] }, { call: "commit", args: [] }, { args: [] }, { call: "keys" }, { call: "keys", args: ["a"] }, { call: "set", args: ["a"] }, { call: "set", args: ["a", 1, 2] }, { call: "get", args: [] }, { call: "get", args: "a" }, { call: "delete", args: [] }])
        assert.deepEqual(await serve({ op: "vars", ...bad }), { error: ISO_REFUSED.malformed }, JSON.stringify(bad));
    assert.equal(got.length, 5);
});

test("unbound, the op is refused; bound, it has a count of its own", async () => {
    assert.deepEqual(await isoServer("r1", [], DEPS)({ op: "vars", call: "keys", args: [] }), { error: ISO_REFUSED.noVars });
    let n = 0;
    const serve = isoServer("r1", [], { ...DEPS, vars: async () => ({ ok: ++n }), tasks: async () => ({ ok: 1 }) });
    for (let i = 0; i < ISO_ASK_MAX; i++) await serve({ op: "tasks", call: "tail", args: ["t1"] });
    for (let i = 0; i < ISO_VARS_ASK_MAX; i++) await serve({ op: "vars", call: "keys", args: [] });
    assert.equal(n, ISO_VARS_ASK_MAX, "spent pointer reads do not count against it");
    assert.deepEqual(await serve({ op: "vars", call: "keys", args: [] }), { error: ISO_REFUSED.varsBudget });
    assert.equal(n, ISO_VARS_ASK_MAX);
});

// --- whole runs ---

const run = (path, scripts, over = {}) => runOn(path, scripts.map((s) => () => s), { fetches: [], ...over });
// The value is the first block; where it ran and what became of its names follow it.
const valueOf = (r) => JSON.parse(r.split("\n\n")[0]);

for (const path of ["userScripts", "cdp"]) {
    test(`${path}: what one exec sets the next one reads, and a script naming only ml.vars runs isolated for it`, HT, async () => {
        const { results, log } = await run(path, [
            `await ml.vars.set("rows", [{ a: 1 }, { $bytes: "x" }]); await ml.vars.set("raw", new Uint8Array([9])); await ml.vars.set("old", 1); return ["set"];`,
            `await ml.vars.delete("old"); return [await ml.vars.keys(), await ml.vars.get("rows"), (await ml.vars.get("raw"))[0], await ml.vars.get("rows", { pipe: ".[0].a" })];`,
            `try { await ml.vars.get("old"); } catch (e) { return [e.code, e.message]; }`,
        ]);
        assert.deepEqual(valueOf(results[1]), [["raw", "rows"], [{ a: 1 }, { $bytes: "x" }], 9, "1"]);
        assert.deepEqual(valueOf(results[2]), ["NotFound", 'ml.vars has no "old" in this session. It has: "raw", "rows".']);
        assert.deepEqual([log.at(-1).kind, log.at(-1).reason], ["exec-isolated", "vars"]);
    });
}

for (const path of ["userScripts", "cdp", "readonly"]) test(`${path}: a list of rows several times one message's old cap is read back whole by the next script`, HT, async () => {
    const { results } = await run(path, [
        `await ml.vars.set("rows", Array.from({ length: 30000 }, (_, i) => ({ id: i, text: "x".repeat(150) }))); return ["set"];`,
        `const rows = await ml.vars.get("rows"); return [rows.length, rows[29999].id, rows[29999].text.length, JSON.stringify(rows).length > 5000000];`,
    ]);
    assert.deepEqual(valueOf(results[1]), [30000, 29999, 150, true], results[1]);
});

test("a script that sets and then throws keeps what it set", HT, async () => {
    const { results } = await run("userScripts", [`await ml.vars.set("a", 1); throw new Error("after");`, `return [await ml.vars.keys()];`]);
    assert.match(results[0], /^Error: /);
    assert.deepEqual(valueOf(results[1]), [["a"]]);
});

test("with no isolated world a script naming ml.vars is refused, and the page's world never gets it", HT, async () => {
    const { results, log } = await run("none", [`return await ml.vars.keys();`]);
    assert.match(results[0], /^Error: this exec uses the run's values through ml\.vars, which only an isolated world is given, and none is available\./);
    assert.deepEqual([log.at(-1).kind, log.at(-1).reason], ["exec-refused", "vars"]);
});

test("a value registered after it was set is faked on the next read, in the value, the name and the listing", HT, async () => {
    const SECRET = "zebra-quartz-81-lamp";
    const { results } = await run("userScripts", [
        `await ml.vars.set("n-" + ["zebra","quartz","81","lamp"].join("-"), { v: ["zebra","quartz","81","lamp"].join("-") }); return ["set"];`,
        `const real = ["zebra","quartz","81","lamp"].join("-"); const [k] = await ml.vars.keys(); const got = await ml.vars.get(k); return [k.includes(real), got.v === real, k === "n-" + got.v];`,
    ], { between: async (i, { bg }) => { if (i === 1) await bg.context.chrome.storage.local.set({ ml_secret_registry: [{ name: "ZOO_PASS", value: SECRET }] }); } });
    assert.deepEqual(valueOf(results[1]), [false, false, true]);
});
