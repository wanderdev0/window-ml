#!/usr/bin/env node
// context-usage.mjs — how much of its context window a Claude Code session is using right now, read from the session's own transcript.
//
//   node scripts/context-usage.mjs                          # newest transcript of this project folder
//   node scripts/context-usage.mjs --session <id|id8>       # a given session (an id or a prefix); found in ANY project folder if not in the cwd's
//   node scripts/context-usage.mjs --file <path>            # a given transcript file
//   node scripts/context-usage.mjs --project <dir>          # a given project folder (default: the one for the cwd)
//   node scripts/context-usage.mjs --limit 1000000 [--json] # the window size, which the log does not carry
//
// The figure is input + cache-read + cache-creation tokens of the LAST non-sidechain assistant line: the size of the
// last request, so it lags the live context by one turn. The window limit is not in the transcript; it comes from
// --limit or CLAUDE_CONTEXT_LIMIT, and without one the line carries no percentage. The size comes from the tail of the
// file only (transcripts reach hundreds of MB), and no transcript content is ever printed.
//
// The default call (a hook runs it on every tool call, with a 5 s timeout) is BOUNDED: it reads the session's transcript
// from the tail only, never more than 32 MiB whatever the file size, and finds the last compaction boundary in that
// window (none in it: no compaction part). Its baseline comes from the CACHE only; with no cache there is no baseline,
// and it never scans another transcript. Only `--baseline` scans and refreshes the cache.
//
// Compaction. Each compaction writes a `system`/`compact_boundary` line; the size right after it is the usage of the
// FIRST non-sidechain assistant line that follows (`compactMetadata.postTokens` is only the summary, not that). A
// session that has compacted gets "last compacted <age> ago at N tokens -> M after", the baseline below, and, when its
// size is within 15k of its own post-compaction size (or of the baseline median when that is unknown) and under 100k,
// "just compacted: not a compaction point (finished a task? add one line to tmp/CHECKPOINT.md)". The baseline is the median post-compaction size over the project's
// transcripts modified in the last --days (14) days, at most --max-files (40) of them, MEASURED, never a constant. Files
// are streamed line by line by `--baseline`; each file's compaction points are cached in the OS temp dir by path + size
// + mtime, so only a changed file is rescanned (the cache is disposable). The default call reads that cache as it is,
// stale entries included. `--baseline` is the scan: it prints only the baseline and refreshes the cache.
//
//   node scripts/context-usage.mjs --baseline [--days 14] [--max-files 40] [--json]
//
// Exit 0 with the line, 1 with a one-line reason, 2 on bad arguments.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIRST_TAIL = 4 * 1024 * 1024;
/** The most of a transcript the default call ever reads, whatever its size. */
const TAIL_CAP = 32 * 1024 * 1024;

/** The Claude Code config folder: CLAUDE_CONFIG_DIR when set, else ~/.claude.
 *  @param {Record<string,string|undefined>} [env] */
export function configDir(env = process.env) {
    return env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
}

/** The project-folder name Claude Code gives a working directory: every non-alphanumeric character becomes `-`.
 *  @param {string} cwd */
export function projectSlug(cwd) {
    return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** The git toplevel of a directory, or null outside a repo.
 *  @param {string} dir */
function gitTop(dir) {
    try {
        return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
    } catch { return null; }
}

/** The project folder that exists for a directory: the cwd's, its real path's (a symlinked cwd), then the git toplevel's. Null when neither exists.
 *  @param {string} cwd @param {string} [config] */
export function findProjectDir(cwd, config = configDir()) {
    const candidates = [cwd, fs.realpathSync(cwd), gitTop(cwd)].filter(Boolean);
    for (const c of candidates) {
        const dir = path.join(config, "projects", projectSlug(/** @type {string} */ (c)));
        if (fs.existsSync(dir)) return dir;
    }
    return null;
}

/** The transcript files of a project folder, newest first.
 *  @param {string} dir @returns {{file: string, mtimeMs: number}[]} */
export function listTranscripts(dir) {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => {
        const file = path.join(dir, f);
        return { file, mtimeMs: fs.statSync(file).mtimeMs };
    }).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The usage of the last non-sidechain assistant line in a block of JSONL text, or null. A line that does not parse
 *  (a truncated first line of a tail read, a half-written last one) is skipped, as is a synthetic or all-zero entry.
 *  @param {string} text */
export function lastUsage(text) {
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line.includes('"usage"')) continue;
        let o;
        try { o = JSON.parse(line); } catch { continue; }
        const r = usageOf(o);
        if (r) return r;
    }
    return null;
}

/** The usage of one parsed transcript entry, or null when it is not a counted non-sidechain assistant line (a
 *  synthetic or all-zero entry is not).
 *  @param {any} o */
export function usageOf(o) {
    const m = o && o.message;
    const u = m && m.usage;
    if (!u || o.isSidechain === true || (o.type && o.type !== "assistant") || m.model === "<synthetic>") return null;
    const input = Number(u.input_tokens) || 0;
    const cacheRead = Number(u.cache_read_input_tokens) || 0;
    const cacheCreation = Number(u.cache_creation_input_tokens) || 0;
    if (input + cacheRead + cacheCreation === 0) return null;
    return {
        tokens: input + cacheRead + cacheCreation,
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheCreation,
        output_tokens: Number(u.output_tokens) || 0,
        model: typeof m.model === "string" ? m.model : null,
        timestamp: typeof o.timestamp === "string" ? o.timestamp : null,
    };
}

// --- compaction points and the baseline ---

const JUST_COMPACTED_MARGIN = 15_000;
const JUST_COMPACTED_BELOW = 100_000;
const CACHE_VERSION = 2;

/** Called with a transcript's path and the bytes of each read of it (a test's counter).
 *  @typedef {(file: string, bytes: number) => void} OnRead */

/** Call `fn(line)` for each line of a file, reading it in 1 MiB chunks so a file of any size is never held whole.
 *  @param {string} file @param {(line: string) => void} fn @param {OnRead} [onRead] */
export function eachLine(file, fn, onRead) {
    const fd = fs.openSync(file, "r");
    try {
        const buf = Buffer.alloc(1 << 20);
        /** @type {Buffer[]} */
        let rest = [];
        for (;;) {
            const n = fs.readSync(fd, buf, 0, buf.length, null);
            if (n === 0) break;
            if (onRead) onRead(file, n);
            let from = 0;
            for (;;) {
                const nl = buf.indexOf(10, from);
                if (nl < 0 || nl >= n) break;
                rest.push(Buffer.from(buf.subarray(from, nl)));
                fn(Buffer.concat(rest).toString("utf8"));
                rest = [];
                from = nl + 1;
            }
            if (from < n) rest.push(Buffer.from(buf.subarray(from, n)));
        }
        if (rest.length) fn(Buffer.concat(rest).toString("utf8"));
    } finally { fs.closeSync(fd); }
}

/** @typedef {{uuid: string|null, timestamp: string|null, trigger: string|null, preTokens: number|null, postTokens: number|null, gap: number|null}} CompactionPoint */

/** The compaction points of one transcript: each `compact_boundary` with the size of the first non-sidechain
 *  assistant line after it (`postTokens`, null while none follows; `gap` is how many lines after the boundary it was). A
 *  resumed session copies its history, so the same boundary (`uuid`) can occur in several files: see `dedupePoints`. A
 *  cheap substring test runs before any JSON.parse.
 *  @param {string} file @param {OnRead} [onRead]
 *  @returns {CompactionPoint[]} */
export function compactionPoints(file, onRead) {
    return pointsOf((fn) => eachLine(file, fn, onRead));
}

/** The compaction points of the lines `each` feeds to its callback, in file order.
 *  @param {(fn: (line: string) => void) => void} each
 *  @returns {CompactionPoint[]} */
function pointsOf(each) {
    /** @type {CompactionPoint[]} */
    const points = [];
    /** @type {CompactionPoint|null} */
    let open = null;
    let gap = 0;
    each((line) => {
        gap++;
        if (line.includes('"compact_boundary"')) {
            let o;
            try { o = JSON.parse(line); } catch { o = null; }
            if (o && o.type === "system" && o.subtype === "compact_boundary") {
                const c = o.compactMetadata || {};
                gap = 0;
                open = { uuid: typeof o.uuid === "string" ? o.uuid : null, timestamp: typeof o.timestamp === "string" ? o.timestamp : null, trigger: typeof c.trigger === "string" ? c.trigger : null, preTokens: Number.isFinite(c.preTokens) ? c.preTokens : null, postTokens: null, gap: null };
                points.push(open);
                return;
            }
            // not a boundary (a tool call that merely names one): fall through to the usage check
            if (open && o && line.includes('"usage"')) {
                const u = usageOf(o);
                if (u) { open.postTokens = u.tokens; open.gap = gap; open = null; }
            }
            return;
        }
        if (open && line.includes('"usage"')) {
            let o;
            try { o = JSON.parse(line); } catch { return; }
            const u = usageOf(o);
            if (u) { open.postTokens = u.tokens; open.gap = gap; open = null; }
        }
    });
    return points;
}

/** One point per boundary: points sharing a `uuid` (a resumed transcript repeats its history, in other files and
 *  sometimes in the same one) collapse to the one whose first assistant line follows soonest, else to any that has one.
 *  A point with no uuid is keyed by its timestamp and preTokens.
 *  @param {CompactionPoint[]} points @returns {CompactionPoint[]} */
export function dedupePoints(points) {
    /** @type {Map<string, CompactionPoint>} */
    const by = new Map();
    for (const p of points) {
        const key = p.uuid ?? `${p.timestamp}|${p.preTokens}`;
        const cur = by.get(key);
        if (!cur) { by.set(key, p); continue; }
        const better = p.postTokens != null && (cur.postTokens == null || (p.gap ?? Infinity) < (cur.gap ?? Infinity));
        if (better) by.set(key, p);
    }
    return [...by.values()];
}

/** The newest point by timestamp, or null.
 *  @param {CompactionPoint[]} points */
export function newestPoint(points) {
    let best = null;
    let bt = -Infinity;
    for (const p of points) {
        const t = p.timestamp ? Date.parse(p.timestamp) : NaN;
        if (best === null || (!Number.isNaN(t) && t >= bt)) { best = p; if (!Number.isNaN(t)) bt = t; }
    }
    return best;
}

/** The median of numbers (mean of the two middle ones for an even count), or null when empty.
 *  @param {number[]} xs */
export function median(xs) {
    if (!xs.length) return null;
    const a = [...xs].sort((x, y) => x - y);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Where the baseline cache for a project lives.
 *  @param {string} slug @param {string} [cacheDir] */
export function cachePath(slug, cacheDir = os.tmpdir()) {
    return path.join(cacheDir, `context-usage-baseline-${slug}.json`);
}

/** The compaction points of a file through the cache: reused when path + size + mtime match, rescanned otherwise.
 *  @param {string} file @param {Record<string, any>} files the cache's `files` map, updated in place @param {OnRead} [onRead]
 *  @returns {{points: ReturnType<typeof compactionPoints>, hit: boolean}} */
function cachedPoints(file, files, onRead) {
    const st = fs.statSync(file);
    const e = files[file];
    if (e && e.size === st.size && e.mtimeMs === st.mtimeMs && Array.isArray(e.points)) return { points: e.points, hit: true };
    const points = compactionPoints(file, onRead);
    files[file] = { size: st.size, mtimeMs: st.mtimeMs, points };
    return { points, hit: false };
}

/** The post-compaction baseline over a project folder's recent transcripts, or null when no compaction has a size yet.
 *  @param {string} dir @param {{days?: number, maxFiles?: number, now?: number, cacheDir?: string, collect?: Map<string, CompactionPoint[]>, onRead?: OnRead}} [opt] collect, when given, is filled with each scanned file's own points. This is the SCAN: it reads every recent transcript it has no fresh cache entry for. The default call uses `cachedBaselineFor`. */
export function baselineFor(dir, opt = {}) {
    const days = opt.days ?? 14;
    const maxFiles = opt.maxFiles ?? 40;
    const now = opt.now ?? Date.now();
    const cacheFile = cachePath(path.basename(dir), opt.cacheDir);
    /** @type {Record<string, any>} */
    let files = {};
    try {
        const c = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
        if (c && c.version === CACHE_VERSION && c.files && typeof c.files === "object") files = c.files;
    } catch { /* missing or corrupt: rescan */ }
    const recent = listTranscripts(dir).filter((t) => now - t.mtimeMs <= days * 86400_000).slice(0, maxFiles);
    const since = now - days * 86400_000;
    /** @type {CompactionPoint[]} */
    const all = [];
    let rescanned = 0;
    for (const t of recent) {
        let r;
        try { r = cachedPoints(t.file, files, opt.onRead); } catch { continue; }
        if (!r.hit) rescanned++;
        all.push(...r.points);
        if (opt.collect) opt.collect.set(t.file, r.points);
    }
    if (rescanned) {
        try { fs.writeFileSync(cacheFile, JSON.stringify({ version: CACHE_VERSION, files })); } catch { /* the cache is optional */ }
    }
    return summarize(all, since, recent.length, rescanned, days);
}

/** The baseline from the cache ALONE: no transcript is opened and nothing is written. A file whose size or mtime
 *  changed since it was cached still counts, with the points it had. Null when there is no cache, it is corrupt or
 *  unreadable, or it holds no measured size.
 *  @param {string} dir @param {{days?: number, maxFiles?: number, now?: number, cacheDir?: string}} [opt] */
export function cachedBaselineFor(dir, opt = {}) {
    const days = opt.days ?? 14;
    const maxFiles = opt.maxFiles ?? 40;
    const now = opt.now ?? Date.now();
    /** @type {Record<string, any>} */
    let files;
    try {
        const c = JSON.parse(fs.readFileSync(cachePath(path.basename(dir), opt.cacheDir), "utf8"));
        if (!c || c.version !== CACHE_VERSION || !c.files || typeof c.files !== "object") return null;
        files = c.files;
    } catch { return null; }
    const recent = listTranscripts(dir).filter((t) => now - t.mtimeMs <= days * 86400_000).slice(0, maxFiles);
    /** @type {CompactionPoint[]} */
    const all = [];
    for (const t of recent) {
        const e = files[t.file];
        if (e && Array.isArray(e.points)) all.push(...e.points);
    }
    return summarize(all, now - days * 86400_000, recent.length, 0, days);
}

/** The baseline figures over points: deduped, measured, and not older than `since` (a point with no timestamp stays).
 *  @param {CompactionPoint[]} all @param {number} since @param {number} files @param {number} rescanned @param {number} days */
function summarize(all, since, files, rescanned, days) {
    const sizes = dedupePoints(all).filter((p) => {
        const ts = p.timestamp ? Date.parse(p.timestamp) : NaN;
        return p.postTokens != null && (Number.isNaN(ts) || ts >= since);
    }).map((p) => /** @type {number} */ (p.postTokens));
    if (!sizes.length) return null;
    return {
        median: /** @type {number} */ (median(sizes)),
        mean: sizes.reduce((a, b) => a + b, 0) / sizes.length,
        min: Math.min(...sizes),
        max: Math.max(...sizes),
        count: sizes.length,
        files,
        rescanned,
        days,
    };
}

/** Whether a session is only at its fresh post-compaction size: within 15k of its own post size (the baseline median
 *  when that is unknown) and under 100k. False when it has not compacted or there is nothing to compare with.
 *  @param {number} tokens @param {number|null} post @param {number|null} baselineMedian */
export function justCompacted(tokens, post, baselineMedian) {
    const ref = post ?? baselineMedian;
    if (ref == null) return false;
    return Math.abs(tokens - ref) <= JUST_COMPACTED_MARGIN && tokens < JUST_COMPACTED_BELOW;
}

/** Tokens as `66k`.
 *  @param {number} n */
export function kilo(n) {
    return `${Math.round(n / 1000)}k`;
}

/** The baseline as text, used by the default line and by `--baseline`.
 *  @param {{median:number, count:number, days:number}} b */
export function baselineText(b) {
    return `post-compaction median ${kilo(b.median)} over ${b.count} compactions, ${b.days} d`;
}

/** Read the last `bytes` of a file as text, dropping the first line when the read began mid-file.
 *  @param {string} file @param {number} bytes @param {OnRead} [onRead] */
export function readTail(file, bytes, onRead) {
    const fd = fs.openSync(file, "r");
    try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(0, size - bytes);
        const buf = Buffer.alloc(size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        if (onRead) onRead(file, buf.length);
        const text = buf.toString("utf8");
        if (start === 0) return text;
        const nl = text.indexOf("\n");
        return nl < 0 ? "" : text.slice(nl + 1);
    } finally { fs.closeSync(fd); }
}

/** The last usage and the last compaction boundary of a transcript, from a growing tail: 4 MiB, then up to TAIL_CAP,
 *  stopping at the first window that holds both, at the whole file, or at the cap. Never more than 2 reads, never more
 *  than 36 MiB. A boundary beyond the window is not found (`points` is empty), and nothing further is read.
 *  @param {string} file @param {OnRead} [onRead]
 *  @returns {{usage: ReturnType<typeof lastUsage>, points: CompactionPoint[]}} */
export function tailFacts(file, onRead) {
    const size = fs.statSync(file).size;
    /** @type {ReturnType<typeof lastUsage>} */
    let usage = null;
    /** @type {CompactionPoint[]} */
    let points = [];
    for (const bytes of [FIRST_TAIL, TAIL_CAP]) {
        const text = readTail(file, bytes, onRead);
        usage = usage || lastUsage(text);
        points = pointsOf((fn) => text.split("\n").forEach(fn));
        if ((usage && points.length) || bytes >= size) break;
    }
    return { usage, points };
}

/** The last usage in a transcript file, reading a growing tail until one is found, the whole file was read, or the cap.
 *  @param {string} file @param {OnRead} [onRead] */
export function usageFromFile(file, onRead) {
    return tailFacts(file, onRead).usage;
}

/** A number with thousands separators.
 *  @param {number} n */
export function group(n) {
    return Math.round(n).toLocaleString("en-US");
}

/** The one line a model reads. No padding.
 *  @param {{tokens:number, limit:number|null, fraction:number|null, model:string|null, timestamp:string|null, ageSeconds:number|null, session:string, newest:string|null, compaction?:{ageSeconds:number|null, preTokens:number|null, postTokens:number|null}|null, baseline?:{median:number, count:number, days:number}|null, justCompacted?:boolean}} r */
export function formatLine(r) {
    const parts = [];
    parts.push(r.limit ? `context: ${group(r.tokens)} tokens of ${group(r.limit)} (${Math.round((r.fraction ?? 0) * 100)}%)`
        : `context: ${group(r.tokens)} tokens, limit unknown (pass --limit)`);
    if (r.model) parts.push(`model ${r.model}`);
    if (r.timestamp) {
        const t = r.timestamp.slice(11, 19) + "Z";
        parts.push(`as of ${t}${r.ageSeconds == null ? "" : ` (${ageText(r.ageSeconds)} ago)`}`);
    }
    const c = r.compaction;
    if (c) {
        const age = c.ageSeconds == null ? "" : ` ${ageText(c.ageSeconds)} ago`;
        parts.push(`last compacted${age}${c.preTokens != null ? ` at ${group(c.preTokens)} tokens` : ""}${c.postTokens != null ? ` → ${group(c.postTokens)} after` : ""}`);
        if (r.baseline) parts.push(baselineText(r.baseline));
        if (r.justCompacted) parts.push("just compacted: not a compaction point (finished a task? add one line to tmp/CHECKPOINT.md)");
    }
    parts.push(`session ${r.session}`);
    if (r.newest) parts.push(`newest transcript in ${r.newest}`);
    return parts.join(" · ");
}

/** An age in seconds as `12 s`, `5 min` or `3 h`.
 *  @param {number} s */
export function ageText(s) {
    if (s < 120) return `${Math.max(0, Math.round(s))} s`;
    if (s < 7200) return `${Math.round(s / 60)} min`;
    return `${Math.round(s / 3600)} h`;
}

/** Parse the command line. Returns `{error}` on a bad one.
 *  @param {string[]} argv */
export function parseArgs(argv) {
    const o = { session: null, file: null, project: null, limit: null, json: false, baseline: false, days: null, "max-files": null };
    const need = new Set(["--session", "--file", "--project", "--limit", "--days", "--max-files"]);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--json") { o.json = true; continue; }
        if (a === "--baseline") { o.baseline = true; continue; }
        if (!need.has(a)) return { error: `unknown argument ${a}` };
        const v = argv[++i];
        if (v === undefined) return { error: `${a} needs a value` };
        o[a.slice(2)] = v;
    }
    return o;
}

/** A positive integer from a string, or null.
 *  @param {string|null|undefined} s */
export function parseLimit(s) {
    if (s == null || s === "") return null;
    const n = Number(String(s).replace(/[,_]/g, ""));
    return Number.isInteger(n) && n > 0 ? n : NaN;
}

/** Work out the result for a command line: `{ok:true, result}` or `{ok:false, code, reason}`.
 *  @param {string[]} argv @param {{cwd?: string, env?: Record<string,string|undefined>, now?: number, cacheDir?: string, onRead?: OnRead}} [ctx] onRead sees every read of a transcript */
export function run(argv, ctx = {}) {
    const env = ctx.env || process.env;
    const cwd = ctx.cwd || process.cwd();
    const now = ctx.now ?? Date.now();
    const o = parseArgs(argv);
    if ("error" in o) return { ok: false, code: 2, reason: o.error };
    const limit = parseLimit(o.limit ?? env.CLAUDE_CONTEXT_LIMIT);
    if (Number.isNaN(limit)) return { ok: false, code: 2, reason: "the limit must be a positive integer" };

    const days = o.days == null ? 14 : Number(o.days);
    const maxFiles = o["max-files"] == null ? 40 : Number(o["max-files"]);
    if (!(days > 0) || !Number.isInteger(maxFiles) || maxFiles < 1) return { ok: false, code: 2, reason: "--days must be positive and --max-files a positive integer" };
    const cacheDir = ctx.cacheDir || env.CONTEXT_USAGE_CACHE_DIR || os.tmpdir();

    let file = null;
    let newest = null;
    /** @type {string|null} the project folder the baseline is read from */
    let projDir = null;
    if (o.file) {
        file = path.resolve(cwd, o.file);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { ok: false, code: 1, reason: `no such transcript file ${path.basename(file)}` };
        projDir = path.dirname(file);
    } else {
        if (o.project && fs.existsSync(path.resolve(cwd, o.project)) && !fs.statSync(path.resolve(cwd, o.project)).isDirectory()) return { ok: false, code: 1, reason: "--project must name a folder, not a file" };
        const dir = o.project ? path.resolve(cwd, o.project) : findProjectDir(cwd, configDir(env));
        const base = o.project ? findProjectDirOrSelf(dir, env) : dir;
        const everywhere = !!o.session && !o.project;
        projDir = base;
        if (!base && !everywhere) {
            const hint = o.project ? "" : "; pass --session <your session id> (your transcript is under the folder the session started in)";
            return { ok: false, code: 1, reason: `no project folder for ${projectSlug(cwd)} under ${path.join(configDir(env), "projects")}${hint}` };
        }
        /** @type {{file: string, folder: string}[]} */
        let hits = [];
        const all = base ? listTranscripts(base) : [];
        if (o.session) {
            const starts = (/** @type {{file: string}} */ t) => path.basename(t.file, ".jsonl").startsWith(/** @type {string} */ (o.session));
            hits = all.filter(starts).map((t) => ({ file: t.file, folder: path.basename(/** @type {string} */ (base)) }));
            if (hits.length === 0 && everywhere) hits = searchAllFolders(o.session, env);
            if (hits.length === 0) return { ok: false, code: 1, reason: `no transcript starting with ${o.session} in ${base ? path.basename(base) : "any project folder"}` };
            const exact = hits.filter((t) => path.basename(t.file, ".jsonl") === o.session);
            if (exact.length === 1) hits = exact;
            if (hits.length > 1) {
                const ids = hits.map((t) => path.basename(t.file).slice(0, 8));
                const dup = new Set(ids).size < ids.length;
                const names = hits.map((t, i) => (dup ? `${ids[i]} (${t.folder})` : ids[i]));
                return { ok: false, code: 1, reason: `${hits.length} transcripts start with ${o.session}: ${names.join(" ")}; pass more of the id` };
            }
            file = hits[0].file;
            projDir = path.dirname(file);
        } else {
            if (all.length === 0) return { ok: false, code: 1, reason: `no transcript in ${path.basename(/** @type {string} */ (base))}` };
            file = all[0].file;
            newest = path.basename(/** @type {string} */ (base));
        }
    }
    if (o.baseline) {
        if (!projDir) return { ok: false, code: 1, reason: "no project folder to read a baseline from" };
        const baseline = baselineFor(projDir, { days, maxFiles, now, cacheDir, onRead: ctx.onRead });
        if (!baseline) return { ok: false, code: 1, reason: `no compaction with a measured size in the last ${days} d in ${path.basename(projDir)}` };
        return { ok: true, result: { baselineOnly: true, ...baseline } };
    }
    const { usage: u, points } = tailFacts(file, ctx.onRead);
    if (!u) return { ok: false, code: 1, reason: `no usage line in ${path.basename(file)}` };
    const id = path.basename(file, ".jsonl");
    let baseline = null;
    if (projDir) { try { baseline = cachedBaselineFor(projDir, { days, maxFiles, now, cacheDir }); } catch { baseline = null; } }
    const last = newestPoint(points);
    if (!last) baseline = null;
    const lastTs = last && last.timestamp ? Date.parse(last.timestamp) : NaN;
    const compaction = last ? { ...last, ageSeconds: Number.isNaN(lastTs) ? null : Math.max(0, Math.round((now - lastTs) / 1000)), count: dedupePoints(points).length } : null;
    const ts = u.timestamp ? Date.parse(u.timestamp) : NaN;
    const result = {
        tokens: u.tokens,
        limit: limit ?? null,
        fraction: limit ? u.tokens / limit : null,
        model: u.model,
        timestamp: u.timestamp,
        ageSeconds: Number.isNaN(ts) ? null : Math.max(0, Math.round((now - ts) / 1000)),
        session: id.slice(0, 8),
        sessionId: id,
        file,
        newest,
        input_tokens: u.input_tokens,
        cache_read_input_tokens: u.cache_read_input_tokens,
        cache_creation_input_tokens: u.cache_creation_input_tokens,
        output_tokens: u.output_tokens,
        compaction,
        baseline,
        justCompacted: !!last && justCompacted(u.tokens, last.postTokens, baseline ? baseline.median : null),
    };
    return { ok: true, result };
}

/** Every transcript under any project folder of the config dir whose name starts with `prefix`. File names only: nothing is read.
 *  @param {string} prefix @param {Record<string,string|undefined>} env @returns {{file: string, folder: string}[]} */
export function searchAllFolders(prefix, env = process.env) {
    const root = path.join(configDir(env), "projects");
    let folders = [];
    try { folders = fs.readdirSync(root); } catch { return []; }
    const out = [];
    for (const folder of folders) {
        let names = [];
        try { names = fs.readdirSync(path.join(root, folder)); } catch { continue; }
        for (const n of names) if (n.endsWith(".jsonl") && n.startsWith(prefix)) out.push({ file: path.join(root, folder, n), folder });
    }
    return out;
}

/** `--project` may name a project folder itself (it holds transcripts) or a working directory whose slug names one.
 *  @param {string} dir @param {Record<string,string|undefined>} env */
function findProjectDirOrSelf(dir, env) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith(".jsonl"))) return dir;
    const viaSlug = path.join(configDir(env), "projects", projectSlug(dir));
    return fs.existsSync(viaSlug) ? viaSlug : null;
}

/** The command-line entry. */
function main() {
    const argv = process.argv.slice(2);
    let r;
    try { r = run(argv); } catch (e) { r = { ok: false, code: 1, reason: `cannot read the transcript (${e && e.code ? e.code : "error"})` }; }
    if (!r.ok) {
        console.error(`context-usage: ${r.reason}`);
        process.exit(r.code);
    }
    const res = /** @type {any} */ (r.result);
    if (argv.includes("--json")) console.log(JSON.stringify(res));
    else if (res.baselineOnly) console.log(`${baselineText(res)} · mean ${kilo(res.mean)} · min ${kilo(res.min)} · max ${kilo(res.max)} · ${res.files} transcripts scanned`);
    else console.log(formatLine(res));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
