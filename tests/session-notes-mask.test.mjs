// session-notes-mask.test.mjs — the two writers of a session's note that the built bundle gives a test no way to drive,
// against the source in node: a line said before the registered secrets are read (`forNote`, sw-scrub.ts), and a line
// about a session's folder (sw-session-folder.ts), each as a client of the session index is sent it.
import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { HostError } from "../src/shell/host-protocol.ts";

globalThis.indexedDB = new IDBFactory();   // before the registry is imported
const SECRET = "hunter2-Zq9-SeCrEt-value";
/** The worker's `chrome`, its registry read held until `release()`. */
let release;
const gate = new Promise((r) => { release = r; });
const local = { ml_secret_registry: [{ name: "PW", value: SECRET }] };
const get = async (d) => {
    const keys = d == null ? Object.keys(local) : typeof d === "string" ? [d] : Array.isArray(d) ? d : Object.keys(d);
    if (keys.includes("ml_secret_registry")) await gate;
    const out = d && typeof d === "object" && !Array.isArray(d) ? { ...d } : {};
    for (const k of keys) if (k in local) out[k] = structuredClone(local[k]);
    return out;
};
const area = () => ({ get: async () => ({}), set: async () => {}, remove: async () => {} });
const event = () => ({ addListener() {}, removeListener() {}, hasListener: () => false });
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: event(), onConnect: event(), getURL: (p) => `chrome-extension://ext-id/${p}`, getManifest: () => ({ version: "1.0.0", permissions: [] }), sendMessage: async () => undefined },
    storage: { local: { get, set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} }, session: area(), onChanged: event() },
    tabs: { onRemoved: event(), onUpdated: event(), onActivated: event(), onReplaced: event(), onCreated: event(), query: async () => [], get: async () => { throw new Error("no tab"); }, sendMessage: async () => undefined },
    windows: { onFocusChanged: event(), onRemoved: event() },
    permissions: { onAdded: event(), onRemoved: event(), contains: async () => false },
    webNavigation: { onCommitted: event(), onHistoryStateUpdated: event(), onReferenceFragmentUpdated: event(), onCreatedNavigationTarget: event() },
    alarms: { onAlarm: event(), create: async () => {}, clear: async () => true, get: async () => undefined },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
};

const { forNote } = await import("../src/sw/sw-scrub.ts");

const settle = () => new Promise((r) => setTimeout(r, 100));

test("a line said before the registry is read waits, and is said once, masked, never as a placeholder", async () => {
    const said = [];
    forNote(`could not write ${SECRET}`, (t) => said.push(t));
    await settle();
    assert.deepEqual(said, [], "nothing is said while the registry is unread");
    release();
    await settle();
    assert.deepEqual(said, ["could not write [REDACTED:PW]"]);
    forNote(`again ${SECRET}`, (t) => said.push(t));
    assert.equal(said[1], "again [REDACTED:PW]", "once read, a line is said in the same tick");
});

test("a folder note reaches a client subscribed to its session, naming the workspace by its folder name", async () => {
    const { sessionServer } = await import("../src/sw/sw-sessions.ts");
    const { mountForSession } = await import("../src/sw/sw-session-folder.ts");
    const H = "7c41e2aa";
    assert.equal(sessionServer.index.ingest({ kind: "agent", id: H, ts: 1, save: false, session: { hash: H, turn: 0 }, task: "look" }, { trusted: true, tabId: 7 }).accepted, true);
    const got = [];
    sessionServer.index.backfill(H);   // control: the session is held
    const stop = sessionServer.watch({ index: () => {}, stream: (_hash, m) => got.push(m) });
    const host = { mount: async (a) => { if (a.create) throw new HostError("NameRewritten", "other bytes"); return { id: "m1", path: a.path, mode: a.mode }; } };
    await mountForSession(host, { sessionFolders: true }, { session: H, workspace: "/Users/p/git/proj/", mode: "rw", startedBy: "person" });
    await settle();
    const notes = got.filter((m) => m.type === "event" && m.event.kind === "agent-note").map((m) => m.event.text);
    assert.equal(notes.length, 1, JSON.stringify(got));
    assert.match(notes[0], /^This session's folder could not be made in proj\/window-ml-files: /);
    stop?.();
});
