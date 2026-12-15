"use strict";
// The System RAM track on a DISCRETE box against a server that sends `host_memory` (patched Ollama `4bd463a6`):
// which bytes are a model's band, what is drawn outside the stack, and that an old server's row draws as before.
// docs/spec/RESOURCE_PANEL.md §2.5 (the version table), §2.6 (these captures), §3.5 (the rule), §4.11 (the track).
// The fixtures are the four live captures from gpubox, verbatim, plus the spill row with `host_memory` deleted.
import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
const M = await import("../src/resource/resource-model.ts");
const B = await import("../src/resource/resource-bands.ts");
const C = await import("../src/resource/resource-capacity.ts");
const R = await import("../src/resource/residency.ts");
const E = await import("../src/resource/resource-events.ts");
const { machineEventFrom, servingSince } = await import("../src/sidebar/resource/resource-feed.ts");

const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures/hw/host-memory-${name}-2026-12-14.json`, import.meta.url), "utf8"));
const PS_FULL = fx("ps-row-e2b-full-offload");
const PS_SPILL = fx("ps-row-e2b-spill-num-gpu-10");
const PS_OLD = fx("ps-row-e2b-spill-old-server");
const LC_FULL = fx("load-complete-e2b-full-offload");
const LC_SPILL = fx("load-complete-e2b-spill-num-gpu-10");
const CAPTURES = { "ps full": PS_FULL, "ps spill": PS_SPILL, "load.complete full": LC_FULL, "load.complete spill": LC_SPILL };

const GiB = 1024 ** 3;
// One discrete card plus host RAM: the box these were captured on, reduced to one card. The host figures are
// round so "used" is known exactly: 128 GiB total, 100 GiB available, 28 GiB used.
const DISCRETE = C.parseInfo({ compute: {
    system_compute: { cpu_cores: 32, total_memory: 128 * GiB, free_memory: 100 * GiB },
    supported_gpus: [{ gpu_id: "0", name: "CUDA0", total_memory: 96 * GiB, free_memory: 90 * GiB, compute: "12.0", driver: "13.2", runner: "CUDA" }],
} });
const UNIFIED = C.parseInfo({ compute: {
    system_compute: { cpu_cores: 10, total_memory: 16 * GiB, free_memory: 8 * GiB },
    supported_gpus: [{ gpu_id: "0", name: "Metal", total_memory: 12 * GiB, free_memory: 6 * GiB, runner: "Metal", integrated: true }],
} });

/** Both paths a row reaches the chart by: the raw parse (`residencyFrom`) and the relay (`loadedFrom` → `residencyOf`). */
const viaBoth = (row) => ({ raw: M.residencyFrom(row), relay: R.residencyOf(E.loadedFrom([row])[0]) });
const modelBand = (cap, row) => B.hostBands({ t: 1, capacity: cap, models: [M.residencyFrom(row)] }).find((b) => b.kind === "model");
const strip = (row, ...keys) => { const r = structuredClone(row); for (const k of keys) delete r[k]; return r; };
const hostTotal = (mh) => mh.weights + mh.kv_cache + mh.compute + mh.output;

// --- the captures themselves: the server's invariant, held on every one ---

test("captures: mapped + pinned + allocated equals memory_host's total, to the byte, on all four", () => {
    for (const [name, c] of Object.entries(CAPTURES)) {
        const rows = c.kind === "load.complete" ? [c, c.ps.models[0]] : [c];
        for (const r of rows) {
            const h = r.host_memory;
            assert.equal(h.mapped + h.pinned + h.allocated, hostTotal(r.memory_host), name);
            const parsed = M.hostMemoryFrom(h);
            assert.equal(parsed.mapped + parsed.pinned + parsed.allocated, hostTotal(r.memory_host), `${name}, parsed`);
        }
    }
});

test("captures: on the spill, memory_host's total is size - size_vram; on the full offload it is not", () => {
    assert.equal(hostTotal(PS_SPILL.memory_host), PS_SPILL.size - PS_SPILL.size_vram);
    assert.equal(PS_FULL.size, PS_FULL.size_vram, "fully offloaded");
    assert.ok(hostTotal(PS_FULL.memory_host) > 0, "and memory_host still large: the new meaning");
});

// --- the version test (§2.5): host_memory's presence, never resident ---

test("version table: new, old and neither, by both paths a row arrives", () => {
    for (const [name, row] of [["spill", PS_SPILL], ["full", PS_FULL]]) {
        for (const [via, m] of Object.entries(viaBoth(row))) {
            assert.ok(m.hostMemory, `${name} via ${via}: new server, host_memory parsed`);
            assert.ok(m.memoryHost, `${name} via ${via}: memory_host kept`);
            assert.equal(M.hostHeldBytes(m), row.host_memory.pinned + row.host_memory.allocated, `${name} via ${via}`);
        }
    }
    for (const [via, m] of Object.entries(viaBoth(PS_OLD))) {
        assert.equal(m.hostMemory, undefined, `old via ${via}`);
        assert.ok(m.memoryHost, `old via ${via}: memory_host alone`);
        assert.equal(M.hostHeldBytes(m), PS_OLD.size - PS_OLD.size_vram, `old via ${via}: size - size_vram`);
    }
    for (const [name, row] of [["spill", PS_SPILL], ["full", PS_FULL]]) {
        const neither = strip(row, "memory_host", "host_memory");
        for (const [via, m] of Object.entries(viaBoth(neither))) {
            assert.equal(m.hostMemory, undefined, `neither ${name} via ${via}`);
            assert.equal(M.hostHeldBytes(m), neither.size - neither.size_vram, `neither ${name} via ${via}: today's rule`);
        }
    }
});

test("version test: resident is never it — a row without resident is still a new server's", () => {
    const row = structuredClone(PS_SPILL);
    delete row.host_memory.resident;
    const m = M.residencyFrom(row);
    assert.ok(m.hostMemory, "new server");
    assert.equal(m.hostMemory.resident, undefined, "resident absent stays absent");
    assert.equal(M.hostHeldBytes(m), 1892595793);
});

test("hostMemoryFrom: a group missing from host_memory cannot say what is in 'used', so the row reads as old", () => {
    for (const k of ["mapped", "pinned", "allocated"]) {
        const h = structuredClone(PS_SPILL.host_memory);
        delete h[k];
        assert.equal(M.hostMemoryFrom(h), null, k);
    }
    assert.equal(M.hostMemoryFrom(null), null);
    assert.equal(M.hostMemoryFrom("x"), null);
    assert.deepEqual(M.hostMemoryFrom({ mapped: 0, pinned: 0, allocated: 0 }), { mapped: 0, pinned: 0, allocated: 0 },
        "zero is a figure: the fields are `optional`, written whenever reported");
    const r = M.hostMemoryFrom({ mapped: 1, pinned: 2, allocated: 3, resident: { mapped: 1 } });
    assert.deepEqual(r.resident, { mapped: 1 }, "a resident counter not reported is absent, not zero");
});

// --- the band (§3.5): pinned + allocated, never mapped ---

test("band: the spill capture's band is 1892595793 bytes, not 7691409800", () => {
    const b = modelBand(DISCRETE, PS_SPILL);
    assert.equal(b.bytes, 1892595793);
    assert.notEqual(b.bytes, PS_SPILL.size - PS_SPILL.size_vram);
    assert.equal(PS_SPILL.size - PS_SPILL.size_vram, 7691409800, "the figure today's rule would draw");
});

test("band: the full-offload capture's band is 679624048 bytes, not 0", () => {
    const b = modelBand(DISCRETE, PS_FULL);
    assert.ok(b, "a fully offloaded model now has a host band at all");
    assert.equal(b.bytes, 679624048);
});

test("band: the load.complete frames' own rows draw the same band as the ps captures", () => {
    assert.equal(modelBand(DISCRETE, LC_SPILL.ps.models[0]).bytes, 1892595793);
    assert.equal(modelBand(DISCRETE, LC_FULL.ps.models[0]).bytes, 679624048);
    assert.deepEqual(M.hostMemoryFrom(LC_SPILL.host_memory), M.hostMemoryFrom(LC_SPILL.ps.models[0].host_memory),
        "the frame's top-level host_memory and its embedded row agree");
});

test("band: mapped is outside the stack — the residual is 'used' minus the band, and the header is unchanged", () => {
    const bands = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_SPILL)] });
    const used = 28 * GiB;
    assert.equal(bands.find((b) => b.key === "other").bytes, used - 1892595793);
    assert.equal(bands.find((b) => b.key === "free").bytes, 100 * GiB);
    const stacked = bands.filter((b) => b.kind !== "free").reduce((a, b) => a + b.bytes, 0);
    assert.equal(stacked, used, "model bands + unattributed = used: mapped adds nothing to it");
});

test("band: carries both host breakdowns for the tip, and no VRAM parts", () => {
    const b = modelBand(DISCRETE, PS_SPILL);
    assert.equal(b.parts, undefined, "the VRAM split describes the card, not this band");
    assert.equal(b.host.memory.pinned + b.host.memory.allocated, b.bytes);
    assert.equal(b.host.split.weights, PS_SPILL.memory_host.weights);
});

// --- the reservation and the warning (§4.11) ---

test("reservation: mapped tall, filled to resident.mapped, stacked from the top of 'used'", () => {
    const bands = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_SPILL)] });
    const r = B.hostReservation(bands.find((b) => b.kind === "model"));
    assert.deepEqual(r, { model: "gemma4:e2b", mapped: 5798814007, inRam: 1464455168, swap: null });
    assert.deepEqual(B.reservationStack(bands), [{ model: "gemma4:e2b", floor: 28 * GiB, fill: 28 * GiB + 1464455168, top: 28 * GiB + 5798814007 }]);
    assert.deepEqual(B.reservationStack(bands, new Set(["gemma4:e2b"])), [], "a hidden model reserves nothing");
    assert.deepEqual(B.hostReservationLines(bands.find((b) => b.kind === "model")), [{ text: "+ 5.40 GiB mapped, 1.36 GiB in RAM" }]);
});

test("reservation: resident absent draws the outline and says 'not reported', never zero", () => {
    const row = structuredClone(PS_SPILL);
    delete row.host_memory.resident;
    const b = modelBand(DISCRETE, row);
    assert.equal(B.hostReservation(b).inRam, null);
    assert.equal(B.reservationStack([b])[0].fill, null, "no fill, not a zero fill");
    assert.deepEqual(B.hostReservationLines(b), [{ text: "+ 5.40 GiB mapped, in RAM: not reported" }]);
    assert.doesNotMatch(B.hostReservationLines(b)[0].text, /\b0 B\b/);
});

test("reservation: resident.mapped above mapped (sampled apart) fills to mapped, never past the outline", () => {
    const row = structuredClone(PS_SPILL);
    row.host_memory.resident.mapped = row.host_memory.mapped + 64 * 1024 ** 2;
    const b = modelBand(DISCRETE, row);
    assert.equal(B.hostReservation(b).inRam, row.host_memory.mapped);
    const [s] = B.reservationStack([b]);
    assert.equal(s.fill, s.top);
    assert.deepEqual(B.hostReservationLines(b), [{ text: `+ ${M.formatBytes(row.host_memory.mapped)} mapped, ${M.formatBytes(row.host_memory.mapped)} in RAM` }]);
});

test("swap: zero draws nothing; above zero is the runner's warning", () => {
    for (const row of [PS_FULL, PS_SPILL]) {
        assert.equal(row.host_memory.resident.swap, 0, "both captures report zero");
        const b = modelBand(DISCRETE, row);
        assert.equal(B.hostReservation(b).swap, null);
        assert.ok(B.hostReservationLines(b).every((l) => !l.warn && !/swap/.test(l.text)));
    }
    const row = structuredClone(PS_SPILL);
    row.host_memory.resident.swap = 412 * 1024 ** 2;
    const lines = B.hostReservationLines(modelBand(DISCRETE, row));
    assert.deepEqual(lines.at(-1), { text: "runner swapped 412.0 MiB", warn: true });
    assert.equal(modelBand(DISCRETE, row).bytes, 1892595793, "swap never moves the band");
});

test("anon and shmem are never the model's own figure", () => {
    const b = modelBand(DISCRETE, PS_SPILL);
    const { anon, shmem } = PS_SPILL.host_memory.resident;
    assert.ok(![anon, shmem, anon + shmem].includes(b.bytes));
    assert.ok(B.hostReservationLines(b).every((l) => !l.text.includes(M.formatBytes(anon)) && !l.text.includes(M.formatBytes(shmem))));
});

// --- the upgrade: an old server's row draws exactly what main drew ---

test("old server: memory_host without host_memory draws size - size_vram, no reservation, no warning", () => {
    const sample = { t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_OLD)] };
    // Literal, as main (4a2b5e97) builds it: the band, its residual and free, with no `host` and no `parts`.
    assert.deepEqual(B.hostBands(sample), [
        { key: "m:gemma4:e2b", label: "gemma4:e2b", bytes: 7691409800, kind: "model", model: "gemma4:e2b" },
        { key: "other", label: B.OTHER_BAND_LABEL, bytes: 28 * GiB - 7691409800, kind: "other", note: B.HOST_RAM_NOTE },
        { key: "free", label: "free", bytes: 100 * GiB, kind: "free" },
    ]);
    assert.deepEqual(B.reservationStack(B.hostBands(sample)), []);
    assert.deepEqual(B.hostReservationLines(B.hostBands(sample)[0]), []);
});

test("old server, full offload: no memory_host and no host band, as before", () => {
    const sample = { t: 1, capacity: DISCRETE, models: [M.residencyFrom(strip(PS_FULL, "memory_host", "host_memory"))] };
    assert.equal(B.hostBands(sample).find((b) => b.kind === "model"), undefined);
});

// --- unified memory: no change (§3.5) ---

test("unified memory: host_memory changes nothing — the whole footprint, no reservation", () => {
    for (const row of [PS_FULL, PS_SPILL]) {
        const b = modelBand(UNIFIED, row);
        assert.equal(b.bytes, row.size, "vram + ram, today's unified rule");
        assert.equal(b.host, undefined);
        assert.equal(B.hostReservation(b), null);
    }
});

// --- the tip: two breakdowns of one total (§4.8), on the row and on the load ---

test("tip rows: the spill capture's two columns sum to one total", () => {
    const m = M.residencyFrom(PS_SPILL);
    const c = B.hostColumnRows(m.memoryHost, m.hostMemory);
    assert.equal(c.total, 7691409800);
    assert.equal(c.forRows.reduce((n, r) => n + r.bytes, 0), c.total, "what the bytes are for");
    assert.equal(c.heldRows.reduce((n, r) => n + r.bytes, 0), c.total, "how the kernel holds them");
    assert.deepEqual(c.heldRows.map((r) => r.key), ["mapped", "pinned", "allocated"]);
    assert.equal(c.inRam, "1.36 GiB of mapped in RAM");
    assert.equal(c.runner, "runner process: 2.06 GiB anon, 946.9 MiB shmem", "labelled as the runner's, never the model's");
    assert.equal(c.swap, null, "swap zero: no line");
});

test("tip rows: an old server is one column, never a column of zeros", () => {
    const m = M.residencyFrom(PS_OLD);
    const c = B.hostColumnRows(m.memoryHost, m.hostMemory);
    assert.equal(c.heldRows, null);
    assert.equal(c.inRam, null);
    assert.equal(c.runner, null);
    assert.equal(c.total, 7691409800);
    assert.equal(B.hostColumnRows(undefined, undefined), null, "neither: nothing to show");
});

test("tip rows: resident absent says 'not reported' and names no runner figure", () => {
    const row = structuredClone(PS_SPILL);
    delete row.host_memory.resident;
    const m = M.residencyFrom(row);
    const c = B.hostColumnRows(m.memoryHost, m.hostMemory);
    assert.equal(c.inRam, "in RAM: not reported");
    assert.equal(c.runner, null);
    assert.equal(c.swap, null);
});

test("tip rows: shmem above pinned (both captures) is the runner's, outside column 2, and the tip still draws", () => {
    for (const row of [PS_FULL, PS_SPILL]) {
        const h = row.host_memory;
        assert.ok(h.resident.shmem > h.pinned, "the CUDA runtime's share on top of the staging buffers");
        const m = M.residencyFrom(row);
        const c = B.hostColumnRows(m.memoryHost, m.hostMemory);
        assert.ok(c, "still draws");
        assert.equal(c.total, hostTotal(row.memory_host), "one total, memory_host's sum");
        assert.equal(c.heldRows.reduce((n, r) => n + r.bytes, 0), c.total, "column 2 sums to it with nothing of the runner's");
        assert.deepEqual(c.heldRows.map((r) => r.key), ["mapped", "pinned", "allocated"]);
        assert.match(c.runner, /^runner process: .* shmem$/);
    }
});

test("tip rows: an old server's row and frame print no zeros and no 'not reported'", () => {
    for (const [split, memory] of [[M.residencyFrom(PS_OLD).memoryHost, undefined], [M.memorySplit(LC_SPILL.memory_host, 0), undefined]]) {
        const c = B.hostColumnRows(split, memory);
        const text = [...c.forRows.map((r) => M.formatBytes(r.bytes)), c.inRam, c.runner, c.swap].filter(Boolean).join(" | ");
        assert.doesNotMatch(text, /\b0 B\b|not reported/);
        assert.ok(c.forRows.every((r) => r.bytes > 0), "a zero part is dropped, not printed");
    }
});

// --- the load span: load.complete's host memory, for the tip only ---

test("load span: a new server's load.complete carries both breakdowns as measuredHost", () => {
    servingSince.value = {};
    const model = LC_SPILL.model;
    machineEventFrom({ kind: "load.start", model }, LC_SPILL.at_ms - LC_SPILL.duration_ms);
    const span = machineEventFrom(LC_SPILL, LC_SPILL.at_ms);
    assert.deepEqual(span.measuredHost.memory, M.hostMemoryFrom(LC_SPILL.host_memory));
    assert.equal(span.measuredHost.split.weights, LC_SPILL.memory_host.weights);
    const c = B.hostColumnRows(span.measuredHost.split, span.measuredHost.memory);
    assert.equal(c.total, 7691409800);
});

test("load span: an old server's frame has the split alone; a frame with neither has no measuredHost", () => {
    servingSince.value = {};
    const old = structuredClone(LC_SPILL);
    delete old.host_memory;
    machineEventFrom({ kind: "load.start", model: old.model }, 1);
    const span = machineEventFrom(old, 2);
    assert.ok(span.measuredHost.split);
    assert.equal(span.measuredHost.memory, undefined, "absent stays absent");
    assert.equal(B.hostColumnRows(span.measuredHost.split, span.measuredHost.memory).heldRows, null, "one column");
    const neither = strip(LC_FULL, "memory_host", "host_memory");
    machineEventFrom({ kind: "load.start", model: neither.model }, 3);
    assert.equal(machineEventFrom(neither, 4).measuredHost, undefined);
});

// --- drawing: the reservation on the System RAM track ---

test("drawing: reservationSeries gives one series per model, closed to zero height where the model is absent", () => {
    const on = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_SPILL)] });
    const off = B.hostBands({ t: 2, capacity: DISCRETE, models: [] });
    const [s, ...rest] = B.reservationSeries([off, on, on, off]);
    assert.equal(rest.length, 0);
    assert.equal(s.model, "gemma4:e2b");
    assert.equal(s.filled, true);
    const used = (f) => f.filter((b) => b.kind !== "free").reduce((n, b) => n + b.bytes, 0);
    assert.deepEqual(s.floor, [used(off), used(on), used(on), used(off)]);
    assert.equal(s.top[0], s.floor[0], "absent: no height");
    assert.equal(s.top[1] - s.floor[1], PS_SPILL.host_memory.mapped);
    assert.equal(s.fill[1] - s.floor[1], PS_SPILL.host_memory.resident.mapped);
    assert.equal(s.fill[0], s.floor[0]);
});

test("drawing: reservationSeries is empty for an old server's frames and for a hidden model, and not filled without resident", () => {
    const old = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_OLD)] });
    assert.deepEqual(B.reservationSeries([old, old]), []);
    const on = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_SPILL)] });
    assert.deepEqual(B.reservationSeries([on, on], new Set(["gemma4:e2b"])), []);
    const row = structuredClone(PS_SPILL);
    delete row.host_memory.resident;
    const bare = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(row)] });
    assert.equal(B.reservationSeries([bare, bare])[0].filled, false);
});

test("drawing: reservationSeries clamps floor, fill and top to the ceiling on its own, without the area", () => {
    const on = B.hostBands({ t: 1, capacity: DISCRETE, models: [M.residencyFrom(PS_SPILL)] });
    const used = on.filter((b) => b.kind !== "free").reduce((n, b) => n + b.bytes, 0);
    const ceiling = used + 1 * GiB;
    assert.ok(PS_SPILL.host_memory.mapped > 1 * GiB && PS_SPILL.host_memory.resident.mapped > 1 * GiB, "the reservation is over the room left");
    const [s] = B.reservationSeries([on], new Set(), ceiling);
    assert.deepEqual([s.floor[0], s.fill[0], s.top[0]], [used, ceiling, ceiling]);
    const [low] = B.reservationSeries([on], new Set(), used - 1);
    assert.deepEqual([low.floor[0], low.fill[0], low.top[0]], [used - 1, used - 1, used - 1], "a ceiling under 'used' clamps the floor too");
    const [free] = B.reservationSeries([on]);
    assert.equal(free.top[0] - free.floor[0], PS_SPILL.host_memory.mapped, "no ceiling: the true height");
});
