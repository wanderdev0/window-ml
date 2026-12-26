// tests/genre-claims.test.mjs — the GENRES table's claims in scripts/test-genres.mjs: a new redteam-* row lands under
// `redteam` with no edit, a row the CPython gate names is not claimed twice, and the redteam-*python* nudge fires.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { duplicateObjectKeys } from "../scripts/js-scan.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TESTS = path.join(ROOT, "tests");
const TEST_GENRES_JS = path.join(ROOT, "scripts", "test-genres.mjs");

/**
 * `node scripts/test.mjs --list` parsed into genre name -> the set of files it claims. The flag exits before the
 * test-slot acquire, so this is queue-free and cheap — and it runs the redteam getter exactly as the suite does.
 */
function listedGenres(root = ROOT) {
    const out = execFileSync(process.execPath, [path.join(root, "scripts", "test.mjs"), "--list"], { cwd: root, encoding: "utf8" });
    const genres = new Map();
    let name = null;
    for (const line of out.split("\n")) {
        const header = line.match(/^(\S+) — .* \((\d+) files\)$/);
        if (header) {
            name = header[1];
            genres.set(name, new Set());
            continue;
        }
        if (name && line.startsWith("  ")) {
            for (const f of line.trim().split(/\s+/)) if (f) genres.get(name).add(f);
        }
    }
    return genres;
}

/**
 * A tree of its own for a probe file: the runner's scripts copied (they find tests/ from their own path) and every entry
 * of tests/ linked. A probe written into the repo's tests/ is seen by whatever lists that folder at the same moment:
 * tests/test-shards.test.mjs failed on it. Returns the root and `add(folder, name, text)`; removed when the test ends.
 */
function probeTree(t) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wml-genre-probe-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.copyFileSync(path.join(ROOT, ".nvmrc"), path.join(root, ".nvmrc"));
    fs.cpSync(path.join(ROOT, "scripts"), path.join(root, "scripts"), { recursive: true });
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
    fs.mkdirSync(path.join(root, "tests"));
    for (const name of fs.readdirSync(TESTS)) fs.symlinkSync(path.join(TESTS, name), path.join(root, "tests", name));
    const add = (folder, name, text) => {
        fs.writeFileSync(path.join(root, folder, name), text);
        assert.ok(!fs.existsSync(path.join(ROOT, folder, name)), `the probe is not in the repo's own ${folder}/`);
    };
    return { root, add };
}
/** A trivially passing test file. */
const ROW = 'import test from "node:test";\ntest("genre probe: trivially true", () => {});\n';

/** Run `--check-genres`, return its exit error (null when it passes). */
function checkGenres(root = ROOT) {
    try {
        execFileSync(process.execPath, [path.join(root, "scripts", "test.mjs"), "--check-genres"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        return null;
    } catch (e) {
        return e;
    }
}

// --- a new redteam row is claimed with no edit to the table ---
test("a new tests/redteam-*.test.mjs file is claimed by `redteam` and by no other genre", (t) => {
    const { root, add } = probeTree(t);
    add("tests", "redteam-zz-genre-probe.test.mjs", ROW);
    const genres = listedGenres(root);
    assert.ok(genres.get("redteam")?.has("redteam-zz-genre-probe.test.mjs"), "redteam claims the new row with no edit to test.mjs");
    for (const [name, files] of genres) {
        if (name === "redteam") continue;
        assert.ok(!files.has("redteam-zz-genre-probe.test.mjs"), `${name} claims it too`);
    }
});

// --- a row the CPython gate names runs once, in the python genre ---
test("redteam-hard-python-cancel.test.mjs is claimed by `python` and not also by `redteam`", () => {
    const genres = listedGenres();
    assert.ok(genres.get("python")?.has("redteam-hard-python-cancel.test.mjs"), "python claims it (the row needs real CPython)");
    assert.ok(!genres.get("redteam")?.has("redteam-hard-python-cancel.test.mjs"), "redteam does not claim it too");
});

// --- the redteam-*python* nudge beside the cluster check ---
test("--check-genres refuses a redteam-*python* row no python genre names", (t) => {
    const { root, add } = probeTree(t);
    assert.equal(checkGenres(root), null, "the tree passes before the stray file is there");
    add("tests", "redteam-zz-python-probe.test.mjs", ROW);
    const failed = checkGenres(root);
    assert.ok(failed, "--check-genres exits nonzero");
    assert.match(`${failed.stdout}${failed.stderr}`, /redteam-zz-python-probe\.test\.mjs/, "the refusal names the stray file");
});

test("--check-genres passes on the tree as it stands", () => {
    assert.equal(checkGenres(), null, "the tree as it stands passes both checks");
});

// --- a duplicate genre key in the source is refused ---
test("duplicateObjectKeys names a repeated top-level key, and ignores nested keys, strings, comments and regexes", () => {
    const src = `const GENRES = {
    // fetch: { about: "commented out" },
    a: { about: "x", files: ["x"], get files() { return ALL.filter((f) => /^a-.*\\.test\\.mjs$/.test(f)); } },
    "b": { about: "colon: comma, { brace }", fetch: "nested", files: [] },
    fetch: { about: "a { not a block }", files: ["fetch-target.test.mjs"] },
    fetch: { about: "dup", files: [] },
    "b": { about: "dup quoted", files: [] },
};
`;
    assert.deepEqual(duplicateObjectKeys(src, "GENRES"), ["b", "fetch"], "the repeated identifier key and the repeated quoted key");
    assert.deepEqual(duplicateObjectKeys(src.replace('    fetch: { about: "dup", files: [] },\n', "").replace('    "b": { about: "dup quoted", files: [] },\n', ""), "GENRES"), [], "a unique table is clean");
});

test("scripts/test-genres.mjs refuses a duplicate genre key in its source before anything runs", (t) => {
    assert.deepEqual(duplicateObjectKeys(fs.readFileSync(TEST_GENRES_JS, "utf8"), "GENRES"), [], "the tree as it stands has no duplicate key");
    const { root, add } = probeTree(t);
    const src = fs.readFileSync(TEST_GENRES_JS, "utf8");
    const anchor = "    ext: {";
    assert.ok(src.includes(anchor), "the probe anchor exists in scripts/test-genres.mjs");
    add("scripts", "zz-genres-dup-probe.mjs", src.replace(anchor, '    fetch: { about: "duplicate probe", files: [] },\n' + anchor));
    const r = spawnSync(process.execPath, [path.join(root, "scripts", "zz-genres-dup-probe.mjs")], { cwd: root, encoding: "utf8" });
    assert.notEqual(r.status, 0, "the duplicate-key copy exits nonzero");
    assert.match(`${r.stdout}${r.stderr}`, /GENRES lists 1 genre key\(s\) more than once: fetch/, "the refusal names the duplicate key");
});
