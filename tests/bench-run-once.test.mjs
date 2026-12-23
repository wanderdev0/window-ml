// The bench's single-run driver (tests/e2e/run-once.mjs), in the parts that need no browser: which `ml` factory a
// tools subset gets each factory-made tool from. A wrong pair once made a subset drop fetch_url with no error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FACTORY_TOOLS, declaredVision, lookRoute, lookNote, runLimitsFromEnv, withRunLimits } from "../tests/e2e/run-once.mjs";
import * as factories from "../src/ml/ml-tool-factories.ts";

// --- tools a subset gets from a factory ---

test("each factory-made tool a subset may name comes from the factory that makes a tool of that name, exposed on ml under that member", () => {
    const injected = readFileSync(new URL("../src/injected.ts", import.meta.url), "utf8");
    assert.deepEqual(FACTORY_TOOLS.map(([n]) => n), ["fetch_url", "click", "type"]);
    for (const [name, member] of FACTORY_TOOLS) {
        assert.equal(typeof factories[member], "function", `src/ml/ml-tool-factories.ts exports ${member}`);
        assert.equal(factories[member].call({ defineTool: factories.defineTool }).name, name, `${member}() makes the tool ${name}`);
        assert.match(injected, new RegExp(`\\b${member}: ${member}\\b`), `ml.${member} is the factory (src/injected.ts)`);
    }
});

// --- whether a cloud driver sees images ---

test("declaredVision: a cloud driver sees unless it is on the text-only list", () => {
    for (const m of ["openrouter.minimax/minimax-m3", "litellm.google/gemini-flash-latest", "ui.minimax-m3", "deepseek.deepseek-flash"]) assert.equal(declaredVision(m, {}), "yes", m);
    for (const m of ["deepseek.deepseek-v4-pro", "ui.deepseek-v4-pro"]) assert.equal(declaredVision(m, {}), "no", m);
});

test("declaredVision: E2E_MODEL_VISION overrides the list either way, and anything else leaves it", () => {
    assert.equal(declaredVision("deepseek.deepseek-v4-pro", { E2E_MODEL_VISION: "yes" }), "yes");
    assert.equal(declaredVision("openrouter.minimax/minimax-m3", { E2E_MODEL_VISION: " NO " }), "no");
    assert.equal(declaredVision("openrouter.minimax/minimax-m3", { E2E_MODEL_VISION: "maybe" }), "yes");
});

// --- where a run's look went ---

/** A built session whose start event resolved `config`. */
const sess = (config) => ({ agentConfig: { tools: [{ name: "look", vision: true }], vision: null, ...config } });

test("lookRoute: each resolved start config names its route, and a start event without the resolved fields names none", () => {
    assert.deepEqual(lookRoute(sess({ driverSees: true, visionModel: "m" })), { route: "native", reader: null });
    assert.deepEqual(lookRoute(sess({ driverSees: false, visionModel: "qwen3-vl:30b" })), { route: "reader", reader: "qwen3-vl:30b" });
    assert.deepEqual(lookRoute(sess({ driverSees: false, visionModel: null, tools: [] })), { route: "none", reader: null });
    // a reader named but no vision tool wired (a tools subset) is no route to it
    assert.deepEqual(lookRoute(sess({ driverSees: false, visionModel: "qwen3-vl:30b", tools: [{ name: "findByText" }] })), { route: "none", reader: null });
    assert.deepEqual(lookRoute(sess({ vision: false, driverSees: false, visionModel: null })), { route: "off", reader: null });
    assert.equal(lookRoute(sess({})), null);
    assert.equal(lookRoute({}), null);
    assert.equal(lookRoute(null), null);
});

test("lookNote: says a driver's route once, again only when it changes, and never for an unknown route", () => {
    const seen = new Map();
    const reader = { route: "reader", reader: "qwen3-vl:30b" };
    assert.equal(lookNote(seen, "deepseek.deepseek-flash", reader), "  look for deepseek.deepseek-flash: reader qwen3-vl:30b (the driver is not known to see)");
    assert.equal(lookNote(seen, "deepseek.deepseek-flash", reader), null);
    assert.equal(lookNote(seen, "deepseek.deepseek-flash", { route: "native", reader: null }), "  look for deepseek.deepseek-flash: native (changed)");
    assert.equal(lookNote(seen, "gemma4:31b", { route: "off", reader: null }), "  look for gemma4:31b: off (vision:false)");
    assert.equal(lookNote(seen, "x", { route: "none", reader: null }), "  look for x: none (nothing resolved that sees)");
    assert.equal(lookNote(seen, "y", null), null);
    assert.equal(lookNote(seen, null, reader), null);
});

// --- a run's time limit and step budget from the environment (observe: TURN_TIMEOUT_MS, MAX_STEPS) ---

test("unset or empty sets no limit, and leaves a run's config as it was", () => {
    assert.deepEqual(runLimitsFromEnv({}), {});
    assert.deepEqual(runLimitsFromEnv({ TURN_TIMEOUT_MS: "", MAX_STEPS: "" }), {});
    for (const surface of [null, "hud"]) {
        const cfg = { task: "t", surface };
        assert.deepEqual(withRunLimits(cfg, {}), cfg);
    }
});

test("a set limit is read as a number", () => {
    assert.deepEqual(runLimitsFromEnv({ TURN_TIMEOUT_MS: "600000" }), { timeoutMs: 600000 });
    assert.deepEqual(runLimitsFromEnv({ MAX_STEPS: "30" }), { maxSteps: 30 });
    assert.deepEqual(runLimitsFromEnv({ TURN_TIMEOUT_MS: "1.5", MAX_STEPS: "1" }), { timeoutMs: 1.5, maxSteps: 1 });
});

test("a value that is not a positive finite number is refused in one line naming the variable", () => {
    for (const name of ["TURN_TIMEOUT_MS", "MAX_STEPS"]) {
        for (const bad of ["0", "-5", "abc", "NaN", "Infinity", " "]) {
            assert.throws(() => runLimitsFromEnv({ [name]: bad }), (e) => e.message.startsWith(`${name} must be `) && !e.message.includes("\n"), `${name}=${bad}`);
        }
    }
    assert.throws(() => runLimitsFromEnv({ MAX_STEPS: "1.5" }), /^Error: MAX_STEPS must be a positive integer, got "1.5"$/);
});

test("the step budget goes to `maxSteps` on a UI run and `agentOptions.maxSteps` on a console run, keeping the rest", () => {
    const limits = { timeoutMs: 5000, maxSteps: 7 };
    const agentOptions = { stream: true };
    assert.deepEqual(withRunLimits({ surface: "hud", task: "t", agentOptions }, limits), { surface: "hud", task: "t", agentOptions, timeoutMs: 5000, maxSteps: 7 });
    assert.deepEqual(withRunLimits({ surface: null, task: "t", agentOptions }, limits), { surface: null, task: "t", agentOptions: { stream: true, maxSteps: 7 }, timeoutMs: 5000 });
    assert.deepEqual(withRunLimits({ surface: null }, { maxSteps: 7 }), { surface: null, agentOptions: { maxSteps: 7 } });
    assert.deepEqual(agentOptions, { stream: true }, "the caller's options are not changed");
});
