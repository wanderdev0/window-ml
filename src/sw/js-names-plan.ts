// js-names-plan.ts — what the names a run holds mean for its next exec: refused, run in the run's scope, or neither.

// docs/spec/ONE_EXECUTOR.md section 9. Pure: the record in, the decision, the new record and the texts out. The store is
// sw-js-names.ts. The record holds no value, so nothing here can leak one.

import { mayKeep, type NameKind, type ScriptNames } from "./js-names";
import type { NamesReport } from "./js-scope";

/** The most names a run holds (provisional). */
export const NAMES_MAX = 256;
/** The most names one text lists. */
const LISTED = 8;

/** The isolated world a run's live names are in: gone when either changes. */
export interface HomeWorld { documentId: string; how: "userScripts" | "cdp" }

/** Why a run's names went: the page, the mechanism behind the world, or the idle time (its minutes). */
export type LossReason = "page" | "world" | { idleMin: number };

/** One kept name. `step` is the session-wide number of the step that last wrote it; null when it is not known. */
export interface KeptName { kind: NameKind; step: number | null }

/** What the worker knows of one run's names, as session storage holds it. */
export interface NamesRecord {
    v: 1;
    names: Record<string, KeptName>;
    /** Where they live. Absent while there is none. */
    world?: HomeWorld;
    /** Names that went and were not declared again, each with why. */
    lost: Record<string, LossReason>;
    /** The next exec is still to be told of these. */
    untold: string[];
    /** Names an exec declared in the page's world, which keeps none: only for the hint a later ReferenceError gets. */
    page: string[];
}

/** A record of nothing. The maps have no prototype: a name may be `constructor`. */
export const emptyRecord = (): NamesRecord => ({ v: 1, names: Object.create(null), lost: Object.create(null), untold: [], page: [] });

const copyOf = (r: NamesRecord): NamesRecord => ({
    ...r, names: Object.assign(Object.create(null), r.names), lost: Object.assign(Object.create(null), r.lost), untold: [...r.untold], page: [...r.page],
});

/** A stored record as this code reads it: anything else is a record of nothing, as a run from an older build has. */
export function readRecord(v: unknown): NamesRecord {
    const r = v as NamesRecord | undefined;
    return r && r.v === 1 && r.names && r.lost && Array.isArray(r.untold) && Array.isArray(r.page) ? copyOf(r) : emptyRecord();
}

/** The record after every live name went. */
export function lose(r: NamesRecord, reason: LossReason): NamesRecord {
    const out = copyOf(r), gone = Object.keys(r.names);
    for (const n of gone) out.lost[n] = reason;
    out.untold = [...new Set([...out.untold, ...gone])];
    out.names = Object.create(null);
    delete out.world;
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

/**
 * The record after an isolated exec ended.
 * @param r the record as it is now, which other execs may have changed since this one started
 * @param s what the script did with names
 * @param end what its end reported (js-scope.ts)
 * @param at the world it ran in, and its step
 */
export function afterExec(r: NamesRecord, s: ScriptNames, end: NamesReport, at: { world: HomeWorld; step: number | null }): NamesRecord {
    const out = copyOf(settle(r, at.world));
    out.world = at.world;
    for (const { name, kind } of s.declared) if (end.kept.includes(name)) { out.names[name] = { kind, step: at.step }; forget(out, name); }
    for (const n of s.writes) if (n in out.names) out.names[n] = { ...out.names[n], step: at.step };
    // Only what this script deletes: `held` was read as it ended, and another exec may have added a name since.
    for (const n of s.deletes) if (!end.held.includes(n)) delete out.names[n];
    return out;
}

/** The record after an exec in the page's world: its names were not kept, and are remembered for a later hint only. */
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
}

/** What an exec is told when the run had no room for its names, or "". */
export const notKeptLine = (full: readonly string[]): string =>
    full.length ? `Not kept for later execs: ${quoted(full)} (${NAMES_MAX} names are kept already; delete one).` : "";

/** The hint a ReferenceError gets when the name was declared by an exec in the page's world, or "". */
export function pageNameHint(error: string, r: NamesRecord): string {
    // The isolated routes print the error's class, the page's exec its message alone (tools.ts `errText`).
    const m = /(?:^|: )([\p{ID_Start}$_][\p{ID_Continue}$]*) is not defined/u.exec(error);
    return m && mayKeep(m[1]) && r.page.includes(m[1]) ? `\`${m[1]}\` was declared in the page's world, which keeps no names. Declare it again.` : "";
}
