// page-table-caps.ts — how large a table read from a page's DOM may be, the size it takes on the wire, and the refusal when it is larger.

// Shared by the page's reader (dom.ts `extractTable`, ml-python.ts `_resolveTable`) and the worker that checks the
// page's answer (worker-page-read.ts), so a table the page accepts is one the worker takes: ml.table hands over a whole
// table or none.

/** The most columns, rows, cells and characters a page table may have, and the longest text. `rows` bounds the row
 *  count on its own: an empty row holds no cell, so the cell cap alone let a page send millions. */
export const PAGE_TABLE_CAPS = { columns: 2_000, rows: 1_000_000, cells: 4_000_000, cell: 100_000, html: 16_000_000 } as const;

/** The most bytes a page table may take as a message. Chrome drops a message over 64 MiB with no word to its sender, so
 *  this stays well under it; the text cap alone does not, since one character can take six bytes. */
export const PAGE_TABLE_WIRE_MAX = 48_000_000;

/** How long the page's own walk of a table may take, inside the worker's bound on the whole answer (`PAGE_READ_MS`). */
export const PAGE_WALK_MS = 10_000;

const PLAIN = /^[\x20\x21\x23-\x5b\x5d-\x7f]*$/;

/**
 * The bytes a string takes inside a JSON message, without its quotes: an escape is counted as written, anything past
 * ASCII as UTF-8, a lone surrogate as its six-byte escape.
 * @param s the string
 * @returns its size in bytes
 */
export function jsonBytes(s: string): number {
    if (PLAIN.test(s)) return s.length;
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c === 0x22 || c === 0x5c) n += 2;
        else if (c < 0x20) n += c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6;
        else if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdfff) {
            const next = c < 0xdc00 ? s.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) { n += 4; i++; } else n += 6;
        } else n += 3;
    }
    return n;
}

/** A table that cannot be handed over whole. `why` completes "it …"; the reader that knows the source's name says the
 *  whole sentence ({@link notReadWhole}). */
export class TableNotWhole extends Error {
    constructor(readonly why: string) { super(notReadWhole("the table", why)); this.name = "TableNotWhole"; }
}

/**
 * The sentence for a page table that was refused rather than cut.
 * @param source what the caller named, already quoted or worded
 * @param why the limit it passed, completing "it …"
 * @returns the sentence
 */
export const notReadWhole = (source: string, why: string): string =>
    `ml.table: ${source} was not read whole, so nothing from it was used: it ${why}. Name a smaller table, or read the rows you need from the DOM.`;

const count = (n: number): string => n.toLocaleString("en-US");

/** Counts what a walk of a page table has read, and throws {@link TableNotWhole} at the first limit it passes. */
export class TableMeter {
    private rows = 0; private cells = 0; private chars = 0; private bytes = 0; private ticks = 0;
    /**
     * @param now the clock, in milliseconds
     * @param end when the walk must be over; a table's second pass counts afresh and keeps the first one's
     */
    constructor(private readonly now: () => number, readonly end: number = now() + PAGE_WALK_MS) {}
    /** The bytes counted so far: never fewer than the read table's message takes. */
    get size(): number { return this.bytes; }
    /** One more step of the walk: the clock is read every 1,024th. */
    tick(): void { if ((++this.ticks & 1023) === 0 && this.now() > this.end) throw new TableNotWhole("took too long to read"); }
    /** One more row. */
    row(): void {
        this.tick();
        if (++this.rows > PAGE_TABLE_CAPS.rows) throw new TableNotWhole(`has more than ${count(PAGE_TABLE_CAPS.rows)} rows`);
        this.bytes += 3;
    }
    /** `n` more cells. */
    add(n: number): void { if ((this.cells += n) > PAGE_TABLE_CAPS.cells) throw new TableNotWhole(`has more than ${count(PAGE_TABLE_CAPS.cells)} cells`); }
    /** A row's width. */
    width(n: number): void { if (n > PAGE_TABLE_CAPS.columns) throw new TableNotWhole(`has more than ${count(PAGE_TABLE_CAPS.columns)} columns`); }
    /** A cell's text, read. Five bytes at least: a blank cell of a number column travels as `null,`. */
    text(s: string): string {
        this.tick();
        if (s.length > PAGE_TABLE_CAPS.cell) throw new TableNotWhole(`has a cell of more than ${count(PAGE_TABLE_CAPS.cell)} characters`);
        if ((this.chars += s.length) > PAGE_TABLE_CAPS.html) throw new TableNotWhole(`has more than ${count(PAGE_TABLE_CAPS.html)} characters of text`);
        if ((this.bytes += Math.max(5, jsonBytes(s) + 3)) > PAGE_TABLE_WIRE_MAX) throw new TableNotWhole(`takes more than ${count(PAGE_TABLE_WIRE_MAX)} bytes to hand over`);
        return s;
    }
}

/**
 * A table's HTML, for the reader that takes merged cells, when it is small enough to hand over.
 * @param html the HTML
 * @returns it, unchanged
 * @throws TableNotWhole when it is over a limit
 */
export function wholeHtml(html: string): string {
    if (html.length > PAGE_TABLE_CAPS.html) throw new TableNotWhole(`has merged or nested cells and more than ${count(PAGE_TABLE_CAPS.html)} characters of HTML`);
    if (jsonBytes(html) > PAGE_TABLE_WIRE_MAX) throw new TableNotWhole(`takes more than ${count(PAGE_TABLE_WIRE_MAX)} bytes to hand over`);
    return html;
}
