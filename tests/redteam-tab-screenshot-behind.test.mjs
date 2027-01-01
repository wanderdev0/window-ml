// redteam-tab-screenshot-behind.test.mjs — the red-team pass for `tab.screenshot` of a tab that is not in front in its
// window (src/sw/shot-behind.ts, src/sw/sw-cdp.ts borrowDebugger, src/sw/worker-vision.ts workerShot, the tab.screenshot
// command in src/session/session-commands.ts, the hub runtime's scope gate in src/hub/runtime/hub-runtime.ts): who may
// ask, what is refused before any debugger command, what a capture through the debugger masks, how a size is met by
// one capture re-encoded and capped, one attachment for shots at once, and who keeps the debugger after. The built
// worker is asked over an `ml-sessions` port, the page's shell is played by `onTabMessage`, the browser's captures by
// `onDebuggerCommand`/`onCaptureTab`, and the scope row uses the real hub.
// guards: src/sw/shot-behind.ts shotBehind
// guards: src/sw/sw-cdp.ts borrowDebugger
// guards: src/sw/worker-vision.ts workerShot
// guards: src/session/session-commands.ts tab.screenshot
// guards: src/hub/runtime/hub-runtime.ts answer

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { SHOT_CDP_NOT_ATTACHED, SHOT_CDP_NOT_HELD, SHOT_CDP_OFF } from "../src/sw/shot-behind.ts";
import { deviceRects, MOVED_COVERS, RESTYLED_COVERS, TAMPERED } from "../src/sw/shot-mask.ts";
import { dataUrlBytes } from "../src/session/session-commands.ts";
import { HUB, LIVE, device, hex, poll, startHub } from "./fixtures/hub-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");

// --- the fixtures: pictures, the person's sentences, the shell's answers ---

/** A PNG's signature and IHDR for a `w`×`h` image, `n` bytes long (padded after the header so a size can be chosen). */
function pngBytes(w, h, n = 24) {
    const b = Buffer.alloc(Math.max(n, 24));
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return b;
}
/** A JPEG's SOI, APP0 and SOF0 for a `w`×`h` image, padded with trailing bytes to exactly `n` bytes. */
function jpegBytes(w, h, n = 0) {
    const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc0, 0, 17, 8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    return n > head.length ? Buffer.concat([head, Buffer.alloc(n - head.length)]) : head;
}
const PNG = pngBytes(800, 600).toString("base64");
const OWN_PNG = pngBytes(640, 480).toString("base64");
const NO_UI = { vw: 800, vh: 600, rects: [] };
const IN_TAB = "Privacy mode is on for this tab: no run can use it until it is turned off.";
const IN_ALL = "Privacy mode is on for all tabs: no run can use a tab until it is turned off.";
const CANT_LOCATE = "Can't screenshot this tab right now: window.ml could not locate its own panels on it in time. Retry; do not change the page to get around this.";
const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const COVERS_TAB = { privacyMode: { all: false, tabs: [3], urls: {}, pending: [] } };
const COVERS_ALL = { privacyMode: { all: true, tabs: [], urls: {}, pending: [] } };
const RUN_URL = "https://run.example/";
const OTHER_URL = "https://other.example/";
const VAULT = "https://vault.example/secret";

/** Tab 3 and tab 4 in one window; `behind` says tab 4 is the one in front. A sessions port asks; `shell` plays tab 3's content script; `capture` plays the debugger's Page.captureScreenshot; `onCaptureTab` plays captureVisibleTab. */
function world({ behind = true, cdp = true, url = RUN_URL, shell = () => NO_UI, capture = () => ({ data: PNG }), local = {}, onCaptureTab, ...o } = {}) {
    const sent = [];
    const tabs = [{ id: 3, windowId: 1, active: !behind, url }, { id: 4, windowId: 1, active: behind, url: OTHER_URL }];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", cdp },
        local,
        openTabs: tabs,
        onTabMessage: async (t, m) => {
            if (m?.type === "SHOT_RECTS") { sent.push([t, m.watch]); return shell(m); }
            if (m?.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            return undefined;
        },
        onDebuggerCommand: async (m) => (m === "Page.captureScreenshot" ? capture(bg, m) : undefined),
        onCaptureTab: onCaptureTab ?? (async () => {
            if (behind) assert.fail("captureVisibleTab was called for a tab that is not in front");
            return `data:image/png;base64,${OWN_PNG}`;
        }),
        onFetch: (call) => (String(call.url).includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({})),
        ...o,
    });
    bg.commit(3, { documentId: "doc-3", url });
    let id = 0;
    const connect = () => bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    const port = connect();
    const shoot = async (c = {}, p = port) => {
        const mine = ++id;
        p.send({ type: "cmd", id: mine, command: { type: "tab.screenshot", runtime: "local", target: { tabId: 3 }, ...c } });
        for (let i = 0; i < 800; i++) {
            const m = p.messages.find((x) => x.type === "result" && x.id === mine);
            if (m) return m.result;
            await new Promise((r) => setTimeout(r, 5));
        }
        return assert.fail("the command was not answered");
    };
    const debuggerSaw = () => bg.debuggerCalls.map((c) => (c[0] === "sendCommand" ? c[2] : c[0]));
    const capturesTaken = () => bg.debuggerCalls.filter((c) => c[0] === "sendCommand" && c[2] === "Page.captureScreenshot").length;
    return { bg, tabs, port, connect, shoot, debuggerSaw, capturesTaken, sent };
}
const said = (r) => (r.ok ? "ok" : `${r.error.code}: ${r.error.message}`);

// --- T1: who may ask over the hub ---

/** A stand-in for the worker's session server: a record of every command it saw, and a picture for a tab.screenshot. */
function hubSide() {
    const commands = [];
    return {
        commands,
        localIds: ["local"],
        list: () => [],
        watch: () => () => {},
        async command(c) {
            commands.push(c);
            if (c.type === "tab.screenshot") return { ok: true, data: { image: `data:image/png;base64,${PNG}`, width: 800, height: 600, ts: 1 } };
            return { ok: false, error: { code: "unsupported", message: c.type } };
        },
    };
}

const ASK_TIMEOUT_MS = 5000;
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((x, i) => x === b[i]);

/** A runtime with the allowlist, an admin phone, a tablet holding view and drive (no screen), and a phone holding screen. */
async function hubWorld() {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.admin], "root phone");
    const tablet = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive], "tablet");
    const phone = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.screen], "phone");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    let saved = null;
    const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const statuses = [];
    const s = hubSide();
    const rt = new HubRuntime({
        membership, side: s, devices, signer: runtime.identity,
        connect: async () => HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }),
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
    const connect = (who) => HubClient.connect({ ...common, ...who, role: Role.ROLE_CLIENT });
    const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
    const ask = async (client, scope, command) => {
        const label = `${command.type} sealed under \`${scope}\`: ${JSON.stringify(command)}`;
        const nonce = await client.command(to, scope, new TextEncoder().encode(JSON.stringify(command)));
        const deadline = Date.now() + ASK_TIMEOUT_MS;
        for (;;) {
            const left = deadline - Date.now();
            if (left <= 0) assert.fail(`no answer to ${label} within ${ASK_TIMEOUT_MS} ms`);
            let timer;
            const e = await Promise.race([client.next(), new Promise((resolve) => { timer = setTimeout(() => resolve(null), left); })]);
            clearTimeout(timer);
            if (e === null) assert.fail(`no answer to ${label} within ${ASK_TIMEOUT_MS} ms`);
            if (e.kind === "closed") assert.fail(`connection closed while waiting for ${label}: ${e.reason}`);
            if (e.kind === "error" && e.nonce && sameBytes(e.nonce, nonce)) return { hubError: { code: e.code, message: e.message } };
            if (e.kind === "result" && sameBytes(e.opened.answers, nonce)) return { result: JSON.parse(new TextDecoder().decode(e.opened.body)) };
        }
    };
    const close = async () => { rt.stop(); await running; hub.stop(); };
    return { id: hex(runtime.principal), devices, s, connect, ask, admin, tablet, phone, close };
}

test("RED TEAM (hub scope): tab.screenshot needs the screen scope: sealed under view, or by a device narrowed to view, it is refused and the command handler is never called; a device holding screen gets the picture", { ...LIVE }, async () => {
    const w = await hubWorld();
    let admin, tablet, phone;
    try {
        admin = await w.connect(w.admin);
        tablet = await w.connect(w.tablet);
        phone = await w.connect(w.phone);
        await poll("three phones seen", () => w.devices.list().length === 3);
        const seen = () => w.s.commands.filter((c) => c.type === "tab.screenshot");
        const shot = { type: "tab.screenshot", runtime: w.id, target: { tabId: 3 } };

        // The tablet holds view, not screen: sealed under view, refused for the scope the command needs, handler never called.
        const wrong = await w.ask(tablet, SCOPE.view, shot);
        assert.deepEqual([wrong.result?.ok, wrong.result?.error?.code], [false, "forbidden"], JSON.stringify(wrong));
        assert.equal(wrong.result?.error?.message, "tab.screenshot needs `screen`");
        assert.equal(seen().length, 0, "a view-sealed tab.screenshot reached the command handler");

        // Control: the phone holding screen reaches the handler and gets the picture.
        const ok = await w.ask(phone, SCOPE.screen, shot);
        assert.equal(ok.result?.ok, true, JSON.stringify(ok));
        assert.equal(ok.result?.data?.image, `data:image/png;base64,${PNG}`);
        assert.equal(seen().length, 1, "a device holding screen did not reach the command handler");

        // The phone is narrowed to view: under screen the allowlist refuses it and the handler is not called again.
        const narrowed = await w.ask(admin, SCOPE.admin, { type: "device.scopes", runtime: w.id, principal: hex(w.phone.principal), scopes: [SCOPE.view] });
        assert.equal(narrowed.result?.ok, true, JSON.stringify(narrowed));
        assert.deepEqual(narrowed.result.data.scopes, [SCOPE.view]);
        const refused = await w.ask(phone, SCOPE.screen, shot);
        assert.deepEqual([refused.result?.ok, refused.result?.error?.code], [false, "forbidden"], JSON.stringify(refused));
        assert.equal(refused.result?.error?.message, "this device is no longer allowed `screen` on this account");
        assert.equal(seen().length, 1, "a device narrowed to view reached the command handler");
    } finally { admin?.close(); tablet?.close(); phone?.close(); await w.close(); }
});

// --- T8: the positive controls ---

test("a tab behind is shot through the debugger, masked as the shell says, and a tab in front keeps the window's own capture", async () => {
    const behind = world();
    const r = await behind.shoot();
    assert.equal(said(r), "ok");
    assert.equal(r.data.image, `data:image/png;base64,${PNG}`);
    assert.deepEqual([r.data.width, r.data.height], [800, 600]);
    assert.deepEqual(behind.debuggerSaw(), ["attach", "Page.captureScreenshot", "detach"]);
    assert.ok(behind.bg.debuggerCalls.every((c) => c[1].tabId === 3), "the debugger was used on another tab");
    assert.equal(behind.bg.captures.length, 0, "the window's capture was taken for a tab that is not in front");
    assert.equal(behind.bg.tabsUpdated.length, 0, "the tab was brought to the front");
    assert.deepEqual(behind.tabs.map((t) => t.active), [false, true], "the tabs' front changed");

    const front = world({ behind: false });
    const f = await front.shoot();
    assert.equal(said(f), "ok");
    assert.equal(f.data.image, `data:image/png;base64,${OWN_PNG}`);
    assert.deepEqual([f.data.width, f.data.height], [640, 480]);
    assert.equal(front.bg.captures.length, 1, "the window's capture was not taken for a tab in front");
    assert.deepEqual(front.debuggerSaw(), [], "the debugger was used for a tab in front");
    assert.deepEqual(front.sent, [], "the shell was asked where its panels are for a tab in front");
});

// --- T7: a tab outside what a device may name ---

test("a tab whose URL is not http(s) is not-found, on either way, before any debugger or window capture", async () => {
    for (const url of ["chrome://settings", "chrome-extension://abcdef/page.html", "file:///tmp/a.html", "about:blank", ""]) {
        for (const behind of [true, false]) {
            const w = world({ behind, url });
            const r = await w.shoot();
            assert.equal(said(r), "not-found: no such tab", `${JSON.stringify(url)} behind=${behind}`);
            assert.equal(r.ok, false);
            assert.deepEqual(w.debuggerSaw(), [], `${JSON.stringify(url)} behind=${behind}: the debugger was used`);
            assert.equal(w.bg.captures.length, 0, `${JSON.stringify(url)} behind=${behind}: the window was captured`);
            assert.deepEqual(w.sent, [], `${JSON.stringify(url)} behind=${behind}: the shell was asked`);
        }
    }
});

// --- T2, T3, T4: refused before a debugger command, and a failed capture lets the debugger go ---

test("the debugger off in Settings, or its permission not held: conflict before any debugger command, capture or shell question", async () => {
    for (const [o, want] of [[{ cdp: false }, SHOT_CDP_OFF], [{ debuggerPermission: false }, SHOT_CDP_NOT_HELD]]) {
        const w = world(o);
        const r = await w.shoot();
        assert.equal(said(r), `conflict: ${want}`);
        assert.equal(r.ok, false);
        assert.deepEqual(w.debuggerSaw(), []);
        assert.equal(w.bg.captures.length, 0);
        assert.deepEqual(w.sent, [], "the shell was asked for a shot that is refused");
    }
});

test("a debugger that cannot attach is refused, the capture is not asked, and the tab is not brought to the front", async () => {
    const w = world();
    w.bg.context.chrome.debugger.attach = async () => { throw new Error("Cannot access a chrome:// URL"); };
    const r = await w.shoot();
    assert.equal(said(r), `conflict: ${SHOT_CDP_NOT_ATTACHED}`);
    assert.equal(r.ok, false);
    const saw = w.debuggerSaw();
    assert.ok(!saw.includes("Page.captureScreenshot"), `a capture was asked after a failed attach: ${saw.join()}`);
    assert.ok(!saw.includes("detach"), `a detach was sent for an attachment never made: ${saw.join()}`);
    assert.equal(w.bg.captures.length, 0);
    assert.equal(w.bg.tabsUpdated.length, 0, "the tab was brought to the front");
});

test("a capture that fails after the attach is failed with the browser's error, and the debugger is let go", async () => {
    const w = world({ capture: () => { throw new Error("the target crashed"); } });
    const r = await w.shoot();
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "failed");
    assert.match(r.error.message, /the target crashed/);
    assert.equal(w.capturesTaken(), 1, "the capture was not asked exactly once");
    assert.equal(w.debuggerSaw().at(-1), "detach", `the debugger was left attached after a failed capture: ${w.debuggerSaw().join()}`);
});

// --- T5, T6: privacy mode, on either way ---

test("a tab privacy mode lists is refused forbidden with the person's sentence, on either way, before any debugger command, capture or shell question", async () => {
    for (const local of [COVERS_TAB, COVERS_ALL]) {
        const want = local === COVERS_TAB ? IN_TAB : IN_ALL;
        for (const behind of [true, false]) {
            const w = world({ behind, local });
            const r = await w.shoot();
            assert.equal(said(r), `forbidden: ${want}`, `behind=${behind}`);
            assert.equal(r.ok, false);
            assert.deepEqual(w.debuggerSaw(), [], `behind=${behind}: the debugger was used`);
            assert.equal(w.bg.captures.length, 0, `behind=${behind}: the window was captured`);
            assert.deepEqual(w.sent, [], `behind=${behind}: the shell was asked`);
        }
    }
});

test("a tab whose run is recorded at a page privacy mode holds is refused forbidden with the person's sentence, on either way, before any debugger command, capture or shell question", async () => {
    const holding = (url) => ({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [77], urls: { 77: hashOf(url) }, pending: [] } });
    for (const behind of [true, false]) for (const [held, want] of [[VAULT, `forbidden: ${IN_TAB}`], ["https://never.example/", "ok"]]) {
        // The run starts on the vault page, the tab goes on to another page, and the vault page is covered after that.
        const w = world({ behind, url: RUN_URL });
        w.tabs[0].url = VAULT;
        w.bg.commit(3, { documentId: "doc-vault", url: VAULT });
        await w.bg.context.__mlStartUserRunForTest(3, { task: "probe", surface: "hud", maxSteps: 1 });
        w.tabs[0].url = RUN_URL;
        w.bg.commit(3, { documentId: "doc-after", url: RUN_URL });
        w.bg.setLocal(holding(held));
        const r = await w.shoot();
        assert.equal(said(r), want, `behind=${behind}, held ${held}`);
        if (want !== "ok") {
            assert.equal(r.ok, false);
            assert.deepEqual(w.debuggerSaw(), [], `behind=${behind}: the debugger was used`);
            assert.equal(w.bg.captures.length, 0, `behind=${behind}: the window was captured`);
            assert.deepEqual(w.sent, [], `behind=${behind}: the shell was asked`);
        } else assert.ok(r.data.image.startsWith("data:image/"), `behind=${behind}: control`);
    }
});

// --- T9: our own panels masked, and a page that tampers or covers ---

test("a behind capture fills every place our panels stood in the begin and end answers, and refuses a tampered, restyled or covering answer with nothing filled", async () => {
    const fills = [];
    const withMaskRaster = (bg) => {
        const out = pngBytes(800, 600).toString("base64");
        bg.context.fetch = async () => ({ blob: async () => null });
        bg.context.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
        bg.context.OffscreenCanvas = class {
            constructor(w, h) { this.width = w; this.height = h; }
            getContext() { return { fillStyle: "", drawImage() {}, fillRect: (x, y, w, h) => fills.push([x, y, w, h]) }; }
            async convertToBlob() { return { arrayBuffer: async () => toArrayBuffer(pngBytes(this.width, this.height)) }; }
        };
        return out;
    };
    const rect = (x, y, w, h, kind = "sidebar") => ({ x, y, w, h, kind });
    const MOVES = [
        [rect(600, 0, 200, 600), rect(0, 0, 200, 600)],
        [rect(0, 0, 200, 600), rect(400, 100, 200, 200, "card")],
        [rect(650, 50, 150, 150, "card"), rect(650, 400, 150, 200, "sidebar")],
    ];
    for (const [at, to] of MOVES) {
        fills.length = 0;
        const beginAns = { ...NO_UI, rects: [at] };
        const endAns = { ...NO_UI, moved: true, rects: [at, to] };
        const w = world({ shell: (m) => (m.watch === "begin" ? beginAns : endAns) });
        const out = withMaskRaster(w.bg);
        const r = await w.shoot();
        assert.equal(said(r), "ok");
        assert.equal(r.data.image, `data:image/png;base64,${out}`, "the masked capture was not the encoded one");
        assert.deepEqual([r.data.width, r.data.height], [800, 600]);
        const expected = deviceRects([beginAns, endAns], 800, 600).map((x) => [x.x, x.y, x.w, x.h]);
        assert.deepEqual(fills, expected, `fills for a panel at ${JSON.stringify(at)} moved to ${JSON.stringify(to)}`);
        assert.deepEqual(w.debuggerSaw(), ["attach", "Page.captureScreenshot", "detach"]);
    }
    // A tampered begin: refused before any attach, nothing filled.
    fills.length = 0;
    const tBegin = world({ shell: (m) => (m.watch === "begin" ? { ...NO_UI, tampered: true } : NO_UI) });
    withMaskRaster(tBegin.bg);
    assert.equal(said(await tBegin.shoot()), `failed: ${TAMPERED}`);
    assert.deepEqual(tBegin.debuggerSaw(), [], "the debugger was attached after a tampered begin");
    assert.deepEqual(fills, []);
    // A tampered end: refused, nothing filled, and the debugger let go.
    fills.length = 0;
    const tEnd = world({ shell: (m) => (m.watch === "begin" ? NO_UI : { ...NO_UI, tampered: true }) });
    withMaskRaster(tEnd.bg);
    assert.equal(said(await tEnd.shoot()), `failed: ${TAMPERED}`);
    assert.deepEqual(fills, []);
    assert.equal(tEnd.debuggerSaw().at(-1), "detach", "the debugger was left attached after a tampered end");
    // A panel moved so that every place it stood covers most of the shot.
    fills.length = 0;
    const wide = rect(0, 0, 790, 600);
    const moved = world({ shell: (m) => (m.watch === "begin" ? NO_UI : { ...NO_UI, moved: true, rects: [wide] }) });
    withMaskRaster(moved.bg);
    assert.equal(said(await moved.shoot()), `failed: ${MOVED_COVERS}`);
    assert.deepEqual(fills, []);
    // A panel restyled to cover most of the shot.
    fills.length = 0;
    const restyled = world({ shell: (m) => (m.watch === "begin" ? NO_UI : { ...NO_UI, restyled: true, rects: [wide] }) });
    withMaskRaster(restyled.bg);
    assert.equal(said(await restyled.shoot()), `failed: ${RESTYLED_COVERS}`);
    assert.deepEqual(fills, []);
});

function toArrayBuffer(buf) {
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

// --- T10: no content script to say where our panels are ---

test("a tab with no content script, or one that stops answering by the end, is failed before any capture is used, with the debugger let go when it was attached", async () => {
    const none = () => { throw new Error("Could not establish connection. Receiving end does not exist."); };
    const noScript = world({ shell: none });
    const a = await noScript.shoot();
    assert.equal(said(a), `failed: ${CANT_LOCATE}`);
    assert.equal(a.ok, false);
    assert.deepEqual(noScript.debuggerSaw(), [], "the debugger was attached with no shell to say where our panels are");
    assert.equal(noScript.capturesTaken(), 0);

    const lostEnd = world({ shell: (m) => { if (m.watch === "begin") return NO_UI; throw new Error("Could not establish connection. Receiving end does not exist."); } });
    const b = await lostEnd.shoot();
    assert.equal(said(b), `failed: ${CANT_LOCATE}`);
    assert.equal(b.ok, false);
    assert.equal(lostEnd.capturesTaken(), 1, "the capture was not asked once");
    assert.equal(lostEnd.debuggerSaw().at(-1), "detach", `the debugger was left attached after an unanswered end: ${lostEnd.debuggerSaw().join()}`);
});

// --- T11: the size cap, met by one capture re-encoded ---

/** Give the worker's realm a raster whose JPEG encodings have the byte sizes `sizes` (by quality percent) and report a 800×600 image. */
function jpegRaster(bg, sizes) {
    bg.context.fetch = async () => ({ blob: async () => null });
    bg.context.createImageBitmap = async () => ({ width: 800, height: 600, close() {} });
    bg.context.OffscreenCanvas = class {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext() { return { fillStyle: "", drawImage() {}, fillRect() {} }; }
        async convertToBlob(o = {}) {
            const type = o.type ?? "image/png";
            if (type === "image/jpeg") return { arrayBuffer: async () => toArrayBuffer(jpegBytes(800, 600, sizes[Math.round((o.quality ?? 1) * 100)])) };
            return { arrayBuffer: async () => toArrayBuffer(pngBytes(800, 600, 24)) };
        }
    };
}

test("a behind capture over maxBytes is one Page.captureScreenshot re-encoded as JPEG at falling quality until it fits, and fails with the ceiling in its sentence when none does", async () => {
    const capture = (n) => () => ({ data: pngBytes(800, 600, n).toString("base64") });
    const run = async (o, sizes, maxBytes) => {
        const w = world({ capture: capture(o.png), ...(o.world ?? {}) });
        jpegRaster(w.bg, sizes);
        const r = await w.shoot(maxBytes === undefined ? {} : { maxBytes });
        return { w, r };
    };
    // The PNG is over the ceiling; quality 80 is too; quality 60 fits.
    const { w: a, r: a1 } = await run({ png: 5000 }, { 80: 3000, 60: 2000, 40: 1000 }, 2500);
    assert.equal(said(a1), "ok");
    assert.ok(a1.data.image.startsWith("data:image/jpeg;base64,"), "the answer was not a JPEG re-encode");
    assert.equal(dataUrlBytes(a1.data.image), 2000);
    assert.deepEqual([a1.data.width, a1.data.height], [800, 600]);
    assert.equal(a.capturesTaken(), 1, "the tab was captured more than once for one command");
    assert.deepEqual(a.debuggerSaw(), ["attach", "Page.captureScreenshot", "detach"]);
    // Exactly maxBytes is within the ceiling.
    const { w: b, r: b1 } = await run({ png: 5000 }, { 80: 3000, 60: 2000, 40: 1000 }, 3000);
    assert.equal(said(b1), "ok");
    assert.ok(b1.data.image.startsWith("data:image/jpeg;base64,"));
    assert.equal(dataUrlBytes(b1.data.image), 3000);
    assert.equal(b.capturesTaken(), 1);
    // Over the ceiling at the lowest quality: refused naming the ceiling, still one capture.
    const { w: c, r: c1 } = await run({ png: 5000 }, { 80: 4500, 60: 4200, 40: 4100 }, 4096);
    assert.equal(said(c1), "failed: the screenshot does not fit in 4096 bytes");
    assert.equal(c1.ok, false);
    assert.equal(c.capturesTaken(), 1, "the tab was captured more than once for one command");
    assert.equal(c.debuggerSaw().at(-1), "detach");
});

test("the ceiling is at most 4 MB whatever maxBytes says: absent, zero, negative, NaN and Infinity mean 4 MB, and a larger maxBytes is clamped to it", async () => {
    // Sizes above, at, and below 4 MB (4_194_304 bytes).
    const over = { png: 4_400_000, sizes: { 80: 4_300_000, 60: 4_250_000, 40: 4_200_000 } };
    const w1 = world({ capture: () => ({ data: pngBytes(800, 600, over.png).toString("base64") }) });
    jpegRaster(w1.bg, over.sizes);
    for (const maxBytes of [undefined, 0, -1, NaN, Infinity, 5_000_000]) {
        const r = await w1.shoot(maxBytes === undefined ? {} : { maxBytes });
        assert.equal(said(r), "failed: the screenshot does not fit in 4194304 bytes", `maxBytes=${maxBytes}`);
        assert.equal(r.ok, false, `maxBytes=${maxBytes}`);
    }
    // Quality 60 fits exactly at 4 MB: accepted with the default ceiling and with a maxBytes clamped down to it.
    const fits = { png: 4_200_000, sizes: { 80: 4_200_000, 60: 4_194_304, 40: 4_000_000 } };
    const w2 = world({ capture: () => ({ data: pngBytes(800, 600, fits.png).toString("base64") }) });
    jpegRaster(w2.bg, fits.sizes);
    for (const maxBytes of [undefined, 5_000_000]) {
        const r = await w2.shoot(maxBytes === undefined ? {} : { maxBytes });
        assert.equal(said(r), "ok", `maxBytes=${maxBytes}`);
        assert.ok(r.data.image.startsWith("data:image/jpeg;base64,"), `maxBytes=${maxBytes}`);
        assert.equal(dataUrlBytes(r.data.image), 4_194_304, `maxBytes=${maxBytes}`);
    }
});

// --- T12, T13: shots at once, and a cover that begins during the capture ---

test("two shots of one tab at once share one attachment: one attach, two captures, one detach after both, and no detach between them", async () => {
    const w = world();
    const p1 = w.connect(), p2 = w.connect();
    const r = await Promise.all([w.shoot({}, p1), w.shoot({}, p2)]);
    assert.deepEqual(r.map(said), ["ok", "ok"]);
    assert.deepEqual(w.debuggerSaw(), ["attach", "Page.captureScreenshot", "Page.captureScreenshot", "detach"]);
});

test("a cover that begins during the capture gives no picture, on either way: every shot in flight or queued is forbidden with the person's sentence, and no capture is taken after the cover began", async () => {
    for (const when of ["capture", "end"]) {
        let taken = 0;
        const w = world({
            capture: (bg) => { if (when === "capture") { taken++; bg.setLocal(COVERS_TAB); } return { data: PNG }; },
            shell: (m) => { if (when === "end" && m.watch === "end") { taken++; w.bg.setLocal(COVERS_TAB); } return NO_UI; },
        });
        const p1 = w.connect(), p2 = w.connect();
        const r = await Promise.all([w.shoot({}, p1), w.shoot({}, p2)]);
        assert.deepEqual(r.map(said), [`forbidden: ${IN_TAB}`, `forbidden: ${IN_TAB}`], when);
        for (const x of r) assert.equal(x.ok, false, when);
        assert.equal(w.capturesTaken(), 1, `${when}: a capture was taken after the cover began`);
        assert.equal(taken, 1, `${when}: the capture or end ran once`);
        assert.equal(w.debuggerSaw().filter((c) => c === "detach").length, 1, `${when}: ${w.debuggerSaw().join()}`);
    }
    // In front: the window's own capture is the one the cover begins under.
    let taken = 0;
    let w;
    w = world({ behind: false, onCaptureTab: () => { taken++; w.bg.setLocal(COVERS_TAB); return `data:image/png;base64,${OWN_PNG}`; } });
    const front = await w.shoot();
    assert.equal(said(front), `forbidden: ${IN_TAB}`);
    assert.equal(front.ok, false);
    assert.equal(taken, 1, "the window was captured more than once");
    assert.equal(w.bg.captures.length, 1, "a capture was taken after the cover began");
    assert.deepEqual(w.debuggerSaw(), [], "the debugger was used for a tab in front");
});

// --- T14: a debugger a run holds is left attached ---

test("a debugger a run already holds is left attached after the shot, and one taken while the shot is under way is not detached either", async () => {
    const before = world();
    await before.bg.context.__mlWorkerVisionForTest.captureRunTab(3);
    assert.equal(said(await before.shoot()), "ok");
    assert.deepEqual(before.debuggerSaw(), ["attach", "Page.captureScreenshot", "Page.captureScreenshot"]);
    assert.ok(!before.debuggerSaw().includes("detach"), `the run's debugger was detached: ${before.debuggerSaw().join()}`);

    let other;
    const during = world({ capture: (bg) => { other ??= bg.context.__mlWorkerVisionForTest.captureRunTab(3); return { data: PNG }; } });
    assert.equal(said(await during.shoot()), "ok");
    await other;
    assert.ok(!during.debuggerSaw().includes("detach"), `the debugger was detached while a run took it: ${during.debuggerSaw().join()}`);
});
