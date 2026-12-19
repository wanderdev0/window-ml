// drafts.ts — WHAT YOU TYPED, kept until a runtime has taken it: the app's copy of the page's rules
// (src/sidebar/drafts.ts). The box is saved per session as it is typed; sending HOLDS the text until the send's answer
// arrives; a failure puts it back in front of anything typed since; a send still held when the app died comes back on
// the next start. Storage is AsyncStorage, read once at startup into memory, so a box can draw its draft synchronously.
//
// Three rules about storage (docs/spec/DRAFTS.md, G3 to G5):
//  - WRITES GO IN ORDER: every write for a storage key runs through one promise queue, each with a catch, so a
//    `removeItem` never lands after a later `setItem`, a failed write does not break the queue, and the last save wins.
//  - A STORAGE FAILURE NEVER BLANKS THE APP: if the startup read throws, the store is memory-only for this run (no
//    further AsyncStorage calls) and says why (`draftsNotSaved`); a failed write says why too. The list shows the line.
//  - HELD BEFORE EMPTIED: a send's held record is written first, and the box is emptied only when that write succeeded
//    (and only if it still holds that text). If the write failed the send still goes and the box keeps the text until
//    the answer, so a failure cannot lose it.

import AsyncStorage from "@react-native-async-storage/async-storage";

const DRAFT = "wml-draft:";
const SENDING = "wml-sending:";

/** Drafts in memory, mirrored to storage on every change. */
// state: cache
const drafts = new Map<string, string>();
/** Sends in flight: those of this run, and (after `loadDrafts`) none left over from a dead one. */
// state: cache
const held = new Map<string, Held[]>();

/** A send in flight. `emptied` is memory only (never stored): whether its box was emptied, i.e. its held write landed. */
interface Held { id: string; text: string; emptied?: boolean }
// state: plumbing
const listeners = new Set<(key: string) => void>();
// state: plumbing
const reasonListeners = new Set<() => void>();
// state: plumbing (who hears that a key gained or lost its draft: the list's marker)
const markListeners = new Set<() => void>();
// state: cache (the keys that hold a draft; replaced, never mutated, so a reader can compare it by identity)
let marked: ReadonlySet<string> = new Set();
/** The write queue's tail per storage key: the next write for that key waits for it. */
// state: plumbing
const tails = new Map<string, Promise<boolean>>();
// state: ui
let notSaved: string | null = null;
// state: ui
let memoryOnly = false;
let seq = 0;

/** The longest reason the list shows, in characters, before the ellipsis. */
const REASON_MAX = 240;

/** A storage error's text cut to one line for the list: whitespace runs (newlines included) become one space, and
 *  anything past 240 characters becomes "…". Plain text in, plain text out: markup stays literal. */
export function clampReason(reason: string): string {
    const one = reason.replace(/\s+/g, " ").trim();
    const chars = Array.from(one);
    return chars.length > REASON_MAX ? chars.slice(0, REASON_MAX).join("") + "…" : one;
}

/** Why drafts are not being saved (a failed start read or write), or null while they are. Sticky for the run. */
export const draftsNotSaved = (): string | null => notSaved;

/** Hear when `draftsNotSaved` changes. Returns the unsubscribe. */
export function onDraftsNotSaved(cb: () => void): () => void {
    reasonListeners.add(cb);
    return () => { reasonListeners.delete(cb); };
}

function noteFailure(e: unknown, memory = false): void {
    if (memory) memoryOnly = true;
    let text = "";
    // A rejection can be anything, including a value `String` throws on (`Object.create(null)`): never let the reason
    // be what breaks the queue.
    try { text = e instanceof Error && e.message ? e.message : String(e); } catch { /* no text to give */ }
    notSaved = clampReason(text) || "storage error";
    for (const cb of reasonListeners) cb();
}

/** Run one storage write after every earlier write for `storageKey`, never throwing: resolves true when it landed,
 *  false when it failed (the reason is recorded) or the store is memory-only. */
function enqueue(storageKey: string, op: () => Promise<void>): Promise<boolean> {
    if (memoryOnly) return Promise.resolve(false);
    // The tail is caught before chaining, so even a write that failed in a way nothing foresaw cannot skip the ones
    // queued behind it.
    const run = (tails.get(storageKey) ?? Promise.resolve(true)).catch(() => false).then(async () => {
        if (memoryOnly) return false;
        try { await op(); return true; } catch (e) { try { noteFailure(e); } catch { /* the write failed; that is recorded or not, but it never rejects */ } return false; }
    });
    tails.set(storageKey, run);
    void run.then(() => { if (tails.get(storageKey) === run) tails.delete(storageKey); });
    return run;
}

/** Resolve once every queued storage write (for one session's `key`, or all) has finished, landed or failed. */
export async function draftsSettled(key?: string): Promise<void> {
    for (;;) {
        const pending = [...tails].filter(([k]) => key === undefined || k === DRAFT + key || k === SENDING + key).map(([, p]) => p);
        if (!pending.length) return;
        await Promise.all(pending);
    }
}

/** Read every draft into memory, putting back any send the last run left unconfirmed. Call once, before the first box.
 *  Never throws: a failed read makes the store memory-only for this run and records why (`draftsNotSaved`). */
export async function loadDrafts(): Promise<void> {
    let pairs: readonly (readonly [string, string | null])[];
    try {
        const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(DRAFT) || k.startsWith(SENDING));
        pairs = await AsyncStorage.multiGet(keys);
    } catch (e) {
        noteFailure(e, true);
        return;
    }
    for (const [k, v] of pairs) if (k.startsWith(DRAFT) && v) drafts.set(k.slice(DRAFT.length), v);
    marked = new Set([...marked, ...drafts.keys()].filter(hasDraft));
    tellMarks();
    for (const [k, v] of pairs) {
        if (!k.startsWith(SENDING) || !v) continue;
        const key = k.slice(SENDING.length);
        let unsent: { text: string }[] = [];
        try { unsent = JSON.parse(v); } catch { /* unreadable: nothing to restore */ }
        if (!Array.isArray(unsent)) unsent = [];
        if (unsent.length) drafts.set(key, joinDraft(unsent.map((u) => u.text).join("\n\n"), drafts.get(key) ?? ""));
        remark(key);
        // The draft first: the held record goes only once its text is safely a draft, so a failed write loses nothing.
        if (!unsent.length || await persist(key)) await enqueue(k, () => AsyncStorage.removeItem(k));
    }
}

/** Put text that did not get through in front of what the box holds now, a blank line between. */
export function joinDraft(unsent: string, typed: string): string {
    return [unsent, typed].filter((t) => t.trim()).join("\n\n");
}

/** Queue the write of a key's draft as it is when the write runs (so a burst of saves ends on the last one). */
function persist(key: string): Promise<boolean> {
    return enqueue(DRAFT + key, async () => {
        const t = drafts.get(key);
        if (t) await AsyncStorage.setItem(DRAFT + key, t);
        else await AsyncStorage.removeItem(DRAFT + key);
    });
}

/** Queue the write of a key's held sends as they are when the write runs. Resolves true when it landed. */
function persistHeld(key: string): Promise<boolean> {
    return enqueue(SENDING + key, async () => {
        const list = (held.get(key) ?? []).map(({ id, text }) => ({ id, text }));
        if (list.length) await AsyncStorage.setItem(SENDING + key, JSON.stringify(list));
        else await AsyncStorage.removeItem(SENDING + key);
    });
}

/** Whether `key` holds a draft: non-blank text or a send with no answer yet (DRAFTS.md G1). */
const hasDraft = (key: string): boolean => !!drafts.get(key)?.trim() || !!held.get(key)?.length;

const tellMarks = (): void => { for (const cb of markListeners) { try { cb(); } catch { /* a listener's fault is its own */ } } };

/** Bring `key`'s mark up to date, and tell the listeners if it flipped. */
function remark(key: string): void {
    const on = hasDraft(key);
    if (on === marked.has(key)) return;
    const next = new Set(marked);
    if (on) next.add(key); else next.delete(key);
    marked = next;
    tellMarks();
}

/** The keys that hold a draft (DRAFTS.md G1), for the list's pencil mark. The same set until a key's mark flips, so
 *  `useSyncExternalStore` can compare it by identity. */
export const draftKeys = (): ReadonlySet<string> => marked;

/** Hear when a key gains or loses its draft (a save, a send held or answered, the startup read, `forgetDraft`).
 *  Returns the unsubscribe. */
export function onDraftsChanged(cb: () => void): () => void {
    markListeners.add(cb);
    return () => { markListeners.delete(cb); };
}

/** Drop the text and held sends kept for `key`: a session deleted on this phone, whose draft would otherwise sit in
 *  storage with no row to show it. */
export function forgetDraft(key: string): void {
    drafts.delete(key);
    held.delete(key);
    void persist(key);
    void persistHeld(key);
    remark(key);
}

/** The box's text for `key`. */
export const draftOf = (key: string): string => drafts.get(key) ?? "";

/** Save the box's text as typed. */
export function saveDraft(key: string, text: string): void {
    if (text) drafts.set(key, text); else drafts.delete(key);
    void persist(key);
    remark(key);
}

/** Hear when drafts.ts itself changed a box for a key: emptied it after a send was held, or put failed text back. Returns the unsubscribe. */
export function onDraftRestored(cb: (key: string) => void): () => void {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
}

const tell = (key: string): void => { for (const cb of listeners) cb(key); };

/** Empty the box for `key` if it still holds exactly `text` (the person may have edited it meanwhile). */
function emptyIfSame(key: string, text: string): boolean {
    if (draftOf(key).trim() !== text.trim() || !draftOf(key)) return false;
    saveDraft(key, "");
    tell(key);
    return true;
}

/** Whether pressing send for `key` with `text` would send what is already on its way: a send of that text is in
 *  flight and its box was NOT emptied (its held write is still running, or failed so the box kept the text). The
 *  composer asks this, not a ref of its own, so a composer remounted mid-send cannot send the same text twice. Once the
 *  box was emptied, the same words typed again are a new message. Empty text is never in flight: an image-only send
 *  took its images from the box already, so refusing "" would only drop the next photo sent during a long answer. */
export function sendInFlightFromBox(key: string, text: string): boolean {
    const t = text.trim();
    if (!t) return false;
    return (held.get(key) ?? []).some((h) => !h.emptied && h.text.trim() === t);
}

/** Send, holding the text until `send` resolves. The held record is written FIRST and the box is emptied only when
 *  that write landed (and still holds `text`); if it failed the send still goes and the box keeps the text until the
 *  answer. A failure puts the text back in front of anything typed since. `onHeld` is called once, when the held write
 *  has settled either way, before `send` runs. */
export async function sendHeld(key: string, text: string, send: () => Promise<{ ok: boolean; error?: string }>, onHeld?: () => void): Promise<{ ok: boolean; error?: string }> {
    const id = `${Date.now()}-${++seq}`;
    const entry: Held = { id, text };
    held.set(key, [...(held.get(key) ?? []), entry]);
    remark(key);
    const wrote = await persistHeld(key);
    let emptied = wrote && emptyIfSame(key, text);
    entry.emptied = emptied;
    try { onHeld?.(); } catch { /* a callback's failure is not the send's */ }
    let r: { ok: boolean; error?: string };
    try { r = await send(); } catch (e) { r = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    held.set(key, (held.get(key) ?? []).filter((h) => h.id !== id));
    if (!held.get(key)!.length) held.delete(key);
    remark(key);
    await persistHeld(key);
    if (r.ok) {
        // It arrived: a box that kept the text (the held write failed) lets it go now, if it is still that text.
        if (!emptied) emptied = emptyIfSame(key, text);
    } else if (emptied || draftOf(key).trim() !== text.trim()) {
        saveDraft(key, joinDraft(text, draftOf(key)));
        tell(key);
    }
    return r;
}
