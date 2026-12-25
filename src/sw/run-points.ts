// run-points.ts — the points a run's `@pt` tokens stand for, as the worker placed them: what a trusted click or type at a token uses.

import { defineState } from "../state-registry";

/** The most points kept per run; past it the oldest goes, and a click on it asks for a fresh locate. */
export const RUN_POINTS_MAX = 200;

/** One recorded point: the viewport CSS px the worker sent, and the tab and document it is about. */
interface RunPoint { x: number; y: number; tabId: number; documentId: string }

/** Per run, each token and the point the worker sent for it. */
const points = new Map<string, Map<string, RunPoint>>();   // see the defineState below

defineState({
    id: "run.points", scope: "run", realm: "worker", audience: "human", lostOn: ["worker-eviction", "navigation"], heldOnly: true,
    describe: "The point each of the run's `@pt` tokens stands for, as the worker placed it, with the tab and document it is about.",
    read: ({ runId }) => { const m = runId ? points.get(runId) : undefined; return m?.size ? [...m].map(([token, p]) => ({ token, ...p })) : undefined; },
});

/**
 * Record the point the worker asked the page to make `token` for. A token already recorded for the run keeps its first
 * point and is not recorded again.
 * @param runId the run
 * @param token the `@pt` token the page answered
 * @param p the point the worker sent, and the tab and document it is about
 * @returns false when the run already holds that token
 */
export function notePoint(runId: string, token: string, p: RunPoint): boolean {
    let m = points.get(runId);
    if (!m) points.set(runId, (m = new Map()));
    if (m.has(token)) return false;
    // Rounded as the page's own registry keeps it (util.ts `mintPoint`).
    m.set(token, { x: Math.round(p.x), y: Math.round(p.y), tabId: p.tabId, documentId: p.documentId });
    if (m.size > RUN_POINTS_MAX) m.delete(m.keys().next().value!);   // insertion order: the oldest
    return true;
}

/** The recorded point of `token` in this run on this tab, with the document it is about; null when the run holds none there. */
export function runPoint(runId: string, token: string, tabId: number): { x: number; y: number; documentId: string } | null {
    const p = points.get(runId)?.get(token.trim());
    return p && p.tabId === tabId ? { x: p.x, y: p.y, documentId: p.documentId } : null;
}

/** Forget a run's points (its worker tools are dropped). */
export function dropRunPoints(runId: string): void { points.delete(runId); }
