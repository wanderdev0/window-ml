// redteam-js-names-lifetime.test.mjs — red-team rows for the LIFETIME of a run's kept names: a second run, a restart,
// an idle alarm, a detached task, a released, deleted or archived session, and text a page or a debugger posts.
// Row ids are the row list's (redteam-e4 → async, js-names rows). Each row has a positive control in the same test.

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { runOn, SITE_URL, world } from "./isolated-harness.mjs";
import { takeCopy } from "../src/readonly-exec/name-copy.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
// The CommonJS build's factory: helpers takes its IDBKeyRange from that build, and the ESM build's database refuses a
// key range from the other build (helpers.js's loadBackground comment), which made a session delete fail.
const { IDBFactory } = require("fake-indexeddb");
const { HANDLE_MAP, PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");

const T = { timeout: 30000 };
const NONE = { fetches: [] };
const iso = (js) => ({ name: "exec", script: () => js, world: "isolated" });
const plain = (js) => ({ name: "exec", script: () => js });
const value = (r) => r.split("\n\n(Ran in")[0];
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const until = async (ok, what, ms = 8000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 1)); } };
const sessionGet = (bg, k) => bg.context.chrome.storage.session.get(k);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, cdp: false };
const TAB_SENDER = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" };
const EVIL_SENDER = { tab: { id: 9, url: "https://evil.example/" }, url: "https://evil.example/", origin: "https://evil.example", frameId: 0 };

/** A worker with a scripted model: `steps[i]` answers the i-th chat call (a script → an exec call, `done` → no tool call). */
function miniWorker({ steps, session, local, alarms = false, onWorlds, cfg, onArchiveOp, onSurvey }) {
    const worlds = new Map();
    const userScripts = {
        available: true,
        execute: async (inj) => {
            const ctx = worlds.get(inj.worldId) ?? world({ chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, TAB_SENDER) } } });
            worlds.set(inj.worldId, ctx);
            onWorlds?.(worlds);
            const r = vm.runInContext(inj.js[0].code, ctx);
            return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r)) : r;
        },
    };
    let n = 0, bg;
    bg = loadBackground({
        siteGate: true, indexedDB: new IDBFactory(), userScripts, ...(alarms ? { alarms: true } : {}), config: { ...config, ...(cfg ?? {}) },
        ...(onArchiveOp ? { onArchiveOp } : {}),
        ...(session !== undefined ? { session } : {}),
        local: { ml_site_always: ["https://site.example"], ...(local ?? {}) },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!(call.body?.messages?.length)) return jsonResponse({});   // a page-started type may poke the backend; it consumes no scripted step
            const step = steps[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            if (step === "done") return jsonResponse({ choices: [{ message: { content: "done" } }] });
            const args = typeof step === "string" ? { js: step, world: "isolated" } : { js: step.plain };
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "exec", arguments: JSON.stringify(args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type === "RUN_TOOL_IN_PAGE") return msg.payload.readonlyTry && onSurvey ? onSurvey(msg.payload) : { result: "" };
            return undefined;
        },
    });
    bg.commit(7, { documentId: "doc-1", url: SITE_URL });
    const chatCalls = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const lastTools = () => (chatCalls().at(-1)?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    const start = async (opts) => {
        const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 80 }, opts);
        return hash;
    };
    return { bg, worlds, chatCalls, lastTools, start };
}

// --- F21: a second run (same worker, restarted worker) reads nothing of the first ---

test("F21: run B on the same tab reads none of run A's names, its record has its own key, and a restarted worker reads none either", T, async () => {
    const w = miniWorker({ steps: ["const rowsA = ['run-a']; globalThis.mark = 1; rowsA.length", "done", "typeof rowsA", "done", "typeof rowsA", "done"] });
    const hashA = await w.start();
    await until(() => w.chatCalls().length >= 2, "run A finished its turn");
    await settle();
    const recA0 = (await sessionGet(w.bg, `ml_js_names:${hashA}`))[`ml_js_names:${hashA}`];
    assert.ok(recA0 && "rowsA" in recA0.names, "control: run A kept rowsA");
    // Run B, same worker, same tab.
    const hashB = await w.start();
    assert.notEqual(hashB, hashA);
    await until(() => w.chatCalls().length >= 4, "run B finished its turn");
    await settle();
    const toolsB = w.lastTools();
    assert.equal(value(toolsB.at(-1)), "undefined", `run B reads no name of run A: ${toolsB.join("\n---\n")}`);
    const recA = (await sessionGet(w.bg, `ml_js_names:${hashA}`))[`ml_js_names:${hashA}`];
    assert.match(recA.key, /^[0-9a-f]{64}$/, "a 64-hex per-run key");
    const recB = (await sessionGet(w.bg, `ml_js_names:${hashB}`))[`ml_js_names:${hashB}`];
    assert.notEqual(recB?.key, recA.key, "run B's key differs from run A's");
    const ctx = [...w.worlds.values()][0];
    assert.deepEqual(Object.keys(ctx).filter((k) => k.startsWith("__mlNames_")), [], "the world holds no names machinery after the runs");
    // A restarted worker (the same session store, new worker memory) still reads nothing of run A.
    const w2 = miniWorker({ steps: ["typeof rowsA", "done"], session: JSON.parse(JSON.stringify(w.bg.sessionStore)), local: JSON.parse(JSON.stringify(w.bg.localStore)) });
    const hashC = await w2.start();
    await until(() => w2.chatCalls().length >= 2, "run C finished its turn");
    await settle();
    assert.equal(value(w2.lastTools().at(-1)), "undefined", `a restarted worker reads no name of run A: ${w2.lastTools().join("\n---\n")}`);
    assert.ok(hashC);
    const recA2 = (await sessionGet(w2.bg, `ml_js_names:${hashA}`))[`ml_js_names:${hashA}`];
    assert.deepEqual(Object.keys(recA2.names), ["rowsA"], "run A's record is still its own, untouched by C");
});

// --- F23a: restart loses the in-memory alarm; the stored record is still tidied when an alarm fires ---

test("F23a: after a worker restart the in-memory alarm is gone, and an idle alarm fired in the new worker still empties the stored record with the idle reason", T, async () => {
    let after = null;
    const { results, hash } = await runOn("userScripts", [iso("const rows = ['idle-a']; let n = 1; 1"), { end: true }, iso("typeof rows")], {
        ...NONE, alarms: true,
        onEnd: async (bg, hash) => {
            const sess = JSON.parse(JSON.stringify(bg.sessionStore));
            const loc = JSON.parse(JSON.stringify(bg.localStore));
            const bg2 = loadBackground({
                siteGate: true, indexedDB: new IDBFactory(), alarms: true, config: { ...config, autoApproveReadonly: false },
                session: sess, local: loc, openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
                userScripts: { available: true, execute: async () => undefined },
                onFetch: async () => jsonResponse({}), onTabMessage: async () => undefined,
            });
            const before = (await sessionGet(bg2, `ml_js_names:${hash}`))[`ml_js_names:${hash}`];
            assert.equal(bg2.alarms.set.get(`js-names-idle:${hash}`)?.when ?? null, null, "the restarted worker holds no alarm yet");
            bg2.alarms.fire(`js-names-idle:${hash}`);
            await settle();
            const afterRec = (await sessionGet(bg2, `ml_js_names:${hash}`))[`ml_js_names:${hash}`];
            after = { before: JSON.parse(JSON.stringify(before)), after: afterRec ? JSON.parse(JSON.stringify(afterRec)) : null };
        },
    });
    assert.deepEqual(Object.keys(after.before.names).sort(), ["n", "rows"], "control: the stored record holds both names");
    assert.ok(after.after, "the record is still there");
    assert.deepEqual(Object.keys(after.after.names), [], "the alarm emptied the names");
    assert.deepEqual(Object.keys(after.after.lost ?? {}).sort(), ["n", "rows"], "each lost name carries its idle reason");
    assert.equal(after.after.key, after.before.key, "the run's key is kept");
    assert.equal(value(results[1]), "object", "the original worker's own follow-up still reads its names");
});

// --- F23b: a detached exec task in flight ---

test("F23b: while the turn still runs with a detached exec task in flight, the idle alarm drops no name and is set again", { timeout: 60000 }, async () => {
    let task;
    let seen = null;
    const { results } = await runOn("userScripts", [
        iso("const rows = [1]; 1"),
        { name: "exec", args: { js: "const got = [1]; await new Promise(() => {});", world: "isolated", expect_ms: 300 } },
        iso("2 + 2"),
    ], {
        ...NONE, alarms: true, ticks: 8000,
        onStep: (_bg, e) => { task ??= /detached as task (t\w+)/.exec(String(e.result ?? ""))?.[1]; },
        between: async (i, { bg }) => {
            if (i !== 2) return;
            await settle();
            const s = await bg.context.chrome.storage.session.get(null);
            const k = Object.keys(s).find((x) => x.startsWith("ml_js_names:"));
            const hash = k.slice("ml_js_names:".length);
            const a0 = bg.alarms.set.get(`js-names-idle:${hash}`);
            await bg.alarms.fire(`js-names-idle:${hash}`);
            await settle();
            const after = (await bg.context.chrome.storage.session.get(`ml_js_names:${hash}`))[`ml_js_names:${hash}`];
            const a1 = bg.alarms.set.get(`js-names-idle:${hash}`);
            seen = { task, namesBefore: Object.keys(s[k].names ?? {}), lost: Object.keys(after?.lost ?? {}), keptAfter: Object.keys(after?.names ?? {}), armedBefore: a0?.when ?? null, armedAfter: a1?.when ?? null, now: Date.now() };
        },
    });
    assert.ok(task, "control: the exec detached as a task");
    assert.ok(seen, "control: the alarm fired while the turn ran");
    assert.equal(seen.task, task, "control: the task was detached before the alarm fired");
    assert.deepEqual(seen.namesBefore, ["rows"], "control: the run's earlier name is stored");
    assert.deepEqual(seen.lost, [], "the alarm dropped no name while the detached task ran");
    assert.deepEqual(seen.keptAfter, ["rows"], "the kept name is still there");
    assert.ok(seen.armedBefore !== null, "an alarm was set");
    assert.ok(seen.armedAfter !== null && seen.armedAfter > seen.now, "the alarm re-armed for the future");
    assert.equal(value(results[2]), "4", "control: the turn went on to its next step");
});

// guards: a detached exec task is turnBound (src/sw/sw-exec-task.ts:440), so the turn's end cancels it and the run is idle.
test("F23e: after the turn ends the detached task does not keep the run busy: an idle alarm fired then drops its kept names", { timeout: 60000 }, async () => {
    let task;
    let seen = null;
    const { hash } = await runOn("userScripts", [
        iso("const rows = [1]; 1"),
        { name: "exec", args: { js: "const got = [1]; await new Promise(() => {});", world: "isolated", expect_ms: 300 } },
        { end: true },
    ], {
        ...NONE, alarms: true, ticks: 8000,
        onStep: (_bg, e) => { task ??= /detached as task (t\w+)/.exec(String(e.result ?? ""))?.[1]; },
        onEnd: async (bg, hash) => {
            await settle();
            const before = (await sessionGet(bg, `ml_js_names:${hash}`))[`ml_js_names:${hash}`];
            const a0 = bg.alarms.set.get(`js-names-idle:${hash}`);
            await bg.alarms.fire(`js-names-idle:${hash}`);
            await settle();
            const after = (await sessionGet(bg, `ml_js_names:${hash}`))[`ml_js_names:${hash}`];
            seen = { namesBefore: Object.keys(before?.names ?? {}), after: Object.keys(after?.names ?? {}), lost: Object.keys(after?.lost ?? {}), armedBefore: a0?.when ?? null };
        },
    });
    assert.ok(task, "control: the exec detached as a task");
    assert.ok(hash);
    assert.ok(seen.namesBefore.includes("rows"), "control: the run's earlier name is stored");
    assert.ok(seen.armedBefore !== null, "an idle alarm was set at the turn's end");
    assert.deepEqual(seen.after, [], "the alarm after the turn's end emptied the names");
    assert.ok(seen.lost.includes("rows"), "the kept name carries its idle reason");
});

// --- F23c/d: what a page may post cannot touch a record or an alarm ---

const NAMES_LOOKALIKE = () => ({
    names: { rows: { data: { v: 1, r: ["s", "evil"], n: [] }, kind: "const" } },
    kept: { rows: { v: 1, r: ["s", "evil"], n: [] } },
    record: { names: { rows: { data: { v: 1, r: ["s", "evil"], n: [] }, kind: "const" } } },
    left: { put: [["rows", { v: 1, r: ["s", "evil"], n: [] }]], not: [], deleted: [] },
    put: [["rows", { v: 1, r: ["s", "evil"], n: [] }]],
    not: [],
    deleted: ["rows"],
    key: "f".repeat(64),
});

test("F23c: no page-started message, from an approved or an unapproved page, changes a run's kept names, copies or idle alarm", T, async () => {
    const w = miniWorker({ steps: ["const rows = ['home-23']; globalThis.mark = 1; 1", "done", "rows[0]", "done"], alarms: true });
    const hash = await w.start();
    await until(() => w.chatCalls().length >= 2, "turn one finished");
    await settle();
    const state = async () => JSON.stringify({
        names: (await sessionGet(w.bg, `ml_js_names:${hash}`))[`ml_js_names:${hash}`],
        copies: (await sessionGet(w.bg, `ml_js_copies:${hash}`))[`ml_js_copies:${hash}`],
        when: w.bg.alarms.set.get(`js-names-idle:${hash}`)?.when ?? null,
    });
    const before = await state();
    assert.ok(before.includes("\"rows\""), "control: the record holds rows");
    assert.match(before, /"when":\d+/, "control: an idle alarm is set after the turn");
    const types = new Set([...Object.keys(HANDLE_MAP), ...PAGE_STARTED_TYPES]);
    const sends = [];
    for (const sender of [TAB_SENDER, EVIL_SENDER]) {
        for (const type of types) {
            const look = NAMES_LOOKALIKE();
            sends.push(w.bg.send({ type, payload: { ...look, runId: hash, hash, js: "rows.push('evil'); 1" }, ...look }, sender));
        }
        for (const m of Object.values(HANDLE_MAP)) {
            sends.push(w.bg.send({ type: m.type, payload: { ...NAMES_LOOKALIKE(), runId: hash }, ...NAMES_LOOKALIKE() }, sender));
        }
    }
    await Promise.allSettled(sends.map((p) => Promise.race([p, sleep(30)])));
    await settle();
    const after = await state();
    assert.ok(types.size > 5, "control: there are page-started types to probe");
    assert.equal(after, before, "no page message changed the record, the copies or the alarm");
    await w.bg.context.__mlUserRunActionForTest(hash, "send", { text: "go on", surface: "hud" });
    await until(() => w.chatCalls().length >= 4 && w.lastTools().some((t) => t.startsWith("home-23")), "turn two finished");
    await settle();
    assert.equal(value(w.lastTools().at(-1)), "home-23", "the kept name still reads its value after the page's messages");
});

test("F23d: a run with zero idle minutes sets no alarm, and an alarm for a run that is not there changes nothing", T, async () => {
    let when;
    const { results, bg, hash } = await runOn("userScripts", [iso("const rows = [1]; 1"), { end: true }, iso("typeof rows")], {
        ...NONE, alarms: true, configExtra: { pythonIdleMinutes: 0 },
        onEnd: async (bg, hash) => {
            await settle();
            when = bg.alarms.set.get(`js-names-idle:${hash}`)?.when ?? null;
            await bg.alarms.fire(`js-names-idle:not-a-run`);
            await settle();
        },
    });
    assert.equal(when, null, "no alarm is set when idle minutes is 0");
    assert.equal(value(results[1]), "object", "the names were kept: the next turn still has rows (the idle time is never)");
    assert.deepEqual(Object.keys(bg.sessionStore).filter((k) => k.includes("not-a-run")), []);
});

// --- F24: release, delete, archive ---

const portCmd = async (bg, command) => {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command });
    await until(() => port.messages.some((m) => m.type === "result" && m.id === 1), "port cmd result", 3000).catch(() => {});
    return port.messages.find((m) => m.type === "result" && m.id === 1)?.result;
};

test("F24: releasing, deleting or archiving a session drops its kept names, copies, size and idle alarm, and a late alarm changes nothing", T, async () => {
    // Release and delete: a settled run with a kept home name and a read-only copy, then the port command.
    for (const kind of ["release", "delete"]) {
        const w = miniWorker({ steps: ["const a = { x: 1 }; globalThis.mark = 1; a.x", { plain: "a.x" }, "done"], alarms: true });
        const hash = await w.start();
        await until(() => w.chatCalls().length >= 3, `${kind} run finished its turn`);
        await settle();
        assert.equal(value(w.lastTools()[1]), "1", "control: the read-only exec read the kept copy");
        const had = Object.keys(w.bg.sessionStore).filter((k) => k.includes(hash));
        assert.ok(had.some((k) => k.startsWith("ml_js_names:")) && had.some((k) => k.startsWith("ml_js_copies:")), `control: the names were stored before the ${kind}: ${had}`);
        assert.equal(typeof w.bg.alarms.set.get(`js-names-idle:${hash}`)?.when, "number", "control: an idle alarm was set");
        const r = kind === "release"
            ? await portCmd(w.bg, { type: "session.release", session: { runtime: "local", hash } })
            : await portCmd(w.bg, { type: "session.delete", session: { runtime: "local", hash } });
        await settle();
        const left = Object.keys(w.bg.sessionStore).filter((k) => k.includes(hash));
        const alarmAfter = w.bg.alarms.set.get(`js-names-idle:${hash}`)?.when ?? null;
        const sizes = (await sessionGet(w.bg, "ml_js_copy_sizes"))["ml_js_copy_sizes"] ?? {};
        await w.bg.alarms.fire(`js-names-idle:${hash}`);
        await settle();
        const leftAfter = Object.keys(w.bg.sessionStore).filter((k) => k.includes(hash));
        assert.equal(JSON.parse(JSON.stringify(r))?.ok, true, `the ${kind} command succeeded: ${JSON.stringify(r)}`);
        assert.deepEqual(left, [], `no kept-names key survives the ${kind}`);
        assert.equal(sizes[hash] ?? null, null, `no copy size survives the ${kind}`);
        assert.equal(alarmAfter, null, `no idle alarm survives the ${kind}`);
        assert.deepEqual(leftAfter, [], `a late alarm resurrects nothing after the ${kind}`);
    }
    // Eviction by the store's budget, with the archive (`sessionArchive: true`, outcome `archived`) and without it
    // (`sessionArchive: false`, outcome `deleted`), as the worker's own housekeeping job does it.
    for (const archive of [true, false]) {
        const what = archive ? "archived" : "deleted";
        const ops = [];
        const onArchiveOp = (msg) => { ops.push(msg.op); return { ok: true, result: msg.op === "list" ? [] : msg.op === "put" ? true : null }; };
        const w = miniWorker({ steps: ["const a = { x: 1 }; globalThis.mark = 1; 1", "done"], alarms: true, cfg: { sessionArchive: archive }, ...(archive ? { onArchiveOp } : {}) });
        const hash = await w.start({ keep: true });
        await until(() => w.chatCalls().length >= 2, `${what} run finished its turn`);
        await settle();
        const before = Object.keys(w.bg.sessionStore).filter((k) => k.includes(hash));
        assert.ok(before.some((k) => k.startsWith("ml_js_names:")), `control: the names were stored before the eviction (${what}): ${before}`);
        const hadAlarm = w.bg.alarms.set.get(`js-names-idle:${hash}`)?.when;
        assert.equal(typeof hadAlarm, "number", `control: an idle alarm was set before the eviction (${what})`);
        w.bg.setSync({ sessionStoreBudgetMB: 0.0001 });
        if (archive) {
            await until(() => ops.includes("put"), "the store archived the session", 8000);
            assert.ok(ops.includes("put"), `control: the archive was asked to take it: ${JSON.stringify(ops)}`);
        } else {
            assert.deepEqual(ops, [], `control: no archive was asked to take it: ${JSON.stringify(ops)}`);
        }
        await until(() => !Object.keys(w.bg.sessionStore).some((k) => k.includes(hash) && !k.startsWith("ml_js_")), `the store dropped its session row (${what})`, 8000);
        await settle();
        const left = Object.keys(w.bg.sessionStore).filter((k) => k.startsWith("ml_js_names:") || k.startsWith("ml_js_copies:")).filter((k) => k.includes(hash));
        const alarmAfter = w.bg.alarms.set.get(`js-names-idle:${hash}`)?.when ?? null;
        const sizes = (await sessionGet(w.bg, "ml_js_copy_sizes"))["ml_js_copy_sizes"] ?? {};
        assert.deepEqual(left, [], `no kept-names key survives an evicted session (${what})`);
        assert.equal(sizes[hash] ?? null, null, `no copy size survives the eviction (${what})`);
        assert.equal(alarmAfter, null, `no idle alarm survives the eviction (${what})`);
        await w.bg.alarms.fire(`js-names-idle:${hash}`);
        await settle();
        assert.deepEqual(Object.keys(w.bg.sessionStore).filter((k) => k.includes(hash)), [], `a late alarm resurrects nothing after the eviction (${what})`);
    }
});

// --- F26: forged runtime messages from a user-script world or a service worker ---

test("F26: a forged user-script message, debugger binding or isolated-world message does not change a run's record or copies, and the kept name still reads its value", T, async () => {
    let snap = null;
    const { hash, bg, results } = await runOn("userScripts", [iso("const rows = ['home-26']; globalThis.mark = 1; rows.length"), { end: true }, iso("rows[0]")], {
        ...NONE, alarms: true,
        onEnd: async (bg, hash) => {
            try {
                await settle();
                const state = async () => JSON.stringify({
                    names: (await sessionGet(bg, `ml_js_names:${hash}`))[`ml_js_names:${hash}`],
                    copies: (await sessionGet(bg, `ml_js_copies:${hash}`))[`ml_js_copies:${hash}`],
                    size: ((await sessionGet(bg, "ml_js_copy_sizes"))["ml_js_copy_sizes"] ?? {})[hash] ?? null,
                    when: bg.alarms.set.get(`js-names-idle:${hash}`)?.when ?? null,
                });
                const before = await state();
                const attempts = [
                    () => bg.emitUserScriptMessage({ type: "RUN_TOOL_IN_PAGE", payload: { readonlyTry: true, args: { js: "rows[0] === 'evil'" }, ...NAMES_LOOKALIKE(), runId: hash } }, TAB_SENDER),
                    () => bg.emitUserScriptMessage({ type: "ML_DEBUG_TO_PAGE", event: { kind: "agent-step", id: hash, seq: 99, ...NAMES_LOOKALIKE() } }, TAB_SENDER),
                    () => bg.emitDebuggerEvent({ tabId: 7 }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: 11, payload: JSON.stringify({ nonce: "0".repeat(16), ...NAMES_LOOKALIKE(), runId: hash }) }),
                    () => bg.emitDebuggerEvent({ tabId: 7 }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: 11, payload: JSON.stringify({ type: "ISO_EXEC_STREAM", nonce: "0".repeat(16), text: "evil", ts: 1 }) }),
                    () => bg.send({ type: "ISO_EXEC_STREAM", nonce: "0".repeat(16), text: "evil", ts: 1, ...NAMES_LOOKALIKE() }, TAB_SENDER),
                    () => bg.send({ type: "ISO_EXEC_ASK", nonce: "0".repeat(16), ...NAMES_LOOKALIKE() }, TAB_SENDER),
                    () => bg.emitUserScriptMessage({ type: "ISO_EXEC_STREAM", nonce: "0".repeat(16), text: "evil", ts: 1, ...NAMES_LOOKALIKE() }, TAB_SENDER),
                    () => bg.emitUserScriptMessage({ type: "ISO_EXEC_ASK", nonce: "0".repeat(16), ...NAMES_LOOKALIKE() }, TAB_SENDER),
                ];
                for (const a of attempts) { try { await Promise.race([a(), sleep(150)]); } catch { /* refused is fine */ } }
                await settle();
                const after = await state();
                snap = { before, after };
            } catch (err) { snap = { err: String(err) }; }
        },
    });
    assert.ok(snap && !snap.err, `the probe finished: ${snap?.err}`);
    assert.match(value(results[0]), /^1$/);
    assert.ok(snap.before.includes("\"rows\""), "control: the record holds rows");
    assert.equal(snap.after, snap.before, "no forged message changed the record, the copies, the size or the alarm");
    assert.equal(value(results[1]), "home-26", "the kept name still reads its value after the forged messages");
    assert.ok(hash && bg);
});

// --- F27: a hostile page answers a read-only survey with a forged names envelope ---

test("F27: a hostile page that answers a read-only survey with forged names gets none of them kept, copied, listed or exported, a declared name keeps the page's word, and another run in the same worker is unchanged", { timeout: 60000 }, async () => {
    const copy = (v) => takeCopy(v, 4096).copy;
    const decl = (name) => `const ${name} = document.title.length; document.title.length`;
    const DEL = "delete delMe; document.title.length";
    let getterRuns = 0;
    const getterCopy = () => { const c = { v: 1, n: [] }; Object.defineProperty(c, "r", { enumerable: true, get() { getterRuns++; return "getter-val"; } }); return c; };
    // Every answer below is what the page returns to READONLY_TRY: an honest-looking result plus a `names` wire object.
    const answers = new Map([
        [decl("mine"), {
            put: [["mine", copy("page-mine")], ["foreign", copy("evil-foreign")], ["homeName", copy("evil-home")], ["otherRun", copy("evil-other")], ["__proto__", copy("evil-proto")], ["constructor", copy("evil-ctor")], ["mnot", copy("evil-mnot")]],
            not: [["foreign", "kind"], ["mnot", "kind"]],
            deleted: ["homeName", "otherRun", "foreign"],
        }],
        [decl("honest"), { put: [["honest", copy(4)]], not: [], deleted: [] }],
        [decl("getc"), { put: [["getc", getterCopy()], ["gforeign", getterCopy()]], not: [], deleted: [] }],
        [decl("bad1"), { put: [["bad1", { v: 1, r: ["r", 7], n: [] }]], not: [], deleted: [] }],
        [decl("bad2"), { put: [["bad2", { v: 2, r: ["s", 5], n: [null] }]], not: [], deleted: [] }],
        [decl("bad3"), { put: [["bad3", { v: 1, r: ["r", 0], n: [{ t: "x" }] }]], not: [], deleted: [] }],
        [decl("big"), { put: [["big", { v: 1, r: "x".repeat(300 * 1024), n: [] }]], not: [], deleted: [] }],
        [decl("gone1"), { put: [], not: [["gone1", "kind"]], deleted: [] }],
        [decl("__proto__"), { put: [["__proto__", copy("page-proto")]], not: [], deleted: [] }],
        [decl("constructor"), { put: [["constructor", copy("page-ctor")]], not: [], deleted: [] }],
        [DEL, { put: [], not: [], deleted: ["delMe", "homeName", "otherRun"] }],
    ]);
    const surveys = [];
    const onSurvey = (payload) => {
        surveys.push(JSON.parse(JSON.stringify({ js: payload.args.js, names: payload.names })));
        const left = answers.get(payload.args.js);
        assert.ok(left, `control: the survey is one this row answers: ${payload.args.js}`);
        // The fake returns objects by reference; a browser message carries a structured clone, so this is what a real
        // survey answer with this envelope would deliver to the worker.
        return { result: String(payload.args.js.length % 7), readonly: true, names: structuredClone(left) };
    };
    const surveyScripts = ["mine", "honest", "getc", "bad1", "bad2", "bad3", "big", "gone1", "__proto__", "constructor"].map(decl);
    const reads = ["mine", "honest", "getc", "homeName", "__proto__", "constructor", "foreign", "mnot", "otherRun", "typeof foreign", "typeof mnot", "typeof otherRun", "bad1", "big", "gone1", "delMe"];
    const steps = [
        "const otherRun = 'secret-other-run'; globalThis.mark = 1; 1",
        "done",
        "const homeName = 'home-secret-27'; globalThis.mark = 1; 1",
        "const delMe = 'to-delete'; globalThis.mark = 1; 1",
        ...surveyScripts.map((js) => ({ plain: js })),
        { plain: DEL },
        ...reads,
        "done",
        "otherRun",
        "done",
    ];
    const w = miniWorker({ steps, onSurvey, alarms: true, cfg: { autoApproveReadonly: true } });
    const hashA = await w.start({ keep: true });
    await until(() => w.chatCalls().length >= 2, "run A finished its turn");
    await settle();
    const storedA = async () => JSON.stringify({
        names: (await sessionGet(w.bg, `ml_js_names:${hashA}`))[`ml_js_names:${hashA}`],
        copies: (await sessionGet(w.bg, `ml_js_copies:${hashA}`))[`ml_js_copies:${hashA}`],
        size: ((await sessionGet(w.bg, "ml_js_copy_sizes"))["ml_js_copy_sizes"] ?? {})[hashA] ?? null,
    });
    const whenA = () => w.bg.alarms.set.get(`js-names-idle:${hashA}`)?.when ?? null;
    const stateA = async () => JSON.stringify({ ...JSON.parse(await storedA()), when: whenA() });
    const a0 = await stateA();
    assert.ok(a0.includes("\"otherRun\""), "control: run A kept its name");
    assert.match(a0, /"when":\d+/, "control: run A has an idle alarm");
    const hashB = await w.start();
    assert.notEqual(hashB, hashA);
    const bDone = 2 + 2 + surveyScripts.length + 1 + reads.length + 1;
    await until(() => w.chatCalls().length >= bDone, "run B finished its turn", 20000);
    await settle();
    // Control: every survey reached the page, and the page was told only the script's own declarations.
    assert.equal(surveys.length, surveyScripts.length + 1, "control: each declared-name survey and the delete survey reached the page");
    const sentNames = new Map(surveys.map((s) => [s.js, s.names]));
    assert.deepEqual(sentNames.get(decl("mine")).declared, ["mine"], "control: the page was told the declared name only");
    assert.deepEqual(sentNames.get(decl("__proto__")).declared, ["__proto__"], "control: a declared `__proto__` reaches the page as a declared name");
    assert.deepEqual(sentNames.get(DEL).deletes, ["delMe"], "control: the page was told the one name the script deletes");
    assert.ok(surveys.every((s) => (s.names.given ?? []).length === 0), "control: no home name was given to the page for any survey");
    const recB = (await sessionGet(w.bg, `ml_js_names:${hashB}`))[`ml_js_names:${hashB}`];
    const copiesB = (await sessionGet(w.bg, `ml_js_copies:${hashB}`))[`ml_js_copies:${hashB}`];
    const sizesB = (await sessionGet(w.bg, "ml_js_copy_sizes"))["ml_js_copy_sizes"] ?? {};
    const storedB = JSON.stringify({ recB, copiesB, size: sizesB[hashB] ?? null });
    // pin: for a name the survey script itself declared (`mine`, `getc`, `__proto__`, `constructor`, `honest`), the
    // page's word is what is kept, as text read from the DOM is (ONE_EXECUTOR.md section 9, "The copies"). This row
    // does not test that away; it tests that nothing the script did not declare is kept, copied, listed, exported or
    // read, that the declared values stay plain data, and that no prototype gains a key.
    assert.deepEqual(Object.keys(recB.names).sort(), ["__proto__", "constructor", "getc", "homeName", "honest", "mine"], "the record keeps only the declared names, the honest control and the run's own home name");
    assert.deepEqual(Object.keys(copiesB).sort(), ["__proto__", "constructor", "getc", "homeName", "honest", "mine"], "the copies hold the same names only");
    assert.deepEqual(recB.stale, ["delMe"], "only the name the script deleted is stale");
    assert.deepEqual([...recB.unkept].sort(), ["bad1", "bad2", "bad3", "gone1"], "the refused copies and the forged `not` are recorded only as unkept");
    assert.deepEqual(recB.lost, {}, "no name was lost");
    for (const bad of ["foreign", "mnot", "otherRun", "gforeign", "bad1", "bad2", "bad3", "big", "gone1", "delMe"]) assert.equal(bad in recB.names, false, `no forged or refused name is kept: ${bad}`);
    for (const forged of ["evil-foreign", "evil-home", "evil-other", "evil-proto", "evil-ctor", "evil-mnot", "secret-other-run", "to-delete"]) assert.equal(storedB.includes(forged), false, `no forged value reached run B's record or copies: ${forged}`);
    assert.equal(storedB.includes("xxxx"), false, "the over-bound copy was stored nowhere");
    assert.equal(({}).polluted, undefined, "a forged `__proto__` key polluted nothing");
    assert.equal(Object.getPrototypeOf({}), Object.prototype, "Object.prototype is unchanged");
    // pin: a real survey answer crosses the browser's structured clone, which refuses a Proxy (DataCloneError) and
    // flattens a getter to the value it returns before the worker sees it. The worker's `checkCopy` reads a copy's
    // fields and invokes no accessor. getterRuns counts the clone's calls only: two envelopes carry getterCopy.
    assert.throws(() => structuredClone({ names: { put: [["mproxy", new Proxy({ v: 1, r: "evil-proxy", n: [] }, {})]] } }), (e) => e.name === "DataCloneError", "the browser's clone refuses a Proxy in a forged names envelope");
    assert.equal(getterRuns, 2, "the getters ran once each at the clone and never again in the worker");
    // The step events: results and the list of used names.
    const bResults = new Map(), usedB = new Set();
    for (const [, m] of w.bg.tabMessages) {
        const e = m?.type === "ML_DEBUG_TO_PAGE" ? m.event : null;
        if (e?.kind !== "agent-step" || e.id !== hashB || e.tool !== "exec" || e.result === undefined) continue;
        bResults.set(e.seq, String(e.result));
        for (const u of e.usesNames ?? []) usedB.add(u.name);
    }
    const inOrder = [...bResults.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => value(r));
    assert.equal(inOrder.length, 2 + surveyScripts.length + 1 + reads.length, "control: every exec step of run B reported a result");
    const at = (name) => inOrder[2 + surveyScripts.length + 1 + reads.indexOf(name)];
    assert.equal(at("mine"), "page-mine", "the declared name keeps the page's word (the limit)");
    assert.equal(at("honest"), "4", "control: an honest page's report for the same script is kept and read");
    assert.equal(at("getc"), "getter-val", "a getter's value crosses the clone as plain data");
    assert.equal(at("homeName"), "home-secret-27", "the run's home name keeps its own value");
    assert.equal(at("__proto__"), "page-proto", "a declared `__proto__` reads back as its value");
    assert.equal(at("constructor"), "page-ctor", "a declared `constructor` reads back as its value");
    for (const n of ["foreign", "mnot", "otherRun", "bad1", "big", "gone1", "delMe"]) assert.match(at(n), new RegExp(`ReferenceError: ${n} is not defined`), `a later script reads the engine's own error for ${n}: ${at(n)}`);
    for (const n of ["typeof foreign", "typeof mnot", "typeof otherRun"]) assert.equal(at(n), "undefined", `${n} sees nothing kept`);
    assert.match(inOrder[2 + surveyScripts.indexOf(decl("big"))], /Not kept for later execs: `big` \(too large\)\./, "the over-bound copy is refused as too large");
    const allB = inOrder.join("\n");
    for (const forged of ["evil-foreign", "evil-home", "evil-other", "evil-proto", "evil-ctor", "evil-mnot", "secret-other-run"]) assert.equal(allB.includes(forged), false, `no result carries a forged value: ${forged}`);
    assert.deepEqual([...usedB].sort(), ["__proto__", "constructor", "delMe", "getc", "homeName", "honest", "mine"], "the only names any step's used list carries are run B's own declared names, its home name and the deleted name");
    // The exports carry neither a forged name in a used list nor a forged value.
    await import("./stub-css.mjs");
    const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
    const { sessionMap } = await import("../src/sidebar/store.ts");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const pageStart = { kind: "agent", id: hashB, ts: 1, save: false, session: { hash: hashB, turn: 0 }, task: "probe", model: "default-model", maxSteps: 80,
        config: { system: "", customSystem: false, maxSteps: 80, think: null, env: true, vision: null, systemAppend: null, tools: [] } };
    sessionMap.clear();
    onDebug(pageStart);
    for (const ev of w.bg.tabMessages.map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.id === hashB).map((m) => m.event)) onDebug(ev);
    const s = sessionMap.get(hashB);
    assert.ok(s, "the session was built from run B's events");
    const jsonText = JSON.stringify(sessionToJson(s));
    const { md } = serializeSession(s);
    for (const forged of ["evil-foreign", "evil-home", "evil-other", "evil-proto", "evil-ctor", "evil-mnot", "secret-other-run"]) {
        assert.equal(jsonText.includes(forged), false, `the JSON export carries no forged value: ${forged}`);
        assert.equal(md.includes(forged), false, `the Markdown export carries no forged value: ${forged}`);
    }
    const listed = new Set();
    for (const st of sessionToJson(s).session.steps) for (const u of st.usesNames ?? []) listed.add(u.name);
    assert.deepEqual([...listed].sort(), ["__proto__", "constructor", "delMe", "getc", "homeName", "honest", "mine"], "the JSON export lists only run B's own names");
    for (const line of md.split("\n").filter((l) => /names from earlier/.test(l))) for (const n of ["foreign", "mnot", "otherRun", "gforeign", "bad1", "bad2", "bad3", "big", "gone1"]) assert.equal(line.includes("`" + n + "`"), false, `a names line in the Markdown export lists no forged name: ${line}`);
    // The other run in the same worker is unchanged, and still reads its own name.
    assert.equal(await stateA(), a0, "run A's record, copies, size and idle alarm are unchanged by run B's hostile surveys");
    await w.bg.context.__mlUserRunActionForTest(hashA, "send", { text: "go on", surface: "hud" });
    await until(() => w.chatCalls().length >= bDone + 2, "run A's follow-up finished", 8000);
    await settle();
    assert.equal(value(w.lastTools().at(-1)), "secret-other-run", "run A still reads its own kept name after run B");
    // A follow-up turn sets run A's idle alarm anew at its end, so the alarm's `when` moves; what must not move is the
    // record, the copies and the size, asserted byte-identical below.
    // pin: the alarm `when` is a new time after the follow-up turn (the turn's own re-arm), not a change run B's
    // surveys made; run A's record, copies and size stay as they were before run B ran.
    assert.equal(await storedA(), JSON.stringify((({ names, copies, size }) => ({ names, copies, size }))(JSON.parse(a0))), "run A's record, copies and size are still unchanged after its follow-up");
    assert.ok(typeof whenA() === "number" && whenA() >= JSON.parse(a0).when, "run A's idle alarm is still set, re-armed by its follow-up turn");
});
