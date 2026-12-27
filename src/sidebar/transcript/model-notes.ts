// model-notes.ts — the sentences the worker appends to a tool's result for the MODEL, which a person reading the same output has no use for.

/** The result text without the notes written to the model alone: why an exec ran in an isolated world and that its
 *  unquoted JSX template was read as a string (`sw-isolated-exec.ts`), how long `ml.sh` waited for the person
 *  (`sw-run-host.ts`) and which `ml.view.compile` calls failed unread (`unreadErrorsNote`, `sw-view-compile.ts`). An
 *  output embedded in an answer shows this; the step's own raw view keeps the full text, which is what the model saw.
 *  Each note is one parenthesised line at the start of its own line, matched by its opening words, so a result that
 *  merely mentions them mid-line is left alone. */
export function withoutModelNotes(result: string): string {
    return result
        .replace(/\n*^\(Ran in an isolated world because[^\n]*\)[ \t]*$/gm, "")
        .replace(/\n*^\(ml\.sh waited \d+ s for the person to approve\.\)[ \t]*$/gm, "")
        .replace(/\n*^\((?:An|\d+) ml\.view\.compile calls? in this (?:exec|cell) did not compile and made no view[^\n]*\)[ \t]*$/gm, "")
        .replace(/\n*^\(ml\.view\.compile: the unquoted JSX template was read as a string\.[^\n]*\)[ \t]*$/gm, "")
        .replace(/\s+$/, "");
}
