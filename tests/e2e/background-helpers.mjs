// background-helpers.mjs — what the background-task specs share: a worker-built run on a tab with every card approved
// and the real Tasks page beside it, the worker's task list as that page reads it, reading the fake model's requests, and a
// marked ml.sh job.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { wmlhostBinary } from "./native-host.mjs";
import { killMarked, markedProcesses, newMarker, shellsOf } from "./marked-process.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

export const HAS_PYODIDE = fs.existsSync(fileURLToPath(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)));
export const NO_PYODIDE = "needs the bundled Pyodide (npm run fetch-pyodide, then build)";
export const WMLHOST = wmlhostBinary();
export const NO_WMLHOST = "no built wmlhost: `npm run fetch-host`, or set E2E_WMLHOST";

/** An extension page on the chat page at `hash`, failing the test on a page error. */
export async function chatPage(ext, errors, hash = "") {
    const page = await ext.context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`chrome-extension://${ext.extensionId}/chat.html${hash}`);
    await page.locator(".chat").waitFor();
    return page;
}

/** The worker's task list, read as the Tasks page reads it (an extension-page message). Throws when the worker answers with
 *  no list, so an error never reads as "no task". */
export async function taskRows(extPage) {
    const answer = await extPage.evaluate(() => chrome.runtime.sendMessage({ type: "TASK_LIST" }));
    if (!Array.isArray(answer?.data?.rows)) throw new Error(`TASK_LIST answered with no rows: ${JSON.stringify(answer)}`);
    return answer.data.rows;
}

/** No task is left running or queued. */
export async function expectNothingRunning(extPage) {
    await expect.poll(async () => (await taskRows(extPage)).filter((r) => r.status === "running").map((r) => `${r.id} ${r.summary}`),
        { timeout: 20_000, message: "a task is still running at the end of the row" }).toEqual([]);
}

export const toolText = (body) => (body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n");

// A limit on a wait that spans Python's first start is 60 s or more: the start took about 14 s on CI, and a cell with no
// estimate then stays attached for 15 s. The rows' own checks on timing count from the cell's stamp, not from these limits.

/**
 * One worker-built run on a tab of a local site, started with `script` for the fake model, and the real Tasks page open
 * beside it. `end` closes everything.
 * @param {any[]} script the fake model's turns
 * @param {{ config?: object, profile?: string, beforeStart?: (ext: any) => Promise<void>, start?: object }} [o]
 */
export async function tabRun(script, o = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension(o.profile ? { userDataDir: o.profile } : {});
    const errors = [];
    // The person says yes to every card: these rows are about what happens after a call is let run.
    let approving = true;
    const approver = (async () => {
        while (approving) {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => [])) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key).catch(() => {});
            await new Promise((r) => setTimeout(r, 150));
        }
    })();
    const end = async () => { approving = false; await approver; await ext.close(); await fake.stop(); await site.stop(); };
    try {
        await o.beforeStart?.(ext);
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApprovePython: true, ...o.config });
        fake.setScript(script);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        const tasksPage = await chatPage(ext, errors, "#/tasks");
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        const { hash } = await ext.sw.evaluate(({ id, start }) => globalThis.__mlStartUserRunForTest(id, { task: "run it in the background", surface: "hud", hud: "quiet", ...start }, { approvalRouting: "both" }), { id: tabId, start: o.start });
        /** The run's turn is over: the worker holds no controller for it. */
        const turnOver = () => expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
        const send = (text) => ext.sw.evaluate(({ h, text }) => globalThis.__mlUserRunActionForTest(h, "send", { text, surface: "hud" }), { h: hash, text });
        return { fake, ext, errors, tasksPage, hash, turnOver, send, end };
    } catch (e) {
        await end();
        throw e;
    }
}

/** The messages of every request the model got, as one string each. */
export const sent = (fake, i) => JSON.stringify(fake.calls()[i]?.messages ?? []);
/** The task id a detached or queued answer named, newest first. */
export const taskId = (body) => [...toolText(body).matchAll(/task (t[0-9a-f]{6})\b/g)].at(-1)?.[1];

/**
 * A `job.sh` in the workspace `ws` that says it started and then prints for two minutes, and how to see its processes
 * from outside the sandbox: `argv` carries a marker of this job's own.
 * @param {string} ws the workspace folder
 */
export function markedJob(ws) {
    const marker = newMarker();
    fs.writeFileSync(path.join(ws, "job.sh"), 'echo started > started.txt\ni=0\nwhile [ $i -lt 600 ]; do i=$((i+1)); echo "line $i"; sleep 0.2; done\n');
    /** Every process carrying the marker, wrappers included. */
    const processes = () => markedProcesses(marker);
    return {
        argv: ["bash", "job.sh", marker],
        processes,
        /** The script has begun and the shell running it is up: a wrapper alone does not count. */
        running: () => fs.existsSync(path.join(ws, "started.txt")) && shellsOf(processes(), "job.sh", marker).length > 0,
        /** For a row that failed and left it running. */
        kill: () => killMarked(marker),
    };
}
