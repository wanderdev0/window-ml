// name-record.ts — which names of a run's Python namespace a cell set or removed, for the panel's jump to a definition.

/** The most names walked in one namespace. Past it a cell has no record, which means unknown. */
export const NAME_WALK_MAX = 20_000;
/** The most names one record holds, `set` and `gone` together; the rest are counted in `cut`. */
export const NAME_RECORD_MAX = 128;
/** The most characters those names take together, as JSON. */
export const NAME_RECORD_CHARS = 4_096;
/** The longest name a record holds; a longer one is counted in `cut`. */
export const NAME_CHARS = 120;

/**
 * What one cell did to its namespace, compared by object identity before and after it. Display only: no decision reads
 * it, and approved code can falsify it, so whoever stores it checks it again. A name set again to the same object is not
 * seen. A name that does not occur in the cell's source is never written down, only counted in `others`.
 */
export interface NameRecord {
    /** Names that are new, or hold another object than before the cell. */
    set: string[];
    /** Names the cell removed. */
    gone: string[];
    /** How many further names changed that do not occur in the cell's source. */
    others?: number;
    /** How many names of the source the size limit left out. */
    cut?: number;
    /** The namespace changed between the last cell's end and this one's start, so a change may not be this cell's. */
    unsure?: boolean;
}

/**
 * The recorder's Python: `snap(ns)`, the identity of each name's object, or None past the walk limit or when the
 * namespace cannot be read; `same(a, b)`; `diff(before, after, source)`, the record as JSON.
 *
 * It runs no code of a value: only `id()`, and a key only once its type is exactly `str`. It keeps numbers, never the
 * objects, so a value a cell drops is freed as before. Names that start with "_" are ours, and `result` is reset by the
 * wrapper before every cell, so neither is recorded. Its dict holds its own copy of the builtins, made at worker start,
 * and only JavaScript holds the three functions: a cell has no name that leads to them.
 */
export const NAME_RECORDER = /* python */ `
def _make():
    import builtins, re, json
    _own = {"__builtins__": dict(vars(builtins)), "_words": re.compile(r"[^\\W\\d]\\w*").findall, "_dumps": json.dumps}
    exec(${JSON.stringify(`
def snap(ns):
    if len(ns) > ${NAME_WALK_MAX}:
        return None
    return {k: id(v) for k, v in list(ns.items()) if type(k) is str and k[:1] != "_" and k != "result"}
def same(a, b):
    return a == b
def diff(before, after, source):
    changed = [k for k, v in after.items() if before.get(k) != v]
    removed = [k for k in before if k not in after]
    rec, others, cut, room = {"set": [], "gone": []}, 0, 0, ${NAME_RECORD_CHARS}
    if changed or removed:
        words = set(_words(source))
        for key, names in (("set", changed), ("gone", removed)):
            for k in names:
                if k not in words:
                    others += 1
                    continue
                size = len(k) + 3
                if len(k) > ${NAME_CHARS} or size > room or len(rec["set"]) + len(rec["gone"]) >= ${NAME_RECORD_MAX}:
                    cut += 1
                    continue
                room -= size
                rec[key].append(k)
    if others:
        rec["others"] = others
    if cut:
        rec["cut"] = cut
    return _dumps(rec, ensure_ascii=False)
`)}, _own)
    return _own["snap"], _own["same"], _own["diff"]
_make()
`;

/** One cell's comparison, from {@link NameRecorder.open}. */
export interface CellNameWatch {
    /** The namespace as the cell will find it: call it after the setup, right before the script. An interrupt raised here is the caller's. */
    start(): void;
    /** The record, once the script has run; undefined when it is unknown. Never throws. */
    end(source: string): NameRecord | undefined;
    /** What the next cell's start is compared with. Call it last on every way out, a refused cell included. Never throws. */
    close(): void;
}

/** Compares a kept namespace before and after each cell. */
export interface NameRecorder {
    /** Begin on `ns`, before the host writes anything into it for the cell. Never throws except for an interrupt. */
    open(ns: any): CellNameWatch;
    /** Forget a namespace that is being dropped. */
    forget(ns: any): void;
}

/**
 * Build the recorder. Call it before any cell can run.
 * @param py the interpreter
 * @returns the recorder
 */
export function nameRecorder(py: any): NameRecorder {
    const own = py.toPy({});
    let snap: any, same: any, diff: any;
    try {
        const made = py.runPython(NAME_RECORDER, { globals: own });
        [snap, same, diff] = [made.get(0), made.get(1), made.get(2)];
        made.destroy();
    } finally { own.destroy(); }
    // state: plumbing — each kept namespace as its last cell left it (names and object ids), for `unsure`; dropped with it
    const last = new Map<any, any>();
    const drop = (p: any): void => { try { p?.destroy?.(); } catch { /* the interpreter is gone */ } };
    /** A snapshot, undefined when there is none. An interrupt passes; any other failure means unknown. */
    const take = (ns: any): any => {
        try { return snap(ns) ?? undefined; } catch (e) { if (/KeyboardInterrupt/.test(String((e as Error)?.message ?? e))) throw e; return undefined; }
    };
    return {
        open(ns) {
            const prior = last.get(ns);
            let unsure = false;
            if (prior) {
                const now = take(ns);
                try { unsure = !now || !same(prior, now); } finally { drop(now); }
            }
            let before: any, after: any;
            return {
                start() { before = take(ns); },
                end(source) {
                    if (!before) return undefined;
                    try {
                        after = take(ns);
                        if (!after) return undefined;
                        return { ...(JSON.parse(String(diff(before, after, source))) as NameRecord), ...(unsure ? { unsure: true } : {}) };
                    } catch { return undefined; }
                },
                close() {
                    drop(before); before = undefined;
                    try { after ??= take(ns); } catch { /* unknown */ }
                    drop(last.get(ns));
                    if (after) last.set(ns, after); else last.delete(ns);
                    after = undefined;
                },
            };
        },
        forget(ns) { drop(last.get(ns)); last.delete(ns); },
    };
}
