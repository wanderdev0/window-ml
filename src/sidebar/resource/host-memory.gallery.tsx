// host-memory.gallery.tsx — the System RAM track of a discrete box fed the captured `host_memory` rows (docs/spec/RESOURCE_PANEL.md §4.11), so the reservation drawn outside the stack can be looked at: a spill, a full offload, the same spill from an old server, and one with swap.

import { h, render as renderPreact } from "preact";
import type { GalleryEntry, MountedEntry } from "../../gallery/gallery-entry";
import { parseInfo } from "../../resource/resource-capacity";
import { hostBands } from "../../resource/resource-bands";
import { residencyFrom, type ResourceSample } from "../../resource/resource-model";
import { DeviceView } from "./resource-device-view";
import { live } from "./chart-interaction";

const GiB = 1024 ** 3;

/** The ps rows of the 2026-12-14 gpubox captures (tests/fixtures/hw/host-memory-*), reduced to the fields the panel reads. */
const SPILL = {
    model: "gemma4:e2b", size: 9472290306, size_vram: 1780880506, context_length: 131072,
    memory: { weights: 694545285, kv_cache: 0, compute: 1086335221 },
    memory_host: { weights: 5798814007, kv_cache: 836763648, compute: 1054783569, output: 1048576 },
    host_memory: { mapped: 5798814007, pinned: 905204203, allocated: 987391590, resident: { mapped: 1464455168, anon: 2208518144, shmem: 992862208, swap: 0 } },
    gpus: [{ gpu_id: "0", runner: "CUDA", size_vram: 1780880506, memory: { weights: 694545285, kv_cache: 0, compute: 1086335221 } }],
};
const FULL = {
    model: "gemma4:e2b", size: 3321416908, size_vram: 3321416908, context_length: 131072,
    memory: { weights: 1465426903, kv_cache: 836763648, compute: 1019226357 },
    memory_host: { weights: 5027921920, kv_cache: 0, compute: 678575472, output: 1048576 },
    host_memory: { mapped: 5027921920, pinned: 672525189, allocated: 7098859, resident: { mapped: 330584064, anon: 422359040, shmem: 760184832, swap: 0 } },
    gpus: [{ gpu_id: "0", runner: "CUDA", size_vram: 3321416908, memory: { weights: 1465426903, kv_cache: 836763648, compute: 1019226357 } }],
};
const { host_memory: _dropped, ...OLD } = SPILL;
const SWAP = { ...SPILL, host_memory: { ...SPILL.host_memory, resident: { ...SPILL.host_memory.resident, swap: 412 * 1024 ** 2 } } };
const ROWS: Record<string, unknown> = { spill: SPILL, full: FULL, "old server": OLD, swap: SWAP };

/** One discrete card plus `host` GiB of host RAM with 28 GiB (12 GiB on the small box) of it in use. */
const capacityOf = (host: number) => parseInfo({ compute: {
    system_compute: { cpu_cores: 32, total_memory: host * GiB, free_memory: (host - (host > 64 ? 28 : 12)) * GiB },
    supported_gpus: [{ gpu_id: "0", name: "CUDA0", total_memory: 96 * GiB, free_memory: 90 * GiB, compute: "12.0", driver: "13.2", runner: "CUDA" }],
} });

/** Thirty seconds of samples, two seconds apart: the model loads a third of the way in and stays. */
function samplesOf(row: unknown, host: number): ResourceSample[] {
    const CAPACITY = capacityOf(host);
    const t0 = Date.now() - 60_000;
    return Array.from({ length: 30 }, (_, i) => ({ t: t0 + i * 2000, capacity: CAPACITY, models: i < 10 ? [] : [residencyFrom(row)] }));
}

/** The entry's props: which capture to draw. */
interface Props { row: "spill" | "full" | "old server" | "swap"; hostGiB?: number }

/** The gallery entry for the System RAM track's host reservation: the captured rows, one variant each. */
export const gallery: GalleryEntry[] = [{
    id: "host-memory-track",
    title: "System RAM track with a host reservation",
    summary: "The System RAM track of a discrete box fed the captured `host_memory` rows: the model's band, its reservation outlined above the stack and filled to what is in RAM, and the legend lines.",
    groups: ["sidebar/resource"],
    props: { row: "spill" } satisfies Props,
    variants: { spill: { row: "spill" }, "full offload": { row: "full" }, "old server": { row: "old server" }, "with swap": { row: "swap" }, "small box (16 GiB)": { row: "spill", hostGiB: 16 } },
    notes: "Rows are the 2026-12-14 captures (`tests/fixtures/hw/host-memory-*`). `old server` is the spill row without `host_memory`: no reservation, no legend lines. `with swap` is the spill row with 412 MiB swapped, which the captures do not have.",
    mount(el: HTMLElement, props: unknown): MountedEntry {
        const draw = (p: unknown) => {
            const row = ROWS[(p as Props).row] ?? SPILL;
            const host = (p as Props).hostGiB ?? 128;
            const samples = samplesOf(row, host);
            live.axis = { from: samples[0].t, to: samples[samples.length - 1].t };   // the panel sets this; a lone track has no panel
            renderPreact(h("div", { class: "vram-panel", style: { width: "380px", padding: "8px" } },
                h(DeviceView, { label: "System RAM", samples, bandsOf: hostBands, ceiling: host * GiB,
                    ceilingNote: "The host's total memory.", hidden: new Set<string>() })), el);
        };
        draw(props);
        return { update: draw, destroy: () => renderPreact(null, el) };
    },
}];
