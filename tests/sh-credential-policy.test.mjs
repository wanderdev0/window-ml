// sh-credential-policy.test.mjs — which allow policies answer a call that sends the person's credential (src/sw/sw-policies.ts `judgeCall`, `evalPolicy`'s `readCredential`; docs/spec/POLICIES.md, "A call that sends the person's credential").
import { test } from "node:test";
import assert from "node:assert/strict";
import { evalPolicy } from "../src/readonly-exec/policy-realm.ts";
import { shFacts, SHIPPED_MANIFESTS } from "../src/shell/sh-call.ts";

/** The policy rows as the build before this change wrote them: neither reads the credential. */
const OLD = {
    "h-old": [{ id: "o1", scope: "run", consumer: "sh", effect: "allow", source: '(c) => c.argv[0] === "tool"', label: "tool", origin: "person", created: 1 }],
    "h-old-writes": [{ id: "o2", scope: "run", consumer: "sh", effect: "allow", source: '(c) => c.effects.writes.every((r) => r.kind === "net" || r.kind === "fs")', label: "net writes", origin: "person", created: 1 }],
};
globalThis.chrome = { storage: { local: { get: async () => ({ ml_policies_run: structuredClone(OLD) }), set: async () => {} } } };
const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;

const NAME = "^[a-z0-9-]{1,39}/[a-z0-9._-]{1,100}$";
const NET = (direction) => ({ network: { direction } });
const api = (resource, family, op) => ({ resource, family, op });
const M = {
    program: "tool", version: { range: "*", args: [], pattern: "" },
    resources: {
        repo: { pattern: NAME, from: [{ flag: ["-R"] }, { cwd: { gitRemote: { hosts: ["github.com"] } } }] },
        apiRepo: { pattern: NAME, from: [{ operand: { pattern: "^repos/([^/]+/[^/]+)/" } }] },
    },
    command: { effects: [], paths: "none", flags: {}, subcommands: {
        merge: { effects: [api("repo", "pr.merge", "write"), NET("both")], paths: "none", flags: { "-R": { value: true } } },
        close: { effects: [api("repo", "pr.close", "write"), NET("both")], paths: "none", flags: { "-R": { value: true } } },
        view: { effects: [api("repo", "pr.view", "read"), NET("read")], paths: "none", flags: { "-R": { value: true } } },
        send: { effects: [NET("both")], paths: "none", flags: {} },
        mixed: { effects: [api("repo", "pr.view", "read"), NET("both")], paths: "none", flags: { "-R": { value: true } } },
        copy: { effects: [api("repo", "pr.merge", "write"), api("apiRepo", "api", "write"), NET("both")], paths: "none", flags: { "-R": { value: true } } },
        api: { effects: [api("apiRepo", "api", "read"), NET("read")], paths: "none", flags: { "-f": { value: true, effects: [api("apiRepo", "api", "write"), NET("both")] } } },
    } },
};
const HELD = { provider: "github", ports: [443], hosts: ["api.github.com"], profile: "credentialed:github" };
const REPO = { root: "/w", reasons: [], remotes: [{ name: "origin", host: "github.com", target: "o/r" }], remotesWhy: null };
/** One call's facts in a clone of o/r, with the credential injected unless `over` says otherwise. */
const call = (args, over = {}, m = M, version = null) => shFacts({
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
const scoped = (prefix, family = "pr.merge") => `(c) => c.credential.provider === "github" && c.effects.writes.every((r) => r.kind === "api" ? r.family === "${family}" && r.target.startsWith("${prefix}") : r.kind === "net" ? true : r.kind === "fs" && r.inRoot === true)`;
const BROAD = '(c) => c.credential.held === true';

// --- what counts as reading the credential ---

test("evalPolicy: a read of `credential` by name off the call itself is reported, and nothing wholesale is", () => {
    const f = { credential: { provider: "github", held: true }, program: { credential: { held: true } }, n: 1, effects: [] };
    const read = (source, effect = "allow") => { const r = evalPolicy(source, f, effect); assert.equal(r.broken, undefined, source); assert.ok(r.decision, source); return r.readCredential === true; };
    for (const s of ["(c) => c.credential.held", '(c) => c["credential"].held', "(c) => { const x = c; return x.credential.held; }", "(c) => c?.credential?.held === true",
        "(c) => { const { credential } = c; return credential.held; }", "({ credential }) => credential.held", "(c) => [c].every((x) => x.credential.held)"])
        assert.equal(read(s), true, s);
    for (const s of ["(c) => true", "(c) => JSON.stringify(c).length > 0", "(c) => Object.values(c).length > 0", "(c) => Object.entries(c).length > 0", "(c) => Object.keys(c).includes('credential')",
        "(c) => ({ ...c }).credential.held", "(c) => c.program.credential.held", "(c) => c.n === 1 || c.credential.held", '(c) => c.n === 1 ? true : c.credential.held'])
        assert.equal(read(s), false, s);
    assert.equal(evalPolicy("(c) => c.credential.held === false", f).readCredential, undefined, "no opinion reports nothing");
});

test("evalPolicy: `\"credential\" in c` never counts as a read", () => {
    assert.equal(evalPolicy('(c) => "credential" in c', { credential: { held: true }, effects: [] }).readCredential, undefined);
});

// --- which allow answers ---

test("an allow answers a credentialed read only when it read the credential, and the free tier never does", () => {
    const f = call(["view"]);
    assert.equal(judge(f, READS).decision, "allow");
    assert.equal(judge(f, "(c) => c.effects.writes.length === 0").decision, undefined, "the same allow without the clause");
    assert.equal(judge(f, []).decision, undefined, "no policy at all");
    assert.equal(judge(call(["view"], { credential: undefined }), "(c) => c.effects.writes.length === 0").decision, "allow", "control: no credential is sent, so the clause is not needed");
    assert.equal(judge(f, '(c) => c.argv[1] === "x" ? c.credential.held : true').decision, undefined, "read only on a branch not taken");
});

test("an allow that read the credential answers wherever it stands among allows that did not", () => {
    const j = judge(call(["view"]), ["(c) => true", READS, "(c) => true"]);
    assert.equal(j.decision, "allow");
    assert.equal(j.by.source, READS, "and it is the one named");
});

test("every origin answers alike", () => {
    for (const origin of ["person", "card", "proposed"]) {
        assert.equal(judge(call(["merge"]), scoped("o/"), { origin }).decision, "allow", origin);
        assert.equal(judge(call(["merge", "-R", "q/r"]), scoped("o/"), { origin }).decision, undefined, origin);
    }
});

test("a deny or an ask still decides over an allow that read the credential", () => {
    for (const effect of ["deny", "ask"]) {
        const run = `h-${++n}`;
        P.addRunPolicy(run, { consumer: "sh", effect: "allow", source: BROAD, label: "p", origin: "person" });
        P.addRunPolicy(run, { consumer: "sh", effect, source: '(c) => c.argv[1] === "merge"', label: "p", origin: "person" });
        assert.equal(P.judgeCall(run, "sh", call(["merge"]), "host-sandbox").decision, effect);
        assert.equal(P.judgeCall(run, "sh", call(["view"]), "host-sandbox").decision, "allow", "control");
    }
});

test("a write scoped to one owner answers that family on that owner's repositories only", () => {
    const d = (args, over) => judge(call(args, over), scoped("o/")).decision;
    assert.equal(d(["merge"]), "allow", "the clone's own repository");
    assert.equal(d(["merge", "-R", "O/Other.git"]), "allow", "the canonical name is what is compared");
    assert.equal(d(["merge", "-R", "q/r"]), undefined);
    assert.equal(d(["close"]), undefined, "another family");
    assert.equal(d(["merge", "-R", "o/r", "-R", "q/r"]), undefined, "two names");
    assert.equal(d(["merge"], { repo: null }), undefined, "no repository");
    assert.equal(d(["merge", "--nope"]), undefined, "not described");
});

test("a target nobody can tell is answered by no allow, however broad", () => {
    assert.equal(judge(call(["merge"], { repo: null }), BROAD).decision, undefined);
    assert.equal(judge(call(["view"], { repo: null }), BROAD).decision, undefined, "a read too");
    assert.equal(judge(call(["merge", "--nope"]), BROAD).decision, undefined, "an undescribed call");
    assert.equal(judge(call(["merge"], { env: { set: ["X"], secrets: [], free: false } }), BROAD).decision, undefined, "a variable off the free list");
    assert.equal(judge(call(["merge"]), BROAD).decision, "allow", "control");
});

test("a call with two api resources is answered only when both targets are known, whichever is missing", () => {
    const targets = (f) => f.effects.filter((e) => e.res.kind === "api").map((e) => e.res.target);
    const both = call(["copy", "repos/o/s/pulls"]), second = call(["copy"]), first = call(["copy", "repos/o/s/pulls"], { repo: null });
    assert.deepEqual([both, second, first].map(targets), [["o/r", "o/s"], ["o/r", null], [null, "o/s"]]);
    assert.equal(judge(both, BROAD).decision, "allow", "control");
    for (const f of [second, first]) {
        assert.equal(evalPolicy(BROAD, f).decision, "allow", "the allow holds over it, and must not answer");
        assert.equal(judge(f, BROAD).decision, undefined);
    }
});

test("a network write that names no resource it writes is answered by no allow", () => {
    assert.equal(judge(call(["send"]), BROAD).decision, undefined);
    assert.equal(judge(call(["send"]), scoped("o/")).decision, undefined, "the scoped allow holds over it, and must not answer");
    assert.equal(evalPolicy(scoped("o/"), call(["send"])).decision, "allow", "…it does hold");
    assert.equal(judge(call(["mixed"]), BROAD).decision, undefined, "a resource it only reads does not say what it writes");
    assert.equal(judge(call(["send"], { credential: undefined }), "(c) => true").decision, "allow", "control: with no credential the rule does not apply");
});

test("an API endpoint that does not start with the repository is answered by no allow, inside a clone of it", () => {
    const allow = '(c) => c.credential.held && c.effects.reads.concat(c.effects.writes).every((r) => r.kind !== "api" || r.target === "o/r")';
    for (const args of [["graphql"], ["user/repos"], ["x/repos/o/r/pulls"], ["search?q=repos/o/r/pulls"], ["graphql", "-f", "q=repos/o/r/pulls"], ["graphql", "-f", "repos/o/r/pulls"]]) {
        assert.equal(judge(call(["api", ...args]), allow).decision, undefined, args.join(" "));
        assert.equal(judge(call(["api", ...args]), BROAD).decision, undefined, `${args.join(" ")}, a broad allow`);
    }
    assert.equal(judge(call(["api", "repos/o/r/pulls"]), allow).decision, "allow", "control");
    assert.equal(judge(call(["api", "repos/q/r/pulls"]), allow).decision, undefined);
});

test("the other rules that always ask still do, over an allow that read the credential", () => {
    const f = call(["view"]);
    assert.equal(judge({ ...f, paths: [{ arg: 1, given: "k", path: "/w/k", hiddenBy: "h1", hiddenRule: "hide k" }] }, BROAD).hidden?.path, "/w/k");
    assert.equal(judge({ ...f, reveals: { what: "processes", program: "tool", allowed: false } }, BROAD).decision, undefined);
});

// --- the shipped gh manifest, which names no resource yet ---

test("gh today: its reads can be allowed, and no allow answers a call that writes to GitHub", () => {
    const gh = (line) => call(line.split(" "), {}, SHIPPED_MANIFESTS.gh, "2.60.0");
    for (const line of ["pr view 5", "api repos/o/r/pulls"]) assert.equal(judge(gh(line), READS).decision, "allow", line);
    for (const line of ["api -X DELETE repos/q/r", "api graphql -f query=x", "pr comment 5 -b x", "pr merge 5"]) {
        assert.equal(gh(line).described, true, `${line} is described, so only its missing resource stops it`);
        assert.equal(judge(gh(line), BROAD).decision, undefined, line);
        assert.equal(judge(gh(line), scoped("o/")).decision, undefined, line);
    }
});

test("gh today: a download may be allowed into a write root, and the same policy does not cover one outside", () => {
    const allow = '(c) => c.credential.provider === "github" && c.effects.writes.every((r) => r.kind === "fs" && r.inRoot === true)';
    const at = (path, inRoot) => call(["run", "download", "5", "-D", path], { paths: [{ arg: 5, given: path, path, inRoot, secret: false, exists: false }] }, SHIPPED_MANIFESTS.gh, "2.60.0");
    const inside = at("/w/out", true), outside = at("/x/out", false);
    for (const f of [inside, outside]) assert.ok(f.described && f.effects.some((e) => e.op === "write" && e.res.kind === "fs"), f.why.join("; "));
    assert.equal(judge(inside, allow).decision, "allow");
    assert.equal(judge(outside, allow).decision, undefined);
    // The gate does not scope file writes: an allow that does not look at them answers, and the write itself fails in the
    // host (window-ml-host tests/test_provider.rs, a_file_outside_the_roots_is_refused_by_the_sandbox).
    assert.equal(judge(outside, BROAD).decision, "allow");
});

test("gh today: the described calls that write files and not to the network are the downloads and clones, and none that prints or stores the token is described", () => {
    const writers = [];
    const net = (c) => c.effects.some((e) => e.network && e.network.direction !== "read");
    const walk = (c, at) => {
        if (c.effects.includes("write") && !net(c)) writers.push(at.join(" "));
        for (const [k, sub] of Object.entries(c.subcommands ?? {})) walk(sub, [...at, k]);
    };
    walk(SHIPPED_MANIFESTS.gh.command, []);
    assert.deepEqual(writers.sort(), ["gist clone", "release download", "repo clone", "run download"], "a new one is a new question: can it write the token?");
    for (const line of ["auth token", "auth status --show-token", "auth status -t", "auth login", "auth refresh", "auth setup-git"]) {
        const f = call(line.split(" "), {}, SHIPPED_MANIFESTS.gh, "2.60.0");
        assert.equal(f.described, false, line);
        assert.equal(judge(f, BROAD).decision, undefined, line);
    }
});

// --- upgrade: policies saved before, and an older host ---

test("upgrade: an allow saved before this change keeps asking over a credentialed call and answers the rest as before", () => {
    assert.equal(P.runPolicies("h-old").length, 1, "the row is read back");
    assert.equal(P.judgeCall("h-old", "sh", call(["view"]), "host-sandbox").decision, undefined);
    assert.equal(P.judgeCall("h-old", "sh", call(["merge"]), "host-sandbox").decision, undefined);
    assert.equal(P.judgeCall("h-old", "sh", call(["view"], { credential: undefined }), "host-sandbox").decision, "allow");
});

test("upgrade: an allow over writes that knows no `api` kind has no opinion on a call that carries one", () => {
    assert.equal(P.judgeCall("h-old-writes", "sh", call(["merge"], { credential: undefined }), "host-sandbox").decision, undefined);
    assert.equal(P.judgeCall("h-old-writes", "sh", call(["send"], { credential: undefined }), "host-sandbox").decision, "allow", "control");
});

test("upgrade: with a host that reports no remotes, only a target the arguments name can be allowed", () => {
    const old = { repo: { root: "/w", reasons: [] } };
    assert.equal(judge(call(["merge"], old), scoped("o/")).decision, undefined);
    assert.equal(judge(call(["merge", "-R", "o/x"], old), scoped("o/")).decision, "allow");
});

// --- the reason an ask gives when the allow is gone ---

test("a removed allow is named on the ask only when it could have answered the credentialed call", () => {
    const gone = (source, f) => {
        const run = `h-${++n}`;
        P.addRunPolicy(run, { consumer: "sh", effect: "allow", source, label: "merges", origin: "person" });
        P.removePolicy(P.runPolicies(run)[0].id);
        return P.judgeCall(run, "sh", f, "host-sandbox").lapsed?.label;
    };
    assert.equal(gone(scoped("o/"), call(["merge"])), "merges");
    assert.equal(gone("(c) => true", call(["merge"])), undefined, "it never read the credential");
    assert.equal(gone(BROAD, call(["send"])), undefined, "no allow could");
});
