// libraries-message.test.mjs — `LIBRARIES`, the registration page's route to the tier 3 libraries store (background.ts,
// src/sw/sw-libraries.ts): an extension page lists and removes, and a remove restarts the Python workers that held a
// library (READONLY_LIBRARY_MANIFEST.md, ruling D); there is no add, since only an approved card stores one; a page
// sender gets nothing. The offscreen half of the restart is tests/python-run-namespace.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground } = require("./helpers");
const RELAY = await import("../src/page-relay.ts");

const T = { timeout: 20000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const EXT_PAGE = { url: "chrome-extension://test/sidebar.html" };
const PAGE = "https://site.example/p";
const LIB = { id: "lib-1", module: "stats_lib", path: "/w/proj/lib/stats.py", root: "/w/proj", sha256: "a".repeat(64), source: "def total(xs):\n    return sum(xs)\n", names: [{ name: "total", kind: "def", signature: "xs" }], origin: "proposed", created: 1 };
const send = (bg, payload, sender = EXT_PAGE) => bg.send({ type: "LIBRARIES", payload }, sender).then(plain);

// --- the registration page's message ---

test("an extension page lists the stored libraries and removes one, which restarts the Python workers that held a library", T, async () => {
    const bg = loadBackground({ config, local: { ml_libraries_global: [LIB, { ...LIB, id: "lib-2", module: "geo" }] } });
    const listed = await send(bg, {});
    assert.deepEqual(listed.data.libraries.map((l) => l.module), ["stats_lib", "geo"]);
    assert.ok(!("restarted" in listed.data));
    assert.equal(bg.pyDrops.length, 0, "a read restarts nothing");
    const removed = await send(bg, { op: "remove", id: "lib-1" });
    assert.deepEqual(removed.data.libraries.map((l) => l.module), ["geo"]);
    assert.equal(removed.data.restarted, 1);
    assert.equal(bg.pyDrops.length, 1, "the remove restarted the workers");
    assert.deepEqual(bg.localStore.ml_libraries_global.map((l) => l.id), ["lib-2"]);
    assert.equal((await send(bg, { op: "remove", id: "lib-1" })).error, "no such library");
    assert.equal(bg.pyDrops.length, 1, "a remove of nothing restarts nothing");
    assert.equal((await send(bg, { op: "add", library: LIB })).error, "unknown op", "only an approved card stores a library");
});

// --- a restart that is not answered stays owed ---

const OWED = "ml_libraries_restart_owed";
const until = async (ok, what) => { for (let i = 0; !ok(); i++) { if (i > 2000) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 1)); } };
const CELL = { type: "PYTHON_EXEC", payload: { code: "1" } };
const POPUP = { url: "chrome-extension://test/popup.html" };

test("a restart nothing answers is said as failed, never as none restarted, and no cell runs until one is answered", T, async () => {
    let answers = false;
    const bg = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB] }, onPyDrop: () => (answers ? { ok: true, restarted: 2 } : undefined) });
    const removed = (await send(bg, { op: "remove", id: "lib-1" })).data;
    assert.equal(removed.restartFailed, true);
    assert.ok(!("restarted" in removed), JSON.stringify(removed));
    assert.equal(typeof bg.localStore[OWED], "string", "the restart is still owed");
    const refused = plain(await bg.send(CELL, POPUP));
    assert.equal(refused.error, "Not run: the Python sandbox could not be restarted after a library was removed. The next cell tries again.");
    assert.equal(bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "the cell was not sent");
    answers = true;
    const ran = plain(await bg.send(CELL, POPUP));
    assert.equal(ran.error, undefined);
    assert.equal(bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 1);
    assert.equal(OWED in bg.localStore, false, "answered: nothing is owed");
    const drops = bg.pyDrops.length;
    await bg.send(CELL, POPUP);
    assert.equal(bg.pyDrops.length, drops, "nothing owed sends no restart");
});

test("with no offscreen document there is no sandbox, so an unanswered restart is settled as none restarted", T, async () => {
    const bg = loadBackground({ config, local: { ml_libraries_global: [LIB] }, onPyDrop: () => undefined });
    const removed = (await send(bg, { op: "remove", id: "lib-1" })).data;
    assert.equal(removed.restarted, 0);
    assert.ok(!("restartFailed" in removed));
    assert.equal(OWED in bg.localStore, false);
});

test("a restart a stored mark owes is sent when the worker starts, and only an answer clears the mark", T, async () => {
    const ok = loadBackground({ config, pyHeld: () => null, local: { [OWED]: "lib-x" } });
    await until(() => ok.pyDrops.length === 1 && !(OWED in ok.localStore), "the restart at the start");
    const none = loadBackground({ config, pyHeld: () => null, local: { [OWED]: "lib-x" }, onPyDrop: () => undefined });
    await until(() => none.pyDrops.length === 1, "the unanswered restart");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(none.localStore[OWED], "lib-x");
    const clean = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB] } });
    await send(clean, {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(clean.pyDrops.length, 0, "control: nothing owed, nothing sent");
});

/** A promise and the function that settles it. */
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };
const LIB2 = { ...LIB, id: "lib-2", module: "geo" };

test("two removals that overlap: an answer to the first restart leaves the second one owed, in storage too", T, async () => {
    const first = gate(), stored = gate();
    let writes = 0;
    const bg = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB, LIB2] }, onPyDrop: () => (bg.pyDrops.length === 1 ? first.p : undefined) });
    const area = bg.context.chrome.storage.local, set = area.set;
    area.set = async (o) => { await set.call(area, o); if ("ml_libraries_global" in o && ++writes === 2) await stored.p; };   // written, and its answer held
    const one = send(bg, { op: "remove", id: "lib-1" });
    await until(() => bg.pyDrops.length === 1, "the first restart");
    const two = send(bg, { op: "remove", id: "lib-2" });
    await until(() => writes === 2, "the second write");
    first.open({ ok: true, restarted: 1 });
    assert.equal((await one).data.restarted, 1);
    stored.open();
    assert.equal((await two).data.restartFailed, true);
    assert.equal(typeof bg.localStore[OWED], "string", "the next worker start still owes the second restart");
    assert.match(plain(await bg.send(CELL, POPUP)).error ?? "", /^Not run: /, "and this one does too");
    assert.equal(bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0);
});

test("two removals that overlap: the second restart is sent only once the first is answered", T, async () => {
    const first = gate();
    const bg = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB, LIB2] }, onPyDrop: () => (bg.pyDrops.length === 1 ? first.p : { ok: true, restarted: 0 }) });
    const one = send(bg, { op: "remove", id: "lib-1" });
    await until(() => bg.pyDrops.length === 1, "the first restart");
    const two = send(bg, { op: "remove", id: "lib-2" });
    await until(() => bg.localStore.ml_libraries_global.length === 0, "the second removal");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(bg.pyDrops.length, 1, "the second waits");
    first.open({ ok: true, restarted: 1 });
    assert.equal((await one).data.restarted, 1);
    await two;
    assert.equal(bg.pyDrops.length, 2);
    assert.equal(OWED in bg.localStore, false);
});

test("a removal that cannot be saved is undone in storage too when another was written meanwhile", T, async () => {
    const failing = gate();
    const bg = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB, LIB2] } });
    const area = bg.context.chrome.storage.local, set = area.set;
    let writes = 0;
    area.set = async (o) => { if ("ml_libraries_global" in o && ++writes === 1) { await failing.p; throw new Error("quota"); } return set.call(area, o); };
    const one = send(bg, { op: "remove", id: "lib-1" });
    await until(() => writes === 1, "the first write");
    await send(bg, { op: "remove", id: "lib-2" });
    assert.deepEqual(plain(bg.localStore.ml_libraries_global), []);
    failing.open();
    assert.equal((await one).error, "the removal could not be saved");
    await until(() => bg.localStore.ml_libraries_global.length === 1, "the undo");
    assert.equal(bg.localStore.ml_libraries_global[0].id, "lib-1");
});

test("a removal that lands while a cell awaits an owed restart holds the cell too", T, async () => {
    const held = gate();
    const bg = loadBackground({ config, pyHeld: () => null, local: { [OWED]: "lib-x", ml_libraries_global: [LIB2] }, onPyDrop: () => (bg.pyDrops.length === 2 ? held.p : undefined) });
    await until(() => bg.pyDrops.length === 1, "the start's restart, unanswered");
    const cell = bg.send(CELL, POPUP);
    await until(() => bg.pyDrops.length === 2, "the cell's own restart");
    const removal = send(bg, { op: "remove", id: "lib-2" });
    await until(() => bg.localStore.ml_libraries_global.length === 0, "the removal");
    held.open({ ok: true, restarted: 0 });
    assert.match(plain(await cell).error ?? "", /^Not run: the Python sandbox could not be restarted/);
    assert.equal((await removal).data.restartFailed, true);
    assert.equal(bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "the cell was not sent");
});

test("a removal whose restart a cell sent first still says how many sandboxes restarted", T, async () => {
    const stored = gate();
    const bg = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB] }, onPyDrop: () => ({ ok: true, restarted: 2 }) });
    const area = bg.context.chrome.storage.local, set = area.set;
    area.set = async (o) => { await set.call(area, o); if ("ml_libraries_global" in o) await stored.p; };
    const removal = send(bg, { op: "remove", id: "lib-1" });
    await until(() => bg.localStore.ml_libraries_global.length === 0, "the write");
    await bg.send(CELL, POPUP);
    assert.equal(bg.pyDrops.length, 1, "the cell sent the restart");
    stored.open();
    assert.equal((await removal).data.restarted, 2);
    assert.equal(OWED in bg.localStore, false);
});

test("the removal and the restart it owes are saved in one write; a removal that cannot be saved is undone and said", T, async () => {
    const bg = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB] } });
    const area = bg.context.chrome.storage.local, set = area.set;
    const writes = [];
    area.set = async (o) => { writes.push(plain(o)); return set.call(area, o); };
    await send(bg, { op: "remove", id: "lib-1" });
    const w = writes.filter((o) => "ml_libraries_global" in o);
    assert.equal(w.length, 1);
    assert.deepEqual(w[0].ml_libraries_global, []);
    assert.equal(typeof w[0][OWED], "string");
    const bad = loadBackground({ config, pyHeld: () => null, local: { ml_libraries_global: [LIB] } });
    await send(bad, {});
    const badArea = bad.context.chrome.storage.local, badSet = badArea.set;
    badArea.set = async (o) => { if ("ml_libraries_global" in o) throw new Error("quota"); return badSet.call(badArea, o); };
    assert.equal((await send(bad, { op: "remove", id: "lib-1" })).error, "the removal could not be saved");
    assert.deepEqual((await send(bad, {})).data.libraries.map((l) => l.id), ["lib-1"]);
    await bad.send(CELL, POPUP);
    assert.equal(bad.pyDrops.length, 0);
});

test("LIBRARIES is no page-started type, and a page sender is refused on every op", T, async () => {
    assert.ok(!RELAY.PAGE_STARTED_TYPES.has("LIBRARIES"));
    assert.ok(!Object.values(RELAY.HANDLE_MAP).some((e) => e.type === "LIBRARIES"));
    const bg = loadBackground({ config, openTabs: [{ id: 7, url: PAGE }], local: { ml_libraries_global: [LIB] } });
    const pageSender = { tab: { id: 7, url: PAGE }, url: PAGE, origin: "https://site.example", frameId: 0, documentId: "d1" };
    for (const payload of [{}, { op: "list" }, { op: "remove", id: "lib-1" }, { op: "add", library: LIB }])
        assert.equal((await send(bg, payload, pageSender))?.error, "refused", JSON.stringify(payload));
    assert.deepEqual((await send(bg, {})).data.libraries.map((l) => l.id), ["lib-1"], "nothing the page sent was removed");
    assert.equal(bg.pyDrops.length, 0);
});
