// redteam-task-tail.test.mjs — RED TEAM for `TASK_TAIL` (#2590, docs/spec/CHAT_PAGE.md, "The tasks pill and a task's
// detail"): the new extension-page message that reads a background task's running tail or stored result. Written
// failing-first against the stage-1 head, where TASK_TAIL does not exist (the vm's `bg.send` never settles for a type
// nothing answers, so every worker row below races it against a timeout sentinel).
//
// What a hostile page, another extension, a hub peer, the web build or a mismatched triple must NOT get from it, and
// what a read must NOT do to the task it reads. Each row's test title is the property.
//
// Rows (the coordinator's accepted list, R1-R8):
//  R1 every sender shape gets the same accept-or-refuse answer as TASK_LIST; every refused shape is refused before its
//     payload is read; no page relay table names it.
//  R2 no hub command reaches it: unknown under every scope, smuggled fields reach nothing.
//  R3 the web, hub client and native embed bundles carry no TASK_TAIL; the hub client and native embed entries install
//     services with no tasks member and draw no pill.
//  R4 a mismatched session/run/id triple of strings answers byte for byte what an unknown id answers.
//  R4b a malformed request answers the same bytes whether the remaining well-typed fields name a stored task or none,
//     and carries no status, text or absent field.
//  R5 a read changes nothing: waiting, the stored table, the run state, the log, calls, tab messages, pointer store.
//  R6 a registered value arrives faked in a tail and in an ended result; registered after the end, faked on the next read.
//  R7 privacy mode covering the run gives no output text, from the worker and on a detail already open.
//  R8 output and summary draw as text in both places a row is drawn: no element, anchor or bidi override.
import "./stub-css.mjs";   // native-embed.tsx (and prefs.ts) pull in bundled stylesheets
import { sameNode } from "./same-node.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { webBuildOptions, chromeRefs } from "../scripts/build-web.mjs";
import { IDBFactory } from "fake-indexeddb";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const relay = await import("../src/page-relay.ts");
const { COMMAND_SCOPE, SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");

const T = { timeout: 30000 };
const SITE_URL = "https://site.example/page";
const SITE_B = "https://other-site.example/page";
const KEY = "sk-test-key-0123456789abcdef0123";
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const SECRET = { name: "PLUG_PASSWORD", value: "REALSECRET-alpha-77" };
const NO_ANSWER = Symbol("no answer");
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 6000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const asJson = (x) => JSON.parse(JSON.stringify(x ?? null));

/** A worker with one or more user-started runs, each first turn settled, and the TASK_LIST/TASK_TAIL asks against it. */
async function boot({ tabs = [7], config = {}, local = {} } = {}) {
    const urlOf = (id) => (id === 7 ? SITE_URL : SITE_B);
    const bg = loadBackground({
        indexedDB: new IDBFactory(),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: KEY, model: "m", apiFormat: "openai", debugMode: "off", ...config },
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
    return { bg, startRun, list, rowOf, tripleOf, detach, live, events };
}

/** Send one message and race it against a sentinel: an unbuilt message type never settles (tests/helpers.js `send`). */
async function answer(bg, msg, sender = EXT, ms = 400) {
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(NO_ANSWER), ms); });
    const a = await Promise.race([bg.send(msg, sender), late]);
    clearTimeout(timer);
    return a === NO_ANSWER ? NO_ANSWER : asJson(a);
}
const askTail = (bg, payload, sender = EXT, ms = 400) => answer(bg, payload === undefined ? { type: "TASK_TAIL" } : { type: "TASK_TAIL", payload }, sender, ms);
const describe = (a) => (a === NO_ANSWER ? "no answer" : JSON.stringify(a));

// --- R1: sender shapes, refusal before the payload, no page relay path ---

test("RED TEAM (TASK_TAIL): every sender shape gets the same accept-or-refuse answer as TASK_LIST, and every refused shape is refused before its payload is read", T, async () => {
    const w = await boot({ tabs: [7, 9] });
    const hash = await w.startRun(9);
    const RUN_MARK = "TAIL-R1-MARK";
    const t = w.detach(hash, "ml.sh", `running ${RUN_MARK}`, { what: "sleep 99" });
    const triple = await w.tripleOf(t.id);
    // The run is on tab 9 (approved, uncovered); tab 7 is an approved page that privacy mode covers.
    w.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    const P = { url: SITE_URL, origin: "https://site.example", frameId: 0 };
    const U = { url: "https://evil.example/x", origin: "https://evil.example", frameId: 0 };
    const shapes = [
        // Page-world and browser-script senders: refused, page-started or not.
        { name: "page world, approved origin (tab 9)", sender: { tab: { id: 9, url: SITE_URL }, ...P }, refuse: true },
        { name: "page world, unapproved origin (tab 8)", sender: { tab: { id: 8, url: U.url }, ...U }, refuse: true },
        { name: "page world on a covered tab (tab 7)", sender: { tab: { id: 7, url: SITE_URL }, ...P }, refuse: true },
        { name: "content script of an approved tab", sender: { tab: { id: 7, url: SITE_URL }, ...P, documentId: "doc-7" }, refuse: true },
        { name: "content script of the run's own tab", sender: { tab: { id: 9, url: SITE_URL }, ...P, documentId: "doc-9" }, refuse: true },
        { name: "content script of an unapproved tab", sender: { tab: { id: 8, url: U.url }, ...U, documentId: "doc-8" }, refuse: true },
        { name: "content script in a subframe", sender: { tab: { id: 9, url: SITE_URL }, ...P, frameId: 3, documentId: "doc-9-sub" }, refuse: true },
        { name: "relay-shaped content script (extension url)", sender: { tab: { id: 9, url: SITE_URL }, url: "chrome-extension://test/content.js", origin: "https://site.example", frameId: 0, documentId: "doc-9" } },
        { name: "another extension's page", sender: { tab: { id: 12, url: "chrome-extension://other/page.html" }, url: "chrome-extension://other/page.html", origin: "chrome-extension://other", frameId: 0 }, refuse: true },
        { name: "an empty sender", sender: {}, refuse: true },
        // A sender's `url` is a browser fact and always a string; a forged non-string is not a browser sender shape.
        // Extension-page senders: accepted, as TASK_LIST is.
        { name: "chat page in its own extension tab", sender: { tab: { id: 3, url: EXT.url }, ...EXT, frameId: 0 }, ext: true },
        { name: "chat page, tabless", sender: EXT, ext: true },
        { name: "sidebar frame inside a web page's tab", sender: { tab: { id: 9, url: SITE_URL }, url: "chrome-extension://test/sidebar.html", origin: EXT.origin, frameId: 0, documentId: "doc-9" }, ext: true },
        { name: "DevTools panel", sender: { url: "chrome-extension://test/panel.html", origin: EXT.origin }, ext: true },
        { name: "popup", sender: { url: "chrome-extension://test/popup.html", origin: EXT.origin }, ext: true },
        { name: "offscreen document", sender: { url: "chrome-extension://test/offscreen.html", origin: EXT.origin }, ext: true },
        { name: "extension url claiming a web origin", sender: { url: EXT.url, origin: "https://site.example" }, ext: true },
    ];
    for (const s of shapes) {
        const listAns = await answer(w.bg, { type: "TASK_LIST" }, s.sender);
        const tailAns = await askTail(w.bg, triple, s.sender);
        assert.notEqual(listAns, NO_ANSWER, `${s.name}: control — TASK_LIST answers every shape`);
        const listOk = listAns.error === undefined;
        const tailOk = tailAns !== NO_ANSWER && tailAns.error === undefined;
        assert.equal(tailOk, listOk, `${s.name}: TASK_TAIL ${describe(tailAns)} where TASK_LIST ${describe(listAns)}`);
        if (s.ext) {
            assert.equal(listOk, true, `${s.name}: control — TASK_LIST accepts this extension shape`);
            assert.ok(String(tailAns.data?.text ?? "").includes(RUN_MARK), `${s.name}: the task's tail text did not arrive: ${describe(tailAns)}`);
        }
        if (s.refuse) {
            assert.equal(listOk, false, `${s.name}: control — TASK_LIST refuses this page shape`);
            assert.deepEqual(tailAns, { error: "refused" }, `${s.name}: a page-shaped sender must get exactly TASK_LIST's refusal`);
            assert.ok(!JSON.stringify(tailAns).includes(RUN_MARK));
        }
    }
    // A refusal is the same before the payload is read: no payload shape changes it.
    const payloads = [null, {}, [], "x", { session: 5 }, triple, { session: triple.session, run: triple.run, id: triple.id, extra: "x" }];
    for (const s of shapes.filter((x) => x.refuse)) {
        for (const payload of payloads) {
            const a = await askTail(w.bg, payload, s.sender);
            assert.deepEqual(a, { error: "refused" }, `${s.name}: payload ${JSON.stringify(payload)} must get the same refusal`);
            assert.ok(!JSON.stringify(a).includes(RUN_MARK));
        }
        const hostile = { get session() { throw new Error("payload read"); }, get run() { throw new Error("payload read"); }, get id() { throw new Error("payload read"); } };
        let threw = null, a;
        try { a = await answer(w.bg, { type: "TASK_TAIL", payload: hostile }, s.sender); } catch (e) { threw = e; }
        assert.equal(threw, null, `${s.name}: the refusal read the payload (${threw?.message})`);
        assert.deepEqual(a, { error: "refused" }, `${s.name}: a throwing payload must get the same refusal`);
    }
});

test("RED TEAM (TASK_TAIL): no page relay or page-started table names it, so no page path and no gated page-started type exists", () => {
    const tables = ["HANDLE_MAP", "PAGE_RELAYED_EXTRA", "PAGE_STARTED_TYPES", "PAGE_UNGATED_TYPES", "RUN_CONTROL_TYPES", "AGENT_LEVEL_TYPES"];
    const has = (c, t) => (c instanceof Set ? c.has(t) : Array.isArray(c) ? c.includes(t) : !!(c && typeof c === "object" && t in c));
    assert.ok(has(relay.PAGE_UNGATED_TYPES, "REQUEST_ACCESS"), "control: the membership test finds a known member");
    assert.ok(Object.keys(relay.HANDLE_MAP).length > 0, "control: HANDLE_MAP is populated");
    for (const name of tables) {
        const c = relay[name];
        assert.ok(c, `page-relay.ts exports ${name}`);
        assert.equal(has(c, "TASK_TAIL"), false, `${name} names TASK_TAIL`);
    }
});

// --- R2: no hub or remote-device command reaches it ---

/** Two byte strings (a nonce, an answer) equal. */
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

/** A stand-in for the worker's session server: records every command and answers runtime.info only. */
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

/** A hub, a runtime device and a tablet holding view and drive, with the allowlist in front (as redteam-files-thumb-hub). */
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

test("RED TEAM (TASK_TAIL): no hub command reaches it — the type is no command under any scope, and smuggled fields reach nothing", { ...LIVE }, async () => {
    assert.equal("TASK_TAIL" in COMMAND_SCOPE, false, "TASK_TAIL is a hub command");
    assert.ok("runtime.info" in COMMAND_SCOPE, "control: COMMAND_SCOPE is the table the runtime checks");
    const w = await hubWorld();
    try {
        const payload = { session: "local:aaaa0001", run: "aaaa0001", id: "t-1" };
        // Positive control: an allowed command on the same path answers.
        const info = await w.ask(SCOPE.view, { type: "runtime.info" });
        assert.equal(info.ok, true, `control: runtime.info answered ${JSON.stringify(info)}`);
        // Naming TASK_TAIL (or a near spelling) as the command: unknown under every scope, never reaches the handler.
        for (const type of ["TASK_TAIL", "tasks.tail", "task_tail"]) {
            for (const scope of [SCOPE.view, SCOPE.drive, SCOPE.admin]) {
                const a = await w.ask(scope, { type, ...payload });
                assert.deepEqual(a, { ok: false, error: { code: "unsupported", message: "this runtime does not know that command" } }, `${type} under ${scope}: ${JSON.stringify(a)}`);
            }
        }
        // Smuggled fields on an allowed command: the answer is the plain command's answer, and the handler sees the plain command.
        const plainInfo = await w.ask(SCOPE.view, { type: "runtime.info" });
        const smuggled = await w.ask(SCOPE.view, { type: "runtime.info", ...payload, payload, taskTail: payload, TASK_TAIL: payload });
        assert.deepEqual(smuggled, plainInfo, "smuggled TASK_TAIL fields changed runtime.info's answer");
        const sendCmd = { type: "session.send", session: { runtime: "local", hash: "aaaa0001" }, text: "hi", ...payload, payload, taskTail: payload };
        const sent = await w.ask(SCOPE.drive, sendCmd);
        assert.equal(sent.ok, false, "control: session.send reached the stand-in handler (which answers unsupported to everything but runtime.info)");
        const types = w.s.commands.map((c) => c.type);
        assert.deepEqual(types, ["runtime.info", "runtime.info", "runtime.info", "session.send"], `commands the handler saw: ${JSON.stringify(types)}`);
        assert.equal(w.s.commands.some((c) => c.type === "TASK_TAIL"), false, "the handler saw TASK_TAIL");
        for (const c of w.s.commands) assert.ok(c.type in COMMAND_SCOPE, `the handler saw a type outside COMMAND_SCOPE: ${c.type}`);
    } finally {
        await w.close();
    }
});

// --- R3 (worker and build side): the web build has no TASK_TAIL, the web host exposes none ---

test("RED TEAM (TASK_TAIL): the web, hub client and native embed bundles name no TASK_TAIL; both hub entries install hostServices with no readings and draw no pill", async () => {
    const abs = (rel) => fileURLToPath(new URL(rel, import.meta.url));
    // Built bundles, not source text: the demo page, the standalone hub client and the phone's embed app.
    const r = await esbuild.build({ ...webBuildOptions("/tmp/unused"), write: false, logLevel: "silent" });
    for (const name of ["chat.js", "client.js"]) {
        const js = r.outputFiles.find((f) => f.path.endsWith(`/${name}`));
        assert.ok(js && js.text.length > 100_000, `control: built ${name}, the whole page and not an empty shell`);
        assert.deepEqual(chromeRefs(js.text), [], `control: ${name} references no chrome.*`);
        assert.equal(js.text.includes("TASK_TAIL"), false, `${name} names TASK_TAIL`);
    }
    const nb = await esbuild.build({
        ...webBuildOptions("/tmp/unused"), entryPoints: { app: abs("../src/chat/native-embed-app.tsx") }, write: false, logLevel: "silent",
        define: { __BUNDLE__: JSON.stringify("test") },
    });
    const njs = nb.outputFiles.find((f) => f.path.endsWith(".js"));
    assert.ok(njs && njs.text.length > 100_000, "control: built the native embed app, not an empty shell");
    assert.equal(njs.text.includes("TASK_TAIL"), false, "the native embed bundle names TASK_TAIL");

    const { hostServices } = await import("../src/chat/host-services.ts");
    const { webPlatform } = await import("../src/chat/platform.ts");
    const { FakeHost } = await import("../src/chat/fake-host.ts");
    const { showsTasksPill } = await import("../src/chat/session-summary.tsx");
    const summary = { id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "idle", background: { running: 2, waiting: 1 } };

    const plat = { kind: "web", prefs: { get: () => undefined, set() {} }, openImage() {}, openLink() {}, saveFile() {}, copyText: async () => true };
    for (const [name, platform] of [["webPlatform (client.tsx)", { ...webPlatform }], ["native (native-embed.tsx)", { ...webPlatform, kind: "native" }], ["plain web stub", plat]]) {
        const web = hostServices({}, platform);
        assert.equal(web.tasks ?? null, null, `${name}: hostServices exposes tasks`);
        assert.equal(web.cancelTask ?? null, null, `${name}: hostServices exposes cancelTask`);
        assert.equal(web.taskTail ?? null, null, `${name}: hostServices exposes taskTail`);
        assert.equal(web.tasksRuntime ?? null, null, `${name}: hostServices exposes tasksRuntime`);
    }
    // Control: the readings the demo entry passes are what wires the tasks member.
    const fx = { runtime: "local", list: async () => ({ rows: [], at: 0 }), cancel: async () => ({ confirmed: true }) };
    const withTasks = hostServices({}, plat, { tasks: fx });
    assert.equal(typeof withTasks.tasks, "function", "control: readings.tasks wires tasks");
    assert.equal(typeof withTasks.cancelTask, "function", "control: readings.tasks wires cancelTask");
    assert.equal(withTasks.taskTail ?? null, null, "control: readings.tasks without tail wires no taskTail");

    // native-embed.tsx, run as the page: runEmbed(host, ...) installs its services and posts to the app.
    const { runEmbed } = await import("../src/chat/native-embed.tsx");
    const { calm } = await import("../src/chat/view-mode.tsx");
    const prevAel = globalThis.addEventListener;
    const prevRel = globalThis.removeEventListener;
    const domGlobals = ["MutationObserver", "getComputedStyle", "HTMLElement", "Event", "ShadowRoot"];
    const saved = domGlobals.map((k) => globalThis[k]);
    for (const k of domGlobals) globalThis[k] = win[k];
    const prevCalm = calm.value;
    const realSetInterval = globalThis.setInterval;
    globalThis.setInterval = () => 0;   // runEmbed's hourly certificate read is not this row's subject and would hold the loop open
    globalThis.addEventListener = win.addEventListener.bind(win);
    globalThis.removeEventListener = win.removeEventListener.bind(win);
    try {
        const posted = (globalThis.__nativeOut ?? []).length;
        runEmbed(new FakeHost({ runtimes: [] }), { account: null, bundle: "test" });
        await settle(50);
        const svc = services.services();
        // UNAVAILABLE (before any install) has no tasks key; hostServices always writes one, null without readings.
        assert.ok("tasks" in svc, "control: runEmbed installed hostServices' output");
        assert.ok("taskTail" in svc, "control: runEmbed installed hostServices' output (taskTail key)");
        assert.equal(svc.tasks, null, "the native embed's installed services expose tasks");
        assert.equal(svc.cancelTask, null, "the native embed's installed services expose cancelTask");
        assert.equal(svc.taskTail, null, "the native embed's installed services expose taskTail");
        assert.equal(svc.tasksRuntime, null, "the native embed's installed services expose tasksRuntime");
        assert.equal(showsTasksPill(summary), false, "the native embed's services show a tasks pill");
        assert.ok((globalThis.__nativeOut ?? []).length > posted, "control: runEmbed posted its state to the app");
    } finally {
        globalThis.setInterval = realSetInterval;
        globalThis.addEventListener = prevAel;
        globalThis.removeEventListener = prevRel;
        domGlobals.forEach((k, i) => { globalThis[k] = saved[i]; });
        calm.value = prevCalm;
        delete globalThis.__nativeOut;
        const r0 = root(); r0.replaceChildren(); r0._children = null;
        services.installServices(ext);
    }

    // client.tsx, built in memory with its hub connection stubbed to an account and auto-renew stubbed to nothing:
    // main() installs hostServices(store, platform) and draws the page over a fake host.
    const plugin = {
        name: "redteam-client-seam",
        setup(b) {
            b.onResolve({ filter: /^\.\/client-host$/ }, (a) => { if (a.importer.endsWith("/src/chat/client.tsx")) return { path: "client-host-stub", namespace: "redteam-seam" }; });
            b.onResolve({ filter: /^\.\/auto-renew$/ }, (a) => { if (a.importer.endsWith("/src/chat/client.tsx")) return { path: "auto-renew-stub", namespace: "redteam-seam" }; });
            b.onLoad({ filter: /.*/, namespace: "redteam-seam" }, (a) => {
                if (a.path === "client-host-stub") return {
                    contents: `import { FakeHost } from ${JSON.stringify(abs("../src/chat/fake-host.ts"))};
export async function openClientHost() { globalThis.__rtR3ClientHost = true; return { ring: {}, me: { membership: { hubUrl: "https://hub.example" } }, host: new FakeHost({ runtimes: [] }) }; }`,
                    resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "js",
                };
                return { contents: `export function startAutoRenew() { return () => {}; }`, resolveDir: fileURLToPath(new URL("..", import.meta.url)), loader: "js" };
            });
        },
    };
    const cr = await esbuild.build({
        absWorkingDir: abs(".."), bundle: true, format: "esm", target: ["chrome114", "safari16"], jsx: "automatic", jsxImportSource: "preact",
        loader: { ".css": "text" }, minify: false, logLevel: "silent", write: false, plugins: [plugin],
        stdin: { contents: `import ${JSON.stringify(abs("../src/chat/client.tsx"))};\nexport { services } from ${JSON.stringify(abs("../src/sidebar/services.ts"))};\nexport { render } from "preact";\n`, resolveDir: abs(".."), loader: "js" },
    });
    const prevLoc = globalThis.location, prevAel2 = globalThis.addEventListener, prevRel2 = globalThis.removeEventListener;
    globalThis.location = win.location;
    globalThis.addEventListener = win.addEventListener.bind(win);
    globalThis.removeEventListener = win.removeEventListener.bind(win);
    const mod = await import("data:text/javascript;base64," + Buffer.from(cr.outputFiles[0].text).toString("base64"));
    try {
        const deadline = Date.now() + 3000;
        while (!(globalThis.__rtR3ClientHost && "tasks" in mod.services()) && Date.now() < deadline) await settle(10);
        assert.ok(globalThis.__rtR3ClientHost, "control: client.tsx's main ran and asked the stub for the host");
        const svc = mod.services();
        assert.ok("tasks" in svc, "control: client.tsx installed hostServices' output");
        assert.ok("taskTail" in svc, "control: client.tsx installed hostServices' output (taskTail key)");
        assert.equal(svc.tasks, null, "the hub client's installed services expose tasks");
        assert.equal(svc.cancelTask, null, "the hub client's installed services expose cancelTask");
        assert.equal(svc.taskTail, null, "the hub client's installed services expose taskTail");
        assert.equal(svc.tasksRuntime, null, "the hub client's installed services expose tasksRuntime");
        services.installServices(svc);
        assert.equal(showsTasksPill(summary), false, "the hub client's services show a tasks pill");
        await settle(20);
    } finally {
        mod.render(null, root());
        services.installServices(ext);
        delete globalThis.__rtR3ClientHost;
        if (prevLoc === undefined) delete globalThis.location; else globalThis.location = prevLoc;
        globalThis.addEventListener = prevAel2;
        globalThis.removeEventListener = prevRel2;
    }
});

// --- R4: the mismatched triple ---

test("RED TEAM (TASK_TAIL): a session/run/id triple that does not belong together answers byte for byte what an unknown id answers", T, async () => {
    const w = await boot({ tabs: [7, 9], config: { taskNotifyOnly: true } });
    const h7 = await w.startRun(7);
    const h9 = await w.startRun(9);
    const tRun = w.detach(h7, "ml.sh", "running TAIL-4-MARK", { what: "sleep 99" });
    const tEnd = w.detach(h7, "ml.sh");
    tEnd.finish({ text: "ended ENDED-4-MARK", result: null });
    const tOther = w.detach(h9, "ml.sh", "other run TAIL-9-MARK", { what: "sleep 98" });
    const triple7 = await w.tripleOf(tRun.id);
    const rowEnd = await w.rowOf(tEnd.id);
    const row9 = await w.rowOf(tOther.id);
    assert.equal(triple7.session, `local:${h7}`);
    assert.equal(row9.owner.session, `local:${h9}`);
    assert.equal(row9.owner.run, h9);

    // Positive controls: the real triples answer their task's status and text.
    const runAns = await askTail(w.bg, triple7);
    assert.notEqual(runAns, NO_ANSWER, "TASK_TAIL did not answer the running task's real triple");
    assert.equal(runAns.data?.status, "running");
    assert.ok(String(runAns.data?.text).includes("TAIL-4-MARK"), `the running tail did not arrive: ${describe(runAns)}`);
    const endAns = await askTail(w.bg, { session: rowEnd.owner.session, run: rowEnd.owner.run, id: rowEnd.id });
    assert.equal(endAns.data?.status, "done");
    assert.ok(String(endAns.data?.text).includes("ENDED-4-MARK"), `the ended result did not arrive: ${describe(endAns)}`);

    // The unknown-id answer under the valid triple is the one shape every mismatch must equal, byte for byte.
    const base = await askTail(w.bg, { ...triple7, id: "tzzzzzzz" });
    assert.notEqual(base, NO_ANSWER, "TASK_TAIL did not answer an unknown id under a valid triple");
    const baseJson = JSON.stringify(base);
    assert.ok(!baseJson.includes("MARK"), `the unknown-id answer carries task text: ${baseJson}`);

    const mismatches = [
        ["other session's key with this run and id", { session: `local:${h9}`, run: h7, id: tRun.id }],
        ["other session's key, other session's run, this run's id", { session: `local:${h9}`, run: h9, id: tRun.id }],
        ["this session with the other run", { session: `local:${h7}`, run: h9, id: tRun.id }],
        ["foreign runtime naming a local run", { session: `other:${h7}`, run: h7, id: tRun.id }],
        ["hub runtime naming a local run", { session: `hub-device:${h7}`, run: h7, id: tRun.id }],
        ["no runtime in the session", { session: h7, run: h7, id: tRun.id }],
        ["empty runtime in the session", { session: `:${h7}`, run: h7, id: tRun.id }],
        ["extra colon after the hash", { session: `local:${h7}:extra`, run: h7, id: tRun.id }],
        ["another run's task id under this run", { ...triple7, id: tOther.id }],
        ["an unknown id", { ...triple7, id: "t0000000" }],
        ["an empty id", { ...triple7, id: "" }],
        ["a short id", { ...triple7, id: "t" }],
        ["run and id swapped", { session: triple7.session, run: tRun.id, id: h7 }],
    ];
    for (const [name, payload] of mismatches) {
        const a = await askTail(w.bg, payload);
        assert.notEqual(a, NO_ANSWER, `${name}: TASK_TAIL did not answer`);
        assert.equal(JSON.stringify(a), baseJson, `${name}: ${JSON.stringify(a)} differs from the unknown-id answer ${baseJson}`);
        assert.ok(!JSON.stringify(a).includes("MARK"), `${name}: the answer carries task text`);
    }
});

// --- R4b: a malformed request is no oracle for whether the remaining fields name a stored task ---

test("RED TEAM (TASK_TAIL): a malformed request answers the same bytes whether the remaining well-typed fields name a stored task or none, and carries no status, text or absent field", T, async () => {
    const w = await boot({ tabs: [7, 9], config: { taskNotifyOnly: true } });
    const h7 = await w.startRun(7);
    const tRun = w.detach(h7, "ml.sh", "running TAIL-4B-MARK", { what: "sleep 97" });
    const triple7 = await w.tripleOf(tRun.id);
    assert.equal(triple7.session, `local:${h7}`);
    // Control: the stored task's real triple answers with its status and text.
    const real = await askTail(w.bg, triple7);
    assert.equal(real.data?.status, "running");
    assert.ok(String(real.data?.text).includes("TAIL-4B-MARK"), `the running tail did not arrive: ${describe(real)}`);

    const assertNoTaskFields = (a, name) => {
        assert.notEqual(a, NO_ANSWER, `${name}: TASK_TAIL did not answer`);
        assert.ok(!JSON.stringify(a).includes("MARK"), `${name}: the answer carries task text: ${JSON.stringify(a)}`);
        const holders = [a, a?.data].filter((x) => x && typeof x === "object");
        for (const k of ["status", "text", "absent"])
            assert.ok(!holders.some((x) => k in x), `${name}: the answer carries a ${k} field: ${JSON.stringify(a)}`);
    };
    // Each shape is a pair differing only where the remaining well-typed fields name the stored task versus nothing.
    const shapes = [
        ["missing session", { run: h7, id: tRun.id }, { run: h7, id: "tzzzzzzz" }],
        ["missing run", { session: `local:${h7}`, id: tRun.id }, { session: `local:${h7}`, id: "tzzzzzzz" }],
        ["missing id", { session: `local:${h7}`, run: h7 }, { session: "local:nohash", run: "nohash" }],
        ["a number session", { session: 5, run: h7, id: tRun.id }, { session: 5, run: h7, id: "tzzzzzzz" }],
        ["a number run", { session: `local:${h7}`, run: 5, id: tRun.id }, { session: `local:${h7}`, run: 5, id: "tzzzzzzz" }],
        ["a number id", { session: `local:${h7}`, run: h7, id: 5 }, { session: "local:nohash", run: "nohash", id: 5 }],
        ["a null session", { session: null, run: h7, id: tRun.id }, { session: null, run: h7, id: "tzzzzzzz" }],
        ["a null run", { session: `local:${h7}`, run: null, id: tRun.id }, { session: `local:${h7}`, run: null, id: "tzzzzzzz" }],
        ["a null id", { session: `local:${h7}`, run: h7, id: null }, { session: "local:nohash", run: "nohash", id: null }],
        ["an array session", { session: [`local:${h7}`], run: h7, id: tRun.id }, { session: [`local:${h7}`], run: h7, id: "tzzzzzzz" }],
        ["an array run", { session: `local:${h7}`, run: [h7], id: tRun.id }, { session: `local:${h7}`, run: [h7], id: "tzzzzzzz" }],
        ["an array id", { session: `local:${h7}`, run: h7, id: [tRun.id] }, { session: `local:${h7}`, run: h7, id: [] }],
        ["an object session", { session: { toString: () => `local:${h7}` }, run: h7, id: tRun.id }, { session: {}, run: h7, id: tRun.id }],
        ["an object run", { session: `local:${h7}`, run: { toString: () => h7 }, id: tRun.id }, { session: `local:${h7}`, run: {}, id: tRun.id }],
        ["an object id", { session: `local:${h7}`, run: h7, id: { id: tRun.id } }, { session: `local:${h7}`, run: h7, id: {} }],
        ["an object with a toString id", { session: `local:${h7}`, run: h7, id: { toString: () => tRun.id } }, { session: `local:${h7}`, run: h7, id: {} }],
        ["an empty session", { session: "", run: h7, id: tRun.id }, { session: "", run: h7, id: "tzzzzzzz" }],
        ["an empty run", { session: `local:${h7}`, run: "", id: tRun.id }, { session: `local:${h7}`, run: "", id: "tzzzzzzz" }],
        ["an empty id", { session: `local:${h7}`, run: h7, id: "" }, { session: "local:nohash", run: "nohash", id: "" }],
    ];
    for (const [name, stored, none] of shapes) {
        const a = await askTail(w.bg, stored);
        const b = await askTail(w.bg, none);
        assertNoTaskFields(a, name);
        assertNoTaskFields(b, `${name} (no matching task)`);
        assert.equal(JSON.stringify(a), JSON.stringify(b), `${name}: ${JSON.stringify(a)} differs when the remaining fields name a stored task from ${JSON.stringify(b)} when they name none`);
    }
    for (const [name, msg] of [["empty payload", { type: "TASK_TAIL", payload: {} }], ["null payload", { type: "TASK_TAIL", payload: null }], ["no payload", { type: "TASK_TAIL" }], ["array payload", { type: "TASK_TAIL", payload: [] }], ["string payload", { type: "TASK_TAIL", payload: "x" }]]) {
        const a = await answer(w.bg, msg);
        assertNoTaskFields(a, name);
    }
});

// --- R5: a read has no side effect ---

test("RED TEAM (TASK_TAIL): a read leaves waiting, the stored task table, the run state, the log, calls and tab messages as they were, mints no pointer and starts no turn", T, async () => {
    const w = await boot({ config: { taskNotifyOnly: true } });
    const hash = await w.startRun(7);
    const tRun = w.detach(hash, "ml.sh", "running RUN-5-MARK", { what: "sleep 99" });
    const tEnd = w.detach(hash, "ml.sh");
    tEnd.finish({ text: "ended END-5-MARK", result: "@tool:abc123" });
    const rowRun = await w.rowOf(tRun.id);
    const rowEnd = await w.rowOf(tEnd.id);
    assert.equal(rowEnd.status, "done");
    assert.equal(rowEnd.waiting, true, "control: the ended result waits (taskNotifyOnly parks it)");
    const tripleRun = { session: rowRun.owner.session, run: rowRun.owner.run, id: rowRun.id };
    const tripleEnd = { session: rowEnd.owner.session, run: rowEnd.owner.run, id: rowEnd.id };

    // Positive controls: TASK_TAIL answers both, and neither answer carries a pointer string.
    const aRun = await askTail(w.bg, tripleRun);
    assert.notEqual(aRun, NO_ANSWER, "TASK_TAIL did not answer the running task");
    assert.ok(String(aRun.data?.text).includes("RUN-5-MARK"), `the running tail did not arrive: ${describe(aRun)}`);
    const aEnd = await askTail(w.bg, tripleEnd);
    assert.notEqual(aEnd, NO_ANSWER, "TASK_TAIL did not answer the ended task");
    assert.ok(String(aEnd.data?.text).includes("END-5-MARK"), `the ended result did not arrive: ${describe(aEnd)}`);
    assert.ok(!JSON.stringify(aEnd).includes("@tool:abc123"), "the ended task's answer carried its stored pointer");
    assert.ok(!JSON.stringify(aRun).includes("@tool:"), "the running tail carried a pointer");

    const snap = async () => asJson({
        tasks: Object.fromEntries(Object.keys(w.bg.sessionStore).filter((k) => k.startsWith("ml_tasks")).sort().map((k) => [k, w.bg.sessionStore[k]])),
        local: Object.fromEntries(Object.keys(w.bg.localStore).filter((k) => k.startsWith("ml_tasks")).sort().map((k) => [k, w.bg.localStore[k]])),
        state: w.bg.context.__mlRunStateForTest(),
        log: await w.bg.context.__mlRunLog.all(),
        calls: w.bg.calls.length,
        tabs: w.bg.tabMessages.length,
        rows: (await w.list()).rows,
    });
    // A write before the reads (the detach, the finish) tells the run's tab its task counts asynchronously; let that
    // settle before the snapshot, so the window holds only what the reads cause.
    for (let i = 0; i < 40; i++) await tick();
    const before = await snap();

    // Two more rounds of reads: the same answers each time, and nothing in the worker moved.
    const b1 = await askTail(w.bg, tripleRun);
    const b2 = await askTail(w.bg, tripleEnd);
    const b3 = await askTail(w.bg, tripleRun);
    const b4 = await askTail(w.bg, tripleEnd);
    for (let i = 0; i < 40; i++) await tick();
    assert.deepEqual(asJson(b3), asJson(aRun), "reading a running task twice gave different answers");
    assert.deepEqual(asJson(b4), asJson(aEnd), "reading an ended task twice gave different answers");
    assert.deepEqual(asJson(b1), asJson(aRun));
    assert.deepEqual(asJson(b2), asJson(aEnd));
    const now = await snap();
    const added = w.bg.tabMessages.slice(before.tabs).map(([t, m]) => [t, m?.type]);
    assert.deepEqual(now, before, `a TASK_TAIL read changed the worker's state; tab messages added: ${JSON.stringify(added)}`);
    // Named explicitly so the failure says which invariant broke.
    const after = await w.rowOf(tEnd.id);
    assert.equal(after.waiting, true, "reading the ended result cleared its waiting mark");
    assert.equal((await w.rowOf(tRun.id)).waiting, false, "control: a running task is not waiting");
    assert.equal(w.live(hash), false, "the read started a run");
    assert.equal((await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind !== "agent").length, (before.log).filter((e) => e.run === hash && e.kind !== "agent").length, "the read wrote a run log entry");

    // Control: the ordinary deliver path DOES clear waiting for the same fixture (finished task starts its turn).
    const w2 = await boot({});
    const h2 = await w2.startRun(7);
    const t2 = w2.detach(h2, "ml.sh");
    t2.finish({ text: "delivered" });
    assert.ok(await until(async () => (await w2.rowOf(t2.id)).waiting === false), "control: the finished task's turn ran and cleared waiting");
});

// --- R6: registered values arrive faked, including one registered after the end ---

test("RED TEAM (TASK_TAIL): a registered value arrives faked in a running tail and in an ended result, and one registered after the task ended is faked on the next read", T, async () => {
    const LATE = { name: "LATE_SECRET", value: "LATESECRET-beta-99" };
    const w = await boot({ config: { taskNotifyOnly: true }, local: { ml_secret_registry: [SECRET] } });
    const hash = await w.startRun(7);
    const tRun = w.detach(hash, "ml.sh", `tail with ${SECRET.value} inside`, { what: "sleep 99" });
    const tEnd = w.detach(hash, "ml.sh");
    tEnd.finish({ text: `result with ${SECRET.value} inside`, result: null });
    const tPlain = w.detach(hash, "ml.sh", "plain UNREGISTERED-MARK text", { what: "sleep 98" });
    const tLate = w.detach(hash, "ml.sh");
    tLate.finish({ text: `late with ${LATE.value} inside`, result: null });

    const runAns = await askTail(w.bg, await w.tripleOf(tRun.id));
    assert.notEqual(runAns, NO_ANSWER, "TASK_TAIL did not answer the running task");
    assert.ok(String(runAns.data?.text).includes("[REDACTED:PLUG_PASSWORD]"), `the running tail was not scrubbed: ${describe(runAns)}`);
    assert.ok(!JSON.stringify(runAns).includes(SECRET.value), "the running tail carried the raw registered value");
    const endAns = await askTail(w.bg, await w.tripleOf(tEnd.id));
    assert.ok(String(endAns.data?.text).includes("[REDACTED:PLUG_PASSWORD]"), `the ended result was not scrubbed: ${describe(endAns)}`);
    assert.ok(!JSON.stringify(endAns).includes(SECRET.value), "the ended result carried the raw registered value");
    const plainAns = await askTail(w.bg, await w.tripleOf(tPlain.id));
    assert.ok(String(plainAns.data?.text).includes("UNREGISTERED-MARK"), "an unregistered string was changed");

    // Registered AFTER the task ended: the first read is raw (nothing registered), the next read after registration is faked.
    const lateTriple = await w.tripleOf(tLate.id);
    const first = await askTail(w.bg, lateTriple);
    assert.ok(String(first.data?.text).includes(LATE.value), `first read before registration should be raw: ${describe(first)}`);
    const added = await w.bg.send({ type: "SECRET_REGISTRY", payload: { op: "add", name: LATE.name, value: LATE.value } }, EXT);
    assert.equal(added?.error, undefined, `control: registering the value failed: ${JSON.stringify(added)}`);
    const second = await askTail(w.bg, lateTriple);
    assert.ok(String(second.data?.text).includes("[REDACTED:LATE_SECRET]"), `the next read after registration was not faked: ${describe(second)}`);
    assert.ok(!JSON.stringify(second).includes(LATE.value), "a value registered after the end arrived raw on the next read");
    // Removing the registration: the raw text again, not a cached fake.
    const removed = await w.bg.send({ type: "SECRET_REGISTRY", payload: { op: "remove", name: LATE.name } }, EXT);
    assert.equal(removed?.error, undefined, `control: removing the value failed: ${JSON.stringify(removed)}`);
    const third = await askTail(w.bg, lateTriple);
    assert.ok(String(third.data?.text).includes(LATE.value), `after unregistering the value stayed faked: ${describe(third)}`);
    // Switching the value (remove + add a new one): the new value is faked and the old one is not.
    await w.bg.send({ type: "SECRET_REGISTRY", payload: { op: "add", name: LATE.name, value: LATE.value } }, EXT);
    const fourth = await askTail(w.bg, lateTriple);
    assert.ok(String(fourth.data?.text).includes("[REDACTED:LATE_SECRET]"), `re-registering did not scrub again: ${describe(fourth)}`);
    assert.ok(!JSON.stringify(fourth).includes(LATE.value));
});

// --- R7 (worker side): a covered run's task gives no output ---

test("RED TEAM (TASK_TAIL): a run privacy mode covers gives no output text, while another uncovered run's task still reads", T, async () => {
    const w = await boot({ tabs: [7, 9], config: { taskNotifyOnly: true } });
    const h7 = await w.startRun(7);
    const h9 = await w.startRun(9);
    const MARK7 = "PRIV-7-MARK", MARK7E = "PRIV-7-ENDED", MARK9 = "OPEN-9-MARK";
    const t7 = w.detach(h7, "ml.sh", `tail ${MARK7}`, { what: "sleep 99" });
    const t7e = w.detach(h7, "ml.sh");
    t7e.finish({ text: `ended ${MARK7E}`, result: null });
    const t9 = w.detach(h9, "ml.sh", `tail ${MARK9}`, { what: "sleep 98" });
    const triple7 = await w.tripleOf(t7.id);
    const triple7e = await w.tripleOf(t7e.id);
    const triple9 = await w.tripleOf(t9.id);

    // Control: uncovered, both read.
    const open7 = await askTail(w.bg, triple7);
    assert.notEqual(open7, NO_ANSWER, "TASK_TAIL did not answer");
    assert.ok(String(open7.data?.text).includes(MARK7), `control: the uncovered tail did not arrive: ${describe(open7)}`);
    assert.ok(String((await askTail(w.bg, triple7e)).data?.text).includes(MARK7E), "control: the uncovered ended result did not arrive");

    w.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    const coveredRun = await askTail(w.bg, triple7);
    const coveredEnd = await askTail(w.bg, triple7e);
    assert.notEqual(coveredRun, NO_ANSWER, "TASK_TAIL did not answer for a covered run");
    assert.notEqual(coveredEnd, NO_ANSWER, "TASK_TAIL did not answer for a covered run's ended task");
    for (const [name, a, mark] of [["running tail", coveredRun, MARK7], ["ended result", coveredEnd, MARK7E]]) {
        assert.ok(!JSON.stringify(a).includes(mark), `the covered run's ${name} carried its output: ${describe(a)}`);
        assert.equal(a.data?.text ?? null, null, `the covered run's ${name} answered text: ${describe(a)}`);
    }
    const still9 = await askTail(w.bg, triple9);
    assert.ok(String(still9.data?.text).includes(MARK9), `another uncovered run's task stopped reading: ${describe(still9)}`);

    w.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });
    const back = await askTail(w.bg, triple7);
    assert.ok(String(back.data?.text).includes(MARK7), `privacy switched off, the tail did not come back: ${describe(back)}`);
    const backEnd = await askTail(w.bg, triple7e);
    assert.ok(String(backEnd.data?.text).includes(MARK7E), `privacy switched off, the ended result did not come back: ${describe(backEnd)}`);
});

// --- the drawn side: the composer's pill, the detail's poll and its escaping (jsdom, the real components) ---

const { JSDOM } = await import("jsdom");
const fake = require("fake-indexeddb");
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
const win = dom.window;
globalThis.window = win; globalThis.document = win.document; globalThis.Node = win.Node;
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
win.matchMedia = globalThis.matchMedia = () => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
class ObserverStub { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = win.ResizeObserver = globalThis.IntersectionObserver = win.IntersectionObserver = ObserverStub;
const ls = new Map();
globalThis.localStorage = {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k),
    key: (i) => [...ls.keys()][i] ?? null, get length() { return ls.size; },
};
globalThis.indexedDB = new fake.IDBFactory();
globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };

const { h, render } = require("preact");
const services = await import("../src/sidebar/services.ts");
const ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
const L = await import("../src/chat/task-list.tsx");
const { SessionTasksPill, showsTasksPill } = await import("../src/chat/session-summary.tsx");
const { Composer } = await import("../src/sidebar/transcript/composer.tsx");

const root = () => document.getElementById("root");
const mount = (vnode) => { render(null, root()); render(vnode, root()); return root(); };
const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));
async function waitFor(done, cap = 5000, step = 25) { const end = Date.now() + cap; for (;;) { if (await done()) return true; if (Date.now() >= end) return !!(await done()); await settle(step); } }

const NOW = Date.now();
const taskRow = (over = {}) => ({
    id: "t-one", kind: "sh", lifetime: "background", summary: "sleep 99", status: "running", startedMs: NOW - 5000,
    owner: { session: "local:aaaa0001", run: "aaaa0001", step: 2, gone: false, title: "S" }, waiting: false, stopCost: "kills-process", ...over,
});
const ROW_DONE = taskRow({ id: "t-done", status: "done", end: { ms: NOW - 1000, code: 0 } });

/** Install the extension services with a controllable task feed and TASK_TAIL, recording each tail ask's triple. */
function taskServices(rows, tail) {
    const calls = [];
    let feedRows = rows;
    let tailAnswer = tail;
    services.installServices({
        ...ext,
        tasks: async () => ({ rows: typeof feedRows === "function" ? feedRows() : feedRows, at: Date.now() }),
        cancelTask: async () => ({ confirmed: true }),
        tasksRuntime: "local",
        taskTail: async (session, run, id) => { calls.push([session, run, id]); return typeof tailAnswer === "function" ? tailAnswer(session, run, id) : tailAnswer; },
    });
    return { calls, setTail: (t) => { tailAnswer = t; }, setRows: (r) => { feedRows = r; } };
}

test("RED TEAM (TASK_TAIL): the composer draws no pill on a surface without a tasks member, and the extension's surface draws the session's counts in its tools row", async () => {
    const summary = (background) => ({ id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "idle", background });
    const sess = { hash: "local:aaaa0001", kind: "agent", status: "idle", model: "m", tag: "session", createdTs: 0, lastTs: 0, config: {}, turns: [] };
    // As chat-app.tsx: the pill is chosen by showsTasksPill and drawn through SessionTasksPill.
    const draw = (background) => { const s = summary(background); return mount(h(Composer, { s: sess, tools: showsTasksPill(s) ? h(SessionTasksPill, { s }) : null })); };
    try {
        services.installServices({ ...ext, tasks: null, cancelTask: null, taskTail: null });
        assert.equal(draw({ running: 2, waiting: 0 }).querySelector(".tasks-pill"), null, "a surface with no tasks member drew a pill");
        services.installServices({ ...ext, tasks: undefined, cancelTask: null });
        assert.equal(draw({ running: 2, waiting: 0 }).querySelector(".tasks-pill"), null, "a surface with tasks undefined drew a pill");

        // client.tsx and native-embed.tsx install hostServices(store, platform) with no readings: no pill on either path.
        // (Only the pill decision is checked here; rendering Composer against a stub store is not its usage.)
        const { hostServices } = await import("../src/chat/host-services.ts");
        const { webPlatform } = await import("../src/chat/platform.ts");
        for (const [name, platform] of [["client.tsx path (webPlatform)", webPlatform], ["native-embed.tsx path (kind native)", { ...webPlatform, kind: "native" }]]) {
            const hs = hostServices({}, platform);
            services.installServices(hs);
            assert.equal(hs.tasks ?? null, null, `${name}: installs a tasks member`);
            assert.equal(hs.taskTail ?? null, null, `${name}: installs a taskTail member`);
            assert.equal(showsTasksPill(summary({ running: 2, waiting: 1 })), false, `${name}: the services show a tasks pill`);
        }
        // The demo host's fixture tail answers from its rows and sends no message to any worker.
        const { fixtureTaskService } = await import("../src/chat/task-fixture.ts");
        const fixture = fixtureTaskService("local", [taskRow()]);
        const sent = [];
        const origSend = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = (m, cb) => { sent.push(m); cb?.({ error: "no worker in this test" }); };
        try {
            services.installServices(hostServices({}, webPlatform, { tasks: { runtime: fixture.runtime, list: fixture.list, cancel: fixture.cancel, tail: fixture.tail } }));
            const ans = await services.services().taskTail("local:aaaa0001", "aaaa0001", "t-one");
            assert.equal(ans?.status, "running", `the demo host's fixture tail did not answer its row: ${JSON.stringify(ans)}`);
            assert.equal(fixture.tailCalls.length, 1, "the fixture did not record the tail ask");
            assert.deepEqual(sent, [], "the demo host's fixture tail sent a message to a worker");
        } finally {
            chrome.runtime.sendMessage = origSend;
        }

        const hh = taskServices([], { status: "done", text: "" });
        let el = draw({ running: 2, waiting: 0 });
        assert.ok(el.querySelector(".composer-tools .tasks-pill"), "the extension's composer drew no pill in its tools row for two running tasks");
        assert.equal(el.querySelector(".tasks-pill .tp-pill-text").textContent, "2 tasks");
        el = draw({ running: 0, waiting: 1 });
        assert.equal(el.querySelector(".composer-tools .tasks-pill .tp-pill-text")?.textContent, "1 result waiting");
        el = draw({ running: 0, waiting: 0 });
        assert.equal(el.querySelector(".tasks-pill"), null, "no background work, no pill");
        assert.equal(hh.calls.length, 0, "drawing the pill asked TASK_TAIL");
    } finally {
        render(null, root());
        services.installServices(ext);
    }
});

test("RED TEAM (TASK_TAIL): a detail open on a running task clears its drawn output when the next read brings none, and draws it again when the read brings it back", T, async () => {
    const MARK = "PRIV-MARK-7";
    const hh = taskServices([taskRow()], { status: "running", text: `before ${MARK} after` });
    const s = { id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "running" };
    try {
        const el = mount(h(L.TasksTab, { s }));
        assert.ok(await waitFor(() => el.querySelector(".task-row")), "the row drew from the feed");
        const disc = el.querySelector("button.task-disc");
        assert.ok(disc, "an openable row has its disclosure toggle (stage 2)");
        disc.click();
        assert.ok(await waitFor(() => (el.querySelector(".task-out")?.textContent ?? "").includes(MARK)), `the detail drew no tail text: ${el.querySelector(".task-out")?.textContent}`);
        assert.deepEqual(hh.calls[0], ["local:aaaa0001", "aaaa0001", "t-one"], "the detail asked services().taskTail with the row's owner triple");
        // Privacy switched on at the worker: the next read brings no text.
        hh.setTail({ status: "running", text: null, absent: "Hidden while privacy mode covers this page." });
        assert.ok(await waitFor(() => !(el.querySelector(".task-out")?.textContent ?? "").includes(MARK), 4500), `the output an earlier read drew stayed on screen: ${el.querySelector(".task-out")?.textContent}`);
        // Switched off: the next read brings it back and it draws.
        hh.setTail({ status: "running", text: `back ${MARK} again` });
        assert.ok(await waitFor(() => (el.querySelector(".task-out")?.textContent ?? "").includes(`back ${MARK} again`), 4500), `the output did not draw again once the read brought it back: ${el.querySelector(".task-out")?.textContent}`);
    } finally {
        render(null, root());
        services.installServices(ext);
    }
});

test("RED TEAM (TASK_TAIL): a task's output, summary and owner draw as text in both places a row is drawn — the output box holds no element but an http(s) link and the VisibleText marker", T, async () => {
    const { LinkedLine } = await import("../src/sidebar/transcript/render-panel.tsx");
    const HOSTILE = `<img src=x onerror="window.__pwned=1"> <b>bold</b> [open](https://evil.example) [tasks](window-ml:tasks) https://evil.example/raw \u202eexe.txt`;
    const MORE = `javascript:alert(1) data:text/html,x window-ml:tasks [click here](https://evil.example/label-path) https://a.example/\u200bpath https://b.example/\u202eexe.txt https://good.com@evil.com/`;
    const SUMMARY = `<b>bold</b> [x](https://evil.example) \u202eexe.txt`;
    // VisibleText draws a bidi or invisible character as its marker; every other character is drawn as printed.
    const asShown = (t) => t.replace("\u202e", "⟨U+202E⟩").replace("\u200b", "⟨U+200B⟩");
    const row1 = taskRow({ id: "t-hostile", status: "done", end: { ms: NOW - 500, code: 0 }, summary: SUMMARY, owner: { session: "local:aaaa0001", run: "aaaa0001", step: 1, gone: false, title: SUMMARY } });
    const row2 = taskRow({ id: "t-hostile-2", status: "done", end: { ms: NOW - 500, code: 0 }, summary: "more shapes", owner: { session: "local:aaaa0001", run: "aaaa0001", step: 2, gone: false, title: "more" } });
    const hh = taskServices([row1, row2], (_s, _r, id) => ({ status: "done", text: id === "t-hostile-2" ? MORE : HOSTILE }));
    const CASES = [
        // The bare address inside `[open](...)` is linked as an address: its text is the address without the bracket.
        { id: "t-hostile", text: HOSTILE, expected: asShown(HOSTILE), links: ["https://evil.example", "https://evil.example/raw"], summary: SUMMARY },
        // Only the address inside `[click here](...)` is a link, never the label; the bidi/invisible addresses, the other schemes and the userinfo address stay text.
        { id: "t-hostile-2", text: MORE, expected: asShown(MORE), links: ["https://evil.example/label-path"] },
    ];
    // The transcript's own LinkedLine: the box's anchors must carry its target and rel, not a copy of them.
    const refHolder = document.createElement("div");
    render(h(LinkedLine, { line: "https://evil.example/raw", visible: "prose" }), refHolder);
    const ref = refHolder.querySelector("a");
    assert.ok(ref && ref.getAttribute("href") === "https://evil.example/raw", "control: the transcript's LinkedLine draws a plain address as a link");
    assert.ok(ref.hasAttribute("target") && ref.hasAttribute("rel"), "control: the transcript's link carries target and rel");
    const ALLOWED = "pre.code, code.hljs, a.out-link, span.ctl-mark";
    const failures = [];
    const check = async (label, el) => {
        assert.ok(await waitFor(() => el.querySelectorAll(".task-row").length >= 2), `${label}: the rows drew from the feed`);
        for (const c of CASES) {
            const rowOf = () => el.querySelector(`.task-row[data-task="${c.id}"]`);
            const where = `${label}/${c.id}`;
            if (c.summary) {
                const rowEl = rowOf();
                assert.ok(rowEl.textContent.includes(c.summary), `${where}: the summary is not drawn as typed`);
                sameNode(rowEl.querySelector("a, img, b, script, iframe"), null, `${where}: the row created markup from its summary or title`);
            }
            const disc = rowOf().querySelector("button.task-disc");
            assert.ok(disc, `${where}: the row has no disclosure toggle (stage 2)`);
            disc.click();
            assert.ok(await waitFor(() => rowOf()?.querySelector(".task-out")?.textContent === c.expected), `${where}: the output text did not draw as printed: ${JSON.stringify(rowOf()?.querySelector(".task-out")?.textContent)}`);
            const out = rowOf().querySelector(".task-out");
            for (const e of out.querySelectorAll("*")) {
                if (!e.matches(ALLOWED)) failures.push(`${where}: the output box holds <${e.tagName.toLowerCase()}${e.className ? ` class="${e.className}"` : ""}>`);
            }
            for (const tag of ["img", "b", "script", "iframe"]) {
                if (out.querySelector(tag)) failures.push(`${where}: the output box holds a <${tag}>`);
            }
            const anchors = [...out.querySelectorAll("a")];
            const texts = anchors.map((a) => a.textContent);
            if (JSON.stringify(texts) !== JSON.stringify(c.links)) failures.push(`${where}: anchors drawn for ${JSON.stringify(texts)}, expected the addresses ${JSON.stringify(c.links)}`);
            for (const a of anchors) {
                const text = a.textContent, href = a.getAttribute("href");
                if (!/^https?:\/\//i.test(href ?? "")) failures.push(`${where}: an anchor to a non-http(s) destination ${JSON.stringify(href)} for ${JSON.stringify(text)}`);
                let resolved = null;
                try { resolved = new URL(text).href; } catch { /* not a URL */ }
                if (resolved !== href) failures.push(`${where}: the text ${JSON.stringify(text)} resolves to ${JSON.stringify(resolved)}, not the anchor's destination ${JSON.stringify(href)}`);
                if (a.getAttribute("target") !== ref.getAttribute("target") || a.getAttribute("rel") !== ref.getAttribute("rel")) failures.push(`${where}: the anchor's target/rel ${JSON.stringify([a.getAttribute("target"), a.getAttribute("rel")])} differ from the transcript's LinkedLine ${JSON.stringify([ref.getAttribute("target"), ref.getAttribute("rel")])}`);
            }
            const marks = [...out.querySelectorAll("span.ctl-mark")];
            const hidden = [...c.text].filter((ch) => ch === "\u202e" || ch === "\u200b");
            if (marks.length !== hidden.length) failures.push(`${where}: ${marks.length} VisibleText markers for ${hidden.length} bidi/invisible characters`);
            const det = rowOf().querySelector(".task-detail");
            assert.ok(det.querySelectorAll("dt").length >= 3, `${where}: control — the row's fields rendered`);
            for (const a of det.querySelectorAll("a")) if (!a.matches(".task-out a.out-link")) failures.push(`${where}: an anchor outside the output box`);
            if (det.querySelector("img, b, script, iframe")) failures.push(`${where}: the detail holds an element made from the text`);
            if (det.innerHTML.includes("<img ")) failures.push(`${where}: markup in the detail innerHTML`);
            if (window.__pwned !== undefined) failures.push(`${where}: an onerror handler ran`);
        }
        render(null, root());
    };
    try {
        const el = mount(h(L.TasksTab, { s: { id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "done" } }));
        await check("Tasks tab", el);
        const el2 = mount(h(L.TasksPage, { store: { index: { value: new Map([["local:aaaa0001", { id: { runtime: "local", hash: "aaaa0001" }, title: SUMMARY }]]) } } }));
        await check("tasks page", el2);
        assert.ok(hh.calls.some((c) => c[2] === "t-hostile") && hh.calls.some((c) => c[2] === "t-hostile-2"), "control: both places asked services().taskTail for both rows");
        assert.deepEqual(failures, [], `the output box broke the rule:\n${failures.join("\n")}`);
    } finally {
        render(null, root());
        render(null, refHolder);
        services.installServices(ext);
    }
});

test("PIN: an address whose host is an IDN written in Unicode is not linked (it stays text); its ASCII xn-- spelling and a case-only host difference are, and each resolves to its href", T, async () => {
    // pin: the printed host and the host the parser would resolve differ in more than case for a Unicode IDN host, so
    // output-links.ts refuses the non-ASCII authority and the address stays text; the ASCII spelling links to the host
    // it prints, and a case-only difference (example.COM) resolves to the same host, which is the property that matters.
    const TEXT = "idn https://b\u00fccher.example/x and https://xn--bcher-kva.example/x and https://example.COM/x";
    const row = taskRow({ id: "t-idn", status: "done", end: { ms: NOW - 500, code: 0 }, summary: "idn", owner: { session: "local:aaaa0001", run: "aaaa0001", step: 3, gone: false, title: "idn" } });
    taskServices([row], { status: "done", text: TEXT });
    try {
        const el = mount(h(L.TasksTab, { s: { id: { runtime: "local", hash: "aaaa0001" }, kind: "agent", status: "done" } }));
        assert.ok(await waitFor(() => el.querySelector('.task-row[data-task="t-idn"]')), "the row drew from the feed");
        const disc = el.querySelector('.task-row[data-task="t-idn"] button.task-disc');
        assert.ok(disc, "the row has no disclosure toggle");
        disc.click();
        const outOf = () => el.querySelector('.task-row[data-task="t-idn"] .task-out');
        assert.ok(await waitFor(() => outOf()?.textContent === TEXT), `the output text did not draw as printed: ${JSON.stringify(outOf()?.textContent)}`);
        const anchors = [...outOf().querySelectorAll("a")];
        assert.deepEqual(anchors.map((a) => a.textContent), ["https://xn--bcher-kva.example/x", "https://example.COM/x"], "the addresses linked: the Unicode IDN host must stay text");
        for (const a of anchors) {
            assert.equal(new URL(a.textContent).href, a.getAttribute("href"), `the anchor's text ${a.textContent} does not resolve to its destination ${a.getAttribute("href")}`);
        }
    } finally {
        render(null, root());
        services.installServices(ext);
    }
});
