// mutate-box.test.mjs — the client for mutation runs on the box: what it refuses before a request, what it sends, and how it reads the
// job's log. Synthetic patches in a throwaway git repo and a fake box server only; nothing here reaches a real box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXCLUDED_FILE, OUTCOMES, PARAMS_MAX_BYTES, PATCH_MAX_BYTES, REFUSALS, buildParams, mutantId, mutantLine, normalizeTestFiles, parseExcluded, patchHash, readControlLine, readLog, readMutantLine, readPatch, totalsLine } from "../scripts/mutate-rules.mjs";
import { firstFailingTitle, main, parseArgs } from "../scripts/mutate-box.mjs";
import { SCRIPT_VERSION, versionRefusal } from "../scripts/test-slot.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TMP = () => fs.mkdtempSync(path.join(os.tmpdir(), "mutate-box-"));
// The rows call `main` in this process, which reads the queue's script-version floor: an empty folder has none, whatever this machine's is.
process.env.TEST_SLOT_DIR = TMP();
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const LIST = `scripts/build-web.mjs\n${EXCLUDED_FILE}\n`;
const EXCLUDED = parseExcluded(LIST);
const A = "a".repeat(40), B = "b".repeat(40), KEY = "test-key-not-real";
const sha256 = (s) => createHash("sha256").update(s).digest("hex");

/** A patch for one file, with parts replaced to break it. */
const patchFor = (p, { to = p, minus = p, plus = to, index = `index ${A}..${B} 100644`, extra = [], hunk = ["@@ -1 +1 @@", "-old", "+new"] } = {}) =>
    Buffer.from(`${[`diff --git a/${p} b/${to}`, ...extra, index, `--- a/${minus}`, `+++ b/${plus}`, ...hunk].join("\n")}\n`);

// --- the patch rules ---

test("a patch that changes existing files under src/ and scripts/ is read, with its blob ids", () => {
    const two = Buffer.concat([patchFor("src/a.ts"), patchFor("scripts/b.mjs", { index: `index ${B}..${A} 100755` })]);
    assert.deepEqual(readPatch(two, EXCLUDED), { files: [{ path: "src/a.ts", oldBlob: A, newBlob: B }, { path: "scripts/b.mjs", oldBlob: B, newBlob: A }] });
    // Changed lines that look like headers belong to the hunk, and so does the no-newline note.
    const tricky = patchFor("src/a.ts", { hunk: ["@@ -1,2 +1,2 @@ f()", "--- a/tests/x.js", "+++ b/tests/x.js", " diff --git a/x b/y", "\\ No newline at end of file"] });
    assert.deepEqual(readPatch(tricky, EXCLUDED).files.map((f) => f.path), ["src/a.ts"]);
});

test("every refused patch shape and path gives the job's own word", () => {
    const rows = [
        ["shape", "a rename", patchFor("src/a.ts", { to: "src/b.ts" })],
        // git apply takes the path from these two lines when they differ from the first one.
        ["shape", "another path on the --- line", patchFor("src/a.ts", { minus: "tests/a.test.mjs" })],
        ["shape", "another path on the +++ line", patchFor("src/a.ts", { plus: "tests/a.test.mjs" })],
        ["shape", "rename lines", patchFor("src/a.ts", { extra: ["similarity index 90%", "rename from src/a.ts"] })],
        ["shape", "a mode change", patchFor("src/a.ts", { extra: ["old mode 100644", "new mode 100755"] })],
        ["shape", "a new file", patchFor("src/a.ts", { extra: ["new file mode 100644"] })],
        ["shape", "a new file by its blob", patchFor("src/a.ts", { index: `index ${"0".repeat(40)}..${B} 100644` })],
        ["shape", "a deleted file by its blob", patchFor("src/a.ts", { index: `index ${A}..${"0".repeat(40)} 100644` })],
        ["shape", "a symlink", patchFor("src/a.ts", { index: `index ${A}..${B} 120000` })],
        ["shape", "short blob ids", patchFor("src/a.ts", { index: "index aaaaaaa..bbbbbbb 100644" })],
        ["shape", "a binary patch", Buffer.from(`diff --git a/src/a.ts b/src/a.ts\nindex ${A}..${B} 100644\nGIT binary patch\n`)],
        ["shape", "a NUL byte", patchFor("src/a.ts", { hunk: ["@@ -1 +1 @@", "-old", "+n\0w"] })],
        ["shape", "bytes that are not UTF-8", Buffer.concat([patchFor("src/a.ts", { hunk: ["@@ -1 +1 @@", "-old", "+new"] }).subarray(0, -1), Buffer.from([0xff, 0x0a])])],
        ["shape", "no hunk", patchFor("src/a.ts", { hunk: [] })],
        ["shape", "a hunk shorter than its header", patchFor("src/a.ts", { hunk: ["@@ -1,3 +1,3 @@", "-old", "+new"] })],
        ["shape", "text after the hunk", patchFor("src/a.ts", { hunk: ["@@ -1 +1 @@", "-old", "+new", "+more"] })],
        ["shape", "the same file twice", Buffer.concat([patchFor("src/a.ts"), patchFor("src/a.ts")])],
        ["shape", "a quoted path", patchFor("\"src/a.ts\"")],
        ["shape", "an empty patch", Buffer.alloc(0)],
        ...["tests/a.test.mjs", "tools/x.py", "package.json", "build.mjs", ".github/workflows/tests.yml", "/src/a.ts", "src/../tests/a.js", "src/.hidden/a.ts", "src//a.ts", "source/a.ts"].map((p) => ["path", p, patchFor(p)]),
        ["excluded", "a listed file", patchFor("scripts/build-web.mjs")],
        ["excluded", "the list itself", patchFor(EXCLUDED_FILE)],
        ["excluded", "the list itself, were it not listed", patchFor(EXCLUDED_FILE), []],
    ];
    for (const [word, what, patch, list = EXCLUDED] of rows) assert.deepEqual(readPatch(patch, list), { refused: word }, what);
});

test("the patch bounds, at and past each: 64 KiB, 16 files, 1000 changed lines", () => {
    const many = (n) => Buffer.concat(Array.from({ length: n }, (_, i) => patchFor(`src/f${i}.ts`)));
    assert.equal(readPatch(many(16), EXCLUDED).files.length, 16);
    assert.deepEqual(readPatch(many(17), EXCLUDED), { refused: "shape" });
    const adds = (n) => patchFor("src/a.ts", { hunk: [`@@ -0,0 +1,${n} @@`, ...Array(n).fill("+x")] });
    assert.ok(readPatch(adds(1000), EXCLUDED).files);
    assert.deepEqual(readPatch(adds(1001), EXCLUDED), { refused: "shape" });
    const base = patchFor("src/a.ts").length;
    const sized = (bytes) => patchFor("src/a.ts", { hunk: ["@@ -1 +1 @@", "-old", `+new${"x".repeat(bytes - base)}`] });
    assert.equal(sized(PATCH_MAX_BYTES).length, PATCH_MAX_BYTES);
    assert.ok(readPatch(sized(PATCH_MAX_BYTES), EXCLUDED).files);
    assert.deepEqual(readPatch(sized(PATCH_MAX_BYTES + 1), EXCLUDED), { refused: "shape" });
});

// --- the excluded list ---

test("the committed excluded list is well formed, names itself, and every path on it exists", () => {
    const list = parseExcluded(fs.readFileSync(path.join(ROOT, EXCLUDED_FILE), "utf8"));
    assert.ok(list?.includes(EXCLUDED_FILE));
    for (const p of list) assert.ok(fs.statSync(path.join(ROOT, p)).isFile(), p);
});

test("a malformed list is refused: unsorted, repeated, blank, commented, CRLF, no last newline, not naming itself", () => {
    assert.deepEqual(parseExcluded(LIST), ["scripts/build-web.mjs", EXCLUDED_FILE]);
    for (const bad of ["", "\n", `${EXCLUDED_FILE}\nscripts/build-web.mjs\n`, `${EXCLUDED_FILE}\n${EXCLUDED_FILE}\n`, `\n${LIST}`, `# why\n${LIST}`, LIST.replaceAll("\n", "\r\n"), LIST.slice(0, -1), "scripts/build-web.mjs\n", `../x\n${LIST}`, null]) assert.equal(parseExcluded(bad), null, JSON.stringify(bad));
});

// --- ids and params ---

test("a mutant's id follows the agreed recipe, whatever order or form the test files come in", () => {
    const patch = Buffer.from("diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-old\n+new\n");
    assert.equal(mutantId(COMMIT, ["tests/a.test.mjs", "tests/b.test.mjs"], patch), "2e1f44892a08bad4");
    assert.equal(mutantId(COMMIT, ["b.test.mjs", "tests/a.test.mjs", "tests/b.test.mjs"], patch), "2e1f44892a08bad4");
    assert.notEqual(mutantId(COMMIT, ["tests/a.test.mjs"], patch), "2e1f44892a08bad4");
    assert.deepEqual(normalizeTestFiles(["b.js", "tests/B.js", "a.js", "tests/a.js"]), ["tests/B.js", "tests/a.js", "tests/b.js"]);
});

test("the params are four fields, and a request over 120,000 bytes is refused", () => {
    const patch = patchFor("src/a.ts"), args = { commit: COMMIT, files: ["a.test.mjs"], seconds: 60 };
    assert.deepEqual(buildParams({ ...args, patches: [patch, patch] }).params, { commit: COMMIT, files: "tests/a.test.mjs", patches: `${patch.toString("base64")} ${patch.toString("base64")}`, seconds: 60 });
    const room = PARAMS_MAX_BYTES - Buffer.byteLength(JSON.stringify(buildParams({ ...args, patches: [Buffer.alloc(0)] }).params));
    const fits = Buffer.alloc(Math.floor(room / 4) * 3);
    assert.ok(buildParams({ ...args, patches: [fits] }).params);
    assert.match(buildParams({ ...args, patches: [Buffer.concat([fits, Buffer.alloc(3)])] }).refused, /the limit is 120000, so send fewer per run/);
});

// --- reading the job's log ---

const M = [1, 2, 3].map((n) => ({ id: String(n).repeat(16), patch: String(n).repeat(64) }));
const LIST_LINE = `LIST sha256=${sha256(LIST)}`, GREEN = `CONTROL ${COMMIT} outcome=green first_failed=-`;
const line = (m, outcome, reason = OUTCOMES[outcome].reasons[0], { failed = outcome === "killed" ? 1 : 0, files = failed, tail = outcome === "out-of-memory" ? " peak_mb=900 cap_mb=1024" : "" } = {}) =>
    `MUTANT ${m.id} patch=${m.patch} outcome=${outcome} reason=${reason} failed=${failed} files_failed=${files}${tail}`;
const read = (lines, mutants = M) => readLog(`${lines.join("\n")}\n`, { commit: COMMIT, listHash: sha256(LIST), mutants });
const said = (results) => results.map((r) => (r.outcome === "no-result" ? r.reason : r.outcome));
const log = (...lines) => [LIST_LINE, GREEN, ...lines, `MUTATE DONE mutants=${lines.length}`];

test("each box outcome becomes killed, survived or no result with its own reason; nothing else counts as killed", () => {
    const want = { killed: "killed", survived: "survived", "not-applied": "not-applied", "build-failed": "build", "timed-out": "timeout", "file-failed": "file-failed", "flaky-control": "flaky-control", "runner-stopped": "signal", "out-of-memory": "memory", "not-run": "not-run" };
    assert.deepEqual(Object.keys(OUTCOMES).sort(), Object.keys(want).sort());
    for (const [outcome, { reasons }] of Object.entries(OUTCOMES)) {
        for (const reason of reasons) assert.deepEqual(said(read(log(line(M[0], outcome, reason)), [M[0]])), [want[outcome]], `${outcome} ${reason}`);
    }
    // A stopped runner can carry counts above zero: the outcome decides, not the counts.
    const [r] = read(log(line(M[0], "runner-stopped", "signal", { failed: 4, files: 2 })), [M[0]]);
    assert.deepEqual([r.outcome, r.reason, r.failed, r.filesFailed], ["no-result", "signal", 4, 2]);
    // A failing named test beside a failed file is still killed.
    assert.deepEqual(said(read(log(line(M[0], "killed", "-", { failed: 1, files: 2 })), [M[0]])), ["killed"]);
});

test("the memory fields: only on out-of-memory, and an unmeasured peak is not zero", () => {
    const [r] = read(log(line(M[0], "out-of-memory")), [M[0]]);
    assert.deepEqual(r.memory, { peakMb: 900, capMb: 1024 });
    assert.match(mutantLine(r), / outcome=no-result reason=memory failed=0 files_failed=0 peak_mb=900 cap_mb=1024$/);
    const [u] = read(log(line(M[0], "out-of-memory", "memory", { tail: " peak_mb=- cap_mb=1024" })), [M[0]]);
    assert.equal(u.memory.peakMb, null);
    assert.match(mutantLine(u), / peak_mb=- cap_mb=1024$/);
    for (const outcome of Object.keys(OUTCOMES).filter((o) => o !== "out-of-memory")) assert.equal(readMutantLine(line(M[0], outcome, undefined, { tail: " peak_mb=1 cap_mb=2" })), null, outcome);
    for (const tail of ["", " peak_mb=900", " cap_mb=1024", " peak_mb=x cap_mb=1", " peak_mb=1 cap_mb=-"]) assert.equal(readMutantLine(line(M[0], "out-of-memory", "memory", { tail })), null, tail);
});

test("a line that is not exactly the job's is bad-line, for that mutant alone", () => {
    const ok = line(M[1], "survived");
    const bad = [
        line(M[0], "killed").replace("failed=1", "failed=-1"), line(M[0], "killed").replace(" files_failed=1", ""), line(M[0], "killed").replace("outcome=killed", "outcome=dead"),
        line(M[0], "killed", "timeout"), line(M[0], "timed-out", "-"), `${line(M[0], "killed")} extra=1`, line(M[0], "killed").replace("1".repeat(64), "1".repeat(63)), `MUTANT ${M[0].id}`,
        line(M[0], "killed", "-", { failed: 0, files: 1 }), line(M[0], "survived", "-", { failed: 1 }), line(M[0], "survived", "-", { failed: 1, files: 0 }), line(M[0], "survived", "-", { failed: 0, files: 1 }), line(M[0], "constructor", "-"),
    ];
    for (const l of bad) assert.deepEqual(said(read(log(l, ok), M.slice(0, 2))), ["bad-line", "survived"], l);
    assert.deepEqual(said(read(log(line(M[0], "killed"), line(M[0], "survived")), [M[0]])), ["bad-line"], "printed twice");
});

test("ids and hashes that do not belong together are no result", () => {
    assert.deepEqual(said(read(log(line({ ...M[0], patch: M[2].patch }, "killed")), [M[0]])), ["hash-mismatch"]);
    assert.deepEqual(said(read(log(line({ ...M[0], id: M[2].id }, "killed")), [M[0]])), ["id-mismatch"]);
});

test("the control gates every mutant: failed, no result, out of memory, missing, malformed or for another commit", () => {
    const killed = M.map((m) => line(m, "killed")), withControl = (c) => said(read([LIST_LINE, ...c, ...killed, "MUTATE DONE mutants=3"]));
    const all = (reason) => [reason, reason, reason];
    assert.deepEqual(withControl([GREEN]), ["killed", "killed", "killed"]);
    assert.deepEqual(withControl([`CONTROL ${COMMIT} outcome=failed first_failed=tests/a.test.mjs`]), all("control-failed"));
    assert.deepEqual(withControl([`CONTROL ${COMMIT} outcome=no-result first_failed=-`]), all("control-no-result"));
    assert.deepEqual(withControl([`CONTROL ${COMMIT} outcome=out-of-memory first_failed=- peak_mb=1024 cap_mb=1024`]), all("control-memory"));
    for (const c of [[], [GREEN, GREEN], [GREEN.replace("green", "fine")], [GREEN.replace(COMMIT, A)], [GREEN.replace("first_failed=-", "first_failed=tests/a.js")], [`${GREEN} peak_mb=1 cap_mb=2`], [`CONTROL ${COMMIT} outcome=out-of-memory first_failed=-`]]) assert.deepEqual(withControl(c), all("control-missing"), JSON.stringify(c));
    assert.deepEqual(readControlLine(`CONTROL ${COMMIT} outcome=out-of-memory first_failed=- peak_mb=- cap_mb=1024`, COMMIT).memory, { peakMb: null, capMb: 1024 });
});

test("a refused run, another list, or a cut-short log never leaves a mutant killed or survived without its line", () => {
    for (const word of REFUSALS) assert.deepEqual(said(read([`MUTATE REFUSED reason=${word}`, "MUTATE DONE mutants=0"])), Array(3).fill("precheck-refused"), word);
    const killed = M.map((m) => line(m, "killed"));
    for (const l of [[], [`LIST sha256=${sha256("other")}`], [LIST_LINE, LIST_LINE]]) assert.deepEqual(said(read([...l, GREEN, ...killed, "MUTATE DONE mutants=3"])), Array(3).fill("list-mismatch"));
    assert.deepEqual(said(read([LIST_LINE, GREEN, killed[0]])), ["killed", "missing-done", "missing-done"]);
    assert.deepEqual(said(read([LIST_LINE, GREEN, killed[0], "MUTATE DONE mutants=3"])), ["killed", "count-mismatch", "count-mismatch"]);
    assert.deepEqual(said(read(log(killed[0]))), ["killed", "count-mismatch", "count-mismatch"]);
    assert.deepEqual(said(read([])), Array(3).fill("list-mismatch"));
});

test("test output cannot pass for the job's lines: it carries the job's prefix, and only whole lines are read", () => {
    const forged = [`| ${line(M[0], "killed")}`, `| x ${line(M[0], "killed")}`, "| MUTATE DONE mutants=1", `| ${GREEN}`];
    assert.deepEqual(said(read([LIST_LINE, GREEN, ...forged, line(M[0], "survived"), "MUTATE DONE mutants=1"], [M[0]])), ["survived"]);
    assert.deepEqual(said(read([LIST_LINE, GREEN, ...forged], [M[0]])), ["missing-done"]);
});

test("the totals line counts each outcome and says when the job stopped early", () => {
    const results = read(log(line(M[0], "killed"), line(M[1], "survived"), line(M[2], "timed-out")));
    assert.equal(totalsLine(results, COMMIT, false), `mutants=3 killed=1 survived=1 no-result=1 partial=no commit=${COMMIT}`);
    assert.match(totalsLine(results, COMMIT, true), / partial=yes /);
});

test("the first failing title is read from that mutant's own output", () => {
    const text = ["CONTROL x", "| ✖ earlier (1ms)", line(M[0], "killed"), "| ✔ fine (2ms)", "| ✖ failing tests:", "|   ✖ the gate holds (3.5ms)", line(M[1], "killed"), line(M[2], "killed")].join("\n");
    assert.deepEqual(M.map((m) => firstFailingTitle(text, m.id)), ["earlier", "the gate holds", null]);
});

// --- the command, on a fake box ---

/** This repo's own test table and every script it imports, as `[path, text]`. */
function testTable(rel = "scripts/test-genres.mjs", seen = new Map()) {
    if (seen.has(rel)) return seen;
    const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
    seen.set(rel, text);
    for (const m of text.matchAll(/^(?:import|export)\b[^;]*?from "(\.[^"]+)";/gm)) testTable(path.posix.join(path.posix.dirname(rel), m[1]), seen);
    return seen;
}

/** A throwaway repo with a source file, the list, two test files and this repo's own test table, and the injected git facts of a pushed commit. */
function repo() {
    const cwd = TMP(), git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.hooksPath=/dev/null", ...a], { cwd, encoding: "utf8" });
    git("init", "-q");
    for (const [f, text] of [["src/a.ts", "one\ntwo\n"], ["scripts/build-web.mjs", "x\n"], [EXCLUDED_FILE, LIST], ["tests/a.test.mjs", ""], ["tests/live.test.js", ""], ["tests/e2e/a.test.mjs", ""], ...testTable()]) { fs.mkdirSync(path.join(cwd, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), text); }
    git("add", "."); git("commit", "-qm", "base");
    const commit = git("rev-parse", "HEAD").trim(), dir = TMP();
    const make = (name, f, text) => {
        const at = path.join(cwd, f), was = fs.readFileSync(at);
        fs.writeFileSync(at, text);
        const file = path.join(dir, name);
        fs.writeFileSync(file, git("diff", "--full-index"));
        fs.writeFileSync(at, was);
        return file;
    };
    const deps = { cwd, from: cwd, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git", remoteHeads: () => [commit] };
    return { cwd, commit, make, deps, git };
}

/** A box that answers the queue, enqueue, status, log and stop calls; `over` replaces any of them. */
async function fakeBox(over = {}) {
    const requests = [];
    let runId = null;
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
            const kind = req.url.startsWith("/queues/") ? "queue" : req.url.endsWith("/enqueue") ? "enqueue" : req.url.endsWith("/stop") ? "stop" : req.url.endsWith("/log/download") ? "log" : "status";
            requests.push({ kind, url: req.url, auth: req.headers.authorization, body });
            if (kind === "enqueue") runId = JSON.parse(body).dagRunId;
            const reply = over[kind]?.(JSON.parse(body || "null")) ?? { queue: { queuedCount: 0, runningCount: 0, maxConcurrency: 1 }, enqueue: { dagRunId: runId }, stop: {}, log: "", status: { dagRunDetails: { statusLabel: "succeeded" } } }[kind];
            res.statusCode = reply.httpStatus ?? 200;
            res.end(typeof reply === "string" ? reply : JSON.stringify(reply));
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const configDir = TMP();
    fs.writeFileSync(path.join(configDir, "url"), `http://127.0.0.1:${server.address().port}\n`);
    fs.writeFileSync(path.join(configDir, "laptop_key"), `${KEY}\n`);
    return { requests, configDir, port: server.address().port, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

/** Run the command with everything injected; returns its exit code, its lines and the log folder. */
async function run(argv, r, box, runDeps = {}) {
    const out = [], err = [], logDir = TMP();
    const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), prepareDeps: r.deps, runDeps: { configDir: box?.configDir ?? TMP(), logDir, pollMs: 1, queueRecheckMs: 1, sleep: () => new Promise((f) => setImmediate(f)), ...runDeps } });
    return { code, out, err, logDir };
}
/** The job's log for the request it was sent: the given outcome per patch, in order. */
const answer = (commit, outcomes) => (sent) => {
    const { files, patches } = JSON.parse(sent.params);
    const ms = patches.split(" ").map((p) => { const b = Buffer.from(p, "base64"); return { id: mutantId(commit, files.split(" "), b), patch: patchHash(b) }; });
    return [LIST_LINE, `CONTROL ${commit} outcome=green first_failed=-`, ...ms.map((m, i) => `| ✖ secret title ${i} (1ms)\n${line(m, outcomes[i])}`), `MUTATE DONE mutants=${ms.length}`, ""].join("\n");
};

test("a run sends one job with the exact patches and prints one line per mutant, exit 0; the raw log stays in 0600 files", async () => {
    const r = repo(), p1 = r.make("one.patch", "src/a.ts", "ONE\ntwo\n"), p2 = r.make("two.patch", "src/a.ts", "one\nTWO\n");
    let sent = null;
    const box = await fakeBox({ enqueue: (b) => { sent = b; }, log: () => answer(r.commit, ["killed", "survived"])(sent) });
    try {
        const got = await run(["--commit", r.commit, "--tests", "a.test.mjs", "--patch", p1, "--patch", p2, "--seconds", "30"], r, box);
        const hashes = [p1, p2].map((p) => patchHash(fs.readFileSync(p)));
        assert.equal(got.code, 0, got.err.join("\n"));
        assert.deepEqual(got.out.map((l) => l.replace(/^mutant [0-9a-f]{16}/, "mutant ID")), [`mutant ID patch=${hashes[0]} outcome=killed reason=- failed=1 files_failed=1`, `mutant ID patch=${hashes[1]} outcome=survived reason=- failed=0 files_failed=0`, `mutants=2 killed=1 survived=1 no-result=0 partial=no commit=${r.commit}`]);
        assert.deepEqual(box.requests.map((q) => [q.kind, q.auth]), ["queue", "enqueue", "status", "log"].map((k) => [k, `Bearer ${KEY}`]));
        assert.deepEqual([box.requests[0].url, box.requests[1].url], ["/queues/mutate", "/dags/mutate/enqueue"]);
        assert.deepEqual(JSON.parse(sent.params), { commit: r.commit, files: "tests/a.test.mjs", patches: [p1, p2].map((p) => fs.readFileSync(p).toString("base64")).join(" "), seconds: 30 });
        const printed = [...got.out, ...got.err].join("\n");
        for (const secret of [KEY, "127.0.0.1", "secret title", "+ONE"]) assert.ok(!printed.includes(secret), `printed ${secret}`);
        // The port as a number of its own: the hashes and the record's name can hold its digits by chance.
        assert.doesNotMatch(printed, new RegExp(`(?<![0-9a-f])${box.port}(?![0-9a-f])`));
        const files = fs.readdirSync(got.logDir);
        assert.deepEqual(files.map((f) => path.extname(f)).sort(), [".json", ".log"]);
        for (const f of files) assert.equal(fs.statSync(path.join(got.logDir, f)).mode & 0o777, 0o600, f);
        const record = JSON.parse(fs.readFileSync(path.join(got.logDir, files.find((f) => f.endsWith(".json"))), "utf8"));
        assert.deepEqual(record.results.map((x) => x.firstFailing), ["secret title 0", null]);
    } finally { await box.close(); }
});

test("a job that stopped early is partial: exit code 4, a mutant not run, or a log cut before MUTATE DONE", async () => {
    const r = repo(), p = r.make("one.patch", "src/a.ts", "ONE\ntwo\n");
    for (const [outcome, error, partial, code, cut] of [["killed", "exit status 4\nlog text", "yes", 0], ["not-run", "exit status 1", "yes", 1], ["timed-out", undefined, "no", 1], ["killed", "exit status 1", "yes", 1, "| "]]) {
        let sent = null;
        const box = await fakeBox({ enqueue: (b) => { sent = b; }, log: () => answer(r.commit, [outcome])(sent).split(cut)[0], status: () => ({ dagRunDetails: { statusLabel: error ? "failed" : "succeeded", nodes: [{ error }] } }) });
        try {
            const got = await run(["--commit", r.commit, "--tests", "a.test.mjs", "--patch", p], r, box);
            assert.match(got.out.at(-1), new RegExp(` partial=${partial} `), outcome);
            assert.equal(got.code, code, outcome);
        } finally { await box.close(); }
    }
});

test("refused before any request: bad arguments, files, patches and checkout exit 2, an unpushed commit 77", async () => {
    const r = repo(), good = r.make("one.patch", "src/a.ts", "ONE\ntwo\n"), listed = r.make("two.patch", "scripts/build-web.mjs", "y\n");
    const stale = path.join(TMP(), "stale.patch"), text = path.join(TMP(), "text.patch"), untracked = path.join(TMP(), "gone.patch");
    fs.writeFileSync(stale, patchFor("src/a.ts")); fs.writeFileSync(text, "hello\n"); fs.writeFileSync(untracked, patchFor("src/gone.ts"));
    const args = (over = {}) => Object.entries({ "--commit": r.commit, "--tests": "a.test.mjs", "--patch": good, ...over }).flatMap(([k, v]) => (v === null ? [] : [k, v]));
    const box = await fakeBox();
    try {
        const rows = [
            [[], 2, /usage/], [args({ "--tests": null }), 2, /usage/], [args({ "--patch": null }), 2, /usage/], [[...args(), "--force", "x"], 2, /usage/], [[...args(), "--seconds"], 2, /usage/], [[...args(), "--commit", r.commit], 2, /usage/],
            [args({ "--commit": r.commit.slice(0, 12) }), 2, /full 40-character/], [args({ "--commit": A }), 2, /checked-out HEAD/],
            [args({ "--seconds": "9" }), 2, /10 to 600/], [args({ "--seconds": "601" }), 2, /10 to 600/], [args({ "--seconds": "1e2" }), 2, /10 to 600/],
            [args({ "--tests": "nope.test.mjs" }), 2, /not a test file/], [args({ "--tests": "tests/e2e/a.test.mjs" }), 2, /not a test file/], [args({ "--tests": "live.test.js" }), 2, /never runs in a mutation job/], [args({ "--tests": Array.from({ length: 101 }, (_, i) => `${i}.js`).join(" ") }), 2, /at most 100/],
            [args({ "--patch": path.join(r.cwd, "none.patch") }), 2, /cannot read the patch none\.patch/], [args({ "--patch": text }), 2, /\(shape\)/], [args({ "--patch": listed }), 2, /\(excluded\)/],
            [args({ "--patch": untracked }), 2, /\(path\)/], [args({ "--patch": stale }), 2, /\(blob\)/], [[...args(), "--patch", good], 2, /patch 2 \(one\.patch\) is the same as patch 1 \(one\.patch\)/],
        ];
        for (const [argv, code, why] of rows) {
            const got = await run(argv, r, box);
            assert.deepEqual([got.code, got.out], [code, []], String(why));
            assert.match(got.err.join("\n"), why);
        }
        const unpushed = await run(args(), { ...r, deps: { ...r.deps, remoteHeads: () => [A], isAncestor: () => false } }, box);
        assert.deepEqual([unpushed.code, unpushed.out], [77, []]);
        assert.match(unpushed.err.join("\n"), /not reachable from a pushed branch/);
        const unread = await run(args(), { ...r, deps: { ...r.deps, remoteHeads: () => null } }, box);
        assert.deepEqual([unread.code, unread.out], [77, []]);
        assert.match(unread.err.join("\n"), /cannot read pushed branch heads/);
        fs.writeFileSync(path.join(r.cwd, "src/a.ts"), "dirty\n");
        const dirty = await run(args(), r, box);
        assert.equal(dirty.code, 2);
        assert.match(dirty.err.join("\n"), /dirty/);
        assert.deepEqual(box.requests, [], "nothing was sent");
    } finally { await box.close(); }
});

test("no patch is sent from a checkout whose testslot.box is never", async () => {
    // guards: scripts/mutate-box.mjs prepare (boxMark)
    const r = repo(), good = r.make("one.patch", "src/a.ts", "ONE\ntwo\n"), box = await fakeBox();
    try {
        r.git("config", "testslot.box", "never");
        const got = await run(["--commit", r.commit, "--tests", "a.test.mjs", "--patch", good], { ...r, deps: { ...r.deps, from: path.dirname(good) } }, box);
        assert.deepEqual([got.code, got.out], [2, []]);
        assert.match(got.err.join("\n"), /testslot\.box is never in this worktree, so nothing is sent from it to the box/);
        assert.deepEqual(box.requests, []);
    } finally { await box.close(); }
});

test("no patch is sent when the run is started from a marked worktree, or the patch lies in one, through another clone's copy", async () => {
    // guards: scripts/mutate-box.mjs prepare (from, the patch's folder)
    const r = repo(), marked = repo(), good = r.make("one.patch", "src/a.ts", "ONE\ntwo\n"), box = await fakeBox();
    marked.git("config", "testslot.box", "never");
    const inside = path.join(marked.cwd, "tests", "one.patch"), link = path.join(TMP(), "link.patch");
    fs.copyFileSync(good, inside); fs.symlinkSync(inside, link);
    try {
        for (const [from, patch] of [[marked.cwd, good], [path.join(marked.cwd, "tests"), good], [r.cwd, inside], [r.cwd, link]]) {
            const got = await run(["--commit", r.commit, "--tests", "a.test.mjs", "--patch", patch], { ...r, deps: { ...r.deps, from } }, box);
            assert.deepEqual([got.code, got.out], [2, []], `${from} ${patch}`);
            assert.match(got.err.join("\n"), /testslot\.box is never in this worktree, so nothing is sent from it to the box/);
        }
        assert.deepEqual(box.requests, []);
    } finally { await box.close(); }
});

test("the script started in a marked worktree refuses, with nothing told to it about where it was started", () => {
    // guards: scripts/mutate-box.mjs prepare (the default of from). A row that fails still sends nothing: the test name is in no table.
    const marked = repo(), script = path.join(ROOT, "scripts", "mutate-box.mjs");
    marked.git("config", "testslot.box", "never");
    const r = spawnSync(process.execPath, [script, "--commit", marked.commit, "--tests", "no-such-file.test.mjs", "--patch", marked.make("one.patch", "src/a.ts", "ONE\ntwo\n")], { cwd: marked.cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: TMP() } });
    assert.deepEqual([r.status, r.stdout], [2, ""]);
    assert.match(r.stderr, /testslot\.box is never in this worktree, so nothing is sent from it to the box/);
});

test("a copy below the queue's version floor sends nothing", (t) => {
    // guards: scripts/mutate-box.mjs prepare (floorRefusal). The test name is in no table, so a row that fails still sends nothing.
    const r = repo(), slot = TMP(), floor = SCRIPT_VERSION + 1;
    // The script refuses by the setting of the checkout it lies in first: a copy in the sample repository has none, whatever this one says.
    for (const f of ["scripts", "tests/e2e/bench/memory-budget.mjs"]) fs.cpSync(path.join(ROOT, f), path.join(r.cwd, f), { recursive: true });
    t.after(() => fs.rmSync(slot, { recursive: true, force: true }));
    const args = ["--commit", r.commit, "--tests", "no-such-file.test.mjs", "--patch", r.make("one.patch", "src/a.ts", "ONE\ntwo\n")];
    const at = (v) => { fs.writeFileSync(path.join(slot, "script-version"), `${v}\n`); return spawnSync(process.execPath, [path.join(r.cwd, "scripts", "mutate-box.mjs"), ...args], { cwd: r.cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, HOME: TMP(), TEST_SLOT_DIR: slot } }); };
    const old = at(floor);
    assert.deepEqual([old.status, old.stdout], [2, ""]);
    assert.ok(old.stderr.includes(versionRefusal(floor)), old.stderr);
    assert.ok(!at(SCRIPT_VERSION).stderr.includes("floor"), "at the floor another check answers");
});

test("a commit without a well-formed excluded list is refused, exit 2", async () => {
    for (const list of [null, "b\na\n"]) {
        const r = repo();
        if (list === null) fs.rmSync(path.join(r.cwd, EXCLUDED_FILE)); else fs.writeFileSync(path.join(r.cwd, EXCLUDED_FILE), list);
        r.git("commit", "-qam", "list");
        const commit = r.git("rev-parse", "HEAD").trim(), p = r.make("one.patch", "src/a.ts", "ONE\ntwo\n");
        const got = await run(["--commit", commit, "--tests", "a.test.mjs", "--patch", p], { ...r, deps: { ...r.deps, remoteHeads: () => [commit] } }, null);
        assert.equal(got.code, 2);
        assert.match(got.err.join("\n"), /mutation-excluded\.txt is missing or malformed/);
    }
});

test("a box that is busy, down, refuses or is interrupted gives no result with its reason, once, and never a laptop run", async () => {
    const r = repo(), p = r.make("one.patch", "src/a.ts", "ONE\ntwo\n"), argv = ["--commit", r.commit, "--tests", "a.test.mjs", "--patch", p];
    const counts = (queuedCount, runningCount) => ({ queuedCount, runningCount, maxConcurrency: 1 });
    const rows = [
        ["box-busy", "a run in the slot", { queue: () => counts(0, 1) }, 0], ["box-busy", "a queue that stays above zero", { queue: () => counts(1, 0) }, 0],
        ["box-unavailable", "a queue that answers an error", { queue: () => ({ httpStatus: 500 }) }, 0], ["box-unavailable", "a queue reply without counts", { queue: () => ({}) }, 0],
        ["box-unavailable", "an enqueue that answers an error", { enqueue: () => ({ httpStatus: 500 }) }, 1], ["precheck-refused", "params the box refuses", { enqueue: () => ({ httpStatus: 400 }) }, 1],
        ["box-unavailable", "an unknown state", { status: () => ({}) }, 1], ["box-unavailable", "a log that cannot be read", { log: () => ({ httpStatus: 500 }) }, 1],
    ];
    for (const [reason, what, over, enqueued] of rows) {
        const box = await fakeBox(over);
        try {
            const got = await run(argv, r, box);
            assert.equal(got.code, 1, what);
            assert.match(got.out[0], new RegExp(` outcome=no-result reason=${reason} `), what);
            assert.equal(got.out.length, 2, what);
            assert.equal(box.requests.filter((q) => q.kind === "enqueue").length, enqueued, `${what}: enqueued`);
        } finally { await box.close(); }
    }
    const down = await run(argv, r, null);
    assert.match(down.out[0], / reason=box-unavailable /, "no config");
    const ac = new AbortController();
    const box = await fakeBox({ status: () => { ac.abort(); return { dagRunDetails: { statusLabel: "running" } }; } });
    try {
        const got = await run(argv, r, box, { signal: ac.signal });
        assert.match(got.out[0], / reason=stopped /);
        const [enqueue, stops] = ["enqueue", "stop"].map((k) => box.requests.filter((q) => q.kind === k));
        assert.deepEqual(stops.map((q) => q.url), [`/dag-runs/mutate/${JSON.parse(enqueue[0].body).dagRunId}/stop`], "only its own run is stopped, once");
    } finally { await box.close(); }
});

test("a result that cannot be saved is box-error, not a verdict", async () => {
    const r = repo(), p = r.make("one.patch", "src/a.ts", "ONE\ntwo\n"), blocked = path.join(TMP(), "file");
    fs.writeFileSync(blocked, "");
    let sent = null;
    const box = await fakeBox({ enqueue: (b) => { sent = b; }, log: () => answer(r.commit, ["killed"])(sent) });
    try {
        const got = await run(["--commit", r.commit, "--tests", "a.test.mjs", "--patch", p], r, box, { logDir: path.join(blocked, "logs") });
        assert.deepEqual([got.code, / reason=box-error /.test(got.out[0])], [1, true]);
    } finally { await box.close(); }
});

test("the seconds default to 120 and are kept when given", () => {
    const base = ["--commit", COMMIT, "--tests", "a.js tests/b.js", "--patch", "x"];
    assert.deepEqual(parseArgs(base), { commit: COMMIT, tests: ["a.js", "tests/b.js"], patches: ["x"], seconds: 120 });
    assert.deepEqual([10, 600].map((s) => parseArgs([...base, "--seconds", String(s)]).seconds), [10, 600]);
});
