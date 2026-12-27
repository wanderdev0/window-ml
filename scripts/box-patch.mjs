// box-patch.mjs — the uncommitted change of a checkout as one diff for the test box's `part` job: what may travel, and why not.
//
// Reads git and nothing else; the queue's client (test-slot-box.mjs) sends what comes back. The real index is never
// touched, and neither is the object store: the tree is written once from a copy of the index into a throwaway one, and
// every check, the list and the diff are read from that tree. The box checks the names again, from the same list.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

/** The largest raw diff the box takes. */
export const CHANGE_MAX_BYTES = 1024 * 1024;
/** The most base64 characters a compressed diff may have: it reaches the box's job as one value of limited length. */
export const CHANGE_MAX_PACKED = 110_000;
/** The most files one diff may change. */
export const CHANGE_MAX_FILES = 200;
/** Files the box would have to install again for: it installs from the commit. */
const DEPENDENCY_FILES = new Set(["package.json", "package-lock.json", ".npmrc"]);
/** Names of secrets, and folders nothing leaves this machine from: shell-like patterns, one list for this check and the box's. */
const PRIVATE_NAMES = JSON.parse(fs.readFileSync(new URL("./box-private-names.json", import.meta.url), "utf8")).names;
const PRIVATE_PART = new RegExp(`^(?:${PRIVATE_NAMES.map((n) => n.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*")).join("|")})$`, "i");

/**
 * Why a file may not be sent, by its path alone, or null.
 * @param {string} p the path from the repository's root
 * @returns {string | null}
 */
export function changePathRefusal(p) {
    if (!/^[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/.test(p) || p.split("/").some((x) => x === "." || x === "..")) return "a name the box does not take";
    if (DEPENDENCY_FILES.has(p)) return "the box installs dependencies from the commit";
    return p.split("/").some((x) => PRIVATE_PART.test(x)) ? "a private name" : null;
}

/** Why one entry of `git diff --raw` may not be sent, or null: only regular files, edited, new or deleted. */
function shapeRefusal({ from, to, status }) {
    if (!["100644", "100755"].includes(status === "D" ? from : to)) return "not a regular file";
    if (status === "D") return null;
    if (status === "A") return null;
    return status !== "M" || from !== to ? "its type or mode changed" : null;
}

/**
 * The change between `commit` and the working tree, checked: `{ patch, packed, sha256, files, deleted }`, or `{ refused }`
 * naming the file and the reason. `packed` is the form that is sent, the diff compressed and in base64; `sha256` is the
 * hash of the diff itself. A renamed file is one deleted and one new. New files in no commit, staged or not, are listed and refused unless `withUntracked`; a path the ignore
 * rules match never goes, committed or not. `newUnder` is for a run nobody looks at before it is sent: new files go
 * without the flag when every one is under one of these folders, and the first one elsewhere refuses the change.
 * @param {{ cwd: string, commit: string, withUntracked?: boolean, newUnder?: readonly string[] | null }} o
 */
export function uncommittedChange({ cwd, commit, withUntracked = false, newUnder = null }) {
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
        const store = path.join(dir, "objects"), ours = path.resolve(cwd, plain(["rev-parse", "--git-path", "objects"]).replace(/\n$/, ""));
        fs.mkdirSync(store);
        const env = { ...process.env, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: store, GIT_ALTERNATE_OBJECT_DIRECTORIES: [ours, process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(path.delimiter) };
        const git = (args, encoding = "utf8") => execFileSync("git", ["-c", "core.fsmonitor=false", ...args], { cwd: top, encoding, env, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 ** 2 });
        const named = (list) => list.split("\0").filter(Boolean);
        // `h` and `S`, or any lower-case letter: assume-unchanged or skip-worktree, whose edits no diff shows.
        const unseen = git(["ls-files", "-v", "-z"]).split("\0").find((l) => /^[a-zS] /.test(l));
        if (unseen) return { refused: `${JSON.stringify(unseen.slice(2))}: git was told not to look at its changes` };
        const fresh = named(git(["ls-files", "-o", "--exclude-standard", "-z"]));
        git(["add", "-u", "--", "."]);
        const staged = named(git(["diff-tree", "-r", "--no-renames", "--diff-filter=A", "--name-only", "-z", "HEAD", git(["write-tree"]).trim()]));
        const uncommitted = [...new Set([...fresh, ...staged])].sort();
        if (newUnder) {
            const stray = uncommitted.find((f) => !newUnder.some((d) => f.startsWith(d)));
            if (stray) return { refused: `${JSON.stringify(stray)}: a new file in no commit, outside ${newUnder.join(", ")}` };
        } else if (uncommitted.length && !withUntracked) return { refused: `${uncommitted.length} new file(s) in no commit are not sent without --with-untracked: ${uncommitted.slice(0, 10).map((f) => JSON.stringify(f)).join(", ")}${uncommitted.length > 10 ? ", …" : ""}` };
        for (const f of fresh) { const why = changePathRefusal(f); if (why) return { refused: `${JSON.stringify(f)}: ${why}` }; }
        if (fresh.length) git(["add", "--", ...fresh.map((f) => `:(literal)${f}`)]);
        const tree = git(["write-tree"]).trim();
        // Every setting that changes a diff's form is given here, so a person's git config cannot.
        const diff = ["-c", "core.quotePath=true", "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--ignore-submodules=none"];
        const raw = git([...diff, "--raw", "--no-abbrev", "-z", commit, tree]).split("\0").filter(Boolean), files = [], deleted = [];
        for (let i = 0; i + 1 < raw.length; i += 2) {
            const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/.exec(raw[i]), file = raw[i + 1];
            const why = m ? changePathRefusal(file) ?? shapeRefusal({ from: m[1], to: m[2], status: m[3] }) : "a change git describes in no known way";
            if (why) return { refused: `${JSON.stringify(file)}: ${why}` };
            files.push(file);
            if (m[3] === "D") deleted.push(file);
        }
        const ignored = spawnSync("git", ["check-ignore", "--no-index", "-z", "--stdin"], { cwd: top, env, input: files.join("\0"), encoding: "utf8" });
        if (ignored.status !== 0 && ignored.status !== 1) throw new Error("check-ignore gave no answer");
        if (ignored.status === 0) return { refused: `${JSON.stringify(named(ignored.stdout)[0])}: git ignores it` };
        if (!files.length) return { refused: "there is no uncommitted change to send" };
        if (files.length > CHANGE_MAX_FILES) return { refused: `${files.length} files changed; the limit is ${CHANGE_MAX_FILES}` };
        const binary = git([...diff, "--numstat", "-z", commit, tree]).split("\0").find((l) => l.startsWith("-\t-\t"));
        if (binary) return { refused: `${JSON.stringify(binary.slice(4))}: a binary file` };
        const patch = git([...diff, "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "--unified=3", commit, tree], "buffer");
        if (patch.length > CHANGE_MAX_BYTES) return { refused: `the diff is ${patch.length} bytes; the limit is ${CHANGE_MAX_BYTES}` };
        const packed = brotliCompressSync(patch, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: patch.length } }).toString("base64");
        if (packed.length > CHANGE_MAX_PACKED) return { refused: `the compressed diff is ${packed.length} characters; the limit is ${CHANGE_MAX_PACKED}` };
        return { patch, packed, sha256: createHash("sha256").update(patch).digest("hex"), files, deleted };
    } catch {
        return { refused: "git could not make the diff of the uncommitted change" };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
