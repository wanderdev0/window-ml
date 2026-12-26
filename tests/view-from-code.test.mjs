// view-from-code.test.mjs — `ml.view.compile` from a run's own code (docs/spec/PROVENANCE_TEMPLATES.md, "Where it is
// reachable", slice 1's PR 4): the isolated world's member and what crosses from it, and the channel's `view` op. The
// routing is in exec-world.test.mjs; the worker's compile and its held values in view-compile-worker.test.mjs; a whole
// run in isolated-exec.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { runOn } from "./isolated-harness.mjs";

const { isolatedWrapper, isolatedMembers, unquotedJsx, ISOLATED_ML_MEMBERS } = await import("../src/sw/sw-isolated-exec.ts");
const { isoServer, ISO_REFUSED, ISO_ASK_MAX, ISO_VIEW_TEMPLATE_MAX, ISO_VIEW_HANDLE_MAX, ISO_VIEW_REFUSALS } = await import("../src/sw/iso-channel.ts");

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

test("a token behind a getter, an inherited token, a non-string token, a plain value and a list of data all cross as null; the getter never runs", async () => {
    const script = `{
        let ran = 0;
        const getter = {}; Object.defineProperty(getter, "token", { get() { ran++; return "@tool:a1b2c3d"; } });
        const inherited = Object.create({ token: "@tool:a1b2c3d" });
        for (const d of [getter, inherited, { token: 7 }, { total: 1 }, 42, null, undefined, [{ a: 1 }], [{ token: "@tool:a1b2c3d" }], [7, "@tool:a1b2c3d"]]) await ml.view.compile("x", d);
        return ran;
    }`;
    const { out, asked } = await inWorld(script);
    assert.deepEqual(asked.map((q) => q.args[1]), Array(10).fill(null));
    assert.equal(out.v, "0", "the getter never ran");
});

// --- what models write instead: one object, a function or bare JSX for the template, no await ---

test("one object, as compile_view takes it, crosses as the same request; tokens, token and data all name the handle", async () => {
    const T = JSON.stringify(TPL), H = "@tool:a1b2c3d";
    for (const [call, args] of [
        [`{ template: ${T}, tokens: ["${H}"], name: "hotels" }`, [TPL, H, "hotels"]],
        [`{ template: ${T}, tokens: "${H}" }`, [TPL, H]],
        [`{ template: ${T}, token: "${H}" }`, [TPL, H]],
        [`{ template: ${T}, data: "${H}", name: 7 }`, [TPL, H, "7"]],
        [`{ template: ${T}, data: { token: "${H}" } }`, [TPL, H]],
        [`{ template: ${T} }, "${H}", { name: "x" }`, [TPL, H, "x"]],
        [`${T}, ["${H}"], { name: "x" }`, [TPL, H, "x"]],
        [`{ template: ${T}, data: "@tool:b1b2c3d", token: "@tool:c1b2c3d", tokens: ["${H}"], columns: 3 }`, [TPL, H]],
    ]) {
        const { out, asked } = await inWorld(`(await ml.view.compile(${call}))`);
        assert.deepEqual(asked, [{ op: "view", call: "compile", args }], call);
        assert.equal(out.threw, undefined, call);
    }
});

test("a list with no handle or with two is refused in the world with the sentence saying one, and only which refusal it was crosses", async () => {
    const T = JSON.stringify(TPL);
    for (const l of ["[]", '["@tool:a1b2c3d", "@tool:b1b2c3d"]']) for (const call of [`${T}, ${l}`, `{ template: ${T}, tokens: ${l} }`]) {
        const { out, asked } = await inWorld(`(await ml.view.compile(${call}))`);
        assert.equal(out.threw, `TypeError: ${ISO_REFUSED.viewOneHandle}`, call);
        assert.deepEqual(asked, [{ op: "view", call: "refused", args: ["viewOneHandle"] }], call);
    }
});

test("a data field holding data gets the sentence asking for a handle", async () => {
    const ctx = (data) => `(await ml.view.compile({ template: ${JSON.stringify(TPL)}, data: ${data} }))`;
    for (const d of ["[{ a: 1 }]", "{ a: 1 }", "7"]) {
        const { asked } = await inWorld(ctx(d));
        assert.deepEqual(await serverWith(async () => assert.fail("compiled"))(asked[0]), { error: ISO_REFUSED.viewHandle }, d);
    }
});

test("in the object form the data itself and no handle cross as null, and no getter runs", async () => {
    const T = JSON.stringify(TPL);
    for (const o of [`{ template: ${T}, data: [{ a: 1 }] }`, `{ template: ${T} }`,
        `{ template: ${T}, get tokens() { globalThis.__ran = 1; return ["@tool:a1b2c3d"]; } }`]) {
        const { out, asked } = await inWorld(`{ await ml.view.compile(${o}); return globalThis.__ran ?? 0; }`);
        assert.deepEqual(asked.map((q) => q.args), [[TPL, null]], o);
        assert.equal(out.v, "0", o);
    }
});

test("a template that is not a string is refused in the world with the sentence saying so, and only which refusal it was crosses", async () => {
    for (const a of ['({ data }) => "x", "@tool:a1b2c3d"', '{ template: ({ data }) => "x", tokens: ["@tool:a1b2c3d"] }', '{ tokens: ["@tool:a1b2c3d"] }', '7, "@tool:a1b2c3d"', "undefined",
        '{ get template() { return "x"; }, tokens: ["@tool:a1b2c3d"] }']) {
        const { out, asked } = await inWorld(`(await ml.view.compile(${a}))`);
        assert.equal(out.threw, `TypeError: ${ISO_REFUSED.viewTemplate}`, a);
        assert.deepEqual(asked, [{ op: "view", call: "refused", args: ["viewTemplate"] }], a);
    }
});

test("a compile nobody awaited prints that it was not awaited, never {}; an awaited one is the answer", async () => {
    const { out } = await inWorld(`{ const v = ml.view.compile("x", "@tool:a1b2c3d"); return { v, w: await v }; }`);
    assert.deepEqual(JSON.parse(out.v), { v: ISO_REFUSED.viewAwait, w: { view: "@view:x" } });
});

test("JSX outside quotes is told apart from every other syntax error, and from JSX inside a string", () => {
    const err = "The exec threw: SyntaxError: Unexpected token '<'";
    for (const js of ['const v = await ml.view.compile(({ data }) => <Text>{data.a}</Text>, "@tool:a1b2c3d"); return v;', "ml.view.compile({ template: ({ data }) => (\n <List></List>) })", 'const d = @tool:a1b2c3d; ml.view.compile(({ d }) => <b>x</b>, d)'])
        assert.ok(unquotedJsx(js, err), js);
    assert.ok(unquotedJsx("f(() => <b>x</b>)", "The exec could not run in its isolated world (a syntax error?)."), "the user-scripts world's own wording");
    assert.ok(unquotedJsx("f(() => <b>x</b>)", "The isolated exec failed (Unexpected token '<')."), "the message without its error name");
    assert.ok(!unquotedJsx("JSON.parse('<b>')", "The exec threw: SyntaxError: Unexpected token '<', \"<b>\" is not valid JSON"), "a script that parses");
    for (const js of ["ml.view.compile(`({ data }) => <Text>x</Text>`, '@tool:a1b2c3d')", "const a = ;", "return 1 < 2;"]) assert.ok(!unquotedJsx(js, err), js);
    assert.ok(!unquotedJsx("f(() => <b>x</b>)", "The exec threw: TypeError: x is not a function"), "another error");
});

// --- the channel's view op ---

const serverWith = (view) => isoServer("run-1", [], { deref: () => undefined, holders: async () => null, columns: async () => ({}), ...(view ? { view } : {}) });

test("the view op passes exactly a template string and a handle string to deps.view, and refuses every other shape without calling it", async () => {
    const seen = [];
    const serve = serverWith(async (t, h) => { seen.push([t, h]); return { ok: { view: "@view:x" } }; });
    const bad = { error: ISO_REFUSED.malformed };
    for (const [call, args] of [["run", [TPL, "@tool:a1b2c3d"]], ["compile", [TPL]], ["compile", [TPL, "@tool:a1b2c3d", 7]], ["compile", [TPL, "@tool:a1b2c3d", { name: "x" }]], ["compile", [TPL, "@tool:a1b2c3d", "x", "y"]], ["compile", [7, "@tool:a1b2c3d"]], ["compile", "x"], ["compile", null], [null, [TPL, "@tool:a1b2c3d"]]])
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
/**
 * A whole run (isolated-harness runOn): fetch `value` as JSON, then `steps`; a script step is called with `at`, whose
 * `id` is the fetch's pointer, a JSON handle since fetch_url keeps a JSON body as JSON. `between(i, { bg })` runs before
 * the caller's script step `i` (counted over `steps`).
 */
function overView(value, steps, opts = {}) {
    return runOn("userScripts", steps.map((s) => typeof s === "function" ? (id) => s({ id }) : s), {
        fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: JSON.stringify(value) }, types: { [DATA]: "application/json" }, ...opts,
    });
}

test("HOST: a key that is a registered value lists as its fake in a compile from the run's code (the run's forms reach the compile)", HT, async () => {
    // Registered only AFTER the fetch, so the stored body keeps the key as written and only the compile's own faking can
    // hide it; the script checks what crossed to it, before the loop's scrub of its result.
    // A value no built-in pattern knows (a `ghp_` token is cut by the loop's own scrub before the registry is consulted, which
    // would hide whether the compile fakes it): only the registry makes it a secret.
    const SECRET = "orchid-lantern-meridian-4471";
    const r = await overView({ plain: 1, [SECRET]: 2 }, [
        (at) => `const r = await ml.view.compile("({ data }) => <Text>{data.missing}</Text>", "@tool:${at.id}");
            const s = JSON.stringify(r);
            return { raw: s.includes(${JSON.stringify(SECRET.slice(0, 10))} + ${JSON.stringify(SECRET.slice(10))}), plain: s.includes("plain"), keys: /keys: /.test(s), compiled: !!r.view };`,
    ], { between: (i, { bg }) => { if (i === 0) bg.setLocal({ ml_secret_registry: [{ name: "GH", value: SECRET }] }); } });
    assert.deepEqual(answerOf(r.results[0]), { raw: false, plain: true, keys: true, compiled: false }, r.results[0]);
});

test("HOST: two exec steps in two turns, at the same place in each, compiling the same template over the same handle mint two ids", HT, async () => {
    // Within one turn every step's seq differs anyway; a second turn restarts the per-turn count, so only the run's seq base
    // keeps the second turn's step from the first's place. Turn 1: fetch, compile. Turn 2: a dereference, compile: each
    // compile is its turn's second step.
    const compile = (at) => `const r = await ml.view.compile("({ data }) => <Text>{data.a}</Text>", "@tool:${at.id}"); return r.view ?? r;`;
    const r = await overView({ a: "x" }, [compile, { end: true }, { name: "dereference", args: { token: '@tool:"d"' } }, compile]);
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
        bg.setLocal({ ml_secret_registry: [{ name: "OTHER", value: `sk_live_${"Qw9".repeat(10)}` }] });
        // The worker's realm's own Object (its built-ins are not properties of the sandbox object).
        const RealmObject = vm.runInContext("Object", bg.context), keys = RealmObject.keys;
        RealmObject.keys = function (o) { if (o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, "__boom")) throw new Error(`boom at http://host/api/chat/completions with ${KEY} under ${FILTER}`); return keys(o); };
    } });
    assert.deepEqual(answerOf(r.results[0]), { threw: true, boom: true, url: false, key: false, filter: false }, r.results[0]);
});

test("the worker answers a reported refusal with its own sentence for a key on its list, and any other key, count or field as malformed, never compiling", async () => {
    let compiles = 0;
    const serve = isoServer("run1", [], { deref: () => undefined, holders: async () => [], columns: async () => ({}), view: async () => { compiles++; return { ok: {} }; } });
    const ask = (args, more) => serve({ op: "view", call: "refused", args, ...more });
    assert.deepEqual([...ISO_VIEW_REFUSALS], ["viewTemplate", "viewOneHandle"]);
    for (const k of ISO_VIEW_REFUSALS) assert.deepEqual(await ask([k]), { error: ISO_REFUSED[k] });
    const bad = [["viewSize"], ["malformed"], ["constructor"], ["__proto__"], ["SENTINEL"], [["viewTemplate"]], [{ toString: () => "viewTemplate" }], [0], [], ["viewTemplate", "SENTINEL"], "viewTemplate", null, undefined];
    for (const args of bad) assert.deepEqual(await ask(args), { error: ISO_REFUSED.malformed }, JSON.stringify(args));
    assert.deepEqual(await ask(["viewTemplate"], { text: "SENTINEL" }), { error: ISO_REFUSED.malformed }, "one field more");
    assert.equal(compiles, 0);
});

test("HOST: a script that drops a failed compile's answer is told in its result; one that returns the answer is not", HT, async () => {
    const T = "({ data }) => <Text>{data.missing}</Text>";
    const r = await overView({ a: "x" }, [
        (at) => `await ml.view.compile(${JSON.stringify(T)}, "@tool:${at.id}", { name: "one" }); return "compiled";`,
        (at) => `return await ml.view.compile(${JSON.stringify(T)}, "@tool:${at.id}");`,
        (at) => `await ml.view.compile("({ data }) => <Text>{data.a}</Text>", "@tool:${at.id}"); return "compiled";`,
    ]);
    assert.match(r.results[0], /^compiled\n[^]*\n\(An ml\.view\.compile call in this exec did not compile and made no view: L1:\d+ [^\n]*missing[^\n]*\)$/);
    assert.ok(answerOf(r.results[1]).errors.length, r.results[1]);
    for (const k of [1, 2]) assert.doesNotMatch(r.results[k], /made no view/, r.results[k]);
});

test("HOST: several dropped failures are counted in one line, and an exec that compiled nothing has none", HT, async () => {
    const r = await overView({ a: "x" }, [
        (at) => `for (const k of ["one", "two"]) await ml.view.compile("({ data }) => <Text>{data." + k + "}</Text>", "@tool:${at.id}"); return "made both";`,
        () => 'return "nothing compiled";',
    ]);
    const lines = r.results[0].split("\n").filter((l) => /made no view/.test(l));
    assert.equal(lines.length, 1, r.results[0]);
    assert.match(lines[0], /^\(2 ml\.view\.compile calls in this exec did not compile and made no view: [^\n]*"one"[^\n]*; [^\n]*"two"[^\n]*\. Use return await ml\.view\.compile\(\.\.\.\) to see its answer\.\)$/);
    assert.doesNotMatch(r.results[1], /ml\.view\.compile/);
});

test("HOST: a registered value in a field's name reads in the line as it does in the answer the script returns", HT, async () => {
    // Registered after the fetch, so the stored body keeps the name as written.
    const SECRET = "orchid-lantern-meridian-4471", T = "({ data }) => <Text>{data.missing}</Text>";
    const r = await overView({ plain: 1, [SECRET]: 2 }, [
        (at) => `await ml.view.compile(${JSON.stringify(T)}, "@tool:${at.id}"); return "compiled";`,
        (at) => `return await ml.view.compile(${JSON.stringify(T)}, "@tool:${at.id}");`,
    ], { between: (i, { bg }) => { if (i === 0) bg.setLocal({ ml_secret_registry: [{ name: "GH", value: SECRET }] }); } });
    const line = r.results[0].split("\n").find((l) => /made no view/.test(l)), [error] = answerOf(r.results[1]).errors;
    assert.match(error.text, /keys: .*plain/, "control: the answer names the fields");
    assert.ok(line.includes(error.text), `${line} / ${error.text}`);
    for (const text of r.results) assert.ok(!text.includes(SECRET), text);
});

test("HOST: a call that is not awaited is told in the result when it was refused or did not compile, and a view it made is kept", HT, async () => {
    const T = "({ data }) => <Text>{data.a}</Text>";
    const calls = [
        ["rows as the handle", (at) => `ml.view.compile(${JSON.stringify(T)}, [["x"]]); return "made it";`, ISO_REFUSED.viewHandle],
        ["a function as the template", (at) => `ml.view.compile(() => 1, "@tool:${at.id}").catch(() => {}); return "made it";`, ISO_REFUSED.viewTemplate],
        ["two handles", (at) => `ml.view.compile(${JSON.stringify(T)}, ["@tool:${at.id}", "@tool:${at.id}"]).catch(() => {}); return "made it";`, ISO_REFUSED.viewOneHandle],
        ["a wrong field", (at) => `ml.view.compile("({ data }) => <Text>{data.missing}</Text>", "@tool:${at.id}"); return "made it";`, "missing"],
        ["one that compiles", (at) => `ml.view.compile(${JSON.stringify(T)}, "@tool:${at.id}"); return "made it";`, null],
    ];
    const r = await overView({ a: "x" }, calls.map(([, f]) => f));
    calls.forEach(([what, , text], i) => {
        assert.match(r.results[i], /^made it\n/, what);
        if (text === null) return assert.doesNotMatch(r.results[i], /made no view/, what);
        const line = r.results[i].split("\n").at(-1);
        assert.ok(line.startsWith("(An ml.view.compile call in this exec did not compile and made no view: ") && line.includes(text.replace(/\.$/, "")), `${what}: ${line}`);
    });
});
