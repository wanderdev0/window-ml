// held-notice.test.mjs — the Settings line for a process host that is not keeping its record of hidden files
// (`hello.held`, window-ml-host 0.13.1): every shape the field can take, the words for each, the upgrade from a host
// that never sent it, and that the line reaches Settings and nothing the model reads.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";
const require_ = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require_("./helpers");

const { heldNotice, HELD_DEFAULT, HELD_NO_FOLDER, HELD_CONSEQUENCE } = await import("../src/shell/held-notice.ts");

const SECOND = "A hidden file can become readable after the host restarts if a link or name that hid it was renamed, removed or pointed elsewhere.";
const UNREADABLE = "The host can't save its record of hidden files.";
const CORRUPT = "The host's record of hidden files is damaged and was left alone.";
const NEWER = "The host's record of hidden files was written by a newer host and was left alone.";
const NO_FOLDER = "The host has no folder to save its record of hidden files in.";
const DEFAULT = "The host is not keeping its record of hidden files.";

// --- the words: each literal pinned ---
test("each sentence is the ruled text, word for word", () => {
    assert.equal(HELD_CONSEQUENCE, SECOND);
    assert.equal(HELD_NO_FOLDER, NO_FOLDER);
    assert.equal(HELD_DEFAULT, DEFAULT);
    assert.equal(heldNotice({ held: { kept: false, why: "unreadable" } }), `${UNREADABLE} ${SECOND}`);
    assert.equal(heldNotice({ held: { kept: false, why: "corrupt" } }), `${CORRUPT} ${SECOND}`);
    assert.equal(heldNotice({ held: { kept: false, why: "newer" } }), `${NEWER} ${SECOND}`);
    assert.equal(heldNotice({ held: { kept: false, why: null } }), `${NO_FOLDER} ${SECOND}`);
});

// --- every input: null only for an older host or a kept record ---
test("no notice only when held is absent or exactly kept", () => {
    for (const hello of [null, undefined, {}, { held: undefined }, { held: { kept: true } }, { held: { kept: true, why: "corrupt" } }]) {
        assert.equal(heldNotice(hello), null, JSON.stringify(hello) ?? String(hello));
    }
});

test("every other shape gives the notice, with the second sentence", () => {
    const shapes = [
        { kept: false, why: "unreadable" }, { kept: false, why: "corrupt" }, { kept: false, why: "newer" }, { kept: false, why: null },
        { kept: false }, { kept: false, why: "later" }, { kept: false, why: "constructor" }, { kept: false, why: "__proto__" }, { kept: false, why: 3 },
        { kept: "true" }, { kept: 1 }, { kept: null }, {}, { why: "corrupt" },
        null, true, false, 0, "kept", [], [{ kept: true }],
    ];
    for (const held of shapes) {
        const text = heldNotice({ held });
        assert.ok(typeof text === "string" && text.endsWith(` ${SECOND}`), `${JSON.stringify(held)}: ${text}`);
        assert.ok(!/ {2}/.test(text), `no double space: ${text}`);
    }
});

test("the default sentence: any why this build does not know, or a held that is not the record's shape", () => {
    for (const held of [{ kept: false }, { kept: false, why: "later" }, { kept: false, why: "constructor" }, { kept: false, why: 3 }, { kept: "true" }, {}, null, true, "kept", []]) {
        assert.equal(heldNotice({ held }), `${DEFAULT} ${SECOND}`, JSON.stringify(held));
    }
    // A known why on a record that is not `kept: false` still reads it: the host said it is not kept, and why.
    assert.equal(heldNotice({ held: { why: "corrupt" } }), `${CORRUPT} ${SECOND}`);
});

// --- the upgrade: a host from before 0.13.1 ---
/** What window-ml-host 0.12.1 sends as its hello on a native connection (src/session.rs at v0.12.1): no `held` key. */
const HELLO_0_12_1 = {
    host: "window-ml-host", version: "0.12.1", protocol: 1, platform: "macos", sandbox: { kind: "seatbelt", available: true, landlockAbi: null },
    modes: ["host"], peek: true, tilde: true, credentials: ["github"], put: { max: 67108864 }, mounts: true, sessionFolders: true,
    splice: { max: 1048576 }, filesArgv: true, hideList: true, owners: { ledger: true, register: true }, cpu: { metric: "user+sys" },
    memory: { metric: "rss", enforcer: "watchdog", everyMs: 250 },
};

test("a 0.12.1 hello, which has no held, gives no notice", () => {
    assert.equal(heldNotice(HELLO_0_12_1), null);
});

// --- the worker: the line reaches Settings, and only Settings ---
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", shellEnabled: true, shellRoots: ["/Users/me/src/proj"] };
const SETTINGS = { url: "chrome-extension://test/sidebar.html" };
const PAGE = { url: "chrome-extension://test/chat.html" };
const T = { timeout: 10000 };

/** The worker with a host whose hello carries `held` as given (no key at all when `held` is the string "absent"). */
async function statusWith(held) {
    const host = fakeNativeHost(held === "absent" ? {} : { held });
    const bg = loadBackground({ config, onNative: host.onNative, onFetch: () => jsonResponse({ data: [{ id: "default-model" }] }) });
    const { data } = await bg.send({ type: "SHELL_STATUS", payload: { refresh: true } }, SETTINGS);
    return { bg, data };
}

test("the status carries the notice for a host that is not keeping the record, and none otherwise", T, async () => {
    const corrupt = (await statusWith({ kept: false, why: "corrupt" })).data;
    assert.equal(corrupt.ready, true);
    assert.equal(corrupt.heldNotice, `${CORRUPT} ${SECOND}`);
    assert.equal((await statusWith({ kept: true })).data.heldNotice, undefined);
    assert.equal((await statusWith("absent")).data.heldNotice, undefined, "an older host: nothing to say");
});

test("the notice outlives a disconnect, and a reconnect to a host that keeps the record clears it", T, async () => {
    const opts = { held: { kept: false, why: "corrupt" } };
    const host = fakeNativeHost(opts);
    const bg = loadBackground({ config, onNative: host.onNative, onFetch: () => jsonResponse({ data: [{ id: "default-model" }] }) });
    const first = (await bg.send({ type: "SHELL_STATUS", payload: { refresh: true } }, SETTINGS)).data;
    assert.equal(first.heldNotice, `${CORRUPT} ${SECOND}`, "positive control: the first host is not keeping it");
    host.exit();
    await new Promise((r) => setTimeout(r, 20));
    const closed = (await bg.send({ type: "SHELL_STATUS", payload: {} }, SETTINGS)).data;
    assert.equal(closed.ready, false, "positive control: the port closed");
    assert.equal(closed.heldNotice, `${CORRUPT} ${SECOND}`, "the last host's word stands until the next hello");
    opts.held = { kept: true };
    const again = (await bg.send({ type: "SHELL_STATUS", payload: { refresh: true } }, SETTINGS)).data;
    assert.equal(again.ready, true, "positive control: reconnected");
    assert.equal(host.names().filter((n) => n === "hello").length, 2, "positive control: a second hello");
    assert.equal(again.heldNotice, undefined, "a host that keeps the record: no stale line");
});

test("the capabilities a runtime announces never carry the notice", T, async () => {
    const { bg, data } = await statusWith({ kept: false, why: "unreadable" });
    assert.ok(data.heldNotice, "positive control: the status has it");
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    for (let i = 0; i < 50 && !port.messages.some((m) => m.type === "runtime"); i++) await new Promise((r) => setTimeout(r, 20));
    const runtimes = port.messages.filter((m) => m.type === "runtime");
    assert.ok(runtimes.length, "positive control: a runtime was announced");
    const wire = JSON.stringify(runtimes);
    assert.ok(wire.includes("shellHost"), "positive control: the shell is in the capabilities");
    assert.ok(!/hidden files|heldNotice|"held"/.test(wire), wire);
});

// --- Settings draws it ---
let h, render, doc, ShellSectionBody;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "https://extension.test/" });
    doc = dom.window.document;
    globalThis.window = dom.window; globalThis.document = doc; globalThis.Node = dom.window.Node;
    globalThis.chrome = { runtime: { id: "abcdefghijklmnopabcdefghijklmnop" } };
    ({ h, render } = require_("preact"));
    ({ ShellSectionBody } = await import("../src/sidebar/settings/shell-section.tsx"));
});

const READY = { enabled: true, ready: true, sandboxed: true, host: { version: "0.13.1", platform: "macos", sandbox: { kind: "seatbelt", available: true } } };

test("Settings shows the notice as one warning line under the status, and nothing when there is none", () => {
    const root = doc.getElementById("root");
    render(h(ShellSectionBody, { c: config, setField: () => {}, initial: { ...READY, heldNotice: `${NEWER} ${SECOND}` }, platform: { os: "mac", arch: "arm64" } }), root);
    const line = root.querySelectorAll(".shell-held");
    assert.equal(line.length, 1);
    assert.ok(line[0].classList.contains("warn") && line[0].classList.contains("set-hint"));
    assert.equal(line[0].textContent, `${NEWER} ${SECOND}`);
    assert.ok(line[0].previousElementSibling?.classList.contains("shell-status"), "directly under the status line");
    render(null, root); // `initial` seeds the section's state once: a fresh section for the second status
    render(h(ShellSectionBody, { c: config, setField: () => {}, initial: READY, platform: { os: "mac", arch: "arm64" } }), root);
    assert.equal(root.querySelectorAll(".shell-held").length, 0);
    render(null, root);
});
