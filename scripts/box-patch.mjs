// box-patch.mjs — the uncommitted change of a checkout as one diff for the test box's `part` job: what may travel, and why not.
//
// Reads git and nothing else; the queue's client (test-slot-box.mjs) sends what comes back. The real index is never
// touched: new files are marked in a copy of it. The box checks the same rules again.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The largest raw diff the box takes. */
export const CHANGE_MAX_BYTES = 64 * 1024;
/** The most files one diff may change. */
export const CHANGE_MAX_FILES = 30;
/** Files the box would have to install again for: it installs from the commit. */
const DEPENDENCY_FILES = new Set(["package.json", "package-lock.json", ".npmrc"]);
/** A path part that names a secret, or a folder nothing leaves this machine from. */
const PRIVATE_PART = /^(?:\.env(?:\..*)?|.*\.pem|id_.*|tmp|scratchpad)$/i;

/**
 * Why a file may not be sent, by its path alone, or null.
 * @param {string} p the path from the repository's root
 * @returns {string | null}
 */
export function changePathRefusal(p) {
    if (!/^[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/.test(p) || p.split("/").some((x) => x === "." || x === "..")) return "a name the box does not take";
    if (p.split("/").some((x) => PRIVATE_PART.test(x))) return "a private name";
    return DEPENDENCY_FILES.has(p) ? "the box installs dependencies from the commit" : null;
}

/** Why one entry of `git diff --raw` may not be sent, or null: only edits of regular files and new regular files. */
function shapeRefusal({ from, to, status }) {
    if (status === "D") return "deleted files cannot be sent";
    if (!["100644", "100755"].includes(to)) return "not a regular file";
    if (status === "A") return null;
    return status !== "M" || from !== to ? "its type or mode changed" : null;
}

/**
 * The change between `commit` and the working tree, checked: `{ patch, sha256, files }`, or `{ refused }` naming the file
 * and the reason. Untracked files git would add are listed and refused unless `withUntracked`; ignored ones never go.
 * @param {{ cwd: string, commit: string, withUntracked?: boolean }} o
 */
export function uncommittedChange({ cwd, commit, withUntracked = false }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "box-patch-"));
    try {
        const plain = (args, encoding = "utf8") => execFileSync("git", args, { cwd, encoding, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 ** 2 });
        const top = plain(["rev-parse", "--show-toplevel"]).replace(/\n$/, "");
        const index = path.join(dir, "index"), own = path.resolve(cwd, plain(["rev-parse", "--git-path", "index"]).replace(/\n$/, ""));
        if (fs.existsSync(own)) {
            fs.copyFileSync(own, index);
            // Git trusts a file's size and time only when the index is newer than the file, and a copy always is: an edit of
            // the same size in the same tick was missing from the diff. Older than every file, it has each one's text read.
            fs.utimesSync(index, 1, 1);
        }
        const git = (args, encoding = "utf8") => execFileSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd: top, encoding, env: { ...process.env, GIT_INDEX_FILE: index }, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 ** 2 });
        // `h` and `S`, or any lower-case letter: assume-unchanged or skip-worktree, whose edits no diff shows.
        const unseen = git(["ls-files", "-v", "-z"]).split("\0").find((l) => /^[a-zS] /.test(l));
        if (unseen) return { refused: `${JSON.stringify(unseen.slice(2))}: git was told not to look at its changes` };
        const fresh = git(["ls-files", "-o", "--exclude-standard", "-z"]).split("\0").filter(Boolean);
        if (fresh.length && !withUntracked) return { refused: `${fresh.length} untracked file(s) are not sent without --with-untracked: ${fresh.slice(0, 10).map((f) => JSON.stringify(f)).join(", ")}${fresh.length > 10 ? ", …" : ""}` };
        for (const f of fresh) { const why = changePathRefusal(f); if (why) return { refused: `${JSON.stringify(f)}: ${why}` }; }
        if (fresh.length) git(["add", "-N", "--", ...fresh]);
        // Every setting that changes a diff's form is given here, so a person's git config cannot.
        const diff = ["-c", "core.quotePath=true", "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--ignore-submodules=none"];
        const raw = git([...diff, "--raw", "--no-abbrev", "-z", commit]).split("\0").filter(Boolean), files = [];
        for (let i = 0; i + 1 < raw.length; i += 2) {
            const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(raw[i]), file = raw[i + 1];
            const why = m ? changePathRefusal(file) ?? shapeRefusal({ from: m[1], to: m[2], status: m[3] }) : "a change git describes in no known way";
            if (why) return { refused: `${JSON.stringify(file)}: ${why}` };
            files.push(file);
        }
        if (!files.length) return { refused: "there is no uncommitted change to send" };
        if (files.length > CHANGE_MAX_FILES) return { refused: `${files.length} files changed; the limit is ${CHANGE_MAX_FILES}` };
        const binary = git([...diff, "--numstat", "-z", commit]).split("\0").find((l) => l.startsWith("-\t-\t"));
        if (binary) return { refused: `${JSON.stringify(binary.slice(4))}: a binary file` };
        const patch = git([...diff, "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "--unified=3", commit], "buffer");
        if (patch.length > CHANGE_MAX_BYTES) return { refused: `the diff is ${patch.length} bytes; the limit is ${CHANGE_MAX_BYTES}` };
        return { patch, sha256: createHash("sha256").update(patch).digest("hex"), files };
    } catch {
        return { refused: "git could not make the diff of the uncommitted change" };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
