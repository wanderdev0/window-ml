// stream-cut.spec.mjs — a model call that fails after it began (the connection cut mid-answer, the server's own error
// written into the stream, an HTTP 500): what each surface names, and that Retry asks the failed call again from the
// last finished step. Measured first on probe/stream-cut (2026-12-05): a cut first turn's Retry was refused as a page that
// is gone, because a turn that FAILED was never stored as resumable, only one that ended (sw-run-host.ts).
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

test.describe.configure({ mode: "default" });

let fake, site, ext;
test.beforeAll(async () => {
    fake = await startFakeLlm({ model: "fake-model", streamDelayMs: 40 });
    site = await startPageServer({});
    ext = await launchExtension();
    await configureExtension(ext.sw, { chatUrl: fake.origin + "/api/chat/completions", apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
});
test.afterAll(async () => { await ext?.close(); fake?.stop?.(); site?.stop?.(); });

const CUT = [{ kind: "answer", text: "PARTIAL-ONE " }, { kind: "answer", text: "PARTIAL-TWO " }, { kind: "drop" }];
const CUT_NAMED = /cut mid-answer/;
const RESUMED = "RESUMED-OK";
const body = (frame) => frame.locator("body").textContent();

async function newSitePage() {
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(site.url + "/");
    await waitForMl(page);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).filter((t) => t.url?.startsWith(u)).pop()?.id, site.url);
    return { page, tabId };
}
/** Start a run on a new site tab, as the toolbar's start does (`startUserRun`). */
async function startRun(script, task, surface = "overlay") {
    fake.setScript(script);
    const before = fake.calls().length;
    const { page, tabId } = await newSitePage();
    await ext.sw.evaluate(([id, t, s]) => globalThis.__mlStartUserRunForTest(id, { task: t, stream: true, hud: "quiet", surface: s }, s === "hud" ? { approvalRouting: "both" } : undefined), [tabId, task, surface]);
    return { page, before };
}
const hudFrame = (page) => page.frames().find((f) => f.url().includes("sidebar.html"));
const hudText = async (page) => { const f = hudFrame(page); return f ? (await f.locator("body").textContent().catch(() => "")) : ""; };
/** The card's frame, once it has stopped moving: the card grows to fit what it shows, and a click aimed while it still
 *  grows lands where its button was, not where it is. On a cold browser that took longer than the click waited. */
async function settledHud(page) {
    let last = "";
    await expect.poll(async () => {
        const box = JSON.stringify(await (await hudFrame(page)?.frameElement().catch(() => null))?.boundingBox());
        const still = box === last;
        last = box;
        return still;
    }, { timeout: 10000, intervals: [250] }).toBe(true);
    return hudFrame(page);
}

/** Fail a sidebar run with `script`'s failing call, check what it names, click Retry and wait for the run to finish. */
async function failThenRetry(script, task, { names, calls = 1 }) {
    const { page, before } = await startRun(script, task);
    const frame = await openRunInSidebar(page, { task });
    await expect.poll(() => fake.calls().length - before, { timeout: 30000 }).toBeGreaterThanOrEqual(calls);
    await expect.poll(async () => body(frame), { timeout: 20000 }).toContain("run failed");
    const failed = await body(frame);
    expect(failed).toMatch(names);
    expect(failed).not.toMatch(/Backend unreachable/i);
    const n0 = fake.calls().length;
    await frame.getByRole("button", { name: "Retry" }).first().click();
    await expect.poll(async () => body(frame), { timeout: 20000 }).toContain(RESUMED);
    expect(await body(frame)).not.toMatch(/no longer open in this tab/);
    return { page, frame, retried: fake.calls().slice(n0) };
}

// --- a cut mid-answer ---

test("a first turn cut mid-answer: the sidebar names the cut, and Retry asks the call again and the run finishes", async () => {
    test.setTimeout(90_000);
    const { page, retried } = await failThenRetry([{ content: "never whole", emit: CUT }, { content: RESUMED }], "cut first turn", { names: CUT_NAMED });
    expect(retried.length).toBe(1);
    // The same request again: it ends on the person's message, and no partial answer was added to it.
    const msgs = retried[0].messages;
    expect(msgs.at(-1).role).toBe("user");
    expect(JSON.stringify(msgs)).not.toContain("PARTIAL-ONE");
    await page.close();
});

test("a first turn cut mid-answer: the HUD names the cut, and its Retry finishes the run", async () => {
    test.setTimeout(90_000);
    await configureExtension(ext.sw, { debugMode: "off" });
    try {
        const { page, before } = await startRun([{ content: "never whole", emit: CUT }, { content: RESUMED }], "cut first turn hud", "hud");
        await expect.poll(() => fake.calls().length - before, { timeout: 20000 }).toBeGreaterThanOrEqual(1);
        await expect.poll(() => hudText(page), { timeout: 20000 }).toMatch(/Run failed/);
        const t = await hudText(page);
        expect(t).toMatch(CUT_NAMED);
        expect(t).not.toMatch(/Backend unreachable/i);
        const n0 = fake.calls().length;
        await (await settledHud(page)).getByRole("button", { name: "Retry" }).first().click();
        await expect.poll(() => fake.calls().length - n0, { timeout: 20000 }).toBe(1);
        await expect.poll(() => hudText(page), { timeout: 20000 }).toContain(RESUMED);
        await page.close();
    } finally {
        await configureExtension(ext.sw, { debugMode: "overlay" });
    }
});

test("a turn cut after a tool step: Retry sends the tool's result again, runs the tool once, and numbers a later step after it", async () => {
    test.setTimeout(120_000);
    // A tool call AFTER the Retry too: the retried turn's steps are numbered past the failed turn's, so the second
    // call is a row of its own rather than a patch over the first (the step and seq bases the failure stored).
    const script = [{ tool: "exec", args: { js: "document.title" } }, { content: "never whole", emit: CUT }, { tool: "exec", args: { js: "document.title.length" } }, { content: RESUMED }];
    const { page, frame, retried } = await failThenRetry(script, "tool then cut", { names: CUT_NAMED, calls: 2 });
    expect(retried.length).toBe(2);
    // The retried call ends on the tool's result: the step that finished is answered, not run again.
    expect(retried[0].messages.at(-1).role).toBe("tool");
    await expect.poll(() => frame.locator(".astep.tool").count(), { timeout: 10000 }).toBe(2);
    await page.close();
});

// --- a close before the end marker: in order, but not the whole answer ---

test("a server seen to end its answers closes one before its end marker: the sidebar names it, and Retry finishes the run", async () => {
    test.setTimeout(90_000);
    // A whole answer first, so this server has been seen to end with its marker and is held to it (sw-llm.ts streamEnd).
    fake.setScript([{ content: "WHOLE" }]);
    const prime = await newSitePage();
    expect(await prime.page.evaluate(() => window.ml.chat("say it"))).toContain("WHOLE");
    await prime.page.close();
    const CLOSED = [{ kind: "answer", text: "PARTIAL-ONE " }, { kind: "close" }];
    const { page, retried } = await failThenRetry([{ content: "never whole", emit: CLOSED }, { content: RESUMED }], "closed early", { names: /closed the answer before saying it was finished/ });
    expect(retried.length).toBe(1);
    expect(JSON.stringify(retried[0].messages)).not.toContain("PARTIAL-ONE");
    await page.close();
});

// --- the server's own failures: reachable, so never "unreachable" ---

test("the server's own error written into the stream is named as the server's, and Retry finishes the run", async () => {
    test.setTimeout(90_000);
    const script = [{ content: "x", emit: [{ kind: "answer", text: "PARTIAL " }, { kind: "error", text: "tool-call parser failed" }] }, { content: RESUMED }];
    const { page } = await failThenRetry(script, "server error mid-stream", { names: /server reported an error mid-stream: tool-call parser failed/ });
    await page.close();
});

test("an HTTP 500 before the first byte is named as the server's answer, and Retry finishes the run", async () => {
    test.setTimeout(90_000);
    const { page } = await failThenRetry([{ status: 500, detail: "model runner crashed" }, { content: RESUMED }], "http 500", { names: /HTTP 500/ });
    await page.close();
});

// --- the chat page: a run a person starts by typing ---

test("the chat page: a message whose answer is cut names the cut, and Retry finishes the turn", async () => {
    test.setTimeout(90_000);
    fake.setScript([{ content: "never whole", emit: CUT }, { content: RESUMED }]);
    const before = fake.calls().length;
    const site2 = await newSitePage();   // the chat's run needs a tab to start on
    const chat = await ext.context.newPage();
    await chat.setViewportSize({ width: 1100, height: 760 });
    await chat.goto(`chrome-extension://${ext.extensionId}/chat.html`);
    await chat.locator(".chat").waitFor();
    const box = chat.locator(".chat-start-box textarea");
    await box.fill("TYPED-MESSAGE-XYZ");
    await box.press("Enter");
    await expect.poll(() => fake.calls().length - before, { timeout: 30000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(() => chat.locator("body").innerText(), { timeout: 20000 }).toMatch(CUT_NAMED);
    const n0 = fake.calls().length;
    await chat.getByRole("button", { name: "Retry" }).first().click();
    await expect.poll(() => chat.locator("body").innerText(), { timeout: 20000 }).toContain(RESUMED);
    expect(fake.calls().length - n0).toBe(1);
    await chat.close(); await site2.page.close();
});

// --- a page's own ml.chat: not retried ---

test("a page's streamed ml.chat is not retried: it rejects naming the cut, after onToken had the partial text", async () => {
    test.setTimeout(60_000);
    fake.setScript([{ content: "never whole", emit: CUT }, { content: RESUMED }]);
    const before = fake.calls().length;
    const { page } = await newSitePage();
    const r = await page.evaluate(async () => {
        const tokens = [];
        try { const v = await window.ml.chat("say hi", { onToken: (d) => tokens.push(d) }); return { ok: true, v, tokens }; }
        catch (e) { return { ok: false, err: String(e?.message || e), tokens }; }
    });
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(CUT_NAMED);
    expect(r.tokens.join("")).toContain("PARTIAL-ONE");
    // One call: the page saw tokens it cannot take back, so a second answer is not spliced onto them.
    expect(fake.calls().length - before).toBe(1);
    await page.close();
});
