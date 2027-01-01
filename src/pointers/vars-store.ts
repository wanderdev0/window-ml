// vars-store.ts — the names of `ml.vars` (docs/spec/ONE_EXECUTOR.md, section 4): which value each name of a run holds.
//
// The bytes are ordinary rows of the value store (value-store.ts), marked `vars`; this keeps `[run, name] -> row` in the
// same database, so that one transaction moves a name to its new value and drops the old one. A write has two halves:
// `stage` stores the bytes under no name, and `applyOps` applies a list of sets and deletes at once, or none of them. A
// row that was staged and never committed is dropped by whoever staged it, else by `sweep`.
//
// It compares names as exact strings and knows nothing of registered secrets, of the sentences a script reads, or of who
// may ask: that is sw-ml-vars.ts.

import { BLOBS, NAMES, ROWS, RUNS, TOMBS, ValueMissing, committed, done, type Tombstone, type ValueRow, type ValueStore } from "./value-store";

/** What a name holds. A pointer is its token, so it is `json`; `bytes` are raw; `table` is an Arrow table. */
export type VarKind = "json" | "bytes" | "table";

/** One name of a run. */
export interface VarName { run: string; name: string; key: string; kind: VarKind; bytes: number; setAt: number }

/** What is kept for a run beside its names. */
interface VarRun {
    run: string;
    /** The ids of the last {@link COMMITS_KEPT} commits, so one whose confirmation was lost can be asked about. */
    commits: string[];
    /** The session came back from the archive, which does not carry its names. */
    restored?: true;
}

/** One change of a commit. `set` names a row {@link VarsStore.stage} answered. */
export type VarOp = { op: "set"; name: string; key: string; kind: VarKind } | { op: "delete"; name: string };

/** The limits of one run. Constants, not settings: a free script may `set`, so they are what keeps one run from pushing
 *  the other runs' values out of the shared store. */
export const VARS_RUN_BYTES = 64 * 1024 * 1024;
/** The most names one run may have. */
export const VARS_NAMES = 256;
/** How long a staged row nobody committed is kept before {@link VarsStore.sweep} drops it. Longer than any cell may run. */
export const VARS_STAGED_MS = 60 * 60 * 1000;
const COMMITS_KEPT = 16;

/** A commit past one of the run's limits. Nothing of it was applied. */
export class VarsFull extends Error {
    readonly limit: "bytes" | "names";
    /** What the run would have held. */
    readonly wanted: number;
    constructor(limit: "bytes" | "names", wanted: number) {
        super(limit === "bytes" ? `ml.vars would hold ${wanted} bytes, past ${VARS_RUN_BYTES}` : `ml.vars would hold ${wanted} names, past ${VARS_NAMES}`);
        this.name = "VarsFull";
        this.limit = limit;
        this.wanted = wanted;
    }
}

/** The names of every run, over the value store's database. */
export class VarsStore {
    private readonly values: ValueStore;
    private readonly now: () => number;

    constructor(values: ValueStore, now: () => number = Date.now) {
        this.values = values;
        this.now = now;
    }

    /**
     * Store a value under no name yet.
     * @param run the run that will name it
     * @param blob its bytes
     * @param kind what it is
     * @returns its row's key, for a `set` of {@link applyOps} or for {@link drop}
     */
    async stage(run: string, blob: Blob, kind: VarKind): Promise<string> {
        const row = await this.values.put(blob, { format: kind === "json" ? "text" : kind === "bytes" ? "bytes" : "arrow-stream", session: run, vars: true });
        return row.key;
    }

    /** Delete a row and, when it was the last on its blob, the bytes. Within the caller's transaction. */
    private async dropRow(tx: IDBTransaction, run: string, key: string): Promise<void> {
        const rows = tx.objectStore(ROWS);
        const r = await done(rows.get(key)) as ValueRow | undefined;
        if (!r?.vars || !r.sessions.includes(run)) return;
        rows.delete(key);
        const blob = r.blob ?? r.key;
        if (await done(rows.index("blob").count(blob)) === 0) tx.objectStore(BLOBS).delete(blob);
    }

    /**
     * Drop staged rows that will not be committed. A row a name holds is left alone.
     * @param run the run that staged them
     * @param keys the rows
     */
    async drop(run: string, keys: readonly string[]): Promise<void> {
        if (!keys.length) return;
        await this.write([ROWS, BLOBS, NAMES], async (tx) => {
            const held = new Set((await this.namesIn(tx, run)).map((n) => n.key));
            for (const key of new Set(keys)) if (!held.has(key)) await this.dropRow(tx, run, key);
        });
    }

    private namesIn(tx: IDBTransaction, run: string): Promise<VarName[]> {
        return done(tx.objectStore(NAMES).index("run").getAll(run)) as Promise<VarName[]>;
    }

    /** Run `work` in one read-write transaction: applied whole, or not at all when it throws. */
    private async write<T>(stores: string[], work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
        const tx = (await this.values.open()).transaction(stores, "readwrite");
        const end = committed(tx);
        end.catch(() => { /* reported below */ });
        let out: T;
        try { out = await work(tx); } catch (e) {
            try { tx.abort(); } catch { /* it already ended */ }
            await end.catch(() => {});
            throw e;
        }
        await end;
        return out;
    }

    /**
     * Apply sets and deletes in order, in one transaction. A name set again lets its old value go at once; a delete of a
     * name that is not set changes nothing. A name whose value was evicted counts as a name and no bytes.
     * @param run the run
     * @param ops the changes
     * @param id the commit's id: one applied before is not applied again
     * @throws VarsFull past a limit, ValueMissing for a staged row that is gone; nothing is applied then
     */
    applyOps(run: string, ops: readonly VarOp[], id: string): Promise<void> {
        return this.write([ROWS, BLOBS, NAMES, RUNS], async (tx) => {
            const runs = tx.objectStore(RUNS), names = tx.objectStore(NAMES), rows = tx.objectStore(ROWS);
            const meta = await done(runs.get(run)) as VarRun | undefined ?? { run, commits: [] };
            if (meta.commits.includes(id)) return;
            const before = await this.namesIn(tx, run);
            const now = new Map(before.map((n) => [n.name, n]));
            for (const op of ops) {
                if (op.op === "delete") { now.delete(op.name); continue; }
                const row = await done(rows.get(op.key)) as ValueRow | undefined;
                if (!row?.vars || !row.sessions.includes(run)) throw new ValueMissing(op.key, null);
                now.set(op.name, { run, name: op.name, key: op.key, kind: op.kind, bytes: row.bytes, setAt: this.now() });
            }
            if (now.size > VARS_NAMES) throw new VarsFull("names", now.size);
            const kept = new Set([...now.values()].map((n) => n.key));
            let bytes = 0;
            for (const n of now.values()) if (await done(rows.count(n.key)) > 0) bytes += n.bytes;
            if (bytes > VARS_RUN_BYTES) throw new VarsFull("bytes", bytes);
            for (const n of before) if (!now.has(n.name)) names.delete([run, n.name]);
            for (const op of ops) { const n = now.get(op.name); if (n) names.put(n); }
            for (const key of new Set([...before.map((n) => n.key), ...ops.flatMap((o) => (o.op === "set" ? [o.key] : []))]))
                if (!kept.has(key)) await this.dropRow(tx, run, key);
            runs.put({ ...meta, commits: [...meta.commits, id].slice(-COMMITS_KEPT) } satisfies VarRun);
        });
    }

    /**
     * Whether a commit was applied, for a caller whose confirmation was lost.
     * @param run the run
     * @param id the commit's id
     */
    async applied(run: string, id: string): Promise<boolean> {
        const db = await this.values.open();
        const meta = await done(db.transaction(RUNS).objectStore(RUNS).get(run)) as VarRun | undefined;
        return !!meta?.commits.includes(id);
    }

    /**
     * A run's names, sorted by code unit, each with whether its value is still stored; and whether the session came back
     * from the archive without them.
     * @param run the run
     */
    async list(run: string): Promise<{ names: (VarName & { held: boolean })[]; restored: boolean }> {
        const tx = (await this.values.open()).transaction([NAMES, ROWS, RUNS]);
        const [all, meta] = await Promise.all([this.namesIn(tx, run), done(tx.objectStore(RUNS).get(run)) as Promise<VarRun | undefined>]);
        const names = await Promise.all(all.map(async (n) => ({ ...n, held: await done(tx.objectStore(ROWS).count(n.key)) > 0 })));
        return { names: names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)), restored: !!meta?.restored };
    }

    /**
     * The bytes a name holds, marked as read.
     * @param n the name, as {@link list} answered it
     * @throws ValueMissing, with the reason while the store remembers it
     */
    async read(n: Pick<VarName, "key">): Promise<Blob> {
        return (await this.values.get(n.key)).blob;
    }

    /**
     * Delete every name of a run with its value, and what is kept beside them: the session was deleted, or a new run
     * starts under its id.
     * @param run the run
     * @returns how many names went
     */
    forget(run: string): Promise<number> {
        return this.write([ROWS, BLOBS, NAMES, RUNS], async (tx) => {
            const names = await this.namesIn(tx, run);
            for (const n of names) tx.objectStore(NAMES).delete([run, n.name]);
            // Staged rows go too, so the rows are asked for by session, not by name.
            const rows = await done(tx.objectStore(ROWS).index("session").getAll(run)) as ValueRow[];
            for (const r of rows) if (r.vars) await this.dropRow(tx, run, r.key);
            tx.objectStore(RUNS).delete(run);
            return names.length;
        });
    }

    /**
     * Note that a run's session came back from the archive, which does not carry its names.
     * @param run the run
     */
    markRestored(run: string): Promise<void> {
        return this.write([RUNS], async (tx) => {
            const meta = await done(tx.objectStore(RUNS).get(run)) as VarRun | undefined;
            tx.objectStore(RUNS).put({ ...(meta ?? { run, commits: [] }), restored: true } satisfies VarRun);
        });
    }

    /** Every run that has names, or is noted as restored. */
    async runs(): Promise<string[]> {
        const tx = (await this.values.open()).transaction([NAMES, RUNS]);
        const [names, runs] = await Promise.all([done(tx.objectStore(NAMES).getAll()) as Promise<VarName[]>, done(tx.objectStore(RUNS).getAllKeys())]);
        return [...new Set([...names.map((n) => n.run), ...runs.map(String)])];
    }

    /**
     * Drop the rows that were staged and never named, once they are older than {@link VARS_STAGED_MS}.
     * @returns how many went
     */
    async sweep(): Promise<number> {
        const cutoff = this.now() - VARS_STAGED_MS;
        return this.write([ROWS, BLOBS, NAMES], async (tx) => {
            const named = new Set((await done(tx.objectStore(NAMES).getAll()) as VarName[]).map((n) => n.key));
            const lost = (await done(tx.objectStore(ROWS).getAll()) as ValueRow[]).filter((r) => r.vars && !named.has(r.key) && r.createdAt <= cutoff);
            for (const r of lost) for (const run of r.sessions) await this.dropRow(tx, run, r.key);
            return lost.length;
        });
    }

    /**
     * Why an evicted name's value went, while the store remembers it.
     * @param key the name's row
     */
    async whyGone(key: string): Promise<Tombstone | null> {
        const db = await this.values.open();
        return await done(db.transaction(TOMBS).objectStore(TOMBS).get(key)) as Tombstone | undefined ?? null;
    }
}
