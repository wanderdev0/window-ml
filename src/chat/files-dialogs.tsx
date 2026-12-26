// files-dialogs.tsx — the files panel's DELETE and MOVE dialogs and its RENAME field (docs/spec/FILE_MANAGE.md, "What each
// action does" and "The person-facing strings"). Presentational: rows and callbacks come in, nothing here sends a command.
//
// A file name is text from outside: every one is drawn as a text node through `VisibleText`, never as HTML and never in a
// tip or a `title`. `inline` on the two dialogs draws the card where it stands instead of over the page (the gallery's).

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { markedParts } from "../agent/security";
import type { FileListEntry } from "../session/session-host";
import { Dialog } from "../sidebar/dialog";
import { Name, VisibleText } from "../sidebar/visible-text";
import { parsePath, splitTyped } from "./files-path";
import { RowNotes, rowLabel } from "./files-rows";

/**
 * One row the delete dialog asks about. `files` and `hidden` count only files that are NOT themselves selected rows, so
 * that nothing is counted twice across the rows; the caller does that counting.
 */
export interface DeleteRow {
    name: string;
    kind: "file" | "dir";
    /** a folder: how many files are inside it, at every depth, leaving out those that are selected rows */
    files?: number;
    /** how many hidden files removing this row removes, leaving out those that are selected rows (a hidden file's own row: 1) */
    hidden: number;
    /** a file the person attached, which has a place in the conversation */
    attached?: boolean;
}

/** Whether a key press belongs to an input method that is still composing (Enter picks a candidate, not the action). */
const composing = (e: KeyboardEvent): boolean => e.isComposing || e.keyCode === 229;

/** The card over the page, or in place when `inline`. */
function Card({ inline, onClose, labelledBy, describedBy, alert, initialFocus, children }: {
    inline?: boolean; onClose: () => void; labelledBy: string; describedBy?: string; alert?: boolean;
    initialFocus: { current: HTMLElement | null }; children: ComponentChildren;
}) {
    if (inline) return <div class="chat-dialog fdlg" role={alert ? "alertdialog" : "dialog"} aria-labelledby={labelledBy} aria-describedby={describedBy}>{children}</div>;
    return <Dialog onClose={onClose} labelledBy={labelledBy} describedBy={describedBy} alert={alert} initialFocus={initialFocus}>{children}</Dialog>;
}

/** The files a folder holds, in the spec's words ("the 1 file", "the 3 files"). */
const theFiles = (n: number): string => `the ${n} ${n === 1 ? "file" : "files"}`;

/** Every sentence the delete and move dialogs say, each written once (FILE_MANAGE.md, "The person-facing strings"). The
 *  titles that hold a name take it as the second half of the line, so the name is drawn as marked text between them. */
export const FILE_DIALOG_SAYS = {
    /** around the one row's name */
    deleteOne: ["Delete ", "?"],
    deleteMany: (n: number): string => `Delete ${n} items?`,
    oneFile: "This removes it from the session. It can't be undone.",
    emptyFolder: "This removes the folder. It can't be undone.",
    folder: (files: number): string => `This removes the folder and ${theFiles(files)} in it. It can't be undone.`,
    many: "This removes them from the session. It can't be undone.",
    manyWithFolders: (files: number, folders: number): string =>
        `This removes them and ${theFiles(files)} in the ${folders === 1 ? "folder" : "folders"}. It can't be undone.`,
    itIsHidden: "It is hidden from the model.",
    someHidden: (n: number): string => (n === 1 ? "1 of them is hidden from the model." : `${n} of them are hidden from the model.`),
    /** an attached file's place in the conversation: the one row, every row, or `n` of several */
    itsPlace: "Its place in the conversation will say it was deleted.",
    theirPlaces: "Their places in the conversation will say they were deleted.",
    somePlaces: (n: number): string => (n === 1
        ? "1 of them has a place in the conversation, which will say it was deleted."
        : `${n} of them have a place in the conversation, which will say they were deleted.`),
    textStays: (n: number): string => `Text from ${n === 1 ? "it" : "them"} that is already in the conversation stays there.`,
    /** before the one row's name */
    moveOne: "Move ",
    moveMany: (n: number): string => `Move ${n} items`,
    noFolder: (folder: string): string => `There is no folder ${folder} in this session's files.`,
} as const;

/** What the delete removes, in one sentence. */
function deleteBody(rows: readonly DeleteRow[]): string {
    const inside = rows.reduce((n, r) => n + (r.kind === "dir" ? r.files ?? 0 : 0), 0);
    if (rows.length === 1) {
        if (rows[0]!.kind === "file") return FILE_DIALOG_SAYS.oneFile;
        return inside ? FILE_DIALOG_SAYS.folder(inside) : FILE_DIALOG_SAYS.emptyFolder;
    }
    if (!inside) return FILE_DIALOG_SAYS.many;
    return FILE_DIALOG_SAYS.manyWithFolders(inside, rows.filter((r) => r.kind === "dir" && r.files).length);
}

/** The second line, about what is hidden from the model, or null when nothing is. */
function hiddenLine(rows: readonly DeleteRow[]): string | null {
    const n = rows.reduce((sum, r) => sum + r.hidden, 0);
    if (n <= 0) return null;
    return rows.length === 1 && rows[0]!.kind === "file" ? FILE_DIALOG_SAYS.itIsHidden : FILE_DIALOG_SAYS.someHidden(n);
}

/** What the dialog says about the attached files among the rows: their places in the conversation, and the text that stays. */
function attachedLines(rows: readonly DeleteRow[]): string[] {
    const n = rows.filter((r) => r.attached).length;
    if (!n) return [];
    const place = rows.length === 1 ? FILE_DIALOG_SAYS.itsPlace : n === rows.length ? FILE_DIALOG_SAYS.theirPlaces : FILE_DIALOG_SAYS.somePlaces(n);
    return [place, FILE_DIALOG_SAYS.textStays(n)];
}

/**
 * The confirmation a delete of files or folders goes through, with the focus on Cancel.
 *
 * @group chat
 * @gallery a file {"inline": true, "rows": [{"name": "out.json", "kind": "file", "hidden": 0}], "busy": false, "refusals": []}
 * @gallery a hidden file {"inline": true, "rows": [{"name": "keys.env", "kind": "file", "hidden": 1}], "busy": false, "refusals": []}
 * @gallery a folder {"inline": true, "rows": [{"name": "plots", "kind": "dir", "files": 40, "hidden": 0}], "busy": false, "refusals": []}
 * @gallery hidden files {"inline": true, "rows": [{"name": "scratch", "kind": "dir", "files": 12, "hidden": 3}], "busy": false, "refusals": []}
 * @gallery several rows {"inline": true, "rows": [{"name": "plots", "kind": "dir", "files": 4, "hidden": 1}, {"name": "out.json", "kind": "file", "hidden": 0}, {"name": "keys.env", "kind": "file", "hidden": 1}], "busy": false, "refusals": []}
 * @gallery an attached file {"inline": true, "rows": [{"name": "report.pdf", "kind": "file", "hidden": 0, "attached": true}], "busy": false, "refusals": []}
 * @gallery several attached files {"inline": true, "rows": [{"name": "report.pdf", "kind": "file", "hidden": 0, "attached": true}, {"name": "keys.env", "kind": "file", "hidden": 1, "attached": true}], "busy": false, "refusals": []}
 * @gallery attached and agent files {"inline": true, "rows": [{"name": "report.pdf", "kind": "file", "hidden": 0, "attached": true}, {"name": "notes.txt", "kind": "file", "hidden": 0, "attached": true}, {"name": "out.json", "kind": "file", "hidden": 0}], "busy": false, "refusals": []}
 * @gallery hostile name {"inline": true, "rows": [{"name": "report\u202efdp.exe <img src=x> aVeryLongNameWithNoPlaceToBreakItAtAllaVeryLongNameWithNoPlaceToBreakItAtAll.txt", "kind": "file", "hidden": 0}], "busy": false, "refusals": ["The session's files could not be changed."]}
 */
export function FilesDeleteDialog({ rows, busy, refusals, onConfirm, onClose, inline }: {
    rows: readonly DeleteRow[];
    busy: boolean;
    /** sentences for what was refused, each shown */
    refusals: readonly string[];
    onConfirm: () => void;
    onClose: () => void;
    /** draw the card in place (the gallery's) */
    inline?: boolean;
}) {
    const cancel = useRef<HTMLButtonElement>(null);
    const hidden = hiddenLine(rows);
    return (
        <Card inline={inline} onClose={onClose} labelledBy="fdlg-del-h" describedBy="fdlg-del-p" alert initialFocus={cancel}>
            <h2 id="fdlg-del-h" class="fdlg-wrap">{rows.length === 1 ? <>{FILE_DIALOG_SAYS.deleteOne[0]}<Name text={rows[0]!.name} />{FILE_DIALOG_SAYS.deleteOne[1]}</> : FILE_DIALOG_SAYS.deleteMany(rows.length)}</h2>
            <div id="fdlg-del-p">
                <p class="fdlg-body">{deleteBody(rows)}</p>
                {hidden ? <p class="fdlg-body">{hidden}</p> : null}
                {attachedLines(rows).map((line) => <p key={line} class="fdlg-body">{line}</p>)}
            </div>
            {refusals.map((r, i) => <p key={i} class="chat-dialog-hint fdlg-wrap" role="alert"><VisibleText text={r} line /></p>)}
            <div class="chat-dialog-actions">
                <button type="button" ref={cancel} class="btn" onClick={onClose}>Cancel</button>
                <button type="button" class="btn primary" disabled={busy} onClick={onConfirm}>Delete</button>
            </div>
        </Card>
    );
}

/**
 * Where to move files to: a folder field with the path bar's completion. Enter moves (or takes the highlighted folder);
 * Escape closes the completion list first, then the dialog.
 *
 * @group chat
 * @gallery plain {"inline": true, "names": ["out.json"], "busy": false}
 * @gallery refused {"inline": true, "names": ["out.json"], "busy": false, "initial": "agent/plots", "refusal": "A file or folder named out.json is already in agent/plots."}
 */
export function FilesMoveDialog({ names, complete, busy, refusal, onMove, onClose, initial = "", inline }: {
    /** the names of the rows being moved */
    names: readonly string[];
    /** the folders inside `parent`, null when `parent` is not a folder; the caller limits them to folders under `agent/` */
    complete: (parent: string) => Promise<readonly FileListEntry[] | null>;
    busy: boolean;
    /** why the last move was refused: a sentence, or one for each row that was */
    refusal?: string | readonly string[] | null;
    onMove: (folder: string) => void;
    onClose: () => void;
    /** the field's text on open */
    initial?: string;
    /** draw the card in place (the gallery's) */
    inline?: boolean;
}) {
    const [text, setText] = useState(initial);
    const [sugg, setSugg] = useState<readonly FileListEntry[]>([]);
    const [active, setActive] = useState(-1);
    const [closed, setClosed] = useState(false);
    const [bad, setBad] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
        let live = true;
        const { partial } = splitTyped(text);
        const parent = parsePath(text.slice(0, text.lastIndexOf("/") + 1));
        setSugg([]);
        setActive(-1);
        if (parent == null) return;
        void Promise.resolve(complete(parent)).then((all) => {
            if (live) setSugg((all ?? []).filter((e) => e.kind === "dir" && rowLabel(e).toLowerCase().startsWith(partial.toLowerCase())));
        }, () => {});
        return () => { live = false; };
    }, [text]);
    const open = !closed && sugg.length > 0;
    const empty = text.trim() === "";
    const type = (v: string) => { setText(v); setClosed(false); setBad(null); };
    const accept = (i: number) => {
        const e = sugg[i];
        if (!e) return;
        const { parent } = splitTyped(text);
        type(`${parent ? parent + "/" : ""}${rowLabel(e)}/`);
    };
    const move = () => {
        if (busy || empty) return;
        const folder = parsePath(text);
        if (folder == null) setBad(FILE_DIALOG_SAYS.noFolder(text)); else onMove(folder);
    };
    const onKey = (e: KeyboardEvent) => {
        // A composing key is the input method's: it neither moves nor closes anything.
        if (composing(e)) { e.stopPropagation(); return; }
        if (e.key === "Escape") { if (open) { e.preventDefault(); e.stopPropagation(); setClosed(true); } }
        else if (e.key === "ArrowDown" && sugg.length) { e.preventDefault(); setClosed(false); setActive((a) => (a + 1) % sugg.length); }
        else if (e.key === "ArrowUp" && open) { e.preventDefault(); setActive((a) => (a <= 0 ? sugg.length - 1 : a - 1)); }
        else if (e.key === "Tab" && open && !e.shiftKey) { e.preventDefault(); accept(active >= 0 ? active : 0); }
        else if (e.key === "Enter") { e.preventDefault(); if (open && active >= 0) accept(active); else move(); }
    };
    const refusals = bad ? [bad] : typeof refusal === "string" ? [refusal] : refusal ?? [];
    const marked = markedParts(text, "prose", true).some((p) => p.mark);
    return (
        <Card inline={inline} onClose={onClose} labelledBy="fdlg-mv-h" initialFocus={input}>
            <h2 id="fdlg-mv-h" class="fdlg-wrap">{names.length === 1 ? <>{FILE_DIALOG_SAYS.moveOne}<Name text={names[0]!} /></> : FILE_DIALOG_SAYS.moveMany(names.length)}</h2>
            <label id="fdlg-mv-l" class="fdlg-label" for="fdlg-mv-in">Folder</label>
            <input ref={input} id="fdlg-mv-in" class="chat-dialog-field" type="text" spellcheck={false} autocomplete="off" role="combobox"
                aria-expanded={open} aria-controls="fdlg-mv-list" aria-autocomplete="list" aria-activedescendant={open && active >= 0 ? `fdlg-mv-opt-${active}` : undefined}
                value={text} onInput={(e) => type((e.currentTarget as HTMLInputElement).value)} onKeyDown={onKey} onBlur={() => setClosed(true)} />
            {marked ? <div class="fdlg-marked fdlg-wrap"><Name text={text} /></div> : null}
            {open ? (
                <ul class="fdlg-list" id="fdlg-mv-list" role="listbox" aria-labelledby="fdlg-mv-l" onMouseDown={(e) => e.preventDefault()}>
                    {sugg.map((e, i) => (
                        <li key={i} id={`fdlg-mv-opt-${i}`} role="option" aria-selected={i === active} class={`fp-path-opt${i === active ? " on" : ""}`} onClick={() => accept(i)}>
                            <span class="fp-path-name"><Name text={rowLabel(e)} /></span>
                            {/* No `realName`: the "model sees" mark would put a name in a tip. */}
                            <RowNotes entry={{ ...e, realName: undefined }} />
                        </li>
                    ))}
                </ul>
            ) : null}
            {refusals.map((r, i) => <p key={i} class="chat-dialog-hint fdlg-wrap" role="alert"><VisibleText text={r} line /></p>)}
            {/* A press on a button keeps the field's focus, so the list does not close and move the button from under it. */}
            <div class="chat-dialog-actions fdlg-actions" onMouseDown={(e) => e.preventDefault()}>
                <button type="button" class="btn" onClick={onClose}>Cancel</button>
                <button type="button" class="btn primary" disabled={busy || empty} onClick={move}>Move</button>
            </div>
        </Card>
    );
}

/** Keep a pointer event inside the field: in a row it would select or open the row. */
const stop = (e: Event) => e.stopPropagation();

/**
 * A row's name as a text field. Enter commits a changed name, Escape cancels; an unchanged or empty one cancels. While the
 * text holds a control, direction or invisible character, a line under the field shows them.
 *
 * @group chat
 * @gallery plain {"name": "quarterly report.txt", "kind": "file"}
 * @gallery marked name {"name": "report\u202efdp.exe <img src=x>", "kind": "file"}
 * @gallery refused {"name": "keys.env", "kind": "file", "refusal": "Show this file before you rename it: the rule that hides it would not follow the new name."}
 */
export function FileRenameField({ name, kind, busy = false, refusal, onCommit, onCancel }: {
    name: string;
    kind: "file" | "dir";
    /** a commit is under way: the field holds still */
    busy?: boolean;
    refusal?: string | null;
    onCommit: (to: string) => void;
    onCancel: () => void;
}) {
    const [text, setText] = useState(name);
    const input = useRef<HTMLInputElement>(null);
    // A layout effect: the field has the focus by the time it is on screen.
    useLayoutEffect(() => {
        const el = input.current!;
        el.focus();
        const dot = name.lastIndexOf(".");
        // A leading dot starts a name, not an extension.
        el.setSelectionRange(0, kind === "file" && dot > 0 ? dot : name.length);
    }, []);
    const onKey = (e: KeyboardEvent) => {
        // The panel's own keys (arrows, Delete, Escape) must not act on what is typed here.
        e.stopPropagation();
        if (composing(e)) return;
        if (e.key === "Escape") { e.preventDefault(); onCancel(); }
        else if (e.key === "Enter") {
            e.preventDefault();
            if (busy) return;
            if (text === name || text.trim() === "") onCancel(); else onCommit(text);
        }
    };
    const marked = markedParts(text, "prose", true).some((p) => p.mark);
    return (
        <span class="fdlg-rename" onClick={stop} onDblClick={stop} onPointerDown={stop} onContextMenu={stop}>
            <input ref={input} class="fdlg-rename-input" type="text" spellcheck={false} autocomplete="off" aria-label="Rename" aria-invalid={refusal ? true : undefined}
                readOnly={busy} value={text} onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} onKeyDown={onKey} />
            {marked ? <span class="fdlg-marked fdlg-wrap"><Name text={text} /></span> : null}
            {refusal ? <span class="fdlg-rename-err fdlg-wrap" role="alert"><VisibleText text={refusal} line /></span> : null}
        </span>
    );
}
