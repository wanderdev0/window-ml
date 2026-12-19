// page-pick.ts — what the composer's page chip says and may do for a session, as data: the chat page draws it with
// `PagePick` (page-chip.tsx) and the phone gets it in `SessionChrome.pagePick`, so the two ask one question. The phone
// bundles this file, so it imports nothing outside the folders mobile/metro.config.js reads; the state itself is
// worked out page-side (page-pick-state.ts).

/** The longest page label the chip carries. A page title is the page's own text, of any length. */
export const PAGE_LABEL_MAX = 80;

/** The composer's page chip for one session, as data (`pagePickState`). */
export interface PagePickState {
    /** The run is on a tab. */
    onTab: boolean;
    /** That tab's title, or its host, at most `PAGE_LABEL_MAX` characters; `"none"` with no tab. Untrusted text: draw it as text. */
    label: string;
    /** The run's turn is going (running, or waiting on an approval); a pick waits for it to end. */
    busy: boolean;
    /** This device may resume the session (`session.resume`), so the chip opens the picker. */
    canPick: boolean;
    /** The runtime can detach a run from its tab (`capabilities.detachTab`): the picker offers "No tab" to a run on one. */
    detachTab: boolean;
}

/** A page's host, which is what tells two of someone's tabs apart in one line. Falls back to the whole string,
 *  because a runtime's `page.url` is untrusted input and may not parse. */
export function hostOf(url: string): string {
    try { return new URL(url).host || url; } catch { return url; }
}

/** The page chip's "No tab" row on a run that HAS a tab (`capabilities.detachTab`): what choosing it does to the next turn. */
export const NO_TAB_ROW_DETACH = "No tab: the next turn runs with no page";

/** What choosing "No tab" for a run that HAS a tab does (the page chip's detach, TABLESS_RUN.md "As built, part 5"). */
const NO_TAB_TIP_DETACH_OPENING = "The run leaves its tab, which stays open as it is. Its next turn runs with no page: Python, fetching URLs, this session's files and tasks still work; it cannot read or act on a page until you bring it to a tab.";

/** The tip for the page chip's "No tab" row: what choosing it does, ending with how long the run's Python names are kept. `graceMin` is
 *  `capabilities.releaseGraceMin` (minutes; 0 is at once); absent, or not a finite non-negative number, gives the figure-free wording. */
export function noTabTipDetach(graceMin?: number): string {
    if (typeof graceMin !== "number" || !Number.isFinite(graceMin) || graceMin < 0) return NO_TAB_TIP_DETACH_OPENING + " If no one talks to it for a while, its Python names and saved values are let go; its transcript is kept.";
    if (graceMin === 0) return NO_TAB_TIP_DETACH_OPENING + " Its Python names and saved values are let go at once; its transcript is kept.";
    return NO_TAB_TIP_DETACH_OPENING + ` If no one talks to it for ${graceMin} ${graceMin === 1 ? "minute" : "minutes"}, its Python names and saved values are let go; its transcript is kept.`;
}

/** Whether the phone draws the closed tab's resume bar in the composer's place: a resumable run with no page chip. A
 *  chrome from an older page has no `pagePick`, so it keeps the bar it always drew. */
export function resumeBarShown(c: { canResume: boolean; pagePick?: PagePickState }): boolean {
    return c.canResume && !c.pagePick;
}

/** What the phone's page chip draws for one PagePickState: its words, its accessible name (null: the words are the name), and whether it is a button that opens the resume sheet. */
export interface PageChipView { text: string; label: string | null; button: boolean }

/** The phone's page chip for `p`, as data: plain words where this device may not pick or a run on a tab cannot be detached; the waiting sentence while a turn is going; otherwise the button. */
export function pageChipView(p: PagePickState): PageChipView {
    // A run on a tab is offered the picker only where the runtime can detach it; otherwise the chip just names the tab.
    if (!p.canPick || (p.onTab && !p.detachTab)) return { text: p.onTab ? p.label : "page: none", label: null, button: false };
    if (p.busy) return { text: `page: ${p.label} · after this turn`, label: `page: ${p.label} · picking a tab waits for the turn to end`, button: false };
    return { text: p.onTab ? `${p.label} ▾` : "page: none ▾", label: p.onTab ? "Pick a tab for this session, or no tab" : "Pick a tab for this session", button: true };
}
