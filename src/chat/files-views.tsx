// files-views.tsx — the files panel's LIST and GRID views of one folder, and the control that picks between them and the
// tree (docs/spec/FILE_ATTACHMENTS.md, "The files panel").
//
// Both read only what the listing carries (a name, a size, a time, a kind of entry), so a tile is an icon chosen by the
// extension: a thumbnail would need the file's bytes, which the panel has no command for. A row or a tile is the same
// entry the tree draws (`rowOf`), with the same marks and the same menu.
import { useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FileListEntry } from "../session/session-host";
import { formatBytes } from "../resource/resource-model";
import { shortStamp, fullStamp } from "../sidebar/format";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import type { DirState } from "./files-panel";
import { KindIcon, KIND_LABEL, fileKindOf } from "./files-kinds";
import { RowNotes, join, rowLabel, rowOf, truncated } from "./files-rows";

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
    menuFor?: (entry: FileListEntry, stored: string | null, detail: boolean) => ComponentChildren;
}

/** One entry of a folder as a view draws it: what it stands for (`rowOf`), where it opens, and whether it can. */
interface Item { i: number; e: FileListEntry; entry: FileListEntry; handle?: string; parentReadonly: boolean; stored: string | null; dir: boolean; shared: boolean; to: string }

/** The entries of `d` as items, in listing order; `i` is the position, the key (two entries may share a shown name). */
function itemsOf(d: DirState, path: string, readonly: boolean): Item[] {
    const names = new Map<string, number>();
    for (const e of d.entries) names.set(e.name, (names.get(e.name) ?? 0) + 1);
    return d.entries.map((e, i) => {
        const r = rowOf(d, e, false, readonly);
        return { i, e, ...r, dir: r.entry.kind === "dir", shared: (names.get(e.name) ?? 0) > 1, to: join(path, e.name) };
    });
}

/** What a folder with nothing to draw says, or the page's tail: loading, what went wrong, nothing, a way to read more. */
function Status({ d, path, onMore }: { d: DirState; path: string; onMore: (p: string) => void }) {
    return <>
        {d.loading ? <div class="fp-status" role="presentation">Loading…</div> : null}
        {!d.loading && d.error ? <div class="fp-status fp-error" role="alert">{d.error}</div> : null}
        {!d.loading && !d.error && d.entries.length === 0 ? <div class="fp-status" role="presentation">Nothing here yet</div> : null}
        {!d.loading && d.next ? <button class="fp-more" onClick={() => onMore(path)}>More…</button> : null}
    </>;
}

type SortKey = "name" | "size" | "mtime" | "kind";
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
 * again reverses it) and says so in `aria-sort`. A folder row opens on a click or Enter.
 *
 * @group chat
 * @gallery list {"d": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100090000, "hidden": true, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}], "loading": false}, "path": "agent"}
 */
export function ListView({ d, path, readonly = false, onOpen, onMore, menuFor }: ViewProps) {
    const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "name", dir: 1 });
    if (!d) return null;
    const items = sortItems(itemsOf(d, path, readonly), sort.key, sort.dir);
    const pick = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: 1 }));
    return (
        <div class="fp-list-wrap">
            <table class="fp-list">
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
                        const canOpen = it.dir && !it.shared;
                        const open = () => onOpen(it.to, it.stored);
                        const menu = menuFor?.(it.entry, it.stored, d.detail === true);
                        return (
                            <tr key={it.i} class={`fp-lrow${it.dir ? " fp-dir" : " fp-file"}${it.dir && it.shared ? " fp-shared" : ""}`}
                                tabIndex={canOpen ? 0 : undefined} aria-disabled={it.dir && it.shared ? "true" : undefined}
                                {...(it.dir && it.shared ? cursorTipOn("Two entries share this name") : {})}
                                onClick={canOpen ? open : undefined} onKeyDown={canOpen ? (e) => { if (e.key === "Enter") { e.preventDefault(); open(); } } : undefined}>
                                <td class="fp-lname">
                                    <span class="fp-kind" aria-hidden="true"><KindIcon kind={fileKindOf(it.entry)} /></span>
                                    <span class="fp-name" {...cursorTipPlain(label, { delayMs: 500, onlyIf: truncated })}>{label}</span>
                                    {it.handle != null ? <span class="fp-handle" {...cursorTipPlain(`In attached/${it.handle}/`)}>{it.handle}</span> : null}
                                    <RowNotes entry={it.entry} parentReadonly={it.parentReadonly} />
                                </td>
                                <td class="fp-size">{it.dir ? "" : formatBytes(it.entry.size)}</td>
                                <td class="fp-time" {...cursorTipPlain(it.entry.mtimeMs ? fullStamp(it.entry.mtimeMs) : "No time")}>{it.entry.mtimeMs ? shortStamp(it.entry.mtimeMs) : "—"}</td>
                                <td class="fp-lkind">{KIND_LABEL[fileKindOf(it.entry)]}</td>
                                <td class="fp-lmenu" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>{menu}</td>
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
 * The folder as tiles: a large icon for the kind of each entry (chosen by its extension, never by its bytes), the name
 * under it, cut short with the panel's tip carrying the whole of it. A folder opens on a click.
 *
 * @group chat
 * @gallery grid {"d": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "photo.png", "kind": "file", "size": 70000, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100090000, "hidden": true, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": true}, {"name": "notes.txt", "kind": "file", "size": 90, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}, {"name": "a-very-long-file-name-that-does-not-fit-in-a-tile.bin", "kind": "file", "size": 90, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}], "loading": false}, "path": "agent"}
 */
export function GridView({ d, path, readonly = false, onOpen, onMore, menuFor }: ViewProps) {
    if (!d) return null;
    const items = itemsOf(d, path, readonly);
    return (
        <div class="fp-grid-wrap">
            <ul class="fp-grid" role="list">
                {items.map((it) => {
                    const label = rowLabel(it.entry);
                    const tipText = it.handle != null ? `${label} (in attached/${it.handle}/)` : label;
                    const body = <>
                        <span class="fp-tile-icon" aria-hidden="true"><KindIcon kind={fileKindOf(it.entry)} size={40} /></span>
                        <span class="fp-name" {...cursorTipPlain(tipText, { delayMs: 500, onlyIf: truncated })}>{label}</span>
                        <RowNotes entry={it.entry} parentReadonly={it.parentReadonly} />
                    </>;
                    const menu = menuFor?.(it.entry, it.stored, d.detail === true);
                    return (
                        <li key={it.i} class="fp-tilewrap">
                            {it.dir && it.shared ? <div class="fp-tile fp-dir fp-shared" aria-disabled="true" {...cursorTipOn("Two entries share this name")}>{body}</div>
                                : it.dir ? <button class="fp-tile fp-dir" onClick={() => onOpen(it.to, it.stored)}>{body}</button>
                                : <div class="fp-tile fp-file">{body}</div>}
                            {menu}
                        </li>
                    );
                })}
            </ul>
            <Status d={d} path={path} onMore={onMore} />
        </div>
    );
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
