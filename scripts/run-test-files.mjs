// run-test-files.mjs — `node --test` for scripts/test.mjs, but it starts the files in the order given.
//
//   node [--import …] scripts/run-test-files.mjs --jobs=<n> [--times=<file>] [--open-after=<ms>] <test files…>
//
// `node --test` sorts its files by name before it starts them, so a long file late in the alphabet runs on alone at the
// end. `run()` of node:test keeps the order. A file named twice runs once. What the command adds to `run()` is done here: the spec reporter on stdout
// (and scripts/test-times-reporter.mjs into `--times`), exit code 1 for a failed run, and on SIGINT or SIGTERM the end of
// every test file still running. The `--import` flags of this process reach each file's process.
//
// The spec reporter prints a file's tests only once they have ended, so a run that hangs or is cut names nothing. A file still
// running after `--open-after` (10 min) is named once on stderr with the last test it reported open, and so is every one at a
// signal. That is what this process has heard, which can be less than what runs: a test that never yields keeps its own start
// from being sent, and a test declared in another module than the file is not reported.

import { createWriteStream } from "node:fs";
import path from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import times from "./test-times-reporter.mjs";

const args = process.argv.slice(2);
const value = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const given = args.filter((a) => !a.startsWith("--")), files = given.filter((f, i) => given.findIndex((g) => path.resolve(g) === path.resolve(f)) === i), concurrency = Number(value("jobs"));
if (!files.length || !Number.isInteger(concurrency) || concurrency < 1) {
    console.error("usage: run-test-files.mjs --jobs=<n> [--times=<file>] [--open-after=<ms>] <test files…>");
    process.exit(2);
}
const stop = new AbortController();
/** The files running now: when each started, and its tests reported started and not ended, innermost last. */
const open = new Map();
/** Name a running file on stderr, with the last test it reported open. */
const name = (file, { since, tests }) => console.error(`still running after ${Math.round((Date.now() - since) / 1000)} s: ${path.relative(process.cwd(), file)}, ${tests.length ? `last test reported open: "${tests.at(-1).name}"` : "no open test reported"}`);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { process.exitCode = 1; for (const [file, at] of open) name(file, at); stop.abort(); });

const events = run({ files, concurrency, signal: stop.signal });
// "dequeue" and "complete" come as they happen; the events the reporters read wait for the tests before them.
const isFile = (d) => d.nesting === 0 && path.resolve(d.name) === path.resolve(d.file ?? "");
events.on("test:dequeue", (d) => {
    if (!isFile(d)) return void open.get(d.file)?.tests.push({ name: d.name, nesting: d.nesting });
    const at = { since: Date.now(), tests: [] };
    at.timer = setTimeout(() => name(d.file, at), Number(value("open-after") ?? 600_000)).unref();
    open.set(d.file, at);
});
events.on("test:complete", (d) => {
    const at = open.get(d.file);
    if (!at) return;
    if (isFile(d)) { clearTimeout(at.timer); open.delete(d.file); return; }
    const i = at.tests.findLastIndex((x) => x.name === d.name && x.nesting === d.nesting);
    if (i >= 0) at.tests.splice(i, 1);
});
events.on("test:summary", (d) => { if (!d.success) process.exitCode = 1; });
events.compose(new spec()).pipe(process.stdout);
if (value("times")) events.compose(times).pipe(createWriteStream(value("times")));
