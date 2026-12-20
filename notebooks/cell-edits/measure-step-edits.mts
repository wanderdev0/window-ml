// measure-step-edits.mts — what a python_exec step's `edits` field costs when stored: the bytes of
// JSON.stringify(stepEdits(...)) and the time stepEdits takes, for ordinary and worst-case cells, with the rows built by
// the real `diffLines` + `collapse` from src/diff.ts, and which bound (bytes or rows) cut a file.
//
// Run: node --import tsx notebooks/cell-edits/measure-step-edits.mts   (writes data/step-edits/step-edits.json)
// No model, network or box. Nothing in src/ changes.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DIFF_MAX_LINES, collapse, diffLines, type DiffRow } from "../../src/diff.ts";
import type { CellEdit, CellEdits } from "../../src/session/cell-edits.ts";
import { stepEdits, STEP_EDITS_ENTRIES_MAX, STEP_EDITS_ROWS_MAX, STEP_EDITS_ROWS_MAX_BYTES, STEP_EDITS_ROW_FILES_MAX } from "../../src/session/step-edits.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPEATS = 50;
const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;

/** The rows the close makes for an edited file: the common prefix and suffix lines are stripped, the middle is diffed
 *  with `diffLines`, the stripped lines come back as `same` rows, then `collapse` (as cellEdits' diffRows does; that
 *  function is private, this is the same recipe). Null when the middle is over DIFF_MAX_LINES (stat "lines"). */
function rowsOf(before: string, after: string): DiffRow[] | null {
    const a = before.split("\n"), b = after.split("\n");
    const max = Math.min(a.length, b.length);
    let p = 0; while (p < max && a[p] === b[p]) p++;
    let s = 0; while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    const ma = a.slice(p, a.length - s), mb = b.slice(p, b.length - s);
    if (ma.length > DIFF_MAX_LINES || mb.length > DIFF_MAX_LINES) return null;
    const rows: DiffRow[] = [];
    for (let i = 0; i < p; i++) rows.push({ kind: "same", text: a[i], a: i + 1, b: i + 1 });
    if (ma.length === 0) mb.forEach((t, i) => rows.push({ kind: "add", text: t, b: p + i + 1 }));
    else if (mb.length === 0) ma.forEach((t, i) => rows.push({ kind: "del", text: t, a: p + i + 1 }));
    else for (const r of diffLines(ma.join("\n"), mb.join("\n"))) {
        if (r.kind === "same") rows.push({ ...r, a: r.a + p, b: r.b + p });
        else if (r.kind === "del") rows.push({ ...r, a: r.a + p });
        else rows.push({ ...r, b: r.b + p });
    }
    const ta = a.length - s, tb = b.length - s;
    for (let i = 0; i < s; i++) rows.push({ kind: "same", text: a[ta + i], a: ta + i + 1, b: tb + i + 1 });
    return collapse(rows);
}

/** A plausible Python line, deterministic in (file, i). */
const pyLine = (f: number, i: number) => i % 10 === 0 ? `def step_${f}_${i}(df, k=${i}):` : i % 10 === 9 ? "" : `    out_${i} = df["col_${i % 7}"].rolling(${i % 5 + 2}).mean() + offset_${f}  # line ${i}`;
const pyFile = (f: number, n: number, changed: Set<number> = new Set()) =>
    Array.from({ length: n }, (_, i) => changed.has(i) ? `    out_${i} = CHANGED(df, ${i}, "${f}")  # edited` : pyLine(f, i)).join("\n");
/** k changed lines spread evenly over n lines. */
const spread = (n: number, k: number) => new Set(Array.from({ length: k }, (_, j) => Math.floor(((j + 0.5) * n) / k)));
const wide = (tag: string, i: number, len: number, ch: string) => (tag + i + ":").padEnd(len, ch);

interface Case { id: string; group: "ordinary" | "worst"; what: string; files: { before: string; after: string; change: CellEdit["change"] }[] }
const cases: Case[] = [];
for (const k of [1, 5, 20]) cases.push({ id: `py200-${k}`, group: "ordinary", what: `1 file, 200-line Python script, ${k} changed line${k > 1 ? "s" : ""}`, files: [{ before: pyFile(0, 200), after: pyFile(0, 200, spread(200, k)), change: "edited" }] });
cases.push({ id: "py200x3", group: "ordinary", what: "3 files, each a 200-line script with 5 changed lines", files: [0, 1, 2].map((f) => ({ before: pyFile(f, 200), after: pyFile(f, 200, spread(200, 5)), change: "edited" as const })) });
cases.push({ id: "csv300", group: "ordinary", what: "a new 300-line CSV written whole", files: [{ before: "", after: Array.from({ length: 300 }, (_, i) => `${i},user_${i},${(i * 37) % 1000},2026-12-${String(i % 28 + 1).padStart(2, "0")},${i % 2 ? "ok" : "retry"}`).join("\n"), change: "new" }] });
cases.push({ id: "py2000-50", group: "ordinary", what: "a 50-line contiguous edit in a 2000-line file (after collapse)", files: [{ before: pyFile(0, 2000), after: pyFile(0, 2000, new Set(Array.from({ length: 50 }, (_, j) => 900 + j))), change: "edited" }] });
for (const ch of ["x", "€"]) for (const len of [80, 400, 1000]) cases.push({ id: `worst-${len}${ch === "x" ? "" : "eur"}`, group: "worst", what: `10 files x ${DIFF_MAX_LINES} all-differing lines, ${len} ${ch === "x" ? "ASCII chars" : "x €(3 bytes)"} wide`, files: Array.from({ length: 10 }, (_, f) => ({ before: Array.from({ length: DIFF_MAX_LINES }, (_, i) => wide(`a${f}_`, i, len, ch)).join("\n"), after: Array.from({ length: DIFF_MAX_LINES }, (_, i) => wide(`b${f}_`, i, len, ch)).join("\n"), change: "edited" as const })) });

const pct = (xs: number[], q: number) => { const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const out = [];
for (const c of cases) {
    const files: CellEdit[] = c.files.map((f, i) => {
        const rows = rowsOf(f.before, f.after);
        const e: CellEdit = { path: `agent/f${i}.${c.id.startsWith("csv") ? "csv" : "py"}`, change: f.change, after: bytes(f.after), model: { added: 0, removed: 0 } };
        if (f.change === "edited") e.before = bytes(f.before);
        if (rows) e.rows = rows; else e.stat = "lines";
        return e;
    });
    const input: CellEdits = { files };
    const rowsIn = files.map((f) => f.rows?.length ?? 0);
    const rowBytesIn = files.map((f) => (f.rows ? bytes(JSON.stringify(f.rows)) : 0));
    for (let i = 0; i < 5; i++) stepEdits(input); // warm-up
    const ms: number[] = [];
    let res = stepEdits(input);
    for (let i = 0; i < REPEATS; i++) { const t = performance.now(); res = stepEdits(input); ms.push(performance.now() - t); }
    const kept = res!.files;
    const cut = kept.filter((f) => f.stat === "long" || f.stat === "many");
    // which bound cut each "long" file: replay the store's own arithmetic over the input rows
    let b = 0, r = 0, nf = 0; const why: string[] = [];
    files.forEach((f) => {
        if (!f.rows) return;
        if (nf >= STEP_EDITS_ROW_FILES_MAX) { why.push("files"); return; }
        const fb = bytes(JSON.stringify(f.rows));
        const overB = b + fb > STEP_EDITS_ROWS_MAX_BYTES, overR = r + f.rows.length > STEP_EDITS_ROWS_MAX;
        if (overB || overR) { why.push(overB && overR ? "bytes+rows" : overB ? "bytes" : "rows"); return; }
        b += fb; r += f.rows.length; nf++;
    });
    out.push({
        id: c.id, group: c.group, what: c.what, files: files.length,
        rowsIn: rowsIn.reduce((x, y) => x + y, 0), rowBytesIn: rowBytesIn.reduce((x, y) => x + y, 0), rowsInPerFile: rowsIn[0], rowBytesInPerFile: rowBytesIn[0],
        rowsKept: kept.reduce((n, f) => n + (f.rows?.length ?? 0), 0), filesWithRows: kept.filter((f) => f.rows).length,
        jsonBytes: bytes(JSON.stringify(res)), cutFiles: cut.length, cutStats: [...new Set(cut.map((f) => f.stat))], cutBy: [...new Set(why)],
        medianMs: +pct(ms, 0.5).toFixed(4), p90Ms: +pct(ms, 0.9).toFixed(4), maxMs: +Math.max(...ms).toFixed(4),
    });
}
const cpus = os.cpus();
const result = {
    at: new Date().toISOString(), node: process.version, platform: `${os.platform()} ${os.release()} ${os.arch()}`, cpu: cpus[0]?.model, cpus: cpus.length,
    ramGiB: Math.round(os.totalmem() / 2 ** 30), loadAvg: os.loadavg().map((x) => +x.toFixed(2)), repeats: REPEATS,
    bounds: { bytes: STEP_EDITS_ROWS_MAX_BYTES, rows: STEP_EDITS_ROWS_MAX, rowFiles: STEP_EDITS_ROW_FILES_MAX, entries: STEP_EDITS_ENTRIES_MAX, diffMaxLines: DIFF_MAX_LINES },
    cases: out,
};
const dir = path.join(HERE, "data", "step-edits");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "step-edits.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(out.map((o) => ({ id: o.id, jsonBytes: o.jsonBytes, medianMs: o.medianMs, p90Ms: o.p90Ms, cutBy: o.cutBy, cutFiles: o.cutFiles })), null, 0));
