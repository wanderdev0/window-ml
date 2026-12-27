// file-viewer-actions.tsx — the file overlay's `⋮`: the open file's row menu as the files panel draws it, with its rename field, dialogs and notes.

// The overlay opens with or without the panel (a sent file's chip), so it lists the folders down to its own file in a
// tree of its own, and takes the menu (`rowMenu`), the commands and the dialogs (`useFileActions`) from the panel's.

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import type { FileListEntry, SessionKey } from "../session/session-host";
import type { ChatStore } from "./chat-store";
import { PanelNote, SavedNotes, rowMenu, useFileActions, type MenuRow, type OnSend } from "./files-actions";
import { FileRenameField } from "./files-dialogs";
import { join, rowLabel, rowOf } from "./files-rows";
import { FilesTree, type DirState } from "./files-tree";

/** What the overlay draws of the file's actions: the `⋮` where there is one, the rename field in the name's place, and the notes. */
export interface ViewerParts { menu: ComponentChildren; field: ComponentChildren; notes: ComponentChildren }

/** The row the panel draws for the file at `path`, among listed folders: its own, or its one-file handle folder's; null when not listed. */
export function viewerRow(dirs: ReadonlyMap<string, DirState>, path: string): MenuRow | null {
    const parentOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
    const parent = parentOf(path), grand = parentOf(parent);
    const around = parent ? dirs.get(grand) : undefined;
    for (const e of around?.entries ?? []) {
        if (join(grand, e.name) !== parent) continue;
        const r = rowOf(around!, e, false, false);
        if (r.handle != null && join(parent, r.entry.name) === path) return { entry: r.entry, stored: r.stored, detail: around!.detail === true, key: parent };
    }
    const d = dirs.get(parent);
    const hits = d?.entries.filter((e) => join(parent, e.name) === path) ?? [];
    return hits.length === 1 ? { entry: hits[0]!, stored: rowOf(d!, hits[0]!, false, false).stored, detail: d!.detail === true, key: path } : null;
}

/**
 * The open file's actions, handed to `children` to place. A folder on disk is never listed here: its rows offer nothing.
 * An overlay that no longer shows its file (`gone`) offers nothing either.
 *
 * @group chat
 * @gallery none draws only what its child places; see the file-preview-demo entry
 */
export function ViewerActions({ store, sessionKey, path, mount, gone, onListing, onSend, children }: {
    store: ChatStore; sessionKey: SessionKey; path: string; mount?: string; gone: boolean;
    /** what a settled listing of the file's folder shows at its path */
    onListing: (path: string, entry: FileListEntry | undefined) => void;
    onSend: OnSend;
    children: (parts: ViewerParts) => ComponentChildren;
}) {
    const tree = useMemo(() => new FilesTree(store, sessionKey, mount), [store, sessionKey, mount]);
    const judge = (at: string) => { const l = tree.listingOf(at); if (l) onListing(at, l.entry); };
    const { acts, dialogs } = useFileActions({
        store, sessionKey, tree, mount,
        onSend: (from) => {
            const done = onSend(from);
            // refused: the listing that came meanwhile was not judged
            return (to) => { done(to); if (to === undefined) judge(path); };
        },
    });
    useEffect(() => {
        const off = store.onFilesChanged((k, c) => { if (k === sessionKey) tree.relist(c.dirs); });
        return () => { off(); tree.retire(); };
    }, [tree]);
    useEffect(() => {
        if (mount) return;
        let live = true;
        const slash = path.lastIndexOf("/");
        void tree.reveal(path.slice(0, Math.max(0, slash)), () => live).then((r) => { if (r.ok && live) void tree.find(r.path, path.slice(slash + 1), () => live); });
        return () => { live = false; };
    }, [tree, path]);
    useEffect(() => tree.dirs.subscribe(() => judge(path)), [tree, path]);
    // what was typed, or counted, for one file is not for the next
    useEffect(() => () => { acts.cancelRename(); acts.selectionChanged(); }, [path]);

    const row = gone ? null : viewerRow(tree.dirs.value, path);
    const menu = row ? rowMenu({ store, sessionKey, tree, mount, acts, asTree: false, tip: true }, row) : null;
    // A closed dialog or rename field gives the focus back to the `⋮`, once there is one to take it.
    const box = useRef<HTMLSpanElement>(null);
    const owed = useRef(false);   // state: ui (a dialog or field took the focus and has not given it back)
    const up = !!acts.dialogFor || acts.renaming != null;
    useLayoutEffect(() => {
        if (up) { owed.current = true; return; }
        const button = owed.current ? box.current?.querySelector("button") : null;
        if (!button) return;
        owed.current = false;
        if (!document.activeElement || document.activeElement === document.body) button.focus();
    });
    const field = row && acts.renaming === row.key
        ? <FileRenameField key={row.key} name={rowLabel(row.entry)} kind="file" busy={acts.renameBusy} refusal={acts.renameRefusal} onCommit={acts.commitRename} onCancel={acts.cancelRename} />
        : null;
    const notes = mount ? null : <>
        {acts.notes.map((n, i) => <PanelNote key={i} name={n.name} sentence={n.sentence} />)}
        <SavedNotes notes={acts.masked} onDismiss={acts.dismissMasked} />
    </>;
    return <>
        {children({ menu: menu ? <span ref={box} style="display:contents">{menu}</span> : null, field, notes })}
        {dialogs}
    </>;
}
