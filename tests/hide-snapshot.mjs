// hide-snapshot.mjs — the reader's `hiddenAt` for a test that has a hide rule: a snapshot over the rule, as production
// builds one over the worker's list (files-hide-rule.ts `at`).

/**
 * A `HideSnapshot` (ranged-reader.ts) over a per-path rule. The store asks the snapshot inside its IndexedDB transaction,
 * where nothing may be awaited, so the rule must answer synchronously: an `async` rule is refused here, at the call, and
 * an answer that is not `false` (a thenable from a plain function, a throw) counts as hidden there, as agent-files.ts
 * `HidePredicate` says.
 * @param rule `(session, path) => boolean`, over volume paths (`agent/d/x.txt`)
 * @returns `(session) => Promise<(path) => boolean>`
 * @throws {TypeError} when `rule` is an async function
 */
export function snapshotOf(rule) {
    if (typeof rule !== "function" || rule.constructor?.name === "AsyncFunction") throw new TypeError("snapshotOf: the hide rule must be a synchronous function; the store cannot await it");
    return async (session) => (path) => rule(session, path);
}
