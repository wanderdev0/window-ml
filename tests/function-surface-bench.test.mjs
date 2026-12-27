// function-surface-bench.test.mjs — the function-surface bench's answers and scorers, against its fixture page: every
// expected answer is recomputed from examples/function-surface.html, so an edit to the page cannot leave the bench wrong.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { generatedSoFar, NOT_HEADLINE, says, saysNumber, secondHalf } from "./e2e/bench/function-surface-score.mjs";
import { BACKEND_KEYS, configRefusal, runOnce } from "./e2e/run-once.mjs";
import { runConfig } from "./e2e/bench/cells.mjs";

const spec = await import("./e2e/bench/specs/function-surface.bench.ts").then((m) => m.default.default ?? m.default);
const html = readFileSync(new URL("../examples/function-surface.html", import.meta.url), "utf8");
const { document } = new JSDOM(html, { runScripts: "dangerously" }).window;
const text = (el) => el.textContent.trim();
const task = (id) => spec.tasks.find((t) => t.id === id);
const passes = (id, answer, more = {}) => task(id).succeeded({ answer, steps: [], events: [], ...more });

// --- the answers, recomputed from the page ---

const cards = [...document.querySelectorAll(".card")].map((c) => ({ name: text(c.querySelector("h3")), was: Number(text(c.querySelector(".was")).slice(1)), now: Number(text(c.querySelector(".now")).slice(1)) }));
const orders = [...document.querySelectorAll("#orders tr")].slice(1).map((r) => [...r.cells].map(text));

test("each survey task passes the page's own answer and fails a near miss", () => {
    const tray = cards.find((c) => c.name === "Slate tray");
    const late = orders.filter((r) => r[2] === "late").length;
    const [call, leave] = [...document.querySelectorAll("._9aF")].map((b) => [...b.querySelectorAll("._7Rt")].map(text));
    const last = text(document.getElementById("log")).split("\n").at(-1).split(" ").at(-1);
    const icon = [...document.querySelectorAll(".ib")].map((b) => b.getAttribute("aria-label")).filter((n) => /csv/i.test(n));
    assert.equal(icon.length, 1);
    const rows = [
        ["price", `It costs €${tray.now.toFixed(2)}.`, `It costs €${tray.was}.`],
        ["count", `There are ${late} late orders.`, `There are ${late + 1} late orders.`],
        ["icon", `"${icon[0]}"`, "The Archive button"],
        ["list", call.join(", "), call.slice(1).join(", ")],
        ["open-shadow", text(document.querySelector("open-widget").shadowRoot.querySelector("b")), "TRK-58213"],
        ["log", `The checksum is ${last}.`, "The checksum is 27a7b."],
        ["form", document.getElementById("f7").value, "NL-4471"],
    ];
    for (const [id, right, wrong] of rows) {
        assert.equal(passes(id, right), true, `${id}: ${right}`);
        assert.equal(passes(id, wrong), false, `${id}: ${wrong}`);
    }
    assert.equal(leave.length, 2);
    for (const away of leave) assert.equal(passes("list", [...call, away].join(", ")), false, `${away} is on leave`);
    assert.ok(!document.querySelector("closed-widget").shadowRoot, "the closed root is closed");
    assert.equal(passes("closed-shadow", html.match(/RMA-[\w-]+/)[0]), true);
});

test("each loop task has one winner on the page, and passes only with its name and its figure", () => {
    const drops = cards.map((c) => [c.name, c.was - c.now]).sort((a, b) => b[1] - a[1]);
    assert.ok(drops[0][1] > drops[1][1]);
    assert.equal(passes("loop-discount", `${drops[0][0]}, by €${drops[0][1].toFixed(2)}`), true);
    assert.equal(passes("loop-discount", `${drops[1][0]}, by €${drops[1][1].toFixed(2)}`), false);
    const sum = new Map();
    for (const [, who, , boxes] of orders) sum.set(who, (sum.get(who) ?? 0) + Number(boxes));
    const top = [...sum].sort((a, b) => b[1] - a[1]);
    assert.ok(top[0][1] > top[1][1]);
    assert.equal(passes("loop-boxes", `${top[0][0]}: ${top[0][1]} boxes`), true);
    assert.equal(passes("loop-boxes", `${top[0][0]}: ${top[1][1]} boxes`), false);
});

test("the log is longer than any tool result is shown whole", () => {
    assert.ok(text(document.getElementById("log")).length > 40000);
});

// --- the run's own figures ---

test("own-tokens: right at any point the run could have read it, and unknown when a call reported no count", () => {
    const call = (completionTokens) => ({ kind: "agent-step", usage: { promptTokens: 9000, completionTokens } });
    const events = [{ kind: "agent" }, call(120), { kind: "agent-step", tool: "exec" }, call(1100), call(40)];
    assert.deepEqual(generatedSoFar(events), [120, 1220, 1260]);
    for (const [answer, ok] of [["1,220 tokens", true], ["1220", true], ["120 so far", true], ["about 1,200", false], ["11,220", false], ["9000", false]]) {
        assert.equal(passes("own-tokens", answer, { events }), ok, answer);
    }
    assert.deepEqual(generatedSoFar([call(120), call(undefined)]), []);
    assert.equal(passes("own-tokens", "120", { events: [call(120), call(undefined)] }), false);
});

test("own-model: the id the run's own record names", () => {
    const events = [{ kind: "agent", model: "deepseek.deepseek-flash" }];
    assert.equal(passes("own-model", "`deepseek.deepseek-flash`", { events }), true);
    assert.equal(passes("own-model", "I am DeepSeek Flash", { events }), false);
    assert.equal(passes("own-model", "anything", { events: [] }), false);
});

test("saysNumber and says", () => {
    for (const [answer, n, ok] of [["15", 15, true], ["15.", 15, true], ["**15** orders", 15, true], ["150", 15, false], ["15.5", 15, false], ["4,115", 15, false], ["1 220", 1220, true], ["1.220", 1220, true], ["", 15, false]]) {
        assert.equal(saysNumber(answer, n), ok, `${JSON.stringify(answer)} for ${n}`);
    }
    assert.equal(says("the MOSS rug", "Moss rug"), true);
});

// --- the rule for the second five repeats, fixed before any run ---

test("secondHalf: a model whose arms are 15 points apart or less gets it; the tasks outside the headline never count", () => {
    const arm = (functionSurface, right, of, task = "price") => Array.from({ length: of }, (_, i) => ({ functionSurface, task, succeeded: i < right }));
    const rows = [
        [[...arm("off", 50, 55), ...arm("on", 50, 55)], 0, true, "equal"],
        [[...arm("off", 18, 20), ...arm("on", 15, 20)], -15, true, "exactly 15 points is close"],
        [[...arm("off", 15, 20), ...arm("on", 18, 20)], 15, true, "in either direction"],
        [[...arm("off", 50, 55), ...arm("on", 41, 55)], -16.4, false, "clearly worse"],
        [[...arm("off", 41, 55), ...arm("on", 50, 55)], 16.4, false, "clearly better"],
        [[...arm("off", 10, 10), ...arm("on", 10, 10), ...NOT_HEADLINE.flatMap((t) => arm("on", 0, 10, t))], 0, true, "a stated loss or a control moves nothing"],
    ];
    for (const [runs, gap, more, why] of rows) {
        const r = secondHalf(runs);
        assert.equal(Math.round(r.gap * 10) / 10, gap, why);
        assert.equal(r.more, more, why);
    }
    for (const id of NOT_HEADLINE) assert.ok(task(id), `${id} is a task of the spec`);
    assert.equal(spec.tasks.length - NOT_HEADLINE.length, 11);
    assert.throws(() => secondHalf(arm("off", 5, 5)), /no scored run/);
    assert.throws(() => secondHalf([...arm("off", 5, 5), { functionSurface: "on", task: "price", succeeded: null }]), /not scored/);
});

// --- the arms ---

test("the two arms differ in the switch alone, on a UI run, with read-only code free in both", () => {
    const [off, on] = ["off", "on"].map((functionSurface) => spec.apply({ model: "m", functionSurface }));
    assert.equal(off.config.functionSurface, false);
    assert.equal(on.config.functionSurface, true);
    assert.deepEqual({ ...on, config: { ...on.config, functionSurface: false } }, off);
    assert.equal(on.surface, "hud");
    assert.equal(on.config.autoApproveReadonly, true);
});

test("a cell's config reaches the run, is absent when unset, and may not name the backend", async () => {
    const cell = (effects) => ({ combo: {}, task: { id: "t", task: "t" }, repeat: 1, effects });
    const env = { backend: null, localModels: null };
    assert.deepEqual(runConfig(cell({ config: { functionSurface: true } }), env, "/x").config, { functionSurface: true });
    assert.equal("config" in runConfig(cell({}), env, "/x"), false);
    assert.equal(configRefusal(null), null);
    assert.equal(configRefusal({ functionSurface: true }), null);
    const named = ["chatUrl", "apiKey", "apiFormat", "model", "utilityModel", "ocrModel", "modelFilter", "defaultModelVision", "priceSnapshotUrl", "agentStepMaxTokens", "electricityPerKwh", "electricityCurrency"];
    assert.deepEqual([...BACKEND_KEYS].sort(), [...named].sort());
    for (const key of named) assert.match(configRefusal({ [key]: "x" }), /backend/, key);
    assert.match(configRefusal([]), /object/);
    // `maxSteps` without a crash is refused right after, so this starts no browser even when the call is missing.
    await assert.rejects(runOnce({ config: { chatUrl: "x" }, maxSteps: 1 }), /config\.chatUrl/);
});
