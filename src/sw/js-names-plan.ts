// js-names-plan.ts — what the names a run holds mean for its next exec: refused, run in the run's scope, or neither.

// docs/spec/ONE_EXECUTOR.md section 9. Pure: the record in, the decision, the new record and the texts out. The store is
// sw-js-names.ts. The record holds no value, so nothing here can leak one; the copies pass through on their shelf.

import { mayKeep, type NameKind, type ScriptNames } from "./js-names";
import type { NamesReport } from "./js-scope";
import type { CopyShelf } from "./js-names-copies";
import type { SurveyLeft } from "../readonly-exec";
import type { UsedName } from "../contract";

/** The most names a run holds (provisional). */
export const NAMES_MAX = 256;
/** The most names one text lists. */
const LISTED = 8;

/** The isolated world a run's live names are in: gone when either changes. */
export interface HomeWorld { documentId: string; how: "userScripts" | "cdp"; /** Its tab, for the idle release only. */ tabId?: number }

/** Why a run's names went: the page, the mechanism behind the world, or the idle time (its minutes). */
export type LossReason = "page" | "world" | { idleMin: number };

/** One kept name. */
export interface KeptName {
    kind: NameKind;
    /** The session-wide number of the step that last wrote it; null when it is not known. */
    step: number | null;
    /** A read-only exec's: its value is its copy, and no world holds it. Absent: it is live in the home world. */
    data?: true;
    /** Of a `data` name: where its copy may be read. Absent, anywhere. A place (`placeOf`), that site's pages and the
     *  worker: it holds data of that site. "none", the worker only: it holds something of a home name's or of `ml`'s. */
    reach?: string;
}

/** The place a page's data belongs to: its origin, or for a page without one its document. */
export function placeOf(url: string, documentId: string | undefined): string {
    try { const { origin } = new URL(url); if (origin !== "null") return origin; } catch { /* no place by its address */ }
    return documentId ? `document ${documentId}` : "none";
}

/** What the worker knows of one run's names, as session storage holds it. */
export interface NamesRecord {
    v: 1;
    names: Record<string, KeptName>;
    /** The key to them in the isolated world (js-scope.ts), made with the run's first isolated exec. */
    key?: string;
    /** Where they live. Absent while there is none. */
    world?: HomeWorld;
    /** Names that went and were not declared again, each with why. */
    lost: Record<string, LossReason>;
    /** The next exec is still to be told of these. */
    untold: string[];
    /** Names an exec declared in the page's world, which keeps none: only for the hint a later ReferenceError gets. */
    page: string[];
    /** Names a read-only exec declared as something that has no copy (an element, a function): only for that hint too. */
    unkept: string[];
    /** Names the home world may still hold from before a read-only exec replaced or deleted them: the next home exec
     *  drops them there first. */
    stale: string[];
}

/** A record of nothing. The maps have no prototype: a name may be `constructor`. */
export const emptyRecord = (): NamesRecord => ({ v: 1, names: Object.create(null), lost: Object.create(null), untold: [], page: [], unkept: [], stale: [] });

const copyOf = (r: NamesRecord): NamesRecord => ({
    ...r, names: Object.assign(Object.create(null), r.names), lost: Object.assign(Object.create(null), r.lost), untold: [...r.untold], page: [...r.page], unkept: [...r.unkept ?? []], stale: [...r.stale ?? []],
});

/** A stored record as this code reads it: anything else is a record of nothing, as a run from an older build has. */
export function readRecord(v: unknown): NamesRecord {
    const r = v as NamesRecord | undefined;
    return r && r.v === 1 && r.names && r.lost && Array.isArray(r.untold) && Array.isArray(r.page) ? copyOf(r) : emptyRecord();
}

/** The record after every live name went. A read-only exec's names are in no world, so they stay. */
export function lose(r: NamesRecord, reason: LossReason): NamesRecord {
    const out = copyOf(r), gone = Object.keys(r.names).filter((n) => !r.names[n].data);
    for (const n of gone) { out.lost[n] = reason; delete out.names[n]; }
    out.untold = [...new Set([...out.untold, ...gone])];
    out.stale = [];
    delete out.world;
    return out;
}

/** The record after a run's names waited their idle time out: all of them, a read-only exec's too. Their world is still
 *  there, so the next home exec drops them in it first, if the release could not. */
export function loseIdle(r: NamesRecord, idleMin: number): NamesRecord {
    const out = copyOf(r), gone = Object.keys(r.names);
    for (const n of gone) out.lost[n] = { idleMin };
    out.untold = [...new Set([...out.untold, ...gone])];
    out.stale = [...new Set([...out.stale, ...homeOf(r)])];
    out.names = Object.create(null);
    return out;
}

/** The record as of the world an exec would run in now: names of another document or mechanism are gone. */
export function settle(r: NamesRecord, now: HomeWorld): NamesRecord {
    if (!r.world) return r;
    if (r.world.documentId !== now.documentId) return lose(r, "page");
    return r.world.how !== now.how ? lose(r, "world") : r;
}

const why = (l: LossReason): string => l === "page" ? "the page changed" : l === "world" ? "the isolated world was replaced" : `idle for ${l.idleMin} min`;
const quoted = (names: readonly string[]): string => {
    const shown = names.slice(0, LISTED).map((n) => `\`${n}\``).join(", ");
    return names.length > LISTED ? `${shown}, and ${names.length - LISTED} more` : shown;
};

/** The first kept name a script uses or deletes, which is what sends it to the isolated world; undefined when none. */
export function keptNameIn(s: ScriptNames | null, r: NamesRecord): string | undefined {
    return s ? [...s.uses, ...s.deletes].find((n) => n in r.names) : undefined;
}

/** Every kept name a script uses. */
export const usedNames = (s: ScriptNames | null, r: NamesRecord): string[] => s ? s.uses.filter((n) => n in r.names) : [];

/** The kept names a step records for its script, each with the step that last wrote it: those it uses or deletes, and
 *  every one when it uses one and mentions `eval` or `Function`, through which it could read any. */
export function stepNames(s: ScriptNames | null, r: NamesRecord): UsedName[] {
    if (!s) return [];
    const seen = [...new Set([...s.uses, ...s.deletes])].filter((n) => n in r.names);
    return (seen.length && s.dynamic ? Object.keys(r.names) : seen).map((name) => ({ name, step: r.names[name].step }));
}

/** Where a survey may run and what it leaves may go, by the names it uses. */
export interface SurveyReach {
    /** Whether a page of `place` may be given them. */
    mayEnter: (place: string) => boolean;
    /**
     * The reach of what it leaves.
     * @param place the page it ran in; undefined in the worker
     */
    leaves: (place?: string) => string | undefined;
}

/**
 * The reach rule: a home name's copy, and what a script made of one or of `ml`, enters no page; a page's data enters
 * only pages of its own place.
 */
export function surveyReach(s: ScriptNames, r: NamesRecord): SurveyReach {
    const from = new Set(usedNames(s, r).map((n) => r.names[n].data ? r.names[n].reach : "none"));
    from.delete(undefined);
    return {
        mayEnter: (place) => [...from].every((f) => f !== "none" && f === place),
        leaves: (place) => place ?? (s.uses.includes("ml") || from.size > 1 ? "none" : [...from][0]),
    };
}

/**
 * Why a script's names stop it before it runs, or null.
 * @param s what the script does with names; null (it does not parse) is the engine's to report
 * @param r the run's record, settled
 */
export function namesRefusal(s: ScriptNames | null, r: NamesRecord): string | null {
    if (!s) return null;
    const gone = s.uses.filter((n) => !s.typeofOnly.includes(n)).concat(s.deletes).find((n) => n in r.lost && !(n in r.names) && !declares(s, n));
    if (gone !== undefined) return `Error: \`${gone}\` from an earlier exec is gone: ${why(r.lost[gone])}. Nothing ran. Declare it again.`;
    for (const n of s.deletes) {
        if (declares(s, n)) return `Error: \`delete ${n}\`: this script declares \`${n}\`, and delete drops only a name from an earlier exec. Nothing ran. Put it inside { } to not keep it.`;
        if (!(n in r.names)) return `Error: \`delete ${n}\`: no earlier exec left a name \`${n}\`. Nothing ran.`;
    }
    return null;
}

const declares = (s: ScriptNames, name: string): boolean => s.declared.some((d) => d.name === name);

/**
 * The lines the next exec is told of names that went, one per reason, and the record with them told. A name the script
 * declares itself is not news.
 */
export function tellLost(r: NamesRecord, s: ScriptNames | null): { lines: string[]; record: NamesRecord } {
    if (!r.untold.length) return { lines: [], record: r };
    const by = new Map<string, string[]>();
    for (const n of r.untold) {
        if (!(n in r.lost) || (s && declares(s, n))) continue;
        const reason = why(r.lost[n]);
        by.set(reason, [...(by.get(reason) ?? []), n]);
    }
    const lines = [...by].map(([reason, names]) => `${reason[0].toUpperCase()}${reason.slice(1)}: names from earlier execs are gone (${quoted(names)}).`);
    return { lines, record: { ...copyOf(r), untold: [] } };
}

/** The names among `names` that are live in the home world. */
const homeOf = (r: NamesRecord): string[] => Object.keys(r.names).filter((n) => !r.names[n].data);

/**
 * The record after an isolated exec ended.
 * @param r the record as it is now, which other execs may have changed since this one started
 * @param s what the script did with names
 * @param end what its end reported (js-scope.ts)
 * @param at the world it ran in, its step, and the read-only names it was given, each with the step it had then
 * @param copies the run's copies, given the home names' new ones
 */
export function afterExec(r: NamesRecord, s: ScriptNames, end: NamesReport, at: { world: HomeWorld; step: number | null; given?: ReadonlyMap<string, number | null> }, copies?: CopyShelf): NamesRecord {
    const out = copyOf(settle(r, at.world));
    out.world = at.world;
    for (const { name, kind } of s.declared) if (end.kept.includes(name)) { out.names[name] = { kind, step: at.step }; forget(out, name); }
    // A read-only name it used is a variable of the world now, unless a later survey wrote the name meanwhile.
    for (const [n, step] of at.given ?? []) if (out.names[n]?.data && out.names[n].step === step && end.held.includes(n)) out.names[n] = { kind: out.names[n].kind, step };
    for (const n of s.writes) if (n in out.names && !out.names[n].data) out.names[n] = { ...out.names[n], step: at.step };
    // Only what this script deletes: `held` was read as it ended, and another exec may have added a name since.
    for (const n of s.deletes) if (!end.held.includes(n)) delete out.names[n];
    out.stale = end.held.filter((n) => !(n in out.names) || out.names[n].data);
    if (copies) {
        const home = homeOf(out), took = new Map(end.copies ?? []);
        // One it no longer has a copy of is asked for: an old copy would be an old value.
        for (const n of home) if (end.held.includes(n)) { const c = took.get(n); if (!c || !copies.put(n, c)) copies.drop(n); }
    }
    return out;
}

/** Drop a name another script declared again where it could not be kept: a later script must not read the old value. */
function replaced(r: NamesRecord, name: string): void {
    if (!(name in r.names)) return;
    delete r.names[name];
    r.stale = [...new Set([...r.stale, name])];
}

/**
 * The record after a survey was answered.
 * @param r the record as it is now
 * @param s what the script did with names
 * @param left what it left, its copies checked
 * @param at its step, and the reach of what it left (`surveyReach`)
 * @param copies the run's copies
 * @returns the record, and the names there was no room for, by why
 */
export function afterSurvey(r: NamesRecord, s: ScriptNames, left: SurveyLeft, at: { step: number | null; reach: string | undefined }, copies: CopyShelf): { record: NamesRecord; large: string[]; full: string[] } {
    const out = copyOf(r), large: string[] = [], full: string[] = [];
    for (const n of left.deleted) replaced(out, n);
    for (const [n, copy] of Object.entries(left.put)) {
        const kind = s.declared.find((d) => d.name === n)?.kind ?? out.names[n]?.kind;
        if (!kind) continue;   // a name it only used, deleted by another exec since
        replaced(out, n);
        if (Object.keys(out.names).length >= NAMES_MAX) { full.push(n); continue; }
        if (!copies.put(n, copy, homeOf(out))) { large.push(n); continue; }
        out.names[n] = { kind, step: at.step, data: true, ...(at.reach !== undefined ? { reach: at.reach } : {}) };
        forget(out, n);
    }
    for (const [n, why] of Object.entries(left.not)) {
        replaced(out, n);
        if (why === "large") { large.push(n); continue; }
        forget(out, n);
        out.unkept = [...out.unkept, n].slice(-NAMES_MAX);
    }
    return { record: out, large, full };
}

/** The record after an exec in the page's world: its names were not kept, and are remembered for a later hint only. A kept
 *  name it declared too is the run's still: the page's world decides nothing about one. */
export function afterPageExec(r: NamesRecord, s: ScriptNames | null): NamesRecord {
    if (!s?.declared.length) return r;
    const out = copyOf(r);
    out.page = [...new Set([...out.page, ...s.declared.map((d) => d.name)])].slice(-NAMES_MAX);
    return out;
}

function forget(r: NamesRecord, name: string): void {
    delete r.lost[name];
    r.untold = r.untold.filter((n) => n !== name);
    r.page = r.page.filter((n) => n !== name);
    r.unkept = r.unkept.filter((n) => n !== name);
}

/**
 * What a script run in the page's world is told when it declared names the run already keeps, or "": theirs did not
 * change. Only the script's own declarations are named, each once.
 */
export function pageUnchangedLine(r: NamesRecord, s: ScriptNames | null): string {
    const same = [...new Set(s?.declared.map((d) => d.name))].filter((n) => n in r.names);
    return same.length ? `${quoted(same)} from an earlier exec ${same.length > 1 ? "are" : "is"} unchanged: this script ran in the page's world, which keeps no names.` : "";
}

/** What an exec is told when the run had no room for its names, or "". */
export const notKeptLine = (full: readonly string[], large: readonly string[] = []): string => [
    large.length ? `Not kept for later execs: ${quoted(large)} (too large).` : "",
    full.length ? `Not kept for later execs: ${quoted(full)} (${NAMES_MAX} names are kept already; delete one).` : "",
].filter(Boolean).join("\n");

/** What an approved exec of a run with no tab is refused with when it uses a kept name, or null: its sandbox has none. */
export const noTabNamesRefusal = (keptName: string | undefined): string | null => keptName === undefined ? null
    : `Error: \`${keptName}\` is from an earlier exec, and an approved exec in a run with no tab has no such names. Nothing ran. Declare it again.`;

/** The hint a ReferenceError gets when an earlier exec declared the name where it could not be kept, or "". */
export function pageNameHint(error: string, r: NamesRecord): string {
    // The isolated routes print the error's class, the page's exec its message alone (tools.ts `errText`).
    const m = /(?:^|: )([\p{ID_Start}$_][\p{ID_Continue}$]*) is not defined/u.exec(error);
    if (!m || !mayKeep(m[1])) return "";
    if (r.page.includes(m[1])) return `\`${m[1]}\` was declared in the page's world, which keeps no names. Declare it again.`;
    return r.unkept.includes(m[1]) ? `\`${m[1]}\` was an element or a function in a read-only exec, which keeps only data. Declare it again.` : "";
}
