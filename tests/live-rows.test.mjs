// The live rows' opt-in gate (tests/live.test.js): a plain run never reaches the network, even with the
// credentials a .env would supply, and asking for the live genre is the flag that arms them. What counts as
// asking is pure (shouldArm, scripts/test-live-arm.mjs) and every input it accepts is a row here; the runs
// themselves are child processes, because the gate is read once, at module load, before the .env refill: a row
// that imported the file in-process would see the answer of whichever module instance ran first. The call site
// is a child too (TEST_LIVE_ARM_REPORT): a runner that asks the right question and ignores the answer passes
// everything pure and still arms every plain run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { askedFrom, shouldArm } from "../scripts/test-live-arm.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** A local server shaped like OpenWebUI enough for the four credential-only rows; it counts every request. */
async function fakeOpenWebUI() {
    const hits = [];
    const server = http.createServer((req, res) => {
        hits.push(req.url);
        const body = req.url === "/api/models" ? { data: [{ id: "fake" }] }
            : req.url === "/ollama/api/ps" ? { models: [] }
            : req.url === "/ollama/api/tags" ? { models: [{ name: "fake" }] }
            : req.url === "/ollama/api/show" ? { capabilities: ["completion"] }
            : {};
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}`;
    return {
        url, hits,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
    };
}

/** Run `node <args>` in `cwd` (the repo root unless named) with exactly this environment, and what it printed.
 *  NODE_TEST_CONTEXT is dropped: this file runs under `node --test`, whose children carry it, and a child started
 *  with it set refuses to run files at all ("run() is being called recursively"). */
function runNode(args, env, cwd = ROOT) {
    delete env.NODE_TEST_CONTEXT;
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        child.on("close", (code) => resolve({ code, out }));
    });
}

/** What test.mjs DECIDED for one argv: the one line it prints under TEST_LIVE_ARM_REPORT=1 and exits 0 on, before it
 *  runs anything. The flag is put in the child's process environment here, the only place test.mjs reads it. */
async function armReport(argv) {
    const env = { ...process.env, TEST_SLOT: "off", TEST_LIVE_ARM_REPORT: "1" };
    delete env.LIVE;
    const r = await runNode(["scripts/test.mjs", ...argv], env);
    assert.equal(r.code, 0, r.out);
    const m = r.out.match(/^test\.mjs: (ARMED|not armed) for (.*)$/m);
    assert.ok(m, `test.mjs printed no arm report: ${r.out}`);
    return { armed: m[1] === "ARMED", argv: m[2] };
}

/** `node --test tests/live.test.js` with the parent's environment, one run of it per call. */
function runLive(overrides) {
    const env = { ...process.env, ...overrides };
    for (const [k, v] of Object.entries(overrides)) if (v === undefined) delete env[k];
    return runNode(["--test", "tests/live.test.js"], env);
}

// THE DECISION ITSELF, ENUMERATED: a full run (no genres) is not an ask whatever its file list contains, a genre
// list is an ask only when `live` is in it, and --files is an ask only when it names the file. A runner that armed
// on every run, or on any non-empty argument, dies on one of these rows.
const ASKS = [
    [{}, false],
    [{ genres: [] }, false],
    [{ genres: ["core"] }, false],
    [{ genres: ["core", "panel"] }, false],
    [{ genres: ["live"] }, true],
    [{ genres: ["core", "live"] }, true],
    [{ files: [] }, false],
    [{ files: ["background.test.js"] }, false],
    [{ files: ["background.test.js", "live.test.js"] }, true],
];
for (const [asked, want] of ASKS)
    test(`shouldArm(${JSON.stringify(asked)}) is ${want}`, () => assert.equal(shouldArm(asked), want));

// AND THE ARGV MAPPING IS PINNED, `[]` above all: what test.mjs passes to shouldArm is askedFrom's answer, so the
// equivalent of a runner that handed the FULL file list to `files` (which would arm every `npm test`) is a row here.
const ARGV = [
    [[], false],
    [["core"], false],
    [["core", "panel"], false],
    [["live"], true],
    [["core", "live"], true],
    [["--jobs", "4"], false],
    [["--jobs", "4", "live"], true],
    [["--files", "tests/background.test.js"], false],
    [["--files", "tests/live.test.js"], true],
    [["--files", "tests/background.test.js", "tests/live.test.js"], true],
    [["--files"], false],
];
for (const [argv, want] of ARGV)
    test(`shouldArm(askedFrom(${JSON.stringify(argv)})) is ${want}`, () => assert.equal(shouldArm(askedFrom(argv)), want));

// AND THE CALL SITE IS PINNED FOR BOTH ANSWERS: every row above passes a runner that asks `armLive` the right question
// and then IGNORES the answer the other way — `armLive(["live"])`, or `armLive(["--files", ...ALL])`, arms every plain
// `npm test` while all 27 pure rows stay green. So the runner itself is the child here, over argv shapes that must and
// must not arm. An UNARMED decision has no effect visible to a child (nothing is fetched either way), which is why
// test.mjs reads TEST_LIVE_ARM_REPORT, prints the decision, and exits 0.
const CALL_SITES = [
    [[], false],
    [["core"], false],
    [["--files", "tests/background.test.js"], false],
    [["live"], true],
    [["--files", "tests/live.test.js"], true],
];
for (const [argv, armed] of CALL_SITES)
    test(`test.mjs ${armed ? "arms" : "does not arm"} for ${JSON.stringify(argv)}`, async () => {
        const r = await armReport(argv);
        assert.equal(r.armed, armed, `test.mjs: ${armed ? "ARMED" : "not armed"} expected for ${JSON.stringify(argv)}`);
        assert.equal(r.argv, JSON.stringify(argv));
    });

// THE REPORT FLAG IS THE PROCESS ENVIRONMENT'S ALONE. A value a FILE could set would turn a plain `npm test` into an
// exit-0 no-op that ran nothing, so test.mjs must never load a .env (it computes ROOT from its own path, and a checkout
// does carry one), and a .env in the directory it was started from must change nothing. The live rows below it are what
// the child would run: armed, they reach the fake server, which is proof the runner really ran and did not report.
test("a .env carrying TEST_LIVE_ARM_REPORT=1 does not turn the runner into a no-op", { timeout: 60_000 }, async () => {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, "scripts/test.mjs"), "utf8"), /loadDotEnv|dotenv/,
        "test.mjs must not load a .env: TEST_LIVE_ARM_REPORT is its process environment's alone");
    const fake = await fakeOpenWebUI();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-arm-dotenv-"));
    fs.writeFileSync(path.join(dir, ".env"), "TEST_LIVE_ARM_REPORT=1\n");
    try {
        const env = { ...process.env, TEST_SLOT: "off", OPENWEBUI_URL: fake.url, OPENWEBUI_KEY: "sk-fake", OPENWEBUI_MODEL: "" };
        for (const k of ["TEST_LIVE_ARM_REPORT", "LIVE"]) delete env[k];
        const r = await runNode([path.join(ROOT, "scripts/test.mjs"), "--files", "tests/live.test.js"], env, dir);
        assert.equal(r.code, 0, r.out);
        assert.doesNotMatch(r.out, /^test\.mjs: (ARMED|not armed) for/m, "the runner reported and exited on a flag from a file");
        assert.ok(fake.hits.includes("/api/models"), `the run really happened: ${JSON.stringify(fake.hits)}`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        await fake.close();
    }
});

// THE FLAG IS LIVE=1, NOT THE PRESENCE OF CREDENTIALS. A machine with a .env has OPENWEBUI_URL and OPENWEBUI_KEY in
// the child's environment before the file loads, exactly as these rows pass them; without LIVE=1 every row skips and
// nothing is fetched. The empty MODEL blocks the one key a .env would also supply, so the chat rows skip identically
// on a machine with one and on CI.
test("a full run with credentials but no LIVE=1 skips every live row and makes no request", { timeout: 60_000 }, async () => {
    const fake = await fakeOpenWebUI();
    try {
        const r = await runLive({ LIVE: undefined, OPENWEBUI_URL: fake.url, OPENWEBUI_KEY: "sk-fake", OPENWEBUI_MODEL: "" });
        assert.equal(r.code, 0, r.out);
        assert.deepEqual(fake.hits, [], "no row may reach the server without LIVE=1");
        assert.match(r.out, /the live rows are opt-in: npm run test:live \(LIVE=1\)/);
    } finally { await fake.close(); }
});

// AND THE ONE THING THAT ARMS THEM DOES: LIVE=1 with the same credentials runs the rows and reaches the server.
test("LIVE=1 arms the rows: the run reaches the server", { timeout: 60_000 }, async () => {
    const fake = await fakeOpenWebUI();
    try {
        const r = await runLive({ LIVE: "1", OPENWEBUI_URL: fake.url, OPENWEBUI_KEY: "sk-fake", OPENWEBUI_MODEL: "" });
        assert.equal(r.code, 0, r.out);
        assert.ok(fake.hits.length >= 1, "the credential-only rows ran");
        assert.ok(fake.hits.includes("/api/models"), `the model list was fetched: ${JSON.stringify(fake.hits)}`);
    } finally { await fake.close(); }
});

// AND THE FLAG IS EXACTLY "1": a value that merely looks true ("0", "false", the empty string) is not the flag,
// and a run with credentials under any of them skips every row and fetches nothing.
for (const live of ["0", "false", ""])
    test(`LIVE=${JSON.stringify(live)} with credentials does not arm the rows`, { timeout: 60_000 }, async () => {
        const fake = await fakeOpenWebUI();
        try {
            const r = await runLive({ LIVE: live, OPENWEBUI_URL: fake.url, OPENWEBUI_KEY: "sk-fake", OPENWEBUI_MODEL: "" });
            assert.equal(r.code, 0, r.out);
            assert.deepEqual(fake.hits, [], `no row may reach the server under LIVE=${JSON.stringify(live)}`);
        } finally { await fake.close(); }
    });

// THE GENRE PATH ARMS IT TOO: `node scripts/test.mjs live` (what `npm run test:live` runs) exports LIVE=1 to the
// child runner it starts, so the rows reach the fake server instead of skipping behind it.
test("the live genre through test.mjs arms the rows", { timeout: 60_000 }, async () => {
    const fake = await fakeOpenWebUI();
    try {
        const env = { ...process.env, OPENWEBUI_URL: fake.url, OPENWEBUI_KEY: "sk-fake", OPENWEBUI_MODEL: "", TEST_SLOT: "off" };
        delete env.LIVE;
        const r = await runNode(["scripts/test.mjs", "live"], env);
        assert.equal(r.code, 0, r.out);
        assert.ok(fake.hits.includes("/api/models"), `the model list was fetched: ${JSON.stringify(fake.hits)}`);
    } finally { await fake.close(); }
});

// ASKING FOR THE FILE THROUGH THE RUNNER IS THE SAME FLAG, and the only thing that sets it in practice: `--files
// tests/live.test.js` (what `npm run test:live` is for the genre) exports LIVE=1 to the child it starts. The child
// runner is told not to queue: it is inside this run's slot already, and waiting for a second one would deadlock.
test("naming live.test.js in test.mjs's --files arms the rows", { timeout: 60_000 }, async () => {
    const fake = await fakeOpenWebUI();
    try {
        const env = { ...process.env, OPENWEBUI_URL: fake.url, OPENWEBUI_KEY: "sk-fake", OPENWEBUI_MODEL: "", TEST_SLOT: "off" };
        delete env.LIVE;
        delete env.NODE_TEST_CONTEXT;
        const r = await runNode(["scripts/test.mjs", "--files", "tests/live.test.js"], env);
        assert.equal(r.code, 0, r.out);
        assert.ok(fake.hits.includes("/api/models"), `the model list was fetched: ${JSON.stringify(fake.hits)}`);
    } finally { await fake.close(); }
});
