// files-masked-run.spec.mjs — a scripted run over a hidden file and a registered secret: what the model is given, what the sidebar draws, and what is left on disk.

// The rules have their own unit and red-team rows. This is the one place where they meet in the built extension: the
// worker's registry, the offscreen document's reader, Python's mount, `ml.fs` in an isolated world, the step's diff and
// the sidebar. The two files are seeded before the first model call (`agentFiles`), so nothing the model wrote put the
// values into its own history.
import { test, expect } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";

/** The registered secret's value, in a file the model may read. */
const SECRET = "kq7Zt4Wm9pXc2Lrv";
/** What only the hidden file holds. */
const HIDDEN = "onlyInDotEnv8841";
const CONFIG = `mode=old\npassword=${SECRET}\nregion=north\n`;

/** One change of the readable file from each language, and an attempt at the hidden one from each. */
const PY_READ = `import os
print(sorted(os.listdir('/files/agent')))
print(open('/files/agent/settings.ini').read())
try:
    print('READ', open('/files/agent/.env').read())
except OSError as e:
    print(type(e).__name__, e)`;
const JS_READ = `const text = await ml.fs.readFile("/files/agent/settings.ini", "utf8");
let env;
try { env = "READ " + await ml.fs.readFile("/files/agent/.env", "utf8"); } catch (e) { env = e.code + " " + e.message; }
return { text, env };`;
const PY_EDIT = `p = '/files/agent/settings.ini'
t = open(p).read()
with open(p, 'w') as f:
    f.write(t.replace('mode=old', 'mode=python'))`;
const JS_EDIT = `const p = "/files/agent/settings.ini";
const t = await ml.fs.readFile(p, "utf8");
await ml.fs.writeFile(p, t.replace("region=north", "region=south"));
return "written";`;

/** The stored bytes of every file of the one session, read from the extension's own database: no mask is in this path. */
const storedFiles = (sw) => sw.evaluate(async () => {
    const wait = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await wait(indexedDB.open("ml-agent-files"));
    const nodes = await wait(db.transaction("nodes").objectStore("nodes").getAll());
    const out = {};
    for (const n of nodes) if (n.blob) out[n.path] = await (await wait(db.transaction("blobs").objectStore("blobs").get(n.blob))).text();
    db.close();
    return out;
});

/** The text of the model's `n`th tool result (0 is the first), from the last request it was sent. */
const toolResult = (fake, n) => {
    const m = fake.calls().at(-1).messages.filter((x) => x.role === "tool")[n];
    return typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? null);
};

// --- a hidden file and a registered secret, through a whole run ---

test("a run reads and edits a file that holds a registered secret, beside a hidden .env: neither value reaches the model or the sidebar, and the file keeps the real one", async () => {
    test.skip(!fs.existsSync(new URL("../../dist/pyodide/pyodide.mjs", import.meta.url)), "needs the Pyodide core in dist/pyodide (npm run fetch-pyodide, then build)");
    test.setTimeout(180000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "overlay" });
        await ext.sw.evaluate((value) => chrome.storage.local.set({ ml_secret_registry: [{ name: "DB_PASSWORD", value }] }), SECRET);
        const page = await ext.context.newPage();
        await page.goto(site.url);
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
        fake.setScript([
            { tool: "python_exec", args: { code: PY_READ } },
            { tool: "exec", args: { js: JS_READ } },
            { tool: "python_exec", args: { code: PY_EDIT } },
            { tool: "exec", args: { js: JS_EDIT } },
            { content: "done" },
        ]);
        await ext.sw.evaluate(([id, agentFiles]) => globalThis.__mlStartUserRunForTest(id, { task: "edit the settings", hud: "quiet", surface: "overlay" }, { approvalRouting: "both", agentFiles }),
            [tabId, { "agent/settings.ini": CONFIG, "agent/.env": `TOKEN=${HIDDEN}\n` }]);
        await expect.poll(async () => {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
            return fake.calls().length;
        }, { timeout: 90000 }).toBe(5);

        // Both languages read the file: its other lines are whole, so a result with no secret in it is not an empty one.
        for (const [n, who, refusal] of [[0, "Python", "is hidden"], [1, "ml.fs", "EACCES: permission denied"]]) {
            const r = toolResult(fake, n);
            for (const line of ["mode=old", "password=", "region=north"]) expect(r, `${who} read the file's own lines`).toContain(line);
            expect(r, `${who} was refused the hidden file`).toContain(refusal);
            expect(r, `${who} did not read the hidden file`).not.toContain("READ ");
        }
        const sent = JSON.stringify(fake.calls());
        expect(sent, "no request to the model holds the registered value").not.toContain(SECRET);
        expect(sent, "no request to the model holds the hidden file's text").not.toContain(HIDDEN);

        // Each edit was made from a masked read; the store holds the real value, and the hidden file as it was.
        expect(await storedFiles(ext.sw)).toEqual({
            "settings.ini": CONFIG.replace("mode=old", "mode=python").replace("region=north", "region=south"),
            ".env": `TOKEN=${HIDDEN}\n`,
        });

        // The sidebar, with every step open and the Python step's diff drawn (an exec's writes have no diff row).
        const frame = await openRunInSidebar(page, { task: "edit the settings" });
        await expect(frame.locator(".msg.asst:not(.streaming)")).toContainText("done", { timeout: 20000 });
        const steps = frame.locator(".astep.tool");
        await expect(steps).toHaveCount(4);
        for (const step of await steps.all()) if (!await step.evaluate((e) => e.classList.contains("open"))) await step.locator(".astep-head").press("Enter");
        const edits = frame.locator(".stedits");
        await expect(edits).toHaveCount(1);
        // By keyboard: the steps above are still sliding open, and a click aimed at the row then lands beside it (1 in 15).
        await edits.locator("button[aria-expanded]").press("Enter");
        await expect(edits.locator(".stedits-diff")).toContainText("mode=old");
        await expect(edits.locator(".stedits-diff")).toContainText("mode=python");
        await expect(edits.locator(".stedits-diff"), "the unchanged line that holds the secret is in the diff").toContainText("password=");
        const drawn = await frame.locator("body").innerHTML();
        expect(drawn, "the sidebar draws no registered value").not.toContain(SECRET);
        expect(drawn, "the sidebar draws nothing of the hidden file").not.toContain(HIDDEN);
    } finally { await ext.context.close(); await fake.stop(); await site.stop(); }
});
