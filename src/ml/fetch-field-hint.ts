// fetch-field-hint.ts — the sentence added to a script's error when it calls a field of an ml.fetch result as a method.

/** The fields of an `ml.fetch` result that a script used to the page's own `fetch` calls as methods. */
export type FetchField = "text" | "json" | "markdown";

/** JavaScript only: when a field reads `undefined`, so the retry does not take that for a second fault. In Python a missing
 *  field raises its own error. */
const ABSENT: Partial<Record<FetchField, string>> = {
    json: " It is undefined when the body is not JSON or was cut short.",
    markdown: " It is undefined when there is no Markdown form.",
};

/**
 * What a model is told after it called a field of an `ml.fetch` result: read it, without the parentheses. The same
 * words for JavaScript and Python, so both languages import this one.
 * @param field the field that was called
 * @returns the sentence, starting with a space, with nothing about a field that is missing
 */
export function fetchFieldSentence(field: FetchField): string {
    return ` If this is an ml.fetch result, ${field} is already the value, not a method: read it without the parentheses.`;
}

/**
 * The sentence for a failed JavaScript script, or "" when it does not apply. A pure function of the two texts: the script's
 * objects are never looked at, which is why the sentence says "if".
 * @param msg the error's own text, with no console lines in it
 * @param js the script as the model wrote it
 * @returns {@link fetchFieldSentence}, and for `json` and `markdown` when the field is undefined, if the error says the
 *  field is not a function and the script calls `ml.fetch`
 */
export function fetchFieldHint(msg: string, js: string): string {
    const field = /\b(text|json|markdown) is not a function/.exec(msg)?.[1] as FetchField | undefined;
    return field && /\bml\s*\.\s*fetch\s*\(/.test(js) ? fetchFieldSentence(field) + (ABSENT[field] ?? "") : "";
}
