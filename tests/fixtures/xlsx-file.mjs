// xlsx-file.mjs — builds a small `.xlsx` in memory for the workbook reader's rows: the parts of a one-sheet workbook with any of them replaced, and a zip writer that can lie in the ways a hostile file does.
import { deflateRawSync } from "node:zlib";
import { crc32 } from "../../src/crc32.ts";

const enc = new TextEncoder();
const MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const RELS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';

/**
 * A zip of `parts`: name to text or bytes, or to `{ data, store, crc, usize, flags, method, localName, offset }`, each
 * extra field written instead of the true one.
 */
export function zipOf(parts, { comment = "" } = {}) {
    const chunks = [], dir = [];
    let at = 0;
    const push = (b) => { chunks.push(b); at += b.length; };
    for (const [name, part] of parts instanceof Map ? parts : Array.isArray(parts) ? parts : Object.entries(parts)) {
        const p = typeof part === "string" || part instanceof Uint8Array ? { data: part } : part;
        const data = typeof p.data === "string" ? enc.encode(p.data) : p.data, body = p.store ? data : new Uint8Array(deflateRawSync(data));
        const n = enc.encode(name), ln = enc.encode(p.localName ?? name), method = p.method ?? (p.store ? 0 : 8), crc = p.crc ?? crc32(data), usize = p.usize ?? data.length;
        const local = new DataView(new ArrayBuffer(30));
        [[0, 0x04034b50, 4], [4, 20, 2], [6, p.flags ?? 0, 2], [8, method, 2], [14, crc, 4], [18, body.length, 4], [22, usize, 4], [26, ln.length, 2]].forEach(([o, v, w]) => w === 4 ? local.setUint32(o, v, true) : local.setUint16(o, v, true));
        const offset = p.offset ?? at;
        push(new Uint8Array(local.buffer)); push(ln); push(p.after ? Uint8Array.from([...body, ...p.after]) : body);
        const cd = new DataView(new ArrayBuffer(46));
        [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, p.flags ?? 0, 2], [10, method, 2], [16, crc, 4], [20, p.csize ?? body.length, 4], [24, usize, 4], [28, n.length, 2], [42, offset, 4]].forEach(([o, v, w]) => w === 4 ? cd.setUint32(o, v, true) : cd.setUint16(o, v, true));
        dir.push(new Uint8Array(cd.buffer), n);
    }
    const start = at;
    dir.forEach(push);
    const end = new DataView(new ArrayBuffer(22)), tail = enc.encode(comment);
    [[0, 0x06054b50, 4], [8, dir.length / 2, 2], [10, dir.length / 2, 2], [12, at - start, 4], [16, start, 4], [20, tail.length, 2]].forEach(([o, v, w]) => w === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true));
    push(new Uint8Array(end.buffer)); push(tail);
    const out = new Uint8Array(at);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
}

/** A sheet part around its rows. */
export const sheetXml = (rows, after = "") => `<?xml version="1.0" encoding="UTF-8"?>\n<worksheet ${MAIN}><dimension ref="A1"/><sheetData>${rows}</sheetData>${after}</worksheet>`;
/** A shared strings part of these `<si>` bodies. */
export const stringsXml = (...items) => `<sst ${MAIN} count="${items.length}">${items.map((i) => `<si>${i}</si>`).join("")}</sst>`;
/** A styles part whose cell styles use these format numbers, with these custom formats (`{ 164: "yyyy" }`). */
export const stylesXml = (ids, custom = {}) => `<styleSheet ${MAIN}><numFmts>${Object.entries(custom).map(([i, c]) => `<numFmt numFmtId="${i}" formatCode="${c.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}"/>`).join("")}</numFmts><cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs>${ids.map((i) => `<xf numFmtId="${i}"/>`).join("")}</cellXfs></styleSheet>`;
/** A rels part of `[id, kind, target, mode?]`. */
export const relsXml = (...rels) => `<Relationships ${RELS}>${rels.map(([id, kind, target, mode]) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ""}/>`).join("")}</Relationships>`;
/** A workbook part of `[name, relId, state?]`, with its `workbookPr` attributes. */
export const bookXml = (sheets, pr = "") => `<workbook ${MAIN} xmlns:r="${REL}"><workbookPr ${pr}/><sheets>${sheets.map(([name, id, state], i) => `<sheet name="${name}" sheetId="${i + 1}"${state ? ` state="${state}"` : ""} r:id="${id}"/>`).join("")}</sheets></workbook>`;

/** The parts of a one-sheet workbook, `rows` its rows; `more` replaces or adds parts, a null one leaves it out. */
export function parts(rows, more = {}) {
    const all = {
        "_rels/.rels": relsXml(["rId1", "officeDocument", "xl/workbook.xml"]),
        "xl/workbook.xml": bookXml([["Sheet1", "rId1"]]),
        "xl/_rels/workbook.xml.rels": relsXml(["rId1", "worksheet", "worksheets/sheet1.xml"], ["rId2", "sharedStrings", "sharedStrings.xml"], ["rId3", "styles", "styles.xml"]),
        "xl/worksheets/sheet1.xml": sheetXml(rows),
        "xl/sharedStrings.xml": stringsXml("<t>shared</t>"),
        "xl/styles.xml": stylesXml([0, 14]),
        ...more,
    };
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null));
}
/** That workbook's bytes. */
export const xlsx = (rows, more) => zipOf(parts(rows, more));
