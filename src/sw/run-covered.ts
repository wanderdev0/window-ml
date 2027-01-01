// run-covered.ts — whether privacy mode covers a RUN: its tab, or any page URL the run is recorded at, so a run holding a
// tab id the switch no longer lists (a missed rebind, a close missed while the worker slept) is still covered by its page.

import type { SessionServer } from "../session/session-server";
import { bgRuns, tabPageUrl } from "./sw-runs";
import { coveredBy, onPrivacyChange, PrivacyRefused, privacyRefusal, privacyState, urlCovered, type PrivacyGate, type PrivacyState } from "./sw-privacy";
import { watchAddress } from "./tab-address";

let rowUrls: (hash: string) => string[] = () => [];   // state: plumbing — the session index's recorded-pages reader, bound once at worker start

/**
 * Bind the session index the run's row is read from (sw-sessions.ts, at worker start).
 * @param s the session server
 */
export function bindRunRows(s: SessionServer): void {
    rowUrls = (hash) => s.index.recordedUrls(hash);
}

/**
 * Every page URL a run is recorded at: where it started or last moved (`bgRuns` `p.pageUrl`), its session row's page and
 * current page (with what privacy mode took out of the row, `SessionIndex.recordedUrls`), and what its tab showed last
 * (`tabPageUrl`). Empty strings dropped.
 * @param runId the run, when the caller knows it
 * @param tabId the tab the caller is about to act on
 * @param extra URLs the caller read itself (the live tab's)
 * @returns the URLs, each once
 */
export function runPageUrls(runId: string | null | undefined, tabId: number | null | undefined, extra: readonly (string | undefined)[] = []): string[] {
    const all = [runId ? bgRuns.get(runId)?.p.pageUrl : undefined, ...(runId ? rowUrls(runId) : []), tabId != null ? tabPageUrl.get(tabId) : undefined, ...extra];
    return [...new Set(all.filter((u): u is string => typeof u === "string" && u !== ""))];
}

/**
 * Whether privacy mode covers a run (PRIVACY_MODE.md, "A run's tab id and its pages"): its tab is covered, or any page URL
 * the run is recorded at is one the switch holds ({@link runPageUrls}, {@link urlCovered}). The URLs are checked whatever
 * the tab id says. Over-covers on purpose: a run that left a page another tab now covers reads as covered. Fails closed.
 * @param runId the run, when the caller knows it
 * @param tabId the tab the caller is about to act on
 * @param extra URLs the caller read itself (the live tab's)
 * @returns true when no page of the run may be read or acted on
 */
export async function runCovered(runId: string | null | undefined, tabId: number | null | undefined, extra: readonly (string | undefined)[] = []): Promise<boolean> {
    try { return await runCoveredBy(await privacyState(), runId, tabId, extra); } catch { return true; }
}

/**
 * {@link runCovered} judged by a switch the caller holds, for one that is told of a change (`onPrivacyChange`): the run's
 * pages are read at the call, so the answer is for that switch even when it has changed again since.
 * @param s the switch
 * @param runId the run, when the caller knows it
 * @param tabId the tab the caller is about to act on
 * @param extra URLs the caller read itself (the live tab's)
 * @returns true when that switch covers the run
 */
export async function runCoveredBy(s: PrivacyState, runId: string | null | undefined, tabId: number | null | undefined, extra: readonly (string | undefined)[] = []): Promise<boolean> {
    try {
        if (coveredBy(s, tabId ?? Number.NaN)) return true;
        // A switch that holds no URL hash costs what the tab check alone costs.
        if (!Object.keys(s.urls).length && !s.pending.length) return false;
        for (const url of runPageUrls(runId, tabId, extra)) if (await urlCovered(url, s)) return true;
        return false;
    } catch { return true; }
}

/**
 * Throw {@link PrivacyRefused} (and log it) when privacy mode covers the run ({@link runCovered}): `refuseIfCovered`
 * judged by the run's recorded pages too.
 * @param gate the choke point
 * @param runId the run, when the caller knows it
 * @param tabId the tab the call is for
 * @param extra URLs the caller read itself (the live tab's)
 */
export async function refuseIfRunCovered(gate: PrivacyGate, runId: string | null | undefined, tabId: number | null | undefined, extra: readonly (string | undefined)[] = []): Promise<void> {
    if (!(await runCovered(runId, tabId, extra))) return;
    privacyRefusal(gate, { tabId, runId });
    throw new PrivacyRefused(gate);
}

/**
 * Judge runs against privacy mode from now until the returned function is called: by every value the switch takes
 * meanwhile, at that change, by every address the tab moves to, and once more at the end. So a cover that has ended by
 * then still counts.
 * @param runs the runs, null for the tab alone
 * @param tabId the tab they are on
 * @returns ends the watch, and answers whether privacy mode covered any of them at any time; call it whatever happened
 */
export function watchRunCover(runs: readonly (string | null | undefined)[], tabId: number): () => Promise<boolean> {
    let was = false;
    const judged: Promise<void>[] = [];
    const judge = (by: (run: string | null | undefined) => Promise<boolean>): void => { for (const run of runs) judged.push(by(run).then((c) => { if (c) was = true; })); };
    const unwatch = onPrivacyChange((s) => judge((run) => runCoveredBy(s, run, tabId)));
    const unwatchNav = watchAddress(tabId, (url) => judge((run) => runCovered(run, tabId, [url])));
    return async () => {
        judge((run) => runCovered(run, tabId));
        await Promise.all(judged);
        unwatch(); unwatchNav();
        await Promise.all(judged);   // a change told while the line above waited
        return was;
    };
}

/**
 * Do `work` (take a screenshot) only while privacy mode covers none of `runs`: not begun when one is covered, and what it
 * gave dropped, a failure too, when one was covered at any time while it was done ({@link watchRunCover}).
 * @param runs the runs, null for the tab alone
 * @param tabId the tab they are on
 * @param work does it
 * @returns what `work` gave or threw, or that privacy mode covered a run
 */
export async function whileUncovered<T>(runs: readonly (string | null | undefined)[], tabId: number, work: () => Promise<T>): Promise<{ ok: T } | { failed: unknown } | { covered: true }> {
    const covered = watchRunCover(runs, tabId);
    let before = false;
    for (const run of runs) before ||= await runCovered(run, tabId);
    const done = before ? null : await work().then((ok) => ({ ok }), (failed: unknown) => ({ failed }));
    return await covered() || !done ? { covered: true } : done;
}
