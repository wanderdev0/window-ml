// send-dedupe.ts — the runtime's dedupe table for `idempotencyKey`: a repeat of `session.send`, `chat.start` or
// `agent.start` from the same principal, with the same key, type and session, is answered with the first result and
// not run again (docs/spec/SESSION_CONTRACT.md, "Retrying is safe"; docs/spec/DRAFTS.md, G6 item 5).
//
// Pure over a store (`DedupeStore`): the worker hands it `chrome.storage.session`, so the table survives a worker
// eviction; tests hand it a Map. Holds per entry the key, the principal, the command type, the session and the first
// result only: never the message's text, images or files. Nothing here logs.
import type { Command, CommandError, CommandFrom, CommandResult, CommandType } from "./session-host";

/** The commands whose repeat would do something twice, and so are de-duplicated by their key. */
export const DEDUPED_TYPES: ReadonlySet<CommandType> = new Set<CommandType>(["session.send", "chat.start", "agent.start"]);
/** How long a key is remembered: the contract asks for at least ten minutes. */
export const DEDUPE_MS = 15 * 60_000;
/** The most keys one principal holds; past it its OWN oldest go, never another principal's. */
export const MAX_KEYS_PER_PRINCIPAL = 64;
/** The longest key read as one; a longer or non-string key is ignored, as a runtime without the table would. */
export const MAX_KEY_CHARS = 128;
/** The principal this browser's own pages send as. Hub principals are hex device ids, so it cannot collide with one. */
export const LOCAL_PRINCIPAL = "this browser";

/** What `aborted` says when the first try's worker died before it answered: it may have been delivered, so it is not
 *  run a second time. Fixed text: nothing of the command is in it. */
export const FIRST_TRY_CUT_OFF = "the first try with this key was cut off before it answered, so it may have been delivered; it was not run again";

/** What `unavailable` says when a principal already has `MAX_KEYS_PER_PRINCIPAL` keyed commands running here and none
 *  finished to make room for: this one was NOT run, so trying again later is safe. Fixed text. */
export const TOO_MANY_IN_FLIGHT = "this device already has the most keyed commands running here that the runtime remembers at once; this one was not run";

/** One remembered command. No `result`: still running (IN-FLIGHT). */
export interface DedupeEntry {
    key: string;
    type: CommandType;
    /** the session's hash for a `session.send`; absent for a start */
    session?: string;
    /** when it was first seen, on this runtime's clock */
    at: number;
    result?: CommandResult<CommandType>;
}

/** The whole table, by principal. */
export type DedupeTable = Record<string, DedupeEntry[]>;

/** Where the table is kept between worker lives. `get` may answer undefined (nothing kept yet). */
export interface DedupeStore {
    get(): Promise<DedupeTable | undefined>;
    set(table: DedupeTable): Promise<void>;
}

/** The key a command carries, if it is one the table reads. */
function keyOf(command: Command): string | null {
    if (!DEDUPED_TYPES.has(command.type)) return null;
    const k = (command as { idempotencyKey?: unknown }).idempotencyKey;
    return typeof k === "string" && k.length > 0 && k.length <= MAX_KEY_CHARS ? k : null;
}

/** The session a command is bound to: its hash for a `session.send`, none for a start. */
function sessionOf(command: Command): string | undefined {
    if (command.type !== "session.send") return undefined;
    const h = (command as { session?: { hash?: unknown } }).session?.hash;
    return typeof h === "string" ? h : "";
}

/** Who sent it, as the transport verified; null when the transport did not say (then nothing is de-duplicated). */
function principalOf(from: CommandFrom): string | null {
    if (from.principal) return from.principal;
    return from.via === "this browser" ? LOCAL_PRINCIPAL : null;
}

/**
 * Every error code, classed: `true` when a command answered with it MAY have taken effect, so its answer is remembered
 * and a repeat gets it; `false` when it says the command did not run (DRAFTS.md, G6 item 2), so the entry is forgotten
 * and a retry with the same key runs. Total over the code type, so a new code does not compile until it is classed.
 *
 * `unavailable` is `false` here only for the answers given BEFORE the command was handed on (no tab, the tab closed,
 * the secret store unreadable, `TOO_MANY_IN_FLIGHT`). The same code given AFTER the hand-off (the page did not answer,
 * the hand-off threw) may have arrived: the handler marks that answer (`handedOn`), and a marked answer is remembered
 * whatever its code. The table branches on where an answer was given, never on the code alone.
 */
export const MAY_HAVE_RUN: { readonly [C in CommandError["code"]]: boolean } = {
    unsupported: false, forbidden: false, "not-found": false, invalid: false, conflict: false,
    // Given before the hand-off (no tab, the tab closed, the secret store unreadable, the table full): nothing ran.
    // After it, the handler marks the answer `handedOn` and it is remembered (above).
    unavailable: false,
    // Cut off after it started: it may have been delivered.
    aborted: true,
    failed: false,
};

/** The answers a handler gave after the command was handed on (`handedOn`). A mark on the object itself, never a
 *  field: it is not on the wire, not in storage, and a copy of the answer does not carry it. */
const HANDED_ON = new WeakSet<object>(); // state: plumbing

/**
 * Mark a handler's answer as given AFTER the command was handed on (to a page, or to the run's start), so the dedupe
 * table remembers it even when its code alone reads "did not run" (`unavailable`): the command may have arrived.
 * @param r the answer
 * @returns the same answer
 */
export function handedOn<R extends CommandResult<any>>(r: R): R {
    HANDED_ON.add(r);
    return r;
}

/** Was this answer marked by `handedOn`? False for any copy of it. */
export function wasHandedOn(r: unknown): boolean {
    return typeof r === "object" && r !== null && HANDED_ON.has(r);
}

/** Is this the answer of a command that MAY have taken effect? An unknown code is read as "may have": never re-run. */
function mayHaveRun(r: CommandResult<CommandType>): boolean {
    return r.ok || wasHandedOn(r) || (MAY_HAVE_RUN as Record<string, boolean>)[r.error.code] !== false;
}

const same = (e: DedupeEntry, key: string, type: CommandType, session: string | undefined): boolean =>
    e.key === key && e.type === type && e.session === session;

/** Drop what is past the window, and empty principals. Returns a new table. */
function swept(t: DedupeTable, now: number): DedupeTable {
    const out: DedupeTable = {};
    for (const [p, list] of Object.entries(t)) {
        if (!Array.isArray(list)) continue;
        const live = list.filter((e) => e && typeof e.at === "number" && now - e.at < DEDUPE_MS && now >= e.at);
        if (live.length) out[p] = live;
    }
    return out;
}

/**
 * Wrap a command handler with the dedupe table.
 * @param store where the table lives between worker lives
 * @param now this runtime's clock (tests pass their own)
 * @returns run(command, from, next): `next` runs the command; it is called at most once per (principal, key, type,
 *   session) within the window, and a repeat gets the first result.
 */
export function createSendDedupe(store: DedupeStore, now: () => number = Date.now) {
    // Commands running in THIS worker, so a repeat that arrives meanwhile waits for the first instead of running.
    const running = new Map<string, Promise<CommandResult<CommandType>>>(); // state: plumbing
    // Every read-modify-write of the table, in order, so two commands never write over each other's entry.
    let queue: Promise<unknown> = Promise.resolve(); // state: plumbing

    const locked = <T>(op: (t: DedupeTable) => { table?: DedupeTable; value: T }): Promise<T> => {
        const p = queue.then(async () => {
            let t: DedupeTable = {};
            try { t = (await store.get()) ?? {}; } catch { /* unreadable: start empty */ }
            const r = op(swept(t && typeof t === "object" ? t : {}, now()));
            if (r.table) { try { await store.set(r.table); } catch { /* unwritable: this worker's `running` still dedupes */ } }
            return r.value;
        });
        queue = p.catch(() => undefined);
        return p;
    };

    return async function run(command: Command, from: CommandFrom, next: () => Promise<CommandResult<CommandType>>): Promise<CommandResult<CommandType>> {
        const asked = keyOf(command);
        const sender = principalOf(from);
        if (asked === null || sender === null) return next();
        const key: string = asked;
        const principal: string = sender;
        const type = command.type;
        const session = sessionOf(command);
        const slot = JSON.stringify([principal, key, type, session ?? null]);

        // Registered BEFORE the first await, so a repeat arriving while this one reads the table waits for it.
        const waiting = running.get(slot);
        if (waiting) return waiting;
        const p = (async (): Promise<CommandResult<CommandType>> => {
            const seen = await locked<DedupeEntry | "full" | null>((t) => {
                const list = t[principal] ?? [];
                const hit = list.find((e) => same(e, key, type, session));
                if (hit) return { value: hit };
                const mine = list.slice();
                // AN ENTRY IS NEVER EVICTED BEFORE IT HAS A RESULT: the principal's own oldest FINISHED entry makes
                // room. With every one of its entries still running, this command is refused and not run: evicting
                // an in-flight entry would drop its result when it finished, and a repeat of its key would run twice.
                while (mine.length >= MAX_KEYS_PER_PRINCIPAL) {
                    const i = mine.findIndex((e) => e.result !== undefined);
                    if (i < 0) return { value: "full" };
                    mine.splice(i, 1);
                }
                mine.push({ key, type, ...(session !== undefined ? { session } : {}), at: now() });
                return { table: { ...t, [principal]: mine }, value: null };
            });
            if (seen === "full") return { ok: false, error: { code: "unavailable", message: TOO_MANY_IN_FLIGHT } };
            if (seen) return seen.result ?? { ok: false, error: { code: "aborted", message: FIRST_TRY_CUT_OFF } };
            let result: CommandResult<CommandType>;
            try { result = await next(); } catch (e) { await forget(); throw e; }
            if (!mayHaveRun(result)) { await forget(); return result; }
            await locked((t) => {
                const list = t[principal] ?? [];
                const i = list.findIndex((e) => same(e, key, type, session));
                if (i < 0) return { value: undefined };   // aged out of the window while it ran: nothing to fill in
                const mine = list.slice();
                mine[i] = { ...mine[i], result };
                return { table: { ...t, [principal]: mine }, value: undefined };
            });
            return result;
        })();
        running.set(slot, p);
        // Taken out once the table holds the result, so a later repeat reads it from there.
        try { return await p; } finally { if (running.get(slot) === p) running.delete(slot); }

        async function forget(): Promise<void> {
            await locked((t) => {
                const list = t[principal];
                if (!list) return { value: undefined };
                const mine = list.filter((e) => !(same(e, key, type, session) && e.result === undefined));
                const table = { ...t };
                if (mine.length) table[principal] = mine; else delete table[principal];
                return { table, value: undefined };
            });
        }
    };
}
