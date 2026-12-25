// files-attached.test.mjs — FILES_ATTACHED (the offscreen document asks the worker which files a session holds) and the
// offscreen document's FilesSource over it (src/python/files-source.ts), for Python's `/files` mount.

// The worker half runs the built worker in node:vm with a real run holding an attached text file (ml-wire-harness.mjs);
// the source half takes a fake store and a fake `send`. Spec: docs/spec/FILE_ATTACHMENTS.md, slice 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, OFFSCREEN, SITE, plain } from "./ml-wire-harness.mjs";
import { createFilesSource } from "../src/python/files-source.ts";
import { HANDLE_MAP } from "../src/page-relay.ts";
import { makeHideRule } from "../src/session/files-hide-rule.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { payloadFiles } from "../src/sw/sw-runs.ts";
import { ValueStore } from "../src/pointers/value-store.ts";
import { indexedDbBackend, SessionStore } from "../src/session/session-store.ts";
import { valueForms } from "../src/secret-registry.ts";

const TEXT = "alpha\nbeta\ngamma\n";
const ask = (bg, session, sender = OFFSCREEN) => bg.send({ type: "FILES_ATTACHED", session }, { ...sender }).then(plain);
const PAGE = { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, origin: "https://site.example" };

// --- the worker's answer ---

test("FILES_ATTACHED answers the session's shelf in the wire shape to the offscreen document, and nothing to anyone else", { timeout: 30000 }, async () => {
    let seen;
    const { bg } = await wireRun(async (wire) => { seen = wire; }, { files: [{ name: "server.log", type: "text/plain", text: TEXT }], calls: [{ name: "python_exec", args: { code: "print(1)" } }], store: true });
    const session = seen.run;
    const ok = await ask(bg, session);
    assert.equal(ok.files.length, 1);
    const [f] = ok.files;
    assert.deepEqual(Object.keys(f).sort(), ["bytes", "handle", "key", "name", "sha256", "turn"]);
    assert.equal(f.name, "server.log");
    assert.equal(f.bytes, TEXT.length);
    assert.ok(f.handle && f.key && f.sha256);
    // The handle is the pointer's id, not the value-store key.
    assert.notEqual(f.handle, f.key);
    assert.deepEqual(await ask(bg, session, PAGE), { files: [] }, "a page's tab sender");
    assert.deepEqual(await ask(bg, session, { url: "chrome-extension://test/popup.html" }), { files: [] }, "another extension page");
    assert.deepEqual(await ask(bg, session, { url: "chrome-extension://test/offscreen.html", tab: { id: 1 } }), { files: [] }, "the offscreen URL on a tab");
    assert.deepEqual(await ask(bg, session, {}), { files: [] }, "no sender facts");
});

test("FILES_ATTACHED: a missing, empty, non-string or unknown session answers none, and no other session's files", { timeout: 30000 }, async () => {
    let seen;
    const { bg } = await wireRun(async (wire) => { seen = wire; }, { files: [{ name: "server.log", type: "text/plain", text: TEXT }], calls: [{ name: "python_exec", args: { code: "print(1)" } }], store: true });
    for (const session of [undefined, "", 7, null, {}, ["x"], "no-such-run", seen.run + "x"]) {
        assert.deepEqual(await ask(bg, session), { files: [] }, JSON.stringify(session));
    }
    assert.deepEqual(await bg.send({ type: "FILES_ATTACHED" }, { ...OFFSCREEN }).then(plain), { files: [] });
});

// --- a settled chat after the worker restarted: its files come from the saved session ---

const { loadBackground } = createRequire(import.meta.url)("./helpers");
const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;   // the session store builds its ranges with it
const ONE = [{ name: "server.log", type: "text/plain", text: TEXT }];

/** A saved run with one attached file, settled, its session written to `idb`. */
async function settledRun(idb, files = ONE) {
    let seen;
    const { bg } = await wireRun(async (wire) => { seen = wire; }, { files, calls: [{ name: "python_exec", args: { code: "print(1)" } }], idb, keep: true });
    const listed = (await ask(bg, seen.run)).files;
    assert.equal(listed.length, files.length, "listed while the worker holds the run");
    const stored = indexedDbBackend(idb);
    for (let i = 0; (await stored.runMeta(seen.run))?.payload?.files?.length !== files.length; i++) {
        assert.ok(i < 400, "the session was saved with its files");
        await new Promise((r) => setTimeout(r, 25));
    }
    return { session: seen.run, listed };
}
/** A worker started later over the same database, with no snapshot of any run. */
const laterWorker = (idb, more = {}) => loadBackground({ ...more, config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai" }, siteGate: true, indexedDB: idb });

/** The offscreen document's reader over a later worker and the stored bytes, bound by the session's hide rules. */
function readerOf(bg, idb, session) {
    const store = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb });
    const send = (m) => bg.send(m, { ...OFFSCREEN }).then(plain);
    const hide = makeHideRule(async (s) => (await send({ type: "FILES_HIDE_LIST", session: s })).entries);
    const ch = new RangedReader({ source: { ...createFilesSource({ store: () => store, send }), secretForms: async () => [] }, hidden: hide.rule }).openChannel("files");
    ch.setSession(session);
    return ch;
}

test("UPGRADE: a settled chat still lists its attached files after the worker restarted, and their bytes are read", { timeout: 60000 }, async () => {
    const idb = new IDBFactory();
    const { session, listed } = await settledRun(idb);
    const bg = laterWorker(idb);
    assert.deepEqual((await ask(bg, session)).files, listed);
    const store = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb });
    const source = createFilesSource({ store: () => store, send: (m) => bg.send(m, { ...OFFSCREEN }).then(plain) });
    const [f] = await source.attached(session);
    assert.equal(await (await source.blob(f.key, session)).text(), TEXT);
});

test("after a restart the saved session is read for the offscreen document only, and names no other session's files", { timeout: 60000 }, async () => {
    const idb = new IDBFactory();
    const { session, listed } = await settledRun(idb);
    const other = await settledRun(idb, [{ name: "other.log", type: "text/plain", text: "one\n" }]);
    const bg = laterWorker(idb);
    for (const sender of [PAGE, { url: "chrome-extension://test/popup.html" }, {}]) assert.deepEqual(await ask(bg, session, sender), { files: [] }, JSON.stringify(sender));
    for (const unknown of ["no-such-run", session + "x"]) assert.deepEqual(await ask(bg, unknown), { files: [] }, unknown);
    assert.deepEqual((await ask(bg, session)).files, listed);
    assert.deepEqual((await ask(bg, other.session)).files.map((f) => f.name), ["other.log"]);
});

test("a settled chat's hidden files stay hidden after the worker restarted: a default-held name, and one its own rule hides", { timeout: 60000 }, async () => {
    const idb = new IDBFactory();
    const { session, listed } = await settledRun(idb, [{ name: ".env", type: "text/plain", text: "A=1\n" }, ...ONE, { name: "open.txt", type: "text/plain", text: "open\n" }]);
    const path = (name) => { const f = listed.find((x) => x.name === name); return `attached/${f.handle}/${f.name}`; };
    const rule = { id: "h1", consumer: "files", scope: "run", effect: "hide", source: `/files/${path("server.log")}`, label: "hidden", origin: "person", created: 1760000000000 };
    const ch = readerOf(laterWorker(idb, { local: { ml_policies_run: { [session]: [rule] } } }), idb, session);
    for (const name of [".env", "server.log"]) {
        assert.equal((await ch.stat(path(name))).hidden, true, name);
        await assert.rejects(ch.open(path(name)), { code: "EACCES" }, name);
    }
    assert.equal((await ch.stat(path("open.txt"))).hidden, false);
    await ch.open(path("open.txt"));
});

test("a settled chat whose hide rules cannot be read after a restart has every attached file hidden", { timeout: 60000 }, async () => {
    const idb = new IDBFactory();
    const { session, listed: [f] } = await settledRun(idb);
    const unread = Promise.reject(new Error("storage"));
    unread.catch(() => {});
    const ch = readerOf(laterWorker(idb, { holdPolicies: unread }), idb, session), path = `attached/${f.handle}/${f.name}`;
    assert.equal((await ch.stat(path)).hidden, true);
    await assert.rejects(ch.open(path), { code: "EACCES" });
});

test("a saved payload the worker did not build names no file", () => {
    const f = { id: "abc1234", name: "x", data: "vother" };
    assert.deepEqual(payloadFiles({ builtBy: "worker", files: [f] }), [f]);
    for (const p of [undefined, { files: [f] }, { builtBy: "page", files: [f] }, { builtBy: "worker" }, { builtBy: "worker", files: "x" }]) assert.deepEqual(payloadFiles(p), [], JSON.stringify(p));
});

test("SessionStore.payload answers the newest payload without reading a message, and nothing for a chat or a session it does not hold", async () => {
    const idb = new IDBFactory(), backend = indexedDbBackend(idb);
    let reads = 0;
    const range = backend.historyRange.bind(backend);
    backend.historyRange = (...a) => { reads++; return range(...a); };
    const store = new SessionStore(backend, {});
    const summary = (hash) => ({ id: { runtime: "local", hash }, saved: true, lastTs: 1, createdTs: 1, status: "done" });
    const run = (sends) => ({ kind: "agent", messages: [{ role: "user", content: "hi" }], payload: { task: "hi", builtBy: "worker", sends } });
    store.putSummary(summary("run1")); store.putHistory("run1", run(1));
    store.putSummary(summary("chat1")); store.putHistory("chat1", { kind: "chat", session: { messages: [] } });
    assert.equal((await store.payload("run1")).sends, 1, "queued, not yet written");
    await store.flush();
    reads = 0;
    assert.equal((await store.payload("run1")).sends, 1);
    store.putHistory("run1", run(2));
    assert.equal((await store.payload("run1")).sends, 2, "the newer one waiting to be written");
    assert.equal(await store.payload("chat1"), undefined);
    assert.equal(await store.payload("nobody"), undefined);
    assert.equal(reads, 0, "no message read");
    await store.flush();
    await store.forget(["run1"]);
    assert.equal(await store.payload("run1"), undefined, "a deleted session");
});

test("SessionStore.payload answers the payload of a session stored in the old form, before migrate has run", { timeout: 10000 }, async () => {
    const idb = new IDBFactory(), hash = "old1";
    const done = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
    // A version-1 database: the history a field of the session's row, which has no `form`.
    const open = idb.open("ml-saved-sessions", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("sessions", { keyPath: "hash" }); open.result.createObjectStore("events"); };
    const db = await done(open);
    const tx = db.transaction(["sessions"], "readwrite");
    const payload = { task: "hi", builtBy: "worker", files: [{ id: "abc1234", name: "a.txt", data: "v1" }] };
    const summary = { id: { runtime: "local", hash }, saved: true, lastTs: 1, createdTs: 1, status: "done" };
    tx.objectStore("sessions").put({ hash, summary, lastTs: 1, createdTs: 1, bytes: 1, count: 0, history: { kind: "agent", messages: [{ role: "user", content: "hi" }], payload } });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
    db.close();
    const store = new SessionStore(indexedDbBackend(idb), {});
    assert.deepEqual(await store.payload(hash), payload);
    assert.equal(store.historyForm(hash).form, 1, "still in the old form");
});

// --- a request that arrives while the runs are being restored ---

test("FILES_ATTACHED sent while the run restore is held answers the restored run's files once it is let go", { timeout: 30000 }, async () => {
    const run = "abcd1234", file = { id: "abc1234", name: "server.log", type: "text/plain", data: "v1", doc: "v1", bytes: 3, sha256: "aa", lines: 1, pages: 0, turn: 1 };
    let release;
    const holdRestore = new Promise((r) => { release = r; });
    const p = { runId: run, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files: [file] };
    const bg = loadBackground({ holdRestore, local: { [`ml_bgrun_${run}`]: { p, tabId: SITE.id, messages: [{ role: "user", content: "hi" }], version: "9.9.9", ts: Date.now() } } });
    let answer;
    const asked = ask(bg, run).then((a) => (answer = a));
    // Another message answered and the queue drained: an answer that did not wait for the restore is in by now.
    await askQuota(bg);
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    assert.equal(answer, undefined, "answered before the run was restored");
    release();
    await asked;
    assert.deepEqual(answer, { files: [{ handle: file.id, name: file.name, key: file.data, bytes: file.bytes, sha256: file.sha256, turn: file.turn }] });
});

// --- the worker's answer: not a page's ---

test("FILES_ATTACHED is not a page's message: the relay has no entry for it", () => {
    assert.equal("FILES_ATTACHED" in HANDLE_MAP, false);
    assert.ok(!Object.values(HANDLE_MAP).some((e) => e.type === "FILES_ATTACHED" || e.responseType === "FILES_ATTACHED"));
});

// --- the secrets' forms, for the mount's mask ---

const API_KEY = "sk-live-0123456789abcdef";
const REGISTERED = "hunter2-correct-horse";
const REGISTRY = { ml_secret_registry: [{ name: "DB_PASS", value: REGISTERED }] };
const askForms = (bg, sender = OFFSCREEN, session = "s1") => bg.send({ type: "FILES_SECRET_FORMS", ...(session === null ? {} : { session }) }, { ...sender }).then(plain);

test("FILES_SECRET_FORMS answers the config's and the registry's forms with the session's fakes to the offscreen document, and null to anyone else or with no session", { timeout: 30000 }, async () => {
    const { bg } = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], configExtra: { apiKey: API_KEY }, local: REGISTRY });
    const { forms } = await askForms(bg);
    const finds = forms.map((f) => f.find);
    assert.ok(finds.includes(API_KEY), "the API key");
    assert.ok(finds.includes(REGISTERED), "the registered value");
    for (const f of valueForms(REGISTERED)) assert.ok(finds.includes(f), `the registered value's form ${f}`);
    assert.ok(forms.some((f) => f.ci === true && /host/.test(f.find)), "the server URL, in any case");
    for (const f of forms) assert.deepEqual(Object.keys(f).filter((k) => !["ci", "fake", "marker"].includes(k)).sort(), ["find", "index", "name", "put"], "a form carries its text, its case rule, its name and place, the marker a name shows, and its fake and write marker when it has them");
    for (const f of forms) if (new TextEncoder().encode(f.find).length >= 8) assert.match(f.fake, /^RDCT[A-Za-z0-9]+$/, `a fake for ${f.name}`);
    for (const f of forms) if (f.fake) assert.equal(f.fake.length, new TextEncoder().encode(f.find).length, "a fake keeps the form's length");
    assert.equal(forms.find((f) => f.find === REGISTERED).marker, "[REDACTED:DB_PASS]", "a registered value's marker restores");
    assert.equal(forms.find((f) => f.find === API_KEY).marker, "[REDACTED:window-ml-api-key]", "the saved key's marker restores");
    assert.equal(forms.find((f) => f.ci === true && /host/.test(f.find)).marker, undefined, "[server] does not restore");
    for (const f of forms.filter((x) => valueForms(REGISTERED).includes(x.find) || x.find === REGISTERED)) assert.equal(f.put, "[REDACTED:DB_PASS]", "a registered value's marker names it, as the person's turn does");
    assert.equal(forms.find((f) => f.find === API_KEY).put, "[REDACTED:window-ml-api-key]", "the saved key's marker, as the person's turn writes it");
    assert.equal(forms.find((f) => f.ci === true && /host/.test(f.find)).put, "[server]", "a form the turn does not scrub keeps the config's marker");
    assert.equal(new Set(finds).size, finds.length, "each form once");
    const names = [...new Set(forms.map((f) => f.name))];
    assert.deepEqual(names, ["window-ml-server", "window-ml-api-key", "DB_PASS"], "the stable order: the config's fields, then the registry's entries");
    const again = await askForms(bg);
    assert.deepEqual(again.forms.map((f) => f.fake), forms.map((f) => f.fake), "the same fakes at every read of one session");
    const other = await askForms(bg, OFFSCREEN, "s2");
    assert.notDeepEqual(other.forms.map((f) => f.fake), forms.map((f) => f.fake), "another session's fakes differ");
    assert.deepEqual(await askForms(bg, OFFSCREEN, null), { forms: null }, "no session named");
    assert.deepEqual(await askForms(bg, OFFSCREEN, ""), { forms: null }, "an empty session");
    assert.deepEqual(await askForms(bg, PAGE), { forms: null }, "a page's tab sender");
    assert.deepEqual(await askForms(bg, { url: "chrome-extension://test/popup.html" }), { forms: null }, "another extension page");
    assert.deepEqual(await askForms(bg, { url: "chrome-extension://test/offscreen.html", tab: { id: 1 } }), { forms: null }, "the offscreen URL on a tab");
    assert.deepEqual(await askForms(bg, {}), { forms: null }, "no sender facts");
});

test("FILES_SECRET_FORMS is not a page's message: the relay has no entry for it", () => {
    assert.equal("FILES_SECRET_FORMS" in HANDLE_MAP, false);
    assert.ok(!Object.values(HANDLE_MAP).some((e) => e.type === "FILES_SECRET_FORMS" || e.responseType === "FILES_SECRET_FORMS"));
});

// --- the offscreen document's source ---

const row = (key, over = {}) => ({ key, sessions: ["s1"], bytes: 3, format: "file", held: true, createdAt: 1234, lastReadAt: 1234, ...over });
const fakeStore = (rows) => ({
    async get(key) {
        const r = rows.find((x) => x.key === key);
        if (!r) throw new Error("missing");
        return { row: r, blob: new Blob([key]) };
    },
    async rows() { return rows; },
});

test("blob: the Blob of a held row of the session; a key another session holds, an unheld row and a missing key throw", async () => {
    const src = createFilesSource({ store: () => fakeStore([row("k1"), row("k2", { sessions: ["s2"] }), row("k3", { held: undefined }), row("k4", { sessions: ["s1", "s2"] })]), send: async () => ({}) });
    assert.equal(await (await src.blob("k1", "s1")).text(), "k1");
    assert.equal(await (await src.blob("k4", "s2")).text(), "k4", "a shared row serves each holder");
    await assert.rejects(() => src.blob("k2", "s1"), /not a file of this session/);
    await assert.rejects(() => src.blob("k3", "s1"), /not a file of this session/);
    await assert.rejects(() => src.blob("nope", "s1"));
    await assert.rejects(() => src.blob("k1", ""), /not a file of this session/);
});

test("attached: maps the worker's answer, takes attachedMs from the row's createdAt (0 when absent), asks with the session", async () => {
    const sent = [];
    const files = [
        { handle: "h1", name: "a.txt", key: "k1", bytes: 5, sha256: "aa" },
        { handle: "h2", name: "b.txt", key: "gone", bytes: 6, sha256: "bb" },
    ];
    const src = createFilesSource({ store: () => fakeStore([row("k1", { createdAt: 777 })]), send: async (m) => { sent.push(m); return { files }; } });
    assert.deepEqual(await src.attached("s1"), [
        { handle: "h1", name: "a.txt", key: "k1", bytes: 5, sha256: "aa", attachedMs: 777 },
        { handle: "h2", name: "b.txt", key: "gone", bytes: 6, sha256: "bb", attachedMs: 0 },
    ]);
    assert.deepEqual(sent, [{ type: "FILES_ATTACHED", session: "s1" }]);
});

test("attached: a failed message, no answer or a malformed answer lists nothing; a malformed entry is skipped; a store that fails still lists", async () => {
    const mk = (send, store = () => fakeStore([])) => createFilesSource({ store, send });
    assert.deepEqual(await mk(async () => { throw new Error("no worker"); }).attached("s1"), []);
    assert.deepEqual(await mk(async () => undefined).attached("s1"), []);
    assert.deepEqual(await mk(async () => ({ files: "x" })).attached("s1"), []);
    const good = { handle: "h", name: "n", key: "k", bytes: 1, sha256: "s" };
    assert.deepEqual((await mk(async () => ({ files: [null, { handle: 1 }, good] })).attached("s1")).map((f) => f.handle), ["h"]);
    const broken = { get: async () => { throw new Error("x"); }, rows: async () => { throw new Error("idb"); } };
    assert.deepEqual((await mk(async () => ({ files: [good] }), () => broken).attached("s1")).map((f) => f.attachedMs), [0]);
});

test("attached: the store's rows are scanned once per new key, not at every listing (the reader lists at every path)", async () => {
    const rows = [row("k1", { createdAt: 10 })];
    let scans = 0;
    const store = { ...fakeStore(rows), async rows() { scans++; return rows; } };
    let answer = { files: [{ handle: "h1", name: "a.txt", key: "k1", bytes: 3, sha256: "x" }] };
    const src = createFilesSource({ store: () => store, send: async () => answer });
    for (let i = 0; i < 5; i++) assert.equal((await src.attached("s1"))[0].attachedMs, 10);
    assert.equal(scans, 1);
    rows.push(row("k2", { createdAt: 20 }));   // attached since the first scan
    answer = { files: [...answer.files, { handle: "h2", name: "b.txt", key: "k2", bytes: 3, sha256: "y" }] };
    assert.deepEqual((await src.attached("s1")).map((f) => f.attachedMs), [10, 20]);
    assert.equal(scans, 2, "a new key scans again");
});

test("secretForms: asks the worker for the session at every call, keeps a form's text, case rule, name, place, marker and a well-formed fake only, and throws a fixed message on a failed or malformed answer", async () => {
    const asked = [];
    let answer = { forms: [
        { find: "s3cr3t-value", ci: false, extra: 1, name: "A", index: 0, fake: "RDCTabcdefgh", marker: "[REDACTED:A]" },
        { find: "Host.Example", ci: true, name: "window-ml-server", index: 2, fake: "RDCTshort" },
        { find: "another-value", name: "B", index: 1, fake: "not-a-fake-x1" },
    ] };
    const src = createFilesSource({ store: () => fakeStore([]), send: async (m) => { asked.push(m); if (answer instanceof Error) throw answer; return answer; } });
    assert.deepEqual(await src.secretForms("s1"), [
        { find: "s3cr3t-value", name: "A", index: 0, fake: "RDCTabcdefgh", marker: "[REDACTED:A]" },
        { find: "Host.Example", name: "window-ml-server", index: 2, ci: true },
        { find: "another-value", name: "B", index: 1 },
    ], "a fake of the wrong length or shape is dropped, and the form reads `*`");
    await src.secretForms("s2");
    assert.deepEqual(asked, [{ type: "FILES_SECRET_FORMS", session: "s1" }, { type: "FILES_SECRET_FORMS", session: "s2" }], "no cache: one ask per call, naming the session");
    for (const bad of [new Error("boom s3cr3t-value"), undefined, { forms: null }, { forms: "x" }, { forms: [{ find: 7 }] }, { forms: [null] }]) {
        answer = bad;
        await assert.rejects(() => src.secretForms("s1"), (e) => e.message === "the secrets could not be read", JSON.stringify(String(bad)));
    }
});

// --- the quota of run-made files, and a discarded write ---

const askQuota = (bg, sender = OFFSCREEN) => bg.send({ type: "FILES_QUOTA", session: "s" }, { ...sender }).then(plain);
const POPUP_SENDER = { url: "chrome-extension://test/popup.html" };

test("FILES_QUOTA answers filesQuotaMB in bytes to the offscreen document (the default when unset), and null to anyone else", { timeout: 30000 }, async () => {
    const { bg } = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }] });
    assert.deepEqual(await askQuota(bg), { bytes: 1024 * 1024 * 1024 }, "a config from before the setting reads as the default");
    const set = (await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], configExtra: { filesQuotaMB: 3 } })).bg;
    assert.deepEqual(await askQuota(set), { bytes: 3 * 1024 * 1024 });
    assert.deepEqual(await askQuota(bg, PAGE), { bytes: null }, "a page's tab sender");
    assert.deepEqual(await askQuota(bg, POPUP_SENDER), { bytes: null }, "another extension page");
    assert.deepEqual(await askQuota(bg, { url: "chrome-extension://test/offscreen.html", tab: { id: 1 } }), { bytes: null }, "the offscreen URL on a tab");
    assert.deepEqual(await askQuota(bg, {}), { bytes: null }, "no sender facts");
});

test("FILES_LOST is recorded in the session's run log from the offscreen document only", { timeout: 30000 }, async () => {
    let seen;
    const { bg } = await wireRun(async (wire) => { seen = wire; }, { calls: [{ name: "python_exec", args: { code: "print(1)" } }] });
    const lost = async () => (await bg.send({ type: "DUMP_RUN_LOG", payload: { run: seen.run } }, POPUP_SENDER)).data.events.filter((e) => e.subsystem === "files");
    const rec = { type: "FILES_LOST", session: seen.run, path: "agent/w.npy", at: 1, reason: "channel-ended" };
    // Fire-and-forget, as the offscreen document sends it: nothing answers.
    const delivered = () => new Promise((r) => setTimeout(r, 10));
    for (const sender of [PAGE, POPUP_SENDER, { url: "chrome-extension://test/offscreen.html", tab: { id: 1 } }, {}]) void bg.send(rec, { ...sender });
    await delivered();
    assert.deepEqual(await lost(), [], "a sender other than the offscreen document recorded a discard");
    void bg.send(rec, { ...OFFSCREEN });
    await delivered();
    const got = await lost();
    assert.equal(got.length, 1);
    assert.equal(got[0].kind, "discarded");
    assert.equal(got[0].reason, "channel-ended");
    assert.equal(got[0].detail.path, "agent/w.npy");
});

test("FILES_LOST records the path with its secrets masked: the run log is the model's to read (ml.current.log)", { timeout: 30000 }, async () => {
    let seen;
    const { bg } = await wireRun(async (wire) => { seen = wire; }, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], local: REGISTRY });
    void bg.send({ type: "FILES_LOST", session: seen.run, path: `agent/${REGISTERED}.npy`, at: 1, reason: "channel-ended" }, { ...OFFSCREEN });
    await new Promise((r) => setTimeout(r, 20));
    const got = (await bg.send({ type: "DUMP_RUN_LOG", payload: { run: seen.run } }, POPUP_SENDER)).data.events.filter((e) => e.subsystem === "files");
    assert.equal(got.length, 1);
    assert.equal(got[0].detail.path, "agent/[REDACTED:DB_PASS].npy");
    assert.ok(!JSON.stringify(got).includes(REGISTERED), "the value is nowhere in the record");
});

test("FILES_QUOTA and FILES_LOST are not a page's messages: the relay has no entry for them", () => {
    for (const t of ["FILES_QUOTA", "FILES_LOST"]) {
        assert.equal(t in HANDLE_MAP, false, t);
        assert.ok(!Object.values(HANDLE_MAP).some((e) => e.type === t || e.responseType === t), t);
    }
});

// --- the person's delete, told to a client ---

const DEADLINE_MS = 30_000;
/** Poll until `probe` answers something truthy. */
async function until(probe, what) {
    const end = Date.now() + DEADLINE_MS;
    for (;;) {
        const got = await probe();
        if (got) return got;
        assert.ok(Date.now() < end, `timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 5));
    }
}

test("a client is told a session's files changed when an attached file is deleted, and not when the delete is refused", { timeout: 60000 }, async () => {
    const idb = new IDBFactory();
    const { session, listed: [file] } = await settledRun(idb);
    const bg = laterWorker(idb);
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    await until(() => JSON.stringify(plain(port.messages)).includes(session), "the session in the index");
    port.send({ type: "events", sub: 1, hash: session });
    const told = () => plain(port.messages).filter((m) => m.type === "stream" && m.message.type === "files-changed").map((m) => m.message.session.hash);
    const command = async (id, name) => {
        port.send({ type: "cmd", id, command: { type: "files.delete", session: { runtime: "local", hash: session }, path: `attached/${file.handle}/${name}` } });
        return plain(await until(() => port.messages.find((m) => m.type === "result" && m.id === id), "the answer")).result;
    };
    assert.equal((await command(1, "nobody.txt")).error.code, "not-found");
    assert.deepEqual(told(), []);
    assert.deepEqual(await command(2, file.name), { ok: true, data: { files: 1, folders: 0, hidden: 0 } });
    // Posted before the command's answer, so it is here already.
    assert.deepEqual(told(), [session]);
});

// --- a delete the last worker did not finish ---

test("a worker that starts with an unfinished delete in storage finishes it", { timeout: 60000 }, async () => {
    const run = "abcd1235";
    const file = (id) => ({ id, name: `${id}.txt`, type: "text/plain", data: `v${id}`, doc: `v${id}`, bytes: 3, sha256: "aa", lines: 1, pages: 0, turn: 1 });
    const record = { id: "abc1234", name: "abc1234.txt", size: 3, turn: 1, at: 5, by: "person" };
    const p = { runId: run, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files: [file("abc1234"), file("def5678")] };
    const bg = loadBackground({ openTabs: [SITE], local: {
        ml_file_deletes: [{ session: run, record, keys: ["vabc1234"] }],
        [`ml_bgrun_${run}`]: { p, tabId: SITE.id, messages: [{ role: "user", content: "hi" }], version: "9.9.9", ts: Date.now() },
    } });
    await until(() => bg.localStore.ml_file_deletes.length === 0, "the journal entry to close");
    const stored = plain(bg.localStore[`ml_bgrun_${run}`].p);
    assert.deepEqual(stored.files.map((f) => f.id), ["def5678"]);
    assert.deepEqual(stored.deletedFiles, [record]);
});
