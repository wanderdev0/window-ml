// Scan model-written strings (esp. exec source) for invisible / bidi / format-
// control characters — the vector for Trojan-Source and homoglyph prompt-injection.
// Surfaced in the approval prompt so a human can catch a hidden payload before
// allowing a call. Pure; bundled into injected.js.

const SUSPICIOUS_CHARS: { [key: number]: string } = {
    0x202A: "LEFT-TO-RIGHT EMBEDDING", 0x202B: "RIGHT-TO-LEFT EMBEDDING",
    0x202C: "POP DIRECTIONAL FORMATTING", 0x202D: "LEFT-TO-RIGHT OVERRIDE",
    0x202E: "RIGHT-TO-LEFT OVERRIDE", 0x2066: "LEFT-TO-RIGHT ISOLATE",
    0x2067: "RIGHT-TO-LEFT ISOLATE", 0x2068: "FIRST STRONG ISOLATE",
    0x2069: "POP DIRECTIONAL ISOLATE", 0x200E: "LEFT-TO-RIGHT MARK",
    0x200F: "RIGHT-TO-LEFT MARK", 0x061C: "ARABIC LETTER MARK",
    0x200B: "ZERO WIDTH SPACE", 0x200C: "ZERO WIDTH NON-JOINER",
    0x200D: "ZERO WIDTH JOINER", 0x2060: "WORD JOINER",
    0xFEFF: "ZERO WIDTH NO-BREAK SPACE (BOM)", 0x00AD: "SOFT HYPHEN",
    0x180E: "MONGOLIAN VOWEL SEPARATOR"
};

/**
 * Scan a string for suspicious/bidi/format-control characters.
 * Returns [{ index, code, name }]. Also flags other C0/C1 control chars
 * (except tab/newline/CR, which are normal).
 *
 * @param {string} str The string to scan.
 * @returns {Array<{index: number, code: string, name: string}>} Array of findings.
 */
export const suspiciousChars = (str: string): { index: number; code: string; name: string }[] => {
    const out: { index: number; code: string; name: string }[] = [];
    const s = String(str == null ? "" : str);
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        let name = SUSPICIOUS_CHARS[code];
        if (!name && (code <= 0x08 || code === 0x0B || code === 0x0C ||
            (code >= 0x0E && code <= 0x1F) || (code >= 0x7F && code <= 0x9F))) {
            name = "CONTROL CHARACTER";
        }
        if (name) out.push({ index: i, code: "U+" + code.toString(16).toUpperCase().padStart(4, "0"), name });
    }
    return out;
};

/** Characters that draw nothing or change how the text around them reads: format controls (bidi, zero-width, tag
 *  characters), every default-ignorable code point (soft hyphen, variation selectors, Hangul fillers), private use. */
export const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}]/gu;

/** The characters an approval surface shows as a marker: every one of {@link INVISIBLE}, the control characters but the line
 *  feed and the tab (C0, DEL, C1), the line and paragraph separators, and half of a surrogate pair on its own. The ONE class both written forms and the warning
 *  read. `INVISIBLE` stays its own: it decides what a path, a tool id or a package card strips. */
const MARKED = `[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u2028\\u2029\\p{Cs}]|${INVISIBLE.source}`;
/** Either a whole emoji sequence on Unicode's fixed list, longest first, which is drawn as it is (a joiner or a selector inside it
 *  is part of the picture), or, as group 1, one marked character. The list is the engine's Unicode version, so a sequence newer
 *  than the engine is marked; an engine without the list (no `v` flag) marks the characters inside every sequence. */
const markedOr = (chars: string): RegExp => {
    try { return new RegExp(`\\p{RGI_Emoji}|(${chars})`, "gv"); } catch { return new RegExp(`(${chars})`, "gu"); }
};
const MARKED_TEXT = markedOr(MARKED);
const MARKED_LINE = markedOr(`[\\n\\t]|${MARKED}`);

/** How a marked character is written: `⟨U+202E⟩` in prose and code, or `\u202e` inside JSON text, where a typed backslash is
 *  doubled, so the escape is unambiguous and the text still parses to the same value. */
export type MarkForm = "prose" | "json";

/**
 * The marker for one character.
 * @param char one code point
 * @param form the written form
 */
export function controlMark(char: string, form: MarkForm = "prose"): string {
    if (form === "prose") return `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;
    const quoted = JSON.stringify(char).slice(1, -1);
    return quoted !== char ? quoted : char.split("").map((u) => `\\u${u.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
}

/**
 * Text cut into what is drawn as it is and the markers, so a surface with elements can give each marker its own.
 * Astral code points (the tag characters a model reads as text) are matched whole.
 * @param text the exact text
 * @param form the written form
 * @param line the surface is one line: a line feed and a tab are marked too
 */
export function markedParts(text: string, form: MarkForm = "prose", line = false): { text: string; mark?: true }[] {
    const out: { text: string; mark?: true }[] = [];
    let at = 0;
    for (const m of text.matchAll(line ? MARKED_LINE : MARKED_TEXT)) {
        if (m[1] === undefined) continue;   // a listed emoji sequence
        if (m.index > at) out.push({ text: text.slice(at, m.index) });
        out.push({ text: controlMark(m[0], form), mark: true });
        at = m.index + m[0].length;
    }
    if (at < text.length) out.push({ text: text.slice(at) });
    return out;
}

const joined = (text: string, form: MarkForm, line: boolean): string => markedParts(text, form, line).map((p) => p.text).join("");

/**
 * Text with every control, direction and invisible character written as `⟨U+202E⟩`, so it reads as it is (3.2). For a
 * surface of several lines: the line feed and the tab stay.
 * @param text the text
 * @returns the same text, with those characters shown
 */
export const visibleControls = (text: string): string => joined(text, "prose", false);

/** {@link visibleControls} for a surface of one line: the line feed and the tab are shown too. */
export const visibleControlsLine = (text: string): string => joined(text, "prose", true);

/** {@link visibleControls} for JSON text: the same characters, each as the escape JSON has for it. */
export const visibleEscapes = (text: string): string => joined(text, "json", false);

/** Every string a value holds, keys included, at every depth. A value that holds itself is read once. */
function stringsIn(v: unknown): string[] {
    const out: string[] = [], seen = new Set<object>(), todo: unknown[] = [v];
    while (todo.length) {
        const x = todo.pop();
        if (typeof x === "string") out.push(x);
        else if (x && typeof x === "object" && !seen.has(x)) {
            seen.add(x);
            // Pushed backwards, so they are read in the order they are written.
            for (const [k, m] of Object.entries(x).reverse()) { todo.push(m); if (!Array.isArray(x)) todo.push(k); }
        }
    }
    return out;
}

/** What the warning calls a marked character. */
function markedName(c: string): string {
    const n = c.codePointAt(0) ?? 0;
    return SUSPICIOUS_CHARS[n] ?? (n === 0x2028 ? "LINE SEPARATOR" : n === 0x2029 ? "PARAGRAPH SEPARATOR" : n <= 0x9F ? "CONTROL CHARACTER" : "INVISIBLE CHARACTER");
}

/**
 * Generate a warning banner for the approval prompt when any key or string of the args, at any depth, holds a character an
 * approval surface marks ({@link visibleControls}): it counts exactly what is drawn as a marker.
 *
 * @param {Object} args The arguments object to check.
 * @returns {string} Warning banner if suspicious chars found, empty string otherwise.
 */
export const suspiciousArgsWarning = (args: unknown): string => {
    const found = stringsIn(args).flatMap((s) => [...s.matchAll(MARKED_TEXT)].flatMap((m) => m[1] ?? []));
    if (!found.length) return "";
    const names = [...new Set(found.map(markedName))].slice(0, 4).join(", ");
    return `⚠ WARNING: ${found.length} hidden/suspicious character(s) — ${names} ` +
        `— possible prompt-injection. Inspect carefully before allowing.\n\n`;
};
