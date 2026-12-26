// secret-fake.ts — the per-session fake that stands in for a secret in `/files` bytes, and the splice that puts the real bytes back when a fake or a marker is written to the file that holds them (rulings 100 and 101, SECRET_HANDLES.md).

import { API_KEY_SLUG, GITHUB_TOKEN_FRONT, githubTokenSpans, type SecretField } from "./secret-scrub";
import { valueForms } from "./secret-registry";
import { byteString, foldAscii } from "./secret-mask";
import { bytesToB64 } from "./contract/bytes-b64";

/** One form of one secret, in the stable order fakes are derived in: the config's fields in a fixed order, then the
 *  registry's entries in their stored order, each name's forms in their own order. `name` is the registry name or the
 *  field's slug (`window-ml-server`); `index` is the form's place among its name's forms; `marker` is the
 *  `[REDACTED:<NAME>]` text a write may carry for it, absent for a name whose marker does not restore; `put` is what a
 *  file NAME shows in its place (secret-mask.ts `maskName`). */
export interface NamedForm { name: string; index: number; find: string; ci?: boolean; marker?: string; put?: string }

/**
 * The session's forms in the stable order: each config field (server, prices, API key, model filter) with the current
 * config's forms first and then each retired config's, then each registry entry in its stored order with its value's
 * forms. A form already listed is not listed again; an index counts every form of its name, so dropping a duplicate
 * moves no other form's fake.
 * @param configs `secretFieldsOf` of the current config, then of each retired one
 * @param entries the registry's entries, in their stored order
 * @returns the named forms
 */
export function namedForms(configs: readonly (readonly SecretField[])[], entries: readonly { name: string; value: string }[]): NamedForm[] {
    const seen = new Set<string>();
    const out: NamedForm[] = [];
    const add = (name: string, forms: readonly { find: string; ci?: boolean; put: string }[], marker?: string): void => {
        forms.forEach((f, index) => {
            if (!f.find || seen.has(f.find)) return;
            seen.add(f.find);
            out.push({ name, index, find: f.find, ...(f.ci ? { ci: true } : {}), ...(marker ? { marker } : {}), put: marker ?? f.put });
        });
    };
    for (const [j, field] of (configs[0] ?? []).entries()) {
        add(field.slug, configs.flatMap((c) => c[j]?.subs ?? []), field.slug === API_KEY_SLUG ? `[REDACTED:${API_KEY_SLUG}]` : undefined);
    }
    for (const e of entries) {
        const marker = `[REDACTED:${e.name}]`;
        add(e.name, valueForms(e.value).map((find) => ({ find, put: marker })), marker);
    }
    return out;
}

/** A named form with its fake, absent when the form reads `*`: under {@link FAKE_MIN} bytes. */
export interface FakedForm extends NamedForm { fake?: string }

/** One replacement in a write: the `drop` bytes at `at` of the written content become the `take` bytes at `from` of
 *  the current file. Raw-byte offsets; the host's `splice` carries the same shape. */
export interface SplicePart { at: number; drop: number; from: number; take: number }

/** Forms shorter than this in UTF-8 bytes get no fake and read `*`: `RDCT` and too few characters to be told apart. */
export const FAKE_MIN = 8;

/** What every fake starts with, so the model can be told what one is. */
export const FAKE_PREFIX = "RDCT";

/** What a fake looks like: the prefix and at least four letters or digits. */
export const FAKE_SHAPE = /^RDCT[A-Za-z0-9]{4,}$/;

/** The characters after the prefix. */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A digest byte at or over this is skipped, so the kept bytes fall evenly on the 62 characters (248 = 4 × 62). */
const UNBIASED_BELOW = 248;

/** The byte a match that is not an occurrence reads as: `*`. */
const STAR = 0x2a;

const utf8 = new TextEncoder();

/**
 * The session's fake key: HMAC-SHA256 under the master key over the session's hash.
 * @param master the 32-byte master key (`ml_fake_key`)
 * @param session the session's hash
 * @returns the key fakes are derived under
 */
export async function sessionFakeKey(master: Uint8Array, session: string): Promise<CryptoKey> {
    const mk = await crypto.subtle.importKey("raw", new Uint8Array(master), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const raw = new Uint8Array(await crypto.subtle.sign("HMAC", mk, utf8.encode(session)));
    return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

/**
 * One candidate fake: `RDCT` and `length - 4` characters drawn from HMAC blocks over (name, index, length, counter,
 * block), each digest byte under 248 taken mod 62.
 * @param key from {@link sessionFakeKey}
 * @param f the form
 * @param length the fake's length, the form's UTF-8 length
 * @param counter 0, raised when a candidate collides
 * @returns the candidate
 */
async function candidate(key: CryptoKey, f: NamedForm, length: number, counter: number): Promise<string> {
    let out = FAKE_PREFIX;
    for (let block = 0; out.length < length; block++) {
        const msg = utf8.encode(JSON.stringify([f.name, f.index, length, counter, block]));
        for (const b of new Uint8Array(await crypto.subtle.sign("HMAC", key, msg))) {
            if (out.length >= length) break;
            if (b < UNBIASED_BELOW) out += ALPHABET[b % ALPHABET.length];
        }
    }
    return out;
}

/**
 * Each form's fake, derived in the order given, so a form added later never moves an earlier one's fake. A candidate
 * equal to, inside or around an earlier fake or any form, letters in any case, is drawn again with the next counter.
 * @param key from {@link sessionFakeKey}
 * @param forms the session's forms, in the stable order
 * @returns the forms with their fakes
 */
export async function deriveFakes(key: CryptoKey, forms: readonly NamedForm[]): Promise<FakedForm[]> {
    const taken = forms.map((f) => foldAscii(f.find));
    const clashes = (c: string): boolean => taken.some((t) => t.includes(c) || c.includes(t));
    const out: FakedForm[] = [];
    for (const f of forms) {
        const length = utf8.encode(f.find).length;
        if (length < FAKE_MIN) { out.push({ ...f }); continue; }
        let fake = "";
        for (let counter = 0; !fake || clashes(foldAscii(fake)); counter++) fake = await candidate(key, f, length, counter);
        taken.push(foldAscii(fake));
        out.push({ ...f, fake });
    }
    return out;
}

/** One match of a form in some bytes. `form` is its place in the list; `occurrence` is set by {@link classify}. */
export interface FormMatch { at: number; end: number; form: number; occurrence: boolean }

/**
 * Every match of every form in `bytes`, sorted by start, longer first at one start, earlier form first on one span.
 * @param s the bytes, from `byteString`
 * @param forms the forms
 * @returns the matches, none classified yet
 */
function findMatches(s: string, forms: readonly NamedForm[]): FormMatch[] {
    let folded: string | undefined;
    const out: FormMatch[] = [];
    forms.forEach((f, form) => {
        if (!f.find) return;
        const needle = byteString(utf8.encode(f.find));
        const hay = f.ci ? (folded ??= foldAscii(s)) : s;
        const n = f.ci ? foldAscii(needle) : needle;
        for (let i = hay.indexOf(n); i >= 0; i = hay.indexOf(n, i + 1)) out.push({ at: i, end: i + n.length, form, occurrence: false });
    });
    return out.sort((a, b) => a.at - b.at || b.end - a.end || a.form - b.form);
}

/**
 * The occurrence rule, which is local, so a read of any window agrees with a read of the whole file once the window is
 * widened by {@link fakeOverlap}: (a) a match wholly inside another (a longer one, or the earlier form's on the same
 * span) is dropped; (b) a remaining match that partly overlaps another remaining match is not an occurrence; (c) every
 * other remaining match is.
 * @param sorted the matches, from `findMatches`
 * @returns the remaining matches, in order, each with `occurrence` set
 */
function classify(sorted: readonly FormMatch[]): FormMatch[] {
    const kept: FormMatch[] = [];
    let reach = -1;
    for (const m of sorted) {
        if (m.end <= reach) continue;
        reach = m.end;
        kept.push({ ...m, occurrence: true });
    }
    for (let i = 0; i + 1 < kept.length; i++) {
        if (kept[i + 1].at < kept[i].end) kept[i].occurrence = kept[i + 1].occurrence = false;
    }
    return kept;
}

/**
 * The occurrences and other matches of the forms in `bytes`, by the occurrence rule.
 * @param bytes the bytes
 * @param forms the forms
 * @returns the matches that remain after (a), in order
 */
export function formMatches(bytes: Uint8Array, forms: readonly NamedForm[]): FormMatch[] {
    return classify(findMatches(byteString(bytes), forms));
}

/**
 * How far a range must be widened on each side so the occurrence rule reads it as it reads the whole file: twice the
 * longest form's UTF-8 length less one byte (a match's status depends on the matches that overlap it and on theirs).
 * The GitHub token pattern's own reach is the caller's.
 * @param forms the forms
 * @returns the overlap in bytes
 */
export function fakeOverlap(forms: readonly NamedForm[]): number {
    let longest = 1;
    for (const f of forms) longest = Math.max(longest, utf8.encode(f.find).length);
    return 2 * (longest - 1);
}

/**
 * Masks `bytes` in place: each occurrence of a form with a fake becomes that fake, every other match and every GitHub
 * token becomes as many `*` bytes. The length never changes.
 * @param bytes the window, changed in place
 * @param forms the session's forms with their fakes
 * @returns how many matches were masked
 */
export function fakeSecretBytes(bytes: Uint8Array, forms: readonly FakedForm[]): number {
    const s = byteString(bytes);
    const matches = classify(findMatches(s, forms));
    for (const m of matches) {
        const fake = m.occurrence ? forms[m.form].fake : undefined;
        if (fake?.length === m.end - m.at) bytes.set(utf8.encode(fake), m.at); else bytes.fill(STAR, m.at, m.end);
    }
    const tokens = githubTokenSpans(s);
    for (const [a, b] of tokens) bytes.fill(STAR, a, b);
    return matches.length + tokens.length;
}

/**
 * A text masked as {@link fakeSecretBytes} masks its UTF-8 bytes: for a worker-served input to a cell (a table's cells, a
 * stored whole, ruling 133), with the forms of `sessionFakeForms(session)`. A match is a whole form's bytes, so the
 * result is still valid UTF-8 and keeps the text's byte length.
 * @param text the text
 * @param forms the session's forms with their fakes
 * @returns the text, unchanged when nothing matched
 */
export function fakeSecretText(text: string, forms: readonly FakedForm[]): string {
    const bytes = utf8.encode(text);
    return fakeSecretBytes(bytes, forms) ? new TextDecoder().decode(bytes) : text;
}

const BACKSLASH = 0x5c, QUOTE = 0x22;
/** The byte each one-letter JSON escape stands for, by its letter's byte. */
const SHORT_ESCAPES = new Map([..."\"\\/bfnrt"].map((c, i) => [c.charCodeAt(0), "\"\\/\b\f\n\r\t".charCodeAt(i)]));

/** The value of the four hex digits at `i`, or -1 when they are not four. */
function hex4(b: Uint8Array, i: number): number {
    let v = 0;
    for (let k = i; k < i + 4; k++) {
        const c = b[k] ?? 0, low = c | 0x20;
        const d = c >= 0x30 && c <= 0x39 ? c - 0x30 : low >= 0x61 && low <= 0x66 ? low - 0x57 : -1;
        if (d < 0) return -1;
        v = v * 16 + d;
    }
    return v;
}

/** One reading of a text's escapes: the bytes with each escape read, and for each escape four numbers, where it starts,
 *  where its character stands in `bytes`, and the length of each. */
interface EscapesRead { bytes: Uint8Array; escapes: number[] }

/** Each JSON escape in `raw` read once, left to right, whatever stands around it; null when there is none. */
function readEscapes(raw: Uint8Array): EscapesRead | null {
    let i = raw.indexOf(BACKSLASH);
    if (i < 0) return null;
    // Never longer than the text: an escape's character has fewer bytes than the escape.
    const read = new Uint8Array(raw.length), escapes: number[] = [];
    let from = 0, at = 0;
    while (i >= 0 && i + 1 < raw.length) {
        let size = 2, chars: Uint8Array | number | undefined = SHORT_ESCAPES.get(raw[i + 1]);
        if (raw[i + 1] === 0x75) {
            const high = hex4(raw, i + 2);
            if (high >= 0) {
                const low = high >= 0xd800 && high < 0xdc00 && raw[i + 6] === BACKSLASH && raw[i + 7] === 0x75 ? hex4(raw, i + 8) : -1;
                const pair = low >= 0xdc00 && low < 0xe000;
                size = pair ? 12 : 6;
                chars = high < 0x80 ? high : utf8.encode(pair ? String.fromCharCode(high, low) : String.fromCharCode(high));
            }
        }
        if (chars === undefined) { i = raw.indexOf(BACKSLASH, i + 1); continue; }
        read.set(raw.subarray(from, i), at);
        at += i - from;
        const length = typeof chars === "number" ? 1 : chars.length;
        escapes.push(i, at, size, length);
        if (typeof chars === "number") read[at] = chars; else read.set(chars, at);
        at += length;
        from = i + size;
        i = raw.indexOf(BACKSLASH, from);
    }
    if (!escapes.length) return null;
    read.set(raw.subarray(from), at);
    return { bytes: read.subarray(0, at + raw.length - from), escapes };
}

/** Each doubled double quote in `raw` read as one, left to right, as a delimited file's quoted cell writes it; null when there is none. */
function readQuotes(raw: Uint8Array): EscapesRead | null {
    const read = new Uint8Array(raw.length), escapes: number[] = [];
    let from = 0, at = 0;
    for (let i = raw.indexOf(QUOTE); i >= 0; i = raw.indexOf(QUOTE, i)) {
        if (raw[i + 1] !== QUOTE) { i++; continue; }
        read.set(raw.subarray(from, i + 1), at);
        at += i + 1 - from;
        escapes.push(i, at - 1, 2, 1);
        from = i += 2;
    }
    if (!escapes.length) return null;
    read.set(raw.subarray(from), at);
    return { bytes: read.subarray(0, at + raw.length - from), escapes };
}

/** What a masked byte is: covered by a match, or covered and left out of the text. */
const HIT = 1, DROPPED = 2;

/** How many bytes of escapes a call may read past each text's own share, all its texts together. */
export interface ServedPool { left: number }

/** A new pool of 16 MB: one for a call, or for all the calls over one table or sheet. */
export const servedPool = (): ServedPool => ({ left: 16_000_000 });

/**
 * A text served to code, masked: JSON text is masked per string literal, and a string that holds escaped text of its own
 * is masked at each level of it, so parsing the masked text, once or again and again, gives no registered value.
 *
 * Each JSON escape is read, left to right, into a copy; the escapes left in the copy are read into the next one, until
 * none is left. A match in any copy is written back over the whole spelling of its characters; every other byte stays as
 * it was written. Where a match in the text itself covers part of an escape, the rest of that escape becomes `*`, so the
 * text still parses. Nothing is parsed and no whole document is needed, so a cut text or one that is not JSON is read the
 * same way.
 *
 * It ends: reading an escape gives fewer bytes than it had, so each copy is shorter than the one before. Its work is
 * bounded: a text's own share is eight times its bytes, and past that it reads from `pool`. With both spent, no text that is not read to its end is handed back: from the longest form's
 * length before the first unread escape to the end of the text, every byte becomes `*`, so such a text may not parse.
 * @param text the text
 * @param forms the session's forms with their fakes
 * @param cut whether the text was cut at its end, so that the start of a registered value there, at any level, is masked too
 * @param pool what the texts of one call share, so that many texts read no more than one may past their own shares
 * @returns the text, unchanged when nothing matched; it can be shorter, and has no line break the text had not
 */
export function fakeServedText(text: string, forms: readonly FakedForm[], cut = false, pool = servedPool()): string {
    if (!text.includes("\\")) return fakeSecretText(text, forms);
    const out = fakeServedBytes(utf8.encode(text), forms, { cut, pool });
    return out ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(out) : text;
}

/** What ends a text that was cut inside an escape or a character: an unfinished escape, half a surrogate pair, U+FFFD. */
const CUT_ESCAPE = /(?:\\ud[89ab][0-9a-f]{2}|\u00ef\u00bf\u00bd)?(?:\\(?:u[0-9a-f]{0,3})?)?$/i;

/** Where the start of a form, or of a GitHub token, stands at the end of a cut text; -1 when none does. */
function openAt(s: string, forms: readonly { find: string; ci?: boolean }[]): number {
    const whole = s.slice(0, CUT_ESCAPE.exec(s)?.index ?? s.length), front = GITHUB_TOKEN_FRONT.exec(whole);
    let first = front ? front.index : -1;
    for (const f of forms) {
        const find = f.ci ? foldAscii(f.find) : f.find;
        for (const text of new Set([whole, s])) {
            const end = f.ci ? foldAscii(text.slice(-find.length)) : text.slice(-find.length);
            for (let n = Math.min(find.length - 1, end.length); n > 0; n--) {
                if (!end.endsWith(find.slice(0, n))) continue;
                if (first < 0 || text.length - n < first) first = text.length - n;
                break;
            }
        }
    }
    return first;
}

/**
 * {@link fakeServedText} over the text's bytes, for a text that stays bytes (a stored table's).
 * @param text the bytes, left as they are
 * @param forms the session's forms with their fakes
 * @param how `cut`: as there; `quotes`: the text is a delimited file's, whose quoted cells double each double quote; `pool`: as there
 * @returns the masked bytes, which can be fewer, or null when nothing matched
 */
export function fakeServedBytes(text: Uint8Array, forms: readonly FakedForm[], how: { cut?: boolean; quotes?: boolean; pool?: ServedPool } = {}): Uint8Array | null {
    const pool = how.pool ?? servedPool();
    const levels: { raw: Uint8Array; read: EscapesRead | null }[] = [];
    const doubled = how.quotes ? readQuotes(text) : null;
    if (doubled) levels.push({ raw: text, read: doubled });
    for (let raw: Uint8Array | undefined = doubled?.bytes ?? text, own = 8 * raw.length; raw;) {
        const read = readEscapes(raw);
        levels.push({ raw, read });
        own -= raw.length;
        if (own < 0) { pool.left += own; own = 0; }
        raw = read && (own > 0 || pool.left > 0) ? read.bytes : undefined;
    }
    let unread = levels.at(-1)!.read !== null;   // the budget ended before the escapes did
    const finds = how.cut ? forms.map((f) => ({ find: byteString(utf8.encode(f.find)), ci: f.ci })) : [];
    // From the last copy back to the text: `below` is the masked copy, and which of its bytes a match covers.
    let below: { bytes: Uint8Array; hit: Uint8Array } | null = null;
    for (let level = levels.pop(); level; level = levels.pop(), unread = false) {
        const { raw, read } = level;
        const s = byteString(raw), escapes = read?.escapes ?? [];
        const matches = classify(findMatches(s, forms)), tokens = githubTokenSpans(s);
        const open = how.cut ? openAt(s, finds) : -1;
        if (!below && !matches.length && !tokens.length && !unread && open < 0) continue;
        const bytes = raw.slice(), hit = new Uint8Array(raw.length);
        const star = (from: number, to: number): void => { for (let i = from; i < to; i++) if (!hit[i]) { bytes[i] = STAR; hit[i] = HIT; } };
        // A value can start as far before the first unread escape as the longest form, and end anywhere after it.
        if (unread) star(Math.max(0, escapes[0] - forms.reduce((n, f) => Math.max(n, utf8.encode(f.find).length), 0)), raw.length);
        if (below) {
            let from = 0, at = 0;
            for (let e = 0; e <= escapes.length; e += 4) {
                const last = e === escapes.length;
                const start = last ? raw.length : escapes[e], readAt = last ? below.bytes.length : escapes[e + 1];
                bytes.set(below.bytes.subarray(at, readAt), from);
                hit.set(below.hit.subarray(at, readAt), from);
                if (last) break;
                from = start + escapes[e + 2];
                at = readAt + escapes[e + 3];
                if (below.hit.subarray(readAt, at).some(Boolean)) {
                    bytes.set(below.bytes.subarray(readAt, at), start);
                    hit.fill(DROPPED, start, from);
                    for (let i = readAt; i < at; i++) hit[start + i - readAt] = below.hit[i] || HIT;
                }
            }
        }
        // A match the copies below already cover, in part or whole, keeps what they wrote; what they left of it is masked.
        for (const m of matches) {
            const fake = m.occurrence && !hit.subarray(m.at, m.end).some(Boolean) ? forms[m.form].fake : undefined;
            if (fake?.length === m.end - m.at) { bytes.set(utf8.encode(fake), m.at); hit.fill(HIT, m.at, m.end); } else star(m.at, m.end);
        }
        for (const [from, to] of tokens) star(from, to);
        if (open >= 0) star(open, raw.length);
        for (let e = 0; e < escapes.length; e += 4) {
            const from = escapes[e], to = from + escapes[e + 2];
            for (let i = from; i < to; i++) if (hit[i]) { star(from, to); break; }
        }
        below = { bytes, hit };
    }
    if (!below) return null;
    const { bytes: out, hit } = below;
    let n = 0;
    for (let i = 0; i < out.length; i++) if (hit[i] !== DROPPED) out[n++] = out[i];
    return out.subarray(0, n);
}

/** What {@link fakeStrings} joins its strings on, when no form and no string contains it. */
const JOINT = "\u0000";

/**
 * Many strings masked as {@link fakeSecretText} masks one, in one call over them joined by U+0000 and split again
 * (ruling 133, "Joining"): a call per string costs a search per form, the joined call about one search in all. A
 * registered value may contain U+0000, so the join is made only when no form does and no string does (one of its own
 * could make up for a joint the mask covered), and the split's count is checked;
 * either failing, each string is masked alone, on what the joined call left of the pool.
 * @param strings the strings
 * @param forms the session's forms with their fakes
 * @param mask what masks one text: {@link fakeSecretText}, or {@link fakeServedText}
 * @param pool what {@link fakeServedText} shares over the strings
 * @returns the strings masked, in order
 */
export function fakeStrings(strings: readonly string[], forms: readonly FakedForm[], mask: (text: string, forms: readonly FakedForm[], cut: boolean, pool: ServedPool) => string = fakeSecretText, pool = servedPool()): string[] {
    if (!strings.length) return [];
    if (!forms.some((f) => f.find.includes(JOINT)) && !strings.some((s) => s.includes(JOINT))) {
        const parts = mask(strings.join(JOINT), forms, false, pool).split(JOINT);
        if (parts.length === strings.length) return parts;
    }
    return strings.map((s) => mask(s, forms, false, pool));
}

/** Two keys of one object read the same once registered values are replaced, so the object cannot be served
 *  (ruling 133, "Object keys"). */
export class FakedKeysClash extends Error {
    constructor(path: string) { super(`the answer has two keys at ${path || "its top"} that read the same once registered values are replaced, so it is not read`); this.name = "FakedKeysClash"; }
}

/** Bytes masked as {@link fakeSecretBytes} masks them, in a copy. */
const fakedBytes = (b: Uint8Array, forms: readonly FakedForm[]): Uint8Array => { const c = b.slice(); fakeSecretBytes(c, forms); return c; };

/** Base64 to bytes, for a wire-form `{ $bytes }`. */
const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Whether `v` is a plain object: a prototype of null or of some realm's `Object.prototype`. */
const isPlain = (v: object): boolean => { const p = Object.getPrototypeOf(v); return p === null || Object.getPrototypeOf(p) === null; };

/**
 * A value served to code with every registered value replaced by its session fake (ruling 133): each string in it, an
 * object's keys included, through {@link fakeStrings} and {@link fakeServedText} in one call, and each byte view through {@link fakeSecretBytes},
 * value by value. Arrays and plain objects are copied; numbers, booleans, null, bigints and any other object pass as
 * they are. With `wire`, `v` is in ML_WIRE form: a `{ $bytes }` tag's bytes are masked as bytes, except the object a
 * `{ "$": … }` wrap holds, which is data.
 * @param v the value
 * @param forms the session's forms with their fakes
 * @param wire whether `v` is in wire form
 * @param lastWins whether two keys that read the same once faked keep the last one's value, as `JSON.parse` does with a repeated name
 * @returns the copy
 * @throws {FakedKeysClash} when two keys of one object read the same once faked, unless `lastWins`
 */
export function fakeValue<T>(v: T, forms: readonly FakedForm[], wire = false, lastWins = false): T {
    const isBytesTag = (o: Record<string, unknown>, keys: string[], wrapped: boolean) => wire && !wrapped && keys.length === 1 && keys[0] === "$bytes" && typeof o.$bytes === "string";
    const isWrap = (o: Record<string, unknown>, keys: string[], wrapped: boolean) => wire && !wrapped && keys.length === 1 && keys[0] === "$" && !!o.$ && typeof o.$ === "object" && !Array.isArray(o.$);
    const strings: string[] = [];
    const collect = (x: unknown, wrapped: boolean): void => {
        if (typeof x === "string") { strings.push(x); return; }
        if (!x || typeof x !== "object" || ArrayBuffer.isView(x)) return;
        if (Array.isArray(x)) { for (const y of x) collect(y, false); return; }
        if (!isPlain(x)) return;
        const o = x as Record<string, unknown>, keys = Object.keys(o);
        if (isBytesTag(o, keys, wrapped)) return;
        const wrap = isWrap(o, keys, wrapped);
        for (const k of keys) { if (!wrap) strings.push(k); collect(o[k], wrap); }
    };
    collect(v, false);
    const faked = fakeStrings(strings, forms, fakeServedText);
    let i = 0;
    const build = (x: unknown, wrapped: boolean, path: string): unknown => {
        if (typeof x === "string") return faked[i++];
        if (!x || typeof x !== "object") return x;
        if (ArrayBuffer.isView(x)) return fakedBytes(new Uint8Array(x.buffer, x.byteOffset, x.byteLength), forms);
        if (Array.isArray(x)) return x.map((y, n) => build(y, false, `${path}[${n}]`));
        if (!isPlain(x)) return x;
        const o = x as Record<string, unknown>, keys = Object.keys(o);
        if (isBytesTag(o, keys, wrapped)) return { $bytes: bytesToB64(fakedBytes(fromBase64(o.$bytes as string), forms)) };
        const wrap = isWrap(o, keys, wrapped);
        const out: Record<string, unknown> = Object.getPrototypeOf(o) === null ? Object.create(null) : {};
        for (const k of keys) {
            const key = wrap ? k : faked[i++];
            if (!lastWins && Object.prototype.hasOwnProperty.call(out, key)) throw new FakedKeysClash(path);
            Object.defineProperty(out, key, { value: build(o[k], wrap, wrap ? path : `${path}.${key}`), enumerable: true, writable: true, configurable: true });
        }
        return out;
    };
    return build(v, false, "") as T;
}

/** One slot in a written content: a fake (its form's place) or a marker (its text). */
export interface Slot { at: number; end: number; form?: number; marker?: string }

/**
 * The slots in a written content: each fake of the session, and each marker that restores. Leftmost first, longer
 * first at one start, none overlapping. Empty means the write is stored as it is and the current file is not read.
 * @param written the content written
 * @param forms the session's forms with their fakes
 * @returns the slots, in order
 */
export function findSlots(written: Uint8Array, forms: readonly FakedForm[]): Slot[] {
    const s = byteString(written);
    const found: Slot[] = [];
    forms.forEach((f, form) => {
        if (!f.fake) return;
        for (let i = s.indexOf(f.fake); i >= 0; i = s.indexOf(f.fake, i + 1)) found.push({ at: i, end: i + f.fake.length, form });
    });
    for (const marker of new Set(forms.flatMap((f) => (f.marker ? [f.marker] : [])))) {
        const m = byteString(utf8.encode(marker));
        for (let i = s.indexOf(m); i >= 0; i = s.indexOf(m, i + 1)) found.push({ at: i, end: i + m.length, marker });
    }
    found.sort((a, b) => a.at - b.at || b.end - a.end);
    const out: Slot[] = [];
    for (const slot of found) if (!out.length || slot.at >= out[out.length - 1].end) out.push(slot);
    return out;
}

/** What a write's slots came to against the current file. */
export interface SpliceResult { parts: SplicePart[]; restored: Map<string, number>; literal: number }

/**
 * Each slot against the current file P: the k-th slot of a fake takes the k-th occurrence of its form in P, the k-th
 * marker the k-th occurrence of any form of its name, by offset. A slot past the last occurrence takes the first
 * occurrence's bytes (ruling 100's open point, the written default). A slot whose form or name has no occurrence in P
 * stays literal: P does not hold the value.
 * @param slots from {@link findSlots}
 * @param current P's stored bytes, or null when P does not exist
 * @param forms the session's forms with their fakes
 * @returns the parts, the count restored per name, and how many slots stay literal
 */
export function resolveSlots(slots: readonly Slot[], current: Uint8Array | null, forms: readonly FakedForm[]): SpliceResult {
    const byForm = new Map<number, FormMatch[]>();
    const byMarker = new Map<string, FormMatch[]>();
    for (const m of current ? formMatches(current, forms) : []) {
        if (!m.occurrence) continue;
        byForm.set(m.form, [...(byForm.get(m.form) ?? []), m]);
        const marker = forms[m.form].marker;
        if (marker) byMarker.set(marker, [...(byMarker.get(marker) ?? []), m]);
    }
    const seen = new Map<string, number>();
    const result: SpliceResult = { parts: [], restored: new Map(), literal: 0 };
    for (const slot of slots) {
        const key = slot.marker ?? `#${slot.form}`;
        const k = seen.get(key) ?? 0;
        seen.set(key, k + 1);
        const occ = slot.marker !== undefined ? byMarker.get(slot.marker) : byForm.get(slot.form!);
        if (!occ?.length) { result.literal++; continue; }
        const src = occ[k] ?? occ[0];
        result.parts.push({ at: slot.at, drop: slot.end - slot.at, from: src.at, take: src.end - src.at });
        const name = forms[src.form].name;
        result.restored.set(name, (result.restored.get(name) ?? 0) + 1);
    }
    return result;
}

/**
 * The content a write lands as: the written bytes with each part's range replaced from the current file.
 * @param written the content written
 * @param current P's stored bytes
 * @param parts from {@link resolveSlots}, in order, none overlapping
 * @returns the new content
 */
export function applySplice(written: Uint8Array, current: Uint8Array, parts: readonly SplicePart[]): Uint8Array {
    const size = parts.reduce((n, p) => n - p.drop + p.take, written.length);
    const out = new Uint8Array(size);
    let src = 0;
    let dst = 0;
    for (const p of parts) {
        out.set(written.subarray(src, p.at), dst);
        dst += p.at - src;
        out.set(current.subarray(p.from, p.from + p.take), dst);
        dst += p.take;
        src = p.at + p.drop;
    }
    out.set(written.subarray(src), dst);
    return out;
}
