// log-dist-reads.mjs — preloaded (`node --import`) before a worker driver: every file under `dist/` the process opens or imports is appended to the file WML_READ_LOG names, for tests/python-build-files.test.mjs.
import fs from "node:fs";
import path from "node:path";
import { registerHooks, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const DIST = path.resolve(import.meta.dirname, "../../dist") + path.sep, out = process.env.WML_READ_LOG;
const append = fs.appendFileSync, seen = new Set();
const note = (f) => {
    const p = f instanceof URL || String(f).startsWith("file:") ? fileURLToPath(f) : typeof f === "string" ? path.resolve(f) : "";
    if (p.startsWith(DIST) && !seen.has(p)) { seen.add(p); append(out, p.slice(DIST.length) + "\n"); }
};
for (const [o, names] of [[fs, ["readFile", "readFileSync", "open", "openSync", "createReadStream"]], [fs.promises, ["readFile", "open"]]]) for (const k of names) { const real = o[k]; o[k] = function (f, ...a) { note(f); return real.call(this, f, ...a); }; }
syncBuiltinESMExports();
registerHooks({ load: (url, ctx, next) => { if (url.startsWith("file:")) note(url.split("?")[0]); return next(url, ctx); } });
