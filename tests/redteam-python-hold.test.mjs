// redteam-python-hold.test.mjs — RED TEAM: the hold (ruling 77, docs/spec/ML_TABLE.md "The hold"). While an inside
// cell is suspended in a member, nothing but the cell's own awaited chain runs Python on its namespace. Three writers
// are tried during a genuine member suspension, each with the member as a parameter: a second run message (held by
// `runChain`, python-worker.ts), an asyncio task, and a callable handed to JavaScript. The last two are also refused at
// the source: an inside cell can import neither `asyncio` nor `js`, so it can schedule no task and hand no callable.
//
// The real worker under a fake `self` (name "readonly", a message listener, a recorded postMessage) and the real
// Pyodide in Node (dist/pyodide/; the rows skip without it, and the `after` zero-row guard fails the file when it is
// present or in CI), as
// python-worker-bridges.test.mjs drives it: the cells are
// posted as the offscreen document posts them, and a member's answer is posted back as ML_ANSWER. A suspension is only
// real here: the worker's own `run_sync` blocks the cell on its wire, and the test withholds the answer until the
// writers have been tried.
//
// The seeded rows (a plain cell leaving a task or a callable, then an inside cell of the same run) drive the worker
// directly, which production cannot: the document's outside mark (py-mark.ts) refuses an inside cell once a plain one
// reached the worker, so that pairing never arrives. They pin the hold's OTHER reason — no task outlives a cell, and a
// callable a cell handed to JS is revoked — which is the only thing holding if a worker ever hosts both.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The boot is real Pyodide on this thread, where no test timeout can fire; armed at module load (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "redteam-python-hold" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let shim = null;
const posted = [];
let handler = null;
let nextId = 1;
/** Rows that have started; the `after` guard fails the file unless every row ran (with Pyodide present or in CI). */
let rowsStarted = 0;

before(async () => {
    if (!hasPyodide) return;
    // The worker hands Pyodide a URL; in Node it needs a path, so it is pointed at a stand-in module that forwards to
    // the real one (python-worker-bridges.test.mjs).
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-hold-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
}, { timeout: 240000 });

after(() => {
    disarmFileGuard();
    if (shim) fs.rmSync(shim, { recursive: true, force: true });
    // A file that ends with zero rows proves nothing: a skipped row counts as a pass, so with Pyodide present or in CI
    // a row that did not start fails the file; without either, the rows skip.
    if (hasPyodide || process.env.CI) assert.equal(rowsStarted, EXPECTED_ROWS, `this file ran ${rowsStarted} of ${EXPECTED_ROWS} rows: ${hasPyodide ? "a row did not start" : skip}`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (m) => handler({ data: m });
/** The final answer to a posted cell: not a stdout chunk, not `started`, not the cell's `spending` mark, not an `mlCall`. */
const answers = (id) => posted.filter((m) => m.id === id && !m.partial && !m.started && !m.spending && !m.mlCall);
async function until(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
        await sleep(10);
    }
}
/** Post one cell the way the offscreen document does, and wait for its final answer. */
async function cell(code, extra = {}) {
    const id = nextId++;
    post({ id, code, image: null, hardened: true, ...extra });
    return until(() => answers(id)[0], 240000, `cell ${id} (${code.split("\n")[0]})`);
}

/** A `rows` answer (tests/python.test.mjs `rows`): one column, two rows. */
const ROWS = { source: { kind: "dom", label: "table#hold" }, data: { kind: "rows", columns: ["a"], rows: [[1], [2]] } };

/**
 * The members the hold is tried with. Each names a Python member that waits in place on a wire answer, the cell line
 * that calls it, and the answer the wire gives. The `fetch` case (a suspension waiting on an approval card) joins this
 * list on its own branch; the rows are written against the entry, never against `ml.table`.
 */
const MEMBERS = [
    { name: "table", call: 'df = ml.table("current")', answer: ROWS },
];

/** The rows this file declares: three per member, then the two dialect refusals; `after` fails the file if fewer ran. */
const EXPECTED_ROWS = MEMBERS.length * 3 + 2;

/**
 * Post an inside cell that suspends in `member`, and wait for the member's call to reach the wire (the cell is now
 * suspended and only its own awaited chain runs).
 * @param member the member entry
 * @param run the run id (the cells of a run share one namespace)
 * @param body the cell's source; `CALL` is replaced by the member's call line
 * @returns the cell's id and the `mlCall` the worker posted
 */
async function suspend(member, run, body) {
    const id = nextId++;
    post({ id, code: body.replace("CALL", member.call), image: null, hardened: true, wire: true, inside: true, run });
    const call = await until(() => posted.find((m) => m.id === id && m.mlCall), 240000, `the ${member.name} call of cell ${id}`);
    return { id, call };
}

/** Answer a suspended member's call with the member's answer. */
function answer(member, call) {
    const seq = call.mlCall.seq;
    post({ mlAnswer: { seq, answer: { seq, value: member.answer } } });
}

for (const member of MEMBERS) {
    // --- W1: a second run message, held by runChain ---------------------------------------------------------------

    // The second cell is a plain cell of the SAME run: production's next cell, posted while the inside one is suspended.
    // It must post nothing until the suspended cell answers, and its write must land after — not under — the inside
    // cell's namespace. The inside cell's own final binding is the witness: its copy-back happens at its end, so if the
    // second cell ran during the suspension its write is overwritten, and a later cell reads the inside cell's value.
    test(`RED TEAM (hold, ${member.name}): a second run message is held while an inside cell is suspended in it`, { skip, timeout: 900000 }, async () => {
        rowsStarted += 1;
        const run = `hold-w1-${member.name}`;
        await cell("pass", { run });
        const a = await suspend(member, run, 'CALL\nx = "A"\nreturn int(df["a"].sum())');
        const bId = nextId++;
        post({ id: bId, code: 'x = "B"\nreturn "B"', image: null, hardened: true, run });
        await sleep(400);
        assert.deepEqual(posted.filter((m) => m.id === bId), [], "the second run message started or answered while the inside cell was suspended");
        answer(member, a.call);
        const aAns = await until(() => answers(a.id)[0], 120000, "the suspended cell's answer");
        assert.equal(aAns.ok, true, `the suspended cell did not finish: ${JSON.stringify(aAns)}`);
        assert.equal(aAns.value, 3, `the member's answer did not arrive: ${JSON.stringify(aAns)}`);
        const bAns = await until(() => answers(bId)[0], 120000, "the held cell's answer");
        assert.equal(bAns.ok, true, JSON.stringify(bAns));
        const atA = posted.findIndex((m) => m.id === a.id && !m.partial && !m.started);
        const atB = posted.findIndex((m) => m.id === bId);
        assert.ok(atA >= 0 && atA < atB, `the second cell answered before the suspended one (positions ${atA}, ${atB})`);
        const c = await cell("return x", { run });
        assert.equal(c.value, "B", `the second cell's write landed during the suspension, not after it: x is ${JSON.stringify(c.value)}`);
    });

    // --- W2: an asyncio task --------------------------------------------------------------------------------------

    // A plain cell leaves a task sleeping past the suspension. The cell's cancel spends it at its end; if it outlived
    // the cell it would append to the shared list while the inside cell is suspended, which the inside cell's own
    // returned value would show. The inside cell only READS the seeded list: writing a list it does not own is itself
    // refused by the dialect's ownership check, and the row would then prove nothing about the task.
    test(`RED TEAM (hold, ${member.name}): a task an earlier cell left is spent at its end and never runs into the next inside cell's suspension`, { skip, timeout: 900000 }, async () => {
        rowsStarted += 1;
        const run = `hold-w2-${member.name}`;
        const seed = await cell([
            "import asyncio",
            "seen = []",
            "async def fire():",
            "    await asyncio.sleep(0.15)",
            '    seen.append("TASK")',
            "asyncio.ensure_future(fire())",
            "return 0",
        ].join("\n"), { run });
        assert.equal(seed.ok, true, `the cell's own task refused its result rather than being spent: ${JSON.stringify(seed)}`);
        const a = await suspend(member, run, 'CALL\nreturn [int(df["a"].sum()), list(seen)]');
        await sleep(600);
        answer(member, a.call);
        const aAns = await until(() => answers(a.id)[0], 120000, "the suspended cell's answer");
        assert.equal(aAns.ok, true, JSON.stringify(aAns));
        assert.deepEqual(aAns.value, [3, []], `a task an earlier cell left ran into the suspended cell: ${JSON.stringify(aAns.value)}`);
    });

    // --- W3: a callable handed to JavaScript ---------------------------------------------------------------------

    // A cell the person approved with the bridge lift hands a Python callable to the page's `setTimeout`. The callable is
    // a once-callable, the one shape the cell gate covers (a bare hand-off is Pyodide's borrowed proxy, dead with the
    // call: measured); the gate (cell-gate.ts) revokes it as the cell's result returns, so the timer fires during the
    // inside cell's suspension and runs nothing. The fire is still counted, and the next cell reports it.
    test(`RED TEAM (hold, ${member.name}): a callable an earlier cell handed to JS is revoked and fires nothing during the next inside cell's suspension`, { skip, timeout: 900000 }, async () => {
        rowsStarted += 1;
        const run = `hold-w3-${member.name}`;
        const seed = await cell([
            "import js",
            "from pyodide.ffi import create_once_callable",
            "seen = []",
            "def cb():",
            '    seen.append("JS")',
            "js.setTimeout(create_once_callable(cb), 150)",
            "return 0",
        ].join("\n"), { run, bridges: true });
        assert.equal(seed.ok, true, `the lifted cell failed before handing its callable over: ${JSON.stringify(seed)}`);
        const a = await suspend(member, run, 'CALL\nreturn [int(df["a"].sum()), list(seen)]');
        await sleep(600);
        answer(member, a.call);
        const aAns = await until(() => answers(a.id)[0], 120000, "the suspended cell's answer");
        assert.equal(aAns.ok, true, JSON.stringify(aAns));
        assert.deepEqual(aAns.value, [3, []], `a callable an earlier cell handed to JS ran into the suspended cell: ${JSON.stringify(aAns.value)}`);
        const next = await cell("return 0", { run });
        assert.ok(next.dropped && next.dropped.count >= 1, `the revoked callable's fire was not counted: ${JSON.stringify(next)}`);
    });
}

// --- the scheduler refused inside (the member's own cell can create neither writer) ------------------------------

// The dialect refuses the import itself, before a task or a hand-off can exist. The refusal's own definition is
// PYTHON_DIALECT.md; the row pins it here because the hold cites it, and pins that a refused cell's bindings never copy
// back (the `mark` the inside cell sets after its refusal point does not survive).
test("RED TEAM (hold): an inside cell cannot import asyncio — the scheduler is refused inside and its namespace is unchanged", { skip, timeout: 900000 }, async () => {
    rowsStarted += 1;
    const run = "hold-w2a";
    await cell('mark = "before"\nreturn 0', { run });
    const refused = await cell('mark = "changed"\nimport asyncio\nreturn 1', { run, inside: true });
    assert.equal(refused.ok, false, `an inside cell imported the scheduler: ${JSON.stringify(refused)}`);
    assert.match(String(refused.notInDialect), /import 'asyncio'/, JSON.stringify(refused));
    const after = await cell("return mark", { run });
    assert.equal(after.value, "before", `a refused inside cell's binding reached the run's namespace: ${JSON.stringify(after.value)}`);
});

// `bridges: true` is the cell's request for the JavaScript bridge lift; the worker withholds it from an inside cell
// (`python-worker.ts`: `bridges && READONLY && !inside`), and the dialect refuses the import anyway. Either alone holds;
// the row pins that the cell cannot hand a callable to JavaScript even when it asks.
test("RED TEAM (hold): an inside cell cannot import js even asking for the bridge lift — it can hand no callable to JavaScript", { skip, timeout: 900000 }, async () => {
    rowsStarted += 1;
    const run = "hold-w3a";
    await cell('mark = "before"\nreturn 0', { run });
    const refused = await cell('mark = "changed"\nimport js\nreturn 1', { run, inside: true, bridges: true });
    assert.equal(refused.ok, false, `an inside cell reached the JS bridge: ${JSON.stringify(refused)}`);
    assert.match(String(refused.notInDialect), /import 'js'/, JSON.stringify(refused));
    const after = await cell("return mark", { run });
    assert.equal(after.value, "before", `a refused inside cell's binding reached the run's namespace: ${JSON.stringify(after.value)}`);
});
