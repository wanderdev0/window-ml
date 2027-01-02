// js-names.spec.mjs — the top-level names an approved exec leaves for the run's later execs (docs/spec/ONE_EXECUTOR.md
// section 9), in a real Chromium against the fake model, on both mechanisms that give a script a world of its own: the
// userScripts world, and a CDP isolated world with "Allow User Scripts" off. tests/exec-names-*.test.mjs drive the same
// rules through a fake; only a browser shows that the worlds hold the names and that the page cannot read them.

import http from "node:http";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

// One browser and one fake model per route, shared by its rows: each row is a run of its own on a tab of its own.
test.describe.configure({ mode: "default" });

const PAGE = `<!doctype html><title>Shop</title><h2>Alpha</h2><h2>Beta</h2>
<table id="sales"><tr><td>page table</td></tr></table>`;

/** A local site: `/` as it is, `/csp` under a policy with no `unsafe-eval` and no inline script. */
async function startSite() {
    const server = http.createServer((req, res) => {
        const strict = req.url.startsWith("/csp");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...(strict ? { "content-security-policy": "default-src 'self'; script-src 'self'" } : {}) });
        res.end(PAGE);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
    return { url: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

/** Turn "Allow User Scripts" on for the loaded extension, as its chrome://extensions toggle does, and wait until the
 *  worker can use the API. */
async function allowUserScripts(ext) {
    const page = await ext.context.newPage();
    await page.goto("chrome://extensions");
    await page.evaluate(async (id) => {
        await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
        await chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, userScriptsAccess: true });
    }, ext.extensionId);
    await page.close();
    await expect.poll(async () => {
        ext.sw = ext.context.serviceWorkers().findLast((w) => w.url().includes(ext.extensionId)) ?? ext.sw;
        return userScriptsAllowed(ext);
    }, { timeout: 15_000, message: "chrome.userScripts is allowed" }).toBe(true);
}

const userScriptsAllowed = (ext) => ext.sw.evaluate(async () => { try { await chrome.userScripts.getScripts(); return true; } catch { return false; } });

/** An approved script's source: the write to the document puts it outside the read-only dialect, so a person is asked and
 *  it runs in a world, where its names are live. */
const approved = (js) => ({ tool: "exec", args: { js: `document.body.dataset.ran = "1"; ${js}`, world: "isolated" } });
/** A script with no world named, as the model writes it: read-only where the dialect takes it. */
const exec = (js) => ({ tool: "exec", args: { js } });

/** A tool result's own text: without the mark on a page-world result, the note on the isolated world it ran in, or the
 *  turn's step-budget line. */
const value = (result) => result.replace(/^page-writable \(ran in page world\):\n/, "").split("\n\n(Ran in")[0].replace(/\n\[\d+ steps? left[^\]]*\]$/, "");

/**
 * A run on a tab of its own, with every card approved and recorded.
 * @param env the route's browser, fake model and site
 * @param path the site's path
 */
async function startRun(env, path = "/") {
    const { ext, fake, site } = env;
    const url = `${site.url}${path}?run=${++env.runs}`;
    const page = await ext.context.newPage();
    await page.goto(url);
    await waitForMl(page);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
    /** The source of every exec a card asked about. */
    const asked = [];
    let approving = true;
    const approver = (async () => {
        while (approving) {
            for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) {
                if (await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key)) asked.push(g.arguments?.js);
            }
            await new Promise((r) => setTimeout(r, 100));
        }
    })();
    let hash = null;
    /** One turn: the model makes `calls` and answers. Resolves with their results, in order. */
    const turn = async (...calls) => {
        const before = fake.calls().length;
        fake.setScript([...calls, { content: "done" }]);
        if (hash === null) ({ hash } = await ext.sw.evaluate((t) => globalThis.__mlStartUserRunForTest(t, { task: "keep names", surface: "hud", hud: "quiet" }, { approvalRouting: "both" }), tabId));
        else await ext.sw.evaluate((h) => globalThis.__mlUserRunActionForTest(h, "send", { text: "go on", surface: "hud" }), hash);
        await expect.poll(() => fake.calls().length, { timeout: 60_000, message: "the model made every call and answered" }).toBe(before + calls.length + 1);
        await expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
        const results = fake.calls().at(-1).messages.filter((m) => m.role === "tool").slice(-calls.length).map((m) => String(m.content));
        console.log(`[${env.how}] ${JSON.stringify(results.map(value))}`);
        return results;
    };
    /** The control: every exec that ran in a world of its own ran by this route's mechanism, and one did. */
    const ranByRoute = async () => {
        const events = await env.extPage.evaluate(async (run) => (await chrome.runtime.sendMessage({ type: "DUMP_RUN_LOG", payload: { run } })).data.events, hash);
        const hows = events.filter((e) => e.kind === "exec-isolated").map((e) => e.detail?.how);
        expect(hows.length, "an exec ran in a world of its own").toBeGreaterThan(0);
        expect([...new Set(hows)], "the mechanism that ran it").toEqual([env.how]);
        expect(await userScriptsAllowed(ext)).toBe(env.how === "userScripts");
    };
    const end = async () => { approving = false; await approver; await page.close(); };
    return { page, asked, turn, ranByRoute, end, get hash() { return hash; } };
}

/** Declare, read, call, redeclare and delete, each in a later exec. */
async function declareUseDelete(env, path) {
    const run = await startRun(env, path);
    try {
        const r = await run.turn(
            approved("const rows = [1, 2, 3]; let n = 1; function add(x) { n += x; return n }"),
            exec("rows.length"),
            exec("add(4)"),
            exec("n"),
            approved("const rows = [9]"),
            exec("rows.join()"),
            exec("delete rows"),
            exec("rows"),
        );
        expect(value(r[1]), r[1]).toBe("3");
        expect(value(r[2]), r[2]).toBe("5");
        expect(value(r[3]), r[3]).toBe("5");
        expect(value(r[5]), r[5]).toBe("9");
        expect(value(r[6]), r[6]).toBe("true");
        // The script uses no kept name, so it runs in the page's world. Under the strict CSP that goes through the debugger,
        // whose error text opens with what the page blocks instead of "Error:".
        expect(value(r[7]), "a deleted name is no value").toMatch(/(^Error: |The exec threw \(via CDP\): ReferenceError: )rows is not defined/);
        await run.ranByRoute();
    } finally { await run.end(); }
}

for (const how of ["userScripts", "cdp"]) {
    test.describe(`kept names, ${how === "cdp" ? "the debugger's isolated world" : "the userScripts world"}`, () => {
        const env = { how, runs: 0 };

        test.beforeAll(async () => {
            env.fake = await startFakeLlm({ model: "fake-model" });
            env.site = await startSite();
            env.ext = await launchExtension();
            if (how === "userScripts") await allowUserScripts(env.ext);
            await configureExtension(env.ext.sw, { chatUrl: env.fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", cdp: true });
            env.extPage = await env.ext.context.newPage();
            await env.extPage.goto(`chrome-extension://${env.ext.extensionId}/popup.html`);
        });

        test.afterAll(async () => {
            await env.ext?.close();
            await env.fake?.stop();
            await env.site?.stop();
        });

        // --- names last from one exec to the next ---

        test("later execs read, call, redeclare and delete what an earlier one declared", async () => {
            await declareUseDelete(env, "/");
        });

        test("the same on a page whose CSP allows no eval and no inline script", async () => {
            await declareUseDelete(env, "/csp");
        });

        // --- a promise one exec starts and a later one awaits ---

        test("a promise an exec leaves pending runs on, and a later exec awaits its value or catches its error", async () => {
            const run = await startRun(env);
            try {
                const r = await run.turn(
                    approved(`let settled = 0;
                        const slow = async (v) => { await new Promise((r) => setTimeout(r, 1500)); settled++; return v };
                        const p = slow("late");
                        const bad = slow().then(() => { throw new Error("went wrong") });
                        bad.catch(() => {});
                        settled`),
                    approved("const got = await p; got"),
                    approved("let why = null; try { await bad } catch (e) { why = e.message } why"),
                    exec("[settled, got, why].join()"),
                );
                expect(value(r[0]), "the first exec ended with both still pending").toBe("0");
                expect(value(r[1]), r[1]).toBe("late");
                expect(value(r[2]), r[2]).toBe("went wrong");
                expect(value(r[3]), "each ran once").toBe("2,late,went wrong");
                await run.ranByRoute();
            } finally { await run.end(); }
        });

        test("a script that only awaits a kept promise is asked about, and gets the value", async () => {
            const run = await startRun(env);
            try {
                const r = await run.turn(
                    approved('const p = new Promise((r) => setTimeout(() => r("late"), 1500)); "started"'),
                    exec("await p"),
                );
                expect(value(r[0]), r[0]).toBe("started");
                expect(value(r[1]), r[1]).toBe("late");
                expect(run.asked, "both had a card").toHaveLength(2);
                await run.ranByRoute();
            } finally { await run.end(); }
        });

        // --- the page goes ---

        test("after a reload the lost names are told, and a script that uses one is refused though an element answers to it", async () => {
            const run = await startRun(env);
            try {
                await run.turn(approved("const sales = [1, 2]; const other = 3"));
                await run.page.reload();
                await waitForMl(run.page);
                expect(await run.page.evaluate(() => window.sales?.tagName), "control: the page has an element under that name").toBe("TABLE");
                const uses = `document.body.dataset.used = "1"; sales.rows.length`;
                const r = await run.turn(exec("1 + 1"), exec(uses), exec("sales.rows.length"));
                expect(r[0]).toMatch(/The page changed: names from earlier execs are gone \(`sales`, `other`\)\./);
                for (const refused of r.slice(1)) expect(refused).toMatch(/^Error: `sales` from an earlier exec is gone: the page changed\. Nothing ran\. Declare it again\./);
                expect(await run.page.evaluate(() => document.body.dataset.used ?? null), "the refused script did not run").toBeNull();
                expect(run.asked, "no card for a refused script").not.toContain(uses);
                const again = await run.turn(approved("const sales = [7]"), exec("sales[0]"));
                expect(value(again[1]), again[1]).toBe("7");
                await run.ranByRoute();
            } finally { await run.end(); }
        });

        // --- read-only and approved scripts ---

        test("a read-only script and an approved one share names both ways, and the read-only ones ask for nothing", async () => {
            const run = await startRun(env);
            try {
                const survey = "const titles = [...document.querySelectorAll('h2')].map(h => h.textContent)";
                const read = "totals.n + totals.sizes[0]";
                const use = `document.body.dataset.titles = titles.join("|"); titles.length`;
                const r = await run.turn(exec(survey), exec(use), approved("const totals = { n: titles.length, sizes: titles.map((t) => t.length) }"), exec(read));
                expect(value(r[1]), r[1]).toBe("2");
                expect(await run.page.evaluate(() => document.body.dataset.titles)).toBe("Alpha|Beta");
                expect(value(r[3]), r[3]).toBe("7");
                expect(run.asked.length, "only the two scripts that write ask").toBe(2);
                expect(run.asked).not.toContain(survey);
                expect(run.asked).not.toContain(read);
                await run.ranByRoute();
            } finally { await run.end(); }
        });

        // --- a script cancelled partway ---

        const WAITS = "const a = 1; await new Promise(r => setTimeout(r, 60000)); const b = 2";
        const waiting = { tool: "exec", args: { js: WAITS, world: "isolated", expect_ms: 1000 } };
        /** The fake model's cancel of the task its request names, after `first`. */
        const cancel = (first) => async (body) => {
            await first?.();
            const id = /detached as task (t[0-9a-f]+)/.exec(body.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n"))?.[1];
            return { tool: "task", args: { id, op: "cancel" } };
        };

        test("a cancelled script keeps the name it had set, and not the one it never reached", async () => {
            const run = await startRun(env);
            try {
                const r = await run.turn(waiting, cancel(), exec("[typeof a, typeof b].join()"), exec("a"));
                expect(r[0]).toMatch(/^Detached: exec detached as task t/);
                expect(value(r[2]), r.join("\n---\n")).toBe("number,undefined");
                expect(value(r[3]), r[3]).toBe("1");
                await run.ranByRoute();
            } finally { await run.end(); }
        });

        test("a script cancelled after its page was reloaded puts no name in the new page's scope", async () => {
            const run = await startRun(env);
            const reload = async () => { await run.page.reload(); await waitForMl(run.page); };
            try {
                const r = await run.turn(waiting, cancel(reload), exec("[typeof a, typeof b].join()"), exec("a"), exec("b"));
                expect(r[0]).toMatch(/^Detached: exec detached as task t/);
                expect(value(r[2]).split("\n")[0], r.join("\n---\n")).toBe("undefined,undefined");
                expect(value(r[3]), r[3]).toMatch(/^Error: .*(a is not defined|`a` from an earlier exec is gone: the page changed)/);
                expect(value(r[4]), r[4]).toMatch(/^Error: .*(b is not defined|`b` from an earlier exec is gone: the page changed)/);
                await run.ranByRoute();
            } finally { await run.end(); }
        });

        // --- the page's own scripts ---

        test("the page's own world holds no kept name, on window or under any own property of globalThis", async () => {
            const run = await startRun(env);
            try {
                const r = await run.turn(
                    approved(`const keptList = ["kept-" + "marker"]; function keptFn() { return keptList }`),
                    exec("const keptTitles = [...document.querySelectorAll('h2')].map(h => 'kept-' + 'marker')"),
                    approved("keptFn().length + keptTitles.length"),
                );
                expect(value(r[2]), r[2]).toBe("3");
                /** Every place under `globalThis`, four properties deep, that holds a kept name or its value. */
                const look = () => run.page.evaluate(() => {
                    const marker = "kept-" + "marker", names = ["keptList", "keptFn", "keptTitles"];
                    const seen = new Set(), found = names.filter((n) => n in window).map((n) => `window.${n}`);
                    const walk = (v, at) => {
                        if (v === marker) { found.push(at.join(".")); return; }
                        if (v === null || (typeof v !== "object" && typeof v !== "function") || seen.has(v) || at.length > 3) return;
                        seen.add(v);
                        for (const k of Reflect.ownKeys(v)) {
                            if (names.includes(k)) found.push([...at, k].join("."));
                            let x;
                            try { x = v[k]; } catch { continue; }
                            walk(x, [...at, String(k)]);
                        }
                    };
                    walk(globalThis, []);
                    return { found, walked: seen.size };
                });
                const clean = await look();
                expect(clean.found).toEqual([]);
                await run.page.evaluate(() => Object.defineProperty(globalThis, "planted", { value: { keptList: ["kept-" + "marker"] }, configurable: true, enumerable: false }));
                expect((await look()).found, "control: the walk finds what is there").toEqual(["planted.keptList", "planted.keptList.0"]);
                expect(clean.walked).toBeGreaterThan(50);
                await run.ranByRoute();
            } finally { await run.end(); }
        });
    });
}
