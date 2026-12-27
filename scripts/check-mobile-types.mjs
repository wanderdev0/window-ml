#!/usr/bin/env node
// check-mobile-types.mjs — the type-check of the phone app's own files, `mobile/`, for CI's `mobile-bundle` job.
//
//   node scripts/check-mobile-types.mjs   # needs `npm ci` in mobile/ and the generated embed module (sync-embed)
//
// `tsc -p .` in mobile/ also reports about a thousand errors in the root's `src/`, reached through imports: that code is
// written against the extension's JSX types and globals, and the root's own tsc covers it. So this fails on an error in
// a file under mobile/, and on a run that left no readable result, and only COUNTS the rest (no baseline is stored).
// It does not catch a shared file that is right for the extension and wrong for the phone.
// Exit 0 = clean, 1 = an error under mobile/ or no readable result.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOBILE = path.join(ROOT, "mobile");
const AT_FILE = /^(.+?)\((\d+),(\d+)\): error TS\d+: ./;
const NO_FILE = /^error TS\d+: ./;

/**
 * Judge one `tsc --pretty false` run. Output counts as CUT OFF when its last line has no newline, or when a line that
 * is not an indented continuation of an error does not parse as a whole diagnostic.
 * @param {{ stdout: string, status: number | null, signal?: string | null, error?: Error }} run what spawnSync returned
 * @param {{ root: string, mobile: string }} dirs absolute paths; `mobile` is the compiler's cwd
 * @returns {{ ok: boolean, problems: string[], mobileErrors: string[], shared: number, sharedFiles: number,
 *   deps: number }} `problems` says why the run has no readable result; `deps` counts errors inside any node_modules
 */
export function judge(run, { root, mobile }) {
    const stdout = run.stdout || "";
    const problems = [];
    const mobileErrors = [];
    const sharedFiles = new Set();
    let shared = 0, deps = 0, errors = 0;
    if (run.error) problems.push(`the compiler run failed: ${run.error.message}`);
    if (run.signal) problems.push(`the compiler was killed by ${run.signal}`);
    else if (run.status === null || run.status === undefined) problems.push("the compiler left no exit status");
    if (stdout && !stdout.endsWith("\n")) problems.push("the output is cut off: its last line has no newline");

    let previous = false;                  // is there an error for an indented line to continue
    let own = false;                       // and is it one of mobile/'s, whose continuation is printed with it
    for (const line of stdout.split(/\r?\n/)) {
        if (!line) continue;
        if (/^\s/.test(line)) {
            if (!previous) problems.push(`unreadable output line: ${line}`);
            else if (own) mobileErrors[mobileErrors.length - 1] += `\n${line}`;
            continue;
        }
        const at = AT_FILE.exec(line);
        previous = !!at || NO_FILE.test(line);
        own = false;
        if (!previous) { problems.push(`unreadable output line: ${line}`); continue; }
        errors++;
        if (!at) { problems.push(`an error without a file: ${line}`); continue; }
        const file = path.resolve(mobile, at[1]);
        const inMobile = path.relative(mobile, file);
        // Any node_modules segment, not two known folders: a symlinked node_modules is printed by its real path.
        if (file.split(path.sep).includes("node_modules")) deps++;
        else if (inMobile !== ".." && !inMobile.startsWith(`..${path.sep}`) && !path.isAbsolute(inMobile)) {
            own = true;
            mobileErrors.push(path.relative(root, file) + line.slice(at[1].length));
        } else {
            shared++;
            sharedFiles.add(file);
        }
    }
    if (run.status === 0 && errors) problems.push("the compiler exited 0 and printed errors");
    if (run.status > 0 && !errors) problems.push(`the compiler exited ${run.status} and printed no error`);
    return { ok: !problems.length && !mobileErrors.length, problems, mobileErrors, shared, sharedFiles: sharedFiles.size, deps };
}

/** Run mobile/'s own compiler over its project, print the judgement and set the exit code. */
function main() {
    const tsc = path.join(MOBILE, "node_modules", "typescript", "bin", "tsc");
    const run = spawnSync(process.execPath, [tsc, "-p", ".", "--noEmit", "--pretty", "false"],
        { cwd: MOBILE, encoding: "utf8", maxBuffer: 64 << 20 });
    const got = judge(run, { root: ROOT, mobile: MOBILE });
    if (got.mobileErrors.length) {
        console.log(`check-mobile-types: ${got.mobileErrors.length} type error(s) under mobile/:`);
        for (const e of got.mobileErrors) console.log(e);
    }
    if (got.problems.length) {
        console.log("check-mobile-types: no readable result from the compiler:");
        for (const p of got.problems.slice(0, 20)) console.log(`  ${p}`);
        if (run.stderr) console.log(run.stderr.slice(-4000));
    }
    console.log(`check-mobile-types: ${got.shared} error(s) in ${got.sharedFiles} shared file(s) left out (the root's tsc covers them).`);
    if (got.deps) console.log(`check-mobile-types: ${got.deps} error(s) inside node_modules left out.`);
    if (got.ok) console.log("check-mobile-types: no type error under mobile/.");
    process.exitCode = got.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
