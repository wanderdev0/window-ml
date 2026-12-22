// crash-summary.ts — the sentence that stands where the answer would be when a page crash ended a turn: the loop writes it, and the transcript's answer count (msg-links.ts) skips it.

/** The summary of a turn a page crash ended, what the person reads where the answer would be. */
export const CRASH_SUMMARY = "The page in this run's tab crashed, so the turn ended.";
