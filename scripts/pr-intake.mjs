#!/usr/bin/env node
// pr-intake.mjs — THE FIXED CHECKLIST A COORDINATOR RUNS ON A PR HEAD, AS ONE REPORT, READ-ONLY. A lane that reports a PR
// head is checked the same dozen ways before a reviewer is named and again before a merge is armed: state, closing
// keywords, the agent-post footer, the file class, files only the owner merges, removed tests, merge commits that carry
// a conflict edit, a conflict with main, `ForTest` hooks in src, removed test lines, red-team files, the posts and the
// verdict among them, CI, and for a red `tests` run whether its failed jobs are red on main too. Those are deterministic,
// so this runs them and prints one line per check.
//
//   node scripts/pr-intake.mjs 2564                  # the report; exit 0 all ok/info, 1 any flag, 2 a tool error
//   node scripts/pr-intake.mjs 2564 --json           # the same as one object {pr, head, class, checks, mergeEdits, armLine}; a flag carries `to`
//   node scripts/pr-intake.mjs --all [--json]        # the BOARD: one row per open PR, then main's lines; exit 0, 2 when any row is a tool error
//   … --repo owner/name                              # default wanderdev0/window-ml
//   … --session <id>                                 # your session id, filled into the arm line
//   … --transcripts <dir> --sessions <dir>           # for a first review: name the reviewer (review-load.mjs; or its env vars)
//
// READ-ONLY and stateless: it calls `gh` and `git`, posts nothing, merges nothing, writes no log and no file; GitHub is
// the only source. It fetches the PR head and main into `refs/pr-intake/<n>` and `refs/pr-intake/base-<n>`, and deletes
// both when that PR's checks end, on failure too; the checks use that copy of main, and the fetch passes `--refmap=` and
// `--no-write-fetch-head`, so `origin/main` and `FETCH_HEAD` are never moved.
// Every child gets a 60 s timeout. The decisions live in exported functions over plain data (tests/pr-intake.test.mjs);
// the `gh`/`git` calls are the thin layer at the bottom, and the main-side reads take the `gh` layer as an argument.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { pickReviewer } from "./review-load.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_REPO = "wanderdev0/window-ml";
const TIMEOUT_MS = 60_000;

/** A failure of the tool itself (gh or git unavailable, timed out, unreadable), as opposed to a finding about the PR. */
export class ToolError extends Error {}

// --- the pure decisions ---

/** One check's record. `level` is `ok`, `flag` or `info`; `items` are the detail lines under it. */
function check(name, level, detail, items = []) {
    return { name, level, detail, items };
}

const CLOSE_WORD = "close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved";
const ISSUE_URL = "https?:\\/\\/github\\.com\\/[^\\s/]+\\/[^\\s/]+\\/issues\\/[0-9]+";
// What GitHub closes on: the keyword, an optional colon, whitespace, then `#N`, `owner/repo#N` or an issue URL. Run over
// a whole text, so the whitespace may span a line break: whether GitHub closes across one is unverified, and it is
// matched as the safe side (a false hit costs one listed line at arming, a miss closes an issue).
const CLOSES = new RegExp(`\\b(?:${CLOSE_WORD})(?::\\s*|\\s+)(?:#[0-9]+|[\\w.-]+\\/[\\w.-]+#[0-9]+|${ISSUE_URL})`, "gi");
// A keyword and a number on the same line that are not adjacent: shown, never a flag.
const NEAR = new RegExp(`\\b(?:${CLOSE_WORD})\\b.*(?:#[0-9]|${ISSUE_URL})`, "i");

/**
 * Closing keywords: `hits` are the spans GitHub closes on (a close/fix/resolve word, an optional colon, whitespace,
 * then `#N`, `owner/repo#N` or an issue URL), matched over the whole text so `Fixes\n#12` is one too (unverified as
 * GitHub's behaviour, matched as the safe side), each reported as the trimmed lines it covers joined by a space; `near` are the other lines holding such a word and a number on one line,
 * which do not close.
 * @param {{where: string, text: string}[]} texts the PR title, the body and each commit message
 * @returns {{hits: {where: string, line: string}[], near: {where: string, line: string}[]}}
 */
export function scanClosingKeywords(texts) {
    const hits = [], near = [];
    for (const { where, text } of texts) {
        const lines = (text || "").split("\n");
        const starts = [];
        let at = 0;
        for (const l of lines) { starts.push(at); at += l.length + 1; }
        const lineOf = (offset) => { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= offset) i++; return i; };
        const inHit = new Set();
        for (const mt of (text || "").matchAll(CLOSES)) {
            const first = lineOf(mt.index), last = lineOf(mt.index + mt[0].length - 1);
            if (inHit.has(first)) continue;
            for (let i = first; i <= last; i++) inHit.add(i);
            hits.push({ where, line: lines.slice(first, last + 1).map((l) => l.trim()).filter(Boolean).join(" ") });
        }
        lines.forEach((raw, i) => { if (!inHit.has(i) && NEAR.test(raw.trim())) near.push({ where, line: raw.trim() }); });
    }
    return { hits, near };
}

/** The lines GitHub closes an issue on (`scanClosingKeywords`'s `hits`). */
export function closingKeywordHits(texts) {
    return scanClosingKeywords(texts).hits;
}

/**
 * Which kind of change a file list is: `docs-only`, `tests-only`, `no-product` (docs, tests, notebooks, skills) or
 * `product`. An empty list is `product`: nothing proves it is not.
 * @param {string[]} names changed file paths
 */
export function classifyFiles(names) {
    if (!names.length) return "product";
    const docs = (f) => f.startsWith("docs/") || f.endsWith(".md");
    const tests = (f) => f.startsWith("tests/");
    if (names.every(docs)) return "docs-only";
    if (names.every(tests)) return "tests-only";
    if (names.every((f) => docs(f) || tests(f) || f.startsWith("notebooks/") || f.startsWith(".claude/skills/"))) return "no-product";
    return "product";
}

/**
 * Whether a changed path is a red-team file: any file under `tests/` with `redteam` in its file name, or the site-access spec.
 * @param {string} f changed file path
 */
export function isRedTeamFile(f) {
    return /^tests\/(.*\/)?[^/]*redteam[^/]*$/.test(f) || f === "tests/e2e/site-access.spec.mjs";
}

/**
 * Walk a unified diff and call `onLine(file, "+"|"-"|" ", text, hunk)` for each added, removed or unchanged (context)
 * line inside a hunk; `hunk` counts the hunks from 1.
 */
function eachHunkLine(diff, onLine) {
    let file = "", inHunk = false, hunk = 0;
    for (const line of diff.split("\n")) {
        if (line.startsWith("diff --git ")) { inHunk = false; file = line.slice(line.lastIndexOf(" b/") + 3); continue; }
        if (line.startsWith("@@")) { inHunk = true; hunk++; continue; }
        if (!inHunk) continue;
        if (line[0] === "+" || line[0] === "-" || line[0] === " ") onLine(file, line[0], line.slice(1), hunk);
    }
}

/**
 * Added lines of a diff that match `re`.
 * @returns {{file: string, text: string}[]}
 */
export function addedLinesMatching(diff, re) {
    const out = [];
    eachHunkLine(diff, (file, sign, text) => { if (sign === "+" && re.test(text)) out.push({ file, text: text.trim() }); });
    return out;
}

// A test hook's name: a whole identifier with `ForTest` in it (`resetForTest`, `fooForTesting`), never part of a longer one.
const HOOK_NAME = /(?<![\w$])[\w$]*ForTest[\w$]*/g;

/**
 * The test hook names a diff adds MORE occurrences of to product files (`src/`) than it removes: every occurrence on
 * an added line counts one up and every occurrence on a removed line one down (a line naming it twice counts twice),
 * over every product file of the diff, so a pure move or an in-place rewrite of a hook's line nets zero, and a removal
 * goes below it. A flagged name comes once per product file whose added lines carry it, with `excess`, how many more
 * occurrences were added than removed across the diff; sorted by name then file.
 * @param {string} diff a unified diff
 * @param {(file: string) => boolean} [isProduct] which files are product files
 * @returns {{name: string, file: string, excess: number}[]}
 */
export function newTestHookNames(diff, isProduct = (f) => f.startsWith("src/")) {
    const net = new Map(), files = new Map();
    eachHunkLine(diff, (file, sign, text) => {
        if (sign === " " || !isProduct(file)) return;
        for (const [name] of text.matchAll(HOOK_NAME)) {
            net.set(name, (net.get(name) || 0) + (sign === "+" ? 1 : -1));
            if (sign === "+") (files.get(name) || files.set(name, new Set()).get(name)).add(file);
        }
    });
    const out = [];
    for (const [name, excess] of net) if (excess > 0) for (const file of files.get(name)) out.push({ name, file, excess });
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file));
}

/** Removed lines per file of a diff, as `{file: count}` (only files with at least one). */
export function removedLineCounts(diff) {
    const counts = {};
    eachHunkLine(diff, (file, sign) => { if (sign === "-") counts[file] = (counts[file] || 0) + 1; });
    return counts;
}

/**
 * Removed lines of a diff, each with its file and whether it is a comment or blank (`comment`), judged with the
 * block-comment state carried across every old-side line of that hunk (removed and context lines alike, so a block
 * that opens or closes on an unchanged line is seen); each hunk starts outside a block.
 * @returns {{file: string, text: string, comment: boolean}[]}
 */
export function removedLines(diff) {
    const out = [];
    let hunk = null, inBlock = false;
    eachHunkLine(diff, (file, sign, text, h) => {
        if (sign === "+") return;
        if (h !== hunk) { hunk = h; inBlock = false; }
        const k = commentScan(file, text, inBlock);
        inBlock = k.inBlock;
        if (sign === "-") out.push({ file, text, comment: k.comment });
    });
    return out;
}

/**
 * The removed lines of the PR now that it did not remove at an earlier head: `now` less `then`, as multisets of
 * (file, text). Both are whole-PR diffs against main, so a merge of main between the two adds nothing here.
 */
export function removedLinesSince(now, then) {
    const left = new Map();
    for (const l of then) { const k = `${l.file}\0${l.text}`; left.set(k, (left.get(k) || 0) + 1); }
    return now.filter((l) => {
        const k = `${l.file}\0${l.text}`, n = left.get(k) || 0;
        if (n) left.set(k, n - 1);
        return !n;
    });
}

/**
 * One line of a JS/TS file against the block-comment state before it: whether it is a comment or blank, and whether a
 * `/* … *\/` block is open after it. Inside a block a line is comment up to its `*\/`; outside one a line is comment when
 * empty, led by `//`, or led by `/*` with nothing but further comments after the block closes. Anything else, a `*` line
 * outside a block included (`  * 1024);`, `*gen() {`, a hunk that starts inside a block), is code. Any other file's
 * lines are code.
 * @returns {{comment: boolean, inBlock: boolean}}
 */
function commentScan(file, text, inBlock) {
    if (!/\.(?:[cm]?[jt]sx?)$/.test(file)) return { comment: false, inBlock: false };
    let rest = text.trim();
    for (;;) {
        if (inBlock) {
            const end = rest.indexOf("*/");
            if (end < 0) return { comment: true, inBlock: true };
            rest = rest.slice(end + 2).trim();
            inBlock = false;
        } else if (rest === "" || rest.startsWith("//")) return { comment: true, inBlock: false };
        else if (rest.startsWith("/*")) { rest = rest.slice(2); inBlock = true; }
        else return { comment: false, inBlock: false };
    }
}

/**
 * Whether a removed line of a test file is a comment or blank, given whether a block comment is open before it
 * (`commentScan`); with no state given, outside a block, so a `*`-led line is code.
 */
export function isCommentOrBlank(file, text, inBlock = false) {
    return commentScan(file, text, inBlock).comment;
}

/**
 * Removed lines per file split by kind, as `{file: {code, comment}}`, and the totals. A line carrying `comment` (from
 * `removedLines`) is taken at its word; one without is judged with the block state carried along consecutive lines of
 * the same file in the list.
 */
function byKind(lines) {
    const files = {};
    let code = 0, comment = 0, prev = null, inBlock = false;
    for (const l of lines) {
        const f = (files[l.file] ||= { code: 0, comment: 0 });
        let isComment = l.comment;
        if (typeof isComment !== "boolean") {
            if (l.file !== prev) inBlock = false;
            const k = commentScan(l.file, l.text, inBlock);
            inBlock = k.inBlock;
            isComment = k.comment;
        }
        prev = l.file;
        if (isComment) { f.comment++; comment++; } else { f.code++; code++; }
    }
    return { files, code, comment };
}

/**
 * The newest verdict whose sha is an ancestor of the head, as the base of the removed-lines delta.
 * @param {{sha: string}[]} marks the verdict posts, oldest first (`verdictMarks`)
 * @param {(sha: string) => boolean} isAncestor whether `sha` is an ancestor of the head (the head itself included)
 * @returns {{sha: string, notAncestor?: true}|null} null with no verdict; `notAncestor` when no verdict's sha is one (a rebase)
 */
export function deltaBase(marks, isAncestor) {
    if (!marks.length) return null;
    for (let i = marks.length - 1; i >= 0; i--) if (isAncestor(marks[i].sha)) return { sha: marks[i].sha };
    return { sha: marks[marks.length - 1].sha, notAncestor: true };
}

/**
 * The `removed test lines` check. Lines that are comments or blank are counted apart and never flag. With a delta (the
 * removed lines new since the newest verdict that is an ancestor of the head) only the delta's code lines flag; the
 * whole PR's counts are info. With no verdict, or one whose sha is not an ancestor (a rebase), the whole PR's code
 * lines flag.
 * @param {{file: string, text: string}[]} whole the PR's removed lines under `tests/`
 * @param {{sha: string, lines?: {file: string, text: string}[], notAncestor?: true}|null} delta
 */
export function judgeRemovedTestLines(whole, delta) {
    const w = byKind(whole);
    const items = Object.entries(w.files).map(([f, k]) => `${f}: ${k.code} code, ${k.comment} comment/blank`);
    if (!whole.length) return check("removed test lines", "info", "none");
    const parts = [`whole PR: ${w.code} code, ${w.comment} comment/blank line(s)`];
    let flag = w.code > 0;
    if (delta && delta.lines) {
        const d = byKind(delta.lines);
        flag = d.code > 0;
        parts.push(`since the verdict at ${delta.sha.slice(0, 8)}: ${d.code} code, ${d.comment} comment/blank`);
        for (const [f, k] of Object.entries(d.files)) items.push(`since ${delta.sha.slice(0, 8)}: ${f}: ${k.code} code, ${k.comment} comment/blank`);
    } else if (delta && delta.notAncestor) {
        parts.push(`the verdict at ${delta.sha.slice(0, 8)} is not an ancestor of the head (a rebase?), so the whole PR is judged`);
    }
    parts.push(flag ? "each removed code line must be accounted for" : "no code line to account for");
    return check("removed test lines", flag ? "flag" : "info", parts.join("; "), items);
}

/**
 * GitHub's three comment lists of a PR as one list of posts, oldest first. `byOwner` says whether the author's login is
 * the repository owner's (the part of `repo` before the `/`, in any case); no login is another account. It
 * decides whether a post may count as a verdict, a clearance or a reading line, whatever the post's footer says.
 * `byWorkflow` says the author is the repository's own workflow: the login `github-actions[bot]` with user type `Bot`.
 * @param {{issue?: object[], inline?: object[], reviews?: object[]}} lists the lists as the REST API returns them
 * @param {string} repo `owner/name`
 * @returns {{id: string|number, created_at: string, body?: string, kind: string, login: string, byOwner: boolean, byWorkflow: boolean}[]}
 */
export function postsOf({ issue = [], inline = [], reviews = [] }, repo) {
    const owner = repo.split("/")[0].toLowerCase();
    const as = (kind) => (c) => {
        const login = c.user?.login || "";
        return { id: c.id, created_at: (kind === "review" ? c.submitted_at : c.created_at) || "", body: c.body, kind, login, byOwner: login !== "" && login.toLowerCase() === owner, byWorkflow: login === "github-actions[bot]" && c.user.type === "Bot" };
    };
    return [...issue.map(as("issue")), ...inline.map(as("review-comment")), ...reviews.map(as("review"))]
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** Whether a post may count as a verdict, a clearance or a reading line. One with no `byOwner` may not. */
const mayCount = (c) => c.byOwner === true;

/**
 * Whether a post is from another account, so it is flagged and kept out of `--read`. The repository's own workflow is
 * not one: its posts are listed and read like the owner's, though they never count (`mayCount`).
 */
const isOtherAccount = (c) => !mayCount(c) && c.byWorkflow !== true;

/** What the report puts beside a post from another account, "" for any other post. */
const otherAccount = (c) => (isOtherAccount(c) ? `by ${c.login || "an unknown account"}, not the repository owner` : "");

// The sha may sit in backticks: the posts written in practice put it there. Both are read from the post's FIRST line
// only: a later line that quotes or requests the phrase is not a verdict.
const NAMED = /^Named `?([0-9a-f]{40})`?, no change asked\./;
const ASKED = /^Reviewed at `?([0-9a-f]{40})`?, change asked\./;

/**
 * Every post of the repository owner's account whose first line is a verdict, oldest first by created_at.
 * @param {{created_at: string, body?: string, byOwner?: boolean}[]} comments
 * @returns {{c: object, kind: "named"|"asked", sha: string}[]}
 */
export function verdictMarks(comments) {
    const marks = [];
    for (const c of comments.filter(mayCount)) {
        const first = (c.body || "").split("\n")[0].trim();
        const n = NAMED.exec(first), a = ASKED.exec(first);
        if (n) marks.push({ c, kind: "named", sha: n[1] });
        else if (a) marks.push({ c, kind: "asked", sha: a[1] });
    }
    return marks.sort((x, y) => (x.c.created_at < y.c.created_at ? -1 : x.c.created_at > y.c.created_at ? 1 : 0));
}

/**
 * The verdict among the posts: the LATEST (by created_at) post of the repository owner's account whose first line names a
 * head or asks for a change. `ok` when it is a "Named" at the current head, or at a commit such that every PR commit after
 * it is a merge of main that is clean or whose hand edits have been `read` (`mergeEditReads`).
 * @param {{id: string|number, created_at: string, body?: string, byOwner?: boolean}[]} comments every post on the PR
 * @param {{sha: string, parents: number, clean?: boolean, ofMain?: boolean, read?: boolean}[]} commits the PR's commits
 *   in order; for a merge, `clean` when git made its tree with no conflict and no edit (`mergeEdit`), `ofMain` when its second parent is on main
 *   and `read` when it is not clean and a reviewer's reading line names it
 * @param {string} head the full head sha
 * @returns {{level: "ok"|"flag", state: "named"|"change asked"|"none or stale", detail: string, id?: string|number}}
 */
export function resolveVerdict(comments, commits, head) {
    const marks = verdictMarks(comments);
    const none = "none or stale";
    if (!marks.length) return { level: "flag", state: none, detail: "no verdict: no post says `Named <sha>, no change asked.` or `Reviewed at <sha>, change asked.`" };
    const last = marks[marks.length - 1];
    const id = last.c.id;
    const atHead = last.sha === head;
    if (last.kind === "asked") return { level: "flag", state: "change asked", id, atHead, detail: `change asked at ${last.sha.slice(0, 8)} (post ${id}) is the latest verdict` };
    if (atHead) return { level: "ok", state: "named", id, atHead, detail: `named at the head ${head.slice(0, 8)} (post ${id})` };
    const at = commits.findIndex((c) => c.sha === last.sha);
    if (at < 0) return { level: "flag", state: none, id, atHead, detail: `named ${last.sha.slice(0, 8)} (post ${id}) is stale: not a commit of this PR` };
    const after = commits.slice(at + 1);
    const bad = after.find((c) => !(c.parents >= 2 && (c.clean === true || c.read === true) && c.ofMain === true));
    if (bad) {
        const why = bad.parents < 2 ? "a commit that is not a merge of main"
            : bad.clean === true || bad.read === true ? "a merge of a branch other than main" : "a merge that carries a conflict edit";
        return { level: "flag", state: none, id, atHead, detail: `named ${last.sha.slice(0, 8)} (post ${id}) is stale: ${bad.sha.slice(0, 8)} after it is ${why}` };
    }
    return { level: "ok", state: "named", id, atHead, detail: `named ${last.sha.slice(0, 8)} (post ${id}); ${after.length} ${after.some((c) => c.read) ? "merge(s) of main since, each clean or its hand edits read" : "clean merge(s) of main since"}` };
}

/**
 * The posts on either side of a naming: `read` the ids created up to and including the verdict post (the naming
 * supersedes them), `after` the ids created after it or in its own second (timestamps are whole seconds, so a tie counts as after), which the naming did not see.
 * @param {{id: string|number, created_at: string}[]} comments every post and inline review comment on the PR
 * @param {string|number} verdictId the naming post's id
 * @returns {{read: (string|number)[], after: (string|number)[]}}
 */
export function postsAroundNaming(comments, verdictId) {
    const v = comments.find((c) => c.id === verdictId);
    if (!v) return { read: [], after: [] };
    const read = [], after = [];
    for (const c of comments) (c.id !== verdictId && c.created_at >= v.created_at ? after : read).push(c.id);
    return { read, after };
}

/** The pattern of a line of its own that reads `<label>: <sha>`, the sha (8 to 40 hex characters) in backticks or not. */
const shaLine = (label) => new RegExp(`^${label}: \`?([0-9a-f]{8,40})\`?[ \\t\\r]*$`, "gm");

// The line that says a merge's hand edits were read. Only a reviewer session (`work=reviews-<n>` in its agent-post line)
// may write it: nobody else reads the code.
const READ_LINE = shaLine("Merge edits read");
const READER_WORK = /^reviews-\d+$/;

// The line that says the coordinator cleared the head's spec hunks or red-team rows, and the one `work` that may write it.
const CLEARANCE_LINE = shaLine("Coordinator clearance");
const CLEARANCE_WORK = "repl-specs";

/** The `work` and `session` of a text's agent-post line (the last one that starts a line), each "" when absent. */
function agentPost(body) {
    const line = ((body || "").match(/^<!-- agent-post:.*$/gm) || []).pop() || "";
    return { work: (/ work=(\S+)/.exec(line) || [])[1] || "", session: (/ session=(\S+)/.exec(line) || [])[1] || "" };
}

/**
 * A post's body without its fenced code blocks and HTML comments, so an example of a line is not taken for the line.
 * An unclosed fence or comment runs to the end: a line dropped by mistake is only asked for again.
 */
function withoutFencesAndComments(body) {
    const kept = [];
    let fence = null, inComment = false;
    for (const line of (body || "").split("\n")) {
        if (fence) {
            const close = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/.exec(line);
            if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
            continue;
        }
        const open = !inComment && /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line);
        if (open) { fence = open[1]; continue; }
        if (!inComment) kept.push(line);
        // a comment mark inside inline code is text
        for (const [mark] of (inComment ? line : line.replace(/`+[^`]*`+/g, "")).matchAll(/<!--|-->/g)) inComment = mark === "<!--";
    }
    return kept.join("\n");
}

/** The shas a post's `shaLine` lines name, outside code fences and HTML comments. */
const shasNamed = (body, line) => [...withoutFencesAndComments(body).matchAll(line)].map((m) => m[1]);

// A line a reading post may hold beside its reading lines: the agent-post comment, or the visible "Drafted by" line.
const FOOTER_LINE = /^(?:<!-- agent-post:(?:(?!-->).)*-->|> \*(?:Drafted|Interactively co-authored) by [^*]*\*)\s*$/;

/** Whether a post holds nothing but reading lines and the footer, so there is nothing else in it to read. */
const onlyReads = (body) => body.replace(READ_LINE, "").split("\n").every((l) => !l.trim() || FOOTER_LINE.test(l));

/**
 * The hand-edited merges of a PR and which post read each. A merge is read only by a `Merge edits read: <sha>` line
 * (8 to 40 hex characters that begin its sha) in a post, from the repository owner's account, of a reviewer
 * session other than the one that wrote the PR body, never in a post whose first line asks for a change, and never inside
 * a code fence or an HTML comment. A verdict alone reads nothing.
 * @param {{sha: string, parents: number, clean?: boolean}[]} commits the PR's commits in order
 * @param {{id: string|number, created_at: string, body?: string, byOwner?: boolean}[]} comments every post on the PR, oldest first
 * @param {string} [prBody] the PR body, for the session that wrote it
 * @returns {{merges: {sha: string, by: string|number|null}[], readers: Set<string|number>}} each hand-edited merge with
 *   the first post that read it, and the ids of the posts that read one and say nothing else
 */
export function mergeEditReads(commits, comments, prBody = "") {
    const author = agentPost(prBody).session;
    const posts = comments.filter(mayCount).filter((c) => {
        const p = agentPost(c.body);
        return READER_WORK.test(p.work) && p.session && p.session !== author && !ASKED.test((c.body || "").split("\n")[0].trim());
    }).map((c) => ({ id: c.id, only: onlyReads(c.body), shas: shasNamed(c.body, READ_LINE) }));
    const readers = new Set();
    const merges = commits.filter((c) => c.parents >= 2 && c.clean === false).map(({ sha }) => {
        const by = posts.filter((p) => p.shas.some((t) => sha.startsWith(t)));
        for (const p of by) if (p.only) readers.add(p.id);
        return { sha, by: by.length ? by[0].id : null };
    });
    return { merges, readers };
}

/**
 * The coordinator's clearance posts for the head: a `Coordinator clearance: <sha>` line whose sha begins the head's, in a
 * post of the coordinator's session from the repository owner's account. It is no verdict on code, so a post that says
 * `change asked` anywhere (a naming's `no change asked` included) is not one. Other text may stand beside the line.
 * @param {{id: string|number, body?: string, byOwner?: boolean}[]} comments every post on the PR
 * @param {string} head the full head sha
 * @returns {Set<string|number>} the ids of the posts that do not void a naming they come after
 */
export function clearancePosts(comments, head) {
    return new Set(comments.filter(mayCount).filter((c) => agentPost(c.body).work === CLEARANCE_WORK && !/changes?\s+asked/i.test(c.body)
        && shasNamed(c.body, CLEARANCE_LINE).some((sha) => head.startsWith(sha))).map((c) => c.id));
}

/**
 * A workflow run's jobs, for every place that reads them: the run's job list, or, when that read fails (GitHub has
 * answered 404 for a completed, skipped run), its latest attempt's. Null when both reads fail: the run is not readable,
 * and a caller must take it for neither green nor red.
 * @param {string} repo
 * @param {{id: number, run_attempt?: number}} run
 * @param {{list: (endpoint: string, key?: string) => any[]}} gh the fetch layer
 * @returns {{name: string, status: string, conclusion: string|null}[]|null}
 */
export function jobsOfRun(repo, run, gh) {
    const at = `repos/${repo}/actions/runs/${run.id}`;
    for (const endpoint of [`${at}/jobs`, `${at}/attempts/${run.run_attempt || 1}/jobs`]) {
        try { return gh.list(endpoint, "jobs"); } catch (e) { if (!(e instanceof ToolError)) throw e; }
    }
    return null;
}

/** The jobs of the head's `tests` and `android-flows` runs, by run id, for `judgeCi`; null for a run that is not readable. */
export function headJobs(repo, runs, gh) {
    const jobsByRun = {};
    for (const r of runs.filter((x) => x.name === "tests" || x.name === "android-flows")) jobsByRun[String(r.id)] = jobsOfRun(repo, r, gh);
    return jobsByRun;
}

/** The report's words for a run whose jobs `jobsOfRun` could not read. */
const notReadable = (id) => `run ${id} is not readable: its jobs could not be read`;

/**
 * The state of one workflow's latest run among `runs`, reading its jobs when the run says queued (the runs list can lag).
 * @returns {{level: "ok"|"flag"|"info", text: string, state: string, notGreen: string[]}}
 */
function workflowState(name, runs, jobsByRun) {
    const run = runs.filter((r) => r.name === name).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")) || b.id - a.id)[0];
    if (!run) return { level: "info", text: `no \`${name}\` run for this head yet`, state: "none yet", notGreen: [] };
    if (jobsByRun[String(run.id)] === null) return { level: "flag", text: `\`${name}\` not readable`, state: "not readable", notGreen: [] };
    const jobs = jobsByRun[String(run.id)] || [];
    if (run.status === "completed") {
        if (run.conclusion === "success") return { level: "ok", text: `\`${name}\` completed with success`, state: "success", notGreen: [] };
        const bad = jobs.filter((j) => j.conclusion !== "success" && j.conclusion !== "skipped");
        const notGreen = bad.map((j) => `${j.name}: ${j.status}/${j.conclusion}`);
        return { level: "flag", text: `\`${name}\` completed ${run.conclusion}`, state: String(run.conclusion), notGreen, failedJobs: bad.map((j) => j.name) };
    }
    const live = jobs.some((j) => j.status === "in_progress" || j.status === "completed");
    const state = run.status === "queued" && live ? "in_progress" : run.status;
    return { level: "info", text: `\`${name}\` ${state === "in_progress" && run.status === "queued" ? "in progress (jobs are running, the run still reads queued)" : state}`, state, notGreen: [] };
}

/**
 * CI for the head: the `tests` run (and `android-flows` when the label asks for it). A run listed `queued` while its jobs
 * run is in progress. A run that is not readable flags the check, whichever run it is, so no merge is armed over it, and
 * gives no failed jobs to compare with main. The check carries `state`, the `tests` run's state in a word, for the board.
 * @param {{id: number, name: string, status: string, conclusion: string|null, run_attempt: number, created_at?: string}[]} runs
 * @param {Record<string, {name: string, status: string, conclusion: string|null}[]|null>} jobsByRun jobs by run id, null for a run that is not readable
 * @param {string[]} labels the PR's label names
 */
export function judgeCi(runs, jobsByRun, labels) {
    const items = runs.map((r) => `${r.name}: ${r.status}${r.conclusion ? "/" + r.conclusion : ""} (attempt ${r.run_attempt}, run ${r.id})`);
    const parts = [workflowState("tests", runs, jobsByRun)];
    if (labels.includes("run:android-flows")) parts.push(workflowState("android-flows", runs, jobsByRun));
    for (const p of parts) for (const b of p.notGreen) items.push(`  not green: ${b}`);
    const unread = runs.filter((r) => jobsByRun[String(r.id)] === null).map((r) => notReadable(r.id));
    const level = unread.length || parts.some((p) => p.level === "flag") ? "flag" : parts.some((p) => p.level === "info") ? "info" : "ok";
    return { ...check("CI", level, [...parts.map((p) => p.text), ...unread].join("; "), items), state: parts[0].state, failedJobs: parts[0].failedJobs || [] };
}

/** A job conclusion on main that is red: a real failure. `cancelled` is not (a fail-fast sibling stops it), nor anything unfinished. */
const redOnMain = (c) => c === "failure" || c === "timed_out";
/** A main run that settles a comparison: completed with success or a real failure, not cancelled by a newer push. */
const settles = (r) => r.status === "completed" && ["success", "failure", "timed_out"].includes(r.conclusion);

/**
 * Main's `tests` push runs: the newest (whatever its state) and the newest that completed with success or failure.
 * @param {string} repo
 * @param {{get: (endpoint: string) => any, list: (endpoint: string, key?: string) => any[]}} gh the fetch layer
 * @returns {{newest: {id: number, sha: string, status: string, conclusion: string|null, unread?: true}|null, completed: {id: number, sha: string, conclusion: string}|null}}
 */
export function mainCi(repo, gh) {
    const pick = (r) => ({ id: r.id, sha: r.head_sha, status: r.status, conclusion: r.conclusion, run_attempt: r.run_attempt });
    const newestFirst = (a, b) => String(b.created_at).localeCompare(String(a.created_at)) || b.id - a.id;
    const runs = (gh.get(`repos/${repo}/actions/runs?branch=main&event=push&per_page=100`).workflow_runs || []).filter((r) => r.name === "tests").sort(newestFirst);
    let done = runs.find(settles);
    if (!done) done = (gh.get(`repos/${repo}/actions/runs?branch=main&event=push&status=completed&per_page=100`).workflow_runs || []).filter((r) => r.name === "tests" && settles(r)).sort(newestFirst)[0];
    const newest = runs[0] ? pick(runs[0]) : null;
    if (newest && newest.status === "queued") {
        const jobs = jobsOfRun(repo, newest, gh);
        if (!jobs) newest.unread = true;
        else if (jobs.some((j) => j.status === "in_progress" || j.status === "completed")) newest.status = "in_progress";
    }
    return { newest, completed: done ? pick(done) : null };
}

/**
 * The `CI vs main` check, for a PR whose `tests` run has failed jobs: per failed job, whether the same job also failed
 * on main's newest completed run (job names only, no logs). Only `failure` and `timed_out` are red on main; a job
 * `cancelled` there is its own item. When main's run is not at or after the PR's merge base, a job red there is not
 * settled as also red: main may have fixed it before the PR branched.
 * @param {string[]} failed the PR's failed job names
 * @param {{newest: object|null, completed: {sha: string}|null}} main from `mainCi`
 * @param {{name: string, conclusion: string|null}[]|null} mainJobs the jobs of `main.completed`; null when that run
 *   is not readable, which settles nothing about any job
 * @param {{sha: string, atOrAfter: boolean}|{unread: true}|null} [base] the PR's merge base with main and whether
 *   `main.completed.sha` is at or after it (`mergeBaseOf`); `unread` when the compare read failed, which is said and
 *   otherwise treated as absent; absent, no such statement is made
 */
export function compareWithMain(failed, main, mainJobs, base = null) {
    if (!main.completed) return check("CI vs main", "info", "main has no completed `tests` run to compare with");
    const at = main.completed.sha.slice(0, 8);
    const items = [];
    if (main.newest && main.newest.status !== "completed") items.push(`main's newest runs are still ${main.newest.status === "queued" ? "queued" : "in progress"}; newest completed is ${at}`);
    if (main.newest && main.newest.unread) items.push(`main's newest ${notReadable(main.newest.id)}`);
    if (!mainJobs) return check("CI vs main", "info", `main's newest completed ${notReadable(main.completed.id)}; whether any failed job is red on main too is unknown`, items);
    if (base && base.unread) items.push(`this PR's merge base with main could not be read: whether main's run ${at} is at or after it is unknown`);
    const before = base && !base.unread && !base.atOrAfter;
    if (before) items.push(`main's newest completed run ${at} is not at or after this PR's merge base ${base.sha.slice(0, 8)}: a failure there may have been fixed before the PR branched`);
    let red = 0;
    for (const name of failed) {
        const j = mainJobs.find((x) => x.name === name);
        if (j && redOnMain(j.conclusion) && before) { red++; items.push(`${name}: red on main at ${at}, a run not at or after this PR's merge base: not settled whether it is this PR's`); }
        else if (j && redOnMain(j.conclusion)) { red++; items.push(`${name}: also red on main at ${at}: likely not this PR's; do not rerun, report to flaky-ci if it is not already known`); }
        else if (j && j.conclusion === "success") items.push(`${name}: green on main at ${at}`);
        else if (j && j.conclusion === "cancelled") items.push(`${name}: cancelled on main at ${at}: main's run does not say whether it fails there`);
        else items.push(`${name}: ${j ? j.conclusion || j.status : "no such job"} on main at ${at}`);
    }
    const detail = before
        ? `${red} of ${failed.length} failed job(s) red on main at ${at}, a run not at or after this PR's merge base ${base.sha.slice(0, 8)}`
        : `${red} of ${failed.length} failed job(s) also red on main at ${at}`;
    return check("CI vs main", "info", detail, items);
}

/**
 * The PR head's merge base with main, and whether `sha` (a main commit) is at or after it, over the `gh` fetch layer:
 * the compare API's `merge_base_commit` for `main...head`, then the status of `base...sha` (`ahead` or `identical`).
 * @param {{get: (endpoint: string) => any}} gh the fetch layer
 * @returns {{sha: string, atOrAfter: boolean}} throws a ToolError when a compare read gives no merge base or no status
 */
export function mergeBaseOf(repo, head, sha, gh) {
    const b = ((gh.get(`repos/${repo}/compare/main...${head}`) || {}).merge_base_commit || {}).sha;
    if (!b) throw new ToolError(`compare main...${head.slice(0, 8)} gave no merge base`);
    if (b === sha) return { sha: b, atOrAfter: true };
    const s = (gh.get(`repos/${repo}/compare/${b}...${sha}`) || {}).status;
    if (!s) throw new ToolError(`compare ${b.slice(0, 8)}...${sha.slice(0, 8)} gave no status`);
    return { sha: b, atOrAfter: s === "ahead" || s === "identical" };
}

/**
 * The board's line for main: the newest commit, the newest and newest completed `tests` runs, the PRs merged in the
 * 24 hours before `now`.
 * @param {{get: Function, list: Function, json: (args: string[]) => any}} gh the fetch layer
 */
export function mainBoard(repo, gh, now = Date.now()) {
    const ci = mainCi(repo, gh);
    const c = gh.get(`repos/${repo}/commits/main`);
    const since = new Date(now - 24 * 3600 * 1000).toISOString().replace(/\.[0-9]+Z$/, "Z");
    const merged = gh.json(["pr", "list", "--repo", repo, "--state", "merged", "--search", `merged:>=${since}`, "--limit", "100", "--json", "number,title,mergeCommit,mergedAt"])
        .filter((p) => p.mergedAt >= since).sort((a, b) => b.mergedAt.localeCompare(a.mergedAt))
        .map((p) => ({ number: p.number, sha8: ((p.mergeCommit || {}).oid || "?").slice(0, 8), title: cut(p.title, 60) }));
    return { head: { sha8: c.sha.slice(0, 8), subject: cut(c.commit.message.split("\n")[0], 60) }, newest: ci.newest, completed: ci.completed, merged };
}

/**
 * The line a merge is armed with, or why it cannot be. Its `--read` is the `read` list of the `posts after the naming`
 * check: the owner's and the repository workflow's posts up to and including the naming, and of those after it only reading posts and clearances of the
 * head. A post from another account is never in it and does not withhold the line: a person adds its id by hand.
 * @param {{name: string, level: string, read?: (string|number)[]}[]} checks every check
 * @param {{pr: number, session?: string}} o
 */
export function armLine(checks, { pr, session }) {
    const needed = ["state", "closing keywords", "hand-merge files", "deleted tests", "verdict", "posts after the naming", "CI"];
    const failing = needed.filter((n) => (checks.find((c) => c.name === n) || {}).level !== "ok");
    // present only on a PR with a hand-edited merge
    if (checks.some((c) => c.name === "merge edits unread" && c.level === "flag")) failing.push("merge edits unread");
    if (failing.length) return `not armable: ${failing.join(", ")}`;
    const readIds = (checks.find((c) => c.name === "posts after the naming") || {}).read || [];
    const read = readIds.length ? ` --read ${readIds.join(",")}` : "";
    return `node scripts/merge-when-green.mjs ${pr} --wait --merge --session ${session || "<session id>"}${read}`;
}

/** The exit code of a finished report: 1 when any check flags, else 0 (2 is a tool error, decided by the caller). */
export function exitCode(checks) {
    return checks.some((c) => c.level === "flag") ? 1 : 0;
}

/** The board's exit code: 2 when any row is a tool error, else 0. */
export function boardExitCode(rows) {
    return rows.some((r) => r.error) ? 2 : 0;
}

/** A test or spec file the PR removes, or renames to a name the runner does not pick up. */
export function deletedTestFiles(files) {
    const isTest = (f) => /\.(test|spec)\./.test(f || "");
    return files.filter((f) => (f.status === "removed" && isTest(f.filename)) || (f.status === "renamed" && isTest(f.previous_filename) && !isTest(f.filename)))
        .map((f) => (f.status === "renamed" ? `${f.previous_filename} -> ${f.filename}` : f.filename));
}

/** The `git fetch` arguments for PR `n`'s head and main into the two temporary refs, moving no remote-tracking ref and no FETCH_HEAD. */
export function fetchArgs(remote, n) {
    return ["fetch", "--no-tags", "--quiet", "--refmap=", "--no-write-fetch-head", remote, `+refs/pull/${n}/head:refs/pr-intake/${n}`, `+refs/heads/main:refs/pr-intake/base-${n}`];
}

/** The `git diff` arguments for the PR's changes under `dir`, with renames off so a renamed file shows its removed lines. */
export function prDiffArgs(baseRef, headRef, dir) {
    return ["diff", "-U0", "--no-renames", `${baseRef}...${headRef}`, "--", dir];
}

// --- who a flag goes to ---

/** The destinations, in the fixed order the summary line lists them. */
export const DESTINATIONS = ["reviewer", "flaky-ci", "desk", "coordinator", "lane"];

const CONFLICT_NOTE = "a code conflict edit is read by the reviewer who named the PR";
const FIRST_REVIEW_NOTE = "first review: see the `review` line below";

/**
 * THE ROUTING TABLE: which session each flag of the report goes to, by the check's name (the pr-intake skill's "Who a head
 * goes to" and "Who everything else goes to" are the prose). An entry is `{to, note?}`, or a function of the check for
 * the checks whose fault decides it (`state`, `verdict`). A check not listed here goes to the coordinator.
 */
export const FLAG_DESTINATIONS = {
    // no verdict at all: a first review; a change asked at the head: the lane repairs; a verdict at an older head: a re-review.
    "verdict": (c) => c.atHead === undefined ? { to: "reviewer", note: FIRST_REVIEW_NOTE }
        : c.state === "change asked" && c.atHead ? { to: "lane", note: "repair, then back to the reviewer who asked" }
        : { to: "reviewer", note: "re-review by the reviewer who asked; a clean merge of main needs none" },
    "CI": { to: "flaky-ci" },
    "conflict with main": { to: "desk", note: CONFLICT_NOTE },
    "merge edits unread": { to: "reviewer" },
    "commits": { to: "desk", note: CONFLICT_NOTE },
    "removed test lines": { to: "desk", note: "when no assertion changed; a removed or changed assertion goes to the coordinator" },
    "red-team files": { to: "coordinator" },
    "deleted tests": { to: "coordinator" },
    "test hooks": { to: "coordinator" },
    "hand-merge files": { to: "coordinator" },
    "posts after the naming": { to: "coordinator" },
    "post from another account": { to: "desk" },
    "closing keywords": { to: "lane" },
    "footer": { to: "lane" },
    // not OPEN is the coordinator's, DIRTY the desk's, a missing topic label the lane's; with several the first wins.
    "state": (c) => /not OPEN/.test(c.detail) ? { to: "coordinator" } : /DIRTY/.test(c.detail) ? { to: "desk", note: CONFLICT_NOTE } : { to: "lane" },
};

/**
 * Where one check's flag goes: `{to, note?}` from `FLAG_DESTINATIONS` (an unknown check name: the coordinator), or null
 * for a check that is not a flag (a run merely in progress is `info`, a wait with no destination).
 * @param {{name: string, level: string, detail?: string}} c
 */
export function destinationOf(c) {
    if (c.level !== "flag") return null;
    const e = FLAG_DESTINATIONS[c.name];
    return (typeof e === "function" ? e(c) : e) || { to: "coordinator" };
}

/** `checks` with a `to` field on each flag. */
export function withDestinations(checks) {
    return checks.map((c) => { const d = destinationOf(c); return d ? { ...c, to: d.to } : c; });
}

// --- who to ask for a first review ---

/** A file whose change the coordinator reads, not a reviewer, when a PR holds nothing else: docs, specs, notebooks. */
const forCoordinator = (f) => f.startsWith("docs/") || f.endsWith(".md") || f.startsWith("notebooks/");

/** The flags cleared before a first review, besides a `state` flag on a PR that is not open; no other flag holds one. */
const HOLDS_FIRST_REVIEW = new Set(["closing keywords", "deleted tests", "conflict with main", "footer"]);
/** Whether this check keeps a head from a first reviewer. */
const holdsFirstReview = (c) => c.level === "flag" && (c.name === "state" ? /not OPEN/.test(c.detail) : HOLDS_FIRST_REVIEW.has(c.name));

/**
 * Who to ask for a FIRST review, or null when the head needs none (it has a verdict, so a re-review goes to the reviewer
 * who asked). `note` is set when nobody is named; else `pick` and `message`, the whole message to send.
 * @param {{pr: number, checks: object[], armLine: string}} r a report from `intake`
 * @param {{repo: string, files: string[], load?: () => {pick: string|null, stale: boolean, ask: string|null}}} o the
 *   PR's repo and changed paths, and the pick (`pickReviewer`)
 * @returns {{note: string}|{pick: string, stale: boolean, message: string}|null}
 */
export function firstReview(r, { repo, files, load = () => pickReviewer() }) {
    const v = r.checks.find((c) => c.name === "verdict");
    if (!v || v.level !== "flag" || v.atHead !== undefined) return null;
    const held = r.checks.filter(holdsFirstReview).map((c) => c.name);
    if (held.length) return { note: `not yet, clear first: ${held.join(", ")}` };
    if (repo !== DEFAULT_REPO) return { note: "no pick for another repository: the coordinator names the reviewer" };
    if (files.length && files.every(forCoordinator)) return { note: "no pick for a docs, spec or notebook PR: it goes to the coordinator" };
    const found = load();
    if (found.ask) return { note: `ask the desk for a reviewer (${found.ask})` };
    const unread = (r.mergeEdits || []).filter((m) => !m.read);
    const reading = unread.length ? [
        "These merges were edited by hand. Read each (`git show --remerge-diff <sha>`), then write its line, alone on a line, in your verdict or another post:",
        ...unread.map((m) => `- ${m.sha} (${m.files.join(", ")}): \`Merge edits read: ${m.sha}\``),
    ] : [];
    const message = [
        `Can you take the first review of #${r.pr} now? Answer yes or no.`,
        ...reading,
        // the pasted copy has no `review` line under it to point at
        renderReport(r.checks, r.armLine).replace(FIRST_REVIEW_NOTE, "first review"),
        "End every turn with: REVIEW-QUEUE: active #n; waiting #n",
    ].join("\n");
    return { pick: found.pick, stale: found.stale, message };
}

/** `firstReview`'s result as the report's lines. */
function reviewLines(review) {
    if (review.note) return [`review: ${review.note}`];
    return [`review: ask ${review.pick}${review.stale ? " (ask first, its line is stale)" : ""}. Send it this message:`, "----- message -----", review.message, "----- end of message -----"];
}

/**
 * The report as text: one `level  name: detail -> destination` line per check, its items indented, a summary line, the
 * `firstReview` lines when there are some, then the arm line.
 */
export function renderReport(checks, arm, review = null) {
    const out = [], seen = new Set();
    for (const c of checks) {
        const d = destinationOf(c);
        if (d) seen.add(d.to);
        out.push(`${c.level.padEnd(4)}  ${c.name}: ${c.detail}${d ? ` -> ${d.to}${d.note ? ` (${d.note})` : ""}` : ""}`);
        for (const i of c.items) out.push(`        ${i}`);
    }
    if ([...seen].some((t) => t !== "reviewer")) out.push(`goes to: ${DESTINATIONS.filter((t) => seen.has(t)).join(", ")}`);
    if (review) out.push("", ...reviewLines(review));
    out.push("", arm);
    return out.join("\n");
}

/**
 * One row of the board for a finished report.
 * @param {{pr: number, head: string, class: string, checks: object[], armLine: string}} r a report from `intake`
 * @param {{branch: string, mergeState: string}} extra the head branch and mergeStateStatus
 */
export function boardRow(r, extra) {
    const get = (n) => r.checks.find((c) => c.name === n) || {};
    return {
        pr: r.pr, head: r.head.slice(0, 8), branch: extra.branch, class: r.class, mergeState: extra.mergeState,
        tests: get("CI").state || "none yet", verdict: get("verdict").state || "none or stale",
        flags: r.checks.filter((c) => c.level === "flag").length, armable: !r.armLine.startsWith("not armable"),
    };
}

/** A board row as one text line. */
export function formatBoardRow(row) {
    if (row.error) return `#${row.pr}  error: ${row.error}`;
    return `#${row.pr}  ${row.head}  ${row.branch}  ${row.class}  ${row.mergeState}  tests ${row.tests}  verdict ${row.verdict}  flags ${row.flags}  armable ${row.armable ? "yes" : "no"}`;
}

/** The board's last lines, from `mainBoard`: main's newest commit and `tests` runs, then the PRs merged in the last 24 hours. */
export function formatMainLine(m) {
    const newest = m.newest ? `newest tests ${m.newest.sha.slice(0, 8)} ${m.newest.status}${m.newest.conclusion ? "/" + m.newest.conclusion : ""}${m.newest.unread ? ` (${notReadable(m.newest.id)})` : ""}` : "no `tests` push run found";
    const done = m.completed ? `newest completed tests ${m.completed.sha.slice(0, 8)} ${m.completed.conclusion}` : "no completed `tests` run";
    const out = [`main  commit ${m.head.sha8} ${m.head.subject}  ${newest}  ${done}`, `merged in the last 24 h: ${m.merged.length}`];
    for (const p of m.merged) out.push(`  #${p.number}  ${p.sha8}  ${p.title}`);
    return out.join("\n");
}

/** `s` cut to `n` characters, an ellipsis last when cut. */
function cut(s, n) {
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/** First line of a post body cut to `n` characters. */
function firstLine(body, n = 110) {
    return cut((body || "").split("\n")[0].trim(), n);
}

/**
 * Every check that does not need git, plus the git ones handed in as `gitInfo`, in report order.
 * @param {object} gitInfo `{commitChecks, clean, ofMain, edits}`: the checks from the git layer in order; merge sha to
 *   cleanliness, merge sha to whether its second parent is on main, and unclean merge sha to the files it edits
 */
export function buildChecks(pr, commits, files, comments, ci, gitInfo) {
    const labels = pr.labels.map((l) => l.name);
    const checks = [];
    const dirty = pr.mergeStateStatus === "DIRTY";
    const noLabel = !labels.some((l) => l.startsWith("@"));
    const why = [];
    if (pr.state !== "OPEN") why.push(`not OPEN (${pr.state})`);
    if (dirty) why.push("DIRTY: conflicts with base, so it gets no checks");
    if (noLabel) why.push("no topic label (a label starting `@`)");
    checks.push(check("state", why.length ? "flag" : "ok",
        `#${pr.number} ${pr.state} head ${pr.headRefOid} branch ${pr.headRefName} "${pr.title}" labels [${labels.join(", ")}] mergeStateStatus ${pr.mergeStateStatus}${why.length ? "; " + why.join("; ") : ""}`));

    const texts = [{ where: "title", text: pr.title }, { where: "body", text: pr.body }, ...commits.map((c) => ({ where: `commit ${c.sha.slice(0, 8)}`, text: c.message }))];
    const { hits, near } = scanClosingKeywords(texts);
    checks.push(check("closing keywords", hits.length ? "flag" : "ok",
        hits.length ? "GitHub closes the referenced issue on merge: reword each hit" : near.length ? `none closes; ${near.length} keyword-and-number line(s), not adjacent` : "none",
        [...hits.map((h) => `${h.where}: ${h.line}`), ...near.map((h) => `info not adjacent, does not close: ${h.where}: ${h.line}`)]));

    const footer = /^<!-- agent-post:/m.test(pr.body || "");
    checks.push(check("footer", footer ? "ok" : "flag", footer ? "agent-post marker present" : "the body has no line starting `<!-- agent-post:`"));

    const cls = classifyFiles(files.map((f) => f.filename));
    checks.push(check("files", "info", `${files.length} file(s), class ${cls}`, files.map((f) => `${f.filename}  ${f.status}  +${f.additions} -${f.deletions}`)));

    const hand = files.filter((f) => f.filename.startsWith(".github/workflows/") || f.filename === "scripts/merge-when-green.mjs").map((f) => f.filename);
    checks.push(check("hand-merge files", hand.length ? "flag" : "ok", hand.length ? "merged by hand by the repo owner" : "none", hand));

    const gone = deletedTestFiles(files);
    checks.push(check("deleted tests", gone.length ? "flag" : "ok", gone.length ? "a test or spec file is removed, or renamed to a non-test name" : "none", gone));

    const list = commits.map((c) => ({ sha: c.sha, parents: c.parents, clean: gitInfo.clean[c.sha], ofMain: (gitInfo.ofMain || {})[c.sha] }));
    const edits = mergeEditReads(list, comments, pr.body);
    const merges = edits.merges.map((m) => ({ sha: m.sha, files: (gitInfo.edits || {})[m.sha] || [], read: m.by !== null, by: m.by }));
    const unread = merges.filter((m) => !m.read);
    // the `commits` check flags for hand-edited merges only, so with each one read it has nothing left to hold
    checks.push(...gitInfo.commitChecks.map((c) => (c.name === "commits" && c.level === "flag" && merges.length && !unread.length ? { ...c, level: "info" } : c)));

    checks.push(check("comments", "info", `${comments.length} post(s)`, comments.map((c) => `${c.id}  ${c.created_at}  ${c.kind}  ${isOtherAccount(c) ? `${otherAccount(c)}  ` : ""}${firstLine(c.body)}`)));
    for (const c of comments.filter(isOtherAccount)) checks.push(check("post from another account", "flag", `${c.id} ${otherAccount(c)}; someone must read it, then add ${c.id} to \`--read\` by hand`));
    if (merges.length) {
        checks.push({ ...check("merge edits unread", unread.length ? "flag" : "ok",
            unread.length ? `${unread.map((u) => `${u.sha.slice(0, 8)} (${u.files.join(", ")})`).join("; ")}; a reviewer reads them and writes on its own line ${unread.map((u) => `\`Merge edits read: ${u.sha}\``).join(" and ")}`
                : "none: each hand-edited merge has a reviewer's reading line"), merges });
    }
    const v = resolveVerdict(comments, list.map((c) => ({ ...c, read: merges.some((m) => m.sha === c.sha && m.read) })), pr.headRefOid);
    checks.push({ ...check("verdict", v.level, v.detail), state: v.state, atHead: v.atHead });
    if (v.state === "named") {
        // a post from another account has its own flag above and is never in `read`
        const around = postsAroundNaming(comments.filter((c) => !isOtherAccount(c)), v.id);
        // a post of reading lines alone is what clears a hand-edited merge, and the coordinator's clearance of this head
        // asks nothing of the code: neither is one to name again over
        const cleared = clearancePosts(comments, pr.headRefOid);
        const settled = (id) => edits.readers.has(id) || cleared.has(id);
        const after = around.after.filter((id) => !settled(id));
        const read = [...around.read, ...around.after.filter(settled)];
        checks.push({ ...check("posts after the naming", after.length ? "flag" : "ok", after.length ? "the naming did not see these: read them, then name again" : "none", after.map((id) => `post after the naming: ${id}`)), read });
    } else checks.push({ ...check("posts after the naming", "info", "no naming"), read: [] });
    checks.push(ci);
    return checks;
}

// --- the thin layer: gh and git ---

/** Run a command; a timeout or a failure to start is a ToolError, a status outside `okStatus` too. */
function run(cmd, args, { okStatus = [0], cwd = ROOT } = {}) {
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
    if (r.error) throw new ToolError(`${cmd} ${args.slice(0, 3).join(" ")}: ${r.error.code === "ETIMEDOUT" ? "timed out after 60 s" : r.error.message}`);
    if (!okStatus.includes(r.status)) throw new ToolError(`${cmd} ${args.join(" ")} exited ${r.status}: ${(r.stderr || "").trim().slice(0, 300)}`);
    return { status: r.status, out: r.stdout };
}

/** `gh api` on a list endpoint, every page, flattened (through `key` for an object-wrapped list). */
function ghList(endpoint, key) {
    const { out } = run("gh", ["api", "--paginate", "--slurp", endpoint]);
    return JSON.parse(out || "[]").flatMap((p) => (key ? p[key] : p));
}

/** The `gh` fetch layer the main-side functions take, so tests can hand in a fake: one page, every page, a `gh` command's JSON. */
const GH = {
    get: (endpoint) => JSON.parse(run("gh", ["api", endpoint]).out || "null"),
    list: ghList,
    json: (args) => JSON.parse(run("gh", args).out || "null"),
};

/** The names a `merge-tree --name-only` output lists after its first entry, up to the empty one (`sep` is "\0" under `-z`). */
function conflictNames(out, sep = "\n") {
    const names = out.split(sep).slice(1);
    const stop = names.indexOf("");
    return names.slice(0, stop < 0 ? undefined : stop);
}

/**
 * A merge commit against a mechanical re-merge of its first two parents, as `git show --remerge-diff` compares them:
 * `clean` when git saw no conflict and the trees are equal, else `files`: every path that conflicted (also one settled as
 * the side git left in the tree, where the trees are equal) and every path whose content differs.
 * @returns {{clean: boolean, files: string[]}}
 */
export function mergeEdit(sha, cwd = ROOT) {
    const mt = run("git", ["merge-tree", "--write-tree", "--name-only", "-z", `${sha}^1`, `${sha}^2`], { okStatus: [0, 1], cwd });
    const differ = run("git", ["diff-tree", "-r", "--no-renames", "--name-only", "-z", mt.out.split("\0")[0], `${sha}^{tree}`], { cwd }).out.split("\0").filter(Boolean);
    const files = [...new Set([...(mt.status === 1 ? conflictNames(mt.out, "\0") : []), ...differ])].sort();
    return { clean: mt.status === 0 && !files.length, files };
}

/**
 * The `CI vs main` check over the fetch layer: main's runs and the newest completed run's jobs, read once per `memo`
 * (the board shares one across its rows). With the PR's `head`, also whether that run is at or after the PR's merge
 * base (`mergeBaseOf`, two compare reads per PR, not shared); a compare read that fails or comes back empty leaves the
 * base unknown and says so, never failing the report over this info-only check.
 */
export function ciVsMain(repo, failed, gh = GH, memo = {}, head = "") {
    if (!memo.main) {
        const main = mainCi(repo, gh);
        memo.main = { main, jobs: main.completed ? jobsOfRun(repo, main.completed, gh) : [] };
    }
    const done = memo.main.main.completed;
    let base = null;
    if (head && done) {
        try { base = mergeBaseOf(repo, head, done.sha, gh); } catch { base = { unread: true }; }
    }
    return compareWithMain(failed, memo.main.main, memo.main.jobs, base);
}

/** The GitHub half and the git half of one PR's checks, in a report. Its temporary refs are deleted before it returns. */
function intake(n, repo, session, gh = GH, memo = {}) {
    const pr = JSON.parse(run("gh", ["pr", "view", String(n), "--repo", repo, "--json", "number,state,headRefOid,headRefName,title,labels,mergeStateStatus,body"]).out);
    const head = pr.headRefOid;
    const files = ghList(`repos/${repo}/pulls/${n}/files`);
    const commits = ghList(`repos/${repo}/pulls/${n}/commits`).map((c) => ({ sha: c.sha, parents: c.parents.length, message: c.commit.message, subject: c.commit.message.split("\n")[0] }));
    const comments = postsOf({
        issue: ghList(`repos/${repo}/issues/${n}/comments`),
        inline: ghList(`repos/${repo}/pulls/${n}/comments`),
        reviews: ghList(`repos/${repo}/pulls/${n}/reviews`),
    }, repo);
    const runs = ghList(`repos/${repo}/actions/runs?head_sha=${head}`, "workflow_runs");
    const jobsByRun = headJobs(repo, runs, gh);
    const ci = judgeCi(runs.map((r) => ({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, run_attempt: r.run_attempt, created_at: r.created_at })), jobsByRun, pr.labels.map((l) => l.name));

    const headRef = `refs/pr-intake/${n}`, baseRef = `refs/pr-intake/base-${n}`;
    const cleanup = () => { for (const r of [headRef, baseRef]) spawnSync("git", ["update-ref", "-d", r], { cwd: ROOT, timeout: TIMEOUT_MS }); };
    const onSig = () => { cleanup(); process.exit(2); };
    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    let gitInfo, note = "";
    try {
        const remote = run("git", ["remote", "get-url", "origin"]).out.trim().includes(repo) ? "origin" : `https://github.com/${repo}.git`;
        run("git", fetchArgs(remote, n));
        const fetched = run("git", ["rev-parse", headRef]).out.trim();
        if (fetched !== head) note = `note: the fetched head ${fetched} differs from the API's ${head}; the git checks read the fetched one`;
        const g = (...a) => run("git", a).out;

        const clean = {}, ofMain = {}, edits = {}, items = [];
        let level = "ok";
        for (const c of commits) {
            let line = `${c.sha.slice(0, 8)}  ${c.parents} parent(s)  ${c.subject}`;
            if (c.parents >= 2) {
                const edit = mergeEdit(c.sha);
                clean[c.sha] = edit.clean;
                ofMain[c.sha] = run("git", ["merge-base", "--is-ancestor", `${c.sha}^2`, baseRef], { okStatus: [0, 1] }).status === 0;
                if (clean[c.sha]) line += ofMain[c.sha] ? "  ok clean merge of main" : "  clean merge of a branch other than main";
                else {
                    level = "flag";
                    edits[c.sha] = edit.files;
                    line += `  hand-edited merge: ${edit.files.join(", ")}`;
                }
            }
            items.push(line);
        }
        const commitChecks = [check("commits", level, `${commits.length} commit(s)`, items)];

        const mt = run("git", ["merge-tree", "--write-tree", "--name-only", baseRef, headRef], { okStatus: [0, 1] });
        commitChecks.push(mt.status === 0 ? check("conflict with main", "ok", "merges cleanly into main") : check("conflict with main", "flag", "conflicts with main", conflictNames(mt.out)));

        const hooks = newTestHookNames(g(...prDiffArgs(baseRef, headRef, "src")));
        commitChecks.push(check("test hooks", hooks.length ? "flag" : "ok", hooks.length ? "more occurrences of a `ForTest` hook name added to src than removed" : "none", hooks.map((h) => `${h.name}  ${h.file}  (+${h.excess} net)`)));

        const whole = removedLines(g(...prDiffArgs(baseRef, headRef, "tests")));
        const isAncestor = (sha) => run("git", ["merge-base", "--is-ancestor", sha, headRef], { okStatus: [0, 1, 128] }).status === 0;
        const base = whole.length ? deltaBase(verdictMarks(comments), isAncestor) : null;
        const delta = base && !base.notAncestor ? { sha: base.sha, lines: removedLinesSince(whole, removedLines(g(...prDiffArgs(baseRef, base.sha, "tests")))) } : base;
        commitChecks.push(judgeRemovedTestLines(whole, delta));

        const rt = files.map((f) => f.filename).filter(isRedTeamFile);
        const rtItems = [];
        for (const f of rt) {
            rtItems.push(f);
            for (const l of g("log", "--format=%h %s", `${baseRef}..${headRef}`, "--", f).trim().split("\n").filter(Boolean)) rtItems.push(`  ${l}`);
        }
        commitChecks.push(check("red-team files", rt.length ? "flag" : "ok", rt.length ? "notice: a red-team file changed" : "none", rtItems));
        gitInfo = { commitChecks, clean, ofMain, edits };
    } finally {
        cleanup();
        process.off("SIGINT", onSig);
        process.off("SIGTERM", onSig);
    }
    const checks = buildChecks(pr, commits, files, comments, ci, gitInfo);
    if (note) checks[0].items.push(note);
    return { ...finishReport(pr, files, checks, ci, { repo, session, gh, memo }), _files: files.map((f) => f.filename) };
}

/**
 * The end of one PR's report once its checks are built: the `CI vs main` check when the head's `tests` run has failed
 * jobs, read against the PR head's merge base (`pr.headRefOid`), then the arm line.
 * @param {{number: number, headRefOid: string, headRefName: string, mergeStateStatus: string}} pr the PR as `gh pr view` gives it
 * @param {{repo: string, session?: string, gh?: object, memo?: object}} o the fetch layer and the board's shared memo
 */
export function finishReport(pr, files, checks, ci, { repo, session, gh = GH, memo = {} }) {
    if (ci.failedJobs.length) checks.push(ciVsMain(repo, ci.failedJobs, gh, memo, pr.headRefOid));
    const arm = armLine(checks, { pr: pr.number, session });
    const mergeEdits = (checks.find((c) => c.name === "merge edits unread") || {}).merges || [];
    return { pr: pr.number, head: pr.headRefOid, class: classifyFiles(files.map((f) => f.filename)), checks: withDestinations(checks), mergeEdits, armLine: arm, _branch: pr.headRefName, _mergeState: pr.mergeStateStatus };
}

/** The board: a row per open PR (one PR's fetches at a time), then main's lines. */
function board(repo, session) {
    const nums = JSON.parse(run("gh", ["pr", "list", "--repo", repo, "--state", "open", "--limit", "200", "--json", "number"]).out).map((p) => p.number).sort((a, b) => a - b);
    const rows = [], memo = {};
    for (const n of nums) {
        try {
            const r = intake(n, repo, session, GH, memo);
            rows.push(boardRow(r, { branch: r._branch, mergeState: r._mergeState }));
        } catch (e) {
            if (!(e instanceof ToolError)) throw e;
            rows.push({ pr: n, error: e.message });
        }
    }
    return { rows, main: mainBoard(repo, GH) };
}

/** Parse argv into `{pr, repo, json, session, all}`, plus `transcripts` and `sessions` when given; throws a ToolError on a missing or unknown argument. */
export function parseArgs(argv) {
    const o = { repo: DEFAULT_REPO, json: false, session: "", pr: 0, all: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--json") o.json = true;
        else if (a === "--all") o.all = true;
        else if (a === "--repo" || a === "--session" || a === "--transcripts" || a === "--sessions") {
            if (!argv[i + 1]) throw new ToolError(`${a} needs a value`);
            o[a.slice(2)] = argv[++i];
        } else if (/^[0-9]+$/.test(a)) o.pr = Number(a);
        else throw new ToolError(`unknown argument ${a}`);
    }
    if (!o.pr && !o.all) throw new ToolError("usage: node scripts/pr-intake.mjs <pr> [--repo owner/name] [--json] [--session <id>] [--transcripts <dir> --sessions <dir>]  |  --all [--json]");
    return o;
}

function main() {
    try {
        const o = parseArgs(process.argv.slice(2));
        if (o.all) {
            const b = board(o.repo, o.session);
            console.log(o.json ? JSON.stringify(b, null, 2) : [...b.rows.map(formatBoardRow), formatMainLine(b.main)].join("\n"));
            process.exitCode = boardExitCode(b.rows);
            return;
        }
        const { _branch, _mergeState, _files, ...r } = intake(o.pr, o.repo, o.session);
        const review = firstReview(r, { repo: o.repo, files: _files, load: () => pickReviewer({ transcripts: o.transcripts, sessions: o.sessions }) });
        console.log(o.json ? JSON.stringify(review ? { ...r, review } : r, null, 2) : renderReport(r.checks, r.armLine, review));
        process.exitCode = exitCode(r.checks);
    } catch (e) {
        console.error(`pr-intake: ${e.message}`);
        process.exitCode = 2;
    }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
