// worker-slot.ts — one dedicated worker started on its first request and stopped once idle, with requests matched to replies by id: the offscreen document's image workers (screenshot compaction, thumbnails) each own one, so stopping one never touches the other's jobs.

/** The slice of `Worker` a slot uses; a test passes a fake. */
export interface SlotWorker {
    postMessage(msg: unknown, transfer?: Transferable[]): void;
    terminate(): void;
    onmessage: ((e: { data: unknown }) => void) | null;
    onerror: ((e: { message?: string }) => void) | null;
}

/** A reply as the worker sent it (its `id` removed), or the failure a stop or a crash answers with. */
export type SlotReply = Record<string, unknown> & { error?: string };

/**
 * A slot over one worker script.
 * @param start makes a fresh worker (`() => new Worker(url)`)
 * @param idleMs how long the worker is kept after its last answer
 * @param failed the reply every pending request gets when the worker stops or crashes, given why
 */
export function createWorkerSlot(start: () => SlotWorker, idleMs: number, failed: (why: string) => SlotReply) {
    let worker: SlotWorker | null = null;   // state: plumbing
    let seq = 0;   // state: plumbing
    const pending = new Map<number, (r: SlotReply) => void>();   // state: plumbing
    let idle: ReturnType<typeof setTimeout> | null = null;   // state: plumbing

    const failAll = (why: string) => {
        const waiting = [...pending.values()];
        pending.clear();
        for (const done of waiting) done(failed(why));
    };
    const ensure = (): SlotWorker => {
        if (idle) { clearTimeout(idle); idle = null; }
        if (worker) return worker;
        const w = start();
        w.onmessage = (e) => {
            if (worker !== w) return;   // a stopped worker's late reply is nobody's
            const { id, ...reply } = (e.data ?? {}) as { id?: unknown } & SlotReply;
            if (typeof id !== "number") return;
            const done = pending.get(id);
            pending.delete(id);
            done?.(reply);
            if (!pending.size) idle = setTimeout(() => { if (pending.size || worker !== w) return; w.terminate(); worker = null; idle = null; }, idleMs);
        };
        w.onerror = (e) => {
            if (worker !== w) return;
            worker = null;
            failAll(`worker stopped: ${e?.message || "error"}`);
        };
        worker = w;
        return w;
    };

    return {
        /** Send one request; resolves with its own reply, or `failed(why)` if the worker stops first. Never rejects. */
        request(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<SlotReply> {
            return new Promise((resolve) => {
                const id = ++seq;
                pending.set(id, resolve);
                try { ensure().postMessage({ ...msg, id }, transfer); }
                catch (e) { pending.delete(id); resolve(failed(`worker could not be sent to: ${(e as Error)?.message || "error"}`)); }
            });
        },
        /** Terminate the worker now and fail what it held; the next request starts a fresh one. */
        stop(why: string): void {
            if (idle) { clearTimeout(idle); idle = null; }
            const w = worker;
            worker = null;
            try { w?.terminate(); } catch { /* already gone */ }
            failAll(why);
        },
        /** How many requests wait on the worker, for tests. */
        get pending() { return pending.size; },
        /** Whether a worker is running, for tests. */
        get running() { return worker !== null; },
    };
}
