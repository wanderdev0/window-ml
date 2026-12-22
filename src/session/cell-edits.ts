// cell-edits.ts — what one Python cell changed under `/files/agent/`, as the model and the person are shown it
// (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): built from the store's before and after sides, each masked WHOLE first.

import { DIFF_MAX_LINES, collapse, diffLines, diffStat, type DiffRow } from "../diff";
import { fakeSecretBytes, type FakedForm } from "../secret-fake";
import { maskName, maskSecretBytes } from "../secret-mask";
import { BEFORE_FILE_MAX } from "./agent-files";
import { STEP_EDITS_HEAD_EXTENSIONS, STEP_EDITS_HEAD_MAX_BYTES } from "./step-edits";

/** One side's bytes as the close read them, or why they were not read. */
export interface EditSide { existed: boolean; size: number; bytes?: Uint8Array; why?: "large" | "budget" | "nocopy" }

/** One touched file, as the close hands it over: its path relative to `/files/` (`agent/a.py`), both sides, and whether another writer touched it. */
export interface EditInput { path: string; before: EditSide; after: EditSide; shared: boolean }

/** Why a file shows its sizes only. */
export type StatOnly = "shared" | "binary" | "large" | "lines" | "budget" | "nocopy";

/** One file a cell changed. `path` is relative to `/files/` (`agent/a.py`), its names masked as `/files` shows them. */
export interface CellEdit {
    path: string;
    change: "new" | "edited" | "deleted";
    /** Sizes in bytes, of the side that exists. */
    before?: number;
    after?: number;
    /** Why there is no diff; absent when there is one. */
    stat?: StatOnly;
    /** The model's counts, from the form its own read returns (the session's fakes). */
    model?: { added: number; removed: number };
    /** The person's rows, from the masked form (`*`), collapsed. */
    rows?: DiffRow[];
    /** The file's first line from the same masked text as `rows` (`*`), for a renderer that needs a header; see `StepEdit.head`. */
    head?: string;
}

/** What a cell changed, in the order of its masked paths. */
export interface CellEdits { files: CellEdit[] }

/** True when two sides hold the same bytes (both read, same length, same content). */
function sameBytes(a: EditSide, b: EditSide): boolean {
    if (!a.bytes || !b.bytes || a.bytes.length !== b.bytes.length) return false;
    for (let i = 0; i < a.bytes.length; i++) if (a.bytes[i] !== b.bytes[i]) return false;
    return true;
}

/** True when `bytes` holds a NUL or is not valid UTF-8. Reads the real bytes, only to classify; nothing of them is returned. */
export function isBinary(bytes: Uint8Array): boolean {
    if (bytes.includes(0)) return true;
    try { new TextDecoder("utf-8", { fatal: true }).decode(bytes); return false; } catch { return true; }
}

/** A side's text as one form masks it: its bytes are COPIED, masked whole, then decoded. An absent side is "". */
function maskedText(side: EditSide, mask: (b: Uint8Array) => unknown): string {
    if (!side.existed || !side.bytes) return "";
    const copy = side.bytes.slice();
    mask(copy);
    return new TextDecoder().decode(copy);
}

/** The full-file diff rows of two masked texts, or null when the differing middle is over `DIFF_MAX_LINES` on either side.
 *  The common prefix and suffix lines are stripped linearly, the middle is diffed, its line numbers are offset by the
 *  prefix, and the stripped lines come back as `same` rows, so the result is that of diffing the whole texts. */
function diffRows(before: string, after: string): DiffRow[] | null {
    const a = before.split("\n"), b = after.split("\n");
    const max = Math.min(a.length, b.length);
    let p = 0;
    while (p < max && a[p] === b[p]) p++;
    let s = 0;
    while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const ma = a.slice(p, a.length - s), mb = b.slice(p, b.length - s);
    if (ma.length > DIFF_MAX_LINES || mb.length > DIFF_MAX_LINES) return null;
    const rows: DiffRow[] = [];
    for (let i = 0; i < p; i++) rows.push({ kind: "same", text: a[i], a: i + 1, b: i + 1 });
    // An empty middle side is no lines at all (joining [] would read as one empty line).
    if (ma.length === 0) mb.forEach((t, i) => rows.push({ kind: "add", text: t, b: p + i + 1 }));
    else if (mb.length === 0) ma.forEach((t, i) => rows.push({ kind: "del", text: t, a: p + i + 1 }));
    else for (const r of diffLines(ma.join("\n"), mb.join("\n"))) {
        if (r.kind === "same") rows.push({ ...r, a: r.a + p, b: r.b + p });
        else if (r.kind === "del") rows.push({ ...r, a: r.a + p });
        else if (r.kind === "add") rows.push({ ...r, b: r.b + p });
    }
    const ta = a.length - s, tb = b.length - s;
    for (let i = 0; i < s; i++) rows.push({ kind: "same", text: a[ta + i], a: ta + i + 1, b: tb + i + 1 });
    return rows;
}

/** The `head` of an entry with rows: line 1 of the side that exists last (after, or before for a deleted file), from the
 *  SAME `*`-masked text as the rows; undefined when the type stores none, the rows already hold that line 1, the file has
 *  no line 1 (empty), or it is over {@link STEP_EDITS_HEAD_MAX_BYTES} in UTF-8. */
function headOf(path: string, rows: readonly DiffRow[], text: string, deleted: boolean): string | undefined {
    const m = /\.([A-Za-z0-9]+)$/.exec(path);
    if (!m || !STEP_EDITS_HEAD_EXTENSIONS.includes(m[1]!.toLowerCase())) return undefined;
    const holds = rows.some((r) => r.kind !== "gap" && (deleted ? r.kind !== "add" && r.a === 1 : r.kind !== "del" && r.b === 1));
    if (holds) return undefined;
    const line = text.split("\n")[0]!;
    if (!line || new TextEncoder().encode(line).length > STEP_EDITS_HEAD_MAX_BYTES) return undefined;
    return line;
}

/** Whether the hide rule hides `path`: anything but exactly `false`, a throw included. */
function isHidden(hidden: (path: string) => boolean, path: string): boolean {
    try { return hidden(path) !== false; } catch { return true; }
}

/**
 * A cell's edits from what its close read. A hidden path (the rule answers anything but `false`) is left out whole: no
 * name, size or diff, and so is a file unchanged or absent on both sides. Each side is masked WHOLE on a copy of its
 * bytes, once per form (the fakes for the model's counts, `*` for the person's rows), then diffed on the lines that
 * differ; a shared, large, over-budget or binary file, one whose earlier copy was not kept as its path was hidden
 * (`nocopy`), or a differing middle over `DIFF_MAX_LINES` lines, gives sizes only.
 * @param inputs the touched files
 * @param o the session's forms with their fakes, and the hide rule over paths relative to `/files/`
 * @returns the edits in the order of their masked paths, ties in the order given
 */
export function cellEdits(inputs: readonly EditInput[], o: { forms: readonly FakedForm[]; hidden: (path: string) => boolean }): CellEdits {
    const files: CellEdit[] = [];
    // In the order of the MASKED paths, ties in the order given: the real path's order would tell where a hidden part of
    // a name sorts.
    const keyed = inputs.map((inp) => ({ inp, k: maskName(inp.path, o.forms) }));
    for (const { inp, k } of keyed.sort((x, y) => (x.k < y.k ? -1 : x.k > y.k ? 1 : 0))) {
        if (isHidden(o.hidden, inp.path)) continue;
        const { before, after } = inp;
        if (!before.existed && !after.existed) continue;
        if (before.existed && after.existed && sameBytes(before, after)) continue;
        const edit: CellEdit = { path: k, change: !before.existed ? "new" : !after.existed ? "deleted" : "edited" };
        if (before.existed) edit.before = before.size;
        if (after.existed) edit.after = after.size;
        const sides = [before, after].filter((x) => x.existed);
        const stat = inp.shared ? "shared"
            : sides.some((x) => x.why === "large" || x.size > BEFORE_FILE_MAX) ? "large"
            : sides.some((x) => x.why === "nocopy") ? "nocopy"
            : sides.some((x) => x.why === "budget" || !x.bytes) ? "budget"
            : sides.some((x) => x.bytes && isBinary(x.bytes)) ? "binary" : undefined;
        if (stat) { edit.stat = stat; files.push(edit); continue; }
        const fake = diffRows(maskedText(before, (b) => fakeSecretBytes(b, o.forms)), maskedText(after, (b) => fakeSecretBytes(b, o.forms)));
        const starBefore = maskedText(before, (b) => maskSecretBytes(b, o.forms)), starAfter = maskedText(after, (b) => maskSecretBytes(b, o.forms));
        const star = diffRows(starBefore, starAfter);
        if (!fake || !star) { edit.stat = "lines"; files.push(edit); continue; }
        edit.model = diffStat(fake);
        edit.rows = collapse(star);
        const deleted = edit.change === "deleted";
        const head = headOf(k, edit.rows, deleted ? starBefore : starAfter, deleted);
        if (head !== undefined) edit.head = head;
        files.push(edit);
    }
    return { files };
}
