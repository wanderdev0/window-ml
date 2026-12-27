// gfm-reader.mjs — GitHub's own Markdown reader (cmark-gfm) for tests: what a file we write makes on GitHub, read by the parser GitHub uses.
// Installed by `npm run fetch-gfm-reader` into gfm-reader/, pinned with checksums; nothing is fetched while tests run.

import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("../gfm-reader", import.meta.url));
const PROGRAM = `import json, sys, cmarkgfm
from cmarkgfm.cmark import Options as O
read = lambda s: cmarkgfm.github_flavored_markdown_to_html(s, options=O.CMARK_OPT_UNSAFE | O.CMARK_OPT_FOOTNOTES)
json.dump([read(s) for s in json.load(sys.stdin)], sys.stdout)`;

/** Why a test that needs the reader is skipped, or false. Never in CI, where a missing reader is a failure. */
export const NO_GFM = existsSync(DIR) || process.env.CI ? false : "gfm-reader/ is absent: npm run fetch-gfm-reader";

/**
 * Read Markdown as GitHub does, raw HTML kept, so a tag that got through is in the result.
 * @param {string[]} docs the documents, read in one process
 * @returns {string[]} the HTML of each
 */
export function readAsGitHub(docs) {
    const r = spawnSync("python3", ["-c", PROGRAM], { input: JSON.stringify(docs), encoding: "utf8", maxBuffer: 1 << 28, timeout: 60000, env: { ...process.env, PYTHONPATH: DIR, PYTHONIOENCODING: "utf8" } });
    if (r.status !== 0) throw new Error(`the GitHub reader did not run: ${r.error?.message ?? r.stderr}`);
    return JSON.parse(r.stdout);
}
