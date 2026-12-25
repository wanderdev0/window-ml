// pkg-archive.ts — checks a Python wheel's bytes before they are unpacked into the sandbox's site-packages: the zip's structure, the paths it would write, its RECORD, its size and the import names it would take. No `chrome`, no network.

// docs/plan/repl/PACKAGES_INSTALL.md, slice 4, item 5. The bytes are UNTRUSTED: they were checked against the sha256
// the person approved, but their content is whatever the uploader wrote. The zip is read by `../zip-reader.ts`, so that
// nothing is unpacked, and nothing is trusted, until every entry has passed. `checkWheel` inflates only RECORD;
// `unpackWheel` inflates every entry, under the same bounds, for the worker to write.

import { ZIP_BOUNDS, ZipRefusal, ZipEntry, inflateEntry, bad, q, readEntries, nameProblem } from "../zip-reader";

/** Bounds on one wheel and one install call. */
export const ARCHIVE_BOUNDS = {
    /** Declared uncompressed bytes of a wheel over its own byte length. */
    inflation: 8,
    /** Declared uncompressed bytes over all the wheels of one install call. */
    perCall: 512 * 1024 * 1024,
    ...ZIP_BOUNDS,
} as const;

/** A refused wheel: `reason` is the class, `why` a short sentence naming the entry. */
export type ArchiveRefusal = ZipRefusal | { ok: false; reason: "name-collision"; why: string };
/** A wheel that passed: the names it would add to the import path, and its size. */
export type ArchiveOk = { ok: true; topLevel: string[]; modules: string[]; uncompressed: number; files: number };

/** What RECORD may inflate to, whatever it declares. */
const RECORD_MAX = 8 * 1024 * 1024;
/** Import names no wheel may take, whatever the caller's `taken` says. */
const ALWAYS_TAKEN = new Set(["pyodide", "pyodide_js", "js", "micropip", "_pyodide"]);

/**
 * PEP 503 normalisation of a project name.
 * @param n the name
 */
function norm(n: string): string {
    return n.replace(/[-_.]+/g, "-").toLowerCase();
}

/**
 * Inflate one entry (RECORD) as text, under RECORD's bound.
 * @param b the archive
 * @param e the entry
 * @returns its text, or a refusal
 */
async function readEntry(b: Uint8Array, e: ZipEntry): Promise<string | ArchiveRefusal> {
    const bytes = await inflateEntry(b, e, RECORD_MAX);
    if (!(bytes instanceof Uint8Array)) return bytes;
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
        return bad(`${q(e.name)} is not UTF-8`);
    }
}

/**
 * The first field of every row of a RECORD, read as CSV with quoted fields.
 * @param text the RECORD
 */
function recordPaths(text: string): string[] {
    const paths: string[] = [];
    let i = 0;
    while (i < text.length) {
        let field = "";
        let first = true;
        let quoted = false;
        for (; i < text.length; i++) {
            const c = text[i];
            if (quoted) {
                if (c === '"') {
                    if (text[i + 1] === '"') {
                        if (first) field += '"';
                        i++;
                    } else quoted = false;
                } else if (first) field += c;
            } else if (c === '"' && field === "" && first) quoted = true;
            else if (c === "," ) first = false;
            else if (c === "\n") break;
            else if (c === "\r") continue;
            else if (first) field += c;
        }
        i++;
        if (field !== "") paths.push(field);
    }
    return paths;
}

/**
 * Check a wheel's bytes before they are unpacked.
 * @param bytes the wheel, already checked against the sha256 the person approved
 * @param filename the wheel's filename (`{name}-{ver}(-{build})?-{py}-{abi}-{plat}.whl`)
 * @param taken import names already provided (stdlib, lock imports, dialect, harness, earlier installs)
 * @param budget when given, the uncompressed bytes of the wheels of this call so far; this wheel's are added to it
 * @returns what the wheel would add to the import path, or the first refusal
 */
export async function checkWheel(bytes: Uint8Array, filename: string, taken: ReadonlySet<string>, budget?: { used: number }): Promise<ArchiveOk | ArchiveRefusal> {
    const entries = readEntries(bytes);
    if (!Array.isArray(entries)) return entries;

    // Names: safe, unique, and none a symlink-free, hook-free layout would refuse.
    const seen = new Set<string>();
    for (const e of entries) {
        const p = nameProblem(e.name);
        if (p) return bad(p);
        const key = (e.dir ? e.name.slice(0, -1) : e.name).toLowerCase();
        if (seen.has(key)) return bad(`entry ${q(e.name)} is listed twice`);
        seen.add(key);
    }

    // Layout: top-level names, one dist-info, and at most its own `.data` directory.
    const distInfos = new Set<string>();
    const dataDirs = new Set<string>();
    const importable = new Set<string>();
    const rootTop = new Set<string>();
    const files: ZipEntry[] = [];
    for (const e of entries) {
        const segs = (e.dir ? e.name.slice(0, -1) : e.name).split("/");
        if (!e.dir) files.push(e);
        if (e.name.toLowerCase().endsWith(".pth")) return bad(`entry ${q(e.name)} is a .pth file`);
        const rel = segs;
        if (segs[0].endsWith(".dist-info")) {
            distInfos.add(segs[0]);
            if (!e.dir && segs.length === 1) return bad(`entry ${q(e.name)} is not a file under a dist-info directory`);
            continue;
        }
        // Pyodide's `unpackArchive` leaves `<dist>.data/` as it is in site-packages, purelib and platlib included (measured on
        // fonttools' `.data/data/share/man/man1/ttx.1`): a directory whose name is no identifier, so nothing under it can be
        // imported. It is inert, and takes no import name; only a `.pth` in it is refused, above.
        if (segs[0].endsWith(".data")) { dataDirs.add(segs[0]); continue; }
        if (rel.length === 1 && !e.dir) {
            const m = /^([^.]+)(\..*)?$/.exec(rel[0]);
            if (!m || !/(\.py|\.pyi|\.so)$/.test(rel[0])) return bad(`entry ${q(e.name)} is not a module, a package or under one`);
            rootTop.add(m[1]);
            if (!rel[0].endsWith(".pyi")) importable.add(m[1]);
        } else {
            rootTop.add(rel[0]);
            importable.add(rel[0]);
        }
        if (/^(sitecustomize|usercustomize)(\.|$)/i.test(rel[0])) return bad(`entry ${q(e.name)} is a site hook`);
    }
    if (distInfos.size !== 1) return bad(distInfos.size === 0 ? "the wheel has no .dist-info directory" : "the wheel has more than one .dist-info directory");
    const distDir = [...distInfos][0];
    const base = distDir.slice(0, -".dist-info".length);
    const dash = base.lastIndexOf("-");
    const fields = filename.endsWith(".whl") ? filename.slice(0, -4).split("-") : [];
    if (dash <= 0 || fields.length < 5 || fields.length > 6) return bad(`${q(filename)} is not a wheel filename, or ${q(distDir)} is not <name>-<version>.dist-info`);
    const sameVer = (a: string, b2: string) => a.replace(/[-_]/g, "_").toLowerCase() === b2.replace(/[-_]/g, "_").toLowerCase();
    if (norm(base.slice(0, dash)) !== norm(fields[0]) || !sameVer(base.slice(dash + 1), fields[1])) return bad(`${q(distDir)} does not match the filename ${q(filename)}`);
    for (const d of dataDirs) if (d !== `${base}.data`) return bad(`${q(d)} does not belong to ${q(distDir)}`);

    // RECORD lists exactly the files.
    const record = files.find((e) => e.name === `${distDir}/RECORD`);
    if (!record) return bad(`${q(`${distDir}/RECORD`)} is missing`);
    const text = await readEntry(bytes, record);
    if (typeof text !== "string") return text;
    const listed = recordPaths(text);
    const listedSet = new Set(listed);
    if (listedSet.size !== listed.length) return bad("RECORD lists a path twice");
    for (const e of files) if (!listedSet.has(e.name)) return bad(`${q(e.name)} is in the archive but not in RECORD`);
    const have = new Set(files.map((e) => e.name));
    for (const p of listed) if (!have.has(p)) return bad(`${q(p)} is in RECORD but not in the archive`);
    for (const e of files) {
        if (e === record) continue;
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (dv.getUint32(e.offset, true) !== 0x04034b50) return bad(`entry ${q(e.name)} has no local header`);
        if (e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true) + e.csize > bytes.length) return bad(`entry ${q(e.name)} runs past the archive`);
    }

    // Sizes.
    let total = 0;
    for (const e of files) total += e.usize;
    if (total > ARCHIVE_BOUNDS.inflation * bytes.length) return { ok: false, reason: "too-large", why: `the wheel unpacks to ${total} bytes, over ${ARCHIVE_BOUNDS.inflation} times its ${bytes.length}` };
    if (budget) {
        budget.used += total;
        if (budget.used > ARCHIVE_BOUNDS.perCall) return { ok: false, reason: "too-large", why: `this install unpacks to ${budget.used} bytes, over ${ARCHIVE_BOUNDS.perCall}` };
    }

    // Names it would take.
    const topLevel = [...rootTop].sort();
    const takenLower = new Set([...taken].map((t) => t.toLowerCase()));
    for (const n of topLevel) {
        const l = n.toLowerCase();
        if (l.startsWith("_ml_") || ALWAYS_TAKEN.has(l) || taken.has(n) || takenLower.has(l)) {
            return { ok: false, reason: "name-collision", why: `${q(n)} is already provided to the sandbox` };
        }
    }

    // Modules to import: every top-level name an import statement can spell, a namespace package (no __init__.py, as
    // mpl_toolkits is) included; a module file counts by its stem.
    // A name only a root stub (`.pyi`) provides is not importable; one a module file or a directory also provides is.
    const modules = [...rootTop].filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && importable.has(n)).sort();
    return { ok: true, topLevel, modules, uncompressed: total, files: files.length };
}

/** A wheel unpacked in memory: each file's path relative to the install root, and its bytes. */
export type UnpackedWheel = { ok: true; files: Array<[string, Uint8Array]> };

/**
 * Unpack a wheel into memory, every entry read, checked and inflated, so the caller can write it with no Python and no
 * await between the first file and the last (shared-packages.ts `put`). The names pass `nameProblem`, are unique, and
 * no file is another entry's directory; the sizes are bounded as `checkWheel` bounds them. The CRC is not checked: the bytes were checked against the sha256
 * the person approved before they reached the sandbox, which a CRC an uploader writes adds nothing to.
 * @param bytes the wheel
 */
export async function unpackWheel(bytes: Uint8Array): Promise<UnpackedWheel | ArchiveRefusal> {
    const entries = readEntries(bytes);
    if (!Array.isArray(entries)) return entries;
    const seen = new Set<string>();
    let total = 0;
    for (const e of entries) {
        const p = nameProblem(e.name);
        if (p) return bad(p);
        const key = (e.dir ? e.name.slice(0, -1) : e.name).toLowerCase();
        if (seen.has(key)) return bad(`entry ${q(e.name)} is listed twice`);
        seen.add(key);
        total += e.usize;
    }
    // A file that is also a directory of another entry (`a` and `a/b`) would be found only by the write, after `a` is
    // in place: refused here, so nothing of the wheel is put.
    const fileKeys = new Set(entries.filter((e) => !e.dir).map((e) => e.name.toLowerCase()));
    for (const e of entries) {
        const parts = (e.dir ? e.name.slice(0, -1) : e.name).toLowerCase().split("/");
        for (let i = 1; i < parts.length; i++) {
            const up = parts.slice(0, i).join("/");
            if (fileKeys.has(up)) return bad(`entry ${q(e.name)} is inside ${q(up)}, which is a file`);
        }
    }
    const max = ARCHIVE_BOUNDS.inflation * bytes.length;
    if (total > max) return { ok: false, reason: "too-large", why: `the wheel unpacks to ${total} bytes, over ${ARCHIVE_BOUNDS.inflation} times its ${bytes.length}` };
    const files: Array<[string, Uint8Array]> = [];
    for (const e of entries) {
        if (e.dir) continue;
        const data = await inflateEntry(bytes, e, max);
        if (!(data instanceof Uint8Array)) return data;
        files.push([e.name, data]);
    }
    return { ok: true, files };
}
