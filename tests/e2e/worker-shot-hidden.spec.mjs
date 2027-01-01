// worker-shot-hidden.spec.mjs — the worker's screenshot of a run's tab that is NOT showing (src/sw/worker-vision.ts
// `workerShot`, src/sidebar/shell-shot.ts): the debugger's capture holds none of the extension's UI, also when a panel
// moves while it is taken, and with the debugger off it is refused. The browser is started and driven here over its raw
// DevTools port: Playwright keeps every page it attaches to "visible", so a tab in the background is never hidden there.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIST = fileURLToPath(new URL("../../dist", import.meta.url));

/** A Chromium of our own with the built extension: `ev(fn, …args)` runs `fn` in the extension's worker, `evAt(url, fn, …args)` in a page. */
async function rawBrowser() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wml-hidden-"));
    const proc = spawn(chromium.executablePath(), ["--headless=new", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${dir}`, `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
    const gone = new Promise((r) => proc.once("exit", r));
    const url = await new Promise((ok, bad) => {
        let said = "";
        proc.stderr.on("data", (d) => { said += d; const m = said.match(/ws:\/\/\S+/); if (m) ok(m[0]); });
        proc.once("exit", (c) => bad(new Error(`Chromium ended (${c}) before its DevTools port was open: ${said.slice(0, 500)}`)));
    });
    const sock = new WebSocket(url);
    await new Promise((r) => { sock.onopen = r; });
    const waiting = new Map();
    let n = 0;
    sock.onmessage = (m) => { const d = JSON.parse(m.data), w = waiting.get(d.id); if (!w) return; waiting.delete(d.id); if (d.error) w.bad(new Error(JSON.stringify(d.error))); else w.ok(d.result); };
    const send = (method, params = {}, sessionId) => new Promise((ok, bad) => { waiting.set(++n, { ok, bad }); sock.send(JSON.stringify({ id: n, method, params, sessionId })); });
    const evIn = async (sid, fn, ...args) => {
        const r = await send("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true }, sid);
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    const close = async () => { sock.close(); proc.kill(); await gone; fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
    // Our worker, once it is up: the browser has component extensions of its own.
    let sid = null;
    for (let i = 0; i < 80 && !sid; i++) {
        for (const t of (await send("Target.getTargets")).targetInfos.filter((x) => x.type === "service_worker")) {
            const { sessionId } = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
            if (await evIn(sessionId, () => !!globalThis.__mlWorkerVisionForTest && !!chrome.storage?.sync).catch(() => false)) { sid = sessionId; break; }
            await send("Target.detachFromTarget", { sessionId });
        }
        if (!sid) await new Promise((r) => setTimeout(r, 250));
    }
    if (!sid) { await close(); throw new Error("the extension's worker did not start"); }
    /** Run `fn` in the page at `url`, opened in front. */
    const evAt = async (url, fn, ...args) => {
        const { targetId } = await send("Target.createTarget", { url });
        const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
        for (let i = 0; i < 40 && !(await evIn(sessionId, () => document.readyState === "complete" && location.href !== "about:blank").catch(() => false)); i++) await new Promise((r) => setTimeout(r, 100));
        return evIn(sessionId, fn, ...args);
    };
    return { ev: (fn, ...args) => evIn(sid, fn, ...args), evAt, close };
}

/** One flat page, whose colour the test sets. */
async function flatSite() {
    const server = http.createServer((_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<!doctype html><title>flat</title><style>html,body{margin:0;height:100%}</style><body></body>"); });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

// --- a tab that is not showing ---

test("a tab that is not showing is shot through the debugger with none of our panels in it, over many shots and with a panel moved while each is taken, or refused", async () => {
    test.setTimeout(120_000);
    const site = await flatSite();
    const b = await rawBrowser();
    try {
        const tab = await b.ev(async (origin) => {
            await new Promise((r) => chrome.storage.sync.set({ debugMode: "overlay", cdp: true }, r));
            await chrome.storage.local.set({ ml_site_always: [origin], ml_site_agents: { [origin]: "always" } });
            await new Promise((r) => setTimeout(r, 1000));
            const run = await chrome.tabs.create({ url: `${origin}/`, active: true });
            const inRun = async (func, ...args) => (await chrome.scripting.executeScript({ target: { tabId: run.id }, func, args }))[0].result;
            // The shell's own world is the extension's isolated one, which executeScript runs in.
            for (let i = 0; i < 60 && !(await inRun(() => !!globalThis.__wmlShellRoots?.().sidebar).catch(() => false)); i++) await new Promise((r) => setTimeout(r, 250));
            await new Promise((r) => setTimeout(r, 500));
            await chrome.tabs.create({ url: `${origin}/other`, active: true });
            await new Promise((r) => setTimeout(r, 500));
            /** Shoot the run's tab after painting its page `rgb`; count the pixels that are neither that nor the mask's grey, and the page's own. */
            globalThis.__shoot = async (rgb, { masked = true, move = false } = {}) => {
                await inRun((c) => { document.documentElement.style.background = `rgb(${c.join()})`; }, rgb);
                const wv = globalThis.__mlWorkerVisionForTest, real = chrome.tabs.sendMessage;
                let moves = 0;
                const shift = (px) => inRun((by) => {
                    const el = [...globalThis.__wmlShellRoots().sidebar.children].filter((x) => x.tagName !== "STYLE");
                    for (const x of el) { if (by) x.style.setProperty("translate", `${by}px 0`, "important"); else x.style.removeProperty("translate"); }
                    return el.length;
                }, px);
                // Between the begin's answer and the capture the panel moves, and it is back before the end is asked.
                if (move) chrome.tabs.sendMessage = async (...a) => {
                    if (a[1]?.watch === "end") await shift(0);
                    const r = await real.apply(chrome.tabs, a);
                    if (a[1]?.watch === "begin") moves += await shift(-move);
                    return r;
                };
                const t0 = performance.now();
                try {
                    const shot = await (masked ? wv.workerShot(run.id) : wv.captureRunTab(run.id));
                    const ms = Math.round(performance.now() - t0);
                    const bmp = await createImageBitmap(await (await fetch(shot.dataUrl)).blob());
                    const g = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
                    g.drawImage(bmp, 0, 0);
                    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
                    let other = 0, page = 0;
                    for (let i = 0; i < d.length; i += 4) {
                        if (Math.abs(d[i] - rgb[0]) < 8 && Math.abs(d[i + 1] - rgb[1]) < 8 && Math.abs(d[i + 2] - rgb[2]) < 8) page++;
                        else if (!(d[i] === 128 && d[i + 1] === 128 && d[i + 2] === 128)) other++;
                    }
                    return { ms, other, page: page / (d.length / 4), moves };
                } catch (e) { return { ms: Math.round(performance.now() - t0), refused: e.message, moves }; }
                finally { chrome.tabs.sendMessage = real; }
            };
            globalThis.__hidden = () => inRun(() => document.visibilityState);
            return run.id;
        }, site.origin);
        expect(tab).toBeGreaterThan(0);
        expect(await b.ev(() => globalThis.__hidden()), "control: the run's tab is hidden").toBe("hidden");
        const COLOURS = [[0, 255, 0], [0, 0, 255], [255, 255, 0]];
        const shoot = (i, o = {}) => b.ev((c, opts) => globalThis.__shoot(c, opts), COLOURS[i % 3], o);
        const bare = await shoot(0, { masked: false });
        expect(bare.other, "control: a capture that masks nothing shows our panel").toBeGreaterThan(50);

        const REPEATS = 25;
        for (const move of [0, 200]) {
            const got = [];
            for (let i = 0; i < REPEATS; i++) got.push(await shoot(i + 1, { move }));
            console.log(`hidden tab, panel moved by ${move}: ${got.filter((x) => x.refused).length} refused, ${got.filter((x) => x.other).length} with other pixels, ms ${got.map((x) => x.ms).join(" ")}`);
            // The page's own colour, set right before the shot, is most of the image: the frame is a fresh one.
            for (const [i, x] of got.entries()) {
                if (move) expect(x.moves, "control: a panel was moved").toBeGreaterThan(0);
                if (x.refused) { expect(move, `shot ${i} of a still page was refused: ${x.refused}`).toBeGreaterThan(0); continue; }
                expect(x.other, `shot ${i} (moved by ${move}) holds pixels that are neither the page nor the mask`).toBe(0);
                expect(x.page, `shot ${i}: the page as it stands now`).toBeGreaterThan(0.5);
            }
        }
        expect(await b.ev(() => globalThis.__hidden()), "control: still hidden after the shots").toBe("hidden");

        await b.ev(() => new Promise((r) => chrome.storage.sync.set({ cdp: false }, r)));
        expect((await shoot(0)).refused, "with the debugger off").toMatch(/isn't the one showing in its window/);
    } finally {
        await b.close();
        await site.close();
    }
});

// --- a device's one-off screenshot of it ---

test("tab.screenshot of a tab that is not showing answers with its picture, as a JPEG when a PNG is over maxBytes, and leaves no debugger on it", async () => {
    test.setTimeout(60_000);
    const site = await flatSite();
    const b = await rawBrowser();
    try {
        const { tab, page } = await b.ev(async (origin) => {
            await new Promise((r) => chrome.storage.sync.set({ cdp: true }, r));
            const run = await chrome.tabs.create({ url: `${origin}/`, active: true });
            await new Promise((r) => setTimeout(r, 1500));
            // Noise, so the PNG is many times the JPEG.
            await chrome.scripting.executeScript({ target: { tabId: run.id }, func: () => {
                const c = document.body.appendChild(document.createElement("canvas")), g = c.getContext("2d");
                c.width = innerWidth; c.height = innerHeight;
                const d = g.createImageData(c.width, c.height);
                for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
                g.putImageData(d, 0, 0);
            } });
            return { tab: run.id, page: chrome.runtime.getURL("popup.html") };
        }, site.origin);
        const [png, jpeg] = await b.evAt(page, async (tabId) => {
            const port = chrome.runtime.connect({ name: "ml-sessions" });
            const ask = (id, more) => new Promise((ok) => {
                port.onMessage.addListener((m) => { if (m.type === "result" && m.id === id) ok(m.result); });
                port.postMessage({ type: "cmd", id, command: { type: "tab.screenshot", runtime: "local", target: { tabId }, ...more } });
            });
            const kept = (r) => (r.ok ? { kind: r.data.image.slice(5, 15), bytes: r.data.image.length * 0.75, width: r.data.width, height: r.data.height } : r);
            const first = kept(await ask(1));
            return [first, kept(await ask(2, { maxBytes: Math.round(first.bytes * 0.9) }))];
        }, tab);
        expect(png.kind).toBe("image/png;");
        expect(jpeg.kind).toBe("image/jpeg");
        expect(jpeg.bytes).toBeLessThan(png.bytes);
        expect([jpeg.width, jpeg.height]).toEqual([png.width, png.height]);
        const after = await b.ev(async (tabId) => ({ active: (await chrome.tabs.get(tabId)).active, attached: (await chrome.debugger.getTargets()).find((t) => t.tabId === tabId)?.attached }), tab);
        expect(after).toEqual({ active: false, attached: false });
    } finally {
        await b.close();
        await site.close();
    }
});
