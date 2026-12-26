// files-rows.tsx — what every way of drawing the files panel shares about a ROW: the path join, the folder and lock icons, the
// annotation marks (`RowNotes`), the label a row shows, and which entry a row stands for (`rowOf`).
//
// The tree (files-panel.tsx), the list and the grid (files-views.tsx) draw the same entries; the things that must not
// differ between them (a one-file handle folder drawn as its file, the stored path a menu acts on, the marks) are here.

import type { FileListEntry } from "../session/session-host";
import { IconEyeOff, IconEye } from "../sidebar/icons";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import { visibleControlsLine } from "../agent/security";
import type { DirState } from "./files-panel";

/** A path joined to a name in it; `""` is the session's root. */
export const join = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);

/** A folder: the outline of a tab-topped folder, in the family of the other 16-box strokes. */
export const IconFolder = () => (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true">
        <path d="M1.8 3.8h4l1.4 1.6h7v7.4H1.8z" />
    </svg>
);

/** A folder with an arrow into it: move to. */
export const IconFolderMove = () => (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M1.8 3.8h4l1.4 1.6h7v7.4H1.8z M5.5 9.1h5 M8.6 7.2l1.9 1.9-1.9 1.9" />
    </svg>
);

/**
 * What a row wears beyond its entry, decided by the panel: the field that replaces its name while it is renamed, whether
 * it can be dragged, and, for a folder that takes a drop, its path and whether a drag is over it.
 */
export interface RowExtra { field?: import("preact").ComponentChildren; drag?: boolean; drop?: string; over?: boolean }

/** What says what a row wears, by its selection key. */
export type RowExtras = (key: string, entry: FileListEntry) => RowExtra;

/** The attributes of a row for its extras. */
export const dragProps = (x: RowExtra | undefined) => ({ ...(x?.drag ? { draggable: true } : {}), ...(x?.drop != null ? { "data-drop": x.drop } : {}) });

/** A padlock: the entry cannot be written to. */
const IconLock = () => (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true">
        <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
);

/**
 * What is particular to window.ml about a row, as icons after the name: hidden from the model, read-only, and the name
 * the model sees where it differs from the one shown. Each carries the panel's tip and an accessible name, so no mark
 * rests on colour alone. A row with none of them is a row of any file browser. Read-only is marked where it starts, on
 * the folder, never again on each row inside it, so a read-only folder of a hundred files carries one mark.
 *
 * @group chat
 * @gallery hidden {"entry": {"name": "keys.env", "kind": "file", "size": 96, "mtimeMs": 1795100000000, "hidden": true, "readonly": false}}
 * @gallery model sees {"entry": {"name": "upload-1.txt", "realName": "quarterly report.txt", "kind": "file", "size": 880, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}}
 * @gallery read-only {"entry": {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}}
 */
export function RowNotes({ entry, parentReadonly = false }: { entry: FileListEntry; parentReadonly?: boolean }) {
    const sees = entry.realName != null && entry.realName !== "" ? visibleControlsLine(entry.name) : null;
    // `realName` is what the row shows; the masked `name` is what the model sees it as.
    return (
        <span class="fp-notes">
            {entry.hidden ? <span class="fp-note fp-hidden" role="img" aria-label="Hidden" {...cursorTipPlain(GO_TO_SENTENCE.hidden)}><IconEyeOff /></span> : null}
            {sees != null ? <span class="fp-note fp-sees" role="img" aria-label={`The model sees this as ${sees}`} {...cursorTipPlain(`The model sees this as ${sees}`)}><IconEye /></span> : null}
            {entry.readonly && !parentReadonly ? <span class="fp-note fp-ro" role="img" aria-label="Read-only" {...cursorTipOn("Read-only")}><IconLock /></span> : null}
        </span>
    );
}

/** The breadcrumb root's label for a mount: the shelf is "Files", a folder on disk is called by its name. */
export const mountLabel = (mount?: string): string => (mount ? mount : "Files");

/** The name a row shows: the stored name when the entry has one, else the shown name. */
export const rowLabel = (e: FileListEntry): string => (e.realName != null && e.realName !== "" ? e.realName : e.name);

/** A shown path written with the names its rows show, for a person to edit: a segment no open listing holds stays as it is. */
export function labelPath(dirs: ReadonlyMap<string, DirState>, path: string): string {
    const segs = path.split("/").filter(Boolean);
    return segs.map((s, i) => {
        const e = dirs.get(segs.slice(0, i).join("/"))?.entries.find((x) => x.name === s);
        return e ? rowLabel(e) : s;
    }).join("/");
}

/** Whether an element's text is cut off, for a tip that only shows then. */
export const truncated = (el: Element) => el.scrollWidth > el.clientWidth;

/** The stored path of entry `e` of directory `d`: only where the page carried the stored names, since a shown name is not one. */
export const storedOf = (d: DirState, e: FileListEntry): string | null => (d.detail && d.stored != null ? join(d.stored, rowLabel(e)) : null);

/** What a row of directory `d` stands for. A handle folder holding one file is that file: its row, notes and menu, on the
 *  file's path (`handle` is the folder's name). One a rule hides on exactly its path (an older build's hide) stays a folder,
 *  so its menu still removes that rule. `open`: the folder is open in the tree, which never draws it as a file. */
export function rowOf(d: DirState, e: FileListEntry, open: boolean, parentReadonly: boolean): { entry: FileListEntry; handle?: string; parentReadonly: boolean; stored: string | null } {
    const stored = storedOf(d, e);
    if (e.kind === "dir" && e.only?.kind === "file" && !open && !(e.hidden && e.unhide === "remove")) {
        const one = e.only;
        return { entry: one, handle: e.name, parentReadonly: parentReadonly || e.readonly, stored: stored != null ? join(stored, rowLabel(one)) : null };
    }
    return { entry: e, parentReadonly, stored };
}

/** What the panel says where a "go to" opens no preview: a hidden file's mark on its row, a missing file, a name two entries share. */
export const GO_TO_SENTENCE = {
    hidden: "Hidden from the model",
    missing: (name: string): string => `No file named ${name} is listed here.`,
    shared: (name: string): string => `Two files share the name ${name}; open the folder to choose.`,
} as const;

/** Whether a row opens the file overlay: a file the listing does not mark hidden, whose shown name no other entry of its folder shares. */
export const canPreview = (e: FileListEntry, shared: boolean): boolean => e.kind === "file" && !e.hidden && !shared;
