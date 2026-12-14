// mobile-drafts.test.mjs — the phone app's drafts (mobile/src/drafts.ts): what was typed survives a failed send, and a
// send still unconfirmed when the app died comes back on the next start, in front of anything typed since.
// AsyncStorage is a Map behind a resolve hook (the package lives only in mobile/node_modules); each "app start" imports
// a FRESH copy of the module, so its in-memory maps are empty, as after a crash, while storage keeps what was written.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const store = new Map();
globalThis.__mobileDraftsStore = store;
const STUB = new URL("./fixtures/async-storage-stub.cjs", import.meta.url).href;
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === "@react-native-async-storage/async-storage") return { url: STUB, shortCircuit: true };
        return next(specifier, context);
    },
});

let starts = 0;
/** A fresh app start: a new copy of the module, its memory empty, storage as the last run left it. */
async function start() {
    const D = await import(`../mobile/src/drafts.ts?start=${++starts}`);
    await D.loadDrafts();
    return D;
}
/** Let the fire-and-forget writes (`void persist`) land. */
const settle = () => new Promise((r) => setImmediate(r));

beforeEach(() => store.clear());

// --- typing and reading back ---

test("a draft is saved as typed, per session, and an emptied box leaves nothing in storage", async () => {
    const D = await start();
    D.saveDraft("rt:a", "half a thought");
    await settle();
    assert.equal(D.draftOf("rt:a"), "half a thought");
    assert.equal(D.draftOf("rt:b"), "", "each session keeps its own");
    assert.equal(store.get("wml-draft:rt:a"), "half a thought");
    D.saveDraft("rt:a", "");
    await settle();
    assert.equal(store.size, 0);
});

test("a draft typed before the app closed is there on the next start", async () => {
    const first = await start();
    first.saveDraft("rt:a", "kept across a restart");
    await settle();
    const next = await start();
    assert.equal(next.draftOf("rt:a"), "kept across a restart");
});

test("text put back goes in front of what was typed since, a blank line between, and blanks are dropped", async () => {
    const D = await start();
    assert.equal(D.joinDraft("unsent", "typed"), "unsent\n\ntyped");
    assert.equal(D.joinDraft("unsent", ""), "unsent");
    assert.equal(D.joinDraft("  ", "typed"), "typed");
    assert.equal(D.joinDraft("", ""), "");
});

// --- sending ---

test("a send that is taken empties the box at once, holds the text while in flight, and leaves nothing behind", async () => {
    const D = await start();
    D.saveDraft("rt:a", "hello");
    const r = await D.sendHeld("rt:a", "hello", async () => {
        assert.equal(D.draftOf("rt:a"), "", "the box empties before the answer");
        assert.deepEqual(JSON.parse(store.get("wml-sending:rt:a")).map((h) => h.text), ["hello"], "held while in flight");
        return { ok: true };
    });
    await settle();
    assert.deepEqual(r, { ok: true });
    assert.equal(D.draftOf("rt:a"), "");
    assert.equal(store.size, 0);
});

test("a refused send puts the text back in front of what was typed meanwhile, saved, and tells the box", async () => {
    const D = await start();
    const heard = [];
    const off = D.onDraftRestored((k) => heard.push(k));
    const r = await D.sendHeld("rt:a", "the long message", async () => {
        D.saveDraft("rt:a", "typed while it was sending");
        return { ok: false, error: "network down" };
    });
    await settle();
    off();
    assert.deepEqual(r, { ok: false, error: "network down" });
    assert.equal(D.draftOf("rt:a"), "the long message\n\ntyped while it was sending");
    assert.equal(store.get("wml-draft:rt:a"), "the long message\n\ntyped while it was sending");
    assert.equal(store.has("wml-sending:rt:a"), false);
    assert.deepEqual(heard, ["rt:a"]);
});

test("a send that throws counts as refused, with the error's message", async () => {
    const D = await start();
    const r = await D.sendHeld("rt:a", "boom", async () => { throw new Error("socket closed"); });
    assert.deepEqual(r, { ok: false, error: "socket closed" });
    assert.equal(D.draftOf("rt:a"), "boom");
});

test("of two sends in flight, the one taken is forgotten and the one refused comes back", async () => {
    const D = await start();
    let release;
    const gate = new Promise((r) => (release = r));
    const first = D.sendHeld("rt:a", "first", async () => { await gate; return { ok: true }; });
    const second = D.sendHeld("rt:a", "second", async () => ({ ok: false, error: "refused" }));
    await second;
    assert.deepEqual(JSON.parse(store.get("wml-sending:rt:a")).map((h) => h.text), ["first"], "only the first is still held");
    release();
    await first;
    await settle();
    assert.equal(D.draftOf("rt:a"), "second");
    assert.equal(store.has("wml-sending:rt:a"), false);
});

// --- the app dies mid-send ---

test("a send still in flight when the app died comes back on the next start, in front of the saved draft", async () => {
    const before = await start();
    // The send never answers: the app is killed while it is held.
    void before.sendHeld("rt:a", "sent just before the crash", () => new Promise(() => {}));
    await settle();
    before.saveDraft("rt:a", "typed after pressing send");
    await settle();
    assert.ok(store.has("wml-sending:rt:a"), "held in storage, not only in memory");

    const after = await start();
    assert.equal(after.draftOf("rt:a"), "sent just before the crash\n\ntyped after pressing send");
    assert.equal(store.get("wml-draft:rt:a"), "sent just before the crash\n\ntyped after pressing send", "saved, so a second crash keeps it");
    assert.equal(store.has("wml-sending:rt:a"), false, "restored once, not again on every start");
    const again = await start();
    assert.equal(again.draftOf("rt:a"), "sent just before the crash\n\ntyped after pressing send");
});

test("several sends held at the crash come back in the order they were sent", async () => {
    store.set("wml-sending:rt:a", JSON.stringify([{ id: "1", text: "one" }, { id: "2", text: "two" }]));
    const D = await start();
    assert.equal(D.draftOf("rt:a"), "one\n\ntwo");
});

test("an unreadable held send is dropped without touching the draft or failing the start", async () => {
    store.set("wml-sending:rt:a", "{not json");
    store.set("wml-draft:rt:a", "what was typed");
    const D = await start();
    assert.equal(D.draftOf("rt:a"), "what was typed");
    assert.equal(store.has("wml-sending:rt:a"), false);
});

test("keys that are not the app's drafts are left alone", async () => {
    store.set("wml-theme", "dark");
    store.set("other:wml-draft:x", "not ours");
    const D = await start();
    assert.equal(D.draftOf("x"), "");
    assert.equal(store.get("wml-theme"), "dark");
    assert.equal(store.get("other:wml-draft:x"), "not ours");
});
