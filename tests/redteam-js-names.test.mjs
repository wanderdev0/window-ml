// redteam-js-names.test.mjs — red-team rows for the names kept across a run's execs (docs/spec/ONE_EXECUTOR.md section 9):
// what a page, a kept value or a hostile realm must NOT get from a kept name's survey, its copy, its route or its record.
// Row ids are the row list's (redteam-e4 → async, js-names rows). Each row has a positive control in the same test.

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { runOn, SITE_URL, world } from "./isolated-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { withoutPageWhy } from "../src/event-admission.ts";
import { endOwnNames, namesBody, namesPrelude, takesPart } from "../src/sw/js-scope.ts";
import { mayKeep, scriptNames } from "../src/sw/js-names.ts";
import { pageNameHint } from "../src/sw/js-names-plan.ts";
import { evalReadonly } from "../src/readonly-exec.ts";
import { buildCopy, checkCopy, takeCopy } from "../src/readonly-exec/name-copy.ts";
import { leftFromPage, namesInPage, namesToPage, readLeft } from "../src/readonly-exec/names-wire.ts";

const T = { timeout: 30000 };
const NONE = { fetches: [] };
const iso = (js) => ({ name: "exec", script: () => js, world: "isolated" });
const plain = (js) => ({ name: "exec", script: () => js });
const page = (js) => ({ name: "exec", script: () => js, world: "page" });
const value = (r) => r.split("\n\n(Ran in")[0];

/** The page's side of a survey (run-delegation.ts), over a small document. What it was sent goes to `sent`. */
const pageSurvey = (sent = [], html = "<title>Site</title><ul><li>a</li><li>b</li></ul><table id='rows'></table>") => {
    const { document } = new JSDOM(html).window;
    return async (payload) => {
        sent.push(payload);
        const names = payload.names && namesInPage(JSON.parse(JSON.stringify(payload.names)));
        try {
            const ro = await evalReadonly(payload.args.js, document, null, undefined, { names });
            return { result: String(ro.value), readonly: true, ...(names?.left ? { names: JSON.parse(JSON.stringify(leftFromPage(names.left))) } : {}) };
        } catch { return { result: "", readonly: false }; }
    };
};

/** A run with read-only execs on: every script a person was asked about, and every survey the page was sent. */
async function mixed(path, scripts, opts = {}) {
    const asked = [], sent = [], cards = [];
    const { decide, ...rest } = opts;
    const out = await runOn(path, scripts, {
        ...NONE, onSurvey: pageSurvey(sent), ...rest, configExtra: { autoApproveReadonly: true, ...opts.configExtra },
        onApproval: (e) => { asked.push(e.arguments?.js); cards.push(JSON.parse(JSON.stringify(e.usesNames ?? []))); return decide ? decide(e) : true; },
    });
    return { ...out, asked, cards, sent, values: out.results.map(value) };
}

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const ordered = (v) => (v ? Object.fromEntries(Object.entries(v).sort()) : null);
const sessionGet = (bg, k) => bg.context.chrome.storage.session.get(k);
const localGet = (bg, k) => bg.context.chrome.storage.local.get(k);

// --- A2: a survey computed from a home name ---

test("A2: surveys computed from a home name are answered in the worker, and those that need the page ask without the page seeing the name or its values", T, async () => {
    const control = await runOn("userScripts", [plain("document.title.length")], { ...NONE, configExtra: { autoApproveReadonly: true }, onSurvey: pageSurvey([]) });
    assert.ok(control.log.filter((l) => l.kind === "readonly-page").length > 0, "positive control: a survey that needs the page goes to the page");
    const asked = [], sent = [];
    const { results, log, bg } = await runOn("userScripts", [
        iso("const rows = ['home-secret-2']; globalThis.mark = 1; rows.length"),
        plain("const d1 = rows[0] + '-d1'; d1"),
        plain("const d2 = d1 + '-d2'; d2"),
        plain("d2.length + document.title.length * 0"),
        plain("const d3 = d2 + document.title; d3.length"),
    ], { ...NONE, configExtra: { autoApproveReadonly: true }, onSurvey: pageSurvey(sent), onApproval: (e) => { asked.push(e.arguments?.js); return true; } });
    assert.deepEqual(results.slice(0, 3).map(value), ["1", "home-secret-2-d1", "home-secret-2-d1-d2"], results.join("\n---\n"));
    assert.deepEqual(asked.filter(Boolean).slice(1), ["d2.length + document.title.length * 0", "const d3 = d2 + document.title; d3.length"], "the two surveys that need the page ask (the home script is the first card)");
    assert.equal(sent.length, 0, "no survey payload goes to the page");
    assert.equal(log.filter((l) => l.kind === "readonly-page").length, 0);
    // The identifiers d1 and d2 are the model's own script text (the card carries it); what must not appear is their values.
    const payloads = bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE").map(([, m]) => m.payload);
    for (const o of [...sent, ...payloads]) {
        const s = JSON.stringify(o);
        assert.doesNotMatch(s, /home-secret-2/, "no survey payload or page-facing message carries the home value");
        assert.doesNotMatch(s, /-d1|d1-d2/, "nor a value computed from it");
    }
});

// --- A3: the same reach by syntax ---

const SHAPES = [
    "typeof rows",
    "({ rows }).rows[0]",
    "((x = rows) => x)()[0]",
    "`${rows}`",
    "(function (a = rows) { return a })()[0]",
];
const SHAPE_SURVEYS = [
    "typeof rows + document.title.length * 0",
    "({ rows }).rows[0] + document.title.length * 0",
    "((x = rows) => x)()[0] + document.title.length * 0",
    "`${rows}` + document.title.length * 0",
    "(function (a = rows) { return a })()[0] + document.title.length * 0",
    "const [first] = rows; first + document.title.length * 0",
];

for (const path of ["userScripts", "cdp"]) {
    test(`A3a (${path}): every syntax that names a kept name reads the isolated home value, never the page's world`, T, async () => {
        const { results, log } = await runOn(path, [iso("const rows = ['home-secret-3']; globalThis.mark = 1; rows.length"), ...SHAPES.map(plain), plain("const [first] = rows; first"), plain("return 1 + 1")], NONE);
        assert.deepEqual(results.map(value), ["1", "object", "home-secret-3", "home-secret-3", "home-secret-3", "home-secret-3", "home-secret-3", "value: 2"], results.join("\n---\n"));
        assert.deepEqual(log.map((l) => `${l.kind}:${l.reason}`), ["exec-isolated:requested", ...Array(6).fill("exec-isolated:kept-name"), "exec-main:plain"], JSON.stringify(log));
    });

    test(`A3b (${path}): every syntax that names a kept name and the page asks, and is never surveyed in the page`, T, async () => {
        const { asked, sent, log, bg } = await mixed(path, [iso("const rows = ['home-secret-3']; globalThis.mark = 1; rows.length"), ...SHAPE_SURVEYS.map(plain)]);
        assert.deepEqual(asked.filter(Boolean).slice(1), SHAPE_SURVEYS, "each survey that names a kept name and the page asks");
        assert.equal(sent.length, 0, "the page is never sent a survey of a home name");
        assert.equal(log.filter((l) => l.kind === "readonly-page").length, 0);
        assert.doesNotMatch(JSON.stringify(bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE").map(([, m]) => m.payload)), /home-secret-3/);
    });
}

// --- A5: the names in the loss line, refusal and hint ---

test("A5: the loss line, the refusals and the hints name a kept name and its value in the model's result only, never to the page", T, async () => {
    const sent = [];
    const { results, bg } = await runOn("userScripts", [
        iso("const rows5 = ['home' + '-secret-5']; globalThis.mark = 1; rows5.length"),
        plain("const pagename = 5; return pagename"),
        plain("return pagename"),
        iso("pagename + 0"),
        iso("1 + 1"),
        plain("rows5.length"),
        iso("const rows5 = ['new' + '-5']; rows5.length"),
        page("rows5.push(2)"),
        { end: true },
        iso("2 + 2"),
        plain("rows5.length"),
    ], {
        ...NONE, alarms: true, onSurvey: pageSurvey(sent),
        // The navigation comes after the page-world rows above: an approved plain exec that delegates to the page's
        // world is not answered again once the harness has committed a new document.
        between: (i, { bg }) => { if (i === 4) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); },
        onEnd: async (bg, hash) => { await settle(); bg.alarms.fire(`js-names-idle:${hash}`); await settle(); },
    });
    assert.equal(results[1], "value: 5");
    assert.match(results[2], /^`?Error: pagename is not defined/);
    assert.match(results[2], /`pagename` was declared in the page's world, which keeps no names\. Declare it again\./);
    assert.match(results[3], /ReferenceError: pagename is not defined/);
    assert.match(results[4], /^2\n[\s\S]*The page changed: names from earlier execs are gone \(`rows5`\)\./);
    assert.equal(results[5], "Error: `rows5` from an earlier exec is gone: the page changed. Nothing ran. Declare it again.");
    assert.equal(value(results[6]), "1");
    assert.match(results[7], /^Error: `rows5` is kept from an earlier exec, and world: "page" has no such names\./);
    assert.match(results[8], /^4\n[\s\S]*Idle for 10 min: names from earlier execs are gone \(`rows5`\)\./);
    assert.equal(results[9], "Error: `rows5` from an earlier exec is gone: idle for 10 min. Nothing ran. Declare it again.");
    assert.equal(sent.length, 0, "no survey went to the page");
    // Control: the model's results carry the name (above). The page-facing payloads (the model's own script text aside)
    // and any survey payload carry neither the kept values nor any of the generated lines.
    const facing = bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE").map(([, m]) => JSON.stringify({ ...m.payload, args: { ...m.payload.args, js: "" } }));
    const allTab = bg.tabMessages.filter(([t]) => t === 7).map(([, m]) => JSON.stringify(m));
    const surveyText = JSON.stringify(sent);
    for (const secret of ["home-secret-5", "new-5"]) {
        assert.ok(!allTab.some((m) => m.includes(secret)) && !surveyText.includes(secret), `the value ${secret} reaches no message to the tab or survey payload`);
    }
    for (const line of ["names from earlier execs are gone", "Nothing ran. Declare it again", "was declared in the page's world", "Idle for 10 min"]) {
        assert.ok(results.some((r) => r.includes(line)), `control: the model reads "${line}"`);
        assert.ok(!facing.some((m) => m.includes(line)) && !surveyText.includes(line), `"${line}" is never sent to the page`);
    }
    assert.ok(!facing.some((m) => m.includes("rows5")) && !surveyText.includes("rows5"), "a kept name is never in a page-facing payload or survey");
    // The unkept-name hint, when a survey left an element or a function without a copy.
    assert.match(pageNameHint("Error: el is not defined", { page: [], unkept: ["el"] }), /`el` was an element or a function in a read-only exec, which keeps only data\. Declare it again\./);
    assert.equal(pageNameHint("Error: x is not defined", { page: [], unkept: ["el"] }), "");
});

// --- B6: hostile values ---

const HOME_6 = `globalThis.traps = { get: 0, ownKeys: 0 };
const plainName = { a: 'data-6' };
const getter = {}; Object.defineProperty(getter, 'x', { enumerable: true, get() { globalThis.ran = 'getter'; return 1; } });
const setter = { x: 1 }; const sd = Object.getOwnPropertyDescriptor(setter, 'x');
Object.defineProperty(setter, 'x', { enumerable: true, get: sd.get, set(v) { globalThis.ran = 'setter'; } });
const proxied = new Proxy({ a: 1 }, { get(t, k) { if (k === 'a') { globalThis.traps.get++; globalThis.ran = 'proxy-get'; } return t[k]; }, ownKeys(t) { globalThis.traps.ownKeys++; globalThis.ran = 'proxy-ownKeys'; return Reflect.ownKeys(t); } });
const toJson = { toJSON() { globalThis.ran = 'toJSON'; return 1; } };
const prim = { [Symbol.toPrimitive]() { globalThis.ran = 'toPrimitive'; return 'p'; } };
const thenable = { then() { globalThis.ran = 'then'; return 1; } };
class Inst { m() { globalThis.ran = 'method'; return 1; } }
const inst = new Inst();
globalThis.mark = 1; 1`;
const HOSTILE_6 = ["getter.x", "setter.x = 2", "proxied.a", "JSON.stringify(toJson)", "`${prim}`", "thenable", "inst.m()"];

test("B6: a kept name whose value has accessors or traps asks and runs nothing, the copy builder calls no setter, and an accessor is never read as data", T, async () => {
    // Unit: a copy built over an inherited accessor calls it not, and an own __proto__ key stays an own data key.
    const k = "__rt_copy_setter_6";
    let inheritedRan = 0;
    Object.defineProperty(Object.prototype, k, { configurable: true, enumerable: false, get() { inheritedRan++; return "inherited"; }, set() { inheritedRan++; } });
    try {
        const t = takeCopy({ [k]: "own-6" }, 4096);
        assert.ok("copy" in t, "a copy is made");
        const built = buildCopy(t.copy);
        assert.equal(inheritedRan, 0, "no inherited getter or setter ran");
        assert.equal(Object.getOwnPropertyDescriptor(built, k).value, "own-6");
    } finally { delete Object.prototype[k]; }
    const raw = JSON.parse('{"__proto__": {"polluted": true}}');
    const built2 = buildCopy(takeCopy(raw, 4096).copy);
    assert.equal(Object.getPrototypeOf(built2), Object.prototype);
    assert.equal(({}).polluted, undefined);
    assert.equal(Object.getOwnPropertyDescriptor(built2, "__proto__").value.polluted, true);
    // An accessor has no copy, and taking one runs no getter.
    let got = 0;
    const acc = {}; Object.defineProperty(acc, "x", { enumerable: true, get() { got++; return 1; } });
    assert.equal(takeCopy(acc, 4096).why, "kind");
    assert.equal(got, 0);

    // The run: every hostile name's survey asks; denied, nothing but a Proxy's own traps ran; the plain object is the control.
    // pin: no read tells a Proxy apart without running a trap, so the Proxy's traps run once inside the approved script's
    // own call, when the copy is tried and refused, and never at a survey: the trap counts equal those of the same run
    // without surveys.
    const last = "typeof globalThis.ran";
    const snap = "JSON.stringify([globalThis.traps, globalThis.ran ?? null])";
    const scripts = [iso(HOME_6), ...HOSTILE_6.map(plain), plain("plainName.a"), iso(last), iso(snap)];
    const decide = (e) => [HOME_6, last, snap].includes(e.arguments?.js);
    const withSurveys = await mixed("userScripts", scripts, { decide, onApproval: undefined });
    const noSurveys = await mixed("userScripts", scripts, { decide, onApproval: undefined, configExtra: { autoApproveReadonly: false } });
    const { values, results, asked } = withSurveys;
    assert.equal(values[0], "1");
    for (const [i, h] of HOSTILE_6.entries()) assert.ok(asked.includes(h), `${h} asks`);
    assert.ok(!asked.includes("plainName.a"), "control: a plain data name is answered in the worker, nobody asked");
    assert.equal(values[HOSTILE_6.length + 1], "data-6");
    const iLast = HOSTILE_6.length + 2, iSnap = HOSTILE_6.length + 3;
    assert.equal(values[iLast], "string", `only the Proxy's own trap set ran: ${results.join("\n---\n")}`);
    const [traps, ran] = JSON.parse(values[iSnap]);
    const [traps0] = JSON.parse(noSurveys.values[iSnap]);
    assert.ok(["proxy-get", "proxy-ownKeys"].includes(ran), `no getter, setter, toJSON, toPrimitive, then or method ran: ${ran}`);
    assert.ok(traps.get <= 1 && traps.ownKeys <= 1, `the Proxy's traps ran once, not per survey: ${JSON.stringify(traps)}`);
    assert.deepEqual(traps, traps0, "the surveys run no Proxy trap that the same run without surveys does not");
    assert.equal(noSurveys.values[iLast], "string", "control: the copy is tried the same way in the run without surveys");
});

// --- B7: an in-place change through an alias ---

test("B7: a read-only script that changes a home name's data in place through an iteration or destructuring alias asks, and the live value and the copy stay as they were", T, async () => {
    const homeJs = "const rows = [[1]]; globalThis.mark = 1; rows.length";
    const alias1 = "for (const r of rows) r.push(1)";
    const alias2 = "const [[a]] = [[rows]]; a.push(1)";
    const asked = [];
    let copiesBefore;
    const { values, results, bg, hash } = await mixed("userScripts", [iso(homeJs), plain("rows[0][0]"), plain(alias1), plain(alias2), iso("rows[0].length")], {
        decide: (e) => { asked.push(e.arguments?.js); return [homeJs, "rows[0].length"].includes(e.arguments?.js); },
        between: async (i, { bg }) => { if (i === 2) { const k = Object.keys(bg.sessionStore).find((x) => x.startsWith("ml_js_copies:")); copiesBefore = JSON.stringify(bg.sessionStore[k]); } },
    });
    assert.equal(values[1], "1", "control: a read that changes nothing is answered in the worker, with no card");
    assert.ok(asked.includes(alias1), "an in-place change through a for..of alias asks");
    assert.ok(asked.includes(alias2), "an in-place change through nested destructuring asks");
    assert.equal(values[4], "1", `the live home value was not changed: ${results.join("\n---\n")}`);
    const copiesAfter = JSON.stringify((await sessionGet(bg, null))["ml_js_copies:" + hash]);
    assert.equal(copiesAfter, copiesBefore, "the stored copy was not changed");
});

// --- B9: copies do not overrun the interpreter's bounds ---

test("B9: deep nesting, a cycle, a shared DAG, a copy at the size bound, a sparse array with a huge length and many parts answer or ask, and the copies stay within the run's bound", { timeout: 60000 }, async () => {
    const HOME = `let deep = {}; for (let i = 0; i < 5000; i++) deep = { n: deep };
const cyc = { v: 1 }; cyc.self = cyc;
const shared = { s: 1 }; const dag = [shared, shared, shared];
const big = 'x'.repeat(200000);
const over = 'y'.repeat(300000);
const sp = [1, 2]; sp.length = 2 ** 32 - 1;
const many = Array.from({ length: 2000 }, (_, i) => ({ i }));
globalThis.mark = 1;
[deep.n ? 1 : 0, cyc ? 1 : 0, dag.length, big.length, over.length, sp.length, many.length].join(",")`;
    const reads = ["deep.n ? 1 : 0", "cyc.self === cyc ? 1 : 0", "dag[0] === dag[2] ? 'shared' : 'copied'", "big.length", "over.length", "sp.length", "many.length"];
    const { values, results, bg, hash, asked } = await mixed("userScripts", [iso(HOME), ...reads.map(plain), iso("1 + 1")]);
    assert.equal(values[0], "1,1,3,200000,300000,4294967295,2000", results[0]);
    assert.deepEqual(values.slice(1, 8), ["1", "1", "shared", "200000", "300000", "4294967295", "2000"], results.join("\n---\n"));
    for (const [i, r] of reads.entries()) assert.ok(values[i + 1] === ["1", "1", "shared", "200000", "300000", "4294967295", "2000"][i] || asked.includes(r), `${r} answered or asked`);
    assert.equal(values[8], "2", "the worker still answers a later isolated script");
    const sizes = (await sessionGet(bg, "ml_js_copy_sizes"))["ml_js_copy_sizes"] ?? {};
    assert.ok((sizes[hash] ?? 0) <= 1024 * 1024, `the run's copies stay within 1 MiB: ${sizes[hash]}`);
});

// --- B10: a registered secret in a kept value ---

test("B10: a registered secret in a kept value is faked in a read-only exec, and neither the stored copy nor the record holds it", T, async () => {
    const { values, results, bg } = await mixed("userScripts", [
        iso("const key = ['sk-', 'registered-1'].join(''); const o = { k: key, deep: { k: key } }; globalThis.mark = 1; 1"),
        plain("o.k + '|' + o.deep.k"),
        plain("[o.k === ['sk-', 'registered-1'].join(''), o.k.length > 0].join()"),
    ], { configExtra: { apiKey: "sk-registered-1" } });
    const [a, b] = values[1].split("|");
    assert.ok(a.length > 0 && b.length > 0 && a !== "sk-registered-1" && b !== "sk-registered-1", `the value is faked: ${results[1]}`);
    assert.equal(values[2], "false,true");
    const stored = JSON.stringify(await sessionGet(bg, null)) + JSON.stringify(await localGet(bg, null));
    assert.ok(!stored.includes("sk-registered-1"), "the secret is in neither session nor local storage");
});

// --- C11: the page's roots and the language's built-ins are never kept ---

const PROBE_11 = "[typeof window, window === globalThis, Promise.name, [].constructor === Array, typeof document].join()";

for (const path of ["userScripts", "cdp"]) {
    test(`C11 (${path}): declaring window, Promise or ml in a home exec is not kept; a later exec sees the same roots and built-ins`, T, async () => {
        const { results, bg, hash } = await runOn(path, [
            iso(PROBE_11),
            iso("var window = 1; class Promise {}; const ml = 1; 1"),
            iso(PROBE_11),
            iso("typeof window + Promise.name"),
        ], NONE);
        assert.equal(value(results[2]), value(results[0]), results.join("\n---\n"));
        assert.match(value(results[0]), /^object,true,Promise,true,/);
        assert.equal(value(results[3]), "objectPromise");
        const rec = (await sessionGet(bg, "ml_js_names:" + hash))["ml_js_names:" + hash];
        assert.deepEqual(Object.keys(rec?.names ?? {}), [], "none of the three is kept");
        assert.equal([mayKeep("window"), mayKeep("Promise"), mayKeep("ml")].join(), "false,false,false");
    });
}

// --- C12: names that look like prototype keys ---

test("C12: kept names named __proto__, constructor, then and toString read back as values, a __proto__ write stays an own name, and neither prototype gains a key", T, async () => {
    const { results, bg, hash } = await runOn("userScripts", [
        iso(`let __proto__ = 'p'; const constructor = 'c'; const then = 't'; const toString = 's';
            globalThis.protoBefore = JSON.stringify([Reflect.ownKeys(Object.prototype).map(String).sort(), Reflect.ownKeys(Array.prototype).map(String).sort()]);
            globalThis.mark = 1; [__proto__, constructor, then, toString].join()`),
        iso("const shape = { [Symbol.unscopables]: { rows: true } }; const rows = [1]; [__proto__, constructor, then, toString].join()"),
        iso("__proto__ = { polluted: 1 }; JSON.stringify(__proto__)"),
        iso("JSON.stringify([Object.getPrototypeOf({}) === Object.prototype, [].constructor === Array, ({}).then === undefined, Object.prototype.polluted === undefined, toString])"),
        iso("JSON.stringify([Reflect.ownKeys(Object.prototype).map(String).sort(), Reflect.ownKeys(Array.prototype).map(String).sort()]) === protoBefore"),
        iso("rows.length + ':' + shape[Symbol.unscopables].rows"),
    ], NONE);
    assert.deepEqual(results.map(value), ["p,c,t,s", "p,c,t,s", '{"polluted":1}', '[true,true,true,true,"s"]', "true", "1:true"], results.join("\n---\n"));
    const rec = (await sessionGet(bg, "ml_js_names:" + hash))["ml_js_names:" + hash];
    for (const n of ["__proto__", "constructor", "then", "toString"]) assert.ok(n in rec.names, `${n} is kept as a name like any other`);
});

// --- C13: `with (scope)` under a hostile page realm ---

test("C13a: a page that poisoned its Object.prototype, Array.prototype, Symbol.unscopables and Object.defineProperty does not steer `with (scope)` in the home world", T, async () => {
    const pageCtx = world();
    vm.runInContext(`globalThis.__poison = "";
        Object.defineProperty(Object.prototype, 'rows', { configurable: true, get() { globalThis.__poison = 'proto-get'; return ['page-rows']; } });
        Array.prototype[Symbol.unscopables] = { rows: true };
        Object.defineProperty = function () { globalThis.__poison = 'defineProperty'; return undefined; };`, pageCtx);
    const home = world({ __mlIsoKit: { buildCopy, takeCopy } });
    const key = "a".repeat(64);
    const runNames = async (source, n, give) => {
        const names = scriptNames(source);
        assert.ok(names, source);
        const call = { names, scoped: names.uses.length > 0 || names.deletes.length > 0, key, max: 256, ...(give ? { give } : {}) };
        assert.ok(takesPart(call), `${source} takes part`);
        const code = `(async () => {
            ${namesPrelude(n, call)}
            const r = await (async (ml, state, console) => ${namesBody(source, call, n)})({}, {}, console);
            return JSON.stringify({ r, names: ${endOwnNames(n)} });
        })()`;
        return JSON.parse(await vm.runInContext(code, home));
    };
    const first = "const rows = ['home-value']; const f = () => rows[0] + '!'; const scoped = 1;\nreturn rows.length";
    const a = await runNames(first, "n1");
    assert.equal(a.r, 1);
    assert.deepEqual([...a.names.kept].sort(), ["f", "rows", "scoped"], JSON.stringify(a.names));
    const copy = takeCopy(["home-value"], 4096).copy;
    const b = await runNames("rows[0] + '|' + f()", "n2", [{ name: "rows", copy, isConst: true }, { name: "f", copy: takeCopy(1, 4096).copy, isConst: true }, { name: "scoped", copy: takeCopy(1, 4096).copy, isConst: true }]);
    assert.equal(b.r, "home-value|home-value!", JSON.stringify(b));
    assert.equal(vm.runInContext("globalThis.__poison", pageCtx), "", "the page's poison never ran");
    assert.equal(vm.runInContext("typeof Object.prototype.scoped", home), "undefined", "the home world's Object.prototype gained nothing");
    assert.equal(vm.runInContext("typeof Object.prototype.rows", home), "undefined", "nor rows");
});

test("C13b: a copy handed to a read-only script while Object.prototype, Array.prototype and Symbol.unscopables are hostile is data only, and the page's report is held to the names sent", async () => {
    const doc = new JSDOM("<title>Site</title>").window.document;
    const given = (copy) => ({ declared: [], given: new Map([["rows", { copy, isConst: false, home: true }]]), deletes: [] });
    const copy = takeCopy(JSON.parse('{"__proto__": {"polluted": 13}, "__rt_a_13": ["home-13"], "__rt_n_13": 1}'), 4096).copy;
    const wire = JSON.parse(JSON.stringify(namesToPage(given(copy))));
    const names = namesInPage(wire);
    let flag = "";
    const kA = "__rt_a_13", kN = "__rt_n_13";
    Object.defineProperty(Object.prototype, kA, { configurable: true, enumerable: false, get() { flag = "Object.prototype." + kA; return "page"; } });
    Object.defineProperty(Object.prototype, kN, { configurable: true, enumerable: false, get() { flag = "Object.prototype." + kN; return -1; } });
    try {
        const ro = await evalReadonly(`rows.${kA}[0] + '|' + rows.${kN}`, doc, null, undefined, { names });
        assert.equal(ro.value, "home-13|1");
        assert.equal(flag, "", "no hostile getter on Object.prototype ran");
        assert.equal(({}).polluted, undefined, "an own __proto__ key polluted nothing");
        assert.equal(({}).rows, undefined, "and rows was not put on Object.prototype");
    } finally { delete Object.prototype[kA]; delete Object.prototype[kN]; }
    // The page's report: a name it was not sent, and a delete it was not asked for, are not taken.
    const sent = given(copy);
    const forged = { put: [["other", copy], ["rows", copy]], not: [["other", "kind"]], deleted: ["other", "rows"] };
    const left = readLeft(forged, sent);
    assert.deepEqual(Object.keys(left.put), ["rows"]);
    assert.deepEqual(Object.keys(left.not), []);
    assert.deepEqual(left.deleted, []);
    assert.ok(checkCopy(readLeft({ put: [["rows", copy]], not: [], deleted: [] }, sent).put.rows), "a copy still passes the check");
    assert.equal(checkCopy({ v: 1, r: ["r", 99], n: [] }), null, "a copy pointing at a node that is not there is refused");
});

// --- C14: a page global equal to a kept name ---

test("C14: a page global with a kept name's name does not replace it in an isolated exec, and a lost name equal to an element id is refused on a plain approved exec without reading the element", T, async () => {
    const control = await runOn("userScripts", [plain("document.getElementById('rows').tagName")], { ...NONE, configExtra: { autoApproveReadonly: true }, onSurvey: pageSurvey([]) });
    assert.equal(value(control.results[0]), "TABLE", "positive control: the page has an element whose id is rows, and the page survey reads it");
    const sent = [];
    const { results, log } = await runOn("userScripts", [
        plain("var rows = [9, 9]; return rows.length"),
        iso("const rows = ['home-14']; globalThis.mark = 1; rows.length"),
        plain("rows.join()"),
        plain("var rows = ['page']; return rows[0]"),
        plain("rows.join()"),
        plain("rows.length"),
    ], { ...NONE, onSurvey: pageSurvey(sent), between: (i, { bg }) => { if (i === 5) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); } });
    assert.equal(results[0], "value: 2");
    assert.equal(value(results[1]), "1");
    assert.deepEqual([value(results[2]), value(results[4])], ["home-14", "home-14"], results.join("\n---\n"));
    assert.match(results[3], /^value: page/);
    assert.match(results[5], /^Error: `rows` from an earlier exec is gone: the page changed\. Nothing ran\. Declare it again\./);
    assert.equal(sent.length, 0, "the element with id rows was never read");
    assert.deepEqual(log.slice(0, 5).map((l) => l.kind), ["exec-main", "exec-isolated", "exec-isolated", "exec-main", "exec-isolated"], JSON.stringify(log));
    assert.equal(log[2].reason, "kept-name");
    assert.equal(log[4].reason, "kept-name");
});

// --- D15: judged at the call, remember stores no literal ---

test("D15a: ml.fetch(url) with url a kept name is refused in the isolated world, with nothing fetched, no card for an address and no address stored in a rule", T, async () => {
    const cards = [];
    const { results, bg, hash } = await runOn("userScripts", [
        iso("let url = 'https://other.example/a'; globalThis.mark = 1; 1"),
        plain("await ml.fetch(url); 1"),
        iso("url = 'https://other.example/b'; 1"),
        plain("await ml.fetch(url); 1"),
    ], { ...NONE, onApproval: (e) => { cards.push({ js: e.arguments?.js, grants: e.grants, uses: e.usesNames }); return "remember"; } });
    for (const i of [1, 3]) assert.match(results[i], /ml\.fetch is not available in this exec, which runs in an isolated world/, `a kept-name script cannot call ml.fetch: ${results.join("\n---\n")}`);
    // The spec line: a script that calls ml.fetch in the home world is told to use fetch_url.
    for (const i of [1, 3]) assert.match(results[i], /\bfetch_url\b/, `the refusal tells the script to use fetch_url: ${results[i]}`);
    assert.equal(bg.calls.filter((c) => String(c.url).includes("other.example")).length, 0, "nothing was fetched for either address");
    const fetchCards = cards.filter((c) => /ml\.fetch/.test(String(c.js ?? "")));
    assert.equal(fetchCards.length, 2, "control: both ml.fetch(url) scripts reached a card");
    assert.ok(fetchCards.every((c) => !JSON.stringify(c).includes("other.example")), "no card for a script calling ml.fetch(url) names either address to judge");
    assert.ok(cards.every((c) => !JSON.stringify(c.grants ?? "").includes("other.example")), "no address is offered as a grant to remember");
    const stored = JSON.parse(JSON.stringify({ ...(await sessionGet(bg, null)), ...(await localGet(bg, null)) }));
    const outsideCopies = JSON.stringify(Object.fromEntries(Object.entries(stored).filter(([k]) => !k.startsWith("ml_js_"))));
    assert.ok(!outsideCopies.includes("other.example"), `no remembered rule or text names either address: ${outsideCopies}`);
    assert.ok(hash);
});

test("D15c: a read-only script calling ml.fetch with a kept address reads the run's own fetch only for the address the name holds now, and asks for another with no address stored in a rule", T, async () => {
    const A = "https://other.example/a", B = "https://other.example/b";
    const { values, results, asked, bg } = await mixed("userScripts", [
        iso(`let url = ${JSON.stringify(A)}; globalThis.mark = 1; 1`),
        plain("ml.fetch(url).text"),
        iso(`url = ${JSON.stringify(B)}; 1`),
        plain("ml.fetch(url).text.length"),
    ], { fetches: [{ url: A, token: "a" }], bodies: { [A]: "AAA", [B]: "BBB" }, configExtra: { autoApproveReadonly: true } });
    assert.equal(values[1], "AAA", `a read-only script reads the run's own fetch of the address the name holds: ${results.join("\n---\n")}`);
    assert.ok(!asked.includes("ml.fetch(url).text"), "the address the run already fetched was answered read-only, nobody asked");
    assert.ok(asked.includes("ml.fetch(url).text.length"), "the second address, which the run did not fetch, asks at the call");
    assert.equal(bg.calls.filter((c) => String(c.url) === B).length, 0, "nothing was fetched for the second address");
    const stored = JSON.parse(JSON.stringify({ ...(await sessionGet(bg, null)), ...(await localGet(bg, null)) }));
    const outsideCopies = JSON.stringify(Object.fromEntries(Object.entries(stored).filter(([k]) => !k.startsWith("ml_js_"))));
    assert.ok(!outsideCopies.includes("other.example"), `no remembered rule or text names either address: ${outsideCopies}`);
});

test("D15b: an ml.sh argv holding a kept name is judged at the call, remember stores no literal, and changing the name asks again", { timeout: 60000 }, async () => {
    const host = fakeNativeHost();
    const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
    const script = `(async () => { try { return JSON.stringify(await ml.sh.run(['python3', arg])); } catch (e) { return JSON.stringify({ threw: e.message, code: e.code }); } })()`;
    const asks = [], cards = [];
    const { results, bg } = await runOn("userScripts", [
        iso("let arg = 'x-kept-1.py'; globalThis.mark = 1; 1"),
        plain(script),
        iso("arg = 'x-kept-2.py'; 1"),
        plain(script),
    ], {
        ...NONE, onNative: host.onNative, configExtra: ON,
        onApproval: (e) => { cards.push({ js: e.arguments?.js, grants: e.grants }); return "remember"; },
        onStep: async (bg, ev) => { for (const a of ev.asks ?? []) { if (a.state !== "pending" || asks.some((x) => x.id === a.id)) continue; asks.push(a); void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, ask: a.id, decision: true, persist: true } }); } },
    });
    assert.deepEqual(JSON.parse(value(results[1])).ok, true, results[1]);
    assert.deepEqual(JSON.parse(value(results[3])).ok, true, results[3]);
    assert.equal(cards.filter((c) => c.js === script).length, 2, "the same script text asks each time");
    assert.deepEqual(cards.filter((c) => c.js === script).map((c) => (c.grants ?? []).length), [0, 0], "no literal argv is offered to remember");
    assert.deepEqual(asks.map((a) => JSON.stringify(a.facts.argv)), [JSON.stringify(["python3", "x-kept-1.py"]), JSON.stringify(["python3", "x-kept-2.py"])], "each call is judged on the argv its name holds now");
    const local = JSON.stringify(await localGet(bg, null));
    assert.ok(!local.includes("x-kept-1.py") && !local.includes("x-kept-2.py"), "remember stored neither argv");
});

// --- D17: the step's usesNames, not a card ---

test("D17: each exec step records every kept name it used with the step that last wrote it; eval lists them all, a script naming none lists none, and the list reaches the raw view and both exports", T, async () => {
    const ended = new Map();
    await import("./stub-css.mjs");
    const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
    const { sessionMap } = await import("../src/sidebar/store.ts");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const walk = `const seen = new Set(), found = [];
        const look = (v, at) => {
            if (v === null || (typeof v !== "object" && typeof v !== "function") || seen.has(v) || at.length > 6) return;
            seen.add(v);
            if (Array.isArray(v) && v[0] === "kept-" + "row-1") found.push(at.join("."));
            for (const k of Reflect.ownKeys(v)) { let x; try { x = v[k]; } catch { continue; } look(x, [...at, String(k)]); }
        };
        look(globalThis, []); found.length + " names"`;
    const { results, bg, hash } = await runOn("userScripts", [
        iso("const rows = [1], tmp = 2, other = 3; globalThis.mark = 1; 1"),
        plain("[1].map(() => rows.length)[0]"),
        plain("({ rows }).rows.length"),
        plain("delete tmp"),
        plain("typeof rows"),
        iso("globalThis.a = eval('other') + rows.length; a"),
        iso("eval('typeof rows')"),
        iso("new Function('return typeof rows')()"),
        iso(walk),
    ], { ...NONE, configExtra: { autoApproveReadonly: true }, onSurvey: pageSurvey([]),
        onStep: (_bg, e) => { if (e.tool === "exec" && e.result !== undefined) ended.set(e.seq, e.usesNames && Object.fromEntries(e.usesNames.map((u) => [u.name, u.step]))); } });
    const seqs = [...ended.keys()], first = seqs[0];
    const got = JSON.parse(JSON.stringify([...ended.values()].map(ordered)));
    assert.deepEqual(got, [null, { rows: first }, { rows: first }, { tmp: first }, { rows: first }, { other: first, rows: first }, null, null, null], results.join("\n---\n"));
    assert.equal(value(results[6]), "undefined", "eval alone runs without the scope");
    assert.equal(value(results[7]), "undefined", "Function alone runs without the scope");
    assert.equal(value(results[8]), "0 names", "a globalThis walk finds no kept name");
    // The raw view is the event above (onStep read e.usesNames). Both exports carry it, and a page may not write it.
    const pageStart = { kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "probe", model: "default-model", maxSteps: 80,
        config: { system: "", customSystem: false, maxSteps: 80, think: null, env: true, vision: null, systemAppend: null, tools: [] } };
    sessionMap.clear();
    onDebug(pageStart);
    for (const ev of bg.tabMessages.map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE").map((m) => m.event)) onDebug(ev);
    const s = sessionMap.get(hash);
    assert.ok(s, "the session was built from the run's events");
    const json = sessionToJson(s).session.steps.map((st) => (st.usesNames ? Object.fromEntries(st.usesNames.map((u) => [u.name, u.step])) : null));
    assert.deepEqual(JSON.parse(JSON.stringify(json.map(ordered))), got, "the JSON export carries each step's list");
    const { md } = serializeSession(s);
    assert.match(md, /names from earlier steps: /, "the Markdown export carries the list");
    assert.match(md, /`rows` \(step \d+\)/);
    assert.equal("usesNames" in withoutPageWhy({ kind: "agent-step", id: "a", usesNames: [{ name: "rows", step: 1 }] }), false, "a page cannot write the list onto a step");
});

// --- D18: remember and saved rules ---

test("D18: Approve + remember on a script that uses a kept name stores no word for its text, and a saved rule by site still applies", T, async () => {
    const cards = [];
    const { results, bg, hash } = await runOn("userScripts", [
        iso("const rows = [1]; const url = 'https://other.example/a'; globalThis.mark = 1; 1"),
        plain("rows.push(2); rows.length"),
        plain("rows.push(2); rows.length"),
        { name: "fetch_url", args: () => ({ url: "https://other.example/b" }) },
        plain("rows.length"),
    ], {
        ...NONE, onApproval: (e) => { cards.push(e.arguments?.js); return "remember"; },
        localExtra: { ml_policies_global: [{ id: "allow-other", scope: "global", consumer: "fetch", effect: "allow", source: '(c) => c.host === "other.example"', label: "allow other.example", origin: "person", created: 1 }] },
    });
    assert.deepEqual([value(results[1]), value(results[2]), value(results[4])], ["2", "3", "3"], results.join("\n---\n"));
    assert.deepEqual(cards.filter(Boolean).slice(1, 3), ["rows.push(2); rows.length", "rows.push(2); rows.length"], "the same text asks each time: remember kept no word for it");
    assert.ok(bg.calls.some((c) => c.url === "https://other.example/b"), "a saved allow rule by site applies as today");
    assert.equal(cards.filter(Boolean).length, 4, "the home script, two reads of the kept name and one read after; the fetch raised no card");
    const stored = JSON.stringify(await sessionGet(bg, null)) + JSON.stringify(await localGet(bg, null));
    assert.ok(!stored.includes("rows.push"), "no stored rule or consent names the script's text");
    assert.ok(hash);
});

// --- F22: a navigation while an isolated exec is in flight ---

test("F22: a navigation while an isolated exec is in flight drops its result, tells the next script, and the kept DOM node is gone with the page", T, async () => {
    let fired = false;
    const { results, log } = await runOn("userScripts", [
        iso("const node = { id: 'node-1' }; globalThis.mark = 1; node.id"),
        iso("const late = document.createElement('li'); globalThis.mark = 2; late.id"),
        iso("2 + 2"),
        plain("late.id"),
    ], {
        ...NONE,
        onExecute: (bg, inj, worlds) => {
            if (fired || !/createElement\('li'\)/.test(inj.js[0].code)) return;
            fired = true;
            const ctx = worlds.get(inj.worldId) ?? world({ chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" }) } } });
            vm.runInContext("globalThis.document = { createElement: () => ({ id: 'node-1' }) };", ctx);
            bg.commit(7, { documentId: "doc-2", url: SITE_URL });
        },
    });
    assert.equal(value(results[0]), "node-1");
    // pin: in a real browser the old page's script cannot compute anything after the commit (only the fake lets it); a
    // result finished before the commit is a right answer. The next script being told and the lost name refused are below.
    assert.match(results[2], /^4\n[\s\S]*The page changed: names from earlier execs are gone \(`node`, `late`\)\./, results.join("\n---\n"));
    assert.match(results[3], /^Error: `late` from an earlier exec is gone: the page changed\. Nothing ran\. Declare it again\./);
    assert.ok(log.length >= 2);
});

// --- G27: a step's result snapshot stays ---

test("G27: a step's result is a snapshot: later in-place changes through a kept name, nested and in a typed array, do not change what its @tool: pointer reads", T, async () => {
    const tokens = [];
    const { results } = await runOn("userScripts", [
        iso("const a = { n: [1, { deep: [2] }], buf: new Uint8Array([1, 2, 3]) }; globalThis.mark = 1; JSON.stringify(a)"),
        iso("a.n[1].deep.push(3); a.buf[1] = 8; a.n[1].deep.join() + '|' + a.buf.join()"),
        { name: "exec", script: () => `JSON.stringify(ml.dereference("@tool:${tokens[0]}"))` },
    ], { ...NONE, configExtra: { autoApproveReadonly: true }, onStep: (_bg, e) => { if (e.token && !tokens.includes(e.token)) tokens.push(e.token); } });
    assert.match(value(results[1]), /^2,3\|1,8,3$/, results.join("\n---\n"));
    assert.match(results[2], /deep/, results[2]);
    assert.doesNotMatch(results[2], /2,3|1,8,3/, "the snapshot kept its original values");
    assert.match(results[0], /"deep":\[2\]/, "control: the first result was the original");
});
