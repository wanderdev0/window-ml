// sw-scrub.ts — the worker's crossings for text that leaves it: a page's answer (its error strings: the config's secrets, and each registered value as a bare `[REDACTED]`), a page-started model request (every message, bare `[REDACTED]`), a run's model input, a script's input, the run's stored renders and pointers (the config's secrets and each registered value as `[REDACTED:<NAME>]`), the live output and the run log's key (registered values only), and what a person or a page sends where it becomes a turn (`forTurn`: registered values and the extension's own key). `GET_CONFIG`'s data is not among them (SECRET_HANDLES.md, Known limits).

import { isSentTurn, type AuthoredMessage } from "../agent/message-author";
import { getConfig } from "./sw-llm";
import { API_KEY_SLUG, mapErrorStrings, mergeSecrets, secretFieldsOf, secretsOf, type SecretField, type SecretSub } from "../secret-scrub";
import type { MlConfig } from "../contract/contract-config";
import type { SourceMask } from "../contract/contract-agent";
import type { NeutralMessage, ToolCall } from "../contract/contract-chat";
import { bareMarkers, findSpans, heldCut, maskSpans, missingFront, occurrences, REGISTRY_FORM_MAX, redactedLine, scrubAll, scrubBoth, scrubClip, scrubRegistry, TurnUnreadable, type RedactionCut, type RegistrySub } from "../secret-registry";
import { onRegistryChanged, registryIsReady, registryNeedsRepair, registryReady, registryStateNow, registrySubsNow, type RegistryState } from "./sw-secret-registry";
import { maskName, type SecretForm } from "../secret-mask";
import { rowForEgress, textForEgress } from "../session/session-row-scrub";
import type { SessionSummary } from "../session/session-host";
import type { RawCut } from "../dom/dom";
import { maskedPieces } from "../python/py-traceback";
import type { PrintedOutput } from "../agent/agent-loop";
import { gapNote, tailStart } from "../agent/output-clip";

/** The settings `secretsOf` reads. With the legacy site list, exactly the `secret` class of
 *  setting-class.ts (tests/setting-class.test.mjs holds the two together). */
export const SECRET_KEYS = ["chatUrl", "apiKey", "modelFilter", "priceSnapshotUrl"] as const;
/** How many replaced settings are remembered. */
const RETIRED_MAX = 8;

/** The values of secret settings replaced since the worker started, newest first: an error written under the old URL
 *  (a request in flight when the setting changed) reaches a crossing after the change, and is scrubbed by them too. */
const retired: Partial<MlConfig>[] = [];   // state: cache
// Guarded: a module imported outside the worker (a test, a page bundle) has no `chrome` at import.
if (typeof chrome !== "undefined") chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "sync") return;
    const old: Record<string, string> = {};
    for (const k of SECRET_KEYS) {
        const v = changes[k]?.oldValue;
        if (typeof v === "string" && v.trim()) old[k] = v;
    }
    if (Object.keys(old).length) { retired.unshift(old as Partial<MlConfig>); retired.length = Math.min(retired.length, RETIRED_MAX); }
});

/** The secrets in the stored config now, read at the crossing so a URL changed a moment ago is the one scrubbed, and
 *  those of the settings it replaced. */
export async function configSecrets(): Promise<SecretSub[]> {
    return mergeSecrets([secretsOf(await getConfig()), ...retired.map(secretsOf)]);
}

/**
 * The config's secrets by field, the stored config's first and then each replaced one's, newest first: the order the
 * per-session fakes are derived in (secret-fake.ts `namedForms`).
 * @returns `secretFieldsOf` of each config
 * @throws when the config cannot be read
 */
export async function secretFieldsNow(): Promise<SecretField[][]> {
    return [secretFieldsOf(await getConfig()), ...retired.map(secretFieldsOf)];
}

/**
 * Every secret's forms as the byte mask of Python's `/files` mount matches them (secret-mask.ts): the config's and
 * every registered value's, after the registry is read. Plaintext: for the offscreen document only (FILES_SECRET_FORMS).
 * Each carries the `put` a file NAME shows for it: `[REDACTED:<NAME>]` for a registered value and the saved API key,
 * as the person's turn writes them (`forTurn`), else the config scrub's marker (`[server]`).
 * @returns the forms, longest first
 * @throws when the config or the registry cannot be read
 */
export async function secretFormsNow(): Promise<SecretForm[]> {
    const config = await configSecrets();
    const cfg = await getConfig();
    await registryReady();
    const named = new Map(turnSubs(cfg, (name) => `[REDACTED:${name}]`).map((s) => [s.find, s.put]));
    const seen = new Set<string>();
    return [...config, ...registrySubsNow()].filter((s) => s.find && !seen.has(s.find) && !!seen.add(s.find)).sort((a, b) => b.find.length - a.find.length).map((s) => ({ find: s.find, ...(s.ci ? { ci: true } : {}), put: named.get(s.find) ?? s.put }));
}

/** What {@link shownNameNow} masks with, as last read, beside the registry's list it was read under; undefined while
 *  none are known or since a secret setting changed. */
let known: { forms: SecretForm[]; under: readonly RegistrySub[] } | undefined;   // state: cache
/** Counts the changes of a secret setting, so a read begun before one never lands after it. */
let settingTurn = 0;   // state: cache
let formsRead: Promise<void> | null = null;   // state: plumbing

/** The forms, when they hold for what the registry has NOW: a value just registered is in its list before any change event. */
const formsKnown = (): SecretForm[] | undefined => (known && registryIsReady() && known.under === registrySubsNow() ? known.forms : undefined);

/** Read the forms {@link shownNameNow} masks with, so a later call that cannot wait has them. A secret that changes
 *  meanwhile is read again before this ends; one that cannot be read leaves the forms unknown. */
export function warmShownNames(): Promise<void> {
    // Known already: a read that ended before it was assigned below would stand as the one under way for good.
    if (formsKnown()) return Promise.resolve();
    return formsRead ??= (async () => {
        try {
            while (!formsKnown()) {
                await registryReady();
                const turn = settingTurn, under = registrySubsNow(), forms = await secretFormsNow();
                if (turn === settingTurn) known = { forms, under };
            }
        } catch { /* unknown: a name is not said */ } finally { formsRead = null; }
    })();
}

// Guarded: a module imported outside the worker (a test, a page bundle) has no `chrome` at import.
if (typeof chrome !== "undefined") chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === "sync" && SECRET_KEYS.some((k) => k in changes)) { settingTurn++; known = undefined; }
});

/**
 * A stored file name as the model is shown it, for a caller that cannot wait (the file shelf). Fails closed: with the
 * secrets not read yet, or changed since, there is no name, and a read of them starts.
 * @param name the stored name
 * @returns the masked name, or undefined when it cannot be told now
 */
export function shownNameNow(name: string): string | undefined {
    const forms = formsKnown();
    if (!forms) { void warmShownNames(); return undefined; }
    return maskName(name, forms);
}

/**
 * A response bound for a page, scrubbed as {@link forRunError} does, and with a marker an earlier mask wrote made bare
 * too, so a page never learns a name. Applied by the router to every answer to a page-started message and to the
 * streaming port's error.
 * @param response what the handler answered
 * @returns the response a page may read
 */
export const forPage = <T>(response: T): Promise<T> => errorsScrubbed(response, bareMarkers);

/**
 * An error answering the run's own cell, or the model: every `error` string scrubbed of the config's secrets, then of each
 * registered value as a bare `[REDACTED]`. A marker an earlier mask wrote keeps its name, which the run may read. Fails
 * closed: a config or a registry that cannot be read leaves an error carrying nothing but that the request failed, or,
 * for exactly that sentence of ours, that it was not sent ({@link REQUEST_HELD}).
 * @param response what the call answered
 * @returns the response the run may read
 */
export const forRunError = <T>(response: T): Promise<T> => errorsScrubbed(response, (s) => s);

/**
 * An error thrown into a script by its code: a refusal (`Denied`) as {@link forPage} gives it, since it may name a policy,
 * and a policy's label reads the same in every refusal a script catches; any other as {@link forRunError} does.
 * @param response what the call answered
 * @param code the error's code, if it has one
 * @returns the response the script may read
 */
export const forCodeError = <T>(response: T, code: unknown): Promise<T> => code === "Denied" ? forPage(response) : forRunError(response);

/** What {@link forPage} and {@link forRunError} share; `last` is applied to each scrubbed string. */
async function errorsScrubbed<T>(response: T, last: (s: string) => string): Promise<T> {
    try {
        const secrets = await configSecrets();
        await registryReady();
        const subs = bareSubs();
        return mapErrorStrings(remaskedPieces(response, secrets, subs), (s) => last(scrubAll(s, secrets, subs).text));
    } catch {
        if (!response || typeof response !== "object" || !("error" in response)) return response;
        return { error: response.error === REQUEST_HELD ? REQUEST_HELD : "The request failed." } as T;
    }
}

/** A Python cell's answer with its traceback's `errorPieces` moved to the lengths the scrub of `error` below leaves
 *  (py-traceback.ts), so the page's cut of it still keeps whole frames. */
function remaskedPieces<T>(response: T, secrets: readonly SecretSub[], subs: readonly RegistrySub[]): T {
    const data = (response as { data?: { error?: unknown; errorPieces?: unknown } } | null)?.data;
    if (!data || typeof data.error !== "string" || !data.errorPieces) return response;
    const errorPieces = maskedPieces(data.error, data.errorPieces, maskSpans(data.error, secrets, subs));
    return { ...response, data: { ...data, errorPieces: errorPieces ?? undefined } };
}

/** The keys of a render whose strings are image data, which the scrub leaves alone. */
const IMAGE_KEY = /^(src|image|rawImage)$/;
/** What a stored string becomes when the secrets could not be read to scrub it. */
const STORED_WITHHELD = "[withheld: the registered secrets could not be read]";

/**
 * A value the run STORES or shows beside what the model read (a tool's Out render, a pointer's fuller capture), with
 * every string scrubbed the way {@link forModel} scrubs a result, less the count line: the sidebar, both exports and a
 * later `@tool:` read then hold no more than the model saw. Image data is not scanned. An object's keys are scrubbed as
 * its values are. Fails closed: when the secrets cannot be read, every string is withheld, and every key but one shaped
 * like a schema's own ({@link SCHEMA_KEY}), so the record keeps its shape.
 * @param value the render, or a text
 * @returns the value, copied where something changed
 */
export async function forStored<T>(value: T): Promise<T> {
    let f: (s: string) => string;
    let key: (k: string) => string;
    try {
        const secrets = await configSecrets();
        await registryReady();
        const subs = registrySubsNow();
        f = (s) => scrubAll(s, secrets, subs).text;
        key = f;
    } catch {
        f = () => STORED_WITHHELD;
        key = (k) => (SCHEMA_KEY.test(k) ? k : STORED_WITHHELD);
    }
    return mapStrings(value, f, key, 8);
}

/**
 * A key kept when the secrets cannot be read: letters only, starting lowercase, at most 32 (`type`, `stdout`,
 * `byColumn`). The residue, stated: a registered value of that shape used as a key survives that path.
 */
const SCHEMA_KEY = /^[a-z][A-Za-z]{0,31}$/;

/** What a subtree deeper than the stored scrub reads becomes when it holds text. */
export const DEPTH_WITHHELD = "[withheld: nested deeper than the scrub reads]";

/** Whether a string is anywhere under `value` but under an image key, or a key `key` would change. */
function holdsText(value: unknown, key: (s: string) => string): boolean {
    if (typeof value === "string") return true;
    // A key is text too, where the scrub would change it: a registered value used as a key.
    return value != null && typeof value === "object"
        && Object.entries(value).some(([k, v]) => key(k) !== k || (!IMAGE_KEY.test(k) && holdsText(v, key)));
}

/**
 * Every string in a value through `f`, but the values under an image key, and every key through `key`.
 * @param value the value
 * @param f what each string becomes
 * @param key what each key becomes
 * @param depth how deep to look
 * @returns the value, copied where something changed
 */
function mapStrings<T>(value: T, f: (s: string) => string, key: (k: string) => string, depth: number): T {
    if (typeof value === "string") return f(value) as T;
    if (value == null || typeof value !== "object") return value;
    // Deeper than the scrub reads: a subtree holding any text is withheld rather than kept as it is.
    if (depth < 0) return (holdsText(value, key) ? DEPTH_WITHHELD : value) as T;
    if (Array.isArray(value)) {
        let changed = false;
        const out = value.map((v) => { const s = mapStrings(v, f, key, depth - 1); if (s !== v) changed = true; return s; });
        return (changed ? out : value) as T;
    }
    const entries = Object.entries(value as Record<string, unknown>);
    const keys = entries.map(([k]) => key(k));
    let changed = keys.some((k, i) => k !== entries[i][0]);
    const vals = entries.map(([k, v]) => {
        if (IMAGE_KEY.test(k)) return v;
        const s = mapStrings(v, f, key, depth - 1);
        if (s !== v) changed = true;
        return s;
    });
    if (!changed) return value;
    // Two keys can scrub to one text (two values of one name, or every key when the registry is unreadable): the later
    // ones are numbered, so no value is lost, and a key the scrub left alone keeps its name.
    const taken = new Set(keys.filter((k, i) => k === entries[i][0]));
    const named = keys.map((k, i) => {
        if (k === entries[i][0]) return k;
        let name = k;
        for (let n = 2; taken.has(name); n++) name = `${k} (${n})`;
        taken.add(name);
        return name;
    });
    // fromEntries defines each key as data, so a "__proto__" key stays a key.
    return Object.fromEntries(named.map((k, i) => [k, vals[i]])) as T;
}

/**
 * A text bound for a script or a run's model, scrubbed in one scan of the raw text (`scrubAll`): the config's secrets,
 * the GitHub token by its shape, and every registered secret's value in each of its forms, as `[REDACTED:<NAME>]`,
 * hits that overlap merged (SECRET_HANDLES.md, "The scrub as built"). The caller
 * keeps the text as the tool wrote it, less the registered values, where only the person reads it (the run log's
 * `key`, {@link forPerson}).
 * @param text the tool's result
 * @param loose whether the registered values also take the whitespace-tolerant match (a result read from the page)
 * @returns the text the model may read, whether it differs from `text`, how many registered values each name had,
 *  where each cut landed in the returned text, and `spread`, the cuts the whitespace-tolerant match found (absent when none)
 */
export async function forModel(text: string, loose = false): Promise<{ text: string; changed: boolean; counts: Record<string, number>; cuts: RedactionCut[]; spread?: number; failed?: true }> {
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); } catch { return { text: UNCHECKED, changed: true, counts: {}, cuts: [], failed: true }; }
    const reg = scrubAll(text, secrets, registrySubsNow(), true, loose);
    return { text: reg.text, changed: reg.text !== text, counts: reg.counts, cuts: reg.cuts, ...(reg.spread ? { spread: reg.spread } : {}) };
}

/**
 * A text masked before a pipe the model wrote reads it (fetch_url's `pipe`, dereference's): {@link forModel}'s text,
 * so a stage that slices, edits or measures a registered value meets only its marker, and the person's key of the raw
 * text ({@link forPerson}) for the call's record.
 * @param text the source, raw
 * @returns the masked text, the names and counts taken, the key; `failed` with forModel's failure sentence as `text`
 *  when the secrets cannot be read
 */
export const maskSource: SourceMask = async (text) => {
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); } catch { return { text: UNCHECKED, counts: {}, key: "", failed: true }; }
    // One scan of the source and one registry snapshot for both: the model's text and the person's key.
    const { model, person } = scrubBoth(text, secrets, registrySubsNow());
    return { text: model.text, counts: model.counts, key: person.text };
};

/** forModel's and maskSource's text when the secrets cannot be read: nothing of the raw text. */
const UNCHECKED = "Error: the tool failed (its message could not be checked).";

/**
 * A tool's text clipped to `n` characters for the model (`scrubClip`): the config and the registry are read ONCE, and
 * the model's text (config secrets, registered values, token shapes) and the person's key (registered values only, as
 * {@link forPerson}) are both built from that one snapshot, each scrubbing only a window around its own cut.
 * @param raw the tool's text, unclipped
 * @param n the most characters the model's text may hold
 * @param side which end is kept
 * @returns the model's text, whether it differs from the raw span it covers, the kept names and cuts, that span
 *  [from, to) of `whole` raw characters, and the key; forModel's failure sentence when the secrets cannot be read
 */
export async function clipForModel(raw: string, n: number, side: "head" | "tail"): Promise<ModelClip> {
    return (await clipSnapshot())(raw, n, side);
}

/** What {@link clipForModel} returns: the model's text, whether it differs from the raw span it covers, the kept names
 *  and cuts, that span [from, to) of `whole` raw characters, and the person's key. */
export type ModelClip = { text: string; changed: boolean; counts: Record<string, number>; cuts: RedactionCut[]; from: number; to: number; whole: number; key: string };

/**
 * The config and the registry read ONCE, as a clip {@link clipForModel} makes, for a caller that clips synchronously
 * (page-answer-caps.ts) or clips several texts of one answer from the same snapshot.
 * @returns the clip over that snapshot; every call gives forModel's failure sentence when either could not be read
 */
export async function clipSnapshot(): Promise<(raw: string, n: number, side: "head" | "tail") => ModelClip> {
    let secrets: SecretSub[] | null = null, registry = true;
    try { secrets = await configSecrets(); } catch { secrets = null; }
    try { await registryReady(); } catch { registry = false; }
    const subs = registrySubsNow();
    return (raw, n, side) => {
        const key = registry ? scrubClip(raw, n, side, [], subs, false).text : REGISTRY_NOT_READ;
        if (!secrets || !registry) return { text: "Error: the tool failed (its message could not be checked).", changed: true, counts: {}, cuts: [], from: 0, to: 0, whole: raw.length, key };
        const m = scrubClip(raw, n, side, secrets, subs, true);
        return { text: m.text, changed: m.text !== raw.slice(m.from, m.to), counts: m.counts, cuts: m.cuts, from: m.from, to: m.to, whole: m.whole, key };
    };
}

/** The secrets as one read of a task's output for the person uses them ({@link personSnapshot}). */
export interface PersonSnapshot {
    /** opaque; another one whenever the secrets are not what they were at the last snapshot, or could not be read */
    gen: string;
    /** the characters never shown at the start of an output whose front is gone (`missingFront`) */
    hidden: number;
    /** the text to answer instead when the secrets could not be read */
    failed?: string;
    /** the last `cap` characters of `raw`, masked as {@link forModel} masks, and where they start in it */
    clip: (raw: string, cap: number, dropped: boolean) => { text: string; from: number; changed: boolean };
}

/** The secrets {@link personSnapshot} last read and the name it gave them, compared by value and never sent. */
let personSecrets: { gen: string; subs: readonly RegistrySub[]; secrets: readonly SecretSub[] } | null = null;   // state: cache

/**
 * The secrets read once for the person's read of a running task's output (task-person-read.ts).
 * @returns the snapshot; when they cannot be read, one that shows nothing of any text
 */
export async function personSnapshot(): Promise<PersonSnapshot> {
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); }
    catch { personSecrets = null; return { gen: crypto.randomUUID(), hidden: REGISTRY_FORM_MAX, failed: UNCHECKED, clip: () => ({ text: UNCHECKED, from: 0, changed: true }) }; }
    const subs = registrySubsNow(), was = personSecrets;
    const alike = (a: readonly { find: string; put: string }[], b: readonly { find: string; put: string }[]): boolean => a.length === b.length && a.every((x, i) => x.find === b[i].find && x.put === b[i].put);
    const gen = was && alike(was.subs, subs) && alike(was.secrets, secrets) ? was.gen : crypto.randomUUID();
    personSecrets = { gen, subs, secrets };
    const hidden = missingFront(subs, secrets);
    return { gen, hidden, clip: (raw, cap, dropped) => {
        const m = scrubClip(raw, dropped ? Math.max(0, Math.min(cap, raw.length - hidden)) : cap, "tail", secrets, subs);
        return { text: m.text, from: m.from, changed: m.text !== raw.slice(m.from, m.to) };
    } };
}

/**
 * Where a clip of a text the worker holds whole should cut it, with the config and the registry read ONCE: the end (a
 * head) or the start (a tail) of the raw span {@link clipForModel}'s text covers, so the cut never falls inside a value (a value straddling it is
 * dropped whole) and the scrub the text crosses next (the tool hook, a turn's scrub) masks what is kept, records it, and
 * gives at most `n` characters, as `scrubClip` does from the same snapshot. Only a window around the cut is read.
 * @param loose whether the registered values also take the whitespace-tolerant match (a text read from the page), as
 *  the scrub after the clip does: the cut then moves off any span that match finds, read on the whole text
 * @returns the cut over that snapshot, or null when either could not be read (the scrub after the clip then fails closed)
 */
export async function cutSnapshot(loose = false): Promise<RawCut | null> {
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); } catch { return null; }
    const subs = registrySubsNow();
    const cut: RawCut = (raw, n, side) => { const m = scrubClip(raw, n, side, secrets, subs, true, loose); return side === "head" ? m.to : m.from; };
    cut.spans = (raw) => maskSpans(raw, secrets, subs, loose);
    return cut;
}

/**
 * Where a cut ml.sh head's raw text stops (`heldCut`), with the config's secrets and the registry as they are now.
 * @param raw the head's text, decoded
 * @returns the cut, in UTF-16 code units of `raw`; `raw.length` when the secrets cannot be read, since the head is then
 *  scrubbed by {@link forModel}, which fails closed on its own
 */
export async function headCut(raw: string): Promise<number> {
    return (await headCutRead(raw)) ?? raw.length;
}

/** {@link headCut} for a text that is kept: null when the secrets cannot be read, so its keeper knows no cut was placed. */
export async function headCutRead(raw: string): Promise<number | null> {
    try { const secrets = await configSecrets(); await registryReady(); return heldCut(raw, secrets, registrySubsNow()); } catch { return null; }
}

/**
 * The messages of a utility call one of our own surfaces wrote, before the mask: such a prompt quotes texts cut to fit,
 * each cut marked by a `…` that ends its line, and a cut never divides a registered secret's value. What begins one right
 * before such a mark is left out, read on the text as it came. A mark inside a value is the value's.
 * @param messages the call's messages
 * @returns the messages to mask; anything but a user turn's text as it is, and all of it when the secrets cannot be read,
 *  since the mask that follows then fails closed
 */
export async function cutsHeld(messages: NeutralMessage[]): Promise<NeutralMessage[]> {
    if (!Array.isArray(messages) || !messages.some((m) => typeof m?.content === "string" && m.content.includes("…"))) return messages;
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); } catch { return messages; }
    const subs = registrySubsNow();
    return messages.map((m) => {
        if (m?.role !== "user" || typeof m.content !== "string") return m;
        const text = m.content, hits = occurrences(text, subs);
        let out = "", from = 0;
        for (const { index } of text.matchAll(/…(?=\n|$)/g)) {
            if (hits.some((h) => h.start <= index && index < h.end)) continue;
            const piece = text.slice(from, index);
            out += `${piece.slice(0, heldCut(piece, secrets, subs))}…`;
            from = index + 1;
        }
        return { ...m, content: out + text.slice(from) };
    });
}

/**
 * The messages of a model call the worker composes itself (the utility profile's titles and `side.call`), scrubbed the
 * way {@link forModel} scrubs a result, in every role: a person's task or a sidebar's excerpt can hold a registered
 * value. Copies, so the asker's array is left as it was. Fails closed by THROWING, so the call is never sent.
 * @param messages the call's messages
 * @returns the messages the backend may get
 * @throws when the config or the registry cannot be read, with nothing of either in the message, or when a message's
 *  content is not text
 */
export async function forModelMessages(messages: NeutralMessage[]): Promise<NeutralMessage[]> {
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); } catch { throw new Error("The request was not sent: the registered secrets could not be read to check it."); }
    const subs = registrySubsNow();
    // A message is text or nothing (NeutralMessage). Content of any other shape (an array of parts an asker built) is
    // refused rather than sent unread: the scrub reads only strings.
    if (messages.some((m) => m.content != null && typeof m.content !== "string")) throw new Error("The request was not sent: a message's content was not text.");
    const scrub = (t: string): string => scrubAll(t, secrets, subs).text;
    // The content, and an assistant turn's thinking, which a backend that asks for it is sent too.
    // An assistant turn's calls carry their arguments as text (or an object whose string leaves are text) too.
    const deep = (v: unknown): unknown => typeof v === "string" ? scrub(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v;
    return messages.map((m) => ({
        ...m,
        ...(typeof m.content === "string" && m.content ? { content: scrub(m.content) } : {}),
        ...(m.reasoning ? { reasoning: scrub(m.reasoning) } : {}),
        ...(Array.isArray(m.tool_calls) ? { tool_calls: m.tool_calls.map((tc) => tc && typeof tc === "object" ? { ...tc, arguments: deep(tc.arguments) as ToolCall["arguments"] } : tc) } : {}),
    }));
}

/**
 * The line a tool result ends with when registered values were taken out of it: names and a count, never a value, so
 * the model does not conclude the value was absent.
 * @param counts from {@link forModel}
 * @returns `\n[1 secret redacted (NAME)]`, or empty
 */
export function redactedNote(counts: Record<string, number>): string {
    const line = redactedLine(counts);
    return line ? `\n[${line}]` : "";
}

/** The name the extension's own saved API key is redacted under in a person's turn: a lowercase slug, so it never meets a
 *  registry name, which is upper case by its bound (SECRET_HANDLES.md, "The extension's own key, with no registration"). */
export const OWN_KEY_NAME = API_KEY_SLUG;

/** The scrub of one turn's input, its substitutions read once: every text of the turn goes through the same one, and
 *  the note counts them all. */
export interface TurnScrub {
    /** a text of the turn, scrubbed, and what it took out counted for the note */
    text(s: string): string;
    /** a second copy of a text already counted (the typed words beside the framed task), scrubbed without counting it */
    again(s: string): string;
    /** an EARLIER turn's text crossing again (a stored chat's turn from before the input scrub): scrubbed and counted,
     *  with none of this turn's exemptions, which are for what the person sends now */
    prior(s: string): string;
    /** every string in a value (a turn's `display`, its page context), scrubbed as {@link TurnScrub.text} does */
    deep<T>(v: T): T;
    /** the line the model reads after the turn (`redactedNote`), for what this scrub took out so far; empty for a page's */
    note(): string;
    /** the names of the values this turn sent as is ("send as is" on the composer's chip), for the turn's display: names
     *  only, never a token */
    sentAsIs(): string[];
    /** where this scrub cut, by name, in a text it RETURNED (from `text`, `again`, `prior` or `deep`), matched whole: the
     *  cuts a bubble draws pills at (SECRET_HANDLES.md, "Where the scrub cut"). Empty for any other text, so a text
     *  composed after the scrub (a framed task, a note) has none, and draws none */
    cutsOf(s: string): RedactionCut[];
}

/** A scrub that changes nothing: the setting is off, or the person's call asked for its turn as it is. */
const AS_IS: TurnScrub = { text: (s) => s, again: (s) => s, prior: (s) => s, deep: (v) => v, note: () => "", sentAsIs: () => [], cutsOf: () => [] };

/**
 * The person's substitutions for a turn: every registered value under its name, and the extension's own saved API key
 * (and those replaced since the worker started) as {@link OWN_KEY_NAME}, from 12 characters.
 * @param cfg the config, for the saved key
 * @param put the marker for a name
 * @returns the substitutions, longest first within each source
 */
function turnSubs(cfg: MlConfig, put: (name: string) => string): RegistrySub[] {
    const own = mergeSecrets([cfg, ...retired].map((c) => secretsOf({ apiKey: c.apiKey }).filter((s) => s.put === "[API key]")));
    return [
        ...registrySubsNow().map((s) => ({ ...s, put: put(s.name) })),
        ...own.map((s) => ({ find: s.find, put: put(OWN_KEY_NAME), name: OWN_KEY_NAME })),
    ];
}

/** Where the key the exemption tokens are made with lives: the worker's session storage, which no content script or
 *  page reads (nothing here widens its access level) and the browser clears when it restarts. */
export const EXEMPT_KEY = "ml_turn_exempt_key";

// state: cache (the key read once a worker life; a cleared store mints a new one, and every token made before it
// stops matching, so a send exempts nothing: it fails closed)
let exemptKey: Promise<CryptoKey> | null = null;

/** The HMAC key exemption tokens are made with, minted on first use. */
function tokenKey(): Promise<CryptoKey> {
    exemptKey ??= (async () => {
        const got = await chrome.storage.session.get(EXEMPT_KEY);
        let raw = typeof got?.[EXEMPT_KEY] === "string" ? got[EXEMPT_KEY] as string : "";
        if (!/^[0-9a-f]{64}$/.test(raw)) {
            raw = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
            await chrome.storage.session.set({ [EXEMPT_KEY]: raw });
        }
        const bytes = new Uint8Array(raw.match(/../g)!.map((h) => parseInt(h, 16)));
        return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    })().catch((e) => { exemptKey = null; throw e; });
    return exemptKey;
}

/** Forget the key read this worker life, as a restarted worker would (tests: a cleared session store). */
export function _forgetExemptKeyForTest(): void { exemptKey = null; }

/**
 * The exemption token for one matched span's content: HMAC-SHA256 under {@link tokenKey}, so a token read from a
 * draft's scan is no guessing oracle for the value without the key, which never leaves the worker's session storage.
 * @param content the span's content, the registered form it matched
 * @returns the token, 32 hex characters
 */
async function exemptToken(content: string): Promise<string> {
    const mac = await crypto.subtle.sign("HMAC", await tokenKey(), new TextEncoder().encode(content));
    return [...new Uint8Array(mac).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** One registered value in a draft, as the composer's chip is told of it: where, whose, and the token "send as is"
 *  sends back. Never the value or its length beyond the offsets into the composer's own text. */
export interface ScanSpan { start: number; end: number; name: string; token: string }

/**
 * A composer's draft, scanned for what {@link forTurn} would take out of a person's turn (the `SCAN_TURN` message, from
 * an extension sender only): for each text, the spans with names and tokens.
 * @param texts the draft's words and its text files' contents
 * @returns the spans of each text; `off` when the person's turns are not scrubbed (`scrubPersonInput` off)
 * @throws {TurnUnreadable} the config or the registry could not be read, as the send would be refused
 */
export async function scanTurn(texts: readonly string[]): Promise<{ spans: ScanSpan[][]; off?: true }> {
    let cfg: MlConfig;
    try { cfg = await getConfig(); } catch { throw new TurnUnreadable(true, false, true); }
    if (cfg.scrubPersonInput === false) return { spans: texts.map(() => []), off: true };
    try { await registryReady(); } catch { throw new TurnUnreadable(true, registryNeedsRepair()); }
    const subs = turnSubs(cfg, (n) => `[REDACTED:${n}]`);
    const tokens = new Map<string, string>();
    const spans: ScanSpan[][] = [];
    for (const t of texts) {
        const out: ScanSpan[] = [];
        for (const h of findSpans(t, subs)) {
            let token = tokens.get(h.find);
            if (!token) { token = await exemptToken(h.find); tokens.set(h.find, token); }
            out.push({ start: h.start, end: h.end, name: h.name, token });
        }
        spans.push(out);
    }
    return { spans };
}

/**
 * The scrub for what a person or a page SENDS, where it becomes a turn (ruling 39, SECRET_HANDLES.md, "What the person
 * sends is scrubbed too"): every registered value, and the extension's own saved API key (and those replaced since the
 * worker started) from 12 characters, by value. A person's turn shows names (`[REDACTED:<NAME>]`,
 * `[REDACTED:window-ml-api-key]`) and its note names them; a page's gets the bare `[REDACTED]` and no note, since the page
 * reads the reply. A person's turn is left as it is when `scrubPersonInput` is off or the call asked (`off`); a page's
 * never is, as a page's `scrubInput: false` turns off only the shape detector, which is not built yet.
 * A person's `asIs` tokens ("send as is" on the composer's chip, {@link scanTurn}) leave the values whose content each
 * names, matched again here, and nothing else; a page's are ignored.
 * @param opts `site`: the turn is a page's. `off`: the person's call passed `scrubInput: false`. `asIs`: the person's
 *  exemption tokens
 * @returns the turn's scrub
 * @throws {TurnUnreadable} the config or the registry could not be read: the turn is held, never sent unchecked (ruling 44)
 */
export async function forTurn(opts: { site?: boolean; off?: boolean; asIs?: readonly string[] } = {}): Promise<TurnScrub> {
    const site = !!opts.site;
    let cfg: MlConfig;
    try { cfg = await getConfig(); } catch { throw new TurnUnreadable(!site, false, true); }
    if (!site && (opts.off || cfg.scrubPersonInput === false)) return AS_IS;
    try { await registryReady(); } catch { throw new TurnUnreadable(!site, registryNeedsRepair()); }
    const all = turnSubs(cfg, (name) => (site ? "[REDACTED]" : `[REDACTED:${name}]`));
    if (!all.length) return AS_IS;
    // A token exempts the form whose content it was made from. A key that cannot be read exempts nothing.
    const asked = new Set(site ? [] : (opts.asIs ?? []).filter((t) => typeof t === "string"));
    const exempt: RegistrySub[] = [];
    if (asked.size) {
        for (const s of all) {
            const token = await exemptToken(s.find).catch(() => "");
            if (token && asked.has(token)) exempt.push(s);
        }
    }
    const subs = exempt.length ? all.filter((s) => !exempt.includes(s)) : all;
    const counts: Record<string, number> = {};
    const kept = new Set<string>();
    // Each text this scrub returned, with where it cut in it: a site's bare `[REDACTED]` records none (`scrubRegistry`).
    const cut = new Map<string, RedactionCut[]>();
    const recorded = (r: { text: string; cuts: RedactionCut[] }): string => { if (r.cuts.length) cut.set(r.text, r.cuts); return r.text; };
    const counted = (s: string, by: RegistrySub[]): string => {
        const r = scrubRegistry(s, by);
        for (const [n, c] of Object.entries(r.counts)) counts[n] = (counts[n] ?? 0) + c;
        return recorded(r);
    };
    const text = (s: string): string => {
        const out = counted(s, subs);
        if (exempt.length) for (const h of findSpans(out, exempt)) kept.add(h.name);
        return out;
    };
    return {
        text, again: (s) => recorded(scrubRegistry(s, subs)), prior: (s) => counted(s, all), deep: (v) => mapStrings(v, text, (k) => k, 8),
        note: () => (site ? "" : redactedNote(counts)), sentAsIs: () => [...kept].sort(), cutsOf: (s) => cut.get(s)?.map((c) => [c[0], c[1]] as RedactionCut) ?? [],
    };
}

/**
 * The exemption tokens a person's message carries (`asIs`), read as the scrub takes them: strings only, at most 64.
 * @param v the field as it arrived
 * @returns the tokens, or undefined when there are none
 */
export function asIsTokens(v: unknown): string[] | undefined {
    if (!Array.isArray(v)) return undefined;
    const out = v.filter((t): t is string => typeof t === "string" && t.length <= 64).slice(0, 64);
    return out.length ? out : undefined;
}

/**
 * A turn's display with what its scrub says about it: the names it sent as is ({@link TurnScrub.sentAsIs}), so the
 * transcript and both exports mark the value by name (the value itself is in the message, as the model read it), and
 * where it cut in the words the bubble shows (`cuts`, {@link TurnScrub.cutsOf}), the only places a bubble draws a pill.
 * Any `cuts` the display arrived with is dropped first: only this scrub says where it cut, and a page's display could
 * carry its own.
 * @param display the turn's display, scrubbed
 * @param sc the turn's scrub, after every text of the turn went through it
 * @param typed the words to show when the turn had no display and one is needed to carry the names or the cuts
 * @returns the display, unchanged (less any `cuts` it arrived with) when nothing was sent as is or cut
 */
export function withAsIs<T extends { typed: string; context: unknown[] }>(display: T | undefined, sc: TurnScrub, typed?: string): T | { typed: string; context: unknown[]; asIs?: string[]; cuts?: RedactionCut[] } | undefined {
    const names = sc.sentAsIs();
    let base: T | { typed: string; context: unknown[] } | undefined = display;
    if (base && "cuts" in base) { const { cuts: _c, ...rest } = base as T & { cuts?: unknown }; base = rest as unknown as T; }
    const cuts = sc.cutsOf(base ? base.typed : typed ?? "");
    if (!names.length && !cuts.length) return base;
    if (!base) { if (typed === undefined) return undefined; base = { typed, context: [] }; }
    return { ...base, ...(names.length ? { asIs: names } : {}), ...(cuts.length ? { cuts } : {}) };
}

/**
 * A text the person reads (the run log's `key`, which keeps an error's raw text for extension pages): the registered
 * values taken out, the backend's own secrets left as they are.
 * @param text the raw text
 * @param loose whether the registered values also take the whitespace-tolerant match (a result read from the page)
 * @returns the text without a registered value
 */
export function forPerson(text: string, loose = false): string {
    if (!registryIsReady()) { void registryReady().catch(() => {}); return REGISTRY_NOT_READ; }
    return scrubRegistry(text, registrySubsNow(), loose).text;
}

/**
 * One line the worker says about a session (an `agent-note`), masked before any surface, store or client has it: the
 * registered values taken out, as {@link forPerson} does. Said in this tick once the registry is read, so the line keeps
 * its place among the session's events; before that it waits for the read rather than being stored as a placeholder, and
 * a registry that cannot be read drops it.
 * @param text the line as composed
 * @param say what to do with the masked line
 */
export function forNote(text: string, say: (masked: string) => void): void {
    if (registryIsReady()) { say(forPerson(text)); return; }
    void registryReady().then(() => { if (registryIsReady()) say(forPerson(text)); }).catch(() => {});
}

/**
 * A session event as it leaves the worker, live, held, replayed or paged: an `agent-note`'s text by registered value once
 * more, so a note kept from before a value was registered leaves masked too, as a row does ({@link forRow}). Synchronous
 * and fails closed ({@link forPerson}). Every other kind is returned as it is: its text is masked where it is written.
 * @param event the event as a ring or the store holds it, left unchanged
 * @returns the event a client may read
 */
export function forEventEgress<T>(event: T): T {
    const e = event as { kind?: unknown; text?: unknown } | null;
    if (!e || e.kind !== "agent-note" || typeof e.text !== "string") return event;
    const text = forPerson(e.text);
    return text === e.text ? event : { ...event, text };
}

/** What a crossing that cannot wait shows in place of its text before the registry is read. */
const REGISTRY_NOT_READ = "[held back: the registered secrets are not read yet]";

/**
 * A live output's text so far (`streamOutput`), for a crossing that cannot wait: the registered values replaced, and
 * any tail that begins one held back, so a value split across two deltas never shows its front. A call's live output is
 * masked as a whole, then cut ({@link clipPrinted}).
 * @param text the output so far, as the fan's view drew it
 * @param printed the parts that view was drawn from; absent when the text was never cut
 * @returns what the sidebar may show now
 */
export function forLive(text: string, printed?: PrintedOutput): string {
    // Nothing is shown before the registry is read; the next delta carries the whole output so far.
    if (!registryIsReady()) { void registryReady().catch(() => {}); return ""; }
    const subs = registrySubsNow();
    if (!subs.length) return text;
    if (printed && printed.total > printed.head.length + printed.room) return clipPrinted(printed, [], subs, false);
    return scrubRegistry(text.slice(0, heldCut(text, [], subs, false)), subs).text;
}

/**
 * What a call Stop landed on had printed, as its step, the exports and the stored session keep it: masked as a finished
 * result is ({@link forStored}: the config's secrets, the registered values, the GitHub token's shape), over the whole text.
 * @param p the printed output as the fan held it (agent-loop.ts)
 * @returns the text, in the live view's shape (the head, a line for what is missing, the latest lines); undefined when the
 *  secrets cannot be read, so nothing is kept
 */
export async function forKeptOutput(p: PrintedOutput): Promise<string | undefined> {
    let secrets: SecretSub[];
    try { secrets = await configSecrets(); await registryReady(); } catch { return undefined; }
    const subs = registrySubsNow();
    if (p.total > p.head.length + p.room) return clipPrinted(p, secrets, subs, true);
    const raw = p.head + p.tail;
    return scrubAll(raw.slice(0, heldCut(raw, secrets, subs)), secrets, subs).text;
}

/**
 * A long printed output, masked and then cut to the live view's shape: the head, a line for what is missing, the latest
 * lines. A cut never divides a registered secret's value: one that a cut falls in is dropped whole, and so is an end that
 * begins one.
 * @param p the printed output, longer than its view
 * @param secrets the config fields' forms, or none
 * @param subs the registered forms, from the same read
 * @param tokens whether to match the GitHub token's shape
 * @returns the text
 */
function clipPrinted(p: PrintedOutput, secrets: readonly SecretSub[], subs: readonly RegistrySub[], tokens: boolean): string {
    const ended = (raw: string): string => raw.slice(0, heldCut(raw, secrets, subs, tokens));
    // With nothing missing between them, the two parts are one text, and both cuts are read on it.
    const whole = p.missing ? p.tail : p.head + p.tail, raw = ended(whole), gone = whole.length - raw.length;
    const room = Math.max(0, p.room - gone);
    const t = scrubClip(raw, p.missing ? Math.min(room, Math.max(0, raw.length - missingFront(subs, secrets))) : room, "tail", secrets, subs, tokens);
    const j = tailStart(t.text, raw[t.from - 1] === "\n");
    const front = p.missing ? scrubEnd(ended(p.head), secrets, subs, tokens) : scrubClip(raw, p.head.length, "head", secrets, subs, tokens);
    return `${front.text}${gapNote(Math.max(0, p.total - front.to - (raw.length - t.from) + j - gone))}${t.text.slice(j)}`;
}

/** A head cut where it stands, masked whole, with where it ends in the raw text. */
function scrubEnd(raw: string, secrets: readonly SecretSub[], subs: readonly RegistrySub[], tokens: boolean): { text: string; to: number } {
    return { text: scrubAll(raw, secrets, subs, tokens).text, to: raw.length };
}

/** The registry's substitutions with the bare marker: a page-started request names no secret to the model it drives. */
function bareSubs(): RegistrySub[] {
    return registrySubsNow().map((s) => ({ ...s, put: "[REDACTED]" }));
}

/**
 * A page-started model request, scrubbed where it leaves the worker for the backend: every string and every key in it
 * (every message's text in every role, a call's id, name and arguments, a tool result's `tool_call_id`, the model, the
 * tools and their parameters, the schema, the server tool ids: the page composed all of them) has each registered value
 * replaced by `[REDACTED]`, with no name and no count, matched as a result read from the page is: with whitespace
 * ignored as well. Image bytes (a message's `images`, a content part's `image_url`) are left as they are, and so are
 * the request's own field names and its `extend` profile. Two keys of one object that scrub to one text leave the later.
 * Nothing about it is reported to the page.
 * @param payload the request as the page sent it
 * @returns the request the backend may get (the same object when nothing matched)
 */
export async function forBackendFromPage<T>(payload: T): Promise<T> {
    await registryReady();
    const subs = bareSubs();
    if (!subs.length || !payload || typeof payload !== "object") return payload;
    let changed = false;
    // Every string is page-composed: the whitespace-tolerant match too, as for a result read from the page.
    const scrub = (t: string): string => { const r = scrubRegistry(t, subs, true).text; if (r !== t) changed = true; return r; };
    // A request's own fields, a message's and a call's are read by name (API_FORMATS rebuilds them), so their names
    // are kept; what a field holds is the page's.
    const fields = (o: object, each: (k: string, v: unknown) => unknown): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(o)) own(out, k, each(k, v));
        return out;
    };
    const call = (tc: unknown): unknown => !tc || typeof tc !== "object" || Array.isArray(tc) ? scrubDecoded(tc, scrub) : fields(tc, (k, v) =>
        k === "arguments" ? scrubArgs(v, scrub)
        // OpenAI's wire shape (`function: { name, arguments }`), which a page may send as it is.
        : k === "function" && v && typeof v === "object" && !Array.isArray(v) ? fields(v, (fk, fv) => (fk === "arguments" ? scrubArgs(fv, scrub) : scrubDecoded(fv, scrub)))
        : scrubDecoded(v, scrub));
    // A content part is sent as it is, its keys included; an image part's bytes are not text.
    const part = (p: unknown): unknown => !p || typeof p !== "object" || Array.isArray(p) ? scrubDecoded(p, scrub) : partFields(p);
    const partFields = (p: object): Record<string, unknown> => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(p)) own(out, scrub(k), k === "image_url" ? v : scrubDecoded(v, scrub));
        return out;
    };
    const message = (m: unknown): unknown => !m || typeof m !== "object" || Array.isArray(m) ? scrubDecoded(m, scrub) : fields(m, (k, v) =>
        k === "images" ? v
        : k === "content" && Array.isArray(v) ? v.map(part)
        : k === "tool_calls" && Array.isArray(v) ? v.map(call)
        : scrubDecoded(v, scrub));
    const next = fields(payload, (k, v) => (k === "extend" ? v : k === "messages" && Array.isArray(v) ? v.map(message) : scrubDecoded(v, scrub)));
    return changed ? next as T : payload;
}

/** Sets an own property, `__proto__` included (which an assignment would take as the prototype). */
function own(o: Record<string, unknown>, k: string, v: unknown): void {
    Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
}

/**
 * A tool call's arguments, scrubbed on their DECODED strings: an object's keys and string values, and a string argument
 * that parses as JSON, are matched as the decoded text (so a JSON escape such as `\n` or `\u2028` is the whitespace it
 * stands for) and written back as JSON; the JSON text is then scrubbed as well. A string that does not parse is
 * matched as text. A scrubbed JSON that no longer parses is sent as the scrubbed text, which holds no value either.
 * @param args the arguments, a string or an object
 * @param scrub the text scrub
 * @returns the arguments, the same value when nothing changed
 */
function scrubArgs(args: unknown, scrub: (t: string) => string): unknown {
    if (typeof args === "string") {
        let parsed: unknown;
        try { parsed = JSON.parse(args); } catch { return scrub(args); }
        const walked = scrubDecoded(parsed, scrub);
        return scrub(walked === parsed ? args : JSON.stringify(walked));
    }
    if (!args || typeof args !== "object") return args;
    const walked = scrubDecoded(args, scrub);
    const text = JSON.stringify(walked);
    const out = scrub(text);
    if (out === text) return walked;
    try { return JSON.parse(out); } catch { return out; }
}

/**
 * A parsed JSON value with every string in it, keys included, scrubbed as decoded text.
 * @param v the value
 * @param scrub the text scrub
 * @returns the value, the same one when nothing changed
 */
function scrubDecoded(v: unknown, scrub: (t: string) => string): unknown {
    if (typeof v === "string") return scrub(v);
    if (Array.isArray(v)) {
        const out = v.map((x) => scrubDecoded(x, scrub));
        return out.some((x, i) => x !== v[i]) ? out : v;
    }
    if (!v || typeof v !== "object") return v;
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
        const k2 = scrub(k), x2 = scrubDecoded(x, scrub);
        if (k2 !== k || x2 !== x) changed = true;
        // An own `__proto__` key is set as a key, not as the prototype; two keys that scrub to one leave the later.
        own(out, k2, x2);
    }
    return changed ? out : v;
}

/**
 * A history a run resumes from, scrubbed in place: the tool results and the model's own replies of a session saved
 * before the scrub existed (or under another config) carry the raw text, and the model reads them again on resume.
 * A session stored before what the person sends was scrubbed (ruling 39) holds their turns raw too: given `users`, the
 * user turns go through it, so the model's history holds the placeholder while the stored session is not rewritten.
 * @param messages the history, as the loop will send it
 * @param users the scrub for the user turns of a history stored before the input scrub ({@link forTurn}); absent, they are left
 * @returns how many messages changed
 */
export async function forModelHistory(messages: NeutralMessage[], users?: TurnScrub): Promise<number> {
    let changed = 0;
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (users && m.role === "user" && typeof m.content === "string" && m.content) {
            const t = users.text(m.content);
            if (t !== m.content) { messages[i] = { ...m, content: t }; changed++; }
            continue;
        }
        if ((m.role !== "tool" && m.role !== "assistant") || typeof m.content !== "string" || !m.content) continue;
        const r = await forModel(m.content);
        if (r.changed) { messages[i] = { ...m, content: r.text }; changed++; }
    }
    return changed;
}

/** What runs right before each send of a live history: masks `messages` in place when the registry is another than the one
 *  they were last masked under, and answers whether any message changed; it throws when they cannot be masked, and nothing
 *  is sent. Synchronous, so a sender that calls it and then sends has nothing between the two. */
export interface SendCheck {
    (messages: NeutralMessage[]): boolean;
    /** hear the registry become one that holds the next send, so a retry's wait ends; answers with what stops it */
    onHeld(f: () => void): () => void;
}

/** What a held request says where nothing longer may be said: to a page. */
export const REQUEST_HELD = "The request was not sent.";
/** What the person reads when a run's step is held: what to repair, or, with nothing unreadable stored (the read itself
 *  failed), that a retry reads them again. */
export const stepHeld = (): string => registryNeedsRepair() ? STEP_HELD : STEP_HELD_UNREAD;
/** {@link stepHeld} for a chat's turn. */
export const turnHeld = (): string => registryNeedsRepair() ? TURN_HELD : TURN_HELD_UNREAD;
/** A held step after a read that failed. */
export const STEP_HELD_UNREAD = "The run stopped before its next step: the registered secrets could not be read to check what it would send. Press Retry to read them again.";
/** A held chat turn after a read that failed. */
export const TURN_HELD_UNREAD = "This turn stopped: the registered secrets could not be read to check what it would send. Try sending your message again.";
/** A held step, over a stored list only the person can repair. */
export const STEP_HELD = "The run stopped before its next step: the registered secrets could not be read to check what it would send. Repair them in Settings, Secrets, then press Retry.";
/** A held chat turn, over a stored list only the person can repair. */
export const TURN_HELD = "This turn stopped: the registered secrets could not be read to check what it would send. Repair them in Settings, Secrets, then send your message again.";

/** What a message says of itself rather than of its text, and pictures, whose bytes are not read. */
const UNMASKED_FIELDS = new Set(["role", "by", "images"]);
/** Fields a server checks as an identifier (`[A-Za-z0-9_-]`, where the marker's brackets would have the request refused),
 *  and the most characters it takes there. */
const IDENTIFIER_FIELDS = new Map([["id", 40], ["tool_call_id", 40], ["name", 64]]);
/** The field names the code reads on a message and on one of its calls: these are never renamed, any other own name is
 *  masked as text is. A `Record` over the types, so a field added to either does not compile until it is named here. */
const MESSAGE_FIELDS: Record<keyof AuthoredMessage, true> = { role: true, content: true, images: true, tool_calls: true, tool_call_id: true, reasoning: true, sources: true, by: true };
const CALL_FIELDS: Record<keyof ToolCall, true> = { id: true, name: true, arguments: true };

/**
 * A masked identifier: the marker `[REDACTED:<NAME>]` as `REDACTED_<NAME>`, and past the field's limit (or its own length
 * before, which the server took) cut and ended in a short hash of the MASKED text, so two that differ still do and the
 * hash says nothing of the value.
 * @param was the text before
 * @param masked the text scrubbed
 * @param limit the field's limit
 * @returns the identifier
 */
function maskedIdentifier(was: string, masked: string, limit: number): string {
    if (masked === was) return was;
    const out = masked.replace(/\[REDACTED:([^\]]*)\]/g, "REDACTED_$1"), max = Math.max(limit, was.length);
    if (out.length <= max) return out;
    let h = 0x811c9dc5;
    for (let i = 0; i < out.length; i++) h = Math.imul(h ^ out.charCodeAt(i), 0x01000193) >>> 0;
    return `${out.slice(0, max - 9)}_${h.toString(16).padStart(8, "0")}`;
}

/**
 * One message with every registered value masked in every string it holds, at any depth, field names included, so a field
 * added later is covered without an edit here. The names the code reads are kept ({@link MESSAGE_FIELDS}); when two names of
 * one object mask to one text, the later one's value is kept. A masked name holds the marker's brackets, which no kept name
 * has, so no other field can take a kept one's place. A call's arguments are matched decoded ({@link scrubArgs}). The same text
 * always gives the same masked one, so a call still pairs with its result ({@link maskedIdentifier}).
 * @param m the message
 * @param scrub the text scrub
 * @returns the message, the same one when nothing changed
 */
function maskMessage(m: NeutralMessage, scrub: (t: string) => string): NeutralMessage {
    const fields = <T extends object>(o: T, kept: object | null, each: (k: string, v: unknown) => unknown): T => {
        let changed = false;
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(o)) {
            const key = kept && Object.hasOwn(kept, k) ? k : scrub(k), to = each(k, v);
            if (key !== k || to !== v) changed = true;
            own(out, key, to);   // as scrubDecoded: an own `__proto__` key stays a key
        }
        return changed ? out as T : o;
    };
    const walk = (v: unknown, field: string, kept: object | null): unknown => {
        if (field === "arguments") return scrubArgs(v, scrub);
        if (typeof v === "string") { const max = IDENTIFIER_FIELDS.get(field); return max ? maskedIdentifier(v, scrub(v), max) : scrub(v); }
        if (Array.isArray(v)) { const out = v.map((x) => walk(x, field, kept)); return out.some((x, i) => x !== v[i]) ? out : v; }
        return v && typeof v === "object" ? fields(v, kept, (k, x) => walk(x, k, null)) : v;
    };
    return fields(m, MESSAGE_FIELDS, (k, v) => UNMASKED_FIELDS.has(k) ? v : walk(v, k, k === "tool_calls" ? CALL_FIELDS : null));
}

/**
 * The {@link SendCheck} of one live history (SECRET_HANDLES.md, "a live run's or worker chat's history"). It masks by
 * registered value every string of every message ({@link maskMessage}) but a turn a person or a page sent
 * ({@link isSentTurn}), which stays as its own scrub left it. Changed messages are replaced, never edited, so a copy of
 * the array keeps what it held; images are not read. A registry that changed to one that cannot be read holds the send,
 * and every later one until it can be; the one that was already unreadable when the history was last masked holds nothing.
 * @param under the registry the history was last masked under (`registryStateNow`); null when that is not known, which
 *  masks at the first send
 * @param on `masked` is told how many messages one check changed, when any did; `held` is told of a held send and answers
 *  with the sentence it fails with ({@link REQUEST_HELD} without it)
 * @returns the check
 */
export function historyCheck(under: RegistryState | null, on: { masked?: (count: number) => void; held?: () => string } = {}): SendCheck {
    // Never read at all (`bad` null) is not "the same as before": no value is known to have been masked.
    const holds = (now: RegistryState): boolean => !now.ready && !(now.bad !== null && under?.bad === now.bad);
    const check = (messages: NeutralMessage[]): boolean => {
        const now = registryStateNow();
        if (holds(now)) throw new Error(on.held?.() ?? REQUEST_HELD);
        const subs = now.subs;
        if (subs === under?.subs) return false;
        const scrub = (t: string): string => scrubRegistry(t, subs).text;
        let count = 0;
        for (let i = 0; i < messages.length; i++) {
            const m = messages[i];
            if (isSentTurn(m)) continue;
            const next = maskMessage(m, scrub);
            if (next === m) continue;
            messages[i] = next;
            count++;
        }
        under = now;
        if (count) on.masked?.(count);
        return count > 0;
    };
    return Object.assign(check, { onHeld: (f: () => void) => onRegistryChanged(() => { if (holds(registryStateNow())) f(); }) });
}

/**
 * A live run's messages as `ml.current` hands them to a script: each registered value masked in every string, whatever was
 * registered since the last request masked the history ({@link historyCheck}), and in a person's turn too, so nothing a
 * script cuts or prints from them divides one. Copies; the history the run sends is left as it is. Synchronous, and fails
 * closed: with a registry that cannot be read there are no messages' texts to hand.
 * @param messages the snapshot's messages
 * @returns the messages a script reads, the same array when nothing is registered
 */
export function forCurrent(messages: NeutralMessage[]): NeutralMessage[] {
    const ready = registryIsReady(), subs = ready ? registrySubsNow() : [];
    if (ready && !subs.length) return messages;
    const scrub = ready ? (t: string): string => scrubRegistry(t, subs).text : (t: string): string => t && REGISTRY_NOT_READ;
    return messages.map((m) => maskMessage(m, scrub));
}

/**
 * A queued line as it joins a live run's history (the run's `drainInbox`): a task's result and a notice are masked by
 * registered value; what a person or a page sent is left as its own scrub left it. Synchronous, as the drain is; a
 * registry that cannot be read is the next send's to hold ({@link historyCheck}).
 * @param item the queued item
 * @returns the item to push
 */
export function forHistory<T extends { text: string; task?: string; notice?: string }>(item: T): T {
    return item.task || item.notice ? { ...item, text: scrubRegistry(item.text, registrySubsNow()).text } : item;
}

/**
 * A session row as it leaves the worker (the session server's index updates and snapshot, the hub's list, `session.list`,
 * the HUD's bring-here list): every registered value in its text as `[REDACTED:<NAME>]`, exempt or not (ruling 61,
 * SECRET_HANDLES.md). Synchronous, since the index is sent from synchronous code;
 * fails closed: before the registry's first read, the row's text is withheld (`onRegistryChanged` sends it again once it
 * can be scrubbed). By registered value only.
 * @param row the row
 * @returns the row a client may read
 */
export function forRow<T extends SessionSummary>(row: T): T {
    return rowForEgress(row, registryIsReady() ? registrySubsNow() : null);
}

/**
 * One text sent beside a row (a held run's page URL in the bring-here list, a title in the storage report), as
 * {@link forRow} sends a row's.
 * @param text the text
 * @returns the text, or undefined when it is withheld
 */
export function forRowText(text: string): string | undefined {
    return textForEgress(text, registryIsReady() ? registrySubsNow() : null);
}
