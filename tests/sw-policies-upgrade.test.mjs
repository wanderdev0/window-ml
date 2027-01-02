// sw-policies-upgrade.test.mjs — the policy store across the build that added the `ask` answer (docs/spec/POLICIES.md,
// "A policy may also answer ask", rule 3). A FIXTURE of what the build before wrote (only allow and deny records, the
// exact shape `saveGlobals`/`saveRuns` wrote then), read by the new code, asserting what judging it gives; then an `ask`
// the new code stores is read back by a second load of the module, as a worker restart would.
import { test } from "node:test";
import assert from "node:assert/strict";

// What the previous build left in chrome.storage.local, field for field.
const OLD_STORE = {
    ml_policies_global: [
        { id: "pol-old-g1", scope: "global", consumer: "fetch", effect: "deny", source: '(c) => c.host === "blocked.example"', label: "never blocked.example", origin: "person", created: 1760000000000 },
        { id: "pol-old-g2", scope: "global", consumer: "sh", effect: "allow", source: '(c) => c.argv[0] === "ls"', label: "ls", origin: "person", created: 1760000000001 },
    ],
    ml_policies_run: {
        "h-old": [{ id: "pol-old-r1", scope: "run", consumer: "fetch", effect: "allow", source: '(c) => c.kind === "fetch" && c.url === "https://a.example/x"', label: "fetch https://a.example/x", origin: "card", created: 1760000000002 }],
    },
    ml_policies_archived: { "h-arch": { at: 1760000000003, labels: ["fetch https://b.example/"], told: true } },
    ml_policies_lapsed: { "h-old": [{ id: "pol-old-l1", scope: "run", consumer: "fetch", label: "fetch https://c.example/", cause: "removed", at: 1760000000004, source: '(c) => c.url === "https://c.example/"' }] },
};

let stored = structuredClone(OLD_STORE);
globalThis.chrome = {
    storage: { local: {
        get: async () => structuredClone(stored),
        set: async (o) => { stored = { ...stored, ...structuredClone(o) }; },
    } },
};
const { resetStateRegistry } = await import("../src/state-registry.ts");
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
const facts = (url) => P.fetchFacts(url);

// --- the old store, read by the new build ---

test("the previous build's store loads unchanged: every record, and judges exactly as it did", () => {
    assert.deepEqual(P.globalPolicies().map(({ id, effect }) => [id, effect]), [["pol-old-g1", "deny"], ["pol-old-g2", "allow"]]);
    assert.deepEqual(P.runPolicies("h-old"), OLD_STORE.ml_policies_run["h-old"]);
    assert.deepEqual(P.globalPolicies(), OLD_STORE.ml_policies_global, "no field added, none dropped");
    assert.equal(P.judgeCall("h-old", "fetch", facts("https://a.example/x")).decision, "allow");
    assert.equal(P.judgeCall("h-old", "fetch", facts("https://blocked.example/")).decision, "deny");
    assert.equal(P.judgeCall("h-old", "fetch", facts("https://a.example/y")).decision, undefined);
    assert.equal(P.judgeCall("h-old", "sh", { argv: ["ls"], effects: [{ op: "exec", res: { kind: "process" } }] }, "host-sandbox").decision, "allow");
    assert.equal(P.judgeCall("h-old", "fetch", facts("https://c.example/")).lapsed.cause, "removed", "the lapsed reasons load too");
    assert.equal(P.archivedPolicyLoss("h-arch").labels[0], "fetch https://b.example/");
});

test("none of the old records is an ask, so no call that ran before asks now", () => {
    const calls = ["https://a.example/x", "https://a.example/y", "https://blocked.example/", "https://zzz.example/"];
    for (const u of calls) assert.notEqual(P.judgeCall("h-old", "fetch", facts(u)).decision, "ask", u);
});

test("an edit of an old record keeps writing the old shape: the same fields, an effect the old build also reads", () => {
    P.editPolicy("pol-old-r1", { label: "renamed" });
    const written = stored.ml_policies_run["h-old"][0];
    assert.deepEqual(Object.keys(written).sort(), Object.keys(OLD_STORE.ml_policies_run["h-old"][0]).sort());
    assert.equal(written.effect, "allow");
});

// --- a rule that names the time, stored by a build that had no such fact: it was broken on every call there ---

test("an old rule that names the time is judged as written: an allow until its instant, a refusal at once, and one that cannot run stays broken", () => {
    const add = (source, effect = "allow") => P.addRunPolicy("h-now", { consumer: "fetch", effect, source, label: source, origin: "person" });
    const f = facts("https://t.example/");
    add('(c) => c.host === "t.example" && c.now < "2001-01-01T00:00:00Z"');
    assert.equal(P.judgeCall("h-now", "fetch", f).decision, undefined, "its time is over: it admits nothing");
    add('(c) => c.host === "t.example" && new Date(c.now).getHours() < 24');
    add('(c) => c.host === "t.example" && c.now < 9999999999999');
    const j = P.judgeCall("h-now", "fetch", f);
    assert.deepEqual([j.decision, j.broken.length], [undefined, 2], "a constructor a policy does not have, and a number");
    add('(c) => c.host === "t.example" && c.now < "2999-01-01T00:00:00Z"');
    assert.equal(P.judgeCall("h-now", "fetch", f).decision, "allow");
    P.addRunPolicy("h-now-deny", { consumer: "fetch", effect: "deny", source: "(c) => c.now.length > 0", label: "deny", origin: "person" });
    assert.equal(P.judgeCall("h-now-deny", "fetch", f).decision, "deny");
});

test("a stored rule that a build before this one showed as broken for its read of the time is judged as written, and the policies page says nothing is wrong with it", async () => {
    const row = (id, effect, source) => ({ id, scope: "global", consumer: "fetch", effect, source, label: id, origin: "person", created: 1760000000006 });
    const before = stored;
    stored = { ml_policies_global: [
        row("pol-day", "allow", '(c) => c.host === "day.example" && c.now.slice(0, 4) !== "1999"'),
        row("pol-date", "deny", '(c) => c.host === "date.example" && c.now > "2001-01-01"'),
        row("pol-ask", "ask", '(c) => c.host === "ask.example" && c.now.startsWith("2")'),
        row("pol-to", "allow", '(c) => c.host === "to.example" && c.now <= "2001-01-01T00:00:00Z"'),
    ] };
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=now");
    await R.policiesReady;
    const page = R.policyView();
    assert.deepEqual([page.broken, page.ends], [{}, { "pol-to": "2001-01-01T00:00:01Z" }], "before any call meets them");
    const verdict = (host) => { const j = R.judgeCall("h-x", "fetch", R.fetchFacts(`https://${host}/`)); return [j.decision, j.broken.length, typeof j.now]; };
    assert.deepEqual(["day.example", "date.example", "ask.example", "to.example"].map(verdict), [["allow", 0, "string"], ["deny", 0, "string"], ["ask", 0, "string"], [undefined, 0, "string"]]);
    assert.deepEqual(R.policyView().broken, {}, "and after");
    stored = before;
});

// --- a label the new check would refuse, stored by the build before it ---

test("a stored policy whose label holds a direction or invisible character still loads, lists, judges, edits and removes", async () => {
    const label = "read \u202ea.exa\u200bmple";
    const before = stored;
    stored = { ml_policies_global: [{ id: "pol-old-m", scope: "global", consumer: "fetch", effect: "allow", source: '(c) => c.host === "marked.example"', label, origin: "proposed", created: 1760000000005 }] };
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=label");
    await R.policiesReady;
    assert.equal(R.policyView().global.find((p) => p.id === "pol-old-m").label, label, "listed with its exact text");
    assert.equal(R.judgeCall("h-x", "fetch", R.fetchFacts("https://marked.example/")).decision, "allow");
    assert.equal(R.editPolicy("pol-old-m", { effect: "ask" }).label, label, "an edit of another field keeps the label");
    assert.equal(R.removePolicy("pol-old-m"), true);
    assert.equal(R.globalPolicies().some((p) => p.id === "pol-old-m"), false);
    stored = before;
});

// --- an ask the new build stores, read by a restart ---

test("an ask the new build stores survives its own reload, global and run", async () => {
    const g = P.addGlobalPolicy({ consumer: "fetch", effect: "ask", source: '(c) => c.host === "asked.example"', label: "ask about asked.example" });
    P.addRunPolicy("h-new", { consumer: "sh", effect: "ask", source: '(c) => c.argv[0] === "rm"', label: "ask on rm", origin: "proposed" });
    assert.equal(stored.ml_policies_global.find((p) => p.id === g.id).effect, "ask", "written as ask");
    // A second load of the module over what was written: a worker restart.
    resetStateRegistry();   // the module declares its state once per load; a restart is a fresh registry
    const R = await import("../src/sw/sw-policies.ts?reload=1");
    await R.policiesReady;
    assert.ok(R.globalPolicies().some((p) => p.id === g.id && p.effect === "ask"), "the global ask is read back");
    assert.equal(R.runPolicies("h-new")[0].effect, "ask", "and the run's");
    assert.equal(R.judgeCall("h-x", "fetch", R.fetchFacts("https://asked.example/")).decision, "ask");
    assert.equal(R.judgeCall("h-new", "sh", { argv: ["rm", "x"], effects: [] }, "host-sandbox").by.label, "ask on rm");
    assert.equal(R.judgeCall("h-old", "fetch", R.fetchFacts("https://a.example/x")).decision, "allow", "the old records are still there");
});

test("a record with an effect nobody defined is still dropped, never read as an ask", async () => {
    stored.ml_policies_global.push({ id: "pol-junk", scope: "global", consumer: "fetch", effect: "prompt", source: "(c) => true", label: "junk", origin: "person", created: 1 });
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=2");
    await R.policiesReady;
    assert.ok(!R.globalPolicies().some((p) => p.id === "pol-junk"));
});

// --- a stored broken deny, from before a broken deny asked (ruling 108) ---

test("a deny a person saved with a typo'd field, which the build before ignored and the free tier ran past, now asks", async () => {
    // As the store holds it: a well-formed record whose source reads a field no call has.
    const typo = { id: "pol-typo-deny", scope: "global", consumer: "sh", effect: "deny", source: "(c) => c.argvv[0] === \"cat\"", label: "never cat", origin: "person", created: 1760000000005 };
    stored.ml_policies_global.push(typo);
    resetStateRegistry();
    const R = await import("../src/sw/sw-policies.ts?reload=3");
    await R.policiesReady;
    const cat = { kind: "sh", argv: ["cat", "notes.txt"], program: "cat", effects: [{ op: "read", res: { kind: "fs", inRoot: true, path: "/r/notes.txt" } }] };
    const j = R.judgeCall("h-x", "sh", cat, "host-sandbox");
    assert.equal(j.decision, "ask", "it was allow/builtin: the free tier ran the call the refusal was written for");
    assert.equal(R.askWhyOf(j).cause, "broken-policy");
    assert.equal(R.askWhyOf(j).policy, "never cat");
    assert.deepEqual(R.globalPolicies().find((p) => p.id === typo.id), typo, "the record is read unchanged");
    // It breaks on every call of its consumer, so it cannot say which calls it meant: every free sh call asks.
    assert.equal(R.judgeCall("h-x", "sh", { ...cat, argv: ["ls"] }, "host-sandbox").decision, "ask");
});

// --- a stored policy whose text holds a string escape ---

test("a stored policy holding a string escape gives JavaScript's answer, and one with an unreadable escape is broken", async () => {
    const before = stored;
    const rec = (id, effect, source) => ({ id, scope: "global", consumer: "fetch", effect, source, label: id, origin: "person", created: 1760000000006 });
    const old = [
        rec("pol-esc-allow", "allow", String.raw`(c) => c.host.endsWith(".example") && c.host !== "\u0061.example"`),
        rec("pol-esc-deny", "deny", String.raw`(c) => c.host === "\x62.test"`),
    ];
    const load = async (records, tag) => {
        stored = { ml_policies_global: structuredClone(records) };
        resetStateRegistry();
        const R = await import(`../src/sw/sw-policies.ts?reload=${tag}`);
        await R.policiesReady;
        assert.deepEqual(R.globalPolicies(), records, "the records are read unchanged");
        return (url) => R.judgeCall("h-x", "fetch", R.fetchFacts(url)).decision;
    };
    const judge = await load(old, "escape");
    assert.equal(judge("https://a.example/"), undefined, "the host the text excludes is not allowed");
    assert.equal(judge("https://b.example/"), "allow");
    assert.equal(judge("https://b.test/"), "deny");
    // Broken: an allow is no opinion, a deny asks.
    assert.equal((await load([rec("pol-oct-allow", "allow", String.raw`(c) => c.host !== "\1"`)], "octal-allow"))("https://a.example/"), undefined);
    assert.equal((await load([rec("pol-oct-deny", "deny", String.raw`(c) => c.host === "\1"`)], "octal-deny"))("https://a.example/"), "ask");
    assert.equal((await load([rec("pol-half-allow", "allow", String.raw`(c) => c.host !== "\u12"`)], "half-allow"))("https://a.example/"), undefined);
    assert.equal((await load([rec("pol-half-deny", "deny", String.raw`(c) => c.host === "\u12"`)], "half-deny"))("https://a.example/"), "ask");
    stored = before;
});

// --- a stored policy whose source the reader does not read ---

test("a stored policy the reader refuses is broken: an allow frees nothing, a deny asks and its card says why; one it reads judges as JavaScript does", async () => {
    const before = stored;
    const rec = (id, effect, source) => ({ id, scope: "global", consumer: "fetch", effect, source, label: `rule ${id}`, origin: "person", created: 1760000000007 });
    let n = 0;
    const load = async (record) => {
        stored = { ml_policies_global: [structuredClone(record)] };
        resetStateRegistry();
        const R = await import(`../src/sw/sw-policies.ts?reload=reader-${n++}`);
        await R.policiesReady;
        assert.deepEqual(R.globalPolicies(), [record], "the record is read unchanged");
        return { R, judged: R.judgeCall("h-x", "fetch", R.fetchFacts("https://a.example/")) };
    };
    const PARSE = "its source does not parse", VALUE = "it returned something that is not true or false";
    const refused = [
        ["return-line", "(c) => { return\n true; }", VALUE],
        ["return-comment-line", "(c) => { return /*\n*/ true; }", VALUE],
        ["arrow-line", "(c)\n => true", PARSE],
        ["two-values", '(c) => { return c.host === "a.example" true; }', PARSE],
        ["two-statements", "(c) => { let a = 1 let b = 2; return true; }", PARSE],
        ["let-twice", "(c) => { let a = 1; let a = 2; return true; }", PARSE],
        ["leading-zero", "(c) => c.host.length > 00", undefined],
        ["html-comment", "(c) => { const b = 1;\n--> c\n return b === 1; }", undefined],
        ["block-var", "(c) => { var ok = true; if (c.host === 'a.example') { var ok = false } return ok }", undefined],
        ["nested-read", "(c) => { const ok = true; { const f = () => ok; const v = f(); const ok = false; return v } }", undefined],
        ["own-constructor", "(c) => { const Map = (x) => x; return new Map([[1, 2]]).size === 1 }", undefined],
        ["using", "(c) => { for (using x of [null]) {} return true }", undefined],
        ["let-then-function", "let a = 1; function when(c) { return a === 1; }", undefined],
    ];
    for (const [id, source, phrase] of refused) {
        const allow = await load(rec(id, "allow", source));
        assert.equal(allow.judged.decision, undefined, `${id}: a broken allow frees nothing`);
        assert.ok(allow.R.policyView().broken[id], `${id}: Settings marks the row broken`);
        const deny = await load(rec(id, "deny", source));
        assert.equal(deny.judged.decision, "ask", `${id}: a broken deny asks`);
        const why = deny.R.askWhyOf(deny.judged);
        assert.equal(why.policyId, id, `${id}: the card opens this policy`);
        assert.ok(why.line.startsWith(`Asking because the policy "rule ${id}" is broken: `), why.line);
        if (phrase) assert.ok(why.line.includes(`is broken: ${phrase}.`), `${id}: ${why.line}`);
    }
    // Read as JavaScript reads them, so they judge and are not marked.
    const declared = await load(rec("declared", "allow", 'const hosts = ["a.example"]; function when(c) { return hosts.includes(c.host); }'));
    assert.equal(declared.judged.decision, "allow");
    assert.deepEqual(declared.R.policyView().broken, {});
    const line = await load(rec("step-line", "allow", "(c) => { let a = 1; let b = 2; a\n++b\n return b === 3 && a === 1; }"));
    assert.equal(line.judged.decision, "allow");
    assert.deepEqual(line.R.policyView().broken, {});
    const not = await load(rec("step-line-not", "allow", "(c) => { let a = 1; let b = 2; a\n++b\n return a === 2; }"));
    assert.equal(not.judged.decision, undefined);
    assert.deepEqual(not.R.policyView().broken, {});
    stored = before;
});
