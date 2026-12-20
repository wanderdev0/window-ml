// held-attention.test.mjs — the attention code `host-record-not-kept`: present exactly when Settings shows the
// held notice (held-notice.ts), the same words on the chat page and the phone, only the code crossing to another device
// and nothing to the model or a run's ml.current, and a fix that opens Settings and does nothing else. Also what a
// reader from before the code makes of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeNativeHost } from "./fake-native-host.mjs";
const require_ = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require_("./helpers");

const { heldNotice } = await import("../src/shell/held-notice.ts");
const { attentionItems, attentionCount, attentionTitle } = await import("../src/chat/attention.ts");
const { attentionForApp } = await import("../src/native/snapshot.ts");
const { runtimeOf } = await import("../src/agent/current-runtime.ts");

const CODE = "host-record-not-kept";
const TITLE = "The host is not keeping its record of hidden files.";
const DETAIL = "Settings says why, under Programs (ml.sh).";
const FIX = { kind: "settings", label: "Show me", where: "Extension → Advanced → Programs (ml.sh)", find: "Programs (ml.sh)" };
/** The words of every `why` (held-notice.ts): none of them may leave the worker beside the code. */
const WHY = /unreadable|corrupt|damaged|newer|no folder|can't save|left alone|readable after/i;

const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", shellEnabled: true, shellRoots: ["/Users/me/src/proj"] };
const SETTINGS = { url: "chrome-extension://test/sidebar.html" };
const PAGE = { url: "chrome-extension://test/chat.html" };
const T = { timeout: 30000 };

/** Every shape `hello.held` can take, junk included (the same list held-notice.test.mjs enumerates), and no key at all. */
const SHAPES = [
    "absent", undefined, { kept: true }, { kept: true, why: "corrupt" },
    { kept: false, why: "unreadable" }, { kept: false, why: "corrupt" }, { kept: false, why: "newer" }, { kept: false, why: null },
    { kept: false }, { kept: false, why: "later" }, { kept: false, why: "__proto__" }, { kept: false, why: 3 },
    { kept: "true" }, { kept: 1 }, { kept: null }, {}, { why: "corrupt" }, null, true, false, 0, "kept", [], [{ kept: true }],
];

/** The worker with a host whose hello carries `held` as `opts.held` (no key when it is "absent"), and a chat page's port. */
function worker(opts) {
    const host = fakeNativeHost(opts);
    const bg = loadBackground({ config, onNative: host.onNative, onFetch: () => jsonResponse({ data: [{ id: "default-model" }] }) });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const runtimes = () => port.messages.filter((m) => m.type === "runtime");
    const attention = () => runtimes().at(-1)?.runtime.capabilities.attention ?? [];
    /** Ask for the status, then let the runtime's description catch up with it. */
    const status = async (payload) => {
        const { data } = await bg.send({ type: "SHELL_STATUS", payload }, SETTINGS);
        for (let seen = -1, i = 0; i < 40 && seen !== port.messages.length; i++) { seen = port.messages.length; await new Promise((r) => setTimeout(r, 25)); }
        return data;
    };
    return { host, bg, port, runtimes, attention, status };
}

const shapeOpts = (held) => (held === "absent" ? {} : { held });
const label = (held) => (held === "absent" ? "no held key" : JSON.stringify(held) ?? String(held));

// --- the code: exactly when Settings shows the notice ---
test("every held shape: the code is reported exactly when Settings shows the notice", T, async () => {
    let both = 0, neither = 0;
    for (const held of SHAPES) {
        const w = worker(shapeOpts(held));
        const data = await w.status({ refresh: true });
        assert.equal(data.ready, true, `positive control, ${label(held)}: the host connected`);
        const expected = held === "absent" ? null : heldNotice({ held });
        assert.equal(data.heldNotice ?? null, expected, `Settings, ${label(held)}`);
        assert.equal(w.attention().includes(CODE), expected !== null, `attention, ${label(held)}: ${JSON.stringify(w.attention())}`);
        if (expected === null) neither++; else both++;
    }
    assert.ok(both > 10 && neither >= 3, `both branches ran: ${both} with, ${neither} without`);
});

test("the code outlives a disconnect, and a reconnect to a host that keeps the record clears it", T, async () => {
    const opts = { held: { kept: false, why: "newer" } };
    const w = worker(opts);
    await w.status({ refresh: true });
    assert.ok(w.attention().includes(CODE), "positive control: reported for the first host");
    w.host.exit();
    await new Promise((r) => setTimeout(r, 20));
    const closed = await w.status({});
    assert.equal(closed.ready, false, "positive control: the port closed");
    assert.ok(w.attention().includes(CODE), "the last host's word stands until the next hello, as in Settings");
    opts.held = { kept: true };
    const again = await w.status({ refresh: true });
    assert.equal(again.ready, true, "positive control: reconnected");
    assert.equal(w.host.names().filter((n) => n === "hello").length, 2, "positive control: a second hello");
    assert.ok(!w.attention().includes(CODE), JSON.stringify(w.attention()));
});

// --- what leaves the worker: the code alone ---
test("the runtime's description, what the hub and every other device read, carries the code and none of the why", T, async () => {
    for (const why of ["unreadable", "corrupt", "newer", null]) {
        const w = worker({ held: { kept: false, why } });
        const data = await w.status({ refresh: true });
        assert.ok(data.heldNotice && WHY.test(data.heldNotice), `positive control, ${why}: Settings has the why`);
        assert.ok(w.attention().includes(CODE), `positive control, ${why}: the code is reported`);
        const wire = JSON.stringify(w.runtimes());
        assert.ok(!WHY.test(wire) && !/hidden files|heldNotice|"held"/.test(wire), `${why}: ${wire}`);
    }
});

/** A runtime reporting the code, as another device receives it. */
const reporting = (codes = [CODE]) => ({ id: "laptop", name: "Work laptop", kind: "browser", online: true, contractVersion: 1, grants: [], capabilities: { chat: true, localSettings: true, attention: codes } });

test("the chat page and the phone draw the same title and detail, and the phone's badge does not count it", () => {
    const [page] = attentionItems([reporting()], new Map(), () => true);
    assert.equal(page.code, CODE);
    assert.equal(page.level, "suggests");
    assert.equal(page.title, TITLE);
    assert.equal(page.detail, DETAIL);
    assert.equal(attentionTitle(CODE), TITLE);
    const phone = attentionForApp([reporting()]);
    assert.equal(phone.items.length, 1);
    assert.equal(phone.items[0].title, page.title);
    assert.equal(phone.items[0].detail, page.detail);
    assert.equal(phone.count, 0, "a suggestion makes no number on the badge");
    assert.equal(attentionCount([page]), 0);
    assert.ok(!WHY.test(JSON.stringify(phone)), JSON.stringify(phone));
});

test("a run's ml.current holds neither the code nor its title, while the chat page and the phone do", () => {
    const got = runtimeOf({ kind: "browser", capabilities: reporting().capabilities });
    assert.deepEqual(got.capabilities.attention, [], JSON.stringify(got));
    const mixed = runtimeOf({ kind: "browser", capabilities: reporting(["no-model", CODE]).capabilities });
    assert.deepEqual(mixed.capabilities.attention.map((a) => a.code), ["no-model"], "positive control: other codes still cross");
    for (const view of [got, mixed]) {
        const text = JSON.stringify(view);
        assert.ok(!text.includes(CODE) && !text.includes(TITLE) && !/hidden files/.test(text) && !WHY.test(text), text);
    }
    assert.equal(attentionItems([reporting()], new Map(), () => true)[0].title, TITLE, "the chat page has it");
    assert.equal(attentionForApp([reporting()]).items[0].title, TITLE, "the phone has it");
});

test("no added words carry a run of two spaces", () => {
    for (const s of [TITLE, DETAIL, FIX.label, FIX.where, FIX.find]) assert.ok(!/ {2}/.test(s), s);
});

// --- the fix: Settings, opened, and nothing changed ---
test("the fix opens Settings at Programs (ml.sh) and is not a one-click action", () => {
    const [item] = attentionItems([reporting()], new Map(), () => true);
    assert.deepEqual(item.fix, FIX, "a Settings view, never kind act or run");
    const asked = [];
    attentionItems([reporting()], new Map(), (_rt, fix, code) => { asked.push([fix.kind, code]); return false; });
    assert.deepEqual(asked, [["settings", CODE]]);
    // The extension's one-click fixes (chat-ext.tsx FIXES) have no entry for it: nothing runs when it is pressed.
    const ext = readFileSync(new URL("../src/chat-ext.tsx", import.meta.url), "utf8");
    assert.ok(/const FIXES\b/.test(ext), "positive control: the table is where this test reads it");
    assert.ok(!ext.includes(CODE), "no handler names the code");
});

// --- the upgrade: a reader from before this code ---
test("a reader with the attention table from before the code lists it in general words, without the why, and does not throw", async () => {
    const src = readFileSync(new URL("../src/chat/attention.ts", import.meta.url), "utf8");
    const entry = /\n {4}"host-record-not-kept": \{[\s\S]*?\n {4}\},/;
    assert.ok(entry.test(src), "positive control: the entry is where this test strips it");
    const dir = mkdtempSync(join(tmpdir(), "attention-before-"));
    const file = join(dir, "attention.ts");
    writeFileSync(file, src.replace(entry, "").replace('import type { RuntimeInfo } from "../session/session-host";', "type RuntimeInfo = any;"));
    const old = await import(file);
    const [item] = old.attentionItems([reporting()], new Map(), () => true);
    assert.equal(item.code, CODE);
    assert.notEqual(item.title, TITLE, "positive control: this reader does not know the code");
    assert.match(item.detail, /does not know/);
    assert.ok(!("fix" in item), "nothing to press");
    assert.ok(!WHY.test(JSON.stringify(item)), JSON.stringify(item));
});
