// view-table.ts — a table output bound as a view's data: `{ columns, rows }` with each row an object by column name.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "Which values a view binds". The worker's compile, the panel's draw and the
// `schema` stage of a table pointer all bind through here, so the shape the model reads is the shape it binds, and what
// compiled is what draws. The rows are the ones the pointer and the step's render both hold (`RENDER_TABLE_ROWS`, which
// is `VIEW_MAX_ITEMS`); the source's own row count travels beside them, as a number and never as a walk. Pure.

import type { TableCell } from "../contract/contract-fetch";
import { VIEW_MAX_ITEMS, type Chain, type Level1, type ViewNode } from "./view-node";

/** The most columns a table a view binds may have: each held row becomes an object of this many cells, so it bounds the
 *  build at 40,000 cells. A wider table is refused by name, never cut. */
export const VIEW_MAX_COLUMNS = 200;

/** A table as a pointer or a step's render holds it: the columns, the rows held, and the source's row count where more. */
export interface TableSource { columns: readonly string[]; rows: readonly (readonly TableCell[])[]; rowCount?: number }

/** The true length of an array that holds only the first part of its source, by the array itself: what "n of N" counts. */
export type Totals = ReadonlyMap<unknown, number>;

/** A table as a view's `data`. */
export interface TableData { columns: string[]; rows: Record<string, TableCell>[] }

/** The refusal for a table wider than a view binds. */
export const viewTooWide = (columns: number): string =>
    `has ${columns} columns; a view binds a table of at most ${VIEW_MAX_COLUMNS}, so make a smaller table first`;

/** Column names as keys, one per column: a repeated name takes a numeric suffix (`total`, `total.1`), since a row object
 *  would otherwise keep only the last of them. */
function keyNames(columns: readonly string[]): string[] {
    const taken = new Set(columns.map(String)), seen = new Set<string>();
    return columns.map((c) => {
        const base = String(c);
        let name = base;
        for (let k = 1; seen.has(name) || (name !== base && taken.has(name)); k++) name = `${base}.${k}`;
        seen.add(name);
        return name;
    });
}

/** A cell as JSON holds it: a number JSON cannot write (NaN, Infinity) is null, as it is once a message carried it. */
const cellOf = (v: TableCell | undefined): TableCell => v === undefined || (typeof v === "number" && !Number.isFinite(v)) ? null : v;

/**
 * A table as a view's `data`: its first rows as objects keyed by column name, copied, so nothing is shared with the
 * table held. A short row's missing cells are null; a column named `__proto__` is a key like any other.
 * @param {TableSource} t The table.
 * @param {number} [most] The most rows to bind.
 * @returns {{ data: TableData; total: number }} The data, and the source's row count.
 */
export function bindTable(t: TableSource, most = VIEW_MAX_ITEMS): { data: TableData; total: number } {
    const columns = keyNames(t.columns);
    const rows = t.rows.slice(0, most).map((r) => Object.fromEntries(columns.map((c, j) => [c, cellOf(r[j])])) as Record<string, TableCell>);
    return { data: { columns, rows }, total: Math.max(t.rowCount ?? 0, t.rows.length) };
}

/** The totals of a bound table's data: its `rows` array counts the source's rows. */
export const tableTotals = (data: unknown, total: number): Totals => new Map([[(data as TableData).rows, total]]);

/** `data` where it is iterated, read as `data.rows`; every other chain as it is. */
const rowsOf = (c: Chain): Chain => c.root === "data" && !c.parts.length ? { ...c, parts: [{ key: "rows", optional: false }], text: "data.rows" } : c;

/**
 * A level-1 result as it reads a TABLE: `data.map(...)` is `data.rows.map(...)`. Models iterate a table as the array of
 * rows it is in most libraries, and `{ columns, rows }` has no other reading of it. The compile and the draw both apply
 * it, only where the output is a table, before the level-2 check, so both spellings are one checked tree; a JSON value
 * that merely has the keys `columns` and `rows` is not a table and is read as written.
 * @param {Level1} l1 The level-1 result.
 * @returns {Level1} The result with every iteration over bare `data` reading its rows.
 */
export function readAsTable(l1: Level1): Level1 {
    const node = (n: ViewNode): ViewNode => n.k === "map" ? { ...n, over: rowsOf(n.over), body: node(n.body) }
        : n.k === "el" ? { ...n, children: n.children.map(node) } : n;
    return {
        ...l1,
        chains: l1.chains.map((u) => ({ ...u, chain: u.need === "array" ? rowsOf(u.chain) : u.chain, scope: u.scope.map((s) => ({ ...s, over: rowsOf(s.over) })) })),
        ...(l1.tree ? { tree: node(l1.tree) } : {}),
    };
}
