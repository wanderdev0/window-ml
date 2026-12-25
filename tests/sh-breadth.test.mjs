// sh-breadth.test.mjs — what a lifted sh policy tree admits, derived over the manifests (src/shell/sh-breadth.ts): the pin,
// the dimensions, the warnings and the atom cap. The derivation may overstate; these rows check it never understates,
// by enumerating every cell a tree's constants induce and judging each with the tree's own verdict. Slice 1 of #2512.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { liftPolicy, CONSUMER_FIELDS } = await import("../src/readonly-exec/policy-lift.ts");
const { treeVerdict } = await import("../src/readonly-exec/policy-tree.ts");
const { deriveBreadth, flagKinds, programPin, BREADTH_ATOM_CAP } = await import("../src/shell/sh-breadth.ts");
const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
const { putFacts } = await import("../src/shell/sh-put.ts");
const SHIPPED_DESCRIBE = await import("../src/shell/program-manifest.ts");
const { DEEP, DEEP_MANIFESTS, FLAVOURED_MANIFESTS } = await import("./fixtures/deep-manifest.mjs");
const { unprovedFlags } = await import("../src/sw/sh-proof.ts");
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
    // A program no manifest knows has no flags to warn about: the one warning says its effects are unannotated.
    assert.deepEqual(kinds('(c) => c.argv[0] === "nosuchprog" && c.paths.every((p) => p.inRoot && !p.secret) && c.cwd.inRoot'), [{ kind: "unannotated", program: "nosuchprog" }]);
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

// --- a flag that acts on a declared resource ---

/** A program whose one flag, `--act`, has these effects, over a declared resource `repo`. */
const actsBy = (effects) => ({ hubber: { program: "hubber", version: { args: ["--version"], pattern: "([0-9.]+)", range: ">=1.0.0 <2" }, okCodes: [0], echoes: false,
    resources: { repo: { pattern: "^[a-z]+/[a-z]+$", from: [{ flag: ["--repo"] }] } },
    command: { effects: [], paths: "none", noPaths: "nothing", flags: { "--repo": { value: true }, "--act": { effects } } } } });
/** The effect terms the manifest's JSON schema admits for a resource, one for each op it lists. */
const SCHEMA_OPS = (() => {
    const found = [];
    const walk = (x) => {
        if (!x || typeof x !== "object") return;
        if (x.properties?.resource && x.properties?.family && x.properties?.op) found.push(x.properties.op.enum);
        Object.values(x).forEach(walk);
    };
    walk(JSON.parse(fs.readFileSync(new URL("../docs/spec/program-manifest.schema.json", import.meta.url), "utf8")));
    return [...new Set(found.flat())].sort();
})();
const onRepo = (op) => ({ resource: "repo", family: "pr.merge", op });
/** The kinds the card lists for `--act` under a rule that admits it, and the flags left unproved with none of its warnings on the card. */
function actCard(effects) {
    const manifests = actsBy(effects), tree = lift('(c) => c.argv[0] === "hubber"'), breadth = deriveBreadth(tree, manifests);
    const without = { ...breadth, warnings: breadth.warnings.filter((w) => w.flag !== "--act") };
    return { listed: breadth.warnings.filter((w) => w.flag === "--act").map((w) => w.kind).sort(),
        unproved: unprovedFlags(tree, without, ["hubber"], manifests), withCard: unprovedFlags(tree, breadth, ["hubber"], manifests) };
}

test("a flag whose one effect is a resource term is on the card by what its op does, and a card without it is not proved: every op the schema admits", () => {
    const kinds = { read: ["network"], write: ["api-writes", "network"] };
    assert.deepEqual(SCHEMA_OPS, Object.keys(kinds).sort(), "an op joins the schema with its kinds here");
    for (const op of SCHEMA_OPS) {
        assert.deepEqual(SHIPPED_DESCRIBE.validateManifest(actsBy([onRepo(op)]).hubber), [], `control: ${op} is a valid term`);
        assert.deepEqual(actCard([onRepo(op)]), { listed: kinds[op], unproved: ["--act"], withCard: [] }, op);
        // Half of a write's kinds on the card is not the flag on the card.
        if (kinds[op].length > 1) for (const kind of kinds[op]) {
            const manifests = actsBy([onRepo(op)]), tree = lift('(c) => c.argv[0] === "hubber"'), breadth = deriveBreadth(tree, manifests);
            assert.deepEqual(unprovedFlags(tree, { ...breadth, warnings: breadth.warnings.filter((w) => w.kind !== kind) }, ["hubber"], manifests), ["--act"], `${op} without ${kind}`);
        }
    }
});

test("a resource term with an op the code does not know, or none, is listed as a change and asks for its proof", () => {
    for (const op of ["delete", "READ", "", null, undefined])
        assert.deepEqual(actCard([onRepo(op)]), { listed: ["api-writes", "network"], unproved: ["--act"], withCard: [] }, String(op));
    assert.deepEqual(actCard([onRepo("read"), onRepo("write")]).listed, ["api-writes", "network"], "a read beside a write hides nothing");
});

test("a flag that writes a file and one that writes to an API are told apart, and one that does both is proved only with both on the card", () => {
    assert.deepEqual(actCard(["write"]).listed, ["writes"]);
    assert.deepEqual(flagKinds({ valueIsPath: "write" }), ["writes", "path-flag"]);
    assert.deepEqual(flagKinds({ argIsPath: "write" }), ["writes", "path-flag"]);
    for (const effects of [["write", onRepo("write")], ["write-names", onRepo("later-op")]]) {
        assert.deepEqual(actCard(effects), { listed: ["api-writes", "network", "writes"], unproved: ["--act"], withCard: [] });
        const manifests = actsBy(effects), tree = lift('(c) => c.argv[0] === "hubber"'), breadth = deriveBreadth(tree, manifests);
        for (const kind of ["writes", "api-writes"])
            assert.deepEqual(unprovedFlags(tree, { ...breadth, warnings: breadth.warnings.filter((w) => w.kind !== kind) }, ["hubber"], manifests), ["--act"], `without ${kind}`);
    }
});

test("control: a flag with no resource term keeps the kinds it had", () => {
    for (const [effects, kinds] of [[undefined, []], [[], []], [["read"], []], [["write"], ["writes"]], [["write-names"], ["writes"]], [["runs-code"], ["runner"]],
        [[{ network: { direction: "read" } }], ["network"]], [[{ network: { direction: "write" } }], ["network"]]]) {
        assert.deepEqual(flagKinds({ effects }), kinds, JSON.stringify(effects));
        assert.deepEqual(actCard(effects), { listed: kinds, unproved: kinds.length ? ["--act"] : [], withCard: [] }, JSON.stringify(effects));
    }
});

// --- every form a flag reaches a call by ---

/** The facts of a call with this argv, the rest as a put has them: for trees that read only `argv`. */
const callView = (argv) => asView({ ...PUTS[1], argv });

/** Whether a breadth's warnings hold one of this kind for this flag of this program. */
const warns = (b, kind, program, flag) => b.warnings.some((w) => w.kind === kind && w.program === program && w.flag === flag && w.under.length === 0);

test("a short flag reached inside a cluster or with its value attached gets its warning", () => {
    const iz = lift('(c) => c.argv[0] === "rg" && c.argv.every((a) => !a.startsWith("-z"))');
    assert.ok(treeVerdict(iz, callView(["rg", "-iz", "pat"]), ROOT, "allow"), "the tree admits the cluster");
    assert.ok(warns(deriveBreadth(iz, SHIPPED_MANIFESTS), "runner", "rg", "-z"), "-z through -iz");
    const fpath = lift('(c) => c.argv[0] === "rg" && c.argv.length === 2 && c.argv[1] !== "-f"');
    assert.ok(warns(deriveBreadth(fpath, SHIPPED_MANIFESTS), "path-flag", "rg", "-f"), "-f through -fPATH");
});

/** Every spelling the flag grammar accepts for one flag, written out here apart from the product's: bare (with its value
 *  as the next argument when it takes one), `=v`, the value attached, and each two-letter cluster position with each
 *  one-letter flag of the command that takes no value. */
function grammarSpellings(cmd, flag, spec) {
    if (cmd.syntax === "find") return [[flag, ...Array.from({ length: spec.args ?? 0 }, () => "v"), ...(spec.until ? [spec.until[0]] : [])]];
    const takes = spec.value || spec.attachedValue;
    const out = [spec.value ? [flag, "v"] : [flag]];
    if (flag.startsWith("--") && (spec.value || spec.optionalValue)) out.push([`${flag}=v`]);
    const short = /^-[^-]$/.test(flag);
    if (short && takes) out.push([`${flag}v`]);
    if (short && cmd.clusters) {
        for (const [b, f] of Object.entries(cmd.flags ?? {})) {
            if (!/^-[^-]$/.test(b) || f.value || f.attachedValue || b === flag) continue;
            out.push(spec.value ? [`-${b[1]}${flag[1]}`, "v"] : [`-${b[1]}${flag[1]}`]);
            if (!takes) out.push([`${flag}${b[1]}`]);
        }
    }
    return out;
}

test("every spelling describeCall reads a runner or path flag by, in every shipped manifest, gets the flag's warning", () => {
    const { describeCall } = SHIPPED_DESCRIBE;
    const failures = [];
    let checked = 0;
    const walk = (m, cmd, under) => {
        const tokens = [...Object.entries(cmd.flags ?? {}), ...Object.entries(cmd.primaries ?? {})];
        for (const [flag, spec] of tokens) {
            const kinds = [];
            if (spec.runner || (spec.effects ?? []).includes("runs-code")) kinds.push("runner");
            if (spec.valueIsPath || spec.valueIsDir || spec.argIsPath) kinds.push("path-flag");
            if (!kinds.length) continue;
            const base = describeCall([m.program, ...under], m);
            for (const spelled of grammarSpellings(cmd, flag, spec)) {
                const argv = [m.program, ...under, ...spelled];
                const d = describeCall(argv, m);
                const reads = d.runner !== base.runner || d.pathArgs.length > base.pathArgs.length || d.dirArg !== base.dirArg || d.why.some((w) => w.startsWith(`${flag}'s `));
                if (!reads) { failures.push(`${argv.join(" ")}: describeCall does not read ${flag} (the row's own spelling is wrong)`); continue; }
                const pinned = `(c) => c.argv.length === ${argv.length} && ${argv.map((a, i) => `c.argv[${i}] === ${JSON.stringify(a)}`).join(" && ")}`;
                const others = `(c) => c.argv[0] === ${JSON.stringify(m.program)} && c.argv.length === ${argv.length} && ${argv.slice(1).map((_, j) => `c.argv[${j + 1}] !== ${JSON.stringify(flag)} && !c.argv[${j + 1}].startsWith(${JSON.stringify(flag + "=")})`).join(" && ")}`;
                for (const src of [pinned, others]) {
                    const tree = lift(src);
                    if (!treeVerdict(tree, callView(argv), ROOT, "allow")) continue;
                    checked++;
                    const b = deriveBreadth(tree, { [m.program]: m });
                    const hit = !b.overCap && b.warnings.some((w) => kinds.includes(w.kind) && w.program === m.program && w.flag === flag && JSON.stringify(w.under) === JSON.stringify(under));
                    if (!hit) failures.push(`${src}: no ${kinds.join("/")} warning for ${flag}`);
                }
            }
        }
        for (const [name, sub] of Object.entries(cmd.subcommands ?? {})) walk(m, sub, [...under, name]);
    };
    for (const m of Object.values(SHIPPED_MANIFESTS)) walk(m, m.command, []);
    assert.ok(checked > 100, `only ${checked} spellings checked`);
    assert.deepEqual(failures, []);
});

test("a long flag reached only with its value after = gets its warning", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "rg" && c.argv.length === 2 && c.argv[1] !== "--pre"'), SHIPPED_MANIFESTS);
    assert.ok(warns(b, "runner", "rg", "--pre"), "--pre through --pre=sh");
});

test("a cluster on a command whose short flags do not combine is read as unknown, so the breadth need not spell one", () => {
    const { describeCall } = SHIPPED_DESCRIBE;
    const why = (argv) => describeCall(argv, SHIPPED_MANIFESTS.git).why.join("\n");
    assert.match(why(["git", "push", "-nf"]), /-nf: this command's short flags do not combine/);
    assert.doesNotMatch(why(["git", "push", "-n"]), /do not combine/);
});

test("a flag reached only by a value past a constant the tree names gets its warning", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "rg" && c.argv.length === 2 && c.argv[1].startsWith("--pre=/opt") && c.argv[1] !== "--pre=/opt"'), SHIPPED_MANIFESTS);
    assert.ok(warns(b, "runner", "rg", "--pre"), "--pre through --pre=/opt<more>");
});

test("a flag inside a cluster longer than the tree's single-dash constant gets its warning", () => {
    const tree = lift('(c) => c.argv[0] === "rg" && c.argv.length === 2 && c.argv[1].startsWith("-in") && !c.argv[1].startsWith("-inz") && c.argv[1] !== "-in"');
    assert.ok(treeVerdict(tree, callView(["rg", "-inwz"]), ROOT, "allow"), "the tree admits -inwz");
    assert.ok(warns(deriveBreadth(tree, SHIPPED_MANIFESTS), "runner", "rg", "-z"), "-z through -inwz");
});

test("a flag the tree admits only past its first option position gets its warning", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "rg" && c.argv.length === 3 && c.argv[1] === "-i" && c.argv[2] === "-z"'), SHIPPED_MANIFESTS);
    assert.ok(warns(b, "runner", "rg", "-z"), "-z at argv[2]");
});

test("a flag the tree admits one past the highest position it fixes gets its warning", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "rg" && c.argv[1] === "pat"'), SHIPPED_MANIFESTS);
    assert.ok(warns(b, "runner", "rg", "-z"), "-z at argv[2]");
});

test("a flag value below a path an under atom names gets its warning", () => {
    const at = (k) => ["argv", k];
    const tree = { op: "all", of: [{ op: "is", field: at(0), value: "rg" }, { op: "argCount", values: [3] }, { op: "is", field: at(1), value: "pat" }, { op: "under", field: at(2), value: "--pre=/opt" }] };
    assert.ok(treeVerdict(tree, callView(["rg", "pat", "--pre=/opt/x"]), ROOT, "allow"), "the tree admits --pre=/opt/x");
    assert.ok(warns(deriveBreadth(tree, SHIPPED_MANIFESTS), "runner", "rg", "--pre"), "--pre through --pre=/opt/x");
});

test("a negated every over the paths leaves a secret path open", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "rg" && !c.paths.every((p) => p.secret)'), SHIPPED_MANIFESTS);
    assert.equal(b.paths.secret, true);
});

test("a program with its own manifest and an interpreted script's warns for the flags of both", () => {
    const ep = { program: "node", entrypoint: { path: "scripts/tool.mjs", sha256: "0".repeat(64) }, okCodes: [0], echoes: false,
        command: { effects: ["read"], paths: "operands", flags: { "-x": { runner: true } } } };
    const bin = { program: "node", version: { range: "*", args: [], pattern: "" }, okCodes: [0], echoes: false,
        command: { effects: ["read"], paths: "none", flags: { "-b": { runner: true } } } };
    for (const manifests of [{ "node scripts/tool.mjs": ep, node: bin }, { node: bin, "node scripts/tool.mjs": ep }]) {
        const b = deriveBreadth(lift('(c) => c.argv[0] === "node"'), manifests);
        assert.ok(warns(b, "runner", "node", "-x") && warns(b, "runner", "node", "-b"), JSON.stringify(b.warnings));
    }
});

test("a program pinned twice, by name and by path, gets each warning once", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "rg" || c.program.path === "/usr/bin/rg"'), SHIPPED_MANIFESTS);
    const keys = b.warnings.map((w) => JSON.stringify(w));
    assert.ok(keys.length > 0);
    assert.deepEqual(keys, [...new Set(keys)]);
});

test("a flag only one flavour of a program has gets its warning", () => {
    const b = deriveBreadth(lift('(c) => c.argv[0] === "tool"'), FLAVOURED_MANIFESTS);
    assert.ok(b.warnings.some((w) => w.flag === "--out"), JSON.stringify(b.warnings));
});

// --- the subcommand the tree pins ---

/** The warnings that name a flag, as "kind under/flag", sorted. */
const flagList = (src, manifests = SHIPPED_MANIFESTS) => deriveBreadth(lift(src), manifests).warnings.filter((w) => w.flag !== undefined).map((w) => `${w.kind} ${[...w.under, w.flag].join("/")}`).sort();

test("a rule that pins the word after the program to a subcommand warns of that subcommand's flags alone", () => {
    const LOG = ["path-flag log/--output", "path-flag log/-O", "runner log/--ext-diff", "runner log/--show-signature", "runner log/--textconv", "writes log/--output"];
    assert.deepEqual(flagList('(c) => c.argv[0] === "git" && c.argv[1] === "log"'), LOG);
    assert.deepEqual(flagList('(c) => c.program.path === "/usr/bin/git" && c.argv[1] === "log"'), LOG);
    const two = flagList('(c) => c.argv[0] === "git" && ["log", "push"].includes(c.argv[1])');
    assert.deepEqual([...new Set(two.map((w) => w.split(" ")[1].split("/")[0]))], ["log", "push"], "two pinned subcommands: the flags of both and of no other");
});

test("every way a rule leaves the word after the program open keeps the warnings of the program's own options and of a later subcommand", () => {
    const G = 'c.argv[0] === "git"', LOG = 'c.argv[1] === "log"';
    const open = {
        "nothing said": `${G}`,
        "a prefix": `${G} && c.argv[1].startsWith("log")`,
        "another value": `${G} && c.argv[1] !== "status"`,
        "an empty constant": `${G} && ["log", ""].includes(c.argv[1])`,
        "a constant beginning with -": `${G} && ["log", "-C"].includes(c.argv[1])`,
        "a constant that is no subcommand": `${G} && c.argv[1] === "lg"`,
        "a list where one value is none": `${G} && ["log", "lg"].includes(c.argv[1])`,
        "a negated atom": `${G} && !(${LOG})`,
        "a disjoined atom": `${G} && (${LOG} || c.cwd.inRoot)`,
        "a value unlike every constant": `${G} && (${LOG} || (!c.argv[1].startsWith("git") && !c.argv[1].startsWith("log")))`,
        "an element test in place of the position": `${G} && c.argv.some((a) => a.startsWith("log"))`,
        "an element test beside it": `${G} && (${LOG} || c.argv.every((a) => !a.startsWith("--force")))`,
        "the subcommand pinned after an option": `${G} && c.argv[1] === "-C" && c.argv[3] === "log"`,
    };
    for (const [name, body] of Object.entries(open)) {
        const got = flagList(`(c) => ${body}`);
        assert.ok(got.includes("runner -c") || got.includes("path-flag -C"), `${name}: the program's own options`);
        assert.ok(got.some((w) => w.includes(" push/")) || /argv\[3\]/.test(body), `${name}: a later subcommand`);
    }
    // `git -C /w log`: the option's level and log's both.
    const c = flagList(`(c) => ${open["the subcommand pinned after an option"]}`);
    assert.ok(c.includes("path-flag -C") && c.includes("runner log/--ext-diff"), c.join(", "));
});

test("an interpreted script's subcommand is read at the word after the script, never at the script's own", () => {
    const manifests = { "node scripts/tool.mjs": { program: "node", entrypoint: { path: "scripts/tool.mjs", sha256: "0".repeat(64) }, okCodes: [0], echoes: false,
        command: { effects: ["read"], paths: "none", flags: { "-x": { runner: true } }, subcommands: { build: { effects: ["read"], paths: "none", flags: { "-y": { runner: true } } } } } } };
    assert.deepEqual(flagList('(c) => c.argv[0] === "node" && c.argv[2] === "build"', manifests), ["runner build/-y"]);
    assert.deepEqual(flagList('(c) => c.argv[0] === "node" && c.argv[1] === "build"', manifests), ["runner -x", "runner build/-y"]);
});

test("a name a manifest lists as a subcommand but the call grammar reads as an option, or as nothing, pins none", () => {
    const run = { effects: ["runs-code"] };
    const m = { ...SHIPPED_MANIFESTS.git, command: { effects: [], noPaths: true, flags: { "--run": run }, subcommands: { "-x": { effects: [], noPaths: true, flags: {} }, "": { effects: [], noPaths: true, flags: {} }, ok: { effects: [], noPaths: true, flags: {} } } } };
    const of = (v) => flagList(`(c) => c.argv[0] === "git" && ["ok", ${JSON.stringify(v)}].includes(c.argv[1])`, { git: m });
    assert.deepEqual(of("ok"), [], "control: a real one pins");
    for (const v of ["-x", "", "toString"]) assert.deepEqual(of(v), ["runner --run"], JSON.stringify(v));
});

test("the shorter list holds at a nested level: a pinned `a x` leaves out a's options, and a rule that leaves the word after a open keeps them", () => {
    const of = (rest) => flagList(`(c) => c.argv[0] === "deep" && ${rest}`, DEEP_MANIFESTS);
    const TOP = "runner --e0", MID = "writes a/--e1", LEAF = "network a/x/--e2";
    assert.deepEqual(of('c.argv[1] === "a" && c.argv[2] === "x"'), [LEAF, "runner a/x/-t"]);
    for (const [name, rest] of Object.entries({
        "a's position not pinned": 'c.argv[1] === "a"',
        "a word between a and the pinned one": 'c.argv[1] === "a" && c.argv[3] === "x"',
        "a prefix after a": 'c.argv[1] === "a" && c.argv[2].startsWith("x")',
        "a word that is no subcommand of a": 'c.argv[1] === "a" && ["x", "z"].includes(c.argv[2])',
    })) {
        const got = of(rest);
        assert.ok(got.includes(MID) && got.includes(LEAF), `${name}: ${got.join(", ")}`);
        assert.ok(!got.includes(TOP), `${name}: the program's own level is pinned`);
    }
    const open = of('c.argv[2] === "x"');
    assert.ok([TOP, MID, LEAF].every((w) => open.includes(w)), "the word after the program open: every level's");
});

test("a subcommand after an option's value keeps its own options though the word a rule pins is a subcommand of it", () => {
    const { describePre } = SHIPPED_DESCRIBE;
    for (const [rule, argv] of [
        ['c.argv[2] === "x"', ["deep", "--v0", "x", "a", "--e1"]],
        ['c.argv[2] === "x" && c.argv[4] === "x"', ["deep", "--v0", "x", "--v0", "x", "a", "--e1"]],
        ['c.argv[2] === "x" && c.argv[3] === "a"', ["deep", "--v0", "x", "a", "--e1"]],
    ]) {
        const src = `(c) => c.argv[0] === "deep" && ${rule}`;
        assert.ok(treeVerdict(lift(src), callView(argv), ROOT, "allow"), `control: ${rule} admits ${argv.join(" ")}`);
        const d = describePre(argv, DEEP, { version: "1.0.0" });
        assert.deepEqual(d.description.subcommand, ["a"], `control: ${argv.join(" ")} is read as deep a`);
        assert.ok(d.terms.some((t) => t.term === "write"), "control: and --e1 as a's own option");
        assert.ok(flagList(src, DEEP_MANIFESTS).includes("writes a/--e1"), rule);
    }
});

test("no effect of any call of up to five words the made-up three-level program admits is missing from the card of a rule that admits it, over every rule shape", () => {
    const { describePre, validateManifest } = SHIPPED_DESCRIBE;
    assert.deepEqual(validateManifest(DEEP), [], "control: the manifest is one a person could register");
    const names = new Set(), walk = (c) => { Object.keys(c.flags).forEach((f) => names.add(f)); for (const [n, s] of Object.entries(c.subcommands ?? {})) { names.add(n); walk(s); } };
    walk(DEEP.command);
    const words = [...names, "w"], WORDS = 5;
    // Every call describeCall reads to the end, with the lines each of its flags owes: what a call gains with the flag last.
    const calls = [];
    const readOf = (argv) => { const { description: d, terms } = describePre(argv, DEEP, { version: "1.0.0" }); return { why: d.why, under: d.subcommand, terms: terms.map((t) => (typeof t.term === "object" ? "network" : t.term === "runs-code" ? "runner" : t.term === "write" ? "writes" : t.term)) }; };
    (function grow(argv, was, owed) {
        for (const w of argv.length > WORDS ? [] : words) {
            const next = [...argv, w], r = readOf(next);
            // A last flag still waiting for its value is no call yet; any other gap ends the branch: its effects are unknown.
            const waits = r.why.length > 0 && r.why.every((x) => / needs a value$/.test(x));
            if (r.why.length && !waits) continue;
            // An unfinished call's terms are not read, so they are not counted either.
            if (waits) { grow(next, was, owed); continue; }
            const gained = r.terms.slice(was);
            const mine = gained.length ? [...owed, ...gained.map((k) => `${k} ${[...r.under, w].join("/")}`)] : owed;
            if (mine.length) calls.push({ argv: next, view: callView(next), owed: mine });
            grow(next, r.terms.length, mine);
        }
    })(["deep"], 0, []);
    const lines = new Set(calls.flatMap((c) => c.owed));
    assert.ok(calls.length > 5000 && lines.size === 2 + 2 * 3 + 4 * 2, `control: ${calls.length} calls with an effect, owing ${[...lines].join(", ")}`);
    // Each of the first four words: open, pinned to a word of the first or the second level, to an option, and each way out.
    const at = (k) => [null, `c.argv[${k}] === "a"`, `c.argv[${k}] === "x"`, `c.argv[${k}] === "--v0"`, `c.argv[${k}] !== "a"`, `c.argv[${k}].startsWith("x")`, `["a", "x"].includes(c.argv[${k}])`];
    const rules = [];
    for (const p of at(1)) for (const q of at(2)) for (const r of at(3)) for (const s of at(4)) rules.push([p, q, r, s].filter(Boolean));
    const more = ['["a", ""].includes(c.argv[1])', '["a", "--v0"].includes(c.argv[1])', '["a", "b"].includes(c.argv[1])', '!(c.argv[1] === "a")', '(c.argv[1] === "a" || c.argv[2] === "x")', '(c.argv[1] === "a" || c.cwd.inRoot)',
        '(c.argv[1] === "a" || (!c.argv[1].startsWith("deep") && !c.argv[1].startsWith("a")))', 'c.argv.some((v) => v.startsWith("x"))', 'c.argv.every((v) => !v.startsWith("--p"))', 'c.argv[5] === "x"'];
    for (const m of more) { rules.push([m]); for (const q of at(2).slice(1)) rules.push([m, q]); }
    for (const n of [4, 5, 6]) for (const p of at(1)) for (const q of at(2)) for (const r of at(3)) rules.push([p, q, r, `c.argv.length === ${n}`].filter(Boolean));
    // A rule reads a word only by equality with, or a prefix from, the strings the rules name: two calls whose words answer
    // all of those alike get the same verdict from every rule, so one call of each kind is asked for each line it owes.
    const named = [...new Set(rules.flat().flatMap((x) => [...x.matchAll(/"([^"]*)"/g)].map((m) => m[1])))];
    const kindOf = new Map(words.map((w) => [w, named.map((n) => (w === n ? "=" : w.startsWith(n) ? "<" : ".")).join("")]));
    const owing = new Map([...lines].map((l) => [l, new Map()]));
    for (const c of calls) { const kind = c.argv.slice(1).map((w) => kindOf.get(w)).join(" "); for (const l of c.owed) if (!owing.get(l).has(kind)) owing.get(l).set(kind, c); }
    const failures = [];
    let short = 0, checked = 0;
    for (const parts of rules) {
        const src = `(c) => ${['c.argv[0] === "deep"', ...parts].join(" && ")}`, tree = lift(src);
        const has = new Set(flagList(src, DEEP_MANIFESTS)), missing = new Set([...lines].filter((l) => !has.has(l)));
        if (!missing.size) continue;
        short++;
        // Only a call owing a line the card lacks can be one the card understates.
        const asked = new Map([...missing].flatMap((l) => [...owing.get(l)]));
        for (const c of asked.values()) { checked++; if (treeVerdict(tree, c.view, ROOT, "allow")) { failures.push(`${src}: ${c.argv.join(" ")} owes ${c.owed.join(", ")}`); break; } }
    }
    assert.ok(short > 500 && checked > 100000, `control: ${rules.length} rules, ${short} with a shorter card, ${checked} calls asked`);
    assert.deepEqual(failures.slice(0, 20), []);
});

test("a pinned subcommand leaves out the level's own options also when a constant later in the call leaves their clusters undecided", () => {
    const m = { ...SHIPPED_MANIFESTS.git, command: { effects: [], noPaths: true, clusters: true, flags: { "-r": { effects: ["runs-code"] } }, subcommands: { ok: { effects: [], noPaths: true, flags: {} } } } };
    const of = (word) => flagList(`(c) => c.argv[0] === "git" && ${word} && c.argv[2] !== "-abc"`, { git: m });
    assert.deepEqual(of('c.argv[1] === "ok"'), []);
    assert.deepEqual(of('c.argv[1].startsWith("ok")'), ["runner -r"], "control: the same constant with the word open");
});

test("no effect describeCall reads in a call a pinned rule admits is missing from its warnings: every subcommand and flag of every shipped manifest", () => {
    const { describePre, inRange } = SHIPPED_DESCRIBE;
    const WRITES = new Set(["write", "write-names"]);
    const failures = [];
    let checked = 0, found = 0, skipped = 0;
    for (const m of Object.values(SHIPPED_MANIFESTS)) {
        if (!m.command.subcommands) continue;
        const version = ["2.55.0"].find((v) => inRange(v, m.version.range));
        assert.ok(version, `control: ${m.program} has a version to describe`);
        /** What the oracle reads in a call, as the kinds a warning may have. */
        const reads = (argv) => {
            const { description: d, terms } = describePre(argv, m, { version });
            const n = (f) => terms.filter((t) => f(t.term)).length;
            // A flag its level does not declare: the call's effects are unknown, and what follows it is no flag's value.
            if (d.why.some((w) => /^flag .* is not in the manifest$/.test(w))) return null;
            return { under: d.subcommand, runner: +d.runner + n((t) => t === "runs-code"), writes: n((t) => WRITES.has(t)) + d.pathArgs.filter((p) => p.role === "write").length, network: n((t) => typeof t === "object" && "network" in t),
                "path-flag": d.pathArgs.length + (d.dirArg !== null ? 1 : 0) + d.why.filter((w) => /'s (path|directory) /.test(w)).length };
        };
        /** Whether describeCall says the call's last word, a flag, lacks its value. */
        const missesValue = (argv) => describePre(argv, m, { version }).description.why.some((w) => / needs a value$/.test(w));
        const nodes = [];
        (function walk(cmd, under) { nodes.push({ cmd, under }); for (const [n, s] of Object.entries(cmd.subcommands ?? {})) walk(s, [...under, n]); })(m.command, []);
        // Every flag of every level, in every spelling, once each.
        const forms = new Map();
        for (const { cmd } of nodes) for (const [flag, spec] of Object.entries(cmd.flags ?? {})) for (const s of grammarSpellings(cmd, flag, spec)) forms.set(JSON.stringify(s), s);
        for (const { under } of nodes.slice(1)) {
            // Pinned whole, pinned at the first level only, and the first level pinned to a list of every subcommand.
            const at = under.map((u, i) => `c.argv[${i + 1}] === ${JSON.stringify(u)}`);
            const srcs = [at.join(" && "), at[0], `${JSON.stringify(Object.keys(m.command.subcommands))}.includes(c.argv[1])`];
            const rules = [...new Set(srcs)].map((s) => { const src = `(c) => c.argv[0] === ${JSON.stringify(m.program)} && ${s}`; const tree = lift(src); return { src, tree, b: deriveBreadth(tree, { [m.program]: m }) }; });
            const later = Object.keys(m.command.subcommands).find((n) => n !== under[0]);
            for (const s of forms.values()) for (const [before, after] of [[[], []], [[], ["x"]], [[later], []]]) {
                const bare = [m.program, ...under, ...before, ...after], argv = [m.program, ...under, ...before, ...s, ...after];
                // A flag spelled with its value as the next argument (`-p v`), at a level where the same name takes none: "v" is
                // an operand there, and what it adds is the "Paths" line's, not the flag's. The flag's own spelling is tried too.
                if (s.length > 1 && !missesValue([...bare.slice(0, bare.length - after.length), s[0]])) { skipped++; continue; }
                const r = reads(argv), base = reads(bare);
                if (!r) continue;
                const kinds = ["runner", "writes", "network", "path-flag"].filter((k) => r[k] > base[k]);
                if (!kinds.length) continue;
                found++;
                const names = [s[0].split("=")[0], ...[...s[0].slice(1)].map((ch) => `-${ch}`)];
                for (const { src, tree, b } of rules) {
                    if (!treeVerdict(tree, callView(argv), ROOT, "allow")) { failures.push(`${src} does not admit ${argv.join(" ")}`); continue; }
                    for (const k of kinds) {
                        checked++;
                        if (!b.warnings.some((w) => w.kind === k && names.includes(w.flag) && w.under.join(" ") === r.under.join(" "))) failures.push(`${src}: ${argv.join(" ")} ${k} under ${r.under.join(" ")}`);
                    }
                }
            }
        }
    }
    assert.ok(found > 100 && checked > 300 && skipped > 0, `control: ${found} calls with an effect, ${checked} checks, ${skipped} skipped`);
    assert.deepEqual(failures.slice(0, 20), []);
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
