// load-record.ts — what one Python worker has loaded, in order: the list a saved image is bound to.

/** One load into the interpreter: a Pyodide package, a wheel the run installed, or an approved tier 3 library. */
export interface LoadEntry { kind: "package" | "wheel" | "library"; name: string; sha256: string }

/** A worker's loads ({@link loadRecord}). */
export interface LoadRecord {
    /**
     * Do one load and record it when it succeeded.
     * @param entry what is loaded, from the lock file or from bytes already checked against their hash: never text the
     *   interpreter answered, which an approved cell can choose
     * @param load does it; true when it is in place. A throw is passed on and records nothing.
     */
    track(entry: LoadEntry, load: () => boolean | Promise<boolean>): Promise<boolean>;
    /** The successful loads in the order they were STARTED, each once, as copies. */
    list(): LoadEntry[];
}

/**
 * An empty record, for a worker that has loaded nothing. A restore repeats these loads one by one before it writes the
 * image, so an entry is a load that happened: a refused or failed one is absent, and a repeat of one in place adds
 * nothing (docs/spec/PYTHON_SNAPSHOT.md, Conditions 2).
 */
export function loadRecord(): LoadRecord {
    const slots: { entry: LoadEntry; done: boolean }[] = [];
    return {
        async track(entry, load) {
            const slot = { entry: { kind: entry.kind, name: entry.name, sha256: entry.sha256 }, done: false };
            slots.push(slot);   // before the load starts: two loads that overlap keep the order of their calls
            try { return slot.done = await load(); }
            finally { if (!slot.done) slots.splice(slots.indexOf(slot), 1); }
        },
        list() {
            const seen = new Set<string>();
            return slots.filter(({ entry, done }) => {
                const key = JSON.stringify([entry.kind, entry.name, entry.sha256]);
                return done && !seen.has(key) && !!seen.add(key);
            }).map(({ entry }) => ({ ...entry }));
        },
    };
}
