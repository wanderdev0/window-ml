// bus-pre-present-gone.test.mjs — `gone` before the sidebar shell's first `present` drops the pre-present hold (bus.ts); its own file, since the hold is one per page load.

import { test } from "node:test";
import assert from "node:assert";

import helpers from "./helpers.js";

let iso = null;
const received = [];
globalThis.window = { addEventListener() {}, postMessage() {}, dispatchEvent(e) { iso = e.ports?.[0] ?? iso; return true; } };
globalThis.MessageChannel = helpers.FakeMessageChannel;
globalThis.MessageEvent = helpers.FakeMessageEvent;
const { emitDebug } = await import("../src/bus.ts");
iso.onmessage = (e) => { if (e.data?.__mlDebug) received.push(e.data.__mlDebug); };

const settle = () => new Promise((r) => setImmediate(r));
const shell = async (d) => { iso.postMessage({ __mlSidebar: d }); await settle(); };

// --- gone before the first present ---

test("gone before the first present drops what the hold kept: the next handshake delivers nothing from before it", async () => {
    await settle();
    emitDebug({ kind: "chat", id: "c", ts: 1, save: false, session: { hash: "held", turn: 0 }, messages: [{ role: "user", content: "x" }], model: "m" });
    await shell("gone");
    await shell("present");
    await shell("ready");
    assert.deepEqual(received, [], "a held event outlived gone");
});
