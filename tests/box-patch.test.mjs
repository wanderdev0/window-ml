// The uncommitted change the box client may send (scripts/box-patch.mjs), over throwaway git repositories.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { CHANGE_MAX_BYTES, CHANGE_MAX_FILES, CHANGE_MAX_PACKED, changePathRefusal, uncommittedChange } from "../scripts/box-patch.mjs";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
/** A repository with a few committed files; `put` writes one in its tree, `change` reads the change against its commit. */
function repo(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "box-patch-test-"));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true }); fs.writeFileSync(path.join(cwd, file), text); };
    git(cwd, "init", "-q", "-b", "main");
    git(cwd, "config", "user.email", "test@example.invalid");
    git(cwd, "config", "user.name", "Test");
    put("src/a.ts", "one\ntwo\n");
    put("src/b.ts", "b\n");
    put("package.json", "{}\n");
    put(".gitignore", "ignored/\n");
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", "first");
    const commit = git(cwd, "rev-parse", "HEAD").trim();
    return { cwd, put, commit, change: (o = {}) => uncommittedChange({ cwd, commit, ...o }) };
}
/** The repository's files after the diff is applied to a fresh checkout of the commit. */
function applied(r, patch) {
    const at = path.join(r.cwd, "..", `${path.basename(r.cwd)}-fresh`);
    try {
        git(r.cwd, "worktree", "add", "-q", "--detach", at, r.commit);
        execFileSync("git", ["apply", "--index", "-"], { cwd: at, input: patch, stdio: ["pipe", "ignore", "ignore"] });
        return Object.fromEntries(git(at, "ls-files").split("\n").filter(Boolean).map((f) => [f, fs.readFileSync(path.join(at, f), "utf8")]));
    } finally { fs.rmSync(at, { recursive: true, force: true }); git(r.cwd, "worktree", "prune"); }
}

// --- what is sent ---

test("staged and unstaged edits and commits after the base go as one diff that rebuilds the tree, with its hash", (t) => {
    const r = repo(t);
    r.put("src/b.ts", "committed later\n");
    git(r.cwd, "commit", "-q", "-am", "second");
    r.put("src/a.ts", "one\nstaged\n");
    git(r.cwd, "add", "src/a.ts");
    r.put("src/a.ts", "one\nstaged\nunstaged\n");
    const c = r.change();
    assert.deepEqual(c.files, ["src/a.ts", "src/b.ts"]);
    assert.equal(c.sha256, createHash("sha256").update(c.patch).digest("hex"));
    const after = applied(r, c.patch);
    assert.equal(after["src/a.ts"], "one\nstaged\nunstaged\n");
    assert.equal(after["src/b.ts"], "committed later\n");
});

test("new files are listed and refused without the flag, go with it, and the checkout's own index stays as it was", (t) => {
    const r = repo(t);
    r.put("tests/new.test.mjs", "new\n");
    r.put("tests/empty.txt", "");
    r.put("ignored/secret.txt", "never\n");
    const before = git(r.cwd, "status", "--porcelain"), objects = git(r.cwd, "count-objects", "-v");
    const no = r.change();
    assert.match(no.refused, /^2 new file\(s\) in no commit are not sent without --with-untracked: "tests\/empty\.txt", "tests\/new\.test\.mjs"$/);
    const yes = r.change({ withUntracked: true });
    assert.equal(git(r.cwd, "count-objects", "-v"), objects, "no object is left in the checkout's store");
    assert.deepEqual(yes.files, ["tests/empty.txt", "tests/new.test.mjs"]);
    assert.doesNotMatch(yes.patch.toString(), /never|ignored/);
    assert.equal(applied(r, yes.patch)["tests/new.test.mjs"], "new\n");
    assert.equal(git(r.cwd, "status", "--porcelain"), before);
});

test("the form that is sent unpacks to the diff its hash names, and the largest change of one file fits", (t) => {
    const r = repo(t);
    r.put("src/a.ts", `${"line\n".repeat(CHANGE_MAX_BYTES / 6 - 100)}`);
    const c = r.change();
    assert.ok(c.patch.length > CHANGE_MAX_BYTES * 0.9);
    assert.match(c.packed, /^[A-Za-z0-9+/]+=*$/);
    assert.deepEqual(brotliDecompressSync(Buffer.from(c.packed, "base64")), c.patch);
});

test("a deleted file and a renamed one rebuild the tree, and the deleted names are listed", (t) => {
    const r = repo(t);
    git(r.cwd, "mv", "src/b.ts", "src/c.ts");
    fs.rmSync(path.join(r.cwd, "src/a.ts"));
    const c = r.change({ withUntracked: true });
    assert.deepEqual([c.files, c.deleted], [["src/a.ts", "src/b.ts", "src/c.ts"], ["src/a.ts", "src/b.ts"]]);
    const after = applied(r, c.patch);
    assert.deepEqual(Object.keys(after).sort(), [".gitignore", "package.json", "src/c.ts"]);
    assert.equal(after["src/c.ts"], "b\n");
});

test("a deleted file that could not be sent as an edit is refused too: a private name, a dependency file, a link, a binary", (t) => {
    for (const [file, make, why] of [
        [".env", (p) => fs.writeFileSync(p, "K=1\n"), /a private name/], ["package.json", () => {}, /the box installs/],
        ["src/link", (p) => fs.symlinkSync("a.ts", p), /not a regular file/], ["src/x.bin", (p) => fs.writeFileSync(p, "a\0b"), /a binary file/],
    ]) {
        const r = repo(t), at = path.join(r.cwd, file);
        make(at);
        git(r.cwd, "add", "-f", "-A");
        git(r.cwd, "commit", "-q", "--allow-empty", "-m", "holds it");
        const commit = git(r.cwd, "rev-parse", "HEAD").trim();
        fs.rmSync(at);
        assert.match(uncommittedChange({ cwd: r.cwd, commit }).refused ?? "", why, file);
    }
});

test("a person's git settings do not change the diff's form", (t) => {
    const r = repo(t);
    r.put("src/a.ts", "one\nedited\n");
    const plain = r.change().patch.toString();
    for (const [k, v] of [["diff.noprefix", "true"], ["diff.mnemonicPrefix", "true"], ["color.diff", "always"], ["diff.renames", "copies"], ["diff.context", "0"], ["diff.external", "false"], ["diff.relative", "true"]]) git(r.cwd, "config", k, v);
    assert.equal(r.change().patch.toString(), plain);
    assert.equal(uncommittedChange({ cwd: path.join(r.cwd, "src"), commit: r.commit }).patch.toString(), plain, "from a folder inside the checkout");
    assert.match(plain, /^diff --git a\/src\/a\.ts b\/src\/a\.ts\nindex [0-9a-f]{40}\.\.[0-9a-f]{40} 100644\n/);
});

// --- what is refused ---

test("a private name, a dependency file and a name the box does not take are refused by path, in any folder and case", () => {
    for (const p of [".env", ".env.local", ".env.example", "mobile/.env", ".env.d/x", "certs/a.pem", "A.PEM", "id_rsa", "keys/id_ed25519.pub", "tmp/notes.md", "docs/tmp/x.md", "scratchpad/a.mjs", "a/Scratchpad/b"]) assert.equal(changePathRefusal(p), "a private name", p);
    for (const p of ["package.json", "package-lock.json", ".npmrc"]) assert.match(changePathRefusal(p), /dependencies/, p);
    for (const p of ["a b.ts", "a\nb", "é.ts", "", "/etc/passwd", "../x", "a/../b", "a//b", "a;b", "./a"]) assert.match(changePathRefusal(p), /does not take/, JSON.stringify(p));
    for (const p of ["src/a.ts", "mobile/package.json", "src/environment.ts", "tests/template.test.mjs", "src/tmpl/a.ts", ".claude/skills/a/SKILL.md", "src/grid_id.ts"]) assert.equal(changePathRefusal(p), null, p);
});

test("a change of any other shape is refused and the file is named", (t) => {
    for (const [make, why] of [
        [(r) => fs.chmodSync(path.join(r.cwd, "src/b.ts"), 0o755), /"src\/b\.ts": its type or mode changed/],
        [(r) => { fs.rmSync(path.join(r.cwd, "src/b.ts")); fs.symlinkSync("a.ts", path.join(r.cwd, "src/b.ts")); }, /"src\/b\.ts": not a regular file/],
        [(r) => fs.symlinkSync("/etc/passwd", path.join(r.cwd, "src/link")), /"src\/link": not a regular file/],
        [(r) => r.put("src/b.ts", "a\0b"), /"src\/b\.ts": a binary file/],
        [(r) => r.put("package.json", "{\"a\":1}\n"), /"package\.json": the box installs/],
        [(r) => r.put(".env", "KEY=1\n"), /"\.env": a private name/],
        [(r) => { r.put("tmp/x.md", "x\n"); git(r.cwd, "add", "-f", "tmp/x.md"); }, /"tmp\/x\.md": a private name/],
        [(r) => { for (let i = 0; i <= CHANGE_MAX_FILES; i++) r.put(`src/n${i}.ts`, "x\n"); }, /201 files changed; the limit is 200/],
        [(r) => r.put("src/a.ts", `${"x".repeat(CHANGE_MAX_BYTES)}\n`), /the diff is \d+ bytes; the limit is 1048576/],
        [(r) => r.put("src/a.ts", `${randomBytes(CHANGE_MAX_PACKED).toString("hex")}\n`), /the compressed diff is \d+ characters; the limit is 110000/],
        [() => {}, /no uncommitted change/],
    ]) {
        const r = repo(t);
        make(r);
        const c = r.change({ withUntracked: true });
        assert.match(c.refused ?? "", why);
        assert.equal(c.patch, undefined);
    }
});

test("a commit git does not know, or a folder that is no checkout, is refused", (t) => {
    const r = repo(t);
    r.put("src/a.ts", "x\n");
    assert.match(uncommittedChange({ cwd: r.cwd, commit: "0".repeat(40) }).refused, /could not make the diff/);
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "box-patch-none-"));
    t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
    assert.match(uncommittedChange({ cwd: bare, commit: r.commit }).refused, /could not make the diff/);
});

test("an edit that size and time do not show is in the diff, with and without a new file beside it", (t) => {
    // guards: scripts/box-patch.mjs uncommittedChange (the copied index is newer than every file)
    for (const fresh of [false, true]) {
        const r = repo(t), file = path.join(r.cwd, "src/a.ts"), then = Math.floor(Date.now() / 1000) - 100;
        git(r.cwd, "config", "core.trustctime", "false");
        git(r.cwd, "config", "core.checkStat", "minimal");
        fs.utimesSync(file, then, then);
        git(r.cwd, "update-index", "--refresh");
        r.put("src/a.ts", "ONE\ntwo\n");
        fs.utimesSync(file, then, then);
        fs.utimesSync(path.join(r.cwd, ".git/index"), then, then);
        if (fresh) r.put("src/new.ts", "new\n");
        const c = r.change({ withUntracked: fresh });
        assert.deepEqual(c.files, fresh ? ["src/a.ts", "src/new.ts"] : ["src/a.ts"]);
        assert.match(c.patch.toString(), /\+ONE/);
    }
});

test("every name on the shared list is refused in any folder and case, and so is anything under a folder of that name", () => {
    const { names } = JSON.parse(fs.readFileSync(new URL("../scripts/box-private-names.json", import.meta.url), "utf8"));
    for (const p of [".env", ".env.local", "prod.env", ".envrc", "a.pem", "server.key", "certs/a.p12", "app.keystore", "id_rsa", ".netrc", ".dev.vars", ".ssh/config", "credentials.json", "secrets.json", "settings.local.json", "tmp/x", "scratchpad/x"]) for (const q of [p, `mobile/${p}`, p.toUpperCase(), `${p}/inner.txt`]) assert.equal(changePathRefusal(q), "a private name", q);
    for (const p of ["mobile/.npmrc", "a/.NPMRC"]) assert.equal(changePathRefusal(p), "a private name", p);
    for (const p of ["src/key.ts", "src/keys/a.ts", "src/credentials.ts", "src/env.ts", ".claude/settings.json", "docs/ssh.md", "xenv"]) assert.equal(changePathRefusal(p), null, p);
    // The list is what the check uses: each entry refuses a name made from it.
    for (const n of names) assert.equal(changePathRefusal(`dir/${n.replaceAll("*", "x")}`), "a private name", n);
});

test("a path the ignore rules match is refused staged, force-added or committed after the base, with the flag too", (t) => {
    for (const how of ["staged", "committed"]) {
        const r = repo(t);
        r.put("ignored/x.ts", "x\n");
        git(r.cwd, "add", "-f", "ignored/x.ts");
        if (how === "committed") git(r.cwd, "commit", "-q", "-m", "second");
        const c = r.change({ withUntracked: true });
        assert.match(c.refused ?? "", /"ignored\/x\.ts": git ignores it/, how);
        assert.equal(c.patch, undefined);
    }
});

test("a new file needs the flag until it is in a commit", (t) => {
    for (const add of [["add"], ["add", "-N"]]) {
        const r = repo(t);
        r.put("src/new.ts", "new\n");
        git(r.cwd, ...add, "src/new.ts");
        assert.match(r.change().refused ?? "", /^1 new file\(s\) in no commit are not sent without --with-untracked: "src\/new\.ts"$/, add.join(" "));
        assert.deepEqual(r.change({ withUntracked: true }).files, ["src/new.ts"]);
        git(r.cwd, "add", "src/new.ts");
        git(r.cwd, "commit", "-q", "-m", "second");
        assert.deepEqual(r.change().files, ["src/new.ts"], "committed after the base");
    }
});

test("an edit made while the diff is built is in neither the list nor the diff", (t) => {
    const r = repo(t), bin = fs.mkdtempSync(path.join(os.tmpdir(), "box-patch-bin-")), real = execFileSync("which", ["git"], { encoding: "utf8" }).trim(), was = process.env.PATH;
    t.after(() => { process.env.PATH = was; fs.rmSync(bin, { recursive: true, force: true }); });
    r.put("src/a.ts", "one\nedited\n");
    // A git that edits another file as soon as it has answered with the list of changed files.
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\n"${real}" "$@"; code=$?\ncase " $* " in *" --raw "*) echo late > "${r.cwd}/src/b.ts";; esac\nexit $code\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${was}`;
    const c = r.change();
    process.env.PATH = was;
    assert.equal(fs.readFileSync(path.join(r.cwd, "src/b.ts"), "utf8"), "late\n", "the edit was made");
    assert.deepEqual(c.files, ["src/a.ts"]);
    assert.doesNotMatch(c.patch.toString(), /late|src\/b\.ts/);
});

test("a file git was told not to look at is refused by name, changed or not", (t) => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
        const r = repo(t);
        r.put("src/a.ts", "changed\n");
        r.put("src/b.ts", "changed too\n");
        git(r.cwd, "update-index", flag, "src/b.ts");
        assert.match(r.change().refused, /"src\/b\.ts": git was told not to look at its changes/, flag);
    }
});
