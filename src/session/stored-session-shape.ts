// stored-session-shape.ts — the chat record a page's SAVE_SESSION may store: its own fields, each checked, nothing else.

import type { NeutralMessage, StoredSession, ToolCall } from "../contract";
import { samplingIssue } from "../contract/contract-chat";

/** The roles a stored message may have (contract-chat.ts `Role`). */
const ROLES: ReadonlySet<string> = new Set(["system", "user", "assistant", "tool"]);

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** An image as `ml.chat` sends it: a `data:` URL, or the null a failed blob read resolves with. */
const imageSent = (v: unknown): boolean => v === null || (typeof v === "string" && v.startsWith("data:"));
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * One stored message, rebuilt from the neutral message's own keys; any other key is dropped.
 * @param m the message as the page sent it
 * @returns the message, or the kind of field that does not check (never the value)
 */
function storedMessage(m: unknown): { message: NeutralMessage } | { refused: string } {
    if (!plain(m)) return { refused: "MESSAGE" };
    if (typeof m.role !== "string" || !ROLES.has(m.role)) return { refused: "role" };
    if (m.content !== null && typeof m.content !== "string") return { refused: "content" };
    const out: NeutralMessage = { role: m.role as NeutralMessage["role"], content: m.content };
    if (m.images !== undefined) {
        // What the wire sends, stored as sent (no type or size check: the send path has none, so the record and the turn
        // agree). The sender (ml-vision.ts `_imageToDataUrl`) yields a `data:` URL, or null where reading a blob failed.
        if (!Array.isArray(m.images) || !m.images.every(imageSent)) return { refused: "images" };
        out.images = m.images as string[];
    }
    if (m.tool_calls !== undefined) {
        if (!Array.isArray(m.tool_calls)) return { refused: "tool calls" };
        const calls: ToolCall[] = [];
        for (const c of m.tool_calls) {
            if (!plain(c) || typeof c.id !== "string" || typeof c.name !== "string" || !(typeof c.arguments === "string" || plain(c.arguments))) return { refused: "tool calls" };
            calls.push({ id: c.id, name: c.name, arguments: c.arguments as ToolCall["arguments"] });
        }
        out.tool_calls = calls;
    }
    if (m.tool_call_id !== undefined) {
        if (typeof m.tool_call_id !== "string") return { refused: "tool call id" };
        out.tool_call_id = m.tool_call_id;
    }
    if (m.reasoning !== undefined) {
        if (typeof m.reasoning !== "string") return { refused: "reasoning" };
        out.reasoning = m.reasoning;
    }
    if (m.sources !== undefined) {
        if (!Array.isArray(m.sources)) return { refused: "sources" };
        out.sources = m.sources;
    }
    return { message: out };
}

/**
 * The record a SAVE_SESSION message may store: the fields a page's `{ save: true }` chat sends (ml-chat.ts), each
 * checked, and nothing else. The keys only the worker's own chats write (`files`, `scrubbedFrom`, `toolSeq`) are never
 * taken from a message. An option the page left out stays out; a wrong-typed one is stored as null (`save` as true); a malformed message
 * refuses the whole save.
 * @param hash the hash the message named, already checked against HASH_RE
 * @param session the session as the page sent it
 * @returns the record to store, or the refusal (naming the kind of field, never its value)
 */
export function storedSessionOf(hash: string, session: unknown): { session: StoredSession } | { refused: string } {
    if (!plain(session)) return { refused: "Refused: a saved session must be an object." };
    if (!Array.isArray(session.messages)) return { refused: "Refused: a saved session's messages must be a list." };
    const messages: NeutralMessage[] = [];
    for (const m of session.messages) {
        const r = storedMessage(m);
        if ("refused" in r) return { refused: r.refused === "MESSAGE" ? "Refused: a saved message must be an object." : `Refused: a saved message has an invalid ${r.refused}.` };
        messages.push(r.message);
    }
    const out: Record<string, unknown> = { hash, messages };
    // A field the page left out stays out, as it always read back; one it sent with the wrong type is stored as null.
    const option: Record<string, (v: unknown) => unknown> = {
        model: (v) => (typeof v === "string" ? v : null),
        extend: (v) => (plain(v) ? v : null),
        numCtx: num,
        numGpu: num,
        think: (v) => (typeof v === "boolean" ? v : null),
        schema: (v) => (plain(v) ? v : null),
        toolIds: (v) => (Array.isArray(v) && v.every((t) => typeof t === "string") ? v : null),
        maxTokens: num,
        sampling: (v) => (plain(v) && samplingIssue(v) === null ? v : null),
        save: (v) => (typeof v === "boolean" ? v : true),
    };
    for (const [k, check] of Object.entries(option)) if (session[k] !== undefined) out[k] = check(session[k]);
    return { session: out as unknown as StoredSession };
}
