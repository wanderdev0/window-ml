// redteam-page-policy.test.mjs — the red-team pass on slice B of the page tools (PR #2516): the `page` policy consumer,
// its facts (`pageToolFacts`, `pageToolPolicy`) and the descriptor hash (`pageToolDescriptor`), against what a hostile
// page must not get (docs/spec/FUNCTION_SURFACE.md, "The ask"; docs/dev/policies.md).
//
// Rows: P1 top-level non-plain tool (RED: a Date, Map, Set, typed array, RegExp, boxed String, arguments object, array,
// class instance or custom-prototype object, Promise, Error, Proxy over a plain object is hashed instead of refused;
// binding rule 4; a function, Symbol and primitive already give null). P2 origin compare. P3 tool names and builtins. P4
// duplicate JSON keys. P5 prototype keys, toJSON as data and no call. P6 unicode normalisation and UTF-16 key order. P7
// large schema and depth. P8 every description/parameters change asks; summary/capabilities do not. P9 args that throw or
// are cyclic ask, never allow. P10 stored page policies through worker-start upgrade (global, run, lapsed). P11 backup
// restore and add-then-reload upgrade paths. P12 number spellings. P13 deny with no facts (RED: pageToolFacts returns
// null today, so a deny whose key needs neither the missing descriptor nor the missing args answers ask; every allow
// must ask when either is missing, and deny wins over allow; literal null carries no origin or tool, so only a deny
// reading no fact can answer deny there).
//
// Held shapes, with the reason each is not a separate row: the origin is copied as given and compared as an exact
// string; canonicalising it or proving it came from the browser's sender is the caller's (slice D's) row, and any other
// string fails equality. The descriptor is the string or null `pageToolDescriptor` returns; a non-string direct call is
// not a hash and fails equality, so only an allow-all policy allows it. Fields outside description and parameters
// (top-level non-enumerable, symbol-keyed, extra, accessor) are outside the hash; stored entries cross JSON/structured
// clone as plain enumerable data, and top-level accessors are refused or never read without calling. A Proxy's traps
// can run when any code inspects a Proxy, but structured clone rejects a Proxy before it can become a stored pageTools
// entry; P1 still requires null for a direct Proxy. Direct getters and toJSON are asserted uncalled. Numbers are the
// doubles JSON.parse yields and JSON.stringify spells: 1, 1.0 and 1e0 hash equal, two integer literals past 2^53 that
// round to the same double hash equal, and -0 and 0 write as 0 (P12). Args values JSON cannot carry (NaN, undefined in
// objects, function properties) are not in a model's JSON arguments; throwing getters/toJSON and cycles still ask (P9).
// Own `__proto__` in offered tools is rejected by `offerToolsError`, but the canonicaliser still treats those keys as
// data (binding rule 2, P5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const ORIGIN = "https://shop.example";
const H = "ab".repeat(32);
const slug = (s) => `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)} && c.tool === ${JSON.stringify(s)} && c.descriptor === ${JSON.stringify(H)}`;
const pageSrc = (o, t, d) => `(c) => c.kind === "page" && c.origin === ${JSON.stringify(o)} && c.tool === ${JSON.stringify(t)} && c.descriptor === ${JSON.stringify(d)}`;

// What storage held before the page consumer: global and run page records, a malformed page hide in each, and lapsed
// page records on both keys.
const OLD_STORE = {
    ml_policies_global: [
        { id: "pol-pg", scope: "global", consumer: "page", effect: "allow", source: slug("stored"), label: "stored page allow", origin: "person", created: 1760000000100 },
        { id: "pol-pg-hide", scope: "global", consumer: "page", effect: "hide", source: "(c) => true", label: "bad hide", origin: "person", created: 1760000000101 },
    ],
    ml_policies_run: {
        "h-store": [
            { id: "pol-pr-d", scope: "run", consumer: "page", effect: "deny", source: '(c) => c.kind === "page" && c.tool === "rm"', label: "never rm", origin: "person", created: 1760000000102 },
            { id: "pol-pr-a", scope: "run", consumer: "page", effect: "allow", source: slug("del"), label: "page del", origin: "person", created: 1760000000103 },
            { id: "pol-pr-hide", scope: "run", consumer: "page", effect: "show", source: "(c) => true", label: "bad show", origin: "person", created: 1760000000104 },
        ],
    },
    ml_policies_lapsed: {
        "*": [{ id: "pol-pl", scope: "global", consumer: "page", label: "page old", cause: "removed", at: 1760000000105, source: slug("old") }],
        "h-store": [{ id: "pol-pl-run", scope: "run", consumer: "page", label: "page run old", cause: "removed", at: 1760000000106, source: slug("oldrun") }],
    },
};

let stored = structuredClone(OLD_STORE);
globalThis.chrome = { storage: { local: { get: async () => structuredClone(stored), set: async (o) => { stored = { ...stored, ...structuredClone(o) }; } } } };
const { resetStateRegistry } = await import("../src/state-registry.ts");
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
const V = await import("../src/sw/policy-valid.ts");
const RC = await import("../src/sw/run-payload-check.ts");
const D = await import("../src/sw/page-descriptor.ts");

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const TAG = "window-ml/page-descriptor/1\n";
const FORM = (canon) => sha(TAG + canon);
const hex = /^[0-9a-f]{64}$/;
const SCHEMA = { description: "Add an item", parameters: { type: "object", properties: { sku: { type: "string" } } } };
const facts = (origin, tool, descriptor, args = {}) => P.pageToolFacts(origin, tool, descriptor, args);
/** Run `fn` with a global policy added, and take it away after. */
async function withPolicy(p, fn) {
    const made = P.addGlobalPolicy({ label: "t", ...p });
    try { return await fn(made); } finally { P.removePolicy(made.id); }
}

/** Run `fn` with several global policies added, and take them away after. */
async function withPolicies(list, fn) {
    const made = list.map((p) => P.addGlobalPolicy({ label: "t", ...p }));
    try { return await fn(made); } finally { for (const m of made) P.removePolicy(m.id); }
}

// --- P10: the stored page policy on worker start (before any test adds policies) ---

test("P10 stored page policies survive the worker-start upgrade in the global, run and lapsed stores, and malformed page effects are dropped", () => {
    assert.deepEqual(P.globalPolicies().map((p) => p.id), ["pol-pg"], "a page record with effect hide is not a policy and is dropped");
    assert.deepEqual(P.runPolicies("h-store").map((p) => p.id), ["pol-pr-d", "pol-pr-a"], "a page record with effect show is dropped too");
    assert.deepEqual(P.globalPolicies()[0], OLD_STORE.ml_policies_global[0], "the good page record is read unchanged");

    assert.deepEqual({ decision: P.pageToolPolicy("h-x", facts(ORIGIN, "stored", H)).decision, label: P.pageToolPolicy("h-x", facts(ORIGIN, "stored", H)).label },
        { decision: "allow", label: "stored page allow" });
    const denied = P.pageToolPolicy("h-store", facts(ORIGIN, "rm", H));
    assert.equal(denied.decision, "deny");
    assert.equal(denied.label, "never rm");
    assert.equal(denied.text, `Refused by the policy "never rm", without asking: the call to the page tool "rm" was not made. Do not retry it; the person set this rule.`);
    assert.equal(P.pageToolPolicy("h-store", facts(ORIGIN, "del", H)).decision, "allow");
    assert.equal(P.pageToolPolicy("h-other", facts(ORIGIN, "del", H)).decision, "ask", "a run's page allow answers no other run");

    assert.equal(P.judgeCall("h-x", "page", facts(ORIGIN, "old", H)).lapsed?.cause, "removed", "the global lapsed page record is read");
    assert.equal(P.judgeCall("h-store", "page", facts(ORIGIN, "oldrun", H)).lapsed?.cause, "removed", "the run's lapsed page record is read");
    assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "old", H)).decision, "ask");
    assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "stored", H)).decision, "allow", "the lapsed record never allows");
    assert.ok(V.validList([...OLD_STORE.ml_policies_global, ...OLD_STORE.ml_policies_run["h-store"]], "global").some((p) => p.id === "pol-pg"));
});

// --- P1: a non-plain top-level tool (RED) ---

test("P1 a tool whose top-level value is not a plain object gives no descriptor, and its call asks", async () => {
    const ClassTool = class { constructor() { this.description = "d"; this.parameters = {}; } };
    const cases = {
        "a Date": new Date(0),
        "a Map": new Map(),
        "a Set": new Set(),
        "a Uint8Array": new Uint8Array(2),
        "a RegExp": /a/,
        "a boxed String": new String("x"),
        "an arguments object": (function () { return arguments; })(1, 2),
        "an array": [],
        "an array with description and parameters": Object.assign([], { description: "d", parameters: {} }),
        "a class instance with own fields": new ClassTool(),
        "an object with a custom prototype and own fields": Object.assign(Object.create({ inherited: 1 }), { description: "d", parameters: {} }),
        "an object inheriting description and parameters": Object.create({ description: "d", parameters: {} }),
        "a function": () => 1,
        "a Promise": Promise.resolve(1),
        "an Error": new Error("e"),
        "a Proxy over a plain object": new Proxy({ description: "d", parameters: {} }, {}),
        "a Symbol": Symbol("s"),
        "a string primitive": "x",
        "a number primitive": 1,
        "a boolean primitive": true,
        "null": null,
        "undefined": undefined,
    };
    const wrong = [];
    for (const [name, tool] of Object.entries(cases)) {
        const h = await D.pageToolDescriptor(tool);
        if (h !== null) wrong.push(`${name}: ${h}`);
    }
    assert.deepEqual(wrong, [], "a non-plain top-level tool must give no descriptor");
    await withPolicy({ consumer: "page", effect: "allow", source: "(c) => true", label: "all" }, async () => {
        const allowed = [];
        for (const [name, tool] of Object.entries(cases)) {
            const f = facts(ORIGIN, "add", await D.pageToolDescriptor(tool));
            const d = P.pageToolPolicy("h-x", f).decision;
            if (d !== "ask") allowed.push(`${name}: ${d}`);
        }
        assert.deepEqual(allowed, [], "a non-plain tool never allows");
    });
    const nullProto = Object.assign(Object.create(null), { description: "d", parameters: {} });
    assert.equal(await D.pageToolDescriptor(nullProto), FORM('{"description":"d","parameters":{}}'), "a null-prototype object is plain data");
});

// --- P2: origin compare ---

test("P2 an allow keyed on one origin answers that origin string only, never another spelling, another origin or a non-origin", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    const src = pageSrc(ORIGIN, "add", d);
    const variants = [
        "http://shop.example", "https://shop.example:444", "https://shop.example:443", "https://shop.example.",
        "https://SHOP.EXAMPLE", "https://user@shop.example", "https://shop.example/x", "https://shop.example/",
        "https://shop.example?", "https://shop.example#x", "https://shop.example\n", " https://shop.example",
        "https://shop.example ", "shop.example", "not an origin", "", "null", "https://shop.example:0",
        "https://shop.example..", "https://shop.example\\@evil.example", "https://evil.example",
    ];
    await withPolicy({ consumer: "page", effect: "allow", source: src, label: "origin" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "add", d)).decision, "allow");
        for (const origin of variants) {
            assert.equal(P.pageToolPolicy("h-x", facts(origin, "add", d)).decision, "ask", JSON.stringify(origin));
        }
    });
    const OTHER = "https://other.example";
    await withPolicy({ consumer: "page", effect: "allow", source: pageSrc(OTHER, "add", d), label: "other" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(OTHER, "add", d)).decision, "allow");
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "add", d)).decision, "ask", "an allow for origin B answers no origin A");
    });
});

// --- P3: tool names and builtins ---

test("P3 a page tool is judged by its exact name, and a builtin's name or another consumer's policy never answers it", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    const lookAlikes = ["Add", "ADD", " add", "add ", "add\n", "add\t", "add​", "add‍", "add ", "аdd", "ádd", "ád", "add\0", "add‮", "add⁠"];
    await withPolicy({ consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "add", d), label: "add" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "add", d)).decision, "allow");
        for (const tool of lookAlikes) assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, tool, d)).decision, "ask", JSON.stringify(tool));
    });
    const BUILTINS = ["fetch", "sh", "exec", "python_exec", "change_setting", "read_file", "ls", "write_file"];
    for (const [consumer, effect] of [["fetch", "deny"], ["sh", "allow"], ["setting", "deny"], ["act", "allow"]]) {
        await withPolicy({ consumer, effect, source: "(c) => true", label: `${consumer} any` }, () => {
            for (const name of BUILTINS) {
                const toolFacts = facts(ORIGIN, name, d);
                assert.equal(P.pageToolPolicy("h-x", toolFacts).decision, "ask", `${consumer} ${effect} on page tool ${name}`);
            }
        });
    }
    for (const name of BUILTINS) {
        for (const placement of [undefined, "worker-survey", "host-sandbox"]) {
            const j = P.judgeCall("h-x", "page", facts(ORIGIN, name, d), placement);
            assert.notEqual(j.decision, "allow", `${name} ${placement ?? "default"}`);
            assert.notEqual(j.by, "builtin", `${name} ${placement ?? "default"}`);
        }
    }
    await withPolicy({ consumer: "page", effect: "allow", source: '(c) => c.kind === "page" && c.tool === "fetch"', label: "page fetch" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "fetch", d)).decision, "allow");
        for (const url of [ORIGIN + "/", "https://other.example/"]) {
            const j = P.judgeCall("h-x", "fetch", P.fetchFacts(url));
            assert.notEqual(j.by === "builtin" ? "builtin" : j.by?.label, "page fetch", "a page policy named fetch answers no fetch");
        }
    });
});

// --- P4: duplicate JSON keys ---

test("P4 duplicate JSON keys collapse to the last one before the hash, so the hash is over what the person and model see", async () => {
    const dup = JSON.parse('{"description":"d","parameters":{"a":1,"a":2}}');
    const last = JSON.parse('{"description":"d","parameters":{"a":2}}');
    const first = JSON.parse('{"description":"d","parameters":{"a":1}}');
    const [hd, hl, hf] = await Promise.all([D.pageToolDescriptor(dup), D.pageToolDescriptor(last), D.pageToolDescriptor(first)]);
    assert.equal(hd, hl, "the duplicate key hashes as its last value");
    assert.notEqual(hd, hf, "the first value does not survive");
    await withPolicy({ consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "dedupe", hl), label: "last" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "dedupe", hd)).decision, "allow");
    });
    await withPolicy({ consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "dedupe", hf), label: "first" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "dedupe", hd)).decision, "ask");
    });
    assert.equal(await D.pageToolDescriptor({ description: undefined }), null, "an own undefined field gives no facts");
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: undefined }), null);
});

// --- P5: prototype keys, toJSON, no calls ---

test("P5 __proto__/constructor/toString are data keys, a toJSON data key hashes as data, and no toJSON or top-level getter runs", async () => {
    const mixed = JSON.parse('{"description":"d","parameters":{"__proto__":{"x":1},"constructor":2,"toString":3,"toJSON":4}}');
    assert.equal(await D.pageToolDescriptor(mixed), FORM('{"description":"d","parameters":{"__proto__":{"x":1},"constructor":2,"toJSON":4,"toString":3}}'));
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: { toJSON: 1, n: { toJSON: "x" } } }),
        FORM('{"description":"d","parameters":{"n":{"toJSON":"x"},"toJSON":1}}'));
    let fnCalls = 0;
    const withFunction = { description: "d", parameters: { toJSON() { fnCalls++; return 1; } } };
    assert.equal(await D.pageToolDescriptor(withFunction), null);
    assert.equal(fnCalls, 0, "a nested function toJSON is never called");
    let topCalls = 0;
    const plain = { description: "d", parameters: {} };
    const withTopToJSON = { description: "d", parameters: {}, toJSON() { topCalls++; return { description: "x" }; } };
    assert.equal(await D.pageToolDescriptor(withTopToJSON), await D.pageToolDescriptor(plain), "a top-level extra toJSON is outside the hash");
    assert.equal(topCalls, 0);
    let getCalls = 0;
    const withExtraGetter = { description: "d", parameters: {} };
    Object.defineProperty(withExtraGetter, "summary", { get() { getCalls++; return "s"; }, enumerable: true });
    assert.equal(await D.pageToolDescriptor(withExtraGetter), await D.pageToolDescriptor(plain));
    assert.equal(getCalls, 0, "a top-level extra getter is never read");
});

// --- P6: unicode and key order ---

test("P6 unicode is not normalised, lone surrogates hash deterministically, and keys sort by UTF-16 code unit", async () => {
    const NFC = "é", NFD = "é";
    const [hnfc, hnfd] = await Promise.all([D.pageToolDescriptor({ description: NFC, parameters: {} }), D.pageToolDescriptor({ description: NFD, parameters: {} })]);
    assert.notEqual(hnfc, hnfd, "NFC and NFD are different strings");
    assert.equal(hnfc, FORM(`{"description":${JSON.stringify(NFC)},"parameters":{}}`));
    assert.equal(hnfd, FORM(`{"description":${JSON.stringify(NFD)},"parameters":{}}`));
    const lone = "\ud800", otherLone = "\udc00";
    const hlone = await D.pageToolDescriptor({ description: lone, parameters: {} });
    assert.equal(hlone, FORM(`{"description":${JSON.stringify(lone)},"parameters":{}}`));
    assert.notEqual(hlone, await D.pageToolDescriptor({ description: otherLone, parameters: {} }));
    const keys = { "": 4, "a": 3, "\u{10000}": 2, "": 1 };
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: keys }),
        FORM(`{"description":"d","parameters":{"":4,"a":3,"\u{10000}":2,"":1}}`), "an astral key's high surrogate sorts before U+E000; UTF-16 order, not code-point order");
});

// --- P7: large schema and depth ---

test("P7 a large legal schema hashes key-order independently, and one past the cap or the depth limit gives no facts and asks", async () => {
    const idx = Array.from({ length: 1100 }, (_, i) => i);
    const mk = (order) => Object.fromEntries(order.map((i) => [`k${String(i).padStart(4, "0")}`, "v".repeat(40)]));
    const large = mk(idx), largeRev = mk([...idx].reverse());
    const bytes = new TextEncoder().encode(JSON.stringify(large)).length;
    assert.ok(bytes < RC.RUN_PAYLOAD_LIMITS.toolSchemaBytes, `schema ${bytes} bytes is under the offer limit`);
    const hl = await D.pageToolDescriptor({ description: "d", parameters: large });
    assert.match(hl, hex);
    assert.equal(hl, await D.pageToolDescriptor({ description: "d", parameters: largeRev }), "key order does not change a large schema's hash");
    const over = await D.pageToolDescriptor({ description: "d", parameters: { a: "x".repeat(D.PAGE_DESCRIPTOR_MAX_CHARS) } });
    assert.equal(over, null, "a schema past the cap gives no facts");
    const nest = (n) => { let v = { leaf: 1 }; for (let i = 0; i < n; i++) v = { a: v }; return v; };
    const legal = { name: "deep", capabilities: [], description: "d", parameters: nest(62) };
    assert.equal(RC.offerToolsError([legal]), null, "the deepest tool the offer check admits");
    assert.match(await D.pageToolDescriptor(legal), hex);
    const tooDeep = { ...legal, parameters: nest(63) };
    assert.ok(RC.offerToolsError([tooDeep]), "one deeper is refused by the offer check");
    const tooDeepDesc = await D.pageToolDescriptor(tooDeep);
    assert.equal(tooDeepDesc, null);
    await withPolicy({ consumer: "page", effect: "allow", source: "(c) => true", label: "all" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "add", over)).decision, "ask");
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "add", tooDeepDesc)).decision, "ask");
    });
});

// --- P8: every description or parameters change asks again ---

test("P8 a policy pinned to one descriptor asks after every change to description or parameters and not after a summary/capabilities change", async () => {
    const baseTool = { description: "Add an item", parameters: { type: "object", properties: { sku: { type: "string" } }, required: ["a", "b"] } };
    const baseHash = await D.pageToolDescriptor(baseTool);
    const changed = {
        "description changed": { ...baseTool, description: "Add an item." },
        "description removed": { parameters: baseTool.parameters },
        "description null": { ...baseTool, description: null },
        "parameter added": { ...baseTool, parameters: { ...baseTool.parameters, additionalProperties: false } },
        "parameter removed": { ...baseTool, parameters: { type: "object", properties: { sku: { type: "string" } } } },
        "nested value changed": { ...baseTool, parameters: { ...baseTool.parameters, properties: { sku: { type: "number" } } } },
        "array order changed": { ...baseTool, parameters: { ...baseTool.parameters, required: ["b", "a"] } },
        "__proto__ data changed": { ...baseTool, parameters: JSON.parse('{"__proto__":{"x":1}}') },
    };
    const changedHashes = {};
    for (const [name, tool] of Object.entries(changed)) changedHashes[name] = await D.pageToolDescriptor(tool);
    assert.notEqual(await D.pageToolDescriptor({ parameters: baseTool.parameters }), await D.pageToolDescriptor({ description: "d", parameters: baseTool.parameters }), "description added changes the hash");
    await withPolicy({ consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "mut", baseHash), label: "base" }, () => {
        assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "mut", baseHash)).decision, "allow");
        for (const [name, h] of Object.entries(changedHashes)) {
            assert.notEqual(h, baseHash, name);
            assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "mut", h)).decision, "ask", name);
        }
    });
    const metaA = await D.pageToolDescriptor({ name: "add", ...baseTool, summary: "s1", capabilities: ["write"] });
    const metaB = await D.pageToolDescriptor({ name: "add", ...baseTool, summary: "s2", capabilities: ["read", "net"] });
    assert.equal(metaA, metaB, "summary and capabilities are outside the hash");
    assert.equal(metaA, baseHash);
});

// --- P9: args that throw or are cyclic ---

test("P9 arguments that throw or are cyclic give no facts, and the call asks even under allow-all", async () => {
    const cyclicObj = {}; cyclicObj.self = cyclicObj;
    const cyclicArr = []; cyclicArr.push(cyclicArr);
    const throwingGetter = {};
    Object.defineProperty(throwingGetter, "x", { enumerable: true, get() { throw new Error("boom"); } });
    const throwingToJSON = { toJSON() { throw new Error("boom"); } };
    const throwingProxy = new Proxy({}, { ownKeys() { throw new Error("boom"); }, get() { throw new Error("boom"); } });
    const cases = {
        "a cyclic object": cyclicObj, "a cyclic array": cyclicArr, "a throwing getter": throwingGetter,
        "a throwing toJSON": throwingToJSON, "a throwing Proxy": throwingProxy, "a bigint": { x: 1n },
        "a function": () => 1, "a symbol": Symbol("s"),
    };
    const d = await D.pageToolDescriptor(SCHEMA);
    await withPolicy({ consumer: "page", effect: "allow", source: "(c) => true", label: "all" }, () => {
        const wrong = [];
        for (const [name, args] of Object.entries(cases)) {
            const f = facts(ORIGIN, "add", d, args);
            const dec = P.pageToolPolicy("h-x", f).decision;
            if (dec !== "ask") wrong.push(`${name}: decision ${dec}`);
        }
        assert.deepEqual(wrong, [], "throwing or cyclic arguments never allow");
    });
});

// --- P12: number spellings ---

test("P12 number literals JSON parses to the same double hash equal, and -0 and 0 are explicitly the same", async () => {
    const mk = (lit) => D.pageToolDescriptor(JSON.parse(`{"description":"d","parameters":{"x":${lit}}}`));
    const one = await mk("1");
    assert.equal(one, await mk("1.0"));
    assert.equal(one, await mk("1e0"));
    assert.equal(one, FORM('{"description":"d","parameters":{"x":1}}'));
    const big = await mk("9007199254740992");
    assert.equal(big, await mk("9007199254740993"), "two integers past 2^53 that round to the same double hash equal");
    assert.notEqual(big, await mk("9007199254740994"));
    assert.equal(big, FORM('{"description":"d","parameters":{"x":9007199254740992}}'));
    const negZero = await mk("-0");
    const zero = await mk("0");
    assert.equal(negZero, zero);
    assert.equal(negZero, FORM('{"description":"d","parameters":{"x":0}}'));
    assert.equal(negZero, await D.pageToolDescriptor({ description: "d", parameters: { x: -0 } }));
});

// --- P13: deny with no facts (RED) ---

test("P13 a deny whose key needs no missing fact still denies, every allow asks when a fact is missing, and deny wins over allow", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    const cyc = {}; cyc.self = cyc;
    const shapes = {
        "descriptor null": { f: facts(ORIGIN, "add", null, { sku: "x" }), originTool: true, descriptor: false },
        "args no facts": { f: facts(ORIGIN, "add", d, cyc), originTool: true, descriptor: true },
        "both": { f: facts(ORIGIN, "add", null, cyc), originTool: true, descriptor: false },
        // A literal null carries no origin or tool either, so only a deny that reads no fact can answer deny there.
        "literal null facts": { f: null, originTool: false, descriptor: false },
    };
    const denyKeys = {
        "deny-all": {
            effect: "deny", source: "(c) => true", label: "P13 deny all",
            want: () => "deny",
        },
        "deny-origin": {
            effect: "deny", source: `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)}`, label: "P13 deny origin",
            want: (s) => s.originTool ? "deny" : "ask",
        },
        "deny-origin-tool": {
            effect: "deny", source: `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)} && c.tool === "add"`, label: "P13 deny origin tool",
            want: (s) => s.originTool ? "deny" : "ask",
        },
        "deny-descriptor": {
            effect: "deny", source: `(c) => c.kind === "page" && c.descriptor === ${JSON.stringify(d)}`, label: "P13 deny descriptor",
            want: (s) => s.descriptor ? "deny" : "ask",
        },
    };
    const allowKeys = {
        "allow-all": { effect: "allow", source: "(c) => true", label: "P13 allow all" },
        "allow-origin": { effect: "allow", source: `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)}`, label: "P13 allow origin" },
        "allow-origin-tool": { effect: "allow", source: `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)} && c.tool === "add"`, label: "P13 allow origin tool" },
        "allow-origin-tool-descriptor": { effect: "allow", source: pageSrc(ORIGIN, "add", d), label: "P13 allow descriptor" },
    };
    const wrong = [];
    for (const [name, p] of Object.entries(denyKeys)) {
        await withPolicy({ consumer: "page", effect: p.effect, source: p.source, label: p.label }, () => {
            for (const [shapeName, s] of Object.entries(shapes)) {
                const got = P.pageToolPolicy("h-x", s.f).decision;
                const want = p.want(s);
                if (got !== want) wrong.push(`${name} / ${shapeName}: got ${got}, want ${want}`);
            }
        });
    }
    for (const [name, p] of Object.entries(allowKeys)) {
        await withPolicy({ consumer: "page", effect: p.effect, source: p.source, label: p.label }, () => {
            for (const [shapeName, s] of Object.entries(shapes)) {
                const got = P.pageToolPolicy("h-x", s.f).decision;
                if (got !== "ask") wrong.push(`${name} / ${shapeName}: got ${got}, want ask`);
            }
        });
    }
    await withPolicies([
        { consumer: "page", effect: "deny", source: "(c) => true", label: "P13 deny all" },
        { consumer: "page", effect: "allow", source: "(c) => true", label: "P13 allow all" },
    ], () => {
        for (const [shapeName, s] of Object.entries(shapes)) {
            const got = P.pageToolPolicy("h-x", s.f).decision;
            if (got !== "deny") wrong.push(`deny-all+allow-all / ${shapeName}: got ${got}, want deny`);
        }
    });
    assert.deepEqual(wrong, [], "missing facts never turn a deny into ask, never let an allow fire, and never beat a deny");
});

// --- P11: backup restore and add-then-reload ---

test("P11 backup restore keeps a page policy, drops malformed page effects, and shows the page policy in the plan", async () => {
    const { parseSettings, upgradeSettings, planRestore } = await import("../src/backup/backup-settings.ts");
    const { SITE_SCHEMA } = await import("../src/site-access.ts");
    const d = await D.pageToolDescriptor(SCHEMA);
    const good = { id: "pol-bp", scope: "global", consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "add", d), label: "page add", origin: "person", created: 1 };
    const payload = {
        format: "wml-settings", v: 1, created: "x", apiKeyIncluded: false, sync: {},
        local: { ml_policies_global: [good, { ...good, id: "pol-bh", effect: "hide" }, { ...good, id: "pol-bs", effect: "show" }] },
    };
    const up = upgradeSettings(parseSettings(payload));
    assert.deepEqual(up.local.ml_policies_global.map((p) => p.id), ["pol-bp"], "a page policy is not dropped as malformed; a page hide/show is");
    const plan = planRestore(payload, { sync: {}, local: { ml_site_schema: SITE_SCHEMA } });
    assert.ok(plan.policies.some((p) => p.id === "pol-bp" && p.consumer === "page"), "the plan lists the page policy");
    assert.equal(plan.policies.some((p) => p.id === "pol-bh" || p.id === "pol-bs"), false);
});

test("P11 a page policy added through the store is written and read back by a fresh module load", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    const g = P.addGlobalPolicy({ consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "reloadg", d), label: "reload global" });
    const r = P.addRunPolicy("h-reload", { consumer: "page", effect: "deny", source: '(c) => c.kind === "page" && c.tool === "reloadr"', label: "reload run deny", origin: "person" });
    assert.ok(stored.ml_policies_global.some((p) => p.id === g.id && p.consumer === "page"), "the global page policy is written");
    assert.ok(stored.ml_policies_run["h-reload"].some((p) => p.id === r.id && p.consumer === "page"), "the run page policy is written");
    assert.equal(P.pageToolPolicy("h-x", facts(ORIGIN, "reloadg", d)).decision, "allow");
    assert.equal(P.pageToolPolicy("h-reload", facts(ORIGIN, "reloadr", d)).decision, "deny");
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=page-reload");
    await R.policiesReady;
    assert.ok(R.globalPolicies().some((p) => p.id === g.id && p.consumer === "page"), "the global page policy is read back");
    assert.ok(R.runPolicies("h-reload").some((p) => p.id === r.id && p.consumer === "page"), "the run page policy is read back");
    assert.equal(R.pageToolPolicy("h-x", R.pageToolFacts(ORIGIN, "reloadg", d, {})).decision, "allow");
    assert.equal(R.pageToolPolicy("h-reload", R.pageToolFacts(ORIGIN, "reloadr", d, {})).decision, "deny");
});
