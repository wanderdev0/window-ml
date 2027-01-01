// fetch-credentials.ts — how `ml.fetch` and the `fetch_url` tool read their `credentials` option.

/**
 * Whether a `credentials` value asks for a fetch as the person, with their cookies. A value that is refused
 * (`credentialsRefusal`) reads as yes, so a gate that meets one takes the stricter side.
 * @param v the option as given
 */
export const asPerson = (v: unknown): boolean => !(v === undefined || v === null || v === false || v === "omit");

/**
 * The refusal for a `credentials` value that is none of the accepted ones, or null when it is one.
 * @param v the option as given
 */
export function credentialsRefusal(v: unknown): string | null {
    if (!asPerson(v) || v === true || v === "include") return null;
    const got = typeof v === "string" && v.length <= 40 ? JSON.stringify(v) : Array.isArray(v) ? "an array" : typeof v === "object" ? "an object" : `a ${typeof v}`;
    return `credentials must be true or "include" (fetch as the user, with their cookies), or false, "omit" or absent (no cookies). Got ${got}, so nothing was fetched.`;
}
