// load-record.ts — what one Python worker has loaded, in order: the list a saved image is bound to.

/**
 * One load into the interpreter: a Pyodide package, a wheel the run installed, or an approved tier 3 library. `names` is a
 * library's alone: the names a cell may read from it, as our own message gave them at the load that took effect.
 */
export interface LoadEntry { kind: "package" | "wheel" | "library"; name: string; sha256: string; names?: string[] }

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

/** What makes two loads the same one: never the names, which only the first load of a library decides. */
const key = (e: LoadEntry): string => JSON.stringify([e.kind, e.name, e.sha256]);
const copy = (e: LoadEntry): LoadEntry => ({ kind: e.kind, name: e.name, sha256: e.sha256, ...(e.names ? { names: [...e.names] } : {}) });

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
            const slot = { entry: copy(entry), done: false };
            slots.push(slot);   // before the load starts: two loads that overlap keep the order of their calls
            try { return slot.done = await load(); }
            catch (e) { unsure = true; throw e; }
            finally {
                // A repeat of one in place changed nothing in the interpreter, so the first stands: its names included.
                const at = slots.indexOf(slot);
                if (!slot.done || slots.slice(0, at).some((s) => s.done && key(s.entry) === key(slot.entry))) slots.splice(at, 1);
            }
        },
        list() {
            const seen = new Set<string>();
            return slots.filter(({ entry, done }) => done && !seen.has(key(entry)) && !!seen.add(key(entry))).map(({ entry }) => copy(entry));
        },
        unsure: () => unsure,
    };
}

// Taken as the module loads: a cell of a full worker can replace what `crypto` answers later.
const digest = crypto.subtle.digest.bind(crypto.subtle);

/** The sha256 of a library's source as UTF-8, lowercase hex, computed here and not taken from its pin. */
export async function sourceHash(source: string): Promise<string> {
    return [...new Uint8Array(await digest("SHA-256", new TextEncoder().encode(source)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Load tier 3 libraries with one script and record those that loaded ({@link LoadRecord.track}), in the order given. A
 * source that does not match its pin is refused here and never reaches the interpreter, whose own check a cell can replace.
 * @param record the worker's record
 * @param libs the libraries, each with its source and pin: the names and hashes recorded are these, not the script's
 * @param load runs the script over the libraries it is given: JSON `[{name, why}]` in their order, `why` "" when loaded
 * @returns why each was refused, "" when loaded, in the order of `libs`. One the answer says nothing readable of is
 *   refused, and makes the record unsure.
 */
export async function trackLibraries<L extends { name: string; source: string; sha256: string; names?: string[] }>(record: LoadRecord, libs: readonly L[], load: (libs: L[]) => Promise<unknown>): Promise<{ name: string; why: string }[]> {
    const matches = await Promise.all(libs.map(async (l) => await sourceHash(l.source) === l.sha256));
    const given = libs.filter((_, i) => matches[i]);
    const text = given.length ? load(given) : Promise.resolve("[]");
    const out = await Promise.all(libs.map(async (l, i) => {
        if (!matches[i]) return { name: l.name, why: "its source does not match its sha256 pin" };
        let why = "the sandbox did not say whether it loaded";
        await record.track({ kind: "library", name: l.name, sha256: l.sha256, names: l.names ?? [] }, async () => {
            const said: unknown = JSON.parse(String(await text))[given.indexOf(l)].why;
            if (typeof said !== "string") throw new Error(why);
            return (why = said) === "";
        }).catch(() => {});   // the record keeps it as unsure; a script that threw is passed on below
        return { name: l.name, why };
    }));
    await text;
    return out;
}

/**
 * Record a library a saved image already holds, without running it: its module is in the image's memory, and running its
 * load would leave functions in this worker's table where the image has others (docs/spec/PYTHON_SNAPSHOT.md, Conditions 2).
 * @returns whether its source has the hash it is pinned to; one that has not is not recorded
 */
export const recordHeldLibrary = (record: LoadRecord, l: { name: string; source: string; sha256: string; names: string[] }): Promise<boolean> =>
    record.track({ kind: "library", name: l.name, sha256: l.sha256, names: l.names }, async () => await sourceHash(l.source) === l.sha256);

/**
 * Put a wheel's files in place and record it.
 * @param record the worker's record
 * @param wheel the wheel, its hash already checked against its bytes
 * @param put writes the files; its error carries `clash: true` when it refused before writing anything
 * @returns null when in place, else the error. Any failure but a clash may have left part of the wheel, and makes the
 *   record unsure.
 */
export async function trackWheel(record: LoadRecord, wheel: { filename: string; sha256: string }, put: () => void): Promise<{ error: unknown; clash: boolean } | null> {
    let refused: unknown;
    try {
        const placed = await record.track({ kind: "wheel", name: wheel.filename, sha256: wheel.sha256 }, () => {
            try { put(); return true; }
            catch (e) { if ((e as { clash?: unknown })?.clash !== true) throw e; refused = e; return false; }
        });
        return placed ? null : { error: refused, clash: true };
    } catch (error) { return { error, clash: false }; }
}
