// sh-scope.test.mjs — a call's `api` resources in its facts and on its card (src/shell/sh-call.ts): the host's `repo.remotes`, the target they give, and the Scope line that says nothing enforces it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { shFacts, shCardLines, effectsText } from "../src/shell/sh-call.ts";
import { CREDENTIAL_PROVIDERS } from "../src/shell/program-manifest.ts";

const M = {
    program: "tool", version: { range: "*", args: [], pattern: "" },
    resources: { repo: { pattern: "^[a-z0-9-]{1,39}/[a-z0-9._-]{1,100}$", from: [{ flag: ["-R"] }, { cwd: { gitRemote: { hosts: ["github.com"] } } }] } },
    command: { effects: [{ resource: "repo", family: "pr.merge", op: "write" }], paths: "none", flags: { "-R": { value: true } } },
};
const ORIGIN = { name: "origin", host: "github.com", target: "o/r" };
/** One call's facts, as a host that reports `repo` answers them. */
const facts = (args, repo, over = {}) => shFacts({
    id: "s1", argv: ["tool", ...args], program: { path: "/opt/bin/tool", inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], secrets: [], free: true },
    repo, repoConfigRunsCode: false, paths: [], effects: "unknown", mode: "host", sandboxed: true, placement: { kind: "seatbelt" }, expiresInMs: 1000, ...over,
}, null, { roots: ["/w"], manifests: [M] });
const repo = (more) => ({ root: "/w", reasons: [], ...more });
const target = (f) => f.effects.find((e) => e.res.kind === "api").res.target;
const scope = (f) => shCardLines(f).filter((l) => l.label === "Scope");

// --- the host's remotes, as facts ---

test("the host's remotes reach the facts and give the target the arguments leave out", () => {
    const f = facts([], repo({ remotes: [ORIGIN], remotesWhy: null }));
    assert.deepEqual(f.repo, { root: "/w", reasons: [], remotes: [ORIGIN] });
    assert.equal(target(f), "o/r");
    assert.equal(target(facts(["-R", "A/B"], repo({ remotes: [ORIGIN] }))), "a/b");
});

test("upgrade: a host that reports no remotes gives null, and the target is unknown", () => {
    const f = facts([], repo({}));
    assert.equal(f.repo.remotes, null, "a policy reading the field finds null, not a missing field");
    assert.equal(target(f), null);
    assert.equal(target(facts([], null)), null, "outside a repository");
});

test("a remotes list with any entry of another shape is unknown, never the shorter list", () => {
    for (const bad of [{}, null, "o/r", { name: "x", host: "github.com" }, { name: "x", host: "github.com", target: null }])
        assert.equal(facts([], repo({ remotes: [ORIGIN, bad] })).repo.remotes, null, JSON.stringify(bad));
    assert.equal(facts([], repo({ remotes: "o/r" })).repo.remotes, null);
});

test("a remote's extra fields stay out of the facts", () => {
    assert.deepEqual(facts([], repo({ remotes: [{ ...ORIGIN, url: "https://tok@github.com/o/r" }] })).repo.remotes, [ORIGIN]);
});

// --- the card ---

test("the card names the operation and the target, and says nothing enforces it", () => {
    assert.deepEqual(scope(facts(["-R", "O/R"], null)), [{ label: "Scope", value: "write pr.merge in repo o/r (not enforced: the program can reach others)" }]);
    const held = facts(["-R", "O/R"], null, { credential: { provider: "github", ports: [443], hosts: ["api.github.com"], profile: "credentialed:github" } });
    assert.equal(scope(held)[0].value, "write pr.merge in repo o/r (decided by your policy, not enforced: the token sent reaches every repo it can)");
    assert.equal(CREDENTIAL_PROVIDERS.github.scopeEnforced, false);
});

test("a target nobody can tell is a warning, with the host's reason in its tip", () => {
    const [l] = scope(facts([], repo({ remotes: null, remotesWhy: "remote origin's URL carries credentials" })));
    assert.match(l.value, /^write pr\.merge in a repo it could not tell \(/);
    assert.equal(l.warn, true);
    assert.match(l.tip, /remote origin's URL carries credentials/);
});

test("a call that is not described has no Scope line, and one with no resource has none", () => {
    assert.deepEqual(scope(facts(["--nope"], null)), []);
    assert.deepEqual(shCardLines({ ...facts([], null), effects: [] }).filter((l) => l.label === "Scope"), []);
});

test("the effects in words name the resource", () => assert.equal(effectsText(facts(["-R", "o/r"], null).effects), "write pr.merge in repo o/r"));
