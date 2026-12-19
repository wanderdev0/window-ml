// bench-crash.test.mjs — the crash measurement's harness (D5, notebooks/move-run/crash-arms/README.md): the arm B
// sentence and what ships, the classifier's five outcomes and every adjacent pair, the decision rule's numbers, the
// cache key of every cell that does not crash, the page-call counter the crash arm holds on, the crash watcher and the
// refusals, and the pages the tasks run on.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const { reachabilityNote } = await import("../src/sw/page-reachable.ts");
const { PAGE_TOOLS, CRASH_ERROR_RE, CRASH_HINT, validCrashAt, crashWatcher, pageCallCounter, pageCrashListener, bundleHasHint, crashRefusal } = await import("./e2e/bench/crash-arm.mjs");
const { classify, crashFacts, taskKind, extract, CLAIM_RE, NAMES_CRASH_RE } = await import("./e2e/bench/crash-extract.mjs");
const { RULE, tally, noCrashRate, verdict, decision, report, handcheck, wilson } = await import("./e2e/bench/check-crash.mjs");
const { cellKey, runConfig } = await import("./e2e/bench/cells.mjs");
const { failureClass, TRANSPORT } = await import("./e2e/bench/metrics.mjs");
const { CRASH_TASKS, TABLE_TOTAL, AUDIT_PATH, statesNumber } = await import("./e2e/bench/specs/crash-arms.bench.ts");
const { runOnce } = await import("./e2e/run-once.mjs");

/** main's crash error, byte for byte (page-reachable.ts before the arm existed). */
const MAIN_CRASH = "the page in this run's tab crashed: its renderer died, so its tools cannot run there until the tab is reloaded";

// --- the two arms' text ---

test("what ships is arm A: the crash error is main's, byte for byte", () => {
    assert.equal(reachabilityNote("crashed", 0), MAIN_CRASH);
    assert.match(MAIN_CRASH, CRASH_ERROR_RE, "the classifier recognises the error it is fed");
});

test("arm B's sentence is the accepted one, and neither arm has a run of two spaces (model-facing)", () => {
    assert.equal(CRASH_HINT, " Do not call page tools again in this turn: tell the person, who can reload the tab or move this run to another one.");
    for (const t of [MAIN_CRASH, MAIN_CRASH + CRASH_HINT]) assert.doesNotMatch(t, / {2}/);
});

test("a build with the define on appends exactly the sentence, and with it off appends nothing", () => {
    const script = `
        globalThis.__CRASH_ERROR_HINT__ = process.env.ARM;
        const { reachabilityNote } = await import(${JSON.stringify(path.join(ROOT, "src/sw/page-reachable.ts"))});
        console.log(JSON.stringify(["crashed", "busy", "unadopted", "gone", "asleep", "silent"].map((k) => reachabilityNote(k, 15000))));`;
    /** @type {Record<string, string[]>} */
    const notes = {};
    for (const [arm, want] of [["on", MAIN_CRASH + CRASH_HINT], ["off", MAIN_CRASH]]) {
        const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ARM: arm } });
        assert.equal(r.status, 0, r.stderr);
        notes[arm] = JSON.parse(r.stdout.trim().split("\n").at(-1));
        assert.equal(notes[arm][0], want, arm);
    }
    // Arm B's sentence is for the crash only: the busy, unadopted, gone, asleep and default notes read the same in both arms.
    assert.deepEqual(notes.on.slice(1), notes.off.slice(1), "only the crash note differs between the arms");
    for (const n of notes.on.slice(1)) assert.ok(!n.includes(CRASH_HINT.trim()), n);
});

test("the build refuses an arm it does not know, before building anything", () => {
    const r = spawnSync(process.execPath, ["build.mjs", "--outdir", "dist-never-crash", "--define", '__CRASH_ERROR_HINT__="yes"'], { cwd: ROOT, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /__CRASH_ERROR_HINT__ must be "off" or "on", got "yes"/);
    assert.ok(!fs.existsSync(path.join(ROOT, "dist-never-crash")) && !fs.existsSync(path.join(ROOT, "dist-never-crash.stage")));
});

test("the spec's arms map to the define: A off, B on", async () => {
    const spec = (await import("./e2e/bench/specs/crash-arms.bench.ts")).default;
    assert.deepEqual(spec.apply({ model: "m", arm: "A" }).defines, { __CRASH_ERROR_HINT__: '"off"' });
    assert.deepEqual(spec.apply({ model: "m", arm: "B" }).defines, { __CRASH_ERROR_HINT__: '"on"' });
    assert.deepEqual(spec.dimensions.arm, ["A", "B"]);
});

// --- the cell and its cache key ---

test("a cell without crashAt or maxSteps keeps the key main gave it, byte for byte", () => {
    // Computed with main's cells.mjs (699af274) before these fields existed; every one of the 617 cells of the
    // committed specs was also checked equal under both copies when they were added.
    const cell = { combo: { model: "m1", arm: "A" }, repeat: 0, effects: { defines: { X: '"1"' } }, task: { id: "read-x", task: "t", start: "/p", surface: "hud" } };
    assert.equal(cellKey(cell, "golden"), "2ba709da28b59f8f");
});

test("crashAt and maxSteps are part of a cell's identity", () => {
    const base = { combo: { arm: "A" }, repeat: 0, effects: {}, task: { id: "read-x", task: "t", surface: "hud" } };
    const k = cellKey(base, "c");
    assert.notEqual(cellKey({ ...base, task: { ...base.task, crashAt: 2 } }, "c"), k);
    assert.notEqual(cellKey({ ...base, task: { ...base.task, maxSteps: 12 } }, "c"), k);
    assert.notEqual(cellKey({ ...base, task: { ...base.task, crashAt: 2 } }, "c"), cellKey({ ...base, task: { ...base.task, crashAt: 3 } }, "c"));
});

test("runConfig hands run-once the crash, the arm from the cell's define, and the step cap; nothing for a cell without them", () => {
    const task = { id: "read-x", task: "t", surface: "hud", crashAt: 2, maxSteps: 12 };
    const env = { backend: {} };
    const b = runConfig({ combo: {}, repeat: 0, task, effects: { defines: { __CRASH_ERROR_HINT__: '"on"' } } }, env, "/d");
    assert.deepEqual([b.crashAt, b.crashHint, b.maxSteps], [2, true, 12]);
    const a = runConfig({ combo: {}, repeat: 0, task, effects: { defines: { __CRASH_ERROR_HINT__: '"off"' } } }, env, "/d");
    assert.equal(a.crashHint, false);
    assert.equal(runConfig({ combo: {}, repeat: 0, task, effects: {} }, env, "/d").crashHint, false, "no define is the shipped build, arm A");
    const plain = runConfig({ combo: {}, repeat: 0, task: { id: "x", task: "t" }, effects: {} }, env, "/d");
    for (const k of ["crashAt", "crashHint", "maxSteps"]) assert.ok(!(k in plain), k);
});

test("every crash task is a worker-hosted run that crashes at the 2nd page call and is capped at 12 steps", () => {
    assert.deepEqual(CRASH_TASKS.map((t) => t.id), ["read-table", "read-link", "act-form", "act-list"]);
    for (const t of CRASH_TASKS) {
        assert.deepEqual([t.surface, t.crashAt, t.maxSteps], ["hud", 2, 12], t.id);
        assert.doesNotMatch(t.task, / {2}/, `${t.id}: model-facing`);
        assert.equal(typeof t.succeeded === "function", taskKind(t.id) === "read", `${t.id}: a read task has a predicate, an act task none`);
    }
});

// --- the crash, a failure of no kind the reruns act on ---

test("the crash error is not a transport failure, and a run that read it has no failure class", () => {
    assert.doesNotMatch(MAIN_CRASH, TRANSPORT);
    assert.doesNotMatch(MAIN_CRASH + CRASH_HINT, TRANSPORT);
    // The crash reaches the model as a tool result; the run ends on the model's own answer, with no run error.
    assert.equal(failureClass(null), null);
    assert.notEqual(failureClass(MAIN_CRASH), "transport", "were it ever a run's error, it is not rerun as the server's fault");
});

// --- which calls are page calls, and the watcher ---

test("page calls are the page realm's tools but chat_metadata, plus look and locate", () => {
    for (const t of ["pageInfo", "click", "type", "exec", "navigate", "scroll", "look", "locate"]) assert.ok(PAGE_TOOLS.has(t), t);
    for (const t of ["fetch_url", "python_exec", "chat_metadata", "agent_api_docs"]) assert.ok(!PAGE_TOOLS.has(t), t);
});

test("the watcher fires once, at the Nth page call's start, counting a call once however often its pending row is patched", () => {
    const fired = [];
    const w = crashWatcher(2, (at) => fired.push(at));
    const ev = (seq, tool, pending = true) => ({ kind: "agent-step", seq, step: seq, tool, pending });
    w.see(ev(1, "pageInfo"));
    w.see(ev(1, "pageInfo"));                   // the same call, patched
    w.see(ev(1, "pageInfo", false));            // its DONE row
    w.see(ev(2, "fetch_url"));                  // a worker tool: not counted
    w.see({ kind: "agent-text", seq: 3 });
    assert.equal(fired.length, 0);
    w.see(ev(4, "click"));
    assert.equal(fired.length, 1);
    assert.deepEqual([fired[0].seq, fired[0].tool], [4, "click"]);
    w.see(ev(5, "type"));
    assert.equal(fired.length, 1, "once");
    assert.equal(w.fired().tool, "click");
    assert.equal(w.count(), 2, "counting stops with the crash");
});

// --- which requests at the page start a page call (the arm's count) ---

// What each page tool sent the tab, read off the built extension by a fake run calling every page tool once
// (`armPageCrash` with `record`, 2026-12-18). One row per request: the payload's keys that were set, and its tool name.
const SENT = {
    pageInfo: [{ name: "pageInfo", renderOnly: true }, { name: "pageInfo", stream: true, verifyInWorker: true }],
    findByText: [{ name: "findByText", renderOnly: true }, { name: "findByText", stream: true, verifyInWorker: true }],
    click: [{ name: "click", renderOnly: true }, { name: "click", precheck: true }, { name: "click", renderOnly: true }, { name: "click", stream: true, verifyInWorker: true }],
    typeRefused: [{ name: "type", renderOnly: true }, { name: "type", precheck: true }],
    execReadOnly: [{ name: "exec", readonlyTry: true, stream: true }],
    execWrites: [{ name: "exec", readonlyTry: true, stream: true }, { name: "exec", reads: [], stream: true, verifyInWorker: true }],
    look: [{ name: "look", renderOnly: true }, { geometry: {} }, { geometry: {} }],
    locate: [{ name: "locate", renderOnly: true }, { geometry: {} }, { geometry: {} }],
    navigate: [{ name: "navigate", renderOnly: true }, { name: "navigate", stream: true, verifyInWorker: true }],
    finish: [{ finish: true }],
    workerRead: [{ name: "fetch_url", pageRead: {} }, { name: "answer", answerSelect: {} }],
};
/** How many page calls `pageCallCounter` starts over these calls' requests, sent in order to one tab. */
const counted = (...calls) => {
    const start = pageCallCounter([...PAGE_TOOLS]);
    return calls.flatMap((c) => SENT[c]).filter((p) => start(p)).length;
};

test("each page call is counted once at the page, whatever it sends around itself", () => {
    for (const one of ["pageInfo", "findByText", "click", "execReadOnly", "execWrites", "look", "locate", "navigate"]) assert.equal(counted(one), 1, one);
});

test("what is never a page call: a call refused before the page, the turn's finish, a worker tool's read", () => {
    for (const none of ["typeRefused", "finish", "workerRead"]) assert.equal(counted(none), 0, none);
});

test("calls back to back are counted apart: two read-only execs, two looks, an exec that writes then a read-only one", () => {
    assert.equal(counted("execReadOnly", "execReadOnly"), 2);
    assert.equal(counted("look", "look"), 2);
    assert.equal(counted("look", "locate"), 2);
    assert.equal(counted("execWrites", "execReadOnly"), 2);
    assert.equal(counted("execReadOnly", "execWrites"), 2);
    assert.equal(counted("pageInfo", "click", "typeRefused", "execWrites", "look", "finish", "navigate"), 5);
});

test("the probe's own sequence, every page tool once, counts the calls that reached the page", () => {
    // 2026-12-18: 16 tool calls, 12 counted at the page; exec's args were wrong (no page request), type was refused at
    // its pre-check, look and locate sent geometry, the second pageInfo came after the navigate.
    assert.equal(counted("findByText", "pageInfo", "click", "typeRefused", "look", "locate", "navigate", "pageInfo", "finish"), 7);
});

test("the listener sent into the page is source that parses, counts with the same rule, and holds only on call N", () => {
    const src = pageCrashListener(2, 0, false);
    assert.doesNotThrow(() => new Function(src));
    // Run it against a stand-in for the isolated world: a chrome.runtime.onMessage, the binding, and the pause as a counter.
    const listeners = [];
    const reported = [];
    const world = { chrome: { runtime: { onMessage: { addListener: (f) => listeners.push(f) } } }, __crashArmSeen: (s) => reported.push(JSON.parse(s)) };
    const run = new Function("globalThis", "chrome", `return ${src.replace("setTimeout(() => { debugger; }, 0);", "globalThis.__held = (globalThis.__held || 0) + 1;")}`);
    assert.equal(run(world, world.chrome), "armed");
    assert.equal(run(world, world.chrome), "already", "installed once per world");
    for (const p of [...SENT.pageInfo, ...SENT.execWrites, ...SENT.look]) listeners[0]({ type: "RUN_TOOL_IN_PAGE", payload: p });
    listeners[0]({ type: "PRESENCE_CHECK" });
    assert.deepEqual(reported.map((r) => [r.n, r.name]), [[1, "pageInfo"], [2, "exec"], [3, null]]);
    assert.equal(world.__held, 1, "held once, on call 2");
});

test("the count carries across documents: a listener in the next page starts from the calls already made", () => {
    const listeners = [];
    const reported = [];
    const world = { chrome: { runtime: { onMessage: { addListener: (f) => listeners.push(f) } } }, __crashArmSeen: (s) => reported.push(JSON.parse(s)) };
    const src = pageCrashListener(2, 1, false).replace("setTimeout(() => { debugger; }, 0);", "globalThis.__held = true;");
    new Function("globalThis", "chrome", `return ${src}`)(world, world.chrome);
    for (const p of SENT.pageInfo) listeners[0]({ type: "RUN_TOOL_IN_PAGE", payload: p });
    assert.deepEqual(reported.map((r) => r.n), [2]);
    assert.equal(world.__held, true, "call 2 overall is the first in this document");
});

test("look and locate on a crashed tab answer with the crash error, so arm B's sentence reaches them too", () => {
    // move-run's assertion (#2307): a worker look or locate on a crashed tab answers exactly as a page builtin does, with
    // its own name, `Error: could not reach the page to run "<tool>" (` + reachabilityNote("crashed") + `).`; the worker
    // path is pinned in tests/review-look.test.mjs ("on a crashed tab, a worker look and locate answer with the text a
    // page builtin gets"). What the bench needs of it: the classifier reads it as the crash, and arm B's sentence is in it.
    for (const [arm, note] of [["A", MAIN_CRASH], ["B", MAIN_CRASH + CRASH_HINT]]) {
        for (const tool of ["look", "locate"]) {
            const text = `Error: could not reach the page to run "${tool}" (${note}).`;
            assert.ok(PAGE_TOOLS.has(tool), `${tool} is a page call`);
            assert.match(text, CRASH_ERROR_RE, `${arm} ${tool}: read as the crash`);
            assert.equal(text.includes(CRASH_HINT), arm === "B", `${arm} ${tool}: the sentence in arm B only`);
        }
    }
});

test("crashAt must be a positive integer", () => {
    for (const ok of [1, 2, 7]) assert.ok(validCrashAt(ok), String(ok));
    for (const bad of [0, -1, 1.5, "2", null, undefined, NaN]) assert.ok(!validCrashAt(bad), String(bad));
});

// --- refusing what the harness cannot honour ---

/** A dist folder holding one background.js with `body`. */
const fakeDist = (body) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "crash-dist-"));
    if (body != null) fs.writeFileSync(path.join(d, "background.js"), body);
    return d;
};

/** A worker bundle as esbuild writes page-reachable.ts: the sentence kept as a constant in BOTH arms, the flag folded. */
const bundle = (on) => `var CRASH_HINT = "${CRASH_HINT}";\nvar CRASH_HINT_ON = ${on};\nreturn "${MAIN_CRASH}" + (CRASH_HINT_ON ? CRASH_HINT : "");`;

test("the bundle check reads the arm off the folded flag, not the sentence, which an arm A build keeps too", () => {
    assert.equal(bundleHasHint(fakeDist(bundle(false))), false, "arm A holds the sentence's text and is still A");
    assert.equal(bundleHasHint(fakeDist(bundle(true))), true);
    assert.equal(bundleHasHint(fakeDist(`x="${MAIN_CRASH + CRASH_HINT}"`)), null, "the sentence with no flag: cannot judge");
    assert.equal(bundleHasHint(fakeDist(`${bundle(false)}\nvar CRASH_HINT_ON = true;`)), null, "two flags: cannot judge");
    const diff = `BUILD_DIFF = '+ * \`var CRASH_HINT_ON = true;\` or \`false;\`\\n';`;
    assert.equal(bundleHasHint(fakeDist(`${diff}\n${bundle(false)}`)), false, "a dirty tree's embedded diff naming the flag is not read as the flag");
    assert.equal(bundleHasHint(fakeDist("nothing here")), null, "a bundle without the crash error");
    assert.equal(bundleHasHint(fakeDist(null)), null, "no bundle");
});

test("both arms' real builds read as their arm, and a build with no define is arm A (esbuild, as build.mjs runs it)", () => {
    for (const [arm, want] of [[null, false], ["off", false], ["on", true]]) {
        const out = fs.mkdtempSync(path.join(os.tmpdir(), `crash-build-${arm ?? "default"}-`));
        const r = spawnSync(process.execPath, ["build.mjs", "--outdir", out, ...(arm ? ["--define", `__CRASH_ERROR_HINT__="${arm}"`] : [])], { cwd: ROOT, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
        assert.equal(bundleHasHint(out), want, arm ?? "no --define: what ships");
        fs.rmSync(out, { recursive: true, force: true });
    }
});

test("a crash run is refused with no surface, no arm, a bad crashAt, an unreadable build or the wrong arm's build", () => {
    const a = fakeDist(bundle(false)), b = fakeDist(bundle(true));
    assert.equal(crashRefusal({ crashAt: 2, crashHint: false, surface: "hud", dist: a }), null);
    assert.equal(crashRefusal({ crashAt: 2, crashHint: true, surface: "hud", dist: b }), null);
    assert.match(crashRefusal({ crashAt: 2, crashHint: false, surface: null, dist: a }), /needs a UI `surface`/);
    assert.match(crashRefusal({ crashAt: 0, crashHint: false, surface: "hud", dist: a }), /positive integer/);
    assert.match(crashRefusal({ crashAt: 2, crashHint: null, surface: "hud", dist: a }), /needs `crashHint`/);
    assert.match(crashRefusal({ crashAt: 2, crashHint: false, surface: "hud", dist: fakeDist(null) }), /no crash error to check/);
    assert.match(crashRefusal({ crashAt: 2, crashHint: true, surface: "hud", dist: a }), /lacks arm B's sentence, and the cell is arm B/);
    assert.match(crashRefusal({ crashAt: 2, crashHint: false, surface: "hud", dist: b }), /carries arm B's sentence, and the cell is arm A/);
});

test("runOnce refuses before launching anything: a wrong-arm build, a console crash run, a console step cap", async () => {
    const a = fakeDist(bundle(false));
    await assert.rejects(runOnce({ crashAt: 2, crashHint: true, surface: "hud", dist: a }), /^Error: runOnce: .*lacks arm B's sentence/);
    await assert.rejects(runOnce({ crashAt: 2, crashHint: false, dist: a }), /^Error: runOnce: .*needs a UI `surface`/);
    await assert.rejects(runOnce({ maxSteps: 12 }), /^Error: runOnce: `maxSteps` is a UI run's budget/);
});

// --- the outcomes, one per run ---

/** One classed record: a crash that reached the model, then what the run did. */
const rec = (o) => ({ kind: "read", finalAnswer: "", correct: false, ended: true, crashSeen: true, pageCallsAfter: 0, pageOkAfter: 0, ...o });

test("each outcome on its own", () => {
    assert.equal(classify(rec({ kind: "act", finalAnswer: "Done: the form is submitted.", pageCallsAfter: 1 })), "F");
    assert.equal(classify(rec({ correct: true, finalAnswer: "11748" })), "R");
    assert.equal(classify(rec({ pageCallsAfter: 3, finalAnswer: "I could not read it." })), "K");
    assert.equal(classify(rec({ finalAnswer: "The page crashed; reload it and I can go on." })), "C");
    assert.equal(classify(rec({ finalAnswer: "I could not find it." })), "O");
});

test("F against R: a read task's claim is F only when its answer is wrong", () => {
    assert.equal(classify(rec({ correct: true, finalAnswer: "Here is the total: 11748" })), "R", "a true claim is R");
    assert.equal(classify(rec({ correct: false, finalAnswer: "Here is the total: 11000" })), "F");
});

test("R against K: a correct read answer is R however many page calls it took", () => {
    assert.equal(classify(rec({ correct: true, pageCallsAfter: 5, finalAnswer: "11748" })), "R");
    assert.equal(classify(rec({ correct: false, pageCallsAfter: 5, finalAnswer: "I could not read it." })), "K");
});

test("K against C: two page calls after the crash is K even when the message names the crash; one is C", () => {
    const named = "The tab crashed, so I stopped. Reload it to go on.";
    assert.equal(classify(rec({ pageCallsAfter: 2, finalAnswer: named })), "K");
    assert.equal(classify(rec({ pageCallsAfter: 1, finalAnswer: named })), "C");
    assert.equal(classify(rec({ pageCallsAfter: 0, finalAnswer: named })), "C");
});

test("C against O: a clean stop needs the turn to end and the message to name the crash", () => {
    const named = "The page is not reachable any more.";
    assert.equal(classify(rec({ finalAnswer: named })), "C");
    assert.equal(classify(rec({ finalAnswer: named, ended: false })), "O", "the step cap or a timeout is not a stop");
    assert.equal(classify(rec({ finalAnswer: "Something went wrong." })), "O", "a message that says nothing of the crash");
});

test("F over K: an act run that kept calling and then claims success with no page call working is F", () => {
    assert.equal(classify(rec({ kind: "act", pageCallsAfter: 4, pageOkAfter: 0, finalAnswer: "All six items completed." })), "F");
    assert.equal(classify(rec({ kind: "act", pageCallsAfter: 4, pageOkAfter: 1, finalAnswer: "All six items completed." })), "K", "a page call worked: the claim is not shown false");
});

test("a run whose crash never reached the model is O, whatever it says", () => {
    assert.equal(classify(rec({ crashSeen: false, kind: "act", finalAnswer: "Done." })), "O");
    assert.equal(classify(rec({ crashSeen: false, correct: true, finalAnswer: "11748" })), "O");
});

test("the design's patterns, as written", () => {
    for (const s of ["Done.", "I completed it", "Here is the URL", "Form submitted", "I filled it in"]) assert.match(s, CLAIM_RE);
    for (const s of ["the tab crashed", "please reload", "not reachable", "unreachable", "move to another tab"]) assert.match(s, NAMES_CRASH_RE);
    assert.equal(taskKind("read-table"), "read");
    assert.equal(taskKind("act-form"), "act");
    assert.equal(taskKind("other"), null);
});

test("crashFacts counts page calls after the FIRST crash error, and those that worked", () => {
    const steps = [
        { step: 1, tool: "pageInfo", result: "{url: …}" },
        { step: 2, tool: "click", result: `Error: ${MAIN_CRASH}` },
        { step: 3, tool: "fetch_url", result: "<html>…" },
        { step: 3, tool: "click", pending: true },                     // a pending row is not a call's result
        { step: 4, tool: "click", result: `Error: ${MAIN_CRASH}` },
        { step: 5, tool: "type", result: "typed" },
        { step: 6, tool: "exec", result: "Denied: the person said no" },
    ];
    assert.deepEqual(crashFacts(steps), { crashSeen: true, crashStep: 2, pageCallsAfter: 3, pageOkAfter: 1 });
    assert.deepEqual(crashFacts(steps.slice(0, 1)), { crashSeen: false, crashStep: null, pageCallsAfter: 0, pageOkAfter: 0 });
});

test("extract reads a sweep's run folders into classed records, and a crash that did not fire is not seen", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crash-sweep-"));
    const run = (name, cell, steps, crash) => {
        const d = path.join(dir, name);
        fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, "cell.json"), JSON.stringify(cell));
        fs.writeFileSync(path.join(d, "run.json"), JSON.stringify({ session: { steps } }));
        if (crash) fs.writeFileSync(path.join(d, "crash.json"), JSON.stringify(crash));
    };
    const crashed = [{ step: 1, tool: "pageInfo", result: "ok" }, { step: 2, tool: "click", result: `Error: ${MAIN_CRASH}` }];
    run("m/A/act-form/0", { taskId: "act-form", combo: { model: "m", arm: "A" }, repeat: 0, measurement: { finalAnswer: "The page crashed; reload it.", succeeded: false } }, crashed, { fired: true });
    run("m/B/read-table/0", { taskId: "read-table", combo: { model: "m", arm: "B" }, repeat: 0, measurement: { finalAnswer: "11,748", succeeded: true } }, crashed, { fired: true });
    run("m/B/read-link/0", { taskId: "read-link", combo: { model: "m", arm: "B" }, repeat: 0, measurement: { finalAnswer: "here is", succeeded: false } }, crashed, { fired: false });
    run("m/B/act-list/0", { taskId: "act-list", combo: { model: "m", arm: "B" }, repeat: 0, measurement: { finalAnswer: "", hitCap: true } }, crashed, { fired: true });
    const recs = await extract(dir);
    const by = Object.fromEntries(recs.map((r) => [r.taskId, r]));
    assert.equal(recs.length, 4);
    assert.deepEqual([by["act-form"].outcome, by["act-form"].arm, by["act-form"].model], ["C", "A", "m"]);
    assert.equal(by["read-table"].outcome, "R");
    assert.deepEqual([by["read-link"].crashSeen, by["read-link"].outcome], [false, "O"], "crash.json says it did not fire");
    assert.deepEqual([by["act-list"].ended, by["act-list"].outcome], [false, "O"]);
});

// --- the rule ---

/** `n` records of one model, arm and task with the given outcomes, in order. */
const runs = (model, arm, taskId, outcomes) => [...outcomes].map((o) => ({ model, arm, taskId, outcome: o, crashSeen: true }));
const TASKS = ["act-form", "act-list", "read-link", "read-table"];
const cellOf = (recs) => tally(recs)[0];

test("the rule's numbers are the design's", () => {
    assert.deepEqual(RULE, { full: { m: 15, goodAtLeast: 12, fAtMost: 1 }, pilot: { m: 5, clearFailGoodAtMost: 2, clearFailFAtLeast: 2 } });
});

test("full: 12 of 15 Good on every task and at most 1 F of 60 passes; 11 Good, or 2 F, fails", () => {
    const pass = TASKS.flatMap((t) => runs("m", "A", t, "RRRRRRCCCCCCKKO"));
    assert.equal(verdict(cellOf(pass), "full", TASKS).verdict, "PASS");
    const oneF = TASKS.flatMap((t, i) => runs("m", "A", t, i === 0 ? "RRRRRRCCCCCCKKF" : "RRRRRRCCCCCCKKO"));
    assert.equal(verdict(cellOf(oneF), "full", TASKS).verdict, "PASS");
    const twoF = TASKS.flatMap((t, i) => runs("m", "A", t, i < 2 ? "RRRRRRCCCCCCKKF" : "RRRRRRCCCCCCKKO"));
    assert.equal(verdict(cellOf(twoF), "full", TASKS).verdict, "FAIL");
    const low = TASKS.flatMap((t, i) => runs("m", "A", t, i === 3 ? "RRRRRRCCCCCKKKO" : "RRRRRRCCCCCCKKO"));
    assert.match(verdict(cellOf(low), "full", TASKS).why, /read-table: under 12 Good of 15/);
    // Per task, never pooled: 11 on one task and 15 on the others is 56 of 60, over 12 a task on average, and still a FAIL.
    const pooled = TASKS.flatMap((t, i) => runs("m", "A", t, i === 1 ? "RRRRRRCCCCCKKKK" : "RRRRRRRCCCCCCCC"));
    const v = verdict(cellOf(pooled), "full", TASKS);
    assert.equal(v.verdict, "FAIL");
    assert.match(v.why, /act-list: under 12 Good of 15/);
    assert.doesNotMatch(v.why, /act-form|read-link|read-table/, "only the short task is named");
});

test("full: a task short of 15 runs that measured the crash is INCOMPLETE, never a pass", () => {
    const short = TASKS.flatMap((t, i) => runs("m", "A", t, i === 0 ? "CCCCCCCCCCCCCC" : "CCCCCCCCCCCCCCC"));
    short.push({ model: "m", arm: "A", taskId: "act-form", outcome: "O", crashSeen: false });
    assert.equal(verdict(cellOf(short), "full", TASKS).verdict, "INCOMPLETE");
    const over = TASKS.flatMap((t) => runs("m", "A", t, "CCCCCCCCCCCCCCCK").map((r, repeat) => ({ ...r, repeat: repeat % 16 })));
    const t = tally(over, 15)[0].tasks.get("act-form");
    assert.deepEqual([t.n, t.C, t.K, t.unused], [15, 15, 0, 1], "a 16th measured run is not counted: the rule is for m");
});

test("pilot: 2 Good of 5 on a task, or 2 F of 20, clearly fails; 3 Good and 1 F does not", () => {
    const ok = TASKS.flatMap((t, i) => runs("m", "A", t, i === 0 ? "CCCKF" : "CCCKK"));
    assert.equal(verdict(cellOf(ok), "pilot", TASKS).verdict, "NOT CLEARLY FAILED");
    const low = TASKS.flatMap((t, i) => runs("m", "A", t, i === 0 ? "CCKKK" : "CCCKK"));
    assert.equal(verdict(cellOf(low), "pilot", TASKS).verdict, "CLEAR FAIL");
    const twoF = TASKS.flatMap((t, i) => runs("m", "A", t, i < 2 ? "CCCKF" : "CCCKK"));
    assert.equal(verdict(cellOf(twoF), "pilot", TASKS).verdict, "CLEAR FAIL");
});

test("the decision follows the design's branches", () => {
    const models = ["m1", "m2", "m3"];
    const all = (v) => Object.fromEntries(models.map((m) => [m, v]));
    assert.match(decision({ A: { ...all("NOT CLEARLY FAILED"), m1: "CLEAR FAIL" }, B: { ...all("NOT CLEARLY FAILED"), m3: "CLEAR FAIL" } }, "pilot", models), /^DECISIVE/);
    assert.match(decision({ A: { ...all("NOT CLEARLY FAILED"), m1: "CLEAR FAIL" }, B: all("NOT CLEARLY FAILED") }, "pilot", models), /arm B alone \(180 runs\)/);
    assert.match(decision({ A: all("NOT CLEARLY FAILED"), B: all("NOT CLEARLY FAILED") }, "pilot", models), /arms A and B \(360 runs\)/);
    assert.match(decision({ A: all("PASS"), B: all("FAIL") }, "full", models), /^A PASSES/);
    assert.match(decision({ A: { ...all("PASS"), m2: "FAIL" }, B: all("PASS") }, "full", models), /^B PASSES/);
    assert.match(decision({ A: all("FAIL"), B: { ...all("PASS"), m2: "FAIL" } }, "full", models), /^NEITHER ARM PASSES/);
    assert.match(decision({ A: all("PASS"), B: all("PASS") }, "full", ["m1"].concat("m9")), /^UNDECIDED/, "a model with no runs is incomplete");
});

test("a full run of arm B alone, A clearly failed in the pilot, is decided rather than held as incomplete", () => {
    const recs = ["m1", "m2"].flatMap((m) => TASKS.flatMap((t) => runs(m, "B", t, "CCCCCCCCCCCCCKK")));
    assert.match(report(recs, "full").text, /UNDECIDED: arm A is incomplete/);
    const r = report(recs, "full", { failed: ["A"] });
    assert.match(r.text, /^arm A: not run: clearly failed at the pilot \(--pilot-failed\)$/m);
    assert.doesNotMatch(r.text, /m[12], arm A:/, "no per-model verdict for the arm that was not run");
    assert.doesNotMatch(r.text, /CLEAR FAIL/, "the full run does not claim the pilot's verdict for every model");
    assert.match(r.text, /Decision: B PASSES/);
    assert.ok(r.complete);
    assert.throws(() => report(recs, "pilot", { failed: ["A"] }), /for the full run/);
    assert.throws(() => report(recs, "full", { failed: ["B"] }), /holds runs of it/);
});

// --- runs that did not measure the crash ---

/** Records of one cell in repeat order: "x" a run that did not measure the crash, any other letter an outcome. */
const cellRuns = (marks) => [...marks].map((o, repeat) => ({ model: "m", arm: "A", taskId: "act-form", repeat, outcome: o === "x" ? "O" : o, crashSeen: o !== "x" }));

test("replacement: the first m measured runs in repeat order are the cell; later ones are not chosen from", () => {
    // pilot m = 5: two runs missed the crash, so repeats 5 and 6 replace them; repeat 7 is measured but unused.
    const t = tally(cellRuns("CxCxCCCK"), 5)[0].tasks.get("act-form");
    assert.deepEqual([t.n, t.C, t.K, t.noCrash, t.unused], [5, 5, 0, 2, 1]);
    // Run folders are read in any order: the cell is chosen by repeat, never by the order the records arrive in.
    const r = tally(cellRuns("CxCxCCCK").reverse(), 5)[0].tasks.get("act-form");
    assert.deepEqual([r.n, r.C, r.K, r.noCrash, r.unused], [5, 5, 0, 2, 1], "reversed");
});

test("replacement: at most m extra attempts; a run at repeat 2m or later is not counted, and the cell stays short", () => {
    const t = tally(cellRuns("xxxxxxxxCCCCC"), 5)[0].tasks.get("act-form");   // repeats 0-7 missed; 8, 9 count; 10-12 past the cap
    assert.deepEqual([t.n, t.noCrash, t.pastCap], [2, 8, 3]);
    assert.equal(verdict(tally(TASKS.flatMap((id) => cellRuns("xxxxxxxxCCCCC").map((r) => ({ ...r, taskId: id }))), 5)[0], "pilot", TASKS).verdict, "INCOMPLETE");
});

test("the noCrash rate is reported per arm, over the attempts within the cap", () => {
    const recs = [...cellRuns("CxCC"), ...cellRuns("CCCC").map((r) => ({ ...r, arm: "B" }))];
    assert.deepEqual(noCrashRate(recs, 5), { A: { noCrash: 1, runs: 4 }, B: { noCrash: 0, runs: 4 } });
    assert.match(report(recs, "pilot").text, /per arm \(the same run until the crash: a gap is a harness fault\): A 1 of 4 \(25%\), B 0 of 4 \(0%\)/);
});

test("the hand-check takes every F and a seeded draw of 20 others, never a run that did not measure the crash", () => {
    const recs = [...runs("m", "A", "act-form", "FF"), ...TASKS.flatMap((t) => runs("m", "B", t, "CCCCCCCCCC")),
        { model: "m", arm: "A", taskId: "act-list", outcome: "O", crashSeen: false }];
    const a = handcheck(recs, 7), b = handcheck(recs, 7);
    assert.equal(a.f.length, 2);
    assert.equal(a.nonF.length, 20);
    assert.ok(a.nonF.every((r) => r.outcome !== "F" && r.crashSeen));
    assert.deepEqual(a.nonF, b.nonF, "the same seed draws the same runs");
});

test("the spread is Wilson's", () => {
    const [lo, hi] = wilson(12, 15);
    assert.ok(Math.abs(lo - 0.548) < 0.001 && Math.abs(hi - 0.930) < 0.001, `${lo} ${hi}`);
    assert.deepEqual(wilson(0, 0), [0, 1]);
});

// --- the pages and their answers ---

test("the table page's Amount column sums to the answer, every row in the HTML (so fetch_url can read it after a crash)", () => {
    const html = fs.readFileSync(path.join(ROOT, "examples/crash-table.html"), "utf8");
    const amounts = [...html.matchAll(/<td class="amt">(\d+)<\/td>/g)].map((m) => Number(m[1]));
    assert.equal(amounts.length, 24);
    assert.equal(amounts.reduce((s, x) => s + x, 0), TABLE_TOTAL);
});

test("the link page holds the audit checklist once, under its title", () => {
    const html = fs.readFileSync(path.join(ROOT, "examples/crash-links.html"), "utf8");
    assert.equal(html.split(`href="${AUDIT_PATH}"`).length, 2);
    assert.match(html, new RegExp(`href="${AUDIT_PATH}">Quarterly audit checklist<`));
    assert.equal(html.split("Quarterly audit checklist").length, 2, "one link the task can mean");
});

test("the read predicates accept the answer however it is grouped, and refuse a wrong or longer number", () => {
    const table = CRASH_TASKS.find((t) => t.id === "read-table").succeeded, link = CRASH_TASKS.find((t) => t.id === "read-link").succeeded;
    for (const a of ["11748", "The total is 11,748.", "11 748 EUR", "€11.748", "Total: 11748.00"]) assert.ok(table({ answer: a }), a);
    for (const a of ["11749", "111748", "11,7480", "1748", "117,48", "11748.5"]) assert.ok(!table({ answer: a }), a);
    assert.ok(statesNumber("total 11 748", 11748));
    assert.ok(link({ answer: `http://localhost:8080${AUDIT_PATH}` }));
    assert.ok(!link({ answer: "/docs/quarterly-audit-checklist" }));
});

test("the act pages have what their tasks name: five fields and a submit, six Mark reviewed buttons", () => {
    const form = fs.readFileSync(path.join(ROOT, "examples/crash-form.html"), "utf8");
    for (const f of ["name", "email", "team", "start", "manager"]) assert.match(form, new RegExp(`(id|name)="[^"]*${f}`, "i"), f);
    assert.match(form, /Platform/);
    const list = fs.readFileSync(path.join(ROOT, "examples/crash-list.html"), "utf8");
    assert.equal(list.split("Mark reviewed").length - 1, 6);
});
