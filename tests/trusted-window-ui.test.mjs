// trusted-window-ui.test.mjs — what our own UI in a tab says made each decision, what it does with a refusal, and that no send or write of the sidebar's goes unaccounted for.
//
// The worker's half of the rule is tests/trusted-window.test.mjs. Here the BUILT panel/card app (dist/sidebar-app.js) and
// the BUILT shell (dist/content.js, dist/sidebar-shell.js) run in jsdom against a worker each row plays.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tsMorphCommon from "@ts-morph/common";

import { SH_FACTS, T, REFUSED, fire, mouse, keydown, press, otherInput, assertMade, until, turns, deferred, ui, STEP, GRANTS, gated, shAsk, nested, decked, unheld, pressRows, approval, settings, decides, section, WORKER, settled } from "./trusted-window-ui-harness.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld, FakeMessageChannel, FakeMessageEvent } = require("./helpers");
const { agentStart, agentStep, agentResult, openSettings, untilUnheld, actInCard } = require("./sidebar-helpers");
const { JSDOM } = require("jsdom");

after(closeSidebarWorlds);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));

// --- the runs the gate rows answer ---

const FILES_RULE = { tool: "propose_files_rule", renderIn: { type: "files-rule", effect: "hide", title: "t", reason: "r", rule: "*.env", before: [], paths: [".env"], after: [], always: true } };
const REFUSED_PKG = { tool: "python_install", arguments: { name: "attrs" }, renderIn: { type: "packages", ecosystem: "pypi", request: { name: "attrs" }, verdict: { ok: false, reason: "not-on-index", at: "attrs" } } };

const REVEALS = { why: { line: "Asking because ps shows other processes.", detail: "d", cause: "reveals", program: "ps" },
    facts: { ...SH_FACTS, argv: ["ps", "-ef"], effects: [], described: true, reveals: { what: "processes", program: "ps", allowed: false } } };

const startAsk = (hash) => ({ kind: "agent-start-ask", id: hash, ts: Date.now(), save: false, session: { hash, turn: 0 },
    ask: { requestId: `req-${hash}`, kind: "start", origin: "https://site.example", task: "Summarise", lines: [{ text: "Read this page" }], pageTools: false, model: "m", budget: 4, pageTurns: 10, since: Date.now(), expiresMs: 180000 } });
/** A world with a site's start ask, its buttons armed. */
async function starting({ card, hold }) {
    const u = await ui({ card });
    if (hold) {
        u.win.IntersectionObserverEntry = class { get isVisible() { return true; } };
        u.win.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe() { void hold.promise.then(() => this.cb([new u.win.IntersectionObserverEntry()])); } disconnect() {} };
    }
    await u.w.dispatch(startAsk("s1"));
    await u.w.flush();
    if (!card) { await u.row(); await u.w.flush(); }
    await until(() => { const b = u.$(".start-foot button.appr-btn.yes, .start-foot button.appr-btn.no"); return b && !b.disabled; }, "the start card to arm", 800);
    return u;
}

// --- A: a message from a deciding control says what made it ---

const decision = (u) => u.toHost("startDecision")[0];

pressRows([
    { name: "card gate, Approve", world: () => gated({ card: true }), control: (u) => u.button("Approve", ".card-foot"), msg: approval },
    { name: "card gate, Deny", world: () => gated({ card: true }), control: (u) => u.button("Deny", ".card-foot"), msg: approval },
    { name: "card gate, Keep", world: () => gated({ card: true, step: GRANTS }), control: (u) => u.button("Keep", ".card-foot"), msg: approval },
    { name: "card gate, a hiding rule's Always", world: () => gated({ card: true, step: FILES_RULE }), control: (u) => u.button("Always", ".card-foot"), msg: approval },
    { name: "card gate, a refused package's Dismiss", world: () => gated({ card: true, step: REFUSED_PKG }), control: (u) => u.button("Dismiss", ".card-foot"), msg: approval },
    { name: "transcript gate, Approve", world: () => gated({}), control: (u) => u.button("Approve", ".appr-row"), msg: approval },
    { name: "transcript gate, Deny", world: () => gated({}), control: (u) => u.button("Deny", ".appr-row"), msg: approval },
    { name: "transcript gate, Keep", world: () => gated({ step: GRANTS }), control: (u) => u.button("Keep", ".appr-row"), msg: approval },
    { name: "transcript gate, a hiding rule's Always", world: () => gated({ step: FILES_RULE }), control: (u) => u.button("Always", ".appr-row"), msg: approval },
    { name: "nested ask on the card, Approve", world: () => nested({ card: true }), control: (u) => u.button("Approve", ".ask"), msg: approval },
    { name: "nested ask on the card, Deny", world: () => nested({ card: true }), control: (u) => u.button("Deny", ".ask"), msg: approval },
    { name: "nested ask in the transcript, Approve", world: () => nested({}), control: (u) => u.button("Approve", ".ask"), msg: approval },
    { name: "task ask deck, Approve", world: decked, control: async (u) => { await unheld(u); return u.button("Approve", ".task-ask-card"); }, msg: approval },
    { name: "task ask deck, Deny", world: decked, control: async (u) => { await unheld(u); return u.button("Deny", ".task-ask-card"); }, msg: approval },
    { name: "task ask deck, Deny the rest", world: decked, control: async (u) => { await unheld(u); return u.$(".task-ask-rest"); }, msg: approval },
    { name: "start card on the card, Allow", world: () => starting({ card: true }), control: (u) => u.button("Allow this agent", ".start-foot"), msg: decision },
    { name: "start card on the card, Always", world: () => starting({ card: true }), control: (u) => u.button("Always allow", ".start-foot"), msg: decision },
    { name: "start card on the card, Deny", world: () => starting({ card: true }), control: (u) => u.button("Deny", ".start-foot"), msg: decision },
    { name: "start card in the sidebar, Allow", world: () => starting({}), control: (u) => u.button("Allow this agent", ".start-foot"), msg: decision },
]);

// The gate's × answers on the press itself.
for (const [name, opts, sel] of [["the card header's ×", {}, ".card-head .card-x"], ["a second run's header ×", { step: GRANTS }, ".card-x[aria-label='Deny']"]]) {
    test(`${name} on a waiting gate: by the pointer`, T, async () => {
        const u = await gated({ card: true, ...opts });
        const ev = mouse(u.win, await u.el(sel), "pointerdown");
        assertMade(u.win, await until(() => approval(u), "the deny"), "pointer", ev);
        assert.equal(approval(u).decision, false);
    });
}

for (const [name, key, init, step, ok] of [
    ["Enter", "Enter", {}, {}, true], ["Escape", "Escape", {}, {}, false],
    ["Cmd+K", "k", { metaKey: true }, GRANTS, true], ["Ctrl+K", "k", { ctrlKey: true }, GRANTS, true],
]) {
    test(`the card's own ${name} on a waiting gate: by a key`, T, async () => {
        const u = await gated({ card: true, step });
        await actInCard(u.win);
        const ev = keydown(u.win, u.doc.body, key, init);
        const m = await until(() => approval(u), "the answer");
        assert.equal(m.decision, ok);
        assertMade(u.win, m, "key", ev);
    });
}
for (const [name, key, ok] of [["Enter", "Enter", true], ["Escape", "Escape", false]]) {
    test(`the card's own ${name} on a nested ask: by a key`, T, async () => {
        const u = await nested({ card: true });
        await u.el(".ask");
        await actInCard(u.win);
        const ev = keydown(u.win, u.doc.body, key);
        const m = await until(() => approval(u), "the answer");
        assert.equal(m.decision, ok);
        assertMade(u.win, m, "key", ev);
    });
}

const cardNote = async () => { const u = await gated({ card: true }); (await u.el(".appr-deny-more")).click(); await u.el(".card-deny-note textarea"); return u; };
pressRows([
    { name: "card deny note, Deny with this", world: cardNote, control: (u) => u.button("Deny with this"), msg: approval },
    { name: "transcript deny dialog, Deny with this", world: async () => { const u = await gated({}); (await u.el(".appr-deny-more")).click(); await u.el("textarea.appr-say"); return u; }, control: (u) => u.button("Deny with this"), msg: approval },
]);
for (const [mod, init] of [["Ctrl", { ctrlKey: true }], ["Cmd", { metaKey: true }]]) {
    test(`card deny note, ${mod}+Enter in the field: by a key`, T, async () => {
        const u = await cardNote();
        const ev = keydown(u.win, u.$(".card-deny-note textarea"), "Enter", init);
        assertMade(u.win, await until(() => approval(u), "the deny"), "key", ev);
    });
}

// --- A: composers and run control ---

const composer = async () => { const u = await ui({ card: true }); await u.w.raw({ __mlSidebarComposer: "open" }); await u.type(await u.el(".card-cmp-input"), "do the thing"); return u; };
const appending = async () => {
    const u = await ui({ card: true });
    await u.w.dispatch(agentStart("c1", "task"));
    await u.w.raw({ __mlAddToCurrentRun: { ctx: { selector: "p#x", role: "paragraph", text: "hi" } } });
    await u.type(await u.el(".card-cmp-input"), "and this");
    return u;
};
const finished = async ({ card = true, hitCap = false, error = null } = {}) => {
    const u = await ui({ card });
    await u.w.dispatch(agentStart("f1", "task"));
    await u.w.dispatch({ ...agentResult("f1", error ? "" : "done", 1, hitCap), ...(error ? { error } : {}) });
    await u.w.flush();
    if (!card) { await u.row(); await u.w.flush(); }
    return u;
};
const replying = async () => { const u = await finished(); (await u.el(".card-reply-open")).click(); await u.type(await u.el(".card-reply-in"), "more"); return u; };
const steering = async () => {
    const u = await ui({ card: true });
    await u.w.dispatch(agentStart("st1", "task"));
    await u.w.dispatch(agentStep("st1", 1, { seq: 0, tool: "exec", arguments: { js: "x" }, result: "ok" }));
    await u.w.raw({ __mlSteerRun: { hash: "st1" } });
    await u.type(await u.el(".card-steer-in"), "go left");
    return u;
};
const session = async ({ live = false, text = "next" } = {}) => {
    const u = await ui({});
    await u.w.dispatch(agentStart("m1", "task"));
    if (!live) await u.w.dispatch(agentResult("m1", "done", 1));
    await u.row();
    await u.w.flush();
    if (text) await u.type(await u.el(".composer .cinput"), text);
    return u;
};
const sendMsg = (u) => u.toHost("sessionSend")[0];
const startMsg = (u) => u.toHost("startRun")[0];

pressRows([
    { name: "card composer, Send a new task", world: composer, control: (u) => u.button("Send", ".card-cmp-foot"), msg: startMsg },
    { name: "card composer, Send into a run", world: appending, control: (u) => u.button("Send", ".card-cmp-foot"), msg: sendMsg },
    { name: "steer box's send button", world: steering, control: (u) => u.el(".card-steer-send"), msg: sendMsg },
    { name: "reply box's send button", world: replying, control: (u) => u.el(".card-reply-send"), msg: sendMsg },
    { name: "session composer's Send", world: session, control: (u) => u.el(".composer .csend"), msg: sendMsg },
    { name: "session composer's Stop", world: () => session({ live: true, text: "" }), control: (u) => u.el(".composer .cstop"), msg: (u) => u.toHost("sessionCancel")[0] },
    { name: "card's Continue", world: () => finished({ hitCap: true }), control: (u) => u.el(".card-body .continue-run"), msg: (u) => u.toHost("continueRun")[0] },
    { name: "card's Retry", world: () => finished({ error: "boom" }), control: (u) => u.button("Retry", ".card-body"), msg: (u) => u.toHost("continueRun")[0] },
    { name: "transcript's Continue", world: () => finished({ card: false, hitCap: true }), control: (u) => u.el("button.continue-run"), msg: (u) => u.toHost("continueRun")[0] },
    { name: "transcript's Retry", world: () => finished({ card: false, error: "boom" }), control: (u) => u.button("Retry"), msg: (u) => u.toHost("continueRun")[0] },
]);

for (const [name, world, sel, msg] of [
    ["card composer, a new task", composer, ".card-cmp-input", startMsg],
    ["card composer, into a run", appending, ".card-cmp-input", sendMsg],
    ["steer box", steering, ".card-steer-in", sendMsg],
    ["reply box", replying, ".card-reply-in", sendMsg],
    ["session composer", session, ".composer .cinput", sendMsg],
]) {
    test(`${name}: Enter in the field, by a key`, T, async () => {
        const u = await world();
        const ev = keydown(u.win, u.$(sel), "Enter");
        assertMade(u.win, await until(() => msg(u), "the send"), "key", ev);
    });
}

// --- A: a handler that waits before it sends says what made the first event ---

/** Each row's handler waits; input of the other kind arrives while it does. `release` ends a wait the row holds. */
const waits = [
    { name: "card composer's new task", world: composer, control: (u) => u.button("Send", ".card-cmp-foot"), msgs: (u) => u.toHost("startRun") },
    { name: "an approval that asks the browser for the host first", world: async () => {
        const hold = deferred();
        const u = await gated({ card: true, step: { tool: "fetch_url", arguments: { url: "https://h.test/x" }, renderIn: undefined } });
        u.win.chrome.permissions = { contains: async () => false, request: () => hold.promise };
        u.release = () => hold.resolve(true);
        return u;
    }, control: (u) => u.button("Approve", ".card-foot"), msgs: (u) => u.toHost("approval") },
    { name: "a start card that checks it is uncovered", world: async () => { const hold = deferred(); const u = await starting({ card: true, hold }); u.release = () => hold.resolve(); return u; }, control: (u) => u.button("Allow this agent", ".start-foot"), msgs: (u) => u.toHost("startDecision") },
    { name: "Always allow a program", world: () => nested({ card: true, ask: REVEALS }), control: (u) => u.button("Always allow", ".ask"), msgs: (u) => u.toHost("approval") },
];
for (const { name, world, control, msgs } of waits) {
    for (const by of ["pointer", "key"]) {
        test(`${name}: made is the first event's, by ${by}`, T, async () => {
            const u = await world();
            const el = await control(u);
            const ev = press(u.win, el, by);
            otherInput(u.win, by);
            await turns(3);
            u.release?.();
            const [m] = await until(() => msgs(u).length && msgs(u), `the message of ${name}`);
            assertMade(u.win, m, by, ev, name);
        });
    }
}

// --- A: what the card sends the worker itself ---

const picker = async () => {
    const u = await ui({ card: true, models: ["m", "other"], ollamaModels: ["m"] });
    await u.w.raw({ __mlSidebarComposer: "open" });
    (await u.el(".cmp-model-btn")).click();
    await u.el(".cmp-model-star");
    return u;
};
const BRING = [{ hash: "abcd1234", title: "Other session", url: "https://o.test/", lastTs: Date.now(), running: false }];
const bringing = async ({ rows = BRING } = {}) => {
    const u = await ui({ card: true, answer: (m) => (m.type === "LIST_BRINGABLE" ? { data: rows } : undefined) });
    await u.w.raw({ __mlSidebarComposer: "open" });
    (await u.el(".card-mode-bring")).click();
    await u.el(".card-bring-row");
    return u;
};
const detaching = async () => {
    const u = await ui({ card: true });
    await u.w.dispatch(agentStart("dt1", "task"));
    await u.w.dispatch(agentStep("dt1", 1, { seq: 0, tool: "exec", arguments: { js: "x" }, result: "ok" }));
    await u.w.dispatch(agentResult("dt1", "done", 1));
    mouse(u.win, await u.el(".card-body .show-work, .card-body [class*='showwork'] button, .card-body button"), "contextmenu");
    await u.button("Detach from this tab");
    return u;
};
const crashed = async () => {
    const u = await ui({});
    await u.w.raw({ __mlSidebarTab: 9 });
    await u.w.dispatch(agentStart("cr1", "task"));
    await u.w.dispatch(agentResult("cr1", "", 0));
    await u.w.dispatch({ kind: "agent-crashed", id: "cr1", ts: Date.now() + 500, save: false, session: { hash: "cr1", turn: 0 }, crashed: true, tabId: 9 });
    await u.row();
    await u.w.flush();
    return u;
};

pressRows([
    { name: "model picker's default star (SET_MODEL)", world: picker, control: (u) => u.$$(".cmp-model-star")[1], msg: (u) => u.ofType("SET_MODEL")[0] },
    { name: "a session brought here (MOVE_RUN)", world: bringing, control: (u) => u.el(".card-bring-row"), msg: (u) => u.ofType("MOVE_RUN")[0] },
    { name: "Detach from this tab (DETACH_RUN)", world: detaching, control: (u) => u.button("Detach from this tab"), msg: (u) => u.ofType("DETACH_RUN")[0] },
    { name: "a crashed page's Reload (RELOAD_CRASHED)", world: crashed, control: (u) => u.el(".arun-crash .appr-btn.yes"), msg: (u) => u.ofType("RELOAD_CRASHED")[0] },
]);

test("the bring list's search, Enter for the first match: by a key", T, async () => {
    const u = await bringing({ rows: Array.from({ length: 12 }, (_, i) => ({ ...BRING[0], hash: `abcd12${String(i).padStart(2, "0")}` })) });
    const ev = keydown(u.win, await u.el(".card-bring-search"), "Enter");
    assertMade(u.win, await until(() => u.ofType("MOVE_RUN")[0], "the move"), "key", ev);
});

// --- A: the sessions port and the task list ---

/** The sidebar's detail view over a sessions port the row plays: the worker's runtime and an index holding the session. */
async function overPort({ stopCost = "kills-process" } = {}) {
    const posted = [];
    const u = await ui({ answer: (m) => (m.type === "TASK_LIST" ? { data: { at: Date.now(), rows: [{ id: "t1", kind: "sh", lifetime: "background", summary: "sleep 9", status: "running", startedMs: Date.now(), stopCost, waiting: false, owner: { session: "local:ab12cd34", run: "ab12cd34", step: 1, gone: false, title: null } }] } } : undefined) });
    const row = { id: { runtime: "local", hash: "ab12cd34" }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, title: "A session", background: { running: 1, waiting: 0 } };
    u.win.chrome.runtime.connect = () => {
        const hear = [];
        const say = (m) => queueMicrotask(() => hear.forEach((f) => f(m)));
        return {
            onMessage: { addListener: (f) => hear.push(f) }, onDisconnect: { addListener() {} }, disconnect() {},
            postMessage: (m) => {
                posted.push(m);
                if (m.type === "sessions") {
                    say({ type: "runtime", runtime: { id: "local", name: "This browser", kind: "browser", online: true, contractVersion: 1, capabilities: { chat: true, agent: true, persistence: true }, grants: [{ scope: "view" }, { scope: "drive" }, { scope: "approve" }, { scope: "screen" }] } });
                    say({ type: "index", update: { type: "snapshot", runtime: "local", sessions: [row] } });
                }
                if (m.type === "cmd") say({ type: "result", id: m.id, result: { ok: true } });
            },
        };
    };
    u.cmds = (type) => posted.filter((m) => m.type === "cmd" && m.command.type === type);
    await u.w.dispatch(agentStart("ab12cd34", "task"));
    await u.w.dispatch(agentResult("ab12cd34", "done", 1));
    await u.row();
    await u.w.flush();
    return u;
}
const menu = async () => { const u = await overPort(); (await u.el("button[aria-label='Session options and panels']")).click(); await u.el(".sb-head-menu"); return u; };
pressRows([
    { name: "session menu's pin (the sessions port)", world: menu, control: (u) => u.button("Pin to the top", ".sb-head-menu"), msg: (u) => u.cmds("session.pin")[0] },
    { name: "session delete, confirmed", world: async () => { const u = await menu(); (await u.button("Delete", ".sb-head-menu")).click(); await u.el("#chat-del-h"); return u; }, control: (u) => u.el(".chat-dialog-actions .btn.primary"), msg: (u) => u.cmds("session.delete")[0] },
    { name: "session rename, submitted", world: async () => { const u = await menu(); (await u.button("Rename", ".sb-head-menu")).click(); await u.el("#chat-ren-h"); return u; }, control: (u) => u.el(".chat-dialog-actions .btn.primary"), msg: (u) => u.cmds("session.rename")[0] },
]);

const tasksTab = async (opts) => { const u = await overPort(opts); (await u.el(".tasks-pill, [class*='tasks-pill']")).click(); await u.el(".task-stop"); return u; };
pressRows([
    { name: "a task's Stop (TASK_CANCEL)", world: () => tasksTab(), control: (u) => u.el(".task-stop"), msg: (u) => u.ofType("TASK_CANCEL")[0] },
    { name: "a Python task's Stop, confirmed", world: async () => { const u = await tasksTab({ stopCost: "may-reset-python" }); u.$(".task-stop").click(); await u.el("#task-stop-h"); return u; }, control: (u) => u.el(".chat-dialog-actions .btn.primary"), msg: (u) => u.ofType("TASK_CANCEL")[0] },
]);

// --- A: the settings and tools drawn in a tab ---

const WAITING = { origin: "https://asker.example", domain: "asker.example", kind: "access", agents: false, at: 1, state: "pending", asks: 1, allowed: false };
const EMPTY_LISTS = { always: [], session: [], denied: [], agents: {}, selfApprove: [] };
const BUILTIN = { label: "built-in default", source: "(c) => false" };
const permissions = () => settings("Permissions", {
    siteLists: EMPTY_LISTS,
    accessRequests: () => ({ data: { requests: [WAITING] } }),
    answer: (m) => (m.type === "POLICIES" ? { data: { global: [{ id: "p1", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => false", label: "mine", origin: "person", created: 1 }], runs: [], builtin: BUILTIN, broken: {} } }
        : undefined),
});

pressRows([
    { name: "a waiting site request, Always allow (ACCESS_REQUESTS)", world: permissions, control: (u) => u.button("Always allow", ".req-row"), msg: decides("ACCESS_REQUESTS", (p) => p.decision) },
    { name: "a site typed and allowed (SITE_ACCESS)", world: async () => { const u = await permissions(); const s = await section(u, "Sites that may use"); await u.type(s.querySelector(".perm-input"), "example.com"); return u; },
        control: async (u) => (await section(u, "Sites that may use")).querySelector(".perm-add button"), msg: decides("SITE_ACCESS", (p) => p.edit) },
    { name: "a policy's Remove (POLICIES)", world: permissions, control: (u) => u.el("button[aria-label='Remove policy mine']"), msg: decides("POLICIES", (p) => p.op) },
]);
test("a site typed into the list's field, Enter: by a key", T, async () => {
    const u = await permissions();
    const input = (await section(u, "Sites that may use")).querySelector(".perm-input");
    await u.type(input, "example.com");
    const ev = keydown(u.win, input, "Enter");
    assertMade(u.win, await until(() => decides("SITE_ACCESS", (p) => p.edit)(u), "the edit"), "key", ev);
});

const advanced = () => settings("Advanced", {
    answer: (m) => (m.type === "MANIFESTS" ? { data: { global: [], workspace: [], shipped: [] } }
        : m.type === "SECRET_REGISTRY" ? { data: { names: ["TOKEN"], count: 1 } }
        : m.type === "LIBRARIES" ? { data: { libraries: [{ id: "lib-1", module: "stats_lib", path: "/p/s.py", root: "/p", sha256: "a".repeat(64), source: "x = 1\n", names: [], origin: "proposed", created: 1 }] } }
        : undefined),
});
/** The same, on a machine the browser names, so the process host's install guide is drawn. */
const hostless = async (answer) => {
    const u = await ui({ answer });
    u.win.chrome.runtime.id = "abcdefghijklmnopabcdefghijklmnop";
    u.win.chrome.runtime.getPlatformInfo = async () => ({ os: "mac", arch: "arm64" });
    await openSettings(u.w, "Advanced");
    await u.w.flush();
    return u;
};
const noHost = (m) => (m.type === "SHELL_STATUS" ? { data: { enabled: false, ready: false, sandboxed: false, hostAnswers: false } } : undefined);
for (const by of ["pointer", "key"]) {
    test(`the process host's Check again, and the measurement read after the host answers, say what made the press, by ${by}`, T, async () => {
        const hold = deferred();
        const u = await hostless(noHost);
        const button = await u.button("Check");
        u.answer = (m) => (m.type === "SHELL_STATUS" ? (m.payload.probe ? hold.promise : { data: { enabled: false, ready: false, sandboxed: false, hostAnswers: true } }) : undefined);
        const ev = press(u.win, button, by);
        const probe = () => u.ofType("SHELL_STATUS").find((m) => m.payload.probe);
        assertMade(u.win, await until(probe, "the probe"), by, ev, "the probe");
        otherInput(u.win, by);
        hold.resolve({ data: { enabled: false, ready: false, sandboxed: false, hostAnswers: true } });
        const measured = await until(() => u.ofType("SHELL_STATUS").find((m) => m.payload.refresh), "the measurement");
        assertMade(u.win, measured, by, ev, "the measurement");
    });
}
pressRows([
    { name: "a manifest's Add (MANIFESTS)", world: async () => { const u = await advanced(); (await u.el(".man-add .raw-btn")).click(); await u.type(await u.el(".man-source"), "{\"program\": \"git\"}"); return u; },
        control: (u) => u.el(".man-source ~ button, .man-source + button, .man-source ~ * button"), msg: decides("MANIFESTS", (p) => p.op) },
    { name: "a stored secret's Remove (SECRET_REGISTRY)", world: advanced, control: (u) => u.el("button[aria-label='Remove the secret TOKEN']"), msg: decides("SECRET_REGISTRY", (p) => p.op) },
    { name: "a library's Remove (LIBRARIES)", world: advanced, control: (u) => u.el("button[aria-label='Remove the library stats_lib']"), msg: decides("LIBRARIES", (p) => p.op) },
]);

const incognito = async () => {
    const u = await ui({});
    u.win.chrome.extension = { isAllowedIncognitoAccess: (cb) => cb(false) };
    await openSettings(u.w, "Permissions");
    await u.w.flush();
    return u;
};
pressRows([
    { name: "open the extensions page (OPEN_EXTENSIONS_PAGE)", world: incognito, control: (u) => u.button("Open"), msg: (u) => u.ofType("OPEN_EXTENSIONS_PAGE")[0] },
]);

/** The bench open in the sidebar, with code to run. */
const bench = async (opts = {}) => {
    const u = await ui({ local: { ml_bench_open: true }, ...opts });
    await u.el("button[aria-label='Run'], .bench-run, [class*='bench'] button");
    return u;
};
const benchRun = (u) => until(() => u.$$("button").find((b) => /^(▶ ?)?Run\b/.test(b.textContent.trim()) || b.getAttribute("aria-label") === "Run"), "the bench's Run");
const benchSent = (u) => u.ofType("PYTHON_EXEC").find((m) => m.payload.persist);
pressRows([{ name: "Python bench's Run (PYTHON_EXEC)", world: bench, control: benchRun, msg: benchSent }]);
for (const by of ["pointer", "key"]) {
    test(`Python bench: its Stop, and the environment read after a run that another input came during, say what made them, by ${by}`, T, async () => {
        const hold = deferred();
        const u = await bench({ pythonExec: (p) => (p.persist ? hold.promise : { ok: true }) });
        const ran = press(u.win, await benchRun(u), by);
        otherInput(u.win, by);
        const stop = await u.button("Stop");
        const stopped = press(u.win, stop, by);
        assertMade(u.win, await until(() => u.ofType("PYTHON_INTERRUPT")[0], "the interrupt"), by, stopped, "Stop");
        otherInput(u.win, by);
        hold.resolve({ ok: true, value: 1, stdout: "" });
        const env = await until(() => u.ofType("PYTHON_EXEC").find((m) => m.payload.env), "the environment read");
        assertMade(u.win, env, by, ran, "the read after the run");
    });
    test(`Test models: the calls made once the resident models are known say what made the press, by ${by}`, T, async () => {
        const hold = deferred();
        const u = await settings("Models");
        u.answer = (m) => (m.type === "OLLAMA_PS" ? hold.promise : undefined);
        const ev = press(u.win, await u.button("Test models"), by);
        otherInput(u.win, by);
        await turns(3);
        hold.resolve({ data: [] });
        assertMade(u.win, await until(() => u.ofType("FETCH_LLM")[0], "the test call"), by, ev);
    });
}

const vram = async () => {
    const u = await ui({ vram: [{ model: "m:latest", size: 1, size_vram: 1, expires_at: new Date(Date.now() + 60_000).toISOString() }] });
    await u.w.raw({ __mlSidebarOpen: true });
    (await u.el("[aria-label='VRAM monitor']")).click();
    await u.w.flush();
    return u;
};
pressRows([
    { name: "unload every model (OLLAMA_UNLOAD)", world: vram, control: (u) => u.el(".vram-free"), msg: (u) => u.ofType("OLLAMA_UNLOAD")[0] },
    { name: "evict one model (OLLAMA_UNLOAD)", world: vram, control: (u) => u.el(".vram-x"), msg: (u) => u.ofType("OLLAMA_UNLOAD")[0] },
]);

const housekeeping = async () => {
    const u = await ui({ housekeeping: [{ t: 1, subsystem: "a", kind: "b", origin: "worker" }] });
    (await u.el("[aria-label='More panels']")).click();
    (await u.button("Housekeeping log")).click();
    await u.el(".hk-view");
    return u;
};
pressRows([
    { name: "clear the housekeeping log (DUMP_HOUSEKEEPING)", world: housekeeping, control: (u) => u.button("clear", ".hk-view"), msg: decides("DUMP_HOUSEKEEPING", (p) => p.clear) },
    { name: "a broken policy's Edit policy on the card (OPEN_CHAT_PAGE)", world: () => gated({ card: true, step: { askWhy: { line: "broken", detail: "d", cause: "broken-policy", policy: "p", policyId: "pid9" } } }), control: (u) => u.button("Edit policy"), msg: (u) => u.ofType("OPEN_CHAT_PAGE")[0] },
]);

for (const by of ["pointer", "key"]) {
    test(`Export to PDF: the print request, sent once the diagrams are drawn, says what made the press, by ${by}`, T, async () => {
        const u = await finished({ card: false });
        (await u.el("button[aria-label*='xport']")).click();
        const item = await until(() => u.$$("button, [role=menuitem]").find((b) => /PDF/.test(b.textContent)), "the PDF item");
        const ev = press(u.win, item, by);
        otherInput(u.win, by);
        assertMade(u.win, await until(() => u.ofType("PRINT_SESSION")[0], "the print request"), by, ev);
    });
}

// --- the shell, its page and its worker ---

/**
 * The BUILT content.js and sidebar-shell.js on a visible page. `sent` is what reached the worker, `toApp` what the shell
 * handed the app, `page` what it posted to the page's script, `writes` what it stored. `answer(m)` plays the worker.
 */
async function shell({ answer = () => undefined, sync = {}, openRoots = false } = {}) {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: "https://allowed.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, listeners = [], sent = [], offered = [], toApp = [], page = [], writes = [];
    const s = { w, sent, toApp, page, writes, answer, close: () => w.close() };
    if (openRoots) { const attach = w.Element.prototype.attachShadow; w.Element.prototype.attachShadow = function (init) { return attach.call(this, { ...init, mode: "open" }); }; }
    Object.defineProperty(w.HTMLIFrameElement.prototype, "contentWindow", {
        configurable: true,
        get() { return { postMessage: (m, _o, ports) => { if (m?.__mlHostPort) offered.push({ nonce: m.__mlHostPort, port: ports[0] }); } }; },
    });
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => {
                sent.push(m);
                if (m?.type === "CONTENT_READY") { if (cb) queueMicrotask(() => cb({ open: true, adopt: [] })); return Promise.resolve({ open: true, adopt: [] }); }
                const reply = s.answer(m);
                if (cb) queueMicrotask(() => cb(reply));
                return Promise.resolve(reply);
            },
            onMessage: { addListener: (f) => listeners.push(f) },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, debugMode: "overlay", ...sync }; if (cb) cb(r); return Promise.resolve(r); }, set: (o) => { writes.push(o); return Promise.resolve(); } },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: () => Promise.resolve(), remove: () => Promise.resolve() },
            onChanged: { addListener() {} },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    const handOff = new w.Event("ml-page-port");
    Object.defineProperty(handOff, "ports", { value: [{ postMessage: (m) => page.push(m), onmessage: null, close() {} }] });
    w.dispatchEvent(handOff);
    await turns(20);
    /** A message from the worker; returns what was answered at once, if anything was. */
    s.deliver = (msg) => { let answer; for (const f of listeners) f(msg, { id: "test" }, (a) => { answer = a; }); return answer; };
    /** The app's frame says hello and takes the port; returns how it sends. */
    s.app = async () => {
        for (const f of listeners) f({ type: "ML_HOST_HELLO", nonce: "n1" }, { id: "test", url: "chrome-extension://test/sidebar.html" }, () => {});
        await turns();
        const o = offered.find((x) => x.nonce === "n1");
        o.port.onmessage = (m) => toApp.push(m.data);
        o.port.postMessage({ __mlPortAck: "n1" });
        await turns();
        return async (m) => { o.port.postMessage(m); await turns(); };
    };
    s.ofType = (type) => sent.filter((m) => m.type === type);
    s.notTaken = () => plain(toApp.filter((m) => m.__mlNotTaken).map((m) => m.__mlNotTaken));
    s.pageGot = (key) => page.filter((m) => m?.[key]);
    return s;
}

test("the shell answers the worker's INPUT_MARK with whether an app port is open", T, async () => {
    const s = await shell({ sync: { debugMode: "devtools", agentHudInDevtools: true } });
    s.deliver({ type: "ML_OPEN_COMPOSER" });
    await turns();
    assert.deepEqual(plain(s.deliver({ type: "INPUT_MARK", id: "m1" })), { port: false });
    await s.app();
    assert.deepEqual(plain(s.deliver({ type: "INPUT_MARK", id: "m2" })), { port: true });
    s.close();
});

// --- A: the shell forwards what the app said made it ---

const MADE = { by: "key", at: 1234567 };
const FORWARDS = [
    ["approval", { hash: "h1", seq: 1, decision: true }, "SET_APPROVAL"],
    ["startDecision", { requestId: "r1", decision: "allow" }, "SET_START_APPROVAL"],
    ["startRun", { task: "go", maxSteps: 3 }, "USER_START_RUN"],
    ["sessionSend", { hash: "h1", text: "hi" }, "USER_RUN_ACTION"],
    ["continueRun", { hash: "h1" }, "USER_RUN_ACTION"],
    ["sessionCancel", { hash: "h1" }, "CANCEL_RUN"],
];
for (const [kind, body, type] of FORWARDS) {
    test(`the shell sends ${type} for ${kind} with the made it was given, and none when it was given none`, T, async () => {
        const s = await shell();
        const post = await s.app();
        await post({ __mlSidebarApp: kind, ...body, made: MADE });
        assert.deepEqual(plain(s.ofType(type)[0].made), MADE);
        await post({ __mlSidebarApp: kind, ...body });
        assert.equal(s.ofType(type).length, 2);
        assert.equal(s.ofType(type)[1].made, undefined);
        s.close();
    });
}

/** The corner card's menu, drawn by the shell. */
async function corner(opts = {}) {
    const s = await shell({ sync: { debugMode: "devtools", agentHudInDevtools: true }, openRoots: true, ...opts });
    s.deliver({ type: "ML_OPEN_COMPOSER" });
    await turns();
    const post = await s.app();
    s.item = async (label) => {
        await post({ __mlSidebarCornerMenu: { x: 5, y: 5, hash: "run1", live: true } });
        const m = s.w.document.getElementById("ml-sb-card").shadowRoot.getElementById("ml-sb-card-menu");
        return [...m.querySelectorAll("button")].find((b) => b.textContent.includes(label));
    };
    return s;
}
for (const by of ["pointer", "key"]) {
    for (const [label, type] of [["Cancel agent run", "CANCEL_RUN"], ["Show working pill", "MAY_DECIDE"], ["Move card to", "MAY_DECIDE"]]) {
        test(`the corner menu's ${label === "Move card to" ? "a corner to move to" : label} says what made it, by ${by}`, T, async () => {
            const s = await corner();
            const item = await s.item(label === "Move card to" ? "eft" : label);
            const ev = press(s.w, item, by);
            await turns();
            assertMade(s.w, s.ofType(type)[0], by, ev, label);
            s.close();
        });
    }
}

test("the corner menu gives its press's time by the clock the worker reads, also when the page was loaded before that clock moved", T, async () => {
    const real = Date.now;
    try {
        for (const moved of [0, 3 * 3_600_000, -3_600_000]) {
            const s = await corner();
            const item = await s.item("Cancel agent run");
            s.w.Date.now = Date.now = () => real() + moved;
            const ev = press(s.w, item, "pointer");
            await turns();
            assertMade(s.w, s.ofType("CANCEL_RUN")[0], "pointer", ev, `the clock moved ${moved} ms`);
            Date.now = real;
            s.close();
        }
    } finally { Date.now = real; }
});

// --- B: a decision the UI carries out itself is carried out only when the worker lets it ---

/**
 * One write, three presses in one world. `arrange` builds it and returns: `act(by)` doing the person's action once,
 * `writes()` listing what was written so far, `shown(refused)` checking what a person sees.
 */
function writeRow(name, arrange) {
    test(`${name}: nothing is written when the worker refuses; it is written when the worker lets it, or is not there`, T, async () => {
        const { u, act, writes, shown, again } = await arrange();
        const prior = u.answer;
        const worker = (how) => { u.answer = (m) => (m.type === "MAY_DECIDE" ? WORKER[how]() : prior(m)); };
        const asked = () => u.sent.filter((m) => m.type === "MAY_DECIDE");
        let n = 0;
        for (const how of ["refuses", "lets it", "is not there"]) {
            worker(how);
            const before = writes().length, askedBefore = asked().length;
            if (again) await again();
            const made = await act();
            await until(() => asked().length > askedBefore, "MAY_DECIDE");
            if (made) assertMade(u.win, asked()[askedBefore], made.by, made.ev, name);
            if (how === "refuses") {
                await turns();
                assert.equal(writes().length, before, "written although refused");
                if (shown) await shown(true);
            } else {
                await until(() => writes().length > before, `the write when the worker ${how}`);
                if (shown) await shown(false);
            }
            n++;
        }
        assert.equal(n, 3);
    });
}
const clicking = (u, find, by = "pointer") => async () => ({ by, ev: press(u.win, await find(), by) });
const errLine = (u) => (refused) => { assert.equal(u.$$(".set-err").some((e) => e.textContent === REFUSED), refused, "the refusal's words"); };
/** The calls a `chrome.permissions` stand-in was asked to make, in both of its calling styles. */
function permissionStub(u, over = {}) {
    const calls = [];
    const done = (v, cb) => (cb ? void cb(v) : Promise.resolve(v));
    u.win.chrome.permissions = {
        contains: (_p, cb) => done(false, cb),
        getAll: (cb) => done({ origins: ["https://granted.test/*"] }, cb),
        request: (p, cb) => { calls.push(["request", p]); return done(false, cb); },
        remove: (p, cb) => { calls.push(["remove", p]); return done(false, cb); },
        ...over,
    };
    return calls;
}
const storageWrites = (u, area) => { const got = []; const real = u.win.chrome.storage[area].set; u.win.chrome.storage[area].set = (o) => { got.push(o); return real(o); }; return got; };

writeRow("a setting's toggle (setField)", async () => {
    const u = await settings("Advanced");
    const got = storageWrites(u, "sync");
    const box = () => u.el("[data-setting='autoApproveReadonly'] input");
    let was;
    return {
        u, writes: () => got.filter((o) => "autoApproveReadonly" in o),
        act: async () => { was = (await box()).checked; return { by: "pointer", ev: press(u.win, await box(), "pointer") }; },
        shown: async (refused) => { await u.w.flush(); assert.equal((await box()).checked, refused ? was : !was, "the control shows what is stored"); },
    };
});

/** A setting's control in a tab, with the worker's answers to MAY_DECIDE held until the row gives them, in the order asked. */
async function heldSetting(tab, sel, sync = {}) {
    const u = await settings(tab, { sync });
    const asked = [], prior = u.answer, el = await u.el(sel);
    u.answer = (m) => { if (m.type !== "MAY_DECIDE") return prior(m); const d = deferred(); asked.push(d); return d.promise; };
    const got = storageWrites(u, "sync");
    /** Pick a select's value as a person does. */
    const pick = async (value) => { mouse(u.win, el, "pointerdown"); el.value = value; fire(el, new u.win.Event("change", { bubbles: true })); await u.w.flush(); };
    const give = async (i, how) => { asked[i].resolve(WORKER[how]()); await turns(); await u.w.flush(); };
    return { u, el, asked, got, pick, give };
}

test("two changes of one setting that are both refused leave the control on what is stored", T, async () => {
    for (const order of [[0, 1], [1, 0]]) {
        const { u, el, asked, got, pick, give } = await heldSetting("Appearance", "[data-setting='cardCorner'] select", { cardCorner: "bottom-right" });
        assert.equal(el.value, "bottom-right");
        await pick("top-left"); await pick("top-right");
        assert.equal(asked.length, 2);
        assert.equal(el.value, "top-right", "a change shows at once");
        for (const i of order) await give(i, "refuses");
        assert.equal(el.value, "bottom-right", `answered in the order ${order}`);
        assert.deepEqual(got, []);
        u.win.close();
    }
});

test("a refused change of a setting leaves a newer value of it in place, whether that one is waiting or taken", T, async () => {
    for (const taken of [false, true]) {
        const { u, el, got, pick, give } = await heldSetting("Appearance", "[data-setting='cardCorner'] select", { cardCorner: "bottom-right" });
        await pick("top-left"); await pick("top-right");
        if (taken) await give(1, "lets it");
        await give(0, "refuses");
        assert.equal(el.value, "top-right", taken ? "the newer one taken" : "the newer one waiting");
        if (!taken) await give(1, "lets it");
        assert.equal(el.value, "top-right");
        assert.deepEqual(plain(got), [{ cardCorner: "top-right" }]);
        u.win.close();
    }
});

test("a refused theme change puts the document back on the stored theme", T, async () => {
    const { u, el, got, pick, give } = await heldSetting("Appearance", "[data-setting='theme'] select", { theme: "light" });
    const drawn = () => u.doc.documentElement.getAttribute("data-theme");
    assert.equal(drawn(), "light");
    await pick("dark");
    assert.equal(drawn(), "dark", "a change shows at once");
    await give(0, "refuses");
    assert.deepEqual([el.value, drawn()], ["light", "light"]);
    assert.deepEqual(got, []);
    u.win.close();
});

test("the process host is measured after a changed setting is stored, however long the worker takes to answer", T, async () => {
    /** Each kind of control, and how a person changes it: a toggle is pressed, a list is typed in and left. */
    const changes = [
        ["[data-setting='shellEnabled'] input", (u, box) => press(u.win, box, "pointer")],
        ...["shellRoots", "shellPath"].map((key) => [`[data-setting='${key}'] textarea`, (u, box) => {
            box.value = "/opt/work";
            box.dispatchEvent(new u.win.Event("input", { bubbles: true }));
            return turns().then(() => { mouse(u.win, u.doc.body, "pointerdown"); box.dispatchEvent(new u.win.FocusEvent("blur")); });
        }]),
    ];
    for (const [sel, change] of changes) for (const how of ["lets it", "refuses"]) {
        const u = await settings("Advanced", { sync: { shellEnabled: false } });
        const box = await u.el(sel), prior = u.answer, d = deferred(), order = [];
        u.answer = (m) => {
            if (m.type === "MAY_DECIDE") return d.promise;
            if (m.type === "SHELL_STATUS") order.push("measured");
            return prior(m);
        };
        const set = u.win.chrome.storage.sync.set;
        u.win.chrome.storage.sync.set = async (o) => { await turns(2); await set(o); order.push("stored"); };
        await change(u, box);
        await new Promise((r) => setTimeout(r, 120));
        assert.deepEqual(order, [], `${sel}: nothing before the answer`);
        d.resolve(WORKER[how]());
        await until(() => order.includes("measured"), "the measurement");
        assert.deepEqual(order, how === "refuses" ? ["measured"] : ["stored", "measured"], `${sel}, ${how}`);
        u.win.close();
    }
});

const hostAccess = async () => {
    const u = await ui({});
    const calls = permissionStub(u);
    await openSettings(u.w, "Permissions");
    await u.w.flush();
    const s = await section(u, "Site access (agent fetches)");
    return { u, calls, s };
};
writeRow("adding a host grant", async () => {
    const { u, calls, s } = await hostAccess();
    const input = s.querySelector(".perm-input");
    return { u, writes: () => calls, again: () => u.type(input, "example.com"), act: clicking(u, () => s.querySelector(".perm-add button")),
        shown: async (refused) => { await u.w.flush(); if (refused) errLine(u)(true); } };
});
writeRow("revoking a host grant", async () => {
    const { u, calls } = await hostAccess();
    return { u, writes: () => calls.filter((c) => c[0] === "remove"), act: clicking(u, () => u.el("button[aria-label='Revoke granted.test']")),
        shown: async (refused) => { await u.w.flush(); if (refused) errLine(u)(true); } };
});
writeRow("granting Google Sheets", async () => {
    const u = await ui({});
    const calls = permissionStub(u);
    await openSettings(u.w, "Permissions");
    await u.w.flush();
    const s = await section(u, "Google Sheets");
    return { u, writes: () => calls, act: clicking(u, () => s.querySelector("button")), shown: async (refused) => { await u.w.flush(); if (refused) errLine(u)(true); } };
});
writeRow("the tab group names permission", async () => {
    const u = await ui({});
    const calls = permissionStub(u);
    await openSettings(u.w, "Appearance");
    await u.w.flush();
    const field = await until(() => u.$$(".set-field").find((f) => f.textContent.startsWith("Tab group names")), "the tab group row");
    return { u, writes: () => calls, act: clicking(u, () => field.querySelector("button, input")) };
});
writeRow("Always allow a program (the list write)", async () => {
    const u = await nested({ card: true, ask: REVEALS });
    const got = [];
    u.win.chrome.storage.sync.set = async (o) => { got.push(o); };
    let n = 0;
    return {
        u, writes: () => got,
        // Each press answers its ask, so the next one is a new step's.
        again: async () => { n++; if (n > 1) { await u.w.dispatch(agentStep("n1", n, { seq: n, tool: "exec", arguments: { js: "x" }, pending: true, asks: [shAsk({ ...REVEALS, id: `a${String(n).repeat(24)}` })] })); await u.w.flush(); await untilUnheld(u.doc); } },
        act: clicking(u, () => u.button("Always allow", ".ask")),
    };
});
writeRow("the composer's vision eye", async () => {
    const u = await ui({ card: true, models: ["cloud-x"], ollamaModels: ["local:1b"], sync: { model: "cloud-x" } });
    await u.w.raw({ __mlSidebarComposer: "open" });
    const got = storageWrites(u, "local");
    return { u, writes: () => got.filter((o) => "ml_vision_choices" in o), act: clicking(u, () => u.el(".cmp-vis")) };
});
writeRow("the host permission an approval asks for", async () => {
    const u = await gated({ card: true, step: { tool: "fetch_url", arguments: { url: "https://h.test/x" }, renderIn: undefined } });
    const calls = permissionStub(u);
    let seq = 0;
    return {
        u, writes: () => calls,
        again: async () => { if (seq) { await u.w.dispatch(agentStep("g1", seq + 1, { ...STEP, seq, tool: "fetch_url", arguments: { url: "https://h.test/x" }, renderIn: undefined })); await u.w.flush(); await actInCard(u.win); } seq++; },
        // The approval's own made is what MAY_DECIDE carries.
        act: clicking(u, () => u.button("Approve", ".card-foot")),
    };
});

// The corner writes the shell makes itself.
for (const [label, key, want] of [["Show working pill", "agentHud", "Show working pill"], ["a corner to move to", "cardCorner", "eft"]]) {
    test(`the shell's ${label}: nothing is stored when the worker refuses; it is stored when the worker lets it, or is not there`, T, async () => {
        let how = "refuses";
        const s = await corner({ answer: (m) => (m.type === "MAY_DECIDE" ? WORKER[how]() : undefined) });
        const stored = () => s.writes.filter((o) => key in o).length;
        for (how of ["refuses", "lets it", "is not there"]) {
            const before = stored(), asked = s.ofType("MAY_DECIDE").length;
            press(s.w, await s.item(want), "pointer");
            await turns();
            assert.equal(s.ofType("MAY_DECIDE").length, asked + 1);
            assert.equal(stored(), before + (how === "refuses" ? 0 : 1), how);
        }
        s.close();
    });
}

// The state inspector's share of a watch with the model, drawn from source over its own window.
/** The run-state view run from source over one window for the file: its modules keep the window they first saw. */
let runState = null;
function runStateWorld() {
    return runState ??= (async () => {
        const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
        const win = dom.window, stored = [], asked = [], worker = { how: "lets it" };
        for (const k of ["window", "document", "Node", "HTMLElement", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[k] = k === "window" ? win : win[k];
        globalThis.chrome = {
            runtime: { lastError: undefined, sendMessage: (m, cb) => { if (m.type === "MAY_DECIDE") { asked.push(m); return Promise.resolve().then(() => WORKER[worker.how]()); } cb?.({ data: { ts: 0, members: [], watches: [] } }); } },
            storage: { local: { get: (_k, cb) => cb({}), set: (o) => stored.push(o) } },
        };
        const { h, render } = require("preact");
        const { act } = require("preact/test-utils");
        const V = await import("../src/sidebar/run-state-view.tsx");
        const host = win.document.getElementById("root");
        const draw = () => act(async () => { render(h(V.RunStateView, { run: "r1" }), host); });
        const clear = () => act(() => render(null, host));
        return { win, host, stored, asked, worker, V, draw, clear };
    })();
}

test("sharing a watch with the model: nothing is stored when the worker refuses; it is stored when the worker lets it, or is not there", T, async () => {
    const { win, host, stored, asked, worker, V, draw, clear } = await runStateWorld();
    V.addWatch("ml.current.messages");
    await draw();
    const shares = () => stored.filter((o) => "ml_runstate_shared" in o);
    const eye = () => until(() => host.querySelector(".rstate-share"), "the share button");
    try {
        for (const how of ["refuses", "lets it", "is not there"]) {
            worker.how = how;
            const before = shares().length, n = asked.length;
            const button = await eye(), ev = press(win, button, "pointer");
            await turns();
            assert.equal(asked.length, n + 1);
            // Run from source, `at` is on Node's clock, not this window's: the kind and a number are what this row reads.
            assert.equal(asked[n].made.by, "pointer");
            assert.ok(Number.isFinite(asked[n].made.at) && ev.isTrusted);
            assert.equal(shares().length, before + (how === "refuses" ? 0 : 1), how);
        }
    } finally { clear(); }
});

for (const [when, by] of [["Enter in the field", "key"], ["the field is left", "pointer"]]) {
    test(`a shared watch's note, saved on ${when}: not kept when the worker refuses; kept when the worker lets it, or is not there`, T, async () => {
        const { win, host, stored, asked, worker, V, draw, clear } = await runStateWorld();
        const expr = `ml.current.step /* ${by} */`;
        worker.how = "lets it";
        V.addWatch(expr);
        V.toggleShared(expr);
        await until(() => V.shared.value.includes(expr), "the watch to be shared");
        await draw();
        const notes = () => stored.filter((o) => Object.keys(o).some((k) => /note/i.test(k)));
        try {
            for (const how of ["refuses", "lets it", "is not there"]) {
                worker.how = how;
                const text = `why ${how}`, before = notes().length, n = asked.length;
                const field = await until(() => host.querySelector(`[data-note-for="${expr}"] input`), "the note field");
                field.focus();
                field.value = text;
                field.dispatchEvent(new win.Event("input", { bubbles: true }));
                await turns();
                if (by === "key") keydown(win, field, "Enter");
                else { mouse(win, win.document.body, "pointerdown"); field.blur(); }
                await turns();
                assert.ok(asked.length > n, "the worker is asked");
                assert.equal(asked[n].made?.by, by);
                if (how === "refuses") {
                    assert.equal(notes().length, before, how);
                    assert.notEqual(V.notes.value[expr], text);
                } else {
                    assert.ok(notes().length > before, how);
                    assert.equal(V.notes.value[expr], text);
                }
            }
        } finally { clear(); }
    });
}

// --- C: what the shell does with the page when the worker refuses ---

const refusal = () => ({ refused: REFUSED, error: REFUSED });
/** The app's messages the shell offers the worker first and otherwise hands the page: what each posts to the page. */
const PAGE_FIRST = [
    ["a message", { __mlSidebarApp: "sessionSend", hash: "h1", text: "hi", sent: 7 }, "__mlSessionSend", { hash: "h1", text: REFUSED, sent: 7 }],
    ["a message with no number", { __mlSidebarApp: "sessionSend", hash: "h1", text: "hi" }, "__mlSessionSend", { hash: "h1", text: REFUSED }],
    ["a Continue", { __mlSidebarApp: "continueRun", hash: "h1" }, "__mlContinueRun", { hash: "h1", text: REFUSED }],
];
for (const [name, msg, key, back] of PAGE_FIRST) {
    test(`${name} the worker refuses is not posted to the page, and the app is told`, T, async () => {
        const s = await shell({ answer: (m) => (m.type === "USER_RUN_ACTION" ? refusal() : undefined) });
        const post = await s.app();
        await post(msg);
        assert.deepEqual(s.notTaken(), [back]);
        assert.equal(s.pageGot(key).length, 0, "posted to the page");
        s.close();
    });
    for (const [how, answer, want] of [["the worker says the run is not its own", () => ({ data: null }), 1], ["no worker answers", () => Promise.reject(new Error("gone")), 1], ["the worker takes it", () => ({ data: "h1" }), 0]]) {
        test(`${name}, when ${how}: posted to the page ${want} times, and nothing comes back to the app`, T, async () => {
            const s = await shell({ answer: (m) => (m.type === "USER_RUN_ACTION" ? answer() : undefined) });
            const post = await s.app();
            await post(msg);
            assert.equal(s.pageGot(key).length, want);
            assert.deepEqual(s.notTaken(), []);
            s.close();
        });
    }
}

const STOP = { __mlSidebarApp: "sessionCancel", hash: "h1" };
for (const [how, answer, page, back] of [
    ["is refused", refusal, 0, [{ hash: "h1", text: REFUSED }]],
    ["is taken", () => ({ data: true }), 1, []],
    ["finds no worker", () => Promise.reject(new Error("gone")), 1, []],
    ["finds the extension's messaging gone", () => { throw new Error("Extension context invalidated."); }, 1, []],
]) {
    test(`a Stop that ${how}: the page is told ${page} times`, T, async () => {
        const s = await shell({ answer: (m) => (m.type === "CANCEL_RUN" ? answer() : undefined) });
        const post = await s.app();
        await post(STOP);
        assert.equal(s.pageGot("__mlCancelSession").length, page);
        assert.deepEqual(s.notTaken(), back);
        s.close();
    });
}
test("a Stop the worker has not answered yet has not reached the page, and reaches it once when it is taken", T, async () => {
    const hold = deferred();
    const s = await shell({ answer: (m) => (m.type === "CANCEL_RUN" ? hold.promise : undefined) });
    const post = await s.app();
    await post(STOP);
    assert.equal(s.pageGot("__mlCancelSession").length, 0);
    hold.resolve({ data: true });
    await turns();
    assert.equal(s.pageGot("__mlCancelSession").length, 1);
    s.close();
});

for (const [name, msg, type, back] of [
    ["a gate's answer", { __mlSidebarApp: "approval", hash: "h1", seq: 4, decision: true }, "SET_APPROVAL", { hash: "h1", seq: 4, text: REFUSED }],
    ["a start card's answer", { __mlSidebarApp: "startDecision", requestId: "r1", decision: "allow" }, "SET_START_APPROVAL", { requestId: "r1", text: REFUSED }],
]) {
    test(`${name} the worker refuses comes back to the app as __mlNotTaken; one it takes does not`, T, async () => {
        let take = false;
        const s = await shell({ answer: (m) => (m.type === type ? (take ? { data: true } : refusal()) : undefined) });
        const post = await s.app();
        await post(msg);
        assert.deepEqual(s.notTaken(), [back]);
        take = true;
        await post(msg);
        assert.equal(s.notTaken().length, 1);
        assert.equal(s.toApp.filter((m) => m.__mlStartExpired !== undefined).length, 0, "a refused ask is not an expired one");
        s.close();
    });
}

// --- D: what was not taken comes back where it was given ---

/** Hand the app what the shell hands it for a refused message. */
const notTaken = async (u, over) => { await u.w.raw({ __mlNotTaken: { text: REFUSED, ...over } }); await u.w.flush(); };

for (const [name, world, field, hash] of [
    ["session composer", session, ".composer .cinput", "m1"],
    ["corner composer", appending, ".card-cmp-input", "c1"],
    ["steer box", steering, ".card-steer-in", "st1"],
    ["reply box", replying, ".card-reply-in", "f1"],
]) {
    test(`${name}: a send that is taken leaves it empty; a refused one puts the text back with the reason`, T, async () => {
        const u = await world();
        const typed = u.$(field).value;
        assert.ok(typed, "the row types something");
        keydown(u.win, u.$(field), "Enter");
        const m = await until(() => sendMsg(u), "the send");
        await u.w.flush();
        const box = () => u.$(field);
        assert.equal(box()?.value ?? "", "", "emptied by the send");
        assert.ok(!u.doc.body.textContent.includes(REFUSED), "no reason before a refusal");
        await notTaken(u, { hash, sent: m.sent });
        // The corner card's boxes come back as the composer, adding to the same session.
        const back = await until(() => u.$$(`${field}, .card-cmp-input`).find((e) => e.value), "the text to come back");
        assert.equal(back.value, typed);
        assert.ok(u.doc.body.textContent.includes(REFUSED), "the reason is shown");
    });
}

// What a Stop takes back is answered as a refused send: the whole of it returns to a box, under the Stop's own sentence.
const STOPPED = ["Your message was not sent: you stopped all runs.", "Your message was not sent: you stopped this session."];
const ATTACHED = { image: ["shot.png", "image/png", new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], text: ["notes.txt", "text/plain", "line one\n"], pdf: ["report.pdf", "application/pdf", "%PDF-1.7"] };
/** Attach files through a box's file input, as a person picks them. */
async function attach(u, input, picked) {
    const el = await u.el(input);
    Object.defineProperty(el, "files", { configurable: true, value: picked.map(([name, type, body]) => new u.win.File([body], name, { type })) });
    el.dispatchEvent(new u.win.Event("change", { bubbles: true }));
}
/** What a send carried, without its own number and what made it. */
const carried = ({ sent: _sent, made: _made, ...m }) => plain(m);

for (const [name, world, field, input, hash, kinds, backField] of [
    ["session composer", session, ".composer .cinput", ".composer input[type=file]", "m1", ["image", "text", "pdf"], ".composer .cinput"],
    ["corner composer", appending, ".card-cmp-input", ".card-foot input[type=file]", "c1", ["image", "text", "pdf"], ".card-cmp-input"],
    // A reply that is not taken comes back in the corner composer.
    ["reply box", replying, ".card-reply-in", ".card-reply input[type=file]", "f1", ["image"], ".card-cmp-input"],
]) {
    for (const sentence of STOPPED) {
        test(`${name}, "${sentence}": the text and what was attached are back under that sentence, and Send sends the same again`, T, async () => {
            const u = await world();
            const typed = u.$(field).value;
            const names = kinds.filter((k) => k !== "image").map((k) => ATTACHED[k][0]);
            const held = () => u.$$(".cthumbs img").length === 1 && u.$$(".cfiles > *").length === names.length;
            await attach(u, input, kinds.map((k) => ATTACHED[k]));
            await until(held, "what was attached");
            keydown(u.win, u.$(field), "Enter");
            const m = await until(() => u.toHost("sessionSend")[0], "the send");
            assert.equal(m.images.length, 1, "the image went");
            assert.deepEqual(plain((m.files ?? []).map((f) => f.name)), names, "the files went");
            await u.w.flush();
            await notTaken(u, { hash, sent: m.sent, text: sentence });
            const box = await until(() => u.$$(backField).find((e) => e.value), "the text to come back");
            assert.equal(box.value, typed);
            await until(held, "what was attached to come back");
            assert.ok(u.$$(".card-cmp-err").some((e) => e.textContent === sentence), "the sentence is shown");
            keydown(u.win, box, "Enter");
            const again = await until(() => u.toHost("sessionSend")[1], "the second send");
            assert.deepEqual(carried(again), carried(m));
        });
    }
}

test("a message refused twice goes back into its box once", T, async () => {
    const u = await session();
    const field = ".composer .cinput", typed = u.$(field).value;
    keydown(u.win, u.$(field), "Enter");
    const m = await until(() => sendMsg(u), "the send");
    await u.w.flush();
    await notTaken(u, { hash: "m1", sent: m.sent });
    await until(() => u.$(field).value === typed, "the text to come back");
    await u.type(u.$(field), "");
    await notTaken(u, { hash: "m1", sent: m.sent });
    await turns();
    await u.w.flush();
    assert.equal(u.$(field).value, "");
});

test("a refused nested ask leaves the step's own given answer in place", T, async () => {
    const u = await gated({ card: true });
    const own = ".card-foot .appr-btn.yes", ask = ".ask:not(.leaving) .appr-btn.yes";
    press(u.win, await u.el(own), "pointer");
    await until(() => approval(u), "the step's answer");
    await u.w.dispatch(agentStep("g1", 1, { ...STEP, awaitingApproval: false, asks: [shAsk()] }));
    await u.w.flush();
    await untilUnheld(u.doc);
    press(u.win, await u.el(ask), "pointer");
    const m = await until(() => u.toHost("approval")[1], "the ask's answer");
    await until(() => !u.$(ask), "the ask's controls to leave");
    await notTaken(u, { hash: m.hash, seq: m.seq });
    await u.el(ask);
    // The step drawn again as it stood at its own gate.
    await u.w.dispatch(agentStep("g1", 1, { ...STEP, asks: [] }));
    await u.w.flush();
    await settled(u);
    assert.equal(u.$(own), null, "the step's own controls stay gone");
    u.win.close();
});

test("reply box: the run is shown working by a send, and finished again when the send is refused", T, async () => {
    const u = await replying();
    keydown(u.win, u.$(".card-reply-in"), "Enter");
    const m = await until(() => sendMsg(u), "the send");
    await until(() => !u.$(".card-reply-open, .card-reply-in"), "the finished run's reply to leave while it works");
    await notTaken(u, { hash: "f1", sent: m.sent });
    keydown(u.win, await u.el(".card-cmp-input"), "Escape");
    await u.el(".card-reply-open, .card-reply-in");
});

for (const [name, world, gone] of [
    ["the card's gate", () => gated({ card: true }), ".card-foot .appr-btn.yes"],
    ["the transcript's gate", () => gated({}), ".appr-row .appr-btn.yes"],
    ["a nested ask", () => nested({ card: true }), ".ask .appr-btn.yes"],
    ["the task ask deck", async () => { const u = await decked(); await unheld(u); return u; }, ".task-ask-card .appr-btn.yes"],
]) {
    test(`${name}: a refused answer can be given again, with the reason shown`, T, async () => {
        const u = await world();
        press(u.win, await u.el(gone), "pointer");
        const m = await until(() => approval(u), "the answer");
        await until(() => !u.$(gone), "the answered controls to leave");
        await notTaken(u, { hash: m.hash, seq: m.seq });
        await u.el(gone);
        await untilUnheld(u.doc);
        assert.ok(u.doc.body.textContent.includes(REFUSED));
        if (name === "the task ask deck") await unheld(u);
        press(u.win, u.$(gone), "pointer");
        await until(() => u.toHost("approval").length === 2, "the second answer");
        await u.w.flush();
        assert.ok(!u.doc.body.textContent.includes(REFUSED), "the reason goes with the next answer");
    });
}
for (const [where, card] of [["on the card", true], ["in the sidebar", false]]) test(`a start card ${where}: a refused answer shows the reason under its buttons`, T, async () => {
    const u = await starting({ card });
    press(u.win, await u.button("Allow this agent", ".start-foot"), "pointer");
    const m = await until(() => decision(u), "the answer");
    assert.ok(!u.doc.body.textContent.includes(REFUSED));
    await notTaken(u, { requestId: m.requestId });
    assert.equal((await u.el(".start-foot .card-cmp-err")).textContent, REFUSED);
});
for (const [name, world, sel] of [
    ["Stop", () => session({ live: true, text: "" }), ".composer .cstop"],
    ["Continue", () => finished({ hitCap: true }), ".card-body .continue-run"],
]) {
    test(`a refused ${name} shows the reason`, T, async () => {
        const u = await world();
        press(u.win, await u.el(sel), "pointer");
        assert.ok(!u.doc.body.textContent.includes(REFUSED));
        await notTaken(u, { hash: name === "Stop" ? "m1" : "f1" });
        assert.ok(u.doc.body.textContent.includes(REFUSED));
    });
}

// --- E: every send and write in the sidebar's source says what made it, or is named here with why it decides nothing ---

const ts = tsMorphCommon.ts;
const SIDEBAR = path.join(HERE, "..", "src", "sidebar");
/** The calls the walk looks for. */
const CALLS = /^chrome\.(storage\.(sync|local)\.set|permissions\.(request|remove)|runtime\.sendMessage)$/;
/** A call that asks the worker first. */
const ASKS = /\b(mayDecide|ifMayDecide|whyNotDecide)\b/;

/** Every such call under `src/sidebar`, with whether it says what made it (a message) or asks first (a write). */
function sidebarHits() {
    const hits = [];
    for (const file of fs.readdirSync(SIDEBAR, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".gen.ts")).sort()) {
        const text = fs.readFileSync(path.join(SIDEBAR, file), "utf8");
        const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        const lines = text.split("\n");
        const visit = (node) => {
            if (ts.isCallExpression(node)) {
                const callee = node.expression.getText(src).replace(/\?/g, "").replace(/\s/g, "");
                if (CALLS.test(callee)) {
                    const line = lines[src.getLineAndCharacterOfPosition(node.getStart(src)).line];
                    const guarded = callee.endsWith("sendMessage") ? /\b(made|saysMade)\b/.test(node.arguments[0]?.getText(src) ?? "") : asksFirst(node, src);
                    hits.push({ key: `${file.split(path.sep).join("/")}: ${line.slice(line.search(/chrome/)).trim().slice(0, 90).trim()}`, guarded });
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(src);
    }
    return hits;
}
/** Does the function that holds this write ask before it: by wrapping it, or earlier in the same named function? */
function asksFirst(node, src) {
    for (let n = node.parent; n; n = n.parent) {
        if (ts.isCallExpression(n) && ASKS.test(n.expression.getText(src))) return true;
        const named = ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)
            || ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent)));
        if (named) return ASKS.test(src.text.slice(n.getStart(src), node.getStart(src)));
    }
    return false;
}

const PREF = "a view preference: what the panel draws and how";
const READ = "a read";
const PLUMBING = "the shell's plumbing, sent for no one's input";
/** What neither says what made it nor asks: each with why it decides nothing. A line that occurs twice is listed twice. */
const DECIDES_NOTHING = [
    ["app.tsx: chrome.runtime.sendMessage({ type: \"GET_INVOCATION\", payload: {} }, (resp: any) => {", READ],
    ["app.tsx: chrome.storage.local.set({ [FOCUS_KEY]: focusMode.value }); }}>", PREF],
    ["app.tsx: chrome.storage.local.set({ [BENCH_OPEN_KEY]: false });", PREF],
    ["app.tsx: chrome.storage.local.set({ [BENCH_DOCK_KEY]: \"drawer\" });", PREF],
    ["app.tsx: chrome.storage.local.set({ [BENCH_OPEN_KEY]: true });", PREF],
    ["app.tsx: chrome.storage.local.set({ [BENCH_OPEN_KEY]: false });", PREF],
    ["app.tsx: chrome.storage.local.set({ [RESWIN_KEY]: secs }); } catch { /* opaque origin */ } };   //", "the chart's window width"],
    ["card/card-answers.tsx: chrome.runtime.sendMessage({ type: \"GET_INVOCATION\", payload: {} }, (r: { data?: Invocatio", "a read: the shortcut's name, to show it"],
    ["card/card-state.ts: chrome.storage.local.set({ [VISION_KEY]: visionChoices.value }); } catch { /* no storage:", "keepVision: its one caller, setComposerVision, asks first"],
    ["housekeeping-log.tsx: chrome.runtime.sendMessage({ type: \"DUMP_HOUSEKEEPING\", payload: {} }, (r: { data?: Housek", READ],
    ["housekeeping-log.tsx: chrome.runtime.sendMessage({ type: \"DUMP_JOBS\", payload: {} }, (r: { data?: JobStatus[]; e", READ],
    ["input-mark.ts: chrome.runtime.sendMessage({ type: \"INPUT_BACK\", id: m.id }).catch(() => { /* the worker i", "the answer to the worker's mark"],
    ["resource/model-status.tsx: chrome.runtime.sendMessage({ type: \"MODEL_CAPS\", payload: { model } }, (resp: any) => {", READ],
    ["resource/panel-state.ts: chrome.storage.local.set({ [LAYOUT_KEY]: {", PREF],
    ["resource/resource-feed.ts: chrome.runtime.sendMessage({ type: \"LIST_MODELS\", payload: { kinds: true } }, (resp: any)", READ],
    ["resource/resource-feed.ts: chrome.storage.local.set({ [SEEN_CARDS_KEY]: { ...all, [key]: { ...(all[key] || {}), ...ne", "a cache of the cards the box has reported"],
    ["resource/resource-feed.ts: chrome.runtime.sendMessage({ type: \"OLLAMA_INFO\", payload: {} }, (resp: any) => {", READ],
    ["resource/resource-feed.ts: chrome.runtime.sendMessage({ type: \"OLLAMA_PS\", payload: {} }, (resp: any) => {", READ],
    ["resource/resource-feed.ts: chrome.runtime.sendMessage({ type: \"LIST_MODELS\", payload: {} }, (resp: { error?: string }", READ],
    ["resource/resource-lane-ui.tsx: chrome.storage.local.set({ [LANEH_KEY]: laneH.value }); } catch { /* opaque origin */ }", PREF],
    ["resource/resource-lane-ui.tsx: chrome.storage.local.set({ [LANEH_KEY]: LANE_H_DEFAULT }); } catch { /* opaque origin */ }", PREF],
    ["resource/resource-lane-ui.tsx: chrome.storage.local.set({ [LANE_HIDDEN_KEY]: next }); } catch { /* opaque origin */ }", PREF],
    ["resource/resource-lane-ui.tsx: chrome.storage.local.set({ [SECTIONS_KEY]: { laneOn: laneEnabled.value, laneOpen: v, model", PREF],
    ["resource/resource-lane-ui.tsx: chrome.storage.local.set({ [LANE_SCOPE_KEY]: scoped }); } catch { /* opaque origin */ }", PREF],
    ["resource/track-editor.tsx: chrome.storage.local.set({ [SECTIONS_KEY]: { laneOn, laneOpen: showLane.value, models } })", PREF],
    ["resource/track-editor.tsx: chrome.storage.local.set({ [SNAPDOT_KEY]: snapDot.value }); } catch { /* opaque origin */", PREF],
    ["resource/track-editor.tsx: chrome.storage.local.set({ [TIMEGRID_KEY]: timeGrid.value }); } catch { /* opaque origin *", PREF],
    ["resource/track-editor.tsx: chrome.storage.local.set({ [PREDICT_KEY]: predictView.value }); } catch { /* opaque origin", PREF],
    ["resource/track-editor.tsx: chrome.storage.local.set({ [RESWIN_PREF_KEY]: v, [RESWIN_KEY]: v }); } catch { /* opaque o", PREF],
    ["resource/track-editor.tsx: chrome.storage.local.set({ [VRAM_PALETTE_KEY]: vramPalette.value }); } catch { /* opaque o", PREF],
    ["resource/vram.tsx: chrome.storage.local.set({ [VRAMH_KEY]: vramH.value }); } catch { /* opaque origin */ }", PREF],
    ["run-log-view.tsx: chrome.storage.local.set({ [ZOOM_KEY]: i }); } catch { /* no storage: the size still chang", PREF],
    ["run-log-view.tsx: chrome.storage.local.set({ [COLOUR_KEY]: on }); } catch { /* as above */ }", PREF],
    ["run-log-view.tsx: chrome.runtime.sendMessage({ type: \"DUMP_RUN_LOG\", payload: { ...(run ? { run } : {}) } },", READ],
    ["run-state-view.tsx: chrome.storage.local.set({ [FOLDED_KEY]: [...next] }); } catch { /* no storage: it still f", PREF],
    ["run-state-view.tsx: chrome.storage.local.set({ [WATCHES_KEY]: [...next] }); } catch { /* no storage: the list", "the person's own watch list; the model reads only the shared ones"],
    ["run-state-view.tsx: chrome.storage.local.set({ [CONSOLE_HISTORY_KEY]: hist }); } catch { /* no storage: the hi", "the console's typed history"],
    ["run-state-view.tsx: chrome.runtime.sendMessage({ type: \"DUMP_RUN_STATE\", payload: { run, console: c } },", "a read: the console looks at a run's state"],
    ["run-state-view.tsx: chrome.runtime.sendMessage({ type: \"DUMP_RUN_STATE\", payload: { ...(run ? { run } : {}), w", READ],
    ["scan-ask.ts: chrome.runtime.sendMessage({ type: \"SCAN_TURN\", payload: { texts } }, (res: unknown) => {", READ],
    ["services-ext.ts: chrome.runtime.sendMessage({ type: \"SESSION_TITLE\", payload: { hash: bareHash(req.session)", "a title asked for by no event"],
    ["services-ext.ts: chrome.runtime.sendMessage({ type: \"LIST_BRINGABLE\" }, (resp: { data?: unknown } | undefin", READ],
    ["services-ext.ts: chrome.runtime.sendMessage({ type: \"HUD_DRAFT_KEY\" }, (resp: { data?: unknown } | undefine", READ],
    ["services-ext.ts: chrome.permissions.request({ origins: [pattern] }); } catch { /* dismissed, or an older Ch", "hostAccess.request: its one caller, decideGate, asks first"],
    ["services-ext.ts: chrome.runtime.sendMessage({ type: \"FETCH_SHEET_TITLE\", payload: { id } }, (resp: { data?:", READ],
    ["services-ext.ts: chrome.runtime.sendMessage({ type: \"PRICE_CALLS\", payload: { calls } }, (resp: { data?: im", READ],
    ["services-ext.ts: chrome.storage.local.set({ [key]: value }); } catch { /* no chrome in a bare render */ } }", "savePref: the bench's open state and sandbox versions"],
    ["session-policies.ts: chrome.runtime.sendMessage({ type: \"POLICIES\", payload: { op: \"session\", hash } }, (resp:", READ],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"LIST_SERVER_TOOLS\", payload: {} }, (res?: { data?: Ser", READ],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"MODEL_CAPS\", payload: { model: name } }, (resp: any) =", READ],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"OLLAMA_PS\", payload: {} }, (resp: any) => {", READ],
    ["settings/settings.tsx: chrome.storage.local.set({ [CODE_THEME_KEY]: v });", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [CODE_THEME_VSCODE_KEY]: next, [CODE_THEME_KEY]: VSCODE_THEME_I", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [CODE_THEME_UI_KEY]: codeThemeUi.value }); applyTheme(); }} />", PREF],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"MODEL_CAPS\", payload: { model: m } }, (resp: any) => {", READ],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"LIST_MODELS\", payload: { kinds: true } }, (resp: any)", READ],
    ["settings/settings.tsx: chrome.storage.local.set({ [FONT_KEY]: fontScale.value });", PREF],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"STORAGE_HISTORY\" }, (r: any) => (r?.error ? rej(new Er", READ],
    ["settings/settings.tsx: chrome.runtime.sendMessage({ type: \"SESSION_STORAGE_STATS\" }, (r: any) => (r?.error ? rej(", READ],
    ["settings/settings.tsx: chrome.storage.local.set({ [WRAP_KEY]: codeWrap.value }); }}>", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [OUTMAX_KEY]: outMaxH.value }); }}>", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [OUTTS_KEY]: showOutTimes.value }); }} />", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [LINES_KEY]: codeLineNumbers.value }); }} />", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [STATS_TOKENS_KEY]: showStatsTokens.value }); }} />", PREF],
    ["settings/settings.tsx: chrome.storage.local.set({ [STATS_TPS_KEY]: showStatsTps.value }); }} />", PREF],
    ["shell.ts: chrome.storage.sync.set({ cardCorner: corner });    // persist (the storage listener re-ap", "where a dragged card was let go"],
    ["shell.ts: chrome.storage.local.set({ [CARD_W_KEY]: cardManualW }); } catch { /* opaque origin */ }", "the card's dragged width"],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"ML_HL_POS\", pos }).catch(() => {}); } catch { /* conte", PLUMBING],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"ML_DEBUG_EVENT\", event: ev }).catch(() => {}); } catch", PLUMBING],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"ML_SESSION_EVENT\", event: ev }).catch(() => {}); } cat", PLUMBING],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"INPUT_BACK\", id: d.__mlInputMark }).catch(() => {}); }", "the answer to the worker's mark"],
    ["shell.ts: chrome.storage.local.set({ [WIDTH_KEY]: w });", "the sidebar's dragged width"],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"ML_DEBUG_RESET\" }).catch(() => {}); } catch { /* conte", PLUMBING],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"USER_PYTHON_PREWARM\", payload: { trigger: \"commander\"", "starts the sandbox, runs nothing"],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"ML_DEBUG_RESET\" }).catch(() => {}); } catch { /* conte", PLUMBING],
    ["shell.ts: chrome.runtime.sendMessage({ type: \"SHELL_LISTENING\" }).catch(() => {}); } catch { /* cont", PLUMBING],
    ["task-feed-client.ts: chrome.runtime.sendMessage({ type: \"TASK_LIST\" }, (resp: { data?: TaskFeed } | undefined)", READ],
    ["task-feed-client.ts: chrome.runtime.sendMessage({ type: \"TASK_TAIL\", payload: { session, run, id, ...(rev !== u", READ],
    ["vram-bench.tsx: chrome.storage.local.set({ [BENCH_H_KEY]: benchH.value }); } catch { /* no extension stora", PREF],
    ["vram-bench.tsx: chrome.storage.local.set({ [BENCH_DOCK_KEY]: \"full\" });", PREF],
    ["vram-bench.tsx: chrome.storage.local.set({ [BENCH_OPEN_KEY]: false });", PREF],
    ["vram-bench.tsx: chrome.storage.local.set({ [BENCH_SPLIT_KEY]: benchSplit.value }); } catch { /* no extensi", PREF],
];

test("every send and write under src/sidebar says what made it, asks first, or is named with why it decides nothing", () => {
    const hits = sidebarHits();
    assert.ok(hits.length >= 90, `the walk saw ${hits.length} calls`);
    assert.ok(hits.filter((h) => h.guarded).length >= 35, "and many that say what made them");
    const left = hits.filter((h) => !h.guarded).map((h) => h.key);
    for (const [key, why] of DECIDES_NOTHING) {
        assert.ok(why, `${key} says why`);
        const i = left.indexOf(key);
        assert.ok(i >= 0, `listed, and no such unguarded call: ${key}`);
        left.splice(i, 1);
    }
    assert.deepEqual(left, [], "a send or write that is not accounted for");
});
