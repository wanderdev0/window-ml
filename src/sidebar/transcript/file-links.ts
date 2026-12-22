// file-links.ts — which file of its own session a `[label](/files/…)` in the model's own reply names, and the click that opens the files panel at it (docs/spec/LINKS.md, slice 4a).
//
// NAMES ONLY for now: every function answers as if no such link existed, so the red-team rows can be written first.

import type { MsgLinker } from "./msg-links";

/** The longest target a file link may have, in UTF-16 code units (`length`) of the whole target as written, before decoding; a longer one stays the text it was written as. */
export const FILE_LINK_MAX = 4096;

/** What a file link names: `path` under `/files/` (`agent/report.csv`), as the files panel takes it, and `tip`, the decoded path that opens (`/files/agent/report.csv`). */
export interface FileLinkTarget { path: string; tip: string }

/**
 * The file a link's target names, or null when it is not the form and stays text. Pure: it reads the target alone, and
 * asks nothing about whether the file exists.
 * @param target what stands between the parentheses, as the model wrote it
 */
export function parseFileLink(target: string): FileLinkTarget | null {
    void target;
    return null;
}

/** The `markdown()` option that draws a file link as a button (`button.md-link.md-file`, its path in `data-file`): absent without a linker or where this surface can open no files panel. */
export function fileOpt(l?: MsgLinker): ((target: string) => FileLinkTarget | null) | undefined {
    void l;
    return undefined;
}

/**
 * Open the files panel of the message's own session at the file a `button.md-file` names, for a click in a view drawn
 * from `markdown()`'s HTML. The path is parsed again from the button's own attribute.
 * @param e the click
 * @param l the message that holds the link
 * @returns whether the click was on a file link
 */
export function onFileLinkClick(e: Event, l?: MsgLinker): boolean {
    void e; void l;
    return false;
}
