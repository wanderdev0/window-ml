// page-url-shown.ts — the page URL a run's tools resolve against and its model may read, with privacy mode's gate 6
// applied whether or not the run has a live tab.

import { shownUrl } from "./run-covered";
import { tabPageUrl } from "./sw-runs";

/**
 * The page URL a run's tools may resolve against and the model may read (gate 6): its tab's URL, or with no live tab the
 * one the run stored; none when privacy mode covers the run (`shownUrl`).
 * @param runId the run
 * @param tabId the run's tab, or NO_TAB
 * @param stored the URL the run stored
 * @returns the URL, or "" when covered or not yet known
 */
export const pageUrlShown = (runId: string, tabId: number, stored: string | undefined): string =>
    shownUrl(runId, tabId, tabPageUrl.get(tabId) || stored || "");
