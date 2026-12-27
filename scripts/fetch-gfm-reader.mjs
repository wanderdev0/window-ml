// fetch-gfm-reader.mjs — install GitHub's Markdown reader (cmark-gfm, as the Python package cmarkgfm) into gfm-reader/ for the tests that read an export as GitHub would.
// The versions and checksums are in tools/gfm-reader/requirements.txt; to move them, rerun
// `echo cmarkgfm | uv pip compile - --generate-hashes --universal --python-version 3.12 --no-header -o tools/gfm-reader/requirements.txt`.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const WHAT = ["install", "--quiet", "--upgrade", "--require-hashes", "--only-binary", ":all:", "--target", "gfm-reader", "-r", "tools/gfm-reader/requirements.txt"];
/** Run one installer; `undefined` when it is not on this machine. */
const run = (cmd, args) => { const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit" }); return r.error ? undefined : r.status; };

// uv where it is installed: a Python made by uv has no pip.
const status = run("uv", ["pip", ...WHAT, "--python", "python3"]) ?? run("python3", ["-m", "pip", ...WHAT]) ?? 1;
if (status) { console.error("fetch-gfm-reader: neither uv nor python3 -m pip could install the reader."); process.exit(1); }
const check = run("python3", ["-c", "import sys; sys.path.insert(0, 'gfm-reader'); import cmarkgfm; assert '<b>' in cmarkgfm.github_flavored_markdown_to_html('a <b>', options=1 << 17)"]);
process.exit(check ?? 1);
