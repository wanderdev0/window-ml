// run-test-files.mjs — `node --test` for scripts/test.mjs, but it starts the files in the order given.
//
//   node [--import …] scripts/run-test-files.mjs --jobs=<n> [--times=<file>] <test files…>
//
// `node --test` sorts its files by name before it starts them, so a long file late in the alphabet runs on alone at the
// end. `run()` of node:test keeps the order. What the command adds to `run()` is done here: the spec reporter on stdout
// (and scripts/test-times-reporter.mjs into `--times`), exit code 1 for a failed run, and on SIGINT or SIGTERM the end of
// every test file still running. The `--import` flags of this process reach each file's process.

import { createWriteStream } from "node:fs";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import times from "./test-times-reporter.mjs";

const args = process.argv.slice(2);
const value = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const files = args.filter((a) => !a.startsWith("--")), concurrency = Number(value("jobs"));
if (!files.length || !Number.isInteger(concurrency) || concurrency < 1) {
    console.error("usage: run-test-files.mjs --jobs=<n> [--times=<file>] <test files…>");
    process.exit(2);
}
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { process.exitCode = 1; stop.abort(); });

const events = run({ files, concurrency, signal: stop.signal });
events.on("test:summary", (d) => { if (!d.success) process.exitCode = 1; });
events.compose(new spec()).pipe(process.stdout);
if (value("times")) events.compose(times).pipe(createWriteStream(value("times")));
