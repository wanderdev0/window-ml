// merge-ratchet.test.mjs — the pre-commit ratchets during a MERGE commit: a change counts as new only when it is
// new against BOTH parents. Loose on what the other parent brought in; strict on what the conflict edit itself adds.
//
// Every script that takes `--new <base> --staged` is exercised against a real conflicted merge, with the hook's
// own arguments: a merge that brings in main's offending item passes, and a conflict resolution that adds one
// fails. The hook wiring is pinned separately with a fake `node` on PATH.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = join(REPO, "scripts");
const HOOK = join(REPO, ".githooks", "pre-commit");

function writeTree(root, files) {
    for (const [rel, body] of Object.entries(files)) {
        mkdirSync(join(root, dirname(rel)), { recursive: true });
        writeFileSync(join(root, rel), body);
    }
}

/** A temp repo with a real conflicted merge of `main` into `feat`, resolved and staged. */
function mergeFixture({ base = {}, main = {}, branch = {}, resolved = {}, copy = [] }) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "merge-ratchet-")));
    try {
        if (copy.length) {
            mkdirSync(join(root, "scripts"), { recursive: true });
            for (const name of copy) {
                writeFileSync(join(root, "scripts", name), readFileSync(join(SCRIPTS, name), "utf8"));
            }
        }
        const git = (...args) => execFileSync("git",
            ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
            { cwd: root, encoding: "utf8" }).trim();
        git("init", "-q", "-b", "main");
        writeTree(root, { ...base, "conflict.txt": "base\n" });
        git("add", "-A");
        git("commit", "-qm", "base");
        git("checkout", "-qb", "feat");
        writeTree(root, { ...branch, "conflict.txt": "branch side\n" });
        git("add", "-A");
        git("commit", "-qm", "branch");
        const head = git("rev-parse", "HEAD");
        git("checkout", "-q", "main");
        writeTree(root, { ...main, "conflict.txt": "main side\n" });
        git("add", "-A");
        git("commit", "-qm", "main");
        const mergeHead = git("rev-parse", "HEAD");
        git("checkout", "-q", "feat");
        // --no-ff: a host or image that configures merge.ff=only must still start the merge and conflict.
        const merged = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "merge", "--no-ff", "--no-edit", "main"], { cwd: root, encoding: "utf8" });
        assert.equal(merged.status, 1, `fixture merge must conflict:\n${merged.stdout}\n${merged.stderr}`);
        writeTree(root, { ...resolved, "conflict.txt": "resolved\n" });
        git("add", "-A");
        assert.equal(git("rev-parse", "-q", "--verify", "MERGE_HEAD"), mergeHead);
        return {
            root, git, head, mergeHead,
            run: (script, ...args) => {
                const r = spawnSync(process.execPath, [join(root, "scripts", script), ...args],
                    { cwd: root, encoding: "utf8" });
                return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
            },
            stop: () => rmSync(root, { recursive: true, force: true }),
        };
    } catch (err) {
        rmSync(root, { recursive: true, force: true });
        throw err;
    }
}

const TEST_MAIN = `// from-main.test.mjs — a test file main added.
test("from main, no section", () => {});
// --- a section ---
test("sectioned", () => {});
`;
const TEST_CONFLICT = `// conflict.test.mjs — added while resolving the merge.
test("from the conflict edit", () => {});
// --- a section ---
test("sectioned", () => {});
`;
const TEST_BRANCH = `// from-branch.test.mjs — a test file the branch already had.
test("from the branch, no section", () => {});
// --- a section ---
test("sectioned", () => {});
`;
const SRC_BASE = `// base.ts — base module.

/** A base value. */
export const baseValue = 1;
`;
const INDEX_BASE = {
    "src/base.ts": SRC_BASE,
    "src/sidebar/sidebar.css": "/* base */\n.base { color: red; }\n",
};
const CSS_BASE = "/* base */\n.base { color: red; }\n";
const JSDOC_STRANDED = `/** Stranded block. */
/** Documented. */
export const value = 1;
`;
const STATE_STORE = (name) => `// conflict.ts — added while resolving the merge.\nconst ${name} = new Map();\n`;
const STATE_MOVED_ON_OTHER_SIDE = `// from-main.ts — main added this store.\nconst movedStore = new Map();\n`;

// Each row: the script, the modules it imports, what main brings in (must pass), what the branch already had
// before the merge (must pass), what the conflict edit adds (must fail), and the output that proves each outcome.
const CASES = [
    {
        script: "test-index.mjs",
        copy: ["test-index.mjs", "js-scan.mjs"],
        main: { "tests/from-main.test.mjs": TEST_MAIN },
        branch: { "tests/from-branch.test.mjs": TEST_BRANCH },
        resolved: { "tests/conflict.test.mjs": TEST_CONFLICT },
        passOut: /every test added since the index is under a section/,
        failOut: /tests\/conflict\.test\.mjs:2\tfrom the conflict edit\tunder no section/,
    },
    {
        script: "index.mjs",
        copy: ["index.mjs"],
        base: INDEX_BASE,
        main: { "src/from-main.ts": "// from-main.ts — main added this.\n\nexport function fromMainUndoc(): number { return 1; }\n" },
        branch: { "src/from-branch.ts": "// from-branch.ts — the branch already had this.\n\nexport function fromBranchUndoc(): number { return 3; }\n" },
        resolved: { "src/conflict.ts": "// conflict.ts — added while resolving the merge.\n\nexport function conflictUndoc(): number { return 2; }\n" },
        passOut: /index: everything added since .* is documented\./,
        failOut: /function\tconflictUndoc\t.*NO DOCSTRING/,
    },
    {
        script: "index.mjs",
        label: "index.mjs (css)",
        copy: ["index.mjs"],
        base: INDEX_BASE,
        main: { "src/sidebar/sidebar.css": `${CSS_BASE}.from-main { color: blue; }\n` },
        branch: { "src/sidebar/sidebar.css": `${CSS_BASE}.from-branch { color: green; }\n` },
        resolved: { "src/sidebar/sidebar.css": `${CSS_BASE}.conflict { color: purple; }\n` },
        passOut: /index: everything added since .* is documented\./,
        failOut: /css\t\.conflict\t— NO COMMENT/,
    },
    {
        script: "check-jsdoc.mjs",
        copy: ["check-jsdoc.mjs"],
        base: { "src/base.ts": SRC_BASE },
        main: { "src/from-main.ts": JSDOC_STRANDED },
        branch: { "src/from-branch.ts": JSDOC_STRANDED },
        resolved: { "src/conflict.ts": JSDOC_STRANDED },
        passOut: /check-jsdoc: the documentation this change touches matches its declarations\./,
        failOut: /src\/conflict\.ts:1\tORPHANED\tstranded/,
    },
    {
        script: "check-state.mjs",
        copy: ["check-state.mjs", "js-scan.mjs"],
        base: { "src/base.ts": SRC_BASE },
        main: { "src/from-main.ts": STATE_STORE("fromMainStore") },
        branch: { "src/from-branch.ts": STATE_STORE("fromBranchStore") },
        resolved: { "src/conflict.ts": STATE_STORE("conflictStore") },
        passOut: /check-state: every store this change adds says where its state belongs\./,
        failOut: /src\/conflict\.ts:2\tconflictStore\tneither declared nor marked/,
    },
    {
        script: "check-doc-links.mjs",
        copy: ["check-doc-links.mjs"],
        base: { "README.md": "# Base\n\nNothing named here is a path.\n" },
        main: { "docs/from-main.md": "Main's doc names `src/from-main-missing.ts`.\n" },
        branch: { "docs/from-branch.md": "The branch doc names `src/from-branch-missing.ts`.\n" },
        resolved: { "docs/conflict.md": "The conflict doc names `src/conflict-missing.ts`.\n" },
        passOut: /check-doc-links: every link resolves\./,
        failOut: /docs\/conflict\.md:1\tsrc\/conflict-missing\.ts/,
    },
];

// --- what the ratchets count as new during a merge (one row per script) ---

test("check-state.mjs (moved from the other parent): a store main added and the resolution moves to another file is not new", () => {
    // The store already exists on main and the resolution moves it into a new file: its name is in `before`
    // only through the other parent, so dropping that parent would count the move as a new store.
    const fx = mergeFixture({
        base: { "src/base.ts": SRC_BASE },
        main: { "src/from-main.ts": STATE_MOVED_ON_OTHER_SIDE },
        resolved: { "src/from-main.ts": SRC_BASE, "src/conflict.ts": STATE_MOVED_ON_OTHER_SIDE },
        copy: ["check-state.mjs", "js-scan.mjs"],
    });
    try {
        const r = fx.run("check-state.mjs", "--new", fx.head, "--also", fx.mergeHead, "--staged");
        assert.equal(r.status, 0, r.out);
        assert.match(r.out, /check-state: every store this change adds says where its state belongs\./);
        assert.doesNotMatch(r.out, /movedStore/);
    } finally { fx.stop(); }
});

for (const c of CASES) {
    const label = c.label ?? c.script;
    const args = (fx) => ["--new", fx.head, "--also", fx.mergeHead, "--staged"];

    test(`${label}: a merge bringing in main's offending item passes`, () => {
        const fx = mergeFixture({ base: c.base, main: c.main, copy: c.copy });
        try {
            const r = fx.run(c.script, ...args(fx));
            assert.equal(r.status, 0, r.out);
            assert.match(r.out, c.passOut);
            assert.doesNotMatch(r.out, /from-main|fromMain/);
        } finally { fx.stop(); }
    });

    test(`${label}: the branch's own offending item already on HEAD is not new in the merge commit`, () => {
        const fx = mergeFixture({ base: c.base, branch: c.branch, copy: c.copy });
        try {
            const r = fx.run(c.script, ...args(fx));
            assert.equal(r.status, 0, r.out);
            assert.match(r.out, c.passOut);
            assert.doesNotMatch(r.out, /from-branch|fromBranch/);
        } finally { fx.stop(); }
    });

    test(`${label}: a conflict edit that itself adds the offending item still fails`, () => {
        const fx = mergeFixture({ base: c.base, resolved: c.resolved, copy: c.copy });
        try {
            const r = fx.run(c.script, ...args(fx));
            assert.equal(r.status, 1, r.out);
            assert.match(r.out, c.failOut);
        } finally { fx.stop(); }
    });
}

// Main brings one offending item while the branch already has its own in HEAD: both are old, so the merge passes.
// (The css row is left out: its two sides edit the same lines of one file, so there is no clean combined fixture.)
for (const c of CASES.filter((x) => x.label !== "index.mjs (css)")) {
    const label = c.label ?? c.script;
    test(`${label}: main's offending item and the branch's own item in one merge both pass`, () => {
        const fx = mergeFixture({ base: c.base, main: c.main, branch: c.branch, copy: c.copy });
        try {
            const r = fx.run(c.script, "--new", fx.head, "--also", fx.mergeHead, "--staged");
            assert.equal(r.status, 0, r.out);
            assert.match(r.out, c.passOut);
            assert.doesNotMatch(r.out, /from-main|fromMain|from-branch|fromBranch/);
        } finally { fx.stop(); }
    });
}

// --- the pre-commit hook passes both parents ---

function runHook(root) {
    const bin = mkdtempSync(join(tmpdir(), "fake-node-"));
    const log = join(bin, "calls.log");
    const shim = join(bin, "node");
    writeFileSync(shim, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$FAKE_NODE_LOG"\n`);
    chmodSync(shim, 0o755);
    try {
        execFileSync("sh", [HOOK], {
            cwd: root,
            env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_NODE_LOG: log },
            encoding: "utf8",
        });
        return readFileSync(log, "utf8").split("\n").filter(Boolean);
    } finally { rmSync(bin, { recursive: true, force: true }); }
}

test("pre-commit: a merge commit runs every ratchet with --new HEAD --also MERGE_HEAD --staged", () => {
    const fx = mergeFixture({
        resolved: {
            "tests/hook.test.mjs": "// hook.test.mjs — staged so the test ratchet runs.\n",
            "src/hook.ts": "// hook.ts — staged so the source ratchets run.\n",
        },
    });
    try {
        const calls = runHook(fx.root);
        for (const script of ["test-index.mjs", "index.mjs", "check-jsdoc.mjs", "check-state.mjs", "check-doc-links.mjs"]) {
            const call = calls.find((l) => l.startsWith(`scripts/${script} --new `));
            assert.ok(call, `hook ran ${script}: ${calls.join("\n")}`);
            assert.equal(call, `scripts/${script} --new ${fx.head} --staged --also ${fx.mergeHead}`);
        }
    } finally { fx.stop(); }
});

test("pre-commit: an ordinary commit keeps the merge-base and passes no --also", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "hook-plain-")));
    try {
        const git = (...args) => execFileSync("git",
            ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args],
            { cwd: root, encoding: "utf8" }).trim();
        git("init", "-q", "-b", "main");
        writeTree(root, { "README.md": "# Base\n" });
        git("add", "-A");
        git("commit", "-qm", "base");
        const base = git("rev-parse", "HEAD");
        git("update-ref", "refs/remotes/origin/main", base);
        git("checkout", "-qb", "feat");
        writeTree(root, {
            "tests/hook.test.mjs": "// hook.test.mjs — staged so the test ratchet runs.\n",
            "src/hook.ts": "// hook.ts — staged so the source ratchets run.\n",
        });
        git("add", "-A");
        const calls = runHook(root);
        for (const script of ["test-index.mjs", "index.mjs", "check-jsdoc.mjs", "check-state.mjs", "check-doc-links.mjs"]) {
            const call = calls.find((l) => l.startsWith(`scripts/${script} --new `));
            assert.ok(call, `hook ran ${script}: ${calls.join("\n")}`);
            assert.equal(call, `scripts/${script} --new ${base} --staged`);
        }
        assert.ok(!calls.some((l) => l.includes("--also")), calls.join("\n"));
    } finally { rmSync(root, { recursive: true, force: true }); }
});
