// files-history.ts — the Files panel's back and forward: a browser-style history over the folder the panel is in.

/** The folders the panel has been in: `back` oldest first, the folder it is in now (`at`), and `forward` nearest first. */
export interface FolderHistory { readonly back: readonly string[]; readonly at: string; readonly forward: readonly string[] }

/** A history that has only been in `at` (the root, by default). */
export const startHistory = (at = ""): FolderHistory => ({ back: [], at, forward: [] });

/** Go to a folder as a new navigation: it joins the back list and the forward entries are dropped; the folder it is already in changes nothing. */
export const visit = (h: FolderHistory, to: string): FolderHistory =>
    to === h.at ? h : { back: [...h.back, h.at], at: to, forward: [] };

/** Make `to` the current folder without a history step (the folder was gone and the view fell back), so Back never lands on it again. */
export const replaceAt = (h: FolderHistory, to: string): FolderHistory => (to === h.at ? h : { ...h, at: to });

/** Back one folder: the previous one becomes current and the one left is the next forward; nothing to go back to changes nothing. */
export const goBack = (h: FolderHistory): FolderHistory =>
    h.back.length === 0 ? h : { back: h.back.slice(0, -1), at: h.back[h.back.length - 1]!, forward: [h.at, ...h.forward] };

/** Forward one folder, undoing a Back; nothing ahead changes nothing. */
export const goForward = (h: FolderHistory): FolderHistory =>
    h.forward.length === 0 ? h : { back: [...h.back, h.at], at: h.forward[0]!, forward: h.forward.slice(1) };
