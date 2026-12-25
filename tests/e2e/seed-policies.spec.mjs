// seed-policies.spec.mjs — `runOnce`'s `policies` option: GLOBAL policies in place before a run starts (observe, the bench and
// converse start from a policy this way), against the fake model and the policies demo site (origin B).
//
// A UI run (`surface: "hud"`), because a run the worker hosts is the one policies govern.
//
// The call that is gated is a `fetch_url` of B from a page on origin A: with no policy it raises an approval card, with a seeded
// `allow` it runs under that policy, with a seeded `deny` it is refused. The worker's own read of storage is the judge of what
// a rule is worth, so a malformed rule is seeded as given and read back as dropped.

import { readFileSync } from "node:fs";
import { test, expect } from "./fake-log-fixture.mjs";
import { runOnce } from "./run-once.mjs";
import { startDemoSite } from "./fixtures/demo-site/server.mjs";

test.describe.configure({ mode: "default" });

let siteB;
test.beforeAll(async () => { siteB = await startDemoSite(); });
test.afterAll(async () => { await siteB?.stop(); });

/** A seeded fetch rule over everything on origin B. */
const rule = (effect, label) => ({ consumer: "fetch", effect, source: `(c) => c.url.startsWith("${siteB.url}/")`, label });

/** One run whose model fetches B's /other and then answers; `extra` is the rest of the config. */
async function fetchRun(extra = {}) {
    const lines = [];
    const run = await runOnce({
        task: "Fetch the other page and say done.", start: "/step3", surface: "hud", focusSidebar: false, timeoutMs: 60000,
        script: [{ tool: "fetch_url", args: { url: `${siteB.url}/other` } }, { content: "done" }],
        log: (l) => lines.push(l), ...extra,
    });
    const step = run.events.filter((e) => e.kind === "agent-step" && e.tool === "fetch_url" && !e.pending && e.result != null).at(-1);
    return { run, lines, step };
}

// --- a seeded rule decides the gated call ---

test("with no policy the fetch raises an approval card (the baseline the next rows differ from)", async () => {
    const { run, step } = await fetchRun();
    expect(run.error, String(run.error)).toBeFalsy();
    expect(run.approvals.map((a) => a.tool)).toContain("fetch_url");
    expect(step, "the fetch ran once approved").toBeTruthy();
});

test("a seeded allow: the gated call runs with no approval card", async () => {
    const { run, step } = await fetchRun({ policies: { global: [rule("allow", "Seeded: B is fine")] } });
    expect(run.error, String(run.error)).toBeFalsy();
    expect(run.approvals, "no card").toEqual([]);
    expect(String(step.result)).not.toMatch(/Refused/);
    expect(step.approval).toBe("consented");
});

test("a seeded deny: the call is refused, without a card", async () => {
    const { run, step } = await fetchRun({ policies: { global: [rule("deny", "Seeded: never B")] } });
    expect(run.approvals, "no card").toEqual([]);
    expect(String(step.result)).toContain('Refused by the policy "Seeded: never B"');
});

// --- what the harness says about each rule ---

test("a malformed rule is dropped and logged by index and label only; the valid one is kept and the run still starts", async () => {
    const bad = { consumer: "fetch", effect: "bogus", source: "(c) => SECRET_SOURCE_TEXT", label: "Broken" };
    const { run, lines, step } = await fetchRun({ policies: { global: [bad, rule("allow", "Good one")] } });
    expect(run.error, String(run.error)).toBeFalsy();
    expect(lines.join("\n")).toMatch(/\[0\] DROPPED "Broken"/);
    expect(lines.join("\n")).toMatch(/\[1\] KEPT .*"Good one"/);
    expect(lines.join("\n"), "a dropped rule's source is never printed").not.toContain("SECRET_SOURCE_TEXT");
    expect(step.approval, "the kept rule decided the call").toBe("consented");
});

test("each seeded rule is logged as kept or dropped", async () => {
    const { lines } = await fetchRun({ policies: { global: [rule("allow", "One"), rule("deny", "Two")] } });
    const policyLines = lines.filter((l) => /KEPT|DROPPED/.test(l));
    expect(policyLines).toHaveLength(2);
    expect(policyLines[0]).toMatch(/\[0\] KEPT .*"One"/);
    expect(policyLines[1]).toMatch(/\[1\] KEPT .*"Two"/);
});

// --- nothing else changes ---

test("option absent: the key is absent in storage once the run is set up", async () => {
    let seen = null;
    await fetchRun({ afterSeed: async (ext) => { seen = await ext.sw.evaluate(() => chrome.storage.local.get("ml_policies_global")); } });
    expect(seen, "afterSeed ran").not.toBeNull();
    expect(seen).toEqual({});
});

test("the secrets, the watches and the synthetic flag written after the restart still hold", async ({}, info) => {
    const VALUE = "seed-probe-value", artDir = info.outputPath("run");
    let seen = null, view = null, encrypted = null;
    await fetchRun({
        task: `Fetch the other page and say done. The word is ${VALUE}.`, artDir,
        policies: { global: [rule("allow", "Seeded")] },
        secrets: [{ name: "SEED_PROBE", value: VALUE }],
        sharedWatches: [{ id: "w1", expr: "1+1" }], watchNotes: { w1: "a note" },
        afterSeed: async (ext) => {
            seen = await ext.sw.evaluate(() => chrome.storage.local.get(["ml_secret_registry", "ml_runstate_shared", "ml_synthetic_traffic", "ml_policies_global"]));
            // The seed is in the older form. An add, as Settings sends it, stores the whole list encrypted.
            const page = await ext.context.newPage();
            await page.goto(`chrome-extension://${ext.extensionId}/popup.html`);
            view = await page.evaluate(() => chrome.runtime.sendMessage({ type: "SECRET_REGISTRY", payload: { op: "add", name: "SECOND", value: "second-probe-value" } }));
            await page.close();
            encrypted = (await ext.sw.evaluate(() => chrome.storage.local.get("ml_secret_registry"))).ml_secret_registry;
        },
    });
    expect(seen.ml_secret_registry).toEqual([{ name: "SEED_PROBE", value: VALUE }]);
    expect(view).toEqual({ data: { names: ["SEED_PROBE", "SECOND"], count: 2, encrypted: true } });
    expect(encrypted.entries.map((e) => e.name)).toEqual(["SEED_PROBE", "SECOND"]);
    expect(JSON.stringify(encrypted), "stored encrypted, the seeded value is not in the stored text").not.toContain(VALUE);
    const sent = readFileSync(`${artDir}/llm-requests.json`, "utf8");
    expect(sent, "the worker scrubs by the seeded value, opened from its record").toContain("The word is [REDACTED:SEED_PROBE].");
    expect(sent).not.toContain(VALUE);
    expect(seen.ml_runstate_shared).toEqual([{ id: "w1", expr: "1+1" }]);
    expect(seen.ml_synthetic_traffic).toBe(true);
    expect(seen.ml_policies_global).toHaveLength(1);
});
