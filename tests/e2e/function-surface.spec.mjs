// function-surface.spec.mjs — the model calls every function form of `functionSurface` in a real browser (docs/spec/FUNCTION_SURFACE.md).
//
// Real Chromium with the built extension against the scripted fake model; every run is one the person starts. Each test
// checks what the model got back, which approval cards were raised, and what the chat page draws for a step. Python
// rows self-skip without the bundled Pyodide.
import http from "node:http";
import { test, expect } from "./fake-log-fixture.mjs";
import { launchExtension, configureExtension, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { HAS_PYODIDE, NO_PYODIDE, chatPage, taskId } from "./background-helpers.mjs";

// --- the served pages, with every fact the surveys are checked against ---

const PRODUCTS = [["Blue kettle", "31.50"], ["Red teapot", "18.00"], ["Green mug", "7.25"]];
const HTML = {
    "/": `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kettle desk - catalogue</title></head><body>
<main id="shop"><h1>Catalogue</h1>
<table id="stock"><tbody>${PRODUCTS.map(([n, p]) => `<tr class="item"><td class="name">${n}</td><td class="price">${p}</td></tr>`).join("")}</tbody></table>
<div class="actions"><button id="del" aria-label="Delete order"><svg width="12" height="12"></svg></button></div>
<a id="next" href="/second">Orders page</a></main></body></html>`,
    "/second": `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kettle desk - orders</title></head><body>
<h1>Orders</h1><ul>${["A-100", "A-101", "A-102", "A-103"].map((o) => `<li class="order">${o}</li>`).join("")}</ul></body></html>`,
};

async function serve() {
    const server = http.createServer((req, res) => {
        const body = HTML[(req.url || "/").split("?")[0]];
        res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(body ?? "no");
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

/** A pass-through in front of the fake that keeps the `usage` of every chat reply, in order: the figures really sent. */
async function usageTap(fake) {
    const sentUsage = [];
    const server = http.createServer((req, res) => {
        const up = http.request(fake.origin + req.url, { method: req.method, headers: req.headers }, (r) => {
            res.writeHead(r.statusCode, r.headers);
            let text = "";
            r.on("data", (c) => { text += c; res.write(c); });
            r.on("end", () => {
                if (req.method === "POST" && req.url.includes("/chat/completions")) {
                    const found = text.split("\n").map((l) => { try { return JSON.parse(l.replace(/^data: /, "")).usage; } catch { return null; } }).filter(Boolean);
                    sentUsage.push(found.at(-1));
                }
                res.end();
            });
        });
        req.pipe(up);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${server.address().port}`;
    return { sentUsage, url: fake.url.replace(fake.origin, origin), stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

// --- one browser, one person-started run ---

/**
 * The extension, the fake model, the served site with its origin approved and open in a tab, and a chat page.
 * @param {object} [config] settings over the defaults here
 * @param {{ tap?: boolean }} [o] `tap`: keep the usage figures the fake sends
 */
async function setup(config = {}, o = {}) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await serve();
    const tap = o.tap ? await usageTap(fake) : null;
    const ext = await launchExtension();
    const errors = [];
    const gates = [];
    let watching = true, watcher = Promise.resolve();
    const close = async () => { watching = false; await watcher; await ext.close(); await tap?.stop(); await fake.stop(); await site.stop(); };
    try {
        await configureExtension(ext.sw, { chatUrl: tap?.url ?? fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off",
            functionSurface: true, autoApproveReadonly: true, autoApprovePython: false, ...config });
        const page = await ext.context.newPage();
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(site.url + "/");
        await waitForMl(page);
        const chat = await chatPage(ext, errors);
        const run = {
            fake, ext, errors, site, page, chat, tap, gates, close, hash: "",
            /** Say yes to every card from now on, keeping each in `gates`: an unanswered card holds the run, so none is missed. */
            approveAll() {
                watcher = (async () => {
                    while (watching) {
                        for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals?.list?.() ?? []).catch(() => [])) {
                            gates.push(g);
                            await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key).catch(() => {});
                        }
                        await new Promise((r) => setTimeout(r, 100));
                    }
                })();
            },
            /** The person starts a run on the tab (the worker's own user-start, with its cards answerable from here). */
            async start(script, task = "look at the page") {
                fake.setScript(script);
                const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
                // In front before the run starts: setup opened the chat page last, and the first call may read the focus.
                await page.bringToFront();
                const started = await ext.sw.evaluate(({ id, text }) => globalThis.__mlStartUserRunForTest(id, { task: text, surface: "hud", hud: "quiet", stream: true, maxSteps: 40 }, { approvalRouting: "both" }), { id: tabId, text: task });
                run.hash = started.hash;
            },
            /** Wait for the model to have been asked `n` times and for the turn to end. */
            async finished(n, timeout = 90_000) {
                await expect.poll(() => fake.calls().length, { timeout, message: `the model was asked ${n} times` }).toBeGreaterThanOrEqual(n);
                await expect.poll(() => ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), run.hash), { timeout: 30_000, message: "the turn settled" }).toBe(false);
            },
            /** Show this run on the chat page, in the front tab. */
            async openChat() {
                await chat.goto(`chrome-extension://${ext.extensionId}/chat.html#/s/${encodeURIComponent(`local:${run.hash}`)}`);
                await chat.bringToFront();
                await expect(chat.locator(".chat-transcript .msg").first()).toBeVisible();
            },
            /** The run's tool steps as the chat page draws them, each folded streak of one tool opened. */
            async steps() {
                await run.openChat();
                await expect(chat.locator(".astreak-head, .astep.tool").first()).toBeVisible();
                for (const head of await chat.locator(".astreak-head").all()) await head.click();
                return chat.locator(".astep.tool");
            },
        };
        return run;
    } catch (e) {
        await close();
        throw e;
    }
}

/** The tool message the model was given by request `i`: the newest one in it. */
const answered = (fake, i) => String(fake.calls()[i].messages.filter((m) => m.role === "tool").at(-1)?.content);
/** The JSON an exec or a cell returned or printed, from the tool message's line that holds it. */
function json(text) {
    for (const line of String(text).split("\n")) {
        const at = line.search(/[[{]/);
        if (at < 0) continue;
        try { return JSON.parse(line.slice(at)); } catch { /* not this line */ }
    }
    throw new Error(`no JSON in: ${text}`);
}
const offered = (body) => body.tools.map((t) => t.function.name);
/** Open one drawn step, whatever view the chat page is in. */
async function opened(step) {
    await step.locator(".astep-head").click();
    return step;
}

const SURVEYS = ["findByText", "interactives", "describeElement", "ancestors", "countMatches", "sampleText", "pageInfo", "chat_metadata"];
const exec = (js, extra = {}) => ({ tool: "exec", args: { js, ...extra } });

// --- page surveys: the tools leave the offer, read-only exec answers the same questions ---

test("switch on: the eight survey tools are not offered, and read-only surveys answer from the served page with no card", async () => {
    test.setTimeout(120_000);
    const run = await setup();
    try {
        run.approveAll();
        await run.start([
            exec('JSON.stringify(ml.queryAll(\'td:contains("Red teapot")\').map(e => [e.tagName, e.className, e.textContent, e.nextElementSibling.textContent]))'),
            exec("JSON.stringify(ml.queryAll('button, a').map(e => { const a = ml.a11y(e); return [e.id, a.role, a.name]; }))"),
            exec("const el = document.querySelector('#del'); const p = el.parentElement; JSON.stringify({ tag: el.tagName, label: el.getAttribute('aria-label'), up: [p, p.parentElement, el.closest('body')].map(n => n.tagName + (n.id ? '#' + n.id : n.className ? '.' + n.className : '')) })"),
            exec("JSON.stringify({ count: ml.queryAll('#stock tr.item').length, sample: ml.queryAll('#stock td.price').map(e => e.textContent) })"),
            exec("JSON.stringify({ url: document.URL, title: document.title })"),
            exec("JSON.stringify({ model: ml.current.run.model, step: ml.current.run.step, calls: ml.current.usage.calls })"),
            { content: "Surveyed." },
        ]);
        await run.finished(7);
        const { fake, site } = run;
        for (const name of SURVEYS) expect(offered(fake.calls()[0]), name).not.toContain(name);
        expect(offered(fake.calls()[0])).toEqual(expect.arrayContaining(["exec", "python_exec"]));
        expect(json(answered(fake, 1))).toEqual([["TD", "name", "Red teapot", "18.00"]]);
        expect(json(answered(fake, 2))).toEqual([["del", "button", "Delete order"], ["next", "link", "Orders page"]]);
        expect(json(answered(fake, 3))).toEqual({ tag: "BUTTON", label: "Delete order", up: ["DIV.actions", "MAIN#shop", "BODY"] });
        expect(json(answered(fake, 4))).toEqual({ count: 3, sample: ["31.50", "18.00", "7.25"] });
        expect(json(answered(fake, 5))).toEqual({ url: `${site.url}/`, title: "Kettle desk - catalogue" });
        expect(json(answered(fake, 6))).toEqual({ model: "fake-model", step: 6, calls: 6 });
        expect(run.gates, "no card was raised").toEqual([]);

        const steps = await run.steps();
        await expect(steps).toHaveCount(6);
        await expect(await opened(steps.nth(0))).toContainText("Red teapot");
        await expect(steps.nth(0)).toContainText("18.00");
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});

test("switch off: the eight survey tools are offered, and countMatches answers", async () => {
    test.setTimeout(90_000);
    const run = await setup({ functionSurface: false });
    try {
        run.approveAll();
        await run.start([{ tool: "countMatches", args: { selector: "#stock tr.item" } }, { content: "Counted." }]);
        await run.finished(2);
        for (const name of SURVEYS) expect(offered(run.fake.calls()[0]), name).toContain(name);
        expect(answered(run.fake, 1)).toBe("3");
        expect(run.gates).toEqual([]);
        const steps = await run.steps();
        await expect(steps).toHaveCount(1);
        await expect(await opened(steps.nth(0))).toContainText("#stock tr.item");
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});

// --- ml.current: the conversation, its cost and where the person is, read by code ---

// Each message as its role and length, and the end of the task: whole contents would nest each earlier survey inside the
// next, and past 500 characters the model gets a cut copy of an exec's answer unless the call raises the cap, which asks.
const CURRENT = exec("const m = ml.current.messages; const u = ml.current.usage; JSON.stringify({ f: ml.current.focus ?? 'no key', m: m.map(x => x.role === 'system' ? x.role : x.role + ':' + (x.content ?? '').length), end: m[1].content.slice(-40), u: [u.calls, u.contextTokens, u.inTokens, u.outTokens] })");
const said = (messages) => messages.map((x) => x.role === "system" ? x.role : `${x.role}:${(x.content ?? "").length}`);

test("ml.current: messages are the conversation, usage is what the server sent, and focus says where the person is", async () => {
    test.setTimeout(150_000);
    const run = await setup({}, { tap: true });
    try {
        run.approveAll();
        let elsewhere;
        await run.start([
            CURRENT,
            async () => { elsewhere = await run.ext.context.newPage(); await elsewhere.goto(`${run.site.url}/second`); await elsewhere.bringToFront(); return CURRENT; },
            async () => { await run.page.bringToFront(); return CURRENT; },
            { content: "Read it." },
        ], "tell me about this conversation");
        await run.finished(4);
        const { fake, tap } = run;
        const focus = [];
        for (let i = 0; i < 3; i++) {
            const got = json(answered(fake, i + 1));
            // Its own call is in the list, its result is not: the next request is that plus the result.
            expect(got.m, `messages at exec ${i}`).toEqual(said(fake.calls()[i + 1].messages.slice(0, -1)));
            const soFar = tap.sentUsage.slice(0, i + 1);
            // Calls so far, the last prompt, and the two sums.
            expect(got.u, `usage at exec ${i}`).toEqual([i + 1, soFar[i].prompt_tokens,
                soFar.reduce((n, u) => n + u.prompt_tokens, 0), soFar.reduce((n, u) => n + u.completion_tokens, 0)]);
            focus.push(got.f);
        }
        const first = json(answered(fake, 1));
        expect(first.m.map((x) => x.split(":")[0])).toEqual(["system", "user", "assistant"]);
        expect(first.end).toContain("tell me about this conversation");
        expect(focus).toEqual(["no key", { where: "other-tab" }, "no key"]);
        expect(run.gates, "no card was raised").toEqual([]);

        const steps = await run.steps();
        await expect(steps).toHaveCount(3);
        await expect(await opened(steps.nth(1))).toContainText("other-tab");
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});

test("ml.current: focus follows the chat page, on this conversation and off it, with no reload between", async () => {
    const run = await setup();
    try {
        run.approveAll();
        const FOCUS = exec("JSON.stringify({ focus: ml.current.focus ?? 'no key' })");
        /** Change the page's address in place, as its own links do. */
        const go = (hash) => run.chat.evaluate((h) => { window.__sameDocument ??= 0; window.__sameDocument++; location.hash = h; }, hash);
        await run.start([
            async () => { await run.openChat(); return FOCUS; },
            async () => { await go("#/search"); return FOCUS; },
            async () => { await go(`#/s/${encodeURIComponent(`local:${run.hash}`)}`); return FOCUS; },
            { content: "Read it." },
        ]);
        await run.finished(4);
        expect([1, 2, 3].map((i) => json(answered(run.fake, i)))).toEqual(["chat-this-session", "chat-other", "chat-this-session"].map((where) => ({ focus: { where } })));
        expect(await run.chat.evaluate(() => window.__sameDocument), "the chat page was never reloaded").toBe(2);
        expect(run.gates, "no card was raised").toEqual([]);
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});

// --- page tools: an approved page's offer, called from JavaScript and from Python ---

const ORDER_TEXT = '{"id":"A-101","total":42.5,"lines":["kettle","mug"]}';
const NOTE_TEXT = "Order A-101 ships on Friday.";

/** The page offers one tool returning an object and one returning a string, and logs each call. */
const offer = (page) => page.evaluate(() => {
    window.__toolCalls = [];
    const tool = (name, description, answer) => window.ml.defineTool({
        name, description, capabilities: [], parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        run: (args) => { window.__toolCalls.push([name, args.id]); return answer(args.id); },
    });
    return window.ml.offerTools([
        tool("get_order", "Reads one order.", (id) => ({ id, total: 42.5, lines: ["kettle", "mug"] })),
        tool("ship_note", "Says when an order ships.", (id) => `Order ${id} ships on Friday.`),
    ]);
});
const JS_CALLS = 'const P = ml.dynamicTools["@page"]; return JSON.stringify([await P.get_order({ id: "A-101" }), await P.ship_note({ id: "A-101" })])';
const PY_CALLS = 'a = await ml.dynamicTools["@page"].get_order({"id": "A-101"})\nb = await ml.dynamicTools["@page"].ship_note({"id": "A-101"})\nreturn [a, b]';

test("page tools: exec and python_exec call the page's offered tools, each call on its own card, with one answer in both", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(180_000);
    const run = await setup();
    try {
        expect(await offer(run.page)).toEqual({ offered: 2 });
        run.approveAll();
        await run.start([exec(JS_CALLS, { world: "isolated" }), { tool: "python_exec", args: { code: PY_CALLS } }, { content: "Both read." }]);
        await run.finished(3);
        const { fake } = run;
        const system = String(fake.calls()[0].messages[0].content);
        expect(system).toContain('callable as ml.dynamicTools["@page"].<name>(args): get_order, ship_note');
        expect(json(answered(fake, 1))).toEqual([ORDER_TEXT, NOTE_TEXT]);
        expect(json(answered(fake, 2))).toEqual([ORDER_TEXT, NOTE_TEXT]);
        expect(await run.page.evaluate(() => window.__toolCalls)).toEqual([["get_order", "A-101"], ["ship_note", "A-101"], ["get_order", "A-101"], ["ship_note", "A-101"]]);
        // The cell's card, then one per page-tool call, in each language.
        expect(run.gates.map((g) => g.tool)).toEqual(["exec", "page", "page", "python_exec", "page", "page"]);
        expect(run.gates.filter((g) => g.tool === "page").map((g) => [g.arguments.tool, g.arguments.args])).toEqual([["get_order", { id: "A-101" }], ["ship_note", { id: "A-101" }], ["get_order", { id: "A-101" }], ["ship_note", { id: "A-101" }]]);

        const steps = await run.steps();
        await expect(steps).toHaveCount(2);
        await expect(await opened(steps.nth(0))).toContainText("ships on Friday");
        await expect(await opened(steps.nth(1))).toContainText("ships on Friday");
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});

// --- ml.tasks: detached calls listed, tailed, waited for and cancelled from code, in both languages ---

/** A cell that prints `<name>-START`, sleeps, and prints `<name>-END 42`. */
const cell = (name, seconds) => ({ tool: "python_exec", args: { expect_ms: 300, code: ["import time", `print("${name}-START", flush=True)`, `time.sleep(${seconds})`, `print("${name}-END", 6 * 7)`].join("\n") } });
/** A script in the isolated world that prints a line each 200 ms, so it can be detached, tailed and ended. It ends once the page's root carries `data-end` with its name. */
const ticking = (name, ticks) => exec(`for (let i = 0; i < ${ticks} && document.documentElement.dataset.end !== "${name}"; i++) { console.log("${name} " + i); await new Promise((r) => setTimeout(r, 200)); } return "${name}-END 42"`, { world: "isolated", expect_ms: 300 });
const LIST = "ml.current.tasks.rows.map((r) => [r[0], r[2], r[3]])";

test("ml.tasks: a detached Python cell is listed, tailed, waited for and cancelled from exec, and detached scripts from python_exec", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(240_000);
    const run = await setup();
    const ids = [];
    /** The step after a detached answer: it reads the id that answer named, then asks for `next`. */
    const after = (next) => (body) => { ids.push(taskId(body)); return next(); };
    try {
        run.approveAll();
        const py = (code) => ({ tool: "python_exec", args: { code, expect_ms: 60_000 } });
        /** The cards raised so far, read as each request arrives, so a free step shows as no new card. */
        const cardsAt = [];
        const endScript = (name) => { void run.page.evaluate((n) => { document.documentElement.dataset.end = n; }, name); };
        const script = [
            () => ticking("CHARLIE", 600),
            after(() => py(`r = ml.tasks.tail("${ids[0]}", lines=3)\nreturn [r["id"], r["status"], r["text"]]`)),
            // The tail has answered, so CHARLIE may end: the first cell loads Python, which takes any length of time.
            () => endScript("CHARLIE") ?? py(`r = ml.tasks.wait("${ids[0]}")\nprint(r["id"], r["status"], "CHARLIE-END 42" in r["text"], sep="|")`),
            () => ticking("DELTA", 600),
            after(() => py(`r = ml.tasks.cancel("${ids[1]}")\nprint(r["id"], r["status"], sep="|")`)),
            () => cell("ALPHA", 20),
            after(() => exec(`return JSON.stringify({ list: ${LIST}, tail: await ml.tasks.tail("${ids[2]}") })`)),
            () => exec(`return JSON.stringify(await ml.tasks.wait("${ids[2]}"))`, { expect_ms: 60_000 }),
            () => cell("BRAVO", 120),
            after(() => exec(`return JSON.stringify(await ml.tasks.cancel("${ids[3]}"))`, { expect_ms: 60_000 })),
            () => exec(`return JSON.stringify(${LIST})`),
            () => ({ content: "All four are settled." }),
        ].map((step) => (body) => { cardsAt.push(run.gates.length); return step(body); });
        await run.start([...script, { content: "Noted." }, { content: "Noted." }, { content: "Noted." }], "run the slow cells");
        await run.finished(script.length, 180_000);
        const { fake } = run;

        // No card for the read-only list and tail (request 7) or the last list (11). Python auto-approval is off, as it
        // is by default, so every cell asks.
        expect(cardsAt).toEqual([0, 1, 2, 3, 4, 5, 6, 6, 7, 8, 9, 9]);
        expect(run.gates.map((g) => g.tool)).toEqual(["exec", "python_exec", "python_exec", "exec", "python_exec", "python_exec", "exec", "python_exec", "exec"]);
        for (const [n, id] of ids.entries()) expect(id, `task ${n}`).toMatch(/^t[0-9a-f]{6}$/);
        const [charlie, delta, alpha, bravo] = ids;
        expect(json(answered(fake, 2))).toEqual([charlie, "running", expect.stringMatching(/CHARLIE \d+/)]);
        expect(answered(fake, 3)).toContain(`${charlie}|done|True`);
        expect(answered(fake, 3)).toContain(`collected task ${charlie}: done`);
        expect(answered(fake, 5)).toContain(`${delta}|cancelled`);
        const listed = json(answered(fake, 7));
        expect(listed.list).toEqual([[charlie, "exec", "done"], [delta, "exec", "cancelled"], [alpha, "python_exec", "running"]]);
        expect(listed.tail).toMatchObject({ id: alpha, status: "running" });
        expect(listed.tail.text).toContain("ALPHA-START");
        expect(listed.tail.text).not.toContain("ALPHA-END");
        expect(json(answered(fake, 8))).toMatchObject({ id: alpha, status: "done", text: expect.stringContaining("ALPHA-END 42") });
        expect(json(answered(fake, 10))).toMatchObject({ id: bravo, status: "cancelled" });
        expect(json(answered(fake, 11))).toEqual([[charlie, "exec", "done"], [delta, "exec", "cancelled"], [alpha, "python_exec", "done"], [bravo, "python_exec", "cancelled"]]);

        const steps = await run.steps();
        await expect(steps).toHaveCount(11);
        await expect(await opened(steps.nth(7))).toContainText("ALPHA-END 42");
        await expect(await opened(steps.nth(9))).toContainText("cancelled");
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});

test("ml.tasks: a read-only Python cell tails a detached task with no card", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(180_000);
    const run = await setup({ autoApprovePython: true });
    let id;
    try {
        run.approveAll();
        await run.start([ticking("CHARLIE", 600),
            (body) => { id = taskId(body); return { tool: "python_exec", args: { code: `return ml.tasks.tail("${id}")["status"]` } }; },
            // The tail has answered, so CHARLIE may end: the cell loads Python first, which takes any length of time.
            () => { void run.page.evaluate(() => { document.documentElement.dataset.end = "CHARLIE"; }); return { content: "Read it." }; },
            { content: "Noted." }]);
        await run.finished(3);
        expect(answered(run.fake, 2)).toContain("running");
        expect(run.gates.map((g) => g.tool)).toEqual(["exec"]);
    } finally { await run.close(); }
});

// --- one long run: the function forms before and after the run's tab loads another document ---

test("one run: survey, ml.current, a page tool and a task, then a navigation, and the function forms answer on the new page", async () => {
    test.skip(!HAS_PYODIDE, NO_PYODIDE);
    test.setTimeout(240_000);
    const run = await setup();
    let id;
    try {
        expect(await offer(run.page)).toEqual({ offered: 2 });
        run.approveAll();
        const cardsAt = [];
        const pageCall = exec('return await ml.dynamicTools["@page"].ship_note({ id: "A-101" })', { world: "isolated" });
        const script = [
            () => exec("JSON.stringify({ title: document.title, items: ml.queryAll('#stock tr.item').length })"),
            () => CURRENT,
            () => pageCall,
            () => cell("ECHO", 25),
            (body) => { id = taskId(body); return { tool: "navigate", args: { url: `${run.site.url}/second` } }; },
            () => exec("JSON.stringify({ title: document.title, url: document.URL, orders: ml.queryAll('li.order').map(e => e.textContent) })"),
            () => CURRENT,
            () => pageCall,
            () => exec(`return JSON.stringify({ tail: await ml.tasks.tail("${id}"), list: ${LIST} })`),
            () => exec(`return JSON.stringify(await ml.tasks.wait("${id}"))`, { expect_ms: 60_000 }),
            () => ({ content: "Done." }),
        ].map((step) => (body) => { cardsAt.push(run.gates.length); return step(body); });
        await run.start([...script, { content: "Noted." }], "go through the desk");
        await run.finished(script.length, 180_000);
        const { fake, site } = run;

        // The page call asks twice (the script, then the page's tool), before and after the navigation.
        expect(cardsAt).toEqual([0, 0, 0, 2, 3, 3, 3, 3, 5, 5, 6]);
        expect(run.gates.map((g) => g.tool)).toEqual(["exec", "page", "python_exec", "exec", "page", "exec"]);
        expect(json(answered(fake, 1))).toEqual({ title: "Kettle desk - catalogue", items: 3 });
        expect(json(answered(fake, 2)).m).toEqual(said(fake.calls()[2].messages.slice(0, -1)));
        expect(answered(fake, 3)).toContain(NOTE_TEXT);
        expect(json(answered(fake, 6))).toEqual({ title: "Kettle desk - orders", url: `${site.url}/second`, orders: ["A-100", "A-101", "A-102", "A-103"] });
        const later = json(answered(fake, 7));
        expect(later.m).toEqual(said(fake.calls()[7].messages.slice(0, -1)));
        expect(later.f).toBe("no key");
        // FUNCTION_SURFACE.md, "When the tools are dropped": another document ends the page's tools for this run.
        expect(answered(fake, 8)).toContain('ml.dynamicTools: "@page.ship_note" refused: the page reloaded or changed its offer since this run started, so its tools were dropped from this run.');
        const tail = json(answered(fake, 9));
        expect(tail.list).toEqual([[id, "python_exec", "running"]]);
        expect(tail.tail.text).toContain("ECHO-START");
        expect(json(answered(fake, 10))).toMatchObject({ id, status: "done", text: expect.stringContaining("ECHO-END 42") });

        const steps = await run.steps();
        await expect(steps).toHaveCount(10);
        await expect(await opened(steps.nth(5))).toContainText("Kettle desk - orders");
        await expect(await opened(steps.nth(7))).toContainText("its tools were dropped from this run");
        expect(run.errors).toEqual([]);
    } finally { await run.close(); }
});
