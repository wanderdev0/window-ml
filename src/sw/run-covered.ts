// run-covered.ts — whether privacy mode covers a RUN: its tab, or any page URL the run is recorded at, so a run holding a
// tab id the switch no longer lists (a missed rebind, a close missed while the worker slept) is still covered by its page.

import type { SessionServer } from "../session/session-server";
import { bgRuns, hydrationDone, tabPageUrl } from "./sw-runs";
import { awaitsHash, coveredBy, coveredNow, fillHashes, holdsPages, onPrivacyChange, PrivacyRefused, privacyRefusal, privacyState, storedUrlCheck, urlCovered, urlCoveredNow, type PrivacyGate, type PrivacyState } from "./sw-privacy";
import { watchAddress } from "./tab-address";

let rowUrls: (hash: string) => string[] = () => [];   // state: plumbing — the session index's recorded-pages reader, bound once at worker start

let restored = false;   // state: plumbing — whether the runs and the session rows are back in memory, so that no record means none

/**
 * Bind the session index the run's row is read from (sw-sessions.ts, at worker start).
 * @param s the session server
 * @param loaded settles when the index's rows are back in memory
 */
export function bindRunRows(s: SessionServer, loaded: Promise<unknown>): void {
    rowUrls = (hash) => s.index.recordedUrls(hash);
    restored = false;
    void Promise.allSettled([hydrationDone, loaded]).then(() => { restored = true; });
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
    try {
        return await runCoveredBy(await privacyState(), runId, tabId, extra);
    } catch { return true; }
}

/**
 * {@link runCovered} with no wait, for a path that cannot await (a synchronous read of the page URL a tool resolves
 * against): the same pages, judged by the switch this worker holds and by answers filled earlier ({@link warmRunCover}).
 * What is not known yet is covered: a switch not read, runs not restored, a URL with no answer, which starts its fill.
 * @param runId the run; undefined, written out, for a caller that has none
 * @param tabId the tab the run is on, or NO_TAB
 * @param extra URLs the caller holds itself
 * @returns true when no page of the run may be read
 */
export function runCoveredNow(runId: string | undefined, tabId: number, extra: readonly (string | undefined)[] = []): boolean {
    if (coveredNow(tabId)) { void privacyState().catch(() => undefined); return true; }
    if (!holdsPages()) return false;
    if (!restored) return true;
    // Every URL is looked up, so that one call starts every fill that is missing.
    try { return runPageUrls(runId, tabId, extra).map(urlCoveredNow).includes(true); } catch { return true; }
}

/**
 * A page's URL as the MODEL may read it (gate 6): none for a run privacy mode covers ({@link runCoveredNow}), which reads
 * as no page. With no wait, so a relative URL resolved against it fails rather than resolving against the covered page.
 * @param runId the run the URL is read for; undefined, written out, for a caller that has none
 * @param tabId the tab the run is on, or NO_TAB
 * @param url the URL as the worker knows it
 * @returns the URL, or "" when covered or not yet known
 */
export const shownUrl = (runId: string | undefined, tabId: number, url: string): string => (url && !runCoveredNow(runId, tabId, [url]) ? url : "");

/**
 * Fill the answers {@link runCoveredNow} reads, where the caller can still wait: before the last wait ahead of the
 * synchronous check, so that a change of the switch in between is seen by it.
 * @param runId the run
 * @param tabId the tab it is on, or NO_TAB
 * @param extra URLs the caller holds itself
 * @returns when filled, and it never rejects; undefined when the switch holds no page, so that a caller then waits for nothing
 */
export function warmRunCover(runId: string | undefined, tabId: number, extra: readonly (string | undefined)[] = []): Promise<void> | undefined {
    if (!holdsPages()) return undefined;
    return (async () => { await Promise.all(runPageUrls(runId, tabId, extra).map(storedUrlCheck)); })().catch(() => undefined);
}

/**
 * A switch with the URL hashes its covered tabs still wait for, read from the switch once they are stored.
 * @param s the switch
 * @returns it with every tab's hash; null when one did not come (the cover or its tab ended first, or the tab shows no URL)
 */
async function withHashes(s: PrivacyState): Promise<PrivacyState | null> {
    const { tabs, urls } = await fillHashes(s);
    const all = { ...s, urls: { ...Object.fromEntries(s.tabs.flatMap((id) => urls[id] ? [[id, urls[id]]] : [])), ...s.urls } };
    // A listed tab that is not open is on no page; one the switch no longer lists may have been on any.
    return s.tabs.some((id) => !all.urls[id] && !tabs.includes(id)) || awaitsHash(all) ? null : all;
}

/**
 * {@link runCovered} judged by a switch the caller holds, for one that is told of a change (`onPrivacyChange`): the run's
 * pages are read at the call, so the answer is for that switch even when it has changed again since. A covered tab with no
 * URL hash yet is waited for, and may be on any page the run is recorded at when its hash does not come.
 * @param s the switch
 * @param runId the run, when the caller knows it
 * @param tabId the tab the caller is about to act on
 * @param extra URLs the caller read itself (the live tab's)
 * @returns true when that switch covers the run
 */
export async function runCoveredBy(s: PrivacyState, runId: string | null | undefined, tabId: number | null | undefined, extra: readonly (string | undefined)[] = []): Promise<boolean> {
    try {
        if (coveredBy(s, tabId ?? Number.NaN)) return true;
        // A switch that holds no URL hash, and waits for none, costs what the tab check alone costs.
        const waits = awaitsHash(s);
        if (!waits && !Object.keys(s.urls).length && !s.pending.length) return false;
        const urls = runPageUrls(runId, tabId, extra);
        if (!urls.length) return false;
        const by = waits ? await withHashes(s) : s;
        if (!by) return true;
        for (const url of urls) if (await urlCovered(url, by)) return true;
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
