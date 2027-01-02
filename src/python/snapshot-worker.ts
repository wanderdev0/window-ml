// snapshot-worker.ts — saving a run's Python worker and becoming a saved one: what the worker's two messages do.
//
// The bytes and their repairs are snapshot-image.ts. This adds what the worker itself knows: whether the loop is idle,
// what was loaded, where the run's names are, and which of the worker's own notes must come back with them.

import { bootState, cannotRestore, describeImage, loadedLate, packMemory, restoreImage, watchProxies, type BootState, type ImageModule, type ImageState, type ProxyModule, type ProxyWatch } from "./snapshot-image";
import type { LoadEntry } from "./load-record";
import { loopIdle, spendSweep } from "./spend-queue";

// Taken as the module loads, before the lockdown strips the scope.
const { Blob: Bytes } = globalThis;

/** What the worker signs for: everything a fresh worker needs beside the compressed memory. Plain JSON. */
export interface WorkerImage {
    state: ImageState;
    /** The hash seed of the boot, which the restoring boot repeats. */
    seed: number;
    loads: LoadEntry[];
    /** The worker's own notes, which are not in the memory: the namespace's id, the cells run, what was set up on demand. */
    notes: { ns: string; cells: number; dialect: boolean; completer: boolean };
}

/** Why no image was taken, for the log and the person, never for the model. */
export type NotSaved = "pending-task" | "loads-unsure" | "loads-late" | "layout" | "size" | "memory" | "stopped";

/** The most an image may take: compressed bytes stored, and the interpreter's memory before compression. */
export interface ImageLimits { bytes: number; heap: number }

/** What a booted worker keeps so that it can be saved, or become a saved one. */
export interface SnapshotSide {
    boot: BootState;
    watch: ProxyWatch;
    /** A Python dict made at the boot, so at one address in both workers: the run's namespace crosses in it. */
    held: { set(k: string, v: unknown): void; get(k: string): any; delete(k: string): void };
    /** Whether an asyncio task is not done. */
    tasks: () => boolean;
}

// The callables are taken at the boot: a cell can replace what the names answer later.
const HELD = /* python */ `
def _make(all_tasks, loop, size):
    def tasks():
        return size(all_tasks(loop)) > 0
    return {}, tasks
import asyncio
_make(asyncio.all_tasks, asyncio.get_event_loop(), len)
`;

/** Start watching what the boot hands to JS: right after Pyodide loads, before anything of ours runs. */
export const watchBoot = (py: any): ProxyWatch => watchProxies(py._module as ProxyModule);

/** Close the boot: after the lockdown, before any cell. Nothing may be made at the boot after this. */
export function snapshotSide(py: any, watch: ProxyWatch): SnapshotSide {
    const own = py.toPy({});
    let held: SnapshotSide["held"], tasks: () => boolean;
    try {
        const pair = py.runPython(HELD, { globals: own });
        [held, tasks] = [pair.get(0), pair.get(1)];
        pair.destroy();
    } finally { own.destroy(); }
    const m = py._module as ImageModule & ProxyModule;
    return { boot: bootState(m, [m.PyProxy_getAttrsQuiet(py.globals).shared.ptr, ...watch.addresses()]), watch, held, tasks };
}

/**
 * Save the interpreter. Called between cells, on the worker's run chain, and nothing may enter the interpreter until it
 * settles. The worker stays as it was and can run the next cell.
 * @param ns the run's namespace
 * @param stopped asked now and then: true gives the save up
 */
export async function takeImage(py: any, side: SnapshotSide, ns: unknown, rest: Omit<WorkerImage, "state"> & { unsure: boolean }, limits: ImageLimits, stopped: () => boolean): Promise<{ image: WorkerImage; packed: Blob } | { notSaved: NotSaved }> {
    const m = py._module as ImageModule;
    await spendSweep();   // what the last cancel cut is released late, and holds the cell's objects until then
    if (rest.unsure) return { notSaved: "loads-unsure" };
    if (!loopIdle() || side.tasks()) return { notSaved: "pending-task" };
    if (loadedLate(m, side.boot)) return { notSaved: "loads-late" };
    if (m.HEAP8.length > limits.heap) return { notSaved: "memory" };
    side.held.set("ns", ns);
    try {
        const state = describeImage(m, side.boot);
        if (!state) return { notSaved: "layout" };
        const parts = await packMemory(m, limits.bytes, stopped);
        if (typeof parts === "string") return { notSaved: parts };
        const { seed, loads, notes } = rest;
        return { image: { state, seed, loads, notes }, packed: new Bytes(parts) };
    } finally { side.held.delete("ns"); }
}

/** Whether two load lists are the same loads in the same order, a library's names as a set. */
export function sameLoads(a: readonly LoadEntry[], b: readonly LoadEntry[]): boolean {
    const text = (l: readonly LoadEntry[]) => JSON.stringify(l.map((e) => [e.kind, e.name, e.sha256, [...new Set(e.names ?? [])].sort()]));
    return text(a) === text(b);
}

/**
 * Become the saved interpreter: after the same boot and the same loads, before any cell.
 * @param loads what this worker has loaded now
 * @param packed the compressed memory, the very buffer whose tag was checked
 * @returns the run's namespace, or why not, with nothing written
 * @throws when it failed partway: the worker must be ended
 */
export async function becomeImage(py: any, side: SnapshotSide, image: WorkerImage, loads: readonly LoadEntry[], packed: Uint8Array<ArrayBuffer>): Promise<{ ns: any } | { refused: "loads" | "layout"; why: string }> {
    if (!sameLoads(image.loads, loads)) return { refused: "loads", why: "the packages loaded are not those of the image" };
    const why = cannotRestore(py._module, side.boot, image.state);
    if (why) return { refused: "layout", why };
    await restoreImage(py._module, side.boot, image.state, packed);
    side.watch.stop();
    const ns = side.held.get("ns");
    if (!ns) throw new Error("the image holds no namespace");
    side.held.delete("ns");
    return { ns };
}
