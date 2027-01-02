// files-views.tsx — the files panel's LIST and GRID views of one folder, and the control that picks between them and the
// tree (docs/spec/FILE_ATTACHMENTS.md, "The files panel").
//
// Both read what the listing carries (a name, a size, a time, a kind of entry), so a row or a tile is an icon chosen by
// the extension. The grid alone may draw a PICTURE over the icon of an image file, one the runtime drew and the panel
// asked for lazily (`files-thumbs.ts`, docs/spec/FILE_THUMBNAILS.md). A row or a tile is the same entry the tree draws
// (`rowOf`), with the same marks and the same menu.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FileListEntry } from "../session/session-host";
import { formatBytes } from "../resource/resource-model";
import { shortStamp, fullStamp } from "../sidebar/format";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import type { DirState } from "./files-panel";
import { KindIcon, KIND_LABEL, fileKindOf } from "./files-kinds";
import { RowNotes, canPreview, dragProps, join, rowLabel, rowOf, truncated, type RowExtra, type RowExtras, IconFolderMove } from "./files-rows";
import { fixedThumbs, type Thumb, type ThumbSource } from "./files-thumbs";
import { rowKeys } from "./files-selection";
import { visibleControlsLine } from "../agent/security";
import { Name, VisibleText } from "../sidebar/visible-text";
import { TileName } from "./files-tile-name";
import { opensWith } from "./files-pointer";
import { IconClose, IconTrash, IconSave } from "../sidebar/icons";

/** How the panel draws the folder it is in. */
export type FilesMode = "tree" | "list" | "grid";
/** Every mode, in the order the toggle shows them. */
export const FILES_MODES: readonly FilesMode[] = ["tree", "list", "grid"];

/** What a view calls when a folder row or tile is opened, and what menu a row has. */
interface ViewProps {
    d: DirState | undefined;
    /** the shown path of the folder drawn */
    path: string;
    /** the folder is read-only: its rows are not marked again */
    readonly?: boolean;
    onOpen: (path: string, stored: string | null) => void;
    onMore: (path: string) => void;
    menuFor?: (entry: FileListEntry, stored: string | null, detail: boolean, key: string) => ComponentChildren;
    /** what each row wears beyond its entry: a rename field, a drag, a drop */
    extras?: RowExtras;
    /** the shown path of the row a "go to" asked for: marked `fp-target` (the panel scrolls it into view and focuses it once) */
    target?: string;
    /** a file row or tile opens the file overlay through this, with the file's shown path; absent, a file does not open */
    onPreview?: (path: string, entry: FileListEntry) => void;
    /** where a grid tile gets its picture; absent, every tile is its icon */
    thumbs?: ThumbSource;
    /** fixed pictures by shown path (`"refused"`: asked for, nothing drawn), used when there is no `thumbs`: the gallery's */
    pictures?: Record<string, Thumb | "refused">;
    /** the keys of the selected rows (files-selection.ts) */
    selected?: ReadonlySet<string>;
}

/** Nothing selected: what a view draws when it is given no selection. */
const NONE: ReadonlySet<string> = new Set();

/** One entry of a folder as a view draws it: what it stands for (`rowOf`), where it opens, and whether it can. */
interface Item { sel: string; i: number; e: FileListEntry; entry: FileListEntry; handle?: string; parentReadonly: boolean; stored: string | null; dir: boolean; shared: boolean; to: string }

/** The entries of `d` as items, in listing order; `i` is the position, the key (two entries may share a shown name). */
function itemsOf(d: DirState, path: string, readonly: boolean): Item[] {
    const names = new Map<string, number>();
    for (const e of d.entries) names.set(e.name, (names.get(e.name) ?? 0) + 1);
    const keys = rowKeys(path, d.entries);
    return d.entries.map((e, i) => {
        const r = rowOf(d, e, false, readonly);
        return { sel: keys[i]!, i, e, ...r, dir: r.entry.kind === "dir", shared: (names.get(e.name) ?? 0) > 1, to: join(path, e.name) };
    });
}

/** What a folder with nothing to draw says, or the page's tail: loading, what went wrong, nothing, a way to read more. */
function Status({ d, path, onMore }: { d: DirState; path: string; onMore: (p: string) => void }) {
    return <>
        {d.loading ? <div class="fp-status" role="presentation">Loading…</div> : null}
        {!d.loading && d.error ? <div class="fp-status fp-error" role="alert"><VisibleText text={d.error} line /></div> : null}
        {!d.loading && !d.error && d.entries.length === 0 ? <div class="fp-status" role="presentation">Nothing here yet</div> : null}
        {!d.loading && d.next ? <button class="fp-more" onClick={() => onMore(path)}>More…</button> : null}
    </>;
}

type SortKey = "name" | "size" | "mtime" | "kind";
/** The list view's order: a column and a direction. */
export interface ListSort { key: SortKey; dir: 1 | -1 }
const COLUMNS: readonly { key: SortKey; label: string }[] = [
    { key: "name", label: "Name" }, { key: "size", label: "Size" }, { key: "mtime", label: "Modified" }, { key: "kind", label: "Kind" },
];

/** Order items: folders first whatever the direction, then by the column, then as listed. A handle folder drawn as its file
 *  sorts as that file. */
export function sortItems<T extends { i: number; entry: FileListEntry }>(items: readonly T[], key: SortKey, dir: 1 | -1): T[] {
    const by = (a: FileListEntry, b: FileListEntry): number => {
        if (key === "size") return a.size - b.size;
        if (key === "mtime") return (a.mtimeMs ?? 0) - (b.mtimeMs ?? 0);
        if (key === "kind") return KIND_LABEL[fileKindOf(a)].localeCompare(KIND_LABEL[fileKindOf(b)]);
        return 0;
    };
    const name = (a: FileListEntry, b: FileListEntry) => rowLabel(a).localeCompare(rowLabel(b), undefined, { numeric: true, sensitivity: "base" });
    return [...items].sort((x, y) => {
        const fx = x.entry.kind === "dir" ? 0 : 1, fy = y.entry.kind === "dir" ? 0 : 1;
        if (fx !== fy) return fx - fy;
        return (by(x.entry, y.entry) || name(x.entry, y.entry)) * dir || x.i - y.i;
    });
}

/**
 * The folder as a table: Name, Size, Modified and Kind. A header sorts by its column (folders stay first; the same header
 * again reverses it) and says so in `aria-sort`. A click selects a row; a double click or Enter opens it.
 *
 * @group chat
 * @gallery list {"d": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100090000, "hidden": true, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}], "loading": false}, "path": "agent"}
 */
export function ListView({ d, path, readonly = false, onOpen, onMore, menuFor, target, onPreview, selected = NONE, extras, onSort }: ViewProps & {
    /** told the order on mount and on each change: the file overlay steps in it */
    onSort?: (sort: ListSort) => void;
}) {
    const [sort, setSort] = useState<ListSort>({ key: "name", dir: 1 });
    useEffect(() => { onSort?.(sort); }, [sort]);
    if (!d) return null;
    const items = sortItems(itemsOf(d, path, readonly), sort.key, sort.dir);
    const pick = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
    return (
        <div class="fp-list-wrap">
            <table class="fp-list" role="grid" aria-label="Files" aria-multiselectable="true">
                <thead>
                    <tr>
                        {COLUMNS.map((c) => (
                            <th key={c.key} scope="col" class={`fp-th fp-th-${c.key}`} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                                <button class="fp-sort" onClick={() => pick(c.key)}>{c.label}<span class="fp-sort-mark" aria-hidden="true">{sort.key === c.key ? (sort.dir === 1 ? "▲" : "▼") : ""}</span></button>
                            </th>
                        ))}
                        <th class="fp-th fp-th-menu" aria-hidden="true" />
                    </tr>
                </thead>
                <tbody>
                    {items.map((it) => {
                        const label = rowLabel(it.entry);
                        const peek = onPreview && !it.dir && canPreview(it.entry, it.shared) ? () => onPreview(it.handle != null ? join(it.to, it.entry.name) : it.to, it.entry) : undefined;
                        const open = peek ?? (it.dir && !it.shared ? () => onOpen(it.to, it.stored) : undefined);
                        const menu = menuFor?.(it.entry, it.stored, d.detail === true, it.sel);
                        const x = extras?.(it.sel, it.entry);
                        const marked = target != null && it.to === target;
                        return (
                            <tr key={it.i} class={`fp-lrow${it.dir ? " fp-dir" : " fp-file"}${it.dir && it.shared ? " fp-shared" : ""}${marked ? " fp-target" : ""}${x?.over ? " fp-drop" : ""}`} {...dragProps(x)}
                                data-sel={it.sel} aria-selected={selected.has(it.sel)} tabIndex={0} aria-disabled={it.dir && it.shared ? "true" : undefined}
                                {...(it.dir && it.shared ? cursorTipOn("Two entries share this name") : {})}
                                {...opensWith(open)}>
                                <td><div class="fp-lname">
                                    <span class="fp-kind" aria-hidden="true"><KindIcon kind={fileKindOf(it.entry)} /></span>
                                    {x?.field ?? <span class="fp-name" {...cursorTipPlain(visibleControlsLine(label), { delayMs: 500, onlyIf: truncated })}><Name text={label} /></span>}
                                    {it.handle != null ? <span class="fp-handle" {...cursorTipPlain(visibleControlsLine(`In attached/${it.handle}/`))}><Name text={it.handle} /></span> : null}
                                    <RowNotes entry={it.entry} parentReadonly={it.parentReadonly} />
                                </div></td>
                                <td class="fp-size">{it.dir ? "" : formatBytes(it.entry.size)}</td>
                                <td class="fp-time" {...cursorTipPlain(it.entry.mtimeMs ? fullStamp(it.entry.mtimeMs) : "No time")}>{it.entry.mtimeMs ? shortStamp(it.entry.mtimeMs) : "—"}</td>
                                <td class="fp-lkind">{KIND_LABEL[fileKindOf(it.entry)]}</td>
                                <td class="fp-lmenu" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key !== "Escape") e.stopPropagation(); }}>{menu}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            <Status d={d} path={path} onMore={onMore} />
        </div>
    );
}

/**
 * The folder as tiles: a large icon for the kind of each entry (chosen by its extension) and, over it, the runtime's
 * thumbnail of an image file once one has been drawn and decoded; the name under it, cut short with the panel's tip
 * carrying the whole of it. A click selects a tile; a double click or Enter opens it.
 *
 * @group chat
 * @gallery grid {"d": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "photo.png", "kind": "file", "size": 70000, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100090000, "hidden": true, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": true}, {"name": "notes.txt", "kind": "file", "size": 90, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}, {"name": "a-very-long-file-name-that-does-not-fit-in-a-tile.bin", "kind": "file", "size": 90, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}], "loading": false}, "path": "agent"}
 * @gallery thumbnails {"d": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "photo.png", "kind": "file", "size": 70000, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "scan.png", "kind": "file", "size": 90000, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "old.jpg", "kind": "file", "size": 50000, "mtimeMs": 1795100000000, "hidden": true, "readonly": false}, {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "loading": false}, "path": "agent", "pictures": {"agent/photo.png": {"image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAABHUlEQVR4nO3OWUpDURCE4V6d8zxbzhpnbeet1CJEREREREREJIiIiLvoTdgEkWvEmNx7Es/Dgf+xi/5Ejy2qRE8sqkRPLapEzyyqRM8tqkQvLKpELy2qRK8sqkSvLapEbyyqRG/tt/qJAWKQGCKGiRqXARO9s6p6iF6ij6gCjRCjxJjLfkwCJnpv2bqJP0Hjbvq+Cpjog33VRdQJmnBTZhiqI0L00bwOopNoCDRJwFmVeZAOiQqobO1EbtCUm8pWvAPiE9RGFARNu+nJirRPBAbNuOnZ8rVHNAU066YXa6gdYpdoImiOmHfWq9UV0SLQgpverHbbftNK0CKxRJT867tl2yA2iS3i30DLxAqxSqwR60QCJVACJVAC5QB9ADmtF2/6Wzm7AAAAAElFTkSuQmCC", "width": 48, "height": 32, "source": {"width": 4032, "height": 3024}}, "agent/scan.png": "refused", "agent/old.jpg": {"image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAABHUlEQVR4nO3OWUpDURCE4V6d8zxbzhpnbeet1CJEREREREREJIiIiLvoTdgEkWvEmNx7Es/Dgf+xi/5Ejy2qRE8sqkRPLapEzyyqRM8tqkQvLKpELy2qRK8sqkSvLapEbyyqRG/tt/qJAWKQGCKGiRqXARO9s6p6iF6ij6gCjRCjxJjLfkwCJnpv2bqJP0Hjbvq+Cpjog33VRdQJmnBTZhiqI0L00bwOopNoCDRJwFmVeZAOiQqobO1EbtCUm8pWvAPiE9RGFARNu+nJirRPBAbNuOnZ8rVHNAU066YXa6gdYpdoImiOmHfWq9UV0SLQgpverHbbftNK0CKxRJT867tl2yA2iS3i30DLxAqxSqwR60QCJVACJVAC5QB9ADmtF2/6Wzm7AAAAAElFTkSuQmCC", "width": 48, "height": 32, "source": {"width": 800, "height": 600}}}}
 * @gallery thumbnail refused {"d": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "photo.png", "kind": "file", "size": 70000, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "scan.png", "kind": "file", "size": 90000, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "loading": false}, "path": "agent", "pictures": {"agent/photo.png": "refused", "agent/scan.png": "refused"}}
 */
export function GridView({ d, path, readonly = false, onOpen, onMore, menuFor, thumbs, pictures, target, onPreview, selected = NONE, extras }: ViewProps) {
    const source = useMemo(() => thumbs ?? (pictures ? fixedThumbs(pictures) : undefined), [thumbs, pictures]);
    if (!d) return null;
    const items = itemsOf(d, path, readonly);
    return (
        <div class="fp-grid-wrap">
            <ul class="fp-grid" role="grid" aria-label="Files" aria-multiselectable="true">
                {items.map((it) => (
                    <GridTile key={it.i} selected={selected.has(it.sel)} it={it} source={it.dir ? undefined : source} path={it.handle != null ? join(it.to, it.entry.name) : it.to}
                        extra={extras?.(it.sel, it.entry)} detail={d.detail === true} onOpen={onOpen} onPreview={onPreview} menuFor={menuFor} marked={target != null && it.to === target} />
                ))}
            </ul>
            <Status d={d} path={path} onMore={onMore} />
        </div>
    );
}

/** The scroll box a tile is watched in: the nearest ancestor that scrolls, or the page. */
function scrollBoxOf(el: Element): Element | null {
    for (let p = el.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if (o === "auto" || o === "scroll") return p;
    }
    return null;
}

/** Resolves once the browser has decoded the picture at `src`, in an image that is not in the page; rejects when it cannot. */
function decodeImage(src: string): Promise<void> {
    const im = document.createElement("img");
    im.src = src;
    if (typeof im.decode === "function") return im.decode();
    return new Promise((res, rej) => { im.onload = () => res(); im.onerror = () => rej(new Error("undecodable")); });
}

/**
 * One tile of the grid: the kind icon, and in its place, once the browser has decoded it off the page, the runtime's thumbnail
 * of an image file (`data-thumb` says which is drawn: `icon` or `drawn`). The icon draws first and stays on any refusal,
 * failure or timeout, with no word about why. Every tile's icon box is the same size whatever its state, so a picture
 * arriving moves nothing and names line up across a row; one the source may not ask for (not an image, hidden, masked, an
 * older runtime) is the icon alone. It asks when it comes within one row of the grid's scroll box, and withdraws a request not yet sent when it leaves.
 */
function GridTile({ it, source, path, detail, onOpen, onPreview, menuFor, marked, selected, extra }: { extra?: RowExtra; selected: boolean; it: Item; source?: ThumbSource; path: string; detail: boolean; onOpen: ViewProps["onOpen"]; onPreview?: ViewProps["onPreview"]; menuFor?: ViewProps["menuFor"]; marked?: boolean }) {
    const wrap = useRef<HTMLLIElement>(null);
    const [decoded, setDecoded] = useState<string | null>(null);   // state: ui (the picture the page has decoded)
    const may = !!source?.may(it.entry);
    const held = may ? source!.view(path, it.entry) : undefined;
    const pic = held && held !== "refused" ? held : undefined;
    const drawn = !!pic && decoded === pic.image;
    const waiting = may && held === undefined;
    useEffect(() => {
        const el = wrap.current;
        if (!source || !waiting || !el || typeof IntersectionObserver === "undefined") return;
        const io = new IntersectionObserver((hits) => {
            for (const h of hits) { if (h.isIntersecting) source.want(path); else source.unwant(path); }
        }, { root: scrollBoxOf(el), rootMargin: "100px 0px" });
        io.observe(el);
        return () => { io.disconnect(); source.unwant(path); };
    }, [source, path, waiting, it.entry.size, it.entry.mtimeMs]);
    useEffect(() => {
        if (!pic || decoded === pic.image) return;
        let live = true;
        decodeImage(pic.image).then(() => { if (live) setDecoded(pic.image); }, () => { if (live) source!.refuse(path, it.entry); });
        return () => { live = false; };
    }, [pic?.image]);
    const label = rowLabel(it.entry);
    const tipText = it.handle != null ? `${label} (in attached/${it.handle}/)` : label;
    const body = <>
        <span class="fp-tile-icon" aria-hidden="true" {...(drawn ? cursorTipPlain(`${pic!.source.width} x ${pic!.source.height}`) : {})}>
            {drawn ? <img class="fp-thumb" src={pic!.image} alt="" decoding="async" draggable={false} /> : <KindIcon kind={fileKindOf(it.entry)} size={40} />}
        </span>
        {extra?.field ?? <TileName key={label} text={label} tip={tipText} />}
        <RowNotes entry={it.entry} parentReadonly={it.parentReadonly} />
    </>;
    const menu = menuFor?.(it.entry, it.stored, detail, it.sel);
    const mark = { "data-thumb": drawn ? "drawn" : "icon", "data-sel": it.sel, ...dragProps(extra) };
    const over = extra?.over ? " fp-drop" : "";
    const openable = !it.dir && !!onPreview && canPreview(it.entry, it.shared);
    const open = it.dir ? (it.shared ? undefined : () => onOpen(it.to, it.stored)) : openable ? () => onPreview!(path, it.entry) : undefined;
    const open_ = opensWith(open);
    return (
        <li ref={wrap} class="fp-tilewrap" role="row" aria-selected={selected}>
            <div class="fp-tilecell" role="gridcell">
                {/* While its name is a field a tile is no button: a button may not hold one. */}
                {extra?.field ? <div class={`fp-tile ${it.dir ? "fp-dir" : "fp-file"}`} {...mark}>{body}</div>
                    : it.dir && it.shared ? <div class="fp-tile fp-dir fp-shared" {...mark} tabIndex={0} aria-disabled="true" {...cursorTipOn("Two entries share this name")}>{body}</div>
                    : it.dir ? <button class={`fp-tile fp-dir${over}`} {...mark} {...open_}>{body}</button>
                    : openable ? <button class={`fp-tile fp-file${marked ? " fp-target" : ""}`} {...mark} {...open_}>{body}</button>
                    : <div class={`fp-tile fp-file${marked ? " fp-target" : ""}`} tabIndex={0} {...mark}>{body}</div>}
                {menu}
            </div>
        </li>
    );
}

/**
 * What stands in the path bar's row while rows are selected: how many, the actions every one of them offers, and a way
 * to let them go.
 *
 * @group chat
 * @gallery three {"n": 3}
 * @gallery one {"n": 1, "download": true, "move": true, "remove": true}
 */
export function SelectionBar({ n, onClear, onMove, onDelete, onDownload, move = !!onMove, download = !!onDownload, remove = !!onDelete }: {
    n: number; onClear?: () => void; onMove?: () => void; onDelete?: () => void; onDownload?: () => void;
    /** draw the button with nothing behind it (the gallery's) */
    move?: boolean; download?: boolean; remove?: boolean;
}) {
    return (
        <div class="fp-selbar">
            <span class="fp-selcount" role="status">{n} selected</span>
            {move ? <button class="hbtn fp-selbtn fp-selmove" aria-label="Move to…" {...cursorTipOn("Move to…")} onClick={onMove}><IconFolderMove /></button> : null}
            {download ? <button class="hbtn fp-selbtn fp-seldownload" aria-label="Download" {...cursorTipOn("Download")} onClick={onDownload}><IconSave /></button> : null}
            {remove ? <button class="hbtn fp-selbtn fp-seldelete" aria-label="Delete…" {...cursorTipOn("Delete…")} onClick={onDelete}><IconTrash /></button> : null}
            <button class="hbtn fp-selbtn fp-selclear" aria-label="Clear selection" {...cursorTipOn("Clear selection")} onClick={onClear}><IconClose /></button>
        </div>
    );
}

/**
 * The whole name of the one selected entry, wrapped at the foot of the panel: what a finger has in place of the tip, where
 * the row or tile cuts the name. A name too long for the room it is given scrolls inside.
 *
 * @group chat
 * @gallery long {"name": "quarterly-figures-for-the-northern-region-as-sent-by-the-second-office-after-the-audit-with-every-appendix-and-the-notes-of-the-meeting.xlsx"}
 * @param name the name, as the listing shows it
 */
export function SelectedName({ name }: { name: string }) {
    return <div class="fp-selname" role="note" aria-label="Full name"><Name text={name} /></div>;
}

const modeIcon: Record<FilesMode, ComponentChildren> = {
    tree: <path d="M3 3.5h3 M5.5 8h3 M5.5 12.5h3 M3 3.5v9 M3 8h2.5 M3 12.5h2.5 M10 8h3 M10 12.5h3" />,
    list: <path d="M2.5 4h2 M6.5 4h7 M2.5 8h2 M6.5 8h7 M2.5 12h2 M6.5 12h7" />,
    grid: <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx="0.8" /><rect x="9" y="2.5" width="4.5" height="4.5" rx="0.8" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="0.8" /><rect x="9" y="9" width="4.5" height="4.5" rx="0.8" /></>,
};
const MODE_NAME: Record<FilesMode, string> = { tree: "Tree", list: "List", grid: "Grid" };

/**
 * The choice between the tree, the list and the grid: three icon buttons, one of them on. Each is named for assistive
 * tools and carries the panel's tip.
 *
 * @group chat
 * @gallery list {"mode": "list"}
 * @gallery tree {"mode": "tree"}
 */
export function ModeToggle({ mode, onMode }: { mode: FilesMode; onMode?: (m: FilesMode) => void }) {
    return (
        <div class="fp-modes" role="radiogroup" aria-label="View">
            {FILES_MODES.map((m) => (
                <button key={m} class={`fp-mode hbtn${m === mode ? " on" : ""}`} role="radio" aria-checked={m === mode} aria-label={`${MODE_NAME[m]} view`}
                    {...cursorTipOn(<>{MODE_NAME[m]} view</>)} onClick={() => onMode?.(m)}>
                    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{modeIcon[m]}</svg>
                </button>
            ))}
        </div>
    );
}
