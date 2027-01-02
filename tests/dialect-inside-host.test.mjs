// dialect-inside-host.test.mjs — the worker's try of a python_exec cell INSIDE the read-only dialect, before its gate, in the built worker.
//
// docs/spec/PYTHON_DIALECT.md, "Membership replaces `mode`": a cell the sandbox runs inside is the call's result, with
// no card; one it refuses asks, saying where it left the dialect, and only the approved full-path run's result is the
// cell's; a sandbox with no predicate (the stock core) makes every cell ask and reads none of a call's inputs for a try.
// The built worker in node:vm (tests/helpers.js `loadBackground`); `pyInside` plays the sandbox's inside runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const tick = () => new Promise((r) => setTimeout(r, 0));
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/report", title: "Report" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true };

/**
 * A worker-built run whose driver calls python_exec with `code` (one cell, or an array of them, one per turn), then answers. `pyInside(msg)` answers the inside
 * runs (absent: the stock core); `args(n)` adds to the nth call's arguments; `onFull(msg, bg)` answers a full-path run; `pyHeld` as in tests/helpers.js; `onPyDrop(msg)` answers a library removal's restart; `before(bg)` runs before the start; `local` presets chrome.storage.local. Every gate is approved. Returns the sandbox's runs, the step events and the model's view.
 */
async function run(code, { pyInside, cfg = {}, local = {}, external = false, args, onFull, onPyDrop, pyHeld, before } = {}) {
    let turns = 0, last = null;
    const full = [];
    const bg = loadBackground({
        config: { ...config, ...cfg }, local, siteGate: true, openTabs: [SITE], pyInside, ...(onPyDrop ? { onPyDrop, pyHeld: () => null } : {}), ...(pyHeld ? { pyHeld } : {}),
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            last = c.body.messages;
            const codes = [].concat(code);
            return ++turns <= codes.length
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turns}`, type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code: codes[turns - 1], ...args?.(turns) }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            full.push(plain(msg));
            if (onFull) return onFull(msg, bg);
            return { ok: true, value: "FULL PATH", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (external) return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    before?.(bg);
    await bg.context.__mlStartUserRunForTest(SITE.id, { task: "compute", surface: "hud" }, external ? { approvalRouting: "both" } : undefined);
    for (let i = 0; i < 3000 && turns <= [].concat(code).length; i++) {
        // The external channel (an orchestrator's `__mlApprovals`) answers the gate with source "external", not a person.
        if (external) for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
        await tick();
    }
    await new Promise((r) => setTimeout(r, 20));
    const events = bg.tabMessages.filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.tool === "python_exec").map(([, m]) => plain(m.event));
    return {
        full, inside: bg.pyInsideRuns.map(plain), events,
        asked: events.filter((e) => e.awaitingApproval),
        done: events.find((e) => !e.pending),
        result: (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n"),
    };
}

// --- a cell the sandbox runs inside: no card, its result is the call's ---

test("a cell the sandbox runs inside the dialect is the call's result with no card, approved as sandbox, and never runs on the full path", T, async () => {
    const r = await run("return 1 + 1", { pyInside: (msg) => ({ ok: true, value: msg.code === "pass" ? null : "INSIDE 2", stdout: "" }) });
    assert.deepEqual(r.inside.map((m) => m.code), ["pass", "return 1 + 1"], "the probe, then the cell, both inside");
    assert.deepEqual(r.inside.map((m) => m.probe), [true, undefined], "only the probe says it is one: it takes no loss or restored line (tests/python-snapshot-offscreen.test.mjs)");
    assert.equal(r.asked.length, 0, "no card");
    assert.equal(r.full.length, 0, "nothing ran on the full path");
    assert.equal(r.done.approval, "sandbox");
    assert.match(r.result, /INSIDE 2/);
});

// --- a cell the sandbox refuses: it asks, says where, and only the full-path run counts ---

test("a cell the sandbox refuses asks with where it left the dialect, and only the approved full-path run's result reaches the model", T, async () => {
    const r = await run("import os\nreturn os.getcwd()", { pyInside: (msg) => (msg.code === "pass"
        ? { ok: true, value: null, stdout: "" }
        : { ok: false, stdout: "", notInDialect: "not in dialect: import 'os' (line 1)" }) });
    assert.equal(r.asked.length, 1, "the person is asked");
    assert.equal(r.asked[0].askWhy?.line, "Outside the read-only Python dialect: import 'os' (line 1)");
    assert.equal(r.full.length, 1, "approved, it ran on the full path");
    assert.equal(r.full[0].inside, undefined, "the approved run is not an inside run");
    assert.match(r.result, /FULL PATH/);
    assert.match(r.result, /outside the read-only Python dialect \(import 'os' \(line 1\)\)/, "the model reads why it asked");
});

// --- no predicate: every cell asks, and no try reads anything ---

test("FAIL CLOSED: a sandbox with no membership predicate (the stock core) makes the cell ask; the probe is the only inside run", T, async () => {
    const r = await run("return 1 + 1");
    assert.deepEqual(r.inside.map((m) => m.code), ["pass"], "one probe with no inputs, then no try");
    assert.equal(r.asked.length, 1);
    assert.match(r.asked[0].askWhy?.line ?? "", /no membership predicate/);
    assert.equal(r.full.length, 1);
});

const AUTO_OFF = { line: "Auto-approval of Python is off", detail: "This cell asked because auto-approval of Python is off: every cell asks.", cause: "auto-approval-off" };

test("Python auto-approval off, read-only exec on or off: nothing is tried inside, every cell asks, and card and model read that reason and nothing about the dialect", T, async () => {
    for (const autoApproveReadonly of [true, false]) {
        const r = await run(["return 1 + 1", "import os\nreturn 2"], { cfg: { autoApprovePython: false, autoApproveReadonly }, pyInside: () => ({ ok: true, value: "INSIDE", stdout: "" }) });
        assert.equal(r.inside.length, 0);
        assert.deepEqual(r.asked.map((e) => e.askWhy), [AUTO_OFF, AUTO_OFF], `autoApproveReadonly ${autoApproveReadonly}`);
        assert.equal(r.result.split(AUTO_OFF.detail).length - 1, 2, "each result carries the sentence once");
        assert.doesNotMatch(r.result, /dialect/);
    }
});

test("Python auto-approval off: a cell after a lifted one says on its card what that cell kept", T, async () => {
    const r = await run(["from js import setTimeout as T\nreturn 1", "_x = T\nreturn 2"], { ...NO_DIALECT, cfg: { autoApprovePython: false } });
    assert.deepEqual(r.asked.map((e) => e.askWhy), [AUTO_OFF, { ...AUTO_OFF, bridged: true }]);
});

// --- the stored tier 3 libraries reach every inside run ---

const LIB_SOURCE = "def total(xs):\n    return sum(xs)\n";
const LIB = { id: "lib-1", module: "stats_lib", path: "/w/proj/lib/stats.py", root: "/w/proj", sha256: "a".repeat(64), source: LIB_SOURCE, names: [{ name: "total", kind: "def", signature: "xs" }], origin: "proposed", created: 1 };

test("an inside run carries every stored library as the sandbox loads it; an entry that no longer validates is dropped, never loaded", T, async () => {
    const stale = { ...LIB, id: "lib-2", module: "_private", sha256: "not-a-sha" };
    const r = await run("import stats_lib\nreturn stats_lib.total([1, 2])", { local: { ml_libraries_global: [LIB, stale] }, pyInside: () => ({ ok: true, value: "3", stdout: "" }) });
    const tries = r.inside.filter((m) => m.code !== "pass");
    assert.ok(tries.length >= 1);
    for (const m of tries) assert.deepEqual(m.libraries, [{ name: "stats_lib", source: LIB_SOURCE, sha256: LIB.sha256, names: ["total"] }]);
    assert.equal(r.full.length, 0, "nothing ran on the full path");
});

const removeLib = (bg) => bg.send({ type: "LIBRARIES", payload: { op: "remove", id: "lib-1" } }, { url: "chrome-extension://test/sidebar.html" }).then(plain);

test("a library removed while a cell is on its way is not in what the cell is sent, the send that is tried again included", T, async () => {
    for (const where of ["retry", "await"]) {
        let bg0, removed = null, tries = 0;
        const r = await run("import stats_lib\nreturn 1", {
            local: { ml_libraries_global: [LIB] },
            before: (bg) => {
                bg0 = bg;
                if (where !== "await") return;
                // The store of the run's installs is read after the cell's message is made: the removal lands in that read.
                const area = bg.context.chrome.storage.session, get = area.get;
                area.get = async (k, ...rest) => {
                    if (!removed && bg.pyInsideRuns.some((m) => m.code === "pass") && /install/i.test(JSON.stringify(k ?? ""))) removed = await removeLib(bg);
                    return get.call(area, k, ...rest);
                };
            },
            pyInside: async (msg) => {
                if (msg.code === "pass") return { ok: true, value: null, stdout: "" };
                if (where === "retry" && ++tries === 1) { removed = await removeLib(bg0); throw new Error("Could not establish connection. Receiving end does not exist."); }
                return { ok: true, value: "1", stdout: "" };
            },
        });
        assert.ok(removed?.data, `${where}: the removal landed`);
        const cells = r.inside.filter((m) => m.code !== "pass");
        assert.ok(cells.length >= 1);
        assert.deepEqual(cells.at(-1).libraries ?? [], [], `${where}: the send after the removal names no library`);
    }
});

test("while a removed library's restart is owed, neither an inside cell nor an approved one is sent until the sandboxes answer", T, async () => {
    let answered = false, sentEarly = 0, drops = 0;
    const noteCell = (msg) => { if (!answered) sentEarly++; return msg; };
    const r = await run("import os\nreturn 1", {
        local: { ml_libraries_restart_owed: "lib-x" },
        onPyDrop: async () => {
            drops++;
            await new Promise((res) => setTimeout(res, 30));
            if (drops < 3) return undefined;   // the start's restart and the first cell's fail; a later one is answered
            answered = true;
            return { ok: true, restarted: 1 };
        },
        pyInside: (msg) => { noteCell(msg); return msg.code === "pass" ? { ok: true, value: null, stdout: "" } : { ok: false, stdout: "", notInDialect: "not in dialect: import 'os' (line 1)" }; },
        onFull: (msg) => { noteCell(msg); return { ok: true, value: "FULL PATH", stdout: "" }; },
    });
    assert.ok(drops >= 3, `the restart was sent again: ${drops}`);
    assert.equal(sentEarly, 0, "no cell was sent before the answer");
    assert.ok(r.inside.length + r.full.length > 0, "control: cells ran after it");
    const never = await run("import os\nreturn 1", { local: { ml_libraries_restart_owed: "lib-x" }, onPyDrop: () => undefined });
    assert.deepEqual([never.inside.length, never.full.length], [0, 0], "never answered: neither was sent");
    assert.match(never.result, /Not run: the Python sandbox could not be restarted after a library was removed\. The next cell tries again\./);
});

test("with no library stored, an inside run carries an empty list", T, async () => {
    const r = await run("return 1 + 1", { pyInside: () => ({ ok: true, value: "2", stdout: "" }) });
    for (const m of r.inside.filter((x) => x.code !== "pass")) assert.deepEqual(m.libraries ?? [], []);
});

// --- the JavaScript-bridge lift: PY_RUN carries `bridges` only for a cell a person approved on its card ---
// bridge-names.ts. The chain from the loop's approval (`person`) through sw-run-host, the run's python grant, runPython
// and the PY_RUN the offscreen document gets; each link is also pinned where it lives (agent-loop.test.mjs,
// python-run-namespace.test.mjs). The sandbox's refusal itself is python-bridge-gate.test.mjs.

const NO_DIALECT = { pyInside: (msg) => (msg.code === "pass" ? { ok: true, value: null, stdout: "" } : { ok: false, stdout: "", notInDialect: "not in dialect: import 'js' (line 1)" }) };

test("a cell naming a bridge that the person approved on the card runs with PY_RUN bridges: true", T, async () => {
    const r = await run("import js\nreturn js.Date.now()", NO_DIALECT);
    assert.equal(r.asked.length, 1, "the card asked");
    assert.equal(r.full.length, 1);
    assert.equal(r.full[0].bridges, true);
    assert.equal(r.full[0].hardened, true);
});

test("a later cell that names no bridge, after a lifted one in the same run, says on its card what that cell kept", T, async () => {
    const r = await run(["from js import setTimeout as T\nreturn 1", "_x = T\nreturn 2"], NO_DIALECT);
    assert.equal(r.asked.length, 2, "both cells asked");
    assert.equal(r.asked[0].askWhy?.bridged, undefined, "the first cell's own line is JS_BRIDGE_LINE, from its code");
    assert.equal(r.asked[1].askWhy?.bridged, true);
    assert.equal("bridges" in r.full[1], false, "the later cell itself is not lifted");
});

test("without a lifted cell before it, an outside cell's ask is not marked bridged", T, async () => {
    const r = await run(["import os\nreturn 1", "_x = 1\nreturn 2"], NO_DIALECT);
    assert.equal(r.asked.length, 2);
    for (const a of r.asked) assert.equal("bridged" in (a.askWhy ?? {}), false);
});

test("a cell outside the dialect that names no bridge, approved on the card, carries no lift", T, async () => {
    const r = await run("import os\nreturn os.getcwd()", { pyInside: NO_DIALECT.pyInside });
    assert.equal(r.full.length, 1);
    assert.equal("bridges" in r.full[0], false);
});

test("a cell naming a bridge approved through the external channel (not a person) carries no lift", T, async () => {
    const r = await run("import js\nreturn js.Date.now()", { ...NO_DIALECT, external: true });
    assert.equal(r.full.length, 1, "the external approval did run the cell");
    assert.equal("bridges" in r.full[0], false, "an orchestrator is not the person the card's line is for");
});

test("a cell the sandbox runs inside the dialect is never sent the lift", T, async () => {
    const r = await run("return 1 + 1", { pyInside: (msg) => ({ ok: true, value: "INSIDE 2", stdout: msg.code }) });
    for (const m of [...r.inside, ...r.full]) assert.equal("bridges" in m, false);
});

test("PYTHON_EXEC cannot ask for the lift: `bridges` in a payload is ignored, from a page and from our own surface", T, async () => {
    const runs = [];
    const bg = loadBackground({
        config, siteGate: false, openTabs: [SITE],
        onPyRun: async (msg) => { runs.push(plain(msg)); return { ok: true, value: "x", stdout: "" }; },
    });
    const payload = { code: "import js", bridges: true, hardened: true };
    const page = { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, frameId: 0 };
    const refused = await bg.send({ type: "PYTHON_EXEC", requestId: "r1", payload }, page);
    assert.match(refused.error ?? "", /needs approval/, "a page's cell outside the dialect is refused before the sandbox");
    assert.equal(runs.filter((x) => x.type === "PY_RUN").length, 0);
    await bg.send({ type: "PYTHON_EXEC", requestId: "r2", payload }, {});
    const ran = runs.filter((x) => x.type === "PY_RUN");
    assert.equal(ran.length, 1, "positive control: our own surface's cell did reach the sandbox");
    assert.equal("bridges" in ran[0], false, "whatever the payload said, nothing is lifted");
});

// --- a cell sent while the run's detached cell still runs: what is decided before its wait ---
// docs/spec/ASYNC_CALLS.md, the cell queue; the wait itself is queued-cell.test.mjs.

/** The first cell runs on the full path past a 20 ms lease and stays open, so it is the run's detached task; later ones are sent behind it. The
 *  attached wait (PY_LEASE_MS, 15 s) is cut to 30 ms in the worker's realm. */
const behindDetached = (codes, opts) => run(codes, {
    args: () => ({ expect_ms: 20 }),
    before: (bg) => { const real = bg.context.setTimeout; bg.context.setTimeout = (f, ms, ...a) => real(f, ms === 15_000 ? 30 : ms, ...a); },
    onFull: async (msg, bg) => {
        await bg.send({ type: "PY_STARTED", cell: msg.cell, client: msg.wire.client, startedAt: Date.now() }, { id: bg.context.chrome.runtime.id, url: bg.context.chrome.runtime.getURL("offscreen.html") });
        return new Promise(() => {});
    },
    pyInside: (msg) => (msg.code.startsWith("import os") ? { ok: false, stdout: "", notInDialect: "not in dialect: import 'os' (line 1)" } : { ok: true, value: "INSIDE", stdout: "" }),
    ...opts,
});
const FIRST = "import os\nawait long_job()";

test("behind a detached cell in a sandbox marked by a cell outside the dialect, the person is asked before the wait and nothing is tried inside", T, async () => {
    const r = await behindDetached([FIRST, "return 1 + 1"], { pyHeld: () => ({ count: 1, marked: true }) });
    assert.equal(r.full.length, 1, "the first cell alone was sent: the second waits");
    assert.deepEqual(r.asked.map((e) => plain(e.arguments).code), [FIRST, "return 1 + 1"], "both cells were asked about");
    assert.ok(!r.inside.some((m) => m.code === "return 1 + 1"), "the second was not tried inside");
    assert.match(r.result, /Queued: python_exec is task \S+, waiting for task \S+ to end\./, "the approved second cell waits as a task");
});

test("behind a detached cell in a sandbox that is not marked, no one is asked: the inside try waits", T, async () => {
    const r = await behindDetached([FIRST, "return 1 + 1"], { pyHeld: () => ({ count: 1 }) });
    assert.deepEqual(r.asked.map((e) => plain(e.arguments).code), [FIRST], "only the first cell was asked about");
    assert.ok(!r.inside.some((m) => m.code === "return 1 + 1"), "the second has not been sent yet");
    assert.match(r.result, /Queued: python_exec is task \S+, waiting for task \S+ to end\./);
});

test("with one cell running and one waiting, a third is refused before a person is asked about it", T, async () => {
    const r = await behindDetached([FIRST, "import os\nreturn 2", "import os\nreturn 3"], { pyHeld: () => ({ count: 1, marked: true }) });
    assert.deepEqual(r.asked.map((e) => plain(e.arguments).code), [FIRST, "import os\nreturn 2"], "no card for the third");
    assert.equal(r.full.length, 1);
    assert.match(r.result, /Error: busy: task \S+ is running in this run's Python and task \S+ is queued behind it/);
});
