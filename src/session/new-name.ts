// new-name.ts — the characters a NEW file or folder name under `/files/agent/` may not hold, for every caller that sets one (docs/spec/FILE_MANAGE.md, "A new name").

/**
 * The refused characters, as inclusive ranges of code points: the C0 controls, DEL and the C1 controls, the line and
 * paragraph separators, and the direction embeddings, overrides and isolates. A name holding one can be drawn as another
 * name, or as two lines. Left out on purpose, since scripts and emoji need them: the zero-width joiner and non-joiner,
 * U+200E and U+200F, and the variation selectors.
 */
export const NEW_NAME_REFUSED: readonly (readonly [number, number])[] = [
    [0x00, 0x1F], [0x7F, 0x9F], [0x2028, 0x2029], [0x202A, 0x202E], [0x2066, 0x2069],
];

/** What a refused new name reads as, for the model and the person alike: fixed text, never the name. */
export const NEW_NAME_SENTENCE = "a new file or folder name cannot hold a control character, a line separator or a text-direction character";

/** Does `name` hold a character no new name may ({@link NEW_NAME_REFUSED}). */
export function holdsRefusedChar(name: string): boolean {
    for (const c of name) { const n = c.codePointAt(0)!; if (NEW_NAME_REFUSED.some(([a, b]) => n >= a && n <= b)) return true; }
    return false;
}
