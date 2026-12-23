// harness-replay.spec.mjs — `runOnce`'s `replay` option: two runs of one task send the model the same requests, on a console run
// and on a run started as from the panel (`surface: "hud"`), read from what the fake model received.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "./fake-log-fixture.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { REPLAY_NOW, REPLAY_PORTS } from "./replay.mjs";
import { runOnce } from "./run-once.mjs";

// The replay ports are fixed, so these rows never run beside each other.
test.describe.configure({ mode: "default" });

/** One two-step run, and the requests the fake model received. A call's id is the server's, and the fake counts them across
 *  the whole process, so each is renamed by its order in the run. */
async function run(artDir, surface, replay) {
    const r = await runOnce({
        task: "Find the heading and say done.", start: "/step3", surface, replay, focusSidebar: false, timeoutMs: 60000, artDir,
        script: [{ tool: "findByText", args: { text: "code" } }, { content: "done" }],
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

test("a run without replay is told the real time", async ({}, info) => {
    const before = Date.now();
    const [first] = await run(info.outputPath("live"), "hud", null);
    const at = Date.parse(/ISO (\S+?Z)/.exec(JSON.stringify(first.messages))?.[1] ?? "");
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
});

// --- a taken port ---

test("a replay whose port is taken is refused, saying so", async () => {
    const holder = await startPageServer(REPLAY_PORTS);
    try { await expect(runOnce({ replay: true })).rejects.toThrow(/port 4587[12] is taken.*another replay/); }
    finally { await holder.stop(); }
});
