// sw-fetch-task.ts — a worker-built run's fetch_url under its lease (docs/spec/ASYNC_CALLS.md, mode 1): attached until the
// lease, detached past it into a task that ends with its turn, and cancelled by its abort.

// The fetch runs IN the service worker and dies with it, so it is turn-bound (rule 4, kept for a fetch): `settle` cancels
// it through `endTurnTasks`. It runs on the runtime, not in the page, so a page change leaves it running (rule 4a). The
// whole call is leased: the request, the Markdown ladder, a rendered tab, the `ask` reader and the pipe. The cancel aborts
// the call's own signal, which every stage of the worker fetch path takes (sw-fetch.ts, sw-fetch-url.ts, the reader's
// model call), and a rendered fetch's tab is closed by its `finally`.

import { detachTask, type TaskExecutor, type TaskOutcome } from "./sw-tasks";
import { recordRunLog } from "./sw-run-log";
import { runInboxes } from "./sw-runs";
import { TURN_STOPPED, turnSignal } from "./sw-call-dispatch";
import { FETCH_DETACHED_MAX_MS, FETCH_LEASE_MAX_MS, FETCH_LEASE_MS, FETCH_TAIL_ABSENT, fetchCancelText, fetchCapText, fetchDetachedText } from "../agent/fetch-lease";

/** What the leased call answers past its lease: the text the model reads instead of the result. */
export interface FetchDetached { detached: { id: string; elapsedMs: number; text: string } }

/** One leased fetch_url call. */
export interface LeasedFetch<R> {
    runId: string;
    /** The URL as the call named it: what the person's task list says it fetches. */
    url: string;
    /** The tool call's step seq, for the run log and the task list. */
    seq?: number;
    /** The model's own estimate (`expect_ms`), or null: it replaces the lease. */
    expectMs: number | null;
    /** Start the call with its own abort signal. */
    run: (signal: AbortSignal) => Promise<R>;
    /** The finished call as the task's outcome, through fetch_url's own formatter. */
    late: (r: R) => TaskOutcome;
}

/**
 * The model's `expect_ms`, or null when it gave none it could mean: a positive finite number of ms.
 * @param v the argument
 */
export function fetchExpectMs(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
}

/**
 * Run a fetch_url call under its lease: its result while attached, or past the lease the detached answer, the result
 * arriving later as a task. A Stop of its turn aborts it, attached or detached; once detached, so do a cancel, the cap and the turn's end.
 * @param o the call
 * @returns the result, or {@link FetchDetached}
 */
export function leaseFetch<R>(o: LeasedFetch<R>): Promise<R | FetchDetached> {
    const leaseMs = Math.min(o.expectMs ?? FETCH_LEASE_MS, FETCH_LEASE_MAX_MS);
    const t0 = Date.now();
    const ctl = new AbortController();
    let detached = false, ended = false;
    let settleTask: ((x: TaskOutcome) => void) | undefined;
    return new Promise<R | FetchDetached>((resolve, reject) => {
        // A Stop aborts it, attached or detached (it is turn-bound), so it sends no request it had not sent. Nothing would end
        // a task made after one.
        const signal = turnSignal(o.runId, o.seq);
        if (signal?.aborted) { reject(new Error(TURN_STOPPED)); return; }
        const onStop = (): void => ctl.abort();
        signal?.addEventListener("abort", onStop, { once: true });
        const detach = (): void => {
            // The turn already ended (a Stop while it ran attached): it is only awaited, as before the lease.
            if (ended || signal?.aborted || !runInboxes.has(o.runId)) return;
            detached = true;
            let capTimer: ReturnType<typeof setTimeout> | undefined;
            const settled = new Promise<TaskOutcome>((done) => { settleTask = done; });
            void settled.finally(() => clearTimeout(capTimer));
            /** The abort, once: a later ask gets the first one's words. */
            let cancelled: string | undefined;
            const cancelOnce = (why: "asked" | "cap"): string => {
                if (cancelled !== undefined) return cancelled;
                const said = fetchCancelText();
                cancelled = why === "cap" ? fetchCapText(id, said) : said;
                ctl.abort();
                if (!ended) { ended = true; settleTask?.({ status: "cancelled", text: cancelled, result: null }); }
                recordRunLog(o.runId, { level: "warn", subsystem: "fetch", kind: "cancelled", reason: why, ms: Date.now() - t0, detail: { id } });
                return cancelled;
            };
            const exec: TaskExecutor = {
                pageBound: false,   // it runs in the worker, not in the page: a page change leaves it running (rule 4a)
                turnBound: true,    // it dies with the worker, so the turn's end cancels it (rule 4, kept for a fetch)
                cancel: async () => ({ confirmed: true, text: cancelOnce("asked") }),
                tail: () => null,
                tailAbsent: FETCH_TAIL_ABSENT,
                settled,
            };
            const id = detachTask(o.runId, { tool: "fetch_url", startedMs: t0, leaseMs, expectMs: o.expectMs, what: o.url, ...(o.seq !== undefined ? { step: o.seq } : {}), stopCost: "aborts-request", exec });
            capTimer = setTimeout(() => void cancelOnce("cap"), Math.max(0, FETCH_DETACHED_MAX_MS - (Date.now() - t0)));
            recordRunLog(o.runId, { subsystem: "fetch", kind: "detached", reason: o.expectMs !== null ? "expected" : "default", ms: leaseMs, detail: { ...(o.seq !== undefined ? { seq: o.seq } : {}), id, leaseMs, ...(o.expectMs !== null ? { expectMs: o.expectMs } : {}) } });
            resolve({ detached: { id, elapsedMs: Date.now() - t0, text: fetchDetachedText(id, leaseMs, o.expectMs) } });
        };
        const timer = setTimeout(detach, leaseMs);
        let call: Promise<R>;
        try { call = o.run(ctl.signal); } catch (e) { call = Promise.reject(e); }
        call.then((r) => ({ ok: r }), (err: unknown) => ({ err })).then((x) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onStop);
            if (!detached) { ended = true; if ("ok" in x) resolve(x.ok); else reject(x.err); return; }
            // Detached and already cancelled: the cancel's words stand, whatever the aborted call ended with.
            if (ended) return;
            // Stopped with its turn: the cancel that brings (`endTurnTasks`) settles it, unless the fetch had really finished.
            if (signal?.aborted && !("ok" in x && o.late(x.ok).status === "done")) return;
            ended = true;
            settleTask?.("ok" in x ? o.late(x.ok) : { status: "failed", text: `fetch_url failed: ${(x.err as Error)?.message || String(x.err)}`, result: null });
        });
    });
}
