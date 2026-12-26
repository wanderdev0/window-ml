// registry-store.ts — the stored form of the registered secrets: reads any form a version of this code wrote, and works out what one change makes of it, the values encrypted (SECRET_HANDLES.md, "The scrub as built").

import { entryRefusal, isStoredEntry, registrySubs, unreadableName, type RegistryEntry, type UnreadableRegistry, type UnreadableWhy } from "../secret-registry";
import { dropVaultKey, isSealedSecret, loadVaultKey, makeVaultKey, openSecret, sealSecret, VaultKeyUnknown, type SealedSecret, type VaultKey } from "./secret-vault";
import { recordHousekeeping } from "./sw-housekeeping";

/** One encrypted entry, as stored: a record of the vault beside the name it is bound to. */
export type SealedEntry = SealedSecret & { name: string };

/** The form the values are stored encrypted in. */
export interface EncryptedRegistry { v: 2; entries: unknown[] }

/** One stored entry, read. `raw` is what storage holds and what a change that leaves it alone writes back. */
interface Slot { raw: unknown; name: string | null; entry: RegistryEntry | null; why?: UnreadableWhy }

/** What storage holds, read: its form, and each entry with its value or the reason it has none. `whole` is set when the
 *  stored thing can only be removed as a whole; `slots` then holds the entries that could be read all the same. */
export interface OpenedRegistry { form: "old" | "encrypted"; whole: UnreadableWhy | null; slots: Slot[] }

/** Shown when a new value cannot be encrypted because the browser gives no key. */
export const KEY_NOT_GIVEN = "The browser did not provide the encryption key, so the value was not saved. Restart the browser, then enter it again.";
/** Shown when entries that cannot be read, and have no name to say, stand in the way of a new value. */
const REMOVE_FIRST = "The value was not saved. First remove each entry that cannot be read.";
/** Shown when a change's result could not be checked before the write. */
const NOT_CHECKED = "The change could not be checked, so nothing was saved.";

/**
 * Whether a stored entry has an encrypted entry's form. It says nothing of whether it opens.
 * @param e the stored entry
 * @returns true for a name beside exactly one record of this store's purpose
 */
function isSealedEntry(e: unknown): e is SealedEntry {
    if (!e || typeof e !== "object" || Array.isArray(e)) return false;
    const { name, ...record } = e as Record<string, unknown>;
    return typeof name === "string" && isSealedSecret(record, "registry");
}

/**
 * The entries of a stored thing whose form is known.
 * @param v the stored thing
 * @returns its form and its entries, or null for no known form
 */
function storedItems(v: unknown): { form: "old" | "encrypted"; items: unknown[] } | null {
    if (v === undefined) return { form: "old", items: [] };
    if (Array.isArray(v)) return { form: "old", items: v };
    const o = v as Partial<EncryptedRegistry> | null;
    if (o && typeof o === "object" && o.v === 2 && Array.isArray(o.entries) && Object.keys(o).length === 2) return { form: "encrypted", items: o.entries };
    return null;
}

/**
 * One entry that needs no key to be read, or that no key can make readable.
 * @param raw the stored entry
 * @param form the form of the list it is in: a plain pair is an entry of the old one only
 * @returns the entry
 */
function plainSlot(raw: unknown, form: "old" | "encrypted"): Slot {
    return form === "old" && isStoredEntry(raw) ? { raw, name: raw.name, entry: { name: raw.name, value: raw.value } } : { raw, name: unreadableName(raw), entry: null, why: "form" };
}

/**
 * The read that needs no key, so that an older list is in force with no wait.
 * @param v the stored thing
 * @returns what it holds, or null when it has an encrypted entry
 */
export function openPlain(v: unknown): OpenedRegistry | null {
    const s = storedItems(v);
    if (!s) return { form: "old", whole: "form", slots: [] };
    return s.items.some(isSealedEntry) ? null : { form: s.form, whole: null, slots: s.items.map((e) => plainSlot(e, s.form)) };
}

/**
 * Reads what storage holds. It never throws: what cannot be read says why.
 * @param v the stored thing
 * @returns what it holds
 */
export async function openRegistry(v: unknown): Promise<OpenedRegistry> {
    const plain = openPlain(v);
    if (plain) return plain;
    const { form, items } = storedItems(v)!;
    let key: VaultKey | null = null;
    let noKey: UnreadableWhy = "key-missing";
    try { key = await loadVaultKey("registry"); }
    catch (e) { noKey = e instanceof VaultKeyUnknown ? "newer" : "key-not-given"; }
    if (noKey === "newer") return { form, whole: "newer", slots: items.map((e) => plainSlot(e, form)).filter((s) => s.entry) };
    const slots = await Promise.all(items.map(async (raw): Promise<Slot> => {
        if (!isSealedEntry(raw)) return plainSlot(raw, form);
        const name = unreadableName(raw);
        if (name === null) return { raw, name, entry: null, why: "form" };
        if (key?.keyId !== raw.keyId) return { raw, name, entry: null, why: noKey };
        const { name: _, ...record } = raw;
        try {
            const entry = { name, value: await openSecret(key, "registry", name, record) };
            if (isStoredEntry(entry)) return { raw, name, entry };
        } catch { /* it does not open */ }
        return { raw, name, entry: null, why: "damaged" };
    }));
    return { form, whole: null, slots };
}

/**
 * The entries that could be read, in their stored order.
 * @param o what storage holds
 * @returns the entries
 */
export function readableEntries(o: OpenedRegistry): RegistryEntry[] {
    return o.slots.flatMap((s) => (s.entry ? [s.entry] : []));
}

/**
 * What of the store cannot be read. One entry is enough to make the whole of it unread: what it hides is not known.
 * @param o what storage holds
 * @returns names, a count and the reasons, or null when everything was read
 */
export function unreadOf(o: OpenedRegistry): UnreadableRegistry | null {
    const bad = o.slots.filter((s) => !s.entry);
    if (!o.whole && !bad.length) return null;
    // A form this code does not know is the case the warning's own words already cover.
    const why = [...new Set(o.whole ? [o.whole] : bad.map((s) => s.why!))].filter((w) => w !== "form");
    return {
        names: o.whole ? [] : [...new Set(bad.flatMap((s) => (s.name === null ? [] : [s.name])))],
        unnamed: o.whole ? 0 : bad.filter((s) => s.name === null).length, whole: o.whole !== null, ...(why.length ? { why } : {}),
    };
}

/** Whether the values are stored encrypted, all of them; false for an empty list, which has none. */
export const isEncrypted = (o: OpenedRegistry): boolean => o.form === "encrypted" && !o.whole && o.slots.length > 0;

/** Whether some value that can be read is stored in the clear. */
export const holdsPlain = (o: OpenedRegistry): boolean => o.slots.some((s) => s.entry !== null && !isSealedEntry(s.raw));

/**
 * One entry, encrypted, then opened again and compared: what is stored is known to give the value back.
 * @param key the key
 * @param entry the entry
 * @returns the entry with its encrypted form as what storage is to hold
 * @throws when it does not give the value back
 */
async function sealed(key: VaultKey, entry: RegistryEntry): Promise<Slot> {
    const record = await sealSecret(key, "registry", entry.name, entry.value);
    if (await openSecret(key, "registry", entry.name, record) !== entry.value) throw new Error("an encrypted secret did not give its value back");
    return { raw: { name: entry.name, ...record } satisfies SealedEntry, name: entry.name, entry };
}

/**
 * The key a new record is made under. One this version does not know is replaced only when nothing is stored that may be
 * under it: an entry that cannot be read may be a record of a form this version does not know either.
 * @param o what storage holds
 * @returns the key, its write committed
 * @throws {VaultKeyUnknown} when the unknown key has to stay
 */
async function keyToWrite(o: OpenedRegistry): Promise<VaultKey> {
    try { return await makeVaultKey("registry"); }
    catch (e) {
        if (!(e instanceof VaultKeyUnknown) || o.slots.some((s) => !s.entry || isSealedEntry(s.raw))) throw e;
        await dropVaultKey("registry");
        recordHousekeeping({ level: "warn", subsystem: "secrets", kind: "registry-key-replaced" });
        return makeVaultKey("registry");
    }
}

/** What a change writes, with what it then holds, so the worker takes it in without opening it again. `plainKept` is set
 *  when the list could have been encrypted and was not. */
export interface RegistryWrite { next: unknown; opened: OpenedRegistry; plainKept?: true }

/** The write that stores these entries as they are, in the form the list has. */
function asStored(form: "old" | "encrypted", slots: Slot[]): RegistryWrite {
    const raws = slots.map((s) => s.raw);
    return { next: form === "old" ? raws : { v: 2, entries: raws } satisfies EncryptedRegistry, opened: { form, whole: null, slots } };
}

/**
 * The write that stores every entry encrypted. A record that is already there stays as it is.
 * @param key the key
 * @param slots the entries, every one of them read
 * @returns the write
 * @throws when one does not give its value back
 */
async function allSealed(key: VaultKey, slots: Slot[]): Promise<RegistryWrite> {
    return asStored("encrypted", await Promise.all(slots.map((s) => (isSealedEntry(s.raw) ? s : sealed(key, s.entry!)))));
}

/**
 * The write that encrypts an older list, when there is one and all of it can be read.
 * @param o what storage holds
 * @returns the write, or null when there is nothing to encrypt
 * @throws when the key or a comparison fails: the older list then stays
 */
export async function upgradeWrite(o: OpenedRegistry): Promise<RegistryWrite | null> {
    if (o.form !== "old" || !o.slots.length || unreadOf(o)) return null;
    return allSealed(await keyToWrite(o), o.slots);
}

/**
 * Why a new name is refused over an older list that has entries to repair: its value could not be stored encrypted in a
 * list of its own, and no new value is written in the old form.
 * @param bad what cannot be read
 * @returns the sentence
 */
function repairFirst(bad: UnreadableRegistry): string {
    const n = bad.names;
    const names = n.length > 4 ? `${n.slice(0, 3).join(", ")} and ${n.length - 3} more` : n.join(", ");
    if (!n.length) return REMOVE_FIRST;
    if (!bad.unnamed) return `The value was not saved. First enter again or remove each secret that cannot be read: ${names}.`;
    return `The value was not saved. First enter again or remove ${names}, and remove each entry that has no name.`;
}

/**
 * The write of a list some entry was taken out of. Nothing new is stored, so it goes ahead when there is no key.
 * @param o what storage held
 * @param slots the entries that stay
 * @returns the write
 */
async function without(o: OpenedRegistry, slots: Slot[]): Promise<RegistryWrite> {
    const left: OpenedRegistry = { form: o.form, whole: null, slots };
    try { return await upgradeWrite(left) ?? asStored(o.form, slots); }
    catch { return { ...asStored(o.form, slots), plainKept: true }; }
}

/**
 * What one change makes of the stored thing. The entries it does not name stay as they are stored, the unreadable ones
 * included, so repairing one keeps the rest; the change after which every entry of an older list can be read stores the
 * whole of it encrypted.
 * @param o what storage holds now
 * @param p the change
 * @returns what to store, or why the change is refused
 */
export async function changeRegistry(o: OpenedRegistry, p: { op?: unknown; name?: unknown; value?: unknown }): Promise<RegistryWrite | { error: string }> {
    if (p.op === "drop-unreadable") return o.whole ? asStored("old", []) : without(o, o.slots.filter((s) => s.entry || s.name !== null));
    if (typeof p.name !== "string") return { error: "a secret is named by a string" };
    const at = o.slots.findIndex((s) => s.name === p.name);
    const rest = o.slots.filter((s) => s.name !== p.name);
    if (p.op === "remove") return at < 0 || o.whole ? { error: "no such secret" } : without(o, rest);
    if (p.op !== "add") return { error: "unknown op" };
    if (typeof p.value !== "string") return { error: "a secret's value is a string" };
    // Replacing the whole of an unknown list would delete it unasked: that is `drop-unreadable`'s, which the person confirms.
    if (o.whole) return { error: "The stored list cannot be read, so nothing can be added to it." };
    const entry = { name: p.name, value: p.value };
    const why = entryRefusal(o.slots.map((s) => ({ name: s.name ?? "", value: s.entry?.value ?? "" })), entry);
    if (why) return { error: why };
    const bad = unreadOf({ form: o.form, whole: null, slots: rest });
    if (bad && o.form === "old" && at < 0) return { error: repairFirst(bad) };
    // The forms before the write: a list whose values cannot all be matched is never stored by a change.
    try { registrySubs([...rest.flatMap((s) => (s.entry ? [s.entry] : [])), entry]); } catch { return { error: NOT_CHECKED }; }
    let key: VaultKey;
    try { key = await keyToWrite(o); } catch (e) { return { error: e instanceof VaultKeyUnknown ? REMOVE_FIRST : KEY_NOT_GIVEN }; }
    try {
        const slot = await sealed(key, entry);
        const place = at < 0 ? rest.length : o.slots.slice(0, at).filter((s) => s.name !== p.name).length;
        const slots = [...rest.slice(0, place), slot, ...rest.slice(place)];
        return bad ? asStored(o.form, slots) : await allSealed(key, slots);
    } catch { return { error: NOT_CHECKED }; }
}
