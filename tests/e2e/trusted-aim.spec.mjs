// trusted-aim.spec.mjs — what the probes behind a trusted click or type (src/sw/trusted-aim.ts) read in a real page: a canvas's centre and what covers it, and which frame holds the focus. Layout, hit tests and focus across frames are what neither jsdom nor node:vm has.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import http from "node:http";
import { aimWorld, canvasAim, focusAt } from "../../src/sw/trusted-aim.ts";

const box = (l, t, w = 100, h = 100) => `style="position:absolute;left:${l}px;top:${t}px;width:${w}px;height:${h}px;border:0"`;
const PAGES = {
    "/": (other) => `<body style="margin:0"><canvas id=plain ${box(0, 0)}></canvas><canvas id=covered ${box(200, 0)}></canvas><iframe id=over ${box(200, 0)} src="${other}/x"></iframe>
        <div id=open ${box(0, 200)}></div><div id=closed ${box(200, 200)}></div><iframe id=same style="position:absolute;left:0;top:400px;width:200px;height:200px;border:5px solid" src="/in"></iframe>
        <input id=field ${box(400, 0)}><canvas id=empty ${box(600, 0, 0, 0)}></canvas>
        <script>open_ = document.getElementById("open").attachShadow({ mode: "open" }); open_.innerHTML = "<canvas width=50 height=50></canvas>";
        closed_ = document.getElementById("closed").attachShadow({ mode: "closed" }); closed_.innerHTML = '<iframe src="${other}/x" style="width:80px;height:80px;border:0"></iframe><input id=inner>';
        Element.prototype.getBoundingClientRect = () => ({ left: 900, top: 900, width: 2, height: 2 }); Document.prototype.elementFromPoint = () => null;</script>`,
    "/in": () => `<body style="margin:0"><canvas width=60 height=60 tabindex=0></canvas>`,
    "/x": () => `<body style="margin:0"><input style="width:70px;height:70px">`,
    "/focus": () => `<body style="margin:0"><input id=field><div id=host style="width:300px;height:200px"></div><script>got = [];
        addEventListener("message", (e) => got.push(e.data)); addEventListener("keydown", () => got.push("page"));
        mount = (src, inert) => new Promise((r) => { frame = document.createElement("iframe"); frame.inert = inert; frame.onload = () => r(); frame.src = src; host.attachShadow({ mode: "closed" }).append(frame); });</script>`,
    "/keys": () => `<body><input><script>addEventListener("keydown", () => top.postMessage("frame", "*"));</script>`,
};

let server, port2, browser, page, send, world;
test.describe.configure({ mode: "default" });
test.beforeAll(async () => {
    server = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end(PAGES[q.url]?.(`http://127.0.0.1:${server.address().port}`) ?? ""); });
    await new Promise((r) => server.listen(0, r));
    port2 = http.createServer(server.listeners("request")[0]);
    await new Promise((r) => port2.listen(0, r));
    browser = await chromium.launch();
    page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    const cdp = await page.context().newCDPSession(page);
    send = (method, params) => cdp.send(method, params);
    world = await aimWorld(send);
});
test.afterAll(async () => { await browser?.close(); await new Promise((r) => (server ? server.close(r) : r())); await new Promise((r) => (port2 ? port2.close(r) : r())); });

test("a canvas is measured and hit-tested where it is drawn, on a page that replaced the builtins that say so", async () => {
    expect(await page.evaluate(() => document.elementFromPoint(50, 50)), "control: the page's own hit test is replaced").toBeNull();
    for (const [selector, index, aim] of [
        ["#plain", 0, { x: 50, y: 50, hit: true }], ["canvas", 1, { x: 250, y: 50, hit: false }],
        ["#open >>> canvas", 0, { x: 25, y: 225, hit: true }], ["#same >>> canvas", 0, { x: 35, y: 435, hit: true }],
        ["#closed >>> canvas", 0, { none: "match" }], ["canvas", 9, { none: "match" }], ["#field", 0, { none: "canvas" }], ["canvas:contains(x)", 0, { none: "selector" }],
    ]) expect(await canvasAim(send, world, selector, index), `${selector} ${index}`).toEqual(aim);
    expect(await canvasAim(send, world, "#plain", 0, { at: { x: 5, y: 5 } })).toEqual({ x: 5, y: 5, hit: true });
    expect(await canvasAim(send, world, "#plain", 0, { at: { x: 250, y: 5 } })).toEqual({ x: 250, y: 5, hit: false });
});

test("a canvas of no size answers box", async () => {
    expect(await canvasAim(send, world, "#empty", 0)).toEqual({ none: "box" });
});

/** The ways a page can hold its frame while it takes the focus by script. */
const HOLDS = { none: "", "host inert": "host.inert = true", "both inert": "host.inert = true; both = true", "display none": "host.style.display = 'none'", "visibility hidden": "host.style.visibility = 'hidden'" };
/** Where the frame is from: another site, another origin of the page's site (its port), the page's own origin. */
const FROM = { "another site": () => `http://127.0.0.1:${server.address().port}`, "another origin of the same site": () => `http://localhost:${port2.address().port}`, "the page's origin": () => `http://localhost:${server.address().port}` };

test("the read names a frame of another origin exactly when a key goes to one, however the page holds the frame that took the focus", async () => {
    const seen = {}, wrong = [];
    for (const [from, origin] of Object.entries(FROM)) for (const [hold, code] of Object.entries(HOLDS)) for (const holdFirst of [true, false]) for (const taken of [true, false]) {
        const p = await browser.newPage();
        const cdp = await p.context().newCDPSession(p), to = (method, params) => cdp.send(method, params);
        await p.goto(`http://localhost:${server.address().port}/focus`);
        await p.evaluate(() => { both = false; field.focus(); });
        if (holdFirst) await p.evaluate(code);
        await p.evaluate((src) => mount(src, both), `${origin()}/keys`);
        if (!holdFirst) await p.evaluate(`${code}; frame.inert = both`);
        if (taken) await p.evaluate(() => frame.contentWindow.focus());
        const read = await focusAt(to, await aimWorld(to));
        for (const type of ["keyDown", "keyUp"]) await to("Input.dispatchKeyEvent", { type, key: "x", code: "KeyX", windowsVirtualKeyCode: 88, ...(type === "keyDown" ? { text: "x" } : {}) });
        let got = [];
        for (let i = 0; i < 40 && !got.length; i++) { got = await p.evaluate(() => new Promise((r) => setTimeout(() => r(got), 25))); }
        const row = `${from}, ${hold}, ${holdFirst ? "held first" : "held after"}, ${taken ? "taken" : "not taken"}`;
        const frame = got.includes("frame"), foreign = from !== "the page's origin";
        const key = got.length === 0 ? "nowhere" : frame ? "frame" : "page";
        (seen[`${from}: ${key}`] ??= []).push(row);
        // A key that arrived nowhere says nothing of the read; what must hold is that no foreign frame gets one unnamed.
        if (key !== "nowhere" && (typeof read?.frame === "number") !== (frame && foreign)) wrong.push(`${row}: key to ${key}, read ${JSON.stringify(read)}`);
        await p.close();
    }
    expect(wrong).toEqual([]);
    // Floors: each origin was seen with the key in its frame, and with it in the page.
    for (const from of Object.keys(FROM)) for (const key of ["frame", "page"]) expect(seen[`${from}: ${key}`]?.length ?? 0, `${from}: ${key} ${JSON.stringify(Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.length])))}`).toBeGreaterThanOrEqual(5);
});

test("the focus is named as a frame only when a frame of another origin holds it, inside a closed root too", async () => {
    const own = async (focus) => { await page.evaluate(focus); return (await focusAt(send, world)).frame; };
    const none = await own(() => document.activeElement?.blur());
    const over = await own(() => document.getElementById("over").focus());
    const field = await own(() => document.getElementById("field").focus());
    const sealedFrame = await own(() => closed_.querySelector("iframe").focus());
    const sealedField = await own(() => closed_.querySelector("input").focus());
    const same = await own(() => document.getElementById("same").contentDocument.querySelector("canvas").focus());
    expect([none, field, sealedField, same]).toEqual([null, null, null, null]);
    expect(await page.evaluate(() => document.activeElement.id), "control: the same-origin frame holds the focus").toBe("same");
    expect([typeof over, typeof sealedFrame, over === sealedFrame]).toEqual(["number", "number", false]);
    // The frame at a point is the one its focus names, so the frame a click entered can be recognised after it.
    expect((await focusAt(send, world, { x: 250, y: 50 })).frame).toBe(over);
    expect((await focusAt(send, world, { x: 240, y: 240 })).frame).toBe(sealedFrame);
    expect((await focusAt(send, world, { x: 50, y: 50 })).frame).toBeNull();
});
