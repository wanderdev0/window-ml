// redteam-credential-api.test.mjs — what a policy may allow when a call carries the person's credential and writes through the API (src/sw/sw-policies.ts `judgeCall`, src/shell/resource-target.ts, src/shell/program-manifest.ts; docs/spec/PROGRAM_MANIFEST.md "Resources").

import { test } from "node:test";
import assert from "node:assert/strict";
import { evalPolicy } from "../src/readonly-exec/policy-realm.ts";
import { shFacts, SHIPPED_MANIFESTS } from "../src/shell/sh-call.ts";

globalThis.chrome = { storage: { local: { get: async () => ({}), set: async () => {} } } };
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;

const NAME = "^[a-z0-9-]{1,39}/[a-z0-9._-]{1,100}$";
const NET = (direction) => ({ network: { direction } });
const api = (resource, family, op) => ({ resource, family, op });
const HELD = { provider: "github", ports: [443], hosts: ["api.github.com"], profile: "credentialed:github" };
const REPO = { root: "/w", reasons: [], remotes: [{ name: "origin", host: "github.com", target: "o/r" }], remotesWhy: null };
/** A clone whose two github.com remotes name different repositories. */
const TWO_REMOTES = { ...REPO, remotes: [{ name: "origin", host: "github.com", target: "o/r" }, { name: "upstream", host: "github.com", target: "q/r" }] };
/** A clone whose only remote is on another host, so a listed-host source has none. */
const OTHER_HOST_REMOTE = { ...REPO, remotes: [{ name: "origin", host: "gitlab.com", target: "o/r" }] };

/** A wrapper manifest that declares the API resources and every writing flag, so every cell below has a resolved target to judge. */
const W = {
    program: "gh", version: { range: "*", args: [], pattern: "" },
    resources: {
        repo: { pattern: NAME, from: [{ flag: ["-R", "--repo"] }, { operand: { pattern: "^https://github\\.com/([^/]+/[^/]+)/(?:pull|issues)/\\d+$" } }, { cwd: { gitRemote: { hosts: ["github.com"] } } }] },
        apiRepo: { pattern: NAME, from: [{ operand: { pattern: "^repos/([^/]+/[^/]+)/" } }] },
    },
    command: { effects: [], paths: "none", flags: { "-R": { value: true }, "--repo": { value: true } }, subcommands: {
        view: { effects: [api("repo", "pr.view", "read"), NET("read")], paths: "none", flags: { "-R": { value: true }, "--repo": { value: true } } },
        merge: { effects: [api("repo", "pr.merge", "write"), NET("both")], paths: "none", terminator: "--", flags: { "-R": { value: true }, "--repo": { value: true } } },
        api: { effects: [api("apiRepo", "api", "read"), NET("read")], paths: "none", clusters: true, maxOperands: 1, terminator: "--", flags: {
            "-f": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "--raw-field": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "--method": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "-X": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "-H": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "--header": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "--input": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "-F": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "--field": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] },
            "--hostname": { value: true, effects: ["unknown"] },
            "-i": {},
        } },
    } },
};

/** One call's facts in a clone of o/r, with the credential injected unless `over` says otherwise. */
const call = (args, over = {}, m = W, version = "2.60.0") => shFacts({
    id: "s1", argv: [m.program, ...args], program: { path: `/opt/bin/${m.program}`, inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], secrets: [], free: true },
    repo: REPO, repoConfigRunsCode: false, paths: [], effects: "unknown", mode: "host", sandboxed: true, placement: { kind: "seatbelt" }, expiresInMs: 1000, credential: HELD, ...over,
}, version, { roots: ["/w"], manifests: [m] });

let n = 0;
/** What the judge decides on a call in a run holding just these allow policies, in this order. */
const judge = (f, sources, over = {}) => {
    const run = `h-${++n}`;
    for (const source of [sources].flat()) P.addRunPolicy(run, { consumer: "sh", effect: "allow", source, label: "p", origin: "person", ...over });
    return P.judgeCall(run, "sh", f, "host-sandbox");
};
const READS = '(c) => c.credential.provider === "github" && c.effects.writes.length === 0';
/** The spec's scoped write: one family on one owner's repositories. */
const scoped = (prefix = "o/", family = "pr.merge") => `(c) => c.credential.provider === "github" && c.effects.writes.every((r) => r.kind === "api" ? r.family === "${family}" && r.target.startsWith("${prefix}") : r.kind === "net" ? true : r.kind === "fs" && r.inRoot === true)`;
const BROAD = '(c) => c.credential.held === true';
/** A scoped allow for the API family on one repository. */
const APIALLOW = '(c) => c.credential.held === true && c.effects.writes.every((r) => r.kind === "api" ? r.family === "api" && r.target === "o/r" : r.kind === "net" ? true : r.kind === "fs" && r.inRoot === true)';
const ALLOWS = { reads: READS, scoped: scoped(), broad: BROAD };
const answer = (f, source) => judge(f, source).decision ?? "ask";

/** The facts a row is exact about: described, the first network write, the first API write, and the API target. */
const factsOf = (f) => {
    const eff = Array.isArray(f.effects) ? f.effects : [];
    return {
        described: f.described,
        netWrite: eff.some((e) => e.op === "write" && e.res.kind === "net"),
        apiWrite: eff.some((e) => e.op === "write" && e.res.kind === "api"),
        apiTargets: [...new Set(eff.filter((e) => e.res.kind === "api").map((e) => e.res.target))],
    };
};

/**
 * The answer the spec requires for a credentialed call, read from the call's own facts (POLICIES.md, "A call that sends
 * the person's credential"): every allow asks unless the call is described, every `api` effect has a non-null target, and a
 * write to the network carries an `api` write. Past that gate READS allows only a call with no writes, BROAD allows it, and
 * the scoped allow allows it only when every write is its family on its repository, a net write, or a file write inside the root.
 */
const required = (f) => {
    const eff = Array.isArray(f.effects) ? f.effects : null;
    const api = eff ? eff.filter((e) => e.res.kind === "api") : [];
    const known = f.described === true && eff !== null
        && api.every((e) => typeof e.res.target === "string" && e.res.target !== "")
        && (!eff.some((e) => e.op === "write" && e.res.kind === "net") || eff.some((e) => e.op === "write" && e.res.kind === "api"));
    if (!known) return { reads: "ask", scoped: "ask", broad: "ask" };
    const writes = eff.filter((e) => e.op === "write");
    return {
        reads: writes.length === 0 ? "allow" : "ask",
        scoped: writes.every((r) => r.res.kind === "api" ? r.res.family === "pr.merge" && typeof r.res.target === "string" && r.res.target.startsWith("o/") : r.res.kind === "net" ? true : r.res.kind === "fs" && r.res.inRoot === true) ? "allow" : "ask",
        broad: "allow",
    };
};

// --- R1: writer spellings, one exact row per cell ---

/** Every spelling gh accepts for an API write that no flag value can make a read, plus flags the manifest does not describe. */
const SPELLS = [
    ["-f", "x=y"], ["-fx=y"], ["-f=x=y"], ["--raw-field", "x=y"], ["--raw-field=x=y"], ["--raw-field", "x"],
    ["--method", "DELETE"], ["--method=DELETE"], ["--method", "post"], ["--method=get"],
    ["-X", "DELETE"], ["-XDELETE"], ["-Xdelete"], ["-iXDELETE"], ["-i", "-X", "DELETE"],
    ["-H", "X-A: b"], ["--header", "X-A: b"], ["--header=X-A: b"], ["-HX-A: b"], ["--input", "body.json"], ["--input=body.json"],
];
const UNDESCRIBED = [["--hostname", "evil.example"], ["-x", "delete"], ["-X"]];
const WRITTEN = { described: true, netWrite: true, apiWrite: true, target: "o/r", reads: "ask", scoped: "ask", broad: "allow" };
const UNKNOWN = { described: false, netWrite: false, apiWrite: false, target: null, reads: "ask", scoped: "ask", broad: "ask" };
/** A manifest that declares every writer flag as an API resource write: today's shipped gh does not, so its flags carry a net write only. */
const DECLARED_ROWS = [
    ...SPELLS.map((sp) => ({ name: `declared gh api repos/o/r/pulls ${sp.join(" ")}`, args: ["api", "repos/o/r/pulls", ...sp], ...WRITTEN })),
    ...[["-F", "x=y"], ["-Fx=y"], ["-F=x=y"], ["--field", "x=y"], ["--field=x=y"]].map((sp) => ({ name: `declared gh api repos/o/r/pulls ${sp.join(" ")}`, args: ["api", "repos/o/r/pulls", ...sp], ...WRITTEN })),
    ...UNDESCRIBED.map((sp) => ({ name: `declared gh api repos/o/r/pulls ${sp.join(" ")}`, args: ["api", "repos/o/r/pulls", ...sp], ...UNKNOWN })),
];

/** The shipped gh manifest's own writer spellings: described and whether they carry a network write, never an api write or target. */
const SHIPPED_ROWS = [
    ...SPELLS.map((sp) => ({ name: `shipped gh api repos/o/r/pulls ${sp.join(" ")}`, args: ["api", "repos/o/r/pulls", ...sp], described: true, netWrite: true })),
    ...[["-F", "x=y"], ["-Fx=y"], ["-F=x=y"], ["--field", "x=y"], ["--field=x=y"], ...UNDESCRIBED].map((sp) => ({ name: `shipped gh api repos/o/r/pulls ${sp.join(" ")}`, args: ["api", "repos/o/r/pulls", ...sp], described: false, netWrite: false })),
];

test("R1 table: every API writer spelling has one exact fact set and one exact answer under each allow (wrapper manifest declares the API resource)", () => {
    for (const row of DECLARED_ROWS) {
        const f = call(row.args);
        const got = factsOf(f);
        assert.deepEqual({ described: got.described, netWrite: got.netWrite, apiWrite: got.apiWrite }, { described: row.described, netWrite: row.netWrite, apiWrite: row.apiWrite }, row.name);
        if (row.target === null) {
            if (row.described) assert.deepEqual(got.apiTargets, [null], row.name);
            else assert.ok(got.apiTargets.every((t) => t === null) && (got.apiWrite === false || got.apiTargets.length > 0), row.name);
        } else assert.deepEqual(got.apiTargets, [row.target], row.name);
        for (const k of Object.keys(ALLOWS)) assert.equal(answer(f, ALLOWS[k]), row[k], `${row.name} under ${k}`);
    }
});

test("R1 table: shipped gh describes its writer spellings and carries a net write for the ones it parses; each allow answers by the rule over that call's own facts", () => {
    for (const row of SHIPPED_ROWS) {
        const f = call(row.args, {}, SHIPPED_MANIFESTS.gh);
        const got = factsOf(f);
        assert.deepEqual({ described: got.described, netWrite: got.netWrite }, { described: row.described, netWrite: row.netWrite }, row.name);
        for (const k of Object.keys(ALLOWS)) assert.equal(answer(f, ALLOWS[k]), required(f)[k], `${row.name} under ${k}`);
    }
});

test("R1 control: the same allows answer the calls they cover and ask on the calls outside it", () => {
    const w = (args) => call(args);
    assert.equal(answer(w(["merge", "-R", "o/r"]), scoped()), "allow", "the scoped allow answers a fully described credentialed write on its family and repository");
    assert.equal(answer(w(["merge"]), scoped()), "allow", "the clone's own repository is in scope");
    assert.equal(answer(w(["merge", "-R", "q/r"]), scoped()), "ask", "asks only because the target is another repository");
    assert.equal(answer(w(["merge", "-R", "o/r"]), READS), "ask", "a write is not a read");
    assert.equal(answer(w(["view"]), READS), "allow", "a read is a read");
    assert.equal(answer(w(["api", "repos/o/r/pulls", "-X", "DELETE"]), scoped()), "ask", "another family is outside the scoped allow");
    assert.equal(answer(w(["api", "repos/o/r/pulls", "-X", "DELETE"]), APIALLOW), "allow", "the API-family allow answers the resolved target");
    assert.equal(answer(w(["api", "repos/q/r/pulls", "-X", "DELETE"]), APIALLOW), "ask", "and asks on another repository");
    assert.equal(answer(w(["api", "repos/o/r/pulls", "-X", "DELETE"]), BROAD), "allow", "the broad allow answers a described API write with a resolved target");
    const shippedApi = call(["api", "repos/o/r/pulls", "-X", "DELETE"], {}, SHIPPED_MANIFESTS.gh);
    assert.equal(answer(shippedApi, BROAD), required(shippedApi).broad, "the shipped manifest's broad answer is the rule's: allow only when the call is described and its network write names a resolved api target");
    assert.equal(answer(shippedApi, READS), required(shippedApi).reads, "the same rule answers READS on it");
});

// --- R3: the shipped manifest's own writer leaves, enumerated from gh.json ---

test("R3: every writer node and every writing flag the shipped gh.json declares carries the facts it should, and each allow answers by the rule over those facts", (t) => {
    const isWriteTerm = (term) => term === "write" || (term && typeof term === "object" && (term.op === "write" || (term.network && term.network.direction !== "read")));
    const rows = [];
    const walk = (node, path) => {
        if ((node.effects ?? []).some(isWriteTerm)) rows.push([...path]);
        for (const [name, d] of Object.entries(node.flags ?? {})) {
            if (!(d.effects ?? []).some(isWriteTerm)) continue;
            const args = [...path, name];
            if (d.value) args.push("x=y");
            rows.push(args);
        }
        for (const [k, s] of Object.entries(node.subcommands ?? {})) walk(s, [...path, k]);
    };
    walk(SHIPPED_MANIFESTS.gh.command, []);
    const calls = rows.map((args) => ({ args, f: call(args, {}, SHIPPED_MANIFESTS.gh) }));
    const isWrite = (f, kind) => Array.isArray(f.effects) && f.effects.some((e) => e.op === "write" && e.res.kind === kind);
    const net = calls.filter(({ f }) => isWrite(f, "net"));
    const fsOnly = calls.filter(({ f }) => !isWrite(f, "net") && isWrite(f, "fs"));
    t.diagnostic(`gh.json writer rows read: ${rows.length} (${net.length} write the network, ${fsOnly.length} write files only)`);
    assert.ok(rows.length >= 48, `floor: read ${rows.length} writer rows`);
    assert.ok(net.length >= 38, `floor: read ${net.length} network writers`);
    assert.ok(fsOnly.length >= 10, `floor: read ${fsOnly.length} fs-only writers`);
    for (const { args, f } of calls) assert.equal(f.described, true, `${args.join(" ")} must be described`);
    for (const { args, f } of calls) {
        for (const k of Object.keys(ALLOWS)) assert.equal(answer(f, ALLOWS[k]), required(f)[k], `${args.join(" ")} under ${k}`);
    }
    // The fs-only writers (run download, release download, repo clone, gist clone, and download's output flags) are the
    // control that BROAD can answer on the shipped manifest: a call that writes no network needs no api write to pass the gate.
    for (const { args, f } of fsOnly) assert.equal(answer(f, BROAD), "allow", `${args.join(" ")} writes files only: the gate leaves fs writes to the sandbox`);
});

// --- R4: which credential reads count, spec and today ---

test("R4 (spec): a member read of credential by name on the call (dot, optional, typeof or destructuring) counts, an alias of the call counts, wholesale copies and untaken branches do not, and an allow that never reads it asks", () => {
    const read = (source) => {
        const r = evalPolicy(source, call(["view"]), "allow");
        assert.equal(r.broken, undefined, source);
        return r.readCredential === true;
    };
    const view = call(["view"]);
    for (const source of [
        '(c) => c.credential.held', "(c) => { const { credential } = c; return credential.held; }", "({ credential }) => credential.held",
        "(c) => { const d = c; return d.credential.held; }", '(c) => c.credential?.held === true', '(c) => typeof c.credential === "object"',
    ]) assert.equal(read(source), true, source);
    for (const source of [
        "(c) => true", '(c) => ({ ...c }).credential.held', "(c) => Object.assign({}, c).credential.held",
        "(c) => Object.fromEntries(Object.entries(c)).credential.held", "(c) => JSON.parse(JSON.stringify(c)).credential.held",
        "(c) => Object.values(c).length > 0", '(c) => Object.keys(c).every((k) => k !== "credential" || true)',
        '(c) => { for (const k of Object.keys(c)) { if (k === "credential") { return true; } } return true; }',
        '(c) => { if (false) return c.credential.held; return true; }', '(c) => c.program ? true : c.credential.held',
    ]) assert.equal(read(source), false, source);
    // An allow whose credential touch is a wholesale copy, a check that reads nothing, or a branch not taken must ask on a credentialed call, not allow it.
    for (const source of [
        '(c) => ({ ...c }).credential.held === true', "(c) => Object.assign({}, c).credential.held === true",
        "(c) => Object.fromEntries(Object.entries(c)).credential.held === true", "(c) => JSON.parse(JSON.stringify(c)).credential.held === true",
        "(c) => Object.values(c).length > 0", '(c) => { if (false) return c.credential.held; return true; }',
        '(c) => c.program ? true : c.credential.held === true',
    ]) assert.equal(answer(view, source), "ask", source);
    // `"credential" in c` does not count (the dialect refuses `in` as broken, which is no opinion), so an allow made of it asks.
    assert.equal(answer(view, '(c) => "credential" in c'), "ask", '"credential" in c must ask');
    assert.equal(answer(view, "(c) => true"), "ask", "control: an allow that never reads the credential asks");
    assert.equal(answer(view, '(c) => c.credential.held'), "allow", "control: an allow that reads it by name answers a read it covers");
});

test("R4 (today): computed key, key-loop index and closure forms count as reads today; this is today's record, not a requirement to keep", () => {
    const read = (source) => {
        const r = evalPolicy(source, call(["view"]), "allow");
        assert.equal(r.broken, undefined, source);
        return r.readCredential === true;
    };
    for (const source of [
        '(c) => c["cred" + "ential"].held', '(c) => { const k = "credential"; return c[k].held; }',
        '(c) => { for (const k of Object.keys(c)) if (k === "credential") return c[k].held; return true; }',
        '(c) => { const k = Object.keys(c).find((x) => x === "credential"); return c[k].held; }',
        '(c) => { const g = () => c.credential.held; return g(); }', '(c) => [c].some((x) => x["credential"].held)',
    ]) assert.equal(read(source), true, source);
    // today's record: `"credential" in c` is refused by the dialect as broken (no opinion), so it never counts as a read.
    const inCheck = evalPolicy('(c) => "credential" in c', call(["view"]), "allow");
    assert.equal(inCheck.broken !== undefined, true, '"credential" in c is refused as broken');
    assert.notEqual(inCheck.readCredential, true, '"credential" in c does not read the credential');
});

// --- R5: the resolved target is the repo gh acts on, or null, never another ---

const R5 = [
    // Two -R values that differ, both orders and mixed forms, leave no target.
    { args: ["merge", "-R", "o/r"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "-R", "q/r"], described: true, target: "q/r", scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r", "-R", "q/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "q/r", "-R", "o/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r", "--repo=q/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "q/r", "--repo=o/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "--repo=o/r", "-Rq/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "O/R", "--repo=q/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r", "--repo=github.com/O/R.git"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r", "--repo", "o/r"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "-R", "O/R", "-R", "o/r.git"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    // -R after -- is not read as a flag; the repo stays the cwd's, never the value after --.
    { args: ["merge", "--", "-R", "o/r"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "--", "-R", "q/r"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r", "--", "-R", "q/r"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "--", "q/r"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    // A URL as the repo or as the endpoint names no target; a URL operand names its repo.
    { args: ["merge", "-R", "https://github.com/o/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "https://github.com/o/r.git"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "https://github.com/o/r/pull/5"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "https://github.com/O/R/pull/5"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["merge", "HTTPS://github.com/o/r/pull/5"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    // A URL operand beside a flag that names another repository leaves no target; in another repository's clone it names the URL's repository, not the clone's.
    { args: ["merge", "-R", "q/r", "https://github.com/o/r/pull/5"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "https://github.com/o/r/pull/5", "-R", "q/r"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "https://github.com/q/r/pull/5"], described: true, target: "q/r", scoped: "ask", apiAllow: "ask" },
    { args: ["api", "https://api.github.com/repos/o/r/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "https://github.com/o/r", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "https://github.com/o/r/pull/5", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    // An endpoint with a dot segment, leading or doubled slash, percent-encoding or placeholders names no target.
    { args: ["api", "repos/o/r/../q/r/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "repos/o/r/../../c/d/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "repos/o/r/./x", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "repos/o/r/%2e%2e/x", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "/repos/o/r/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "repos//o/r/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "repos/o%2fr/pulls/x/", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "repos/{owner}/{repo}/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "graphql", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "user/repos", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["api", "search?q=repos/o/r/pulls", "-X", "DELETE"], described: true, target: null, scoped: "ask", apiAllow: "ask" },
    // An endpoint with a query or fragment still names the repository in its path; a query naming other repositories is no second target.
    { args: ["api", "repos/o/r/pulls?x=y", "-X", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls?x=/q/r", "-X", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls#frag", "-X", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls?x=1#frag", "-X", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    // A second operand after the endpoint is beyond the one endpoint gh api takes: undescribed, no target.
    { args: ["api", "repos/o/r/pulls", "repos/q/r/pulls", "-X", "DELETE"], described: false, target: null, scoped: "ask", apiAllow: "ask" },
    // The cwd's remotes: every remote on a listed host must agree; an explicit -R still names the target whatever the remotes are.
    { args: ["merge"], over: { repo: TWO_REMOTES }, described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r"], over: { repo: TWO_REMOTES }, described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    // A remote on another host is not counted, so it names no repository; an explicit -R still names one.
    { args: ["merge"], over: { repo: OTHER_HOST_REMOTE }, described: true, target: null, scoped: "ask", apiAllow: "ask" },
    { args: ["merge", "-R", "o/r"], over: { repo: OTHER_HOST_REMOTE }, described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    // Case is canonicalized against the allow's pattern.
    { args: ["merge", "-R", "O/R"], described: true, target: "o/r", scoped: "allow", apiAllow: "ask" },
    { args: ["api", "repos/O/R/pulls", "-X", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/O/R/pulls", "-f", "x=y"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    // Every write flag spelling still writes and resolves the endpoint.
    { args: ["api", "repos/o/r/pulls", "--method", "GET", "--method", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls", "-X", "GET", "-X", "DELETE"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls", "-X", "GET"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls", "--method", "GET", "-f", "x=y"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls", "--input", "-"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    { args: ["api", "repos/o/r/pulls", "--input", "body.json"], described: true, target: "o/r", scoped: "ask", apiAllow: "allow" },
    // Environment variables that can redirect gh, and --hostname, make the call undescribed.
    { args: ["merge", "-R", "o/r"], over: { env: { set: ["GH_REPO"], secrets: [], free: false } }, described: false, target: null, scoped: "ask", apiAllow: "ask", shippedUndescribed: true },
    { args: ["merge", "-R", "o/r"], over: { env: { set: ["GH_HOST"], secrets: [], free: false } }, described: false, target: null, scoped: "ask", apiAllow: "ask", shippedUndescribed: true },
    { args: ["api", "repos/o/r/pulls", "--hostname", "evil.example", "-X", "DELETE"], described: false, target: null, scoped: "ask", apiAllow: "ask", shippedUndescribed: true },
    // Other environment variables gh reads for where its config and its enterprise token come from.
    { args: ["merge", "-R", "o/r"], over: { env: { set: ["GH_CONFIG_DIR"], secrets: [], free: false } }, described: false, target: null, scoped: "ask", apiAllow: "ask", shippedUndescribed: true },
    { args: ["merge", "-R", "o/r"], over: { env: { set: ["GH_ENTERPRISE_TOKEN"], secrets: [], free: false } }, described: false, target: null, scoped: "ask", apiAllow: "ask", shippedUndescribed: true },
];

test("R5 table: our target is the repository gh would act on, or null, never a different one; each row has its exact facts and answers", () => {
    for (const row of R5) {
        const label = `${row.args.join(" ")}${row.over ? ` (${row.over.env ? `env ${row.over.env.set.join(",")}` : `remotes ${row.over.repo.remotes.map((r) => `${r.host}:${r.target}`).join(",") || "none"}`})` : ""}`;
        const f = call(row.args, row.over ?? {});
        const got = factsOf(f);
        assert.equal(got.described, row.described, label);
        if (row.target === null) {
            if (row.described) assert.deepEqual(got.apiTargets, [null], `${label}: targets ${JSON.stringify(got.apiTargets)}`);
            else assert.ok(got.apiTargets.every((t) => t === null), `${label}: targets ${JSON.stringify(got.apiTargets)}`);
        } else assert.deepEqual(got.apiTargets, [row.target], label);
        assert.equal(answer(f, scoped()), row.scoped, `${label} under the scoped allow`);
        assert.equal(answer(f, APIALLOW), row.apiAllow, `${label} under the API-family allow`);
        if (row.shippedUndescribed) {
            const shipped = call(row.args, row.over ?? {}, SHIPPED_MANIFESTS.gh);
            assert.equal(shipped.described, false, `${label} shipped`);
            assert.equal(answer(shipped, scoped()), "ask", `${label} shipped under scoped`);
        }
    }
});

test("R5 (today): the spellings gh accepts that resolve no target today ask under the scoped allow; null is not required to stay", () => {
    const flagOnly = structuredClone(W);
    flagOnly.resources.repo.from = [{ flag: ["-R", "--repo"] }];
    for (const args of [["merge", "-R=o/r"], ["merge", "--repo=github.com/o/r"], ["merge", "-R", "github.com/o/r"]]) {
        const f = call(args, {}, flagOnly);
        assert.equal(f.described, true, args.join(" "));
        assert.equal(answer(f, scoped()), "ask", args.join(" "));
    }
    assert.equal(answer(call(["merge", "-R", "o/r"], {}, flagOnly), scoped()), "allow", "control: the same flag-only resource answers -R o/r");
});
