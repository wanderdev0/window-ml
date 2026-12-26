// file-links.ts — which file of its own session a `[label](/files/…)` in the model's own reply names, and the click that opens the files panel at it (docs/spec/LINKS.md, slice 4a).
//
// The model wrote both the label and the target. A target names a file of the message's own session or it is not the
// form; drawing asks nothing about the file; and a click only opens the files panel at it, as opening its row does.

import type { MsgLinker } from "./msg-links";
import { services } from "../services";
import { INVISIBLE } from "../../agent/security";
import { cursorTipPlain } from "../ui-kit";
import { askFileOpen, fileGoToHere, requestFileGoTo, type FileOpenResult } from "./file-goto";

/** The longest target a file link may have, in UTF-16 code units (`length`) of the whole target as written, before decoding; a longer one stays the text it was written as. */
export const FILE_LINK_MAX = 4096;

/** What a file link names: `path` under `/files/` (`agent/report.csv`), as the files panel takes it, and `tip`, the decoded path that opens (`/files/agent/report.csv`). */
export interface FileLinkTarget { path: string; tip: string }

const ROOT = "/files/";
/** A backslash, a `/`, a control character (C0, DEL, C1) or a line or paragraph separator: none may stand in a decoded segment. */
const REFUSED = /[\\/\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** Whether a decoded segment is a name a link may hold: what it looks like in the tip is what it is. */
const nameOk = (s: string): boolean =>
    s !== "" && s !== "." && s !== ".." && s.trim() === s && !REFUSED.test(s) && s.search(INVISIBLE) < 0;

/** The target its decoded segments name, or null when they are not a file under one of the two folders. */
function targetOf(segs: readonly string[]): FileLinkTarget | null {
    if (segs.length < 2 || (segs[0] !== "agent" && segs[0] !== "attached") || !segs.every(nameOk)) return null;
    const path = segs.join("/");
    return { path, tip: ROOT + path };
}

/**
 * The file a link's target names, or null when it is not the form and stays text. Pure: it reads the target alone, and
 * asks nothing about whether the file exists.
 * @param target what stands between the parentheses, as the model wrote it
 */
export function parseFileLink(target: string): FileLinkTarget | null {
    if (target.length > FILE_LINK_MAX || !/^\/files\/(?:agent|attached)\//.test(target) || /[\s()]/.test(target)) return null;
    // Split first, decode after: an escape can put a `/` inside a segment (refused), and never make a separator.
    try { return targetOf(target.slice(ROOT.length).split("/").map(decodeURIComponent)); }
    catch { return null; }   // a malformed escape
}

/** What opens the files panel at a file from this surface: the chat page's own panel, else the service that opens the chat page at it; null where neither is. */
const opener = (): ((hash: string, path: string) => Promise<FileOpenResult> | void) | null =>
    fileGoToHere.value ? requestFileGoTo : services().openChatAtFile ?? null;

/**
 * The `markdown()` option that draws a file link with the button role (`span.md-link.md-file`, its path in `data-file`): the
 * file, "label" where the target is the form but this surface can open no files panel, or null for a target that stays
 * text. Absent without a linker, so a surface that passes none draws every target as the text it was written as.
 */
export function fileOpt(l?: MsgLinker): ((target: string) => FileLinkTarget | "label" | null) | undefined {
    if (!l) return undefined;
    return (target) => { const f = parseFileLink(target); return f && !opener() ? "label" : f; };
}

/**
 * Say at the clicked link why its file did not open: the cursor tip, raised by code, since the link is drawn from HTML
 * and has no handlers. Gone when the pointer leaves the link or at the next press.
 */
function sayAt(link: Element, at: { clientX?: number; clientY?: number }, why: string): void {
    const box = link.getBoundingClientRect();
    const tip = cursorTipPlain(why);
    tip.onPointerMove({ currentTarget: link, clientX: at.clientX || box.left, clientY: at.clientY || box.bottom } as unknown as PointerEvent);
    link.addEventListener("pointerleave", tip.onPointerLeave, { once: true });
    window.addEventListener("pointerdown", tip.onPointerLeave, { once: true, capture: true });
}

/**
 * Open the files panel of the message's own session at the file a `span.md-file` names, for a click in a view drawn
 * from `markdown()`'s HTML. The path is checked again from the link's own attribute, which holds it decoded.
 * @param e the click
 * @param l the message that holds the link
 * @returns whether the click was on a file link this surface opened
 */
export function onFileLinkClick(e: Event, l?: MsgLinker): boolean {
    const link = (e.target as Element | null)?.closest?.("span.md-file");
    const written = l && link?.getAttribute("data-file");
    const f = written ? targetOf(written.split("/")) : null, open = f && opener();
    if (!l || !f || !open) return false;
    e.preventDefault();
    askFileOpen(open, l.key.slice(l.key.lastIndexOf(":") + 1), f.path, (why) => sayAt(link!, e as MouseEvent, why));
    return true;
}
