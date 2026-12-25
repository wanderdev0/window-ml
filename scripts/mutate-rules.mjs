// mutate-rules.mjs — the pure rules of a mutation run on the box: which patches may be sent, a mutant's id, and how the
// job's log becomes one outcome per mutant. No network, git or file access; scripts/mutate-box.mjs does those.

import { createHash } from "node:crypto";

/** The committed list of paths a mutation patch may never touch. */
export const EXCLUDED_FILE = "scripts/mutation-excluded.txt";
/** The most bytes the job's params JSON may have. */
export const PARAMS_MAX_BYTES = 120_000;
/** The most bytes one decoded patch may have. */
export const PATCH_MAX_BYTES = 64 * 1024;
/** The most files one patch may touch. */
export const PATCH_MAX_FILES = 16;
/** The most added plus removed lines one patch may have. */
export const PATCH_MAX_LINES = 1000;
/** The most test files one run may name. */
export const TEST_FILES_MAX = 100;
/** Seconds one mutant's build and tests may take: the default, the least and the most. */
export const SECONDS = Object.freeze({ default: 120, min: 10, max: 600 });

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const bytewise = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The SHA-256 of a patch's exact bytes, as the job prints it. */
export const patchHash = (patch) => sha256(patch);

/** Test files as the job wants them: `tests/` in front, no duplicates, sorted by bytes. */
export const normalizeTestFiles = (files) => [...new Set(files.map((f) => (f.startsWith("tests/") ? f : `tests/${f}`)))].sort(bytewise);

/** A mutant's id: 16 hex digits over the commit, the test files and the patch bytes. The box computes its own, and the two must agree. */
export const mutantId = (commit, files, patch) =>
    sha256(Buffer.concat([Buffer.from(`wml-mutant-v1\n${commit}\n${normalizeTestFiles(files).join("\n")}\n\n`), patch])).slice(0, 16);

/** The excluded paths in the list file's text, or null when it breaks the format: LF lines, one path each, sorted by bytes, no blank or repeated line, itself included. */
export function parseExcluded(text) {
    if (typeof text !== "string" || !text.endsWith("\n") || text.includes("\r")) return null;
    const lines = text.slice(0, -1).split("\n");
    if (lines.some((l) => !/^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/.test(l))) return null;
    if (lines.some((l, i) => i > 0 && bytewise(lines[i - 1], l) >= 0)) return null;
    return lines.includes(EXCLUDED_FILE) ? lines : null;
}

/** Why a path may not be patched (`path` or `excluded`), or null: only files under `src/` and `scripts/`, no dot component, not on the list. */
export function pathRefusal(p, excluded) {
    const parts = p.split("/");
    if (parts.length < 2 || !["src", "scripts"].includes(parts[0]) || parts.some((c) => !c || c.startsWith("."))) return "path";
    return p === EXCLUDED_FILE || excluded.includes(p) ? "excluded" : null;
}

/**
 * Read a `git diff --full-index` patch that only changes existing files. Returns `{ files: [{ path, oldBlob, newBlob }] }`
 * or `{ refused }` with the job's own word: `shape`, `path` or `excluded`. The hunks are counted, so a changed line that
 * looks like a header is never read as one.
 */
export function readPatch(patch, excluded) {
    const shape = { refused: "shape" };
    if (!patch.length || patch.length > PATCH_MAX_BYTES || patch.includes(0)) return shape;
    const text = patch.toString("utf8");
    if (!Buffer.from(text).equals(patch) || !text.endsWith("\n")) return shape;
    const lines = text.slice(0, -1).split("\n"), files = [];
    let i = 0, changed = 0;
    while (i < lines.length) {
        const head = /^diff --git a\/([^\s"]+) b\/([^\s"]+)$/.exec(lines[i++]);
        if (!head || head[1] !== head[2]) return shape;
        const index = /^index ([0-9a-f]{40})\.\.([0-9a-f]{40}) 100(?:644|755)$/.exec(lines[i++] ?? "");
        if (!index || lines[i++] !== `--- a/${head[1]}` || lines[i++] !== `+++ b/${head[1]}`) return shape;
        if (/^0+$/.test(index[1]) || /^0+$/.test(index[2])) return shape;
        const refused = pathRefusal(head[1], excluded);
        if (refused) return { refused };
        if (files.some((f) => f.path === head[1])) return shape;
        files.push({ path: head[1], oldBlob: index[1], newBlob: index[2] });
        let hunks = 0;
        for (let h; (h = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[i] ?? "")); hunks++) {
            let removed = Number(h[1] ?? 1), added = Number(h[2] ?? 1);
            i++;
            while (removed > 0 || added > 0) {
                const c = lines[i++]?.[0];
                if (c === " ") { removed--; added--; }
                else if (c === "-") { removed--; changed++; }
                else if (c === "+") { added--; changed++; }
                else if (c !== "\\") return shape;
                if (removed < 0 || added < 0) return shape;
            }
            while (lines[i]?.[0] === "\\") i++;
        }
        if (!hunks) return shape;
    }
    return files.length > PATCH_MAX_FILES || changed > PATCH_MAX_LINES || !changed ? shape : { files };
}

/** The job's params object for these patches, or `{ refused }` when its JSON would be over the byte limit. */
export function buildParams({ commit, files, patches, seconds }) {
    const params = { commit, files: normalizeTestFiles(files).join(" "), patches: patches.map((p) => p.toString("base64")).join(" "), seconds };
    const bytes = Buffer.byteLength(JSON.stringify(params));
    return bytes > PARAMS_MAX_BYTES ? { refused: `the patches make a ${bytes} byte request; the limit is ${PARAMS_MAX_BYTES}, so send fewer per run` } : { params };
}

/** Every outcome the job may print for a mutant: the reasons it may carry, and the client's own reason (null: the outcome itself counts). */
export const OUTCOMES = Object.freeze({
    killed: { reasons: ["-"], client: null },
    survived: { reasons: ["-"], client: null },
    "not-applied": { reasons: ["path", "shape", "excluded", "blob", "apply"], client: "not-applied" },
    "build-failed": { reasons: ["build"], client: "build" },
    "timed-out": { reasons: ["timeout"], client: "timeout" },
    "file-failed": { reasons: ["file-failed"], client: "file-failed" },
    "flaky-control": { reasons: ["flaky-control"], client: "flaky-control" },
    "runner-stopped": { reasons: ["signal"], client: "signal" },
    "out-of-memory": { reasons: ["memory"], client: "memory" },
    "not-run": { reasons: ["not-run"], client: "not-run" },
});
/** The client's reason for every mutant when the control run was not green. */
export const CONTROL_REASONS = Object.freeze({ failed: "control-failed", "no-result": "control-no-result", "out-of-memory": "control-memory" });
/** The words the job may give for refusing the whole run. */
export const REFUSALS = Object.freeze(["list-missing", "list-unreadable", "unknown-file", "live-file", "params", "not-isolated"]);

const PEAK = "(?: peak_mb=(-|\\d+) cap_mb=(\\d+))?";
const MUTANT = new RegExp(`^MUTANT ([0-9a-f]{16}) patch=([0-9a-f]{64}) outcome=([a-z-]+) reason=([a-z-]+) failed=(\\d+) files_failed=(\\d+)${PEAK}$`);
const CONTROL = new RegExp(`^CONTROL ([0-9a-f]{40}) outcome=([a-z-]+) first_failed=(\\S+)${PEAK}$`);
/** The peak and cap fields of a line: null when absent; a peak of `-` is null too, never zero. */
const peakOf = (peak, cap) => (cap === undefined ? null : { peakMb: peak === "-" ? null : Number(peak), capMb: Number(cap) });

/** One MUTANT line, or null when any part of it is not exactly what the job may print. */
export function readMutantLine(line) {
    const m = MUTANT.exec(line);
    if (!m || !Object.hasOwn(OUTCOMES, m[3]) || !OUTCOMES[m[3]].reasons.includes(m[4])) return null;
    const failed = Number(m[5]), filesFailed = Number(m[6]), memory = peakOf(m[7], m[8]);
    if ((m[3] === "out-of-memory") !== !!memory) return null;
    // The two outcomes a verdict rests on must agree with their counts; for the others the outcome alone decides.
    if (m[3] === "killed" && failed < 1) return null;
    if (m[3] === "survived" && (failed || filesFailed)) return null;
    return { id: m[1], patch: m[2], outcome: m[3], reason: m[4], failed, filesFailed, memory };
}

/** The CONTROL line, or null when it is not exactly what the job may print for this commit. */
export function readControlLine(line, commit) {
    const m = CONTROL.exec(line);
    if (!m || m[1] !== commit || !(m[2] === "green" || Object.hasOwn(CONTROL_REASONS, m[2]))) return null;
    const memory = peakOf(m[4], m[5]);
    if ((m[2] === "out-of-memory") !== !!memory || (m[2] === "green" && m[3] !== "-")) return null;
    return { outcome: m[2], firstFailed: m[3], memory };
}

const noResult = (mutant, reason, extra = {}) => ({ ...mutant, outcome: "no-result", reason, failed: 0, filesFailed: 0, memory: null, ...extra });
/** The same no-result reason for every mutant: what a run that never got a readable log reports. */
export const allNoResult = (mutants, reason) => mutants.map((m) => noResult(m, reason));

/**
 * The outcome of every submitted mutant from the job's log. `mutants` is `[{ id, patch }]` (the patch's hash) in the order
 * sent and `listHash` the SHA-256 of the excluded list at the commit. A line is believed only when it parses, names an id and a hash
 * that belong together, and appears once; anything else is no result. Test output is prefixed `| ` by the job and never read here.
 */
export function readLog(logText, { commit, listHash, mutants }) {
    const lines = logText.split("\n").map((l) => l.replace(/\r$/, "")), of = (word) => lines.filter((l) => l === word || l.startsWith(`${word} `));
    if (of("MUTATE REFUSED").length) return allNoResult(mutants, "precheck-refused");
    const list = of("LIST");
    if (list.length !== 1 || list[0] !== `LIST sha256=${listHash}`) return allNoResult(mutants, "list-mismatch");
    const controls = of("CONTROL"), control = controls.length === 1 ? readControlLine(controls[0], commit) : null;
    if (!control) return allNoResult(mutants, "control-missing");
    if (control.outcome !== "green") return allNoResult(mutants, CONTROL_REASONS[control.outcome]).map((m) => ({ ...m, memory: control.memory }));
    const printed = of("MUTANT"), done = of("MUTATE DONE");
    const count = done.length === 1 ? /^MUTATE DONE mutants=(\d+)$/.exec(done[0]) : null;
    const missing = !done.length ? "missing-done" : count && Number(count[1]) === printed.length && printed.length === mutants.length ? "bad-line" : "count-mismatch";
    return mutants.map((mutant) => {
        const own = printed.filter((l) => l.startsWith(`MUTANT ${mutant.id} `) || l === `MUTANT ${mutant.id}`);
        if (!own.length) return noResult(mutant, printed.some((l) => l.includes(` patch=${mutant.patch} `)) ? "id-mismatch" : missing);
        const line = own.length === 1 ? readMutantLine(own[0]) : null;
        if (!line) return noResult(mutant, "bad-line");
        if (line.patch !== mutant.patch) return noResult(mutant, "hash-mismatch");
        const client = OUTCOMES[line.outcome].client, counts = { failed: line.failed, filesFailed: line.filesFailed, memory: line.memory };
        return client ? noResult(mutant, client, counts) : { ...mutant, outcome: line.outcome, reason: "-", ...counts };
    });
}

/** The one line printed for a mutant; one stopped for memory also names its peak and the cap. */
export const mutantLine = (r) => `mutant ${r.id} patch=${r.patch} outcome=${r.outcome} reason=${r.reason} failed=${r.failed} files_failed=${r.filesFailed}`
    + (r.memory ? ` peak_mb=${r.memory.peakMb ?? "-"} cap_mb=${r.memory.capMb}` : "");

/** The totals line. `partial=yes` says the job stopped early; a mutant with no result is in no score. */
export function totalsLine(results, commit, partial) {
    const n = (outcome) => results.filter((r) => r.outcome === outcome).length;
    return `mutants=${results.length} killed=${n("killed")} survived=${n("survived")} no-result=${n("no-result")} partial=${partial ? "yes" : "no"} commit=${commit}`;
}
