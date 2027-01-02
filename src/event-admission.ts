// event-admission.ts — which session events a page may add to a session the worker also speaks for.

import type { SiteRunEvent } from "./contract/contract-debug";

/** What a receiver knows about the session a page's event names: the worker has not spoken for it (`none`), it hosts
 *  a run the page built (`hosts`), or it built the run or emits its whole lifecycle itself (`owns`). */
export type WorkerClaim = "none" | "hosts" | "owns";

/** The events the page side of a page-built run emits itself while the worker hosts the loop: the start, and the
 *  result it assembles from the page's own run record. Not a follow-up message (`agent-say`): the worker shows every
 *  turn of a run it hosts itself, a page's with the site's name and the person's as theirs (Q2a), so a page cannot draw
 *  its own message as the person's. Every other event about such
 *  a run (a step, a gate, a stream, a turn) is produced only by the worker. */
const PAGE_LIFECYCLE: ReadonlySet<string> = new Set(["agent", "agent-result"]);

/** The kinds only the worker writes about a site's agent (contract-debug.ts `SiteRunEvent`): a start card, its outcome,
 *  the mark that a run is a site's, the site's turns shown with its name, a detached call's result, a detached task's ask, the names a detached cell set, its wait for the
 *  person, a quiet note, the run's sub-call total when it grew after its turn. A page
 *  that could write one could draw a start card the worker never raised, or a turn the person never sent. */
export const WORKER_ONLY_KINDS: ReadonlySet<SiteRunEvent["kind"]> = new Set<SiteRunEvent["kind"]>(["agent-spend", "agent-start-ask", "agent-start-decided", "agent-site", "agent-person", "agent-wait", "agent-site-say", "agent-task-say", "agent-notice-say", "agent-tasks", "agent-note", "agent-task-ask", "agent-step-names", "agent-crashed", "agent-step-views"]);

/**
 * Whether a page-sent event may enter a session. A page that could write into a run the worker hosts could draw a step
 * the run never took, rewrite the call an approval prompt shows, or finish a run that is still waiting
 * (docs/spec/SITE_ACCESS.md, attacks 15 and 16). The shell asks this before an event reaches the card or the sidebar,
 * and the worker before one reaches the session index or a DevTools panel; each answers `claim` from what it saw.
 * @param kind the event's `kind`
 * @param claim what the receiver knows about the worker's part in the session
 * @param endWithheld whether a page was refused the answer of a turn of this run: no page writes an end of it from then
 *   on, whatever the claim. An end names no turn, so one for a later turn could pass for the refused one's
 * @returns true when the page may add it
 */
export function pageMayWrite(kind: unknown, claim: WorkerClaim, endWithheld = false): boolean {
    if (endWithheld && kind === "agent-result") return false;
    if (typeof kind === "string" && WORKER_ONLY_KINDS.has(kind as SiteRunEvent["kind"])) return false;
    if (claim === "owns") return false;
    if (claim === "hosts") return typeof kind === "string" && PAGE_LIFECYCLE.has(kind);
    return true;
}

/**
 * An event whose asks carry no `values` and no `at`: what a page's dump holds, and what a page may add. They are what a
 * cell's variables held and where the cell is stopped, shown to the person beside the call; a page reads none and says none.
 * @param ev any event
 * @returns a copy when an ask has some; the event itself is untouched
 */
export function withoutAskValues<T>(ev: T): T {
    const e = ev as { asks?: unknown; ask?: unknown } | null;
    const has = (a: unknown): boolean => !!a && typeof a === "object" && ("values" in a || "at" in a);
    const bare = (a: unknown): unknown => { if (!has(a)) return a; const { values: _v, at: _at, ...r } = a as { values?: unknown; at?: unknown }; return r; };
    if (!e || typeof e !== "object" || !((Array.isArray(e.asks) && e.asks.some(has)) || has(e.ask))) return ev;
    return { ...e, ...(Array.isArray(e.asks) ? { asks: e.asks.map(bare) } : {}), ...("ask" in e ? { ask: bare(e.ask) } : {}) } as T;
}

/** A PAGE's event with the fields only the worker may say removed: why a call asks (`askWhy`, an ask's `why`) is the
 *  extension's voice, so a page cannot write it onto its own run's card either, and what its asks held goes with it
 *  (`withoutAskValues`). Both the worker and the shell pass every event a page sends through here. A copy; the event is
 *  untouched. */
export function withoutPageWhy<T>(ev: T): T {
    const e = withoutAskValues(withoutPageCuts(ev)) as { askWhy?: unknown; usesNames?: unknown; asks?: unknown; ask?: unknown } | null;
    if (!e || typeof e !== "object") return e as T;
    const has = (a: unknown): boolean => !!a && typeof a === "object" && "why" in a;
    const bare = (a: unknown): unknown => { if (!has(a)) return a; const { why: _y, ...r } = a as { why?: unknown }; return r; };
    const { askWhy: _w, usesNames: _n, ...rest } = e;
    return { ...rest, ...(Array.isArray(rest.asks) ? { asks: rest.asks.map(bare) } : {}), ...(has(rest.ask) ? { ask: bare(rest.ask) } : {}) } as T;
}

/** A PAGE's event with what only the worker may write removed: the scrub's cuts (a step's `redactions` and
 *  `strippedInside`, a turn's `display.cuts`), a python_exec step's `edits`, and a step's `views` and view copy. Only the worker's scrub
 *  says where it cut, and a view draws a pill there, so a page that could supply one could dress its own
 *  `[REDACTED:<NAME>]` as the extension's (SECRET_HANDLES.md, "Where the scrub cut"). Only the worker's close says what
 *  a cell changed, and the sidebar draws `edits` as the extension's diff of the person's own files, so a page that could
 *  supply one could dress its own diff as the extension's (FILE_ATTACHMENTS.md, "A cell's edits as diffs"). Only the
 *  worker's run host records a compiled view, and a page that could supply one could have its own text drawn with the
 *  copied-value mark (PROVENANCE_TEMPLATES.md, "State"); for the same reason only the worker's loop writes the copy a view
 *  draws against (`viewCopy`, `viewCopyChars`). Only the worker reads what a page offered a run (`pageTools`), and a page
 *  that could supply it could name another origin's tools. Only the worker says which names a cell set (`names`), and the
 *  panel's jump to a definition follows them. A copy when anything is removed; the event is untouched. */
export function withoutPageCuts<T>(ev: T): T {
    const e = ev as { redactions?: unknown; strippedInside?: unknown; edits?: unknown; views?: unknown; viewCopy?: unknown; viewCopyChars?: unknown; pageTools?: unknown; names?: unknown; display?: unknown } | null;
    if (!e || typeof e !== "object") return ev;
    const d = e.display as { cuts?: unknown } | null | undefined;
    const displayCut = !!d && typeof d === "object" && "cuts" in d;
    if (!("redactions" in e) && !("strippedInside" in e) && !("edits" in e) && !("views" in e) && !("viewCopy" in e) && !("viewCopyChars" in e) && !("pageTools" in e) && !("names" in e) && !displayCut) return ev;
    const { redactions: _r, strippedInside: _s, edits: _e, views: _v, viewCopy: _vc, viewCopyChars: _vn, pageTools: _pt, names: _nm, ...rest } = e;
    if (displayCut) { const { cuts: _c, ...dr } = d!; (rest as { display?: unknown }).display = dr; }
    return rest as T;
}

/** The session an event belongs to: its `session.hash`, or its `id` for an event that carries no session. */
export function eventSession(ev: unknown): string | undefined {
    const e = ev as { id?: unknown; session?: { hash?: unknown } } | null;
    const h = e?.session?.hash ?? e?.id;
    return typeof h === "string" ? h : undefined;
}
