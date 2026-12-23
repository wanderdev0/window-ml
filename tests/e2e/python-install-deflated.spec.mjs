// python-install-deflated.spec.mjs — a deflated wheel installs in the shipped readonly worker, in real Chromium, after
// its lockdown, and what it unpacked with stays out of reach. Real Chromium because the lockdown's allow-list strip
// deletes every global outside ALLOWED_GLOBALS from the worker's own scope, `DecompressionStream` among them, and
// Node's strip reaches only a stand-in `self` (#2291: every deflated wheel failed "DecompressionStream is not defined"
// in Chromium while every Node row passed). Driven through the install test python_install sends (PY_INSTALL_TEST):
// the wheel is stored in the package mirror, then a candidate worker puts it in place after its lockdown and imports
// it. Self-skips without the bundled Pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launchExtension, configureExtension, waitForMl, approveGates } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { wheel } from "../fixtures/wheel-zip.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HAS_PYODIDE = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs"));

/** A wheel whose entries are all deflated, with `source` as its one module. Its bytes, filename and sha256. */
function deflated(name, source) {
    const bytes = wheel([[`${name}/__init__.py`, source, { method: 8 }]], { dist: `${name}-1.0.dist-info` });
    return { bytes: [...bytes], filename: `${name}-1.0-py3-none-any.whl`, sha256: createHash("sha256").update(bytes).digest("hex") };
}

// --- a deflated install in the shipped worker, after its lockdown ---

test("a deflated wheel installs and imports in a candidate worker after the lockdown, and its module cannot reach the inflater", async () => {
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(180_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
        // One python_exec run, so the offscreen document that hosts the workers exists.
        fake.setScript([{ tool: "python_exec", args: { code: "print(1)" } }, { content: "Done." }]);
        const page = await ext.context.newPage();
        await page.goto(site.url + "/");
        await waitForMl(page);
        approveGates(ext);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "wake", hud: "quiet", surface: "hud" }, { approvalRouting: "both" }), tabId);
        await expect.poll(() => fake.calls().length, { timeout: 90_000 }).toBeGreaterThanOrEqual(2);

        // A library frame (its file is under /shared/packages) has its own `import js` answered: the widest view an
        // installed module gets. It raises, failing the import, if any name the inflater could be read by is there.
        const probe = deflated("wmldeflated", [
            "import js",
            "V = 1",
            "_names = set(dir(js)) | set(dir(js.globalThis))",
            "_seen = sorted(n for n in _names if 'ecompress' in n or 'nflate' in n)",
            "if _seen:",
            "    raise RuntimeError('reached: ' + ','.join(_seen))",
            // By identity, not by key: every function on globalThis's prototype chain (own names, enumerable or not, at
            // every level) is read and its own `.name` compared, so the constructor held under another key is found too.
            "from pyodide.ffi import jsnull",
            "_keys, _o = set(), js.globalThis",
            "while _o is not None and _o is not jsnull:",   // the chain's end is JS null, which Pyodide gives as jsnull
            "    _keys |= set(js.Object.getOwnPropertyNames(_o))",
            "    _o = js.Object.getPrototypeOf(_o)",
            "_fns, _held = 0, []",
            "for _k in sorted(_keys):",
            "    try:",
            "        _v = getattr(js.globalThis, _k)",
            "    except Exception:",
            "        continue",
            "    if not callable(_v):",
            "        continue",
            "    _fns += 1",
            "    try:",
            "        _n = _v.name",
            "    except Exception:",
            "        continue",
            "    if _n == 'DecompressionStream':",
            "        _held.append(_k)",
            "if _held:",
            "    raise RuntimeError('held under: ' + ','.join(_held))",
            "if _fns < 10 or 'Object' not in _keys:",
            "    raise RuntimeError('the walk saw too little to mean anything: %d functions' % _fns)",
        ].join("\n") + "\n" + "# padding, so the entry deflates\n".repeat(64));
        const stored = await ext.sw.evaluate(async (w) => {
            const db = await new Promise((res, rej) => { const q = indexedDB.open("ml-pkg-mirror", 1); q.onupgradeneeded = () => q.result.createObjectStore("wheels", { keyPath: "sha256" }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
            const buf = new Uint8Array(w.bytes).buffer;
            await new Promise((res, rej) => { const t = db.transaction("wheels", "readwrite"); t.objectStore("wheels").put({ sha256: w.sha256, name: "wmldeflated", version: "1.0", filename: w.filename, size: buf.byteLength, bytes: new Blob([buf]), stored: Date.now() }); t.oncomplete = res; t.onerror = () => rej(t.error); });
            return buf.byteLength;
        }, probe);
        expect(stored).toBe(probe.bytes.length);
        const r = await ext.sw.evaluate((m) => chrome.runtime.sendMessage(m),
            { type: "PY_INSTALL_TEST", run: "e2e-deflated", wheels: [{ filename: probe.filename, sha256: probe.sha256 }], modules: ["wmldeflated"], scope: ["wmldeflated"] });
        expect(r?.error ?? null, "the deflated wheel unpacked, was put in place and imported").toBeNull();
        expect(r?.ok).toBe(true);
    } finally {
        await ext.close();
        fake.stop?.();
        site.stop?.();
    }
});
