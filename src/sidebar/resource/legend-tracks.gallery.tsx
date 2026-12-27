// legend-tracks.gallery.tsx — the per-card tracks of a two-card box holding two models, so each track's legend can be looked at: who is in the pool, with how much, and the runner's overhead beside it.

import { h, render as renderPreact } from "preact";
import type { GalleryEntry, MountedEntry } from "../../gallery/gallery-entry";
import { parseInfo } from "../../resource/resource-capacity";
import { deviceBands, hostBands } from "../../resource/resource-bands";
import { residencyFrom, type ResourceSample } from "../../resource/resource-model";
import { DeviceView } from "./resource-device-view";
import { live } from "./chart-interaction";

const GiB = 1024 ** 3, MiB = 1024 ** 2;
const BIG = "qwen3.8-flash-next:vision", SMALL = "qwen3.6:35b";

/** One `/api/ps` row split over cards: card id → bytes. */
const row = (model: string, cards: Record<string, number>, ram = 0) => {
    const vram = Object.values(cards).reduce((a, b) => a + b, 0);
    return { model, size: vram + ram, size_vram: vram, context_length: 262144,
        gpus: Object.entries(cards).map(([gpu_id, size_vram]) => ({ gpu_id, runner: "CUDA", size_vram })) };
};
const LONG = "hf.co/unsloth/Qwen3.8-Flash-Next-Vision-GGUF";
const rowsOf = (big: string) => [row(SMALL, { 0: 24.8 * GiB }), row(big, { 0: 39.6 * GiB, 1: 51 * GiB }, 1.9 * GiB)];

/** Two 95.59 GiB cards whose driver lists each model's runner, with its overhead over the model's share. */
function capacityOf(big: string) {
    const card = (id: string, held: [string, number][], free: number) => ({
        gpu_id: id, name: `CUDA${id}`, runner: "CUDA", total_memory: 95.59 * GiB, free_memory: free, processes_scope: "all",
        processes: held.map(([model, used_memory], i) => ({ pid: 100 + i, used_memory, name: "llama-server", runner: { model } })),
    });
    return parseInfo({ compute: {
        system_compute: { cpu_cores: 32, total_memory: 121.2 * GiB, free_memory: 89 * GiB },
        supported_gpus: [
            card("0", [[SMALL, 26.49 * GiB], [big, 41.16 * GiB]], 27.9 * GiB),
            card("1", [[big, 51 * GiB + 740 * MiB]], 43.2 * GiB),
        ],
    } });
}

/** The entry's props: the width of the box the tracks are laid out in, models switched off, and a 44-character name. */
interface Props { width: number; off?: string[]; long?: boolean }

/** The gallery entry for the per-pool legend. */
export const gallery: GalleryEntry[] = [{
    id: "track-legends",
    title: "Per-card tracks with their legends",
    summary: "CUDA0, CUDA1 and System RAM of a box holding two models, one split over both cards: each track's legend names the models in that pool.",
    groups: ["sidebar/resource"],
    props: { width: 640 } satisfies Props,
    variants: { wide: { width: 640 }, "long name": { width: 640, long: true }, narrow: { width: 230 }, "one switched off": { width: 640, off: [BIG] } },
    notes: "Figures are invented, shaped on a two-card box. At 640 px the panel's own grid gives two columns; `narrow` and `long name` cut a name with an ellipsis, never a figure.",
    mount(el: HTMLElement, props: unknown): MountedEntry {
        const draw = (p: unknown) => {
            const { width, off, long } = p as Props;
            const big = long ? LONG : BIG, rows = rowsOf(big);
            const capacity = capacityOf(big), t0 = Date.now() - 60_000;
            const samples: ResourceSample[] = Array.from({ length: 30 }, (_, i) => ({ t: t0 + i * 2000, capacity, models: i < 10 ? [] : rows.map((r) => residencyFrom(r)) }));
            live.axis = { from: samples[0].t, to: samples[samples.length - 1].t };   // the panel sets this; a lone track has no panel
            const track = (label: string, bandsOf: (s: ResourceSample) => ReturnType<typeof hostBands>, ceiling: number) =>
                h(DeviceView, { label, samples, bandsOf, ceiling, ceilingNote: "The pool's total memory.", hidden: new Set(off ?? []) });
            renderPreact(h("div", { class: "vram-panel", style: { width: `${width}px`, padding: "8px" } }, h("div", { class: "rc" },
                track("CUDA0", (s) => deviceBands(s, "0"), 95.59 * GiB),
                track("CUDA1", (s) => deviceBands(s, "1"), 95.59 * GiB),
                track("System RAM", hostBands, 121.2 * GiB))), el);
        };
        draw(props);
        return { update: draw, destroy: () => renderPreact(null, el) };
    },
}];
