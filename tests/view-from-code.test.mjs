// view-from-code.test.mjs — `ml.view.compile` from a run's own code (docs/spec/PROVENANCE_TEMPLATES.md, "Where it is
// reachable", slice 1's PR 4): the isolated world's member and what crosses from it, and the channel's `view` op. The
// routing is in exec-world.test.mjs; the worker's compile and its held values in view-compile-worker.test.mjs; a whole
// run in isolated-exec.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

const { isolatedWrapper, isolatedMembers, ISOLATED_ML_MEMBERS } = await import("../src/sw/sw-isolated-exec.ts");
const { isoServer, ISO_REFUSED, ISO_ASK_MAX, ISO_VIEW_TEMPLATE_MAX, ISO_VIEW_HANDLE_MAX } = await import("../src/sw/iso-channel.ts");

const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
const TPL = "({ data }) => <Text>{data.a}</Text>";

/**
 * Run a script in the wrapper with a channel that records each request and answers `answer`.
 * @param {string} inner the script as an async arrow's body
 * @param {object} bindings what the worker bound
 * @returns {Promise<{ out: object, asked: object[] }>}
 */
async function inWorld(inner, bindings = { reads: [], view: true }, answer = { ok: { view: "@view:x" } }) {
    const asked = [];
    const ctx = vm.createContext({ console: QUIET, __ask: async (req) => { asked.push(JSON.parse(JSON.stringify(req))); return answer; } });
    const out = await vm.runInContext(isolatedWrapper(inner, bindings, "N1", "", "__ask"), ctx);
    return { out: JSON.parse(JSON.stringify(out)), asked };
}

// --- the member: bound only when the worker bound it ---

test("ml.view is a member of an isolated exec only when the worker bound it", () => {
    assert.ok(ISOLATED_ML_MEMBERS.includes("view"));
    assert.ok(!isolatedMembers({ reads: [] }).includes("view"), "not bound: not a member");
    assert.ok(isolatedMembers({ reads: [], view: true }).includes("view"));
});

test("unbound, ml.view throws the sentence naming the members the exec has, and asks the worker nothing", async () => {
    const { out, asked } = await inWorld("(await ml.view.compile('x', '@tool:a1b2c3d'))", { reads: [] });
    assert.match(out.threw, /ml\.view is not available in this exec, which runs in an isolated world/);
    assert.deepEqual(asked, []);
});

// --- what crosses: the template and the handle string, nothing else ---

test("a handle string crosses as written, with the template", async () => {
    const { out, asked } = await inWorld(`(await ml.view.compile(${JSON.stringify(TPL)}, "@tool:a1b2c3d"))`);
    assert.deepEqual(asked, [{ op: "view", call: "compile", args: [TPL, "@tool:a1b2c3d"] }]);
    assert.deepEqual(JSON.parse(out.v), { view: "@view:x" }, "the worker's answer is what the call returns");
});

test("a result object crosses as its own token data field alone; no other field of it is read", async () => {
    const script = `{
        const r = { stdout: "secret output", code: 0 };
        Object.defineProperty(r, "token", { value: "@tool:a1b2c3d", enumerable: true });
        const watched = new Proxy(r, { get(t, k) { globalThis.__reads = (globalThis.__reads || []).concat(String(k)); return t[k]; } });
        await ml.view.compile("x", watched);
        return globalThis.__reads || [];
    }`;
    const { out, asked } = await inWorld(script);
    assert.deepEqual(asked.map((q) => q.args[1]), ["@tool:a1b2c3d"]);
    assert.deepEqual(JSON.parse(out.v), [], "no property of the object was read through get: stdout and code never");
});

test("a token behind a getter, an inherited token, a non-string token and a plain value all cross as null; the getter never runs", async () => {
    const script = `{
        let ran = 0;
        const getter = {}; Object.defineProperty(getter, "token", { get() { ran++; return "@tool:a1b2c3d"; } });
        const inherited = Object.create({ token: "@tool:a1b2c3d" });
        for (const d of [getter, inherited, { token: 7 }, { total: 1 }, 42, null, undefined, ["@tool:a1b2c3d"]]) await ml.view.compile("x", d);
        return ran;
    }`;
    const { out, asked } = await inWorld(script);
    assert.deepEqual(asked.map((q) => q.args[1]), [null, null, null, null, null, null, null, null]);
    assert.equal(out.v, "0", "the getter never ran");
});

// --- the channel's view op ---

const serverWith = (view) => isoServer("run-1", [], { deref: () => undefined, holders: async () => null, columns: async () => ({}), ...(view ? { view } : {}) });

test("the view op passes exactly a template string and a handle string to deps.view, and refuses every other shape without calling it", async () => {
    const seen = [];
    const serve = serverWith(async (t, h) => { seen.push([t, h]); return { ok: { view: "@view:x" } }; });
    const bad = { error: ISO_REFUSED.malformed };
    for (const [call, args] of [["run", [TPL, "@tool:a1b2c3d"]], ["compile", [TPL]], ["compile", [TPL, "@tool:a1b2c3d", "x"]], ["compile", [7, "@tool:a1b2c3d"]], ["compile", "x"], ["compile", null], [null, [TPL, "@tool:a1b2c3d"]]])
        assert.deepEqual(await serve({ op: "view", call, args }), bad, JSON.stringify([call, args]));
    for (const h of [null, 7, { token: "@tool:a1b2c3d" }, "x".repeat(ISO_VIEW_HANDLE_MAX + 1)])
        assert.deepEqual(await serve({ op: "view", call: "compile", args: [TPL, h] }), { error: ISO_REFUSED.viewHandle }, JSON.stringify(h).slice(0, 40));
    assert.deepEqual(await serve({ op: "view", call: "compile", args: ["x".repeat(ISO_VIEW_TEMPLATE_MAX + 1), "@tool:a1b2c3d"] }), { error: ISO_REFUSED.viewSize });
    assert.deepEqual(seen, [], "nothing refused reached deps.view");
    assert.deepEqual(await serve({ op: "view", call: "compile", args: ["x".repeat(ISO_VIEW_TEMPLATE_MAX), "@tool:a1b2c3d"] }), { ok: { view: "@view:x" } }, "at the cap it passes");
    assert.deepEqual(seen.length, 1);
});

test("without deps.view the op is refused with its own sentence; a throwing compile answers its message", async () => {
    assert.deepEqual(await serverWith()({ op: "view", call: "compile", args: [TPL, "@tool:a1b2c3d"] }), { error: ISO_REFUSED.noView });
    assert.deepEqual(await serverWith(async () => { throw new Error("broke"); })({ op: "view", call: "compile", args: [TPL, "@tool:a1b2c3d"] }), { error: "broke" });
});

test("HALTING: view requests spend the pointer reads' budget; past it each is refused without calling the compile", async () => {
    let calls = 0;
    const serve = serverWith(async () => { calls++; return { ok: {} }; });
    for (let i = 0; i < ISO_ASK_MAX; i++) assert.ok("ok" in await serve({ op: "view", call: "compile", args: [TPL, "@tool:a1b2c3d"] }));
    assert.deepEqual(await serve({ op: "view", call: "compile", args: [TPL, "@tool:a1b2c3d"] }), { error: ISO_REFUSED.budget });
    assert.equal(calls, ISO_ASK_MAX);
});
