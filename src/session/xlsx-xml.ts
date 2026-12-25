// xlsx-xml.ts — a small scanner over the XML parts of an untrusted workbook: elements, attributes, text and CDATA as events, fed piece by piece, refusing a DOCTYPE, any entity but the five named ones, and anything not well formed. No DOM, no `chrome`, no network.

/** Thrown for a part the scanner does not read; the workbook is then refused. Its text is never shown. */
export class XmlRefusal extends Error {}

/** Elements open at once; a sheet nests about ten. */
const DEPTH_MAX = 256;
/** Characters of one tag with its attributes, or of one entity's name. */
const TAG_MAX = 64 * 1024, ENTITY_MAX = 12;

const NAME = "[A-Za-z_\\u0080-\\uffff][\\w.\\-\\u0080-\\uffff]*";
const QNAME = `${NAME}(?::${NAME})?`;
const OPEN = new RegExp(`^(${QNAME})([\\s\\S]*?)(/?)$`);
const CLOSE = new RegExp(`^/(${QNAME})\\s*$`);
const ATTR = new RegExp(`\\s+(${QNAME})\\s*=\\s*(?:"([^"<]*)"|'([^'<]*)')`, "y");
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** One character reference or named entity, by what stands between `&` and `;`. */
function entity(ref: string): string {
    if (Object.hasOwn(NAMED, ref)) return NAMED[ref]!;
    const m = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(ref);
    const n = m ? parseInt(m[1] ?? m[2]!, m[1] ? 16 : 10) : -1;
    // the characters XML 1.0 allows: no NUL, no other control, no surrogate
    if (n === 9 || n === 10 || n === 13 || (n >= 0x20 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff)) return String.fromCodePoint(n);
    throw new XmlRefusal("an entity that is not one of the five or a character");
}

/** Text with its entities read. An `&` that starts none is refused. */
function unescaped(s: string): string {
    if (!s.includes("&")) return s;
    let out = "", at = 0;
    for (let i = s.indexOf("&"); i >= 0; i = s.indexOf("&", at)) {
        const end = s.indexOf(";", i);
        if (end < 0 || end - i > ENTITY_MAX) throw new XmlRefusal("a bare ampersand");
        out += s.slice(at, i) + entity(s.slice(i + 1, end));
        at = end + 1;
    }
    return out + s.slice(at);
}

/** An element's attributes by name as written, read only when asked for. */
export type XmlAttrs = () => Map<string, string>;

/** What a part's reader hears. `path` is the open elements from the root, the one opening or closing last. A name keeps its
 *  prefix unless it is the root's own, so an element of another vocabulary never reads as the part's. */
export interface XmlEvents {
    open?(path: readonly string[], attrs: XmlAttrs): void;
    text?(path: readonly string[], text: string): void;
    close?(path: readonly string[]): void;
}

/** The attributes in a tag's text after its name. */
function attributes(src: string): Map<string, string> {
    const out = new Map<string, string>();
    ATTR.lastIndex = 0;
    let at = 0;
    for (let m = ATTR.exec(src); m; m = ATTR.exec(src)) {
        if (out.has(m[1]!)) throw new XmlRefusal("an attribute twice");
        out.set(m[1]!, unescaped((m[2] ?? m[3]!).replace(/[\t\n\r]/g, " ")));
        at = ATTR.lastIndex;
    }
    if (src.slice(at).trim()) throw new XmlRefusal("a malformed attribute");
    return out;
}

/** Where the tag opened at `from` ends (its `>`), quotes respected, or -1 when it is not all here. */
function tagEnd(s: string, from: number): number {
    for (let i = from; ;) {
        const gt = s.indexOf(">", i);
        if (gt < 0) return -1;
        // a `>` inside a quoted value does not end the tag; most tags hold none, so look only when a quote is open
        let quote = "", at = i;
        for (; at < gt; at++) { const c = s[at]!; if (quote ? c === quote : c === '"' || c === "'") quote = quote ? "" : c; }
        if (!quote) return gt;
        const shut = s.indexOf(quote, gt);
        if (shut < 0) return -1;
        i = shut + 1;
    }
}

/**
 * A scanner for one part. `write` takes the next piece of the part's bytes, `end` says it is over; either throws an
 * `XmlRefusal`, after which the scanner is not used again.
 * @param on what to call, in document order
 */
export function xmlScanner(on: XmlEvents) {
    const dec = new TextDecoder("utf-8", { fatal: true });
    const path: string[] = [], raw: string[] = [];
    let buf = "", prefix = "", rooted = false, started = false;

    /** The name without the root's own prefix; an element of another vocabulary keeps a `:`, so it matches nothing. */
    const local = (name: string): string => !prefix ? name : name.startsWith(prefix) ? name.slice(prefix.length) : `:${name}`;
    const text = (s: string): void => {
        if (!s) return;
        if (path.length) on.text?.(path, s);
        else if (s.trim()) throw new XmlRefusal("text outside the root");
    };
    const tag = (body: string): void => {
        const c = CLOSE.exec(body);
        if (c) {
            if (raw.pop() !== c[1]) throw new XmlRefusal("a closing tag that closes nothing");
            on.close?.(path);
            path.pop();
            return;
        }
        const o = OPEN.exec(body);
        if (!o) throw new XmlRefusal("a malformed tag");
        const [, name, rest, self] = o as unknown as [string, string, string, string];
        if (rest && !/^\s/.test(rest)) throw new XmlRefusal("a malformed tag");
        if (!path.length) {
            if (rooted) throw new XmlRefusal("two roots");
            rooted = true;
            prefix = name.includes(":") ? name.slice(0, name.indexOf(":") + 1) : "";
        }
        if (path.length >= DEPTH_MAX) throw new XmlRefusal("nested too deep");
        path.push(local(name));
        let read: Map<string, string> | undefined;
        on.open?.(path, () => read ??= attributes(rest));
        if (self) { on.close?.(path); path.pop(); } else raw.push(name);
    };

    /** Read what `buf` holds whole; what may continue in the next piece stays in it. */
    const drain = (last: boolean): void => {
        let at = 0;
        const short = (): boolean => { if (last || buf.length - at > TAG_MAX) throw new XmlRefusal("a tag that does not end"); return true; };
        while (at < buf.length) {
            if (buf[at] !== "<") {
                const lt = buf.indexOf("<", at);
                let end = lt < 0 ? buf.length : lt;
                if (lt < 0 && !last) {   // an entity may be cut by the piece's end
                    const amp = buf.lastIndexOf("&");
                    if (amp >= at && !buf.includes(";", amp)) { if (buf.length - amp > ENTITY_MAX) throw new XmlRefusal("a bare ampersand"); end = amp; }
                }
                text(unescaped(buf.slice(at, end)));
                at = end;
                if (lt < 0) break;
                continue;
            }
            const next = buf[at + 1];
            if (next === undefined && short()) break;
            if (next === "?") {
                const end = buf.indexOf("?>", at);
                if (end < 0 && short()) break;
                const body = buf.slice(at + 2, end);
                const enc = /^xml\s[\s\S]*?\sencoding\s*=\s*["']([^"']*)["']/.exec(body)?.[1];
                if (enc !== undefined && enc.toLowerCase() !== "utf-8") throw new XmlRefusal("an encoding that is not UTF-8");
                at = end + 2;
            } else if (next === "!") {
                if (buf.startsWith("<!--", at)) {
                    const end = buf.indexOf("-->", at + 4);
                    if (end < 0 && short()) break;
                    at = end + 3;
                } else if (buf.startsWith("<![CDATA[", at)) {
                    const end = buf.indexOf("]]>", at + 9);
                    if (end < 0) {   // its text is handed over as it comes; a tail that may start the end mark waits
                        if (last || !path.length) throw new XmlRefusal("a CDATA section that does not end");
                        if (buf.length - at > TAG_MAX) { text(buf.slice(at + 9, -2)); buf = `<![CDATA[${buf.slice(-2)}`; at = 0; }
                        break;
                    }
                    if (!path.length) throw new XmlRefusal("text outside the root");
                    text(buf.slice(at + 9, end));
                    at = end + 3;
                } else if (!last && buf.length - at < 9 && ("<!--".startsWith(buf.slice(at)) || "<![CDATA[".startsWith(buf.slice(at)))) break;
                else throw new XmlRefusal("a declaration");   // <!DOCTYPE, <!ENTITY and the rest
            } else {
                const end = tagEnd(buf, at);
                if (end < 0 && short()) break;
                if (end - at > TAG_MAX) throw new XmlRefusal("a tag too long");
                tag(buf.slice(at + 1, end));
                at = end + 1;
            }
        }
        buf = buf.slice(at);
    };
    const decoded = (piece?: Uint8Array): string => {
        try { return piece ? dec.decode(piece, { stream: true }) : dec.decode(); } catch { throw new XmlRefusal("not UTF-8"); }
    };

    return {
        write(piece: Uint8Array): void { started = true; buf += decoded(piece); drain(false); },
        end(): void {
            buf += decoded();
            drain(true);
            if (buf || raw.length || !rooted || !started) throw new XmlRefusal("not a whole document");
        },
    };
}
