// sh-grant-unread.test.mjs — a call with the temporary grant while the person's saved policies cannot be read: it asks
// (docs/spec/SHELL.md, "A temporary grant for one command"). In a process of its own: the worker reads them once.

import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (k) => { if (Array.isArray(k) && k.includes("ml_policies_global")) throw new Error("gone"); return {}; }, set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const { shFacts, planSpawn, parseShRun } = await import("../src/shell/sh-call.ts");
const { judgeCall, savedPoliciesUnread } = await import("../src/sw/sw-policies.ts");
await new Promise((r) => setTimeout(r, 20));

// --- a failed read of the saved policies ---

test("with the saved policies unread a call with the grant asks", () => {
    const plan = planSpawn(parseShRun([["git", "worktree", "prune"]]), { cwd: "/w/repo", roots: ["/w"] });
    const f = shFacts({ id: "c1", argv: plan.spawn.argv, program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/repo", inRoot: true }, env: { set: [], secrets: [], free: true },
        repo: { root: "/w/repo", reasons: [], remotes: [] }, repoConfigRunsCode: false, paths: [], effects: "unknown", mode: "host", sandboxed: true, placement: "host-sandbox", expiresInMs: 1 },
        "2.54.0", { roots: ["/w"], grants: ["git-worktree"] });
    assert.equal(f.grant, "git-worktree", "the control: the call has the grant");
    assert.equal(savedPoliciesUnread(), true, "the control: the read failed");
    assert.equal(judgeCall("r-none", "sh", f, f.placement).decision, "ask");
});
