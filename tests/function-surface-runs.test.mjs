// function-surface-runs.test.mjs — the function surface switch (docs/spec/FUNCTION_SURFACE.md) through real runs: a
// run the worker builds hands the NEXT page only the tools it offered; a page-started run ignores the switch; and the
// setting flipped mid-run leaves the running run's offer as it was.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld } = require("./helpers");

/** The tools slice 1 drops, written out. */
const SEVEN = ["findByText", "interactives", "describeElement", "ancestors", "countMatches", "sampleText", "pageInfo"];
const SITE_URL = "https://site.example/page";
const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * A run the worker builds on tab 7, its model making `calls` in turn. `onModelCall(n, bg)` runs as the n-th model call
 * arrives, before its answer.
 * @returns every model call's offered tool names, and the run payload each ADOPT_RUN_NOW carried to a page
 */
async function workerRun({ functionSurface, calls = [], onModelCall }) {
    const adopts = [];
    let n = 0, bg;
    const offers = [];
    bg = loadBackground({
        siteGate: true,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true, functionSurface },
        local: { ml_site_always: ["https://site.example"] },
        openTabs: [{ id: 7, url: SITE_URL, title: "Site" }],
        onFetch: async (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            offers.push((c.body.tools ?? []).map((t) => t.function?.name ?? t.name));
            await onModelCall?.(n, bg);
            const step = calls[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") { adopts.push(JSON.parse(JSON.stringify(msg.payload))); return { pageInfo: "" }; }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ok" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 10 });
    for (let i = 0; i < 4000 && n <= calls.length; i++) await tick();
    for (let i = 0; i < 60; i++) await tick();
    return { offers, adopts };
}

// --- a run the worker builds: the next page gets the filtered offer ---

test("the rebuild a worker-built run hands the next page lacks the seven with the switch on, and has them with it off", async () => {
    for (const functionSurface of [true, false]) {
        const { offers, adopts } = await workerRun({ functionSurface });
        assert.ok(offers.length >= 1, "the model was called");
        assert.ok(adopts.length >= 1, "the run was adopted into the page");
        const rebuild = adopts[0].rebuild;
        assert.ok(Array.isArray(rebuild?.toolNames), "the adopt carries the run's tool names");
        // The page rebuilds its toolset from exactly those names (ml-agent-handle.ts `_rebuildToolset`), as the next
        // page after a navigation does: drive the real page-side rebuild with what the worker sent.
        const { ml } = loadPageWorld({ onRuntimeMessage: () => undefined });
        const pageTools = ml._rebuildToolset(rebuild).map((t) => t.name);
        for (const name of SEVEN) {
            assert.equal(offers[0].includes(name), !functionSurface, `the model's offer and ${name}, switch ${functionSurface}`);
            assert.equal(rebuild.toolNames.includes(name), !functionSurface, `the adopt's names and ${name}, switch ${functionSurface}`);
            assert.equal(pageTools.includes(name), !functionSurface, `the next page's toolset and ${name}, switch ${functionSurface}`);
        }
        assert.ok(pageTools.includes("exec"), "exec stays on the page");
    }
});

// --- the page leg the next page rebuilds words its hints from the run's offer ---

test("a delegated wait on a page that adopted a worker-built run reads the hint its offer allows: the exec form with the switch on, today's text off", async () => {
    for (const functionSurface of [true, false]) {
        const { adopts } = await workerRun({ functionSurface });
        const rebuild = adopts[0].rebuild;
        // The next page adopts the run from the rebuild the worker sent (ml-agent-handle.ts `_adoptRun` → `_rebuildToolset`),
        // then runs the run's held call there, as a navigation's re-adopt does. A `wait` with `ms` reads no DOM (this
        // world's document is a stub) and words its hint from the same toolset a click's does.
        const world = loadPageWorld({ onRuntimeMessage: () => undefined });
        assert.ok(rebuild.toolNames.includes("wait"), "the run offers wait");
        world.ml._adoptRun("adopted-fs", rebuild);
        const env = JSON.parse(JSON.stringify(await world.fireRuntimeMessage({ type: "RUN_TOOL_IN_PAGE", payload: { runId: "adopted-fs", name: "wait", args: { ms: 1 } } })));
        assert.equal(env?.result, functionSurface ? "Waited 1ms. Re-run look or survey again in exec to see any updates." : "Waited 1ms. Re-run look/findByText to see any updates.", `switch ${functionSurface}: ${JSON.stringify(env)}`);
    }
});

// --- a page-started run ignores the switch ---

test("a page-started run (ml.agent) is offered all seven with the setting on", async () => {
    const offered = [];
    const world = loadPageWorld({
        config: { autoApproveReadonly: true, functionSurface: true },
        onRuntimeMessage: (m) => {
            if (m.type === "GET_CONFIG" || m.type === "MODEL_CAPS") return undefined;
            const tools = m.payload?.tools;
            if (Array.isArray(tools)) offered.push(tools.map((t) => t.function?.name ?? t.name));
            return { data: { content: "done", tool_calls: [] } };
        },
    });
    await world.ml.agent("find the like button");
    assert.ok(offered.length >= 1, "the model was called");
    assert.ok(offered[0].includes("exec"), "exec is offered, so the switch's condition would hold were it read");
    for (const name of SEVEN) assert.ok(offered[0].includes(name), `${name} offered to a page-started run with functionSurface on`);
});

// --- the setting takes effect at the next run, never the running one ---

test("functionSurface turned on mid-run leaves the running run's offer unchanged on its later turns", async () => {
    const { offers } = await workerRun({
        functionSurface: false,
        calls: [{ name: "pageInfo", args: {} }, { name: "pageInfo", args: {} }],
        onModelCall: async (n, bg) => { if (n === 0) await bg.context.chrome.storage.sync.set({ functionSurface: true }); },
    });
    assert.ok(offers.length >= 3, `three model calls, got ${offers.length}`);
    for (const later of offers.slice(1)) assert.deepEqual(later, offers[0], "a later turn's offer is the first turn's");
    for (const name of SEVEN) assert.ok(offers.at(-1).includes(name), `${name} still offered after the flip`);
});
