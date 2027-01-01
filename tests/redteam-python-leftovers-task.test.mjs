// redteam-python-leftovers-task.test.mjs — RED TEAM: a leftover's row whose text a later cell rewrote (docs/spec/
// ASYNC_CALLS.md "(b)", item 3; the accepted limit in docs/dev/python-sandbox.md) is still masked, cut and capped.
//
// Rows, by property:
// - a registered value in the row's end error or in its stdout reaches none of the model's text, the inbox result,
//   the person's output read or the stored whole; every occurrence is a named marker, and the marker's position is
//   recorded as a cut of the row.
// - a registered value the output cap would split is cut off whole from the model's text, at every offset across the
//   cap, and the stored whole carries its marker.
// - the model's text keeps the output cap with its note and the ceiling note; the stored whole holds all of stdout.
// - an error alone, with no stdout, is masked and is the whole of the row's text.
//
// The real worker modules and the real python_exec tool run under a mocked `chrome` playing the offscreen document.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

const T = { timeout: 20000 };
const EXT = "ext-id";
const SECRET_NAME = "REG";
/** A generated value: 15 upper-case letters that share no 4-letter run with the mask or any fixed text. */
const SECRET = Array.from(randomBytes(28), (b) => "BFGHJLPQSUVWXYZ"[b % 15]).join("");
const MARK = `[REDACTED:${SECRET_NAME}]`;

const sent = [], answers = new Map(), ends = new Map(), session = {};
let local = {}, output = null;
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => {
            sent.push(JSON.parse(JSON.stringify(m)));
            if (m.type === "PY_TAIL") return { running: true, text: "" };
            if (m.type === "PY_HAS_RUN") return { held: true };
            if (m.type === "PY_RESULT") return { result: null };
            if (m.type === "PY_RUN") return new Promise((r) => answers.set(m.cell, r));
            if (m.type === "PY_LEFT") return new Promise((r) => ends.set(m.client, r));
            if (m.type === "PY_LEFT_TAIL") return output;
            return { ok: true, stdout: "" };
        },
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => local, set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])); },
            set: async (o) => { Object.assign(session, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
const { pythonStarted } = await import("../src/sw/sw-python.ts");
const { endTasks, openTasks, taskOutputOf, taskRowsOf } = await import("../src/sw/sw-tasks.ts");
const { buildWorkerTools, grantRunPython } = await import("../src/sw/worker-tools.ts");
const { runControllers, runInboxes, workerRunsStarting } = await import("../src/sw/sw-runs.ts");
const { detachPyLeft } = await import("../src/sw/sw-py-left.ts");
const { readStoredText, claimValue, valueHolders } = await import("../src/sw/sw-values.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { OUTPUT_CAP } = await import("../src/contract/contract-pointers.ts");
const P = await import("../src/python/py-left.ts");

const OFFSCREEN = { id: EXT, url: `chrome-extension://${EXT}/offscreen.html` };
const CAP = OUTPUT_CAP.python_exec.default;
const until = async (f, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 5)); } };
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
const end = (o = {}) => ({ how: "done", waiting: 0, error: "", text: "", dropped: 0, ...o });
const idOf = (text) => /is task (t[0-9a-f]{6})\. It runs on/.exec(text)?.[1];

/** Whether `text` carries `value` whole or any fragment of it at least `min` characters long. */
function leaks(text, value, min = 4) {
    const t = String(text ?? "");
    if (t.includes(value)) return true;
    for (let i = 0; i + min <= value.length; i++) if (t.includes(value.slice(i, i + min))) return true;
    return false;
}

/** The stored whole a finished task's result names, claimed for its run as the step that reads the result does. */
async function wholeOf(run, key) {
    claimValue(key, run.runId);
    const t0 = Date.now();
    while (!(await valueHolders(key))?.includes(run.runId)) {
        if (Date.now() - t0 > 2000) throw new Error("the stored whole was never claimed for the run");
        await new Promise((r) => setTimeout(r, 5));
    }
    return readStoredText(key, run.runId);
}
/** Every position of `needle` in `text`. */
const positionsOf = (text, needle) => [...text.matchAll(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))].map((m) => m.index);

let n = 0;
/** A worker-hosted run in a live turn, with the real python_exec. */
function newRun() {
    const runId = `run-left-${++n}`, ctl = new AbortController(), from = sent.length;
    workerRunsStarting.add(runId);
    runControllers.set(runId, ctl);
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const tool = buildWorkerTools(runId, 7, () => "https://x.example/", ["python_exec"]).find((t) => t.name === "python_exec");
    const run = {
        runId, ctl,
        sent: (code) => sent.slice(from).filter((m) => m.type === "PY_RUN" && m.wire?.run === runId && m.code === code),
        call: (code, args = {}, grant = {}) => {
            grantRunPython(runId, { sheets: [], code, turn: ctl.signal, approved: true, step: { seq: 4, local: { step: 1, seq: 4 } }, ...grant });
            const p = Promise.resolve(tool.run({ code, ...args })).then((r) => (typeof r === "string" ? r : r.content), (e) => `threw: ${e.message}`);
            p.finally(() => grantRunPython(runId, null));
            return p;
        },
        client: (code) => run.sent(code).at(-1).wire.client,
        start: (code) => pythonStarted({ type: "PY_STARTED", cell: run.sent(code).at(-1).cell }, OFFSCREEN),
        back: (code, r = {}) => answers.get(run.sent(code).at(-1).cell)({ ok: true, stdout: "", ...r }),
        over: (code, o) => ends.get(run.client(code))(end(o)),
        /** A cell that returns with work still running; its text and that work's task. */
        leave: async (code = "go()", r = {}) => {
            const p = run.call(code);
            await until(() => run.sent(code).length === 1);
            run.start(code);
            run.back(code, { value: 1, left: true, ...r });
            const text = await p;
            return { text, id: idOf(text), client: run.client(code) };
        },
        items: () => runInboxes.get(runId)?.queue ?? [],
        inbox: () => run.items().map((q) => q.text),
        row: (id) => taskRowsOf(runId).find((r) => r.id === id),
        done: async () => { output = null; await endTasks(runId); runControllers.delete(runId); runInboxes.delete(runId); workerRunsStarting.delete(runId); },
    };
    return run;
}
const withRun = async (f) => { const run = newRun(); try { await f(run); } finally { await run.done(); } };

// --- a registered value on a row a later cell rewrote ---

test("RED TEAM: a registered value in a leftover's rewritten end error and stdout is masked in the model's text, the inbox, the read and the stored whole, while the text stays capped and the whole is kept", T, () => withRun(async (run) => {
    _setRegistryForTest([{ name: SECRET_NAME, value: SECRET }]);
    try {
        const { id } = await run.leave("go()");
        const stdout = `${SECRET}\n${"a".repeat(200_000)}\n${SECRET}`;
        run.over("go()", { waiting: 0, error: `ValueError: ${SECRET} at the end`, text: stdout, dropped: 5000 });
        await until(() => run.row(id).status !== "running");
        await flush();
        const row = run.row(id);
        assert.equal(row.status, "failed");
        assert.ok(row.text.startsWith(`A task this cell left running raised: ValueError: ${MARK} at the end.`), row.text.slice(0, 120));
        assert.ok(row.text.includes(`\n\nstdout:\n${MARK}\n`), "the stdout head is masked");
        assert.ok(leaks(row.text, SECRET) === false, "no fragment of the value in the model's text");
        assert.match(row.text, /… \[first \d+ of \d+ chars\]/, "the stdout is clipped with its note");
        assert.match(row.text, /\[output stopped at the \d+-char limit: 5000 more chars were printed and not kept/, "the ceiling note follows the clip");
        assert.ok(row.text.length < CAP + 1000, `the model's text stays at the cap: ${row.text.length}`);
        assert.ok(!row.text.includes("a".repeat(CAP)), "stdout past the cap is not in the model's text");
        assert.deepEqual(row.cuts, positionsOf(row.text, MARK).map((i) => [i, SECRET_NAME]), "each marker's position is recorded as a cut");

        assert.equal(run.items().length, 1, "the result went to the model once");
        const item = run.items()[0];
        assert.ok(item.text.includes(row.text), "the inbox carries the row's masked text");
        assert.equal(leaks(item.text, SECRET), false, "no fragment in the inbox result");
        assert.equal(item.value, row.value, "the inbox carries the stored whole's key");
        assert.ok(row.value, "the stored whole is kept for a pointer");

        const read = await taskOutputOf(run.runId, id);
        assert.equal(leaks(JSON.stringify(read), SECRET), false, "no fragment in the person's output read");

        const whole = await wholeOf(run, row.value);
        assert.equal(leaks(whole, SECRET), false, "no fragment in the stored whole");
        assert.equal(whole.split(MARK).length - 1, 3, "every occurrence in the whole is a named marker");
        assert.equal(item.chars, whole.length);
        assert.ok(whole.length > 200_000, "the stored whole holds all of stdout");
        assert.ok(whole.includes("a".repeat(1000)), "the stored whole is the full text, masked where the value was");
        assert.ok(whole.includes(MARK), "the stored whole is masked too");
    } finally { _setRegistryForTest([]); }
}));

test("RED TEAM: a registered value the output cap would split is cut off whole from a leftover's model text at every offset across the cap, and the stored whole carries its marker", T, () => withRun(async (run) => {
    _setRegistryForTest([{ name: SECRET_NAME, value: SECRET }]);
    try {
        for (let d = 0; d <= SECRET.length; d++) {
            const code = `go${d}()`;
            const { id } = await run.leave(code);
            const text = `${"a".repeat(CAP - d)}${SECRET}${"b".repeat(40)}`;
            run.over(code, { waiting: 0, text });
            await until(() => run.row(id).status !== "running");
            await flush();
            const row = run.row(id), item = run.items().at(-1);
            assert.equal(row.status, "done");
            assert.equal(leaks(row.text, SECRET), false, `d=${d}: no fragment in the model's text: ${JSON.stringify(row.text.slice(CAP - 60, CAP + 80))}`);
            assert.match(row.text, /… \[first \d+ of \d+ chars\]/, `d=${d}: the stdout is clipped with its note`);
            assert.ok(row.text.length < CAP + 500, `d=${d}: the model's text stays at the cap: ${row.text.length}`);
            assert.equal(leaks(item.text, SECRET), false, `d=${d}: no fragment in the inbox result`);
            const read = await taskOutputOf(run.runId, id);
            assert.equal(leaks(JSON.stringify(read), SECRET), false, `d=${d}: no fragment in the person's output read`);
            const whole = await wholeOf(run, row.value);
            assert.equal(leaks(whole, SECRET), false, `d=${d}: no fragment in the stored whole`);
            assert.equal(whole.split(MARK).length - 1, 1, `d=${d}: the stored whole carries the value's marker`);
        }
    } finally { _setRegistryForTest([]); }
}));

test("RED TEAM: a registered value in a rewritten end error alone is masked, and that sentence is the whole of the row's text", T, () => withRun(async (run) => {
    _setRegistryForTest([{ name: SECRET_NAME, value: SECRET }]);
    try {
        const { id } = await run.leave("go()");
        run.over("go()", { waiting: 0, error: `KeyError: '${SECRET}'` });
        await until(() => run.row(id).status !== "running");
        await flush();
        const row = run.row(id);
        assert.equal(row.status, "failed");
        assert.equal(row.text, P.pyLeftErrorText(`KeyError: '${MARK}'`));
        assert.equal(leaks(row.text, SECRET), false);
        assert.equal(leaks(run.inbox()[0], SECRET), false);
        assert.equal(run.inbox()[0].includes(row.text), true);
        assert.equal(row.value, undefined, "no stdout to keep whole");
        assert.deepEqual(row.cuts, [[row.text.indexOf(MARK), SECRET_NAME]]);
    } finally { _setRegistryForTest([]); }
}));
