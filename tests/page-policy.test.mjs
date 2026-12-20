// page-policy.test.mjs — the `page` consumer: a tool a page offers, judged on the origin, the tool, the descriptor the person saw and the arguments
// (src/sw/sw-policies.ts `pageToolFacts` and `pageToolPolicy`, src/sw/page-descriptor.ts; docs/spec/FUNCTION_SURFACE.md, "Page-offered tools under \"@page\"", "The ask").
//
// Pure parts only: nothing calls the decision yet (the run host's gate is a later slice).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// What the build before this one left in chrome.storage.local: no `page` consumer anywhere.
const OLD_STORE = {
    ml_policies_global: [
        { id: "pol-old-g1", scope: "global", consumer: "fetch", effect: "deny", source: '(c) => c.host === "blocked.example"', label: "never blocked.example", origin: "person", created: 1760000000000 },
        { id: "pol-old-g2", scope: "global", consumer: "sh", effect: "allow", source: '(c) => c.argv[0] === "ls"', label: "ls", origin: "person", created: 1760000000001 },
        { id: "pol-old-g3", scope: "global", consumer: "act", effect: "ask", source: '(c) => c.action === "click"', label: "ask on click", origin: "person", created: 1760000000002 },
        { id: "pol-old-g4", scope: "global", consumer: "setting", effect: "allow", source: '(c) => c.key === "theme"', label: "theme", origin: "person", created: 1760000000003 },
    ],
    ml_policies_run: {
        "h-old": [{ id: "pol-old-r1", scope: "run", consumer: "fetch", effect: "allow", source: '(c) => c.kind === "fetch" && c.url === "https://a.example/x"', label: "fetch https://a.example/x", origin: "card", created: 1760000000004 }],
    },
};

// What the build before judged these five calls to, as JSON (printed by that build, not by this one).
const EXPECTED_OLD = "[{\"decision\":\"allow\",\"by\":{\"id\":\"pol-old-r1\",\"scope\":\"run\",\"consumer\":\"fetch\",\"effect\":\"allow\",\"source\":\"(c) => c.kind === \\\"fetch\\\" && c.url === \\\"https://a.example/x\\\"\",\"label\":\"fetch https://a.example/x\",\"origin\":\"card\",\"created\":1760000000004},\"broken\":[]},{\"decision\":\"deny\",\"by\":{\"id\":\"pol-old-g1\",\"scope\":\"global\",\"consumer\":\"fetch\",\"effect\":\"deny\",\"source\":\"(c) => c.host === \\\"blocked.example\\\"\",\"label\":\"never blocked.example\",\"origin\":\"person\",\"created\":1760000000000},\"broken\":[]},{\"decision\":\"allow\",\"by\":{\"id\":\"pol-old-g2\",\"scope\":\"global\",\"consumer\":\"sh\",\"effect\":\"allow\",\"source\":\"(c) => c.argv[0] === \\\"ls\\\"\",\"label\":\"ls\",\"origin\":\"person\",\"created\":1760000000001},\"broken\":[]},{\"decision\":\"ask\",\"by\":{\"id\":\"pol-old-g3\",\"scope\":\"global\",\"consumer\":\"act\",\"effect\":\"ask\",\"source\":\"(c) => c.action === \\\"click\\\"\",\"label\":\"ask on click\",\"origin\":\"person\",\"created\":1760000000002},\"broken\":[]},{\"decision\":\"allow\",\"by\":{\"id\":\"pol-old-g4\",\"scope\":\"global\",\"consumer\":\"setting\",\"effect\":\"allow\",\"source\":\"(c) => c.key === \\\"theme\\\"\",\"label\":\"theme\",\"origin\":\"person\",\"created\":1760000000003},\"broken\":[]}]";

let stored = structuredClone(OLD_STORE);
globalThis.chrome = { storage: { local: { get: async () => structuredClone(stored), set: async (o) => { stored = { ...stored, ...structuredClone(o) }; } } } };
const { resetStateRegistry } = await import("../src/state-registry.ts");
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
const V = await import("../src/sw/policy-valid.ts");
const PP = await import("../src/sw/policy-proposal.ts");
const { settingFacts } = await import("../src/sw/sw-change-setting.ts");
const RC = await import("../src/sw/run-payload-check.ts");
const R = await import("../src/policy-refusal.ts");
const D = await import("../src/sw/page-descriptor.ts");

const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");
const TAG = "window-ml/page-descriptor/1\n";
const ORIGIN = "https://shop.example";
const SCHEMA = { description: "Add an item", parameters: { type: "object", properties: { sku: { type: "string" } } } };
const facts = (origin, tool, descriptor, args = {}) => P.pageToolFacts(origin, tool, descriptor, args);
const pageSrc = (o, t, d) => `(c) => c.kind === "page" && c.origin === ${JSON.stringify(o)} && c.tool === ${JSON.stringify(t)} && c.descriptor === ${JSON.stringify(d)}`;
/** Run `fn` with a global policy added, and take it away after. */
async function withPolicy(p, fn) {
    const made = P.addGlobalPolicy({ label: "t", ...p });
    try { return await fn(made); } finally { P.removePolicy(made.id); }
}

// --- the upgrade: the build before ---

test("a store written before `page` existed reads unchanged, and the other consumers judge it byte for byte as they did", () => {
    assert.deepEqual(P.globalPolicies(), OLD_STORE.ml_policies_global);
    assert.deepEqual(P.runPolicies("h-old"), OLD_STORE.ml_policies_run["h-old"]);
    const judged = JSON.stringify([
        P.judgeCall("h-old", "fetch", P.fetchFacts("https://a.example/x")),
        P.judgeCall("h-old", "fetch", P.fetchFacts("https://blocked.example/")),
        P.judgeCall("h-old", "sh", { argv: ["ls"], effects: [{ op: "exec", res: { kind: "process" } }] }, "host-sandbox"),
        P.judgeCall("h-old", "act", P.actFacts("https://a.example/", "click", { tag: "button", href: null, name: "Go" })),
        P.judgeCall("h-old", "setting", settingFacts({ key: "theme", from: "auto", to: "dark", class: "ordinary", widens: false })),
    ]);
    assert.equal(judged, EXPECTED_OLD);
});

test("a page call against that store asks, with no policy and no free tier to answer it", async () => {
    const f = facts(ORIGIN, "add", await D.pageToolDescriptor(SCHEMA));
    const d = P.pageToolPolicy("h-old", f);
    assert.equal(d.decision, "ask");
});

test("a stored `page` policy is dropped by the validator of the build before, and kept by this one", () => {
    const OLD_CONSUMERS = new Set(["fetch", "sh", "act", "setting", "files"]);
    const row = { id: "pol-p", scope: "global", consumer: "page", effect: "allow", source: "(c) => true", label: "p", origin: "person", created: 1 };
    const fixture = [...OLD_STORE.ml_policies_global, row];
    const oldFilter = fixture.filter((p) => V.effectFits(p.consumer, p.effect) && OLD_CONSUMERS.has(p.consumer) && p.scope === "global");
    assert.ok(!oldFilter.some((p) => p.id === "pol-p"), "the old list drops it");
    assert.deepEqual(V.validList(fixture, "global").map((p) => p.id), [...OLD_STORE.ml_policies_global.map((p) => p.id), "pol-p"], "the new list keeps it, and every other row");
});

test("a run stored without `pageTools` is a run with no tools offered: the payload check asks for no field, and nothing reads a set that is not there", () => {
    const stored = { runId: "h-old", task: "t", systemPrompt: "s", tools: [] };
    assert.equal(RC.runControlPayloadError("START_RUN", stored), null);
    assert.equal("pageTools" in stored, false);
    // No worker code reads `payload.pageTools` back yet (slice A only writes it); the reader of an absent set is slice D's.
});

// --- the decision ---

test("a deny policy refuses without asking, with the sentence the person's rule gives the model", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    await withPolicy({ consumer: "page", effect: "deny", source: `(c) => c.kind === "page" && c.tool === "add"`, label: "never add" }, () => {
        const r = P.pageToolPolicy("h-old", facts(ORIGIN, "add", d));
        assert.equal(r.decision, "deny");
        assert.equal(r.label, "never add");
        assert.equal(r.text, `Refused by the policy "never add", without asking: the call to the page tool "add" was not made. Do not retry it; the person set this rule.`);
    });
});

test("an allow policy keyed on origin, tool and descriptor allows that call, and none of the three changed does", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    const other = await D.pageToolDescriptor({ ...SCHEMA, description: "Add an item, and charge the card" });
    await withPolicy({ consumer: "page", effect: "allow", source: pageSrc(ORIGIN, "add", d), label: "add" }, () => {
        const ok = P.pageToolPolicy("h-old", facts(ORIGIN, "add", d));
        assert.deepEqual({ decision: ok.decision, label: ok.label }, { decision: "allow", label: "add" });
        for (const f of [facts("https://evil.example", "add", d), facts(ORIGIN, "remove", d), facts(ORIGIN, "add", other)])
            assert.equal(P.pageToolPolicy("h-old", f).decision, "ask");
    });
});

test("the facts are the origin as given, the tool, the descriptor and the arguments, with effects unknown", () => {
    const f = facts(ORIGIN, "add", "ab".repeat(32), { sku: "1", n: [1, 2] });
    assert.deepEqual({ ...f }, { kind: "page", origin: ORIGIN, tool: "add", descriptor: "ab".repeat(32), args: { sku: "1", n: [1, 2] }, effects: "unknown" });
});

test("an allow or a deny of another consumer named after the tool never matches a page call, and a page policy never matches another consumer", async () => {
    const d = await D.pageToolDescriptor(SCHEMA);
    const any = `(c) => true`;
    for (const consumer of ["act", "fetch"]) {
        await withPolicy({ consumer, effect: "allow", source: any, label: "x" }, () => assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "add", d)).decision, "ask", `${consumer} allow`));
        await withPolicy({ consumer, effect: "deny", source: any, label: "x" }, () => assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "add", d)).decision, "ask", `${consumer} deny`));
    }
    await withPolicy({ consumer: "page", effect: "allow", source: any, label: "p" }, () => {
        assert.notEqual(P.judgeCall("h-x", "act", P.actFacts("https://a.example/", "click", { tag: "button", href: null, name: "Go" })).by?.label, "p");
        assert.equal(P.judgeCall("h-x", "fetch", P.fetchFacts("https://a.example/")).by?.label === "p", false);
        assert.equal(P.judgeCall("h-x", "act", P.actFacts("https://a.example/", "click", { tag: "button", href: null, name: "Go" })).decision, "ask", "the old act ask still decides");
    });
});

test("facts that could not be made whole (no descriptor, args that cannot be cloned) never allow, whatever policy is stored", async () => {
    const cyc = {}; cyc.self = cyc;
    await withPolicy({ consumer: "page", effect: "allow", source: "(c) => true", label: "all" }, () => {
        assert.equal(P.pageToolPolicy("h-old", null).decision, "ask");
        assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "add", "ab", cyc)).decision, "ask", "args that cannot be cloned");
        assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "add", null)).decision, "ask", "no descriptor");
    });
});

test("partial facts keep what is known and leave out what is not", () => {
    const cyc = {}; cyc.self = cyc;
    assert.deepEqual({ ...facts(ORIGIN, "add", null, { a: 1 }) }, { kind: "page", origin: ORIGIN, tool: "add", args: { a: 1 }, effects: "unknown" });
    assert.deepEqual({ ...facts(ORIGIN, "add", "ab", cyc) }, { kind: "page", origin: ORIGIN, tool: "add", descriptor: "ab", effects: "unknown" });
    assert.deepEqual({ ...facts(ORIGIN, "add", null, cyc) }, { kind: "page", origin: ORIGIN, tool: "add", effects: "unknown" });
});

// --- a deny still answers when the facts are partial: the origin and the tool are known ---

const PART = { null_descriptor: () => facts(ORIGIN, "rm", null, {}), uncloneable_args: () => { const c = {}; c.self = c; return facts(ORIGIN, "rm", "ab".repeat(32), c); } };
const DENY_RM = `(c) => c.kind === "page" && c.origin === ${JSON.stringify(ORIGIN)} && c.tool === "rm"`;

for (const [what, make] of Object.entries(PART))
test(`a deny on origin and tool still refuses when the facts are partial (${what})`, async () => {
    await withPolicy({ consumer: "page", effect: "deny", source: DENY_RM, label: "never rm" }, () => {
        const r = P.pageToolPolicy("h-old", make());
        assert.equal(r.decision, "deny");
        assert.equal(r.text, R.policyRefusal("never rm", `the call to the page tool "rm"`));
    });
});

test("a deny that reads the descriptor asks when the descriptor is missing: the policy breaks on it, and a broken deny asks", async () => {
    await withPolicy({ consumer: "page", effect: "deny", source: `(c) => c.tool === "rm" && c.descriptor === ${JSON.stringify("ab".repeat(32))}`, label: "never that rm" }, () => {
        assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "rm", null)).decision, "ask");
        assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "rm", "ab".repeat(32))).decision, "deny", "and it denies on whole facts");
    });
});

test("an allow answers ask on partial facts, and a deny beside it still wins", async () => {
    await withPolicy({ consumer: "page", effect: "allow", source: "(c) => true", label: "all" }, async () => {
        for (const make of Object.values(PART)) assert.equal(P.pageToolPolicy("h-old", make()).decision, "ask");
        await withPolicy({ consumer: "page", effect: "deny", source: DENY_RM, label: "never rm" }, () => {
            for (const make of Object.values(PART)) assert.equal(P.pageToolPolicy("h-old", make()).decision, "deny");
        });
    });
});

test("the built-in free tier never allows a page call", async () => {
    const f = facts(ORIGIN, "add", "ab".repeat(32));
    const j = P.judgeCall("h-x", "page", f);
    assert.notEqual(j.by, "builtin");
    assert.notEqual(j.decision, "allow");
    for (const placement of ["worker-survey", "host-sandbox"]) assert.notEqual(P.judgeCall("h-x", "page", f, placement).by, "builtin", placement);
});

test("propose_policy with the consumer `page` is refused, in words that name no page consumer", () => {
    const r = PP.checkProposal({ consumer: "page", effect: "allow", when: "(c) => true", label: "all" });
    assert.ok("error" in r);
    assert.doesNotMatch(r.error, /page/i);
});

// --- the descriptor hash ---

const hex = /^[0-9a-f]{64}$/;
const FORM = (canon) => sha(TAG + canon);

test("the descriptor is SHA-256 over the form tag and the canonical JSON of {description, parameters}", async () => {
    const h = await D.pageToolDescriptor({ description: "d", parameters: { b: 1, a: [2, 1] } });
    assert.match(h, hex);
    assert.equal(h, FORM('{"description":"d","parameters":{"a":[2,1],"b":1}}'));
    assert.notEqual(h, sha('{"description":"d","parameters":{"a":[2,1],"b":1}}'), "no tag");
    assert.notEqual(h, sha('window-ml/page-descriptor/2\n{"description":"d","parameters":{"a":[2,1],"b":1}}'), "another tag");
});

test("key order at the top and nested levels does not change the hash; array order does", async () => {
    const a = await D.pageToolDescriptor({ description: "d", parameters: { x: { p: 1, q: 2 }, y: [1, 2] } });
    const b = await D.pageToolDescriptor({ parameters: { y: [1, 2], x: { q: 2, p: 1 } }, description: "d" });
    const c = await D.pageToolDescriptor({ description: "d", parameters: { x: { p: 1, q: 2 }, y: [2, 1] } });
    assert.equal(a, b);
    assert.notEqual(a, c);
});

test("a description change or a parameters change changes the hash", async () => {
    const base = await D.pageToolDescriptor(SCHEMA);
    assert.notEqual(base, await D.pageToolDescriptor({ ...SCHEMA, description: "Add an item." }));
    assert.notEqual(base, await D.pageToolDescriptor({ ...SCHEMA, parameters: { type: "object", properties: { sku: { type: "number" } } } }));
});

test("keys are ordered by UTF-16 code unit, not by locale", async () => {
    const h = await D.pageToolDescriptor({ description: "d", parameters: { é: 4, a: 3, Z: 2, B: 1 } });
    assert.equal(h, FORM('{"description":"d","parameters":{"B":1,"Z":2,"a":3,"é":4}}'));
});

test("strings and numbers are written as JSON.stringify writes them: -0 is 0, 1e0 is 1", async () => {
    const s = "é\n\"\\ \ud800";
    assert.equal(await D.pageToolDescriptor({ description: s, parameters: { x: -0, y: 1e0, z: 1.5e-7, t: true, n: null } }),
        FORM(`{"description":${JSON.stringify(s)},"parameters":{"n":null,"t":true,"x":0,"y":1,"z":${JSON.stringify(1.5e-7)}}}`));
});

test("`__proto__`, `constructor` and `toString` are data keys, and two schemas differing only under one hash differently", async () => {
    const mk = (s) => JSON.parse(s);
    const a = await D.pageToolDescriptor({ description: "d", parameters: mk('{"__proto__":{"x":1}}') });
    const b = await D.pageToolDescriptor({ description: "d", parameters: mk('{"__proto__":{"x":2}}') });
    const none = await D.pageToolDescriptor({ description: "d", parameters: {} });
    assert.notEqual(a, b);
    assert.notEqual(a, none);
    assert.equal(a, FORM('{"description":"d","parameters":{"__proto__":{"x":1}}}'));
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: mk('{"toString":1,"constructor":2}') }), FORM('{"description":"d","parameters":{"constructor":2,"toString":1}}'));
});

test("an entry as `pageTools.tools[i]` holds it hashes as its {description, parameters} do; an absent field is left out", async () => {
    const entry = { name: "add", description: SCHEMA.description, parameters: SCHEMA.parameters, summary: "s", capabilities: ["write"] };
    assert.equal(await D.pageToolDescriptor(entry), await D.pageToolDescriptor({ description: entry.description, parameters: entry.parameters }));
    assert.equal(await D.pageToolDescriptor({ name: "bare", capabilities: [] }), FORM("{}"));
    assert.notEqual(await D.pageToolDescriptor({ name: "bare", description: "x", capabilities: [] }), await D.pageToolDescriptor({ name: "bare", capabilities: [] }));
});

// --- what gives no facts, and so asks ---

const NO_FACTS = {
    NaN: { x: NaN }, Infinity: { x: Infinity }, "-Infinity": { x: -Infinity },
    "undefined in an object": { x: undefined }, "undefined in an array": [1, undefined], "a hole": [1, , 3],
    Date: { x: new Date(0) }, Map: { x: new Map() }, Set: { x: new Set() }, Uint8Array: { x: new Uint8Array(2) }, RegExp: { x: /a/ },
    "a class instance": { x: new (class A { v = 1; })() }, "an arguments object": (function () { return { x: arguments }; })(1),
    bigint: { x: 1n }, symbol: { x: Symbol("s") }, function: { x: () => 1 },
    "a toJSON method": { x: 1, toJSON() { return 1; } }, "a nested toJSON method": { a: { toJSON: () => 1 } },
    "an array with a property": Object.assign([1], { extra: 1 }),
};

test("a value JSON cannot write, or that is not plain data, gives no descriptor, and the call goes on to ask", async () => {
    await withPolicy({ consumer: "page", effect: "allow", source: "(c) => true", label: "all" }, async () => {
        for (const [name, parameters] of Object.entries(NO_FACTS)) {
            assert.equal(await D.pageToolDescriptor({ description: "d", parameters }), null, name);
            assert.equal(await D.pageToolDescriptor({ description: parameters }), null, `${name} as the description`);
            assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "add", await D.pageToolDescriptor({ description: "d", parameters }))).decision, "ask", name);
        }
    });
});

test("a cycle gives no descriptor", async () => {
    const c = { a: {} }; c.a.back = c;
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: c }), null);
    const arr = []; arr.push(arr);
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: { arr } }), null);
});

test("an object with a prototype but null is data; one with another prototype is not", async () => {
    assert.match(await D.pageToolDescriptor({ description: "d", parameters: Object.assign(Object.create(null), { a: 1 }) }), hex);
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: Object.create({ inherited: 1 }) }), null);
});

test("an accessor property gives no descriptor, and its getter is never called", async () => {
    let calls = 0;
    const get = () => { calls++; return "x"; };
    const top = { name: "t", parameters: {} };
    Object.defineProperty(top, "description", { get, enumerable: true });
    const nested = { a: {} };
    Object.defineProperty(nested.a, "b", { get, enumerable: true });
    const arr = [1];
    Object.defineProperty(arr, 0, { get, enumerable: true });
    assert.equal(await D.pageToolDescriptor(top), null);
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: nested }), null);
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: { arr } }), null);
    const throwing = { description: "d", parameters: {} };
    Object.defineProperty(throwing, "parameters", { get() { throw new Error("page code ran"); }, enumerable: true });
    assert.equal(await D.pageToolDescriptor(throwing), null);
    assert.equal(calls, 0, "no getter ran");
});

test("a non-enumerable property and a symbol key are not read, and a symbol-keyed object is not plain data", async () => {
    const hidden = { a: 1 };
    Object.defineProperty(hidden, "h", { value: 2, enumerable: false });
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: hidden }), FORM('{"description":"d","parameters":{"a":1}}'));
    assert.equal(await D.pageToolDescriptor({ description: "d", parameters: { a: 1, [Symbol("k")]: 2 } }), null);
});

// --- the size cap ---

test("the cap covers the largest description and schema a tool may legally carry, escaped", () => {
    const L = RC.RUN_PAYLOAD_LIMITS;
    assert.ok(D.PAGE_DESCRIPTOR_MAX_CHARS >= 6 * L.toolDescriptionBytes + 2 + L.toolSchemaBytes + '{"description":,"parameters":}'.length);
});

test("a form of exactly the cap is hashed, and one character more gives no descriptor", async () => {
    const cap = D.PAGE_DESCRIPTOR_MAX_CHARS;
    const base = '{"description":"","parameters":{}}'.length;
    assert.match(await D.pageToolDescriptor({ description: "a".repeat(cap - base), parameters: {} }), hex);
    assert.equal(await D.pageToolDescriptor({ description: "a".repeat(cap - base + 1), parameters: {} }), null);
    assert.equal(P.pageToolPolicy("h-old", facts(ORIGIN, "add", await D.pageToolDescriptor({ description: "a".repeat(cap - base + 1), parameters: {} }))).decision, "ask");
});

// --- the session view's default row says what judgeCall says ---

const defaultEffect = (consumer) => P.sessionPolicies("h-old").rows.find((r) => r.consumer === consumer && r.layer === "default")?.entry.effect;
/** A policy of `consumer` that matches nothing, so the consumer has a row in the view and judgeCall falls to the default. */
const inert = (consumer) => P.addGlobalPolicy({ consumer, effect: "allow", source: "(c) => false", label: `inert ${consumer}` });

test("the default row of the page consumer is drawn as asking, because judgeCall asks every page call no policy matches", async () => {
    const p = inert("page");
    try {
        const j = P.judgeCall("h-old", "page", facts(ORIGIN, "add", await D.pageToolDescriptor(SCHEMA)));
        assert.notEqual(j.decision, "allow", "judgeCall does not allow an unmatched page call");
        assert.equal(defaultEffect("page"), "ask");
    } finally { P.removePolicy(p.id); }
});

test("the page default row carries its own words and the asking effect, and the other consumers' default rows keep the built-in words", () => {
    const made = ["page", "fetch"].map(inert);
    try {
        const rows = P.sessionPolicies("h-old").rows.filter((r) => r.layer === "default");
        const page = rows.find((r) => r.consumer === "page"), fetch = rows.find((r) => r.consumer === "fetch");
        assert.deepEqual({ label: page.entry.label, source: page.entry.source, effect: page.entry.effect },
            { label: "Built-in: a call to a tool a page offers asks", source: "(c) => false", effect: "ask" });
        assert.deepEqual({ label: fetch.entry.label, source: fetch.entry.source, effect: fetch.entry.effect },
            { label: P.BUILTIN_POLICY.label, source: P.BUILTIN_POLICY.source, effect: "allow" });
    } finally { for (const p of made) P.removePolicy(p.id); }
});

// What each consumer's call is when no policy matches it, from its facts: `free()` frees a call whose effects sit inside the bound.
const FREE_PROBES = {
    fetch: { facts: { kind: "fetch", url: "cache", host: "", effects: [] }, placement: "worker-survey" },
    sh: { facts: { argv: ["pwd"], effects: [{ op: "read", res: { kind: "fs", inRoot: true, path: "/r/x" } }] }, placement: "host-sandbox" },
};

test("every consumer is classified: the view's default row against judgeCall's answer to a call no policy matches", () => {
    const ids = [...V.CONSUMERS].filter((c) => c !== "files").sort();
    assert.deepEqual(ids, ["act", "fetch", "page", "setting", "sh"], "a new consumer is added here, with its default row compared to judgeCall");
    const made = ids.map(inert);
    try {
        for (const c of ["fetch", "sh"]) {
            const j = P.judgeCall("h-old", c, FREE_PROBES[c].facts, FREE_PROBES[c].placement);
            assert.equal(j.by, "builtin", `${c}: a free call is the default's`);
            assert.equal(defaultEffect(c), "allow", `${c}: the default row allows what the free tier frees`);
        }
        assert.equal(defaultEffect("page"), P.judgeCall("h-old", "page", facts(ORIGIN, "add", "ab".repeat(32))).decision === undefined ? "ask" : "allow");
        // `files` has no default row of this kind: its four defaults are hiding rules (filesViewRows), not an allow or an ask.
    } finally { for (const p of made) P.removePolicy(p.id); }
});

// `act` and `setting` facts carry effects `unknown`, so no call of theirs is ever free and judgeCall asks every call no policy matches,
// while the view draws their default row as allow. Left as it is on purpose (the coordinator's stop condition): these rows state what it should be.
for (const c of ["act", "setting"])
test(`${c}: the default row asks, as judgeCall does for every call of a consumer whose facts are never free`, { todo: `the view draws the ${c} default row as allow` }, () => {
    const p = inert(c);
    try { assert.equal(defaultEffect(c), "ask"); } finally { P.removePolicy(p.id); }
});

// --- one refusal sentence, for act and for page ---

test("the page refusal and the act refusal are one sentence, differing only in what was not made", () => {
    const act = R.policyRefusal("never click", "the click");
    assert.equal(act, `Refused by the policy "never click", without asking: the click was not made. Do not retry it; the person set this rule.`);
    const page = R.policyRefusal("never add", `the call to the page tool "add"`);
    assert.equal(page.replace("never add", "never click").replace(`the call to the page tool "add"`, "the click"), act);
    // agent-host.ts builds its act sentence through the same function, so an edit to one is an edit to the other.
    assert.match(readFileSync(new URL("../src/agent/agent-host.ts", import.meta.url), "utf8"), /policyRefusal\(pol\.label, `the \$\{name\}`\)/);
});

test("the page tool's refusal names the tool as the facts hold it", async () => {
    await withPolicy({ consumer: "page", effect: "deny", source: "(c) => true", label: "no" }, async () => {
        const r = P.pageToolPolicy("h-old", facts(ORIGIN, "add", await D.pageToolDescriptor(SCHEMA)));
        assert.equal(r.text, R.policyRefusal("no", `the call to the page tool "add"`));
    });
});

// --- the cap follows the two limits it is made from ---

test("the cap is made from the description and schema limits, and a worst-case legal tool gets facts", async () => {
    const L = RC.RUN_PAYLOAD_LIMITS;
    assert.equal(D.PAGE_DESCRIPTOR_MAX_CHARS, 6 * L.toolDescriptionBytes + 2 + L.toolSchemaBytes + 64);
    // Every description byte a control character, which JSON escapes to six; a schema of exactly its byte limit.
    const description = "\u0000".repeat(L.toolDescriptionBytes);
    const parameters = { k: "a".repeat(L.toolSchemaBytes - '{"k":""}'.length) };
    assert.equal(new TextEncoder().encode(JSON.stringify(parameters)).length, L.toolSchemaBytes);
    assert.equal(RC.offerToolsError([{ name: "t", description, parameters, capabilities: [] }]), null, "it is a tool a run may hold");
    assert.match(await D.pageToolDescriptor({ name: "t", description, parameters }), hex);
});

// --- an empty store: no free tier ---

test("with no policy stored at all a page call asks, never allowed by the built-in default", async () => {
    stored = {};
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=empty");
    await R.policiesReady;
    const f = R.pageToolFacts(ORIGIN, "add", await D.pageToolDescriptor(SCHEMA), { sku: "1" });
    const j = R.judgeCall("h-x", "page", f);
    assert.notEqual(j.by, "builtin");
    assert.notEqual(j.decision, "allow");
    assert.equal(R.pageToolPolicy("h-x", f).decision, "ask");
});

