// sw-privacy.ts — privacy mode: which tabs no run may see or act on, read by every worker choke point (docs/spec/PRIVACY_MODE.md).

import { defineState } from "../state-registry";
import { noteRunMechanic } from "./sw-runs";
import { recordRunLog } from "./sw-run-log";
import { tabNow } from "./top-frame";

/** The one `chrome.storage.local` key. No key means off. */
export const PRIVACY_KEY = "privacyMode";

/** Where the salt for the URL hashes is kept (`chrome.storage.local`), so the switch never holds a URL in the clear. */
export const PRIVACY_SALT_KEY = "privacyModeSalt";
/** The `chrome.storage.session` marker of this browser session: `true` once its match is stored. Absent means a new one (a
 *  restart, or the extension reloaded), which is when "this tab" entries are matched again by URL; {@link MATCH_BEGUN},
 *  a match not stored yet, which is made again. */
export const PRIVACY_SESSION_KEY = "privacyModeSession";
/** The marker while this browser session's match is made. */
const MATCH_BEGUN = "matching";

/**
 * What the switch holds: "all tabs", or the tabs "this tab" was set on. Each such tab's current URL is kept as a salted
 * hash (`urls`, by tab id), so that after a restart, when tab ids are new, the tab restored on that URL is covered again
 * (`pending`: the hashes of entries not yet matched in this browser session).
 */
export interface PrivacyState { all: boolean; tabs: number[]; urls: Record<string, string>; pending: string[] }

/** The choke point that refused a call, as the run log names it (docs/spec/PRIVACY_MODE.md, "The choke points"). */
export type PrivacyGate = "delegate" | "cdp" | "capture" | "isolated-exec" | "inject" | "page-identity" | "placement" | "session-fetch";

/** What the model reads for every call gates 1 to 8 refuse. It names no tab, URL, title or gate. */
export const PRIVACY_REFUSAL = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";

const OFF: PrivacyState = { all: false, tabs: [], urls: {}, pending: [] };
/** What a value that cannot be read as the switch counts as: on, everywhere. The switch fails closed. */
const CLOSED: PrivacyState = { all: true, tabs: [], urls: {}, pending: [] };
/** A hash as {@link urlHash} writes it. */
const HASH = /^[0-9a-f]{64}$/;

/**
 * The stored value as the switch. Absent is off; anything present that is not the switch's shape is ON for every tab,
 * since a gate that answers "open" on a value it could not read is the bug this switch exists to prevent.
 * @param v what storage holds under the key
 * @returns the switch
 */
export function parsePrivacy(v: unknown): PrivacyState {
    if (v === undefined) return OFF;
    if (!v || typeof v !== "object") return CLOSED;
    const o = v as { all?: unknown; tabs?: unknown; urls?: unknown; pending?: unknown };
    if (typeof o.all !== "boolean" || !Array.isArray(o.tabs) || !o.tabs.every((t) => Number.isInteger(t))) return CLOSED;
    // The restart's fields are optional (a value written before them has neither), but present they must be readable.
    const urls = o.urls === undefined ? {} : o.urls, pending = o.pending === undefined ? [] : o.pending;
    if (!urls || typeof urls !== "object" || Array.isArray(urls) || !Object.values(urls).every((h) => typeof h === "string" && HASH.test(h))) return CLOSED;
    if (!Array.isArray(pending) || !pending.every((h) => typeof h === "string" && HASH.test(h))) return CLOSED;
    const tabs = [...new Set(o.tabs as number[])];
    return { all: o.all, tabs, urls: Object.fromEntries(Object.entries(urls as Record<string, string>).filter(([k]) => tabs.includes(Number(k)))), pending: [...new Set(pending as string[])] };
}

// state: cache — the worker's copy of the stored switch, kept current by storage.onChanged; the store is declared below.
let copy: PrivacyState | null = null;
// state: plumbing — the first read on a cold worker, which every gate waits for.
let loading: Promise<PrivacyState> | null = null;
// state: plumbing — the switch as last changed before that read has ended, by the change's own event.
let late: PrivacyState | null = null;

// state: plumbing — writes the worker makes itself (a closed tab, a swapped id, an opened link), one at a time.
let writes: Promise<unknown> = Promise.resolve();
// state: plumbing — how many of those writes are queued or running; with none, a gate answers without touching the queue.
let queued = 0;
/**
 * The switch as it stands. On a cold worker this waits for the first read of storage before it answers, and a read
 * that fails answers ON for every tab.
 * @returns the switch
 */
export function privacyState(): Promise<PrivacyState> {
    // A tab event's write already queued (a link opened from a covered tab, a restored tab matched by URL) lands first:
    // a gate that answered from before it would leave that tab open for as long as the write takes. With nothing queued
    // the gate does not wait on the queue at all: a gate adds no turn to the path it sits on that the read itself does
    // not, so turning the gates on reorders nothing on a run's start or end (PRIVACY_MODE.md, "State").
    return queued ? writes.then(current) : current();
}

/**
 * The switch without waiting for the worker's queued writes (which themselves run inside that queue).
 * @returns the switch
 */
function current(): Promise<PrivacyState> {
    if (copy) return Promise.resolve(copy);
    return loading ??= (async () => {
        try {
            // A new browser session is matched by URL first: the gate waits for it, as for the read itself.
            await startOfSession();
        } catch { copy = CLOSED; }
        // Not settled: covered for who asked, and not kept, so the next to ask has it matched again.
        return copy ?? CLOSED;
    })().finally(() => { loading = null; late = null; });
}

/**
 * Whether no run may see or act on this tab: "all tabs", or "this tab" set on it.
 * @param tabId the tab; none (a tabless run's call) is covered only by "all tabs"
 * @returns true when the call must be refused
 */
export async function tabCovered(tabId: number | null | undefined): Promise<boolean> {
    const s = await privacyState();
    return s.all || (tabId != null && s.tabs.includes(tabId));
}

/**
 * Whether the person's browser session is closed to runs: "all tabs" only (no rendered or credentialed fetch, no
 * Sheets read with their cookies).
 * @returns true when "all tabs" is on
 */
export async function sessionCovered(): Promise<boolean> {
    return (await privacyState()).all;
}

/**
 * Whether a page's URL is covered where there is no live tab to key on (a session resumed with no tab names the page it
 * was on, from its stored row): "all tabs", or the URL's hash ({@link urlHash}, the exact string, as the restart match
 * hashes it) is one the switch holds, bound to a tab or pending. Fails closed: a switch, or a salt, that cannot be read
 * is covered. It never makes or writes a salt: with hashes held and no usable stored salt, the URL is covered.
 * @param url the page's URL as stored
 * @param by the switch it is judged by; omitted, the switch as it is now
 * @returns true when the model must not read it
 */
export async function urlCovered(url: string, by?: PrivacyState): Promise<boolean> {
    try {
        const s = by ?? await privacyState();
        if (s.all) return true;
        const held = new Set([...Object.values(s.urls), ...s.pending]);
        if (!held.size || !url) return false;
        // Read only: the hashes held were made with the stored salt, and one minted here would match none of them. No usable
        // salt is covered.
        const got = salt ?? (await readSalt());
        if (!got) return true;
        return held.has(await digestWith(got, url));
    } catch { return true; }
}

/**
 * Record a refusal in the run log (the tab id and the gate, never the URL) and return the fixed text the model reads.
 * @param gate the choke point
 * @param at the tab the call was for, and the run when the caller knows it
 * @returns {@link PRIVACY_REFUSAL}
 */
export function privacyRefusal(gate: PrivacyGate, at: { tabId?: number | null; runId?: string | null } = {}): string {
    const report = { subsystem: "privacy", kind: "refused", reason: gate, ...(at.tabId != null ? { detail: { tab: at.tabId } } : {}) };
    if (at.runId) recordRunLog(at.runId, report);
    else if (at.tabId != null) noteRunMechanic(at.tabId, report);
    return PRIVACY_REFUSAL;
}

/**
 * What the PERSON reads when a run would be placed on a covered tab (gate 7): their own switch, named, since it is
 * theirs to turn off. Never shown to a model or a page.
 * @param tabId the tab, or none (a run that would open one)
 * @returns the sentence, or null when nothing covers it
 */
export async function placementRefusal(tabId: number | null): Promise<string | null> {
    const s = await privacyState();
    if (s.all) return PLACEMENT_ALL;
    return tabId != null && s.tabs.includes(tabId) ? PLACEMENT_TAB : null;
}
const PLACEMENT_ALL = "Privacy mode is on for all tabs: no run can use a tab until it is turned off.";
const PLACEMENT_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";

/**
 * The person's sentence for something a gate already refused: {@link placementRefusal}, or the tab's sentence when the
 * switch was turned off since (the refusal happened; it is still said, never dropped).
 * @param tabId the tab, or none
 * @returns the sentence
 */
export async function placementText(tabId: number | null | undefined): Promise<string> {
    return (await placementRefusal(tabId ?? null)) ?? PLACEMENT_TAB;
}

/** A call refused by privacy mode. Its message is the fixed text, so a caller that hands an error's message to the
 *  model hands it exactly that. */
export class PrivacyRefused extends Error {
    constructor(readonly gate: PrivacyGate) { super(PRIVACY_REFUSAL); this.name = "PrivacyRefused"; }
}

/**
 * Throw {@link PrivacyRefused} (and log it) when the tab is covered.
 * @param gate the choke point
 * @param tabId the tab the call is for
 * @param runId the run, when the caller knows it
 */
export async function refuseIfCovered(gate: PrivacyGate, tabId: number | null | undefined, runId?: string | null): Promise<void> {
    if (!await tabCovered(tabId)) return;
    privacyRefusal(gate, { tabId, runId });
    throw new PrivacyRefused(gate);
}

/** The switch as stored now. */
const readSwitch = async (): Promise<PrivacyState> => parsePrivacy((await chrome.storage.local.get(PRIVACY_KEY))?.[PRIVACY_KEY]);

/**
 * Change the switch from the worker's own events. The worker never turns it on or off; it only keeps the person's
 * choice attached to the same tabs.
 * @param edit the new value from the stored one, or null for no change. It cannot wait: nothing but the write stands
 *  between the read it is given and its result being stored
 * @param before what the edit needs that must be waited for (a tab lookup, a hash), done before that read; what it
 *  learns is judged again by `edit`, against the value as it is then
 * @returns when it is stored
 */
function editState(edit: (s: PrivacyState) => PrivacyState | null, before?: (s: PrivacyState) => Promise<void>): Promise<void> {
    queued++;
    const run = writes.then(async () => {
        // On a cold worker the restart match runs first: an event's write must not stand in for it. A switch it closed
        // (a lost salt) is not edited either: the stored value stays for the match to read again.
        if ((await current()) === CLOSED) return;
        // Never rewrite a value we cannot read, nor write one where there was none.
        const editable = (s: PrivacyState): boolean => s !== CLOSED && s !== OFF;
        if (before) {
            const s = await readSwitch();
            if (!editable(s)) return;
            await before(s);
        }
        const s = await readSwitch();
        const next = editable(s) ? edit(s) : null;
        if (!next) return;
        copy = next;
        clearStoredCover();
        await chrome.storage.local.set({ [PRIVACY_KEY]: next });
    }).finally(() => { queued--; });
    writes = run.catch(() => undefined);
    return run;
}

/** The value with `tabId` bound to a URL hash (listed, with its hash kept). */
const bind = (s: PrivacyState, tabId: number, hash: string | null): PrivacyState => ({
    ...s, tabs: s.tabs.includes(tabId) ? s.tabs : [...s.tabs, tabId], urls: hash ? { ...s.urls, [tabId]: hash } : s.urls,
});
/** The value without `tabId`. */
const unbind = (s: PrivacyState, tabId: number): PrivacyState => {
    const urls = { ...s.urls };
    delete urls[tabId];
    return { ...s, tabs: s.tabs.filter((x) => x !== tabId), urls };
};

/** A closed tab's id is dropped: "this tab" ends when the tab closes. */
export const privacyTabClosed = (tabId: number): Promise<void> => editState((s) => s.tabs.includes(tabId) ? unbind(s, tabId) : null);
/** Chrome swapped the tab's id (a prerendered page put in, a discarded tab restored): the cover moves with the tab. */
export const privacyTabReplaced = (added: number, removed: number): Promise<void> =>
    editState((s) => s.tabs.includes(removed) ? bind(unbind(unbind(s, removed), added), added, s.urls[removed] ?? null) : null);
/** A tab opened from a covered tab inherits the cover: a link opened from the bank's page is the bank's page. */
export const privacyTabOpened = (tabId: number, opener: number | undefined): Promise<void> =>
    opener == null ? Promise.resolve() : editState((s) => s.tabs.includes(opener) && !s.tabs.includes(tabId) ? bind(s, tabId, null) : null);

/**
 * A tab showing a URL: a listed tab's hash is kept current (the URL a restart restores is the last one it showed), and
 * an unlisted tab whose URL matches a pending entry is covered under its id (a late restore). A pending entry stays
 * for the rest of the browser session, so two tabs restored on the same URL are both covered.
 * @param tabId the tab
 * @param url the URL it shows or is about to load
 * @returns when stored
 */
export const privacyTabAt = (tabId: number, url: string): Promise<void> => {
    let h: string | null = null;
    return editState((s) => {
        // No hash made: the tab was neither listed nor awaited. One covered since then gets its hash from its own fill.
        if (!h) return null;
        if (s.tabs.includes(tabId)) return s.urls[tabId] === h ? null : bind(s, tabId, h);
        return s.pending.includes(h) ? bind(s, tabId, h) : null;
    }, async (s) => { if (s.tabs.includes(tabId) || s.pending.length) h = await urlHash(url, s); });
};

/**
 * A tab the person just covered gets its URL hash now, not only at its next navigation, or a restart before that would
 * lose it. Queued with the tab events, so a restart match never reads the value without it.
 * @param tabId the tab
 * @returns when stored
 */
const privacyTabFill = (tabId: number): Promise<void> => {
    const waits = (s: PrivacyState): boolean => s.tabs.includes(tabId) && !s.urls[tabId];
    let h: string | null = null;
    return editState((s) => h && waits(s) ? bind(s, tabId, h) : null, async (s) => {
        if (!waits(s)) return;
        const t = await tabNow(tabId);
        if (t) tabIsOpen(tabId); else notOpen.add(tabId);
        const url = t ? urlOf(t) : "";
        if (url) h = await urlHash(url, s);
    });
};

// state: cache — the covered tabs the browser reported as not open when their URL was looked up: on no page, so none is
// waited for ({@link awaitsHash}). A tab event under the id drops it.
const notOpen = new Set<number>();
/** The browser has this tab. A stored URL's answer given while it was not open does not count the page it is on, so none is kept. */
const tabIsOpen = (tabId: number): void => { if (notOpen.delete(tabId)) clearStoredCover(); };

/**
 * Have the URL hashes the switch still waits for stored, and read it again.
 * @param s the switch
 * @returns the switch as it is then
 */
export async function fillHashes(s: PrivacyState): Promise<PrivacyState> {
    await Promise.all(s.tabs.filter((id) => !s.urls[id]).map((id) => privacyTabFill(id).catch(() => undefined)));
    return privacyState();
}

// state: cache — the salt, read once per worker.
let salt: string | null = null;
/**
 * A URL as the switch keeps it: SHA-256 of a per-profile salt and the URL, so the stored value names no page. The salt
 * is kept in `chrome.storage.local` and made only while the switch holds no hash (the first cover): with a hash held,
 * a new salt would match none of the hashes made with the lost one, so it throws instead and the caller writes nothing.
 * @param url the URL
 * @param held the switch the hash is for; omitted, a missing salt is made
 * @returns the hex digest
 */
export async function urlHash(url: string, held?: PrivacyState): Promise<string> {
    if (!salt) {
        // A read that rejects throws here: a salt that could not be read is not one to make over.
        const got = await readSalt();
        if (got) salt = got;
        else if (held && holdsHash(held)) throw new Error("privacy mode: the salt is lost while hashes are held");
        else {
            salt = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
            await chrome.storage.local.set({ [PRIVACY_SALT_KEY]: salt });
        }
    }
    return digestWith(salt, url);
}

/**
 * The stored salt when it is usable (a string of at least 32 characters), else null. Never makes one; a read that
 * fails rejects.
 * @returns the salt, or null
 */
async function readSalt(): Promise<string | null> {
    const got = (await chrome.storage.local.get(PRIVACY_SALT_KEY))?.[PRIVACY_SALT_KEY];
    return typeof got === "string" && got.length >= 32 ? got : null;
}

/** Whether the switch holds a URL hash, bound to a tab or pending: one made with the stored salt. */
const holdsHash = (s: PrivacyState): boolean => Object.keys(s.urls).length > 0 || s.pending.length > 0;

/** SHA-256 of a salt and a URL, as {@link urlHash} stores it, in hex. */
async function digestWith(saltValue: string, url: string): Promise<string> {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${saltValue}\n${url}`));
    return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A tab's URL, the restored one included while it has not loaded (`pendingUrl` before `url`, measured). */
const urlOf = (t: { url?: string; pendingUrl?: string }): string => t.pendingUrl || t.url || "";

/**
 * The switch as stored, matched again by URL when this is a new browser session (no marker in `chrome.storage.session`:
 * a restart, or the extension reloaded) or its match was not stored. A listed tab still open on the URL it was hashed at keeps its id (a reload
 * keeps tab ids); every other entry becomes pending, and the pending entries of the session before are dropped. Then
 * every open tab on a pending URL is covered under its id. Measured: restored tabs exist, with their URL, by the time
 * the worker runs; one restored later (a crash restore) is caught by `onCreated`/`onUpdated`. The match is stored only
 * over the value it was made from: a switch changed while it was made is matched again, {@link MATCH_TRIES} times in all.
 * The session counts as matched only once the match is stored: a worker that ends before that leaves it to the next one.
 * It sets the worker's copy itself, with no wait after the last look at a change, so none is missed between the two.
 * @returns when the copy is set; it stays unset when the switch changed under every try: nothing is stored then, and the
 *  session counts as new
 */
async function startOfSession(): Promise<void> {
    let s = await readSwitch();
    // A marker that cannot be read counts as a new browser session: skipping the match would leave a restored tab
    // uncovered. The entries already pending are then kept too, so a session that was not new loses nothing.
    // The same for a match that was begun and never marked as stored: it may have been, and have left entries pending.
    let keep = false;
    const mark = await Promise.resolve(chrome.storage.session?.get(PRIVACY_SESSION_KEY)).then((r) => r?.[PRIVACY_SESSION_KEY], () => { keep = true; });
    if (mark && mark !== MATCH_BEGUN) { copy = late ?? s; return; }
    const begun = mark === MATCH_BEGUN;
    if (begun) keep = true;
    for (let n = 0; n < MATCH_TRIES; n++) {
        if (!n && late) s = late;
        if (s === CLOSED || s === OFF) { copy = s; return; }
        // Hashes held and no usable salt (lost, or its read failing): nothing can be matched, so every tab is covered, as for a
        // value that cannot be read. The session is not marked as matched, so the next worker, after an eviction, matches again
        // and closes again rather than trusting last session's tab ids. The switch is not written.
        if (holdsHash(s) && !(salt ?? (await readSalt().catch(() => null)))) { copy = CLOSED; return; }
        if (!n) await markSession(MATCH_BEGUN);
        const next = await matched(s, keep, n > 0 || s === late || begun);
        // Nothing but the write stands between this read and the match being stored.
        const now = await readSwitch();
        if (JSON.stringify(now) === JSON.stringify(s)) {
            copy = next;
            if (next !== s) await chrome.storage.local.set({ [PRIVACY_KEY]: next });
            // Only now: a session marked as matched has its tab ids trusted by every later worker.
            await markSession(true);
            return;
        }
        s = now;
    }
    await Promise.resolve(chrome.storage.session.remove(PRIVACY_SESSION_KEY)).catch(() => undefined);
}
/** Set this browser session's marker. One that cannot be set leaves the match to be made again. */
const markSession = (value: true | typeof MATCH_BEGUN): Promise<void> =>
    Promise.resolve(chrome.storage.session.set({ [PRIVACY_SESSION_KEY]: value })).catch(() => undefined);
/** How often one ask has the switch matched, each time because it was changed during the match before. */
const MATCH_TRIES = 5;

/**
 * A new browser session's match of the switch against the open tabs ({@link startOfSession}). It writes nothing but the
 * salt, when there is none to read and no hash held.
 * @param s the switch as stored
 * @param keep whether the entries already pending stay (the session may not be new)
 * @param changed whether `s` may have been changed in this browser session, so a tab it lists with no hash is this session's
 * @returns the switch, matched; `s` itself when there is nothing to change
 */
async function matched(s: PrivacyState, keep: boolean, changed: boolean): Promise<PrivacyState> {
    if (!s.tabs.length) return !s.pending.length || keep ? s : { ...s, pending: [] };
    const open = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
    const hashed = await Promise.all(open.filter((t) => t.id != null && urlOf(t)).map(async (t) => ({ id: t.id!, h: await urlHash(urlOf(t), s) })));
    let next: PrivacyState = { ...s, tabs: [], urls: {}, pending: [] };
    const pending = new Set<string>(keep ? s.pending : []);
    for (const id of s.tabs) {
        const h = s.urls[id];
        const still = hashed.find((t) => t.id === id);
        // The same tab (an extension reload): kept, whatever its URL hash says, and with none while it shows no URL. A
        // hash-less entry of the session before with no live id is lost: there is nothing to match it by.
        if (still) next = bind(next, id, still.h);
        else if (open.some((t) => t.id === id) || (!h && changed)) next = bind(next, id, h ?? null);
        else if (h) pending.add(h);
    }
    for (const t of hashed) if (pending.has(t.h)) next = bind(next, t.id, t.h);
    return { ...next, pending: [...pending] };
}

// state: plumbing — what each choke point that HOLDS something on a tab (the debugger, an isolated exec) lets go of when
// the switch covers it.
const onChange = new Set<(s: PrivacyState) => void>();
/**
 * Be told each time the switch changes, with its new value: how a choke point that holds a tab lets go of it at once.
 * @param fn the listener
 * @returns a function that removes it
 */
export function onPrivacyChange(fn: (s: PrivacyState) => void): () => void { onChange.add(fn); return () => onChange.delete(fn); }
/**
 * Whether a tab is covered by the copy this worker holds now, with no wait: for a path that cannot await (a stream's
 * chunk). Before the first read it answers covered, which fails closed.
 * @param tabId the tab
 * @returns true when covered, or not yet known
 */
export const coveredNow = (tabId: number): boolean => !copy || coveredBy(copy, tabId);
// state: cache — whether a stored page URL is covered, keyed by the exact URL string (the hash the switch keeps is of
// that string). Memory only, never stored; at most STORED_COVER_MAX entries, the oldest
// dropped. Cleared on every change of the switch and at a navigation of a covered tab, whose hash follows it.
const storedCover = new Map<string, boolean>();
const STORED_COVER_MAX = 64;
// state: plumbing — bumped at each clear, so a fill that began before a change does not write its stale answer.
let storedGen = 0;
/** Forget every stored URL's answer: the switch changed, or a covered tab's URL did. */
const clearStoredCover = (): void => { storedCover.clear(); storedGen++; };

/** Whether the switch, as this worker holds it, covers a tab or waits for one: only then can a page URL be held. */
export const holdsPages = (): boolean => !copy || copy.all || copy.tabs.length > 0 || copy.pending.length > 0;

/**
 * Whether the switch holds a page URL, with no wait: {@link urlCovered} for a path that cannot await. The answer is the one
 * {@link storedUrlCheck} filled, by the URL's hash; with none filled yet it is covered, and a fill is started.
 * @param url the page's URL as stored
 * @returns true when held, or not yet known
 */
export function urlCoveredNow(url: string): boolean {
    if (!copy) { void storedUrlCheck(url); return true; }
    if (copy.all) return true;
    if (!url || !holdsPages()) return false;
    const known = storedCover.get(url);
    if (known === undefined) void storedUrlCheck(url);
    return known ?? true;
}

/**
 * Fill {@link urlCoveredNow}'s answer for `url` ({@link urlCovered}, by its hash), awaited where the caller can wait: a
 * turn's start, a detach, a move. A change of the switch while it runs discards its answer.
 * @param url the URL as stored
 * @returns when filled
 */
export async function storedUrlCheck(url: string): Promise<void> {
    const s = await privacyState().catch(() => CLOSED);
    if (!url || s.all || (!s.tabs.length && !s.pending.length) || storedCover.has(url)) return;
    // A tab covered a moment ago has no hash yet: nothing can be judged by URL until it has (its write clears this).
    if (awaitsHash(s) && awaitsHash(await fillHashes(s).catch(() => s))) return;
    const gen = storedGen;
    const covered = await urlCovered(url);
    if (gen !== storedGen || !copy || awaitsHash(copy)) return;
    storedCover.delete(url);
    storedCover.set(url, covered);
    while (storedCover.size > STORED_COVER_MAX) storedCover.delete(storedCover.keys().next().value as string);
}

/** Whether an open covered tab has no URL hash yet, so no page URL can be judged by that switch. */
export const awaitsHash = (s: PrivacyState): boolean => s.tabs.some((id) => !s.urls[id] && !notOpen.has(id));

/** Whether a tab is covered under a given value of the switch, with no read. */
export const coveredBy = (s: PrivacyState, tabId: number): boolean => s.all || s.tabs.includes(tabId);

if (typeof chrome !== "undefined") {
    chrome.storage?.onChanged?.addListener((changes, area) => {
        if (area !== "local" || !(PRIVACY_KEY in changes)) return;
        const now = parsePrivacy(changes[PRIVACY_KEY].newValue);
        clearStoredCover();
        // Before the first read has ended, the change does not stand in for it: the switch may have to be matched first.
        if (copy) copy = now;
        else { late = now; current().catch(() => undefined); }
        for (const fn of onChange) try { fn(now); } catch { /* one listener's failure is not another's */ }
        // A tab the person just covered has no hash yet: it gets one now, not only at its next navigation, or a restart
        // before that would lose it.
        for (const id of now.tabs) if (!now.urls[id]) privacyTabFill(id).catch(() => undefined);
    });
    // A tab event is queued at once, in the listener, so a gate asked after it waits for it (privacyState). Each edit
    // decides inside the queue whether it applies; with the switch known to cover no tab and match no URL, nothing is
    // queued and no storage is read.
    const mayEdit = (): boolean => !copy || copy.tabs.length > 0 || copy.pending.length > 0;
    const quiet = (p: Promise<void>): void => { p.catch(() => undefined); };
    chrome.tabs?.onRemoved?.addListener((tabId) => { if (mayEdit()) quiet(privacyTabClosed(tabId)); });
    chrome.tabs?.onReplaced?.addListener((added, removed) => { if (mayEdit()) quiet(privacyTabReplaced(added, removed)); });
    chrome.tabs?.onCreated?.addListener((tab) => {
        if (tab.id == null) return;
        tabIsOpen(tab.id);
        if (!mayEdit()) return;
        const url = urlOf(tab);
        quiet(privacyTabOpened(tab.id, tab.openerTabId));
        if (url) quiet(privacyTabAt(tab.id, url));
    });
    chrome.tabs?.onUpdated?.addListener((tabId, change) => {
        tabIsOpen(tabId);
        if (!change.url || !mayEdit()) return;
        // A covered tab's hash follows its navigation: a stored URL judged before it may be covered after it.
        if (!copy || copy.tabs.includes(tabId)) clearStoredCover();
        quiet(privacyTabAt(tabId, change.url));
    });
}

defineState({
    id: "privacy.mode", scope: "browser", realm: "worker", audience: "human", lostOn: [],
    describe: "Privacy mode: \"all tabs\", or the tabs \"this tab\" was set on. No run sees or acts on a covered tab until the person turns it off.",
    read: async () => { const s = await privacyState(); return s.all || s.tabs.length ? s : undefined; },
});

/** Forget the worker's copy, as an eviction does. Tests only. */
export const __resetPrivacyCopy = (): void => { copy = null; loading = null; late = null; salt = null; notOpen.clear(); clearStoredCover(); };
