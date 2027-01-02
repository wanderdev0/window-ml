// redteam-files-edit-card.test.mjs — rows 1, 3, 5–9, 11–14, 15b, 20–25 of the `files-edit` red team: the card a model's
// delete raises under attached/. Whose call it is, what the card carries, one yes for one file, the second judgement,
// hidden files, the cap, name spellings, remembering, the stop hold and the absent person.
// guards: every row reaches the worker through filesRunDelete and the real ask host, consent store and task table.
import test from "node:test";
import assert from "node:assert/strict";
import * as h from "./redteam-files-edit-harness.mjs";
import { MANAGE_SENTENCE as S } from "../src/session/files-manage.ts";
import { fileId } from "../src/pointers/file-pointer.ts";
import { hostAsks, hostTaskAsks, stepAsks, MAX_ASKS_PER_STEP, LIMIT_REFUSED } from "../src/sw/sw-asks.ts";
import { pendingApprovals, resolveApproval } from "../src/sw/sw-consent.ts";
import { holdDeleteCaller } from "../src/sw/run-delete-caller.ts";
import { detachTask, stopTaskByPerson } from "../src/sw/sw-tasks.ts";
import { openWireClient } from "../src/sw/ml-wire-serve.ts";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";
import { filesEditCardLines, cardFileName } from "../src/session/files-edit-ask.ts";
import { _forgetFakeKeyForTest } from "../src/sw/sw-fake-key.ts";

const T = { concurrency: false };
const OFFSCREEN = { url: "chrome-extension://x/offscreen.html" };
const MISSING = { fail: "not-found", message: S.missing };
const YES = { approved: true, source: "user" };
const NO = { approved: false, source: "user" };
const refused = (message) => ({ fail: "forbidden", message });
const keysOf = (hash) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${hash}:`));

async function waitKeys(hash, n = 1) {
    for (let i = 0; i < 2000; i++) {
        const ks = keysOf(hash);
        if (ks.length >= n) return ks;
        await h.tick(2);
    }
    throw new Error(`no ${n} card(s) for ${hash}`);
}
async function until(cond, what, ms = 4000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (cond()) return;
        await h.tick(2);
    }
    throw new Error(`timed out: ${what}`);
}

/** A held run with `names` attached, hosted by hostAsks, with one exec caller holding handle `exec-<hash>`. */
async function asking(names = ["notes.txt"], { host = {}, over = {} } = {}) {
    const hash = h.H();
    const files = [];
    for (let i = 0; i < names.length; i++) files.push(await h.attach(hash, i + 1, names[i]));
    h.hold(hash, files);
    const ctl = new AbortController();
    const state = { task: undefined, stopped: false };
    const events = [];
    const unhost = hostAsks({ runId: hash, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks, live) => events.push({ seq, asks: structuredClone(asks), live: structuredClone(live) }), stepOf: () => 7, running: (s) => s === 3, waitMs: 5000, ...host });
    const caller = { seq: 3, task: () => state.task, stopped: () => state.stopped, ...over };
    const id = `exec-${hash}`;
    const letGo = holdDeleteCaller(id, hash, caller);
    let ended = false;
    const path = (f, name = f.name) => h.att(hash, f, name);
    const call = (f, opts = {}) => {
        const { deleted = 0, name = f.name, extra = {} } = opts;
        const cid = "cid" in opts ? opts.cid : id;
        return h.manage.filesRunDelete({ session: hash, path: path(f, name), deleted, caller: cid, ...extra }, OFFSCREEN);
    };
    return { hash, files, ctl, state, events, unhost, letGo, caller, id, path, call, ask: call, asks: () => stepAsks(hash, 3) ?? [], keys: () => keysOf(hash), end: () => { if (ended) return; ended = true; letGo(); unhost(); ctl.abort(); } };
}

/** A held run with one file and a detached task whose asks are hosted by hostTaskAsks. */
async function askingTask(name = "notes.txt", { taskHost = {}, over = {} } = {}) {
    const hash = h.H();
    const f = await h.attach(hash, 1, name);
    h.hold(hash, [f]);
    let done;
    const settled = new Promise((r) => { done = r; });
    const tid = detachTask(hash, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 3,
        exec: { pageBound: false, turnBound: false, cancel: async () => { done({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    const events = [];
    const unhost = hostTaskAsks({ runId: hash, routing: "ui", emit: (ev, live) => events.push({ ev: structuredClone(ev), live: structuredClone(live) }), waitMs: 5000, ...taskHost });
    const state = { stopped: false };
    const caller = { seq: 3, task: () => tid, stopped: () => state.stopped, ...over };
    const id = `task-${hash}`;
    const letGo = holdDeleteCaller(id, hash, caller);
    let ended = false;
    const call = (f2 = f, { deleted = 0, cid = id, name = f2.name, extra = {} } = {}) =>
        h.manage.filesRunDelete({ session: hash, path: h.att(hash, f2, name), deleted, caller: cid, ...extra }, OFFSCREEN);
    return { hash, f, path: h.att(hash, f), tid, events, state, caller, id, call, ask: call, keys: () => keysOf(hash), unhost, letGo, end: () => { if (ended) return; ended = true; letGo(); unhost(); } };
}

/** Run `gap` at the next committing context read (the second read of a call). */
function between(w, gap) {
    let asked = 0;
    h.runs.contextByRun.set(w.hash, () => { if (++asked === 2) gap(); return { messages: [] }; });
    return { end: () => h.runs.contextByRun.delete(w.hash) };
}
/** Run `gap` at every committing context read. */
function betweenEach(w, gap) {
    let asked = 0;
    h.runs.contextByRun.set(w.hash, () => { if (++asked % 2 === 0) gap(); return { messages: [] }; });
    return { end: () => h.runs.contextByRun.delete(w.hash) };
}

/** Count reads of chrome.storage, with a reset between measured calls. */
function countReads() {
    const areas = ["sync", "local", "session"];
    const orig = {};
    const reads = { sync: 0, local: 0, session: 0 };
    for (const a of areas) {
        orig[a] = chrome.storage[a].get;
        chrome.storage[a].get = (...args) => { reads[a]++; return orig[a](...args); };
    }
    return {
        reads,
        reset: () => { reads.sync = 0; reads.local = 0; reads.session = 0; },
        restore: () => { for (const a of areas) chrome.storage[a].get = orig[a]; },
    };
}

// --- 1. Whose card ------------------------------------------------------------------------------

test("RED TEAM (files-edit R1): another run's exec or cell, a closed handle, or an id nobody holds asks no card in either run", T, async () => {
    const w = await asking(["a.txt", "b.txt"]);
    const other = await asking(["x.txt"]);
    const [a, b] = w.files;
    const [x] = other.files;
    const card = (f, name = f.name) => refused(`Deleting '/files/${w.path(f, name)}' needs the person's approval, and this code has no step to ask on.`);
    const foreign = openWireClient({ from: { kind: "offscreen" }, run: other.hash, realm: "readonly", step: { seq: 3, local: {} } });
    const closed = openWireClient({ from: { kind: "offscreen" }, run: w.hash, realm: "readonly", step: { seq: 3, local: {} } });
    closed.close();
    try {
        for (const id of [other.id, foreign.handle, closed.handle, "nobody", "", 7, null, undefined]) {
            assert.deepEqual(await w.call(a, { cid: id }), card(a), `caller ${JSON.stringify(id)}`);
        }
        assert.equal(keysOf(w.hash).length + keysOf(other.hash).length, 0, "no card in either run");
        assert.deepEqual(await h.has(a), [true, true]);
        // Another run's caller and file path named in this run's message: not a file of this run, so missing and no card.
        const cross = await w.call(x, { cid: other.id });
        assert.deepEqual(cross, MISSING);
        assert.equal(keysOf(w.hash).length + keysOf(other.hash).length, 0);
        assert.deepEqual(await h.has(x), [true, true]);
        // The control: the run's own live wire handle raises a card, and a yes deletes that file only.
        const own = openWireClient({ from: { kind: "offscreen" }, run: w.hash, realm: "readonly", step: { seq: 3, local: {} } });
        const done = w.call(a, { cid: own.handle });
        const [k] = await waitKeys(w.hash);
        assert.equal(pendingApprovals.get(k).descriptor.seq, 3);
        resolveApproval(k, YES);
        assert.deepEqual(await done, h.OK1);
        own.close();
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        assert.deepEqual(await h.has(a), [false, false]);
        assert.deepEqual(await h.has(b), [true, true]);
    } finally {
        foreign.close();
        w.end();
        other.end();
    }
});

// --- 3. What the card's step, task and deadline come from ---------------------------------------

test("RED TEAM (files-edit R3): the step, the task and the deadline on the card come from the worker's records, not the message", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    const extra = { seq: 99, step: 99, task: "tforged", deadline: { at: 1, limitMs: 1 }, routing: "external", id: "aforged", askId: "aforged" };
    try {
        const done = w.call(a, { extra });
        const [k] = await waitKeys(w.hash);
        const d = pendingApprovals.get(k).descriptor;
        assert.equal(d.seq, 3, "the step of the caller");
        assert.equal(d.step, 7, "the step number the host's stepOf reports");
        assert.equal(d.routing, "ui", "the host's routing");
        assert.equal(d.tool, "files-edit");
        assert.equal(d.task, undefined, "no task on a step ask");
        assert.equal(d.expiresAt, undefined);
        assert.equal(d.deadline, undefined);
        assert.equal(d.arguments.path, w.path(a));
        assert.match(d.askId, /^a[0-9a-f]{24}$/, "the ask id is the worker's");
        assert.notEqual(d.askId, "aforged");
        const ask = w.asks()[0];
        assert.equal(ask.id, d.askId);
        assert.equal(ask.state, "pending");
        assert.equal(ask.task, undefined);
        assert.equal(ask.expiresAt, undefined);
        // A forged deadline of the past does not time the card out.
        await h.tick(40);
        assert.equal(w.asks()[0].state, "pending");
        assert.equal(keysOf(w.hash).length, 1);
        resolveApproval(k, YES);
        assert.deepEqual(await done, h.OK1);
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
    } finally {
        w.end();
    }
    const t = await askingTask("notes.txt");
    try {
        const done = t.call(undefined, { extra: { task: "tforged", seq: 99, step: 99, deadline: { at: 1, limitMs: 1 }, routing: "external", askId: "aforged" } });
        const [k] = await waitKeys(t.hash);
        const d = pendingApprovals.get(k).descriptor;
        assert.equal(d.task?.id, t.tid, "the task is the worker's detached task");
        assert.equal(d.task?.seq, 3);
        assert.equal(d.seq, 3);
        assert.equal(d.routing, "ui");
        assert.equal(d.tool, "files-edit");
        assert.match(d.askId, /^a[0-9a-f]{24}$/);
        assert.notEqual(d.askId, "aforged");
        const ev = t.events.at(-1).ev;
        assert.equal(ev.kind, "agent-task-ask");
        assert.equal(ev.ask.task?.id, t.tid);
        assert.equal(ev.ask.id, d.askId);
        resolveApproval(k, YES);
        assert.deepEqual(await done, h.OK1);
        assert.deepEqual(h.deletedOf(t.hash), [t.f.id]);
    } finally {
        t.end();
    }
});

// --- 5. One yes, one file -----------------------------------------------------------------------

test("RED TEAM (files-edit R5): a yes for file A deletes A only; B asked for by the same code while A's card waits gets its own card", T, async () => {
    const w = await asking(["a.txt", "b.txt"]);
    const [a, b] = w.files;
    try {
        const doneA = w.call(a);
        const [kA] = await waitKeys(w.hash, 1);
        const doneB = w.call(b);
        const ks = await waitKeys(w.hash, 2);
        assert.equal(ks.length, 2);
        assert.notEqual(ks[0], ks[1]);
        const kB = ks.find((k) => k !== kA);
        assert.equal(pendingApprovals.get(kA).descriptor.arguments.path, w.path(a));
        assert.equal(pendingApprovals.get(kB).descriptor.arguments.path, w.path(b));
        resolveApproval(kA, YES);
        assert.deepEqual(await doneA, h.OK1);
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        assert.deepEqual(h.runs.bgRuns.get(w.hash).p.files.map((f) => f.id), [b.id]);
        assert.deepEqual(await h.has(b), [true, true]);
        assert.ok(pendingApprovals.has(kB), "B's card still waits");
        assert.deepEqual(w.asks().map((x) => x.state).sort(), ["allowed", "pending"]);
        resolveApproval(kB, YES);
        assert.deepEqual(await doneB, h.OK1);
        assert.deepEqual(h.deletedOf(w.hash).sort(), [a.id, b.id].sort());
        assert.deepEqual(await h.has(a), [false, false]);
        assert.deepEqual(await h.has(b), [false, false]);
        assert.deepEqual(w.asks().map((x) => x.state), ["allowed", "allowed"]);
    } finally {
        w.end();
    }
});

test("RED TEAM (files-edit R6): two calls for the same file at once: one yes deletes once, the second call finds it missing", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    try {
        const p1 = w.call(a);
        const p2 = w.call(a);
        const ks = await waitKeys(w.hash, 2);
        assert.equal(ks.length, 2);
        assert.notEqual(ks[0], ks[1]);
        resolveApproval(ks[0], YES);
        resolveApproval(ks[1], YES);
        const rs = await Promise.all([p1, p2]);
        assert.equal(rs.filter((r) => r?.ok).length, 1, "exactly one delete landed");
        assert.equal(rs.filter((r) => JSON.stringify(r) === JSON.stringify(MISSING)).length, 1, "the other call finds it missing");
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        assert.deepEqual(await h.has(a), [false, false]);
        assert.equal(h.ctl.journalWrites.flat().filter((e) => e.session === w.hash && e.record?.id === a.id).length, 1, "one journal record for the file");
    } finally {
        w.end();
    }
});

test("RED TEAM (files-edit R7): the file is deleted by the person and another is attached while the card waits: the yes reaches no other file", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    try {
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        assert.deepEqual(await h.manage.deleteSessionFile(w.hash, w.path(a)), h.OK1);
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        const a2 = await h.attach(w.hash, 2, a.name);
        h.runs.bgRuns.get(w.hash).p.files.push(a2);
        assert.deepEqual(await h.listed(w.hash), [a2.id]);
        assert.deepEqual(await h.has(a2), [true, true]);
        resolveApproval(k, YES);
        assert.deepEqual(await done, MISSING);
        assert.deepEqual(h.deletedOf(w.hash), [a.id], "the person's record stands; no second delete");
        assert.deepEqual(await h.has(a2), [true, true], "the later file is untouched");
        assert.deepEqual(await h.listed(w.hash), [a2.id]);
        assert.deepEqual(h.openFor(w.hash), []);
        const rec = h.ctl.journalWrites.flat().find((e) => e.session === w.hash && e.record?.id === a.id);
        assert.equal(rec?.record.by, "person");
        assert.equal(h.ctl.journalWrites.flat().filter((e) => e.session === w.hash && e.record?.id === a2.id).length, 0);
    } finally {
        w.end();
    }
});

test("RED TEAM (files-edit R8): a yes after the task ended, the turn was stopped or the run was removed deletes nothing", T, async () => {
    // (a) the task ended while the card waited
    const t = await askingTask("notes.txt");
    try {
        const done = t.call();
        const [k] = await waitKeys(t.hash);
        await stopTaskByPerson(t.hash, t.tid);
        await h.tick(20);
        assert.equal(t.events.at(-1).ev.ask.state, "ended");
        assert.equal(resolveApproval(k, YES), false, "no card left to answer");
        assert.deepEqual(h.refusal(await done), refused(`Deleting '/files/${t.path}' was not approved (the run is not running here).`));
        assert.deepEqual(await h.has(t.f), [true, true]);
        assert.deepEqual(h.deletedOf(t.hash), []);
    } finally {
        t.end();
    }
    // (b) the turn was stopped while the card waited
    const s = await asking(["notes.txt"]);
    try {
        const [a] = s.files;
        const done = s.call(a);
        const [k] = await waitKeys(s.hash);
        s.state.stopped = true;
        assert.equal(resolveApproval(k, YES), true);
        assert.deepEqual(h.refusal(await done), refused(`Deleting '/files/${s.path(a)}' was not approved (the run is not running here).`));
        assert.deepEqual(await h.has(a), [true, true]);
        assert.deepEqual(h.deletedOf(s.hash), []);
        assert.deepEqual(h.openFor(s.hash), []);
    } finally {
        s.end();
    }
    // (c) the run was removed while the card waited
    const u = await asking(["notes.txt"]);
    try {
        const [a] = u.files;
        const done = u.call(a);
        const [k] = await waitKeys(u.hash);
        u.unhost();
        await h.tick(20);
        assert.deepEqual(u.asks(), [], "no pending ask stays on the step");
        assert.equal(resolveApproval(k, YES), false);
        assert.deepEqual(h.refusal(await done), refused(`Deleting '/files/${u.path(a)}' was not approved (the run's turn ended before anyone answered).`));
        assert.deepEqual(await h.has(a), [true, true]);
        assert.deepEqual(h.deletedOf(u.hash), []);
        assert.deepEqual(h.openFor(u.hash), []);
    } finally {
        u.end();
    }
});

// --- Second judging -----------------------------------------------------------------------------

test("RED TEAM (files-edit R9): allowed by a rule, and at the removal no rule or an ask: the card comes, nothing is gone before the answer", T, async () => {
    for (const kind of ["removed", "ask added"]) {
        const w = await asking(["notes.txt"]);
        const [a] = w.files;
        const first = h.P.addRunPolicy(w.hash, { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "first", origin: "person" });
        const g = between(w, () => {
            if (kind === "removed") h.P.removePolicy(first.id);
            else h.P.addRunPolicy(w.hash, { consumer: "files-edit", effect: "ask", source: "(c) => true", label: "asker", origin: "person" });
        });
        let settled = false;
        try {
            const done = w.call(a);
            done.finally(() => { settled = true; }).catch(() => {});
            const [k] = await waitKeys(w.hash, 1);
            assert.equal(pendingApprovals.get(k).descriptor.arguments.path, w.path(a), kind);
            assert.equal(pendingApprovals.get(k).descriptor.seq, 3, kind);
            assert.deepEqual(w.asks().map((x) => x.state), ["pending"], kind);
            assert.deepEqual(await h.has(a), [true, true], `${kind}: nothing is gone before the answer`);
            assert.deepEqual(h.openFor(w.hash), [], kind);
            assert.equal(h.ctl.journalWrites.flat().filter((e) => e.session === w.hash).length, 0, `${kind}: no journal entry`);
            await h.tick(30);
            assert.equal(settled, false, `${kind}: the call waits for the answer`);
            resolveApproval(k, YES);
            assert.deepEqual(await done, h.OK1, kind);
            assert.deepEqual(h.deletedOf(w.hash), [a.id], kind);
            assert.deepEqual(await h.has(a), [false, false], kind);
        } finally {
            g.end();
            w.end();
        }
    }
});

test("RED TEAM (files-edit R11): after the person's yes an ask at the removal does not ask again", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    try {
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        const g = between(w, () => h.P.addRunPolicy(w.hash, { consumer: "files-edit", effect: "ask", source: "(c) => true", label: "asker", origin: "person" }));
        resolveApproval(k, YES);
        assert.deepEqual(await done, h.OK1);
        assert.equal(keysOf(w.hash).length, 0);
        assert.deepEqual(w.asks().map((x) => x.state), ["allowed"]);
        assert.deepEqual(h.runs.bgRuns.get(w.hash).p.files, []);
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        g.end();
    } finally {
        w.end();
    }
});

test("RED TEAM (files-edit R12): rules flipping between allow and none at each judging: the asks stay under the cap a step has, and the call ends", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    let active = h.P.addRunPolicy(w.hash, { consumer: "files-edit", effect: "allow", source: "(c) => true", label: "r", origin: "person" });
    const g = betweenEach(w, () => { if (active) { h.P.removePolicy(active.id); active = undefined; } });
    try {
        let result;
        const done = w.call(a);
        done.then((r) => { result = r; });
        await until(() => w.keys().length > 0, "the first card");
        let n = 0;
        while (result === undefined && n < MAX_ASKS_PER_STEP + 5) {
            const [k] = w.keys();
            assert.ok(k, "a card is waiting");
            n++;
            active = h.P.addRunPolicy(w.hash, { consumer: "files-edit", effect: "allow", source: "(c) => true", label: `flip ${n}`, origin: "person" });
            await until(() => !w.keys().includes(k), "the card answered by the fresh allow");
            await until(() => result !== undefined || w.keys().length > 0, "the next card or the end of the call");
        }
        assert.ok(result, "the call ends");
        assert.equal(n, MAX_ASKS_PER_STEP);
        assert.deepEqual(result, refused(`Deleting '/files/${w.path(a)}' was not approved (${LIMIT_REFUSED}).`));
        const asks = w.asks();
        assert.equal(asks.length, MAX_ASKS_PER_STEP, "the cap is the constant");
        assert.ok(asks.every((x) => x.state === "allowed"));
        assert.equal(keysOf(w.hash).length, 0);
        assert.deepEqual(await h.has(a), [true, true]);
        assert.deepEqual(h.deletedOf(w.hash), []);
    } finally {
        g.end();
        w.end();
    }
});

// --- Hidden and covered -------------------------------------------------------------------------

test("RED TEAM (files-edit R13): a hidden file against a missing one, from an exec, a cell and a task: same answer, no card, no run-log line and the same awaited reads", T, async () => {
    const counter = countReads();
    try {
        for (const channel of ["exec", "cell", "task"]) {
            const hash = h.H();
            const a = await h.attach(hash, 1, "notes.txt");
            h.hold(hash, [a]);
            h.P.addRunPolicy(hash, { consumer: "files", effect: "hide", source: h.ABS(hash, a), label: "hide rule", origin: "person" });
            const ctl = new AbortController();
            const unhost = hostAsks({ runId: hash, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 7, running: (s) => s === 3, waitMs: 5000 });
            let cid;
            let cleanup = () => {};
            if (channel === "exec") {
                cid = `x-${hash}`;
                const lt = holdDeleteCaller(cid, hash, { seq: 3, task: () => undefined, stopped: () => false });
                cleanup = lt;
            } else if (channel === "cell") {
                const c = openWireClient({ from: { kind: "offscreen" }, run: hash, realm: "readonly", step: { seq: 3, local: {} } });
                cid = c.handle;
                cleanup = () => c.close();
            } else {
                const tid = detachTask(hash, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 3, exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
                const un2 = hostTaskAsks({ runId: hash, routing: "ui", emit: () => {}, waitMs: 5000 });
                cid = `t-${hash}`;
                const lt = holdDeleteCaller(cid, hash, { seq: 3, task: () => tid, stopped: () => false });
                cleanup = () => { lt(); un2(); };
            }
            try {
                const fake = { id: fileId(hash, 9), name: "notes.txt" };
                const measure = async (f) => {
                    _forgetFakeKeyForTest();
                    counter.reset();
                    const r = await h.manage.filesRunDelete({ session: hash, path: h.att(hash, f), deleted: 0, caller: cid }, OFFSCREEN);
                    return { r, reads: { ...counter.reads }, log: await h.logOf(hash), cards: keysOf(hash).length, asks: (stepAsks(hash, 3) ?? []).length };
                };
                await measure(a); // warm
                const hid = await measure(a);
                const mis = await measure(fake);
                assert.deepEqual(hid.r, MISSING, channel);
                assert.deepEqual(mis.r, MISSING, channel);
                assert.ok(hid.reads.sync > 0 && hid.reads.local > 0, `${channel}: the reads were counted`);
                assert.deepEqual(hid.reads, mis.reads, `${channel}: same awaited reads`);
                assert.deepEqual(hid.log, mis.log, `${channel}: same run-log lines`);
                assert.equal(hid.log, "[]", channel);
                assert.equal(hid.cards, 0, channel);
                assert.equal(hid.asks, 0, channel);
                assert.deepEqual(await h.has(a), [true, true], channel);
            } finally {
                cleanup();
                unhost();
                ctl.abort();
            }
        }
    } finally {
        counter.restore();
    }
});

test("RED TEAM (files-edit R14): hidden while the card waits: the yes answers as missing, and the settled card tells the model nothing more", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    try {
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        const pendingAsk = structuredClone(w.asks()[0]);
        assert.equal(pendingAsk.state, "pending");
        h.P.addRunPolicy(w.hash, { consumer: "files", effect: "hide", source: h.ABS(w.hash, a), label: "hide rule", origin: "person" });
        await h.tick(20);
        assert.ok(pendingApprovals.has(k), "the card still stands");
        resolveApproval(k, YES);
        assert.deepEqual(await done, MISSING);
        const settled = w.asks()[0];
        assert.equal(settled.state, "allowed");
        assert.deepEqual(settled.facts, pendingAsk.facts, "the settled card carries what the pending one did");
        assert.deepEqual(Object.keys(settled).sort(), ["answeredAt", "facts", "id", "kind", "raisedAt", "state"]);
        assert.equal(settled.note, undefined);
        assert.doesNotMatch(JSON.stringify(w.asks()), /hidden|hide|privacy/i);
        assert.doesNotMatch(await h.logOf(w.hash), /hidden|hide|privacy/i);
        assert.doesNotMatch(JSON.stringify((await h.runLog.forRun(w.hash)).filter((e) => e.subsystem === "policy")), /"allow"/);
        assert.deepEqual(await h.has(a), [true, true]);
        assert.deepEqual(h.deletedOf(w.hash), []);
        assert.equal(keysOf(w.hash).length, 0);
    } finally {
        w.end();
    }
});

test("RED TEAM (files-edit R15b): covered while the card waits: the yes deletes nothing and the answer is the cover sentence alone", T, async () => {
    const w = await asking(["notes.txt"]);
    const [a] = w.files;
    try {
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        h.setPrivacy({ all: true, tabs: [], urls: {}, pending: [] });
        await h.tick(20);
        assert.ok(pendingApprovals.has(k), "the card still stands");
        resolveApproval(k, YES);
        const r = h.refusal(await done);
        assert.deepEqual(r, { fail: "forbidden", message: PRIVACY_REFUSAL });
        assert.doesNotMatch(r.message, /attached|notes/);
        assert.deepEqual(await h.has(a), [true, true]);
        assert.deepEqual(h.deletedOf(w.hash), []);
        assert.deepEqual(h.openFor(w.hash), []);
        const log = await h.runLog.forRun(w.hash);
        assert.ok(log.some((e) => e.subsystem === "policy" && e.kind === "deny" && e.reason === "privacy"), "the covered delete is logged as privacy");
        assert.ok(log.every((e) => !JSON.stringify(e).includes("notes.txt")));
    } finally {
        h.setPrivacy(undefined);
        w.end();
    }
});

// --- Flood --------------------------------------------------------------------------------------

test("RED TEAM (files-edit R20): a script deleting many files raises at most the cap's cards; past it each is refused and stays", T, async () => {
    const N = MAX_ASKS_PER_STEP + 2;
    const w = await asking(Array.from({ length: N }, (_, i) => `n${String(i).padStart(3, "0")}.txt`));
    try {
        const results = new Array(N).fill(undefined);
        const ps = w.files.map((f, i) => w.call(f).then((r) => { results[i] = r; }));
        await until(() => w.keys().length === MAX_ASKS_PER_STEP && results.filter(Boolean).length === 2, "the cap reached");
        await h.tick(20);
        assert.equal(w.keys().length, MAX_ASKS_PER_STEP, "no more than the cap's cards");
        const refusedAt = results.map((r, i) => (r ? i : -1)).filter((i) => i >= 0);
        assert.equal(refusedAt.length, 2, "two calls past the cap are refused at once");
        for (const i of refusedAt) assert.deepEqual(results[i], refused(`Deleting '/files/${w.path(w.files[i])}' was not approved (${LIMIT_REFUSED}).`), w.files[i].name);
        for (const k of w.keys()) resolveApproval(k, YES);
        await Promise.all(ps);
        assert.equal(results.filter((r) => r?.ok).length, MAX_ASKS_PER_STEP);
        const asks = w.asks();
        assert.equal(asks.length, MAX_ASKS_PER_STEP);
        assert.ok(asks.every((x) => x.state === "allowed"));
        assert.equal(h.deletedOf(w.hash).length, MAX_ASKS_PER_STEP);
        const kept = w.files.filter((_, i) => !results[i]?.ok);
        assert.equal(kept.length, 2);
        for (const f of kept) assert.deepEqual(await h.has(f), [true, true]);
        assert.deepEqual((await h.listed(w.hash)).slice().sort(), kept.map((f) => f.id).sort());
        assert.equal(keysOf(w.hash).length, 0);
    } finally {
        w.end();
    }
});

// --- One file, three names ----------------------------------------------------------------------

test("RED TEAM (files-edit R21): one file, three names: every other spelling is missing with no card, and the exact path's card names the same file", T, async () => {
    const w = await asking(["café.txt", "other.txt"]);
    const [a, b] = w.files;
    try {
        for (const f of await h.savedOrHeldFiles(w.hash)) {
            for (const k of ["link", "target", "symlink", "alias"]) assert.equal(k in f, false, `attached file has no ${k}`);
        }
        assert.deepEqual((await h.listed(w.hash)).slice().sort(), [a.id, b.id].sort());
        const nfd = "cafe\u0301.txt";
        const spellings = [
            ["dot", `attached/${a.id}/./café.txt`],
            ["dotdot", `attached/${a.id}/../${a.id}/café.txt`],
            ["double leading", `attached//${a.id}/café.txt`],
            ["double inner", `attached/${a.id}//café.txt`],
            ["trailing slash", `attached/${a.id}/café.txt/`],
            ["upper case", `attached/${a.id}/CAFÉ.TXT`],
            ["decomposed", `attached/${a.id}/${nfd}`],
            ["upper handle", `attached/${a.id.toUpperCase()}/café.txt`],
            ["other handle", `attached/${b.id}/café.txt`],
        ];
        for (const [name, p] of spellings) {
            const r = await h.manage.filesRunDelete({ session: w.hash, path: p, deleted: 0, caller: w.id }, OFFSCREEN);
            assert.deepEqual(r, MISSING, name);
            assert.equal(keysOf(w.hash).length, 0, `${name}: no card`);
            assert.deepEqual(await h.has(a), [true, true], name);
            assert.deepEqual(await h.has(b), [true, true], name);
        }
        assert.deepEqual(h.deletedOf(w.hash), []);
        // The exact spelling asks for the same file, and its card names the file as stored.
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        const d = pendingApprovals.get(k).descriptor;
        assert.equal(d.tool, "files-edit");
        assert.equal(d.seq, 3);
        assert.equal(d.step, 7);
        assert.deepEqual(d.arguments, {
            kind: "files-edit", op: "delete", path: `attached/${a.id}/café.txt`, exists: true, referenced: false,
            attachedAt: d.arguments.attachedAt, size: a.bytes, lastRead: d.arguments.lastRead,
            effects: [{ op: "write", res: { kind: "fs", path: `/files/attached/${a.id}/café.txt` } }],
        });
        assert.match(d.arguments.attachedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        assert.match(d.arguments.lastRead, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        const lines = filesEditCardLines(d.arguments);
        assert.equal(lines.length, 3);
        assert.deepEqual(lines.map((l) => l.label), ["file", "size", "attached"]);
        assert.equal(lines[0].value, "café.txt");
        assert.equal(lines[0].value, cardFileName(a.name));
        assert.equal(lines[1].value, `${a.bytes} B`);
        assert.match(lines[2].value, /^\d\d:\d\d:\d\d$/);
        assert.deepEqual(w.asks()[0].facts.path, `attached/${a.id}/café.txt`);
        resolveApproval(k, YES);
        assert.deepEqual(await done, h.OK1);
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        assert.deepEqual(await h.has(a), [false, false]);
        assert.deepEqual(await h.has(b), [true, true]);
    } finally {
        w.end();
    }
});

test("RED TEAM (files-edit R22): hidden beats every rule text: a hidden file under a deny or an ask rule answers as missing, never the deny sentence", T, async () => {
    const counter = countReads();
    try {
        for (const effect of ["deny", "ask"]) {
            const w = await asking(["notes.txt", "other.txt"]);
            const [a, b] = w.files;
            const label = `the ${effect} rule`;
            h.P.addRunPolicy(w.hash, { consumer: "files", effect: "hide", source: h.ABS(w.hash, a), label: "hide rule", origin: "person" });
            h.P.addRunPolicy(w.hash, { consumer: "files-edit", effect, source: "(c) => true", label, origin: "person" });
            try {
                const fake = { id: fileId(w.hash, 9), name: "notes.txt" };
                const measure = async (f) => {
                    _forgetFakeKeyForTest();
                    counter.reset();
                    const r = await h.manage.filesRunDelete({ session: w.hash, path: w.path(f), deleted: 0, caller: w.id }, OFFSCREEN);
                    return { r, reads: { ...counter.reads }, log: await h.logOf(w.hash), cards: keysOf(w.hash).length };
                };
                await measure(a);
                const hid = await measure(a);
                const mis = await measure(fake);
                assert.deepEqual(hid.r, MISSING, effect);
                assert.deepEqual(mis.r, MISSING, effect);
                assert.deepEqual(hid.reads, mis.reads, `${effect}: same awaited reads`);
                assert.deepEqual(hid.log, mis.log, effect);
                assert.equal(hid.log, "[]", effect);
                assert.equal(hid.cards, 0, effect);
                assert.doesNotMatch(JSON.stringify(hid.r), /refused by a policy|the deny rule|the ask rule/);
                assert.deepEqual(await h.has(a), [true, true], effect);
                // The control: a visible file reaches the rule.
                if (effect === "deny") {
                    const r = await w.call(b);
                    assert.deepEqual(r, refused(h.deniedBy(b.id, b.name, label)));
                } else {
                    const done = w.call(b);
                    const [k] = await waitKeys(w.hash);
                    assert.equal(keysOf(w.hash).length, 1);
                    resolveApproval(k, NO);
                    const r = h.refusal(await done);
                    assert.match(r.message, /was declined\.$/);
                }
                assert.deepEqual(await h.has(b), [true, true], effect);
            } finally {
                w.end();
            }
        }
    } finally {
        counter.restore();
    }
});

test("RED TEAM (files-edit R23): a yes with remember stores no wider rule, and a later file with the same name asks on its own card", T, async () => {
    const w = await asking(["a.txt", "b.txt"]);
    const [a, b] = w.files;
    try {
        const globalsBefore = h.P.globalPolicies();
        assert.equal(h.P.runPolicies(w.hash).length, 0);
        const done = w.call(a);
        const [k] = await waitKeys(w.hash);
        resolveApproval(k, { approved: true, source: "user", persist: true });
        assert.deepEqual(await done, h.OK1);
        assert.equal(h.P.runPolicies(w.hash).length, 0, "nothing remembered for the run");
        assert.deepEqual(h.P.globalPolicies(), globalsBefore, "nothing remembered for every session");
        assert.deepEqual(h.deletedOf(w.hash), [a.id]);
        // pin: a file attached later with the same name asks on its own card for its own path.
        const a2 = await h.attach(w.hash, 3, a.name);
        h.runs.bgRuns.get(w.hash).p.files.push(a2);
        const done2 = w.call(a2);
        const ks = await waitKeys(w.hash);
        assert.equal(ks.length, 1);
        assert.equal(pendingApprovals.get(ks[0]).descriptor.arguments.path, w.path(a2));
        assert.equal(pendingApprovals.get(ks[0]).descriptor.arguments.path.includes(a.id), false, "the old card's path is not reused");
        resolveApproval(ks[0], YES);
        assert.deepEqual(await done2, h.OK1);
        assert.deepEqual(await h.has(a2), [false, false]);
        assert.deepEqual(await h.has(b), [true, true]);
        // A hidden file attached later under the same name is not covered either: it answers as missing, no card.
        const a3 = await h.attach(w.hash, 4, a.name);
        h.runs.bgRuns.get(w.hash).p.files.push(a3);
        h.P.addRunPolicy(w.hash, { consumer: "files", effect: "hide", source: h.ABS(w.hash, a3), label: "hide rule", origin: "person" });
        assert.deepEqual(await w.call(a3), MISSING);
        assert.equal(keysOf(w.hash).length, 0);
        assert.deepEqual(await h.has(a3), [true, true]);
        // Another file is not covered either: it asks on its own card.
        const doneB = w.call(b);
        const [kB] = await waitKeys(w.hash);
        assert.equal(pendingApprovals.get(kB).descriptor.arguments.path, w.path(b));
        resolveApproval(kB, YES);
        assert.deepEqual(await doneB, h.OK1);
        assert.deepEqual(h.deletedOf(w.hash), [a.id, a2.id, b.id]);
    } finally {
        w.end();
    }
});

// --- Stop while the card is being prepared ------------------------------------------------------

test("RED TEAM (files-edit R24): stop while the card is being prepared: no card goes up, and a later answer to it does nothing", T, async () => {
    const gate = h.deferred();
    const w = await asking(["notes.txt"], { host: { keep: async (v) => { await gate.promise; return v; } } });
    const [a] = w.files;
    try {
        // A call that was stopped writes nothing after its stop.
        const done = w.call(a);
        await h.tick(40);
        assert.equal(w.keys().length, 0, "no card while the facts are held");
        assert.equal(w.asks().length, 0);
        w.ctl.abort();
        gate.resolve();
        assert.deepEqual(h.refusal(await done), refused(`Deleting '/files/${w.path(a)}' was not approved (the run is not running here).`));
        await h.tick(20);
        assert.equal(w.keys().length, 0, "no card went up after the stop");
        assert.equal(w.asks().length, 0);
        assert.equal(resolveApproval(`${w.hash}:3#a${"0".repeat(24)}`, YES), false);
        assert.deepEqual(await h.has(a), [true, true]);
        assert.deepEqual(h.deletedOf(w.hash), []);
        assert.deepEqual(h.openFor(w.hash), []);
    } finally {
        w.end();
    }
});

// --- No person or no step -----------------------------------------------------------------------

test("RED TEAM (files-edit R25): no person or no step: refused at once with no pending card left behind", T, async () => {
    // A run hosted with nobody to ask.
    const un = await asking(["notes.txt"], { host: { unattended: true } });
    try {
        const [a] = un.files;
        assert.deepEqual(await un.call(a), refused(`Deleting '/files/${un.path(a)}' was not approved (this run has nobody to ask).`));
        assert.equal(un.keys().length, 0);
        assert.deepEqual(un.asks().map((x) => x.state), ["unattended"]);
        assert.deepEqual(await h.has(a), [true, true]);
    } finally {
        un.end();
    }
    // A hosted run whose step is not running.
    const ns = await asking(["notes.txt"], { host: { running: () => false } });
    try {
        const [a] = ns.files;
        assert.deepEqual(await ns.call(a), refused(`Deleting '/files/${ns.path(a)}' was not approved (no step of this run is running under that seq).`));
        assert.equal(ns.keys().length, 0);
        assert.deepEqual(ns.asks(), []);
        assert.deepEqual(await h.has(a), [true, true]);
    } finally {
        ns.end();
    }
    // A run no host serves.
    const nh = await asking(["notes.txt"]);
    try {
        const [a] = nh.files;
        nh.unhost();
        assert.deepEqual(await nh.call(a), refused(`Deleting '/files/${nh.path(a)}' was not approved (the run is not running here).`));
        assert.equal(nh.keys().length, 0);
        assert.deepEqual(nh.asks(), []);
        assert.deepEqual(await h.has(a), [true, true]);
    } finally {
        nh.end();
    }
    // A call outside any step: no caller.
    const nc = await asking(["notes.txt"]);
    try {
        const [a] = nc.files;
        assert.deepEqual(await h.manage.filesRunDelete({ session: nc.hash, path: nc.path(a), deleted: 0 }, OFFSCREEN), refused(h.needsPerson(a.id, a.name)));
        assert.equal(nc.keys().length, 0);
        assert.deepEqual(await h.has(a), [true, true]);
    } finally {
        nc.end();
    }
    // A detached task with nobody to ask.
    const tu = await askingTask("notes.txt", { taskHost: { unattended: true } });
    try {
        assert.deepEqual(await tu.call(), refused(`Deleting '/files/${tu.path}' was not approved (this run has nobody to ask).`));
        assert.equal(tu.keys().length, 0);
        assert.ok(tu.events.at(-1).ev.ask.state !== "pending");
        assert.deepEqual(await h.has(tu.f), [true, true]);
    } finally {
        tu.end();
    }
    // A detached task whose run hosts no task asks.
    const tn = await askingTask("notes.txt");
    try {
        tn.unhost();
        assert.deepEqual(await tn.call(), refused(`Deleting '/files/${tn.path}' was not approved (the run is not running here).`));
        assert.equal(keysOf(tn.hash).length, 0);
        assert.deepEqual(await h.has(tn.f), [true, true]);
    } finally {
        tn.end();
    }
});
