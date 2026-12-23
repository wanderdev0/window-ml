#!/usr/bin/env node
// IS THE JSDOC STILL TRUE? — the one thing TypeScript will not tell you about a `.ts` file.
//
//   node scripts/check-jsdoc.mjs                 # every finding, repo-wide
//   node scripts/check-jsdoc.mjs --new [ref]     # only what this branch ADDS (the ratchet the hook + CI run)
//   node scripts/check-jsdoc.mjs --new [ref] --staged [--also <ref>]
//
// WHY IT EXISTS. In a `.ts` file, JSDoc types and `@param` names are PROSE: the compiler ignores them entirely
// (they are only authoritative under `checkJs`, in `.js`). So a comment can document an argument the function
// does not take, or a type it contradicts, and every check in this repo stays green. That matters more here
// than in most repos, because contract.ts's JSDoc is lifted verbatim into what the MODEL reads
// (`gen-api-docs.mjs`) — drift there does not just mislead a reader, it ships a wrong API reference.
//
// It found this on main the day it was written: `__loads`'s doc block sat ABOVE `__housekeeping`'s, so two
// blocks were stacked with no declaration between them. `__loads` had no documentation at all, and the block
// a reader would attribute to `__housekeeping` advertised an `opts.clear` it does not accept.
//
// WHAT IT CHECKS, and deliberately not more:
//
//   - ORPHANED  a doc block immediately followed by another doc block. Nothing can be documenting nothing.
//   - ORPHANED  (stranded) ANY doc block with only whitespace before the next `/**`, @param or not; the file's
//               module header is exempt. Ratcheted by LINE under `--new`, not by file (see there).
//   - UNKNOWN   `@param foo` where `foo` appears nowhere in the declaration below it.
//   - TYPE      `@param {string} x` where `x: number` — only when BOTH are concrete primitives that disagree.
//
// MISSING `@param`s are FINE and never reported. AGENTS.md asks for `@param`/`@returns` "where useful", so a
// doc that covers two of three arguments is a choice, not a defect. What is never a choice is a doc that is
// WRONG: a subset misleads nobody, a contradiction misleads everybody.
//
// The type check is narrow on purpose. `{Object}` for a `Record<…>` and `{Function}` for a function type are
// JSDoc's own vaguer spellings, not drift, and flagging them is how a check gets suppressed. Only
// string/number/boolean disagreeing with a different concrete primitive is reported.
//
// So is the @param check. A block above `range: mlRange,` documents a function declared in ANOTHER file, at the
// point it joins the API rather than where it is written — this repo does that for about forty members of the
// `window.ml` literal. Nothing in this file can contradict those parameters, so the block is skipped. Reporting
// it was worse than useless: the scan for the declaration ran past the one-line property into the members that
// FOLLOW, so `@param step` was reported and `@param a` was not, on nothing more than which of those words
// happened to appear in the next thirty lines. A finding that cannot be fixed at the line it names teaches
// people to pass the check rather than read it.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");
const SKIP = /\.gen\.ts$|\.d\.ts$/;
/** Concrete primitives. A JSDoc type outside this set is never compared — see the header. */
const PRIMS = new Set(["string", "number", "boolean"]);
/** `name: otherFunction,` on an object literal — documented here, declared elsewhere. See `declarationBelow`. */
const ALIAS = /^\s*[A-Za-z_$][\w$]*\s*:\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*,\s*$/;

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined; };

function sources() {
    const out = [];
    const walk = (dir) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) { walk(full); continue; }
            if (/\.tsx?$/.test(e.name) && !SKIP.test(e.name)) out.push(path.relative(ROOT, full));
        }
    };
    walk(SRC);
    return out.sort();
}

/**
 * The declaration a doc block documents: the lines from it to the one closing its parameter list.
 *
 * Blank and `//` lines between the block and the declaration are skipped — a trailing aside above a function
 * is common here and is not a reason to give up on the check.
 *
 * `alias` says the thing below is `name: someFunction,` — a property whose value is declared in another
 * file. There is no parameter list here to compare against; see `check`.
 */
function declarationBelow(lines, i) {
    while (i < lines.length && (!lines[i].trim() || lines[i].trimStart().startsWith("//"))) i++;
    if (i >= lines.length) return { text: "", orphaned: false, alias: false };
    // A doc block directly under a doc block documents NOTHING. That is a finding, not a parse failure.
    if (lines[i].trimStart().startsWith("/**")) return { text: "", orphaned: true, alias: false };
    if (ALIAS.test(lines[i])) return { text: lines[i], orphaned: false, alias: true };
    const out = [];
    let depth = 0, opened = false;
    for (let j = i; j < lines.length && j < i + 30; j++) {
        out.push(lines[j]);
        for (const ch of lines[j]) {
            if (ch === "(") { depth++; opened = true; }
            else if (ch === ")") depth--;
        }
        if (opened && depth <= 0) break;
    }
    return { text: out.join("\n"), orphaned: false, alias: false };
}

/**
 * The doc block that follows the one ending on line `end` when only whitespace separates them: its first and
 * last line (1-based), or `null`. A `//` or `/* *\/` line in between makes it `null` — that is the
 * `@param` ORPHANED case, which `declarationBelow` looks through.
 */
function nextBlockSpan(lines, end) {
    if (lines[end].slice(lines[end].indexOf("*/") + 2).trim()) return null;
    let j = end + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    if (j >= lines.length || !lines[j].trimStart().startsWith("/**")) return null;
    let k = j;
    while (k < lines.length && !lines[k].includes("*/")) k++;
    return { from: j + 1, to: Math.min(k, lines.length - 1) + 1 };
}

/**
 * Each `/** … *\/` block in a file, with the line it starts on and the declaration under it. `stranded` (and
 * `next`, the following block's span) is set when another doc block follows with only whitespace between,
 * except for the module header: a block preceded by nothing but blanks and `//` lines (so the file's first, a
 * `//` line that mentions `/**` aside) and followed by a blank line, which AGENTS.md asks for so it is not read as
 * the first declaration's doc.
 */
function blocks(rel) {
    const lines = readFileSync(path.join(ROOT, rel), "utf8").split("\n");
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].includes("/**")) continue;
        const start = i;
        while (i < lines.length && !lines[i].includes("*/")) i++;
        const end = Math.min(i, lines.length - 1);
        let next = nextBlockSpan(lines, end);
        if (next && next.from > end + 2
            && lines.slice(0, start).every((l) => !l.trim() || l.trimStart().startsWith("//"))) next = null;
        out.push({ line: start + 1, doc: lines.slice(start, end + 1).join("\n"), stranded: !!next, next, ...declarationBelow(lines, end + 1) });
    }
    return out;
}

/** The findings in one file. */
function check(rel) {
    const found = [];
    for (const b of blocks(rel)) {
        const params = [...b.doc.matchAll(/@param\s+(?:\{([^}]*)\}\s*)?\[?([A-Za-z_$][\w$.]*)/g)]
            .map((m) => ({ type: (m[1] || "").trim(), name: m[2] }));
        if (b.stranded) {
            found.push({
                rel, line: b.line, kind: "ORPHANED",
                detail: `stranded: documents nothing, the next thing is another doc block (line ${b.next.from}); fold it back onto its declaration`,
                ...(params.length ? {} : { span: [b.line, b.next.to] }),
            });
            continue;
        }
        if (!params.length) continue;
        if (b.orphaned) {
            found.push({ rel, line: b.line, kind: "ORPHANED", detail: "documents nothing — the next thing is another doc block" });
            continue;
        }
        if (!b.text) continue;
        // `range: mlRange,` — a property whose value is a function declared in ANOTHER file, documented where
        // it joins the API rather than where it is written. Its parameters are real; they are just not in this
        // file, so nothing here can contradict them. Without this the 30-line window runs past the property and
        // collects the members that FOLLOW, and whether `@param step` is reported comes down to whether that
        // word happens to appear in them — which it did for `ml.range`, giving two findings that are unfixable
        // at the line they name. An arbitrary finding is worse than no finding: it teaches people to pass the
        // check rather than read it.
        if (b.alias) continue;
        // A destructured parameter has no name of its own, so `@param options` cannot be matched against the
        // declaration. Its PROPERTIES can be, and `@param options.think` is the form that actually rots.
        const destructured = /\(\s*\{|,\s*\{/.test(b.text);
        for (const p of params) {
            const parts = p.name.split(".");
            const probe = parts.length > 1 ? parts[parts.length - 1] : parts[0];
            const present = new RegExp(`\\b${probe.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(b.text);
            if (!present) {
                if (parts.length === 1 && destructured) continue;   // the unnamed options object itself
                found.push({ rel, line: b.line, kind: "UNKNOWN", detail: `@param ${p.name} — no such parameter` });
                continue;
            }
            if (!PRIMS.has(p.type.toLowerCase())) continue;
            const m = new RegExp(`\\b${probe}\\s*\\??\\s*:\\s*([^,)=;]+)`).exec(b.text);
            if (!m) continue;
            const declared = m[1].toLowerCase();
            const others = [...PRIMS].filter((x) => x !== p.type.toLowerCase());
            if (!declared.includes(p.type.toLowerCase()) && others.some((x) => new RegExp(`\\b${x}\\b`).test(declared)))
                found.push({ rel, line: b.line, kind: "TYPE", detail: `@param {${p.type}} ${p.name} — declared ${m[1].trim()}` });
        }
    }
    return found;
}

/**
 * The lines a diff ADDS, by file: a Map of each `+++ b/<file>` to a Map of new-side line number → added text.
 * Each `@@ -a,b +c,d @@` header gives the line `c` its added lines start at, and the counts `b` and `d` say how
 * many removed and added lines the hunk holds. A line is read as a hunk line while those counts last and as a
 * header only after, so an added line whose own text starts with `++` (`+++i;`) is counted, not skipped.
 */
function addedLinesByFile(diff) {
    const out = new Map();
    let file = "", n = 0, oldLeft = 0, newLeft = 0;
    for (const line of diff.split("\n")) {
        if (oldLeft > 0 || newLeft > 0) {
            if (line.startsWith("+")) { out.get(file)?.set(n++, line.slice(1)); newLeft--; }
            else if (line.startsWith("-")) oldLeft--;
            else if (line.startsWith(" ")) { n++; oldLeft--; newLeft--; }
            continue; // "\ No newline at end of file" is neither side
        }
        const f = /^\+\+\+ (?:b\/(.+)|\/dev\/null)$/.exec(line);
        if (f) { file = f[1] || ""; if (file) out.set(file, new Map()); continue; }
        const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (h) { oldLeft = h[1] === undefined ? 1 : Number(h[1]); n = Number(h[2]); newLeft = h[3] === undefined ? 1 : Number(h[3]); }
    }
    return out;
}

const all = sources().flatMap(check);

if (flag("new")) {
    const { execFileSync } = await import("node:child_process");
    const base = opt("new") || "origin/main";
    const also = flag("staged") ? opt("also") : undefined;
    const diffAgainst = (ref) => {
        const range = flag("staged") ? ["diff", "--cached", "--unified=0", ref] : ["diff", "--unified=0", `${ref}...HEAD`];
        try { return execFileSync("git", [...range, "--", "src"], { cwd: ROOT, encoding: "utf8" }); }
        catch { console.log(`check-jsdoc: cannot diff against ${ref} — skipping.`); process.exit(0); }
    };
    const diff = diffAgainst(base);
    // Same staleness warning as the code index: `base...HEAD` cannot see staged work, and a falsely clean
    // answer is the worst thing a check can produce.
    if (!flag("staged")) {
        let pending = "";
        try { pending = execFileSync("git", ["status", "--porcelain", "--", "src"], { cwd: ROOT, encoding: "utf8" }); } catch { /* not a work tree */ }
        const n = pending.split("\n").filter(Boolean).length;
        if (n) console.error(`check-jsdoc: ${n} uncommitted file(s) under src/ are NOT in this range. Pass --staged.`);
    }
    // Which FILES this change touches, and which @param lines it ADDS. A finding counts when the change either
    // introduced the line or edited the file the finding is in — a ratchet, so the backlog is nobody's problem.
    //
    // A stranded block with no @param is the exception: dozens of them sat on main when it was added, so the file rule would
    // fail an unrelated change for editing a file that already had one. It counts only when the change ADDED a
    // line inside its span (the stranded block's first line through the next block's last), which is what an
    // insertion between a doc and its declaration, or a doc written above a doc, does.
    let addedLines = addedLinesByFile(diff);
    if (also) {
        // A merge commit: a line counts as added only when it is added against BOTH parents, so what the merged-in
        // side brought is not this commit's edit.
        const other = addedLinesByFile(diffAgainst(also));
        const kept = new Map();
        for (const [rel, lines] of addedLines) {
            const both = new Map([...lines].filter(([n]) => other.get(rel)?.has(n)));
            if (both.size) kept.set(rel, both);
        }
        addedLines = kept;
    }
    const touched = new Set(addedLines.keys());
    const addedDocs = new Set([...addedLines].filter(([, added]) => [...added.values()].some((t) => /@param|\/\*\*/.test(t)))
        .map(([rel]) => rel));
    const hits = all.filter((h) => h.span
        ? [...(addedLines.get(h.rel)?.keys() || [])].some((n) => n >= h.span[0] && n <= h.span[1])
        : touched.has(h.rel) && addedDocs.has(h.rel));
    if (hits.length) {
        for (const h of hits) console.log(`${h.rel}:${h.line}\t${h.kind}\t${h.detail}`);
        console.error(`\n${hits.length} JSDoc finding(s) in documentation this change touches. TypeScript does not`
            + ` check these in a .ts file, and contract.ts's JSDoc is lifted verbatim into what the MODEL reads —`
            + ` a wrong @param there ships a wrong API reference. A MISSING @param is fine; a wrong one is not.`);
        process.exit(1);
    }
    console.log(`check-jsdoc: the documentation this change touches matches its declarations.`);
    process.exit(0);
}

for (const h of all) console.log(`${h.rel}:${h.line}\t${h.kind}\t${h.detail}`);
console.log(`\n${all.length} finding(s) across ${sources().length} files.`);
process.exit(flag("strict") && all.length ? 1 : 0);
