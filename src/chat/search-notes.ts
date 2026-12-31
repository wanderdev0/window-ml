// search-notes.ts — what a session search says about the devices it did not hear from, in the chat page's words and the phone app's.

/** A device a search never asked: offline, or one whose sessions this device may not read. */
export interface LeftOut { name: string; offline: boolean }

/** One line about devices left out: the words before their names, the names, and the words after. */
export interface LeftOutLine { before: string; names: string[]; after: string }

/** What follows the name of a device that was asked and could not answer. */
export const COULD_NOT_ANSWER = "could not answer, so its older sessions are missing here.";

/** Shown instead of "nothing matches" when a device that was asked did not answer. */
export const NO_MATCHES_ANSWERED = "No matches on the devices that answered.";

/** What stands before the `i`th of `n` names in one line. */
export const nameGap = (i: number, n: number): string => (i === 0 ? "" : i === n - 1 ? " and " : ", ");

/** The lines for the devices left out: one for the offline ones and one for those this device may not read, each naming all of its devices. */
export function leftOutLines(devices: readonly LeftOut[]): LeftOutLine[] {
    const off = devices.filter((d) => d.offline).map((d) => d.name), barred = devices.filter((d) => !d.offline).map((d) => d.name);
    const lines: LeftOutLine[] = [];
    if (off.length) lines.push({ before: "", names: off, after: off.length > 1 ? " are offline, so their older sessions are missing here." : " is offline, so its older sessions are missing here." });
    if (barred.length) lines.push({ before: "This device isn't allowed to read the sessions on ", names: barred, after: ", so they are missing here." });
    return lines;
}

/** A line as one string, for a surface that draws no markup around the names. */
export const lineText = (l: LeftOutLine): string => l.before + l.names.map((n, i) => nameGap(i, l.names.length) + n).join("") + l.after;
