// Reaching the Python bench's kept variables before any run in this panel session: the output pane (and so its
// `variables` tab) is drawn when something is kept even with no result, and absent when nothing is kept.
import test from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><div id=root></div>", { pretendToBeVisual: true });
for (const k of ["window", "document", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent", "CustomEvent", "ResizeObserver", "MutationObserver", "getComputedStyle"]) {
    if (dom.window[k] !== undefined) try { globalThis[k] = dom.window[k]; } catch { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true }); }
}
globalThis.chrome = { runtime: { sendMessage() {}, lastError: undefined, onMessage: { addListener() {}, removeListener() {} } }, storage: { local: { get: async () => ({}), set() {} }, onChanged: { addListener() {} } } };
const store = await import("../src/sidebar/store.ts");
const { PythonBench } = await import("../src/sidebar/vram-bench.tsx");
import { createRequire } from "node:module";
const { render, h } = createRequire(import.meta.url)("preact");

// --- the pane before the first run ---

const draw = async () => {
    const root = dom.window.document.getElementById("root");
    render(null, root);
    render(h(PythonBench, {}), root);
    await new Promise((r) => setTimeout(r, 30));
    return root;
};

test("no run yet and nothing kept: no output pane, as before", async () => {
    store.benchResult.value = null; store.benchKept.value = null; store.benchRunning.value = false;
    const root = await draw();
    sameNode(root.querySelector(".bench-outpane"), null);
});

test("no run yet but variables kept: the pane shows, on the variables tab, with them listed and Reset enabled", async () => {
    store.benchResult.value = null; store.benchRunning.value = false;
    store.benchKept.value = { id: "a", vars: [{ name: "i", type: "int" }, { name: "time", type: "module" }] };
    const root = await draw();
    assert.ok(root.querySelector(".bench-outpane"), "the pane is drawn");
    assert.deepEqual([...root.querySelectorAll(".bench-tab")].map((b) => b.textContent), ["variables"]);
    assert.equal(root.querySelector(".bench-tab.on").textContent, "variables", "selected");
    assert.deepEqual([...root.querySelectorAll(".bench-env-list li")].map((li) => li.textContent), ["iint", "timemodule"]);
    assert.equal(root.querySelector(".bench-env-reset").disabled, false, "variables listed, so Reset is enabled");
});

// --- the value beside the name and type ---

test("a kept variable's value is drawn beside its name and type", async () => {
    store.benchResult.value = null; store.benchRunning.value = false;
    store.benchKept.value = { id: "a", vars: [{ name: "n", type: "int", repr: "7" }, { name: "m", type: "Mine" }] };
    const root = await draw();
    const rows = [...root.querySelectorAll(".bench-env-list li")];
    assert.deepEqual(rows.map((li) => li.querySelector("code").textContent), ["n", "m"]);
    assert.equal(rows[0].querySelector(".bench-env-val")?.textContent, "7");
    assert.equal(rows[0].querySelector(".bench-env-pv").textContent, "int");
    sameNode(rows[1].querySelector(".bench-env-val"), null, "a variable with no value (its own class) shows the type alone");
});

test("a value that is markup is drawn as text and makes no element", async () => {
    store.benchResult.value = null; store.benchRunning.value = false;
    const hostile = ["<b>x</b>", "<img src=x onerror=alert(1)>"];
    store.benchKept.value = { id: "a", vars: hostile.map((repr, i) => ({ name: `v${i}`, type: "str", repr })) };
    const root = await draw();
    const vals = [...root.querySelectorAll(".bench-env-val")];
    assert.deepEqual(vals.map((v) => v.textContent), hostile);
    sameNode(root.querySelector(".bench-env-list b, .bench-env-list img"), null);
    assert.equal(root.querySelectorAll(".bench-env-list li *").length, 3 * 2, "only our own code, value and type per row");
});
