// test-slot-part.mjs — whether a waiting run of named test files or genres may go to the test box by itself, and as what.
//
// Reads the command, the worktree's own setting and git; it sends nothing and prints nothing. test-slot.mjs asks here
// just before it would move a waiting run, and test-slot-box.mjs sends what comes back.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { boxParamsRefusal, defaultRemoteHeads, partOnly } from "./test-slot-box.mjs";
import { uncommittedChange } from "./box-patch.mjs";

/** What a part costs on the box beside the tests: the fresh workspace, half a status interval, and the run while no record exists. */
export const PART_COST = Object.freeze({ setup: 20_000, poll: 2_500, run: 25_000 });
/** The box ends a part at 10 minutes: one expected to run longer than this is not offered. */
export const PART_RUN_MAX_MS = 8 * 60_000;
/** A waiting part goes to the box only for a finish earlier by more than this. */
export const PART_MARGIN_MS = 10_000;

/** Folders a new file in no commit may be in when a run is sent by itself; one anywhere else keeps the run here. */
export const NEW_FILES_UNDER = Object.freeze(["src/", "tests/", "scripts/", "docs/"]);
/** Test files that come too near the box's limit for a part, or pass it: a run that names one, or a genre with one, stays here. */
export const TOO_LONG_FOR_PART = Object.freeze(["redteam-python-callers.test.mjs"]);

/** Why a run stays in a worktree marked `never`. */
export const NEVER_LEAVES = "testslot.box keeps this worktree's runs here";
/** The refusal of a box job somebody asks for in a worktree marked `never`, whatever the job and however clean the commit. */
export const NEVER_SENT = "testslot.box is never in this worktree, so nothing is sent from it to the box";

/**
 * The test files or genres a command names, as it names them, or null for every other command: `node scripts/test.mjs
 * [--files] <names>`, `npm test -- <names>` and `node --test <files>`, with no option that changes what runs or where
 * the report goes. A whole suite names nothing and is null too.
 * @param {{ cmd: string[], cwd: string, repo: string, kind?: string }} o `repo` is this script's own checkout
 * @returns {string[] | null}
 */
export function partNames({ cmd, cwd, repo, kind = "unit" }) {
    if (kind !== "unit" || !Array.isArray(cmd) || !cmd.every((a) => typeof a === "string") || path.resolve(cwd) !== repo) return null;
    let args = cmd.slice(1);
    const names = [];
    if (/(^|[\\/])npm(\.cmd)?$/.test(cmd[0] ?? "")) {
        const at = args[0] === "test" ? 1 : args[0] === "run" && args[1] === "test" ? 2 : 0;
        if (!at || args[at] !== "--") return null;
        args = args.slice(at + 1);
    } else if (cmd[0] !== process.execPath && !/(^|[\\/])node(js)?(\.exe)?$/.test(cmd[0] ?? "")) return null;
    else if (args[0] && !args[0].startsWith("-")) {
        if (path.resolve(cwd, args[0]) !== path.join(repo, "scripts", "test.mjs")) return null;
        args = args.slice(1);
    } else {
        // Node's own runner: only options the box job sets for itself, whatever their value here.
        let test = false;
        while (args[0]?.startsWith("-")) {
            const a = args.shift();
            if (a === "--test") test = true;
            else if (a === "--import" ? args.shift() !== "tsx" : a !== "--import=tsx" && !/^--test-(?:timeout|concurrency)=\d+$/.test(a)) return null;
        }
        if (!test || !args.length || args.some((a) => !/^(?:\.\/)?tests\/[^/]+$/.test(a))) return null;
        return args.map((a) => a.replace(/^\.\//, ""));
    }
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--files" || /^--jobs=\d+$/.test(args[i])) continue;
        if (args[i] === "--jobs") { if (!/^\d+$/.test(args[++i] ?? "")) return null; continue; }
        if (args[i].startsWith("-")) return null;
        names.push(args[i]);
    }
    return names.length ? names : null;
}

/** Git's answer in `cwd`: `{ code, out }`, with code -1 when it could not run. */
function ask(cwd, args) {
    try { return { code: 0, out: execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }) }; } catch (e) { return { code: Number.isInteger(e?.status) ? e.status : -1, out: "" }; }
}

/**
 * What the worktree's `testslot.box` setting allows: `"never"` (nothing leaves) or `"changes"` (the worktree as it is may,
 * uncommitted and unpushed work included), which is also what unset means. A `never` counts from the clone's shared
 * config as well, and a value it does not know is a `never`.
 * @param {string} cwd the worktree
 * @returns {"never" | "changes"}
 */
export function boxMark(cwd) {
    const all = ask(cwd, ["config", "--get-all", "testslot.box"]);
    if (all.code === 1) return "changes";
    return all.code === 0 && onlyChanges(all.out) ? "changes" : "never";
}

/** True when every value git printed, one a line, is `changes`; an empty value is a line too. */
const onlyChanges = (out) => out.replace(/\n$/, "").split("\n").every((v) => v.trim().toLowerCase() === "changes");

/** True when the clone's shared config keeps the runs of every worktree of it here. */
export function sharedNever(cwd) {
    const shared = ask(cwd, ["config", "--local", "--get-all", "testslot.box"]);
    return shared.code === 0 && !onlyChanges(shared.out);
}

/**
 * Write `testslot.box` for one worktree and no other: `never`, `changes`, or `unset` to remove the worktree's own value.
 * @param {string} cwd the worktree
 * @param {string} value
 * @returns {{ mark: "never" | "changes" } | { refused: string }} what holds there afterwards, a shared `never` included
 */
export function setBoxMark(cwd, value) {
    if (!["never", "changes", "unset"].includes(value)) return { refused: "the value is never, changes or unset" };
    if (ask(cwd, ["rev-parse", "--is-inside-work-tree"]).out.trim() !== "true") return { refused: "not a git worktree" };
    const own = ask(cwd, ["config", "--type=bool", "--get", "extensions.worktreeConfig"]).out.trim() === "true";
    if (!own) {
        // Git reads `--worktree` as the shared config until this is on, and with it on these two may not be shared.
        if (ask(cwd, ["config", "--local", "--get", "core.worktree"]).code === 0 || ask(cwd, ["config", "--local", "--type=bool", "--get", "core.bare"]).out.trim() === "true") return { refused: "the clone's shared config has core.worktree or core.bare; move it to the main worktree's config first" };
        if (value === "unset") return { mark: boxMark(cwd) };
        if (ask(cwd, ["config", "--local", "extensions.worktreeConfig", "true"]).code !== 0) return { refused: "git could not write its config" };
    }
    const wrote = ask(cwd, value === "unset" ? ["config", "--worktree", "--unset-all", "testslot.box"] : ["config", "--worktree", "--replace-all", "testslot.box", value]);
    if (wrote.code !== 0 && !(value === "unset" && wrote.code === 5)) return { refused: "git could not write its config" };
    return { mark: boxMark(cwd) };
}

/** True when `cwd` is a checkout whose tracked files are as HEAD has them; an untracked file does not count. */
export const trackedClean = (cwd) => ask(cwd, ["diff", "--quiet", "HEAD"]).code === 0;

/**
 * The newest ancestor of HEAD, HEAD included, that one of the remote's branch heads holds: the commit the box can fetch.
 * A head this clone does not have is passed over. Null when there is none.
 * @param {string} cwd
 * @param {string} head HEAD's full sha
 * @param {string[]} heads the remote's branch heads
 * @returns {string | null}
 */
export function pushedBase(cwd, head, heads) {
    const known = heads.filter((h) => /^[0-9a-f]{40}$/i.test(h) && ask(cwd, ["cat-file", "-e", `${h}^{commit}`]).code === 0);
    if (!known.length) return null;
    const listed = ask(cwd, ["rev-list", "--boundary", head, "--not", ...known]);
    if (listed.code !== 0) return null;
    const lines = listed.out.split("\n").filter(Boolean);
    if (!lines.some((l) => !l.startsWith("-"))) return head;
    const edge = lines.filter((l) => l.startsWith("-")).map((l) => l.slice(1));
    if (edge.length < 2) return edge[0] ?? null;
    // Merges leave several, and any of them is a base the box can fetch: the latest.
    return ask(cwd, ["rev-list", "--no-walk", "--date-order", "--max-count=1", ...edge]).out.trim() || null;
}

/**
 * What a waiting run would send: `{ sha, only, change }`, the worktree as it is, or `{ stays }`, why it is not sent.
 * `sha` is a pushed commit, HEAD or its newest pushed ancestor, and `change` is everything the tree has beyond it, null
 * for nothing. Private names, the limits and the kinds of change are those of {@link uncommittedChange}.
 * @param {{ names: string[], cwd: string, table: { ALL: string[], GENRES: object } | null, remoteHeads?: (cwd: string) => string[] | null }} o
 */
export function partPlan({ names, cwd, table, remoteHeads = defaultRemoteHeads }) {
    if (boxMark(cwd) === "never") return { stays: NEVER_LEAVES };
    const named = table ? partOnly(names, table) : { refused: "cannot read scripts/test-genres.mjs" };
    if (named.refused) return { stays: named.refused };
    const only = named.only.split(" "), files = only.flatMap((n) => (n.startsWith("tests/") ? [n.slice(6)] : table.GENRES[n].files ?? []));
    const long = files.find((f) => TOO_LONG_FOR_PART.includes(f));
    if (long) return { stays: `tests/${long} may not end inside the box's limit for a part` };
    const head = ask(cwd, ["rev-parse", "HEAD"]).out.trim();
    if (!/^[0-9a-f]{40}$/.test(head)) return { stays: "not a git checkout" };
    const heads = remoteHeads(cwd);
    if (!heads?.length) return { stays: "cannot read pushed branch heads from the GitHub remote" };
    const sha = pushedBase(cwd, head, heads);
    if (!sha) return { stays: "no ancestor of this commit is on a pushed branch of window-ml on GitHub" };
    let change = null;
    if (sha !== head || !trackedClean(cwd) || ask(cwd, ["ls-files", "-o", "--exclude-standard", "--directory", ":/"]).out) {
        change = uncommittedChange({ cwd, commit: sha, newUnder: NEW_FILES_UNDER });
        if (change.refused) return { stays: change.refused };
    }
    const tooLong = boxParamsRefusal({ job: "part", sha, only: named.only, change });
    if (tooLong) return { stays: tooLong };
    for (const file of only.filter((n) => n.startsWith("tests/"))) {
        if (change?.deleted.includes(file)) return { stays: "a named test file is deleted here" };
        if (!change?.files.includes(file) && ask(cwd, ["cat-file", "-e", `${sha}:${file}`]).code !== 0) return { stays: "a named test file is not in the commit" };
    }
    return { sha, only: named.only, change };
}

/**
 * The box's estimated finish for a waiting part, in ms from now, or null when it is not offered there: no free slot, or
 * a run the box would end before it is through.
 * @param {{ box: { free: boolean } | null, onBox: number[], here: number[], median: (xs: number[]) => number }} o the
 *   durations of this shape on the box and on the laptop, oldest first
 */
export function partOnBox({ box, onBox, here, median }) {
    if (!box?.free) return null;
    const run = onBox.length ? median(onBox) : here.length ? median(here) : PART_COST.run;
    return run > PART_RUN_MAX_MS ? null : PART_COST.setup + run + PART_COST.poll;
}
