// tests/fake-llm-log.test.mjs — the fake-LLM request log: what the fake records, and what fake-log.mjs attaches.

import test from "node:test";
import assert from "node:assert/strict";
import { startFakeLlm } from "./e2e/fake-llm.mjs";
import { buildFakeLog } from "./e2e/fake-log.mjs";

/** POST one chat request to the fake. */
async function chat(fake, content, tools = true) {
    await fetch(fake.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "fake-model", messages: [{ role: "user", content }], ...(tools ? { tools: [{ type: "function", function: { name: "t" } }] } : {}) }),
    });
}

// --- the fake's snapshot: arrival time, body, script step, side flag ---
test("snapshot records every request with its arrival time, and every chat call's body, script step and side flag", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    try {
        fake.setScript([{ content: "one" }, { content: "two" }]);
        await chat(fake, "first");
        fake.setSide(() => ({ content: "side" }));
        await chat(fake, "side ask", false);
        await chat(fake, "second");
        const s = fake.snapshot();
        assert.deepEqual(s.calls.map((c) => [c.scriptIndex, c.side]), [[0, false], [null, true], [1, false]], "the script step each chat call took, and a side call takes none");
        assert.deepEqual(s.calls.map((c) => c.body.messages[0].content), ["first", "side ask", "second"]);
        assert.ok(s.calls.every((c) => typeof c.at === "number" && c.path.endsWith("/chat/completions")), "each chat call carries its arrival time and route");
        assert.equal(s.requests.length, 3);
        assert.ok(s.requests.every((r) => typeof r.at === "number" && r.method === "POST" && r.path.endsWith("/chat/completions")));
        assert.equal(fake.calls().length, 3, "calls() stays bodies only");
        assert.equal(fake.calls()[0].model, "fake-model");
    } finally { await fake.stop(); }
});

// --- buildFakeLog: the whole log plus the test's window ---
test("buildFakeLog names the test's outcome and marks this test's call and request window in the full log", () => {
    const snap = { calls: [{ at: 1 }, { at: 2 }, { at: 3 }], requests: [{ at: 1 }, { at: 2 }] };
    const out = buildFakeLog([{ origin: "http://x", snapshot: () => snap, mark: { calls: 1, requests: 1 } }], { title: "a row", status: "failed", expectedStatus: "passed", retry: 0 });
    assert.deepEqual(out, {
        test: "a row", status: "failed", expected: "passed", retry: 0,
        fakes: [{ origin: "http://x", window: { calls: [1, 3], requests: [1, 2] }, calls: snap.calls, requests: snap.requests }],
    });
});
