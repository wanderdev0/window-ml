// The live rows' opt-in gate (tests/live.test.js): a plain run never reaches the network, even with the
// credentials a .env would supply, and asking for the live genre is the flag that arms them. What counts as
// asking is pure (shouldArm, scripts/test-live-arm.mjs) and every input it accepts is a row here; the runs
// themselves are child processes, because the gate is read once, at module load, before the .env refill: a row
// that imported the file in-process would see the answer of whichever module instance ran first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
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

/** Run `node <args>` in the repo root with exactly this environment, and what it printed. NODE_TEST_CONTEXT is
 *  dropped: this file runs under `node --test`, whose children carry it, and a child started with it set refuses to
 *  run files at all ("run() is being called recursively"). */
function runNode(args, env) {
    delete env.NODE_TEST_CONTEXT;
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        child.on("close", (code) => resolve({ code, out }));
    });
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
