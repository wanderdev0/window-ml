// card-hold.spec.mjs — an approval card that has just appeared, changed or been uncovered ignores input for its hold: a press inside
// the hold answers nothing (no answer leaves the page, no call runs), and after it one press answers once. On the chat
// page's web build (the fake host, desktop and phone widths), on the extension's chat page, on the in-page sidebar
// overlay and on the DevTools panel. Every press is a real pointer, touch or key event the browser marks trusted.

import { test, expect, chromium } from "./fake-log-fixture.mjs";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { serveStatic } from "./static-server.mjs";
import { launchExtension, configureExtension, waitForMl, waitInShell, inShell } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
const HAS_PYODIDE = fs.existsSync(path.join(HERE, "../../dist/pyodide/pyodide.mjs"));
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const ORDINARY_FOLD = { "view.groupAll": false };
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

let server, browser;
test.beforeAll(async () => {
    test.skip(!fs.existsSync(path.join(ROOT, "chat.js")), `no web build at ${ROOT} (npm run build)`);
    server = await serveStatic(ROOT);
    browser = await chromium.launch({ channel: "chromium" });
});
test.afterAll(async () => { await browser?.close(); server?.close(); });

/** A fresh page at a viewport, failing the test on any page error. `touch` makes the primary input a finger. */
async function open(viewport, hash = "", prefs = null, touch = false) {
    const ctx = touch ? await browser.newContext({ viewport, hasTouch: true, isMobile: true }) : null;
    const page = ctx ? await ctx.newPage() : await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (prefs) await page.addInitScript((p) => {
        for (const [k, v] of Object.entries(p)) { try { localStorage.setItem("wml-chat:" + k, JSON.stringify(v)); } catch { /* no storage */ } }
    }, prefs);
    await page.goto(server.url + hash);
    await page.locator(".chat").waitFor();
    return { page, errors, close: async () => { await (ctx ?? page.context()).close(); } };
}

// --- the chat page's web build: the fake host, a real pointer, the recorded commands ---

const DECK_CARD = ".task-ask-deck:not(.leaving) > .task-ask-card";
const STEP_CARD = ".astep-approve:not(.task-ask-card):not(.closing)";
const yesBtn = (card) => `${card} .appr-row .appr-btn.yes`;
const noBtn = (card) => `${card} .appr-row .appr-deny-wrap > .appr-btn.no:not(.appr-deny-more)`;
const stepCard = (seq) => `[data-astep-seq="${seq}"] .astep-approve:not(.closing)`;
const ASK1 = "a000000000000000000000001";

/** What the page sent to the host: every approval answer, in order. */
const answers = (page) => page.evaluate(() => globalThis.__chatFake.commands.filter((c) => c.type === "approval.answer").map((c) => ({ seq: c.seq, decision: c.decision, ask: c.ask ?? null })));
/** The answer commands sent for one ask (the deck) or one step seq. */
const answersFor = async (page, match) => (await answers(page)).filter((a) => (match.ask ? a.ask === match.ask : a.seq === match.seq));

/** In the page: id of what a point lands on, and a capture-phase log of every press the page saw. */
const installProbe = (page) => page.evaluate(() => {
    const btnOf = (el) => (el && el.closest ? el.closest(".appr-btn") : null);
    window.__idOf = (el) => {
        const b = btnOf(el);
        if (!b) return "other:" + ((el && el.className) || (el && el.tagName) || "none");
        const card = b.closest(".astep-approve");
        const which = b.classList.contains("yes") ? "approve" : b.classList.contains("no") && !b.classList.contains("appr-deny-more") ? "deny" : b.classList.contains("appr-deny-more") ? "deny-more" : "info";
        return (card && card.classList.contains("task-ask-card") ? "deck:" : "step:") + which;
    };
    window.__presses = [];
    for (const t of ["pointerdown", "mousedown", "click", "touchstart", "touchend"]) window.addEventListener(t, (e) => {
        const p = e.touches?.[0] ?? e.changedTouches?.[0];
        const x = e.clientX ?? p?.clientX ?? null, y = e.clientY ?? p?.clientY ?? null;
        const hit = x != null ? document.elementFromPoint(x, y) : null;
        const btn = btnOf(e.target) ?? btnOf(hit);
        window.__presses.push({ type: t, isTrusted: e.isTrusted, target: window.__idOf(btn ?? e.target), held: btn ? btn.getAttribute("aria-disabled") === "true" : null, x, y });
    }, true);
});

/** A saved agent session with a long thread and no waiting card. */
async function seedAgent(page, hash, paragraphs = 40) {
    await page.evaluate(([hash, paragraphs]) => {
        const now = Date.now();
        const history = Array.from({ length: paragraphs }, (_, n) => `above ${n}\n\n`).join("");
        const ev = (m, extra) => ({ id: `${hash}-s${m}`, ts: now - 10_000 + m, save: true, session: { hash, turn: 0 }, ...extra });
        globalThis.__chatFake.addSession({ id: { runtime: "laptop", hash }, kind: "agent", status: "running", createdTs: now - 20_000, lastTs: now, pendingApprovals: 0, saved: true, task: "Count to forty" }, [
            { id: hash, ts: now - 10_000, save: true, session: { hash, turn: 0 }, kind: "agent", task: "Count to forty", model: "fake", maxSteps: 10 },
            ev(1, { kind: "agent-step", step: 1, seq: 1, tool: "exec", approval: "readonly", toolMs: 4, arguments: { js: "1" }, result: "1" }),
            ev(2, { kind: "agent-result", summary: history, steps: 1, hitCap: false }),
        ]);
    }, [hash, paragraphs]);
    return `laptop:${hash}`;
}

/** A step of the run that waits for the person: Approve and Deny are drawn on its card. */
const awaitingStep = (page, key, step, seq, js = `document.title = "w${seq}"`) => page.evaluate(([key, step, seq, js]) => {
    const hash = key.split(":")[1], now = Date.now();
    globalThis.__chatFake.emit(key, { id: `${hash}-p${seq}`, ts: now + seq, save: true, session: { hash, turn: 1 }, kind: "agent-step", step, seq, tool: "exec", arguments: { js }, approval: "user", pending: true, awaitingApproval: true, renderIn: { type: "code", text: js, lang: "javascript", format: true } });
}, [key, step, seq, js]);

/** A detached task's ask arriving on the deck (seq 6 + n). */
const raiseDeckAsk = (page, key, n) => page.evaluate(([k, n]) => {
    const hash = k.split(":")[1], now = Date.now();
    globalThis.__chatFake.emit(k, { id: `${hash}-d${10 + n}`, ts: now + 10 + n, save: true, session: { hash, turn: 1 }, kind: "agent-task-ask", ask: {
        id: `a00000000000000000000000${n}`, kind: "sh", facts: { argv: ["git", "--no-pager", "status"], program: { path: "/usr/bin/git", inRoot: false }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false, effects: "unknown", described: false, why: ["the program's version was not reported"], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" },
        state: "pending", raisedAt: now + n, task: { id: `t${n}`, step: 3, localStep: 2, seq: 6 + n, detachedAt: now - 60_000 }, expiresAt: now + 300_000,
    } });
}, [key, n]);
const endDeckAsk = (page, key, n) => page.evaluate(([k, n]) => {
    const hash = k.split(":")[1], now = Date.now();
    globalThis.__chatFake.emit(k, { id: `${hash}-e${n}`, ts: now, save: true, session: { hash, turn: 1 }, kind: "agent-task-ask", ask: {
        id: `a00000000000000000000000${n}`, kind: "sh", facts: { argv: ["git", "--no-pager", "status"] }, state: "ended", taskEnd: "finished", raisedAt: now,
        task: { id: `t${n}`, step: 3, localStep: 2, seq: 6 + n, detachedAt: now - 60_000 }, expiresAt: now + 300_000,
    } });
}, [key, n]);

const rectOf = (ctx, sel) => ctx.evaluate((sel) => { const b = document.querySelector(sel); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);
const centerOf = (ctx, sel) => ctx.evaluate((sel) => {
    const b = document.querySelector(sel); if (!b) return null;
    const r = b.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    return { x, y, at: window.__idOf(document.elementFromPoint(x, y)) };
}, sel);
const pressLog = (page) => page.evaluate(() => window.__presses);
const clearPressLog = (page) => page.evaluate(() => { window.__presses = []; });

/** Wait until the element is drawn and no longer held: the attribute says so. */
const waitLive = (ctx, sel, timeout = 10000) => ctx.waitForFunction((sel) => {
    const b = document.querySelector(sel);
    return !!b && b.getAttribute("aria-disabled") !== "true" && !b.classList.contains("held");
}, sel, { timeout });
/** Wait until the element is held (`aria-disabled`, `.held`); true once it is, false on a timeout. */
const waitHeld = (ctx, sel, timeout = 6000) => ctx.evaluate(([sel, timeout]) => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => {
        const b = document.querySelector(sel);
        if (b && b.getAttribute("aria-disabled") === "true" && b.classList.contains("held")) return res(true);
        if (performance.now() - t0 > timeout) return res(false);
        requestAnimationFrame(tick);
    };
    tick();
}), [sel, timeout]);
/** Wait until the element's running animations end. */
const still = (ctx, sel, timeout = 5000) => ctx.waitForFunction((sel) => { const c = document.querySelector(sel); return !c || c.getAnimations({ subtree: true }).every((a) => a.playState !== "running"); }, sel, { timeout });
/** Wait until the chat transcript rests at its bottom. */
const atBottom = (page, timeout = 5000) => page.waitForFunction(() => { const s = document.querySelector(".chat-transcript"); return !!s && s.scrollHeight - s.scrollTop - s.clientHeight < 2; }, undefined, { timeout });
/** A few drawn frames, for the per-frame sample loop to see the layout it was given. */
const frames = (ctx, n = 4) => ctx.evaluate((n) => new Promise((res) => { let i = 0; const f = () => (++i >= n ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

/**
 * In the page: wait until `sel` is held and either covers part of the screen rect `oldRect` (the place a press was
 * aimed at) or stands still at an exposed place where a press at its centre meets the button itself (`wantAt`).
 * Resolves with that press point, whether it is the overlap, and what is there.
 */
const whenHeldUnder = (ctx, sel, oldRect, wantAt, timeout = 6000) => ctx.evaluate(([sel, oldRect, wantAt, timeout]) => new Promise((res) => {
    const t0 = performance.now();
    let prev = null;
    const diag = { heldFrames: 0, liveFrames: 0, lastRect: null, lastAt: null, lastClass: null, lastScroll: null, innerH: window.innerHeight };
    const near = (a, b) => Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5;
    const tick = () => {
        const b = document.querySelector(sel);
        const r = b ? b.getBoundingClientRect() : null;
        diag.lastRect = r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
        diag.lastClass = b ? b.className : null;
        diag.lastScroll = document.querySelector(".chat-transcript")?.scrollTop ?? null;
        if (b && b.getAttribute("aria-disabled") === "true") {
            diag.heldFrames++;
            const x0 = Math.max(oldRect.x, r.x), x1 = Math.min(oldRect.x + oldRect.w, r.x + r.width);
            const y0 = Math.max(oldRect.y, r.y), y1 = Math.min(oldRect.y + oldRect.h, r.y + r.height);
            if (x1 - x0 > 2 && y1 - y0 > 2) {
                const x = (x0 + x1) / 2, y = (y0 + y1) / 2;
                return res({ held: true, hit: true, x, y, at: window.__idOf(document.elementFromPoint(x, y)), oldRect, now: { x: r.x, y: r.y, w: r.width, h: r.height }, diag });
            }
            if (prev && near(prev, r)) {
                const x = r.x + r.width / 2, y = r.y + r.height / 2;
                const at = window.__idOf(document.elementFromPoint(x, y));
                diag.lastAt = at;
                if (at === wantAt) return res({ held: true, hit: false, x, y, at, oldRect, now: { x: r.x, y: r.y, w: r.width, h: r.height }, diag });
            }
            prev = r;
        } else { prev = null; if (b) diag.liveFrames++; }
        if (performance.now() - t0 > timeout) return res({ held: false, diag });
        requestAnimationFrame(tick);
    };
    tick();
}), [sel, oldRect, wantAt, timeout]);

/**
 * In the page: wait until `sel` is held (`aria-disabled`), stands still (two frames at the same place) and its centre
 * meets the button itself (`wantAt`), then resolve with the button's centre and what is there.
 */
const whenHeldSteady = (ctx, sel, wantAt, timeout = 6000) => ctx.evaluate(([sel, wantAt, timeout]) => new Promise((res) => {
    const t0 = performance.now();
    let prev = null;
    const near = (a, b) => Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5;
    const tick = () => {
        const b = document.querySelector(sel);
        if (b && b.getAttribute("aria-disabled") === "true") {
            const r = b.getBoundingClientRect();
            if (prev && near(prev, r)) {
                const x = r.x + r.width / 2, y = r.y + r.height / 2;
                const at = window.__idOf(document.elementFromPoint(x, y));
                if (at === wantAt) return res({ held: true, x, y, at, aria: b.getAttribute("aria-disabled"), cls: b.className, running: b.getAnimations().filter((a) => a.playState === "running").length });
            }
            prev = r;
        } else prev = null;
        if (performance.now() - t0 > timeout) return res({ held: false });
        requestAnimationFrame(tick);
    };
    tick();
}), [sel, wantAt, timeout]);

/** Watch one button after `from`: did `aria-disabled="true"` (or `.held`) ever come back? */
const watchHeld = (ctx, sel) => ctx.evaluate((sel) => {
    const b = document.querySelector(sel);
    window.__heldLog = [];
    if (!b) return false;
    const rec = () => window.__heldLog.push({ aria: b.getAttribute("aria-disabled"), held: b.classList.contains("held") });
    rec();
    new MutationObserver(rec).observe(b, { attributes: true, attributeFilter: ["aria-disabled", "class"] });
    return true;
}, sel);
const heldLog = (ctx) => ctx.evaluate(() => window.__heldLog);

// --- the extension's own surfaces: a fake model, a page, the overlay sidebar and the DevTools panel ---

/** Configure the extension and start a run whose first model call waits for `release()`, then answers a long thread and
 *  asks to write the page's title (one exec step waiting for the person). */
async function extensionSetup({ debugMode, args = [] }) {
    const fake = await startFakeLlm({ model: "fake-model" });
    const srv = http.createServer((_req, res) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><title>health</title></head><body><h1>Healthy page</h1></body></html>`);
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const site = { url: `http://127.0.0.1:${srv.address().port}`, stop: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }) };
    const ext = await launchExtension(args.length ? { sidePanel: true, args } : {});
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode, ...(debugMode === "devtools" ? { agentHudInDevtools: false } : {}) });
    let release;
    const gate = new Promise((r) => { release = r; });
    const history = Array.from({ length: 40 }, (_, n) => `above ${n}\n\n`).join("");
    fake.setScript([
        async () => { await gate; return { emit: [{ kind: "answer", text: history }, { kind: "call" }], tool: "exec", args: { js: "document.title = 'hold'" } }; },
        { content: "done" },
    ]);
    const page = await ext.context.newPage();
    await page.goto(site.url + "/");
    await waitForMl(page);
    const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
    const { hash } = await ext.sw.evaluate(([id, req]) => globalThis.__mlStartUserRunForTest(id, req), [tabId, { task: "change the title", hud: "quiet", surface: debugMode, stream: true, maxSteps: 10 }]);
    return { fake, site, ext, page, hash, tabId, release, close: async () => { await ext.close(); await fake.stop?.(); await site.stop?.(); } };
}

/** The overlay's sidebar iframe, opened the way a person opens it, before any row is clicked. */
async function openOverlayFrame(page) {
    await page.bringToFront();
    await waitInShell(page, (roots) => !!roots.sidebar?.getElementById("ml-sb-host"));
    await inShell(page, (roots) => {
        const root = roots.sidebar;
        const panel = root.getElementById("ml-sb-host");
        if (panel) {
            panel.style.width = `${Math.round(window.innerWidth * 0.55)}px`;
            // The tab toggles the panel: close first, then the click opens it (the same sequence the harness uses).
            panel.classList.remove("open");
            root.getElementById("ml-sb-tab")?.click();
        }
    });
    for (let i = 0; i < 200; i++) {
        const f = page.frames().find((fr) => /sidebar\.html/.test(fr.url()));
        if (f) return f;
        await sleep(100);
    }
    throw new Error("the sidebar iframe never appeared");
}

/** Click the run's row in the sidebar until its transcript is on screen. */
async function openSidebarRun(frame, task) {
    const rows = frame.locator(".row", { hasText: task });
    for (let i = 0; i < 100; i++) {
        if (await frame.locator(".astep, .msg, .aturn-prose").count()) return;
        if (await rows.count()) await rows.first().click({ timeout: 1500 }).catch(() => {});
        await sleep(200);
    }
    throw new Error("the sidebar detail never rendered");
}

/** Per-frame samples in the sidebar (what each frame DREW: after its rAF callbacks, not inside them). */
const recordSidebar = (frame) => frame.evaluate(() => {
    const rows = (window.__holdRows = []);
    window.__holdStop = false;
    const SEL = ".astep-approve:not(.task-ask-card):not(.closing) .appr-row .appr-btn.yes";
    const read = () => {
        const b = document.querySelector(SEL), view = document.querySelector(".view");
        const r = b?.getBoundingClientRect(), vr = view?.getBoundingClientRect();
        rows.push({ t: performance.now(), has: !!b, y: r ? r.y : null, h: r ? r.height : null, held: b ? b.classList.contains("held") : null, aria: b ? b.getAttribute("aria-disabled") : null, scroll: view ? view.scrollTop : null, sh: view ? view.scrollHeight : null, ch: view ? view.clientHeight : null, vTop: vr ? vr.top : null, vBottom: vr ? vr.bottom : null });
    };
    const tick = () => requestAnimationFrame(() => setTimeout(() => { if (window.__holdStop) return; read(); tick(); }, 0));
    tick();
});

/** A persistent CDP connection to one target, for trusted input and evaluation in a DevTools panel. */
function cdpConnect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    let next = 0;
    const pending = new Map();
    const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); setTimeout(() => rej(new Error("ws open timeout")), 8000); });
    ws.onmessage = (m) => { const d = JSON.parse(m.data); const p = pending.get(d.id); if (p) { pending.delete(d.id); p(d); } };
    return {
        ready,
        send(method, params) {
            const id = ++next;
            return new Promise((res, rej) => {
                const timer = setTimeout(() => { pending.delete(id); rej(new Error(`${method} timed out`)); }, 8000);
                pending.set(id, (d) => { clearTimeout(timer); d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result); });
                ws.send(JSON.stringify({ id, method, params }));
            });
        },
        async eval(expression) {
            const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (r.exceptionDetails) throw new Error("eval: " + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
            return r.result?.value;
        },
        close() { try { ws.close(); } catch { /* gone */ } },
    };
}

// --- row 1: the extension's chat page, a real run, the deck landing under the pointer ---

test("row 1: a press inside the hold answers nothing, and after the hold one press answers once", async () => {
    // guards: the person aimed at a waiting step card's Approve; the deck's first card arrives held (where it overlaps
    // guards: that point, else at its own centre); a press on its held Approve inside the hold answers nothing (nothing
    // guards: reaches the data server, the task ask stays pending), and after the hold one press answers once.
    test.skip(!HAS_PYODIDE, "needs the bundled Pyodide (npm run fetch-pyodide) — self-skips without it");
    test.setTimeout(240_000);
    const hits = [];
    const site = http.createServer((req, res) => {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<!doctype html><title>t</title><body><h1>page</h1></body>");
    });
    const data = http.createServer((req, res) => { hits.push(req.url ?? ""); res.end("x"); });
    for (const s of [site, data]) await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const SITE = `http://127.0.0.1:${site.address().port}`, DATA = `http://127.0.0.1:${data.address().port}/d`;
    const fake = await startFakeLlm({ model: "fake-model" });
    const ext = await launchExtension();
    let stop = false;
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", debugMode: "off", autoApprovePython: true });
        const code = ["import asyncio", "for i in range(500):", "    await asyncio.sleep(4)", "    try:", `        ml.fetch(${JSON.stringify(DATA + "?i=")} + str(i))`, "    except Exception:", "        pass"].join("\n");
        const history = Array.from({ length: 40 }, (_, n) => `above ${n}\n\n`).join("");
        fake.setScript([
            { tool: "python_exec", args: { code, expect_ms: 300 } },
            { emit: [{ kind: "answer", text: history }, { kind: "call" }], tool: "exec", args: { js: "document.title = 'w0'" } },
            { content: "done" },
        ]);
        const page = await ext.context.newPage();
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(SITE + "/");
        await waitForMl(page);
        const tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, SITE);
        const { hash } = await ext.sw.evaluate((id) => globalThis.__mlStartUserRunForTest(id, { task: "go", hud: "quiet", surface: "overlay", stream: true, maxSteps: 400 }, { approvalRouting: "both" }), tabId);
        // The cell's own gate is answered from outside; the step card and the task ask are left to the page.
        const pump = (async () => {
            while (!stop) {
                try {
                    for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) if (g.tool === "python_exec" && !g.task && !g.askId) await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
                } catch { /* the page is closing */ }
                await sleep(150);
            }
        })();
        await expect.poll(() => fake.calls().length, { timeout: 90_000, message: "the model was asked twice (turn 2)" }).toBeGreaterThanOrEqual(2);
        const chat = await ext.context.newPage();
        chat.on("pageerror", (e) => errors.push(e.message));
        await chat.setViewportSize(DESKTOP);
        await chat.goto(`chrome-extension://${ext.extensionId}/chat.html#/s/local:${hash}`);
        await chat.locator(".chat-transcript").waitFor();
        await chat.bringToFront();
        await installProbe(chat);
        const stepYes = yesBtn(STEP_CARD);
        await chat.locator(stepYes).waitFor({ timeout: 30_000 });
        await waitLive(chat, stepYes, 20_000);
        await still(chat, stepYes);
        await atBottom(chat);
        const stepRect = await rectOf(chat, stepYes);
        expect(stepRect, "the waiting step card's Approve is on screen").toBeTruthy();
        const aim = { x: stepRect.x + stepRect.w / 2, y: stepRect.y + stepRect.h / 2 };
        await chat.mouse.move(aim.x, aim.y);
        // The task ask is raised once the detached Python cell makes its first fetch (the first block load is slow).
        // The page watches for the deck's held Approve from before the ask is raised, so the press lands inside its
        // hold, on the card's overlap with the step's Approve where there is one, else at the button's own centre.
        const deckYes = yesBtn(DECK_CARD);
        const over = await whenHeldUnder(chat, deckYes, stepRect, "deck:approve", 150_000);
        expect(over.held, `the deck's card arrived held (${JSON.stringify(over.diag)})`).toBe(true);
        expect(over.at, "what is under the point is the deck's Approve").toBe("deck:approve");
        // Inside the hold: a trusted press at that point answers nothing.
        await chat.mouse.move(over.x, over.y);
        await chat.mouse.down();
        await chat.mouse.up();
        const pd = (await pressLog(chat)).find((p) => p.type === "pointerdown");
        expect(pd, "a pointerdown reached the page").toBeTruthy();
        expect(pd.isTrusted, "the press was a trusted one").toBe(true);
        expect(pd.target, "the press hit the deck's Approve").toBe("deck:approve");
        expect(pd.held, "the button was held when the press began").toBe(true);
        await waitLive(chat, deckYes, 10_000);
        const pendingAsks = async () => (await ext.sw.evaluate(() => globalThis.__mlApprovals.list())).filter((g) => g.askId || g.task).map((g) => g.key);
        expect(hits.length, "no request reached the data server from the press inside the hold").toBe(0);
        expect((await pendingAsks()).length, "the task ask is still waiting after the press inside the hold").toBe(1);
        // After the hold: one press answers once.
        const live = await centerOf(chat, deckYes);
        expect(live.at, "the live deck Approve is under its centre").toBe("deck:approve");
        await clearPressLog(chat);
        await chat.mouse.click(live.x, live.y);
        const click = (await pressLog(chat)).find((p) => p.type === "click");
        expect(click, "a click reached the page").toBeTruthy();
        expect(click.isTrusted, "the press after the hold was a trusted one").toBe(true);
        expect(click.held, "the button was live when the press began").toBe(false);
        await expect.poll(() => hits.length, { timeout: 20_000, message: "the approved fetch reached the data server" }).toBeGreaterThanOrEqual(1);
        await expect.poll(pendingAsks, { timeout: 20_000, message: "the answered task ask left the worker's list" }).toEqual([]);
        await expect(chat.locator(DECK_CARD), "the answered card left the deck").toHaveCount(0, { timeout: 15_000 });
        expect(errors, "no page errors").toEqual([]);
        await chat.close();
    } finally {
        stop = true;
        await Promise.race([Promise.all([ext.close(), fake.stop?.()]), sleep(5000)]);
        site.closeAllConnections?.(); data.closeAllConnections?.();
        site.close(); data.close();
    }
});

// --- row 2: the web chat page, the arrival geometry, deck and step cards, Approve and Deny, both widths ---

test("row 2: on the web chat page at desktop and phone widths a press inside a card's arrival hold answers nothing and after it one press answers once, for the deck and a step, Approve and Deny", async () => {
    // guards: a card arrives while the pointer rests on the previous card's answers: at desktop width a step's button
    // guards: covers the previous step's place and the deck's Approve the lower edge of the old place; where the two
    // guards: do not overlap (the phone deck sits just below the old button) the arriving button is pressed at its own
    // guards: centre. On both widths, for Approve and Deny, a trusted press on the arriving card inside its hold sends
    // guards: no answer; after the hold one press sends one.
    // pin: where the arriving button's overlap with the old place is under 2 px in either axis, the press goes to the button's own centre.
    test.setTimeout(240_000);
    let n = 0;
    for (const [vname, viewport] of [["desktop", DESKTOP], ["phone", PHONE]]) {
        for (const kind of ["deck-approve", "deck-deny", "step-approve", "step-deny"]) {
            const want = { deck: kind.startsWith("deck"), approve: kind.endsWith("approve") };
            const hash = `c2a0${(n++).toString(16).padStart(4, "0")}`;
            const { page, errors, close } = await open(viewport, "", ORDINARY_FOLD);
            try {
                await installProbe(page);
                const key = await seedAgent(page, hash, 40);
                await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
                await page.locator(".chat-transcript").waitFor();
                if (want.deck) {
                    await awaitingStep(page, key, 2, 10);
                    const first = want.approve ? yesBtn(STEP_CARD) : noBtn(STEP_CARD);
                    await page.locator(first).waitFor({ timeout: 10_000 });
                    await waitLive(page, first);
                    await still(page, first);
                    await atBottom(page);
                    const old = await rectOf(page, first);
                    expect(old, `${kind}: the live step card's button`).toBeTruthy();
                    await raiseDeckAsk(page, key, 1);
                    const sel = want.approve ? yesBtn(DECK_CARD) : noBtn(DECK_CARD);
                    const over = await whenHeldUnder(page, sel, old, `deck:${want.approve ? "approve" : "deny"}`);
                    expect(over.held, `${kind}: the deck's card arrived held`).toBe(true);
                    expect(over.at, `${kind}: what is under the press point is the deck's button`).toBe(`deck:${want.approve ? "approve" : "deny"}`);
                    await clearPressLog(page);
                    await page.mouse.move(over.x, over.y);
                    await page.mouse.down();
                    await page.mouse.up();
                    const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
                    expect(pd, `${kind}: a pointerdown reached the page`).toBeTruthy();
                    expect(pd, `${kind}: the trusted press met the held deck button`).toMatchObject({ isTrusted: true, target: `deck:${want.approve ? "approve" : "deny"}`, held: true });
                    await waitLive(page, sel);
                    expect(await answersFor(page, { ask: ASK1 }), `${kind}: the press inside the hold sent no answer`).toEqual([]);
                    const live = await centerOf(page, sel);
                    expect(live.at, `${kind}: the live deck button is under its centre`).toBe(`deck:${want.approve ? "approve" : "deny"}`);
                    await clearPressLog(page);
                    await page.mouse.click(live.x, live.y);
                    const ck = (await pressLog(page)).find((p) => p.type === "click");
                    expect(ck, `${kind}: a click reached the page`).toBeTruthy();
                    expect(ck, `${kind}: the press after the hold was trusted and met the live button`).toMatchObject({ isTrusted: true, held: false });
                    await expect.poll(async () => (await answersFor(page, { ask: ASK1 })).map((a) => [a.seq, a.decision]), `${kind}: one answer, once`).toEqual([[7, want.approve ? "approve" : "deny"]]);
                    await expect(page.locator(DECK_CARD), `${kind}: the answered card left the deck`).toHaveCount(0, { timeout: 5000 });
                } else {
                    await awaitingStep(page, key, 2, 10);
                    const first = want.approve ? yesBtn(stepCard(10)) : noBtn(stepCard(10));
                    await page.locator(first).waitFor({ timeout: 10_000 });
                    await waitLive(page, first);
                    await still(page, first);
                    await atBottom(page);
                    const old = await rectOf(page, first);
                    expect(old, `${kind}: the live step button`).toBeTruthy();
                    await awaitingStep(page, key, 3, 11);
                    const sel = want.approve ? yesBtn(stepCard(11)) : noBtn(stepCard(11));
                    const over = await whenHeldUnder(page, sel, old, `step:${want.approve ? "approve" : "deny"}`);
                    expect(over.held, `${kind}: the arriving step card is held`).toBe(true);
                    expect(over.at, `${kind}: what is under the point is the arriving step's button`).toBe(`step:${want.approve ? "approve" : "deny"}`);
                    await clearPressLog(page);
                    await page.mouse.move(over.x, over.y);
                    await page.mouse.down();
                    await page.mouse.up();
                    const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
                    expect(pd, `${kind}: a pointerdown reached the page`).toBeTruthy();
                    expect(pd, `${kind}: the trusted press met the held step button`).toMatchObject({ isTrusted: true, target: `step:${want.approve ? "approve" : "deny"}`, held: true });
                    await waitLive(page, sel);
                    expect((await answers(page)).filter((a) => a.seq === 11), `${kind}: the press inside the hold sent no answer`).toEqual([]);
                    const live = await centerOf(page, sel);
                    expect(live.at, `${kind}: the live step button is under its centre`).toBe(`step:${want.approve ? "approve" : "deny"}`);
                    await clearPressLog(page);
                    await page.mouse.click(live.x, live.y);
                    const ck = (await pressLog(page)).find((p) => p.type === "click");
                    expect(ck, `${kind}: a click reached the page`).toBeTruthy();
                    expect(ck, `${kind}: the press after the hold was trusted and met the live button`).toMatchObject({ isTrusted: true, held: false });
                    await expect.poll(async () => (await answers(page)).filter((a) => a.seq === 11).map((a) => [a.seq, a.decision]), `${kind}: one answer, once`).toEqual([[11, want.approve ? "approve" : "deny"]]);
                    await expect(page.locator(`${stepCard(11)} .appr-row`), `${kind}: the answered step's card closed`).toHaveCount(0, { timeout: 5000 });
                }
                expect(errors, `${kind}: no page errors`).toEqual([]);
            } finally { await close(); }
        }
    }
});

// --- row 3: layout moves: fractional and still, a move past the tolerance, a move within it ---

test("row 3: a card at a fractional place standing still stays live; a real move larger than a pixel restarts the hold; a move within a pixel does not", async () => {
    // guards: a waiting card whose rect sits at a fractional pixel goes live after its hold and a press answers once;
    // guards: a layout move of the card larger than 1px restarts the hold (a press then answers nothing until it is
    // guards: live again); a layout move within 1px does not restart it.
    test.setTimeout(120_000);
    // (a) fractional rect standing still.
    {
        const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c3a00001", 40);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            // Put the content at a fractional offset before the card is drawn.
            await page.evaluate(() => { const c = document.querySelector(".chat-transcript > div"); c.style.paddingTop = "0.35px"; });
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            const r = await rectOf(page, yes);
            expect(Math.abs(r.y - Math.round(r.y)), `the card's Approve sits at a fractional y (${r.y})`).toBeGreaterThan(0.001);
            await watchHeld(page, yes);
            await frames(page, 5);
            expect((await heldLog(page)).filter((x) => x.aria === "true").length, "standing still at a fractional place did not restart the hold").toBe(0);
            const c = await centerOf(page, yes);
            await page.mouse.click(c.x, c.y);
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "a press on the fractional, live button answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (a)").toEqual([]);
        } finally { await close(); }
    }
    // (b) a layout move larger than 1px restarts the hold.
    {
        const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c3a00002", 40);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            const c0 = await centerOf(page, yes);
            // The reader scrolls up, so the view no longer follows: the card now moves on screen with layout.
            await page.mouse.move(c0.x, c0.y);
            await page.mouse.wheel(0, -80);
            await frames(page, 4);
            const before = await rectOf(page, yes);
            // A real layout move of 2px applied to the card.
            await page.evaluate((sel) => { document.querySelector(sel).style.paddingTop = "2px"; }, stepCard(10));
            const restarted = await waitHeld(page, yes, 3000);
            expect(restarted, "a persistent layout move larger than 1px restarted the hold").toBe(true);
            const moved = await rectOf(page, yes);
            expect(Math.abs(moved.y - before.y), "the button moved by the 2px layout change").toBeGreaterThan(1);
            await clearPressLog(page);
            const c1 = await centerOf(page, yes);
            await page.mouse.click(c1.x, c1.y);
            const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
            expect(pd, "a pointerdown reached the page").toBeTruthy();
            expect(pd, "the press met the held button").toMatchObject({ isTrusted: true, held: true });
            await waitLive(page, yes);
            expect(await answersFor(page, { seq: 10 }), "the press inside the restarted hold answered nothing").toEqual([]);
            const c2 = await centerOf(page, yes);
            await page.mouse.click(c2.x, c2.y);
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "after the hold one press answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (b)").toEqual([]);
        } finally { await close(); }
    }
    // (c) a move within the tolerance does not restart the hold.
    {
        const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c3a00003", 40);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            const c0 = await centerOf(page, yes);
            await page.mouse.move(c0.x, c0.y);
            await page.mouse.wheel(0, -80);
            await frames(page, 4);
            await watchHeld(page, yes);
            const before = await rectOf(page, yes);
            await page.evaluate((sel) => { const c = document.querySelector(sel); c.style.marginTop = `${parseFloat(getComputedStyle(c).marginTop) + 0.5}px`; }, stepCard(10));
            await frames(page, 5);
            const moved = await rectOf(page, yes);
            const dy = moved.y - before.y;
            expect(dy, `the button moved by 0.5px (${dy})`).toBeGreaterThan(0.2);
            expect(dy, `the move is within the 1px tolerance (${dy})`).toBeLessThanOrEqual(1);
            expect((await heldLog(page)).filter((x) => x.aria === "true").length, "a move within 1px did not restart the hold").toBe(0);
            const c = await centerOf(page, yes);
            expect(c.at, "the button is still under its centre").toBe("step:approve");
            await page.mouse.click(c.x, c.y);
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "the live button answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (c)").toEqual([]);
        } finally { await close(); }
    }
});

// --- row 4: the follow lands in the same frame while a card waits ---

test("row 4: content growing above a waiting card keeps the card's place in every frame without restarting its hold; with no card waiting the same growth glides", async () => {
    // guards: streamed text above a waiting deck card grows the transcript; the view lands at the bottom in the same
    // guards: frame, so the card's button keeps its screen y within 1px and is never held again. With the card gone
    // guards: the same growth is followed over frames (a glide), not in one.
    test.setTimeout(120_000);
    const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
    try {
        await installProbe(page);
        const key = await seedAgent(page, "c4a00001", 40);
        const hash = "c4a00001";
        await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
        await page.locator(".chat-transcript").waitFor();
        await raiseDeckAsk(page, key, 1);
        const yes = yesBtn(DECK_CARD);
        await page.locator(yes).waitFor({ timeout: 10_000 });
        await waitLive(page, yes);
        await still(page, yes);
        await atBottom(page);
        const stream = (from, to) => page.evaluate(async ([key, hash, from, to]) => {
            const rows = [];
            let stop = false;
            const read = () => {
                const b = document.querySelector(".task-ask-deck:not(.leaving) > .task-ask-card .appr-btn.yes");
                const sc = document.querySelector(".chat-transcript"), st = document.querySelector(".msg.asst.streaming");
                rows.push({ y: b ? b.getBoundingClientRect().y : null, held: b ? b.getAttribute("aria-disabled") === "true" : null, gap: sc.scrollHeight - sc.scrollTop - sc.clientHeight, streamH: st ? st.getBoundingClientRect().height : 0 });
            };
            // Sample what the frame DREW: after its rAF callbacks (and the follow's layout work) have run, not inside them.
            const tick = () => requestAnimationFrame(() => setTimeout(() => { if (stop) return; read(); tick(); }, 0));
            tick();
            const text = (n) => Array.from({ length: n }, (_, i) => `stream line ${i} `.repeat(3)).join("\n\n");
            for (let i = from; i <= to; i++) {
                globalThis.__chatFake.emit(key, { id: hash, ts: Date.now(), save: false, session: { hash, turn: 1 }, kind: "agent-stream", step: 9, localStep: 9, content: text(i), tokens: i * 10 });
                await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            }
            for (let i = 0; i < 200; i++) {
                const sc = document.querySelector(".chat-transcript");
                if (sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2) break;
                await new Promise((r) => requestAnimationFrame(r));
            }
            await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
            await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
            stop = true;
            return rows;
        }, [key, hash, from, to]);
        // Phase A: a waiting card; growth above it.
        const withCard = (await stream(1, 14)).filter((r) => r.y !== null);
        expect(withCard.length, "frames were drawn while the card waited").toBeGreaterThan(4);
        const grownA = withCard[withCard.length - 1].streamH - withCard[0].streamH;
        expect(grownA, "the streamed text above the card grew").toBeGreaterThan(20);
        const ys = withCard.map((r) => r.y);
        expect(Math.max(...ys) - Math.min(...ys), `the card's button kept its screen y in every frame (${Math.max(...ys) - Math.min(...ys)}px)`).toBeLessThanOrEqual(1);
        expect(withCard.filter((r) => r.held).length, "the card was not held again by the growth").toBe(0);
        expect(Math.max(...withCard.map((r) => r.gap)), "the view was at the bottom in every frame").toBeLessThanOrEqual(1.5);
        // Phase B: the same growth with no card waiting glides.
        await endDeckAsk(page, key, 1);
        await expect(page.locator(".task-ask-deck"), "the deck left once its ask ended").toHaveCount(0, { timeout: 8000 });
        await frames(page, 3);
        const plain = await stream(15, 30);
        expect(plain.length, "frames were drawn").toBeGreaterThan(4);
        const grownB = plain[plain.length - 1].streamH - plain[0].streamH;
        expect(grownB, "the streamed text grew again").toBeGreaterThan(20);
        expect(plain.some((r) => r.gap > 2), "without a waiting card the growth was followed over frames (a glide)").toBe(true);
        expect(plain[plain.length - 1].gap, "the glide ended at the bottom").toBeLessThanOrEqual(2);
        expect(errors, "no page errors").toEqual([]);
    } finally { await close(); }
});

// --- row 5: the person's own scroll and the code's scroll ---

test("row 5: a person's trusted scroll moves a waiting card without holding it; while a hold runs a trusted wheel neither clears nor shortens it; untrusted input and a code scroll restart it", async () => {
    // guards: a trusted wheel moves the card; the card stays live (no hold) and a press at its new place answers
    // guards: once. During a running hold a trusted wheel and a trusted key change neither its state nor its answer:
    // guards: the button is still held and a press answers nothing. An untrusted wheel with a code scroll moving the
    // guards: card restarts the hold: a press inside it answers nothing and after it one press answers once.
    test.setTimeout(150_000);
    // (a) a live card scrolled by the person.
    {
        const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c5a00001", 40);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            await watchHeld(page, yes);
            const before = await rectOf(page, yes);
            const c0 = await centerOf(page, yes);
            await page.mouse.move(c0.x, c0.y);
            await page.mouse.wheel(0, -24);
            await expect.poll(async () => (await rectOf(page, yes)).y - before.y, "the trusted wheel moved the card on screen").toBeGreaterThan(5);
            await frames(page, 4);
            expect((await heldLog(page)).filter((x) => x.aria === "true").length, "the person's own scroll started no hold").toBe(0);
            const c1 = await centerOf(page, yes);
            expect(c1.at, "the card's button is still under its centre").toBe("step:approve");
            await clearPressLog(page);
            await page.mouse.click(c1.x, c1.y);
            const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
            expect(pd, "the press met the live button").toMatchObject({ isTrusted: true, held: false });
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "a press after the person's own scroll answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (a)").toEqual([]);
        } finally { await close(); }
    }
    // (b) a trusted wheel and key while a fresh hold runs.
    {
        const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c5a00002", 40);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            // A code scroll moves the card and starts a fresh hold.
            await page.evaluate(() => { document.querySelector(".chat-transcript").scrollTop -= 12; });
            expect(await waitHeld(page, yes, 4000), "the code scroll started the hold").toBe(true);
            const c0 = await centerOf(page, yes);
            await page.mouse.move(c0.x, c0.y);
            await page.mouse.wheel(0, -8);
            await page.keyboard.press("PageDown");
            const state = await page.evaluate((sel) => { const b = document.querySelector(sel); return b ? { aria: b.getAttribute("aria-disabled"), held: b.classList.contains("held") } : null; }, yes);
            expect(state, "the trusted wheel and key did not clear the running hold").toEqual({ aria: "true", held: true });
            const c1 = await centerOf(page, yes);
            expect(c1.at, "the held button is under its centre after the wheel").toBe("step:approve");
            await clearPressLog(page);
            await page.mouse.click(c1.x, c1.y);
            const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
            expect(pd, "the press met the still-held button").toMatchObject({ isTrusted: true, held: true });
            await waitLive(page, yes);
            expect(await answersFor(page, { seq: 10 }), "the press inside the held card answered nothing").toEqual([]);
            const c2 = await centerOf(page, yes);
            await page.mouse.click(c2.x, c2.y);
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "after the hold one press answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (b)").toEqual([]);
        } finally { await close(); }
    }
    // (c) untrusted wheel with a code scroll restart the hold.
    {
        const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c5a00003", 40);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            await page.evaluate(() => {
                const sc = document.querySelector(".chat-transcript");
                sc.dispatchEvent(new WheelEvent("wheel", { deltaY: -24, bubbles: true }));
                sc.scrollTop -= 24;
            });
            expect(await waitHeld(page, yes, 4000), "an untrusted wheel and code scroll restarted the hold").toBe(true);
            const c1 = await centerOf(page, yes);
            expect(c1.at, "the held button is under its centre after the untrusted scroll").toBe("step:approve");
            await clearPressLog(page);
            await page.mouse.click(c1.x, c1.y);
            const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
            expect(pd, "the press met the held button").toMatchObject({ isTrusted: true, held: true });
            await waitLive(page, yes);
            expect(await answersFor(page, { seq: 10 }), "the press inside the restarted hold answered nothing").toEqual([]);
            const c2 = await centerOf(page, yes);
            await page.mouse.click(c2.x, c2.y);
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "after the hold one press answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (c)").toEqual([]);
        } finally { await close(); }
    }
});

// --- row 6: real touch input on the chat page ---

test("row 6: on a touch screen a tap inside the hold answers nothing, a finger put down inside the hold and lifted after it answers nothing, and a tap after the hold answers once", async () => {
    // guards: a real tap on the held button posts nothing; a finger put down while the card is held and lifted after
    // guards: the hold has passed posts nothing; a tap once the card is live answers once.
    test.setTimeout(120_000);
    // (a) a tap inside the arrival hold, then a tap after it.
    {
        const { page, errors, close } = await open(PHONE, "", ORDINARY_FOLD, true);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c6a00001", 20);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            const held = await whenHeldSteady(page, yes, "step:approve", 6000);
            expect(held.held, "the arriving card is held").toBe(true);
            expect(held.at, "the held button is under its centre").toBe("step:approve");
            const c = { x: held.x, y: held.y };
            await clearPressLog(page);
            await page.touchscreen.tap(c.x, c.y);
            const presses = await pressLog(page);
            const pd = presses.find((p) => p.type === "pointerdown" && p.target.startsWith("step:"));
            expect(pd, "the tap reached the step's button").toMatchObject({ isTrusted: true, target: "step:approve", held: true });
            await waitLive(page, yes);
            expect(await answersFor(page, { seq: 10 }), "the tap inside the hold sent no answer").toEqual([]);
            const c2 = await centerOf(page, yes);
            await clearPressLog(page);
            await page.touchscreen.tap(c2.x, c2.y);
            const pd2 = (await pressLog(page)).find((p) => p.type === "pointerdown" && p.target.startsWith("step:"));
            expect(pd2, "the second tap met the live button").toMatchObject({ isTrusted: true, held: false });
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "the tap after the hold answers once").toEqual([[10, "approve"]]);
            expect(errors, "no page errors (a)").toEqual([]);
        } finally { await close(); }
    }
    // (b) finger down inside the hold, lifted after it.
    {
        const { page, errors, close } = await open(PHONE, "", ORDINARY_FOLD, true);
        try {
            await installProbe(page);
            const key = await seedAgent(page, "c6a00002", 20);
            await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
            await page.locator(".chat-transcript").waitFor();
            await awaitingStep(page, key, 2, 10);
            const yes = yesBtn(stepCard(10));
            await page.locator(yes).waitFor({ timeout: 10_000 });
            await waitLive(page, yes);
            await atBottom(page);
            await still(page, yes);
            await page.evaluate(() => { document.querySelector(".chat-transcript").scrollTop -= 12; });
            expect(await waitHeld(page, yes, 4000), "the code scroll started the hold").toBe(true);
            const c = await centerOf(page, yes);
            expect(c.at, "the held button is under its centre").toBe("step:approve");
            const cdp = await page.context().newCDPSession(page);
            await clearPressLog(page);
            await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: c.x, y: c.y }] });
            const pd = (await pressLog(page)).find((p) => p.type === "pointerdown" && p.target.startsWith("step:"));
            expect(pd, "the finger went down on the held button").toMatchObject({ isTrusted: true, target: "step:approve", held: true });
            await waitLive(page, yes);
            await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
            await frames(page, 4);
            expect(await answersFor(page, { seq: 10 }), "a finger put down inside the hold and lifted after it sent no answer").toEqual([]);
            expect(await page.locator(`${stepCard(10)} .appr-row`).count(), "the card is still waiting").toBe(1);
            const c2 = await centerOf(page, yes);
            await page.touchscreen.tap(c2.x, c2.y);
            await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "a fresh tap once live answers once").toEqual([[10, "approve"]]);
            await cdp.detach().catch(() => {});
            expect(errors, "no page errors (b)").toEqual([]);
        } finally { await close(); }
    }
});

// --- row 7: the in-page sidebar overlay ---

test("row 7: on the overlay sidebar the waiting card is drawn at its final place in every frame it is on screen, held once and never again, ignores a trusted press inside the hold, and answers once after it", async () => {
    // guards: the follow lands in one jump while the card waits (the scroll takes at most two positions), and in every
    // guards: frame the card's button is on screen its screen y is within 1px of its final place; its hold is its own
    // guards: only (held at first, live after, never held again by the follow); a trusted press inside the hold runs
    // guards: nothing; after the hold one press answers once (the call runs once, the run goes on).
    test.setTimeout(150_000);
    const env = await extensionSetup({ debugMode: "overlay" });
    try {
        const frame = await openOverlayFrame(env.page);
        await recordSidebar(frame);
        await openSidebarRun(frame, "change the title");
        env.release();
        const SEL = ".astep-approve:not(.task-ask-card):not(.closing) .appr-row .appr-btn.yes";
        await frame.locator(SEL).waitFor({ timeout: 20_000 });
        await waitLive(frame, SEL, 20_000);
        await frames(frame, 4);
        const rows = await frame.evaluate(() => { window.__holdStop = true; return window.__holdRows; });
        const drawn = rows.filter((r) => r.has);
        const inView = drawn.filter((r) => r.vBottom != null && r.y + r.h > r.vTop && r.y < r.vBottom);
        expect(inView.length, "frames were drawn with the waiting card's button on screen").toBeGreaterThan(3);
        const finalY = inView[inView.length - 1].y;
        const drift = Math.max(...inView.map((r) => Math.abs(r.y - finalY)));
        expect(drift, `the button is drawn at its final place in every frame it is on screen (${drift}px)`).toBeLessThanOrEqual(1);
        // The follow lands in one jump while the card waits: the scroll does not glide through places in between.
        const scrolls = [...new Set(drawn.map((r) => r.scroll))];
        expect(scrolls.length, `the scroll lands in one jump while the card waits (scrollTop ${JSON.stringify(scrolls.slice(0, 8))})`).toBeLessThanOrEqual(2);
        const lastDrawn = drawn[drawn.length - 1];
        expect(lastDrawn.scroll + lastDrawn.ch, "the transcript rests at its bottom").toBeGreaterThanOrEqual(lastDrawn.sh - 1);
        expect(inView[0].held, "the card was held in the first frame it was on screen").toBe(true);
        expect(inView[0].aria, "the first frame it was on screen said aria-disabled").toBe("true");
        const firstLive = inView.findIndex((r) => r.held === false);
        expect(firstLive, "the hold ended").toBeGreaterThan(0);
        expect(inView.slice(firstLive).some((r) => r.held === true), "the card was never held again after it went live").toBe(false);
        expect(inView[inView.length - 1].aria, "the card is live at the end").not.toBe("true");
        // A fresh hold from a code scroll; a trusted press inside it.
        await frame.evaluate(() => { const v = document.querySelector(".view"); v.scrollTop -= 24; });
        expect(await waitHeld(frame, SEL, 4000), "the code scroll started a fresh hold").toBe(true);
        await frame.evaluate(() => {
            const d = document;
            window.__extPresses = [];
            for (const t of ["pointerdown", "click"]) d.addEventListener(t, (e) => {
                const b = e.target?.closest?.(".appr-btn");
                window.__extPresses.push({ type: t, isTrusted: e.isTrusted, held: b ? b.getAttribute("aria-disabled") === "true" : null, yes: !!b?.classList?.contains("yes") });
            }, true);
        });
        await frame.locator(SEL).click({ force: true, timeout: 2000 });
        const extPresses = await frame.evaluate(() => window.__extPresses);
        expect(extPresses.find((p) => p.type === "pointerdown"), "the press met the held button").toMatchObject({ isTrusted: true, held: true, yes: true });
        await waitLive(frame, SEL);
        expect(env.fake.calls().length, "the press inside the hold did not wake the model").toBe(1);
        expect(await frame.locator(SEL).count(), "the card is still waiting after the press inside the hold").toBe(1);
        expect(await env.page.title(), "the call did not run").toBe("health");
        // After the hold: one press, once.
        await frame.locator(SEL).click({ timeout: 5000 });
        await expect.poll(() => env.page.title(), { timeout: 20_000, message: "the approved exec ran on the page" }).toBe("hold");
        await expect.poll(() => env.fake.calls().length, { timeout: 20_000, message: "the run went on with one more model call" }).toBe(2);
        await expect(frame.locator(".astep-approve:not(.task-ask-card) .appr-row"), "the answered card closed").toHaveCount(0, { timeout: 10_000 });
        await expect.poll(() => env.ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), env.hash), { timeout: 20_000, message: "the run settled" }).toBe(false);
        expect(env.fake.calls().length, "exactly one further model call followed the one press").toBe(2);
    } finally { await env.close(); }
});

test("row 7b: on the overlay sidebar a line that arrives above the waiting card while its button is pressed leaves the button in its place, and the press answers once", async () => {
    // guards: the follow goes on under a press on the card, so the button keeps its screen y within 1px and the release is on it.
    test.setTimeout(150_000);
    const env = await extensionSetup({ debugMode: "overlay" });
    try {
        const frame = await openOverlayFrame(env.page);
        await openSidebarRun(frame, "change the title");
        env.release();
        const SEL = ".astep-approve:not(.task-ask-card):not(.closing) .appr-row .appr-btn.yes";
        await frame.locator(SEL).waitFor({ timeout: 20_000 });
        await waitLive(frame, SEL, 20_000);
        await frames(frame, 4);
        const box = await frame.locator(SEL).boundingBox();
        await env.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await env.page.mouse.down();
        const grew = await frame.evaluate(() => {
            const view = document.querySelector(".view"), was = view.scrollHeight;
            view.firstElementChild.style.paddingTop = "80px";
            return view.scrollHeight - was;
        });
        expect(grew, "the transcript grew above the card").toBeGreaterThan(40);
        await frames(frame, 4);
        const after = await frame.locator(SEL).boundingBox();
        expect(Math.abs(after.y - box.y), "the pressed button kept its place").toBeLessThanOrEqual(1);
        await env.page.mouse.up();
        await expect.poll(() => env.page.title(), { timeout: 20_000, message: "the press answered the card" }).toBe("hold");
        await expect.poll(() => env.fake.calls().length, { timeout: 20_000 }).toBe(2);
        await expect.poll(() => env.ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), env.hash), { timeout: 20_000, message: "the run settled" }).toBe(false);
    } finally { await env.close(); }
});

// --- row 8: the DevTools panel ---

test("row 8: on the DevTools panel the waiting card is drawn held, a trusted CDP press inside the hold runs nothing, and after the hold one press answers once", async () => {
    // guards: the panel's iframe draws the held marker (aria-disabled, .held); a trusted mouse press sent over the
    // guards: panel target inside the hold answers nothing; after the hold one press answers once.
    test.setTimeout(150_000);
    {
        const env = await extensionSetup({ debugMode: "devtools", args: ["--auto-open-devtools-for-tabs"] });
        let cdp = null;
        try {
            // Select our panel in the DevTools window so panel.html loads, and find the one inspecting the run's tab.
            const targets = async () => (await (await fetch(`${env.ext.cdpEndpoint}/json/list`)).json());
            const selectExpr = `(async () => { const L = await import("./ui/legacy/legacy.js"); const iv = L.InspectorView.InspectorView.instance(); const tp = iv.tabbedPane ?? iv.tabbedPaneInternal; const ids = tp?.tabIds?.() ?? []; const mine = ids.find((i) => /chrome-extension/.test(i)); if (mine) await iv.showPanel(mine); return mine ?? null; })()`;
            let panel = null;
            for (let i = 0; i < 20 && !panel; i++) {
                for (const t of (await targets()).filter((t) => t.url.startsWith("devtools://"))) {
                    const c = cdpConnect(t.webSocketDebuggerUrl);
                    try { await c.ready; await c.eval(selectExpr); } catch { /* the window may be loading */ } finally { c.close(); }
                }
                await sleep(800);
                for (const t of (await targets()).filter((t) => t.url.startsWith(`chrome-extension://${env.ext.extensionId}/panel.html`))) {
                    const c = cdpConnect(t.webSocketDebuggerUrl);
                    try { await c.ready; const id = await c.eval("chrome.devtools.inspectedWindow.tabId"); if (id === env.tabId) panel = t; } catch { /* not ready */ } finally { c.close(); }
                    if (panel) break;
                }
            }
            expect(panel, "panel.html for the run's tab was listed once our panel was selected").toBeTruthy();
            cdp = cdpConnect(panel.webSocketDebuggerUrl);
            await cdp.ready;
            // Open the run's detail in the panel's sidebar iframe, before the model answers.
            const SEL = ".astep-approve:not(.task-ask-card):not(.closing) .appr-row .appr-btn.yes";
            const frameSel = JSON.stringify(SEL);
            for (let i = 0; i < 60; i++) {
                const v = await cdp.eval(`(() => { const d = document.getElementById("app")?.contentDocument; if (!d) return "no iframe"; if (d.querySelector(".astep, .msg, .aturn-prose")) return "open"; const rows = [...d.querySelectorAll(".row")]; if (rows.length) { const r = rows.find((x) => /change the title/i.test(x.textContent)) ?? rows[0]; r.click(); return "clicked " + rows.length; } return "no rows: " + (d.body?.innerText ?? "").slice(0, 120); })()`);
                if (v === "open") break;
                await sleep(250);
                if (i === 59) throw new Error("the panel's sidebar iframe never showed the run's detail view: " + v);
            }
            // Record the presses inside the iframe document.
            await cdp.eval(`(() => { const d = document.getElementById("app").contentDocument; d.defaultView.__extPresses = []; for (const t of ["pointerdown", "mousedown", "click"]) d.defaultView.addEventListener(t, (e) => { const b = e.target?.closest?.(".appr-btn"); d.defaultView.__extPresses.push({ type: t, isTrusted: e.isTrusted, held: b ? b.getAttribute("aria-disabled") === "true" : null, yes: !!b?.classList?.contains("yes") }); }, true); return true; })()`);
            env.release();
            // Wait for the card to be drawn held and on screen, then get the press point in the panel's viewport.
            const heldAt = await cdp.eval(`new Promise((res) => { const t0 = performance.now(); const tick = () => { const d = document.getElementById("app")?.contentDocument; const b = d?.querySelector(${frameSel}); if (b && b.getAttribute("aria-disabled") === "true" && b.classList.contains("held")) { const r = b.getBoundingClientRect(), f = document.getElementById("app").getBoundingClientRect(); const ix = r.x + r.width / 2, iy = r.y + r.height / 2, hit = d.elementFromPoint(ix, iy); const x = f.x + ix, y = f.y + iy; if (hit && b.contains(hit) && x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight) return res({ held: true, x, y }); } if (performance.now() - t0 > 20000) return res({ held: false, text: d?.body?.innerText?.slice(0, 200) ?? "no iframe" }); requestAnimationFrame(tick); }; tick(); })`);
            expect(heldAt.held, `the panel drew the card held (${JSON.stringify(heldAt)})`).toBe(true);
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: heldAt.x, y: heldAt.y });
            await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: heldAt.x, y: heldAt.y, button: "left", clickCount: 1 });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: heldAt.x, y: heldAt.y, button: "left", clickCount: 1 });
            const presses = async () => JSON.parse(await cdp.eval(`JSON.stringify(document.getElementById("app").contentDocument.defaultView.__extPresses)`));
            const pd = (await presses()).find((p) => p.type === "pointerdown");
            expect(pd, "the press reached the iframe document").toMatchObject({ isTrusted: true, held: true, yes: true });
            await cdp.eval(`new Promise((res) => { const t0 = performance.now(); const tick = () => { const b = document.getElementById("app")?.contentDocument?.querySelector(${frameSel}); if (b && b.getAttribute("aria-disabled") !== "true" && !b.classList.contains("held")) return res(true); if (performance.now() - t0 > 8000) return res(!!b); requestAnimationFrame(tick); }; tick(); })`);
            expect(env.fake.calls().length, "the press inside the hold did not wake the model").toBe(1);
            expect(await env.page.title(), "the call did not run").toBe("health");
            expect(await cdp.eval(`!!document.getElementById("app").contentDocument.querySelector(${frameSel})`), "the card is still waiting after the press inside the hold").toBe(true);
            // After the hold: one press, once.
            const live = JSON.parse(await cdp.eval(`(() => { const d = document.getElementById("app").contentDocument; const b = d.querySelector(${frameSel}); const r = b.getBoundingClientRect(), f = document.getElementById("app").getBoundingClientRect(); return JSON.stringify({ x: f.x + r.x + r.width / 2, y: f.y + r.y + r.height / 2, aria: b.getAttribute("aria-disabled") }); })()`));
            expect(live.aria, "the button is live before the second press").not.toBe("true");
            await cdp.eval(`(() => { document.getElementById("app").contentDocument.defaultView.__extPresses = []; return true; })()`);
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: live.x, y: live.y });
            await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: live.x, y: live.y, button: "left", clickCount: 1 });
            await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: live.x, y: live.y, button: "left", clickCount: 1 });
            const ck = (await presses()).find((p) => p.type === "click");
            expect(ck, "the second press clicked the live button").toMatchObject({ isTrusted: true, held: false, yes: true });
            await expect.poll(() => env.page.title(), { timeout: 20_000, message: "the approved exec ran on the page" }).toBe("hold");
            await expect.poll(() => env.fake.calls().length, { timeout: 20_000, message: "the run went on with one more model call" }).toBe(2);
            await expect.poll(() => cdp.eval(`document.getElementById("app").contentDocument.querySelectorAll(".astep-approve:not(.task-ask-card) .appr-row").length`), { timeout: 10_000, message: "the answered card closed" }).toBe(0);
            await expect.poll(() => env.ext.sw.evaluate((h) => globalThis.__mlRunStateForTest().controllers.includes(h), env.hash), { timeout: 20_000, message: "the run settled" }).toBe(false);
            expect(env.fake.calls().length, "exactly one further model call followed the one press").toBe(2);
        } finally { cdp?.close(); await env.close(); }
    }
});

// --- row 9: reduced motion: the hold still holds, nothing animates on the held buttons, and a press inside is refused ---

test("row 9: with reduced motion the held buttons run no animation, a trusted press inside the hold answers nothing, and after the hold one press answers once", async () => {
    // guards: with prefers-reduced-motion: reduce the waiting card's button is held (aria-disabled, held) and runs no
    // guards: animation while the hold lasts; a trusted press inside the hold answers nothing; after the hold one
    // guards: press answers once.
    test.setTimeout(120_000);
    const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
    try {
        await page.emulateMedia({ reducedMotion: "reduce" });
        expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches), "the page reports reduced motion").toBe(true);
        await installProbe(page);
        const key = await seedAgent(page, "c9a00001", 40);
        await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
        await page.locator(".chat-transcript").waitFor();
        await awaitingStep(page, key, 2, 10);
        const first = yesBtn(STEP_CARD);
        await page.locator(first).waitFor({ timeout: 10_000 });
        await waitLive(page, first);
        await still(page, first);
        await raiseDeckAsk(page, key, 1);
        const yes = yesBtn(DECK_CARD);
        const at = await whenHeldSteady(page, yes, "deck:approve", 6000);
        expect(at.held, `the arriving card is held (${JSON.stringify(at)})`).toBe(true);
        expect(at.aria, "the held button says aria-disabled").toBe("true");
        expect(at.cls, "the held button has the held class").toContain("held");
        expect(at.running, "no animation runs on the held button with reduced motion").toBe(0);
        await clearPressLog(page);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.up();
        const pd = (await pressLog(page)).find((p) => p.type === "pointerdown");
        expect(pd, "a pointerdown reached the page").toBeTruthy();
        expect(pd, "the trusted press met the held button").toMatchObject({ isTrusted: true, target: "deck:approve", held: true });
        await waitLive(page, yes);
        expect(await answersFor(page, { ask: ASK1 }), "the press inside the hold sent no answer").toEqual([]);
        const live = await centerOf(page, yes);
        expect(live.at, "the live deck Approve is under its centre").toBe("deck:approve");
        await clearPressLog(page);
        await page.mouse.click(live.x, live.y);
        const ck = (await pressLog(page)).find((p) => p.type === "click");
        expect(ck, "the press after the hold was trusted and met the live button").toMatchObject({ isTrusted: true, held: false });
        await expect.poll(async () => (await answersFor(page, { ask: ASK1 })).map((a) => [a.seq, a.decision]), "after the hold one press answers once").toEqual([[7, "approve"]]);
        await expect(page.locator(DECK_CARD), "the answered card left the deck").toHaveCount(0, { timeout: 5000 });
        expect(errors, "no page errors").toEqual([]);
    } finally { await close(); }
});

// --- row 10: a double click that closes a dialog over the answers ---

// The same rule where jsdom is enough, one row each:
// pin: nothing over the card starts no hold: tests/card-answer-covers.test.mjs, "one seen beside the answers is not reported, unless it has moved over them since and was seen there".
// pin: a dialog closed with Escape: tests/sidebar-answer-covers.test.js, "ENUMERATED: a window over the card closed by its button, by Escape and by a press outside it: the answers are held, then open".
// pin: the phone's session drawer: tests/card-answer-covers.test.mjs, "ENUMERATED: each cover that lay over an answer, or that no frame showed, is reported once when it goes".

test("row 10: the second press of a double click on a closing dialog's backdrop answers nothing, and one later press answers once", async () => {
    // guards: src/sidebar/transcript/answer-covers.ts watchCovers
    const { page, errors, close } = await open(DESKTOP, "", ORDINARY_FOLD);
    try {
        await installProbe(page);
        const key = await seedAgent(page, "c3a00010", 40);
        await page.goto(server.url + `#/s/${encodeURIComponent(key)}`);
        await page.locator(".chat-transcript").waitFor();
        await awaitingStep(page, key, 2, 10);
        const yes = yesBtn(stepCard(10));
        await page.locator(yes).waitFor({ timeout: 10_000 });
        await waitLive(page, yes);
        await atBottom(page);
        await still(page, yes);
        await page.locator(".chat-head-more").first().click();
        await page.locator(".chat-head-menu").getByRole("menuitem", { name: /Export chat/ }).click();
        await page.locator(".chat-dialog-back").waitFor();
        await still(page, ".chat-dialog-back");
        await expect(page.locator(".chat-head-menu")).toHaveCount(0);
        const c = await centerOf(page, yes);
        expect(c.at, "the backdrop lies over Approve").toContain("chat-dialog-back");
        await watchHeld(page, yes);
        await clearPressLog(page);
        await page.mouse.dblclick(c.x, c.y);
        const downs = (await pressLog(page)).filter((p) => p.type === "pointerdown");
        expect(downs.length, "two presses reached the page").toBe(2);
        expect(downs[0].target, "the first press met the backdrop").toContain("chat-dialog-back");
        expect(downs[1], "the second press met the held Approve").toMatchObject({ isTrusted: true, target: "step:approve", held: true });
        await expect(page.locator(".chat-dialog-back")).toHaveCount(0);
        await waitLive(page, yes);
        await frames(page, 5);
        expect(await answersFor(page, { seq: 10 }), "the double click answered nothing").toEqual([]);
        const log = await heldLog(page);
        expect(log.filter((x, i) => x.aria === "true" && log[i - 1]?.aria !== "true").length, "the answers were held once").toBe(1);
        const live = await centerOf(page, yes);
        expect(live.at, "Approve is under its centre").toBe("step:approve");
        await page.mouse.click(live.x, live.y);
        await expect.poll(async () => (await answersFor(page, { seq: 10 })).map((a) => [a.seq, a.decision]), "one later press answers once").toEqual([[10, "approve"]]);
        expect(errors, "no page errors").toEqual([]);
    } finally { await close(); }
});
