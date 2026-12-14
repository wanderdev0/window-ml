// view-from-code.test.mjs — `ml.view.compile` from a run's own code (docs/spec/PROVENANCE_TEMPLATES.md, "Where it is
// reachable", slice 1's PR 4): the isolated world's member and what crosses from it, and the channel's `view` op. The
// routing is in exec-world.test.mjs; the worker's compile and its held values in view-compile-worker.test.mjs; a whole
// run in isolated-exec.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runOn } from "./isolated-harness.mjs";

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

// --- the host's compile, in a whole run: its forms, its place and its scrub (the review of 84d11cd3) ---

const HT = { timeout: 60000 };
const DATA = "https://data.example/d.json";
/** The exec's answer: its returned value, the isolated-world note after it dropped. */
const answerOf = (text) => JSON.parse(String(text).split("\n\n(Ran in an isolated world")[0]);
/** The id of the last VIEW a piped dereference minted, from what the model was last sent. */
const lastView = (bg) => {
    const last = bg.calls.filter((c) => String(c.url).includes("/chat/completions")).at(-1);
    const texts = (last?.body?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    return [...texts.join("\n").matchAll(/\[this view is @tool:([0-9a-f]{7})/g)].at(-1)?.[1];
};
/** The piped dereference that drops fetch_url's "Fetched" line: the view it mints is typed by its own text, so it is a
 *  JSON pointer, the one JSON handle a run reaches in this PR. */
const VIEW_OF_FETCH = { name: "dereference", args: { token: '@tool:"d"', pipe: "grep -v '^Fetched'" } };
/**
 * A whole run (isolated-harness runOn): fetch `value` as JSON, a piped dereference minting a JSON view of it, then `steps`;
 * a script step is called with `at`, whose `id` is that view's id once minted. `between(i, { bg })` runs before the
 * caller's script step `i` (counted over `steps`).
 */
function overView(value, steps, { between, ...opts } = {}) {
    const at = {};
    return runOn("userScripts", [VIEW_OF_FETCH, ...steps.map((s) => typeof s === "function" ? () => s(at) : s)], {
        fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: JSON.stringify(value) }, types: { [DATA]: "application/json" }, ...opts,
        // runOn counts every step after the fetches, the dereference included: `between` here counts from the caller's first.
        between: async (i, ctx) => { at.id ??= lastView(ctx.bg); await between?.(i - 1, ctx); },
    });
}

test("HOST: a key that is a registered value lists as its fake in a compile from the run's code (the run's forms reach the compile)", HT, async () => {
    // Registered only AFTER the steps that hold it, so the pointer keeps the key as written and only the compile's own faking
    // can hide it; the script checks what crossed to it, before the loop's scrub of its result.
    // A value no built-in pattern knows (a `ghp_` token is cut by the loop's own scrub before the registry is consulted, which
    // would hide whether the compile fakes it): only the registry makes it a secret.
    const SECRET = "orchid-lantern-meridian-4471";
    const r = await overView({ plain: 1, [SECRET]: 2 }, [
        (at) => `const r = await ml.view.compile("({ data }) => <Text>{data.missing}</Text>", "@tool:${at.id}");
            const s = JSON.stringify(r);
            return { raw: s.includes(${JSON.stringify(SECRET.slice(0, 10))} + ${JSON.stringify(SECRET.slice(10))}), plain: s.includes("plain"), keys: /keys: /.test(s), compiled: !!r.view };`,
    ], { between: (i, { bg }) => { if (i === 0) bg.setLocal({ ml_secret_registry: [{ name: "gh", value: SECRET }] }); } });
    assert.deepEqual(answerOf(r.results[1]), { raw: false, plain: true, keys: true, compiled: false }, r.results[1]);
});

test("HOST: two exec steps in two turns, at the same place in each, compiling the same template over the same handle mint two ids", HT, async () => {
    // Within one turn every step's seq differs anyway; a second turn restarts the per-turn count, so only the run's seq base
    // keeps the second turn's step from the first's place. Turn 1: fetch, dereference, compile. Turn 2: two steps, compile.
    const compile = (at) => `const r = await ml.view.compile("({ data }) => <Text>{data.a}</Text>", "@tool:${at.id}"); return r.view ?? r;`;
    const r = await overView({ a: "x" }, [compile, { end: true }, { name: "dereference", args: { token: '@tool:"d"' } }, { name: "dereference", args: { token: '@tool:"d"' } }, compile]);
    const ids = r.results.filter((t) => /@view:/.test(t)).map((t) => String(t).split("\n\n(Ran in an isolated world")[0]);
    assert.equal(ids.length, 2, `two compiles answered: ${JSON.stringify(r.results).slice(0, 2000)}`);
    for (const v of ids) assert.match(v, /^@view:[0-9a-f]{7}$/);
    assert.notEqual(ids[0], ids[1], "the second turn's compile is at another place");
});

test("HOST: a compile that throws with the server URL, the API key and the model filter in its message reaches the script with none of them", HT, async () => {
    const KEY = `sk-live-${"Rt5".repeat(10)}`, FILTER = "^default-mo.*$";   // a key long enough to be a key (MIN_KEY); a filter the run's model passes
    // Test double: the worker realm's Object.keys throws for the one value marked `__boom`, which only the compile's faking
    // walks. Today nothing reachable throws with config in its message; this pins that the host scrubs whatever does.
    const r = await overView({ __boom: 1 }, [
        (at) => `try { const r = await ml.view.compile("({ data }) => <Text>{data.__boom}</Text>", "@tool:${at.id}"); return { threw: false, r }; }
            catch (e) { const m = String(e && e.message); return { threw: true, boom: m.includes("boom"), url: m.includes("http://host"), key: m.includes(${JSON.stringify(KEY.slice(0, 12))} + ${JSON.stringify(KEY.slice(12))}), filter: m.includes(${JSON.stringify(FILTER)}) }; }`,
    ], { configExtra: { apiKey: KEY, modelFilter: FILTER }, between: (i, { bg }) => {
        if (i !== 0) return;
        // A registered value, so the compile's faking walks the value (with no forms there is nothing to fake).
        bg.setLocal({ ml_secret_registry: [{ name: "other", value: `sk_live_${"Qw9".repeat(10)}` }] });
        // The worker's realm's own Object (its built-ins are not properties of the sandbox object).
        const RealmObject = vm.runInContext("Object", bg.context), keys = RealmObject.keys;
        RealmObject.keys = function (o) { if (o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, "__boom")) throw new Error(`boom at http://host/api/chat/completions with ${KEY} under ${FILTER}`); return keys(o); };
    } });
    assert.deepEqual(answerOf(r.results[1]), { threw: true, boom: true, url: false, key: false, filter: false }, r.results[1]);
});
