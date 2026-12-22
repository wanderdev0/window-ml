// page-url-shown.ts — the page URL a run's tools resolve against and its model may read, with privacy mode's gate 6
// applied whether or not the run has a live tab.

import { isNoTab } from "./no-tab";
import { shownUrl, storedUrlShown } from "./sw-privacy";
import { tabPageUrl } from "./sw-runs";

/**
 * The page URL a run's tools may resolve against and the model may read (gate 6): its tab's URL, none for a covered tab
 * (`shownUrl`); with NO live tab, the stored URL as privacy answers for it by its hash (`storedUrlShown`), since there is
 * no tab to key on and the stored page may be one the person covered.
 * @param tabId the run's tab, or NO_TAB
 * @param stored the URL the run stored
 * @returns the URL, or "" when covered or not yet known
 */
export const pageUrlShown = (tabId: number, stored: string | undefined): string =>
    isNoTab(tabId) ? storedUrlShown(stored ?? "") : shownUrl(tabId, tabPageUrl.get(tabId) || stored || "");
