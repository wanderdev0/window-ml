// no-renderers.ts — what the popup's bundle has in place of KaTeX, highlight.js, js-beautify and acorn (build.mjs): nothing it draws is maths or code, and `sidebar/format.ts` shows the text as it is when a renderer throws.

/** Every renderer's answer: there is none here, so the caller falls back to the escaped text. */
const none = (): never => { throw new Error("not in the popup's bundle"); };

/** The default export of the first three: the parts of KaTeX and highlight.js that `format.ts` calls. */
export default { registerLanguage: (): void => {}, getLanguage: (): undefined => undefined, highlight: none, highlightAuto: none, renderToString: none };

/** js-beautify's one function: the code as it was. */
export const js_beautify = (code: string): string => code;

/** What pointer-macro.ts makes of acorn when it loads; no script is read here. */
export const Parser = { extend: (): unknown => Parser, parse: none };
/** acorn's token kinds: none, since no script is read here. */
export const tokTypes: Record<string, undefined> = {};   // state: fixed
