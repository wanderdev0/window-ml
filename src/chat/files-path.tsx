// files-path.tsx — the files panel's PATH BAR: breadcrumbs for where the view is, and a text field with completions to go
// somewhere else (docs/spec/FILE_ATTACHMENTS.md, "The files panel").
//
// It only NAVIGATES. A typed path is parsed here (`parsePath`) into segments of the session's own files and refused
// otherwise, and the panel lists folders for it and does nothing else: no row action is reachable from this bar, and
// nothing outside the session's files completes or opens. What it shows of a folder is the listing's own entry, so a
// hidden folder completes with its mark and its content is never read.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FileListEntry } from "../session/session-host";
import { cursorTipPlain } from "../sidebar/ui-kit";
import { RowNotes, mountLabel, rowLabel, truncated } from "./files-rows";
import { RootMenu } from "./files-menu";
import { visibleControlsLine } from "../agent/security";
import { Name, VisibleText } from "../sidebar/visible-text";

/**
 * A typed path as a shown path of the session's files (`""` the root, else segments joined by `/`), or null when it is
 * not one. One trailing `/` is allowed (a completion leaves it); everything that could leave the session's files is
 * refused: a leading `/`, `~`, a backslash, an empty segment, `.`, `..`, a control character.
 */
export function parsePath(text: string): string | null {
    const t = text.trim();
    if (t === "") return "";
    if (t.startsWith("/") || t.startsWith("~") || t.includes("\\") || /[\u0000-\u001f\u007f]/.test(t)) return null;
    const segs = (t.endsWith("/") ? t.slice(0, -1) : t).split("/");
    if (segs.some((s) => s === "" || s === "." || s === ".." || s.trim() === "")) return null;
    return segs.join("/");
}

/** The sentence for a path that is not a folder of the session's files. */
export const noSuchFolder = (text: string): string => `No such folder: ${text}`;

/** What a typed path completes against: the folder it is inside, and the part of a name typed so far. */
export function splitTyped(value: string): { parent: string; partial: string } {
    const i = value.lastIndexOf("/");
    return { parent: i < 0 ? "" : value.slice(0, i), partial: value.slice(i + 1) };
}

/** The text cursor: the control that turns the breadcrumbs into a field. */
const IconPathEdit = () => (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true">
        <path d="M6 2.5h4 M6 13.5h4 M8 2.5v11" />
    </svg>
);

/**
 * Where the view is, and a way to go elsewhere. Breadcrumbs: the root, then a segment per folder of `cwd`, each a way back
 * to it. Pressing the bar's empty space (or its edit control) turns it into a field holding the path; the folders of the
 * folder being typed complete by case-insensitive prefix (Up and Down move, Tab or Enter on a suggestion completes it,
 * Enter on a full path goes there, Escape cancels). A path that is not a folder says so under the bar, in words.
 * With folders on disk to show (`roots`), the root segment is a menu that picks between them and the session's files.
 *
 * @group chat
 * @gallery deep {"cwd": "agent/plots/2026"}
 * @gallery root {"cwd": ""}
 * @gallery editing {"cwd": "agent", "editing": "agent/p"}
 * @gallery a folder on disk {"cwd": "data", "mount": "work", "roots": ["work", "notes"]}
 */
export function PathBar({ cwd, cwdText = cwd, mount, roots, onMount, onGo, complete, onEnd, editing: startEditing, note, trailing, takesDrop, dropOn }: {
    /** whether rows can be dropped on this part of the path */
    takesDrop?: (path: string) => boolean;
    /** the part of the path a drag of rows is over */
    dropOn?: string | null;
    /** drawn at the right of the bar's row (what is selected); the row is the same height with it or without */
    trailing?: ComponentChildren;
    /** a sentence shown where `onGo`'s message is, when nothing of the bar's own is (a "go to" that found no one file) */
    note?: ComponentChildren;
    cwd: string;
    /** `cwd` as the rows name its folders: what the field opens on */
    cwdText?: string;
    /** the folder on disk the view is in, which names the root segment; absent, the session's files ("Files") */
    mount?: string;
    /** the session's folders on disk: with any, the root segment picks between them and the session's files */
    roots?: readonly string[];
    /** a choice from that menu (undefined: the session's files) */
    onMount?: (mount: string | undefined) => void;
    /** go to a path: null when it worked, else the sentence for why not; `typed` when a person wrote it, by the names rows show */
    onGo?: (path: string, typed?: boolean) => Promise<string | null>;
    /** the folders inside `parent`, null when `parent` is not a folder */
    complete?: (parent: string) => Promise<readonly FileListEntry[] | null>;
    /** the field is closed (gone, or cancelled): whatever listed completions can be let go */
    onEnd?: () => void;
    /** start with the field open on this text (the gallery's) */
    editing?: string;
}) {
    const [text, setText] = useState<string | null>(startEditing ?? null);
    const [err, setErr] = useState<string | null>(null);
    const [echo, setEcho] = useState<string | null>(null);   // state: ui (the refusal of a typed text that was never a path, said back as typed)
    const [sugg, setSugg] = useState<readonly FileListEntry[]>([]);
    const [active, setActive] = useState(-1);
    const input = useRef<HTMLInputElement>(null);
    const editing = text != null;
    const segs = cwd.split("/").filter(Boolean);
    useEffect(() => { if (editing) input.current?.focus(); }, [editing]);
    // Another root: what was typed, and why it did not open, were about the last one.
    const was = useRef(mount);   // state: plumbing (the root the field and its refusal belong to)
    useLayoutEffect(() => {
        if (was.current === mount) return;
        was.current = mount;
        setText(null); setErr(null); setSugg([]);
    }, [mount]);
    useEffect(() => {
        if (text == null || !complete) { setSugg([]); return; }
        let live = true;
        const { partial } = splitTyped(text);
        // The text up to and including the last slash must itself be a path of the session's files ("/", "a//" and "../" are not).
        const p = parsePath(text.slice(0, text.lastIndexOf("/") + 1));
        // A parent that is not a path of the session's files lists nothing, and asks for nothing.
        if (p == null) { setSugg([]); return; }
        void Promise.resolve(complete(p)).then((all) => {
            if (!live) return;
            setSugg((all ?? []).filter((e) => e.kind === "dir" && rowLabel(e).toLowerCase().startsWith(partial.toLowerCase())));
            setActive(-1);
        });
        return () => { live = false; };
    }, [text]);
    const end = () => { setText(null); setErr(null); setSugg([]); onEnd?.(); };
    const go = async (path: string, typed = true) => {
        const msg = await (onGo ? onGo(path, typed) : Promise.resolve(null));
        if (msg) setErr(msg); else end();
        return msg;
    };
    const accept = (i: number) => {
        const e = sugg[i];
        if (!e || text == null) return;
        const { parent } = splitTyped(text);
        setText(`${parent ? parent + "/" : ""}${rowLabel(e)}/`);
        setActive(-1);
        setErr(null);
    };
    const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(); }
        else if (e.key === "ArrowDown" && sugg.length) { e.preventDefault(); setActive((a) => (a + 1) % sugg.length); }
        else if (e.key === "ArrowUp" && sugg.length) { e.preventDefault(); setActive((a) => (a <= 0 ? sugg.length - 1 : a - 1)); }
        else if (e.key === "Tab" && sugg.length) { e.preventDefault(); accept(active >= 0 ? active : 0); }
        else if (e.key === "Enter") {
            e.preventDefault();
            if (active >= 0) accept(active);
            else if (from.current && text === from.current.text) void go(from.current.cwd, false);
            else {
                const p = parsePath(text ?? "");
                if (p == null) {
                    const msg = noSuchFolder(text ?? "");
                    // said back as typed, except where a character in it could reorder or hide what is around it
                    if (!/\p{Cf}/u.test(msg)) setEcho(msg);
                    setErr(msg);
                } else void go(p);
            }
        }
    };
    // The path the field opened on. Left as it is, Enter goes to that folder itself: its text is not looked up by name.
    const from = useRef<{ text: string; cwd: string } | null>(null);
    const openField = () => { from.current = { text: cwdText, cwd }; setText(cwdText); };
    const barDown = (e: MouseEvent) => {
        if (editing || (e.target as Element).closest(".fp-crumb, .chat-menu")) return;
        openField();
    };
    return (
        <div class="fp-pathwrap">
            <div class="fp-pathrow">
                {editing ? (
                    <div class="fp-path editing">
                        <input ref={input} class="fp-path-input" type="text" spellcheck={false} autocomplete="off" aria-label="Path" role="combobox"
                            aria-expanded={sugg.length > 0} aria-controls="fp-path-list" aria-autocomplete="list"
                            aria-activedescendant={active >= 0 ? `fp-path-opt-${active}` : undefined}
                            value={text ?? ""} onInput={(e) => { setText((e.currentTarget as HTMLInputElement).value); setErr(null); }}
                            onKeyDown={onKey} onBlur={end} />
                        {sugg.length ? (
                            <ul class="fp-path-list" id="fp-path-list" role="listbox" aria-label="Folders" onMouseDown={(e) => e.preventDefault()}>
                                {sugg.map((e, i) => (
                                    <li key={i} id={`fp-path-opt-${i}`} role="option" aria-selected={i === active} class={`fp-path-opt${i === active ? " on" : ""}`}
                                        onClick={() => accept(i)}>
                                        <span class="fp-path-name"><Name text={rowLabel(e)} /></span>
                                        <RowNotes entry={e} />
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </div>
                ) : (
                    <div class="fp-path" onClick={barDown}>
                        <nav class="fp-crumbs" aria-label="Path">
                            {roots?.length ? (
                                <RootMenu mount={mount} roots={roots} atTop={segs.length === 0}
                                    onPick={(to) => { if (to === mount) void go2(onGo, "", setErr); else { setErr(null); onMount?.(to); } }} />
                            ) : <button class="fp-crumb" aria-current={segs.length === 0 ? "location" : undefined} onClick={() => void go2(onGo, "", setErr)}><Name text={mountLabel(mount)} /></button>}
                            {segs.map((s, i) => {
                                const to = segs.slice(0, i + 1).join("/");
                                return (
                                    <span key={to} class="fp-crumb-item">
                                        <span class="fp-crumb-sep" aria-hidden="true">/</span>
                                        <button class={`fp-crumb${dropOn === to ? " fp-drop" : ""}`} data-drop={takesDrop?.(to) ? to : undefined} aria-current={i === segs.length - 1 ? "location" : undefined}
                                            {...cursorTipPlain(visibleControlsLine(s), { delayMs: 500, onlyIf: truncated })} onClick={() => void go2(onGo, to, setErr)}><Name text={s} /></button>
                                    </span>
                                );
                            })}
                        </nav>
                        <button class="hbtn fp-path-edit" aria-label="Edit path" onClick={openField}><IconPathEdit /></button>
                    </div>
                )}
    {trailing}
            </div>
            {err ?? note ? <div class="fp-path-err" role="alert">{err != null ? err === echo ? err : <VisibleText text={err} line /> : typeof note === "string" ? <VisibleText text={note} line /> : note}</div> : null}
        </div>
    );
}

/** Go to `path` from a breadcrumb, showing why not under the bar. */
async function go2(onGo: ((p: string) => Promise<string | null>) | undefined, path: string, setErr: (m: string | null) => void): Promise<void> {
    setErr(null);
    const msg = await onGo?.(path);
    if (msg) setErr(msg);
}
