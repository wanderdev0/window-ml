// xlsx-dates.ts — whether a workbook's number format draws a date, and the date a stored day count stands for (XLSX_PREVIEW.md, "What a cell shows").

/** The built-in formats that are a date in every locale. */
const BUILTIN = new Set([14, 15, 16, 17, 22]);

/**
 * Whether a number under this format is drawn as a date: a built-in date format, or a custom one with a `y` or `d`
 * outside quotes, brackets and escapes in its first section. An elapsed time (`[h]`) and a format that picks its section by
 * a condition are not.
 * @param id the format's number
 * @param code the format's text when the workbook defines it
 */
export function isDateFormat(id: number, code: string | undefined): boolean {
    if (code === undefined) return BUILTIN.has(id);
    let first = "";
    for (let i = 0; i < code.length && code[i] !== ";"; i++) {
        const c = code[i]!;
        if (c === '"') { const end = code.indexOf('"', i + 1); if (end < 0) break; i = end; }
        else if (c === "\\" || c === "_" || c === "*") i++;   // the next character is drawn, or gives its width
        else if (c === "[") {
            const end = code.indexOf("]", i + 1);
            if (end < 0) return false;
            if (/^(?:[<>=]|h+$|m+$|s+$)/i.test(code.slice(i + 1, end))) return false;
            i = end;
        } else first += c;
    }
    return /[yd]/i.test(first) && !/^general$/i.test(first.trim());
}

const DAY = 86_400_000;
/** The day before the first valid count in each system: 1900 counts a 29 February that did not exist, so its counts are
 *  true only from 61 on, where day 0 is 1899-12-30. */
const EPOCH_1900 = Date.UTC(1899, 11, 30), EPOCH_1904 = Date.UTC(1904, 0, 1);
const LAST = Date.UTC(10000, 0, 1);

/**
 * A stored day count as `2026-12-24`, with its time when it has one, to the second; null when it is no date we can name:
 * negative, under 61 in the 1900 system, or past the year 9999.
 * @param stored the number as the cell stores it
 * @param from1904 the workbook's 1904 flag
 */
export function dateOf(stored: string, from1904: boolean): string | null {
    if (!/^\+?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(stored)) return null;
    const n = Number(stored);
    if (!Number.isFinite(n) || (!from1904 && n < 61) || n > 3_000_000) return null;
    const ms = (from1904 ? EPOCH_1904 : EPOCH_1900) + Math.round(n * (DAY / 1000)) * 1000;
    if (ms >= LAST) return null;
    const iso = new Date(ms).toISOString();
    const time = iso.slice(11, 19);
    return time === "00:00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time.endsWith(":00") ? time.slice(0, 5) : time}`;
}
