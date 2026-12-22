// redteam-task-ask-reader.test.mjs — what a hostile page, a crafted record or an old file must NOT get from a detached
// task's ask (docs/spec/ASYNC_CALLS.md, "Where a task ask is stored" and "Readers without the sweep"):
//
// - R9: the worker's own `agent-task-ask` reaches a saved session's index stream, while a page's copy is refused (a
//   page cannot raise an ask card or settle one);
// - a reader without the worker's sweep (an export, an archive, a restored backup) draws a pending ask as lost, with no
//   live buttons, whatever its deadline, and invents no `taskEnd` or `answeredAt` in stored data;
// - R13 replaced (b): a pending ask past its `expiresAt`, or whose run is not live, draws no live buttons (`lost`);
// - a pending ask carrying a forged `taskEnd` still draws lost, never settled;
// - an ended ask whose `taskEnd` the reader does not know reads "Ended." whatever the value's shape (`__proto__`,
//   `constructor`, `hasOwnProperty`, `toString`, wrong case, empty), and the JSON export keeps it verbatim;
// - a replayed pending record never reopens a settled ask into a live card;
// - a crafted record (prototype-shaped state, fractional or empty task id, null task) is not held, and a
//   prototype-shaped ask id pollutes no prototype.
//
// At the slice 2a head cf135eae9 every row is GREEN. R9 is RED at origin/main 56712114d: SessionIndex KNOWN_KINDS and
// WORKER_ONLY_KINDS lacked "agent-task-ask", so ingest answered { accepted: false, reason: "invalid" } for the worker's
// own event (and pageMayWrite admitted it, covered by #2445's admission row). R11 (a page-posted agent-task-ask refused
// by the session index) is on main in tests/redteam-detached-asks.test.mjs; the page control rides R9 here.

import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below

const { SessionIndex } = await import("../src/session/session-index.ts");
const { foldTaskAsk, taskAskLook, taskAskLine, TASK_ASK_LOST, TASK_ASK_ENDED } = await import("../src/task-asks.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");

const T0 = 1_766_000_000_000;
const task = (id = "t000001", step = 1) => ({ id, step, localStep: step, detachedAt: T0 - 1000 });
const ask = (over = {}) => ({ id: "a00000000000000000000001", kind: "sh", facts: { argv: ["git", "status"] }, state: "pending", raisedAt: T0, task: task(), expiresAt: T0 + 300_000, ...over });
const agentStart = (hash) => ({ kind: "agent", id: hash, ts: T0, save: true, session: { hash, turn: 0 }, task: "do it", model: "m", maxSteps: 5, config: null });
const taskAsk = (hash, a, ts = T0 + 10) => ({ kind: "agent-task-ask", id: hash, ts, save: true, session: { hash, turn: 0 }, ask: a });

/** A finished agent session holding `taskAsks`, with one tool step at the detach step. */
function madeSession(taskAsks) {
    return {
        hash: "rt2a0001", kind: "agent", model: "m", tag: "session", createdTs: T0, lastTs: T0 + 9_000, status: "ok", turns: [], task: "t", answers: [],
        steps: [{ step: 1, seq: 1, ts: T0 + 500, tool: "python_exec", arguments: { code: "x" }, result: "detached", approval: "readonly" }],
        taskAsks,
    };
}

// --- R9: the session index takes the worker's agent-task-ask and refuses a page's ---

test("GREEN index R9: a worker-trusted agent-task-ask enters a saved session's index stream; a page's copy is refused", () => {
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => T0 });
    const H = "rt2a0002";
    assert.equal(ix.ingest(agentStart(H), { tabId: 1, trusted: true }).accepted, true, "positive control: the run starts");
    const pending = taskAsk(H, ask());
    const pageSrc = { tabId: 1, trusted: false, page: { url: "https://site.example/", title: "x" } };
    assert.equal(ix.ingest(pending, pageSrc).accepted, false, "a page wrote a task ask");
    assert.equal(ix.ingest(taskAsk(H, ask({ state: "allowed", answeredAt: T0 + 5 }), T0 + 20), pageSrc).accepted, false, "a page settled a task ask");
    const r = ix.ingest(pending, { tabId: 1, trusted: true });
    assert.equal(r.accepted, true, `the worker's own agent-task-ask was refused: ${JSON.stringify(r)}`);
    assert.ok(ix.heldEvents(H).events.some((e) => e.kind === "agent-task-ask" && e.ask?.id === pending.ask.id), "it is in the session's stream");
    assert.equal(ix.get(H).saved, true, "on a saved session");
    const settled = taskAsk(H, ask({ state: "allowed", answeredAt: T0 + 5 }), T0 + 20);
    assert.equal(ix.ingest(settled, { tabId: 1, trusted: true }).accepted, true, "the worker's settle is taken too");
    assert.equal(ix.heldEvents(H).events.filter((e) => e.kind === "agent-task-ask").length, 2, "both states held");
});

// --- readers without the sweep: an export draws a pending ask lost, invents nothing ---

test("GREEN reader: a reader without the sweep draws a pending ask lost, never waiting, and invents no taskEnd or answeredAt in either export or the session", () => {
    const held = ask();   // future expiresAt: live only if the run is
    const s = madeSession([held]);
    const before = JSON.stringify(s);
    const { md } = serializeSession(s);
    assert.ok(md.includes(`Task ${held.task.id} asked (sh): ${TASK_ASK_LOST}`), `not drawn lost:\n${md}`);
    assert.doesNotMatch(md, /\): waiting for the person/, "no live question is drawn in an export (the withheld-facts placeholder may say the ask is waiting)");
    assert.equal(md.includes("git status"), false, "the waiting ask's argv is not in the Markdown export");
    const doc = sessionToJson(s).session;
    const out = doc.taskAsks[0];
    assert.equal(out.state, "pending", "the state is kept as held, never rewritten");
    assert.equal("taskEnd" in out, false, "no taskEnd invented");
    assert.equal("answeredAt" in out, false, "no answeredAt invented");
    assert.equal(out.expiresAt, held.expiresAt, "the deadline stays, so a reader derives lost from it");
    assert.equal(JSON.stringify(out).includes("git"), false, "the waiting ask's facts are withheld in the JSON export");
    assert.equal(JSON.stringify(s), before, "drawing changed nothing held or stored");
});

// --- R13 replaced (b): past expiresAt or run not live draws no live buttons ---

test("GREEN expiresAt: a pending ask past its expiresAt, or whose run is not live, draws no live buttons: the look is lost and its line the lost one", () => {
    const a = ask();
    assert.equal(taskAskLook(a, { live: true, now: a.expiresAt - 1 }), "waiting", "positive control: live and before its deadline");
    assert.equal(taskAskLook(a, { live: true, now: a.expiresAt }), "lost", "at expiresAt");
    assert.equal(taskAskLook(a, { live: true, now: a.expiresAt + 1 }), "lost", "past expiresAt");
    assert.equal(taskAskLook(a, { live: false, now: a.raisedAt }), "lost", "run not live, even before expiresAt");
    for (const at of [{ live: true, now: a.expiresAt + 1 }, { live: false, now: a.raisedAt }]) {
        const look = taskAskLook(a, at);
        assert.equal(taskAskLine(a, look), TASK_ASK_LOST, `no live line for ${JSON.stringify(at)}`);
    }
    assert.equal(taskAskLine(a, "lost"), TASK_ASK_LOST);
    assert.equal(a.taskEnd, undefined, "the look invented no taskEnd on the held ask");
});

test("GREEN reader: a pending ask carrying a forged taskEnd still draws lost, never settled, in a reader without the sweep", () => {
    for (const forged of ["finished", "ask-lost", "__proto__"]) {
        const a = ask({ taskEnd: forged });
        assert.equal(taskAskLook(a, { live: false, now: a.raisedAt }), "lost", `forged taskEnd ${forged}`);
        const { md } = serializeSession(madeSession([a]));
        assert.ok(md.includes(`Task ${a.task.id} asked (sh): ${TASK_ASK_LOST}`), `forged taskEnd ${forged}:\n${md}`);
        assert.equal(md.includes("it finished"), false, "a forged taskEnd drew a known end's words");
    }
});

// --- an unknown taskEnd reads Ended., whatever its shape; JSON keeps it verbatim ---

test("GREEN reader: an ended ask whose taskEnd the reader does not know reads Ended., whatever the value's shape, and JSON keeps it verbatim", () => {
    for (const taskEnd of ["from-the-future", "__proto__", "constructor", "hasOwnProperty", "toString", "valueOf", "Finished", "restart ", ""]) {
        const a = ask({ state: "ended", answeredAt: T0 + 5, taskEnd });
        assert.equal(taskAskLook(a, { live: true, now: T0 }), "ended", `look for ${JSON.stringify(taskEnd)}`);
        assert.equal(taskAskLine(a, "ended"), TASK_ASK_ENDED, `line for ${JSON.stringify(taskEnd)}`);
        const s = madeSession([a]);
        const { md } = serializeSession(s);
        assert.ok(md.includes(`Task ${a.task.id} asked (sh: git status): ${TASK_ASK_ENDED}`), `export for ${JSON.stringify(taskEnd)}:\n${md}`);
        assert.equal(sessionToJson(s).session.taskAsks[0].taskEnd, taskEnd, `exported verbatim: ${JSON.stringify(taskEnd)}`);
    }
});

// --- a replayed pending record never reopens a settled ask ---

test("GREEN reader: a replayed pending record never reopens a settled task ask: it stays settled and draws its settled line", () => {
    for (const settled of [ask({ state: "denied", answeredAt: T0 + 5 }), ask({ state: "allowed", answeredAt: T0 + 5 }), ask({ state: "ended", taskEnd: "finished", answeredAt: T0 + 5 })]) {
        const held = new Map();
        assert.equal(foldTaskAsk(held, settled), true);
        assert.equal(foldTaskAsk(held, ask()), false, `replayed pending for a ${settled.state} ask`);
        const a = held.get(settled.id);
        assert.equal(a.state, settled.state, "the settled state stands");
        assert.equal(taskAskLook(a, { live: true, now: T0 }), "settled");
        assert.notEqual(taskAskLine(a, "settled"), TASK_ASK_LOST);
        const { md } = serializeSession(madeSession([a]));
        assert.equal(md.includes(TASK_ASK_LOST), false, `a settled ask drawn lost:\n${md}`);
    }
});

// --- a crafted record is not held, and pollutes nothing ---

test("GREEN reader: a crafted record is not held: prototype-shaped or unknown states, a bad task step or id, no task; a prototype-shaped ask id pollutes no prototype", () => {
    const held = new Map();
    assert.equal(foldTaskAsk(held, ask()), true, "positive control");
    const bad = [
        ask({ id: "b1", state: "__proto__" }),
        ask({ id: "c1", state: "constructor" }),
        ask({ id: "d1", state: "toString" }),
        ask({ id: "e1", state: "pending", task: { ...task(), step: -0.5 } }),
        ask({ id: "f1", task: { ...task(), id: "" } }),
        ask({ id: "g1", task: null }),
    ];
    for (const b of bad) assert.equal(foldTaskAsk(held, b), false, `held: ${JSON.stringify(b)}`);
    assert.deepEqual([...held.keys()], [ask().id], "only the valid ask is held");
    foldTaskAsk(held, ask({ id: "__proto__" }));
    assert.equal(held.get("__proto__")?.id, "__proto__", "a Map holds a prototype-shaped id under its own key");
    assert.equal({}.id, undefined, "Object.prototype untouched");
    assert.equal({}.state, undefined, "Object.prototype untouched");
    assert.equal(Object.getPrototypeOf(held.get("__proto__")), Object.prototype, "the held ask is a plain object");
});
