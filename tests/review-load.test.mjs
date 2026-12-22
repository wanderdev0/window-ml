// review-load.test.mjs — scripts/review-load.mjs over fixture transcript and live-session folders built in a temp dir:
// who is picked, when a queue line is stale, a restarted or dead reviewer, and every input that must answer `ask:`.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const m = await import("../scripts/review-load.mjs");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "review-load-"));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

const NOW = Date.now();
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const say = (text, ago, extra = {}) => ({ type: "assistant", timestamp: at(ago), message: { stop_reason: "end_turn", content: [{ type: "text", text }] }, ...extra });
const queue = (active, waiting, ago = 10) => say(`Done.\nREVIEW-QUEUE: active ${active}; waiting ${waiting}`, ago);
const peer = (ago) => ({ type: "user", timestamp: at(ago), origin: { kind: "peer" } });
const title = (n) => ({ type: "custom-title", customTitle: `[window-ml reviews-${n}]` });

/**
 * A fixture pair of folders. `sessions` is `[sessionId, reviewer number, records]`; `live` is
 * `[sessionId, reviewer number, pid]`, where pid 1 counts as running and any other as gone.
 */
function fixture(sessions, live) {
    const dir = fs.mkdtempSync(path.join(ROOT, "f-"));
    const transcripts = path.join(dir, "transcripts"), liveDir = path.join(dir, "live");
    fs.mkdirSync(transcripts);
    fs.mkdirSync(liveDir);
    for (const [sid, n, records] of sessions) {
        fs.writeFileSync(path.join(transcripts, `${sid}.jsonl`), [title(n), ...records].map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
    }
    live.forEach(([sid, n, pid = 1], i) => fs.writeFileSync(path.join(liveDir, `${i}.json`), JSON.stringify({ pid, sessionId: sid, name: `[window-ml reviews-${n}]`, status: "idle" })));
    return { transcripts, sessions: liveDir, now: NOW, isAlive: (pid) => pid === 1 };
}

const row = (r, name) => r.reviewers.find((x) => x.name === name);

// --- the ranking ---

test("the least loaded reviewer is picked, by active plus waiting", () => {
    const r = m.pickReviewer(fixture([
        ["s1", 1, [queue("#1, #2", "none")]],
        ["s2", 2, [queue("#3", "#4, #5")]],
        ["s3", 3, [queue("none", "#6")]],
    ], [["s1", 1], ["s2", 2], ["s3", 3]]));
    assert.equal(r.pick, "reviews-3");
    assert.deepEqual(r.reviewers.map((x) => x.name), ["reviews-3", "reviews-1", "reviews-2"]);
    assert.match(m.renderLoad(r), /\npick: reviews-3$/);
});

test("a tie goes to fewer active, then the lower number", () => {
    const active = m.pickReviewer(fixture([["s1", 1, [queue("#1", "none")]], ["s2", 2, [queue("none", "#2")]]], [["s1", 1], ["s2", 2]]));
    assert.equal(active.pick, "reviews-2");
    const number = m.pickReviewer(fixture([["a", 10, [queue("#1", "none")]], ["b", 9, [queue("#2", "none")]]], [["a", 10], ["b", 9]]));
    assert.equal(number.pick, "reviews-9");
});

test("`REVIEW-QUEUE: none` is zero, and the newest line wins", () => {
    const r = m.pickReviewer(fixture([
        ["s1", 1, [queue("#1", "none", 30), say("REVIEW-QUEUE: none", 5)]],
        ["s2", 2, [queue("none", "#2")]],
    ], [["s1", 1], ["s2", 2]]));
    assert.equal(r.pick, "reviews-1");
    assert.deepEqual([row(r, "reviews-1").active, row(r, "reviews-1").stale], [[], false]);
});

test("a PR number of any size is read", () => {
    const r = m.pickReviewer(fixture([["s1", 1, [queue("#7, #1234567", "#99999999")]]], [["s1", 1]]));
    assert.deepEqual([row(r, "reviews-1").active, row(r, "reviews-1").waiting], [["#7", "#1234567"], ["#99999999"]]);
});

// --- a stale line ---

test("an unread peer message counts as one active and marks the line stale", () => {
    const r = m.pickReviewer(fixture([["s1", 1, [queue("none", "none", 10), peer(5)]]], [["s1", 1]]));
    assert.equal(row(r, "reviews-1").unread, 1);
    assert.equal(r.stale, true);
    assert.match(m.renderLoad(r), /STALE: 1 message\(s\) after it\npick: reviews-1 \(ask first, its line is stale\)$/);
});

test("a peer message that arrived during a turn, under `attachment.origin`, is unread too", () => {
    const queued = { type: "attachment", timestamp: at(5), attachment: { type: "queued_command", origin: { kind: "peer" } } };
    const r = m.pickReviewer(fixture([["s1", 1, [queue("none", "none", 10), queued]]], [["s1", 1]]));
    assert.deepEqual([row(r, "reviews-1").unread, r.stale], [1, true]);
});

test("unread messages add to the load in the ranking", () => {
    const r = m.pickReviewer(fixture([
        ["s1", 1, [queue("none", "none", 10), peer(5), peer(4), peer(3)]],
        ["s2", 2, [queue("#1", "none", 10), peer(5)]],
    ], [["s1", 1], ["s2", 2]]));
    assert.equal(r.pick, "reviews-2");
});

test("of two sessions of one name the newest line wins, whichever file is read first", () => {
    for (const [first, second] of [[30, 5], [5, 30]]) {
        const r = m.pickReviewer(fixture([
            ["a", 1, [queue(`#${first}`, "none", first)]],
            ["b", 1, [queue(`#${second}`, "none", second)]],
        ], [["a", 1]]));
        assert.deepEqual(row(r, "reviews-1").active, ["#5"]);
    }
});

test("text before a tool call is not a finished reply and leaves the line fresh", () => {
    const midTurn = say("The REVIEW-QUEUE line comes after this run.", 5);
    midTurn.message.stop_reason = "tool_use";
    const r = m.pickReviewer(fixture([["s1", 1, [queue("none", "none", 10), midTurn]]], [["s1", 1]]));
    assert.deepEqual([row(r, "reviews-1").missed, r.stale], [0, false]);
});

test("a subagent's records are not the reviewer's", () => {
    const sub = { isSidechain: true };
    const r = m.pickReviewer(fixture([["s1", 1, [queue("none", "none", 10), say("REVIEW-QUEUE: active #9; waiting none", 3, sub), say("Done.", 2, sub)]]], [["s1", 1]]));
    assert.deepEqual([row(r, "reviews-1").active, row(r, "reviews-1").stale], [[], false]);
});

test("a finished reply without a line marks the line stale, and a fresh line ranks before a stale one", () => {
    const r = m.pickReviewer(fixture([
        ["s1", 1, [queue("none", "none", 10), say("Looked at it.", 5)]],
        ["s2", 2, [queue("#1, #2", "none")]],
    ], [["s1", 1], ["s2", 2]]));
    assert.equal(row(r, "reviews-1").missed, 1);
    assert.equal(r.pick, "reviews-2");
});

test("a restarted session with no line yet uses the older session's line, marked stale", () => {
    const r = m.pickReviewer(fixture([["old", 1, [queue("#1", "none")]], ["new", 1, []]], [["new", 1]]));
    assert.equal(r.pick, "reviews-1");
    assert.equal(r.stale, true);
    assert.deepEqual(row(r, "reviews-1").active, ["#1"]);
    assert.match(row(r, "reviews-1").text, /earlier session/);
});

// --- dead, excluded, unknown ---

test("a dead reviewer is never picked and its PRs need a new one", () => {
    const r = m.pickReviewer(fixture([
        ["s1", 1, [queue("none", "none")]],
        ["s2", 2, [queue("#3", "#4")]],
        ["s3", 3, [queue("#5", "none")]],
    ], [["s2", 2, 999], ["s3", 3]]));
    assert.equal(r.pick, "reviews-3");
    assert.equal(row(r, "reviews-1").state, "DEAD");
    assert.match(row(r, "reviews-2").text, /^DEAD .*needs a new reviewer: #3 #4$/);
});

test("a running reviewer with no line is never picked", () => {
    const r = m.pickReviewer(fixture([["s1", 1, []]], [["s1", 1]]));
    assert.equal(r.pick, null);
    assert.equal(r.ask, "nobody has a usable line");
    assert.match(row(r, "reviews-1").text, /no line ever/);
});

test("`--exclude` skips a reviewer, and excluding them all asks", () => {
    const f = fixture([["s1", 1, [queue("none", "none")]], ["s2", 2, [queue("#1", "none")]]], [["s1", 1], ["s2", 2]]);
    assert.equal(m.pickReviewer({ ...f, exclude: ["reviews-1"] }).pick, "reviews-2");
    assert.match(m.pickReviewer({ ...f, exclude: ["reviews-1", "reviews-2"] }).ask, /excluded/);
    assert.deepEqual(m.parseArgs(["--exclude", "reviews-1", "--exclude", "reviews-2"]).exclude, ["reviews-1", "reviews-2"]);
});

// --- ask ---

test("all dead, or no reviewer at all, asks", () => {
    const dead = m.pickReviewer(fixture([["s1", 1, [queue("#1", "none")]]], []));
    assert.equal(dead.ask, "every reviewer is dead");
    assert.match(m.renderLoad(dead), /needs a new reviewer: #1\nask: every reviewer is dead$/);
    assert.equal(m.renderLoad(m.pickReviewer(fixture([], []))), "ask: no reviewer found");
});

test("no folder given asks, and a folder that cannot be read asks", () => {
    const saved = [process.env.REVIEW_LOAD_TRANSCRIPTS, process.env.REVIEW_LOAD_SESSIONS];
    delete process.env.REVIEW_LOAD_TRANSCRIPTS;
    delete process.env.REVIEW_LOAD_SESSIONS;
    try {
        assert.equal(m.renderLoad(m.pickReviewer({})), "ask: no transcript folder given");
        assert.equal(m.pickReviewer({ transcripts: ROOT }).ask, "no live-session folder given");
        assert.match(m.pickReviewer({ transcripts: path.join(ROOT, "absent"), sessions: ROOT }).ask, /cannot read/);
    } finally {
        if (saved[0] !== undefined) process.env.REVIEW_LOAD_TRANSCRIPTS = saved[0];
        if (saved[1] !== undefined) process.env.REVIEW_LOAD_SESSIONS = saved[1];
    }
});

test("a transcript line that is not JSON is skipped", () => {
    const r = m.pickReviewer(fixture([["s1", 1, [queue("none", "none"), '{"type":"assistant","message":"REVIEW-QUEUE']]], [["s1", 1]]));
    assert.equal(r.pick, "reviews-1");
});

test("an unknown record shape or an unreadable live-session file asks", () => {
    const shape = m.pickReviewer(fixture([["s1", 1, [{ type: "assistant", timestamp: at(1), text: "REVIEW-QUEUE: none" }]]], [["s1", 1]]));
    assert.match(shape.ask, /^unknown transcript shape for reviews-1/);
    const f = fixture([["s1", 1, [queue("none", "none")]]], [["s1", 1]]);
    fs.writeFileSync(path.join(f.sessions, "bad.json"), "{");
    assert.match(m.pickReviewer(f).ask, /unreadable live-session file/);
});
