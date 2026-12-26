// tool-answer.ts — what a tool's return value reads as, the same text on every route a tool is called by.

import type { ToolResult } from "../contract/contract-agent";

/** What a call reads as when the tool's `run` returned nothing. */
export const NO_VALUE = "The tool ran and returned no value.";

/** What a call reads as when the tool's `run` returned something neither text nor JSON can carry. */
export const NOT_WRITABLE = "The tool ran. It returned no value that can be written as text or JSON.";

/**
 * The text `content` of a returned `{ content, … }`, which is the whole answer whatever else the object holds.
 * `content` is read once.
 * @param raw what the tool's `run` returned
 * @returns the text, or undefined when the value has none (a `content` that throws when read included)
 */
export function textContent(raw: unknown): string | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    try {
        const content = (raw as Partial<ToolResult>).content as unknown;
        return typeof content === "string" ? content : undefined;
    } catch { return undefined; }
}

/** Whether an object is a plain one (`{}`, or one with no prototype), of this realm or another. */
function isPlain(o: object): boolean {
    const proto = Object.getPrototypeOf(o) as object | null;
    return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * A returned value with no text `content`, as the text the caller reads: text as it is, a number, boolean, null, BigInt
 * or Error as `String` writes it, any other object as compact JSON. It never throws, and serialises a value once.
 *
 * In a page's own world `JSON.stringify` is the page's, so its result counts only when it is a string.
 * @param raw what the tool's `run` returned
 * @returns the text, {@link NO_VALUE} or {@link NOT_WRITABLE}
 */
export function valueText(raw: unknown): string {
    if (raw === undefined) return NO_VALUE;
    if (typeof raw === "string") return raw;
    if (raw === null || typeof raw === "number" || typeof raw === "boolean" || typeof raw === "bigint") return String(raw);
    if (typeof raw !== "object") return NOT_WRITABLE;
    try {
        // An Error's JSON is `{}`; its text already says what went wrong.
        const text: unknown = raw instanceof Error || Object.prototype.toString.call(raw) === "[object Error]" ? String(raw) : JSON.stringify(raw);
        if (typeof text !== "string") return NOT_WRITABLE;
        // `{}` for a Map, a Set or a page element says "empty" of a value that JSON cannot see into.
        return text === "{}" && !isPlain(raw) ? NOT_WRITABLE : text;
    } catch { return NOT_WRITABLE; }
}
