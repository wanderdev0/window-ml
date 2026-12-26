// sw-secret-registry.ts — the worker's store of the values the person registered as secret, read once into memory and kept current, and the substitutions every crossing into a script or a model scrubs with (SECRET_HANDLES.md, "The scrub as built").

import { defineState } from "../state-registry";
import { recordHousekeeping } from "./sw-housekeeping";
import { markerCut, registrySubs, scrubRegistry, type RegistryEntry, type RegistrySub, type UnreadableRegistry } from "../secret-registry";
import { changeRegistry, holdsPlain, isEncrypted, openPlain, openRegistry, readableEntries, unreadOf, upgradeWrite, type OpenedRegistry, type RegistryWrite } from "./registry-store";

/** The `chrome.storage.local` key the entries live under: never sync, never a key of `MlConfig`, never in `GET_CONFIG`
 *  or a backup (MODEL_SETTINGS.md, "Not settings, never writable"). */
export const SECRET_REGISTRY_KEY = "ml_secret_registry";

/** The entries, in their stored order. */
let entries: RegistryEntry[] = [];   // state: declared below as "secrets.registry"
/** Their substitutions, built once per change: the scrub runs on every delta of a live output. */
let subs: RegistrySub[] = [];   // state: declared below as "secrets.registry"
/** The first read, awaited by the crossings so a tool result the worker produces right after it starts is never let
 *  through unscrubbed. */
let loaded: Promise<void> | null = null;   // state: plumbing — the first read, awaited by the crossings
/** Whether the entries in memory are the stored ones: false until a read or a change succeeds, and false again once the
 *  store holds a form this code does not know. A crossing never reads the registry while this is false. */
let ready = false;   // state: plumbing — set by a good read, unset by a stored form that cannot be read
/** What could not be read, when the store answered and its form is not one this code knows; null otherwise. */
let unreadable: UnreadableRegistry | null = null;   // state: plumbing — what the last read or change found
/** The stored thing the last housekeeping record was about, as JSON: one record per content, not one per crossing. */
let recorded: string | null = null;   // state: plumbing — keeps a retried read from recording the same content again
/** The changes to the store, one at a time: each reads the store, then writes it, and two at once would lose one. */
let writes: Promise<unknown> = Promise.resolve();   // state: plumbing — the queue the changes wait in
/** How many changes `storage.onChanged` has delivered: a read that started before one does not adopt over it. */
let changes = 0;   // state: plumbing — orders a read against the changes that arrive while it is in flight

defineState({
    id: "secrets.registry", scope: "browser", realm: "worker", audience: "human", lostOn: [],
    describe: "The secrets the person registered (Settings, Secrets): each one's NAME, never its value. Every text that crosses from the worker into a script or the model has their values replaced by [REDACTED:NAME].",
    read: () => ({ names: entries.map((e) => e.name), count: entries.length }),
});

/**
 * Takes the entries in with their substitutions, both or neither: the substitutions are built before either is set.
 * @param next the entries
 */
function adopt(next: RegistryEntry[]): void {
    const built = registrySubs(next);
    entries = next;
    subs = built;
}

/** The read of a store whose form this code does not know. It carries nothing of what was stored. */
export class RegistryUnreadable extends Error {
    constructor() { super("the registered secrets could not be read"); this.name = "RegistryUnreadable"; }
}

/**
 * Takes in what storage holds. An entry that cannot be read marks the store as not read. The entries that can be read
 * are still taken in, beside the last good ones of other names, so a caller that does not ask whether the store is read
 * scrubs with every value known.
 * @param o the stored thing, opened
 * @param v the stored thing
 * @returns whether all of it could be read
 */
function take(o: OpenedRegistry, v: unknown): boolean {
    const readable = readableEntries(o);
    const bad = unreadOf(o);
    if (!bad) { unreadable = null; recorded = null; adopt(readable); ready = true; return true; }
    unreadable = bad;
    ready = false;
    loaded = null;
    if (readable.length) adopt([...readable, ...entries.filter((e) => !readable.some((r) => r.name === e.name))]);
    const seen = JSON.stringify(v);
    // No name and no value: only that it happened, once for this content.
    if (recorded !== seen) { recorded = seen; recordHousekeeping({ level: "warn", subsystem: "secrets", kind: "registry-unreadable" }); }
    return false;
}

/** What storage holds now. */
const readStore = async (): Promise<unknown> => (await chrome.storage.local.get({ [SECRET_REGISTRY_KEY]: [] }))[SECRET_REGISTRY_KEY];

const changeListeners: (() => void)[] = [];   // state: plumbing — who re-sends what it scrubbed once the entries change or are first read

/**
 * Hear the entries become readable or change: a crossing that scrubbed at its exit and keeps no copy (a session row
 * withheld before the first read, or sent before a value was registered) sends again.
 * @param f the listener
 * @returns what stops it
 */
export function onRegistryChanged(f: () => void): () => void {
    changeListeners.push(f);
    return () => { const i = changeListeners.indexOf(f); if (i >= 0) changeListeners.splice(i, 1); };
}

/** Tell every listener; one listener's failure is not the rest's. */
function changedNow(): void {
    for (const f of [...changeListeners]) { try { f(); } catch { /* the next one still hears */ } }
}

/**
 * The first read of the stored entries, started once; later changes arrive through `storage.onChanged`.
 * @returns when the entries are in memory; it rejects when the store could not be read, and the next call reads again
 */
export function registryReady(): Promise<void> {
    if (!loaded) {
        const read = (async () => {
            if (typeof chrome === "undefined" || !chrome.storage?.local) { ready = true; return; }
            // A change that arrived while the read was in flight is the later state: what was read is older than it. When
            // that change was not taken in either, it is read again.
            for (let done = false; !done;) {
                const seen = changes;
                const v = (await chrome.storage.local.get({ [SECRET_REGISTRY_KEY]: [] }))[SECRET_REGISTRY_KEY] as unknown;
                const o = openPlain(v) ?? await openRegistry(v);
                if (changes === seen) take(o, v);
                done = changes === seen || ready || unreadable !== null;
            }
            if (!ready) throw new RegistryUnreadable();
            changedNow();
        })();
        loaded = read;
        // The system failing closed on its own is a housekeeping event: no name and no value, only that it happened.
        read.catch((e) => { if (loaded === read) loaded = null; if (!(e instanceof RegistryUnreadable)) recordHousekeeping({ level: "warn", subsystem: "secrets", kind: "registry-unreadable" }); });
    }
    return loaded;
}

/**
 * Whether the stored entries are in memory, for a crossing that cannot wait: before they are, it holds its text back
 * rather than read an empty registry as "no secrets".
 * @returns true once a read or a change has succeeded
 */
export function registryIsReady(): boolean {
    return ready;
}

/** What the registry holds at one moment, for a sender that asks later whether it is still the same. */
export interface RegistryState {
    /** the substitutions, another list after every change */
    subs: readonly RegistrySub[];
    /** whether they are the stored ones */
    ready: boolean;
    /** the stored thing that could not be read, null when none was: the same content read again is the same state */
    bad: string | null;
}

/** The registry's {@link RegistryState} now. `bad` can hold a value: it is compared in memory and goes nowhere. */
export function registryStateNow(): RegistryState {
    return { subs, ready, bad: recorded };
}

/** What the model reads after a withheld result when the store holds what only the person can put right. */
export const SECRETS_NEED_REPAIR = "The registered secrets could not be read. The person can repair them in Settings, Secrets.";

/**
 * Whether the store answered and holds a form this code does not know, so only the person can put it right.
 * @returns true until a good form is stored
 */
export function registryNeedsRepair(): boolean {
    return unreadable !== null;
}

/**
 * Takes in a change another writer or this worker's own write made. An encrypted list is opened first, from what storage
 * holds by then, and until it is open the entries in memory stay in force; one overtaken by a later change is dropped.
 * @param v the stored thing, as the change event gave it
 */
async function onStored(v: unknown): Promise<void> {
    const seen = ++changes;
    const plain = openPlain(v);
    if (plain) { if (take(plain, v)) loaded = Promise.resolve(); changedNow(); return; }
    try {
        const now = await readStore();
        const o = await openRegistry(now);
        if (changes !== seen) return;
        if (take(o, now)) loaded = Promise.resolve();
    } catch { if (changes !== seen) return; ready = false; loaded = null; }   // the next crossing reads again
    changedNow();
}

// Guarded: a module imported outside the worker (a test, a page bundle) has no `chrome` at import. The first read
// starts here, so a crossing that cannot wait finds it done in all but the worker's first moments. The upgrade follows
// it: the older list is in force before any of it is encrypted.
if (typeof chrome !== "undefined") {
    chrome.storage?.onChanged?.addListener((changed, area) => {
        if (area === "local" && SECRET_REGISTRY_KEY in changed) void onStored(changed[SECRET_REGISTRY_KEY].newValue);
    });
    if (chrome.storage?.local) registryReady().then(() => queued(upgrade), () => { /* read again by the first crossing that awaits it */ });
}

/**
 * The substitutions now, for a crossing that cannot wait (a live output's delta); empty before the first read.
 * @returns the substitutions
 */
export function registrySubsNow(): readonly RegistrySub[] {
    return subs;
}

/**
 * A page's text that a worker check rewrites (folds, collapses, trims) and cuts before the scrub a tool's result crosses
 * after it returns: every registered value replaced by its marker FIRST, from one read of the registry, then `rewrite`,
 * then cut to at most `cap` characters, never inside a marker (one straddling `cap` is dropped whole). The later scrub
 * matches a value as it was registered, so a value the rewrite changed or the cap split would pass it; a marker holds
 * no character these rewrites change. With nothing registered, and before the registry's first read (which starts
 * when this module loads and which a run's first model call awaits), nothing is masked: the rewrite and the cap.
 * @param raw the page's text
 * @param rewrite the site's own rewrite, run on the masked text
 * @param cap the most characters kept
 * @returns the masked, rewritten and cut text
 */
export function maskThenCut(raw: string, rewrite: (s: string) => string, cap: number): string {
    if (!ready) void registryReady().catch(() => { /* read again by the first crossing that awaits it */ });
    const s = rewrite(scrubRegistry(raw, subs).text);
    return s.slice(0, markerCut(s, cap));
}

/**
 * The entries now, in their stored order (an add appends): the order a registered value's fake is derived in
 * (secret-fake.ts `namedForms`). Plaintext, for the worker's own use; empty before the first read.
 * @returns the entries
 */
export function registryEntriesNow(): readonly RegistryEntry[] {
    return entries;
}

/** What an extension page is told about the registry: its names and a count, never a value; and, when some of the store
 *  cannot be read, what and why. `count` is every stored entry, the unreadable ones included. */
export interface RegistryView {
    names: string[];
    count: number;
    /** the values are stored encrypted, all of them; absent for an empty list and an older one */
    encrypted?: true;
    /** beside `unreadable`: some value that can be read is still stored in the clear */
    plain?: true;
    unreadable?: UnreadableRegistry;
}

/**
 * The view of what storage holds.
 * @param o the stored thing, opened
 * @returns names and a count, and what cannot be read
 */
function viewOf(o: OpenedRegistry): RegistryView {
    const bad = unreadOf(o);
    return {
        names: readableEntries(o).map((e) => e.name), count: o.slots.length, ...(isEncrypted(o) ? { encrypted: true as const } : {}),
        ...(bad ? { ...(holdsPlain(o) ? { plain: true as const } : {}), unreadable: bad } : {}),
    };
}

/** A secret stayed in the clear because the key or the comparison failed: that it happened, with no name and no value. */
const notEncrypted = (): void => recordHousekeeping({ level: "warn", subsystem: "secrets", kind: "registry-not-encrypted" });

/** The one place that writes the stored list. */
async function store(w: RegistryWrite): Promise<void> {
    await chrome.storage.local.set({ [SECRET_REGISTRY_KEY]: w.next });
    if (w.plainKept) notEncrypted();
}

/**
 * Runs one read and write of the store after those before it.
 * @param one what to run
 * @returns its result
 */
function queued<T>(one: () => Promise<T>): Promise<T> {
    const done = writes.then(one, one);
    writes = done.catch(() => { /* its caller hears; the next one still runs */ });
    return done;
}

/** Encrypts an older list, in one write. A failure leaves the older list, which is in force; the next change or the
 *  worker's next start tries again. */
async function upgrade(): Promise<void> {
    try {
        const v = await readStore();
        const w = await upgradeWrite(await openRegistry(v));
        // Encrypting takes a while: a list stored meanwhile by another writer is the later one, and is left as it is.
        if (w && JSON.stringify(await readStore()) === JSON.stringify(v)) await store(w);
    } catch { notEncrypted(); }
}

/**
 * The `SECRET_REGISTRY` message, from an extension page only (the router checks the sender): `list`, `add` an entry (one
 * with the same name replaces it, readable or not), `remove` one by name, or `drop-unreadable`, which removes the entries
 * that cannot be read and have no usable name, or everything when the stored thing is not a list. Every answer is the
 * view. Changes run one at a time, each on what storage holds then, so two sent together both land.
 * @param p the payload: `op`, and `name` (and `value` for an add)
 * @returns the view, or why the change was refused
 */
export function secretRegistryOp(p: { op?: unknown; name?: unknown; value?: unknown }): Promise<{ data: RegistryView } | { error: string }> {
    return queued(async () => {
        const o = await openRegistry(await readStore());
        if (p.op === undefined || p.op === "list") return { data: viewOf(o) };
        const w = await changeRegistry(o, p);
        if ("error" in w) return w;
        await store(w);
        // Taken in here too: a value just added is scrubbed before the change event arrives.
        changes++;
        if (take(w.opened, w.next)) loaded = Promise.resolve();
        return { data: viewOf(w.opened) };
    });
}

/**
 * What an extension page reads when the storage call itself failed: a sentence of ours, never the browser's own message,
 * which could quote what it was given.
 * @param op the payload's `op`
 * @returns the sentence
 */
export function registryFailure(op: unknown): string {
    return op === undefined || op === "list" ? "The stored secrets could not be read. Reload the extension." : "The browser could not save the change. Try again.";
}

/**
 * For tests: the entries, set directly, as if read from storage.
 * @param next the entries
 */
export function _setRegistryForTest(next: RegistryEntry[]): void {
    loaded = Promise.resolve();
    ready = true;
    unreadable = null;
    adopt(next);
}

/** For tests: the upgrade a worker runs after its first read, in its place among the changes. */
export const _upgradeForTest = (): Promise<void> => queued(upgrade);

/** For tests: the registry as a cold worker has it: nothing read yet, no change waiting, and a read or an opening the worker
 *  before it left unfinished is not taken in. */
export function _coldRegistryForTest(): void {
    writes = Promise.resolve();
    changes++;
    loaded = null;
    ready = false;
    unreadable = null;
    recorded = null;
    adopt([]);
}
