// sh-refusal.spec.mjs — a `ml.sh.run` a stored deny policy refuses still shows in the sidebar, the JSON export and the run
// log of a real browser, whether the script that made it catches the error or not, with a registered secret in the label masked.
//
// The worker's own rows are tests/sh-proposal.test.mjs ("a call a policy refuses leaves a sign, whatever the script does with
// the error"). Here: the built extension, a real process host, the policy as storage holds it, the sidebar as drawn and the
// export as downloaded. Needs a built `wmlhost` and skips without one.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, seedGlobalPolicies, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { wmlhostBinary, registerNativeHost, tempProfile, tempWorkspace } from "./native-host.mjs";

const BIN = wmlhostBinary();
const LABEL = "No mytool";
const SAID = `refused by the policy "${LABEL}"`;
const TASK = "try the blocked tool";

// --- the run: each script is one exec step, approved as it comes ---

/** The workspace script both rules are about: `bash mytool <word>` leaves the file `ran-<word>`, so a start is seen on disk. */
const MYTOOL = 'echo started > "ran-$1"\n';
/** A rule over `bash mytool <word>`. */
const rule = (effect, word, label) => ({ consumer: "sh", effect, source: `(c) => c.argv[1] === "mytool" && c.argv[2] === "${word}"`, label });

/** Approve the run's exec gates and nothing else, so a call that raised an ask of its own would be left waiting. */
function approveExec(ext) {
    let on = true;
    const loop = (async () => {
        while (on) {
            try {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []))
                    if (g.tool === "exec" && !g.task && !g.askId) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            } catch { /* the browser is closing */ }
            await new Promise((r) => setTimeout(r, 200));
        }
    })();
    return async () => { on = false; await loop; };
}

/**
 * A finished person-started run over a real host, with a deny rule on `mytool blocked` and an allow rule on `mytool control`
 * in storage before it starts, and the sidebar open on it. `stop` closes everything.
 * @param {string[]} scripts one exec call each, in order
 * @param {{ label?: string, secret?: { name: string, value: string } }} [opts] the deny rule's label, and a secret registered before the run
 */
async function refusedRun(scripts, { label = LABEL, secret } = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const profile = tempProfile(), ws = tempWorkspace();
    fs.writeFileSync(path.join(ws, "mytool"), MYTOOL);
    const ext = await launchExtension({ userDataDir: profile });
    let stopGates = async () => {};
    const stop = async () => {
        await stopGates();
        await ext.close();
        await fake.stop();
        await site.stop();
        fs.rmSync(profile, { recursive: true, force: true });
        fs.rmSync(ws, { recursive: true, force: true });
    };
    try {
        registerNativeHost(profile, ext.extensionId, /** @type {string} */ (BIN));
        // The worker reads the registry at its start, and seeding the rules restarts it.
        if (secret) await ext.sw.evaluate((x) => chrome.storage.local.set({ ml_secret_registry: [x] }), secret);
        const seeded = await seedGlobalPolicies(ext, [rule("deny", "blocked", label), rule("allow", "control", "control is fine")]);
        expect(seeded.map((r) => r.kept), "the worker kept both rules").toEqual([true, true]);
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay",
            autoApproveReadonly: false, shellEnabled: true, shellRoots: [ws], shellSandbox: true });
        fake.setScript([...scripts.map((js) => ({ tool: "exec", args: { js } })), { content: "All done." }]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        stopGates = approveExec(ext);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const { hash } = await ext.sw.evaluate(({ id, task }) => globalThis.__mlStartUserRunForTest(id, { task, hud: "quiet", surface: "hud" }, { approvalRouting: "both" }), { id: tabId, task: TASK });
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "every step ran and the model answered" }).toBe(scripts.length + 1);
        await expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
        const sidebar = await openRunInSidebar(page, { task: TASK });
        await expect(sidebar.locator(".astep.tool")).toHaveCount(scripts.length);
        await expect(sidebar.locator(".astep.tool.pending")).toHaveCount(0);
        return { fake, ext, page, sidebar, ws, denyId: seeded[0].id, stop };
    } catch (e) { await stop(); throw e; }
}

/** What the model was given as the result of its `n`th call (0-based). */
const resultOf = (fake, n) => String(fake.calls()[n + 1].messages.filter((m) => m.role === "tool").at(-1).content);

// --- what a person can read it from ---

/** Open a step of the transcript and its `ml.sh` footer. @returns the step */
async function openStep(sidebar, n) {
    const step = sidebar.locator(".astep.tool").nth(n);
    await step.locator(".astep-head").click();
    await expect(step.locator(".astep-body")).toBeVisible();
    await step.locator(".shcalls .disc-head").first().click();
    await expect(step.locator(".shc-entry").first()).toBeVisible();
    return step;
}

/** The first step lists one call, refused by the policy, under the script that made it. */
async function expectRefusalListed(sidebar, said = SAID) {
    const step = await openStep(sidebar, 0);
    await expect(step.locator(".shc-entry")).toHaveCount(1);
    await expect(step.locator(".shc-row .shc-said")).toHaveText(said);
    await expect(step.locator(".shc-row .shc-prev")).toHaveText("mytool blocked");
    await expect(step.locator(".shcalls .disc-head").first()).toContainText("1 denied");
}

/** The JSON export as the sidebar's Export log menu downloads it. */
async function exportJson(page, sidebar) {
    await sidebar.getByRole("button", { name: "Export log" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), sidebar.getByRole("menuitem", { name: /^JSON/ }).click()]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wml-sh-refusal-"));
    const to = path.join(dir, download.suggestedFilename());
    await download.saveAs(to);
    const text = fs.readFileSync(to, "utf8");
    fs.rmSync(dir, { recursive: true, force: true });
    return JSON.parse(text);
}

/** Every exec step of an export, in order, wherever the document nests them. */
function execSteps(node, out = []) {
    if (!node || typeof node !== "object") return out;
    if (node.tool === "exec" && node.arguments?.js) out.push(node);
    else for (const v of Object.values(node)) execSteps(v, out);
    return out;
}

/** The run log's refusals by policy, read as the Execution log panel reads it. */
async function denyRecords(ext) {
    const ui = await ext.context.newPage();
    try {
        await ui.goto(`chrome-extension://${ext.extensionId}/popup.html`);
        const r = await ui.evaluate(() => chrome.runtime.sendMessage({ type: "DUMP_RUN_LOG", payload: {} }));
        if (!Array.isArray(r?.data?.events)) throw new Error(`DUMP_RUN_LOG answered with no events: ${JSON.stringify(r)}`);
        return r.data.events.filter((e) => e.subsystem === "policy" && e.kind === "deny");
    } finally { await ui.close(); }
}

// --- the refusal is shown whatever the script does with the error ---

test.describe("a shell call a policy refuses", () => {
    test.skip(!BIN, "needs wmlhost: no built binary (`npm run fetch-host`, or set E2E_WMLHOST)");

    test("caught by the script: the model reads `fine`, and the sidebar, the export and the run log still say it was refused", async () => {
        test.setTimeout(150_000);
        const run = await refusedRun([
            'try { await ml.sh.run(["bash", "mytool", "blocked"]); } catch (e) {} return "fine";',
            'const r = await ml.sh.run(["bash", "mytool", "control"]); return "control exit " + r.code;',
        ]);
        try {
            expect(fs.existsSync(path.join(run.ws, "ran-control")), "control: this host runs mytool and its file appears").toBe(true);
            expect(fs.existsSync(path.join(run.ws, "ran-blocked")), "the refused program never started").toBe(false);

            expect(resultOf(run.fake, 0)).toContain("fine");
            expect(resultOf(run.fake, 0)).not.toMatch(/refuse|Denied|No mytool/);

            await expectRefusalListed(run.sidebar);
            const control = await openStep(run.sidebar, 1);
            await expect(control.locator(".shc-row .shc-prev")).toHaveText("mytool control");
            await expect(control.locator(".shcalls")).not.toContainText("refused");

            const steps = execSteps(await exportJson(run.page, run.sidebar));
            expect(steps.map((s) => s.arguments.js.includes("blocked"))).toEqual([true, false]);
            expect(steps[0].shRefused).toEqual([expect.objectContaining({ call: "ml.sh", argv: ["bash", "mytool", "blocked"], policy: LABEL, id: run.denyId, scope: "global" })]);
            expect(steps[1].shRefused).toBeUndefined();

            const denies = await denyRecords(run.ext);
            expect(denies.map((e) => e.detail)).toEqual([{ policy: run.denyId, label: LABEL, scope: "global", tool: "ml.sh" }]);
        } finally { await run.stop(); }
    });

    test("not caught: the step fails with the refusal, and the sidebar lists it under that step", async () => {
        test.setTimeout(150_000);
        const run = await refusedRun(['await ml.sh.run(["bash", "mytool", "blocked"]); return "fine";']);
        try {
            expect(fs.existsSync(path.join(run.ws, "ran-blocked")), "the refused program never started").toBe(false);
            expect(resultOf(run.fake, 0)).toContain(`the policy "${LABEL}" refuses it`);
            await expectRefusalListed(run.sidebar);
        } finally { await run.stop(); }
    });

    test("a registered secret's value in the policy's label shows nowhere: the sidebar, the export, the run log and the model get the marker", async () => {
        test.setTimeout(150_000);
        const secret = { name: "DB_PASS", value: "hunter2-Correct-horse" };
        const shown = "No mytool [REDACTED:DB_PASS]";
        const run = await refusedRun(['try { await ml.sh.run(["bash", "mytool", "blocked"]); } catch (e) { return "told: " + e.message; }'],
            { label: `No mytool ${secret.value}`, secret });
        try {
            // A refusal thrown into a script names no secret, only that something was taken out.
            expect(resultOf(run.fake, 0)).toContain("told: ");
            expect(resultOf(run.fake, 0)).toContain('the policy "No mytool [REDACTED]" refuses it');
            expect(JSON.stringify(run.fake.calls())).not.toContain(secret.value);

            await expectRefusalListed(run.sidebar, `refused by the policy "${shown}"`);
            expect(await run.sidebar.locator("body").innerText()).not.toContain(secret.value);

            const doc = await exportJson(run.page, run.sidebar);
            expect(execSteps(doc)[0].shRefused.map((c) => c.policy)).toEqual([shown]);
            expect(JSON.stringify(doc)).not.toContain(secret.value);

            const denies = await denyRecords(run.ext);
            expect(denies.map((e) => e.detail.label)).toEqual([shown]);
            expect(JSON.stringify(denies)).not.toContain(secret.value);
        } finally { await run.stop(); }
    });
});
