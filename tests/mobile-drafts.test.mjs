// mobile-drafts.test.mjs — the phone app's drafts (mobile/src/drafts.ts): what was typed survives a failed send, and a
// send still unconfirmed when the app died comes back on the next start, in front of anything typed since; and a storage
// that fails or answers out of order never blanks the app, loses a later save, or loses a send's text (docs/spec/DRAFTS.md).
// AsyncStorage is a Map behind a resolve hook (the package lives only in mobile/node_modules); each "app start" imports
// a FRESH copy of the module, so its in-memory maps are empty, as after a crash, while storage keeps what was written.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { loadEach } from "../mobile/src/start-loads.ts";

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

beforeEach(() => { store.clear(); globalThis.__mobileDraftsHook = undefined; });

/** Wait until `cond()` holds, a turn of the event loop at a time (at most 2 s, then fail the row). */
async function waitFor(cond) {
    for (const end = Date.now() + 2000; !cond();) {
        if (Date.now() > end) throw new Error("waitFor: the condition never held");
        await new Promise((r) => setTimeout(r, 1));
    }
}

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

// --- a storage failure never blanks the app (G3) ---

/** Count the storage calls made from now on, and fail the ones `fails(op, key)` names. */
function faults(fails = () => false) {
    const calls = [];
    globalThis.__mobileDraftsHook = async (op, key) => {
        calls.push(op);
        if (fails(op, key)) throw new Error(`disk says no to ${op}`);
    };
    return calls;
}

for (const failing of ["getAllKeys", "multiGet"]) {
    test(`a start whose ${failing} throws is memory-only for the run: the reason is set and later saves make no storage calls`, async () => {
        store.set("wml-draft:rt:a", "on disk");
        const calls = faults((op) => op === failing);
        const D = await start();
        assert.match(D.draftsNotSaved(), /disk says no/);
        const before = calls.length;
        D.saveDraft("rt:a", "typed");
        D.saveDraft("rt:b", "");
        await D.sendHeld("rt:a", "typed", async () => ({ ok: true }));
        await D.draftsSettled();
        assert.equal(calls.length, before, "no AsyncStorage call after the failed read");
        assert.equal(D.draftOf("rt:a"), "", "the app still works in memory: the send emptied the box");
        assert.equal(store.get("wml-draft:rt:a"), "on disk", "storage was not touched");
    });
}

test("a failing setItem or removeItem leaves no unhandled rejection, sets the reason, and the next save still lands", async () => {
    const stray = [];
    const onStray = (e) => stray.push(e);
    process.on("unhandledRejection", onStray);
    try {
        const D = await start();
        assert.equal(D.draftsNotSaved(), null);
        let broken = true;
        faults((op) => broken && (op === "setItem" || op === "removeItem"));
        D.saveDraft("rt:a", "lost write");
        D.saveDraft("rt:b", "");
        await D.draftsSettled();
        await settle();
        assert.match(D.draftsNotSaved(), /disk says no to (setItem|removeItem)/);
        broken = false;
        D.saveDraft("rt:a", "kept");
        await D.draftsSettled();
        assert.equal(store.get("wml-draft:rt:a"), "kept", "a failed write does not break the queue");
        assert.deepEqual(stray, []);
    } finally { process.off("unhandledRejection", onStray); }
});

test("a write rejected with a value that cannot be made a string does not jam the key: the next write lands, nothing is unhandled", async () => {
    const stray = [];
    const onStray = (e) => stray.push(e);
    process.on("unhandledRejection", onStray);
    try {
        const D = await start();
        let sets = 0;
        // `String(Object.create(null))` throws: no toString, no Symbol.toPrimitive.
        globalThis.__mobileDraftsHook = async (op) => { if (op === "setItem" && sets++ === 0) throw Object.create(null); };
        D.saveDraft("rt:a", "one");
        D.saveDraft("rt:a", "two");
        await D.draftsSettled().catch(() => {});
        await settle(); await settle();
        assert.equal(store.get("wml-draft:rt:a"), "two", "the write queued behind the bad one still ran");
        assert.equal(D.draftsNotSaved(), "storage error");
        D.saveDraft("rt:a", "three");
        await D.draftsSettled();
        assert.equal(store.get("wml-draft:rt:a"), "three");
        assert.deepEqual(stray, []);
    } finally { process.off("unhandledRejection", onStray); }
});

test("a change to the reason is announced to a listener, which can unsubscribe", async () => {
    const D = await start();
    let n = 0;
    const off = D.onDraftsNotSaved(() => n++);
    faults((op) => op === "setItem");
    D.saveDraft("rt:a", "x");
    await D.draftsSettled();
    assert.equal(n, 1);
    off();
    D.saveDraft("rt:a", "y");
    await D.draftsSettled();
    assert.equal(n, 1);
});

test("the reason is cut to one line of 240 characters then an ellipsis, and markup stays literal text", async () => {
    const { clampReason } = await import("../mobile/src/drafts.ts?clamp");
    assert.equal(clampReason("short"), "short");
    assert.equal(clampReason("x".repeat(240)), "x".repeat(240), "exactly 240 is kept whole");
    assert.equal(clampReason("x".repeat(241)), "x".repeat(240) + "…");
    assert.equal(clampReason("line one\n  line two\r\n\tthree"), "line one line two three");
    const markup = '<b onclick="x()">bold</b> [link](http://evil) **not bold**';
    assert.equal(clampReason(markup), markup, "no escaping and no rendering: the caller draws it as a text node");
    assert.equal(Array.from(clampReason("😀".repeat(300))).length, 241, "counted in characters, not UTF-16 halves");
});

test("startup loads that fail are each caught: the rest still run and the start is not blocked", async () => {
    const seen = [];
    const out = await loadEach([
        async () => { throw new Error("drafts unreadable"); },
        async () => "light",
        () => { throw new Error("threw before returning a promise"); },
    ], (e, i) => seen.push([i, e.message]));
    assert.deepEqual(out, [undefined, "light", undefined]);
    assert.deepEqual(seen.sort(), [[0, "drafts unreadable"], [2, "threw before returning a promise"]]);
});

// --- writes in order (G4) ---

test("a slow setItem finishing after a later removeItem does not bring the draft back: storage ends as the last save", async () => {
    const D = await start();
    // Only the FIRST setItem is slow, and the assertion waits until it has landed if it ran: without the
    // queue the removeItem lands first and the stale setItem lands after it, bringing the draft back.
    let sets = 0, landed = 0;
    globalThis.__mobileDraftsHook = async (op) => { if (op === "setItem" && sets++ === 0) { await new Promise((r) => setTimeout(r, 40)); landed++; } };
    D.saveDraft("rt:a", "typed");
    await waitFor(() => sets === 1); // the setItem is in flight when the box is emptied
    D.saveDraft("rt:a", "");
    await D.draftsSettled("rt:a");
    await waitFor(() => landed === 1);
    await new Promise((r) => setImmediate(r));
    assert.equal(store.has("wml-draft:rt:a"), false);
    assert.equal(D.draftOf("rt:a"), "");
});

test("two saves with the first slower: the last text wins in storage", async () => {
    const D = await start();
    // A call counter makes only the first setItem slow; the assertion waits until it has landed (see the row above).
    let sets = 0, landed = 0;
    globalThis.__mobileDraftsHook = async (op) => { if (op === "setItem" && sets++ === 0) { await new Promise((r) => setTimeout(r, 40)); landed++; } };
    D.saveDraft("rt:a", "first");
    await waitFor(() => sets === 1); // the first setItem is in flight when the second save is made
    D.saveDraft("rt:a", "second");
    await D.draftsSettled();
    await waitFor(() => landed === 1);
    await new Promise((r) => setImmediate(r));
    assert.equal(store.get("wml-draft:rt:a"), "second");
});

test("keys do not wait on each other: a slow write for one session does not hold another's", async () => {
    const D = await start();
    globalThis.__mobileDraftsHook = async (op, k) => { if (op === "setItem" && k === "wml-draft:rt:slow") await new Promise((r) => setTimeout(r, 60)); };
    D.saveDraft("rt:slow", "s");
    D.saveDraft("rt:fast", "f");
    await D.draftsSettled("rt:fast");
    assert.equal(store.get("wml-draft:rt:fast"), "f");
    assert.equal(store.has("wml-draft:rt:slow"), false, "still in flight");
    await D.draftsSettled();
    assert.equal(store.get("wml-draft:rt:slow"), "s");
});

// --- held before emptied (G5) ---

test("the box is emptied only after the held record is written", async () => {
    const D = await start();
    D.saveDraft("rt:a", "hello");
    let boxAtWrite;
    globalThis.__mobileDraftsHook = async (op, k) => {
        if (op === "setItem" && k === "wml-sending:rt:a") { await new Promise((r) => setTimeout(r, 20)); boxAtWrite = D.draftOf("rt:a"); }
    };
    let heard = 0;
    const off = D.onDraftRestored(() => heard++);
    await D.sendHeld("rt:a", "hello", async () => {
        assert.equal(D.draftOf("rt:a"), "", "emptied by the time the send is made");
        assert.ok(store.has("wml-sending:rt:a"), "held in storage first");
        return { ok: true };
    });
    off();
    assert.equal(boxAtWrite, "hello", "still full while the held write was in flight");
    assert.equal(heard, 1, "the composer is told to redraw the emptied box");
});

test("a held write that fails still sends, and the box keeps the text until the answer, then empties on success", async () => {
    const D = await start();
    D.saveDraft("rt:a", "hello");
    faults((op, k) => op === "setItem" && k === "wml-sending:rt:a");
    let sent = 0;
    const r = await D.sendHeld("rt:a", "hello", async () => {
        sent++;
        assert.equal(D.draftOf("rt:a"), "hello", "the box keeps the text while the send is out");
        return { ok: true };
    });
    assert.deepEqual(r, { ok: true });
    assert.equal(sent, 1);
    assert.equal(D.draftOf("rt:a"), "", "answered ok: the box lets it go");
    assert.match(D.draftsNotSaved(), /disk says no/);
});

test("a held write that fails and then a refused send: the box keeps its text once, not twice", async () => {
    const D = await start();
    D.saveDraft("rt:a", "hello");
    faults((op, k) => op === "setItem" && k === "wml-sending:rt:a");
    const r = await D.sendHeld("rt:a", "hello", async () => ({ ok: false, error: "network down" }));
    assert.equal(r.ok, false);
    assert.equal(D.draftOf("rt:a"), "hello");
});

test("a box edited while the held write was in flight is not emptied, and a refusal puts the sent text in front", async () => {
    const D = await start();
    D.saveDraft("rt:a", "hello");
    globalThis.__mobileDraftsHook = async (op, k) => {
        if (op === "setItem" && k === "wml-sending:rt:a") D.saveDraft("rt:a", "hello, and more");
    };
    const r = await D.sendHeld("rt:a", "hello", async () => {
        assert.equal(D.draftOf("rt:a"), "hello, and more", "the person's edit survives");
        return { ok: false, error: "refused" };
    });
    assert.equal(r.ok, false);
    assert.equal(D.draftOf("rt:a"), "hello\n\nhello, and more");
});

test("onHeld is called once when the held write has settled, before the send", async () => {
    const D = await start();
    const order = [];
    await D.sendHeld("rt:a", "x", async () => { order.push("send"); return { ok: true }; }, () => order.push("held"));
    assert.deepEqual(order, ["held", "send"]);
});

test("a second press is refused from drafts.ts state, so a remounted composer cannot send the box's text twice", async () => {
    // The composer asks `sendInFlightFromBox(key, text)` before sending. It lives in this module, not in a component
    // ref, so leaving the session and coming back (a remount) while a send is in flight does not reset it.
    const D = await start();
    D.saveDraft("rt:a", "hello");
    let failHeld = true, release;
    globalThis.__mobileDraftsHook = async (op, k) => { if (op === "setItem" && k === "wml-sending:rt:a" && failHeld) throw new Error("disk says no"); };
    const answer = new Promise((r) => { release = r; });
    const p = D.sendHeld("rt:a", "hello", () => answer);
    assert.equal(D.sendInFlightFromBox("rt:a", "hello"), true, "taken from the press on, while the held write runs");
    await settle(); await settle();
    assert.equal(D.draftOf("rt:a"), "hello", "the held write failed, so the box kept the text");
    assert.equal(D.sendInFlightFromBox("rt:a", "hello"), true, "and the same text cannot be sent again until the answer");
    assert.equal(D.sendInFlightFromBox("rt:a", " hello \n"), true, "the composer asks with the box's raw text, the held entry is trimmed: still refused");
    assert.equal(D.sendInFlightFromBox("rt:a", "other"), false, "other text can");
    assert.equal(D.sendInFlightFromBox("rt:b", "hello"), false, "another session can");
    release({ ok: true });
    await p;
    assert.equal(D.sendInFlightFromBox("rt:a", "hello"), false, "free once answered");
    // A held write that lands empties the box: the same words typed again are a new message, and may be sent.
    failHeld = false;
    D.saveDraft("rt:a", "again");
    let release2;
    const p2 = D.sendHeld("rt:a", "again", () => new Promise((r) => { release2 = r; }));
    await D.draftsSettled("rt:a"); await settle();
    assert.equal(D.draftOf("rt:a"), "", "emptied");
    assert.equal(D.sendInFlightFromBox("rt:a", "again"), false, "the box no longer holds it, so a new press is a new message");
    release2({ ok: true });
    await p2;
});

test("an image-only send never blocks the next image-only send: the box's empty text is never taken as in flight", async () => {
    // A photo sent with no words calls sendHeld(key, ""). The attachments were already taken from the box (att.take()),
    // so the same images cannot go twice; refusing "" would silently drop a second photo sent during a long answer.
    const D = await start();
    let release;
    const p = D.sendHeld("rt:a", "", () => new Promise((r) => { release = r; }));
    assert.equal(D.sendInFlightFromBox("rt:a", ""), false, "while the held write runs");
    await D.draftsSettled("rt:a"); await settle();
    assert.equal(D.sendInFlightFromBox("rt:a", ""), false, "after the held write landed, the answer still pending");
    assert.equal(D.sendInFlightFromBox("rt:a", "  "), false, "whitespace is empty too");
    release({ ok: true });
    await p;
});

test("a reason listener that throws does not jam the key or raise an unhandled rejection: the next save still lands", async () => {
    const stray = [];
    const onStray = (e) => stray.push(e);
    process.on("unhandledRejection", onStray);
    try {
        const D = await start();
        const off = D.onDraftsNotSaved(() => { throw new Error("listener broke"); });
        let broken = true;
        faults((op) => broken && op === "setItem");
        D.saveDraft("rt:a", "lost write");
        await D.draftsSettled("rt:a");
        await settle(); await settle();
        assert.match(D.draftsNotSaved(), /disk says no to setItem/);
        broken = false;
        D.saveDraft("rt:a", "kept");
        await D.draftsSettled("rt:a");
        assert.equal(store.get("wml-draft:rt:a"), "kept");
        await settle(); await settle();
        assert.deepEqual(stray, []);
        off();
    } finally { process.off("unhandledRejection", onStray); }
});

// --- upgrade ---

test("a held send written by the old code (a JSON array of {id, text}) still comes back on start, in front of the draft", async () => {
    store.set("wml-sending:rt:a", JSON.stringify([{ id: "1700000000000-1", text: "sent by build 1" }]));
    store.set("wml-draft:rt:a", "typed since");
    const D = await start();
    assert.equal(D.draftOf("rt:a"), "sent by build 1\n\ntyped since");
    await D.draftsSettled();
    assert.equal(store.get("wml-draft:rt:a"), "sent by build 1\n\ntyped since");
    assert.equal(store.has("wml-sending:rt:a"), false);
});

test("a held record that is valid JSON but not a list (a string) is dropped on start, and the start goes on", async () => {
    store.set("wml-draft:rt:a", "typed before");
    store.set("wml-sending:rt:a", JSON.stringify("just a string"));
    store.set("wml-draft:rt:b", "other session");
    const D = await start();
    await D.draftsSettled();
    assert.equal(D.draftOf("rt:a"), "typed before", "nothing is made up from the bad record");
    assert.equal(D.draftOf("rt:b"), "other session", "the rest of the start still ran");
    assert.equal(store.has("wml-sending:rt:a"), false, "the unreadable record is not kept to fail again");
    assert.equal(D.draftsNotSaved(), null);
});

test("a held send whose restore cannot be written stays in storage for the next start", async () => {
    store.set("wml-sending:rt:a", JSON.stringify([{ id: "1", text: "keep me" }]));
    faults((op, k) => op === "setItem" && k === "wml-draft:rt:a");
    const D = await start();
    await D.draftsSettled();
    assert.equal(D.draftOf("rt:a"), "keep me", "in memory for this run");
    assert.ok(store.has("wml-sending:rt:a"), "the record is not dropped until its text is a saved draft");
});
