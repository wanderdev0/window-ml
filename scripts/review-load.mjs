#!/usr/bin/env node
// review-load.mjs — which `reviews-<n>` session has the fewest open reviews, read from the harness's files, read-only.

// Each reviewer ends every turn with one chat line, `REVIEW-QUEUE: active #12, #13; waiting #14` or `REVIEW-QUEUE: none`
// (active: work to do now; waiting: something else must move first). The script reads that line from the session
// transcripts, matching reviewers by NAME, so a restarted reviewer keeps the line its earlier session wrote, and one
// whose process is gone is listed DEAD with the PRs it left. A line is stale by what happened since, not by its age: a
// peer message came in after it, a reply ended without a line, or an earlier session of the name wrote it.
//
//   node scripts/review-load.mjs --transcripts <dir> --sessions <dir> [--exclude <name>]… [--json]
//
// The folders may come from REVIEW_LOAD_TRANSCRIPTS and REVIEW_LOAD_SESSIONS instead; there is no default. Anything it
// cannot read or does not recognise prints one line starting `ask:` (the caller then asks the desk) and exits 0.
// A transcript line that is not JSON (a half-written last line) is skipped.

import fs from "node:fs";
import path from "node:path";

const LINE = /^\W*REVIEW-QUEUE:\s*(?:none|active\s+(.*?);\s*waiting\s+(.*?))\W*$/gim;
const NAME = /\[window-ml (reviews-\d+)\]/;
const DAYS = 7;
const TAIL_BYTES = 8_000_000;

/** A surprise in the input: the pick is abandoned and this is the `ask:` reason. */
class Surprise extends Error {}

/** The complete lines in the last `TAIL_BYTES` of a file. */
function tail(file) {
    const fd = fs.openSync(file, "r");
    try {
        const end = fs.fstatSync(fd).size, start = Math.max(0, end - TAIL_BYTES);
        const buf = Buffer.alloc(end - start);
        const got = fs.readSync(fd, buf, 0, buf.length, start);
        const lines = buf.toString("utf8", 0, got).split("\n");
        return start > 0 ? lines.slice(1) : lines;
    } finally {
        fs.closeSync(fd);
    }
}

/** Whether a process exists: signal 0 only asks, and EPERM means it does. */
function processAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

/** The names in a folder with the given suffix, sorted. */
function listFiles(dir, suffix) {
    try {
        return fs.readdirSync(dir).filter((f) => f.endsWith(suffix)).sort();
    } catch (e) {
        throw new Surprise(`cannot read a given folder (${e.code || e.message})`);
    }
}

/** The running reviewer sessions, as name to `{sid, status}`; of two with one name the most recently updated wins. */
function readLive(dir, isAlive) {
    const live = new Map();
    for (const f of listFiles(dir, ".json")) {
        let d;
        try {
            d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        } catch (e) {
            if (e.code === "ENOENT") continue;
            throw new Surprise(`unreadable live-session file ${f}`);
        }
        if (!d || typeof d !== "object") throw new Surprise(`unknown live-session shape in ${f}`);
        const m = NAME.exec(String(d.name || ""));
        if (!m || !isAlive(d.pid)) continue;
        const at = Number(d.updatedAt || d.startedAt) || 0;
        if (!live.has(m[1]) || at >= live.get(m[1]).at) live.set(m[1], { sid: d.sessionId, status: d.status || "?", at });
    }
    return live;
}

/**
 * One transcript read newest first until its reviewer name and newest queue line are known: the line, and the times of
 * the peer messages and of the replies without a line that came after it. `bad` says a record had an unknown shape.
 */
function readTranscript(file, liveName) {
    const sid = path.basename(file, ".jsonl");
    let name = liveName, line = null, bad = "";
    const msgs = [], ends = [];
    const lines = tail(file);
    for (let i = lines.length - 1; i >= 0; i--) {
        const raw = lines[i];
        const title = raw.includes('"customTitle"') || raw.includes('"agentName"');
        if (!(title || raw.includes("REVIEW-QUEUE") || raw.includes('"peer"') || raw.includes('"end_turn"'))) continue;
        let d;
        try { d = JSON.parse(raw); } catch { continue; }
        if (!d || typeof d !== "object") continue;
        if (!name && title) {
            const m = NAME.exec(String(d.customTitle || d.agentName || ""));
            if (m) name = m[1];
        }
        if (!line && !d.isSidechain) {
            const ts = d.timestamp || "";
            const origin = d.origin || (d.attachment || {}).origin;
            if (origin && origin.kind === "peer") msgs.push(ts);
            if (d.type === "assistant") {
                const content = (d.message || {}).content;
                if (!Array.isArray(content)) bad = "an assistant record without a content list";
                else {
                    const text = content.filter((c) => c && c.type === "text").map((c) => c.text || "").join("\n");
                    const found = [...text.matchAll(LINE)];
                    if (found.length) {
                        const [, active = "", waiting = ""] = found[found.length - 1];
                        if (Number.isNaN(Date.parse(ts))) bad = "a queue line without a timestamp";
                        line = { ts, active, waiting, sid };
                    } else if (text && d.message.stop_reason === "end_turn") ends.push(ts);
                }
            }
        }
        if (name && line) break;
    }
    return { name, line, msgs, ends, bad };
}

/** The distinct `#n` in a text, in number order. */
function prNumbers(text) {
    return [...new Set(text.match(/#\d+/g) || [])].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

/** The line of one reviewer's row: its state, lists, the line's age and why it is stale. */
function describe(r) {
    if (!r.hasLine) return `${r.state} | no line ever: load unknown, ask`;
    const why = [];
    if (r.unread) why.push(`${r.unread} message(s) after it`);
    if (r.missed) why.push(`${r.missed} reply(ies) without a line`);
    if (r.earlierSession) why.push("written by an earlier session of this name");
    const text = `${r.state} | active ${r.active.join(" ") || "none"} | waiting ${r.waiting.join(" ") || "none"} | line ${r.ageMin} min old, ${r.stale ? `STALE: ${why.join(", ")}` : "fresh"}`;
    return r.needsReviewer.length ? `${text} | needs a new reviewer: ${r.needsReviewer.join(" ")}` : text;
}

/** The sort key: live before dead, a known load before an unknown one, fresh before stale, then the lightest. */
function rankKey(r) {
    const active = r.active.length + r.unread;
    return [r.alive ? 0 : 1, r.hasLine ? 0 : 1, r.stale ? 1 : 0, active + r.waiting.length, active, Number(r.name.split("-")[1])];
}

/** Every reviewer seen in the transcripts or running, ranked. Throws a `Surprise` on input it does not understand. */
function readReviewers({ transcripts, sessions, now, isAlive }) {
    const live = readLive(sessions, isAlive);
    const seen = new Map();
    for (const f of listFiles(transcripts, ".jsonl")) {
        const file = path.join(transcripts, f), sid = f.slice(0, -".jsonl".length);
        const liveName = [...live].find(([, v]) => v.sid === sid)?.[0] || "";
        let t;
        try {
            if (now - fs.statSync(file).mtimeMs > DAYS * 86_400_000) continue;
            t = readTranscript(file, liveName);
        } catch (e) {
            if (e.code === "ENOENT") continue;
            throw new Surprise(`unreadable transcript (${e.code || e.message})`);
        }
        if (!t.name) continue;
        if (t.bad) throw new Surprise(`unknown transcript shape for ${t.name}: ${t.bad}`);
        const s = seen.get(t.name) || { line: null, msgs: [], ends: [] };
        for (const m of t.msgs) s.msgs.push(m);
        for (const e of t.ends) s.ends.push(e);
        if (t.line && (!s.line || t.line.ts > s.line.ts)) s.line = t.line;
        seen.set(t.name, s);
    }
    const rows = [...new Set([...seen.keys(), ...live.keys()])].map((name) => {
        const s = seen.get(name) || { line: null, msgs: [], ends: [] }, up = live.get(name), l = s.line;
        const r = { name, alive: !!up, state: up ? up.status : "DEAD", hasLine: !!l, active: [], waiting: [], unread: 0, missed: 0, earlierSession: false, stale: false, ageMin: null, needsReviewer: [] };
        if (l) {
            r.active = prNumbers(l.active);
            r.waiting = prNumbers(l.waiting);
            r.unread = s.msgs.filter((ts) => ts > l.ts).length;
            r.missed = s.ends.filter((ts) => ts > l.ts).length;
            r.earlierSession = !!up && up.sid !== l.sid;
            r.stale = !!(r.unread || r.missed || r.earlierSession);
            r.ageMin = Math.max(0, Math.floor((now - Date.parse(l.ts)) / 60_000));
            if (!up) r.needsReviewer = prNumbers(`${l.active} ${l.waiting}`);
        }
        r.text = describe(r);
        return r;
    });
    return rows.sort((a, b) => {
        const x = rankKey(a), y = rankKey(b), i = x.findIndex((v, k) => v !== y[k]);
        return i < 0 ? 0 : x[i] - y[i];
    });
}

/**
 * The reviewer to ask: the running one with a queue line and the lightest load, a fresh line before a stale one. It never
 * throws: with no pick, `ask` holds the reason.
 * @param {{transcripts?: string, sessions?: string, exclude?: string[], now?: number, isAlive?: (pid: number) => boolean}} o
 *   the two folders (else the environment variables), the reviewers that said no, and the clock and process test
 * @returns {{pick: string|null, stale: boolean, ask: string|null, reviewers: object[]}}
 */
export function pickReviewer({ transcripts, sessions, exclude = [], now = Date.now(), isAlive = processAlive } = {}) {
    const no = (ask, reviewers = []) => ({ pick: null, stale: false, ask, reviewers });
    const from = transcripts || process.env.REVIEW_LOAD_TRANSCRIPTS;
    const liveDir = sessions || process.env.REVIEW_LOAD_SESSIONS;
    if (!from) return no("no transcript folder given");
    if (!liveDir) return no("no live-session folder given");
    let reviewers;
    try {
        reviewers = readReviewers({ transcripts: from, sessions: liveDir, now, isAlive });
    } catch (e) {
        return no(e instanceof Surprise ? e.message : `unexpected error: ${String(e && e.message).split("\n")[0]}`);
    }
    if (!reviewers.length) return no("no reviewer found");
    const usable = reviewers.filter((r) => r.alive && r.hasLine);
    const pick = usable.find((r) => !exclude.includes(r.name));
    if (pick) return { pick: pick.name, stale: pick.stale, ask: null, reviewers };
    const why = usable.length ? "every reviewer with a usable line is excluded"
        : reviewers.every((r) => !r.alive) ? "every reviewer is dead"
            : "nobody has a usable line";
    return no(why, reviewers);
}

/** The result as text: one row per reviewer, then `pick: <name>` or `ask: <reason>`. */
export function renderLoad(result) {
    const out = result.reviewers.map((r) => `${r.name}: ${r.text}`);
    out.push(result.ask ? `ask: ${result.ask}` : `pick: ${result.pick}${result.stale ? " (ask first, its line is stale)" : ""}`);
    return out.join("\n");
}

/** Parse argv into `{transcripts, sessions, exclude, json}`, or `{error}`. */
export function parseArgs(argv) {
    const o = { transcripts: "", sessions: "", exclude: [], json: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--json") { o.json = true; continue; }
        if (!["--transcripts", "--sessions", "--exclude"].includes(a)) return { error: `unknown argument ${a}` };
        const v = argv[++i];
        if (!v) return { error: `${a} needs a value` };
        if (a === "--exclude") o.exclude.push(v);
        else o[a.slice(2)] = v;
    }
    return o;
}

function main() {
    const o = parseArgs(process.argv.slice(2));
    const result = o.error ? { pick: null, stale: false, ask: o.error, reviewers: [] } : pickReviewer(o);
    console.log(process.argv.includes("--json") ? JSON.stringify(result, null, 2) : renderLoad(result));
}

if (import.meta.url === `file://${process.argv[1]}`) main();
