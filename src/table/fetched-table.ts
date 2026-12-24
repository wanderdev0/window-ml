// fetched-table.ts — ml.table over a URL the run already fetched: the whole table, or a refusal that says why not.

// The one rule for the three readers of a fetch cache (worker-tools.ts `workerTableRead`, ml-python.ts `_hoistTable`,
// ml-table.ts `readSource`). The cache keeps at most the first 200,000 rows and 8 MB of text of a large body; the whole
// body is in the value store, under the result's `valueKey`. A prefix is never handed over as the table.

import type { FetchResult, TableCell, TableLike } from "../contract/contract-fetch";
import { tableFromDelimited, MAX_TABLE_ROWS } from "./table-data";
import { LOG_TABLE_ROWS } from "./table-preview";

/** The most bytes a DELIMITED table body (CSV/TSV, by its media type or extension) is read to (sw-fetch.ts). The page still
 *  gets only the first `FETCH_URL_MAX` as text; the rest is read so the whole body can go to the value store, where a table
 *  past the text cap is exactly what a pointer read needs. Past this it is a prefix like any other text, and nothing is
 *  stored. In decimal megabytes, as the refusal below prints it. */
export const FETCH_TABLE_MAX = 64_000_000;
/** Rows parsed for the column names of a stored body read with its own delimiter or header. */
const HEAD_ROWS = 200;

/** How a caller asked for delimited text to be read. */
export interface FetchedTableOpts { raw?: boolean; delimiter?: string; header?: boolean }

/** A fetched table, whole: its rows, or the stored body that has them all (with the prefix the cache holds, for a view). */
export type FetchedTable =
    | { kind: "rows"; table: TableLike }
    | { kind: "stored"; key: string; columns: string[]; delimiter?: string; headerless?: boolean; raw?: boolean; preview: TableCell[][]; rowCount?: number };

/** Whether a table holds fewer rows than it says its source has. */
export const isPrefix = (t: TableLike): boolean => !!t.truncated || (t.shape?.[0] ?? 0) > t.rows.length;

/**
 * Read a cached fetch as a whole table.
 * @param cached the fetch, whose `table` is set
 * @param call the call as the refusal quotes it, e.g. `ml.table("https://…")`
 * @param opts the caller's raw, delimiter and header
 * @returns the rows, or the stored body's key and how to read it
 * @throws when only a prefix is held, or the options do not apply to the format
 */
export function fetchedTable(cached: FetchResult & { table: TableLike }, call: string, opts: FetchedTableOpts): FetchedTable {
    const own = cached.table, delimited = cached.type === "csv" && typeof cached.text === "string";
    const overridden = !!opts.raw || opts.delimiter !== undefined || opts.header !== undefined;
    if (overridden && !delimited) throw new Error(`${call}: it is ${cached.type}, which names its own columns and types, so raw, delimiter and header do not apply. Drop them.`);
    const given = { ...(opts.delimiter !== undefined ? { delimiter: opts.delimiter } : {}), ...(opts.header !== undefined ? { header: opts.header } : {}) };
    if (!cached.truncated && !isPrefix(own)) {
        // The cache's parse is the table; a caller's own delimiter, header or raw parses its text again for this call.
        if (!overridden) return { kind: "rows", table: own };
        const t = tableFromDelimited(cached.text, { raw: !!opts.raw, ...given });
        if (!isPrefix(t)) return { kind: "rows", table: t };
    }
    if (!cached.valueKey) {
        const why = cached.truncated && cached.bodyLines === undefined
            ? `the file was clipped at the ${FETCH_TABLE_MAX / 1_000_000} MB a fetch reads of one`
            : "its whole copy was not kept";
        throw new Error(`${call}: it was not read whole, so nothing from it was used: ${why}, and only its first ${own.rows.length.toLocaleString("en-US")} rows are held.`);
    }
    // The names come from the head, as the caller asked for it to be read; a header the caller did not name stays as the
    // whole parse decided it, unless the delimiter changed what the columns are.
    const head = overridden
        ? tableFromDelimited(cached.text, { raw: true, maxRows: HEAD_ROWS, delimiter: own.delimiter, ...(opts.delimiter === undefined ? { header: !own.headerless } : {}), ...given })
        : own;
    // The log's rows are the ones this call reads: the same text under the same delimiter, header and raw. A text clipped
    // at the cap ends inside a record, so a parse that got to its end drops the last one, as the cache's own parse did.
    let preview = own.rows;
    if (overridden) {
        const t = tableFromDelimited(cached.text, { raw: !!opts.raw, maxRows: LOG_TABLE_ROWS, delimiter: head.delimiter, header: !head.headerless });
        preview = cached.truncated && !isPrefix(t) ? t.rows.slice(0, -1) : t.rows;
    }
    // The source's records are counted once, by the cache's parse: a header line is one of them, or it is not. Another
    // delimiter can join or split lines at its quotes, so there the count is left out and the log says "first rows".
    const total = own.shape?.[0], recount = head.delimiter !== own.delimiter;
    const rowCount = typeof total !== "number" || recount ? undefined : total + (own.headerless ? 0 : 1) - (head.headerless ? 0 : 1);
    return {
        kind: "stored", key: cached.valueKey, columns: [...head.columns], preview, ...(rowCount !== undefined ? { rowCount } : {}),
        ...(head.delimiter ? { delimiter: head.delimiter } : {}), ...(head.headerless ? { headerless: true } : {}), ...(opts.raw ? { raw: true } : {}),
    };
}

/**
 * A Google Sheet's parse, whole: past the rows a Sheet read keeps it is refused with its own count.
 * @param t the parse
 * @param call the call as the refusal quotes it
 * @returns `t`
 */
export function wholeSheet(t: TableLike, call: string): TableLike {
    if (isPrefix(t)) throw new Error(`${call}: it was not read whole, so nothing from it was used: the sheet has ${t.shape[0].toLocaleString("en-US")} rows, and ml.table reads a sheet of at most ${MAX_TABLE_ROWS.toLocaleString("en-US")}.`);
    return t;
}
