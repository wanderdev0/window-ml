// chat_metadata's model facts (src/agent/chat-meta.ts): ONE resolution for a page-hosted and a worker-hosted run. The two
// hosts used to carry their own copies, which disagreed on the backend wording, on how a resident model is matched, and on
// what a run with no model reports; each case below is one that used to differ.
import { test } from "node:test";
import assert from "node:assert";

const { backendLabel, findResident, resolveChatMeta, residentFromPs } = await import("../src/agent/chat-meta.ts");

const src = (over = {}) => ({
    model: "qwen3:8b", apiFormat: "ollama", systemPrompt: "x".repeat(400), tools: [{ name: "t", description: "d", parameters: { type: "object" } }],
    capabilities: async () => ["completion", "tools"],
    resident: async () => [{ model: "qwen3:8b", contextLength: 32768, vramBytes: 6_000_000_000 }],
    info: async () => null,
    userFocus: async () => null,
    ...over,
});

// --- the backend label ---

test("backendLabel: Ollama from the format, OpenWebUI only from a URL, otherwise OpenAI-compatible, null when nothing is known", () => {
    assert.equal(backendLabel("ollama"), "Ollama (native)");
    assert.equal(backendLabel("openai", "http://box:3000/api/chat/completions"), "OpenWebUI (server-side tools available)");
    assert.equal(backendLabel("openai", "https://my-open-webui.example/v1"), "OpenWebUI (server-side tools available)");
    assert.equal(backendLabel("openai", "https://api.example/v1/chat/completions"), "OpenAI-compatible");
    assert.equal(backendLabel("openai"), "OpenAI-compatible", "a page cannot read the URL: the format alone says OpenAI-compatible, and does not guess OpenWebUI");
    assert.equal(backendLabel(undefined), null);
});

// --- which resident entry is the run's model ---

test("findResident: by model or name, with or without the implicit :latest tag", () => {
    assert.equal(findResident([{ model: "llama3:latest", vramBytes: 1 }], "llama3")?.vramBytes, 1, "a run model without the tag finds the tagged entry (the page host used to miss it)");
    assert.equal(findResident([{ model: "llama3", vramBytes: 2 }], "llama3:latest")?.vramBytes, 2);
    assert.equal(findResident([{ name: "llama3:8b", vramBytes: 3 }], "llama3:8b")?.vramBytes, 3, "by `name` when the entry has no `model`");
    assert.equal(findResident([{ model: "llama3:8b" }], "llama3"), undefined, "a different tag is a different model");
});

test("residentFromPs keeps `name`: an /api/ps entry whose name differs from its model is still found by the name", () => {
    const entry = { name: "qwen3:8b", model: "qwen3:8b-q4", context_length: 8192, size_vram: 5 };
    assert.equal(residentFromPs(entry).name, "qwen3:8b");
    const found = findResident([entry].map(residentFromPs), "qwen3:8b");
    assert.equal(found?.contextLength, 8192, "matched by `name`, since no entry's `model` is the run's model");
});

// --- the merged facts ---

test("resolveChatMeta: a resident local model reports context, VRAM, capabilities and the machine", async () => {
    let asked = false;
    const m = await resolveChatMeta(src({ info: async () => { asked = true; return null; } }));
    assert.equal(m.contextWindow, 32768);
    assert.equal(m.vramBytes, 6_000_000_000);
    assert.equal(m.local, true);
    assert.deepEqual(m.capabilities, ["completion", "tools"]);
    assert.equal(m.backend, "Ollama (native)");
    assert.equal(m.systemTokens, 100);
    assert.ok(m.toolTokens > 0);
    assert.equal(asked, true, "a local model asks for the machine");
    assert.equal(m.capacity, null, "and a server that does not serve it leaves it unknown, never zero");
});

test("a failed read of the machine and an answer that carries none give one line, which names no cause", async () => {
    const { capacityLines } = await import("../src/agent/agent-loop.ts");
    for (const info of [async () => { throw new Error("500"); }, async () => null]) {
        const m = await resolveChatMeta(src({ info }));
        assert.deepEqual(capacityLines(m.capacity), ["devices: not reported by the server"]);
    }
});

test("resolveChatMeta: a model whose capabilities cannot be read is not local, and the machine is not asked", async () => {
    let asked = false;
    const m = await resolveChatMeta(src({ capabilities: async () => { throw new Error("no show"); }, info: async () => { asked = true; return {}; } }));
    assert.equal(m.capabilities, null);
    assert.equal(m.local, false);
    assert.equal(m.capacity, undefined);
    assert.equal(asked, false);
});

test("resolveChatMeta: a failing residency lookup leaves the rest standing", async () => {
    const m = await resolveChatMeta(src({ resident: async () => { throw new Error("no ps"); } }));
    assert.equal(m.contextWindow, null);
    assert.equal(m.vramBytes, null);
    assert.equal(m.local, true);
});

test("resolveChatMeta: zero resident VRAM is reported as null, as the worker did (the loop prints VRAM only when truthy)", async () => {
    const m = await resolveChatMeta(src({ resident: async () => [{ model: "qwen3:8b", vramBytes: 0, contextLength: 4096 }] }));
    assert.equal(m.vramBytes, null);
    assert.equal(m.contextWindow, 4096);
});

test("resolveChatMeta: no model reports the overhead, the backend and the focus line, and nothing it would have to guess", async () => {
    const m = await resolveChatMeta(src({ model: null, userFocus: async () => "on tab 3" }));
    assert.deepEqual(Object.keys(m).sort(), ["backend", "capabilities", "contextWindow", "model", "systemTokens", "toolTokens", "userFocus"]);
    assert.equal(m.model, null);
    assert.equal(m.userFocus, "on tab 3");
});

test("resolveChatMeta: the page's inputs and the worker's, for the same run, give the same facts", async () => {
    const page = await resolveChatMeta(src({ apiFormat: "openai", resident: async () => [{ model: "qwen3:8b:latest", contextLength: 8192, vramBytes: 5 }] }));
    const worker = await resolveChatMeta(src({ apiFormat: "openai", chatUrl: "https://api.example/v1/chat/completions", resident: async () => [residentFromPs({ model: "qwen3:8b:latest", name: "qwen3:8b:latest", context_length: 8192, size_vram: 5 })] }));
    assert.deepEqual(page, worker);
});

test("resolveChatMeta: a userFocus that rejects reads as nothing said", async () => {
    const m = await resolveChatMeta(src({ userFocus: async () => { throw new Error("x"); } }));
    assert.equal(m.userFocus, null);
});
