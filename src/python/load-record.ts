// load-record.ts — what one Python worker has loaded, in order: the list a saved image is bound to.

/** One load into the interpreter: a Pyodide package, a wheel the run installed, or an approved tier 3 library. */
export interface LoadEntry { kind: "package" | "wheel" | "library"; name: string; sha256: string }

/** A worker's loads ({@link loadRecord}). */
export interface LoadRecord {
    /**
     * Do one load and record it when it succeeded.
     * @param entry what is loaded, from the lock file or from bytes already checked against their hash: never text the
     *   interpreter answered, which an approved cell can choose
     * @param load does it: true when it is in place, false when it is known not to be. A throw is passed on, records
     *   nothing and makes the record {@link LoadRecord.unsure}.
     */
    track(entry: LoadEntry, load: () => boolean | Promise<boolean>): Promise<boolean>;
    /** The successful loads in the order they were STARTED, each once, as copies. */
    list(): LoadEntry[];
    /** Whether a load ended without saying what it left behind. It stays so for the worker's life: no image is taken. */
    unsure(): boolean;
}

/**
 * An empty record, for a worker that has loaded nothing. A restore repeats these loads one by one before it writes the
 * image, so an entry is a load that happened: a refused or failed one is absent, and a repeat of one in place adds
 * nothing (docs/spec/PYTHON_SNAPSHOT.md, Conditions 2).
 */
export function loadRecord(): LoadRecord {
    const slots: { entry: LoadEntry; done: boolean }[] = [];
    let unsure = false;
    return {
        async track(entry, load) {
            const slot = { entry: { kind: entry.kind, name: entry.name, sha256: entry.sha256 }, done: false };
            slots.push(slot);   // before the load starts: two loads that overlap keep the order of their calls
            try { return slot.done = await load(); }
            catch (e) { unsure = true; throw e; }
            finally { if (!slot.done) slots.splice(slots.indexOf(slot), 1); }
        },
        list() {
            const seen = new Set<string>();
            return slots.filter(({ entry, done }) => {
                const key = JSON.stringify([entry.kind, entry.name, entry.sha256]);
                return done && !seen.has(key) && !!seen.add(key);
            }).map(({ entry }) => ({ ...entry }));
        },
        unsure: () => unsure,
    };
}

/**
 * Record the tier 3 libraries of one load script ({@link LoadRecord.track}), one entry each, in the order given.
 * @param record the worker's record
 * @param libs the libraries the script was given, each hash computed by us over its source ({@link sourceHash}): the
 *   names and hashes recorded are these, not the script's
 * @param answer runs the script and gives its text, JSON `[{name, why}]` in the order of `libs`, `why` "" when loaded
 * @returns the answer, unread. One that says nothing readable of a library makes the record unsure.
 */
export async function trackLibraries(record: LoadRecord, libs: readonly { name: string; sha256: string }[], answer: () => Promise<unknown>): Promise<unknown> {
    const text = answer();
    await Promise.all(libs.map(({ name, sha256 }, i) => record.track({ kind: "library", name, sha256 }, async () => {
        const why = JSON.parse(String(await text))[i].why;
        if (typeof why !== "string") throw new Error("the load script did not say whether the library loaded");
        return why === "";
    }).catch(() => {})));   // `unsure` keeps it; a script that threw is passed on by the return below
    return text;
}

// Taken as the module loads: a cell of a full worker can replace what `crypto` answers later.
const digest = crypto.subtle.digest.bind(crypto.subtle);

/** The sha256 of a library's source as UTF-8, lowercase hex, computed here and not taken from its pin. */
export async function sourceHash(source: string): Promise<string> {
    return [...new Uint8Array(await digest("SHA-256", new TextEncoder().encode(source)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
