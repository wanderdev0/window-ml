// The stacked area (src/sidebar/resource/resource-area.tsx) drawn from a THINNED run: its edges are cached per drawing
// so a hover reuses them, and the snapped marks read the sample under the crosshair, which the thinning may have left
// out of the frames drawn.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require_ = createRequire(import.meta.url);

let h, render, A, doc;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.HTMLElement = dom.window.HTMLElement;
    doc = dom.window.document;
    ({ h, render } = require_("preact"));
    A = await import("../src/sidebar/resource/resource-area.tsx");
});

const GB = 1024 ** 3;
const band = (model, bytes) => ({ key: model, label: model, kind: "model", model, bytes });
const free = (bytes) => ({ key: "free", label: "free", kind: "free", bytes });
const show = (props) => { const host = doc.getElementById("root"); render(h(A.StackedArea, { ceiling: 100 * GB, hidden: new Set(), scope: "t", ...props }), host); return host; };
const pts = (host) => [...host.querySelectorAll("polygon.rc-band")].map((p) => p.getAttribute("points"));

// --- the marks on a thinned run ---

test("the snapped marks read the sample under the crosshair, though the thinned frames drawn do not hold it", () => {
    // Three frames drawn (the thinning kept the ends and one between); the snapped sample sits between them, with a
    // model holding 50 GiB that no drawn frame shows.
    const frames = [[band("a", 10 * GB), free(90 * GB)], [band("a", 10 * GB), free(90 * GB)], [band("a", 10 * GB), free(90 * GB)]];
    const host = show({ frames, times: [0, 500, 1000], snap: { bands: [band("a", 50 * GB), free(50 * GB)], t: 250 } });
    const dot = host.querySelector(".rc-snapdot");
    assert.ok(dot, "a mark is drawn");
    assert.equal(parseFloat(dot.style.left), 25, "at the snapped sample's own time");
    assert.equal(parseFloat(dot.style.top), 50, "at its own top (50 of 100 GiB), not a drawn frame's (10)");
});

// --- the edge cache ---

test("hiding a model redraws the stack from the same frames: the cached edges are keyed on what is hidden", () => {
    const frames = [[band("a", 10 * GB), band("b", 20 * GB), free(70 * GB)], [band("a", 10 * GB), band("b", 20 * GB), free(70 * GB)]];
    const times = [0, 1000];
    const all = pts(show({ frames, times }));
    const hid = pts(show({ frames, times, hidden: new Set(["a"]) }));
    assert.notDeepEqual(hid, all, "b drops to the floor when a is hidden");
    assert.deepEqual(pts(show({ frames, times })), all, "and comes back when it is shown");
});

// A cached edge reversed IN PLACE to draw the band above's floor came back reversed on the next render: the band was
// drawn from its far end, so the hover render that only moved the pointer turned it into a bow-tie.
test("new frames draw new edges, and the same frames re-rendered draw the same ones", () => {
    const times = [0, 1000];
    const one = [[band("a", 10 * GB), free(90 * GB)], [band("a", 10 * GB), free(90 * GB)]];
    const two = [[band("a", 40 * GB), free(60 * GB)], [band("a", 40 * GB), free(60 * GB)]];
    const first = pts(show({ frames: one, times }));
    const again = pts(show({ frames: one, times, snap: { bands: one[0], t: 0 } }));
    assert.deepEqual(again, first, "a hover render reuses them");
    assert.notDeepEqual(pts(show({ frames: two, times })), first, "a new drawing does not");
});

// --- the host reservation on the System RAM track ---

test("a new server's host band draws a reservation outside the stack; an old server's draws none", async () => {
    const M = await import("../src/resource/resource-model.ts");
    const B = await import("../src/resource/resource-bands.ts");
    const C = await import("../src/resource/resource-capacity.ts");
    const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/hw/host-memory-${n}-2026-12-14.json`, import.meta.url), "utf8"));
    const cap = C.parseInfo({ compute: {
        system_compute: { cpu_cores: 32, total_memory: 128 * GB, free_memory: 100 * GB },
        supported_gpus: [{ gpu_id: "0", name: "CUDA0", total_memory: 96 * GB, free_memory: 90 * GB, compute: "12.0", driver: "13.2", runner: "CUDA" }],
    } });
    const draw = (row) => {
        const frames = [0, 1, 2].map((t) => B.hostBands({ t, capacity: cap, models: [M.residencyFrom(row)] }));
        return show({ frames, times: [0, 1, 2], ceiling: 128 * GB });
    };
    const fresh = draw(fx("ps-row-e2b-spill-num-gpu-10"));
    assert.equal(fresh.querySelectorAll(".rc-resv").length, 1);
    assert.equal(fresh.querySelectorAll("polygon.rc-resv-fill").length, 1, "filled to what is in RAM");
    assert.equal(fresh.querySelectorAll("polygon.rc-resv-line").length, 1);
    assert.equal(fresh.querySelectorAll(".rc-resv").length, fresh.querySelectorAll("svg.rc-area > .rc-resv").length, "a sibling of the bands, not inside them");
    const old = draw(fx("ps-row-e2b-spill-old-server"));
    assert.equal(old.querySelectorAll(".rc-resv").length, 0);
});

test("a reservation with no resident figure is the outline alone", async () => {
    const M = await import("../src/resource/resource-model.ts");
    const B = await import("../src/resource/resource-bands.ts");
    const C = await import("../src/resource/resource-capacity.ts");
    const row = JSON.parse(readFileSync(new URL("./fixtures/hw/host-memory-ps-row-e2b-spill-num-gpu-10-2026-12-14.json", import.meta.url), "utf8"));
    delete row.host_memory.resident;
    const cap = C.parseInfo({ compute: {
        system_compute: { cpu_cores: 32, total_memory: 128 * GB, free_memory: 100 * GB },
        supported_gpus: [{ gpu_id: "0", name: "CUDA0", total_memory: 96 * GB, free_memory: 90 * GB, compute: "12.0", driver: "13.2", runner: "CUDA" }],
    } });
    const frames = [0, 1].map((t) => B.hostBands({ t, capacity: cap, models: [M.residencyFrom(row)] }));
    const host = show({ frames, times: [0, 1], ceiling: 128 * GB });
    assert.equal(host.querySelectorAll("polygon.rc-resv-line").length, 1);
    assert.equal(host.querySelectorAll("polygon.rc-resv-fill").length, 0);
});

test("the fill to resident.mapped is its share of the outline's height, and a reservation over the room left clamps at the top", async () => {
    const M = await import("../src/resource/resource-model.ts");
    const B = await import("../src/resource/resource-bands.ts");
    const C = await import("../src/resource/resource-capacity.ts");
    const row = JSON.parse(readFileSync(new URL("./fixtures/hw/host-memory-ps-row-e2b-spill-num-gpu-10-2026-12-14.json", import.meta.url), "utf8"));
    const GiB = 1024 ** 3;
    const capOf = (total, free) => C.parseInfo({ compute: {
        system_compute: { cpu_cores: 32, total_memory: total, free_memory: free },
        supported_gpus: [{ gpu_id: "0", name: "CUDA0", total_memory: 96 * GiB, free_memory: 90 * GiB, compute: "12.0", driver: "13.2", runner: "CUDA" }],
    } });
    /** The vertical extent of a polygon's points, in the svg's own units. */
    const span = (poly) => { const ys = poly.getAttribute("points").trim().split(/\s+/).map((p) => +p.split(",")[1]); return { lo: Math.min(...ys), hi: Math.max(...ys) }; };
    const draw = (total, free) => {
        const frames = [0, 1, 2].map((t) => B.hostBands({ t, capacity: capOf(total, free), models: [M.residencyFrom(row)] }));
        return show({ frames, times: [0, 1, 2], ceiling: total });
    };
    // Room enough (128 GiB, 100 free): the fill is resident.mapped / mapped of the outline, 1.36 of 5.40 GiB.
    const big = draw(128 * GiB, 100 * GiB);
    const line = span(big.querySelector("polygon.rc-resv-line")), fill = span(big.querySelector("polygon.rc-resv-fill"));
    assert.equal(fill.hi, line.hi, "both start at the top of 'used'");
    const want = row.host_memory.resident.mapped / row.host_memory.mapped;
    assert.ok(Math.abs((fill.hi - fill.lo) / (line.hi - line.lo) - want) < 0.03, `fill share ${(fill.hi - fill.lo) / (line.hi - line.lo)} ≈ ${want}`);
    // No room (16 GiB, 4 free; 5.40 GiB mapped): the outline stops at the track's top, the fill is untouched.
    const small = draw(16 * GiB, 4 * GiB);
    assert.equal(span(small.querySelector("polygon.rc-resv-line")).lo, 0, "clamped at the top, not drawn off it");
    assert.ok(span(small.querySelector("polygon.rc-resv-fill")).lo > 0, "1.36 GiB fits under the ceiling");
    const s = B.reservationSeries([B.hostBands({ t: 0, capacity: capOf(16 * GiB, 4 * GiB), models: [M.residencyFrom(row)] })], new Set(), 16 * GiB)[0];
    assert.equal(s.top[0], 16 * GiB, "the series is clamped to the ceiling");
    assert.deepEqual(B.hostReservationLines(B.hostBands({ t: 0, capacity: capOf(16 * GiB, 4 * GiB), models: [M.residencyFrom(row)] }).find((b) => b.kind === "model")),
        [{ text: "+ 5.40 GiB mapped, 1.36 GiB in RAM" }], "the legend keeps the true figure");
});
