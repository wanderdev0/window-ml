// js-names-copies.ts — the copies of a run's kept names, held to their bounds: what a read-only script reads of them.

// docs/spec/ONE_EXECUTOR.md section 9, "The copies". Pure: the store is sw-js-names.ts. A copy put here was rebuilt by
// `checkCopy`; its size is measured here, never taken from whoever made it.

import { COPY_ALL_MAX, COPY_MAX, COPY_RUN_MAX, copyBytes, type NameCopy } from "../readonly-exec/name-copy";

/** One name's copy and the bytes it takes stored. */
export interface HeldCopy { copy: NameCopy; bytes: number }

/** A run's copies, as session storage holds them. */
export type Copies = Readonly<Record<string, HeldCopy>>;

const total = (c: Copies): number => Object.values(c).reduce((n, h) => n + h.bytes, 0);

/** A run's copies while its record changes. */
export class CopyShelf {
    private held: Record<string, HeldCopy>;
    /** Whether anything was put or taken away. */
    changed = false;

    /**
     * @param copies the run's copies now
     * @param elsewhere the bytes every other run's copies take
     */
    constructor(copies: Copies, private readonly elsewhere: number) { this.held = Object.assign(Object.create(null), copies); }

    /** The copies as they are now. */
    get copies(): Copies { return this.held; }
    /** The bytes they take. */
    get bytes(): number { return total(this.held); }

    /**
     * Hold a name's copy in place of the one it had.
     * @param name the name
     * @param copy its checked copy
     * @param spare names whose copies may go to make room: a home name lives on without one
     * @returns whether it is held; when not, the name has no copy at all
     */
    put(name: string, copy: NameCopy, spare: readonly string[] = []): boolean {
        this.drop(name);
        const bytes = copyBytes(copy), room = Math.min(COPY_RUN_MAX, COPY_ALL_MAX - this.elsewhere);
        if (bytes > COPY_MAX) return false;
        for (const s of spare) { if (this.bytes + bytes <= room) break; this.drop(s); }
        if (this.bytes + bytes > room) return false;
        this.held[name] = { copy, bytes };
        return this.changed = true;
    }

    /** Take a name's copy away. */
    drop(name: string): void { if (name in this.held) { delete this.held[name]; this.changed = true; } }

    /** Take away every copy whose name the run no longer holds. */
    keepOnly(names: Readonly<Record<string, unknown>>): void { for (const n of Object.keys(this.held)) if (!(n in names)) this.drop(n); }
}

/** Stored copies as this code reads them: an entry of another shape is no copy. */
export function readCopies(v: unknown): Copies {
    const out: Record<string, HeldCopy> = Object.create(null);
    for (const [n, h] of Object.entries((v ?? {}) as Record<string, HeldCopy>)) if (h?.copy?.v === 1 && typeof h.bytes === "number") out[n] = h;
    return out;
}
