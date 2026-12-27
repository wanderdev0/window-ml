// test-slot-part.mjs — whether a waiting run of named test files or genres may go to the test box by itself, and as what.
//
// Reads the command, the worktree's own setting and git; it sends nothing and prints nothing. test-slot.mjs asks here
// just before it would move a waiting run, and test-slot-box.mjs sends what comes back.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { partOnly } from "./test-slot-box.mjs";
import { uncommittedChange } from "./box-patch.mjs";

/** What a part costs on the box beside the tests: the fresh workspace, half a status interval, and the run while no record exists. */
export const PART_COST = Object.freeze({ setup: 20_000, poll: 2_500, run: 25_000 });
/** The box ends a part at 10 minutes: one expected to run longer than this is not offered. */
export const PART_RUN_MAX_MS = 8 * 60_000;
/** A waiting part goes to the box only for a finish earlier by more than this. */
export const PART_MARGIN_MS = 10_000;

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
 * What the worktree's `testslot.box` setting allows: `"never"` (nothing leaves by itself), `"changes"` (an uncommitted
 * change may too) or `"commits"` (unset: clean pushed commits only). A yes counts only from the worktree's own config,
 * since every worktree of a clone reads the shared one; a no counts from anywhere. A value it does not know is a no.
 * @param {string} cwd the worktree
 * @returns {"never" | "changes" | "commits"}
 */
export function boxMark(cwd) {
    const all = ask(cwd, ["config", "--get-all", "testslot.box"]);
    if (all.code === 1) return "commits";
    const values = all.out.split("\n").map((v) => v.trim().toLowerCase()).filter((v, i, list) => v || i < list.length - 1);
    if (all.code !== 0 || values.some((v) => v !== "changes")) return "never";
    // Without this extension git reads `--worktree` as the shared config.
    if (ask(cwd, ["config", "--type=bool", "--get", "extensions.worktreeConfig"]).out.trim() !== "true") return "commits";
    return ask(cwd, ["config", "--worktree", "--get", "testslot.box"]).out.trim().toLowerCase() === "changes" ? "changes" : "commits";
}

/** True when `cwd` is a checkout whose tracked files are as HEAD has them; an untracked file does not count. */
export const trackedClean = (cwd) => ask(cwd, ["diff", "--quiet", "HEAD"]).code === 0;

/**
 * What a waiting run would send: `{ sha, only, change }` (`change` null for the commit alone), or `{ stays }`, why it is
 * not sent. Whether the commit is pushed is asked by the sender, which reads the remote.
 * @param {{ names: string[], cwd: string, table: { ALL: string[], GENRES: object } | null }} o
 */
export function partPlan({ names, cwd, table }) {
    const mark = boxMark(cwd);
    if (mark === "never") return { stays: NEVER_LEAVES };
    const named = table ? partOnly(names, table) : { refused: "cannot read scripts/test-genres.mjs" };
    if (named.refused) return { stays: named.refused };
    const sha = ask(cwd, ["rev-parse", "HEAD"]).out.trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) return { stays: "not a git checkout" };
    let change = null;
    if (!trackedClean(cwd)) {
        if (mark !== "changes") return { stays: "there are uncommitted changes" };
        change = uncommittedChange({ cwd, commit: sha });
        if (change.refused) return { stays: change.refused };
    }
    for (const file of named.only.split(" ").filter((n) => n.startsWith("tests/"))) {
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
