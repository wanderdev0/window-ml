// py-error-hints.ts — the sentence of ours that follows Python's own error text when the cell shows what went wrong.

/** After a cell that wrote an `ml.view.compile` template as an f-string: Python read the template's braces before our call ran. */
export const VIEW_FSTRING_HINT = " If this is an ml.view.compile template: in an f-string Python reads { } as its own. Write the template as a plain string, without the f.";

/**
 * A failed cell's error text with our hint after it, or unchanged. Only a SyntaxError or a NameError, in a cell whose source
 * names `ml.view.compile` and holds an f-string, gets one. A guess from the text: it changes what the model reads and nothing else.
 * @param error Python's error text, a traceback ending in the error's own line
 * @param source the cell as written
 * @returns the text the model reads
 */
export function withErrorHint(error: string, source: string): string {
    const said = error.trimEnd();
    const kind = /(?:^|\n)(?:SyntaxError|NameError): [^\n]*$/.test(said);
    return kind && /\bml\s*\.\s*view\s*\.\s*compile\b/.test(source) && /(?<![\w])(?:[fF][rR]?|[rR][fF])["']/.test(source) ? said + VIEW_FSTRING_HINT : error;
}
