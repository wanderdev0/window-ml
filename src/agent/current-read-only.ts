// current-read-only.ts — what a script reads when it writes to `ml.current`: the sentences the read-only dialect and the
// approved exec share, and the guard that makes the approved exec's copy throw them.
//
// An approved exec runs as an ordinary function body, where a write to a frozen object is dropped with no error. The
// script goes on as if it had worked, and the model learns something false (docs/spec/CURRENT_CONTEXT.md, decision 4).

/** What a write to `ml.current.messages`, or anything inside it, throws in either kind of exec. */
export const MESSAGES_READ_ONLY = "ml.current.messages is read-only: it is the context the next model call gets. To work on the messages as data, build what you need (msgs.map(m => ({ role: m.role, content: m.content }))).";

/** What a write to `ml.current.debug`, or anything inside it, throws in either kind of exec. */
export const DEBUG_READ_ONLY = "ml.current.debug is read-only: it is what the person shared with you. To work on it as data, copy what you need ([...ml.current.debug.userWatches]).";

/** What any other write to `ml.current` throws in either kind of exec, `ml.current = x` included. */
export const CURRENT_READ_ONLY = "ml.current is read-only: it is a snapshot taken when this exec started, so a write to it would change nothing. To work on it as data, copy what you need ({ ...ml.current.run }).";

/** The sentence for a write to, or under, one top-level field of `ml.current`. */
export const currentWriteText = (field: PropertyKey): string => field === "messages" ? MESSAGES_READ_ONLY : field === "debug" ? DEBUG_READ_ONLY : CURRENT_READ_ONLY;

/**
 * Make a snapshot refuse every write with a sentence, at every depth, in the isolated world of an approved exec.
 *
 * It reaches that world in the isolated kit (isolated-kit.ts). Each object is frozen and then wrapped, children first: a
 * proxy over a frozen object must return the very value the object holds, so the wrapped children have to be in place
 * before the freeze. `value` is changed in place, and must be the caller's own plain data.
 * @param value the snapshot, plain data with no cycle
 * @returns the same data, read as before; a write throws a TypeError. A call that changes nothing (`Object.freeze` on
 *   it) still succeeds.
 */
export function guardCurrent<T extends object>(value: T): T {
    const wrap = (o: Record<string, unknown>, say: string, top: boolean): object => {
        for (const k of Object.keys(o)) {
            const v = o[k];
            if (v !== null && typeof v === "object")
                o[k] = wrap(v as Record<string, unknown>, top ? currentWriteText(k) : say, false);
        }
        const refuse = (): never => { throw new TypeError(say); };
        return new Proxy(Object.freeze(o), {
            // `ml.current.messages = []` writes the snapshot itself, and is told about the messages.
            set: (_t, k) => { throw new TypeError(top ? currentWriteText(k) : say); },
            defineProperty: (t, k, d) => Reflect.defineProperty(t, k, d) || refuse(),
            deleteProperty: (t, k) => Reflect.deleteProperty(t, k) || refuse(),
            setPrototypeOf: (t, p) => Reflect.setPrototypeOf(t, p) || refuse(),
        });
    };
    return wrap(value as Record<string, unknown>, CURRENT_READ_ONLY, true) as T;
}
