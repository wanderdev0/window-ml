// scrub-clip-worker.test.mjs — the worker's clip for model-bound text (sw-scrub.ts `clipForModel`): ONE read of the
// config and the registry per call, the model's text scrubbed of both with the token shapes, and the person's key
// (the run log's `key`) built from the same snapshot with forPerson's rule: registered values masked, the backend's own
// secrets kept. A read that fails gives forModel's failure sentence, never the raw text. The window rule itself is
// tests/scrub-clip.test.mjs's.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = await import("fake-indexeddb");

const CONFIG_KEY = "sk-config-key-0123456789";
const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: CONFIG_KEY };
let syncReads = 0;
let syncFails = false;
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => { syncReads++; if (syncFails) throw new Error("sync unreadable"); return { ...(d ?? {}), ...sync }; }, set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { clipForModel, cutSnapshot, forPerson } = await import("../src/sw/sw-scrub.ts");
const { clipHeadTail } = await import("../src/agent/output-clip.ts");
const { formatReadonlyExec } = await import("../src/agent/approval.ts");

/** A value of characters no marker, filler or note holds, so any of them in an output is a fragment. */
const VALUE = "#$%&*()!~@^#$%&*()!~";
const leaks = (text) => [...text].some((c) => "#$%&*()!~@^".includes(c));
_setRegistryForTest([{ name: "SEC", value: VALUE }]);

// --- one snapshot per call ---

test("clipForModel reads the config once per call, for the model's text and the key together", async () => {
    const raw = `${"a".repeat(50)}${VALUE}${"b".repeat(500)}`;
    for (const side of ["head", "tail"]) {
        const before = syncReads;
        await clipForModel(raw, 100, side);
        assert.equal(syncReads - before, 1, `${side}: one config read per call, got ${syncReads - before}`);
    }
});

// --- what each reader gets ---

test("clipForModel: the model's text masks the config's key and the registered value; the key keeps the config's key and masks the value", async () => {
    const raw = `key ${CONFIG_KEY} then ${VALUE} ${"b".repeat(500)}`;
    const r = await clipForModel(raw, 120, "head");
    assert.ok(!r.text.includes(CONFIG_KEY), `the model never reads the config's key: ${JSON.stringify(r.text)}`);
    assert.ok(r.text.includes("[REDACTED:SEC]") && !leaks(r.text), `the model's text masks the value: ${JSON.stringify(r.text)}`);
    assert.ok(r.text.length <= 120, `at most N: ${r.text.length}`);
    assert.ok(r.changed, "a masked text is changed");
    assert.deepEqual(r.counts, { SEC: 1 });
    for (const [at, name] of r.cuts) assert.ok(r.text.startsWith(`[REDACTED:${name}]`, at), `cut at ${at} on its marker`);
    assert.ok(r.key.includes(CONFIG_KEY), `the person's key keeps the backend's own secret: ${JSON.stringify(r.key)}`);
    assert.ok(r.key.includes("[REDACTED:SEC]") && !leaks(r.key), `the key masks the registered value: ${JSON.stringify(r.key)}`);
    assert.ok(r.key.length <= 120, `the key is clipped too: ${r.key.length}`);
});

test("clipForModel: a value the clip would cut in two leaves no fragment in the model's text or the key, head and tail", async () => {
    for (const side of ["head", "tail"]) {
        for (let k = 60; k <= 110; k += 5) {
            const raw = side === "head" ? `${"a".repeat(k)}${VALUE}${"b".repeat(400)}` : `${"b".repeat(400)}${VALUE}${"a".repeat(k)}`;
            const r = await clipForModel(raw, 100, side);
            assert.ok(!leaks(r.text), `${side} k=${k}: model text: ${JSON.stringify(r.text)}`);
            assert.ok(!leaks(r.key), `${side} k=${k}: key: ${JSON.stringify(r.key)}`);
            assert.equal(r.whole, raw.length);
            assert.ok(side === "head" ? r.from === 0 : r.to === raw.length, `${side} k=${k}: the kept span sits at its end`);
        }
    }
});

test("clipForModel: a text with nothing to mask is unchanged and kept to N", async () => {
    const raw = "x".repeat(1000);
    const r = await clipForModel(raw, 100, "head");
    assert.equal(r.text, "x".repeat(100));
    assert.equal(r.changed, false);
    assert.deepEqual(r.counts, {});
    assert.equal(r.key, r.text);
});

// --- a read that fails ---

test("clipForModel: a config read that fails gives forModel's failure sentence; the key, which never needs the config, still masks the registered value", async () => {
    syncFails = true;
    try {
        const raw = `key ${CONFIG_KEY} then ${VALUE} ${"b".repeat(300)}`;
        const r = await clipForModel(raw, 100, "head");
        assert.equal(r.text, "Error: the tool failed (its message could not be checked).");
        assert.ok(r.changed);
        assert.deepEqual(r.counts, {});
        assert.deepEqual(r.cuts, []);
        assert.ok(r.key.includes("[REDACTED:SEC]") && !leaks(r.key), `the key masks the value: ${JSON.stringify(r.key)}`);
        assert.ok(r.key.length <= 100);
    } finally { syncFails = false; }
});

// --- the panel's tail and the model's note, through a real snapshot's cut ---

test("clipHeadTail with the scrub's cut: a registered value straddling the tail window's start leaves no fragment once forPerson masks the kept text", async () => {
    const cut = await cutSnapshot();
    assert.ok(cut, "the snapshot read the config and the registry");
    const cap = 200, head = 50, tail = cap - head;
    for (let d = 1; d < VALUE.length; d++) {
        // The tail window starts `d` characters into the value: text.length - tail = 400 + d.
        const text = `${"b".repeat(400)}${VALUE}${"a".repeat(tail - VALUE.length + d)}`;
        const out = forPerson(clipHeadTail(text, cap, head, cut));
        assert.ok(!leaks(out), `d=${d}: the panel's tail carries no fragment: ${JSON.stringify(out.slice(-tail - 20))}`);
        assert.ok(leaks(forPerson(clipHeadTail(text, cap, head))), `d=${d}: control: the plain clip splits the value`);
    }
});

test("the model's console clip with the scrub's cut says how many characters it kept: the note counts the cut, not the cap", async () => {
    const cut = await cutSnapshot();
    for (const k of [481, 490, 499]) {
        const line = `${"a".repeat(k)}${VALUE}${"b".repeat(100)}`;
        const f = formatReadonlyExec("1", [line], undefined, 0, undefined, undefined, cut);
        const m = /([^\n]*)… \[first (\d+) of (\d+) chars\]/.exec(f.result);
        assert.ok(m, `k=${k}: the clip's note: ${JSON.stringify(f.result.slice(0, 80))}`);
        assert.equal(Number(m[3]), line.length, `k=${k}: of the whole line`);
        assert.equal(Number(m[2]), k, `k=${k}: the note counts the ${k} characters kept, which stop before the value`);
        assert.equal(m[1], "a".repeat(k), `k=${k}: and that is what was kept`);
    }
});

// --- the CDP exec: a registered value inside one of the config's secrets ---

// A registered value can lie inside the API key or the server's host. The text the model reads must be masked in ONE
// pass over both (forModel's): a registry pass first splits the config secret, and a second pass then matches neither piece.
const API_KEY = "sk-live-0123456789abcdefLONGKEY";
const HOST = "owui.internal-box.example";
const CHAT_URL = `https://${HOST}:3000/api/chat/completions`;
const INSIDE = [{ name: "KEYPART", value: "0123456789abcdef" }, { name: "HOSTPART", value: "internal-box.example" }];
const LOGGED = `key=${API_KEY} url=https://${HOST}:3000`;
/** Whether 4+ consecutive characters of `secret` appear in `text`. */
const leaksOf = (text, secret) => { for (let i = 0; i + 4 <= secret.length; i++) if (text.includes(secret.slice(i, i + 4))) return true; return false; };

test("cdpEval: a registered value inside the config's API key and inside its server host leaves no part of either secret in `text`", { timeout: 30000 }, async () => {
    const { cdpEval, releaseDebugger } = await import("../src/sw/sw-cdp.ts");
    const listeners = new Set();
    const ctx = vm.createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, setTimeout, Date });
    vm.runInContext("globalThis.window = globalThis", ctx);
    const had = { permissions: globalThis.chrome.permissions, webNavigation: globalThis.chrome.webNavigation, debugger: globalThis.chrome.debugger, sync: { ...sync } };
    globalThis.chrome.permissions = { contains: async () => true };
    globalThis.chrome.webNavigation = { getFrame: async () => ({ documentId: "doc-7", frameId: 0 }) };
    globalThis.chrome.debugger = {
        attach: async () => {}, detach: async () => {},
        onDetach: { addListener: () => {} },
        onEvent: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
        sendCommand: async (_t, method, params = {}) => {
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
            if (method === "Runtime.enable") { [...listeners].forEach((fn) => fn({ tabId: 7 }, "Runtime.executionContextCreated", { context: { id: 1, auxData: { isDefault: true, frameId: "F1" } } })); return {}; }
            if (method !== "Runtime.evaluate") return {};
            try {
                const v = await vm.runInContext(params.expression, ctx);
                return { result: { value: v === undefined ? undefined : JSON.parse(JSON.stringify(v)) } };
            } catch (e) {
                return { exceptionDetails: { text: "Uncaught", executionContextId: 1, exception: { description: String(e?.stack ?? e) } } };
            }
        },
    };
    Object.assign(sync, { apiKey: API_KEY, chatUrl: CHAT_URL });
    _setRegistryForTest(INSIDE);
    try {
        const r = await cdpEval(7, "doc-7", `console.log(${JSON.stringify(LOGGED)}); return 1`);
        assert.equal(r.ok, true, `cdpEval answered: ${JSON.stringify(r)}`);
        assert.ok(!leaksOf(r.text, API_KEY), `no part of the API key: ${JSON.stringify(r.text)}`);
        assert.ok(!leaksOf(r.text, HOST), `no part of the server's host: ${JSON.stringify(r.text)}`);
    } finally {
        releaseDebugger(7);
        _setRegistryForTest([{ name: "SEC", value: VALUE }]);
        for (const k of Object.keys(sync)) delete sync[k];
        Object.assign(sync, had.sync);
        globalThis.chrome.permissions = had.permissions;
        globalThis.chrome.webNavigation = had.webNavigation;
        globalThis.chrome.debugger = had.debugger;
    }
});

test("the CDP fallback in the worker: a registered value inside the config's API key and server host leaves no part of either in the model's tool result, and the call has one scrub record", { timeout: 30000 }, async () => {
    const SCRIPT = `console.log("from page"); return 1`;
    const SITE = "https://site.example/page";
    let bg, hash, turns = 0;
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(),
        config: { chatUrl: CHAT_URL, apiKey: API_KEY, model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, cdp: true },
        local: { ml_site_always: ["https://site.example"], ml_secret_registry: INSIDE },
        openTabs: [{ id: 7, url: SITE, title: "Site" }],
        onDebuggerCommand: async (method, params) => (method === "Runtime.evaluate" && /__mlWrapped/.test(params.expression)
            ? { result: { value: { __mlWrapped: true, v: "1", logs: [LOGGED], dropped: 0 } } }
            : undefined),
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return turns++
                ? jsonResponse({ choices: [{ message: { content: "done" } }] })
                : jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: SCRIPT }) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            if (msg.payload.name === "exec") return { result: "Error: this page blocks eval (CSP)", cdpExec: { source: SCRIPT } };
            return { result: "ok" };
        },
    });
    ({ hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud" }));
    const ended = () => bg.tabMessages.map((a) => a[1]).find((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash);
    for (let i = 0; i < 3000 && (turns < 2 || !ended()); i++) await new Promise((r) => setTimeout(r, 0));
    const last = bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1)?.body?.messages ?? [];
    const results = last.filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
    assert.equal(results.length, 1, "one tool result");
    assert.match(results[0], /from page|key=/, `control: the CDP run's console reached the result: ${JSON.stringify(results[0])}`);
    assert.ok(!leaksOf(results[0], API_KEY), `no part of the API key: ${JSON.stringify(results[0])}`);
    assert.ok(!leaksOf(results[0], HOST), `no part of the server's host: ${JSON.stringify(results[0])}`);
    const recs = (await bg.context.__mlRunLog.all()).filter((e) => e.subsystem === "tool" && e.kind === "scrubbed" && e.detail?.tool === "exec");
    assert.equal(recs.length, 1, `one scrub record for the call: ${JSON.stringify(recs.map((e) => e.detail))}`);
});
