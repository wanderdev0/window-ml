// detach-limit.ts — how long a worker-built run's call may block before it moves to the background, per tool: the one copy of the rule a surface draws beside a running step's time.

// The executors apply it themselves (sw-python-task.ts `leaseCell`, sw-fetch-task.ts `leaseFetch`), from the same
// constants. These are build-time defines, so the figure is only right for a session on this build's own runtime: the
// caller checks that, and that the run's tool offers `expect_ms` at all (a page-built run's does not, and it never
// detaches).
//
// NOT ANSWERED, on purpose: `exec`. It detaches only in an isolated world, and nothing a step carries says which world
// it runs in. An `ml.sh` command is not a step of its own.

import { PY_LEASE_MAX_MS, PY_LEASE_MS } from "../python/py-lease";
import { execExpectMs } from "./exec-lease";
import { FETCH_LEASE_MAX_MS, FETCH_LEASE_MS } from "./fetch-lease";

/** A running call's limit: `ms` is when it moves to the background; `expected` is the model's own figure, or null. */
export interface DetachLimit { ms: number; expected: number | null }

/** Half of the smallest cap a person can set on a background task (1 minute): no setting brings a cell's limit under it. */
const UNDER_ANY_CAP_MS = 30_000;

/**
 * The limit on a tool call, or null where it is not known.
 * @param tool the step's tool
 * @param expectArg the call's `expect_ms` argument
 * @param capMin `detachedTaskMaxMin`, where the surface has the setting: a python cell's limit is never past half of it.
 *   Without it, only a limit no setting could lower is answered
 */
export function detachLimit(tool: string | undefined, expectArg: unknown, capMin?: number): DetachLimit | null {
    const expected = execExpectMs(expectArg);
    if (tool === "fetch_url") return { ms: Math.min(expected ?? FETCH_LEASE_MS, FETCH_LEASE_MAX_MS), expected };
    if (tool !== "python_exec") return null;
    const ms = Math.min(expected ?? PY_LEASE_MS, PY_LEASE_MAX_MS);
    if (capMin !== undefined) return { ms: Math.min(ms, Math.floor((capMin * 60_000) / 2)), expected };
    return ms <= UNDER_ANY_CAP_MS ? { ms, expected } : null;
}
