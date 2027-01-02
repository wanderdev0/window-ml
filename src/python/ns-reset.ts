// ns-reset.ts — what a run is told, and what a person reads, when the run's Python namespace was dropped: the words for each reason, the model's line, and the resume divider's Python line.

import type { NeutralMessage, SessionResumedPython } from "../contract";
import type { NsDropped, SessionHistory } from "../session/session-store";

/** The model's words and the person's for each reason a namespace is dropped (offscreen.ts `dropNamespace`, sw-sessions.ts `NS_DROP_REASONS`). */
const NS_RESET_WORDS: Readonly<Record<string, { model: string; person: string }>> = {
    "timeout": { model: "timeout", person: "a cell ran past its time limit" },
    "start-timeout": { model: "start-timeout", person: "Python took too long to start" },
    "stopped": { model: "stopped", person: "a cell was stopped" },
    "library-removed": { model: "library-removed", person: "a library it used was removed" },
    "install-deadline": { model: "install-deadline", person: "a package install ran out of time" },
    "kernel-death": { model: "the interpreter crashed", person: "the interpreter crashed" },
    "crashed": { model: "crashed", person: "the Python sandbox stopped unexpectedly" },
    "idle": { model: "idle (python_exec keep: true holds it through long waits)", person: "it sat idle" },
    "idle-between-turns": { model: "idle between turns", person: "it sat idle between turns" },
    "tab-closed": { model: "tab-closed", person: "it had no tab and no one came back to it in time" },
    "archived": { model: "the session was archived", person: "the session was archived" },
    "person": { model: "stopped by the person", person: "it was stopped by hand" },
};

/**
 * The words for why a namespace was dropped, for the model (its cell line and resume note) or for a person (the resume
 * divider). A reason not in the table is given as itself, never as "unknown".
 * @param reason the drop's reason slug
 * @param audience who reads it
 * @returns the words
 */
export function nsResetWords(reason: string, audience: "model" | "person"): string {
    return Object.hasOwn(NS_RESET_WORDS, reason) ? NS_RESET_WORDS[reason]![audience] : reason;
}

/**
 * The reason of a record a build that wrote none for an archived session is given when the session comes back: its run
 * called Python, and why and when its names went is not known. It is told with no time and no reason.
 */
export const NS_UNRECORDED = "unrecorded";

/** Whether `reason` is one {@link nsResetWords} has words for. */
export const knownNsReset = (reason: string): boolean => Object.hasOwn(NS_RESET_WORDS, reason);

/**
 * The line a run's first cell after its namespace was dropped opens with (docs/spec/PYTHON_DIALECT.md, "Lifetime and loss").
 * @param at when it was dropped, in ms
 * @param reason the drop's reason slug
 * @returns `namespace reset at <ISO>: <the model's words>`, or with neither for {@link NS_UNRECORDED}
 */
export const nsResetLine = (at: number, reason: string): string => reason === NS_UNRECORDED ? "namespace reset: names defined in earlier cells are gone" : `namespace reset at ${new Date(at).toISOString()}: ${nsResetWords(reason, "model")}`;

/**
 * Whether a run ever called `python_exec`, from its message histories: only then did it have names to lose. A call with
 * no result counts (it was cut off, and its cell may have run), and so does one the person refused.
 * @param histories each copy of the run's messages held (the saved one, a newer snapshot); an absent one holds nothing
 * @returns true when any of them holds a call
 */
export function calledPython(...histories: (readonly NeutralMessage[] | undefined)[]): boolean {
    return histories.some((h) => h?.some((m) => m.tool_calls?.some((c) => c.name === "python_exec")));
}

/**
 * What the resume divider says of a run's Python, from what was asked: whether the run offers `python_exec`, whether
 * the offscreen document holds its namespace (and how many names), the session's stored drop record, and whether the
 * run ever called it. A held namespace wins over a record, which is kept for good and older than the names held now.
 * @param offers whether the run offers `python_exec`
 * @param ns what the offscreen document answered; `saved` when it holds none and a saved state is on disk: nothing is said of it
 * @param record the session's stored drop record, if any
 * @param called whether the run ever called `python_exec` ({@link calledPython}); without a namespace or a record, a run
 *   that never did lost nothing
 * @returns the event's `python`, or undefined when the run has no Python or never used it
 */
export function resumePython(offers: boolean, ns: { held: boolean; count?: number; saved?: true }, record: { at: number; reason: string; names?: string[]; total?: number } | undefined, called: boolean): SessionResumedPython | undefined {
    if (!offers) return undefined;
    if (ns.held) return { kept: typeof ns.count === "number" ? { count: ns.count } : {} };
    if (ns.saved) return undefined;   // whether it comes back is known once its next cell runs, which says so
    if (record?.reason === NS_UNRECORDED) return { gone: true, at: record.at };
    if (record) return { reset: { at: record.at, reason: record.reason, ...(record.names ? { names: record.names } : {}), ...(record.total !== undefined ? { total: record.total } : {}) } };
    return called ? { gone: true } : undefined;
}

/**
 * The history the archive stores. A namespace the run still has when its session is archived goes with the session, and
 * nothing else would say so once it is back.
 * @param history the session's history
 * @param had whether the run's namespace was held, or saved on disk
 * @param at when the session is archived, in ms
 * @returns the history, its loss recorded in place of any older one when there is one
 */
export function archivedHistory(history: SessionHistory | null, had: boolean, at: number): SessionHistory | null {
    return had && history?.kind === "agent" ? { ...history, nsDropped: { at, reason: "archived" } } : history;
}

/**
 * The history brought back from the archive. One with a Python call and no record of its names' loss gets
 * {@link NS_UNRECORDED}: an archived session holds no namespace, and a build before this one wrote no record.
 * @param history the history as the archive held it
 * @param at now, in ms: what tells this loss from another once it is told
 */
export function unarchivedHistory(history: SessionHistory | null, at: number): SessionHistory | null {
    if (history?.kind !== "agent" || history.nsDropped || !calledPython(history.messages)) return history;
    return { ...history, nsDropped: { at, reason: NS_UNRECORDED } satisfies NsDropped };
}

/** The most names the divider lists; the rest are counted. */
export const RESUME_NAMES_SHOWN = 3;
/** The longest name or unknown reason the divider shows, in characters, "…" included. */
export const RESUME_TEXT_MAX = 40;

/** `s` cut to {@link RESUME_TEXT_MAX} characters (code points, so no half pair), its last one "…" when cut. */
function cut(s: string): string {
    const cps = Array.from(s);
    return cps.length <= RESUME_TEXT_MAX ? s : `${cps.slice(0, RESUME_TEXT_MAX - 1).join("")}…`;
}

/**
 * The resume divider's Python line, in pieces around the time of a reset, so the transcript draws its own stamp there
 * and an export writes the ISO time: `lead`, then the time when `at` is set, then `tail`. Plain text, always: a name is
 * the cell's own text and is never parsed.
 * @param py the event's `python`
 * @returns the pieces
 */
export function pythonResumeParts(py: SessionResumedPython): { lead: string; at?: number; tail: string } {
    if ("kept" in py) {
        const n = py.kept.count;
        if (n === undefined) return { lead: "Python: kept its names", tail: "" };
        if (n === 0) return { lead: "Python: kept, no names yet", tail: "" };
        return { lead: `Python: kept ${n} name${n === 1 ? "" : "s"}`, tail: "" };
    }
    if ("reset" in py) {
        const { at, reason, names, total } = py.reset;
        if (!knownNsReset(reason)) return { lead: "Python: started fresh at ", at, tail: ` (${cut(reason)})` };
        const shown = (names ?? []).slice(0, RESUME_NAMES_SHOWN).map(cut);
        const more = Math.max(0, (total ?? names?.length ?? 0) - shown.length);
        const list = shown.length ? ` (${shown.join(", ")}${more ? ` and ${more} more` : ""})` : "";
        return { lead: "Python: started fresh at ", at, tail: `, because ${nsResetWords(reason, "person")}${list}` };
    }
    return { lead: "Python: started fresh; why is not recorded", tail: "" };
}

/**
 * The divider's Python line as one string, the time written as ISO: what the exports print.
 * @param py the event's `python`
 * @returns the line
 */
export function pythonResumeText(py: SessionResumedPython): string {
    const p = pythonResumeParts(py);
    return `${p.lead}${p.at !== undefined ? new Date(p.at).toISOString() : ""}${p.tail}`;
}

/**
 * Whether `v` is a well-formed `DebugSessionResumed.python`: what the session index checks before a note enters the
 * stream, since a page-forwarded note is untrusted and the divider reads every field. Names and reason are strings of
 * bounded length (at most 50 names), `at` a finite time, counts non-negative integers.
 * @param v the field as it arrived
 * @returns true when the divider can read it
 */
export function isResumePython(v: unknown): v is SessionResumedPython {
    if (!v || typeof v !== "object") return false;
    const o = v as Record<string, unknown>;
    const count = (n: unknown) => n === undefined || (Number.isSafeInteger(n) && (n as number) >= 0);
    const text = (s: unknown) => typeof s === "string" && s.length <= 256;
    if ("kept" in o) return !!o.kept && typeof o.kept === "object" && count((o.kept as { count?: unknown }).count);
    if ("reset" in o) {
        const r = o.reset as { at?: unknown; reason?: unknown; names?: unknown; total?: unknown } | null;
        return !!r && typeof r === "object" && typeof r.at === "number" && Number.isFinite(r.at) && text(r.reason) && count(r.total)
            && (r.names === undefined || (Array.isArray(r.names) && r.names.length <= 50 && r.names.every(text)));
    }
    return o.gone === true && (o.at === undefined || (typeof o.at === "number" && Number.isFinite(o.at)));
}
