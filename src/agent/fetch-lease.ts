// fetch-lease.ts — how long a worker-built run's fetch_url runs attached before it detaches into a task, how long a
// detached one may run, and the words the model reads about it (docs/spec/ASYNC_CALLS.md, mode 1; the executor is
// sw-fetch-task.ts).

// Every number here is a PLACEHOLDER under the spec's rule 1, as exec-lease.ts's are: the lease's value is a bench
// question, so a bench cell sets it with the build define `__FETCH_LEASE_MS__`. Pure: the prompt's lifetimes list
// (prompts.ts) reads the cap, and the service worker the rest.

import { PY_LEASE_MAX_MS } from "../python/py-lease";

/** The lease a bench cell builds in (build.mjs `--define __FETCH_LEASE_MS__=…`); undefined when nothing defined it. */
declare const __FETCH_LEASE_MS__: number | undefined;

/** How long a fetch_url runs attached, its `ask` reader included, before it detaches into a task. A PLACEHOLDER under the
 *  spec's rule 1, as `EXEC_LEASE_MS` is. */
export const FETCH_LEASE_MS = typeof __FETCH_LEASE_MS__ === "number" ? __FETCH_LEASE_MS__ : 15_000;   // state: fixed

/** The longest a detached fetch runs, from its start, before its cancel: 5 min. A placeholder. */
export const FETCH_DETACHED_MAX_MS = 5 * 60_000;   // state: fixed

/** The longest a fetch runs attached, whatever its `expect_ms`: 150 s, as exec's and python's. */
export const FETCH_LEASE_MAX_MS = Math.min(150_000, Math.floor(FETCH_DETACHED_MAX_MS / 2));   // state: fixed

const secs = (ms: number): string => `${Math.round(ms / 1000)} s`;

/** A cap as the model reads it: whole minutes when it is, else seconds. */
const capText = (ms: number): string => (ms % 60_000 === 0 ? `${ms / 60_000} min` : secs(ms));

/** What a worker-built run's fetch_url description gains. */
export const FETCH_DETACH_DESC = `A fetch that runs past expect_ms (or ${secs(FETCH_LEASE_MS)} without it), its ask reader included, detaches into a task that ends when you answer.`;

/** `expect_ms` on a worker-built run's fetch_url. */
export const FETCH_EXPECT_PARAM = `Your estimate of this fetch's run time in ms, the ask reader included. Past it, or ${secs(FETCH_LEASE_MS)} without it, the fetch detaches into a task. At most ${secs(FETCH_LEASE_MAX_MS)}: a longer one counts as that.`;

/** What `task tail` answers for a fetch: it has no output while it runs. */
export const FETCH_TAIL_ABSENT = "A fetch has no output until it ends.";

/**
 * The text the tool call answers when its fetch detaches: which of rule 2's cases it was, the task's id and how its
 * result arrives, and that it is cancelled when the model answers or at its cap.
 * @param id the task
 * @param leaseMs how long it ran attached
 * @param expectMs the model's own estimate, or null
 * @param capMs its cap
 */
export function fetchDetachedText(id: string, leaseMs: number, expectMs: number | null, capMs: number = FETCH_DETACHED_MAX_MS): string {
    const why = expectMs === null
        ? `No expect_ms was given, so the ${secs(leaseMs)} default applied and it is still running: estimate (expect_ms), investigate, or`
        : expectMs > FETCH_LEASE_MAX_MS
            ? `You expected ~${secs(expectMs)}, and a fetch runs attached for at most ${secs(FETCH_LEASE_MAX_MS)}, so it is running as expected: wait for it, or`
            : `You expected ~${secs(expectMs)} and it is still running: investigate the stall, or`;
    // The await's cap is TASK_AWAIT_MAX_MS, which is PY_LEASE_MAX_MS (sw-tasks.ts); this module stays free of the worker's.
    return `Detached: fetch_url detached as task ${id} after ${secs(leaseMs)}. It is cancelled when you answer, or at ${capText(capMs)} if that comes first, so await it before you answer if you need its result; `
        + `an await waits at most ${secs(PY_LEASE_MAX_MS)}. ${why} use the task tool (await, cancel). Its result arrives as a [task ${id} …] message.`;
}

/**
 * What a cancel did, in words the model reads: a fact, never a promise. Every stage of the worker fetch path takes the
 * call's abort (the request and its hops, the Markdown ladder, a rendered tab, the ask reader's model call), so a cancel
 * always reaches one; what was already sent may have reached the site, and the text claims nothing about that.
 */
export function fetchCancelText(): string {
    return "It was aborted: its request was cancelled and nothing of it is still running.";
}

/**
 * A task's text when its cap cancelled it.
 * @param id the task
 * @param cancel what the cancel did ({@link fetchCancelText})
 * @param capMs the cap
 */
export const fetchCapText = (id: string, cancel: string, capMs: number = FETCH_DETACHED_MAX_MS): string => `fetch_url task ${id} was cancelled at the ${capText(capMs)} cap: ${cancel}`;

/**
 * A worker-built run's tools with fetch_url's lease offered: `expect_ms`, and the description's sentence on detaching.
 * Applied only in `leasedFetchTool` (worker-tools.ts), the fetch_url a worker-built run is given, so a page-built
 * run's model is told of neither.
 * @param tools the run's tools as the model is sent them
 */
export function withFetchLease<T extends { name: string; description?: string; parameters?: unknown }>(tools: T[]): T[] {
    return tools.map((t) => {
        const params = t.parameters as { properties?: Record<string, unknown> } | undefined;
        if (t.name !== "fetch_url" || !params?.properties || "expect_ms" in params.properties) return t;
        return { ...t, description: `${t.description ?? ""} ${FETCH_DETACH_DESC}`.trim(), parameters: { ...params, properties: { ...params.properties, expect_ms: { type: "number", description: FETCH_EXPECT_PARAM } } } };
    });
}
