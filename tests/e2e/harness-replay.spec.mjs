// harness-replay.spec.mjs — `runOnce`'s `replay` option: two runs of one task send the model the same requests, on a console run
// and on a run started as from the panel (`surface: "hud"`), read from what the fake model received.

import { readFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { REPLAY_NOW, REPLAY_PORTS } from "./replay.mjs";
import { runOnce } from "./run-once.mjs";

// The replay ports are fixed, so these rows never run beside each other: not in this suite, and not beside another clone's,
// which waits on the lock port. A port as the lock is freed by the system when its holder dies.
test.describe.configure({ mode: "default" });
const LOCK_PORT = 28470;
const WAIT_MS = 120_000;

/** Listen on `port` as soon as it is free, or throw after {@link WAIT_MS}. */
async function holdPort(port) {
    for (const until = Date.now() + WAIT_MS; ;) {
        const srv = net.createServer();
        const taken = await new Promise((r) => { srv.once("error", r); srv.listen(port, "127.0.0.1", () => r(null)); });
        if (!taken) return srv;
        if (taken.code !== "EADDRINUSE" || Date.now() > until) throw taken;
        await new Promise((r) => setTimeout(r, 250));
    }
}
const release = (srv) => new Promise((r) => srv.close(r));

let lock = null;
test.beforeEach(async ({}, info) => {
    info.setTimeout(info.timeout + 2 * WAIT_MS);
    lock = await holdPort(LOCK_PORT);
    for (const port of Object.values(REPLAY_PORTS)) await release(await holdPort(port));   // a replay someone started by hand
});
test.afterEach(async () => { if (lock) await release(lock); lock = null; });

/** One two-step run, and the requests the fake model received. A call's id is the server's, and the fake counts them across
 *  the whole process, so each is renamed by its order in the run. */
async function run(artDir, surface, replay, extra = {}) {
    const r = await runOnce({
        task: "Find the heading and say done.", start: "/step3", surface, replay, focusSidebar: false, timeoutMs: 60000, artDir,
        script: [{ tool: "findByText", args: { text: "code" } }, { content: "done" }], ...extra,
    });
    expect(r.error, String(r.error)).toBeFalsy();
    const ids = new Map();
    const text = (await readFile(path.join(artDir, "llm-requests.json"), "utf8")).replace(/\bcall_\d+\b/g, (id) => ids.get(id) ?? ids.set(id, `id${ids.size}`).get(id));
    const requests = JSON.parse(text);
    return requests.filter((q) => q.tools.length);
}

// --- a replayed run sends the same requests ---

for (const surface of [null, "hud"]) {
    test(`two replays of a ${surface ?? "console"} run send the same requests, at the fixed time and port`, async ({}, info) => {
        const a = await run(info.outputPath("a"), surface, true);
        const b = await run(info.outputPath("b"), surface, true);
        expect(a.length).toBeGreaterThanOrEqual(2);
        expect(b).toEqual(a);
        const prompt = JSON.stringify(a[0].messages);
        expect(prompt).toContain(`ISO ${REPLAY_NOW}`);
        expect(prompt).toContain(`URL: http://127.0.0.1:${REPLAY_PORTS.port}/step3`);
    });
}

/** Stop the worker and wait for the one that replaces it; resolves what a bare `new Date()` gives there. */
async function restartWorker(ext) {
    await ext.sw.evaluate(() => { globalThis.__beforeRestart = true; });
    const page = await ext.context.newPage();
    const cdp = await ext.context.newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await page.goto(`chrome-extension://${ext.extensionId}/popup.html`);   // wakes it
    let at = null;
    await expect.poll(async () => {
        const w = await ext.sw.evaluate(() => ({ old: !!globalThis.__beforeRestart, at: new Date().getTime() })).catch(() => null);
        at = w?.at ?? null;
        return w?.old ?? null;
    }, { timeout: 20000 }).toBe(false);
    await page.close();
    return at;
}

// A console run: the worker writes the page context of a run a page starts, where a UI run's comes from the page.
test("a worker restarted before a console run is given the fixed time again", async ({}, info) => {
    let restartedAt = null;
    const [first] = await run(info.outputPath("restart"), null, true, { afterSeed: async (ext) => { restartedAt = await restartWorker(ext); } });
    expect(restartedAt, "the restarted worker started on the real clock").toBeGreaterThan(Date.parse(REPLAY_NOW));
    expect(JSON.stringify(first.messages)).toContain(`ISO ${REPLAY_NOW}`);
});

test("a run without replay is told the real time, and is not on the fixed port", async ({}, info) => {
    const before = Date.now();
    const [first] = await run(info.outputPath("live"), "hud", null);
    expect(JSON.stringify(first.messages)).toContain("URL: http://127.0.0.1:");
    expect(JSON.stringify(first.messages)).not.toContain(`:${REPLAY_PORTS.port}/`);
    const at = Date.parse(/ISO (\S+?Z)/.exec(JSON.stringify(first.messages))?.[1] ?? "");
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
});

// --- a taken port ---

test("a replay whose port is taken is refused, saying so", async () => {
    const holder = await startPageServer(REPLAY_PORTS);
    try { await expect(runOnce({ replay: true })).rejects.toThrow(/port 2847[12] is taken.*another replay/); }
    finally { await holder.stop(); }
});
