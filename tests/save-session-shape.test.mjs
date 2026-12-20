// save-session-shape.test.mjs — SAVE_SESSION (background.ts, page-started, in HANDLE_MAP) stores only the chat record's
// own fields: a page's session object is REBUILT from a type-checked list of keys, never stored as sent. Neither the
// `ml_session_<key>` record nor the saved session's history (`putHistory`, read from the fake IndexedDB) may carry a
// key the page invented, and the worker-only fields (`files`, `scrubbedFrom`, `toolSeq`) are never a page's to set.
//
// Red first: today the handler hands `payload.session` to saveChatSession unfiltered. The rule these rows pin is the
// one in the repair's spec (the table of accepted keys, per-message keys, and the refusals). Rows marked "green now"
// guard the one real sender (src/ml/ml-chat.ts) and the upgrade, and must stay green.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { loadBackground, loadPageWorld } = require("./helpers");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

const T = { timeout: 15000 };
const A = "https://alpha.test";
const MARK = "zzmarkzz";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A], ml_site_agents: { [A]: "always" } };
const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
const page = () => pageOf(7, A);
const keyOf = (origin, hash) => "pg_" + createHash("sha256").update(`${origin}\n${hash}`).digest("base64url");
const sameJson = (actual, expected, msg) => assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), expected, msg);
const json = (v) => JSON.parse(JSON.stringify(v ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A background with its own fake IndexedDB (the session store's home), optionally seeded storage. */
function world(seed = {}) {
    const idb = new IDBFactory();
    const bg = loadBackground({ siteGate: true, config, local: { ...lists, ...seed }, openTabs: [{ id: 7, url: `${A}/`, title: "A" }], indexedDB: idb });
    return { bg, idb };
}
/** The chat's event first, as a real page chat sends it (ml-chat.ts): the store files a history only on a session it has a row for. */
async function save(w, hash, session, extra = {}) {
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: { kind: "chat", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {} } }, page());
    await sleep(20);
    return w.bg.send({ type: "SAVE_SESSION", payload: { hash, session, ...extra } }, page());
}
const recordOf = (w, hash) => json(w.bg.localStore[`ml_session_${keyOf(A, hash)}`]);
const hasRecord = (w, hash) => `ml_session_${keyOf(A, hash)}` in w.bg.localStore;

/** The saved history for `key` as the store keeps it: `runmeta.session` (every key but messages) plus the `history` rows. Null when nothing is there.
 *  `raw` skips the JSON round trip, so a NaN or an Infinity the store kept is seen as itself rather than as null. */
async function historyOf(w, key, tries = 20, raw = false) {
    for (let i = 0; i < tries; i++) {
        // Never OPEN a database the worker has not created: it would be created empty and the worker's own open would run no upgrade.
        if ((await w.idb.databases()).some((d) => d.name === "ml-saved-sessions")) {
            const db = await new Promise((resolve, reject) => { const o = w.idb.open("ml-saved-sessions"); o.onerror = () => reject(o.error); o.onsuccess = () => resolve(o.result); });
            try {
                if (db.objectStoreNames.contains("history") && db.objectStoreNames.contains("runmeta")) {
                    const got = await new Promise((resolve, reject) => {
                        const tx = db.transaction(["history", "runmeta"], "readonly");
                        const msgs = tx.objectStore("history").getAll(IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]));
                        const meta = tx.objectStore("runmeta").get(key);
                        tx.oncomplete = () => resolve({ messages: msgs.result, meta: meta.result ?? null });
                        tx.onerror = () => reject(tx.error);
                    });
                    if (got.meta?.kind === "chat") { const h = { ...got.meta.session, messages: got.messages }; return raw ? h : json(h); }
                }
            } finally { db.close(); }
        }
        await sleep(50);
    }
    return null;
}
/** Both places a save lands: the record and the history. */
async function stored(w, hash) { return { record: recordOf(w, hash), history: await historyOf(w, keyOf(A, hash)) }; }

const base = (hash, over = {}) => ({ hash, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], model: "m", save: true, ...over });
const senderPayload = (hash, messages, over = {}) => ({ hash, messages, model: null, extend: null, numCtx: null, numGpu: null, think: null, schema: null, toolIds: null, maxTokens: null, save: true, ...over });

// --- S1: a top-level key the record does not own is dropped ---

test("S1: an extra top-level key is stored nowhere, the rest is", T, async () => {
    const w = world();
    const r = await save(w, "s1000001", { ...base("s1000001"), extra: { x: 1 } });
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s1000001");
    assert.ok(record, "no record written");
    assert.ok(history, "no history written");
    assert.equal("extra" in record, false, "the record carries `extra`");
    assert.equal("extra" in history, false, "the history carries `extra`");
    assert.equal(record.messages.length, 2);
    assert.equal(record.model, "m");
    assert.equal(history.messages.length, 2);
});

// --- S2: worker-only fields are never a page's to set ---

test("S2: files, scrubbedFrom and toolSeq from a page are stored nowhere", T, async () => {
    const w = world();
    const r = await save(w, "s2000001", { ...base("s2000001"), files: [{ name: "a.pdf", pages: 3, sent: 1, doc: "v1", data: "v2" }], scrubbedFrom: 0, toolSeq: 5 });
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s2000001");
    assert.ok(record && history, "record or history missing");
    for (const k of ["files", "scrubbedFrom", "toolSeq"]) {
        assert.equal(k in record, false, `the record carries ${k}`);
        assert.equal(k in history, false, `the history carries ${k}`);
    }
});

// --- S3a: a per-message key the record does not own is dropped ---

test("S3a: an extra per-message key is dropped, the rest is stored", T, async () => {
    const w = world();
    const r = await save(w, "s3000001", base("s3000001", { messages: [{ role: "user", content: "hi", evil: 1 }, { role: "assistant", content: "ok" }] }));
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s3000001");
    assert.ok(record && history, "record or history missing");
    sameJson(record.messages, [{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }], "record messages");
    sameJson(history.messages, [{ role: "user", content: "hi" }, { role: "assistant", content: "ok" }], "history messages");
});

test("S3a: an extra key on a tool call is dropped, the call's own keys are stored", T, async () => {
    const w = world();
    const sent = [{ role: "user", content: "go" }, { role: "assistant", content: null, tool_calls: [{ id: "c1", name: "click", arguments: { a: 1 }, evil: MARK }] }, { role: "tool", content: "done", tool_call_id: "c1" }];
    const kept = [{ role: "user", content: "go" }, { role: "assistant", content: null, tool_calls: [{ id: "c1", name: "click", arguments: { a: 1 } }] }, { role: "tool", content: "done", tool_call_id: "c1" }];
    const r = await save(w, "s3000002", base("s3000002", { messages: sent }));
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s3000002");
    assert.ok(record && history, "record or history missing");
    sameJson(record.messages, kept, "record messages");
    sameJson(history.messages, kept, "history messages");
});

// --- S3b: each refusal answers its exact sentence, never the value sent, and writes nothing ---

const OBJ = "Refused: a saved session must be an object.";
const LIST = "Refused: a saved session's messages must be a list.";
const MSG = "Refused: a saved message must be an object.";
const invalid = (kind) => `Refused: a saved message has an invalid ${kind}.`;
const msgs = (...m) => (h) => base(h, { messages: m });
const call = (over) => ({ id: "c1", name: "click", arguments: "{}", ...over });
/** [row name, session builder (gets the hash), the exact error]. The marker rides in the bad field wherever the field can hold it. */
const refusals = [
    ["session not an object (a string)", () => MARK, OBJ],
    ["session not an object (an array)", () => [MARK], OBJ],
    ["messages not an array", (h) => base(h, { messages: { m: MARK } }), LIST],
    ["a message that is a string", msgs(MARK), MSG],
    ["a message that is an array", msgs([MARK]), MSG],
    ["role not allowed", msgs({ role: MARK, content: "x" }), invalid("role")],
    ["role admin", msgs({ role: "admin", content: "x" }), invalid("role")],
    ["content a number", msgs({ role: "user", content: 7 }), invalid("content")],
    ["content an object holding the marker", msgs({ role: "user", content: { m: MARK } }), invalid("content")],
    ["images holding the marker", msgs({ role: "user", content: "x", images: [MARK] }), invalid("images")],
    ["images an https url", msgs({ role: "user", content: "x", images: ["https://x/y.png"] }), invalid("images")],
    ["tool calls: arguments a number", msgs({ role: "assistant", content: null, tool_calls: [call({ name: MARK, arguments: 5 })] }), invalid("tool calls")],
    ["tool calls: id not a string", msgs({ role: "assistant", content: null, tool_calls: [call({ id: 5, name: MARK })] }), invalid("tool calls")],
    ["tool call id a number", msgs({ role: "tool", content: "x", tool_call_id: 12345 }), invalid("tool call id")],
    ["tool call id an object holding the marker", msgs({ role: "tool", content: "x", tool_call_id: { m: MARK } }), invalid("tool call id")],
    ["reasoning an object holding the marker", msgs({ role: "assistant", content: "x", reasoning: { m: MARK } }), invalid("reasoning")],
    ["sources a string", msgs({ role: "assistant", content: "x", sources: MARK }), invalid("sources")],
    ["tool calls: name not a string", msgs({ role: "assistant", content: null, tool_calls: [call({ name: { m: MARK } })] }), invalid("tool calls")],
    ["tool calls not a list (an object)", msgs({ role: "assistant", content: null, tool_calls: { m: MARK } }), invalid("tool calls")],
    ["images not a list", msgs({ role: "user", content: "x", images: `data:${MARK}` }), invalid("images")],
    ["images an element that is not a string", msgs({ role: "user", content: "x", images: [{ m: MARK }] }), invalid("images")],
];
for (const [i, [name, make, expected]] of refusals.entries()) {
    test(`S3b: refused with its exact sentence, nothing written: ${name}`, T, async () => {
        const w = world();
        const hash = `s3b${String(i).padStart(5, "0")}`;
        assert.equal(hasRecord(w, hash), false, "a record existed before the save");
        const r = await save(w, hash, make(hash));
        assert.equal(r?.error, expected, `got ${JSON.stringify(r)}`);
        assert.equal("data" in (r ?? {}), false, "a refusal also answered data");
        assert.equal(String(r?.error).includes(MARK), false, `the error echoes the value sent: ${r?.error}`);
        await sleep(300);
        assert.equal(hasRecord(w, hash), false, "a record was written");
        assert.equal(await historyOf(w, keyOf(A, hash), 2), null, "a history was written");
    });
}

// --- S4: a wrong-typed option is stored as null ---

test("S4: wrong-typed option fields are stored as null, a non-boolean save as true", T, async () => {
    const w = world();
    const r = await save(w, "s4000001", base("s4000001", { model: 5, numCtx: "x", think: "yes", toolIds: "a", maxTokens: {}, save: "yes" }));
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s4000001");
    assert.ok(record && history, "record or history missing");
    for (const [where, s] of [["record", record], ["history", history]]) {
        for (const k of ["model", "numCtx", "think", "toolIds", "maxTokens"]) assert.equal(s[k], null, `${where}.${k} is ${JSON.stringify(s[k])}`);
        assert.equal(s.save, true, `${where}.save`);
    }
});

test("S4: an extend or schema that is not a plain object, and a numGpu that is not a number, are stored as null", T, async () => {
    const w = world();
    const r = await save(w, "s4000002", base("s4000002", { extend: MARK, schema: [MARK], numGpu: "1" }));
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s4000002");
    assert.ok(record && history, "record or history missing");
    for (const [where, s] of [["record", record], ["history", history]]) for (const k of ["extend", "schema", "numGpu"]) assert.equal(s[k], null, `${where}.${k} is ${JSON.stringify(s[k])}`);
});

test("S4: a toolIds list holding a non-string, and a NaN or infinite number, are stored as null in the record and the history", T, async () => {
    const w = world();
    const hash = "s4000003";
    const r = await save(w, hash, base(hash, { toolIds: ["t1", 5], numCtx: NaN, numGpu: Infinity, maxTokens: -Infinity }));
    assert.equal(r?.data, true, JSON.stringify(r));
    // Both read raw: the JSON round trip turns NaN and Infinity into null, which would hide them.
    const record = w.bg.localStore[`ml_session_${keyOf(A, hash)}`];
    const history = await historyOf(w, keyOf(A, hash), 20, true);
    assert.ok(record && history, "record or history missing");
    for (const [where, s] of [["record", record], ["history", history]]) for (const k of ["toolIds", "numCtx", "numGpu", "maxTokens"]) assert.ok(s[k] === null, `${where}.${k} is ${String(s[k])}`);
});

test("S4: an option the page left out stays out of the record and the history", T, async () => {
    const w = world();
    const r = await save(w, "s4000004", { hash: "s4000004", messages: [{ role: "user", content: "hi" }] });
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s4000004");
    assert.ok(record && history, "record or history missing");
    for (const [where, s] of [["record", record], ["history", history]]) for (const k of ["model", "extend", "numCtx", "numGpu", "think", "schema", "toolIds", "maxTokens", "save"]) assert.equal(k in s, false, `${where} carries ${k}: ${JSON.stringify(s[k])}`);
});

// --- S5: what the one real sender (src/ml/ml-chat.ts) sends is stored as sent (green now, must stay green) ---

const user = (content, extra = {}) => ({ role: "user", content, ...extra });
const assistant = (content, extra = {}) => ({ role: "assistant", content, ...extra });
const s5 = [
    ["the default payload", () => senderPayload("s5000001", [user("hi"), assistant("hello")])],
    ["a system, user and assistant history", () => senderPayload("s5000002", [{ role: "system", content: "be brief" }, user("hi"), assistant("hello")])],
    ["a user turn with an image", () => senderPayload("s5000003", [user("look", { images: ["data:image/png;base64,AAAA"] }), assistant("seen")])],
    ["an assistant turn with sources", () => senderPayload("s5000004", [user("q"), assistant("a", { sources: [{ source: { name: "s" } }] })])],
    ["non-null options", () => senderPayload("s5000005", [user("hi"), assistant("hello")], { model: "m", extend: { a: 1 }, numCtx: 4096, numGpu: 1, think: true, schema: { type: "object" }, toolIds: ["t1"], maxTokens: 100 })],
    ["tool calls with string arguments", () => senderPayload("s5000006", [user("go"), assistant(null, { tool_calls: [{ id: "c1", name: "click", arguments: "{\"a\":1}" }] }), { role: "tool", content: "done", tool_call_id: "c1" }, assistant("ok")])],
    ["tool calls with object arguments", () => senderPayload("s5000007", [user("go"), assistant(null, { tool_calls: [{ id: "c1", name: "click", arguments: { a: 1 } }] }), { role: "tool", content: "done", tool_call_id: "c1" }, assistant("ok")])],
    // Images as the wire sends them: ml-vision.ts `_imageToDataUrl` passes any data: URL through, reads a typeless blob as
    // octet-stream, and resolves a failed blob read with null; nothing on the send path checks a type or a size.
    ["a typeless blob's image (octet-stream)", () => senderPayload("s5000008", [user("look", { images: ["data:application/octet-stream;base64,AAAA"] }), assistant("seen")])],
    ["a non-raster image (svg)", () => senderPayload("s5000009", [user("look", { images: ["data:image/svg+xml;base64,PHN2Zy8+"] }), assistant("seen")])],
    ["an image over 8 MB", () => senderPayload("s5000010", [user("look", { images: ["data:image/png;base64," + "A".repeat(8_000_000)] }), assistant("seen")])],
    ["a failed blob read (null)", () => senderPayload("s5000011", [user("look", { images: [null] }), assistant("seen")])],
];
for (const [name, make] of s5) {
    test(`S5 (green now): ${name} is stored and read back as sent`, T, async () => {
        const w = world();
        const session = make();
        const r = await save(w, session.hash, session);
        assert.equal(r?.data, true, JSON.stringify(r));
        sameJson(recordOf(w, session.hash), session, "the record differs from what was sent");
        const read = await w.bg.send({ type: "GET_SESSION", payload: { hash: session.hash } }, page());
        sameJson(read?.data, session, "GET_SESSION differs from what was sent");
        const history = await historyOf(w, keyOf(A, session.hash));
        assert.ok(history, "no history written");
        sameJson(history, session, "the history differs from what was sent");
    });
}

// --- S6: upgrade — a record an older build stored with extra keys ---

test("S6: a record already on disk with extra keys is read as stored, and a re-save files the filtered shape", T, async () => {
    const hash = "s6000001";
    const old = { ...base(hash), extra: { x: 1 }, files: [{ name: "a.pdf", pages: 3, sent: 1, doc: "v1", data: "v2" }], scrubbedFrom: 0 };
    const w = world({ [`ml_session_${keyOf(A, hash)}`]: old });
    // The first half is green now and must stay green: what an older build wrote is answered exactly as stored.
    const read = await w.bg.send({ type: "GET_SESSION", payload: { hash } }, page());
    sameJson(read?.data, old, "GET_SESSION did not answer the stored record as is");
    // The page re-saves what it read.
    const r = await save(w, hash, old);
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, hash);
    assert.ok(record && history, "record or history missing");
    for (const [where, s] of [["record", record], ["history", history]]) {
        for (const k of ["extra", "files", "scrubbedFrom"]) assert.equal(k in s, false, `the ${where} still carries ${k}`);
        assert.equal(s.messages.length, 2, `${where} messages`);
        assert.equal(s.model, "m", `${where} model`);
    }
});

test("S6: an old record holding an image of a kind cleanImages drops is resumed by ml.resumeChat, and its next save keeps it", T, async () => {
    const hash = "s6000002";
    const img = "data:application/octet-stream;base64,AAAA";
    const old = senderPayload(hash, [user("look", { images: [img] }), assistant("seen")], { model: "m" });
    const w = world({ [`ml_session_${keyOf(A, hash)}`]: old });
    // The page's ml.* against this worker: the session messages go to the real background, the model's reply is scripted.
    const pw = loadPageWorld({ onRuntimeMessage: (m) => (m.type === "FETCH_LLM" ? { data: "again" } : w.bg.send(m, page())) });
    const h = await pw.ml.resumeChat(hash);
    sameJson(h.messages, old.messages, "resumeChat read the old record as stored");
    await h.chat("next");
    let record = null;
    for (let i = 0; i < 40 && (record?.messages?.length ?? 0) < 4; i++) { await sleep(50); record = recordOf(w, hash); }
    assert.equal(record?.messages?.length, 4, `the next save was not stored: ${JSON.stringify(record)?.slice(0, 300)}`);
    sameJson(record.messages[0].images, [img], "the old turn's image is kept");
    assert.equal(record.messages[2].content, "next");
});

// --- S7: a nesting inside a sources entry changes nothing a rehydrate reads (green now, must stay green) ---
// `sources` entries are not shape-checked: they are stored as sent. A rehydrate reads only the record's TOP-LEVEL keys,
// so `files`, `scrubbedFrom` and `toolSeq` nested in an entry are inert, and none of them appears at the top level.

test("S7 (green now): worker-only keys nested in a sources entry are stored as sent, and none reaches the top level", T, async () => {
    const w = world();
    const nested = { files: [{ name: "a.pdf", pages: 1, sent: 1, doc: "v1", data: "v2" }], scrubbedFrom: 0, toolSeq: 9 };
    const sources = [{ source: { name: "s" }, ...nested }];
    const session = senderPayload("s7000001", [user("q"), assistant("a", { sources })]);
    const r = await save(w, "s7000001", session);
    assert.equal(r?.data, true, JSON.stringify(r));
    const { record, history } = await stored(w, "s7000001");
    assert.ok(record && history, "record or history missing");
    for (const [where, s] of [["record", record], ["history", history]]) {
        sameJson(s.messages[1].sources, sources, `${where}: the sources entry was not stored as sent`);
        for (const k of ["files", "scrubbedFrom", "toolSeq"]) assert.equal(k in s, false, `the ${where} carries ${k} at the top level`);
    }
});
