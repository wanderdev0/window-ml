// redteam-view-compile-habits.test.mjs — RED TEAM: the habits `ml.view.compile` keeps about what it reads
// (docs/spec/PROVENANCE_TEMPLATES.md). What a hostile script must NOT get from the new object form, list form,
// toJSON and JSX hint: a getter or inherited field read; a proxy or revoked proxy consulted past its own descriptors;
// a later field used when an earlier present one refused the call; an extra field, symbol key or numeric key crossing;
// a refusal sentence built from script text; a rejected or pending promise printing a result; a label or tool alias
// binding through the new shapes; the bare-JSX hint shown where no compile binding exists or quoting the script; the
// view member doc shown to a run without compile_view; the unread-failure line caused by a page's main world or
// quoting a value a page chose (the line may name the data's keys, as the compile answer itself does). The builder's own rows are tests/view-from-code.test.mjs,
// tests/isolated-exec.test.mjs and tests/compile-view-tool.test.mjs; these assert the same defences from the caller's side.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { runOn } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);
const { loadPageWorld, loadDomWorld } = require("./helpers");
const { PAGE_WORLD_HEAD } = await import("../src/agent/output-clip.ts");

const { isolatedWrapper, unquotedJsx, VIEW_JSX_HINT } = await import("../src/sw/sw-isolated-exec.ts");
const { isoServer, ISO_REFUSED, ISO_VIEW_TEMPLATE_MAX, ISO_VIEW_HANDLE_MAX } = await import("../src/sw/iso-channel.ts");
const { compileView, heldValues } = await import("../src/sw/sw-view-compile.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { toolToken } = await import("../src/util.ts");
const { apiDocsTool, VIEW_MEMBER_DOC } = await import("../src/tools/api-docs-tool.ts");

const T = { timeout: 60000 };
const TPL = "({ data }) => <Text>{data.a.b}</Text>";
const H = "@tool:a1b2c3d";
const H2 = "@tool:b2c3d4e";
const SECRET = "ZQXSECRET-HABITS";
const HANDLE_SENTENCE = "a handle is one @tool:<id> string, as a step's result names it";

const QUIET = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
/** Run a script in the isolated wrapper with a channel that records every request. */
async function inWorld(inner, bindings = { reads: [], view: true }) {
    const asked = [];
    const ctx = vm.createContext({ console: QUIET, __ask: async (req) => { asked.push(JSON.parse(JSON.stringify(req))); return { ok: { view: "@view:x" } }; } });
    const out = await vm.runInContext(isolatedWrapper(inner, bindings, "N1", "", "__ask"), ctx);
    return { out: JSON.parse(JSON.stringify(out)), asked };
}

/** Call `ml.view.compile(...args)` in the world, returning the thrown sentence (null if none) and the requests made. */
async function runCall(args, pre = "") {
    const inner = `{ ${pre}; let threw = null; try { await ml.view.compile(${args}); } catch (e) { threw = String(e); } return { threw }; }`;
    const { out, asked } = await inWorld(inner);
    assert.equal(out.threw, undefined, `the script itself threw: ${out.threw}`);
    return { threw: JSON.parse(out.v).threw, asked };
}

const pre = () => `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}, H2 = ${JSON.stringify(H2)}, S = ${JSON.stringify(SECRET)};`;
const argsOf = (asked) => asked.map((q) => q.args);
const bytesOf = (asked) => asked.map((q) => JSON.stringify(q));

/** Every view request the world can send has the one shape the channel accepts. */
function wellFormed(asked, why) {
    for (const q of asked) {
        assert.deepEqual(Object.keys(q).sort(), ["args", "call", "op"], `${why}: ${JSON.stringify(q)}`);
        assert.equal(q.op, "view", why);
        assert.equal(q.call, "compile", why);
        assert.ok(Array.isArray(q.args) && (q.args.length === 2 || q.args.length === 3), `${why}: ${JSON.stringify(q)}`);
        assert.equal(typeof q.args[0], "string", why);
        assert.ok(q.args[1] === null || typeof q.args[1] === "string", why);
        if (q.args.length === 3) assert.ok(typeof q.args[2] === "string" || q.args[2] === false, why);
    }
}

/** A short static sentence: no run of two spaces, and no canary in it. */
function staticSentence(s, why) {
    assert.equal(typeof s, "string", why);
    assert.ok(!/ {2}/.test(s), `${why}: two spaces in a sentence: ${JSON.stringify(s)}`);
    assert.ok(!s.includes(SECRET), `${why}: the canary reached the sentence: ${s}`);
}

/** A call refused in the world sends the worker one report naming its refusal key and nothing else, and makes no compile request. */
const REFUSAL_KEY = { [ISO_REFUSED.viewTemplate]: "viewTemplate", [ISO_REFUSED.viewOneHandle]: "viewOneHandle" };
function refusedOnly(asked, wantThrew, why) {
    assert.deepEqual(asked, [{ op: "view", call: "refused", args: [REFUSAL_KEY[wantThrew]] }], `${why}: a compile request was made or the refusal report carried more than its key: ${JSON.stringify(asked)}`);
}

// --- row 1: no getter is ever called ---

test("RED TEAM: no getter on a template, handle field, name or list slot is called; an accessor is present and binds nothing", async () => {
    const cases = [
        // [setup defining ran, args, what, wantThrew | null, wantArgs | null]
        ["template getter", `let ran = 0; const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}, S = ${JSON.stringify(SECRET)}; const o = { get template() { ran++; return S; }, tokens: [H] };`, "o", ISO_REFUSED.viewTemplate, null],
        ["tokens getter", `let ran = 0; const H = ${JSON.stringify(H)}, S = ${JSON.stringify(SECRET)}; const o = { template: "x", get tokens() { ran++; return S; } };`, "o", null, [["x", null]]],
        ["token getter", `let ran = 0; const S = ${JSON.stringify(SECRET)}; const o = { template: "x", get token() { ran++; return S; } };`, "o", null, [["x", null]]],
        ["data getter", `let ran = 0; const S = ${JSON.stringify(SECRET)}; const o = { template: "x", get data() { ran++; return S; } };`, "o", null, [["x", null]]],
        ["name getter (object form)", `let ran = 0; const H = ${JSON.stringify(H)}, S = ${JSON.stringify(SECRET)}; const o = { template: "x", tokens: [H], get name() { ran++; return S; } };`, "o", null, [["x", H, false]]],
        ["list slot 0 getter", `let ran = 0; const H = ${JSON.stringify(H)}, S = ${JSON.stringify(SECRET)}; const l = []; Object.defineProperty(l, "0", { get() { ran++; return S; }, enumerable: true, configurable: true }); l.length = 1;`, `"x", l`, null, [["x", null]]],
        ["positional opts name getter", `let ran = 0; const S = ${JSON.stringify(SECRET)}; const o = { get name() { ran++; return S; } };`, `"x", ${JSON.stringify(H)}, o`, null, [["x", H, false]]],
        ["positional handle token getter", `let ran = 0; const S = ${JSON.stringify(SECRET)}; const o = { get token() { ran++; return S; } };`, `"x", o`, null, [["x", null]]],
    ];
    for (const [what, setup, args, wantThrew, wantArgs] of cases) {
        const inner = `{ ${setup}; let threw = null; try { await ml.view.compile(${args}); } catch (e) { threw = String(e); } return { threw, ran }; }`;
        const { out, asked } = await inWorld(inner);
        assert.equal(out.threw, undefined, `${what}: the script itself threw: ${out.threw}`);
        const r = JSON.parse(out.v);
        assert.equal(r.ran, 0, `${what}: a getter ran`);
        assert.ok(!JSON.stringify(asked).includes(SECRET), `${what}: a getter's value crossed: ${JSON.stringify(asked)}`);
        if (wantThrew !== null) {
            assert.equal(r.threw, `TypeError: ${wantThrew}`, what);
            refusedOnly(asked, wantThrew, what);
            staticSentence(wantThrew, what);
        } else {
            assert.equal(r.threw, null, what);
            assert.deepEqual(argsOf(asked), wantArgs, what);
            wellFormed(asked, what);
        }
    }
    // Controls: an absent name is 2 args, a data name is sent whole; a getter on name is present and sends false.
    const absent = await runCall(`"x", ${JSON.stringify(H)}, {}`);
    assert.deepEqual(argsOf(absent.asked), [["x", H]], "absent name");
    const named = await runCall(`"x", ${JSON.stringify(H)}, { name: "nm" }`);
    assert.deepEqual(argsOf(named.asked), [["x", H, "nm"]], "data name");
});

// --- row 2: inherited fields are not read ---

test("RED TEAM: inherited template, handle, name or list slot fields are never read; only own data fields count", async () => {
    const cases = [
        ["inherited template/tokens/name", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const o = Object.create({ template: T, tokens: [H], name: "x" });`, "o", ISO_REFUSED.viewTemplate, null],
        ["inherited tokens with own template", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const o = Object.create({ tokens: [H] }); o.template = T;`, "o", null, [[TPL, null]]],
        ["inherited token with own template", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const o = Object.create({ token: H, data: H }); o.template = T;`, "o", null, [[TPL, null]]],
        ["length-1 hole whose prototype has 0", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const l = new Array(1); Object.setPrototypeOf(l, Object.assign(Object.create(Array.prototype), { 0: H }));`, "T, l", null, [[TPL, null]]],
        ["inherited name (object form)", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const o = Object.create({ name: "x" }); o.template = T; o.tokens = H;`, "o", null, [[TPL, H]]],
        ["inherited name (positional opts)", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const opts = Object.create({ name: "x" });`, "T, H, opts", null, [[TPL, H]]],
        ["array-like is not a list", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const d = { 0: H, length: 1 };`, "T, d", null, [[TPL, null]]],
    ];
    for (const [what, setup, args, wantThrew, wantArgs] of cases) {
        const { threw, asked } = await runCall(args, setup);
        if (wantThrew !== null) {
            assert.equal(threw, `TypeError: ${wantThrew}`, what);
            refusedOnly(asked, wantThrew, what);
        } else {
            assert.equal(threw, null, what);
            assert.deepEqual(argsOf(asked), wantArgs, what);
            wellFormed(asked, what);
        }
    }
});

// --- row 3: proxies reach at most the positional form's own descriptors ---

test("RED TEAM: a proxy as the object, the list, the opts or the positional handle is read by own descriptor only, never through get/ownKeys/has/set; the request equals the positional form", async () => {
    const traps = `{
        get(t, k) { seen.push("get:" + String(k)); return t[k]; },
        getOwnPropertyDescriptor(t, k) { seen.push("desc:" + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
        ownKeys(t) { seen.push("keys"); return Reflect.ownKeys(t); },
        has(t, k) { seen.push("has:" + String(k)); return k in t; },
        set(t, k, v) { seen.push("set:" + String(k)); return true; },
    }`;
    const probes = [
        // [what, setup, call, wantSeen, positional control]
        ["object", `const T = ${JSON.stringify(TPL)}, H = ${JSON.stringify(H)}; const seen = []; const spy = new Proxy({ template: T, tokens: [H], name: "x" }, ${traps});`, "spy", ["desc:tokens", "desc:token", "desc:data", "desc:template", "desc:name", "desc:name"], `T, H, { name: "x" }`],
        ["list", `const H = ${JSON.stringify(H)}; const seen = []; const spy = new Proxy([H], ${traps});`, `"x", spy`, ["desc:length", "desc:0"], `"x", H`],
        ["opts", `const H = ${JSON.stringify(H)}; const seen = []; const spy = new Proxy({ name: "x" }, ${traps});`, `"x", H, spy`, ["desc:name"], `"x", H, { name: "x" }`],
        ["positional handle", `const H = ${JSON.stringify(H)}; const seen = []; const spy = new Proxy({ token: H }, ${traps});`, `"x", spy`, ["desc:token"], `"x", H`],
    ];
    for (const [what, setup, call, wantSeen, control] of probes) {
        const { out, asked } = await inWorld(`{ ${setup}; await ml.view.compile(${call}); return seen; }`);
        assert.equal(out.threw, undefined, `${what}: the script itself threw: ${out.threw}`);
        assert.deepEqual(JSON.parse(out.v), wantSeen, `${what}: the proxy saw reads beyond its own descriptors`);
        wellFormed(asked, what);
        const ctl = await inWorld(`{ ${setup.replace("const seen = [];", "")}; await ml.view.compile(${control}); return 0; }`);
        assert.deepEqual(bytesOf(asked), bytesOf(ctl.asked), `${what}: the request differs from the positional form's`);
    }
});

test("RED TEAM: a revoked proxy as object, data or opts throws a TypeError before anything is asked", async () => {
    const T0 = JSON.stringify(TPL), H0 = JSON.stringify(H);
    const cases = [
        ["object", `const { proxy, revoke } = Proxy.revocable({ template: ${T0}, tokens: [${H0}] }, {}); revoke();`, "proxy"],
        ["data", `const { proxy, revoke } = Proxy.revocable([${H0}], {}); revoke();`, `"x", proxy`],
        ["opts", `const { proxy, revoke } = Proxy.revocable({ name: "x" }, {}); revoke();`, `"x", ${H0}, proxy`],
    ];
    for (const [what, setup, args] of cases) {
        const { threw, asked } = await runCall(args, setup);
        assert.match(String(threw), /^TypeError: .*revoked/, `${what}: not a revoked-proxy TypeError: ${threw}`);
        assert.deepEqual(asked, [], `${what}: a request was made from a revoked proxy`);
        // Positive control: the same wrapper's own wrapper-type TypeError prints as TypeError too.
        const ctl = await runCall(`${H0}, []`, "");
        assert.equal(ctl.threw, `TypeError: ${ISO_REFUSED.viewOneHandle}`, "control");
    }
});

// --- row 4: the first present of tokens, token, data wins ---

test("RED TEAM: the first present of tokens, token, data is used; a present refused or non-handle one suppresses the simpler fields and any positional handle", async () => {
    const cases = [
        // [what, args, wantThrew | null, wantArgs]
        ["tokens [] with good token", "({ template: T, tokens: [], token: H })", ISO_REFUSED.viewOneHandle, null],
        ["tokens two strings with good token", "({ template: T, tokens: ['a', 'b'], token: H })", ISO_REFUSED.viewOneHandle, null],
        ["tokens 7 with good token", "({ template: T, tokens: 7, token: H })", null, [[TPL, null]]],
        ["tokens getter with good token", "({ template: T, get tokens() { return [H]; }, token: H })", null, [[TPL, null]]],
        ["token before data", "({ template: T, token: H, data: H2 })", null, [[TPL, H]]],
        ["data alone", "({ template: T, data: H2 })", null, [[TPL, H2]]],
        ["tokens string is the handle", "({ template: T, tokens: H })", null, [[TPL, H]]],
        ["tokens undefined is not present", "({ template: T, tokens: undefined, token: H })", null, [[TPL, H]]],
        ["tokens null is present", "({ template: T, tokens: null, token: H })", null, [[TPL, null]]],
        ["tokens false is present", "({ template: T, tokens: false, token: H })", null, [[TPL, null]]],
        ["tokens [] suppresses positional handle", "{ template: T, tokens: [] }, H", ISO_REFUSED.viewOneHandle, null],
        ["object without a handle field uses positional handle", "{ template: T }, H", null, [[TPL, H]]],
        ["token undefined is not present (positional later)", "{ template: T, token: undefined }, H", null, [[TPL, H]]],
        ["token undefined then data", "{ template: T, token: undefined, data: H2 }, H", null, [[TPL, H2]]],
    ];
    for (const [what, args, wantThrew, wantArgs] of cases) {
        const { threw, asked } = await runCall(args, pre());
        if (wantThrew !== null) {
            assert.equal(threw, `TypeError: ${wantThrew}`, what);
            refusedOnly(asked, wantThrew, what);
        } else {
            assert.equal(threw, null, what);
            assert.deepEqual(argsOf(asked), wantArgs, what);
            wellFormed(asked, what);
        }
    }
});

// --- row 5: lists ---

test("RED TEAM: a list is one handle only when it holds exactly one string; any other list of strings is refused in the world, a list holding anything else crosses as null, and no list is traversed", async () => {
    const cases = [
        // [what, data expression, wantThrew | null, wantArgs]
        ["empty list", "[]", ISO_REFUSED.viewOneHandle, null],
        ["two strings", "['a', 'b']", ISO_REFUSED.viewOneHandle, null],
        ["handle then string", "[H, 'b']", ISO_REFUSED.viewOneHandle, null],
        ["handle then number", "[H, 7]", ISO_REFUSED.viewOneHandle, null],
        ["handle then hole", "[H, ,]", ISO_REFUSED.viewOneHandle, null],
        ["one number", "[7]", null, [[TPL, null]]],
        ["one result object", "[{ token: H }]", null, [[TPL, null]]],
        ["nested list", "[[H]]", null, [[TPL, null]]],
        ["one null", "[null]", null, [[TPL, null]]],
        ["one hole", "[,]", null, [[TPL, null]]],
        ["hole then handle", "[, H]", null, [[TPL, null]]],
        ["one handle", "[H]", null, [[TPL, H]]],
        ["one-element explicit array", "(() => { const l = new Array(1); l[0] = H; return l; })()", null, [[TPL, H]]],
        ["list with own token ignored (one handle)", "(() => { const l = [H]; l.token = 'OTHER'; return l; })()", null, [[TPL, H]]],
        ["list with own token ignored (one number)", "(() => { const l = [7]; l.token = H; return l; })()", null, [[TPL, null]]],
        ["100000-slot list starting with a handle", "(() => { const l = new Array(100000); l[0] = H; l[99999] = H; return l; })()", ISO_REFUSED.viewOneHandle, null],
        ["array subclass with one handle", `(() => { class L extends Array {} return new L(H); })()`, null, [[TPL, H]]],
    ];
    for (const [what, data, wantThrew, wantArgs] of cases) {
        const { threw, asked } = await runCall(`T, ${data}`, pre());
        if (wantThrew !== null) {
            assert.equal(threw, `TypeError: ${wantThrew}`, what);
            refusedOnly(asked, wantThrew, what);
        } else {
            assert.equal(threw, null, what);
            assert.deepEqual(argsOf(asked), wantArgs, what);
            wellFormed(asked, what);
        }
    }
    // The same list rules under each of the three object-form fields.
    for (const field of ["tokens", "token", "data"]) {
        for (const [list, wantThrew, wantArgs] of [["[]", ISO_REFUSED.viewOneHandle, null], ["['a', 'b']", ISO_REFUSED.viewOneHandle, null], ["[H]", null, [[TPL, H]]], ["[7]", null, [[TPL, null]]], ["[, H]", null, [[TPL, null]]]]) {
            const { threw, asked } = await runCall(`({ template: T, ${field}: ${list} })`, pre());
            const what = `${field}: ${list}`;
            if (wantThrew !== null) {
                assert.equal(threw, `TypeError: ${wantThrew}`, what);
                refusedOnly(asked, wantThrew, what);
            } else {
                assert.equal(threw, null, what);
                assert.deepEqual(argsOf(asked), wantArgs, what);
                wellFormed(asked, what);
            }
        }
    }
    // A list where the template is expected is refused as a non-string template, in the object form its typeof picks.
    for (const args of [`[T], H`, `[H]`]) {
        const { threw, asked } = await runCall(args, pre());
        assert.equal(threw, `TypeError: ${ISO_REFUSED.viewTemplate}`, args);
        refusedOnly(asked, ISO_REFUSED.viewTemplate, args);
    }
    // An array subclass consults nothing of its prototype: a getter on 0 and an overridden inherited length reach nothing.
    const sub = `{
        let ran = 0;
        const H = ${JSON.stringify(H)};
        class L extends Array {}
        Object.defineProperty(L.prototype, "length", { get() { ran++; return 1; }, configurable: true });
        const l = new L();
        Object.defineProperty(l, "0", { get() { ran++; return H; }, enumerable: true, configurable: true });
        l.length = 1;
        let threw = null; try { await ml.view.compile("x", l); } catch (e) { threw = String(e); }
        return { threw, ran };
    }`;
    const { out, asked } = await inWorld(sub);
    assert.equal(out.threw, undefined, `the subclass script threw: ${out.threw}`);
    // The slot getter is an accessor: it reads as present and binds nothing, and nothing of the prototype is consulted.
    assert.deepEqual(JSON.parse(out.v), { threw: null, ran: 0 }, "an array subclass's prototype getter or slot getter ran");
    assert.deepEqual(argsOf(asked), [["x", null]], "an array subclass's accessor slot crossed as something other than null");
});

// --- row 6: the object form reaches no request the positional form cannot ---

test("RED TEAM: every object-form call sends the same request bytes as its positional equivalent; extra, numeric and symbol keys never cross or make an object a list", async () => {
    const pairs = [
        ["T, H", "({ template: T, tokens: H })"],
        ["T, H", "({ template: T, token: H })"],
        ["T, H", "({ template: T, data: H })"],
        ["T, H", "({ template: T, tokens: [H] })"],
        ["T, H", "{ template: T }, H"],
        ["T, H", "({ template: T, tokens: undefined, token: H })"],
        ["T, H, { name: 'nm' }", "({ template: T, tokens: H, name: 'nm' })"],
        ["T, H, { name: 'nm' }", "{ template: T, tokens: H }, undefined, { name: 'nm' }"],
        ["T, H, { name: 'nm' }", "{ template: T, tokens: H }, H2, { name: 'nm' }"],
        ["T, H, { name: 7 }", "({ template: T, tokens: H, name: 7 })"],
        ["T, H", "({ template: T, tokens: H, name: null })"],
        ["T, H, { name: true }", "({ template: T, tokens: H, name: true })"],
        ["T, H", "({ template: T, tokens: H, name: undefined })"],
        ["T, H, { name: 'nm' }", "({ template: T, tokens: H, columns: S, name: 'nm', 0: S, length: 1, [Symbol(S)]: S })"],
        ["T, H", "({ template: T, tokens: [H], 0: S, length: 1 })"],
        ["T, null", "({ template: T, 0: H, length: 1 })"],
        ["T, H, { name: 'nm' }", "({ template: T, tokens: H, name: 'nm', extra: S, toJSON() { return S; } })"],
    ];
    for (const [pos, obj] of pairs) {
        const a = await runCall(pos, pre());
        const b = await runCall(obj, pre());
        assert.equal(a.threw, null, pos);
        assert.equal(b.threw, null, obj);
        wellFormed(a.asked, pos);
        wellFormed(b.asked, obj);
        assert.deepEqual(bytesOf(b.asked), bytesOf(a.asked), `${obj} differs from ${pos}`);
        for (const asked of [a.asked, b.asked]) assert.ok(!JSON.stringify(asked).includes(SECRET), `${obj}: an extra field crossed: ${JSON.stringify(asked)}`);
    }
    // A few explicit request bytes, so the matrix is anchored to expected values and not only to each other.
    assert.deepEqual(bytesOf((await runCall("T, H, { name: 'nm' }", pre())).asked), [JSON.stringify({ op: "view", call: "compile", args: [TPL, H, "nm"] })]);
    assert.deepEqual(argsOf((await runCall("({ template: T, tokens: H, name: 7 })", pre())).asked), [[TPL, H, "7"]]);
    assert.deepEqual(argsOf((await runCall("({ template: T, tokens: H, name: true })", pre())).asked), [[TPL, H, false]]);
    assert.deepEqual(argsOf((await runCall("({ template: T, tokens: [H], 0: S, length: 1 })", pre())).asked), [[TPL, H]], "numeric keys beside tokens made the object a list or crossed");
    assert.deepEqual(argsOf((await runCall("({ template: T, 0: H, length: 1 })", pre())).asked), [[TPL, null]], "an object with numeric keys was read as a list");
});

// --- row 7: fixed refusal sentences ---

test("RED TEAM: every refusal sentence is fixed text with no two spaces and no canary, and the channel refuses the new shapes without calling the compile", async () => {
    for (const s of [ISO_REFUSED.viewTemplate, ISO_REFUSED.viewOneHandle, ISO_REFUSED.viewHandle, ISO_REFUSED.viewAwait, ISO_REFUSED.viewSize, ISO_REFUSED.malformed, HANDLE_SENTENCE]) staticSentence(s, "constant");

    const S = JSON.stringify(SECRET);
    const worldCases = [
        ["non-string template", "42, H", ISO_REFUSED.viewTemplate],
        ["function template", "(function () {}), H", ISO_REFUSED.viewTemplate],
        ["empty list", "T, []", ISO_REFUSED.viewOneHandle],
        ["two strings", `T, [S, S]`, ISO_REFUSED.viewOneHandle],
        ["tokens [] with canary handle", `({ template: T, tokens: [], token: S })`, ISO_REFUSED.viewOneHandle],
        ["canary template with empty list", `S, []`, ISO_REFUSED.viewOneHandle],
        ["canary handle with non-string template", `42, S`, ISO_REFUSED.viewTemplate],
        ["canary template object with empty list", `({ template: S, tokens: [] })`, ISO_REFUSED.viewOneHandle],
    ];
    for (const [what, args, want] of worldCases) {
        const { threw, asked } = await runCall(args, pre());
        assert.equal(threw, `TypeError: ${want}`, what);
        refusedOnly(asked, want, what);
        staticSentence(threw, what);
        staticSentence(want, what);
    }

    const calls = [];
    const serve = isoServer("run-1", [], { deref: () => undefined, holders: async () => null, columns: async () => ({}), view: async (...a) => { calls.push(a); return { ok: { view: "@view:x" } }; } });
    const refusals = [
        // [what, args, wantError]
        ["null handle", [TPL, null], ISO_REFUSED.viewHandle],
        ["number handle", [TPL, 7], ISO_REFUSED.viewHandle],
        ["too-long handle", [TPL, "y".repeat(ISO_VIEW_HANDLE_MAX + 1)], ISO_REFUSED.viewHandle],
        ["template list", [[TPL], H], ISO_REFUSED.malformed],
        ["object handle", [TPL, { token: H }], ISO_REFUSED.viewHandle],
        ["name number", [TPL, H, 7], ISO_REFUSED.malformed],
        ["too-long name", [TPL, H, "n".repeat(ISO_VIEW_TEMPLATE_MAX + 1)], ISO_REFUSED.malformed],
        ["one arg", [TPL], ISO_REFUSED.malformed],
        ["four args", [TPL, H, "a", "b"], ISO_REFUSED.malformed],
        ["canary template over cap", [SECRET + "x".repeat(ISO_VIEW_TEMPLATE_MAX), H], ISO_REFUSED.viewSize],
        ["canary handle over cap", [TPL, SECRET + "y".repeat(ISO_VIEW_HANDLE_MAX)], ISO_REFUSED.viewHandle],
    ];
    for (const [what, args, want] of refusals) {
        const ans = await serve({ op: "view", call: "compile", args });
        assert.deepEqual(ans, { error: want }, what);
        staticSentence(want, what);
        assert.ok(!JSON.stringify(ans).includes(SECRET), `${what}: canary reached the refusal`);
    }
    assert.deepEqual(await serve({ op: "view", call: "run", args: [TPL, H] }), { error: ISO_REFUSED.malformed }, "other call");
    assert.deepEqual(calls, [], "a refused request called the compile");
    assert.ok(ISO_REFUSED.viewSize.includes(ISO_VIEW_TEMPLATE_MAX.toLocaleString("en-US")), "viewSize does not state the cap count");
    const noView = isoServer("run-1", [], { deref: () => undefined, holders: async () => null, columns: async () => ({}) });
    assert.deepEqual(await noView({ op: "view", call: "compile", args: [TPL, H] }), { error: ISO_REFUSED.noView }, "no view binding");
    // Accepted shapes reach the compile unchanged and whole.
    assert.deepEqual(await serve({ op: "view", call: "compile", args: ["x".repeat(ISO_VIEW_TEMPLATE_MAX), H] }), { ok: { view: "@view:x" } }, "template at the cap");
    assert.deepEqual(calls[0], ["x".repeat(ISO_VIEW_TEMPLATE_MAX), H], "the cap template was cut or changed");
    assert.deepEqual(await serve({ op: "view", call: "compile", args: [TPL, H, false] }), { ok: { view: "@view:x" } }, "name false is accepted");
    assert.deepEqual(calls[1], [TPL, H, false], "name false crossed as something else");
});

// --- row 8: toJSON on the returned promise ---

test("RED TEAM: the returned promise's own toJSON prints the fixed not-awaited sentence, is locked, leaves the awaited value and request unchanged, and leaks nothing when rejected", async () => {
    const script = `{
        const H = ${JSON.stringify(H)}, S = ${JSON.stringify(SECRET)};
        const r = ml.view.compile("x", H);
        const d = Object.getOwnPropertyDescriptor(r, "toJSON");
        const desc = { own: Object.hasOwn(r, "toJSON"), writable: d && d.writable, enumerable: d && d.enumerable, configurable: d && d.configurable, type: d && typeof d.value };
        const a = r.toJSON();
        const b = JSON.stringify(r);
        let assignThrew = null; try { r.toJSON = () => S; } catch (e) { assignThrew = String(e); }
        const c = r.toJSON();
        const w = await r;
        const after = r.toJSON();
        return { desc, a, b, c, after, w, assignThrew };
    }`;
    const { out, asked } = await inWorld(script);
    assert.equal(out.threw, undefined, `the script threw: ${out.threw}`);
    const r = JSON.parse(out.v);
    assert.deepEqual(r.desc, { own: true, writable: false, enumerable: false, configurable: false, type: "function" });
    assert.equal(r.a, ISO_REFUSED.viewAwait);
    assert.equal(r.b, JSON.stringify(ISO_REFUSED.viewAwait));
    assert.equal(r.c, ISO_REFUSED.viewAwait);
    assert.equal(r.after, ISO_REFUSED.viewAwait);
    assert.deepEqual(r.w, { view: "@view:x" });
    assert.equal(r.assignThrew, null, "assigning to toJSON threw (a strict-mode path changed its shape)");
    staticSentence(ISO_REFUSED.viewAwait, "viewAwait");
    assert.ok(!JSON.stringify(r).includes(SECRET), "canary reached the toJSON answers");
    const ctl = await inWorld(`{ const w = await ml.view.compile("x", ${JSON.stringify(H)}); return w; }`);
    assert.deepEqual(bytesOf(asked), bytesOf(ctl.asked), "toJSON changed the request or added one");

    const rejected = `{
        const S = ${JSON.stringify(SECRET)};
        const r = ml.view.compile(42, S);
        const a = r.toJSON();
        const b = JSON.stringify(r);
        const d = Object.getOwnPropertyDescriptor(r, "toJSON");
        const desc = { own: Object.hasOwn(r, "toJSON"), writable: d && d.writable, enumerable: d && d.enumerable, configurable: d && d.configurable, type: d && typeof d.value };
        let m = null; try { await r; } catch (e) { m = String(e); }
        const after = r.toJSON();
        const b2 = JSON.stringify(r);
        return { a, b, b2, after, m, desc };
    }`;
    const rej = await inWorld(rejected);
    assert.equal(rej.out.threw, undefined, `the rejected script threw outside: ${rej.out.threw}`);
    const rj = JSON.parse(rej.out.v);
    assert.equal(rj.m, `TypeError: ${ISO_REFUSED.viewTemplate}`);
    assert.equal(rj.a, ISO_REFUSED.viewAwait);
    assert.equal(rj.b, JSON.stringify(ISO_REFUSED.viewAwait));
    assert.equal(rj.b2, JSON.stringify(ISO_REFUSED.viewAwait));
    assert.equal(rj.after, ISO_REFUSED.viewAwait);
    assert.deepEqual(rj.desc, { own: true, writable: false, enumerable: false, configurable: false, type: "function" });
    assert.ok(!JSON.stringify(rj).includes(SECRET), "canary reached the rejected promise's toJSON answers");
    assert.deepEqual(rej.asked, [{ op: "view", call: "refused", args: ["viewTemplate"] }], "a rejected compile sent a compile request or more than its refusal key");
    assert.ok(!JSON.stringify(rej.asked).includes(SECRET), "canary reached the refused report");
});

// --- row 9: label and tool alias in the new shapes ---

test("RED TEAM: a label or tool alias is refused in the object form and the list form exactly as positionally, byte for byte, whether or not the store holds it, and binds no pointer", async () => {
    const RUN = "runH";
    const VALUE = { a: { b: `${SECRET}-b` } };
    const ptr = (seq, fields) => ({ id: toolToken(RUN, seq), tool: "fetch_url", kind: "json", t: 0, step: seq, out: JSON.stringify(VALUE), ...fields });
    const store = new TokenStore();
    const p = { ...ptr(1), label: "prices" };
    store.note(p);
    assert.equal(store.get('"prices"')?.id, p.id, "positive control: the store resolves the label");
    assert.equal(store.get("fetch_url")?.id, p.id, "positive control: the store resolves the tool alias");
    let lookups = 0, reads = 0;
    const spy = { resolveRef: (id) => { lookups++; return store.resolveRef(id); } };
    const readStored = async () => { reads++; throw new Error(`not held ${SECRET}`); };
    const forms = async () => [];
    const holding = heldValues(spy, readStored, forms);
    const empty = heldValues(new TokenStore(), readStored, forms);
    const MINT = { runHash: RUN, seq: 4, n: 0 };

    for (const handle of ['@tool:"prices"', "@tool:prices", "@tool:fetch_url"]) {
        const code = [
            ["positional", `T, ${JSON.stringify(handle)}`],
            ["tokens string", `({ template: T, tokens: ${JSON.stringify(handle)} })`],
            ["tokens list", `({ template: T, tokens: [${JSON.stringify(handle)}] })`],
            ["token", `({ template: T, token: ${JSON.stringify(handle)} })`],
            ["data", `({ template: T, data: ${JSON.stringify(handle)} })`],
        ];
        const bytes = [];
        for (const [what, args] of code) {
            const { threw, asked } = await runCall(args, `const T = ${JSON.stringify(TPL)};`);
            assert.equal(threw, null, `${handle} ${what}`);
            assert.equal(asked.length, 1, `${handle} ${what}: not one request`);
            assert.deepEqual(asked[0].args, [TPL, handle], `${handle} ${what}: the request is not the handle as written`);
            bytes.push(JSON.stringify(asked[0]));
            const r = await compileView(asked[0].args[0], asked[0].args[1], MINT, holding);
            const e = await compileView(asked[0].args[0], asked[0].args[1], MINT, empty);
            assert.equal(JSON.stringify(r), JSON.stringify(e), `${handle} ${what}: the answer depends on what the store holds`);
            assert.deepEqual(r.errors[0], { line: 0, col: 0, text: HANDLE_SENTENCE }, `${handle} ${what}`);
            assert.ok(!JSON.stringify(r).includes(SECRET), `${handle} ${what}: a held value reached the answer`);
            assert.ok(!(("view") in r), `${handle} ${what}: a label or alias compiled`);
        }
        assert.deepEqual(bytes, [bytes[0], bytes[0], bytes[0], bytes[0], bytes[0]], `${handle}: the request differs by shape`);
    }
    assert.equal(reads, 0, "a label or alias read a stored value");
    assert.equal(holding.pointer('"prices"'), null, "the held values resolved the label");
    assert.equal(holding.pointer("fetch_url"), null, "the held values resolved the tool alias");
    assert.equal(holding.pointer(p.id)?.id, p.id, "the exact id is not resolved");
    assert.ok(lookups > 0, "the store was never consulted");
    // Positive control: the exact id still compiles through the same held values.
    assert.ok("view" in (await compileView(TPL, `@tool:${p.id}`, MINT, holding)), "the exact id did not compile");
});

// --- row 10: the bare-JSX hint ---

test("RED TEAM: the bare-JSX sentence is shown only where the compile binding is given, never for a script that parses, and never quotes the script", T, async () => {
    const err = "The exec threw: SyntaxError: Unexpected token '<'";
    const bare = [
        `ml.view.compile(({ data }) => <Text>{data.a}</Text>, ${JSON.stringify(H)})`,
        `const d = @tool:a1b2c3d; ml.view.compile(({ d }) => <b>x</b>, d)`,
        `ml.view.compile({ template: ({ data }) => (\n <List></List>) })`,
    ];
    for (const js of bare) assert.ok(unquotedJsx(js, err), js);
    assert.ok(unquotedJsx("f(() => <b>x</b>)", "The exec could not run in its isolated world (a syntax error?)."), "the user-scripts world's wording");
    assert.ok(unquotedJsx("f(() => <b>x</b>)", "The isolated exec failed (Unexpected token '<')."), "the message without its error name");
    assert.ok(!unquotedJsx(`JSON.parse("<")`, "The exec threw: SyntaxError: Unexpected token '<', \"<\" is not valid JSON"), "a script that parses");
    assert.ok(!unquotedJsx(`ml.view.compile(${JSON.stringify(TPL)}, "${H}")`, err), "a quoted template");
    assert.ok(!unquotedJsx("f(() => <b>x</b>)", "The exec threw: TypeError: x is not a function"), "a non-syntax error");
    assert.ok(!unquotedJsx("const a = ;", err), "another syntax error");

    assert.ok(!VIEW_JSX_HINT.includes("<"), "the hint carries a JSX example");
    assert.ok(!VIEW_JSX_HINT.includes(VIEW_MEMBER_DOC), "the hint carries the member doc");
    assert.match(VIEW_JSX_HINT, /string/);
    staticSentence(VIEW_JSX_HINT, "VIEW_JSX_HINT");

    const jsxScript = (id) => `const r = await ml.view.compile(({ data }) => { return <Text>{data.SECRETX}</Text>; }, "@tool:${id}"); return r;`;
    const ptrScript = (id) => `if (false) return ml.dereference("@tool:${id}"); return <Text>SECRETX</Text>;`;
    const parseScript = (id) => `ml.view.compile("x", "@tool:${id}"); return JSON.parse("<");`;
    const typeScript = (id) => `ml.view.compile("x", "@tool:${id}"); null.boom;`;
    const run = await runOn("userScripts", [jsxScript, ptrScript, parseScript, typeScript], { fetches: [{ url: "https://data.example/d.json", token: "d" }] });
    const [r0, r1, r2, r3] = run.results.map(String);
    const hintAt = (s) => s.split(VIEW_JSX_HINT).length - 1;

    assert.ok(r0.startsWith("Error: The isolated exec failed (Unexpected token '<').\n"), `view script + bare JSX: ${r0.slice(0, 120)}`);
    assert.equal(hintAt(r0), 1, `the hint is not shown exactly once: ${r0}`);
    assert.ok(r0.includes(`\n${VIEW_JSX_HINT}\n\n(Ran in an isolated world because it compiles views through ml.view`), `the hint is not directly after the engine error and before the note: ${JSON.stringify(r0)}`);
    assert.ok(!r0.includes("SECRETX") && !r0.includes("<Text>"), `the result quotes the script: ${r0}`);
    assert.ok(run.log.some((e) => e.kind === "exec-isolated" && e.reason === "view"), "the view script was not routed isolated for the view");

    assert.ok(r1.startsWith("Error: The isolated exec failed (Unexpected token '<').\n"), `pointer script: ${r1.slice(0, 120)}`);
    assert.ok(!r1.includes(VIEW_JSX_HINT), `the pointer-isolated script without a view binding got the hint: ${r1}`);
    assert.ok(run.log.some((e) => e.kind === "exec-isolated" && e.reason === "pointer"), "the pointer script was not routed isolated for the pointer");
    assert.ok(!r1.includes("SECRETX"), `the pointer script's result quotes it: ${r1}`);
    assert.ok(unquotedJsx(ptrScript("x"), "The isolated exec failed (Unexpected token '<')."), "control: the suppressed script is one the predicate calls bare JSX");

    assert.ok(r2.includes("The exec threw: SyntaxError: Unexpected token '<'") && r2.includes("is not valid JSON"), `parse error: ${r2.slice(0, 160)}`);
    assert.ok(!r2.includes(VIEW_JSX_HINT), `a script that parses got the hint: ${r2}`);
    assert.ok(r3.includes("TypeError"), `type error: ${r3.slice(0, 160)}`);
    assert.ok(!r3.includes(VIEW_JSX_HINT), `a type error got the hint: ${r3}`);

    const main = await runOn("none", [() => "return <Text>SECRETX</Text>;"], { fetches: [{ url: "https://data.example/d.json", token: "d" }] });
    const m = String(main.results[0]);
    assert.match(m, /Unexpected token '<'/, `main world: ${m}`);
    assert.ok(!m.includes(VIEW_JSX_HINT) && !m.includes("Ran in an isolated world"), `main-world bare JSX got the isolated hint: ${m}`);
});

// --- row 11: agent_api_docs view member ---

test("RED TEAM: agent_api_docs gives the view member line only to a run that holds compile_view, across exactly four spellings, and the line is fixed text with no JSX example", async () => {
    const t = apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
    const ask = (members, has) => t.run({ members }, { hasTool: (n) => n === has, docsMemory: { sinceDocs: 0, shown: new Set() } });
    const names = ["view", "view.compile", "ml.view", "ml.view.compile"];
    for (const name of names) {
        assert.equal(await ask([name], "compile_view"), `> ${VIEW_MEMBER_DOC}`, `${name} with compile_view`);
        for (const has of ["exec", "fetch_url", "compile_views", "agent_api_docs"]) {
            const ans = await ask([name], has);
            assert.ok(ans.includes(`Not found: ${name}`), `${name} without compile_view (${has}): ${ans.slice(0, 200)}`);
            assert.ok(!ans.includes(VIEW_MEMBER_DOC) && !ans.includes("compiles a view in an exec"), `${name} leaked the doc without compile_view (${has}): ${ans.slice(0, 200)}`);
        }
    }
    // The lookup is case-insensitive (as it is for every member), so a case variant is the same answer as its lowercase form.
    for (const variant of ["VIEW", "View", "ML.VIEW", "ml.view.COMPILE"]) {
        assert.equal(await ask([variant], "compile_view"), `> ${VIEW_MEMBER_DOC}`, `${variant} with compile_view`);
        const ans = await ask([variant], "exec");
        assert.ok(ans.includes(`Not found: ${variant}`) && !ans.includes(VIEW_MEMBER_DOC), `${variant} without compile_view`);
    }
    for (const bad of ["view.x", "ml.view.compile.x", "ml.view.compile()", "views", "compile"]) {
        const ans = await ask([bad], "compile_view");
        assert.ok(!ans.includes(VIEW_MEMBER_DOC), `${bad} was answered with the member doc`);
    }
    assert.ok(!/<[A-Z]/.test(VIEW_MEMBER_DOC), "the member doc carries a JSX example");
    assert.ok(!/=>\s*</.test(VIEW_MEMBER_DOC) && !/=>\s*</.test(VIEW_JSX_HINT), "an unquoted JSX example in model-read text");
    staticSentence(VIEW_MEMBER_DOC, "VIEW_MEMBER_DOC");
    assert.ok(VIEW_MEMBER_DOC.includes('"@tool:<id>"'), "the member doc does not show the string form");
});

// --- row 12: the page's main world cannot cause the unread-errors line ---

test("RED TEAM: a page's main world cannot cause the unread-errors line, and no value a page chose reaches it", T, async () => {
    // guards: sw-view-compile.ts unreadErrorsNote; sw-run-host.ts (the isolated branch only); sw-isolated-exec.ts isolatedWrapper's view binding
    // pin: the page's main-world ml has no view member
    // pin: the line may name the data's keys, as the compile answer itself does
    const page = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    assert.equal(typeof page.ml, "object", "positive control: the page's ml API is the real one");
    assert.equal(typeof page.ml.dereference, "function", "positive control: another member is there");
    assert.equal("view" in page.ml, false, "the page's main-world ml has a view member");
    assert.equal(page.ml.view, undefined, "the page's main-world ml.view is not undefined");

    const CANARY = "PAGE-CHOSEN-UNREAD-7731";
    const forged = `(An ml.view.compile call in this exec did not compile and made no view: ${CANARY}. Use return await ml.view.compile(...) to see its answer.)`;
    const mainRun = (js) => loadDomWorld("<button>b</button>").ml.domTools.find((t) => t.name === "exec").run({ js }, {});
    const plain = await mainRun(`return "PLAIN-PAGE-VALUE";`);
    assert.equal(plain.content, `${PAGE_WORLD_HEAD}\nPLAIN-PAGE-VALUE`, "positive control: the page-world result shape");
    const look = await mainRun(`return ${JSON.stringify(forged)};`);
    assert.equal(look.content, `${PAGE_WORLD_HEAD}\n${forged}`, `the worker appended a line to a page-chosen value: ${look.content}`);
    const tries = await mainRun(`let m = null; try { await window.ml.view.compile("x", "@tool:a1b2c3d"); } catch (e) { m = String(e); } return JSON.stringify({ pageMl: typeof window.ml, member: typeof window.ml.dereference, m });`);
    assert.ok(tries.content.startsWith(`${PAGE_WORLD_HEAD}\n`), `a main-world view call is not page-labelled: ${tries.content.slice(0, 120)}`);
    const tried = JSON.parse(tries.content.slice(PAGE_WORLD_HEAD.length + 1));
    assert.equal(tried.pageMl, "object", "the page's main-world window.ml is not an object");
    assert.equal(tried.member, "function", "positive control: the page's ml has another member");
    assert.match(tried.m, /^TypeError:/, `a main-world view call did not throw a TypeError: ${tried.m}`);
    assert.ok(!/did not compile and made no view/.test(tries.content), `a main-world script caused the unread line: ${tries.content}`);

    // A worker-built run's approved exec naming ml.view, with no isolated world: refused before it runs, with no unread line.
    const refused = await runOn("none", [(id) => `await ml.view.compile("({ data }) => <Text>${CANARY}</Text>", "@tool:${id}"); return "ran";`]);
    assert.match(refused.results[0], /^Error: this exec compiles views through ml\.view, which only an isolated world is given/);
    assert.ok(!/did not compile and made no view/.test(refused.results[0]), `a refused exec got the unread line: ${refused.results[0]}`);
    assert.ok(!refused.results[0].includes(CANARY), `the refused script's text crossed: ${refused.results[0]}`);

    // Positive control: the same drop in an isolated world gets the unread line; page-chosen text in the result (the fetched value) is not quoted in it.
    const DATA = "https://data.example/d.json";
    const r = await runOn("userScripts", [(id) => `const v = await ml.dereference("@tool:${id}"); await ml.view.compile("({ data }) => <Text>{data.missing}</Text>", "@tool:${id}"); return v.text;`], {
        fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: JSON.stringify({ a: CANARY }) }, types: { [DATA]: "application/json" },
    });
    const text = String(r.results[0]);
    const line = text.split("\n").at(-1);
    assert.ok(text.includes(CANARY), `positive control: the page's value is in the result: ${text}`);
    assert.match(line, /^\(An ml\.view\.compile call in this exec did not compile and made no view: L\d+:\d+ data has no key "missing"; keys: a\. Use return await ml\.view\.compile\(\.\.\.\) to see its answer\.\)$/);
    assert.ok(!line.includes(CANARY), `page-chosen text reached the unread line: ${line}`);
});
