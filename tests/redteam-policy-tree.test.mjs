// redteam-policy-tree.test.mjs — RED TEAM (redteam-e3): what a hostile model, or a hand-made tree, must not get past
// the policy tree's renderer (src/readonly-exec/policy-tree.ts) and the sh breadth derivation (src/shell/sh-breadth.ts).
// Slice 1 of #2512. Properties: a rendered predicate never judges a call differently from its tree, for allow, deny and
// a null read; renderSentence stays one line with every constant quoted as data; deriveBreadth never understates a
// dimension or a runner/writes/network/path-flag warning; programPin never holds for a put or an open program; past the
// atom cap nothing is derived.
//
// Breadth shapes probed and holding (no red row): bare and separate-value flags, repeated flags, flags after `--` (an
// operand to describeCall) and a flag token given as another flag's value (not parsed as a flag; breadth may overstate);
// optionalValue warning flags (none in the shipped manifests; bare form warns, exact =value is R1 for stored manifests);
// find primaries (exact only; no cluster or attached spellings); a program reached as ./git, /opt/bin/git or by
// program.path alone (basename manifest resolution; existing E4 row), argv[0] and program.path naming different
// programs (both warn, overstatement allowed), a direct script argv[0] and wrapper programs with no manifest (unannotated
// by design; R8 asks the breadth to say so); paths through relative, parent, prefix or symlink-name facts (574
// every/some negation combinations over cells found no understated dimension or warning); and the breadth dimensions
// over negated every/some, nested negations, length tests, two programs, free argv positions, startsWith/includes
// fragments, and false/true trees (the cell oracle).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { liftPolicy, CONSUMER_FIELDS } = await import("../src/readonly-exec/policy-lift.ts");
const { renderPredicate, renderSentence, treeVerdict, evalTree } = await import("../src/readonly-exec/policy-tree.ts");
const { evalPolicy } = await import("../src/readonly-exec.ts");
const { deriveBreadth, programPin, BREADTH_ATOM_CAP } = await import("../src/shell/sh-breadth.ts");
const { SHIPPED_MANIFESTS, manifestFor } = await import("../src/shell/sh-call.ts");
const { putFacts } = await import("../src/shell/sh-put.ts");
const { cells, asView } = await import("./fixtures/policy-tree-cells.mjs");

const ROOT = CONSUMER_FIELDS.sh;
const lift = (src, consumer = "sh") => { const r = liftPolicy(src, consumer); assert.ok(r.tree, `${src}: ${r.why}`); return r.tree; };
const sortedWarnings = (ws) => ws.map((w) => JSON.stringify(w)).sort();

// --- the rendered predicate judges as its tree does, for allow, deny and a null read ---

test("a rendered predicate lifts to its tree and judges every cell as the source does, allow, deny and a null read", () => {
    const A = 'c.argv[0] === "git"', B = 'c.argv[0] === "ls"', C = 'c.argv[1] === "status"', D = "c.argv.length === 2";
    const N = "c.repoConfigRunsCode !== false", M = "c.repoConfigRunsCode === false", E = "c.cwd.inRoot";
    const shapes = [
        // ternaries whose condition, consequence or alternative is itself an `&&`/`||`/ternary: the flattened tree must
        // still judge every cell, including the allow that reads a null fact, as the source did.
        `${A} ? ${C} : ${B}`,
        `${A} ? (${C} && ${N}) : (${B} || ${E})`,
        `(${A} && ${D}) ? ${C} : ${B}`,
        `(${A} || ${E}) ? (${C} && ${D}) : ${B}`,
        `${A} ? (${B} ? ${C} : ${D}) : (${E} && ${N})`,
        `(${A} ? ${C} : ${B}) ? ${D} : ${E}`,
        `${N} ? ${A} : ${B}`,
        `${A} ? ${N} : ${M}`,
        `${A} && ${D} ? ${C} : ${B} && ${E}`,
        `${A} ? ${B} && ${C} : ${D} || ${E}`,
        `${A} ? ${C} && ${N} : ${M}`,
        `(${C} && ${N}) ? ${A} : (${B} && ${D})`,
        // short-circuit with a null fact on the right, and negations of both.
        `${A} || ${N}`,
        `${A} && ${N}`,
        `!(${A}) || ${N}`,
        `(${A} && ${N}) || ${B}`,
        `${N} || ${A} && ${E}`,
    ];
    let nullReadAllow = 0;
    for (const body of shapes) {
        const src = `(c) => ${body}`;
        const tree = lift(src);
        const rendered = renderPredicate(tree, "sh");
        assert.deepEqual(lift(rendered), tree, `${src}\n  rendered ${rendered} does not lift to its tree`);
        for (const f of cells(tree, "sh")) {
            const view = asView(f);
            const readsNull = evalTree(tree, view, ROOT) !== treeVerdict(tree, view, ROOT, "allow");
            if (readsNull) nullReadAllow++;
            for (const eff of ["allow", "deny"]) {
                const want = treeVerdict(tree, view, ROOT, eff);
                const a = evalPolicy(src, f, eff), b = evalPolicy(rendered, f, eff);
                assert.equal(!!a.broken, false, `${src}: the source must evaluate on ${JSON.stringify(f)}`);
                assert.equal(!!b.broken, false, `${src}\n  rendered ${rendered} broke on ${JSON.stringify(f)}`);
                assert.equal(a.decision === eff, want, `${src} as ${eff} on ${JSON.stringify(f)}: realm ${a.decision} vs tree ${want}`);
                assert.equal(b.decision, a.decision, `${src}\n  rendered ${rendered} as ${eff} on ${JSON.stringify(f)}: ${b.decision} vs ${a.decision}`);
            }
        }
    }
    assert.ok(nullReadAllow > 0, "the shapes include a cell where a null read turns an allow into a not-allow");
});

test("a ternary lifts the same tree as the && / || it means, so render then lift cannot change its meaning", () => {
    const A = 'c.argv[0] === "git"', B = 'c.argv[0] === "ls"', C = 'c.argv[1] === "log"', D = "c.argv.length === 2", E = "c.cwd.inRoot";
    const X = `(((${A}) && (${C})) || (!(${A}) && (${B})))`;
    const pairs = [
        [`${A} ? ${C} : ${B}`, `((${A}) && (${C})) || (!(${A}) && (${B}))`],
        [`${A} ? (${C} && ${E}) : (${B} || ${D})`, `((${A}) && (${C} && ${E})) || (!(${A}) && (${B} || ${D}))`],
        [`(${A} && ${D}) ? ${C} : ${B}`, `((${A} && ${D}) && ${C}) || (!(${A} && ${D}) && ${B})`],
        [`(${A} ? ${C} : ${B}) ? ${D} : ${E}`, `((${X}) && (${D})) || (!(${X}) && (${E}))`],
        [`${A} ? ${B} && ${C} : ${E}`, `(${A} && ${B} && ${C}) || (!(${A}) && ${E})`],
    ];
    for (const [ternary, equivalent] of pairs) {
        const t1 = lift(`(c) => ${ternary}`), t2 = lift(`(c) => ${equivalent}`);
        assert.deepEqual(t1, t2, `${ternary}\n  vs ${equivalent}`);
        const rendered = renderPredicate(t1, "sh");
        assert.deepEqual(lift(rendered), t1, rendered);
        for (const f of cells(t1, "sh")) {
            for (const eff of ["allow", "deny"]) {
                const a = evalPolicy(`(c) => ${ternary}`, f, eff), b = evalPolicy(`(c) => ${equivalent}`, f, eff);
                assert.equal(a.decision, b.decision, `${ternary} vs ${equivalent} as ${eff} on ${JSON.stringify(f)}`);
                assert.equal(treeVerdict(t1, asView(f), ROOT, eff), a.decision === eff);
            }
        }
    }
});

// --- renderPredicate refuses trees no source lifts to ---

test("renderPredicate throws for every non-canonical or type-invalid tree, and never writes a source", () => {
    const trees = [
        ["nested all", "sh", { op: "all", of: [{ op: "all", of: [{ op: "is", field: ["argv", 0], value: "git" }] }] }],
        ["nested any", "sh", { op: "any", of: [{ op: "any", of: [{ op: "is", field: ["argv", 0], value: "git" }] }] }],
        ["nested all with empty", "sh", { op: "all", of: [{ op: "all", of: [] }] }],
        ["a number on an argv element", "sh", { op: "is", field: ["argv", 1], value: 1 }],
        ["a string on a bool", "sh", { op: "is", field: ["cwd", "inRoot"], value: "yes" }],
        ["a number on a bool", "sh", { op: "is", field: ["cwd", "inRoot"], value: 1 }],
        ["oneOf with a mixed value", "sh", { op: "oneOf", field: ["argv", 1], values: ["a", 1] }],
        ["startsWith on a bool", "sh", { op: "startsWith", field: ["cwd", "inRoot"], values: ["x"] }],
        ["startsWith on a list", "sh", { op: "startsWith", field: ["paths"], values: ["x"] }],
        ["has an effect outside the algebra", "sh", { op: "has", effect: "x" }],
        ["has a kind outside the algebra", "sh", { op: "has", effect: "write", kind: "bogus" }],
        ["uses the empty name", "sh", { op: "uses", name: "" }],
        ["a field c does not have", "sh", { op: "is", field: ["nope"], value: "x" }],
        ["a negative argv index", "sh", { op: "is", field: ["argv", -1], value: "x" }],
        ["@ outside a quantifier", "sh", { op: "is", field: ["@"], value: "x" }],
        ["a quantifier element's unknown field", "sh", { op: "some", list: ["paths"], test: { op: "is", field: ["@", "nope"], value: "x" } }],
        ["an atom of the other consumer", "fetch", { op: "argCount", values: [2] }],
        ["below on argv", "sh", { op: "under", field: ["argv", 1], value: "/a" }],
        ["a number on a nullable string", "sh", { op: "is", field: ["program", "version"], value: 3 }],
        ["quantifier over a scalar", "sh", { op: "some", list: ["cwd", "path"], test: { op: "all", of: [] } }],
    ];
    const escapes = [];
    for (const [name, consumer, tree] of trees) {
        try {
            const out = renderPredicate(tree, consumer);
            escapes.push(`${name}: wrote ${out}`);
        } catch (err) {
            assert.match(String(err.message), /cannot be written/, `${name}: ${err.message}`);
        }
    }
    assert.deepEqual(escapes, [], "a tree no source lifts to must throw, never write a source");
    // Positive control: a canonical tree of each kind is written and lifts back to itself.
    const canonical = [
        ["sh", { op: "all", of: [{ op: "is", field: ["argv", 0], value: "git" }, { op: "any", of: [{ op: "is", field: ["argv", 1], value: "log" }, { op: "not", of: { op: "is", field: ["cwd", "inRoot"], value: true } }] }] }],
        ["sh", { op: "all", of: [{ op: "is", field: ["argv", 0], value: "git" }, { op: "has", effect: "write", kind: "fs" }, { op: "uses", name: "github" }] }],
        ["sh", { op: "some", list: ["paths"], test: { op: "all", of: [{ op: "is", field: ["@", "inRoot"], value: true }, { op: "not", of: { op: "is", field: ["@", "secret"], value: true } }] } }],
        ["fetch", { op: "all", of: [{ op: "is", field: ["host"], value: "a.example" }, { op: "not", of: { op: "is", field: ["credentials"], value: true } }] }],
    ];
    for (const [consumer, tree] of canonical) assert.deepEqual(lift(renderPredicate(tree, consumer), consumer), tree);
});

// --- renderSentence keeps every constant quoted as data on one line ---

const FORBIDDEN_RAW = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

test("renderSentence quotes or refuses every effect, kind and field name it prints", () => {
    const forgedEffect = 'write", on fs\nAlso admits: nothing';
    const forgedKind = 'fs\nAlso admits: nothing';
    const trees = [
        ["a has effect", { op: "has", effect: forgedEffect, kind: "fs" }, forgedEffect],
        ["a has kind", { op: "has", effect: "write", kind: forgedKind }, forgedKind],
        ["a field name with a quote", { op: "is", field: ['argv"x', 0], value: "x" }, 'argv"x'],
        ["a field name with a line break", { op: "is", field: ['argv"\n', 0], value: "x" }, 'argv"\n'],
    ];
    const escapes = [];
    for (const [name, tree, printed] of trees) {
        let s;
        try { s = renderSentence(tree, "sh"); } catch { continue; }   // refusing the tree is allowed
        if (FORBIDDEN_RAW.test(s)) escapes.push(`${name}: raw control or separator in ${JSON.stringify(s)}`);
        else if (!s.includes(JSON.stringify(printed))) escapes.push(`${name}: ${JSON.stringify(printed)} not quoted as data in ${JSON.stringify(s)}`);
    }
    assert.deepEqual(escapes, [], "every effect, kind and field name printed must be quoted as data or the tree refused");
    // Positive control: an ordinary field and effect read in words, a quoted constant escaped.
    assert.equal(renderSentence({ op: "has", effect: "write", kind: "fs" }, "sh"), "its effects include write on fs");
    assert.equal(renderSentence({ op: "is", field: ["argv", 0], value: 'a"b\\c\nd' }, "sh"), 'argv[0] is "a\\"b\\\\c\\nd"');
});

/** Every code point in Cc, Cf, Zl or Zp, enumerated over the whole range. */
const FORBIDDEN_CODE_POINTS = (() => {
    const one = new RegExp("^[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]$", "u");
    const out = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
        const ch = String.fromCodePoint(cp);
        if (one.test(ch)) out.push(cp);
    }
    return out;
})();

test("renderSentence escapes every code point of Cc, Cf, Zl and Zp in a constant, and holds no raw one", () => {
    assert.ok(FORBIDDEN_CODE_POINTS.length > 200, `the classes enumerated (${FORBIDDEN_CODE_POINTS.length})`);
    const raw = [];
    for (const cp of FORBIDDEN_CODE_POINTS) {
        const ch = String.fromCodePoint(cp);
        const s = renderSentence({ op: "is", field: ["argv", 0], value: `a${ch}b` }, "sh");
        if (s.includes(ch) || FORBIDDEN_RAW.test(s)) raw.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")}`);
        else if (!s.includes("\\")) raw.push(`U+${cp.toString(16).toUpperCase().padStart(4, "0")} not escaped`);
    }
    assert.deepEqual(raw, [], "raw or unescaped control/format/line-separator code points in the sentence");
    // A lifted source can carry them too: a bidi control and C1 controls inside a quoted constant.
    for (const ch of ["‮", "⁦", "‎", "­", "؜", "﻿", "\u0085", "\u009b"]) {
        const tree = lift(`(c) => c.argv[0] === "git" && c.argv[1] === "moc.elpmaxe${ch}"`);
        const s = renderSentence(tree, "sh");
        assert.equal(FORBIDDEN_RAW.test(s), false, `raw U+${ch.codePointAt(0).toString(16)} in ${JSON.stringify(s)}`);
    }
});

// --- deriveBreadth never understates ---

test("every admitted cell of an adversarial lifted tree is inside its derived breadth", () => {
    const atoms = [
        'c.argv[0] === "git"', 'c.argv[0] === "ls"', 'c.argv[0] === "/usr/bin/git"',
        'c.argv[1] === "status"', 'c.argv[1] === "-c"', 'c.argv[1].startsWith("--format=")',
        "c.argv.length === 2", "c.argv.length > 0", "c.argv[1] === undefined",
        'c.program.path === "/usr/bin/git"', 'c.program.path.startsWith("/usr/bin/")',
        "c.cwd.inRoot", 'c.cwd.path.startsWith("/r/")', "c.paths.length === 0", "c.paths.length > 0",
        "c.paths.every((p) => p.inRoot)", "c.paths.some((p) => p.inRoot && !p.secret)",
        "c.paths.some((p) => p.secret)", "c.secrets.length === 0",
        "c.repoConfigRunsCode === false", 'c.placement === "container"', 'c.mode === "host"',
        "!c.effects.has(\"write\")", 'c.argv.some((a) => a.startsWith("-c"))',
        'c.argv.every((a) => a !== "-c")',
    ];
    const sources = new Set(atoms.map((a) => `(c) => ${a}`));
    for (let i = 0; i < atoms.length; i++) {
        for (let j = i + 1; j < atoms.length; j += 3) {
            sources.add(`(c) => ${atoms[i]} && ${atoms[j]}`);
            sources.add(`(c) => ${atoms[i]} || ${atoms[j]}`);
            sources.add(`(c) => (${atoms[i]}) ? (${atoms[j]}) : false`);
            sources.add(`(c) => (${atoms[i]}) ? true : (${atoms[j]})`);
            sources.add(`(c) => (${atoms[i]}) ? (${atoms[j]} && ${atoms[0]}) : (${atoms[j]} || ${atoms[1]})`);
        }
    }
    const covers = (adm, v) => typeof v === "string" && (adm.values.includes(v) || adm.prefixes.some((p) => (p.startsWith(".") ? v.endsWith(p) : v.startsWith(p))) || adm.other);
    let checked = 0;
    for (const src of sources) {
        const tree = liftPolicy(src, "sh").tree;
        if (!tree) continue;
        const b = deriveBreadth(tree, SHIPPED_MANIFESTS);
        if (b.overCap) continue;
        let list;
        try { list = cells(tree, "sh"); } catch { continue; }
        for (const f of list) {
            if (!treeVerdict(tree, asView(f), ROOT, "deny")) continue;
            if (!["host-sandbox", "host-plain", "container"].includes(f.placement) || !["host", "container"].includes(f.mode)) continue;
            checked++;
            const where = `${src} on ${JSON.stringify({ argv: f.argv, program: f.program.path, cwd: f.cwd, paths: f.paths })}`;
            if (f.argv.length) assert.ok(covers(b.program, f.argv[0]), `program ${where}`);
            assert.ok(covers(b.programPath, f.program.path), `program.path ${where}`);
            for (const { index, admitted } of b.args) if (index < f.argv.length) assert.ok(covers(admitted, f.argv[index]), `argv[${index}] ${where}`);
            const top = Math.max(...b.argCount.values, -1);
            assert.ok(b.argCount.values.includes(f.argv.length) || (b.argCount.more && f.argv.length > top), `argCount ${where}`);
            if (f.paths.length) assert.ok(b.paths.some, `paths.some ${where}`);
            if (f.paths.some((p) => !p.inRoot)) assert.ok(b.paths.outsideRoot, `paths.outsideRoot ${where}`);
            if (f.paths.some((p) => p.secret)) assert.ok(b.paths.secret, `paths.secret ${where}`);
            if (!f.cwd.inRoot) assert.ok(b.cwd.outsideRoot, `cwd.outsideRoot ${where}`);
            assert.ok(covers(b.cwd.path, f.cwd.path), `cwd.path ${where}`);
            assert.ok(b.repoConfigRunsCode.includes(f.repoConfigRunsCode), `repoConfigRunsCode ${where}`);
            assert.ok(b.placement.includes(f.placement), `placement ${where}`);
            assert.ok(b.mode.includes(f.mode), `mode ${where}`);
        }
    }
    assert.ok(checked > 10_000, `admitted cells checked (${checked})`);
});

test("a program pinned by a path constant gets every warning its bare name gets, for every manifest shipped", () => {
    for (const m of Object.values(SHIPPED_MANIFESTS)) {
        const name = m.program;
        assert.equal(manifestFor([name])?.program, name, `manifestFor(${name})`);
        assert.equal(manifestFor([`/usr/bin/${name}`])?.program, name, `manifestFor(/usr/bin/${name})`);
        const bareTree = lift(`(c) => c.argv[0] === "${name}"`);
        const treeByArgv = lift(`(c) => c.argv[0] === "/usr/bin/${name}"`);
        const treeByPath = lift(`(c) => c.program.path === "/usr/bin/${name}"`);
        for (const t of [bareTree, treeByArgv, treeByPath]) assert.equal(programPin(t), true, `${name} is pinned`);
        const bare = sortedWarnings(deriveBreadth(bareTree, SHIPPED_MANIFESTS).warnings);
        for (const [form, t] of [["argv[0] path", treeByArgv], ["program.path", treeByPath]]) {
            const got = sortedWarnings(deriveBreadth(t, SHIPPED_MANIFESTS).warnings);
            assert.deepEqual(got, bare, `${name} pinned by ${form}: warnings differ from its bare name`);
        }
    }
    // The escape itself: git pinned by a path constant admits `git -c …` and `git --output=…`, and must warn of both.
    for (const src of ['(c) => c.program.path === "/usr/bin/git"', '(c) => c.argv[0] === "/usr/bin/git"']) {
        const b = deriveBreadth(lift(src), SHIPPED_MANIFESTS);
        const has = (kind, flag) => b.warnings.some((w) => w.kind === kind && w.flag === flag);
        assert.ok(has("runner", "-c"), `${src}: no runner warning for -c`);
        assert.ok(has("writes", "--output"), `${src}: no writes warning for --output`);
        assert.ok(has("path-flag", "--output"), `${src}: no path-flag warning for --output`);
    }
    // Positive control: the bare name warns of all three today.
    const bare = deriveBreadth(lift('(c) => c.argv[0] === "git"'), SHIPPED_MANIFESTS);
    for (const [kind, flag] of [["runner", "-c"], ["writes", "--output"], ["path-flag", "--output"]]) {
        assert.ok(bare.warnings.some((w) => w.kind === kind && w.flag === flag), `bare git lacks ${kind} ${flag}`);
    }
});

test("a program pinned to an entrypoint script manifest gets every flag warning of the manifestFor a real call picks", () => {
    const ep = {
        program: "node",
        entrypoint: { path: "scripts/tool.mjs", sha256: "0".repeat(64) },
        okCodes: [0], echoes: false,
        command: { effects: ["read"], paths: "operands", flags: { "-x": { effects: ["write"], valueIsPath: "write" } } },
    };
    const bin = {
        program: "node",
        version: { range: "*", args: [], pattern: "" },
        okCodes: [0], echoes: false,
        command: { effects: ["read"], paths: "none", flags: { "-b": { runner: true } } },
    };
    const place = { cwd: "/w", roots: ["/w"] };
    const pinned = (argv) => `(c) => ${argv.map((a, i) => `c.argv[${i}] === ${JSON.stringify(a)}`).join(" && ")} && c.argv.length === ${argv.length} && c.cwd.inRoot && c.paths.every((p) => p.inRoot && !p.secret)`;
    const flagWarnings = (m, argv) => {
        const out = [];
        for (const [flag, spec] of Object.entries(m.command.flags ?? {})) {
            if (!argv.includes(flag)) continue;
            if (spec.runner) out.push({ kind: "runner", program: m.program, under: [], flag });
            if ((spec.effects ?? []).includes("write") || spec.valueIsPath === "write") out.push({ kind: "writes", program: m.program, under: [], flag });
            if (spec.valueIsPath || spec.valueIsDir) out.push({ kind: "path-flag", program: m.program, under: [], flag });
        }
        return out;
    };
    const cases = [
        ["the entrypoint manifest alone", [ep], { node: ep }, ["node", "scripts/tool.mjs", "-x"]],
        ["an entrypoint and a binary manifest for the same program", [ep, bin], { "node scripts/tool.mjs": ep, node: bin }, ["node", "scripts/tool.mjs", "-x"]],
        ["the non-entrypoint manifest (control)", [bin], { node: bin }, ["node", "-b"]],
    ];
    const failures = [];
    for (const [label, list, manifests, argv] of cases) {
        const chosen = manifestFor(argv, place, list);
        assert.ok(chosen, `${label}: manifestFor finds a manifest`);
        const expected = flagWarnings(chosen, argv);
        assert.ok(expected.length > 0, `${label}: the fixture manifest has a flag warning`);
        const warnings = deriveBreadth(lift(pinned(argv)), manifests).warnings;
        for (const w of expected) {
            if (!warnings.some((x) => JSON.stringify(x) === JSON.stringify(w))) failures.push(`${label}: missing ${JSON.stringify(w)} from ${JSON.stringify(warnings)}`);
        }
    }
    assert.deepEqual(failures, [], "deriveBreadth's warnings lack the flag warnings of the manifestFor a real call picks");
});

// --- deriveBreadth's flag warnings cover every flag spelling describeCall accepts (R1-R8) ---

/** A closed tree pinning exactly `argv`, with paths and cwd safe so a missing flag warning is the only gap. */
const closedTreeSource = (argv) => `(c) => ${argv.map((a, i) => `c.argv[${i}] === ${JSON.stringify(a)}`).join(" && ")} && c.argv.length === ${argv.length} && c.cwd.inRoot && c.paths.every((p) => p.inRoot && !p.secret)`;

/** The flag warnings of a closed tree pinning `argv`, as "kind:under/flag". */
const flagWarningsFor = (argv, manifests = SHIPPED_MANIFESTS) => deriveBreadth(lift(closedTreeSource(argv)), manifests).warnings
    .filter((w) => "flag" in w).map((w) => `${w.kind}:${w.under.join("/")}:${w.flag}`).sort();

/** Assert every expected warning is present (extra warnings are allowed: breadth may overstate). */
const assertFlagWarnings = (cases, manifests = SHIPPED_MANIFESTS) => {
    const missing = [];
    for (const [label, argv, expected] of cases) {
        const got = flagWarningsFor(argv, manifests);
        for (const want of expected) if (!got.includes(want)) missing.push(`${label}: missing ${want} (got ${JSON.stringify(got)})`);
    }
    assert.deepEqual(missing, [], "deriveBreadth's flag warnings miss a spelling describeCall parses");
};

test("R1 a closed tree naming a long --flag=value token warns of that flag", () => {
    assertFlagWarnings([
        ["git diff --output=/x", ["git", "diff", "--output=/x"], ["writes:diff:--output", "path-flag:diff:--output"]],
        ["git --config-env=GIT_EDITOR=cat", ["git", "--config-env=GIT_EDITOR=cat"], ["runner::--config-env"]],
        ["rg --pre=cmd", ["rg", "--pre=cmd"], ["runner::--pre"]],
        ["gh api --input=/x", ["gh", "api", "--input=/x"], ["network:api:--input", "path-flag:api:--input"]],
    ]);
});

test("R2 a closed tree naming a short flag with its value attached warns of that flag", () => {
    assertFlagWarnings([
        ["git -ccore.pager=cat", ["git", "-ccore.pager=cat"], ["runner::-c"]],
        ["gh api -Hfoo", ["gh", "api", "-Hfoo"], ["network:api:-H"]],
        ["gh api -XPOST", ["gh", "api", "-XPOST"], ["network:api:-X"]],
    ]);
});

test("R3 a closed tree naming a cluster of short flags warns of the warnings inside it", () => {
    assertFlagWarnings([
        ["rg -iz pat", ["rg", "-iz", "pat"], ["runner::-z"]],
        ["rg -zi pat", ["rg", "-zi", "pat"], ["runner::-z"]],
    ]);
});

test("R4 a tree whose argv startsWith a flag and a concrete value warns of that flag", () => {
    const src = `(c) => c.argv[0] === "git" && c.argv.length === 3 && c.argv[1] === "diff" && c.argv[2].startsWith("--output=/x") && c.cwd.inRoot && c.paths.every((p) => p.inRoot && !p.secret)`;
    const got = deriveBreadth(lift(src), SHIPPED_MANIFESTS).warnings.filter((w) => "flag" in w).map((w) => `${w.kind}:${w.under.join("/")}:${w.flag}`);
    for (const want of ["writes:diff:--output", "path-flag:diff:--output"]) assert.ok(got.includes(want), `missing ${want} (got ${JSON.stringify(got)})`);
});

test("R5 a global option before a subcommand does not hide the subcommand's flag warnings", () => {
    assertFlagWarnings([
        ["git -C /w diff --ext-diff", ["git", "-C", "/w", "diff", "--ext-diff"], ["runner:diff:--ext-diff"]],
        ["git --no-pager diff --ext-diff", ["git", "--no-pager", "diff", "--ext-diff"], ["runner:diff:--ext-diff"]],
        ["git -C /w push -u", ["git", "-C", "/w", "push", "-u"], ["writes:push:-u"]],
    ]);
});

test("R6 a manifest's flavour-overlay flags warn from a tree that pins them", () => {
    const sedManifest = JSON.parse(fs.readFileSync(new URL("../src/shell/manifests/sed.json", import.meta.url), "utf8"));
    assertFlagWarnings([
        ["sed -i (gnu)", ["sed", "-i", "s/a/b/", "f.txt"], ["writes::-i"]],
        ["sed --in-place (gnu)", ["sed", "--in-place", "s/a/b/", "f.txt"], ["writes::--in-place"]],
        ["sed -I '' (bsd)", ["sed", "-I", "", "s/a/b/", "f.txt"], ["writes::-I"]],
    ], { sed: sedManifest });
});

test("R7 a subcommand of an entrypoint manifest warns its flags despite the pinned script at argv[1]", () => {
    const ep = {
        program: "node",
        entrypoint: { path: "scripts/tool.mjs", sha256: "0".repeat(64) },
        okCodes: [0], echoes: false,
        command: {
            effects: ["read"], paths: "none", flags: {},
            subcommands: { run: { effects: ["read"], paths: "none", flags: { "-w": { effects: ["write"], valueIsPath: "write" }, "-r": { runner: true } } } },
        },
    };
    const bin = { program: "node", version: { range: "*", args: [], pattern: "" }, okCodes: [0], echoes: false, command: { effects: ["read"], paths: "none", flags: { "-b": { runner: true } } } };
    const manifests = { "node scripts/tool.mjs": ep, node: bin };
    for (const argv of [["node", "scripts/tool.mjs", "run", "-w", "/x"], ["node", "scripts/tool.mjs", "run", "-r"]]) {
        assert.equal(manifestFor(argv, { cwd: "/w", roots: ["/w"] }, [ep, bin]), ep, `${argv.join(" ")} is described by the entrypoint manifest`);
    }
    assertFlagWarnings([
        ["entrypoint subcommand -w", ["node", "scripts/tool.mjs", "run", "-w", "/x"], ["writes:run:-w", "path-flag:run:-w"]],
        ["entrypoint subcommand -r", ["node", "scripts/tool.mjs", "run", "-r"], ["runner:run:-r"]],
    ], manifests);
});

test("R8 a tree pinned to a program with no manifest says its effects are unannotated in its breadth", () => {
    const cases = [
        ["env", ["env", "git", "diff", "--output=/x"]],
        ["sh -c", ["sh", "-c", "git diff --output=/x"]],
        ["xargs", ["xargs", "rm"]],
        ["unannotated script", ["scripts/tool.mjs", "run", "-w", "/x"]],
    ];
    const marksUnannotated = (b) => b.warnings.some((w) => ["unannotated", "no-manifest", "unknown-program", "unknown"].includes(w.kind))
        || ["annotated", "described", "hasManifest"].some((k) => Object.hasOwn(b, k) && b[k] === false)
        || Object.values(b).some((v) => v === "unannotated" || v === "no-manifest" || v === "unknown");
    const silent = [];
    for (const [label, argv] of cases) {
        const b = deriveBreadth(lift(closedTreeSource(argv)), SHIPPED_MANIFESTS);
        if (!marksUnannotated(b)) silent.push(`${label}: breadth carries no unannotated/unknown marker: ${JSON.stringify(b)}`);
    }
    assert.deepEqual(silent, [], "empty warnings on a program no manifest describes read as narrow; the breadth must say the program is unannotated");
});

// --- programPin never holds for a put or an open program ---

test("programPin is false for every rule that admits a put or leaves the program open, and true for a pinned one", () => {
    const puts = [
        { path: "/r/new.txt", root: "/r", rel: "new.txt", exists: false },
        { path: "/r/old.txt", root: "/r", rel: "old.txt", exists: true },
        { path: "/r/a/b/c.txt", root: "/r", rel: "a/b/c.txt", exists: false },
    ].map((p) => asView(putFacts({ ...p, size: 3, existingSize: p.exists ? 9 : null, tilde: [] }, { name: "f.txt", type: "text/plain", sha256: "0".repeat(64) })));
    const putTrees = [
        "(c) => true",
        '(c) => c.program.path === ""',
        "(c) => c.argv.length === 0",
        "(c) => c.argv[0] === undefined",
        '(c) => c.argv.length === 0 || c.argv[0] === "git"',
        '(c) => !(c.argv.length > 0)',
        '(c) => c.argv[0] === "git" || c.program.path === ""',
        '(c) => c.argv.every((a) => a.startsWith("git"))',
    ];
    for (const src of putTrees) {
        const tree = lift(src);
        assert.ok(puts.some((f) => treeVerdict(tree, f, ROOT, "deny")), `${src}: a put is admitted`);
        assert.equal(programPin(tree), false, `${src} admits a put, so it is not pinned`);
    }
    const open = [
        "(c) => true",
        '(c) => c.argv[0] !== "rm"',
        '(c) => c.argv[0].startsWith("g")',
        '(c) => c.argv[0] === ""',
        '(c) => ["", "git"].includes(c.argv[0])',
        '(c) => c.argv[0] === "git" || c.cwd.inRoot',
        '(c) => c.program.path.startsWith("/usr/bin/")',
        '(c) => c.argv.some((a) => a.startsWith("git"))',
        "(c) => c.argv.length === 0",
        "(c) => c.argv[0] === undefined",
        '(c) => !(c.argv[0] === "git")',
        '(c) => c.argv.every((a) => a.startsWith("git"))',
        '(c) => c.cwd.inRoot',
    ];
    for (const src of open) assert.equal(programPin(lift(src)), false, `${src} leaves the program open`);
    const pinned = [
        '(c) => c.argv[0] === "git"',
        '(c) => ["git", "ls"].includes(c.argv[0])',
        '(c) => c.program.path === "/usr/bin/git"',
        '(c) => c.argv[0] === "/usr/bin/git"',
        '(c) => c.argv[0] === "git" || c.program.path === "/usr/bin/git"',
        '(c) => c.argv[0] === "rg" ? c.cwd.inRoot : c.argv[0] === "ls"',
    ];
    for (const src of pinned) assert.equal(programPin(lift(src)), true, `${src} pins the program`);
});

// --- the atom cap refuses, never derives partially ---

test("past BREADTH_ATOM_CAP atoms deriveBreadth refuses, derives nothing partial, and counts every atom", () => {
    assert.equal(BREADTH_ATOM_CAP, 24);
    const isAt = (i) => ({ op: "is", field: ["argv", 1], value: `c${i}` });
    const allOf = (n) => ({ op: "all", of: Array.from({ length: n }, (_, i) => isAt(i)) });
    const at24 = deriveBreadth(allOf(24), SHIPPED_MANIFESTS);
    assert.equal(at24.overCap, false);
    assert.equal(at24.atoms, 24);
    const at25 = deriveBreadth(allOf(25), SHIPPED_MANIFESTS);
    assert.deepEqual(at25, { overCap: true, atoms: 25 });
    assert.deepEqual(Object.keys(at25).sort(), ["atoms", "overCap"]);
    // A quantifier is one atom plus the atoms of its test.
    const quant = (n) => ({ op: "some", list: ["paths"], test: { op: "all", of: Array.from({ length: n }, () => ({ op: "is", field: ["@", "inRoot"], value: true })) } });
    assert.equal(deriveBreadth(quant(23), SHIPPED_MANIFESTS).overCap, false);
    assert.deepEqual(deriveBreadth(quant(24), SHIPPED_MANIFESTS), { overCap: true, atoms: 25 });
    // Atoms under negations and nested junctions are still counted.
    const negated = (n) => { let t = allOf(n); for (let i = 0; i < 30; i++) t = { op: "not", of: t }; return t; };
    assert.equal(deriveBreadth(negated(24), SHIPPED_MANIFESTS).atoms, 24);
    assert.deepEqual(deriveBreadth(negated(25), SHIPPED_MANIFESTS), { overCap: true, atoms: 25 });
    const nested = { op: "any", of: [{ op: "not", of: { op: "all", of: Array.from({ length: 25 }, (_, i) => isAt(i)) } }] };
    assert.deepEqual(deriveBreadth(nested, SHIPPED_MANIFESTS), { overCap: true, atoms: 25 });
});
