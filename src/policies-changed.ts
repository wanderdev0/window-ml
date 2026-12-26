// policies-changed.ts — the name of the worker's empty signal to extension pages that a policy changed.

/** Sent by the worker to extension pages (never to a tab) after any policy changes; it carries nothing else. */
export const POLICIES_CHANGED = "POLICIES_CHANGED";
