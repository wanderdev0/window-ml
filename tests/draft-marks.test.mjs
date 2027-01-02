// draft-marks.test.mjs — the session list's pencil mark (docs/spec/DRAFTS.md, G1): which keys hold a draft, on the
// page's store (src/sidebar/drafts.ts) and the phone's (mobile/src/drafts.ts), and that the mark flips on each event of
// the spec's "What loses a draft" table, and on nothing else. Each "reload" or "app start" is a fresh import of the
// module (its memory empty) over the same storage.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";

// --- the page's storage: localStorage with keys(), the window's "storage" event, IndexedDB ---

const ls = new Map();
globalThis.localStorage = {
    getItem: (k) => (ls.has(k) ? ls.get(k) : null),
    setItem: (k, v) => ls.set(k, String(v)),
    removeItem: (k) => ls.delete(k),
    key: (i) => [...ls.keys()][i] ?? null,
    get length() { return ls.size; },
};
const storageHandlers = [];
globalThis.addEventListener = (type, fn) => { if (type === "storage") storageHandlers.push(fn); };
const fake = createRequire(import.meta.url)("fake-indexeddb");

let n = 0;
/** A page load: a fresh copy of the web store, over the same localStorage and IndexedDB. */
async function page() {
    storageHandlers.length = 0;
    const D = await import(`../src/sidebar/drafts.ts?load=${++n}`);
    await D.draftsSettled();
    return D;
}
const IMG = "data:image/png;base64,AAAA";
const FILE = { name: "notes.txt", type: "text/plain", text: "hello" };
/** Count the change calls `D` makes from now on. */
const counter = (D) => { const c = { n: 0 }; D.onDraftsChanged(() => c.n++); return c; };

beforeEach(() => { ls.clear(); globalThis.indexedDB = new fake.IDBFactory(); });

// --- the page's store: what marks a key ---

test("page: typing marks the key once, blank text does not, clearing the box unmarks it", async () => {
    const D = await page();
    const c = counter(D);
    assert.equal(D.draftKeys().has("rt:a"), false);
    D.saveDraft("rt:a", "   \n ");
    assert.equal(D.draftKeys().has("rt:a"), false, "whitespace is not a draft");
    D.saveDraft("rt:a", "h");
    D.saveDraft("rt:a", "he");
    D.saveDraft("rt:a", "hello");
    assert.equal(D.draftKeys().has("rt:a"), true);
    assert.equal(c.n, 1, "one flip, not one call per keystroke");
    D.saveDraft("rt:a", "");
    assert.equal(D.draftKeys().has("rt:a"), false);
    assert.equal(c.n, 2);
});

test("page: the set is the same object until a mark flips, so a reader can compare by identity", async () => {
    const D = await page();
    const before = D.draftKeys();
    D.saveDraft("rt:a", "x");
    const on = D.draftKeys();
    assert.notEqual(on, before);
    D.saveDraft("rt:a", "xy");
    assert.equal(D.draftKeys(), on, "still marked: same set");
});

test("page: an image alone, or a file alone, marks the key; removing it unmarks it", async () => {
    const D = await page();
    D.saveDraftImages("rt:i", [IMG]);
    D.saveDraftFiles("rt:f", [FILE]);
    assert.deepEqual([...D.draftKeys()].sort(), ["rt:f", "rt:i"]);
    D.saveDraftImages("rt:i", []);
    D.saveDraftFiles("rt:f", []);
    assert.equal(D.draftKeys().size, 0);
});

test("page: a held send keeps the mark while in flight; an ok answer clears it, a failed one keeps it", async () => {
    const D = await page();
    D.saveDraft("rt:a", "go");
    let inFlight;
    const ok = await D.sendHeld("rt:a", "go", [], async () => { inFlight = D.draftKeys().has("rt:a"); return { ok: true }; });
    assert.equal(ok.ok, true);
    assert.equal(inFlight, true, "the box is empty but the send has no answer yet");
    assert.equal(D.draftKeys().has("rt:a"), false, "it arrived");
    await D.sendHeld("rt:a", "again", [], async () => ({ ok: false, error: "down" }));
    assert.equal(D.draftKeys().has("rt:a"), true, "the text is back in the box");
});

test("page: a send a dead page left unconfirmed marks its key at load, and still does once the box takes it back", async () => {
    ls.set("wml-sending:rt:a", JSON.stringify([{ id: "deadpage:1", text: "sent as the tab closed" }]));
    const D = await page();
    assert.equal(D.draftKeys().has("rt:a"), true);
    assert.equal(D.loadDraft("rt:a"), "sent as the tab closed");
    assert.equal(D.draftKeys().has("rt:a"), true);
    // An image-only send: the box takes back no text, only the images, and the key stays marked through it.
    const A = await page();
    void A.sendHeld("rt:i", "", [IMG], () => new Promise(() => {}));
    await A.draftsSettled();
    const E = await page();
    assert.equal(E.draftKeys().has("rt:i"), true, "the dead send is marked at load");
    assert.equal(E.loadDraft("rt:i"), "");
    assert.deepEqual(E.loadDraftImages("rt:i"), [IMG], "its image is back in the box");
    assert.equal(E.draftKeys().has("rt:i"), true, "and the key is still marked once the box holds it");
});

test("page: images restored from IndexedDB after a reload mark their key, and the listener hears it", async () => {
    const A = await page();
    A.saveDraftImages("rt:i", [IMG]);
    await A.draftsSettled();
    const D = await import(`../src/sidebar/drafts.ts?load=${++n}`);
    const marked = D.draftKeys().has("rt:i");
    const c = counter(D);
    await D.draftsSettled();
    assert.equal(marked, false, "before the read lands, memory has nothing");
    assert.equal(D.draftKeys().has("rt:i"), true);
    assert.equal(c.n, 1);
});

/** Every record id in the page store's IndexedDB. */
async function idbIds() {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("ml-drafts", 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const all = await new Promise((res, rej) => { const r = db.transaction("images").objectStore("images").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    db.close();
    return all.map((r) => `${r.id} (${r.key})`).sort();
}

test("page: forgetDraft (a deleted session) drops text, images, files and held sends, and unmarks the key", async () => {
    // A page died while sending an image and a file for rt:a: their held records wait in IndexedDB for the box.
    const A = await page();
    void A.sendHeld("rt:a", "held with an image", [IMG], () => new Promise(() => {}), [FILE]);
    await A.draftsSettled();
    const D = await page();
    D.saveDraft("rt:a", "typed");
    D.saveDraftImages("rt:a", [IMG]);
    D.saveDraftFiles("rt:a", [FILE]);
    ls.set("wml-sending:rt:a", JSON.stringify([...JSON.parse(ls.get("wml-sending:rt:a")), { id: "deadpage:2", text: "held" }]));
    D.saveDraft("rt:b", "another session");
    D.saveDraftImages("rt:b", [IMG]);
    assert.equal(D.draftKeys().has("rt:a"), true);
    const c = counter(D);
    D.forgetDraft("rt:a");
    assert.equal(D.draftKeys().has("rt:a"), false);
    assert.equal(c.n, 1);
    assert.deepEqual([...ls.keys()], ["wml-draft:rt:b"], "nothing of rt:a is left in localStorage");
    assert.equal(D.loadDraft("rt:a"), "");
    assert.deepEqual(D.loadDraftImages("rt:a"), []);
    assert.deepEqual(D.loadDraftFiles("rt:a"), []);
    await D.draftsSettled();
    const E = await page();
    assert.deepEqual(E.loadDraftImages("rt:a"), [], "nor in IndexedDB");
    assert.deepEqual([...E.draftKeys()], ["rt:b"]);
    const ids = await idbIds();
    assert.equal(ids.length, 1, `IndexedDB holds only rt:b's image: ${ids.join(", ")}`);
    assert.match(ids[0], /\(rt:b\)$/, "the dead send's held image and file records are gone too");
});

test("page: another tab's write marks or unmarks the key here (the window's storage event)", async () => {
    const D = await page();
    D.draftKeys();
    const c = counter(D);
    ls.set("wml-draft:rt:t", JSON.stringify("typed in the other tab"));
    for (const h of storageHandlers) h({ key: "wml-draft:rt:t" });
    assert.equal(D.draftKeys().has("rt:t"), true);
    ls.delete("wml-draft:rt:t");
    for (const h of storageHandlers) h({ key: "wml-draft:rt:t" });
    assert.equal(D.draftKeys().has("rt:t"), false);
    for (const h of storageHandlers) h({ key: "some-other-key" });
    assert.equal(c.n, 2, "a key that is not a draft's changes nothing");
});

test("page: another tab clearing all storage (an event with a null key) unmarks every text draft and keeps one held in memory", async () => {
    const D = await page();
    D.saveDraft("rt:a", "one");
    D.saveDraft("rt:b", "two");
    D.saveDraftImages("rt:pic", [IMG]);
    assert.deepEqual([...D.draftKeys()].sort(), ["rt:a", "rt:b", "rt:pic"]);
    const c = counter(D);
    ls.clear();
    for (const h of storageHandlers) h({ key: null });
    assert.deepEqual([...D.draftKeys()], ["rt:pic"], "the image is this page's own, so its mark stays");
    assert.equal(c.n, 1, "the list is told once");
});

test("page: the new-session page's draft is the key `start`", async () => {
    const D = await page();
    D.saveDraft("start", "a task");
    assert.deepEqual([...D.draftKeys()], ["start"]);
});

// --- the phone's store ---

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
/** An app start: a fresh copy of the phone's store, storage as the last run left it. */
async function start() {
    const D = await import(`../mobile/src/drafts.ts?start=${++starts}`);
    await D.loadDrafts();
    return D;
}
const settle = () => new Promise((r) => setImmediate(r));

test("phone: typing marks the key once, blank text does not, clearing unmarks it", async () => {
    store.clear(); globalThis.__mobileDraftsHook = undefined;
    const D = await start();
    const c = counter(D);
    D.saveDraft("rt:a", "  ");
    assert.equal(D.draftKeys().has("rt:a"), false);
    D.saveDraft("rt:a", "h");
    D.saveDraft("rt:a", "hi");
    assert.equal(D.draftKeys().has("rt:a"), true);
    D.saveDraft("rt:a", "");
    assert.equal(D.draftKeys().has("rt:a"), false);
    assert.equal(c.n, 2);
});

test("phone: a held send keeps the mark while in flight; ok clears it, a failure keeps it", async () => {
    store.clear(); globalThis.__mobileDraftsHook = undefined;
    const D = await start();
    D.saveDraft("rt:a", "go");
    let inFlight;
    await D.sendHeld("rt:a", "go", async () => { inFlight = D.draftKeys().has("rt:a"); return { ok: true }; });
    assert.equal(inFlight, true);
    assert.equal(D.draftKeys().has("rt:a"), false);
    D.saveDraft("rt:a", "again");
    await D.sendHeld("rt:a", "again", async () => ({ ok: false, error: "down" }));
    assert.equal(D.draftKeys().has("rt:a"), true);
    // An image-only send (layer.tsx sends "" with the images): the box is already empty, so the held send is the mark.
    D.saveDraft("rt:a", "");
    let imageOnly;
    await D.sendHeld("rt:i", "", async () => { imageOnly = D.draftKeys().has("rt:i"); return { ok: true }; });
    assert.equal(imageOnly, true, "marked while the image-only send has no answer");
    assert.equal(D.draftKeys().has("rt:i"), false);
});

test("phone: the set is the same object until a mark flips (useSyncExternalStore needs a stable snapshot)", async () => {
    store.clear(); globalThis.__mobileDraftsHook = undefined;
    const D = await start();
    const before = D.draftKeys();
    assert.equal(D.draftKeys(), before, "no change: same set");
    D.saveDraft("rt:a", "x");
    const on = D.draftKeys();
    assert.notEqual(on, before);
    D.saveDraft("rt:a", "xy");
    assert.equal(D.draftKeys(), on, "still marked: same set");
});

test("phone: after a crash, a draft and a send the last run left unconfirmed are both marked at start", async () => {
    store.clear(); globalThis.__mobileDraftsHook = undefined;
    store.set("wml-draft:rt:a", "typed before the crash");
    store.set("wml-sending:rt:b", JSON.stringify([{ id: "1-1", text: "sent as it died" }]));
    const D = await start();
    assert.deepEqual([...D.draftKeys()].sort(), ["rt:a", "rt:b"]);
});

test("phone: a failed startup read marks nothing and throws nothing", async () => {
    store.clear();
    store.set("wml-draft:rt:a", "unreachable");
    globalThis.__mobileDraftsHook = async (op) => { if (op === "getAllKeys") throw new Error("disk"); };
    const D = await start();
    globalThis.__mobileDraftsHook = undefined;
    assert.equal(D.draftKeys().size, 0);
    D.saveDraft("rt:b", "still works in memory");
    assert.equal(D.draftKeys().has("rt:b"), true);
});

test("phone: forgetDraft (a deleted session) drops the text and held sends from memory and storage, and unmarks", async () => {
    store.clear(); globalThis.__mobileDraftsHook = undefined;
    store.set("wml-draft:rt:a", "typed");
    const D = await start();
    // A send still in flight when the session is deleted (a crash-left one is folded into the draft at start instead):
    // its held record is in storage until forgetDraft drops it.
    let sending;
    const called = new Promise((r) => { sending = r; });
    void D.sendHeld("rt:a", "sent as the session was deleted", () => { sending(); return new Promise(() => {}); });
    await called;
    assert.ok(store.has("wml-sending:rt:a"), "the held send is in storage");
    D.saveDraft("rt:b", "kept");
    const c = counter(D);
    D.forgetDraft("rt:a");
    await D.draftsSettled();
    await settle();
    assert.equal(D.draftKeys().has("rt:a"), false);
    assert.equal(c.n, 1);
    assert.equal(D.draftOf("rt:a"), "");
    assert.deepEqual([...store.keys()], ["wml-draft:rt:b"]);
});
