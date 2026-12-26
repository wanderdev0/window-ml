// sidebar-css.mjs — the panel's stylesheet as a build serves it: the rules it shares with other pages (switch.css), then sidebar.css.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Write `sidebar.css` to `dest`, the shared rules first. */
export function writeSidebarCss(dest) {
    writeFileSync(dest, ["src/sidebar/switch.css", "src/sidebar/sidebar.css"].map((f) => readFileSync(path.join(ROOT, f), "utf8")).join("\n"));
}
