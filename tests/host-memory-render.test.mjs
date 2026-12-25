"use strict";
// The host-memory lines as a reader sees them: the drilled-in band tip, the load span's tip and the System RAM track's
// legend, rendered under jsdom from the 2026-12-14 gpubox captures (tests/fixtures/hw/host-memory-*). The pure rows
// are tests/resource-host-memory.test.mjs; this file is what the components DO with them.
// docs/spec/RESOURCE_PANEL.md §3.5, §4.8, §4.11.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require_ = createRequire(import.meta.url);

let h, render, doc, root;
let M, B, C, BT, ET, DV, FEED, VF, CI;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    for (const k of ["window", "document", "Node", "HTMLElement", "Element", "SVGElement", "MutationObserver", "getComputedStyle"]) {
        if (!(k in globalThis) || k === "window" || k === "document") globalThis[k] = k === "window" ? dom.window : k === "document" ? dom.window.document : dom.window[k];
    }
    globalThis.requestAnimationFrame ??= (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame ??= (i) => clearTimeout(i);
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
    doc = dom.window.document;
    root = doc.getElementById("root");
    ({ h, render } = require_("preact"));
    M = await import("../src/resource/resource-model.ts");
    B = await import("../src/resource/resource-bands.ts");
    C = await import("../src/resource/resource-capacity.ts");
    BT = await import("../src/sidebar/resource/resource-tips.tsx");
    ET = await import("../src/sidebar/resource/event-tip.tsx");
    DV = await import("../src/sidebar/resource/resource-device-view.tsx");
    FEED = await import("../src/sidebar/resource/resource-feed.ts");
    VF = await import("../src/sidebar/resource/vram-focus.ts");
    CI = await import("../src/sidebar/resource/chart-interaction.ts");
});
beforeEach(() => { render(null, root); VF.kbFocus.value = null; VF.hoverModel.value = null; });

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/hw/host-memory-${n}-2026-12-14.json`, import.meta.url), "utf8"));
const PS_SPILL = fx("ps-row-e2b-spill-num-gpu-10");
const PS_OLD = fx("ps-row-e2b-spill-old-server");
const LC_SPILL = fx("load-complete-e2b-spill-num-gpu-10");
const GiB = 1024 ** 3;
const MODEL = PS_SPILL.model;

const capOf = (host) => C.parseInfo({ compute: {
    system_compute: { cpu_cores: 32, total_memory: host * GiB, free_memory: (host - (host > 64 ? 28 : 12)) * GiB },
    supported_gpus: [{ gpu_id: "0", name: "CUDA0", total_memory: 96 * GiB, free_memory: 90 * GiB, compute: "12.0", driver: "13.2", runner: "CUDA" }],
} });
const bandsOf = (row, host = 128) => B.hostBands({ t: 1, capacity: capOf(host), models: [M.residencyFrom(row)] });
const modelBand = (row, host) => bandsOf(row, host).find((b) => b.kind === "model");
const withSwap = (bytes) => { const r = structuredClone(PS_SPILL); r.host_memory.resident.swap = bytes; return r; };

/** The text of every `.rc-tip-line` / note row, in order. */
const lines = (el) => [...el.querySelectorAll(".rc-tip-line, .rc-tip-note")].map((e) => e.textContent.replace(/\s+/g, " ").trim());
const count = (arr, re) => arr.filter((t) => re.test(t)).length;

/** The band tip, drilled in (`deep`) or at its first depth, keyboard-anchored so no pointer is needed. */
function bandTip(band, depth) {
    VF.hoverModel.value = MODEL;
    VF.kbFocus.value = { model: MODEL, depth };
    const sample = { t: 1, capacity: capOf(128), models: [] };
    render(h(BT.BandTip, { bands: [band], frame: [band], history: [[band]], samples: [sample], ceiling: 128 * GiB, scope: "track:System RAM",
        label: "System RAM", hidden: new Set(), at: sample }), root);
    return root.querySelector(".rc-tip");
}

/** A load span as the feed builds it from a load.complete frame. */
function loadSpan(frame) {
    FEED.servingSince.value = {};
    FEED.machineEventFrom({ kind: "load.start", model: frame.model }, frame.at_ms - frame.duration_ms);
    return FEED.machineEventFrom(frame, frame.at_ms);
}
function eventTip(e) { render(h(ET.EventTipBody, { e }), root); return root; }

// --- the drilled-in band tip: one total, two columns, the runner outside them ---

test("deep band tip, new server: exactly one 'on the host' line, carrying the total", () => {
    const band = modelBand(PS_SPILL);
    const tip = bandTip(band, 1);
    assert.ok(tip, "the tip renders");
    const t = lines(tip);
    assert.equal(count(t, /^on the host /), 1, t.join(" | "));
    const total = M.formatBytes(B.hostColumnRows(band.host.split, band.host.memory).total);
    assert.ok(t.includes(`on the host ${total}`), `the total is ${total}`);
});

test("deep band tip, new server: two columns; the runner line sits outside both", () => {
    const band = modelBand(PS_SPILL);
    const tip = bandTip(band, 1);
    const cols = tip.querySelectorAll(".rc-host-col");
    assert.equal(cols.length, 2, "what the bytes are for, and how the kernel holds them");
    assert.ok(!tip.querySelector(".rc-host-cols.one"));
    const c = B.hostColumnRows(band.host.split, band.host.memory);
    assert.ok(c.runner);
    const runner = [...tip.querySelectorAll(".rc-tip-line")].find((e) => e.textContent === c.runner);
    assert.ok(runner, "the runner's line is drawn");
    assert.match(runner.textContent, /^runner process: /);
    assert.ok(![...cols].some((col) => col.contains(runner)), "outside both columns");
    assert.equal(count(lines(cols[1]), /^runner process/), 0);
    const pairs = (col) => [...col.querySelectorAll(".rc-tip-part")].map((e) => [e.querySelector(".rc-tip-plabel").textContent, e.querySelector(".rc-tip-pbytes").textContent]);
    assert.deepEqual(pairs(cols[0]), c.forRows.map((r) => [r.label, M.formatBytes(r.bytes)]), "column 1");
    assert.deepEqual(pairs(cols[1]), c.heldRows.map((r) => [r.label, M.formatBytes(r.bytes)]), "column 2");
    assert.ok(lines(cols[1]).includes(c.inRam), "the in-RAM note closes column 2");
});

test("deep band tip, old server: one column, the one total, and no 'did not report' line", () => {
    const band = modelBand(PS_OLD);
    assert.equal(band.host, undefined, "an old server's band carries no host breakdown");
    // An old server's band has no `host`, so the tip has nothing to put in columns: it says so, as before.
    const t = lines(bandTip(band, 1));
    assert.equal(count(t, /^on the host /), 0);
    assert.equal(count(t, /did not report/), 1, "the old server's band keeps today's line");
});

test("deep band tip: no 'did not report' line when band.host is set", () => {
    const t = lines(bandTip(modelBand(PS_SPILL), 1));
    assert.equal(count(t, /did not report/), 0, t.join(" | "));
});

test("deep band tip: a band with only the old single split draws one column", () => {
    // memory_host without host_memory, handed to the tip as a host breakdown: column 1 alone.
    const band = structuredClone(modelBand(PS_SPILL));
    delete band.host.memory;
    const tip = bandTip(band, 1);
    assert.equal(tip.querySelectorAll(".rc-host-col").length, 1);
    assert.ok(tip.querySelector(".rc-host-cols.one"), "marked as the one-column layout");
    const t = lines(tip);
    assert.equal(count(t, /^on the host /), 1);
    assert.equal(count(t, /runner process|not reported/), 0, "no second column's notes");
});

// --- the load span's tip: the same columns, opened with a rule ---

test("load tip, new server: exactly one 'on the host' line, two columns, runner outside them", () => {
    const e = loadSpan(LC_SPILL);
    assert.ok(e.measuredHost, "the span carries the host memory");
    const tip = eventTip(e);
    const t = lines(tip);
    assert.equal(count(t, /^on the host /), 1, t.join(" | "));
    const c = B.hostColumnRows(e.measuredHost.split, e.measuredHost.memory);
    assert.ok(t.includes(`on the host ${M.formatBytes(c.total)}`));
    const cols = tip.querySelectorAll(".rc-host-col");
    assert.equal(cols.length, 2);
    const runner = [...tip.querySelectorAll(".rc-tip-line")].find((x) => x.textContent === c.runner);
    assert.ok(runner && ![...cols].some((col) => col.contains(runner)), "runner process line outside column 2");
    assert.ok(tip.querySelector(".rc-tip-sec.sep"), "the load tip's section opens with a rule");
});

test("load tip, old server: one column", () => {
    const old = structuredClone(LC_SPILL);
    delete old.host_memory;
    const e = loadSpan(old);
    const tip = eventTip(e);
    assert.equal(tip.querySelectorAll(".rc-host-col").length, 1);
    assert.equal(count(lines(tip), /^on the host /), 1);
    assert.equal(count(lines(tip), /runner process/), 0);
});

test("load tip: a span with no measuredHost draws no host section", () => {
    const e = { ...loadSpan(LC_SPILL) };
    delete e.measuredHost;
    const tip = eventTip(e);
    assert.equal(count(lines(tip), /^on the host /), 0);
    assert.equal(tip.querySelectorAll(".rc-host-col").length, 0);
});

// --- the shallow band tip: the reservation lines ---

test("shallow band tip: shows hostReservationLines, and not the host columns", () => {
    const band = modelBand(PS_SPILL);
    const want = B.hostReservationLines(band);
    assert.ok(want.length);
    const tip = bandTip(band, 0);
    const t = lines(tip);
    for (const l of want) assert.equal(count(t, new RegExp(`^${l.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)), 1, l.text);
    assert.equal(count(t, /^on the host /), 0, "the columns are the drilled-in view");
});

test("shallow band tip: swap is a warning row only when above zero; an old server has no reservation rows", () => {
    const swapped = lines(bandTip(modelBand(withSwap(412 * 1024 ** 2)), 0));
    assert.equal(count(swapped, /^runner swapped /), 1);
    assert.ok(swapped.includes(`runner swapped ${M.formatBytes(412 * 1024 ** 2)}`));
    assert.ok(bandTip(modelBand(withSwap(412 * 1024 ** 2)), 0).querySelector(".rc-tip-warn"));
    assert.equal(count(lines(bandTip(modelBand(PS_SPILL), 0)), /swapped/), 0);
    assert.equal(count(lines(bandTip(modelBand(PS_OLD), 0)), /mapped,|swapped/), 0);
});

// --- the System RAM track's legend ---

/** The DeviceView for one capture, thirty samples with the model resident in the last twenty. */
function track(row, host = 128) {
    const cap = capOf(host);
    const t0 = Date.now() - 60_000;
    const samples = Array.from({ length: 30 }, (_, i) => ({ t: t0 + i * 2000, capacity: cap, models: i < 10 ? [] : [M.residencyFrom(row)] }));
    CI.live.axis = { from: samples[0].t, to: samples.at(-1).t };
    render(h(DV.DeviceView, { label: "System RAM", samples, bandsOf: B.hostBands, ceiling: host * GiB, ceilingNote: "The host's total memory.", hidden: new Set() }), root);
    return root.querySelector(".rc-legend");
}
const squash = (s) => s.replace(/\s+/g, " ").trim();
/** The reservation entries as SEEN: each one's text without its hover text. */
const keys = (legend) => [...legend.querySelectorAll(".rc-key-resv")].map((e) => {
    const seen = e.cloneNode(true);
    seen.querySelector(".tt-pop")?.remove();
    return squash(seen.textContent);
});
/** The hover texts of the model entries. */
const tips = (legend) => [...legend.querySelectorAll(".rc-key-resv-head .tt-pop")].map((e) => squash(e.textContent));

test("legend, spill capture: the head line is '<model> <pinned+allocated> in use', never with mapped added", () => {
    const band = modelBand(PS_SPILL);
    const hm = PS_SPILL.host_memory;
    const inUse = M.formatBytes(hm.pinned + hm.allocated);
    const k = keys(track(PS_SPILL));
    assert.equal(k[0], `${MODEL} ${inUse} in use`);
    assert.equal(band.bytes, hm.pinned + hm.allocated);
    assert.notEqual(inUse, M.formatBytes(hm.pinned + hm.allocated + hm.mapped), "the wrong figure differs, so the assertion can tell");
    assert.equal(k.filter((x) => /in use$/.test(x)).length, 1);
});

test("legend, spill capture: the mapped line carries the true mapped and in-RAM figures", () => {
    const hm = PS_SPILL.host_memory;
    const legend = track(PS_SPILL);
    assert.deepEqual(tips(legend), [`+ ${M.formatBytes(hm.mapped)} mapped, ${M.formatBytes(hm.resident.mapped)} in RAM. ${B.MAPPED_NOTE}`]);
    assert.equal(keys(legend).filter((x) => /mapped/.test(x)).length, 0, "no longer a line of the legend");
    const head = legend.querySelector(".rc-key-resv-head");
    assert.ok(head.classList.contains("tt"), "the tip layer opens it, by hover or a tap");
    assert.equal(head.getAttribute("tabindex"), "0", "and the keyboard reaches it");
});

test("legend: a touch tap on the model's entry opens the mapped figures", async () => {
    const { installTooltipLayer } = await import("../src/sidebar/tooltip-layer.ts");
    const head = track(PS_SPILL).querySelector(".rc-key-resv-head");
    const stop = installTooltipLayer(doc, doc);
    try {
        const ev = new doc.defaultView.Event("pointerdown", { bubbles: true });
        Object.defineProperty(ev, "pointerType", { value: "touch" });
        head.dispatchEvent(ev);
        const layer = doc.querySelector(".tt-layer");
        assert.equal(layer.hidden, false);
        assert.ok(squash(layer.textContent).includes(`+ ${M.formatBytes(PS_SPILL.host_memory.mapped)} mapped`), layer.textContent);
    } finally { stop(); }
});

test("legend, a reservation over the room left (16 GiB box): the mapped line is the true mapped, not the clamp", () => {
    const hm = PS_SPILL.host_memory;
    const room = 16 * GiB - 12 * GiB;   // free on the small box
    assert.ok(hm.mapped > room - (hm.pinned + hm.allocated), "the reservation overflows the track, which clamps its drawing");
    const legend = track(PS_SPILL, 16), k = keys(legend), t = tips(legend);
    assert.equal(k[0], `${MODEL} ${M.formatBytes(hm.pinned + hm.allocated)} in use`);
    assert.ok(t[0].startsWith(`+ ${M.formatBytes(hm.mapped)} mapped, ${M.formatBytes(hm.resident.mapped)} in RAM. `), t.join(" | "));
    assert.equal(t.filter((x) => /mapped,/.test(x)).length, 1);
    assert.equal(k.filter((x) => /mapped,/.test(x)).length, 0);
});

test("legend: 'runner swapped' only when swap is above zero", () => {
    const swap = 412 * 1024 ** 2;
    const withIt = track(withSwap(swap));
    assert.deepEqual(keys(withIt).filter((x) => /swapped/.test(x)), [`runner swapped ${M.formatBytes(swap)}`]);
    assert.ok(withIt.querySelector(".rc-key-resv-sub.warn"), "drawn as a warning");
    assert.deepEqual(keys(track(PS_SPILL)).filter((x) => /swapped/.test(x)), [], "swap zero: no row");
});

test("legend, old server: no reservation lines and no model head line", () => {
    const legend = track(PS_OLD);
    assert.deepEqual(keys(legend), []);
    assert.equal(legend.querySelectorAll(".rc-key-resv").length, 0);
    assert.doesNotMatch(legend.textContent, /mapped/);
    assert.ok(legend.querySelector(".rc-key"), "the other and free keys are still drawn");
});

// --- the whole-pool tip: the holders are listed only where the process list is partial ---

test("plot tip: a card with a partial process list names its \"other\" among the holders; a plain residual lists none", () => {
    const GB = 1024 ** 3;
    const holders = (scope) => {
        render(null, root);
        const capacity = C.parseInfo({ compute: { system_compute: { total_memory: 128 * GiB, free_memory: 100 * GiB },
            supported_gpus: [{ gpu_id: "0", name: "CUDA0", runner: "CUDA", total_memory: 96 * GiB, free_memory: 90 * GiB, ...(scope ? { processes_scope: scope } : {}) }] } });
        const at = { t: 1, capacity, models: [] };
        CI.hoverAt.value = { x: 10, y: 10, w: 400, surface: "track:CUDA0" };
        render(h(BT.PlotTip, { at, bands: B.deviceBands(at, "0"), ceiling: 96 * GB, label: "CUDA0", hidden: new Set(), scope: "track:CUDA0" }), root);
        assert.ok(root.querySelector(".rc-tip-pool"), "the tip renders");
        return [...root.querySelectorAll(".rc-tip-consumer")].map((e) => e.textContent.trim());
    };
    try {
        assert.deepEqual(holders("pid_namespace"), [`other ${M.formatBytes(6 * GiB)}`]);
        assert.deepEqual(holders(undefined), []);
    } finally { CI.hoverAt.value = null; }
});
