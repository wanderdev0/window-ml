// file-goto.ts — the one-shot "go to" signal: a step's edits row asks the chat page's files panel to open at a file.

import { signal } from "@preact/signals";

/** One request to open the files panel at a file: the session's hash (the part of a session key after its last `:`), the
 *  entry path as the edits row shows it (session-relative, under /files/), and a counter so asking for the same file twice is two requests. */
export interface FileGoTo { hash: string; path: string; n: number }

/** The pending request, or null: set by an edits row, taken by the files panel of the same session. */
export const fileGoTo = signal<FileGoTo | null>(null);   // state: ui (one-shot: set by the edits row, taken by the files panel)

/** True while a surface that answers {@link fileGoTo} is mounted (the chat page): an edits row offers the gesture only then. */
export const fileGoToHere = signal(false);   // state: ui (true while a surface that answers the signal is mounted: the chat page)

/** True while the gesture's modifier key (Cmd on macOS, Ctrl elsewhere) is held, so a name can be drawn as a link. */
export const modHeld = signal(false);   // state: ui (the modifier key is down; written by the window listeners watchModifier installs)

let n = 0;   // state: plumbing (the counter that makes two requests for one file two requests)
let watching = false;   // state: plumbing (the modifier listeners are installed once)

/** A session's hash from its key or from the hash itself: the part after the last `:` (the transcript is handed either). */
const hashOf = (key: string): string => key.slice(key.lastIndexOf(":") + 1);

/** Ask the files panel of session `hash` (or its `runtime:hash` key) to open at `path`. */
export function requestFileGoTo(hash: string, path: string): void {
    fileGoTo.value = { hash: hashOf(hash), path, n: ++n };
}

/** Take the pending request when it is for session `hash` (or its key; clearing it); any other request stays for its own panel. */
export function takeFileGoTo(hash: string): FileGoTo | null {
    const r = fileGoTo.peek();
    if (!r || r.hash !== hashOf(hash)) return null;
    fileGoTo.value = null;
    return r;
}

/** What opening the chat page at a file answered: `refused` when the worker said it will not, false when the open failed some other way. */
export type FileOpenResult = { ok: true } | { ok: false; refused: boolean };

/** What a person reads where the worker refused to open a file: it lists no such session. */
export const FILE_OPEN_REFUSED = "This file can't be opened: its session was not saved, or it was deleted.";
/** What a person reads where the open failed any other way: no answer, or another error. */
export const FILE_OPEN_FAILED = "This file can't be opened right now. Try again.";

/**
 * Ask for a file to be opened, and when it was not, hand `say` the sentence for why. An opener that answers nothing
 * (the chat page's own panel) says nothing.
 * @param open what opens it
 * @param say called once, with {@link FILE_OPEN_REFUSED} or {@link FILE_OPEN_FAILED}
 */
export function askFileOpen(open: (hash: string, path: string) => Promise<FileOpenResult> | void, hash: string, path: string, say: (sentence: string) => void): void {
    void Promise.resolve(open(hash, path)).then(
        (r) => { if (r?.ok === false) say(r.refused ? FILE_OPEN_REFUSED : FILE_OPEN_FAILED); },
        () => say(FILE_OPEN_FAILED));
}

/** Whether this is macOS, where the gesture's modifier is Cmd; elsewhere it is Ctrl. */
export function isMacPlatform(): boolean {
    if (typeof navigator === "undefined") return false;
    const n = navigator as Navigator & { userAgentData?: { platform?: string } };
    return /Mac/i.test(n.userAgentData?.platform || n.platform || "");
}

/** Whether a mouse or key event carries the gesture's modifier (Cmd on macOS, Ctrl elsewhere). */
export const hasGoToModifier = (e: { metaKey: boolean; ctrlKey: boolean }): boolean => (isMacPlatform() ? e.metaKey : e.ctrlKey);

/** Keep {@link modHeld} current from the window's key events; installed once, and only where the gesture exists. */
export function watchModifier(): void {
    if (watching || typeof window === "undefined") return;
    watching = true;
    const set = (e: KeyboardEvent) => { modHeld.value = hasGoToModifier(e); };
    window.addEventListener("keydown", set);
    window.addEventListener("keyup", set);
    window.addEventListener("blur", () => { modHeld.value = false; });
}
