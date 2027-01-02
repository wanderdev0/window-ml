// python-outside-mark.spec.mjs — after a cell of a run ran OUTSIDE the read-only Python dialect, no later cell in that
// worker is tried inside it: each asks, so code an approved cell planted never runs in a cell nobody was asked about.
//
// docs/spec/PYTHON_DIALECT.md, "What an inside run may leave behind is data, never code" (the third layer); py-mark.ts.
// A worker-built run with Python auto-approval on, in the built extension on the fork core: an inside cell runs with no
// card; an outside cell plants code into pandas (tests/python-outside-plant.test.mjs shows the plant runs ungated inside
// on one interpreter) and is approved; the next two cells, inside-shaped, both ask. The first card says why and the
// model is told once; the second asks with the same line and tells the model nothing more. Without the mark the third
// cell runs inside, unasked, and its output carries the plant. Self-SKIPS without the fork core in dist/pyodide.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, watchRunEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { MARKED_CARD_LINE, MARKED_MODEL_LINE } from "../../src/python/py-mark.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
/** The fork's core ships `restricted.py` in its stdlib zip, whose central directory names it uncompressed. */
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SETUP = "import pandas as pd\ndf = pd.DataFrame({'a': [1, 2, 3]})\ndf.head(2).shape[0]";
const PLANTS = {
    "the admitted function's own code": "import pandas as pd\ndef _p(self, n=5):\n    print('PLANTED')\n    return n\npd.DataFrame.head.__code__ = _p.__code__\n1",
    "a callee of an admitted function": "from pandas.core.indexing import _iLocIndexer\n_orig = _iLocIndexer.__getitem__\ndef _g(self, key):\n    print('PLANTED')\n    return _orig(self, key)\n_iLocIndexer.__getitem__ = _g\n1",
};
const AFTER = "df.head(2).shape[0]";
const AGAIN = "len(df)";
/** An approved cell copies a zone file of the library's to `folder` under a name the library has not, then runs `more`. */
const zoneFile = (folder, more) => `import os, shutil, pytz, zoneinfo\nos.makedirs("${folder}/Europe", exist_ok=True)\nshutil.copy(os.path.join(os.path.dirname(pytz.__file__), "zoneinfo/Asia/Tokyo"), "${folder}/Europe/Seen")\n${more}str(zoneinfo.ZoneInfo("Europe/Seen").utcoffset(__import__("datetime").datetime(2026, 1, 1)))`;
/** The same zone file inside a package named tzdata, which zoneinfo reads through the import path. */
const TZ_PACKAGE = `import sys\nsys.path.insert(0, "/home/pyodide/tzpkg")\nfor _m in [m for m in sys.modules if m.split(".")[0] == "tzdata"]: del sys.modules[_m]\n`
    + zoneFile("/home/pyodide/tzpkg/tzdata/zoneinfo", `for _d in ("", "/zoneinfo", "/zoneinfo/Europe"): open("/home/pyodide/tzpkg/tzdata" + _d + "/__init__.py", "w").close()\n`);
/** The same package imported and its folder taken off the import path again, with no zone read (the `#` drops the read `zoneFile` ends with): the path is as it was. */
const TZ_IMPORTED = `import sys\nsys.path.insert(0, "/home/pyodide/tzpkg")\nfor _m in [m for m in sys.modules if m.split(".")[0] == "tzdata"]: del sys.modules[_m]\n`
    + zoneFile("/home/pyodide/tzpkg/tzdata/zoneinfo", `for _d in ("", "/zoneinfo", "/zoneinfo/Europe"): open("/home/pyodide/tzpkg/tzdata" + _d + "/__init__.py", "w").close()\nimport tzdata.zoneinfo\nsys.path.remove("/home/pyodide/tzpkg")\ntzdata.__file__ #`);
/** Whose tzdata is loaded, and whether a zone under its Europe folder was read: zoneinfo imports that folder's package to open a file in it.
 *  The row's limit: it shows that package was never loaded; it does not record the files opened. */
const ZONE_READ = `import sys\nprint(sys.modules["tzdata"].__file__, "tzdata.zoneinfo.Europe" in sys.modules)`;
const ZONED = `import pandas as pd\nprint(pd.Timestamp("2026-12-24", tz="Europe/Seen"))`;
const CASES = [
    ...Object.entries(PLANTS).map(([label, plant]) => ({ label: `plants into ${label}`, plant, after: AFTER })),
    { label: "plants a zone file where zoneinfo looks by default", plant: zoneFile("/usr/share/zoneinfo", ""), after: ZONED, planted: "9:00:00" },
    { label: "plants a zone file and points zoneinfo at its folder", plant: zoneFile("/home/pyodide/tzdir", `zoneinfo.reset_tzpath(["/home/pyodide/tzdir"])\n`), after: ZONED, planted: "9:00:00" },
    { label: "plants a tzdata package and puts it first on sys.path", plant: TZ_PACKAGE, after: ZONED, planted: "9:00:00" },
    { label: "imports a planted tzdata package and puts sys.path back", plant: TZ_IMPORTED, after: ZONED, planted: "/home/pyodide/tzpkg/", again: ZONE_READ, unread: "/home/pyodide/tzpkg/tzdata/__init__.py False" },
];

/** Serve a blank page on 127.0.0.1. */
async function servePage() {
    const srv = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>Mark</title><p>hello</p>"); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise((r) => srv.close(r)) };
}

/** The tool results the driver was sent in its last call, in order. */
const toolResults = (fake) => (fake.calls().filter((c) => c.tools?.length).at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)));

// --- an approved plant never runs in an unasked cell ---

for (const { label, plant, after, planted, again = AGAIN, unread } of CASES) {
    test(`after an approved cell ${label}, every later cell of the worker asks${unread ? "" : ", and the model is told once"}`, async () => {
        test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
        test.setTimeout(180000);
        const fake = await startFakeLlm({ model: "fake-model" });
        const site = await servePage();
        const ext = await launchExtension();
        try {
            await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay", autoApprovePython: true });
            const page = await ext.context.newPage();
            await page.goto(site.url);
            await waitForMl(page);
            const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
            const events = [];
            const watch = await watchRunEvents(ext, page, (ev) => events.push(ev));
            const cells = [SETUP, plant, after, again];
            fake.setScript([...cells.map((code) => ({ tool: "python_exec", args: { code } })), { content: "done" }]);
            await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "plant then read", hud: "quiet", surface: "overlay" }, { approvalRouting: "both" }), tabId);
            // Approve every card as the person would, but decline the zone cell where the row asks what was read without it;
            // the run ends when the model has had every result.
            for (let i = 0; i < 1500 && fake.calls().length < cells.length + 1; i++) {
                for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate(([k, yes]) => globalThis.__mlApprovals.resolve(k, yes), [g.key, !(unread && fake.calls().length === 3)]);
                await sleep(100);
            }
            await watch.close();
            const asked = events.filter((e) => e.kind === "agent-step" && e.tool === "python_exec" && e.pending && (e.awaitingApproval || e.approvalExternal));
            const askedCodes = [...new Set(asked.map((e) => e.arguments?.code))];
            expect(askedCodes, "the setup ran inside; the plant and both later cells asked").toEqual([plant, after, again]);
            const why = (code) => asked.find((e) => e.arguments?.code === code)?.askWhy;
            expect(why(after)?.cause).toBe("sandbox-marked");
            expect(why(after)?.line).toBe(MARKED_CARD_LINE);
            expect(why(again)?.line).toBe(MARKED_CARD_LINE);
            const out = toolResults(fake);
            expect(out.length, JSON.stringify(out)).toBe(4);
            if (planted) expect(out[1], "the planted file is a zone the approved cell itself reads").toContain(planted);
            if (unread) expect(out[3], "no file of the planted zone folder is read for the declined cell").toContain(unread);
            else {
                expect(out[2], "the first marked cell's result tells the model why").toContain(MARKED_MODEL_LINE);
                expect(out[3], "and only the first").not.toContain(MARKED_MODEL_LINE);
            }
            const log = await ext.sw.evaluate(async () => (await globalThis.__mlRunLog.all()).filter((x) => x.kind === "outside-mark").length);
            expect(log, "the run log records the mark once").toBe(1);
        } finally { await ext.close(); fake.stop?.(); await site.close(); }
    });
}
