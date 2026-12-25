// resource-target.test.mjs — which repository a call acts on (src/shell/resource-target.ts, PROGRAM_MANIFEST.md "Resources"): the canonical name, the agreement of every source, and the target as describeCall reports it.
import { test } from "node:test";
import assert from "node:assert/strict";

const { canonicalTarget, resolveTarget } = await import("../src/shell/resource-target.ts");
const { describeCall, describePre, validateManifest } = await import("../src/shell/program-manifest.ts");

const PATTERN = "^[a-z0-9-]{1,39}/[a-z0-9._-]{1,100}$";
const PULL = "^https://github\\.com/([^/]+/[^/]+)/(?:pull|issues)/\\d+$";
const REPO = { pattern: PATTERN, from: [{ flag: ["-R", "--repo"] }, { operand: { pattern: PULL } }, { cwd: { gitRemote: { hosts: ["github.com"] } } }] };
const remote = (target, host = "github.com", name = "origin") => ({ name, host, target });

const M = {
    program: "tool", version: { range: "*", args: [], pattern: "" }, resources: { repo: REPO },
    command: {
        effects: [], paths: "none", flags: { "-R": { value: true }, "--repo": { value: true }, "-C": { value: true, valueIsDir: true } },
        subcommands: {
            merge: {
                effects: [{ network: { direction: "both" } }, { resource: "repo", family: "pr.merge", op: "write" }], paths: "none", clusters: true, terminator: "--",
                flags: { "-R": { value: true }, "--repo": { value: true }, "--body": { value: true }, "-d": {}, "--admin": { effects: [{ resource: "repo", family: "pr.merge.admin", op: "write" }] } },
            },
            at: { effects: [{ resource: "repo", family: "pr.view", op: "read" }], paths: "repo", flags: { "-C": { value: true, valueIsDir: true } } },
        },
    },
};
/** The targets of a call's api resources, by family. */
const targets = (args, remotes) => {
    const d = describeCall(["tool", ...args], M, { remotes });
    assert.equal(d.described, true, d.why.join("; "));
    return Object.fromEntries(d.effects.filter((e) => e.res.kind === "api").map((e) => [e.res.family, e.res.target]));
};
const merged = (args, remotes) => targets(["merge", ...args], remotes)["pr.merge"];

// --- one canonical name ---

test("every form of one repository reaches one name", () => {
    for (const v of ["owner/repo", "Owner/Repo", "owner/repo.git", "github.com/Owner/Repo.git", "GitHub.com/owner/REPO"])
        assert.equal(canonicalTarget(v, PATTERN, ["github.com"]), "owner/repo", v);
});

test("anything else has no name", () => {
    for (const v of ["", "repo", "/repo", "owner/", "owner/repo/", "/owner/repo", "ghe.example.com/o/r", "github.com./o/r", "github.com/o/r/x", "o/.git", "o/.", "o/..", "../r",
        "o/r%2e", "o%2fr/x", "o/r ", " o/r", "o/r\n", "o/\u212A", "\u043E/r", "o\\r", "https://github.com/o/r", "git@github.com:o/r", "o/r?x", "o/r#x", `o/${"r".repeat(101)}`, `o/${"r".repeat(5000)}`])
        assert.equal(canonicalTarget(v, PATTERN, ["github.com"]), null, JSON.stringify(v.slice(0, 40)));
});

test("a pattern is held to the whole name, anchored or not, alternation included", () => {
    assert.equal(canonicalTarget("o/r-evil", "o/r", []), null);
    assert.equal(canonicalTarget("o/r-evil", "^o/r|^o/x$", []), null);
    assert.equal(canonicalTarget("o/r", "o/r", []), "o/r");
});

// --- the sources together, never first-match ---

test("a flag names the target in every spelling, at every level of the command", () => {
    for (const a of [["-R", "O/R"], ["-RO/R"], ["-dRO/R"], ["--repo", "O/R"], ["--repo=O/R"], ["--repo=o/r", "-R", "O/R.git"]]) assert.equal(merged(a), "o/r", a.join(" "));
    assert.equal(targets(["-R", "o/r", "merge"])["pr.merge"], "o/r", "before the subcommand");
    assert.equal(targets(["-R", "o/r", "merge", "-R", "c/d"])["pr.merge"], null, "two levels that differ");
});

test("two values that differ, or one that is not read, leave no target, whichever comes last", () => {
    const here = [remote("o/r")];
    for (const a of [["-R", "a/b", "-R", "c/d"], ["-R", "a/b", "--repo=c/d"], ["-R", "a/b", "https://github.com/c/d/pull/5"], ["https://github.com/a/b/pull/5", "https://github.com/c/d/pull/5"],
        ["-R", "ghe.example.com/o/r"], ["-R", "ghe.example.com/o/r", "-R", "o/r"], ["-R", "o/r", "-R", ""], ["--repo="]]) assert.equal(merged(a, here), null, a.join(" "));
    assert.equal(merged(["-R", "a/b", "https://github.com/A/B/pull/5"], here), "a/b", "agreeing sources");
});

test("a URL operand no source reads leaves no target, and never the repository the call runs in", () => {
    const here = [remote("o/r")];
    for (const u of ["https://ghe.example.com/a/b/pull/5", "http://github.com/a/b/pull/5", "HTTPS://github.com/a/b/pull/5", "https:/a/b/pull/5", "https://github.com/a/b/pull/5/files",
        "https://github.com/a%2fx/b/pull/5", "https://github.com/../b/pull/5"]) {
        assert.equal(merged([u], here), null, u);
        assert.equal(merged(["-R", "o/r", u], here), null, `beside -R: ${u}`);
        assert.equal(merged(["--", u], here), null, `after --: ${u}`);
    }
    assert.equal(merged(["--body", "https://ghe.example.com/a/b", "5"], here), "o/r", "another flag's value names nothing");
});

test("a dot segment or an escape after the name in an operand leaves no target", () => {
    const api = { pattern: PATTERN, from: [{ operand: { pattern: "^repos/([^/]+/[^/]+)/" } }] };
    const t = (a) => resolveTarget(api, { flags: [], operands: [a] }, null);
    assert.equal(t("repos/O/R/pulls?state=open"), "o/r");
    for (const a of ["repos/o/r/../../c/d/pulls", "repos/o/r/./x", "repos/o/r/%2e%2e/x", "repos/o/r/..\\x", "repos/o/r/..?x", "repos/{owner}/{repo}/pulls"]) assert.equal(t(a), null, a);
});

test("a resource with no cwd source takes nothing from the repository the call runs in", () => {
    const api = structuredClone(M);
    api.resources.apiRepo = { pattern: PATTERN, from: [{ operand: { pattern: "^repos/([^/]+/[^/]+)/" } }] };
    api.command.subcommands.api = { effects: [{ resource: "apiRepo", family: "api", op: "read" }], paths: "none", flags: { "-f": { value: true, effects: [{ resource: "apiRepo", family: "api", op: "write" }] } } };
    assert.deepEqual(validateManifest(api), []);
    const t = (...args) => describeCall(["tool", "api", ...args], api, { remotes: [remote("o/r")] }).effects.map((e) => e.res.target);
    for (const a of [["graphql"], ["user/repos"], ["x/repos/o/r/pulls"], ["search?q=repos/o/r/pulls"], ["user?next=/repos/o/r/"], [" repos/o/r/pulls"]]) assert.deepEqual(t(...a), [null], a.join(" "));
    assert.deepEqual(t("graphql", "-f", "q=repos/o/r/pulls"), [null, null], "a flag's value names nothing");
    assert.deepEqual(t("graphql", "-f", "repos/o/r/pulls"), [null, null]);
    assert.deepEqual(t("repos/o/r/pulls"), ["o/r"], "control: the same route resolves an endpoint that starts with it");
});

// --- the repository the call runs in ---

test("the cwd's remotes name the target only when the arguments name none and every listed host's remote agrees", () => {
    const fork = remote("me/r", "github.com", "fork");
    assert.equal(merged(["5"], [remote("o/r")]), "o/r");
    assert.equal(merged(["5"], [remote("o/r"), remote("o/r", "github.com", "upstream")]), "o/r");
    assert.equal(merged(["5"], [remote("o/r"), remote("c/d", "gitlab.com", "mirror")]), "o/r", "a remote on another host does not count");
    assert.equal(merged(["5"], [remote("o/r"), fork]), null, "two that differ");
    assert.equal(merged(["-R", "a/b", "5"], [remote("o/r"), fork]), "a/b", "the arguments come first");
    for (const none of [undefined, null, [], [remote("c/d", "gitlab.com")], [remote("o/r", "github.com.")]]) assert.equal(merged(["5"], none), null, JSON.stringify(none));
});

test("a directory flag moves the call to a repository the cwd's remotes do not name", () => {
    assert.equal(targets(["at"], [remote("o/r")])["pr.view"], "o/r");
    assert.equal(targets(["at", "-C", "../other"], [remote("o/r")])["pr.view"], null);
});

// --- the call's effects ---

test("each family a call names carries the target, and a flag's own family is a separate effect", () => {
    assert.deepEqual(targets(["merge", "--admin", "-R", "O/R"]), { "pr.merge": "o/r", "pr.merge.admin": "o/r" });
    assert.deepEqual(describePre(["tool", "merge", "-R", "O/R"], M).terms.map((t) => t.target), [undefined, "o/r"]);
});

test("a call that is not described names no target", () => {
    const d = describeCall(["tool", "merge", "--unlisted", "-R", "o/r"], M);
    assert.equal(d.described, false);
    assert.equal(d.effects, "unknown");
});

test("the manifest the rows above use is valid", () => assert.deepEqual(validateManifest(M), []));

// --- the work a long argument can cost ---

/**
 * Why a pattern could cost more than one pass over an argument, or null when it cannot: it starts at one place (`^`), no
 * group repeats, and the character after an unbounded run is never one the run takes, so a match never has a second way
 * to split the text. Patterns of literals, classes, groups and alternations only.
 */
function backtracks(pattern) {
    if (!pattern.startsWith("^")) return "not anchored, so every start is tried";
    const tokens = pattern.slice(1).match(/\[(?:\\.|[^\]])*\]|\\.|\(\?:|\{\d+(?:,\d*)?\}|[^]/g);
    if (tokens.some((t, i) => tokens[i - 1] === ")" && /^[+*?{]/.test(t))) return "a group repeats";
    const ascii = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i));
    for (let i = 0; i < tokens.length; i++) {
        const unbounded = /^(?:[+*]|\{\d+,\})$/.test(tokens[i]);
        if (!unbounded) continue;
        let j = i + 1;
        while (tokens[j] === ")") j++;
        if (tokens[j] === "$" || tokens[j] === undefined) continue;
        if (/^(?:\(|\(\?:|\|)$/.test(tokens[j])) return "a run is followed by a choice";
        const [run, next] = [new RegExp(`^${tokens[i - 1]}$`), new RegExp(`^${tokens[j]}$`)];
        if (ascii.some((c) => run.test(c) && next.test(c))) return `the run ${tokens[i - 1]} takes what follows it`;
    }
    return null;
}

/** Every resource the shipped manifests declare, and the spec's three patterns. */
const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
const SPECS = [
    ...Object.values(SHIPPED_MANIFESTS).flatMap((m) => Object.entries(m.resources ?? {}).map(([k, r]) => [`${m.program} ${k}`, r])),
    ["the spec's repo", REPO], ["the spec's apiRepo", { pattern: PATTERN, from: [{ operand: { pattern: "^repos/([^/]+/[^/]+)/" } }] }],
];

test("no pattern a shipped manifest declares can backtrack over an argument", () => {
    for (const bad of ["^(a+)+$", "^a+a+$", "^[^/]+[a-z]+/", "a+/", "^a+(?:b|a)$"]) assert.ok(backtracks(bad), `control: ${bad}`);
    for (const [name, r] of SPECS) for (const p of [r.pattern, ...r.from.flatMap((s) => "operand" in s ? [s.operand.pattern] : [])]) assert.equal(backtracks(p), null, `${name}: ${p}`);
});

test("a long adversarial argument is matched once per operand pattern, and one past the cap is never matched", () => {
    const real = RegExp.prototype.exec;
    const count = (r, a) => {
        const ours = new Set(r.from.flatMap((s) => "operand" in s ? [s.operand.pattern] : []));
        let n = 0;
        RegExp.prototype.exec = function (s) { if (ours.has(this.source.replaceAll("\\/", "/"))) n++; return real.call(this, s); };
        try { resolveTarget(r, { flags: [], operands: [a] }, null); } finally { RegExp.prototype.exec = real; }
        return [n, ours.size];
    };
    for (const [name, r] of SPECS) for (const head of ["", "repos/", "https://github.com/"]) for (const unit of ["a", "a/", "/", "0", "a/b/pull/1", "."]) {
        const long = (n) => (head + unit.repeat(n)).slice(0, n);
        const [hits, patterns] = count(r, `${long(2047)}!`);
        assert.equal(hits, patterns, `${name}: ${head}${unit}…`);
        assert.equal(count(r, `${long(2048)}!`)[0], 0, `${name}: past the cap`);
    }
});
