// ml-dynamic-wire.test.mjs — `ml.dynamicTools` from code (src/sw/sw-ml-dynamic.ts; docs/spec/FUNCTION_SURFACE.md, "Page
// and server tools as `ml.dynamicTools`"): who has the member, the run's own set before any card, the card the top-level
// call shows, what is sent and what comes back, and where the ask is refused.
//
// The worker's modules under a mocked `chrome` and a mocked `fetch`. The run's server tools are built as a run the worker
// starts builds them (`buildServerTools` on the worker's own `ml`) and registered as its local tools, so a call performs
// through the real `executeServerTool`. What a hostile page or value must not get from it is the red-team session's file.

import { test } from "node:test";
import assert from "node:assert/strict";

/** The stored settings `chrome.storage.sync` answers over the defaults: the server, and the switch a row sets. */
const SYNC = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" };
/** A value the person registered as a secret (sw-secret-registry.ts). */
const SECRET = "hunter2-correct-horse";
const LOCAL = { ml_secret_registry: [{ name: "DB_PASS", value: SECRET }] };
/** Set by a row to make the stored settings, where the config's secrets are read from, fail. */
let settingsUnreadable = false;
/** What listens for stored changes: a row that covers a tab tells them. */
const storageListeners = [];
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p = "") => `chrome-extension://test/${p}`, sendMessage: async () => undefined },
    offscreen: { hasDocument: async () => true, createDocument: async () => {}, Reason: { WORKERS: "WORKERS" } },
    webRequest: { onHeadersReceived: { addListener() {} } },
    webNavigation: { getFrame: async () => ({ documentId: "doc-7", url: "https://site.example/report" }) },
    storage: {
        local: {
            get: async (k) => {
                if (k == null) return { ...LOCAL };
                if (typeof k === "string") return k in LOCAL ? { [k]: LOCAL[k] } : {};
                if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in LOCAL).map((x) => [x, LOCAL[x]]));
                return Object.fromEntries(Object.entries(k ?? {}).map(([x, d]) => [x, x in LOCAL ? LOCAL[x] : d]));
            },
            set: async () => {}, remove: async () => {},
        },
        sync: { get: async (d) => { if (settingsUnreadable) throw new Error("the settings cannot be read"); return { ...(d ?? {}), ...SYNC }; }, set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: (f) => storageListeners.push(f) },
    },
};

/** The bundles the server lists: `srv1` the run is given, `srv2` the key reaches but the run is not given. */
const BUNDLES = [
    { id: "srv1", name: "Search", description: "", functions: [
        { name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" }, n: { type: "number" } } } },
        { name: "lookup", description: "Look up.", parameters: { type: "object", properties: { id: { type: "string" } } } },
    ] },
    { id: "web.tools", name: "Web tools", description: "", functions: [
        { name: "get-page", description: "Get.", parameters: { type: "object", properties: { url: { type: "string" } } } },
    ] },
    { id: "srv2", name: "Mail", description: "", functions: [
        { name: "send", description: "Send.", parameters: { type: "object", properties: { to: { type: "string" } } } },
    ] },
];
/** Every execute request the worker made: its URL and its parsed body. */
const executed = [];
/** What the server's function answers, by bundle id; a function returns `{ result }`. */
let answer = () => ({ result: "R" });
globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    const m = /\/api\/v1\/tools\/id\/([^/]+)\/execute$/.exec(url);
    if (m) {
        const body = JSON.parse(String(init?.body ?? "null"));
        executed.push({ bundle: decodeURIComponent(m[1]), body });
        return new Response(JSON.stringify({ tool_id: decodeURIComponent(m[1]), name: body.name, ...answer(body) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not here", { status: 404, headers: { "content-type": "text/plain" } });
};

const { dynamicToolCall, dynamicMemberFor, DYNAMIC_MEMBER, SERVER_ASK_KIND } = await import("../src/sw/sw-ml-dynamic.ts");
const { onMlCall } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, stepAsks, MAX_ASKS_PER_STEP, LIMIT_REFUSED } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval, pendingGrants } = await import("../src/sw/sw-consent.ts");
const { runControllers, turnByRun, workerRunsStarting, bgRuns, hydratePersistedRuns, pageToolsOf } = await import("../src/sw/sw-runs.ts");
const { registerLocalTools, dropLocalTools } = await import("../src/sw/sw-local-tools.ts");
const { buildServerTools } = await import("../src/tools/builtin-tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");
const { serverCardLines } = await import("../src/tools/server-ask.ts");
const { sessionFakeForms } = await import("../src/sw/sw-fake-key.ts");
const { fakeValue } = await import("../src/secret-fake.ts");
const { pageToolCall, hostPageTools } = await import("../src/sw/page-tool-route.ts");
const { answerCuts } = await import("../src/sw/page-tool-text.ts");
const { UI_OUT_CAP } = await import("../src/contract/contract-chat.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");

const SEQ = 4;
const TAB = "https://site.example/report";
const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
let n = 0;

/**
 * A run the worker built, given `given` of {@link BUNDLES}' ids, its server tools registered as the worker registers
 * them, with asks hosted. `running` false plays a step that is no longer running (detached code). `built`: whether the
 * worker assembled it with the function surface on, as its first turn's payload holds it; null, a turn whose payload
 * this worker never saw (a restart: the run's record is the restored snapshot). `ctx(over)` is a caller as the wire
 * member builds it.
 */
function run({ given = ["srv1", "web.tools"], running = true, built = true } = {}) {
    const runId = `dyn-run-${++n}`;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    turnByRun.set(runId, () => ({ origin: {}, ...(built === null ? {} : { payload: { runId, tools: [], builtBy: "worker", ...(built ? { functionSurface: true } : {}) } }) }));
    workerRunsStarting.add(runId);
    registerLocalTools(runId, buildServerTools(workerMl(TAB), BUNDLES, given, []), { model: null, driverSees: false, visionModel: null });
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 1, running: () => running, waitMs: 5000 });
    const charged = [];
    const ctx = (over = {}) => ({ runId, step: { seq: SEQ }, charge: (c) => charged.push(c), ...over });
    const close = () => { unhost(); ctl.abort(); runControllers.delete(runId); turnByRun.delete(runId); workerRunsStarting.delete(runId); bgRuns.delete(runId); delete LOCAL[`ml_bgrun_${runId}`]; dropLocalTools(runId); };
    return { runId, ctx, charged, close };
}

/** Answer the next card this run raises: `approved`, or declined. Throws when none comes. */
async function answerCard(runId, approved) {
    for (let i = 0; i < 400; i++) {
        const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${runId}:`));
        if (k) return resolveApproval(k, { approved, source: "user" });
        await tick(5);
    }
    throw new Error("no card was raised");
}
/** The asks this run has raised on its step. */
const asks = (runId) => stepAsks(runId, SEQ) ?? [];
/** Call and capture the WireError as `{ code, message }`. */
const outcome = (p) => p.then((value) => ({ value }), (e) => ({ code: e.code, message: e.message }));
/** The top-level tool a run given `bundles` is offered for `bundle`/`fn`, built afresh: the card the model's own call shows. */
const topLevel = (bundle, fn) => buildServerTools(workerMl(TAB), BUNDLES, [bundle], []).find((t) => t.remote.toolId === bundle && t.remote.fn === fn);
/** One wire call from a client, answered. */
const wire = (client, runId, call, args) => new Promise((res) => onMlCall({ type: "ML_CALL", client: client.handle, run: runId, seq: 1, call, args }, OFFSCREEN, res));
/** The answer a full client of a worker-built run gets for `dynamicTools` with the switch off: today's Absent sentence,
 *  naming only the members that client has (the same text the facade row in ml-facade.test.mjs hands a real CPython cell). */
const OFF_ANSWER = { seq: 1, error: { code: "Absent", message: "ml.dynamicTools is not available here: this code has ml.getModel, ml.config, ml.models, ml.capabilities, ml.ps, ml.serverTools, ml.range, ml.info, ml.schema, ml.settings, ml.table, ml.fetch, ml.sh.run, ml.sh.read, ml.sh.put" } };
/** A full client of `runId` opened by step {@link SEQ}. */
const fullClient = (runId, realm = "full") => openWireClient({ from: { kind: "offscreen" }, run: runId, realm, step: { seq: SEQ, local: { step: 1, seq: SEQ } } });

// --- who has the member: the switch, the realm, and a run the worker built ---

test("switch off: dynamicTools over the wire is Absent, and the members an Absent names are exactly those of a client with no such member", async () => {
    const r = run();
    const c = fullClient(r.runId);
    try {
        SYNC.functionSurface = false;
        const off = await wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "x" }]);
        const other = await wire(c, r.runId, "noSuchMember", []);
        assert.deepEqual(off, OFF_ANSWER, "today's Absent sentence, word for word, naming nothing new");
        assert.equal(off.error.message.replace(/^ml\.dynamicTools /, "ml.noSuchMember "), other.error.message, "the same sentence as any unknown member");
        assert.ok(!off.error.message.includes("ml.dynamicTools,") && !/ml\.dynamicTools$/.test(off.error.message), `the list does not name it: ${off.error.message}`);
        SYNC.functionSurface = true;
        const on = await wire(c, r.runId, "noSuchMember", []);
        assert.match(on.error.message, /ml\.dynamicTools\b/, "with the switch on, the same client has it");
        assert.equal(executed.length, 0);
        assert.equal(asks(r.runId).length, 0, "no card either way");
    } finally { delete SYNC.functionSurface; c.close(); r.close(); }
});

test("switch on: a read-only client, a client of a run the worker did not build and a client with no run have no dynamicTools", async () => {
    SYNC.functionSurface = true;
    const r = run();
    const ro = fullClient(r.runId, "readonly");
    const other = openWireClient({ from: { kind: "offscreen" }, run: "not-a-worker-run", realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    try {
        assert.equal((await wire(ro, r.runId, DYNAMIC_MEMBER, ["srv1", "search", {}])).error?.code, "Absent");
        assert.equal((await wire(other, "not-a-worker-run", DYNAMIC_MEMBER, ["srv1", "search", {}])).error?.code, "Absent");
        assert.equal(dynamicMemberFor({ run: null, realm: "full", budget: { left: 1 } }, () => {}), undefined);
        assert.equal(asks(r.runId).length, 0);
    } finally { delete SYNC.functionSurface; ro.close(); other.close(); r.close(); }
});

test("the facade's second dot stays refused on the wire: a dotted member name is Absent, never a call of the bundle's function", async () => {
    SYNC.functionSurface = true;
    const r = run();
    const c = fullClient(r.runId);
    try {
        for (const call of ["dynamicTools.srv1", "dynamicTools.srv1.search", "dynamicTools.srv1__search"]) {
            const a = await wire(c, r.runId, call, [{ q: "x" }]);
            assert.equal(a.error?.code, "Absent", `${call}: ${JSON.stringify(a)}`);
        }
        assert.equal(executed.length, 0);
        assert.equal(asks(r.runId).length, 0);
    } finally { delete SYNC.functionSurface; c.close(); r.close(); }
});

test("a run in flight when the switch goes off: its next call gets the off answer, with no card and nothing sent", async () => {
    const r = run();
    const c = fullClient(r.runId);
    try {
        SYNC.functionSurface = true;
        const p = wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "x" }]);
        await answerCard(r.runId, true);
        assert.equal((await p).value, "R", "the call before the switch went off ran");
        SYNC.functionSurface = false;
        assert.deepEqual(await wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "y" }]), OFF_ANSWER);
        assert.equal(asks(r.runId).length, 1, "no card for the call after");
        assert.equal(executed.length, 1, "and nothing more was sent");
    } finally { delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
});

// --- the switch as the run was assembled: turning it on never adds the member to a run already built (coordinator, 2026-12-18) ---

test("a run built with the switch off, then switched on (the person approved change_setting): still the off answer, with no card and nothing sent", async () => {
    const r = run({ built: false });
    const c = fullClient(r.runId);
    try {
        SYNC.functionSurface = true;
        assert.deepEqual(await wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "x" }]), OFF_ANSWER);
        assert.equal(asks(r.runId).length, 0);
        assert.equal(executed.length, 0);
    } finally { delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
});

test("a run built with the switch on, switched off and on again: present again, since it was assembled on and is on at the call", async () => {
    const r = run();
    const c = fullClient(r.runId);
    try {
        SYNC.functionSurface = false;
        assert.deepEqual(await wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "x" }]), OFF_ANSWER);
        SYNC.functionSurface = true;
        const p = wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "y" }]);
        await answerCard(r.runId, true);
        assert.equal((await p).value, "R");
        assert.deepEqual(executed.map((e) => e.body.arguments), [{ q: "y" }]);
    } finally { delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
});

/** A run restored by a worker restart from a stored snapshot whose payload carries `fields`, with the switch on now; its
 *  card, if one is raised, approved. */
async function restoredCall(fields) {
    const r = run({ built: null });
    const c = fullClient(r.runId);
    LOCAL[`ml_bgrun_${r.runId}`] = { p: { runId: r.runId, task: "t", tools: [], builtBy: "worker", ...fields }, tabId: -1, messages: [], version: "", ts: Date.now() };
    try {
        await hydratePersistedRuns();
        assert.ok(bgRuns.has(r.runId), "the snapshot was restored");
        SYNC.functionSurface = true;
        let done = false;
        const p = wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "x" }]).finally(() => { done = true; });
        while (!done) {
            const [k] = [...pendingApprovals.keys()].filter((x) => x.startsWith(`${r.runId}:`));
            if (k) resolveApproval(k, { approved: true, source: "user" });
            await tick(5);
        }
        return { out: await p, asked: asks(r.runId).length, sent: executed.length };
    } finally { delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
}

test("after a worker restart the restored record decides: assembled on, the member answers; the live setting alone never gives it", async () => {
    const on = await restoredCall({ functionSurface: true });
    assert.equal(on.out.value, "R");
    assert.equal(on.sent, 1);
});

test("UPGRADE: a record stored before the field existed, and one whose field is not true, read as off after a restart", async () => {
    for (const fields of [{}, { functionSurface: "true" }, { functionSurface: 1 }]) {
        const got = await restoredCall(fields);
        assert.deepEqual(got.out, OFF_ANSWER, JSON.stringify(fields));
        assert.equal(got.asked, 0, JSON.stringify(fields));
        assert.equal(got.sent, 0, JSON.stringify(fields));
    }
});

// --- the run's own set, enforced in the worker before any card ---

test("a bundle the key reaches but the run was not given, an unlisted function, `load` and a display name are refused with no card and no request", async () => {
    const r = run();
    try {
        const shapes = [["srv2", "send"], ["srv1", "delete"], ["nope", "search"], ["load", "srv1"], ["srv1", "load"], ["dynamicTools", "load"], ["srv1", "srv1__search"], ["Search", "search"], ["web_tools", "get-page"]];
        for (const [b, f] of shapes) {
            const a = await outcome(dynamicToolCall(r.ctx(), [b, f, { to: "x" }]));
            assert.equal(a.code, "Denied", `${b}.${f}: ${JSON.stringify(a)}`);
            assert.ok(a.message.includes("is not one of this run's tools"), a.message);
        }
        assert.equal(asks(r.runId).length, 0, "no card for any of them");
        assert.equal(executed.length, 0, "and nothing was sent");
    } finally { r.close(); }
});

test("a bundle and a function given by their ids, not their display names, are the run's: an id with a dot and a dash reaches its card", async () => {
    const r = run();
    try {
        const p = outcome(dynamicToolCall(r.ctx(), ["web.tools", "get-page", { url: "https://a.example/" }]));
        await answerCard(r.runId, false);
        assert.equal((await p).code, "Denied");
        assert.deepEqual(asks(r.runId).map((a) => [a.kind, a.facts.bundle, a.facts.fn]), [[SERVER_ASK_KIND, "web.tools", "get-page"]]);
    } finally { r.close(); }
});

// --- every sentence a call can get, word for word (each read only by code that wrote ml.dynamicTools first) ---

test("the sentences: a non-string bundle or function, arguments that are not one object, a tool with no card, and a tool that failed", async () => {
    const r = run();
    const { registerLocalTools: reg } = await import("../src/sw/sw-local-tools.ts");
    try {
        assert.deepEqual(await outcome(dynamicToolCall(r.ctx(), [1, "search", {}])), { code: "BadRequest", message: "ml.dynamicTools takes a bundle id and a function name, as ml.dynamicTools.<bundle>.<fn>(args)" });
        assert.deepEqual(await outcome(dynamicToolCall(r.ctx(), ["srv1", null, {}])), { code: "BadRequest", message: "ml.dynamicTools takes a bundle id and a function name, as ml.dynamicTools.<bundle>.<fn>(args)" });
        for (const bad of ["q", [1], 3])
            assert.deepEqual(await outcome(dynamicToolCall(r.ctx(), ["srv1", "search", bad])), { code: "BadRequest", message: "ml.dynamicTools: a function takes its arguments as one object of named values" }, JSON.stringify(bad));
        assert.deepEqual(await outcome(dynamicToolCall(r.ctx(), ["srv2", "send", {}])), { code: "Denied", message: 'ml.dynamicTools: "srv2.send" is not one of this run\'s tools' });
        // A remote tool with no render: none the factory builds, so this one is made by hand.
        reg(r.runId, [{ name: "bare__fn", description: "", parameters: {}, requiresApproval: true, capabilities: [], remote: { via: "openwebui", toolId: "bare", fn: "fn" }, run: () => "x" }], { model: null, driverSees: false, visionModel: null });
        assert.deepEqual(await outcome(dynamicToolCall(r.ctx(), ["bare", "fn", {}])), { code: "Failed", message: 'ml.dynamicTools: "bare.fn" has no card to ask with' });
        assert.equal(asks(r.runId).length, 0, "none of them asked");
    } finally { r.close(); }
    const t = run();
    answer = () => ({ error: "quota exceeded" });
    try {
        const p = outcome(dynamicToolCall(t.ctx(), ["srv1", "search", { q: "x" }]));
        await answerCard(t.runId, true);
        assert.deepEqual(await p, { code: "Failed", message: 'ml.dynamicTools: "srv1.search": quota exceeded' });
    } finally { answer = () => ({ result: "R" }); executed.length = 0; t.close(); }
});

// --- the card: the top-level call's own, for the arguments the worker received ---

test("the card is the top-level call's render, byte for byte, over every given function and every order of its arguments", async () => {
    const shapes = [
        ["srv1", "search", [{ q: "cats", n: 3 }, { n: 3, q: "cats" }, {}, { q: "" }, { q: "a, b=c" }]],
        ["srv1", "lookup", [{ id: "42" }, { id: { nested: [1, "x"] } }]],
        ["web.tools", "get-page", [{ url: "https://a.example/?q=1&r=2" }]],
    ];
    for (const [bundle, fn, argSets] of shapes) {
        for (const args of argSets) {
            const r = run();
            try {
                const p = outcome(dynamicToolCall(r.ctx(), [bundle, fn, args]));
                await answerCard(r.runId, false);
                await p;
                const [ask] = asks(r.runId);
                const top = topLevel(bundle, fn).render({}, args);
                assert.deepEqual(ask.facts.card, top, `${bundle}.${fn}(${JSON.stringify(args)})`);
                assert.equal(JSON.stringify(ask.facts.args), JSON.stringify(args), "the arguments as the worker received them, in their order");
                const lines = serverCardLines(ask.facts);
                assert.equal(lines[0].value, [top.verb, top.input, top.target].join(" "), "the card says the top-level sentence");
                assert.equal(lines[1].value, top.note);
            } finally { r.close(); }
        }
    }
});

test("allowed, exactly the arguments the card showed are sent, to the bundle and function it named, and the answer is the tool's text", async () => {
    const r = run();
    try {
        const args = { q: "dogs", n: 2 };
        const p = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", args]));
        await answerCard(r.runId, true);
        const a = await p;
        assert.equal(a.value, "R", JSON.stringify(a));
        assert.equal(executed.length, 1);
        assert.deepEqual(executed[0], { bundle: "srv1", body: { name: "search", arguments: args, stream: true } });
        // Key order too (deepEqual ignores it): the card, what was sent and what the code passed, as one string each.
        assert.equal(JSON.stringify(asks(r.runId)[0].facts.args), JSON.stringify(args), "the card shows the code's arguments in its order");
        assert.equal(JSON.stringify(executed[0].body.arguments), JSON.stringify(args), "and exactly those are sent");
        assert.deepEqual(r.charged, [1], "the answer is charged to the code's budget");
    } finally { executed.length = 0; r.close(); }
});

test("declined, nothing is sent; and every call asks again: an allowed call leaves no grant behind, on the run or on any tab", async () => {
    const r = run();
    try {
        const d = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "x" }]));
        await answerCard(r.runId, false);
        assert.equal((await d).code, "Denied");
        assert.match((await d).message, /was declined$/);
        assert.equal(executed.length, 0, "a declined call sends nothing");
        for (let i = 0; i < 2; i++) {
            const p = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "x" }]));
            await answerCard(r.runId, true);
            assert.equal((await p).value, "R");
        }
        assert.equal(asks(r.runId).length, 3, "the same call asked each time");
        assert.equal(executed.length, 2);
        // Absolute, not a before/after difference: nothing in this file mints a tab grant, so any one is this member's.
        assert.deepEqual([...pendingGrants.values()].flatMap((m) => [...m.values()].flatMap((g) => [...g.serverTools])), [], "no tab grant was minted");
    } finally { executed.length = 0; r.close(); }
});

test("a call's asks count toward the step's limit: past it the call is refused with the limit's sentence, with no card and nothing sent", async () => {
    const r = run();
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP; i++) {
            const p = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: String(i) }]));
            await answerCard(r.runId, false);
            await p;
        }
        assert.equal(asks(r.runId).length, MAX_ASKS_PER_STEP);
        const a = await outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "one more" }]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.ok(a.message.endsWith(`not approved (${LIMIT_REFUSED})`), a.message);
        assert.equal(asks(r.runId).length, MAX_ASKS_PER_STEP, "no card past the limit");
        assert.equal(executed.length, 0);
    } finally { r.close(); }
});

// --- the span: what an allowed call did, on its ask, for the step's card and both exports (the ml.sh precedent) ---

test("an allowed call's ask carries its span once it ran: its time and its answer's length, or the tool's error; a declined call's carries none", async () => {
    const r = run();
    try {
        const ok = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "x" }]));
        await answerCard(r.runId, true);
        await ok;
        answer = () => ({ error: "quota exceeded" });
        const bad = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "y" }]));
        await answerCard(r.runId, true);
        await bad;
        const no = outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "z" }]));
        await answerCard(r.runId, false);
        await no;
        const [a, b, c] = asks(r.runId);
        assert.deepEqual(Object.keys(a.outcome.server).sort(), ["chars", "ms"]);
        assert.equal(a.outcome.server.chars, 1);
        assert.ok(Number.isInteger(a.outcome.server.ms) && a.outcome.server.ms >= 0);
        assert.deepEqual(Object.keys(b.outcome.server).sort(), ["error", "ms"]);
        assert.equal(b.outcome.server.error, "quota exceeded");
        assert.equal(c.state, "denied");
        assert.equal(c.outcome, undefined, "a call that never ran has no span");
    } finally { answer = () => ({ result: "R" }); executed.length = 0; r.close(); }
});

// --- where no ask can be raised: no step, and a step no longer running (detached code) ---

test("code with no step to ask on is refused, never asked, and nothing is sent", async () => {
    const r = run();
    try {
        const a = await outcome(dynamicToolCall(r.ctx({ step: undefined }), ["srv1", "search", { q: "x" }]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.match(a.message, /no step to ask on/);
        assert.equal(asks(r.runId).length, 0);
        assert.equal(executed.length, 0);
    } finally { r.close(); }
});

test("detached code (its step no longer running) is refused with the ask path's own sentence, with no card and nothing sent", async () => {
    const r = run({ running: false });
    try {
        const a = await outcome(dynamicToolCall(r.ctx(), ["srv1", "search", { q: "x" }]));
        assert.equal(a.code, "Denied", JSON.stringify(a));
        assert.ok(a.message.endsWith("not approved (no step of this run is running under that seq)"), a.message);
        assert.equal(asks(r.runId).length, 0);
        assert.equal(executed.length, 0);
    } finally { r.close(); }
});

// --- secrets: a fake goes out as the code holds it; the answer comes back faked ---

test("arguments holding the session's fake are sent as the fake, never swapped back for the value", async () => {
    SYNC.functionSurface = true;
    const r = run();
    const c = fullClient(r.runId);
    try {
        const forms = await sessionFakeForms(r.runId);
        const fake = fakeValue(SECRET, forms, true);
        assert.notEqual(fake, SECRET);
        const p = wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: `pass=${fake}` }]);
        await answerCard(r.runId, true);
        const a = await p;
        assert.equal(a.value, "R", JSON.stringify(a));
        assert.equal(executed[0].body.arguments.q, `pass=${fake}`);
        assert.ok(!JSON.stringify(executed).includes(SECRET), "the value never left");
    } finally { delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
});

test("an answer holding a registered value reaches code as the session's fake through the wire member", async () => {
    SYNC.functionSurface = true;
    const r = run();
    const c = fullClient(r.runId);
    answer = () => ({ result: `user=admin pass=${SECRET}` });
    try {
        const p = wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "creds" }]);
        await answerCard(r.runId, true);
        const a = await p;
        assert.ok(!JSON.stringify(a).includes(SECRET), `the registered value does not cross: ${JSON.stringify(a)}`);
        assert.match(a.value, new RegExp(`^user=admin pass=RDCT[A-Za-z0-9]{${SECRET.length - 4}}$`), "the session's fake, its length, in its place");
    } finally { answer = () => ({ result: "R" }); delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
});

test("an answer that is JSON text is masked per string literal: it parses to the session's fake", async () => {
    SYNC.functionSurface = true;
    const r = run();
    const c = fullClient(r.runId);
    const spelled = Array.from(SECRET, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    answer = () => ({ result: `{"pass":"${spelled}"}` });
    try {
        const p = wire(c, r.runId, DYNAMIC_MEMBER, ["srv1", "search", { q: "creds" }]);
        await answerCard(r.runId, true);
        const a = await p;
        assert.deepEqual(JSON.parse(a.value), { pass: fakeValue(SECRET, await sessionFakeForms(r.runId), true) });
    } finally { answer = () => ({ result: "R" }); delete SYNC.functionSurface; executed.length = 0; c.close(); r.close(); }
});

// --- a page tool's answer, to the caller of pageToolCall: what a covered tab gets, what is charged, what is told when it cannot be checked ---

/**
 * A run holding one page tool `buy` on tab 7, whose site is approved until `close`, its sends answered by `answer`: the caller's recorded charges and cuts,
 * and `call`, which allows the card and gives the code's outcome.
 */
function pageRun(answer) {
    const r = run();
    Object.assign(LOCAL, { ml_site_schema: 2, ml_site_always: ["https://site.example"] });
    turnByRun.set(r.runId, () => ({ origin: {}, payload: { runId: r.runId, tools: [], builtBy: "worker", pageTools: { origin: "https://site.example", offerId: "offer-1", tools: [{ name: "buy", description: "d", parameters: { type: "object", properties: {} }, capabilities: [] }] } } }));
    const unhost = hostPageTools(r.runId, { tabId: () => 7, storeDrop() {}, send: async () => answer() });
    const cuts = answerCuts();
    const call = async () => {
        const p = outcome(pageToolCall(r.ctx({ cuts, stopped: () => false }), "buy", {}));
        await answerCard(r.runId, true);
        return p;
    };
    return { runId: r.runId, call, charged: r.charged, cuts, close: () => { unhost(); r.close(); delete LOCAL.ml_site_schema; delete LOCAL.ml_site_always; } };
}

test("a page tool's answer is charged once to the code's budget, at the length of the text the code gets", async () => {
    const raw = `${SECRET} ${"x".repeat(UI_OUT_CAP + 500)}`;
    const p = pageRun(() => ({ result: raw }));
    try {
        const a = await p.call();
        assert.ok(a.value?.includes("[REDACTED:DB_PASS]"), JSON.stringify(a).slice(0, 300));
        assert.notEqual(a.value.length, raw.length, "control: the text the code gets is not the page's own length");
        assert.deepEqual(p.charged, [a.value.length]);
    } finally { p.close(); }
});

test("a page tool's long answer, while the secrets cannot be read, is that failure's sentence alone: no cut line and no count", async () => {
    const p = pageRun(() => { settingsUnreadable = true; return { result: "x".repeat(UI_OUT_CAP + 500) }; });
    try {
        const a = await p.call();
        assert.equal(a.value, "Error: the tool failed (its message could not be checked).", JSON.stringify(a).slice(0, 300));
        assert.equal(p.cuts.text(), "", "a count was told for a text the code never got");
    } finally { settingsUnreadable = false; p.close(); }
});

/** Privacy mode over `tabs`, as the worker hears a change of it. */
const coverTabs = (tabs) => { for (const f of storageListeners) f({ privacyMode: { newValue: { all: false, tabs, urls: {}, pending: [] } } }, "local"); };

test("a send that answers from a tab covered since it left is refused by the call itself, and the run keeps its page tools", async () => {
    // The worker's own send drops such an answer too (delegate-send.ts), so only a send that hands it over reaches this check.
    const p = pageRun(() => { coverTabs([7]); return { result: "ANSWER-FROM-A-COVERED-TAB" }; });
    try {
        assert.deepEqual(await p.call(), { code: "Denied", message: PRIVACY_REFUSAL });
        coverTabs([]);
        assert.deepEqual(p.charged, [], "the covered answer was charged");
        assert.ok(pageToolsOf(p.runId), "the refusal dropped the run's page tools");
    } finally { coverTabs([]); p.close(); }
});
