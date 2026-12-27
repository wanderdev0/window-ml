// fit-event.ts — a session event slimmed to fit a byte budget on the hub's wire, the one rule the live stream and
// `session.backfill` both follow, so a live copy and a backfilled copy of one event are the same.
//
// The hub closes a connection that sends a payload over its limit, and one screenshot step can be larger than that.
// What goes, in order: every picture (a `data:image/` string, anywhere in the event but a decision's card), then the largest other top-level
// fields, the text last. The fields an approval card needs (`CARD_FIELDS`) are never dropped one by one: a gate is
// answerable whole, or it becomes the stub (`omitted: "all"`) and a client says it waits on the computer. Never a card
// with some of its arguments. Slimming is on the wire only: the store, the export and the model see the whole event.

import type { MlDebugEvent } from "../contract";
import type { SessionSummary } from "./session-host";

const encoder = new TextEncoder();

/** The UTF-8 length of a value's JSON: what the hub measures, after sealing adds its own part. */
export function jsonBytes(v: unknown): number {
    return encoder.encode(JSON.stringify(v)).length;
}

/** What a client draws for an event a hub slimmed (`omitted` set), wherever the event is shown. */
export const OMITTED_NOTE = "Too large to show over the hub; open this session on the computer.";
/** What a client draws in place of approve/deny for a gate that arrived as the stub (`omitted: "all"`). */
export const GATE_ON_COMPUTER = "This approval waits on the computer";

/** Room an event leaves in a hub payload for what goes around it: the stream message's own fields, the sealed frame's
 *  nonce, tag and signature, and a backfill page's keys. Measured well under this (`tests/fit-event.test.mjs`). */
export const HUB_EVENT_ROOM = 16 * 1024;

/** The most bytes one event may take on the hub's wire, for a hub whose payload limit is `maxPayloadBytes`. The live
 *  stream and a backfill page both fit an event to this, so the two copies of one event agree. */
export function hubEventBudget(maxPayloadBytes: number): number {
    return Math.max(0, maxPayloadBytes - HUB_EVENT_ROOM);
}

/** Fields that say WHICH event this is and where it goes: kept even in the stub. `awaitingApproval` is not among them:
 *  a stub of a gate carries `approvalOnComputer` instead, so a client too old to know `omitted` reads a running step,
 *  never a gate it could approve without seeing its arguments. */
const IDENTITY_FIELDS = ["kind", "id", "ts", "save", "session", "step", "localStep", "seq", "turn", "sayId", "requestId", "pending", "tool", "approval"] as const;

/** Everything an approval card (a tool gate, or a site's start card) needs to be answered from a phone: never dropped
 *  one at a time. */
export const CARD_FIELDS: readonly string[] = [...IDENTITY_FIELDS, "awaitingApproval", "arguments", "askWhy", "usesNames", "asks", "argIssues"];

/** Fields a reader dereferences without a guard, today and in every phone app already installed: reduced to a skeleton
 *  of the same shape rather than removed. */
const SKELETONS: Record<string, (v: unknown) => unknown> = {
    request: (v) => ({ model: (v as { model?: unknown } | null)?.model ?? null, messages: [] }),
    // A site's start ask: its site's own words (`task`, `instructions`) and the tool lines quoting them are the bulk; what
    // says which ask it is, and the numbers, stay. Cut, it is answered on the computer (`approvalOnComputer`); no client
    // over a hub draws a start card's buttons at all (card-start.tsx, `answerStart`, SITE_ACCESS_SLICE3.md Q7).
    ask: (v) => {
        const a = { ...(v as Record<string, unknown>) };
        a.task = "";
        delete a.instructions;
        a.lines = [];
        return a;
    },
};

/** A chat's `request` with the person's own message still in it: the last user message, which is what a turn draws. The
 *  rest is the conversation before it, sent again with every turn. Undefined when it holds no user message. */
function requestWithWords(v: unknown): unknown {
    const messages = (v as { messages?: unknown } | null)?.messages;
    const last = Array.isArray(messages) ? messages.filter((m) => (m as { role?: unknown } | null)?.role === "user").pop() : undefined;
    return last && { ...(SKELETONS.request(v) as object), messages: [last] };
}

/** Skeletons that leave something a person decides unanswerable here: the event then says it is answered on the computer. */
const DECISION_SKELETONS = new Set(["ask"]);

/** Text a person reads: dropped only once nothing else is left to drop. */
const TEXT_FIELDS = new Set(["thought", "text", "task", "content", "error", "message"]);

/**
 * Whether an event carries something a person may answer: a tool gate (`awaitingApproval`), an inner call's ask
 * (`asks`), or a site's start ask (`ask`). Wider than what a reader calls answerable (`ownGateWaiting`,
 * `stepNeedsPerson`, `isPendingGate`, which also look at `pending`, the ask's state and what was decided), never
 * narrower: tests/hub-omitted-reduce.test.mjs fails when a reader draws buttons for an event this did not keep whole.
 */
export function carriesDecision(ev: Record<string, unknown>): boolean {
    return Boolean(ev.awaitingApproval) || (Array.isArray(ev.asks) && ev.asks.length > 0) || ev.ask !== undefined;
}

/** Whether an answer is awaited RIGHT NOW: an open gate, an inner ask still pending, or a site's start ask (whose answer
 *  travels on its own event). Narrower than `carriesDecision`: a step keeps its settled asks for as long as it runs, and
 *  its stub must not say it waits on the computer for them. The raw-event form of `stepNeedsPerson`. */
function awaitsAnswer(ev: Record<string, unknown>): boolean {
    return Boolean(ev.awaitingApproval) || (Array.isArray(ev.asks) && ev.asks.some((a) => (a as { state?: unknown } | null)?.state === "pending")) || ev.ask !== undefined;
}

const isPicture = (v: unknown): boolean => typeof v === "string" && v.startsWith("data:image/");

/** A copy with every picture taken out, and whether one was. A property that held only pictures is removed. */
function withoutPictures(v: unknown): { value: unknown; dropped: boolean; remove: boolean } {
    if (isPicture(v)) return { value: undefined, dropped: true, remove: true };
    if (Array.isArray(v)) {
        let dropped = false;
        const out: unknown[] = [];
        for (const x of v) {
            const r = withoutPictures(x);
            dropped ||= r.dropped;
            if (!r.remove) out.push(r.value);
        }
        return { value: out, dropped, remove: dropped && out.length === 0 && v.length > 0 };
    }
    if (v && typeof v === "object") {
        let dropped = false;
        const out: Record<string, unknown> = {};
        for (const [k, x] of Object.entries(v)) {
            const r = withoutPictures(x);
            dropped ||= r.dropped;
            if (!r.remove) out[k] = r.value;
        }
        return { value: dropped ? out : v, dropped, remove: false };
    }
    return { value: v, dropped: false, remove: false };
}

/**
 * `ev` as it may go over the hub in at most `maxBytes` of JSON: itself when it fits, else a copy with `omitted` naming
 * what was left out (`"images"` for every picture, a field's name for a field), or the stub (`omitted: "all"`) holding
 * only its identity. Null when even the stub is over: the caller drops the event and records it. Deterministic, so the
 * same event and budget give the same answer wherever it is asked.
 */
export function fitEvent(ev: MlDebugEvent, maxBytes: number): MlDebugEvent | null {
    if (jsonBytes(ev) <= maxBytes) return ev;
    const omitted: string[] = [];
    // A decision keeps its card's pictures: one taken out of what a person approves would have them approve something
    // other than what is shown. Its card is whole, or the whole event is the stub.
    const whole0 = ev as unknown as Record<string, unknown>;
    const decision = carriesDecision(whole0);
    const keep = new Set<string>(decision ? [...CARD_FIELDS, "ask"] : []);
    const pics = { value: {} as Record<string, unknown>, dropped: false };
    for (const [k, v] of Object.entries(whole0)) {
        if (keep.has(k)) { pics.value[k] = v; continue; }
        const r = withoutPictures(v);
        pics.dropped ||= r.dropped;
        if (!r.remove) pics.value[k] = r.value;
    }
    let out = pics.value;
    if (pics.dropped) {
        omitted.push("images");
        out = { ...out, omitted: [...omitted] };
        if (jsonBytes(out) <= maxBytes) return out as unknown as MlDebugEvent;
    } else out = { ...out };
    const card = new Set(CARD_FIELDS);
    const size = (k: string): number => jsonBytes(out[k]);
    const droppable = Object.keys(out).filter((k) => !card.has(k) && k !== "omitted" && out[k] !== undefined);
    // Largest first, then the files sent with a message (`display`), the text after everything else; ties by name, so the
    // order never depends on how keys were added.
    droppable.sort((a, b) => Number(TEXT_FIELDS.has(a)) - Number(TEXT_FIELDS.has(b)) || Number(a === "display") - Number(b === "display") || size(b) - size(a) || (a < b ? -1 : a > b ? 1 : 0));
    for (const k of droppable) {
        if (k in SKELETONS) {
            const words = k === "request" ? requestWithWords(out[k]) : undefined;
            // Kept when it fits beside what is never dropped and the files sent with it (`display`), so the words never cost those.
            const least = { ...Object.fromEntries(Object.entries(out).filter(([f]) => card.has(f) || f === "display")), request: words, omitted: [...omitted, ...droppable] };
            out[k] = words && jsonBytes(least) <= maxBytes ? words : SKELETONS[k](out[k]);
            if (DECISION_SKELETONS.has(k)) out.approvalOnComputer = true;
        } else delete out[k];
        omitted.push(k);
        out.omitted = [...omitted];
        if (jsonBytes(out) <= maxBytes) return out as unknown as MlDebugEvent;
    }
    // Only the card is left and it is still over: the stub, never a card missing part of what it asks about.
    const whole = ev as unknown as Record<string, unknown>;
    const stub: Record<string, unknown> = {};
    for (const k of IDENTITY_FIELDS) if (whole[k] !== undefined) stub[k] = whole[k];
    for (const k of Object.keys(SKELETONS)) if (whole[k] !== undefined) stub[k] = SKELETONS[k](whole[k]);
    if (awaitsAnswer(whole)) stub.approvalOnComputer = true;
    stub.omitted = "all";
    return jsonBytes(stub) <= maxBytes ? (stub as unknown as MlDebugEvent) : null;
}

/** The strings of an index row that a page or a site writes and that nothing bounds (a `data:` URL, a page's title). */
const ROW_TEXTS: readonly (readonly string[])[] = [["page", "url"], ["page", "title"], ["currentPage", "url"], ["title"], ["task"], ["model"], ["startedBy", "name"], ["lineage", "request"]];
/** Of those, the ones holding a URL: cut by `cutUrl`, never halved. */
const ROW_URLS = new Set(["page.url", "currentPage.url"]);
/** The longest a real host name can be (RFC 1035): one longer names no site, and is cut away whole. */
const MAX_HOST = 253;

/**
 * A URL too long for the hub, cut so that what is left still names the SAME site and says it was cut: an http(s) URL
 * keeps its origin (`https://host/…`), a `data:` URL its media type (`data:image/png;base64,…`), a URL whose origin is
 * opaque or not its own its scheme (`chrome-extension:…`, `blob:…`), and a host longer than a real one, or anything
 * unparseable, only "…". A reader that takes a host from it (`hostOf`, page-chip.tsx, ListScreen.tsx) gets the real host, or none.
 */
export function cutUrl(url: string): string {
    const data = /^data:([^,]{0,64}),/i.exec(url);
    if (data) return `data:${data[1]},…`;
    let u: URL;
    try { u = new URL(url); } catch { return "…"; }
    if (u.origin === "null") return /^[a-z][a-z0-9+.-]{0,31}:$/i.test(u.protocol) ? `${u.protocol}…` : "…";
    if (u.hostname.length > MAX_HOST) return "…";
    // A blob: URL's origin is the page that made it, not a site the row was on: keep only the scheme.
    return u.origin.startsWith(u.protocol) ? `${u.origin}/…` : `${u.protocol}…`;
}

/**
 * An index row as it may go over the hub in at most `maxBytes` of JSON: itself when it fits, else a copy whose longest
 * free-text strings are cut, longest first, until it fits or none is left to cut: a URL once, to what names its site
 * (`cutUrl`), any other text in half, ending in "…", down to 16 characters. Never a field removed: every client, old ones
 * included, reads the same shape. May still be over `maxBytes` when its fixed fields are. On the wire only: the row
 * held is never changed.
 */
export function fitSummary(row: SessionSummary, maxBytes: number): SessionSummary {
    const r = row as unknown as Record<string, unknown>;
    const read = (o: Record<string, unknown>, path: readonly string[]): unknown => (path.length === 2 ? (o[path[0]] as Record<string, unknown> | undefined)?.[path[1]] : o[path[0]]);
    // A string longer than the budget in characters is over it in bytes too: cut it without measuring the whole row.
    const short = (o: Record<string, unknown>): boolean => ROW_TEXTS.every((p) => { const v = read(o, p); return typeof v !== "string" || v.length <= maxBytes; });
    if (short(r) && jsonBytes(row) <= maxBytes) return row;
    const out: Record<string, unknown> = { ...r };
    for (const k of new Set(ROW_TEXTS.filter((p) => p.length === 2).map((p) => p[0]))) {
        const v = out[k];
        if (v && typeof v === "object") out[k] = { ...(v as Record<string, unknown>) };
    }
    const write = (path: readonly string[], v: string): void => {
        if (path.length === 2) (out[path[0]] as Record<string, unknown>)[path[1]] = v;
        else out[path[0]] = v;
    };
    const cut = new Set<string>();
    for (;;) {
        let longest: { path: readonly string[]; len: number } | null = null;
        for (const path of ROW_TEXTS) {
            if (cut.has(path.join("."))) continue;
            const v = read(out, path);
            if (typeof v === "string" && v.length > 16 && (!longest || v.length > longest.len)) longest = { path, len: v.length };
        }
        if (!longest) break;
        const key = longest.path.join(".");
        const v = read(out, longest.path) as string;
        if (ROW_URLS.has(key)) { write(longest.path, cutUrl(v)); cut.add(key); }   // once: what is left is the site
        else {
            // Never end on half of an astral character (an emoji): a lone surrogate is not text.
            let half = v.slice(0, Math.floor(v.length / 2));
            const last = half.charCodeAt(half.length - 1);
            if (last >= 0xd800 && last <= 0xdbff) half = half.slice(0, -1);
            write(longest.path, `${half}…`);
        }
        if (short(out) && jsonBytes(out) <= maxBytes) break;
    }
    return out as unknown as SessionSummary;
}
