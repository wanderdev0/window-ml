// trusted-typing.spec.mjs — a run's trusted typing in a real page: it goes into the page's own field and stops when a frame of another origin takes the focus, and the page holds no reference to the extension's own frames.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { launchExtension, configureExtension, approveOrigin, waitForMl } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

/** The page: a field, and a cross-site frame in a hidden, inert host. The frame takes the focus once the field holds `at`
 *  characters (0: as the canvas is clicked), and each document counts the keys it receives. */
const PAGE = (other) => `<body><textarea id=fld></textarea><canvas id=cv width=60 height=40 tabindex=0></canvas><div id=host inert style="visibility:hidden"></div><script>
    inFrame = []; sources = []; took = -1; const at = +new URLSearchParams(location.search).get("at");
    addEventListener("message", (e) => { sources.push(e.source); if (e.data && e.data.key) inFrame.push(e.data.key); });
    const f = document.createElement("iframe"); f.onload = () => { ready = true; }; f.src = "${other}/x"; host.append(f);
    const take = () => { took = fld.value.length; f.contentWindow.focus(); };
    cv.addEventListener("click", take);
    fld.addEventListener("input", () => { if (at > 0 && fld.value.length === at) take(); });
</script>`;
const FRAME = `<body><input><script>addEventListener("keydown", (e) => parent.postMessage({ key: e.key }, "*"));</script>`;

let fake, server, ext, base;
test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    server = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(q.url === "/x" ? FRAME : PAGE(`http://127.0.0.1:${server.address().port}`)); });
    await new Promise((r) => server.listen(0, r));
    base = `http://localhost:${server.address().port}`;
    fake = await startFakeLlm({ model: "fake-model" });
    ext = await launchExtension({});
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off", cdp: true, autoApproveReadonly: false });
    await approveOrigin(ext.sw, base);
});
test.afterAll(async () => { await ext?.context.close(); await fake?.stop(); await new Promise((r) => (server ? server.close(r) : r())); });

const gates = () => ext.sw.evaluate(() => globalThis.__mlApprovals.list().map((g) => ({ key: g.key, tool: g.tool })));
const resolve = (key, yes) => ext.sw.evaluate(([k, v]) => globalThis.__mlApprovals.resolve(k, v), [key, yes]);

/** Open the page and start a person's run of one call, up to its card. */
async function ask(query, call) {
    const page = await ext.context.newPage();
    await page.goto(`${base}/${query}`);
    await waitForMl(page);
    await page.waitForFunction(() => window.ready === true);
    await page.evaluate(() => fld.focus());
    fake.setScript([call, { content: "done" }]);
    const from = fake.calls().length;
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
    await ext.sw.evaluate((t) => { void globalThis.__mlStartUserRunForTest(t, { task: "type it", surface: "hud" }, { approvalRouting: "both" }); }, tabId);
    await expect.poll(async () => (await gates()).length, { timeout: 20000 }).toBe(1);
    const [gate] = await gates();
    /** The tool's result once the run's second model call was made. */
    const result = async () => {
        await expect.poll(() => fake.calls().length, { timeout: 40000 }).toBe(from + 2);
        return String(fake.calls().at(-1).messages.filter((m) => m.role === "tool").at(-1)?.content);
    };
    return { page, gate, result };
}

// --- a frame of another origin that takes the focus ---

const TEXT = "abcdefghijklmnop";
for (const [when, at] of [["never", -1], ["midway", 5], ["before the first character", 0]]) {
    test(`a hidden, inert frame of another site takes the focus ${when}: it receives no more than the key already under way, and the result says how many were typed`, async () => {
        const { page, gate, result } = await ask(`?at=${at}`, { tool: "type", args: { selector: at === 0 ? "#cv" : "@focus", text: TEXT } });
        // The card takes the focus as it comes up; a person's answer hands it back, and here the row does.
        await page.waitForFunction(() => document.activeElement?.id === "ml-sb-card");
        await page.evaluate(() => fld.focus());
        await resolve(gate.key, true);
        const said = await result();
        const seen = await page.evaluate(() => ({ field: fld.value, inFrame, took }));
        if (at < 0) {
            expect(seen).toEqual({ field: TEXT, inFrame: [], took: -1 });
            expect(said).toContain("Typed");
        } else if (at === 0) {
            expect(seen).toEqual({ field: "", inFrame: [], took: 0 });
            expect(said).toBe("The focus is inside a frame of another origin, so nothing was typed. Use a selector.");
        } else {
            expect(seen.took, "control: the frame took it").toBe(at);
            const n = seen.field.length + seen.inFrame.length;
            expect(seen.field).toBe(TEXT.slice(0, seen.field.length));
            expect(seen.inFrame.length, "the read and its key are two commands: at most one key lands between them").toBeLessThanOrEqual(1);
            expect(said).toBe(`The focus moved into a frame of another origin after ${n} characters, so typing stopped there.`);
        }
        await page.close();
    });
}

// --- the page and the extension's own frames ---

test("the page gets no reference to the extension's own frame: it has no name, and no message of the page's window comes from it", async () => {
    const { page, gate, result } = await ask("?at=-1", { tool: "exec", args: { js: "return 1" } });
    const ours = () => page.frames().filter((f) => f.url().includes("sidebar.html"));
    await expect.poll(() => ours().length, { timeout: 20000 }).toBeGreaterThan(0);
    for (const f of ours()) expect(await (await f.frameElement()).evaluate((e) => e.hasAttribute("name")), f.url()).toBe(false);
    await page.evaluate(() => { const f = document.querySelector("iframe"); f.contentWindow.postMessage({}, "*"); return new Promise((r) => { addEventListener("message", r, { once: true }); postMessage("own", "*"); }); });
    const from = await page.evaluate(() => sources.map((s) => (s === window ? "page" : s === document.querySelector("iframe").contentWindow ? "its frame" : s === null ? "none" : "other")));
    expect(from, "control: the page's own message is seen").toContain("page");
    expect(from.filter((s) => s === "other"), "a window that is neither the page nor its own frame").toEqual([]);
    expect(await page.evaluate(() => window.length), "the page's own frame alone").toBe(1);
    await resolve(gate.key, false);
    await result();
    await page.close();
});

// --- the extension's own card, when an approval appears while a run types ---

const focused = (page) => page.evaluate(() => document.activeElement?.id);
/** The card's app in the page. */
const cardApp = (page) => page.frames().find((f) => f.url().includes("sidebar.html"));
/** Start a person's run on the page's tab, in the script already set. */
const startRun = async (page) => {
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
    await ext.sw.evaluate((t) => { void globalThis.__mlStartUserRunForTest(t, { task: "another", surface: "hud" }, { approvalRouting: "both" }); }, tabId);
    return tabId;
};

test("another run's approval appears between two characters: every character still goes to the field, and the card takes the focus once the typing is over", async () => {
    const { page, gate } = await ask("?at=-1", { tool: "type", args: { selector: "@focus", text: TEXT } });
    await page.waitForFunction(() => document.activeElement?.id === "ml-sb-card");
    await page.evaluate(() => fld.focus());
    fake.setScript([{ tool: "exec", args: { js: "document.title = 'RAN'" } }, { content: "typed" }, { content: "done" }]);
    const from = fake.calls().length;
    // The typing stands still after its second character until the other approval has been drawn.
    await ext.sw.evaluate(() => {
        const real = chrome.debugger.sendCommand.bind(chrome.debugger), at = globalThis.__still = { ups: 0, reached: false, go: null };
        chrome.debugger.sendCommand = async (target, method, params) => {
            const r = await real(target, method, params);
            if (method === "Input.dispatchKeyEvent" && params.type === "keyUp" && ++at.ups === 2) { at.reached = true; await new Promise((f) => { at.go = f; }); }
            return r;
        };
        at.restore = () => { chrome.debugger.sendCommand = real; };
    });
    try {
        await resolve(gate.key, true);
        await expect.poll(() => ext.sw.evaluate(() => globalThis.__still.reached), { timeout: 20000 }).toBe(true);
        await startRun(page);
        await expect.poll(async () => (await gates()).map((g) => g.tool), { timeout: 20000 }).toEqual(["exec"]);
        await cardApp(page).locator(".card-foot .appr-btn.yes").waitFor({ timeout: 20000 });
        await page.waitForTimeout(300);   // the card's ask is on its way to the shell; that it was made is checked at the end
        await ext.sw.evaluate(() => globalThis.__still.go());
        // Put off while the run typed, the ask is made again after it: with none made, the focus would stay in the field.
        await page.waitForFunction(() => document.activeElement?.id === "ml-sb-card", null, { timeout: 20000 });
        expect(await page.evaluate(() => fld.value)).toBe(TEXT);
    } finally {
        await ext.sw.evaluate(() => { globalThis.__still.go?.(); globalThis.__still.restore(); });
        for (const g of await gates()) await resolve(g.key, false);
        await expect.poll(() => fake.calls().length, { timeout: 40000 }).toBe(from + 3);   // both runs seen to their end
        await page.close();
    }
});

// Last: it stops the worker the rows above talk to.
test("the worker's hold on the card's focus ends with the worker", async () => {
    const page = await ext.context.newPage();
    await page.goto(`${base}/?at=-1`);
    await waitForMl(page);
    await page.evaluate(() => fld.focus());
    fake.setScript([{ tool: "exec", args: { js: "document.title = 'RAN'" } }, { content: "done" }]);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
    const answer = await ext.sw.evaluate((t) => new Promise((r) => {
        const port = globalThis.__hold = chrome.tabs.connect(t, { name: "ml-card-focus-hold", frameId: 0 });
        port.onMessage.addListener(r);
        port.onDisconnect.addListener(() => r("no listener"));
    }), tabId);
    expect(answer).toEqual({ held: true });
    await startRun(page);
    await expect.poll(() => !!cardApp(page), { timeout: 20000 }).toBe(true);
    await cardApp(page).locator(".card-foot .appr-btn.yes").waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
    expect(await focused(page), "control: held, the card leaves the focus in the page").toBe("fld");
    const cdp = await ext.context.newCDPSession(page);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    await page.waitForFunction(() => document.activeElement?.id === "ml-sb-card", null, { timeout: 20000 });
    // A run whose worker stopped at its card goes on once its page loads again; it is seen to its end.
    fake.setScript([{ content: "done" }]);
    const from = fake.calls().length;
    await page.reload();
    await expect.poll(() => fake.calls().length, { timeout: 40000 }).toBe(from + 1);
});
