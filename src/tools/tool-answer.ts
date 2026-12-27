// tool-answer.ts — what a tool's return value reads as, the same text on every route a tool is called by.

import type { ToolResult } from "../contract/contract-agent";

/** What a call reads as when the tool's `run` returned nothing. */
export const NO_VALUE = "The tool ran and returned no value.";

/** What a call reads as when the tool's `run` returned something neither text nor JSON can carry. */
export const NOT_WRITABLE = "The tool ran. It returned no value that can be written as text or JSON.";

/** What the model reads when a tool it called answered with an empty string. Code that called the tool gets the string itself. */
export const EMPTY_TEXT = "The tool ran and returned empty text.";

/** Whether an object is a plain one (`{}`, or one with no prototype), of this realm or another. */
function isPlain(o: object): boolean {
    const proto = Object.getPrototypeOf(o) as object | null;
    return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * What JSON writes of an object whose `content` was already read: the same object, answering `content` with that value,
 * so a getter there runs once.
 */
function withContent(raw: object, content: unknown): object {
    return new Proxy(raw, { get: (target, key) => key === "content" ? content : Reflect.get(target, key) as unknown });
}

/**
 * A tool's return value as the text its caller reads: text as it is, the text `content` of a returned `{ content, … }`
 * whatever else the object holds, a number, boolean, null, BigInt or Error as `String` writes it, any other object as
 * compact JSON, or as its own text when JSON sees nothing in it. It never throws, serialises a value once and reads each of its properties once.
 *
 * In a page's own world `JSON.stringify` is the page's, so its result counts only when it is a string.
 * @param raw what the tool's `run` returned
 * @returns the text ({@link NO_VALUE} or {@link NOT_WRITABLE} when the value has none), and whether it was the value's `content`
 */
export function answerText(raw: unknown): { text: string; fromContent: boolean } {
    const plain = (text: string) => ({ text, fromContent: false });
    if (raw === undefined) return plain(NO_VALUE);
    if (typeof raw === "string") return plain(raw);
    if (raw === null || typeof raw === "number" || typeof raw === "boolean" || typeof raw === "bigint") return plain(String(raw));
    if (typeof raw !== "object") return plain(NOT_WRITABLE);
    try {
        const has = "content" in raw;
        const content: unknown = has ? (raw as Partial<ToolResult>).content : undefined;
        if (typeof content === "string") return { text: content, fromContent: true };
        // An Error's JSON is `{}`; its text already says what went wrong.
        const text: unknown = raw instanceof Error || Object.prototype.toString.call(raw) === "[object Error]" ? String(raw) : JSON.stringify(has ? withContent(raw, content) : raw);
        if (typeof text !== "string") return plain(NOT_WRITABLE);
        if (text !== "{}" || isPlain(raw)) return plain(text);
        // JSON cannot see into it: `{}` would say "empty". Its own text answers when it has one (a Selection, a RegExp).
        const own: unknown = (raw as { toString(): unknown }).toString();
        return plain(typeof own !== "string" || !own || own.startsWith("[object ") ? NOT_WRITABLE : own);
    } catch { return plain(NOT_WRITABLE); }
}
