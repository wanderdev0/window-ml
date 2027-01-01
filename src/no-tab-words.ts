// no-tab-words.ts — the two things the card of a `navigate` from a run with no tab says beside its address, for the worker that writes them and the panel that draws them.

/** The verb of a navigate that opens its own tab. */
export const OPEN_TAB_VERB = "open a new tab at";

/** What the card says when the extension may not run on the destination. */
export const noAccessText = (origin: string): string => `This browser does not let window.ml run on ${origin}, so the run could not continue there.`;
