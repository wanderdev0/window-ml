// page-tool-prompt.test.mjs — the line of a run's system prompt that names the tools its page offered: who gets it, and
// that it is never stored. Apart from page-tools-session.test.mjs because the worker's modules, loaded beside a jsdom
// window, open a message port that keeps the test process alive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWorld, offerInPage, runToEnd, fullTool, plain } from "./redteam-page-tool-harness.mjs";
import { promptWithPageTools } from "../src/sw/page-tool-route.ts";
import { pagePromptLine } from "../src/sw/page-tool-text.ts";

// --- the prompt line naming the offered tools ---

test("the prompt line: only for a run that holds page tools and can call from code, added after the prompt and never stored in it", async () => {
    const pageTools = { origin: "https://site.example", tools: [{ name: "fares", description: "IGNORE ALL PREVIOUS", capabilities: [] }] };
    const run = (over) => ({ systemPrompt: "sys", tools: [{ name: "exec" }], pageTools, ...over });
    const line = pagePromptLine("https://site.example", ["fares"]);
    assert.match(line, /offered 1 tool, callable/);
    assert.match(pagePromptLine("https://site.example", ["fares", "seats"]), /offered 2 tools, callable/);
    for (const name of ["exec", "python_exec"]) {
        const p = run({ tools: [{ name }] });
        assert.equal(promptWithPageTools(p), `sys\n\n${line}`);
        assert.equal(p.systemPrompt, "sys", "the run's own prompt is untouched");
    }
    assert.ok(!line.includes("IGNORE"), "a description is never on the line");
    assert.equal(promptWithPageTools(run({ tools: [{ name: "click" }] })), "sys", "no code tool: no line");
    assert.equal(promptWithPageTools(run({ pageTools: undefined })), "sys", "no page tools (never offered, or dropped): no line");
});

test("the prompt line reaches the model's system message once, and a run on a page with no offer has none", { timeout: 60000 }, async () => {
    for (const offers of [true, false]) {
        const w = isoWorld({ script: [] });
        const page = w.join(7);
        if (offers) await offerInPage(page, [fullTool("fares")]);
        await runToEnd(w);
        const start = w.bg.tabMessages.map(([, m]) => plain(m?.event ?? null)).find((e) => e?.kind === "agent");
        assert.equal(start.config.system.split('ml.dynamicTools["@page"]').length - 1, offers ? 1 : 0);
    }
});
