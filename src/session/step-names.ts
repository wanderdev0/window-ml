// step-names.ts — the names a python_exec cell set, as its step keeps them: the one check every reader and writer uses.

// The record comes from a sandbox that runs approved code, a hub, a stored session or an import, so it is read as
// untrusted wherever it arrives. A record that is anything but the shape below is dropped WHOLE: absent means unknown.
// Display only (docs/spec/CELL_FACTS.md, "The names a cell set"): no decision, prompt or tool result reads it.

import { NAME_CHARS, NAME_RECORD_CHARS, NAME_RECORD_MAX, NAME_WALK_MAX, type NameRecord } from "../python/name-record";

/** A cell's {@link NameRecord} with its place, both stamped by the offscreen document and never by the sandbox.
 *  A reader drops a record holding any other key. */
export interface StepNames extends NameRecord {
    /** Which namespace the cell ran in: one id per worker and run, new after a reset, a restart or an idle reap. */
    ns: string;
    /** The cell's place among the cells started in that namespace. May have gaps. */
    order: number;
}

const KEYS: ReadonlySet<string> = new Set(["ns", "order", "set", "gone", "others", "cut", "unsure"]);
const NS_RE = /^[0-9a-f-]{36}$/;
const WORD_RE = /[\p{L}\p{N}_]+/gu;
const NAME_RE = /^[\p{L}\p{Nl}][\p{L}\p{N}_]*$/u;

/** A count the record may carry: a whole number from 1 to what one walk can see changed (every name set, every name gone). */
const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 2 * NAME_WALK_MAX;

/**
 * A step's names record, checked against the source that step stores. Every name must be an identifier that occurs in
 * that source as a word, so the record can say nothing the step does not already show.
 * @param raw what arrived
 * @param source the step's stored source
 * @returns a clean copy, or undefined when anything about it is off
 */
export function stepNames(raw: unknown, source: unknown): StepNames | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof source !== "string") return undefined;
    const r = raw as Record<string, unknown>;
    if (!Object.keys(r).every((k) => KEYS.has(k))) return undefined;
    const { ns, order, set, gone, others, cut, unsure } = r;
    if (typeof ns !== "string" || !NS_RE.test(ns) || !Number.isSafeInteger(order) || (order as number) < 0) return undefined;
    if (!Array.isArray(set) || !Array.isArray(gone) || set.length + gone.length > NAME_RECORD_MAX) return undefined;
    if ((others !== undefined && !isCount(others)) || (cut !== undefined && !isCount(cut)) || (unsure !== undefined && unsure !== true)) return undefined;
    const names: unknown[] = [...set, ...gone];
    let room = NAME_RECORD_CHARS;
    // The bound first: a source is split into words only for a record that could be kept.
    for (const n of names) {
        if (typeof n !== "string" || n.length > NAME_CHARS || n === "result" || !NAME_RE.test(n)) return undefined;
        if ((room -= n.length + 3) < 0) return undefined;
    }
    if (new Set(names).size !== names.length) return undefined;
    if (names.length) {
        const words = new Set(source.match(WORD_RE) ?? []);
        if (!names.every((n) => words.has(n as string))) return undefined;
    }
    return {
        ns, order: order as number, set: [...set] as string[], gone: [...gone] as string[],
        ...(others !== undefined ? { others } : {}), ...(cut !== undefined ? { cut } : {}), ...(unsure ? { unsure: true } : {}),
    };
}

/**
 * The sandbox's record with the cell's place put on it: an `ns` or `order` the sandbox wrote is overwritten, and any other
 * odd field stays for {@link stepNames} to drop the record by.
 * @param raw the record as the sandbox sent it
 * @param place the place the offscreen document gave the cell as it started; absent, the record is dropped
 */
export function placedNames(raw: unknown, place: { ns: string; order: number } | undefined): unknown {
    if (!place || !raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    return { ...raw, ns: place.ns, order: place.order };
}

/** An event without a step's `names`, or null for the event that carries only them: what a page's dump may hold. */
export function withoutStepNames<T>(ev: T): T | null {
    if (!ev || typeof ev !== "object") return ev;
    if ((ev as { kind?: unknown }).kind === "agent-step-names") return null;
    if (!("names" in ev)) return ev;
    const { names: _n, ...rest } = ev as T & { names?: unknown };
    return rest as T;
}
