// one.mjs — runs bench.py on the shipped core with the dialect set up as the worker sets it up, and prints ONE JSON object.
// From the repo root, after `npm run build`: node --import tsx notebooks/python-dialect/mpl-cost/one.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dialectSetup } from "../../../src/python/python-dialect-run.ts";
import { startPackages } from "../../../src/python/python-env.ts";

const data = path.join(import.meta.dirname, "../data");
const files = Object.fromEntries(["whitelist.json", ...["stdlib", "numpy", "pandas", "pil"].map((m) => `manifest-${m}.json`)].map((f) => [f, fs.readFileSync(path.join(data, f), "utf8")]));
const core = path.resolve("dist/pyodide");
const { loadPyodide } = await import(path.join(core, "pyodide.mjs"));
const py = await loadPyodide({ indexURL: core + "/", stdout: () => {}, stderr: () => {} });
await startPackages(py);
const why = await py.runPythonAsync(dialectSetup(files));
if (why) throw new Error(why);
const loadavg_start = os.loadavg(), t = performance.now();
py.runPython(fs.readFileSync(path.join(import.meta.dirname, "bench.py"), "utf8"));
const out = JSON.parse(await py.runPythonAsync(`json.dumps(measure(${JSON.stringify(JSON.parse(files["whitelist.json"]).nodes)}), default=str)`));
out.meta = { core: JSON.parse(fs.readFileSync("tools/pyodide-dist.json", "utf8")).artefact.tag, pyodide: py.version, node: process.version, platform: `${process.platform} ${process.arch}`, cpu: os.cpus()[0]?.model ?? "?",
    loadavg_start, loadavg_end: os.loadavg(), seconds: Math.round((performance.now() - t) / 100) / 10, date: new Date().toISOString().slice(0, 19) + "Z" };
process.stdout.write(JSON.stringify(out));
