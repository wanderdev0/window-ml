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
// --limit or CLAUDE_CONTEXT_LIMIT, and without one the line carries no percentage. Only the tail of the file is read
// (transcripts reach hundreds of MB), and no transcript content is ever printed. Exit 0 with the line, 1 with a
// one-line reason, 2 on bad arguments.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIRST_TAIL = 4 * 1024 * 1024;
const MAX_TAIL = 256 * 1024 * 1024;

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
        const m = o && o.message;
        const u = m && m.usage;
        if (!u || o.isSidechain === true || (o.type && o.type !== "assistant") || m.model === "<synthetic>") continue;
        const input = Number(u.input_tokens) || 0;
        const cacheRead = Number(u.cache_read_input_tokens) || 0;
        const cacheCreation = Number(u.cache_creation_input_tokens) || 0;
        if (input + cacheRead + cacheCreation === 0) continue;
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
    return null;
}

/** Read the last `bytes` of a file as text, dropping the first line when the read began mid-file.
 *  @param {string} file @param {number} bytes */
export function readTail(file, bytes) {
    const fd = fs.openSync(file, "r");
    try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(0, size - bytes);
        const buf = Buffer.alloc(size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        const text = buf.toString("utf8");
        if (start === 0) return text;
        const nl = text.indexOf("\n");
        return nl < 0 ? "" : text.slice(nl + 1);
    } finally { fs.closeSync(fd); }
}

/** The last usage in a transcript file, reading a growing tail until one is found or the whole file was read.
 *  @param {string} file */
export function usageFromFile(file) {
    const size = fs.statSync(file).size;
    for (let bytes = FIRST_TAIL; ; bytes *= 4) {
        const u = lastUsage(readTail(file, bytes));
        if (u) return u;
        if (bytes >= size || bytes >= MAX_TAIL) return null;
    }
}

/** A number with thousands separators.
 *  @param {number} n */
export function group(n) {
    return Math.round(n).toLocaleString("en-US");
}

/** The one line a model reads. No padding.
 *  @param {{tokens:number, limit:number|null, fraction:number|null, model:string|null, timestamp:string|null, ageSeconds:number|null, session:string, newest:string|null}} r */
export function formatLine(r) {
    const parts = [];
    parts.push(r.limit ? `context: ${group(r.tokens)} tokens of ${group(r.limit)} (${Math.round((r.fraction ?? 0) * 100)}%)`
        : `context: ${group(r.tokens)} tokens, limit unknown (pass --limit)`);
    if (r.model) parts.push(`model ${r.model}`);
    if (r.timestamp) {
        const t = r.timestamp.slice(11, 19) + "Z";
        parts.push(`as of ${t}${r.ageSeconds == null ? "" : ` (${ageText(r.ageSeconds)} ago)`}`);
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
    const o = { session: null, file: null, project: null, limit: null, json: false };
    const need = new Set(["--session", "--file", "--project", "--limit"]);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--json") { o.json = true; continue; }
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
 *  @param {string[]} argv @param {{cwd?: string, env?: Record<string,string|undefined>, now?: number}} [ctx] */
export function run(argv, ctx = {}) {
    const env = ctx.env || process.env;
    const cwd = ctx.cwd || process.cwd();
    const now = ctx.now ?? Date.now();
    const o = parseArgs(argv);
    if ("error" in o) return { ok: false, code: 2, reason: o.error };
    const limit = parseLimit(o.limit ?? env.CLAUDE_CONTEXT_LIMIT);
    if (Number.isNaN(limit)) return { ok: false, code: 2, reason: "the limit must be a positive integer" };

    let file = null;
    let newest = null;
    if (o.file) {
        file = path.resolve(cwd, o.file);
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { ok: false, code: 1, reason: `no such transcript file ${path.basename(file)}` };
    } else {
        if (o.project && fs.existsSync(path.resolve(cwd, o.project)) && !fs.statSync(path.resolve(cwd, o.project)).isDirectory()) return { ok: false, code: 1, reason: "--project must name a folder, not a file" };
        const dir = o.project ? path.resolve(cwd, o.project) : findProjectDir(cwd, configDir(env));
        const base = o.project ? findProjectDirOrSelf(dir, env) : dir;
        const everywhere = !!o.session && !o.project;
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
        } else {
            if (all.length === 0) return { ok: false, code: 1, reason: `no transcript in ${path.basename(/** @type {string} */ (base))}` };
            file = all[0].file;
            newest = path.basename(/** @type {string} */ (base));
        }
    }
    const u = usageFromFile(file);
    if (!u) return { ok: false, code: 1, reason: `no usage line in ${path.basename(file)}` };
    const id = path.basename(file, ".jsonl");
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
    console.log(argv.includes("--json") ? JSON.stringify(r.result) : formatLine(r.result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
