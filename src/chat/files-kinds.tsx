// files-kinds.tsx — what KIND a file is, from its name alone, and the icon and word for each kind (the files panel's list
// and grid; docs/spec/FILE_ATTACHMENTS.md, "The files panel").
//
// It reads only the name the listing already carries. Looking inside a file (a thumbnail of an image) needs bytes, which
// the panel has no command for, so a kind is a guess from the extension and says no more than that.

/** The kinds a row is drawn as, each with its icon. */
export type FileKind = "folder" | "image" | "pdf" | "table" | "code" | "text" | "file";

const EXTS: Record<Exclude<FileKind, "folder" | "file">, readonly string[]> = {
    image: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "tif", "tiff", "heic"],
    pdf: ["pdf"],
    table: ["csv", "tsv", "xlsx", "xls", "ods", "parquet"],
    code: ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "c", "h", "cpp", "hpp", "cs", "rb", "php", "sh", "bash", "zsh", "sql", "html", "css", "json", "yaml", "yml", "toml", "xml", "ipynb", "swift", "kt"],
    text: ["txt", "md", "markdown", "rst", "log", "rtf", "env", "ini", "cfg", "conf"],
};

/** The kind of an entry by its extension, case-insensitive; a folder is `folder`, and a name with no known extension `file`. */
export function fileKindOf(entry: { name: string; kind: "file" | "dir" }): FileKind {
    if (entry.kind === "dir") return "folder";
    const dot = entry.name.lastIndexOf(".");
    if (dot < 0) return "file";
    const ext = entry.name.slice(dot + 1).toLowerCase();
    for (const [k, list] of Object.entries(EXTS)) if (list.includes(ext)) return k as FileKind;
    return "file";
}

/** The word a Kind column says for each kind. */
export const KIND_LABEL: Record<FileKind, string> = { folder: "Folder", image: "Image", pdf: "PDF", table: "Table", code: "Code", text: "Text", file: "File" };

const PAGE = "M3.5 1.8h6L13 5.3v8.9H3.5z M9.5 1.8v3.5H13";

/**
 * The icon of a kind, in the 16-box stroke family of the other icons: a folder, or a page carrying a mark for what it holds
 * (a hill for an image, a grid for a table, brackets for code, lines for text, nothing for any other file).
 *
 * @group chat
 * @gallery pdf {"kind": "pdf", "size": 48}
 * @gallery table {"kind": "table", "size": 48}
 * @gallery folder {"kind": "folder", "size": 48}
 */
export function KindIcon({ kind, size = 14 }: { kind: FileKind; size?: number }) {
    return (
        <svg class={`fp-kind-icon fp-kind-${kind}`} viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
            {kind === "folder" ? <path d="M1.8 3.8h4l1.4 1.6h7v7.4H1.8z" /> : <path d={PAGE} />}
            {kind === "image" ? <><circle cx="6.3" cy="8" r="0.9" /><path d="M4.5 12.4l2.7-2.6 1.6 1.4 1.5-1.8 1.7 3" /></> : null}
            {kind === "pdf" ? <path d="M5.2 8.2h5.6 M5.2 10.2h5.6 M5.2 12.2h3" /> : null}
            {kind === "table" ? <path d="M5 7.4h6.5 M5 10h6.5 M5 12.6h6.5 M8.2 7.4v5.2" /> : null}
            {kind === "code" ? <path d="M6.6 8l-1.6 2 1.6 2 M9.6 8l1.6 2-1.6 2" /> : null}
            {kind === "text" ? <path d="M5.2 8h5.6 M5.2 10h5.6 M5.2 12h4" /> : null}
        </svg>
    );
}
