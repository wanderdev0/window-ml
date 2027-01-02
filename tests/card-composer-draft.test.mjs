// card-composer-draft.test.mjs — the HUD composer's draft (src/sidebar/card/card-composer.tsx, drafts.ts): kept per page under
// a key the WORKER answers every time (`services().draftKey`), never while privacy mode covers the tab, and never under a
// key the box was not loaded under. What the worker answers is tests/redteam-hud-draft-key.test.mjs.
//
// MUTATION PER ROW (notes, not committed changes — apply one, watch its row go red, revert):
//   covered  in `underKey`, `k !== loaded.current ||` removed → the covered and navigation rows go red (a write under null/k2 is skipped only by `!k`).
//   covered  `ask()` memoised (`const k0 = ...` once, reused) → the covered row goes red: the answer is no longer asked afresh.
//   upgrade  the initial `ask().then` read from `loadDraft(<session key>)` → the upgrade row goes red (the box opens with another box's text).
//   held     `sendHeld(keep, ...)` dropped → the accepted/refused rows go red (nothing is held, nothing comes back).
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);
const fake = require_("fake-indexeddb");

let h, render, win, doc, C, S, services, ext, drafts;
const store = new Map();
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window; doc = win.document;
    globalThis.window = win; globalThis.document = doc; globalThis.Node = win.Node; globalThis.FileReader = win.FileReader;
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
    globalThis.localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        key: (i) => [...store.keys()][i] ?? null,
        get length() { return store.size; },
    };
    globalThis.indexedDB = new fake.IDBFactory();
    globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };
    ({ h, render } = require_("preact"));
    services = await import("../src/sidebar/services.ts");
    ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
    drafts = await import("../src/sidebar/drafts.ts");
    S = await import("../src/sidebar/card/card-state.ts");
    C = await import("../src/sidebar/card/card-composer.tsx");
});
after(() => services.installServices(ext));

const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
/** Wait for `cond` (the expected value, or a counted read attempt), yielding timer turns; throws after `max` turns. */
async function waitFor(cond, what, max = 4000) {
    for (let i = 0; i < max; i++) {
        if (cond()) { await new Promise((r) => setTimeout(r, 0)); if (cond()) return; }
        await new Promise((r) => setTimeout(r, 0));
    }
    throw new Error(`waitFor timed out: ${what}`);
}
const root = () => doc.getElementById("root");
const box = () => root().querySelector("textarea");
const K = "a".repeat(64), K2 = "b".repeat(64);
const NEW = (k) => `hud:new:${k}`;
const draftOf = (key) => (store.has(`wml-draft:${key}`) ? JSON.parse(store.get(`wml-draft:${key}`)) : null);
const hudKeys = () => [...store.keys()].filter((k) => k.includes("hud:")).sort();

/** What the worker answers, as the test sets it; every ask is counted. */
let answer, asked, posts, onPost;
const draftKey = async () => { asked++; if (answer instanceof Error) throw answer; return answer; };
/** The composer as the HUD draws it: open while `composerOpen` says so, over a services table whose `draftKey` is the test's. */
function Host() { return S.composerOpen.value ? h(C.ComposerCard, {}) : null; }
const open = async () => { S.composerTarget.value = { mode: "new" }; S.composerOpen.value = true; await tick(); };
const close = async () => { S.composerOpen.value = false; await tick(); };
const type = async (v) => { const ta = box(); ta.value = v; ta.dispatchEvent(new win.Event("input", { bubbles: true })); await tick(); };
const send = async () => { [...root().querySelectorAll("button")].find((b) => b.textContent === "Send").click(); await tick(); };
const onMsg = (e) => { if (e.data?.__mlSidebarApp) posts.push(e.data); };
/** Every record in the `ml-drafts` IndexedDB, as [store, key] pairs; none when it was never opened. */
async function idbRecords() {
    await drafts.draftsSettled();
    const dbs = await globalThis.indexedDB.databases();
    if (!dbs.some((d) => d.name === "ml-drafts")) return [];
    const db = await new Promise((res, rej) => { const r = globalThis.indexedDB.open("ml-drafts"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const out = [];
    for (const name of [...db.objectStoreNames]) {
        const keys = await new Promise((res) => { const r = db.transaction(name).objectStore(name).getAllKeys(); r.onsuccess = () => res(r.result); });
        for (const k of keys) out.push([name, String(k)]);
    }
    db.close();
    return out;
}

beforeEach(async () => {
    render(null, root());
    S.composerOpen.value = false; S.composerDraft.value = null; S.composerStarting.value = 0; S.composerElement.value = null;
    S.composerModel.value = "m1";
    store.clear();
    globalThis.indexedDB = new fake.IDBFactory();
    answer = K; asked = 0; posts = []; onPost = onMsg;
    services.installServices({ ...ext, draftKey });
    win.addEventListener("message", onMsg);
    render(h(Host, {}), root());
    await tick();
});
const afterEachClean = () => win.removeEventListener("message", onMsg);
import { afterEach } from "node:test";
afterEach(afterEachClean);

// --- the key is asked again at every save, and a box writes only under the key it was loaded under ---

test("covered after typing saves nothing: no new draft value and no ml-drafts record", async () => {
    await open();
    await type("before the cover");
    await waitFor(() => draftOf(NEW(K)) != null, "positive control: saved while uncovered");
    assert.equal(draftOf(NEW(K)), "before the cover", "positive control: saved while uncovered");
    assert.deepEqual([...store.keys()], [`wml-draft:${NEW(K)}`], "typing wrote a key beside the draft's (the fixture starts with an empty store)");
    const keys = hudKeys(), raw = store.get(`wml-draft:${NEW(K)}`);
    answer = null;
    let before = asked;
    await type("typed while covered");
    await waitFor(() => asked >= before + 1, "the first covered save attempted and refused");
    before = asked;
    await type("and more, after the cover");
    await waitFor(() => asked >= before + 1, "the second covered save attempted and refused");
    assert.deepEqual(hudKeys(), keys, "a key was added");
    assert.equal(store.get(`wml-draft:${NEW(K)}`), raw, "the draft was overwritten while covered");
    assert.ok(![...store.values()].some((v) => v.includes("covered")), "the covered text reached the store");
    assert.deepEqual(await idbRecords(), [], "an ml-drafts record was written");
    assert.ok(asked >= 4, `the key was not asked afresh at each save (${asked} asks)`);
});

test("a draft saved while uncovered is not loaded once covered, and the store is untouched", async () => {
    store.set(`wml-draft:${NEW(K)}`, JSON.stringify("the private text"));
    const before = [...store.entries()];
    answer = null;
    await open();
    await waitFor(() => asked >= 1, "the covered read attempted and refused");
    assert.equal(box().value, "", "a covered box showed the stored draft");
    await type("typed while covered");
    assert.deepEqual([...store.entries()], before, "the store changed under a covered box");
    assert.deepEqual(await idbRecords(), []);
    await close();
    answer = K;
    await open();
    await waitFor(() => box().value !== "", "positive control: the uncovered box stayed empty");
    assert.equal(box().value, "the private text", "positive control: uncovered again, it is read");
});

test("a navigation between typing and saving: the later typing is written under neither the old key nor the new one", async () => {
    await open();
    await type("on page one");
    await waitFor(() => draftOf(NEW(K)) != null, "positive control: saved on page one");
    assert.equal(draftOf(NEW(K)), "on page one");
    answer = K2;
    const before = asked;
    await type("typed after the page changed");
    await waitFor(() => asked >= before + 1, "the save under the new page's key attempted and refused");
    assert.equal(draftOf(NEW(K)), "on page one", "the old key's draft took text typed on another page");
    assert.equal(draftOf(NEW(K2)), null, "the new key took text from a box that was loaded under the old one");
    assert.deepEqual(hudKeys(), [`wml-draft:${NEW(K)}`]);
});

test("a box opened with no key, or a key that rejects, keeps and loads nothing, and the composer still sends", async () => {
    for (const a of [null, new Error("worker asleep")]) {
        store.clear(); posts.length = 0;
        store.set(`wml-draft:${NEW(K)}`, JSON.stringify("kept elsewhere"));
        const before = [...store.entries()];
        answer = a;
        const beforeOpen = asked;
        await open();
        await waitFor(() => asked >= beforeOpen + 1, "the keyless read attempted and refused");
        assert.equal(box().value, "", "loaded a draft with no key");
        await type("send me");
        assert.deepEqual([...store.entries()], before, `the store changed (answer ${a})`);
        answer = K;   // the key coming back later does not make this box a keeper: it never showed that draft
        await type("send me, still");
        assert.deepEqual([...store.entries()], before, "a box that opened with no key wrote once a key came");
        await send();
        await waitFor(() => posts.some((p) => p.__mlSidebarApp === "startRun"), `the run did not go (answer ${a})`);
        const run = posts.find((p) => p.__mlSidebarApp === "startRun");
        assert.equal(run?.task, "send me, still", `the run did not go (answer ${a})`);
        assert.deepEqual([...store.entries()], before, "a send with no key held something in the store");
        assert.deepEqual(await idbRecords(), []);
        S.startSurfaced(Date.now() + 1000);
        await close();
        render(null, root()); render(h(Host, {}), root());
    }
});

// --- a send after the key stopped holding: the sent text does not come back ---

test("a new task sent after the tab was covered, or navigated, empties what the box saved before, and holds nothing", async () => {
    for (const later of [null, K2]) {
        store.clear(); posts.length = 0;
        await open();
        await type("sent once");
        await waitFor(() => draftOf(NEW(K)) != null, "positive control: saved while the key held");
        assert.equal(draftOf(NEW(K)), "sent once", "positive control: saved while the key held");
        answer = later;
        await send();
        await waitFor(() => posts.some((p) => p.__mlSidebarApp === "startRun"), `the run did not go (answer ${later})`);
        assert.equal(posts.find((p) => p.__mlSidebarApp === "startRun")?.task, "sent once", `the run did not go (answer ${later})`);
        assert.equal(store.has(`wml-draft:${NEW(K)}`), false, `the old key's draft is still in the store, emptied or not (answer ${later})`);
        assert.ok(![...store.keys()].some((k) => k.startsWith("wml-sending:")), "a send was held under a key that no longer holds");
        assert.ok(![...store.values()].some((v) => v.includes("sent once")), "the sent text is still somewhere in the store");
        S.startSurfaced(Date.now() + 1000);
        await close();
        answer = K;
        const beforeOpen = asked;
        await open();
        await waitFor(() => asked >= beforeOpen + 1, "the reopen read attempted and refused");
        assert.equal(box().value, "", `the sent text came back on reopen (answer ${later})`);
        await close();
        render(null, root()); render(h(Host, {}), root());
    }
});

test("a follow-up sent after the tab was covered empties the run's kept draft", async () => {
    const RUN = "hud:run:h1";
    S.composerTarget.value = { mode: "append", hash: "h1" }; S.composerOpen.value = true; await tick();
    await type("follow up");
    await waitFor(() => draftOf(RUN) != null, "positive control: a follow-up is kept by the run's hash");
    assert.equal(draftOf(RUN), "follow up", "positive control: a follow-up is kept by the run's hash");
    answer = null;
    await send();
    await waitFor(() => posts.some((p) => p.__mlSidebarApp === "sessionSend"), "the follow-up did not go");
    assert.equal(posts.find((p) => p.__mlSidebarApp === "sessionSend")?.text, "follow up", "the follow-up did not go");
    assert.equal(store.has(`wml-draft:${RUN}`), false, "the run's draft is still in the store, emptied or not");
    assert.ok(![...store.values()].some((v) => v.includes("follow up")), "the sent text is still in the store");
});

// --- close and reopen, an accepted start, a refused start ---

test("close and reopen keeps the text under the same key", async () => {
    await open();
    await type("half a thought");
    await waitFor(() => draftOf(NEW(K)) != null, "positive control: the draft saved");
    await close();
    assert.equal(draftOf(NEW(K)), "half a thought");
    await open();
    await waitFor(() => box().value !== "", "the restored draft never appeared");
    assert.equal(box().value, "half a thought");
    answer = K2;
    await close();
    const beforeOpen = asked;
    await open();
    await waitFor(() => asked >= beforeOpen + 1, "the other page's read attempted and refused");
    assert.equal(box().value, "", "another page's box showed this page's draft");
});

test("an accepted start drops the held draft; the 10 s Starting bridge running out alone is not a failure", async () => {
    await open();
    await type("task accepted");
    await waitFor(() => draftOf(NEW(K)) != null, "positive control: the accepted task saved");
    const realSetTimeout = globalThis.setTimeout, held = [];
    globalThis.setTimeout = (fn, ms, ...rest) => (ms === 10000 ? (held.push(fn), 0) : realSetTimeout(fn, ms, ...rest));
    try { await send(); } finally { globalThis.setTimeout = realSetTimeout; }
    assert.equal(posts.filter((p) => p.__mlSidebarApp === "startRun").length, 1);
    assert.ok([...store.keys()].some((k) => k === `wml-sending:${NEW(K)}`), "the send is not held while it is in flight");
    assert.equal(held.length, 1, "the bridge timer is not the one of 10 s");
    held[0]();
    await tick();
    assert.equal(S.composerStarting.value, 0, "the bridge did not end");
    assert.ok(store.has(`wml-sending:${NEW(K)}`), "the bridge running out settled the send");
    assert.equal(draftOf(NEW(K)), null, "the bridge running out put the text back");
    S.startSurfaced(Date.now() + 1000);
    await tick();
    assert.ok(![...store.keys()].some((k) => k.includes("hud:")), `the held draft is still there: ${[...store.keys()]}`);
    const beforeOpen = asked;
    await open();
    await waitFor(() => asked >= beforeOpen + 1, "the reopen read attempted and refused");
    assert.equal(box().value, "", "an accepted send came back");
});

test("a refused start puts the text back once, in the box and in the store, with no duplicate", async () => {
    await open();
    await type("task refused");
    await send();
    assert.ok(store.has(`wml-sending:${NEW(K)}`), "positive control: held while in flight");
    assert.equal(S.composerOpen.value, false);
    const before = asked;
    S.startRefused("the page cannot host a run");
    await waitFor(() => box() && box().value !== "", "a refusal did not reopen the composer with the text");
    await waitFor(() => asked >= before + 2, "the reopened box asked for its key and saved the restored text");
    assert.equal(S.composerOpen.value, true, "a refusal did not reopen the composer");
    assert.equal(box().value, "task refused", "the text did not come back exactly once");
    assert.ok(root().textContent.includes("the page cannot host a run"), "the reason is not shown");
    await waitFor(() => draftOf(NEW(K)) === "task refused", "the store holds a duplicate or nothing");
    assert.equal(draftOf(NEW(K)), "task refused", "the store holds a duplicate or nothing");
    assert.equal(store.get(`wml-sending:${NEW(K)}`) ?? "[]", "[]", "the held record is still there after the refusal");
    await close();
    await open();
    await waitFor(() => box().value !== "", "the restored refusal text never appeared");
    assert.equal(box().value, "task refused", "after close and reopen the text doubled or was lost");
    // The same refusal again, with nothing in flight: nothing more comes back.
    S.startRefused("again");
    await tick();
    assert.equal(draftOf(NEW(K)), "task refused");
});

// --- pictures an older build stored in the card's draft ---

const PNG = "data:image/png;base64,iVBORw0KGgo=", PNG2 = "data:image/png;base64,iVBORw0KGgoAAAAB";
const SVG = `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`;
const DRAWN = "data:image/png;base64,iVBORw0KGgoDRAWN";

test("UPGRADE: the card's stored SVG is shown, sent and kept as a PNG, and a kept file stays beside a left-out picture", async () => {
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN;
    let release;
    globalThis.Image = class { naturalWidth = 4; naturalHeight = 3; set src(url) { if (url === SVG) release = () => this.onload(); else setTimeout(() => this.onerror(), 0); } };
    const thumbs = () => [...root().querySelectorAll(".cthumb img")].map((i) => i.getAttribute("src"));
    try {
        const BROKEN = `data:image/svg+xml;base64,${Buffer.from("<svg").toString("base64")}`;
        drafts.saveDraftImages(NEW(K), [PNG, SVG, BROKEN, PNG2]);
        drafts.saveDraftFiles(NEW(K), [{ name: "notes.txt", type: "text/plain", text: "a\n" }]);
        await open();
        await waitFor(() => release && root().querySelectorAll(".file-pill").length === 2, "one picture waiting, one left out");
        const asks = asked;
        await type("saved while it is drawn");
        await waitFor(() => asked > asks, "a save");
        await tick();
        assert.deepEqual(drafts.loadDraftImages(NEW(K)), [PNG, SVG, PNG2], "the picture still being drawn is kept as stored");
        release();
        await waitFor(() => thumbs().length === 3, "the drawn picture");
        // The draft is written in an effect, after the draw that shows the picture.
        await waitFor(() => drafts.loadDraftImages(NEW(K)).includes(DRAWN), "the drawn picture in the draft");
        assert.deepEqual(thumbs(), [PNG, DRAWN, PNG2]);
        assert.deepEqual(drafts.loadDraftImages(NEW(K)), [PNG, DRAWN, PNG2]);
        assert.deepEqual([...root().querySelectorAll(".file-pill .el-pill-txt")].map((e) => e.textContent.split(" · ")[0]), ["notes.txt", "A picture was left out: this browser cannot draw it."]);
        await send();
        await waitFor(() => posts.some((p) => p.__mlSidebarApp === "startRun"), "the run did not go");
        assert.deepEqual(posts.find((p) => p.__mlSidebarApp === "startRun").images, [PNG, DRAWN, PNG2]);
        S.startSurfaced(Date.now() + 1000);
    } finally {
        Object.assign(proto, { getContext, toDataURL });
        globalThis.Image = Real;
    }
});

test("a picture left out before the card has its draft key does not keep the kept file out of the box", async () => {
    const Real = globalThis.Image;
    globalThis.Image = class { set src(_url) { setTimeout(() => this.onerror(), 0); } };
    try {
        drafts.saveDraftFiles(NEW(K), [{ name: "notes.txt", type: "text/plain", text: "a\n" }]);
        let give;
        services.installServices({ ...ext, draftKey: () => new Promise((res) => { give ??= []; give.push(res); }) });
        await open();
        const input = root().querySelector('input[type="file"]');
        Object.defineProperty(input, "files", { configurable: true, value: [new win.File(["<svg"], "no.svg", { type: "image/svg+xml" })] });
        input.dispatchEvent(new win.Event("change", { bubbles: true }));
        const pills = () => [...root().querySelectorAll(".file-pill .el-pill-txt")].map((e) => e.textContent.split(" · ")[0]);
        await waitFor(() => pills().length === 1, "the refusal");
        services.installServices({ ...ext, draftKey });
        give.forEach((res) => res(K));
        await tick();
        assert.deepEqual(pills(), ["notes.txt", "no.svg was left out: this browser cannot draw it."]);
    } finally { globalThis.Image = Real; }
});

test("a box that starts with only a picture still to draw keeps it over an empty kept draft", async () => {
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN;
    let release;
    globalThis.Image = class { naturalWidth = 4; naturalHeight = 3; set src(_url) { release = () => this.onload(); } };
    try {
        // Set by hand: a refused start in the app hands back drawn pictures only.
        S.composerDraft.value = { text: "", imgs: [SVG], files: [], element: null, refusal: "no" };
        drafts.saveDraftImages(NEW(K), []);
        await open();
        await waitFor(() => release, "the drawing");
        await tick();
        release();
        await tick();
        assert.deepEqual([...root().querySelectorAll(".cthumb img")].map((i) => i.getAttribute("src")), [DRAWN]);
    } finally {
        Object.assign(proto, { getContext, toDataURL });
        globalThis.Image = Real;
    }
});

// --- the upgrade: what the build before this one left in localStorage ---

test("UPGRADE: the transcript composer's drafts and a held send are left byte-identical, and the HUD composer opens empty", async () => {
    const fixture = {
        "wml-draft:sess-1": JSON.stringify("an unsent thought in the session box"),
        "wml-draft:3f9a0000": JSON.stringify("another box"),
        "wml-sending:sess-1": JSON.stringify([{ id: "deadpage:1", text: "sent as the app died" }]),
        "unrelated": "x",
    };
    for (const [k, v] of Object.entries(fixture)) store.set(k, v);
    await open();
    await waitFor(() => asked >= 1, "the HUD read attempted");
    assert.equal(box().value, "", "the HUD composer opened with a session box's text");
    await type("hud text");
    await close();
    await open();
    await waitFor(() => box().value !== "", "the restored HUD text never appeared");
    assert.equal(box().value, "hud text");
    for (const [k, v] of Object.entries(fixture)) assert.equal(store.get(k), v, `${k} changed`);
    assert.deepEqual([...store.keys()].filter((k) => !(k in fixture)), [`wml-draft:${NEW(K)}`], "the HUD wrote more than its own draft");
});

// --- a send waits for what is still being read or drawn, and it stays with its run ---

const PREPARING = "Still preparing what you attached.";
const preparing = () => [...root().querySelectorAll('[role="status"]')].map((e) => e.textContent).filter((t) => t === PREPARING);
const enter = async () => { box().dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); await tick(); };
const sendButton = () => [...root().querySelectorAll("button")].find((b) => b.textContent === "Send");
const sendsOf = () => posts.filter((p) => p.__mlSidebarApp === "startRun" || p.__mlSidebarApp === "sessionSend");

/** A picture that draws only at `drawn()` and a text file that reads only at `read()`; `done` undoes the stand-ins. */
function slowAttach() {
    const proto = win.HTMLCanvasElement.prototype, { getContext, toDataURL } = proto, Real = globalThis.Image;
    proto.getContext = () => ({ drawImage() {} });
    proto.toDataURL = () => DRAWN;
    const drawings = [], reads = [];
    globalThis.Image = class { naturalWidth = 4; naturalHeight = 3; set src(_url) { drawings.push(() => this.onload()); } };
    const give = async (f) => {
        const input = root().querySelector('input[type="file"]');
        Object.defineProperty(input, "files", { configurable: true, value: [f] });
        input.dispatchEvent(new win.Event("change", { bubbles: true }));
        await tick();
    };
    return {
        picture: () => give(new win.File(["<svg/>"], "slow.svg", { type: "image/svg+xml" })),
        textFile: () => {
            const f = new win.File(["a\n"], "slow.txt", { type: "text/plain" });
            Object.defineProperty(f, "arrayBuffer", { value: () => new Promise((res) => reads.push(() => res(new TextEncoder().encode("a\n").buffer))) });
            return give(f);
        },
        drawn: async () => { drawings.splice(0).forEach((f) => f()); await tick(); },
        read: async () => { reads.splice(0).forEach((f) => f()); await tick(); },
        done: () => { Object.assign(proto, { getContext, toDataURL }); globalThis.Image = Real; },
    };
}

for (const [what, kind, release] of [["picture", "picture", "drawn"], ["text file", "textFile", "read"]]) {
    test(`while a ${what} is still being read, Enter and Send send nothing and keep the text; then they send it`, async () => {
        const slow = slowAttach();
        try {
            answer = kind === "picture" ? "c".repeat(64) : "d".repeat(64);
            await open();
            await type("look at this");
            await slow[kind]();
            assert.deepEqual(preparing(), [PREPARING]);
            assert.equal(sendButton().disabled, true);
            await enter();
            await send();
            assert.deepEqual(sendsOf(), [], "nothing went");
            assert.equal(box().value, "look at this");
            await slow[release]();
            assert.deepEqual(preparing(), []);
            assert.equal(sendButton().disabled, false);
            assert.deepEqual(sendsOf(), [], "and nothing went by itself");
            await enter();
            await waitFor(() => sendsOf().length === 1, "the run did not go");
            const [run] = sendsOf();
            assert.equal(run.task, "look at this");
            assert.equal(run.images.length + (run.files?.length ?? 0), 1, "with what was attached");
            S.startSurfaced(Date.now() + 1000);
        } finally { slow.done(); }
    });

    for (const [turn, from] of [["a new task to a run", { mode: "new" }], ["one run to another", { mode: "append", hash: "run-one" }]]) {
        test(`a ${what} still being read when the card turns from ${turn} is not put there, and holds nothing up`, async () => {
            const slow = slowAttach();
            try {
                services.installServices({ ...ext, draftKey, acceptsFiles: () => true });
                answer = (kind === "picture" ? "e" : "f").repeat(63) + (from.mode === "new" ? "0" : "1");
                S.composerTarget.value = from;
                S.composerOpen.value = true;
                await tick();
                await slow[kind]();
                assert.deepEqual(preparing(), [PREPARING], "control: it is being read");
                S.composerTarget.value = { mode: "append", hash: "run-two" };
                await tick();
                assert.deepEqual(preparing(), []);
                assert.equal(root().querySelectorAll(".cthumb-load").length, 0);
                await slow[release]();
                assert.equal(root().querySelectorAll(".cthumb, .file-pill").length, 0);
                await type("for the second");
                await send();
                await waitFor(() => sendsOf().length === 1, "the follow-up did not go");
                assert.deepEqual([sendsOf()[0].hash, sendsOf()[0].images, sendsOf()[0].files], ["run-two", [], undefined]);
            } finally { slow.done(); }
        });
    }
}
