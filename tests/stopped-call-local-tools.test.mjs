// stopped-call-local-tools.test.mjs — which sends of a run the worker answers itself, over every builtin tool there is.

// `sendTool` (sw-run-host.ts) asks `runLocalTool` in two places: for a tool `runsInWorker` names, and before a send goes to
// the page. The second never starts a tool: whatever a run has registered here, `runsInWorker` names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureLocalTools, registerLocalTools, runLocalTool, runsInWorker, dropLocalTools } from "../src/sw/sw-local-tools.ts";
import { builtinTools } from "../src/tools/tool-registry.ts";

const NAMES = builtinTools().map((t) => t.name);
const payload = (tools) => ({ builtBy: "worker", tools, model: "m", shell: true });
/** Whether a tool of that name is registered for the run here: a preview is drawn by the tool itself, or not at all. */
const answeredHere = async (runId, name) => (await runLocalTool({ runId, name, renderOnly: true, args: {} })) !== null;

// --- the tools a run has registered in the worker are the ones `runsInWorker` names ---

test("a builtin tool answered in the worker is one runsInWorker names", async () => {
    const p = payload(NAMES.map((name) => ({ name })));
    await ensureLocalTools("r1", p, 1, () => "https://site.example/");
    try {
        const here = [];
        for (const name of NAMES) if (await answeredHere("r1", name)) here.push(name);
        assert.ok(here.includes("python_exec") && here.includes("fetch_url"), `control: worker tools are registered: ${here}`);
        assert.deepEqual(here.filter((name) => !runsInWorker(p, name)), []);
        assert.ok(NAMES.some((name) => !runsInWorker(p, name)), "control: some builtins are the page's");
    } finally { dropLocalTools("r1"); }
});

test("a server tool answered in the worker is one runsInWorker names", async () => {
    const remote = { name: "lookup", description: "", parameters: {}, remote: { toolId: "t", fn: "lookup" }, run: async () => "x" };
    registerLocalTools("r2", [remote], { model: "m", driverSees: false, visionModel: null });
    try {
        assert.equal(await answeredHere("r2", "lookup"), true, "control: it is registered");
        assert.equal(runsInWorker(payload([{ name: "lookup", remote: remote.remote }]), "lookup"), true);
    } finally { dropLocalTools("r2"); }
});

test("a run with nothing registered in the worker has no call answered there", async () => {
    for (const name of NAMES) assert.equal(await answeredHere("r3", name), false, name);
});
