// records-table.ts — ml.table over a JSON list of records: the one reader for a fetched body, a file, an array in hand and a pointer.

// The rule (docs/spec/ML_TABLE.md, "A JSON list of records"): a list whose every element is a plain object with one plain
// value per field is a table, and anything else is refused with nothing read from it. Only own DATA properties are read,
// so no getter runs. A refusal prints field names and positions, never a value.

import type { TableCell, TableLike } from "../contract/contract-fetch";
import { markedParts } from "../agent/security";
import { PAGE_TABLE_CAPS, TableMeter, TableNotWhole } from "./page-table-caps";
import { tableOf } from "./table-data";

/** The longest field name a refusal prints, and the most names it lists. */
const NAME_MAX = 64, NAMES_LISTED = 5;
/** The most inner fields of a nested object looked at for one to suggest. */
const INNER_LOOKED_AT = 20;

/** A field a cell cannot hold, by its place among the columns. `inner` is a flat field that every value of it has. */
interface NestedField { name: string; at: number; inner?: string }

/** What a list of records was refused for: the reason, and what the suggested code has to deal with. */
export interface RecordsFault {
    /** Completes "it was not read, because …". */
    why: string;
    /** Fields holding a whole number past 2^53, which JavaScript may already have rounded. */
    long: { name: string; at: number }[];
    nested: NestedField[];
    /** The first list of records inside an object, when the value is one. */
    list?: string;
}

/** A value that is not a list of flat records. */
export class NotRecords extends Error {
    constructor(readonly fault: RecordsFault) { super(`it was not read, because ${fault.why}.`); this.name = "NotRecords"; }
}

const count = (n: number): string => n.toLocaleString("en-US");
const own = (o: object, k: string): PropertyDescriptor | undefined => Object.getOwnPropertyDescriptor(o, k);
/** A list's length by its own descriptor, so a Proxy's get trap does not run; 0 when the Proxy answers no number. */
const lengthOf = (list: unknown[]): number => { const n: unknown = own(list, "length")?.value; return typeof n === "number" ? n : 0; };

/** Whether a text can be quoted whole in a refusal: short, and every character of it shows. */
const printable = (s: string, max: number): boolean => s.length <= max && !markedParts(s, "prose", true).some((p) => p.mark);

/** A field in a sentence: its quoted name, or its place when the name cannot be shown. */
const fieldSaid = (name: string, at: number): string => printable(name, NAME_MAX) ? JSON.stringify(name)
    : `field ${at + 1} (its name ${name.length > NAME_MAX ? `is ${count(name.length)} characters` : "holds characters that do not show"})`;

const listed = (fields: { name: string; at: number }[]): string =>
    fields.slice(0, NAMES_LISTED).map((f) => fieldSaid(f.name, f.at)).join(", ") + (fields.length > NAMES_LISTED ? ` and ${count(fields.length - NAMES_LISTED)} more` : "");

/** An object whose prototype is null or has none of its own: a literal's or `JSON.parse`'s in any realm, `Object.create(null)`'s; an ordinary class's instance is not one. */
function isPlain(v: unknown): v is object {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
    const p = Object.getPrototypeOf(v);
    return p === null || Object.getPrototypeOf(p) === null;
}

const kindOf = (v: unknown): string => v === null ? "null" : v === undefined ? "missing" : Array.isArray(v) ? "a list"
    : typeof v === "object" ? "an object" : typeof v === "function" ? "a function" : typeof v === "boolean" ? "true or false"
        : typeof v === "string" ? "text" : `a ${typeof v}`;

const isLong = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && !Number.isSafeInteger(v);
/** A value a cell holds as it is. */
const isFlat = (v: unknown): boolean => v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v) && !isLong(v));

const refuse = (why: string, more: Partial<RecordsFault> = {}): never => { throw new NotRecords({ why, long: [], nested: [], ...more }); };

/** Refuse a value that is not a list, naming the lists of records an object holds. */
function notAList(value: unknown): never {
    if (!isPlain(value)) return refuse(`it is ${kindOf(value)}, not a list of records`);
    const lists: { name: string; n: number; at: number }[] = [];
    Object.keys(value).forEach((name, at) => {
        const v = own(value, name)?.value as unknown;
        if (Array.isArray(v) && isPlain(own(v, "0")?.value)) lists.push({ name, n: lengthOf(v), at });
    });
    if (!lists.length) return refuse("it is an object, not a list of records");
    const said = lists.slice(0, NAMES_LISTED).map((l) => `${fieldSaid(l.name, l.at)} (${count(l.n)})`).join(", ");
    const list = lists.find((l) => printable(l.name, NAME_MAX))?.name;
    return refuse(`it is an object, not a list. Its lists of records: ${said}${lists.length > NAMES_LISTED ? ` and ${count(lists.length - NAMES_LISTED)} more` : ""}`, list === undefined ? {} : { list });
}

/** What is known of one column while the records are read. `inner`: the flat fields every nested value so far has. */
interface Column { at: number; long?: true; nested?: true; scalar?: true; inner?: string[] }

/** The flat, printable fields of a nested value, or none when it is a list or a class's instance. */
function innerFields(v: object): string[] {
    if (!isPlain(v)) return [];
    return Object.keys(v).slice(0, INNER_LOOKED_AT).filter((k) => printable(k, NAME_MAX) && isFlat(own(v, k)?.value));
}

/** Note a nested value on its column: a field is worth suggesting only if it is flat in every one of them. */
function noteNested(c: Column, v: object): void {
    c.inner = c.nested ? c.inner!.filter((k) => isPlain(v) && isFlat(own(v, k)?.value)) : innerFields(v);
    c.nested = true;
}

/**
 * Read a list of records as a table: the columns are every name, in the order first seen, and a record without one has
 * null there. Nothing is cast. The answer's arrays are new.
 * @param value the parsed JSON, or a list in hand
 * @param now the clock, for the limit on how long the read may take
 * @returns the whole table
 * @throws NotRecords when it is not a list of flat records; TableNotWhole when it is past a limit of a table
 */
export function recordsTable(value: unknown, now: () => number = () => performance.now()): TableLike {
    if (!Array.isArray(value)) return notAList(value);
    const n = lengthOf(value);
    if (!n) return refuse("the list is empty, so it has no columns");
    if (n > PAGE_TABLE_CAPS.rows) throw new TableNotWhole(`has more than ${count(PAGE_TABLE_CAPS.rows)} rows`);
    const meter = new TableMeter(now), columns = new Map<string, Column>(), rows: TableCell[][] = [];
    let filled = 0;
    for (let i = 0; i < n; i++) {
        const slot = own(value, String(i));
        if (slot && !("value" in slot)) return refuse(`item ${count(i + 1)} is computed by a getter, which is not run`);
        const record = slot?.value as unknown;
        if (!isPlain(record)) return refuse(record !== null && typeof record === "object" && !Array.isArray(record)
            ? `item ${count(i + 1)} is an object of a class, not a plain record` : `item ${count(i + 1)} is ${kindOf(record)}, not a record`);
        meter.row();
        const row: TableCell[] = [];
        for (const name of Object.keys(record)) {
            let c = columns.get(name);
            if (!c) { meter.width(columns.size + 1); meter.text(name); columns.set(name, c = { at: columns.size }); }
            row[c.at] = cell(record, name, c, i, meter);
            filled++;
        }
        // The table is rectangular, so a name only one record has costs a cell in every row.
        if (columns.size * n > PAGE_TABLE_CAPS.cells) throw new TableNotWhole(`has more than ${count(PAGE_TABLE_CAPS.cells)} cells`);
        rows.push(row);
    }
    const all = [...columns].map(([name, c]) => ({ name, ...c }));
    if (!all.length) return refuse("its records have no fields, so it has no columns");
    const long = all.filter((c) => c.long).map(({ name, at }) => ({ name, at }));
    const nested = all.filter((c) => c.nested).map(({ name, at, inner, scalar }): NestedField => ({ name, at, ...(inner?.length && !scalar ? { inner: inner[0] } : {}) }));
    if (long.length || nested.length) return refuse([
        ...(nested.length ? [`${listed(nested)} ${nested.length > 1 ? "hold" : "holds"} an object or a list, not one value`] : []),
        ...(long.length ? [`${listed(long)} ${long.length > 1 ? "hold" : "holds"} a whole number too large to keep exactly here`] : []),
    ].join(", and "), { long, nested });
    for (let blank = columns.size * n - filled; blank > 0; blank--) meter.text("");
    for (const row of rows) for (let c = 0; c < columns.size; c++) row[c] ??= null;
    return tableOf([...columns.keys()], rows);
}

/** One field's value as a cell. A value two refusals share is noted on its column, so both are said at once. */
function cell(record: object, name: string, c: Column, i: number, meter: TableMeter): TableCell {
    const d = own(record, name), where = (): string => `${fieldSaid(name, c.at)} in item ${count(i + 1)}`;
    if (d && !("value" in d)) return refuse(`${where()} is computed by a getter, which is not run`);
    const v = d?.value as unknown;
    if (v === undefined || v === null) { meter.text(""); return null; }
    if (typeof v === "object") { meter.text(""); noteNested(c, v); return null; }
    c.scalar = true;
    if (typeof v === "number" && !Number.isFinite(v)) return refuse(`${where()} is not a finite number`);
    if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") return refuse(`${where()} is ${kindOf(v)}, which a cell cannot hold`);
    if (isLong(v)) c.long = true;
    meter.text(String(v));
    return v;
}

// --- the code a refusal suggests ---

/** Where the suggested code runs. `value` is an expression for the parsed value and `text`, where there is one, for its JSON text. */
export type RecordsHost = { lang: "js"; value: string; text?: string } | { lang: "python"; text: string };

/** The longest source a suggestion quotes. */
const SOURCE_MAX = 1000;

/**
 * A text from outside as a string literal that is the same string in JavaScript and in Python, or null when it holds a
 * character that does not show or half of one, where the two languages differ.
 * @param s the text
 * @param max the longest one quoted
 */
export const codeLiteral = (s: string, max: number = SOURCE_MAX): string | null => printable(s, max) ? JSON.stringify(s) : null;

/** The reviver that keeps a long whole number's digits as text. */
const KEEP_DIGITS = "(k, v, c) => typeof v === \"number\" && Number.isInteger(v) && !Number.isSafeInteger(v) ? c.source : v";

/** The records of `list` with every field in `fault` made one plain value. */
function flattened(list: string, fault: RecordsFault, digitsKept: boolean): string {
    const long = digitsKept ? [] : fault.long.filter((l) => !fault.nested.some((x) => x.at === l.at));
    const names = [...fault.nested, ...long];
    if (names.length > NAMES_LISTED || names.some((f) => !printable(f.name, NAME_MAX))) {
        const longCase = !digitsKept && fault.long.length ? "typeof v === \"number\" && Number.isInteger(v) && !Number.isSafeInteger(v) ? String(v) : " : "";
        return `${list}.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, ${longCase}v !== null && typeof v === "object" ? JSON.stringify(v) : v])))`;
    }
    // A computed key, so that a field named __proto__ is a field.
    const isAlsoLong = (at: number): boolean => !digitsKept && fault.long.some((l) => l.at === at);
    const parts = names.map((f) => {
        const key = JSON.stringify(f.name), at = `r[${key}]`, inner = (f as NestedField).inner;
        if (inner !== undefined) return `[${key}]: ${at}?.[${JSON.stringify(inner)}]`;
        const text = isAlsoLong(f.at) ? `typeof ${at} === "number" ? String(${at}) : ${at}` : at;
        return `[${key}]: ${fault.nested.some((x) => x.at === f.at) ? `${at} !== null && typeof ${at} === "object" ? JSON.stringify(${at}) : ${text}` : text}`;
    });
    return `${list}.map((r) => ({ ...r, ${parts.join(", ")} }))`;
}

/**
 * What to run instead, for a refusal code can get past: one sentence with code that reads the same source, or "" when
 * there is none (a mixed or empty list, a value that is no list).
 * @param fault what was refused
 * @param host where the code runs and how it reaches the source
 * @returns the sentence, with a leading space, or ""
 */
export function recordsWayOut(fault: RecordsFault, host: RecordsHost): string {
    const { long, nested, list } = fault;
    if (!long.length && !nested.length && list === undefined) return "";
    if (host.lang === "python") {
        const loaded = `json.loads(${host.text})${list === undefined ? "" : `[${JSON.stringify(list)}]`}`;
        const digits = long.length ? ", which keeps every digit" : "";
        return ` After \`import json\`, use pd.${nested.length || list !== undefined ? "json_normalize" : "DataFrame"}(${loaded})${digits}.`;
    }
    if (list !== undefined) return ` Use ml.table(${host.value}[${JSON.stringify(list)}]).`;
    const digitsKept = long.length > 0 && host.text !== undefined;
    const base = digitsKept ? `JSON.parse(${host.text}, ${KEEP_DIGITS})` : host.value;
    const code = nested.length || !digitsKept ? flattened(base, fault, digitsKept) : base;
    const note = long.length ? digitsKept ? ", which keeps every digit as text" : ". A long number is already rounded in JavaScript; parse the JSON text with a reviver that returns context.source if every digit matters" : "";
    return ` Use ml.table(${code})${note}.`;
}

// --- one call's read ---

/** Why `raw`, `delimiter` and `header` are refused for a JSON source; completes "ml.table(…): ". */
export const RECORDS_OPTIONS = "it is JSON, which names its own fields and types, so raw, delimiter and header do not apply. Drop them.";

/**
 * How code reaches a source again, for the suggestion of a refusal; null when its name cannot be quoted, so there is none.
 * @param src the source: a fetched URL, an `@tool:` pointer, or a path the cell can open (Python only)
 * @param lang the language of the code that called: `js` is a script with the page's `ml`, whose results have the members used here
 */
export function recordsHost(src: { url: string } | { pointer: string } | { path: string }, lang: "js" | "python"): RecordsHost | null {
    const [kind, name] = "url" in src ? ["fetch", src.url] as const : "pointer" in src ? ["dereference", src.pointer] as const : ["open", src.path] as const;
    const quoted = codeLiteral(name);
    if (quoted === null) return null;
    if (kind === "open") return lang === "python" ? { lang, text: `open(${quoted}).read()` } : null;
    if (lang === "python") return { lang, text: kind === "fetch" ? `ml.fetch(${quoted})["text"]` : `(await ml.dereference(${quoted}))["text"]` };
    const read = `(await ml.${kind}(${quoted}))`;
    return { lang, value: `${read}.json`, text: kind === "fetch" ? `${read}.text` : `String(${read})` };
}

/**
 * {@link recordsTable} for one `ml.table` call: a refusal names the call and, where `host` is given, the code to run instead.
 * @param value the parsed JSON, or a list in hand
 * @param call the call as the refusal quotes it, e.g. `ml.table("https://…")`
 * @param host where the caller's code runs, or null for a refusal that ends at its reason
 * @returns the whole table, in arrays nobody else holds
 */
export function readRecords(value: unknown, call: string, host: RecordsHost | null): TableLike {
    try { return recordsTable(value); }
    catch (e) {
        if (e instanceof NotRecords) throw new Error(`${call}: ${e.message}${host ? recordsWayOut(e.fault, host) : ""}`);
        if (e instanceof TableNotWhole) throw new Error(`${call}: it was not read whole, so nothing from it was used: it ${e.why}.`);
        throw e;
    }
}
