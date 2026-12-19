// context-usage.test.mjs — scripts/context-usage.mjs: a session's context size read from the tail of its transcript.
//
// Every transcript here is written by the test into a temp folder; no real transcript is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync, mkdirSync, utimesSync, rmSync } from "node:fs";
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
