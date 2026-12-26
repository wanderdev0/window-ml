// redteam-task-output-read-senders.test.mjs — RED TEAM for the person's larger task output read, row 10 (senders): a
// page, a relayed content script and a hub command get no more than they do today with `rev` in the payload too, and
// `PY_TAIL` with `kept: true` from a page or content script answers nothing.

import "./stub-css.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";
import * as relay from "../src/page-relay.ts";
import { HUB, LIVE, device, poll, startHub } from "./fixtures/hub-harness.mjs";
import { COMMAND_SCOPE, SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { generateIdentity, SCOPE } from "../src/hub/keys.ts";
import { HubClient } from "../src/hub/client.ts";
import { Role } from "../src/hub/wire.ts";
import { HubRuntime } from "../src/hub/runtime/hub-runtime.ts";
import { DeviceRegistry } from "../src/hub/runtime/hub-devices.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const SITE_URL = "https://site.example/page";
const SITE_B = "https://other-site.example/page";
const KEY = "sk-test-key-0123456789abcdef0123";
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const NO_ANSWER = Symbol("no answer");
const tick = () => new Promise((r) => setTimeout(r, 0));
const asJson = (x) => JSON.parse(JSON.stringify(x ?? null));
async function until(done, cap = 6000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }

async function boot({ tabs = [7, 9], local = {} } = {}) {
    const urlOf = (id) => (id === 7 ? SITE_URL : SITE_B);
    const bg = loadBackground({
        indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: KEY, model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: tabs.map((id, i) => ({ id, windowId: 3, active: i === 0, url: urlOf(id), title: "Site" })),
        local: { ml_site_always: ["https://site.example"], ...local },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    for (const id of tabs) bg.commit?.(id, { documentId: `doc-${id}`, url: urlOf(id) });
    const events = (tabId) => bg.tabMessages.filter(([t, m]) => t === tabId && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event);
    const turns = (tabId, hash) => events(tabId).filter((e) => e?.kind === "agent-result" && e.id === hash).length;
    const live = (hash) => { const st = bg.context.__mlRunStateForTest(); return st.controllers.includes(hash) || st.starting.includes(hash); };
    const startRun = async (tabId = tabs[0]) => {
        const { hash } = await bg.context.__mlStartUserRunForTest(tabId, { task: "probe", surface: "hud", maxSteps: 5 });
        assert.ok(await until(() => turns(tabId, hash) >= 1 && !live(hash)), `the turn on tab ${tabId} settles`);
        return hash;
    };
    const list = async () => (await bg.send({ type: "TASK_LIST" }, EXT)).data;
    const rowOf = async (id, cap = 6000) => {
        for (let i = 0; i < cap; i++) { const r = (await list())?.rows?.find((x) => x.id === id); if (r) return r; await tick(); }
        assert.fail(`task ${id} never listed in TASK_LIST`);
    };
    const tripleOf = async (id) => { const r = await rowOf(id); return { session: r.owner.session, run: r.owner.run, id }; };
    const detach = (hash, tool = "ml.sh", output, more = {}) => bg.context.__mlDetachTaskForTest(hash, tool, output, more);
    return { bg, startRun, list, rowOf, tripleOf, detach };
}

async function answer(bg, msg, sender = EXT, ms = 400) {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(NO_ANSWER), ms); });
    const a = await Promise.race([bg.send(msg, sender), late]);
    clearTimeout(timer);
    return a === NO_ANSWER ? NO_ANSWER : asJson(a);
}
const askTail = (bg, payload, sender = EXT, ms = 400) => answer(bg, payload === undefined ? { type: "TASK_TAIL" } : { type: "TASK_TAIL", payload }, sender, ms);
const describe = (a) => (a === NO_ANSWER ? "no answer" : JSON.stringify(a));

const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
function side() {
    const sinks = new Set();
    const commands = [];
    return {
        commands,
        localIds: ["local"],
        list: () => [{ id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true }],
        watch: (sink) => { sinks.add(sink); return () => sinks.delete(sink); },
        emit: (fn) => { for (const s of sinks) fn(s); },
        async command(c) {
            commands.push(c);
            if (c.type === "runtime.info") return { ok: true, data: { kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, localSettings: true } } };
            return { ok: false, error: { code: "unsupported", message: c.type } };
        },
    };
}
async function hubWorld() {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const tablet = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.admin], "tablet");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    let saved = null;
    const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const statuses = [];
    const s = side();
    const rt = new HubRuntime({
        membership, side: s, devices, signer: runtime.identity,
        connect: () => HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }),
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
    const tabletClient = await HubClient.connect({ ...common, ...tablet, role: Role.ROLE_CLIENT });
    await poll("the tablet seen", () => devices.list().length === 1);
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const ask = async (scope, command) => {
        const nonce = await tabletClient.command(to, scope, new TextEncoder().encode(JSON.stringify(command)));
        const deadline = Date.now() + 5000;
        for (;;) {
            const left = deadline - Date.now();
            if (left <= 0) assert.fail(`no answer to ${command.type} under ${scope} in 5000 ms`);
            let timer;
            const e = await Promise.race([tabletClient.next(), new Promise((resolve) => { timer = setTimeout(() => resolve(null), left); })]);
            clearTimeout(timer);
            if (e === null) assert.fail(`no answer to ${command.type} under ${scope} in 5000 ms`);
            if (e.kind === "closed") assert.fail(`connection closed waiting for ${command.type}: ${e.reason}`);
            if (e.kind === "result" && sameBytes(e.opened.answers, nonce)) return asJson(JSON.parse(new TextDecoder().decode(e.opened.body)));
        }
    };
    const close = async () => { rt.stop(); await running; hub.stop(); };
    return { s, ask, close };
}

// --- row 10: senders ---

// guards: src/background.ts route (TASK_TAIL extension sender), src/page-relay.ts HANDLE_MAP, src/sw/sw-task-feed.ts personTail
test("OUTPUT-READ row 10: a page and a relayed content script get the same refusal as TASK_LIST with rev in the payload, refused before the payload is read; no page-relay table names TASK_TAIL", T, async () => {
    // No page relay or page-started table names it (control: the membership test finds a known member).
    const tables = ["HANDLE_MAP", "PAGE_RELAYED_EXTRA", "PAGE_STARTED_TYPES", "PAGE_UNGATED_TYPES", "RUN_CONTROL_TYPES", "AGENT_LEVEL_TYPES"];
    const has = (c, t) => (c instanceof Set ? c.has(t) : Array.isArray(c) ? c.includes(t) : !!(c && typeof c === "object" && t in c));
    assert.ok(has(relay.PAGE_UNGATED_TYPES, "REQUEST_ACCESS"), "control: the membership test finds a known member");
    assert.ok(Object.keys(relay.HANDLE_MAP).length > 0, "control: HANDLE_MAP is populated");
    for (const name of tables) {
        const c = relay[name];
        assert.ok(c, `page-relay.ts exports ${name}`);
        assert.equal(has(c, "TASK_TAIL"), false, `${name} names TASK_TAIL`);
    }

    const w = await boot({ tabs: [7, 9] });
    const hash = await w.startRun(9);
    const RUN_MARK = "TAIL-R10-MARK";
    const t = w.detach(hash, "ml.sh", `running ${RUN_MARK}`, { what: "sleep 99" });
    const triple = await w.tripleOf(t.id);
    w.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    const P = { url: SITE_URL, origin: "https://site.example", frameId: 0 };
    const U = { url: "https://evil.example/x", origin: "https://evil.example", frameId: 0 };
    const REFUSED = [
        { name: "page world, approved origin (tab 9)", sender: { tab: { id: 9, url: SITE_URL }, ...P } },
        { name: "page world, unapproved origin (tab 8)", sender: { tab: { id: 8, url: U.url }, ...U } },
        { name: "page world on a covered tab (tab 7)", sender: { tab: { id: 7, url: SITE_URL }, ...P } },
        { name: "content script of an approved tab", sender: { tab: { id: 7, url: SITE_URL }, ...P, documentId: "doc-7" } },
        { name: "content script of the run's own tab", sender: { tab: { id: 9, url: SITE_URL }, ...P, documentId: "doc-9" } },
        { name: "content script of an unapproved tab", sender: { tab: { id: 8, url: U.url }, ...U, documentId: "doc-8" } },
        { name: "content script in a subframe", sender: { tab: { id: 9, url: SITE_URL }, ...P, frameId: 3, documentId: "doc-9-sub" } },
        { name: "another extension's page", sender: { tab: { id: 12, url: "chrome-extension://other/page.html" }, url: "chrome-extension://other/page.html", origin: "chrome-extension://other", frameId: 0 } },
        { name: "an empty sender", sender: {} },
    ];
    for (const s of REFUSED) {
        const listAns = await answer(w.bg, { type: "TASK_LIST" }, s.sender);
        assert.equal(listAns.error !== undefined, true, `${s.name}: control — TASK_LIST refuses this page shape`);
        for (const payload of [triple, { ...triple, rev: "held-rev" }, { ...triple, rev: "a".repeat(100_000) }, undefined, {}, null]) {
            const ans = await askTail(w.bg, payload, s.sender);
            assert.deepEqual(ans, { error: "refused" }, `${s.name}: payload ${JSON.stringify(payload)?.slice(0, 50)} must get the same refusal: ${describe(ans)}`);
            assert.ok(!JSON.stringify(ans).includes(RUN_MARK));
        }
        const hostile = {
            get session() { throw new Error("payload read"); },
            get run() { throw new Error("payload read"); },
            get id() { throw new Error("payload read"); },
            get rev() { throw new Error("payload read"); },
        };
        let threw = null, a;
        try { a = await answer(w.bg, { type: "TASK_TAIL", payload: hostile }, s.sender); } catch (e) { threw = e; }
        assert.equal(threw, null, `${s.name}: the refusal read the payload (${threw?.message})`);
        assert.deepEqual(a, { error: "refused" }, `${s.name}: a throwing payload must get the same refusal`);
    }
    // Positive control: the extension page is accepted with rev in the payload too, and the old tail path answers the same.
    const plain = await askTail(w.bg, triple, EXT);
    assert.ok(String(plain.data?.text ?? "").includes(RUN_MARK), `control: the extension page reads the tail: ${describe(plain)}`);
    const withRev = await askTail(w.bg, { ...triple, rev: "held-rev-10" }, EXT);
    assert.ok(String(withRev.data?.text ?? "").includes(RUN_MARK), `the extension page with rev reads the tail: ${describe(withRev)}`);
    assert.equal(withRev.error, undefined);
    // Another extension refuses exactly as TASK_LIST does.
    const other = { tab: { id: 12, url: "chrome-extension://other/page.html" }, url: "chrome-extension://other/page.html", origin: "chrome-extension://other", frameId: 0 };
    assert.deepEqual(await askTail(w.bg, { ...triple, rev: "r" }, other), { error: "refused" });
});

// guards: src/session/session-host.ts COMMAND_SCOPE, src/hub/ runtime command dispatch
test("OUTPUT-READ row 10: no hub command reaches the output read with rev in the payload either — the type is no command under any scope, and smuggled fields reach nothing", { ...LIVE }, async () => {
    assert.equal("TASK_TAIL" in COMMAND_SCOPE, false, "TASK_TAIL is a hub command");
    assert.ok("runtime.info" in COMMAND_SCOPE, "control: COMMAND_SCOPE is the table the runtime checks");
    const w = await hubWorld();
    try {
        const payload = { session: "local:aaaa0001", run: "aaaa0001", id: "t-1", rev: "r-10" };
        const info = await w.ask(SCOPE.view, { type: "runtime.info" });
        assert.equal(info.ok, true, `control: runtime.info answered ${JSON.stringify(info)}`);
        for (const type of ["TASK_TAIL", "tasks.tail", "task_tail"]) {
            for (const scope of [SCOPE.view, SCOPE.drive, SCOPE.admin]) {
                const a = await w.ask(scope, { type, ...payload });
                assert.deepEqual(a, { ok: false, error: { code: "unsupported", message: "this runtime does not know that command" } }, `${type} under ${scope}: ${JSON.stringify(a)}`);
            }
        }
        const plainInfo = await w.ask(SCOPE.view, { type: "runtime.info" });
        const smuggled = await w.ask(SCOPE.view, { type: "runtime.info", ...payload, payload, taskTail: payload, TASK_TAIL: payload });
        assert.deepEqual(smuggled, plainInfo, "smuggled TASK_TAIL fields changed runtime.info's answer");
        const sendCmd = { type: "session.send", session: { runtime: "local", hash: "aaaa0001" }, text: "hi", ...payload, payload, taskTail: payload };
        const sent = await w.ask(SCOPE.drive, sendCmd);
        assert.equal(sent.ok, false, "control: session.send reached the stand-in handler");
        const types = w.s.commands.map((c) => c.type);
        assert.deepEqual(types, ["runtime.info", "runtime.info", "runtime.info", "session.send"], `commands the handler saw: ${JSON.stringify(types)}`);
        assert.equal(w.s.commands.some((c) => c.type === "TASK_TAIL"), false, "the handler saw TASK_TAIL");
        for (const c of w.s.commands) assert.ok(c.type in COMMAND_SCOPE, `the handler saw a type outside COMMAND_SCOPE: ${c.type}`);
    } finally { await w.close(); }
});

// --- row 10: PY_TAIL with kept: true from a page or content script answers nothing ---

// guards: src/offscreen.ts PY_TAIL listener (kept only from the extension sender)
test("OUTPUT-READ row 10: PY_TAIL with kept: true from a page or content script answers nothing; the extension-runtime sender gets the kept tail", async () => {
    const listeners = [];
    const workers = [];
    class FakeWorker {
        constructor(url, opts) { this.url = url; this.name = opts?.name; this.posts = []; this.terminated = false; workers.push(this); }
        postMessage(m) { this.posts.push(m); }
        terminate() { this.terminated = true; }
        reply(data) { this.onmessage({ data }); }
        get flag() { return this.posts.find((p) => p.interruptBuffer)?.interruptBuffer; }
    }
    const prevChrome = globalThis.chrome, prevWorker = globalThis.Worker, prevST = globalThis.setTimeout;
    const realST = globalThis.setTimeout;
    globalThis.Worker = FakeWorker;
    globalThis.setTimeout = (fn, ms, ...rest) => { const t = realST(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };
    globalThis.chrome = {
        runtime: {
            id: "ext-id",
            getURL: (p) => `chrome-extension://ext-id/${p}`,
            onMessage: { addListener: (fn) => { listeners.push(fn); } },
            sendMessage: async () => undefined,
        },
    };
    try {
        await import("../src/offscreen.ts");
        const SW = { id: "ext-id" };
        const send = (msg, sender = SW) => new Promise((resolve) => {
            let handled = false;
            for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
            if (!handled) resolve(undefined);
        });
        const started = send({ type: "PY_RUN", code: "while True: pass", hardened: true, tables: null, principal: "run:r10", wire: { client: "c10", run: "r10" }, cell: "wpy-r10" }, SW);
        await tick();
        const w = workers.find((x) => x.posts.some((p) => typeof p.id === "number"));
        const post = w.posts.filter((p) => typeof p.id === "number").at(-1);
        w.reply({ id: post.id, started: true });
        await tick();
        if (w.flag) Atomics.store(w.flag, 0, 0);
        w.reply({ id: post.id, partial: true, chunk: "a\nb\n", ts: 10 });
        // Positive control: the extension runtime sender gets the kept tail.
        const ctl = await send({ type: "PY_TAIL", cell: "wpy-r10", kept: true }, SW);
        assert.deepEqual(ctl, { running: true, text: "a\nb\n", marks: [[0, 10]], dropped: false, total: 4 }, `control: ${JSON.stringify(ctl)}`);
        const WHO = { id: "ext-id", tab: { id: 7 } };
        const senders = [
            ["content script of a tab", WHO],
            ["content script with documentId", { ...WHO, documentId: "doc-7" }],
            ["page-world sender in a tab frame", { id: "ext-id", tab: { id: 7, url: "https://site.example/" }, frameId: 0, documentId: "doc-7" }],
            ["content script in a subframe", { id: "ext-id", tab: { id: 7 }, frameId: 3, documentId: "doc-7" }],
            ["another extension", { id: "other" }],
            ["another extension with a tab", { id: "other", tab: { id: 7 } }],
            ["empty sender", {}],
        ];
        for (const [name, sender] of senders) {
            for (const extra of [{ kept: true }, { kept: "true" }, { kept: 1 }, {}]) {
                assert.equal(await send({ type: "PY_TAIL", cell: "wpy-r10", ...extra }, sender), undefined, `${name} ${JSON.stringify(extra)}: must answer nothing`);
            }
            // A wrong cell name from a page still answers nothing.
            assert.equal(await send({ type: "PY_TAIL", cell: "wpy-r10", kept: true }, sender), undefined, `${name}: again`);
        }
        const again = await send({ type: "PY_TAIL", cell: "wpy-r10", kept: true }, SW);
        assert.equal(again?.text, "a\nb\n", "control: after the page asks, the runtime sender is still answered");
        w.reply({ id: post.id, ok: true, stdout: "" });
        await tick();
        await started;
    } finally {
        globalThis.chrome = prevChrome;
        globalThis.Worker = prevWorker;
        globalThis.setTimeout = prevST;
    }
});
