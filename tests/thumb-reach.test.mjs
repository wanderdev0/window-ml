// thumb-reach.test.mjs — who can reach a thumbnail: only the browser's own session command, never a page and never anything but the worker's own sender (files.thumbnail's mount, the page relay, the offscreen listener).
import { test, mock } from "node:test";
import assert from "node:assert/strict";

import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { THUMB_SENTENCE } from "../src/session/files-thumb-serve.ts";
import { MOUNT_SENTENCE } from "../src/session/files-mounts.ts";
import { HANDLE_MAP } from "../src/page-relay.ts";

const listeners = [];
const sentOut = [];
globalThis.Worker = class { postMessage() {} terminate() {} };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentOut.push(m); return Promise.resolve(undefined); },
    },
};
mock.timers.enable({ apis: ["setTimeout"] });
await import("../src/offscreen.ts");

// --- files.thumbnail reads the files mount only ---

const HASH = "c0ffee7e57";
const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null });

function world() {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest(startEvent(HASH), { tabId: 1, trusted: true });
    const asked = [];
    const deps = new Proxy({ runtime: "local", index, ownsRuntime: undefined, panelMounts: undefined }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return { fail: "not-found", message: "no such file" }; };
        },
    });
    return { run: createCommandHandler(deps), asked };
}
const thumb = (over = {}) => ({ type: "files.thumbnail", session: { runtime: "local", hash: HASH }, path: "agent/x.png", ...over });

test("files.thumbnail: a mount other than files that the runtime never gave, or one that is not a string, is invalid as an unknown folder and reads nothing", async () => {
    for (const mount of ["agent", 7, null, {}, ["files"]]) {
        const { run, asked } = world();
        const r = await run(thumb({ mount }));
        assert.deepEqual([r.ok, r.error?.code, r.error?.message], [false, "invalid", MOUNT_SENTENCE.unknown], `mount ${JSON.stringify(mount)}`);
        assert.deepEqual(asked, [], "no server is asked");
    }
    // positive control: the files mount, and an absent one, are not refused as a mount
    for (const over of [{ mount: "files" }, {}]) {
        const { run, asked } = world();
        const r = await run(thumb(over));
        assert.notEqual(r.error?.message, MOUNT_SENTENCE.unknown);
        assert.ok(asked.length > 0, "the server was asked");
    }
});

// --- no page can start a thumbnail ---

test("page relay: no HANDLE_MAP key or entry type names a thumbnail", () => {
    const names = Object.entries(HANDLE_MAP).flatMap(([k, v]) => [k, ...Object.values(v ?? {}).filter((x) => typeof x === "string")]);
    assert.ok(names.length > 10, "the map was read");
    assert.deepEqual(names.filter((n) => /THUMB/i.test(n)), []);
});

// --- the offscreen listener answers the service worker only ---

test("offscreen: FILES_THUMB from a tab, or from another extension, is not answered and opens nothing", () => {
    const msg = { type: "FILES_THUMB", session: HASH, path: "agent/x.png" };
    assert.ok(listeners.length > 0, "the offscreen listener registered");
    for (const sender of [{ id: "test", tab: { id: 1 } }, { id: "other-extension" }, { tab: { id: 1 } }, {}]) {
        sentOut.length = 0;
        let answered = false;
        for (const fn of listeners) {
            const r = fn(msg, sender, () => { answered = true; });
            assert.notEqual(r, true, `no async channel kept open for ${JSON.stringify(sender)}`);
        }
        assert.equal(answered, false, `no answer to ${JSON.stringify(sender)}`);
        assert.deepEqual(sentOut, [], "nothing sent");
    }
    // positive control: the extension's own page is answered with an open channel
    const mine = listeners.map((fn) => fn(msg, { id: "test" }, () => {}));
    assert.ok(mine.includes(true), "the service worker's own message keeps the channel open");
});
