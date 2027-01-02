// redteam-stopped-call-holds.test.mjs — a stopped call's grants end at its stop, asked by the page and by the run's
// events: the stored table a worker-built run's approved exec named, the tab's grants, and a compiled view. Stop ends a turn at
// once and does not wait for the call that is running, so each row holds a call, stops its turn, lets the call on,
// and asks the page's own messages and the run's events what the stop left behind. The built worker in node:vm.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, DATA_URL, SITE } from "./ml-wire-harness.mjs";

const { loadBackground, jsonResponse, runIdOf } = createRequire(import.meta.url)("./helpers");
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const { ValueStore } = await import("../src/pointers/value-store.ts");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const ORIGIN = "https://site.example", SITE_URL = `${ORIGIN}/page`;
const TAB = 7;
const SITE_LOCAL = { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_selfapprove: [ORIGIN] };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error(`timed out waiting: ${what}`); await sleep(2); } };
const page = (tab = TAB, url = SITE_URL) => ({ tab: { id: tab, url }, url, origin: new URL(url).origin, frameId: 0, documentId: `doc-${tab}` });
const refused = (answer) => /^Refused/.test(answer?.error ?? "");
const stopTurn = async (bg, hash) => {
    void bg.send({ type: "CANCEL_RUN", payload: { runId: hash } }, EXT);
    await until(() => !bg.context.__mlRunStateForTest().controllers.includes(hash), "the turn ended");
};
const goOn = async (bg, hash) => assert.equal(await bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" }), "turn");
const WIRE_PAGE = page(SITE.id, SITE.url);
const hosted = (bg, hash, tab = SITE.id) => bg.context.__mlRunStateForTest().activeRuns.some(([t, ids]) => t === tab && ids.includes(hash));

// --- a stored table an approved exec of a worker-built run named ---

const hoistedValue = (key, columns) => ({ src: "@tool:abc1234", opts: {}, answer: { source: { kind: "pointer", label: "@tool:abc1234" }, data: { kind: "value", key, label: "@tool:abc1234", columns } } });
const asked = (key, id) => ({ type: "PYTHON_EXEC", requestId: `p-${id}`, payload: { code: 'df = ml.table("@tool:abc1234")\ndf', hoisted: [hoistedValue(key, ["a"])] } });
const EXEC_NAMED = 'document.body.remove(); const v = await ml.dereference(\'@tool:"orders"\'); return v.text';

/**
 * A worker-built run whose first cell stores a table under its token, whose approved main-world exec names that table
 * and is held in the page, stopped there and asked to go on (`resume`). While the exec is held, and again in the
 * next turn while the exec is still held, the page sends a cell whose hoisted table names the stored key.
 * @returns the page's two answers (during the exec, in the next turn), and the run's hash
 */
async function atItsStoredTable(resume) {
    const idb = new IDBFactory();
    const mine = (await new ValueStore({ idb, budgetBytes: () => 1e9 }).put(new Blob(["a\n1\n2\n"]), { format: "csv" })).key;
    let stored = false, heldExec = false, release, chat = 0, open;
    const heldPage = new Promise((r) => { release = r; }), resumed = new Promise((r) => { open = r; });
    const r = await wireRun(async () => {}, {
        idb, stopped: () => true, local: SITE_LOCAL, configExtra: { cdp: false },
        calls: [{ name: "python_exec", args: { code: "df", token: "orders" } }, { name: "exec", args: { js: EXEC_NAMED } }],
        pyAnswer: (m) => m.type !== "PY_RUN" ? { ok: true, prewarm: "started" }
            : !stored && (stored = true) ? { ok: true, stdout: "", value: null, table: { columns: ["a"], rows: [[1], [2]] }, valueKey: mine }
                : { ok: true, stdout: "", value: null },
        respond: async (c) => {
            if (!c.url.includes("/chat/completions")) return undefined;
            if (++chat === 3) { await resumed; return jsonResponse({ choices: [{ message: { content: "done" } }] }); }
            return undefined;
        },
        pageAnswer: async (msg) => { if (msg.payload?.name === "exec") { heldExec = true; return await heldPage; } return { result: "" }; },
    });
    const { bg, hash } = r;
    try {
        await until(() => heldExec, "the exec is running on the page");
        const during = plain(await bg.send(asked(mine, "during"), WIRE_PAGE));
        await stopTurn(bg, hash);
        let next;
        if (resume) {
            await goOn(bg, hash);
            await until(() => chat === 3 && hosted(bg, hash), "the next turn is on the tab, waiting for its model");
            next = plain(await bg.send(asked(mine, "next"), WIRE_PAGE));
        } else next = plain(await bg.send(asked(mine, "stopped"), WIRE_PAGE));
        open(); release({ result: "ran" });
        await sleep(50);
        return { during, next };
    } finally { open(); release({ result: "x" }); await bg.context.__mlCancelAllRunsForTest(); }
}

test("RED TEAM: the page cannot read a worker-built run's stored table by naming its key once the exec that named it was stopped, in the run's next turn", T, async () => {
    // guards: the stored reads an approved exec named end at its stop (sw-run-host.ts dropGiven: execReads)
    const { during, next } = await atItsStoredTable(true);
    assert.equal(during.error, undefined, `control: the live exec's grant reads the stored table for the page: ${JSON.stringify(during)}`);
    assert.ok(during.data?.ok, JSON.stringify(during));
    assert.ok(refused(next), `the stopped exec's stored table was read for the page in the next turn: ${JSON.stringify(next)}`);
});

test("RED TEAM: the page cannot read a worker-built run's stored table by naming its key after the exec that named it was stopped, with no next turn", T, async () => {
    // guards: the stored reads an approved exec named end at its stop (sw-run-host.ts dropGiven: execReads)
    const { during, next } = await atItsStoredTable(false);
    assert.equal(during.error, undefined, `control: the live exec's grant reads the stored table for the page: ${JSON.stringify(during)}`);
    assert.ok(during.data?.ok, JSON.stringify(during));
    assert.ok(refused(next), `the stopped exec's stored table was read for the page: ${JSON.stringify(next)}`);
});

// --- grants on the tab ---

const URL1 = "https://named.example/one.txt", URL2 = "https://named.example/two.txt";
const fetchExec = (u) => ({ name: "exec", args: { js: `document.body.remove(); await ml.fetch(${JSON.stringify(u)})` } });
const tool = (name, more = {}) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [], ...more });
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { open, wait }; };

/**
 * A worker whose tab 7 holds an approved page, for runs that page starts. Every approval card is approved.
 * @param calls the model's one tool call by task name: `{ name, args }`
 * @param onPage `(payload)`: what the page answers a call that runs there
 * @returns the worker, its run events, and `start` / `stop` / `live` / `end`
 */
function siteWorld(calls, onPage) {
    const asked = {}, w = { events: [] };
    const bg = w.bg = loadBackground({
        config: { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        siteGate: true, siteAgents: null, session: {}, openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } },
        onFetch: async (c) => {
            if (c.url === URL1 || c.url === URL2) return new Response("named text", { status: 200, headers: { "content-type": "text/plain" } });
            if (!c.url.includes("/chat/completions")) return new Response(JSON.stringify({ result: "server ran" }), { status: 200, headers: { "content-type": "application/json" } });
            const id = /task (\w+)/.exec(JSON.stringify(c.body.messages.filter((m) => m.role === "user").at(-1)))?.[1];
            const n = asked[id] = (asked[id] ?? 0) + 1, call = calls[id];
            return jsonResponse({ choices: [{ message: n === 1 && call ? { content: null, tool_calls: [{ id: `${id}0`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: "done" } }] });
        },
        onPyRun: async (m) => m.type === "PY_RUN" ? { ok: true, value: "cell ran", stdout: "" } : { ok: true, prewarm: "started" },
        onTabMessage: async (_t, m) => {
            if (m.type === "ML_DEBUG_TO_PAGE") {
                w.events.push(m.event);
                if (m.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: m.event.id, seq: m.event.seq, decision: true } }, page());
                return undefined;
            }
            const p = m.payload;
            if (m.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name) return {};
            return await onPage(p, w);
        },
    });
    w.start = (runId, task, tools) => void bg.send({ type: "START_RUN", payload: { runId, task: `task ${task}`, systemPrompt: "S", tools, model: "m", think: null, maxSteps: 4, autoApprovePython: false, autoApproveReadonly: false, surface: "off" } }, page());
    w.stop = (runId) => void bg.send({ type: "CANCEL_RUN", payload: { runId } }, page());
    w.live = (runId) => bg.context.__mlRunStateForTest().controllers.includes(runId);
    w.end = () => bg.context.__mlCancelAllRunsForTest();
    return w;
}

test("RED TEAM: the URL grant an exec call was given is dropped from the tab it was given on after the tab is replaced under a new id and the call is stopped", T, async () => {
    // guards: the grant a call was given is dropped from the tab it was given on (sw-run-host.ts grantTab, dropGiven on abort)
    const heldPage = gate(); let held = false;
    const w = siteWorld({ one: fetchExec(URL1) }, async (p) => { if (p.name === "exec") { held = true; return await heldPage.wait; } return { result: "ok" }; });
    const probe = (tab) => w.bg.send({ type: "FETCH_URL", payload: { url: URL1 } }, { ...page(), tab: { id: tab, url: SITE_URL } });
    try {
        w.start(runIdOf("r1"), "one", [tool("exec", { requiresApproval: true })]);
        await until(() => held, "the exec is running on the page");
        const during = await probe(7);
        assert.ok(!refused(during) && during.data, `control: the live call's grant answers the page: ${JSON.stringify(during)}`);
        w.bg.replaceTab(7, 70);
        await sleep(20);
        const other = await probe(70);
        assert.ok(refused(other), `control: the grant answers only on the tab it was given on: ${JSON.stringify(other)}`);
        w.stop(runIdOf("r1"));
        await until(() => !w.live(runIdOf("r1")), "the turn ended");
        const after = await probe(7), afterNew = await probe(70);
        assert.ok(refused(after), `the stopped call's grant still answers on the tab it was given on: ${JSON.stringify(after)}`);
        assert.ok(refused(afterNew), JSON.stringify(afterNew));
    } finally { heldPage.open(); await w.end(); }
});

test("RED TEAM: a stopped call's URL grant is dropped without dropping another run's grant on the same tab", T, async () => {
    // guards: a stopped call's grants end at its stop, and only its own are dropped (sw-consent.ts dropCallGrants)
    const held1 = gate(), held2 = gate(); const inPage = new Set();
    const w = siteWorld({ one: fetchExec(URL1), two: fetchExec(URL2) }, async (p) => {
        if (p.name !== "exec") return { result: "ok" };
        inPage.add(p.runId);
        return await (String(p.args?.js).includes(URL1) ? held1.wait : held2.wait);
    });
    const probe = (u) => w.bg.send({ type: "FETCH_URL", payload: { url: u } }, page());
    try {
        w.start(runIdOf("r1"), "one", [tool("exec", { requiresApproval: true })]);
        w.start(runIdOf("r2"), "two", [tool("exec", { requiresApproval: true })]);
        await until(() => inPage.size === 2, "both runs' calls are in the page");
        const [a1, a2] = [await probe(URL1), await probe(URL2)];
        assert.ok(!refused(a1) && a1.data, `control: the first live call's grant answers: ${JSON.stringify(a1)}`);
        assert.ok(!refused(a2) && a2.data, `control: the second live call's grant answers: ${JSON.stringify(a2)}`);
        w.stop(runIdOf("r1"));
        await until(() => !w.live(runIdOf("r1")), "the first turn ended");
        const after1 = await probe(URL1), kept = await probe(URL2);
        assert.ok(refused(after1), `the stopped call's grant still answers: ${JSON.stringify(after1)}`);
        assert.ok(!refused(kept) && kept.data, `the other run's grant was dropped with the stopped call's: ${JSON.stringify(kept)}`);
        w.stop(runIdOf("r2"));
        await until(() => !w.live(runIdOf("r2")), "the second turn ended");
        const after2 = await probe(URL2);
        assert.ok(refused(after2), `the second stopped call's grant still answers: ${JSON.stringify(after2)}`);
    } finally { held1.open(); held2.open(); await w.end(); }
});

// --- a view a stopped compile_view call compiled ---

test("RED TEAM: a compile_view call stopped while its view record is being checked puts no view on the run's step", T, async () => {
    // guards: a stopped call mints no view and puts none on its events (sw-run-host.ts compile_view path, record after compileView)
    let hash, stopped = false, inside = 0; const views = [];
    const { bg } = await wireRun(async () => {}, {
        calls: [{ name: "fetch_url", args: { url: DATA_URL } }, { name: "compile_view", args: { template: "({ data }) => <Text>hello</Text>", tokens: ["@tool:fetch_url"], name: "greeting" } }],
        onEvent: (e) => { hash ??= e?.id; if (e?.tool === "compile_view") views.push(...(e.views ?? [])); }, stopped: () => stopped,
        beforeModel: (n, w) => {
            if (n !== 0) return;
            const area = w.context.chrome.storage.sync, get = area.get;
            area.get = (...a) => {
                const at = String(new Error().stack);
                if (!stopped && at.includes("viewRecordOf")) { inside++; stopped = true; return stopTurn(w, hash).then(() => get.apply(area, a)); }
                return get.apply(area, a);
            };
        },
    });
    try {
        await sleep(400);
        assert.equal(inside, 1, "control: the stop landed inside viewRecordOf");
        assert.equal(views.length, 0, `the stopped compile_view call put a view on its step: ${JSON.stringify(views).slice(0, 200)}`);
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
});

// --- a stopped call's stored reads and the next turn's ---

const EXEC_NAMED_2 = 'document.body.remove(); const v2 = await ml.dereference(\'@tool:"orders"\'); return v2.text';

test("RED TEAM: a stopped exec call's late end drops none of the stored reads the run's next turn's exec named", T, async () => {
    // guards: a call's stored reads end at its stop and are cleared only while they are still that call's (sw-run-host.ts dropGiven: execReads identity)
    const idb = new IDBFactory();
    const mine = (await new ValueStore({ idb, budgetBytes: () => 1e9 }).put(new Blob(["a\n1\n2\n"]), { format: "csv" })).key;
    let stored = false, held1 = false, held2 = false, open1, open2;
    const page1 = new Promise((r) => { open1 = r; }), page2 = new Promise((r) => { open2 = r; });
    const r = await wireRun(async () => {}, {
        idb, stopped: () => true, local: SITE_LOCAL, configExtra: { cdp: false },
        calls: [{ name: "python_exec", args: { code: "df", token: "orders" } }, { name: "exec", args: { js: EXEC_NAMED } }, { name: "exec", args: { js: EXEC_NAMED_2 } }],
        pyAnswer: (m) => m.type !== "PY_RUN" ? { ok: true, prewarm: "started" }
            : !stored && (stored = true) ? { ok: true, stdout: "", value: null, table: { columns: ["a"], rows: [[1], [2]] }, valueKey: mine }
                : { ok: true, stdout: "", value: null },
        pageAnswer: async (msg) => {
            if (msg.payload?.name !== "exec") return { result: "" };
            if (String(msg.payload?.args?.js).includes("v2")) { held2 = true; return await page2; }
            held1 = true; return await page1;
        },
    });
    const { bg, hash } = r;
    const ask = async (id) => plain(await bg.send(asked(mine, id), WIRE_PAGE));
    try {
        await until(() => held1, "the first exec is running on the page");
        const during1 = await ask("during1");
        assert.equal(during1.error, undefined, `control: the live first exec's reads answer the page: ${JSON.stringify(during1)}`);
        assert.ok(during1.data?.ok, JSON.stringify(during1));
        await stopTurn(bg, hash);
        await goOn(bg, hash);
        await until(() => held2, "the next turn's exec is running on the page");
        const during2 = await ask("during2");
        assert.equal(during2.error, undefined, `control: the live second exec's reads answer the page: ${JSON.stringify(during2)}`);
        assert.ok(during2.data?.ok, JSON.stringify(during2));
        open1({ result: "ran" });
        await sleep(100);
        const kept = await ask("after1");
        assert.equal(kept.error, undefined, `the stopped exec's late end dropped the next turn's reads: ${JSON.stringify(kept)}`);
        assert.ok(kept.data?.ok, JSON.stringify(kept));
        await stopTurn(bg, hash);
        const ended = await ask("end2");
        assert.ok(refused(ended), `the stopped second exec's reads still answer the page: ${JSON.stringify(ended)}`);
    } finally { open1({ result: "x" }); open2({ result: "x" }); await bg.context.__mlCancelAllRunsForTest(); }
});
