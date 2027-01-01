// blocked-line.test.mjs — where a paused python cell is stopped (`StepAsk.at`), from the sandbox's note to the ask a
// surface draws (docs/dev/output-and-code.md): how often a note goes (src/python/stopped-note.ts), what the worker keeps of a
// position (src/ask-site.ts `stoppedSiteIn`), whose asks it moves (sw-ml-wire.ts `onMlStopped`, sw-asks.ts
// `noteStoppedAt`), and that it is in no export and in nothing a page reads or writes. Display only: it decides nothing.
// The driver that reads the position inside Pyodide: tests/blocked-line-driver.test.mjs.

import "./stub-css.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";

/** What was written to storage.session, in order. */
const sessionSets = [];
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : m.type === "PY_RESULT" ? { result: null } : {}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async (o) => { sessionSets.push(structuredClone(o)); }, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), onChanged: { addListener() {} } },
        onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
globalThis.indexedDB ??= new IDBFactory();
globalThis.IDBKeyRange ??= IDBKeyRange;
const { stoppedNotes, STOPPED_NOTE_MS } = await import("../src/python/stopped-note.ts");
const { stoppedSiteIn } = await import("../src/ask-site.ts");
const { sentSiteOf } = await import("../src/ask-values.ts");
const { onMlStopped } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient, wireClient } = await import("../src/sw/ml-wire-serve.ts");
const { ASK_DEADLINE_MARGIN_MS, hostAsks, hostTaskAsks, raiseAsk, stepAsks } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { detachTask, endTasks } = await import("../src/sw/sw-tasks.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { withoutAskValues, withoutPageWhy } = await import("../src/event-admission.ts");
_setRegistryForTest([]);

/** The span of `needle` in `code`: 1-based lines, 0-based columns, the end exclusive. */
function spanOf(code, needle) {
    const from = code.indexOf(needle);
    assert.ok(from >= 0, needle);
    const at = (i) => { const up = code.slice(0, i).split("\n"); return [up.length, up.at(-1).length]; };
    const [line, col] = at(from), [endLine, endCol] = at(from + needle.length);
    return { line, col, endLine, endCol };
}

// --- how often the sandbox says where the cell is stopped ---

/** A note channel on a clock the row moves. */
function channel() {
    const sent = [], timers = [];
    let now = 1000, waiting = true;
    const { say, carried } = stoppedNotes({ send: (at) => sent.push(at), waiting: () => waiting, now: () => now, setTimer: (fn, ms) => timers.push({ fn, at: now + ms }) });
    const pass = (ms) => { now += ms; for (const t of timers.splice(0)) if (t.at <= now) t.fn(); else timers.push(t); };
    return { sent, timers, say, carried, pass, answered: () => { waiting = false; } };
}

test("the first position goes at once, and of those that come too soon only the newest goes, once the time is up", () => {
    const c = channel();
    c.say("[1,0,1,5]"); c.say("[2,0,2,5]"); c.say("null"); c.say("[3,0,3,5]");
    assert.deepEqual(c.sent, [[1, 0, 1, 5]]);
    assert.equal(c.timers.length, 1, "one timer, whatever comes");
    c.pass(STOPPED_NOTE_MS - 1);
    assert.equal(c.sent.length, 1);
    c.pass(1);
    assert.deepEqual(c.sent, [[1, 0, 1, 5], [3, 0, 3, 5]]);
    c.pass(STOPPED_NOTE_MS);
    assert.equal(c.sent.length, 2, "nothing new, nothing sent");
});

test("a cell that stops ten thousand times in a second says it at most once per STOPPED_NOTE_MS", () => {
    const c = channel();
    for (let i = 0; i < 10_000; i++) { c.say(`[${i + 1},0,${i + 1},5]`); c.pass(0.1); }
    assert.ok(c.sent.length >= 2 && c.sent.length <= 1000 / STOPPED_NOTE_MS + 1, String(c.sent.length));
});

test("with no call waiting it says nothing, a note held back included, and text that is no JSON costs only itself", () => {
    const c = channel();
    c.say("[1,0,1,5]"); c.say("[2,0,2,5]");
    c.answered();
    c.pass(STOPPED_NOTE_MS); c.say("[3,0,3,5]"); c.pass(STOPPED_NOTE_MS);
    assert.deepEqual(c.sent, [[1, 0, 1, 5]]);
    const d = channel();
    d.say("not json"); d.pass(STOPPED_NOTE_MS); d.say("[4,0,4,5]");
    assert.deepEqual(d.sent, [[4, 0, 4, 5]]);
});

test("a note held back is dropped when a call goes out with a newer position, and only then", () => {
    const c = channel();
    c.say("[1,0,1,5]"); c.say("null");
    c.carried({ line: 5, col: 0, endLine: 5, endCol: 9, at: [5, 0, 5, 9] });
    c.pass(STOPPED_NOTE_MS);
    assert.deepEqual(c.sent, [[1, 0, 1, 5]], "the call said where the cell is");
    c.say("[6,0,6,5]");
    assert.deepEqual(c.sent, [[1, 0, 1, 5], [6, 0, 6, 5]], "the next place is told as before");
    c.say("[7,0,7,5]");
    for (const site of [undefined, null, "at", { line: 5 }]) c.carried(site);
    c.pass(STOPPED_NOTE_MS);
    assert.deepEqual(c.sent.at(-1), [7, 0, 7, 5], "a call that says no position drops nothing");
});

// --- what the worker keeps of a position: an `await` of the code it holds, or the ask's own call ---

const CODE = [
    "import asyncio",
    "# await nothing(here)",
    'a = ml.sh.run(["echo", "1"])',
    'b = ml.sh.run(["echo", "2"])',
    's = "await a"',
    "both = await asyncio.gather(",
    "    a, b)",
    "awaited = f(await a, 2)",
].join("\n");
const SITE = spanOf(CODE, 'ml.sh.run(["echo", "1"])');
const GATHER = spanOf(CODE, "await asyncio.gather(\n    a, b)");

test("kept: an `await` over one line or several, one inside another call, and the ask's own call for a call that waits in place", () => {
    for (const span of [GATHER, spanOf(CODE, "await a, 2").line && { ...spanOf(CODE, "await a, 2"), endCol: spanOf(CODE, "await a, 2").col + 7 }, SITE])
        assert.deepEqual(stoppedSiteIn(CODE, { ...span, extra: 1 }, SITE), span);
});

test("refused: a comment, a string, a longer name, a plain call that is not the ask's, a span that cuts a token or a bracket, one outside the code", () => {
    const refused = {
        comment: spanOf(CODE, "await nothing(here)"),
        string: { line: 5, col: 5, endLine: 5, endCol: 12 },
        "a longer name": spanOf(CODE, "awaited"),
        "another call": spanOf(CODE, 'ml.sh.run(["echo", "2"])'),
        "the keyword alone": { ...GATHER, endLine: 6, endCol: GATHER.col + 5 },
        "an open bracket": { ...GATHER, endLine: 6, endCol: CODE.split("\n")[5].length },
        "one bracket too many": spanOf(CODE, "await a, 2)"),
        "half a token": { ...GATHER, endLine: 6, endCol: GATHER.col + 9 },
        "one column early": { ...GATHER, col: GATHER.col - 1 },
        "past the last line": { line: 40, col: 0, endLine: 40, endCol: 7 },
        "past the line's end": { ...GATHER, endCol: 999 },
        "a fraction": { ...GATHER, col: 7.5 },
        nothing: null, text: "6:7", list: [6, 7, 7, 9],
    };
    for (const [what, span] of Object.entries(refused)) assert.equal(stoppedSiteIn(CODE, span, SITE), null, what);
    assert.equal(stoppedSiteIn(undefined, GATHER, SITE), null, "no code held");
    assert.equal(stoppedSiteIn(`${CODE}\nx = "`, GATHER, SITE), null, "code the tokens cannot account for");
});

test("a call's site carries `at` through every hop: absent stays absent, a bad one is null, and it costs the span nothing", () => {
    assert.deepEqual(sentSiteOf({ ...SITE, at: { ...GATHER, extra: 1 } }), { ...SITE, at: GATHER });
    assert.deepEqual(sentSiteOf({ ...SITE, at: null }), { ...SITE, at: null });
    assert.deepEqual(sentSiteOf({ ...SITE, at: "here" }), { ...SITE, at: null });
    assert.deepEqual(sentSiteOf(SITE), SITE);
    assert.equal(sentSiteOf({ at: GATHER }), undefined);
});

// --- whose asks a note moves: the waiting ones of the client's own cell ---

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" }, SEQ = 4;
let n = 0;
/** A run with its step 4 and its tasks' asks hosted, and an open client for that step's cell. */
function world({ code = CODE, runId = `run-stop-${++n}` } = {}) {
    const ctl = new AbortController(), steps = [], tasks = [];
    const un = [hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, kept, live) => steps.push(structuredClone({ seq, kept, live })), stepOf: () => 1, running: () => true, waitMs: 60_000, code: (seq) => (seq === SEQ ? code : undefined) }),
        hostTaskAsks({ runId, routing: "ui", emit: (ev) => tasks.push(structuredClone(ev.ask)) })];
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq: SEQ, local: { step: 1, seq: SEQ } } });
    const ask = (site, more = {}) => raiseAsk(runId, SEQ, { kind: "sh", facts: { cmd: "echo" }, site: { ...site, call: "ml.sh.run" }, ...more });
    const note = (at, more = {}, sender = OFFSCREEN) => onMlStopped({ client: w.handle, run: runId, at, ...more }, sender);
    const answer = (approved = true) => { for (const k of [...pendingApprovals.keys()]) if (k.startsWith(`${runId}:`)) resolveApproval(k, { approved, source: "user" }); };
    const close = async () => { answer(false); w.close(); for (const f of un) f(); ctl.abort(); await endTasks(runId); };
    return { runId, w, steps, tasks, ask, note, answer, close, stop: () => ctl.abort(), now: () => stepAsks(runId, SEQ).map((a) => a.at) };
}
const flush = () => new Promise((r) => setTimeout(r, 5));

test("an ask has the stop that came with its call, a note moves it, and the step is sent again only when the place changed", async () => {
    const c = world();
    try {
        const p = c.ask({ ...SITE, at: SITE });
        assert.deepEqual(c.now(), [SITE]);
        const before = c.steps.length;
        c.note(GATHER);
        assert.deepEqual(c.now(), [GATHER]);
        assert.equal(c.steps.length, before + 1);
        assert.deepEqual([c.steps.at(-1).kept[0].at, c.steps.at(-1).live[0].at], [GATHER, GATHER]);
        c.note(GATHER);
        assert.equal(c.steps.length, before + 1, "the same place again is no event");
        c.note(null); c.note("nonsense");
        assert.deepEqual(c.now(), [null], "running: no arrow");
        assert.equal(c.steps.length, before + 2);
        c.answer();
        assert.equal((await p).allowed, true);
        assert.ok(!("at" in stepAsks(c.runId, SEQ)[0]), "an answered ask is stopped nowhere");
        const done = c.steps.length;
        c.note(GATHER);
        assert.equal(c.steps.length, done);
    } finally { await c.close(); }
});

test("two asks waiting at once both follow the cell, and one raised later starts at the newest place told", async () => {
    const c = world();
    try {
        void c.ask({ ...SITE, at: null }); void c.ask({ ...spanOf(CODE, 'ml.sh.run(["echo", "2"])'), at: null });
        c.note(GATHER);
        assert.deepEqual(c.now(), [GATHER, GATHER]);
        void c.ask({ ...SITE, at: null });
        assert.deepEqual(c.now()[2], GATHER);
    } finally { await c.close(); }
});

test("a call that waits in place while an earlier ask waits: its own ask has the arrow, the earlier one has none", async () => {
    const c = world(), second = spanOf(CODE, 'ml.sh.run(["echo", "2"])');
    try {
        void c.ask({ ...SITE, at: null });
        c.note(second);
        void c.ask({ ...second, at: second });
        assert.deepEqual(c.now(), [null, second]);
    } finally { await c.close(); }
});

test("a sandbox that does not say where it is leaves the ask as it was before the field: no `at` at all", async () => {
    const c = world();
    try { void c.ask(SITE); assert.ok(!("at" in stepAsks(c.runId, SEQ)[0])); } finally { await c.close(); }
});

test("a note from another sender, for another run, for an unknown or a closed client moves nothing and raises nothing", async () => {
    const c = world(), other = world();
    try {
        void c.ask({ ...SITE, at: null }); void other.ask({ ...SITE, at: null });
        const before = [c.steps.length, other.steps.length];
        c.note(GATHER, {}, { id: "test", tab: { id: 3 }, frameId: 0, url: "https://page.example/" });
        c.note(GATHER, {}, { id: "test", url: "chrome-extension://test/popup.html" });
        c.note(GATHER, { run: other.runId }); c.note(GATHER, { run: undefined }); c.note(GATHER, { client: "mlw-none" }); c.note(GATHER, { client: 7 });
        onMlStopped(undefined, OFFSCREEN);
        c.w.close(); c.note(GATHER);
        assert.deepEqual([c.now(), other.now()], [[null], [null]]);
        assert.deepEqual([c.steps.length, other.steps.length], before);
        other.note(GATHER);
        assert.deepEqual([c.now(), other.now()], [[null], [GATHER]], "a good note moves its own cell's ask only");
    } finally { await c.close(); await other.close(); }
});

/** A detached cell of step 4, its client marked with it, as the worker's detach leaves them. */
function detach(c, cell = CODE) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(c.runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: SEQ, what: "import asyncio", cell, ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, mark: () => { wireClient(c.w.handle).task = id; } };
}

test("a detached cell's ask follows its cell: checked against the task's own code, sent again when it moves, gone when answered", async () => {
    const c = world();
    try {
        const t = detach(c); t.mark();
        const p = c.ask({ ...SITE, at: SITE }, { task: { id: t.id, arrivedAt: Date.now() } });
        await flush();
        assert.deepEqual(c.tasks.at(-1).at, SITE);
        const stored = sessionSets.map((o) => o[`ml_tasks:${c.runId}`]).filter(Boolean).at(-1)?.find((x) => x.askWaiting)?.askWaiting;
        assert.equal(stored?.id, c.tasks.at(-1).id, "the task's row holds the waiting ask");
        assert.ok(!("at" in stored), "without the place, which a later worker could not keep true");
        const before = c.tasks.length;
        c.note(GATHER);
        assert.deepEqual(c.tasks.at(-1).at, GATHER);
        c.note(GATHER);
        assert.equal(c.tasks.length, before + 1);
        c.note(spanOf(CODE, 'ml.sh.run(["echo", "2"])'));
        assert.equal(c.tasks.at(-1).at, null, "not an await and not this ask's call");
        c.answer();
        await p; await flush();
        const done = c.tasks.length;
        assert.ok(!("at" in c.tasks.at(-1)));
        c.note(GATHER);
        assert.equal(c.tasks.length, done);
    } finally { await c.close(); }
});

test("a second ask of a detached cell waits its turn in silence and comes up at the newest place", async () => {
    const c = world();
    try {
        const t = detach(c); t.mark();
        const task = { id: t.id, arrivedAt: Date.now() };
        void c.ask({ ...SITE, at: null }, { task }); void c.ask({ ...spanOf(CODE, 'ml.sh.run(["echo", "2"])'), at: null }, { task });
        await flush();
        const first = c.tasks.at(-1).id, before = c.tasks.length;
        c.note(GATHER);
        assert.deepEqual(c.tasks.slice(before).map((a) => a.id), [first], "the queued one says nothing yet");
        c.answer(); await flush();
        const second = c.tasks.at(-1);
        assert.notEqual(second.id, first);
        assert.deepEqual([second.state, second.at], ["pending", GATHER]);
    } finally { await c.close(); }
});

test("a Stop and the time limit take the arrow away with the ask, and a late note brings none back", async () => {
    for (const [how, state, more, end] of [
        ["a Stop", "cancelled", {}, (c) => c.stop()],
        ["the time limit", "timeout", { deadline: { at: Date.now() + ASK_DEADLINE_MARGIN_MS + 60, limitMs: 60_000 } }, () => {}],
    ]) {
        const c = world();
        try {
            const p = c.ask({ ...SITE, at: null }, more);
            c.note(GATHER);
            assert.deepEqual(c.now(), [GATHER], how);
            end(c);
            assert.equal((await p).state, state, how);
            const [last] = c.steps.at(-1).kept;
            assert.deepEqual([last.state, "at" in last], [state, false], how);
            const sent = c.steps.length;
            c.note(SITE);
            assert.equal(c.steps.length, sent, how);
        } finally { await c.close(); }
    }
});

test("a detached cell that ends while its ask waits takes the arrow with it, the queued ask's too", async () => {
    const c = world();
    try {
        const t = detach(c); t.mark();
        const task = { id: t.id, arrivedAt: Date.now() };
        const first = c.ask({ ...SITE, at: null }, { task }), queued = c.ask({ ...SITE, at: null }, { task });
        await flush();
        c.note(GATHER);
        assert.deepEqual(c.tasks.at(-1).at, GATHER);
        await endTasks(c.runId);
        assert.deepEqual([(await first).state, (await queued).state], ["ended", "ended"]);
        await flush();
        const last = new Map(c.tasks.map((a) => [a.id, a]));
        assert.equal(last.size, 2);
        for (const a of last.values()) assert.deepEqual([a.state, "at" in a], ["ended", false]);
        const sent = c.tasks.length;
        c.note(SITE);
        assert.equal(c.tasks.length, sent);
    } finally { await c.close(); }
});

test("the limit: a cell can say it is stopped at another `await` of its own code, and the arrow alone moves", async () => {
    const c = world();
    try {
        void c.ask({ ...SITE, at: null });
        const { at: _at, ...before } = c.steps.at(-1).kept[0];
        c.note(GATHER);
        const { at, ...after } = c.steps.at(-1).kept[0];
        assert.deepEqual([at, after], [GATHER, before]);
    } finally { await c.close(); }
});

// --- it is the person's view only ---

test("a page reads no `at` in a dump and writes none", () => {
    const ev = { kind: "agent-step", asks: [{ id: "a", state: "pending", site: SITE, at: GATHER }], ask: { id: "b", at: null } };
    for (const f of [withoutAskValues, withoutPageWhy]) assert.ok(!JSON.stringify(f(ev)).includes('"at"'), f.name);
    assert.deepEqual(ev.asks[0].at, GATHER, "the event itself is untouched");
});
