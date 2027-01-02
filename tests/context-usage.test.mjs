// context-usage.test.mjs — scripts/context-usage.mjs: a session's context size read from the tail of its transcript.
//
// Every transcript here is written by the test into a temp folder; no real transcript is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, statSync, realpathSync, writeFileSync, mkdirSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const mod = await import("../scripts/context-usage.mjs");
const SCRIPT = new URL("../scripts/context-usage.mjs", import.meta.url).pathname;

// --- context-usage: reading a session's context size from its transcript ---

/** The sample transcripts are dated relative to the run: the script counts only the last 14 days, so a fixed date expires. */
const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = new Date(Date.parse(TODAY) - 86400_000).toISOString().slice(0, 10);

/** One assistant line with the given usage. */
function line(input, read, create, extra = {}) {
    return JSON.stringify({
        type: "assistant", isSidechain: false, timestamp: `${YESTERDAY}T07:49:56.000Z`,
        message: { model: "claude-test-1", role: "assistant", usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: create, output_tokens: 7 } },
        ...extra,
    });
}

/** A temp config dir holding one project folder with the given {id: lines[]} transcripts; returns paths. */
function fixture(files) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ctxuse-")));
    const cwd = join(root, "work", "proj");
    mkdirSync(cwd, { recursive: true });
    const dir = join(root, "cfg", "projects", mod.projectSlug(cwd));
    mkdirSync(dir, { recursive: true });
    let t = 1_700_000_000;
    for (const [id, lines] of Object.entries(files)) {
        const f = join(dir, `${id}.jsonl`);
        writeFileSync(f, lines.join("\n") + "\n");
        utimesSync(f, t, t);
        t += 100;
    }
    return { root, cwd, dir, cfg: join(root, "cfg") };
}

/** Run the script as a child in the fixture's cwd. */
function cli(fx, args, env = {}) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: fx.cwd, encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: fx.cfg, CLAUDE_CONTEXT_LIMIT: "", ...env } });
}

test("the last non-sidechain assistant line wins, the sum of the three input fields", () => {
    const text = [line(1, 100, 10), line(2, 5000, 300), JSON.stringify({ type: "user", message: { content: "x" } })].join("\n");
    const u = mod.lastUsage(text);
    assert.equal(u.tokens, 5302);
    assert.equal(u.output_tokens, 7);
    assert.equal(u.model, "claude-test-1");
});

test("sidechain lines are skipped", () => {
    const text = [line(1, 100, 10), line(9, 90000, 0, { isSidechain: true })].join("\n");
    assert.equal(mod.lastUsage(text).tokens, 111);
});

test("a truncated first line of a tail and a malformed line are ignored", () => {
    const text = ['tokens":1,"usage":{"input_tokens":99999}}', line(1, 20, 0), "{not json \"usage\"", ""].join("\n");
    assert.equal(mod.lastUsage(text).tokens, 21);
});

test("readTail drops the partial first line and a widening read finds a usage line far back", () => {
    const fx = fixture({ aaaaaaaa: [line(1, 41, 0), ...Array.from({ length: 30 }, () => JSON.stringify({ type: "user", pad: "x".repeat(200000) }))] });
    try {
        const f = join(fx.dir, "aaaaaaaa.jsonl");
        const tail = mod.readTail(f, 1000);
        assert.ok(tail === "" || tail.startsWith("{"));
        assert.equal(mod.usageFromFile(f).tokens, 42);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("no usage line is exit 1 with a one-line reason", () => {
    const fx = fixture({ bbbbbbbb: [JSON.stringify({ type: "user" })] });
    try {
        const r = cli(fx, []);
        assert.equal(r.status, 1);
        assert.equal(r.stdout, "");
        assert.equal(r.stderr.trim().split("\n").length, 1);
        assert.match(r.stderr, /no usage line/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("--limit gives the percentage; with no limit the line says so and has none", () => {
    const fx = fixture({ cccccccc: [line(1, 18999, 0)] });
    try {
        const a = cli(fx, ["--limit", "100000"]).stdout.trim();
        assert.match(a, /^context: 19,000 tokens of 100,000 \(19%\) · model claude-test-1 · as of 07:49:56Z \(/);
        assert.match(a, /session cccccccc · newest transcript in /);
        const b = cli(fx, []).stdout.trim();
        assert.match(b, /^context: 19,000 tokens, limit unknown \(pass --limit\)/);
        assert.doesNotMatch(b, /%/);
        const c = cli(fx, [], { CLAUDE_CONTEXT_LIMIT: "50000" }).stdout;
        assert.match(c, /\(38%\)/);
        const j = JSON.parse(cli(fx, ["--json"]).stdout);
        assert.equal(j.tokens, 19000);
        assert.equal(j.limit, null);
        assert.equal(j.fraction, null);
        assert.equal(j.cache_read_input_tokens, 18999);
        assert.equal(j.session, "cccccccc");
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("an id8 prefix selects its file, not the newest, and the line does not call it the newest", () => {
    const fx = fixture({ "11111111-aaaa": [line(1, 100, 0)], "22222222-bbbb": [line(1, 900, 0)] });
    try {
        const newest = cli(fx, []).stdout;
        assert.match(newest, /session 22222222 · newest transcript in/);
        const picked = cli(fx, ["--session", "11111111"]).stdout;
        assert.match(picked, /^context: 101 tokens/);
        assert.doesNotMatch(picked, /newest/);
        assert.equal(cli(fx, ["--session", "99999999"]).status, 1);
        assert.match(cli(fx, ["--file", join(fx.dir, "11111111-aaaa.jsonl")]).stdout, /^context: 101 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("the output has no run of two spaces and prints no transcript content", () => {
    const fx = fixture({ dddddddd: [line(1, 5, 0, { secret: "SECRET-TEXT" })] });
    try {
        for (const args of [[], ["--limit", "1000"], ["--json"]]) {
            const out = cli(fx, args).stdout;
            assert.doesNotMatch(out, / {2}/);
            assert.doesNotMatch(out, /SECRET-TEXT/);
        }
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("an ambiguous --session prefix is refused, naming the count and the ids; an exact id still selects", () => {
    const fx = fixture({ "abcd1111-x": [line(1, 100, 0)], "abcd2222-y": [line(1, 900, 0)], "abcd1111-xz": [line(1, 300, 0)] });
    try {
        const r = cli(fx, ["--session", "abcd"]);
        assert.equal(r.status, 1);
        assert.equal(r.stdout, "");
        assert.equal(r.stderr.trim().split("\n").length, 1);
        assert.match(r.stderr, /3 transcripts start with abcd: .*abcd1111.*abcd2222/);
        assert.equal(cli(fx, ["--session", "abcd2222"]).status, 0);
        const exact = cli(fx, ["--session", "abcd1111-x"]);
        assert.equal(exact.status, 0);
        assert.match(exact.stdout, /^context: 101 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("synthetic, all-zero and non-assistant lines after a real one are not read", () => {
    const synth = JSON.stringify({ type: "assistant", message: { model: "<synthetic>", usage: { input_tokens: 77777, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
    const zero = line(0, 0, 0);
    const user = JSON.stringify({ type: "user", message: { model: "claude-test-1", usage: { input_tokens: 88888 } } });
    assert.equal(mod.lastUsage([line(1, 4000, 0), synth, zero, user].join("\n")).tokens, 4001);
});

test("several streamed lines sharing one message id: the last, largest one is read", () => {
    const mk = (n) => JSON.stringify({ type: "assistant", message: { id: "msg_1", model: "claude-test-1", usage: { input_tokens: 1, cache_read_input_tokens: n, cache_creation_input_tokens: 0 } } });
    assert.equal(mod.lastUsage([mk(10), mk(500), mk(9000)].join("\n")).tokens, 9001);
});

test("exit codes: 2 for a bad argument or limit, 1 for no transcript or no usage line", () => {
    const fx = fixture({ eeeeeeee: [line(1, 5, 0)] });
    const empty = fixture({});
    try {
        assert.equal(cli(fx, ["--bogus"]).status, 2);
        assert.equal(cli(fx, ["--limit", "0"]).status, 2);
        assert.equal(cli(fx, ["--limit", "lots"]).status, 2);
        assert.equal(cli(fx, ["--limit"]).status, 2);
        assert.equal(cli(empty, []).status, 1);
        assert.equal(cli(fx, ["--file", join(fx.dir, "nope.jsonl")]).status, 1);
    } finally { rmSync(fx.root, { recursive: true, force: true }); rmSync(empty.root, { recursive: true, force: true }); }
});

test("a --project that is a file and a --file that is a directory are one-line refusals, not stacks", () => {
    const fx = fixture({ ffffffff: [line(1, 5, 0)] });
    try {
        for (const args of [["--project", join(fx.dir, "ffffffff.jsonl")], ["--file", fx.dir]]) {
            const r = cli(fx, args);
            assert.equal(r.status, 1);
            assert.equal(r.stdout, "");
            assert.equal(r.stderr.trim().split("\n").length, 1);
            assert.doesNotMatch(r.stderr, /\n\s+at /);
        }
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("no transcript content reaches stdout or stderr, on a failing run or a passing one", () => {
    const marker = "SECRET-MARKER-9f3a";
    const bad = fixture({ gggggggg: [JSON.stringify({ type: "user", message: { content: marker } }), `{"usage": ${marker}`] });
    const good = fixture({ hhhhhhhh: [line(1, 5, 0, { content: marker })] });
    try {
        const f = cli(bad, []);
        assert.equal(f.status, 1);
        assert.doesNotMatch(f.stdout + f.stderr, new RegExp(marker));
        const p = cli(good, ["--json"]);
        assert.equal(p.status, 0);
        assert.doesNotMatch(p.stdout + p.stderr, new RegExp(marker));
    } finally { rmSync(bad.root, { recursive: true, force: true }); rmSync(good.root, { recursive: true, force: true }); }
});

test("the two explicit refusals have their exact one-line reasons", () => {
    const fx = fixture({ iiiiiiii: [line(1, 5, 0)] });
    try {
        assert.equal(cli(fx, ["--project", join(fx.dir, "iiiiiiii.jsonl")]).stderr, "context-usage: --project must name a folder, not a file\n");
        assert.equal(cli(fx, ["--file", fx.dir]).stderr, `context-usage: no such transcript file ${fx.dir.split("/").pop()}\n`);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("an unreadable transcript is one line with the error code and no path", { skip: process.getuid?.() === 0 ? "running as root: chmod 000 does not stop root reading" : false }, () => {
    const fx = fixture({ jjjjjjjj: [line(1, 5, 0)] });
    const f = join(fx.dir, "jjjjjjjj.jsonl");
    try {
        chmodSync(f, 0);
        const r = cli(fx, ["--file", f]);
        assert.equal(r.status, 1);
        assert.equal(r.stderr.trim().split("\n").length, 1);
        assert.match(r.stderr, /\(EACCES\)/);
        assert.ok(!r.stderr.includes(fx.root) && !r.stderr.includes("jjjjjjjj"), r.stderr);
    } finally { chmodSync(f, 0o644); rmSync(fx.root, { recursive: true, force: true }); }
});

// --- context-usage: finding a session started in another folder ---

/** A config dir with the given {folderSlug: {id: lines[]}} and a cwd whose own slug folder exists only if listed. */
function multi(folders, cwdFolder = false) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ctxmulti-")));
    const cwd = join(root, "clone");
    mkdirSync(cwd, { recursive: true });
    const cfg = join(root, "cfg");
    const all = { ...folders };
    if (cwdFolder && !all[mod.projectSlug(cwd)]) all[mod.projectSlug(cwd)] = {};
    for (const [slug, files] of Object.entries(all)) {
        mkdirSync(join(cfg, "projects", slug), { recursive: true });
        for (const [id, lines] of Object.entries(files)) writeFileSync(join(cfg, "projects", slug, `${id}.jsonl`), lines.join("\n") + "\n");
    }
    return { root, cwd, cfg, dir: cfg };
}

test("--session is found in another project folder when the cwd's folder is absent, and the line does not say newest", () => {
    const fx = multi({ "-start-folder": { "5a5a5a5a-1": [line(1, 777, 0)] } });
    try {
        const r = cli(fx, ["--session", "5a5a5a5a"]);
        assert.equal(r.status, 0);
        assert.match(r.stdout, /^context: 778 tokens/);
        assert.doesNotMatch(r.stdout, /newest/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("--session is found in another folder when the cwd's folder exists but holds no match", () => {
    const fx = multi({ "-start-folder": { "6b6b6b6b-1": [line(1, 99, 0)] } }, true);
    try {
        assert.match(cli(fx, ["--session", "6b6b6b6b"]).stdout, /^context: 100 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a single match in the cwd's folder is used without looking elsewhere, even when another folder holds the same prefix", () => {
    const fx = multi({ "-start-folder": { "7c7c7c7c-other": [line(1, 5000, 0)] } });
    try {
        mkdirSync(join(fx.cfg, "projects", mod.projectSlug(fx.cwd)));
        writeFileSync(join(fx.cfg, "projects", mod.projectSlug(fx.cwd), "7c7c7c7c-mine.jsonl"), line(1, 10, 0) + "\n");
        assert.match(cli(fx, ["--session", "7c7c7c7c"]).stdout, /^context: 11 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("the same prefix in two other folders is refused, naming the folders when the id8 repeats", () => {
    const fx = multi({ "-folder-a": { "8d8d8d8d-1": [line(1, 1, 0)] }, "-folder-b": { "8d8d8d8d-2": [line(1, 2, 0)] }, "-folder-c": { "9e9e9e9e-1": [line(1, 3, 0)] } });
    try {
        const r = cli(fx, ["--session", "8d8d"]);
        assert.equal(r.status, 1);
        assert.equal(r.stderr.trim().split("\n").length, 1);
        assert.match(r.stderr, /2 transcripts start with 8d8d: 8d8d8d8d \(-folder-[ab]\) 8d8d8d8d \(-folder-[ab]\)/);
        assert.equal(cli(fx, ["--session", "8d8d8d8d-1"]).status, 0);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a session id found nowhere is one line, exit 1", () => {
    const fx = multi({ "-folder-a": { "8d8d8d8d-1": [line(1, 1, 0)] } });
    try {
        const r = cli(fx, ["--session", "00000000"]);
        assert.equal(r.status, 1);
        assert.equal(r.stderr, "context-usage: no transcript starting with 00000000 in any project folder\n");
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("with no --session and no folder for the cwd, the refusal says to pass --session", () => {
    const fx = multi({ "-folder-a": { "8d8d8d8d-1": [line(1, 1, 0)] } });
    try {
        const r = cli(fx, []);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /; pass --session <your session id> \(your transcript is under the folder the session started in\)\n$/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a <id>/ directory beside the transcript in another folder is not a second match", () => {
    const fx = multi({ "-start-folder": { "abab1212-full": [line(1, 41, 0)] } });
    try {
        mkdirSync(join(fx.cfg, "projects", "-start-folder", "abab1212-full"));
        const r = cli(fx, ["--session", "abab1212"]);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /^context: 42 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a plain file such as .DS_Store directly under projects/ does not stop the search", () => {
    const fx = multi({ "-start-folder": { "cdcd3434-full": [line(1, 41, 0)] } });
    try {
        writeFileSync(join(fx.cfg, "projects", ".DS_Store"), "x");
        const r = cli(fx, ["--session", "cdcd3434"]);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /^context: 42 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a config dir with no projects/ folder is the one-line 'in any project folder' refusal", () => {
    const fx = multi({});
    try {
        const r = cli(fx, ["--session", "efef5656"]);
        assert.equal(r.status, 1);
        assert.equal(r.stderr, "context-usage: no transcript starting with efef5656 in any project folder\n");
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("the search reads file names only: an unreadable non-matching transcript does not matter", { skip: process.getuid?.() === 0 ? "running as root: chmod 000 does not stop root reading" : false }, () => {
    const fx = multi({ "-folder-a": { "01010101-x": [line(1, 1, 0)] }, "-folder-b": { "23232323-y": [line(1, 41, 0)] } });
    const f = join(fx.cfg, "projects", "-folder-a", "01010101-x.jsonl");
    try {
        chmodSync(f, 0);
        const r = cli(fx, ["--session", "23232323"]);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /^context: 42 tokens/);
    } finally { chmodSync(f, 0o644); rmSync(fx.root, { recursive: true, force: true }); }
});

test("a file whose name holds the prefix after its start is not counted", () => {
    const fx = multi({ "-folder-a": { "45454545-real": [line(1, 41, 0)] }, "-folder-b": { "zz-45454545-copy": [line(1, 900, 0)] } });
    try {
        const r = cli(fx, ["--session", "45454545"]);
        assert.equal(r.status, 0, r.stderr);
        assert.match(r.stdout, /^context: 42 tokens/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("--project on a folder with no match is refused: no search of the other folders", () => {
    const fx = multi({ "-folder-a": { "67676767-x": [line(1, 1, 0)] }, "-folder-b": { "89898989-y": [line(1, 41, 0)] } });
    try {
        const r = cli(fx, ["--session", "89898989", "--project", join(fx.cfg, "projects", "-folder-a")]);
        assert.equal(r.status, 1);
        assert.equal(r.stdout, "");
        assert.equal(r.stderr, "context-usage: no transcript starting with 89898989 in -folder-a\n");
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a missing --project folder is refused without the --session hint, with and without --session", () => {
    const fx = multi({ "-folder-a": { "67676767-x": [line(1, 1, 0)] } });
    try {
        for (const args of [["--project", join(fx.root, "nope")], ["--session", "67676767", "--project", join(fx.root, "nope")]]) {
            const r = cli(fx, args);
            assert.equal(r.status, 1);
            assert.match(r.stderr, /^context-usage: no project folder for /);
            assert.doesNotMatch(r.stderr, /pass --session/);
        }
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a short prefix matching two distinct id8s in two folders names the ids without folders", () => {
    const fx = multi({ "-folder-a": { "abc11111-x": [line(1, 1, 0)] }, "-folder-b": { "abc22222-y": [line(1, 2, 0)] } });
    try {
        const r = cli(fx, ["--session", "abc"]);
        assert.equal(r.status, 1);
        assert.match(r.stderr, /^context-usage: 2 transcripts start with abc: abc\d{5} abc\d{5}; pass more of the id\n$/);
        assert.doesNotMatch(r.stderr, /folder-/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

// --- context-usage: the post-compaction size and the measured baseline ---

/** A compact_boundary line. */
function boundary(ts, pre, trigger = "auto", uuid = undefined) {
    return JSON.stringify({ uuid, type: "system", subtype: "compact_boundary", isSidechain: false, timestamp: ts, compactMetadata: { trigger, preTokens: pre, postTokens: 9 } });
}

/** A compaction fixture: two boundaries, the second with no assistant line after it, and a sidechain line that must not count. */
function compacted() {
    return [
        line(1, 150000, 0),
        boundary(`${YESTERDAY}T08:00:00.000Z`, 150001, "manual"),
        line(9, 99000, 0, { isSidechain: true }),
        line(1, 60000, 5000),
        line(1, 90000, 0),
        boundary(`${YESTERDAY}T09:00:00.000Z`, 90001),
    ];
}

test("compaction points: the first non-sidechain assistant line after a boundary, null when none follows", () => {
    const fx = fixture({ a: compacted() });
    const pts = mod.compactionPoints(join(fx.dir, "a.jsonl"));
    assert.deepEqual(pts, [
        { uuid: null, timestamp: `${YESTERDAY}T08:00:00.000Z`, trigger: "manual", preTokens: 150001, postTokens: 65001, gap: 2 },
        { uuid: null, timestamp: `${YESTERDAY}T09:00:00.000Z`, trigger: "auto", preTokens: 90001, postTokens: null, gap: null },
    ]);
    rmSync(fx.root, { recursive: true });
});

test("median of odd, even and empty sets", () => {
    assert.equal(mod.median([3, 1, 2]), 2);
    assert.equal(mod.median([4, 1, 2, 3]), 2.5);
    assert.equal(mod.median([]), null);
});

test("the baseline covers recent files only, and a cache hit skips the rescan until a file changes", () => {
    const now = Date.parse(`${TODAY}T00:00:00Z`);
    let n = 0;
    const mk = (post) => [boundary(`${YESTERDAY}T08:00:00.000Z`, 1, "auto", `u${n++}`), line(0, post, 0)];
    const fx = fixture({ a: mk(60000), b: mk(70000), c: mk(80000), old: mk(5000) });
    const nowS = now / 1000;
    utimesSync(join(fx.dir, "old.jsonl"), nowS - 30 * 86400, nowS - 30 * 86400);
    for (const id of ["a", "b", "c"]) utimesSync(join(fx.dir, `${id}.jsonl`), nowS - 3600, nowS - 3600);
    const cacheDir = join(fx.root, "cache");
    mkdirSync(cacheDir);
    const b1 = mod.baselineFor(fx.dir, { now, cacheDir });
    assert.equal(b1.median, 70000);
    assert.equal(b1.count, 3);
    assert.equal(b1.rescanned, 3);
    const b2 = mod.baselineFor(fx.dir, { now, cacheDir });
    assert.equal(b2.rescanned, 0);
    assert.equal(b2.median, 70000);
    writeFileSync(join(fx.dir, "c.jsonl"), mk(100000).join("\n") + "\n");
    utimesSync(join(fx.dir, "c.jsonl"), nowS - 1800, nowS - 1800);
    const b3 = mod.baselineFor(fx.dir, { now, cacheDir });
    assert.equal(b3.rescanned, 1);
    assert.equal(b3.median, 70000);
    assert.equal(b3.max, 100000);
    assert.equal(mod.baselineFor(fx.dir, { now, cacheDir, maxFiles: 1 }).count, 1);
    writeFileSync(mod.cachePath(mod.projectSlug(fx.cwd), cacheDir), "{not json");
    assert.equal(mod.baselineFor(fx.dir, { now, cacheDir }).median, 70000);
    rmSync(fx.root, { recursive: true });
});

test("justCompacted: within 15k of the post size and under 100k, at the edges", () => {
    assert.equal(mod.justCompacted(80000, 65000, null), true);
    assert.equal(mod.justCompacted(80001, 65000, null), false);
    assert.equal(mod.justCompacted(99999, 90000, null), true);
    assert.equal(mod.justCompacted(100000, 90000, null), false);
    assert.equal(mod.justCompacted(70000, null, 66000), true);
    assert.equal(mod.justCompacted(70000, null, null), false);
    assert.equal(mod.justCompacted(70000, 20000, 69000), false, "its own post size wins over the baseline");
    assert.equal(mod.justCompacted(49999, 65000, null), false, "more than 15k BELOW the reference is not just compacted either");
    assert.equal(mod.justCompacted(50000, 65000, null), true);
    assert.match(mod.formatLine({ tokens: 70000, limit: null, fraction: null, model: null, timestamp: null, ageSeconds: null, session: "a", newest: null, compaction: { ageSeconds: 60, preTokens: 150000, postTokens: 65000 }, baseline: null, justCompacted: true }), /just compacted: not a compaction point \(finished a task\? add one line to tmp\/CHECKPOINT\.md\)/);
});

test("the line and --json carry the compaction, the baseline and the verdict; --baseline prints only the baseline", () => {
    const fx = fixture({ a: [boundary(`${YESTERDAY}T08:00:00.000Z`, 150001, "manual"), line(1, 60000, 5000), line(1, 70000, 0)] });
    const nowS = Date.now() / 1000;
    utimesSync(join(fx.dir, "a.jsonl"), nowS, nowS);
    const env = { CONTEXT_USAGE_CACHE_DIR: join(fx.root, "nocache") };
    mkdirSync(env.CONTEXT_USAGE_CACHE_DIR);
    const bare = cli(fx, ["--session", "a", "--limit", "1000000"], env);
    assert.equal(bare.status, 0, bare.stderr);
    assert.doesNotMatch(bare.stdout, /post-compaction median/, "the default call never scans: with no cache there is no baseline");
    assert.equal(cli(fx, ["--baseline", "--days", "100000"], env).status, 0, "--baseline fills the cache the default call reads");
    const out = cli(fx, ["--session", "a", "--limit", "1000000"], env);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /last compacted .* ago at 150,001 tokens → 65,001 after · post-compaction median 65k over 1 compactions, 14 d · just compacted: not a compaction point \(finished a task\? add one line to tmp\/CHECKPOINT\.md\) · session a/);
    const j = JSON.parse(cli(fx, ["--session", "a", "--json"], env).stdout);
    assert.equal(j.compaction.postTokens, 65001);
    assert.equal(j.compaction.trigger, "manual");
    assert.equal(j.baseline.median, 65001);
    assert.equal(j.justCompacted, true);
    const b = cli(fx, ["--baseline", "--days", "100000"], env);
    assert.equal(b.status, 0, b.stderr);
    assert.match(b.stdout, /^post-compaction median 65k over 1 compactions, 100000 d · mean 65k · min 65k · max 65k/);
    assert.equal(cli(fx, ["--baseline", "--days", "0"], env).status, 2);
    rmSync(fx.root, { recursive: true });
});

test("a session that never compacted keeps the old line, with no compaction fields", () => {
    const fx = fixture({ a: [line(1, 60000, 5000)] });
    const out = cli(fx, ["--session", "a", "--limit", "1000000"]);
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /^context: 65,001 tokens of 1,000,000 \(7%\) · model claude-test-1 · as of 07:49:56Z \(.* ago\) · session a\n$/);
    const j = JSON.parse(cli(fx, ["--session", "a", "--json"]).stdout);
    assert.equal(j.compaction, null);
    assert.equal(j.baseline, null);
    assert.equal(j.justCompacted, false);
    rmSync(fx.root, { recursive: true });
});

test("a boundary repeated by a resumed transcript counts once, taking the size from where it is followed soonest", () => {
    const now = Date.parse(`${TODAY}T00:00:00Z`);
    const b = boundary(`${YESTERDAY}T08:00:00.000Z`, 150000, "auto", "uuid-1");
    const fx = fixture({
        a: [b, line(1, 60000, 0)],
        b: [b, ...Array(3).fill(JSON.stringify({ type: "user" })), line(1, 90000, 0)],
        c: [b],
    });
    const nowS = now / 1000;
    for (const id of ["a", "b", "c"]) utimesSync(join(fx.dir, `${id}.jsonl`), nowS - 60, nowS - 60);
    const cacheDir = join(fx.root, "cache");
    mkdirSync(cacheDir);
    for (let i = 0; i < 2; i++) {
        const base = mod.baselineFor(fx.dir, { now, cacheDir });
        assert.equal(base.count, 1, i ? "same through the cache" : "cold");
        assert.equal(base.median, 60001);
    }
    const two = [mod.compactionPoints(join(fx.dir, "b.jsonl"))[0], mod.compactionPoints(join(fx.dir, "a.jsonl"))[0]];
    assert.equal(mod.dedupePoints(two)[0].postTokens, 60001);
    assert.equal(mod.newestPoint([{ timestamp: `${YESTERDAY}T09:00:00.000Z`, postTokens: 1 }, { timestamp: `${YESTERDAY}T10:00:00.000Z`, postTokens: 2 }, { timestamp: `${YESTERDAY}T08:00:00.000Z`, postTokens: 3 }]).postTokens, 2);
    rmSync(fx.root, { recursive: true });
});

test("a line that merely names compact_boundary is not a boundary and still counts as the first assistant line", () => {
    const fx = fixture({ a: [boundary(`${YESTERDAY}T08:00:00.000Z`, 150000, "auto", "u1"), line(1, 60000, 0, { note: "compact_boundary" }), line(1, 90000, 0)] });
    const pts = mod.compactionPoints(join(fx.dir, "a.jsonl"));
    assert.equal(pts.length, 1);
    assert.equal(pts[0].postTokens, 60001);
    rmSync(fx.root, { recursive: true });
});

test("eachLine reads across the 1 MiB chunk edge and returns a last line with no trailing newline", () => {
    const fx = fixture({ a: ["x"] });
    const file = join(fx.dir, "big.jsonl");
    const filler = JSON.stringify({ type: "user", pad: "p".repeat(300_000) });
    const text = [...Array(8).fill(filler), boundary(`${YESTERDAY}T08:00:00.000Z`, 150000, "auto", "u1"), filler, line(1, 60000, 0)].join("\n");
    writeFileSync(file, text);
    assert.ok(statSync(file).size > 2 * (1 << 20), "past the first chunk");
    const got = [];
    mod.eachLine(file, (l) => got.push(l.length));
    assert.deepEqual(got, text.split("\n").map((l) => l.length));
    const pts = mod.compactionPoints(file);
    assert.equal(pts.length, 1);
    assert.equal(pts[0].postTokens, 60001);
    rmSync(fx.root, { recursive: true });
});

test("the cache key is path + size + mtime: either half alone invalidates an entry", () => {
    const now = Date.parse(`${TODAY}T00:00:00Z`);
    const nowS = now / 1000;
    const mk = (post) => [boundary(`${YESTERDAY}T08:00:00.000Z`, 1, "auto", "u1"), line(0, post, 0)];
    const fx = fixture({ a: mk(80000) });
    const f = join(fx.dir, "a.jsonl");
    utimesSync(f, nowS - 3600, nowS - 3600);
    const cacheDir = join(fx.root, "cache");
    mkdirSync(cacheDir);
    assert.equal(mod.baselineFor(fx.dir, { now, cacheDir }).median, 80000);
    // same byte length, new mtime
    writeFileSync(f, mk(90000).join("\n") + "\n");
    utimesSync(f, nowS - 1800, nowS - 1800);
    const b = mod.baselineFor(fx.dir, { now, cacheDir });
    assert.equal(b.rescanned, 1);
    assert.equal(b.median, 90000);
    // another length, the old mtime restored
    writeFileSync(f, mk(100000).join("\n") + "\n");
    utimesSync(f, nowS - 1800, nowS - 1800);
    const c = mod.baselineFor(fx.dir, { now, cacheDir });
    assert.equal(c.rescanned, 1);
    assert.equal(c.median, 100000);
    rmSync(fx.root, { recursive: true });
});

test("an unwritable cache (read-only dir, missing dir, a folder in its place) still prints the default line, exit 0", () => {
    const fx = fixture({ a: [boundary(`${YESTERDAY}T08:00:00.000Z`, 150001, "auto", "u1"), line(1, 60000, 5000), line(1, 70000, 0)] });
    const nowS = Date.now() / 1000;
    utimesSync(join(fx.dir, "a.jsonl"), nowS, nowS);
    const ro = join(fx.root, "ro");
    mkdirSync(ro);
    chmodSync(ro, 0o555);
    const asFolder = join(fx.root, "folder");
    mkdirSync(asFolder);
    mkdirSync(mod.cachePath(mod.projectSlug(fx.cwd), asFolder));
    for (const dir of [ro, join(fx.root, "missing"), asFolder]) {
        assert.equal(mod.baselineFor(fx.dir, { cacheDir: dir }).count, 1, `${dir}: baselineFor does not throw`);
        const out = cli(fx, ["--session", "a"], { CONTEXT_USAGE_CACHE_DIR: dir });
        assert.equal(out.status, 0, `${dir}: ${out.stderr}`);
        assert.match(out.stdout, /^context: 70,001 tokens/);
        assert.match(out.stdout, /last compacted/);
    }
    chmodSync(ro, 0o755);
    rmSync(fx.root, { recursive: true });
});

test("count is the deduped number of compactions, and the baseline drops a point older than --days from a recent file", () => {
    const old = boundary("2026-01-01T08:00:00.000Z", 150000, "auto", "old");
    const dup = boundary(`${YESTERDAY}T08:00:00.000Z`, 150001, "auto", "u1");
    const fx = fixture({ a: [old, line(1, 11000, 0), dup, line(1, 60000, 0), dup, line(1, 70000, 0)] });
    const nowS = Date.now() / 1000;
    utimesSync(join(fx.dir, "a.jsonl"), nowS, nowS);
    const env = { CONTEXT_USAGE_CACHE_DIR: join(fx.root, "nocache") };
    mkdirSync(env.CONTEXT_USAGE_CACHE_DIR);
    assert.equal(cli(fx, ["--baseline", "--days", "30"], env).status, 0, "the default call reads the cache --baseline filled");
    const j = JSON.parse(cli(fx, ["--session", "a", "--json", "--days", "30"], env).stdout);
    assert.equal(j.compaction.count, 2, "three boundary lines, two distinct");
    assert.equal(j.baseline.count, 1, "the January boundary is outside 30 days");
    assert.equal(j.baseline.median, 60001);
    rmSync(fx.root, { recursive: true });
});

// --- context-usage: the default call is bounded: the tail and the cached baseline, no scan ---

const MIB = 1 << 20;

/** A transcript of `mib` MiB of filler lines with `head` lines first and `tail` lines last; `padLines` filler lines of
 *  1 MiB sit between, and `late` lines sit that many MiB before the end of the filler. */
function bigTranscript(file, { head = [], tail = [], mib = 44, lateMib = null, late = [] }) {
    const filler = JSON.stringify({ type: "user", pad: "p".repeat(MIB - 40) });
    const parts = [...head];
    for (let i = 0; i < mib; i++) {
        if (lateMib != null && i === mib - lateMib) parts.push(...late);
        parts.push(filler);
    }
    parts.push(...tail);
    writeFileSync(file, parts.join("\n") + "\n");
}

/** run() in-process in the fixture's cwd, recording every transcript read as {file: bytes}. */
function counted(fx, args, cacheDir) {
    /** @type {Record<string, number>} */
    const reads = {};
    const r = mod.run(args, { cwd: fx.cwd, env: { CLAUDE_CONFIG_DIR: fx.cfg, CLAUDE_CONTEXT_LIMIT: "" }, cacheDir, onRead: (f, n) => { reads[f] = (reads[f] || 0) + n; } });
    return { r, reads, total: Object.values(reads).reduce((a, b) => a + b, 0) };
}

/** A project folder with a session `big` (a transcript past the read cap) and two small neighbours that hold compactions. */
function boundedFixture(bigOpts) {
    const mk = (post, u) => [boundary(`${YESTERDAY}T08:00:00.000Z`, 1, "auto", u), line(0, post, 0)];
    const fx = fixture({ n1: mk(60000, "n1"), n2: mk(80000, "n2") });
    const nowS = Date.now() / 1000;
    for (const id of ["n1", "n2"]) utimesSync(join(fx.dir, `${id}.jsonl`), nowS - 60, nowS - 60);
    const big = join(fx.dir, "big.jsonl");
    bigTranscript(big, bigOpts);
    utimesSync(big, nowS, nowS);
    return { ...fx, big, cacheDir: join(fx.root, "cache") };
}

test("the default call reads the transcript from the tail only: the bytes read are capped whatever the file size", () => {
    const b1 = boundary(`${YESTERDAY}T09:00:00.000Z`, 150000, "auto", "last");
    // the boundary is 10 MiB from the end: past the first 4 MiB window, inside the cap
    const fx = boundedFixture({ lateMib: 10, late: [b1, line(1, 60000, 0)], tail: [line(1, 70000, 0)] });
    try {
        mkdirSync(fx.cacheDir);
        assert.ok(statSync(fx.big).size > 40 * MIB, "the fixture is larger than the cap");
        const { r, reads, total } = counted(fx, ["--session", "big"], fx.cacheDir);
        assert.equal(r.ok, true);
        assert.equal(r.result.tokens, 70001);
        assert.equal(r.result.compaction.postTokens, 60001, "the boundary inside the tail window is found");
        assert.deepEqual(Object.keys(reads), [fx.big]);
        assert.ok(total <= 36 * MIB, `read ${total} bytes of a ${statSync(fx.big).size} byte file`);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a boundary inside the first window costs one 4 MiB read", () => {
    const fx = boundedFixture({ tail: [boundary(`${YESTERDAY}T09:00:00.000Z`, 150000, "auto", "last"), line(1, 60000, 0)] });
    try {
        mkdirSync(fx.cacheDir);
        const { r, total } = counted(fx, ["--session", "big"], fx.cacheDir);
        assert.equal(r.result.compaction.postTokens, 60001);
        assert.ok(total <= 4 * MIB, `read ${total} bytes`);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a boundary beyond the cap is not found: no compaction part, and nothing further is read", () => {
    const fx = boundedFixture({ head: [boundary(`${YESTERDAY}T09:00:00.000Z`, 150000, "auto", "far"), line(1, 60000, 0)], tail: [line(1, 70000, 0)] });
    try {
        mkdirSync(fx.cacheDir);
        const size = statSync(fx.big).size;
        assert.ok(size > 36 * MIB);
        const { r, total } = counted(fx, ["--session", "big", "--limit", "1000000"], fx.cacheDir);
        assert.equal(r.ok, true);
        assert.equal(r.result.compaction, null);
        assert.equal(r.result.justCompacted, false);
        assert.equal(r.result.baseline, null);
        assert.ok(total <= 36 * MIB, `read ${total} bytes of ${size}`);
        assert.doesNotMatch(mod.formatLine(r.result), /last compacted/);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("the default call opens no other transcript, with a cache or without, and --baseline is the one that scans", () => {
    const fx = boundedFixture({ tail: [boundary(`${YESTERDAY}T09:00:00.000Z`, 150000, "auto", "last"), line(1, 60000, 0)] });
    try {
        mkdirSync(fx.cacheDir);
        for (const args of [["--session", "big"], ["--session", "big", "--json"]]) {
            const cold = counted(fx, args, fx.cacheDir);
            assert.deepEqual(Object.keys(cold.reads), [fx.big], "no cache: no scan of n1, n2 or anything else");
        }
        const scan = counted(fx, ["--baseline", "--days", "100000"], fx.cacheDir);
        assert.ok(scan.reads[join(fx.dir, "n1.jsonl")] > 0 && scan.reads[join(fx.dir, "n2.jsonl")] > 0, "--baseline reads the neighbours");
        const warm = counted(fx, ["--session", "big", "--days", "100000"], fx.cacheDir);
        assert.deepEqual(Object.keys(warm.reads), [fx.big], "a cache: still only the session's own tail");
        assert.equal(warm.r.result.baseline.count, 3, "n1, n2 and the session's own boundary, all from the cache");
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a missing, corrupt or unreadable cache: the line prints with no baseline, exit 0, and no scan", () => {
    const fx = fixture({ a: [boundary(`${YESTERDAY}T08:00:00.000Z`, 150001, "auto", "u1"), line(1, 60000, 5000), line(1, 70000, 0)], b: [boundary(`${YESTERDAY}T08:00:00.000Z`, 1, "auto", "u2"), line(0, 50000, 0)] });
    try {
        const nowS = Date.now() / 1000;
        utimesSync(join(fx.dir, "a.jsonl"), nowS, nowS);
        utimesSync(join(fx.dir, "b.jsonl"), nowS - 60, nowS - 60);
        const corrupt = join(fx.root, "corrupt");
        mkdirSync(corrupt);
        writeFileSync(mod.cachePath(mod.projectSlug(fx.cwd), corrupt), "{not json");
        const asFolder = join(fx.root, "folder");
        mkdirSync(asFolder);
        mkdirSync(mod.cachePath(mod.projectSlug(fx.cwd), asFolder));
        for (const dir of [join(fx.root, "missing"), corrupt, asFolder]) {
            const { r, reads } = counted(fx, ["--session", "a"], dir);
            assert.equal(r.ok, true, dir);
            assert.deepEqual(Object.keys(reads), [join(fx.dir, "a.jsonl")], `${dir}: no scan`);
            assert.equal(r.result.baseline, null);
            assert.match(mod.formatLine(r.result), /last compacted/);
            assert.doesNotMatch(mod.formatLine(r.result), /post-compaction median/);
            assert.equal(r.result.justCompacted, true, "the verdict still comes from the session's own post size");
            const cli1 = cli(fx, ["--session", "a", "--json"], { CONTEXT_USAGE_CACHE_DIR: dir });
            assert.equal(cli1.status, 0, cli1.stderr);
            assert.equal(JSON.parse(cli1.stdout).baseline, null);
        }
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});

test("a cached file that changed since is still used by the default call, and no verdict without a post size or a baseline", () => {
    const now = Date.now();
    const nowS = now / 1000;
    const fx = fixture({ a: [line(1, 60000, 0)], n: [boundary(`${YESTERDAY}T08:00:00.000Z`, 1, "auto", "u1"), line(0, 60000, 0)] });
    try {
        utimesSync(join(fx.dir, "a.jsonl"), nowS, nowS);
        utimesSync(join(fx.dir, "n.jsonl"), nowS - 60, nowS - 60);
        const cacheDir = join(fx.root, "cache");
        mkdirSync(cacheDir);
        assert.equal(counted(fx, ["--baseline", "--days", "100000"], cacheDir).r.ok, true);
        writeFileSync(join(fx.dir, "n.jsonl"), "x".repeat(10) + "\n");
        utimesSync(join(fx.dir, "n.jsonl"), nowS - 30, nowS - 30);
        const { r, reads } = counted(fx, ["--session", "a", "--days", "100000"], cacheDir);
        assert.deepEqual(Object.keys(reads), [join(fx.dir, "a.jsonl")], "the changed file is not rescanned");
        assert.equal(r.result.compaction, null, "no compaction of its own: no compaction part");
        assert.equal(r.result.baseline, null, "and no baseline part either");
        assert.equal(r.result.justCompacted, false);
    } finally { rmSync(fx.root, { recursive: true, force: true }); }
});
