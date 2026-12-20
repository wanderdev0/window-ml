// sh-breadth.test.mjs — what a lifted sh policy tree admits, derived over the manifests (src/shell/sh-breadth.ts): the pin,
// the dimensions, the warnings and the atom cap. The derivation may overstate; these rows check it never understates,
// by enumerating every cell a tree's constants induce and judging each with the tree's own verdict. Slice 1 of #2512.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { liftPolicy, CONSUMER_FIELDS } = await import("../src/readonly-exec/policy-lift.ts");
const { treeVerdict } = await import("../src/readonly-exec/policy-tree.ts");
const { deriveBreadth, programPin, BREADTH_ATOM_CAP } = await import("../src/shell/sh-breadth.ts");
const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
const { putFacts } = await import("../src/shell/sh-put.ts");
const { cells, asView } = await import("./fixtures/policy-tree-cells.mjs");

const corpus = JSON.parse(fs.readFileSync(new URL("./fixtures/policy-corpus.json", import.meta.url), "utf8"));
const lift = (src) => { const r = liftPolicy(src, "sh"); assert.ok(r.tree, `${src}: ${r.why}`); return r.tree; };
const shTrees = [...new Set(corpus.policies.filter((e) => e.consumer === "sh").map((e) => e.src))]
    .map((src) => ({ src, tree: liftPolicy(src, "sh").tree })).filter((e) => e.tree);
const ROOT = CONSUMER_FIELDS.sh;

/** The puts a host can answer: a new file, an existing one, a nested one, one at a secret-looking name. */
const PUTS = [
    { path: "/r/new.txt", root: "/r", rel: "new.txt", exists: false },
    { path: "/r/old.txt", root: "/r", rel: "old.txt", exists: true },
    { path: "/r/a/b/c.txt", root: "/r", rel: "a/b/c.txt", exists: false },
    { path: "/r/.env", root: "/r", rel: ".env", exists: false },
].map((p) => putFacts({ ...p, size: 3, existingSize: p.exists ? 9 : null, tilde: [] }, { name: "f.txt", type: "text/plain", sha256: "0".repeat(64) }));

/** Whether a value is in an admitted set. */
const covers = (adm, v) => typeof v === "string" && (adm.values.includes(v) || adm.prefixes.some((p) => (p.startsWith(".") ? v.endsWith(p) : v.startsWith(p))) || adm.other);

// --- the pin ---

test("a tree pins its program only when every call it admits names one of its own non-empty literals", () => {
    const pinned = [
        '(c) => c.argv[0] === "git"',
        '(c) => ["git", "ls"].includes(c.argv[0]) && c.cwd.inRoot',
        '(c) => c.program.path === "/usr/bin/git"',
        '(c) => c.argv[0] === "git" || c.program.path === "/usr/bin/git"',
        '(c) => c.argv[0] === "git" && c.argv[1].startsWith("--format=")',
        '(c) => c.argv[0] === "rg" ? c.cwd.inRoot : c.argv[0] === "ls"',
    ];
    const open = [
        "(c) => true",
        '(c) => c.argv[0] !== "rm"',
        '(c) => c.argv[0].startsWith("g")',
        '(c) => c.argv[0] === ""',
        '(c) => ["", "git"].includes(c.argv[0])',
        '(c) => c.argv[0] === "git" || c.cwd.inRoot',
        '(c) => c.program.path.startsWith("/usr/bin/")',
        '(c) => c.argv.some((a) => a.startsWith("git"))',
        '(c) => c.argv.length === 0',
        '(c) => c.argv[0] === undefined',
        '(c) => !(c.argv[0] === "git")',
    ];
    for (const src of pinned) assert.equal(programPin(lift(src)), true, `${src} pins its program`);
    for (const src of open) assert.equal(programPin(lift(src)), false, `${src} leaves the program open`);
});

test("no pinned tree admits a put, judged by the tree's own verdict on the facts a put really has", () => {
    let n = 0;
    for (const { src, tree } of shTrees) {
        if (!programPin(tree)) continue;
        n++;
        for (const f of PUTS) for (const eff of ["allow", "deny", "ask"]) assert.equal(treeVerdict(tree, asView(f), ROOT, eff), false, `${src} admits the put to ${f.put.path}`);
    }
    assert.ok(n >= 10, `the corpus has pinned sh trees (${n})`);
    // Positive control: a tree that leaves the program open does admit one.
    assert.equal(treeVerdict(lift("(c) => c.cwd.inRoot"), asView(PUTS[0]), ROOT, "allow"), true);
});

// --- the breadth never understates ---

test("every cell a lifted corpus tree admits is inside its derived breadth, dimension by dimension", () => {
    let checked = 0;
    for (const { src, tree } of shTrees) {
        const b = deriveBreadth(tree, SHIPPED_MANIFESTS);
        if (b.overCap) continue;
        let list;
        try { list = cells(tree, "sh"); } catch { continue; }
        for (const f of list) {
            if (!treeVerdict(tree, asView(f), ROOT, "deny")) continue;
            checked++;
            const where = `${src}\n  on ${JSON.stringify(f)}`;
            if (f.argv.length) assert.ok(covers(b.program, f.argv[0]), `program ${where}`);
            assert.ok(covers(b.programPath, f.program.path), `program.path ${where}`);
            for (const { index, admitted } of b.args) if (index < f.argv.length) assert.ok(covers(admitted, f.argv[index]), `argv[${index}] ${where}`);
            const top = Math.max(...b.argCount.values, -1);
            assert.ok(b.argCount.values.includes(f.argv.length) || (b.argCount.more && f.argv.length > top), `count ${where}`);
            if (f.paths.length) assert.ok(b.paths.some, `paths ${where}`);
            if (f.paths.some((p) => !p.inRoot)) assert.ok(b.paths.outsideRoot, `outside-root path ${where}`);
            if (f.paths.some((p) => p.secret)) assert.ok(b.paths.secret, `secret path ${where}`);
            if (!f.cwd.inRoot) assert.ok(b.cwd.outsideRoot, `cwd ${where}`);
            assert.ok(covers(b.cwd.path, f.cwd.path), `cwd.path ${where}`);
            assert.ok(b.repoConfigRunsCode.includes(f.repoConfigRunsCode), `repoConfigRunsCode ${where}`);
            assert.ok(b.placement.includes(f.placement), `placement ${where}`);
            assert.ok(b.mode.includes(f.mode), `mode ${where}`);
        }
    }
    assert.ok(checked > 1000, `admitted cells checked (${checked})`);
});

test("a dimension the tree closes is said to be closed", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "git" && ["status", "log"].includes(c.argv[1]) && c.argv.length === 2 && c.paths.every((p) => p.inRoot && !p.secret) && c.cwd.inRoot && c.repoConfigRunsCode === false && c.placement === "host-sandbox"'), SHIPPED_MANIFESTS);
    assert.deepEqual(b.program, { values: ["git"], prefixes: [], other: false });
    assert.deepEqual(b.args, [{ index: 1, admitted: { values: ["status", "log"], prefixes: [], other: false } }]);
    assert.deepEqual(b.argCount, { values: [2], more: false });
    assert.deepEqual(b.paths, { some: true, outsideRoot: false, secret: false });
    assert.equal(b.cwd.outsideRoot, false);
    assert.deepEqual(b.repoConfigRunsCode, [false]);
    assert.deepEqual(b.placement, ["host-sandbox"]);
    assert.deepEqual(b.mode, ["host", "container"]);
    assert.deepEqual(b.warnings, [], "exactly two arguments leaves no room for a flag, and every path is in a root and not secret");
    assert.equal(b.pinned, true);
    assert.deepEqual(deriveBreadth(lift('(c) => c.argv[0] === "ls" && c.paths.length === 0'), SHIPPED_MANIFESTS).paths, { some: false, outsideRoot: false, secret: false });
});

// --- the warnings ---

test("the warnings name each runner, writing, network and path flag the tree leaves room for, and the open path dimensions", () => {
    const kinds = (src) => deriveBreadth(lift(src), SHIPPED_MANIFESTS).warnings;
    const git = kinds('(c) => c.argv[0] === "git"');
    const has = (ws, kind, flag) => ws.some((w) => w.kind === kind && (flag === undefined || w.flag === flag));
    assert.ok(has(git, "runner", "-c"), "git -c runs a program");
    assert.ok(git.some((w) => w.kind === "writes"), "some git flag writes");
    assert.ok(git.some((w) => w.kind === "path-flag"), "some git flag names a path");
    assert.ok(has(git, "outside-root") && has(git, "secret-path"), "paths are open");
    const find = kinds('(c) => c.argv[0] === "find"');
    assert.ok(has(find, "runner", "-exec"), "find -exec runs a program");
    // A flag excluded by the tree is not warned about.
    const noC = kinds('(c) => c.argv[0] === "git" && !c.argv.some((a) => a.startsWith("-c"))');
    assert.ok(!has(noC, "runner", "-c"), "git -c is excluded");
    // A program no manifest knows has no flags to warn about, only its paths.
    assert.deepEqual(kinds('(c) => c.argv[0] === "nosuchprog" && c.paths.every((p) => p.inRoot && !p.secret) && c.cwd.inRoot'), []);
});

test("the warnings carry only the manifest's flag names and the tree's own program constants", () => {
    for (const { src, tree } of shTrees) {
        const b = deriveBreadth(tree, SHIPPED_MANIFESTS);
        if (b.overCap) continue;
        for (const w of b.warnings) {
            if (!("flag" in w)) continue;
            assert.ok(b.program.values.includes(w.program), `${src}: ${w.program}`);
            assert.doesNotMatch(JSON.stringify(w), /\\u0000/, `${src}: no fresh value reaches a warning`);
        }
    }
});

// --- the cap and the cost ---

test("past the atom cap nothing is derived", () => {
    const atoms = (n) => '(c) => c.argv[0] === "git" && ' + Array.from({ length: n - 1 }, (_, i) => `c.argv[1] !== "x${i}"`).join(" && ");
    assert.equal(deriveBreadth(lift(atoms(BREADTH_ATOM_CAP)), SHIPPED_MANIFESTS).overCap, false);
    assert.deepEqual(deriveBreadth(lift(atoms(BREADTH_ATOM_CAP + 1)), SHIPPED_MANIFESTS), { overCap: true, atoms: BREADTH_ATOM_CAP + 1 });
    assert.equal(BREADTH_ATOM_CAP, 24);
});

test("the breadth of the widest shipped program, any subcommand, is derived well inside the card's budget", () => {
    const tree = lift('(c) => c.argv[0] === "gh"');
    const t0 = performance.now();
    const b = deriveBreadth(tree, SHIPPED_MANIFESTS);
    const ms = performance.now() - t0;
    assert.ok(b.warnings.length > 0);
    assert.ok(ms < 500, `gh took ${ms.toFixed(0)} ms (the card's whole budget is 1 s)`);
});
