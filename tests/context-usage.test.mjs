// context-usage.test.mjs — scripts/context-usage.mjs: a session's context size read from the tail of its transcript.
//
// Every transcript here is written by the test into a temp folder; no real transcript is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, writeFileSync, mkdirSync, utimesSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const mod = await import("../scripts/context-usage.mjs");
const SCRIPT = new URL("../scripts/context-usage.mjs", import.meta.url).pathname;

// --- context-usage: reading a session's context size from its transcript ---

/** One assistant line with the given usage. */
function line(input, read, create, extra = {}) {
    return JSON.stringify({
        type: "assistant", isSidechain: false, timestamp: "2026-12-19T07:49:56.000Z",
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
