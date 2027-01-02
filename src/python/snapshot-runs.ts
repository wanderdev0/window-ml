// snapshot-runs.ts — when a run's Python state is saved and when it is restored: the offscreen document's steps around a worker.
//
// A save: an idle worker about to be ended is asked for its image, and the file is written once the worker is gone. A
// restore: the first thing a run's new worker is sent, after every check that needs no worker (snapshot-host.ts). What a
// worker is, and how it is asked or ended, is offscreen.ts's, handed in here. docs/spec/PYTHON_SNAPSHOT.md, Conditions 4 to 7.

import type { ImageLimits, NotSaved, WorkerImage } from "./snapshot-worker";
import type { Refused, Skipped, SnapshotStore } from "./snapshot-host";

/** What the service worker sends with a run's message while it can hold Python: the person's setting, and what a restore is checked against. */
export interface StateWish { on: boolean; libraries: StateLibrary[]; installs: unknown; /** Whether a library was removed since this was sent: then the list is not what is approved now. */ stale?(): boolean }
/** An approved tier 3 library, as the worker is given it. */
export interface StateLibrary { name: string; source: string; sha256: string; names: string[] }

/** What a worker answers to `takeImage` and to `restore`. */
export interface StateAnswer { ok: boolean; saved?: { image: WorkerImage; packed: Blob } | { notSaved: NotSaved | "time" }; restore?: { restored: true } | { refused: "loads" | "layout"; why: string; library?: string } }

/** A restore that succeeded, for the line the run's next cell opens with. `cells`: how many came after the save, null when not known. */
export interface Restored { at: number; clean: boolean; cells: number | null; bridged: boolean }

/** What {@link SnapshotRuns} needs of the document. */
export interface SnapshotRunsDeps {
    store: SnapshotStore;
    limits: ImageLimits;
    /** Ask the run's worker, starting one when there is none. Null when it died, or did not answer in time. */
    ask(run: string, msg: Record<string, unknown>, transfer: Transferable[]): Promise<StateAnswer | null>;
    /** The marks of the run's live worker. */
    marks(run: string): { outside: boolean; bridged: boolean };
    /** Put an image's marks on the run's worker, starting it: before anything is posted to it. */
    setMarks(run: string, marks: { outside: boolean; bridged: boolean; libraries: boolean }): void;
    /** The bytes of these wheels for the run's worker, checked, or null when one cannot be read. */
    wheels(run: string, loads: { name: string; sha256: string }[], installs: unknown): Promise<{ bytes: ArrayBuffer }[] | null>;
    /** End the run's worker: it holds half an image. */
    end(run: string): void;
}

/** The saves and restores of every run in this document. */
export class SnapshotRuns {
    private readonly d: SnapshotRunsDeps;
    // state: plumbing — files being written now, by run: a new worker of the run waits for its own
    private readonly writing = new Map<string, Promise<unknown>>();
    // state: plumbing — restores running now, by run: every message of the run waits for the one
    private readonly restores = new Map<string, Promise<Restored | null>>();
    // state: plumbing — cells posted since the run's image was saved; absent when this document did not see the save
    private readonly since = new Map<string, number>();
    // state: plumbing — runs whose session went away while a save was under way
    private readonly gone = new Set<string>();
    constructor(d: SnapshotRunsDeps) { this.d = d; }

    /**
     * Ask an idle worker for its image. Ends nothing and writes nothing.
     * @returns writes the file, to be called once the worker is ended, or null when there is none to write
     */
    async take(run: string): Promise<(() => void) | null> {
        const { store } = this.d, was = await store.begin(run), marks = this.d.marks(run);
        const saved = (await this.d.ask(run, { takeImage: { run, limits: this.d.limits } }, []))?.saved;
        if (!saved) return null;
        if ("notSaved" in saved) {
            // "stopped" is a cell that came: the worker is not idle, so nothing was skipped.
            if (saved.notSaved !== "stopped") store.skip(run, saved.notSaved as Skipped);
            return null;
        }
        return () => {
            this.gone.delete(run);
            const write = store.save(run, was, { ...saved, ...marks }, () => this.gone.has(run)).then((kept) => { if (kept) this.since.set(run, 0); }, () => { store.skip(run, "given-up"); })
                .finally(() => { if (this.writing.get(run) === write) this.writing.delete(run); });
            this.writing.set(run, write);
        };
    }

    /**
     * Give a run's new worker its saved state, when there is one. Called before anything else is posted to that worker, and
     * safe to call for each message: those that come together wait for the one restore.
     * @param started whether the run has a worker already: then there is nothing to restore into
     * @returns the restore this call made, or null
     */
    async before(run: string, wish: StateWish, started: () => boolean): Promise<Restored | null> {
        const now = this.restores.get(run);
        if (now) { await now; return null; }
        if (started()) return null;
        const one = this.restore(run, wish, started).catch(() => null).finally(() => this.restores.delete(run));
        this.restores.set(run, one);
        return one;
    }

    private async restore(run: string, wish: StateWish, started: () => boolean): Promise<Restored | null> {
        const { store } = this.d;
        await this.writing.get(run);
        if (!wish.on) { await store.refuse(run, "setting-off"); return null; }
        const o = await store.openFor(run, wish.libraries);
        if (!o || started()) return null;
        const { image } = o.record, wheels = await this.d.wheels(run, image.loads.filter((l) => l.kind === "wheel"), wish.installs);
        if (!wheels) { await store.refuse(run, "loads"); return null; }
        // On disk first: a document that closes from here on leaves an image the next one will not try again.
        await store.restoring(run, o, true);
        // No await from here to the post: a library removed from now on ends the worker that was given it.
        if (wish.stale?.() && image.loads.some((l) => l.kind === "library")) { await store.refuse(run, "loads"); return null; }
        this.d.setMarks(run, { outside: o.record.outside, bridged: o.record.bridged, libraries: image.loads.some((l) => l.kind === "library") });
        const packed = o.packed.buffer;
        const answer = await this.d.ask(run, { restore: { run, image, packed, wheels, libraries: wish.libraries } }, [packed, ...wheels.map((w) => w.bytes)]);
        const r = answer?.ok ? answer.restore : undefined;
        if (r && "restored" in r) {
            await store.restoring(run, o, false);
            return { at: o.record.takenAt, clean: o.clean, cells: o.clean ? 0 : this.since.get(run) ?? null, bridged: o.record.bridged };
        }
        await store.refuse(run, r ? r.refused as Refused : "restore-unfinished", r?.library);
        this.d.end(run);   // whatever it holds, the run's next worker starts from nothing
        return null;
    }

    /** A cell of the run is about to be posted: its image is older than the run from here on. Resolves once that is on disk. */
    async cell(run: string): Promise<void> {
        await this.d.store.cellComes(run);
        const n = this.since.get(run);
        if (n !== undefined) this.since.set(run, n + 1);
    }

    /** The cell counted by {@link cell} ran nothing: it was refused as outside the dialect, and will be posted again or not at all. */
    uncount(run: string): void {
        const n = this.since.get(run);
        if (n) this.since.set(run, n - 1);
    }

    /** The run's session is going away: its image is deleted, and a save or a restore under way leaves none. */
    async drop(run: string): Promise<void> {
        this.since.delete(run);
        const write = this.writing.get(run);
        if (write) this.gone.add(run);
        await this.d.store.remove(run);
        if (!write) return;
        await write;
        this.gone.delete(run);
        await this.d.store.remove(run);
    }
}

/**
 * The line a run's first cell opens with after a restore, in the words of Conditions 4.
 * @param r the restore
 */
export function restoredLine(r: Restored): string {
    const from = `Python names restored as of ${new Date(r.at).toISOString()}`, rest = "Files outside /files and open file handles are not restored.";
    if (r.clean || r.cells === 0) return `${from}. ${rest}`;
    const which = r.cells === null ? "latest cells: names they" : r.cells === 1 ? "last cell: names it" : `last ${r.cells} cells: names they`;
    return `${from}, before your ${which} bound or changed are missing or have their old values. ${rest}`;
}
