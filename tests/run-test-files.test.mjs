// run-test-files.test.mjs — the runner scripts/test.mjs starts (scripts/run-test-files.mjs): the files start in the order
// given, and everything else is as `node --test` does it: the lines printed, the exit code, and nothing left after a signal.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { flakeHintFromReport } from "../scripts/ci-flaky.mjs";
import { parseRun } from "../scripts/test-times.mjs";

/** What AGENTS.md, the test-slot skill and working-in-the-repo.md tell a session to search the process list for. */
const SEARCH = /pgrep -fl '([^']+)'/;
const RUNNER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "run-test-files.mjs");
const FILES = {
    c: 'test("c ok", () => {}); test("c skip", { skip: "why" }, () => {});',
    a: 'test("a", () => {});',
    d: 'test("d todo", { todo: true }, () => assert.fail("t")); test("suite", async (t) => { await t.test("inner", () => {}); });',
    b: 'test("b", () => {});',
    fails: 'test("fails", () => assert.equal(1, 2));',
    late: 'test("ok", () => {}); process.nextTick(() => { throw new Error("late"); });',
    exits: "process.exit(3);",
    ...Object.fromEntries(["w1", "w2", "w3", "w4"].map((n) => [n, `test("waits", async () => { await new Promise((r) => setTimeout(r, 400)); fs.appendFileSync(process.env.ORDER_LOG, "end ${n}\\n"); });`])),
    hangs: 'fs.appendFileSync(process.env.ORDER_LOG, `pid ${process.pid}\\n`); test("hangs", () => new Promise(() => setInterval(() => {}, 1000)));',
};
/** A folder with the small test files above, each of which logs its start. */
function sample(t) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wml-run-files-"))), log = path.join(dir, "order.log");
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [name, body] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, `${name}.test.mjs`), `import test from "node:test"; import assert from "node:assert"; import fs from "node:fs";\nfs.appendFileSync(process.env.ORDER_LOG, "${name}\\n");\n${body}\n`);
    const env = { ...process.env, ORDER_LOG: log };
    delete env.NODE_TEST_CONTEXT; delete env.NODE_OPTIONS;
    const paths = (names) => names.map((n) => path.join(dir, `${n}.test.mjs`)), started = () => { try { return fs.readFileSync(log, "utf8").trim().split("\n"); } catch { return []; } };
    return { dir, env, paths, started, go: (argv, names) => { fs.rmSync(log, { force: true }); const r = spawnSync(process.execPath, [...argv, ...paths(names)], { env, encoding: "utf8", timeout: 60_000 }); return { code: r.status, out: r.stdout, err: r.stderr, order: started() }; } };
}
/** The printed lines without their times, in any order: with one worker the files' blocks only move. */
const lines = (out) => out.replace(/\(?\d+(\.\d+)?ms\)?/g, "").replace(/duration_ms .*/g, "").split("\n").sort();

test("the files start in the order given, not by name", (t) => {
    const s = sample(t), order = ["c", "a", "d", "b"];
    assert.deepEqual(s.go([RUNNER, "--jobs=1"], order).order, order);
});

test("no more files run at once than --jobs says", (t) => {
    const s = sample(t);
    for (const jobs of [1, 2]) {
        let now = 0, most = 0;
        for (const l of s.go([RUNNER, `--jobs=${jobs}`], ["w1", "w2", "w3", "w4"]).order) { now += l.startsWith("end") ? -1 : 1; most = Math.max(most, now); }
        assert.deepEqual([now, most], [0, jobs]);
    }
});

test("what this process preloads is preloaded in each test file's own process, as the guard against downloads must be", (t) => {
    const s = sample(t), hook = path.join(s.dir, "hook.mjs");
    fs.writeFileSync(hook, 'import fs from "node:fs"; if (/\\.test\\.mjs$/.test(process.argv[1] ?? "")) fs.appendFileSync(process.env.ORDER_LOG, "hook\\n");\n');
    assert.deepEqual(s.go(["--import", pathToFileURL(hook).href, RUNNER, "--jobs=1"], ["c", "a"]).order, ["hook", "c", "hook", "a"]);
});

test("a file named twice, by one path or two, runs once, as with node --test", (t) => {
    const s = sample(t), again = path.relative(process.cwd(), s.paths(["a"])[0]);
    assert.deepEqual(s.go([RUNNER, "--jobs=1", again], ["c", "a", "c"]).order, ["a", "c"]);
});

test("the printed lines and the exit code are those of node --test: passed, failed, crashed late, exited early", (t) => {
    const s = sample(t);
    for (const [names, code] of [[["c", "a", "d", "b"], 0], [["fails", "a"], 1], [["late"], 1], [["exits", "a"], 1]]) {
        // Relative paths, as test.mjs gives them: a file that dies is printed by the name it was given.
        const relative = s.paths(names).map((p) => path.relative(process.cwd(), p));
        const ours = s.go([RUNNER, "--jobs=1", ...relative], []), node = s.go(["--test", "--test-concurrency=1", ...relative], []);
        assert.deepEqual([ours.code, node.code], [code, code], names.join());
        assert.deepEqual(lines(ours.out), lines(node.out), names.join());
        assert.match(ours.out, /^ℹ tests \d+$/m);
    }
});

test("--times writes the timing lines beside the printed ones", (t) => {
    const s = sample(t), times = path.join(s.dir, "times.jsonl");
    const r = s.go([RUNNER, "--jobs=2", `--times=${times}`], ["c", "a", "fails"]);
    assert.match(r.out, /✔ c ok/);
    const text = fs.readFileSync(times, "utf8"), rows = text.trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(rows.filter((x) => x.k === "file").map((x) => path.basename(x.file)).sort(), ["a.test.mjs", "c.test.mjs", "fails.test.mjs"]);
    assert.ok(rows.some((x) => x.k === "test" && x.name === "c ok"));
    // What test.mjs makes of them at the end of a run: the command per failed test.
    assert.match(flakeHintFromReport(text, { parseRun, root: s.dir, genreOf: () => "core" }).join("\n"), /ci-flaky\.mjs 'fails'/);
});

test("SIGTERM and SIGINT end the test files still running, and the run fails", { timeout: 60_000 }, async (t) => {
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const until = async (done) => { while (!done()) { t.signal.throwIfAborted(); await new Promise((r) => setTimeout(r, 20)); } t.signal.throwIfAborted(); };
    for (const signal of ["SIGTERM", "SIGINT"]) {
        // Past the time limit `t.after` has run: a runner started now would have nothing to end it.
        t.signal.throwIfAborted();
        const s = sample(t), child = spawn(process.execPath, [RUNNER, "--jobs=1", ...s.paths(["hangs"])], { env: s.env, stdio: "ignore" });
        const ended = new Promise((r) => child.on("exit", (code, sig) => r([code, sig])));
        let pid = 0;
        // A failed row must not leave either process: this file would then never end.
        t.after(() => { child.kill("SIGKILL"); if (pid && alive(pid)) process.kill(pid, "SIGKILL"); });
        await until(() => (pid = Number(/^pid (\d+)$/m.exec(s.started().join("\n"))?.[1] ?? 0)));
        child.kill(signal);
        assert.deepEqual(await ended, [1, null], signal);
        await until(() => !alive(pid));
    }
});

/** The lines on stderr that name a running file. */
const named = (err) => err.split("\n").filter((l) => l.startsWith("still running"));

test("a file still running after --open-after is named on stderr, once; one that ended before that time is not", (t) => {
    const s = sample(t), [slow] = s.paths(["slow"]);
    fs.writeFileSync(slow, 'import test from "node:test"; test("waits", () => new Promise((r) => setTimeout(r, 8000)));');
    // The time is wide so that a loaded machine does not take it to run `a`, and `slow` is still there when it has passed.
    const said = named(s.go([RUNNER, "--jobs=2", "--open-after=5000"], ["a", "slow"]).err);
    assert.equal(said.length, 1, said.join("\n"));
    assert.match(said[0], /^still running after \d+ s: \S*slow\.test\.mjs, /);
});

test("at a signal each running file is named with the last test it reported open, and a file that has ended is not", { timeout: 60_000 }, async (t) => {
    // Each sample prints "here" once it is where it stays, after the events of its tests so far have been sent.
    const here = 'await new Promise((r) => setTimeout(r, 100)); console.log("here");', stay = "await new Promise(() => setInterval(() => {}, 1000));";
    const bodies = {
        "a test of the file": [`test("ended", () => {}); test("stays", async () => { ${here} ${stay} });`, /, last test reported open: "stays"$/],
        "a subtest": [`test("outer", async (t) => { await t.test("inner", async () => { ${here} ${stay} }); });`, /, last test reported open: "inner"$/],
        "a test whose subtest has ended": [`test("outer", async (t) => { await t.test("inner", () => {}); ${here} ${stay} });`, /, last test reported open: "outer"$/],
        "no test": [`${here} ${stay}`, /, no open test reported$/],
        // Its own start never arrives, so it must not be named, and the line must not claim that another one runs.
        "a test that never yields": [`test("before", async () => { ${here} }); test("loops", () => { for (;;); });`, /, (last test reported open: "before"|no open test reported)$/],
    };
    for (const [what, [body, line]] of Object.entries(bodies)) {
        t.signal.throwIfAborted();
        const s = sample(t), [file] = s.paths(["stays"]);
        fs.writeFileSync(file, `import test from "node:test"; import fs from "node:fs"; fs.writeFileSync(process.env.ORDER_LOG, \`pid ${"$"}{process.pid}\`); ${body}`);
        const child = spawn(process.execPath, [RUNNER, "--jobs=1", ...s.paths(["a"]), file], { env: s.env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "", err = "", pid = 0;
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { err += d; });
        const ended = new Promise((r) => child.on("close", r));
        t.after(() => { child.kill("SIGKILL"); if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* it has ended */ } });
        while (!out.includes("here")) { t.signal.throwIfAborted(); await new Promise((r) => setTimeout(r, 20)); }
        pid = Number(/^pid (\d+)$/m.exec(s.started().join("\n"))?.[1] ?? 0);
        child.kill("SIGTERM");
        await ended;
        const said = named(err);
        assert.equal(said.length, 1, `${what}: ${err}`);
        assert.match(said[0], /^still running after \d+ s: \S*stays\.test\.mjs, /, what);
        assert.match(said[0], line, what);
    }
});

test("the documented process search finds a running suite, a typed node --test and an older clone's suite, and not itself", () => {
    const root = path.resolve(path.dirname(RUNNER), ".."), texts = ["AGENTS.md", ".claude/skills/test-slot/SKILL.md", "docs/dev/working-in-the-repo.md"].map((f) => SEARCH.exec(fs.readFileSync(path.join(root, f), "utf8"))?.[1]);
    assert.equal(new Set(texts).size, 1, "the three texts agree");
    const found = new RegExp(texts[0]), node = "/opt/node --import tsx";
    for (const line of [`${node} --import file:///r/tests/no-cdn-fetch.mjs /r/scripts/run-test-files.mjs --jobs=8 tests/a.test.mjs`, `${node} --test tests/a.test.mjs`, `${node} --import file:///r/tests/no-cdn-fetch.mjs --test --test-concurrency=8 tests/a.test.mjs`]) assert.match(line, found);
    for (const line of [`/bin/zsh -c pgrep -fl '${texts[0]}'`, `${node} scripts/other.mjs`]) assert.doesNotMatch(line, found);
});

test("no file or no worker count is refused", (t) => {
    const s = sample(t);
    for (const [argv, names] of [[[RUNNER, "--jobs=1"], []], [[RUNNER], ["a"]], [[RUNNER, "--jobs=0"], ["a"]]]) assert.deepEqual([s.go(argv, names).code, s.started()], [2, []]);
});
