// stopped-call-gates.test.mjs — a call that was stopped puts up no approval card: the gates in sw-asks.ts, an answer on either
// side of a Stop, and every place the source opens a gate.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { parse } from "acorn";
import { transformSync } from "esbuild";
import { wireRun } from "./ml-wire-harness.mjs";
import { stopAtWait, quietStores, lateYes, sleep } from "./stop-at-waits.mjs";

const { jsonResponse, loadBackground, runIdOf } = createRequire(import.meta.url)("./helpers");
const PAGE_RUN = runIdOf("pagerun-sets");

globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostAsks, hostTaskAsks, raiseAsk, moveStepAsks } = await import("../src/sw/sw-asks.ts");
const { detachTask } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals } = await import("../src/sw/sw-consent.ts");
const { ensureRunState, grantRunFetch, grantRunOrigin, runGrantSets } = await import("../src/sw/worker-tools.ts");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const gatesOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`)).length;

// --- a yes before the Stop, and after it ---

/** One click whose card gets `order` in one turn of the event loop: what its step says of the approval, in order, and whether it ran. */
async function answeredAt(order) {
    const w = stopAtWait(0);
    let worker, end = false, ran = 0;
    const run = wireRun(async () => { ran++; }, { local: { ml_site_always: ["https://site.example"] }, calls: [{ name: "click", args: { selector: "#a" } }], holdGates: () => true,
        beforeModel: async (n, bg) => { if (!worker) { worker = bg; w.on(bg); w.arm(); } },
        pageAnswer: async ({ payload: q }) => { if (!q?.renderOnly && !q?.precheck && !q?.readonlyTry && !q?.finish) ran++; return { result: "" }; }, stopped: () => end });
    for (let i = 0; i < 400 && !w.seen.cards.length; i++) await sleep(5);
    const [card] = w.seen.cards;
    assert.ok(card, "the card is drawn");
    for (const what of order) if (what === "yes") lateYes(worker, card, { persist: false }); else void worker.send({ type: "CANCEL_RUN", payload: { runId: card.id } }, { ...EXT });
    await sleep(20);
    await quietStores(worker);
    const says = w.seen.events.filter((e) => e.kind === "agent-step" && e.seq === card.seq && e.approval).map((e) => e.approval);
    end = true;
    await worker.context.__mlCancelAllRunsForTest();
    await run;
    return { says: [...new Set(says)], ran };
}

// A call that answered in the turn of its Stop has its answer on its step: stopped-call-turn.test.mjs.
test("a yes given before the Stop is recorded and its call, not begun, is cancelled; one given after it is only a cancel", T, async () => {
    const [yes, before, after] = await Promise.all([answeredAt(["yes"]), answeredAt(["yes", "stop"]), answeredAt(["stop", "yes"])]);
    assert.deepEqual([yes.says, yes.ran], [["user"], 1], "control: a yes with no Stop");
    assert.deepEqual([before.says, before.ran], [["user", "cancelled"], 0], "the yes came first");
    assert.deepEqual([after.says, after.ran], [["cancelled"], 0], "the Stop came first");
});

const OTHER = "https://other.example/data.json";
/** Each call whose yes grants something: its arguments, whether the yes is the card's "remember", and the policies the person's answer stores. */
const GIVES = {
    "a fetch": { call: ["fetch_url", { url: OTHER }] },
    "a fetch with cookies": { call: ["fetch_url", { url: OTHER, credentials: true }] },
    "a navigate": { call: ["navigate", { url: "https://other.example/" }] },
    "a script, remembered": { call: ["exec", { js: `document.title = "x"; await ml.fetch("${OTHER}")` }], persist: true, stores: [`fetch ${OTHER}`] },
    "a proposed policy": { call: ["propose_policy", { effect: "allow", when: '(c) => c.host === "other.example" && !c.credentials', label: "Read other.example" }], stores: ["Read other.example"] },
};

/** One call whose card gets a yes and then a Stop in one turn of the event loop, then the same call in the run's next turn, whose card is left open. */
async function sameCallAfterStop({ call: [name, args], persist = false }) {
    const w = stopAtWait(0), sent = [];
    let worker, end = false, ran = 0;
    const run = wireRun(async () => { ran++; }, { local: { ml_site_always: ["https://site.example"] }, calls: [{ name, args }, { name, args }], holdGates: () => true,
        respond: (c) => { if (String(c.url).startsWith("https://other.example")) { sent.push(c.url); return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); } },
        beforeModel: async (n, bg) => { if (!worker) { worker = bg; w.on(bg); w.arm(); } },
        pageAnswer: async ({ payload: q }) => { if (!q?.renderOnly && !q?.precheck && !q?.readonlyTry && !q?.finish) ran++; return { result: "" }; }, stopped: () => end });
    const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await sleep(5); };
    const live = () => worker.context.__mlRunStateForTest().controllers.includes(w.seen.cards[0].id);
    const state = async (id) => (await worker.send({ type: "DUMP_RUN_STATE", payload: { run: w.seen.cards[0].id } }, { ...EXT })).data.entries.find((e) => e.id === id)?.value;
    try {
        await until(() => w.seen.cards.length);
        const [card] = w.seen.cards;
        assert.ok(card, "the card is drawn");
        lateYes(worker, card, { persist });
        void worker.send({ type: "CANCEL_RUN", payload: { runId: card.id } }, { ...EXT });
        await sleep(20);
        await quietStores(worker);
        await until(() => !live());
        const tab = [];
        for (const id of ["grants.fetch", "grants.credentialedFetch", "grants.askedFetch", "grants.call"]) if (await state(id) !== undefined) tab.push(id);
        const stored = ((await state("policies.run")) ?? []).map((q) => q.label);
        assert.equal(await worker.context.__mlUserRunActionForTest(card.id, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => w.seen.cards.length > 1 || !live());
        return { tab, stored, asks: w.seen.cards.length, ran, sent: sent.length };
    } finally {
        end = true;
        await worker?.context.__mlCancelAllRunsForTest();
        await run;
    }
}

// guards: a stopped call's grants end at its stop.
for (const [what, gives] of Object.entries(GIVES)) test(`${what}: a yes and then a Stop leaves its call no grant, and the same call asks again; a policy the person stored stays`, T, async () => {
    assert.deepEqual(await sameCallAfterStop(gives), { tab: [], stored: gives.stores ?? [], asks: 2, ran: 0, sent: 0 });
});

/** One fetch that gets a yes and runs, a Stop during the turn's next model step, then the same fetch in the run's next turn. */
async function sameFetchAfterItRan() {
    const w = stopAtWait(0), sent = [], call = { name: "fetch_url", args: { url: OTHER } };
    let worker, end = false, atStop;
    // The second answer is the one the Stop comes before, so its call is never made.
    const run = wireRun(async () => {}, { local: { ml_site_always: ["https://site.example"] }, calls: [call, call, call], holdGates: () => true,
        respond: (c) => { if (c.url === OTHER) { sent.push(c.url); return new Response("{}", { status: 200, headers: { "content-type": "application/json" } }); } },
        beforeModel: async (n, bg) => {
            if (!worker) { worker = bg; w.on(bg); w.arm(); }
            if (n !== 1) return;
            atStop = sent.length;
            void bg.send({ type: "CANCEL_RUN", payload: { runId: w.seen.cards[0].id } }, { ...EXT });
            await sleep(5);
        }, stopped: () => end });
    const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await sleep(5); };
    const live = () => worker.context.__mlRunStateForTest().controllers.includes(w.seen.cards[0].id);
    try {
        await until(() => w.seen.cards.length);
        const [card] = w.seen.cards;
        assert.ok(card, "the card is drawn");
        lateYes(worker, card, { persist: false });
        await until(() => atStop !== undefined && !live());
        await quietStores(worker);
        assert.equal(await worker.context.__mlUserRunActionForTest(card.id, "send", { text: "go on", surface: "hud" }), "turn");
        await until(() => w.seen.cards.length > 1 || !live());
        return { atStop, asks: w.seen.cards.length, sent: sent.length };
    } finally {
        end = true;
        await worker?.context.__mlCancelAllRunsForTest();
        await run;
    }
}

test("a fetch that ran on its yes keeps its grant when its turn is stopped later: the same fetch in the next turn runs with no card", T, async () => {
    assert.deepEqual(await sameFetchAfterItRan(), { atStop: 1, asks: 1, sent: 2 });
});

// A fetch with cookies asks whatever is still granted, so its row above cannot see this one left behind.
test("each grant a yes gives a run, a fetch with cookies among them, is in the sets its Stop takes back from", () => {
    const url = "https://other.example/data.json";
    for (const [what, give] of Object.entries({
        "a fetch": (id) => grantRunFetch(id, url, false),
        "a fetch with cookies": (id) => grantRunFetch(id, url, true),
        "a navigate": (id) => grantRunOrigin(id, "https://other.example"),
    })) {
        const runId = `sets-${what}`, held = () => runGrantSets(runId).reduce((n, set) => n + set.size, 0);
        ensureRunState(runId, 1, () => "https://site.example/");
        assert.equal(held(), 0, `control: ${what}, before the yes`);
        assert.equal(give(runId), true);
        // guards: a stopped call's grants end at its stop.
        assert.equal(held(), 1, what);
        for (const set of runGrantSets(runId)) set.clear();
        assert.equal(held(), 0, `${what}, taken back`);
    }
});

/** The grants the tab of a run its PAGE built holds, by id, after its fetch got a yes, and a Stop in the same turn of the event loop when `stop`. */
async function tabGrantsOfPageRun({ credentials = false, ask = false, stop }) {
    const runId = PAGE_RUN, w = stopAtWait(0), tab = { id: 7, url: "https://site.example/", title: "Site" };
    let ended = false, began = 0;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        openTabs: [tab],
        local: { ml_site_always: ["https://site.example"], ...(ask ? { ml_policies_global: [{ id: "p-ask", scope: "global", consumer: "fetch", effect: "ask", source: '(c) => c.host === "other.example"', label: "ask", origin: "person", created: 1 }] } : {}) },
        onFetch: (c) => jsonResponse(c.url.includes("/chat/completions") ? { choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "fetch_url", arguments: JSON.stringify({ url: OTHER, credentials }) } }] } }] } : {}),
        // The page's fetch never answers, so nothing spends the grant while it is read.
        onTabMessage: (_t, msg) => { if (msg.type !== "RUN_TOOL_IN_PAGE" || msg.payload.renderOnly || msg.payload.finish || msg.payload.precheck) return { result: "" }; began++; return new Promise(() => {}); },
    });
    w.on(bg);
    const tools = [{ name: "fetch_url", description: "Fetch a URL.", parameters: { type: "object", properties: { url: { type: "string" } } }, requiresApproval: true, capabilities: [] }];
    void bg.send({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "s", tools, model: "m", think: null, maxSteps: 5, surface: "off",
        rebuild: { toolNames: ["fetch_url"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } },
    { url: tab.url, origin: "https://site.example", frameId: 0, tab }).then(() => { ended = true; });
    const until = async (ok) => { for (let i = 0; i < 400 && !ok(); i++) await sleep(5); };
    try {
        await until(() => w.seen.cards.length);
        assert.ok(w.seen.cards[0], "the card is drawn");
        lateYes(bg, w.seen.cards[0], { persist: false });
        if (stop) void bg.send({ type: "CANCEL_RUN", payload: { runId } }, { ...EXT });
        await until(() => (stop ? ended : began));
        const { entries } = (await bg.send({ type: "DUMP_RUN_STATE", payload: { run: w.seen.cards[0].id } }, { ...EXT })).data;
        return { held: [...entries].map((e) => e.id).filter((id) => ["grants.fetch", "grants.credentialedFetch", "grants.askedFetch"].includes(id)), began };
    } finally {
        await bg.context.__mlCancelAllRunsForTest();
    }
}

for (const [what, call, id] of [
    ["a fetch", {}, "grants.fetch"],
    ["a fetch with cookies", { credentials: true }, "grants.credentialedFetch"],
    ["a fetch an ask policy raised", { ask: true }, "grants.askedFetch"],
]) test(`${what} of a run its page built: a yes and then a Stop leaves the tab no grant`, T, async () => {
    const [yes, stopped] = await Promise.all([tabGrantsOfPageRun({ ...call, stop: false }), tabGrantsOfPageRun({ ...call, stop: true })]);
    assert.deepEqual(yes, { held: [id], began: 1 }, "control: a yes with no Stop");
    // guards: a stopped call's grants end at its stop.
    assert.deepEqual(stopped, { held: [], began: 0 });
});

/** What `grants.turn` holds in the turn of a yes, with a Stop right after it when `stop`: the origins and sheets the turn may use without asking. */
async function turnGrantsOf([name, args], stop) {
    const w = stopAtWait(0);
    let worker, end = false;
    const run = wireRun(async () => {}, { local: { ml_site_always: ["https://site.example"] }, calls: [{ name, args }], holdGates: () => true,
        beforeModel: async (n, bg) => { if (!worker) { worker = bg; w.on(bg); w.arm(); } }, pageAnswer: async () => ({ result: "" }), stopped: () => end });
    try {
        for (let i = 0; i < 400 && !w.seen.cards.length; i++) await sleep(5);
        const [card] = w.seen.cards;
        assert.ok(card, "the card is drawn");
        lateYes(worker, card, { persist: false });
        if (stop) void worker.send({ type: "CANCEL_RUN", payload: { runId: card.id } }, { ...EXT });
        const { entries } = (await worker.send({ type: "DUMP_RUN_STATE", payload: { run: card.id } }, { ...EXT })).data;
        const held = [...entries].find((e) => e.id === "grants.turn")?.value;
        return held && { origins: [...held.origins], sheets: [...held.sheets] };
    } finally {
        end = true;
        await worker?.context.__mlCancelAllRunsForTest();
        await run;
    }
}

for (const [what, call, gave] of [
    ["a navigate", ["navigate", { url: "https://other.example/" }], { origins: ["https://site.example", "https://other.example"], sheets: [] }],
    ["a cell that reads a sheet", ["python_exec", { code: 'return ml.table("https://docs.google.com/spreadsheets/d/ABC/edit")' }], { origins: ["https://site.example"], sheets: ["ABC"] }],
]) test(`${what}: a yes and then a Stop leaves the turn no grant`, T, async () => {
    const [yes, stopped] = await Promise.all([turnGrantsOf(call, false), turnGrantsOf(call, true)]);
    assert.deepEqual(yes, gave, "control: a yes with no Stop");
    // guards: a stopped call's grants end at its stop.
    assert.deepEqual(stopped, { origins: ["https://site.example"], sheets: [] });
});

// --- an ask raised from inside a running step ---

test("an ask of a run that was stopped opens no gate and is shown nowhere", async () => {
    for (const stop of [false, true]) {
        const ctl = new AbortController(), emitted = [], runId = `kept-${stop}`;
        let release;
        const kept = new Promise((r) => { release = r; });
        const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, stepOf: () => 1, running: () => true, emit: (seq, asks) => emitted.push(asks), keep: async (v) => { await kept; return v; } });
        const o = raiseAsk(runId, 1, { kind: "sh", facts: { argv: ["ls"] } });
        await sleep(5);
        if (stop) ctl.abort();
        release();
        await sleep(20);
        // guards: a call that was stopped puts up no approval card.
        assert.deepEqual([gatesOf(runId), emitted.length], stop ? [0, 0] : [1, 1], stop ? "stopped" : "control: with no Stop the ask waits and is shown");
        unhost();
        assert.equal((await o).allowed, false);
    }
});

test("an ask its task cannot take waits on its step again, and on nothing when its call was stopped", async () => {
    for (const stop of [false, true]) {
        const ctl = new AbortController(), runId = `put-back-${stop}`, seq = 4;
        const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: seq,
            exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        let asked = 0;
        const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, stepOf: () => 1, running: () => true, emit: () => {} });
        const unhostTasks = hostTaskAsks({ runId, routing: "ui", emit: () => { asked++; if (stop) ctl.abort(); throw new Error("the task's surface failed"); } });
        const o = raiseAsk(runId, seq, { kind: "sh", facts: { argv: ["ls"] } });
        assert.equal(gatesOf(runId), 1, "control: the ask waits on its step");
        assert.equal(moveStepAsks(runId, seq, id), 0, "the task does not take it");
        assert.equal(asked, 1, "control: the task's surface was asked");
        // guards: a call that was stopped puts up no approval card.
        assert.equal(gatesOf(runId), stop ? 0 : 1, stop ? "stopped" : "control: with no Stop it waits again");
        unhost(); unhostTasks();
        assert.equal((await o).allowed, false);
        for (const k of [...pendingApprovals.keys()]) if (k.startsWith(`${runId}:`)) pendingApprovals.delete(k);
    }
});

// --- the places a gate is opened ---

const SRC = path.join(import.meta.dirname, "../src");
/** Each use of the gates' map in the source, as `[file, use]`: the method called on it, `spread`, or `other` for any use that hands it on. */
function gateUses() {
    const uses = [];
    for (const f of fs.readdirSync(SRC, { recursive: true })) {
        if (!/\.tsx?$/.test(f) || /\.gen\.ts$/.test(f)) continue;
        const text = fs.readFileSync(path.join(SRC, f), "utf8");
        if (!/\bpendingApprovals\b/.test(text)) continue;
        const { code } = transformSync(text, { loader: f.endsWith("x") ? "tsx" : "ts", jsx: "automatic", target: "esnext" });
        const visit = (n, up) => {
            if (n.type === "Identifier" && n.name === "pendingApprovals") { const u = useOf(n, up); if (u) uses.push([f, u]); }
            for (const v of Object.values(n)) for (const c of [v].flat()) if (typeof c?.type === "string") visit(c, [n, ...up]);
        };
        visit(parse(code, { ecmaVersion: "latest", sourceType: "module" }), []);
    }
    return uses;
}
/** How one mention uses the map; undefined for a session row's count of the same name, a plain import or export, or the declaration. */
function useOf(n, [p, call]) {
    if (p.type === "MemberExpression" && p.property === n && !p.computed) return;
    if (p.type === "Property" && p.key === n && !p.computed && !p.shorthand) return;
    if (p.type === "VariableDeclarator" && p.id === n) return;
    if (p.type === "ImportSpecifier" && p.local.name === n.name || p.type === "ExportSpecifier" && p.exported.name === n.name) return;
    if (p.type === "SpreadElement") return "spread";
    if (p.type === "MemberExpression" && !p.computed && (["size", "listeners"].includes(p.property.name) || call.type === "CallExpression" && call.callee === p)) return p.property.name;
    return "other";
}

// pin: a helper that itself calls `.set(` on the map and is then called from a new place is not seen here: the scan counts the calls in the source, not who reaches them.
test("a gate is opened only at the places these rows cover, by the map's own name", () => {
    const uses = gateUses(), at = {};
    for (const [f, u] of uses) if (u === "set") at[f] = (at[f] ?? 0) + 1;
    // A new one needs its stop read right before it, and a row. In sw-asks.ts: an ask, one its task could not take, a detached task's
    // (which outlives the turn and ends with its task: task-ask-ends.test.mjs).
    assert.deepEqual(at, { "sw/sw-run-host.ts": 1, "sw/sw-asks.ts": 3 });
    assert.deepEqual(uses.filter(([, u]) => u === "other"), [], "the map is never given another name or handed on");
});
