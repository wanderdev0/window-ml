// fetch-json-kind.test.mjs — a fetch_url JSON body the worker keeps as JSON makes the step's pointer a JSON value, so
// `ml.view.compile` binds it (PROVENANCE_TEMPLATES.md, slice 1): what is kept, where the tool's word about the kind is
// believed, the bound, and that the kept body is read and scrubbed on the one path an over-preview text body is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runOn } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { TokenStore, describeToken, shortType } = await import("../src/pointers/token-pipe.ts");
const { heldValues, viewCallFor, compiled } = await import("../src/sw/sw-view-compile.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");
const { loadPageWorld } = require("./helpers");

const T = { timeout: 60000 };
const HOTELS = "https://data.example/hotels.json";
const NOTES = "https://data.example/notes.txt";
const VALUE = { hotels: [{ name: "Harbour", stars: 4 }, { name: "Garden", stars: 3 }] };
const BODY = JSON.stringify(VALUE);
const TEMPLATE = "({ data }) => <Text>{data.hotels[0].name}</Text>";
const RUN = "runJ";
const NO_FORMS = async () => [];

/** One loop step whose tool answers `tr`; the pointer it minted. */
async function mintFrom(tr) {
    const store = new TokenStore();
    let turn = 0;
    await runAgentLoop("t", { tools: [{ name: "fetch_url", description: "", parameters: { type: "object", properties: {} } }], maxSteps: () => 4, toolTokens: true, runHash: RUN, tokenStore: store, claimValue: () => {} }, {
        callModel: async () => turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name: "fetch_url", arguments: { url: HOTELS } }] } : { content: "done", tool_calls: [] },
        runTool: async () => tr,
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => m.push({ role: "tool", content: result }),
    });
    return store.all()[0];
}
const HEAD = `Fetched ${HOTELS} — HTTP 200, type: json.\n\n`;

// --- the loop believes the tool's word only beside the stored whole it describes ---

test("textKind \"json\" types the pointer JSON only beside a textValue; alone, or beside none, the copy's shape decides as before", async () => {
    const withWhole = await mintFrom({ result: HEAD + BODY, textValue: "vk1", textChars: BODY.length, textKind: "json" });
    assert.equal(withWhole.kind, "json");
    assert.equal(withWhole.value, "vk1");
    const alone = await mintFrom({ result: HEAD + BODY, textKind: "json" });
    assert.equal(alone.kind, "text", "the word with no stored whole beside it is not read");
    assert.equal(alone.value, undefined);
    const noWord = await mintFrom({ result: HEAD + BODY, textValue: "vk2", textChars: BODY.length });
    assert.equal(noWord.kind, "text", "a kept body with no word stays text (today's over-preview fetch)");
    const otherWord = await mintFrom({ result: HEAD + BODY, textValue: "vk3", textChars: BODY.length, textKind: "table" });
    assert.equal(otherWord.kind, "text", "only the word \"json\" is read");
    // Positive control: the copy's own shape still types a JSON pointer with no word at all.
    const bare = await mintFrom({ result: BODY, textValue: "vk4", textChars: BODY.length });
    assert.equal(bare.kind, "json");
});

// --- the keep parses what it is asked to keep as JSON ---

test("storeText with json keeps only a body that parses; without it, any text is kept as before", async () => {
    const saved = { indexedDB: globalThis.indexedDB, chrome: globalThis.chrome };
    globalThis.indexedDB = new IDBFactory();
    globalThis.chrome = { storage: { sync: { get: async (d) => d }, local: { get: async (d) => d, set: async () => {} }, session: { get: async (d) => d, set: async () => {} } }, alarms: { create() {}, onAlarm: { addListener() {} } }, runtime: { onMessage: { addListener() {} } } };
    try {
        const { storeText } = await import("../src/sw/sw-values.ts");
        assert.match(await storeText(BODY, HOTELS, { json: true }) ?? "", /^v[0-9a-f]+$/, "JSON is kept");
        for (const bad of ["not json", "{\"a\":", "", "undefined"]) assert.equal(await storeText(bad, HOTELS, { json: true }), undefined, JSON.stringify(bad));
        assert.match(await storeText("not json", NOTES) ?? "", /^v[0-9a-f]+$/, "positive control: as text, the same body is kept");
    } finally { globalThis.indexedDB = saved.indexedDB; globalThis.chrome = saved.chrome; }
});

// --- the real worker: fetch_url, the value store, an exec's ml.view ---

const compileFrom = (fetchArgs, extra = {}) => runOn("userScripts", [(id) => `return await ml.view.compile(${JSON.stringify(TEMPLATE)}, "@tool:${id}")`], {
    fetches: [{ url: HOTELS, token: "hotels", ...fetchArgs }], bodies: { [HOTELS]: BODY, ...(extra.bodies ?? {}) }, types: { [HOTELS]: "application/json" }, ...extra,
});

/** The value store's rows, from the worker's own test hook. */
const rowsOf = async (r) => r.bg.context.__mlValues.rows();
/** The exec's answer: its returned value, the isolated-world note after it dropped. */
const answer = (r) => r.results[0].split("\n\n(Ran in an isolated world")[0];
/** The body fetch_url keeps for a JSON answer: the pretty print it shows the model, without its head. */
const KEPT = JSON.stringify(VALUE, null, 2);

test("the worker's fetch_url of a JSON body far under the preview keeps it as one row, and an exec's ml.view.compile over its pointer compiles", T, async () => {
    const r = await compileFrom({});
    const a = JSON.parse(answer(r));
    assert.match(a.view ?? "", /^@view:[0-9a-f]{7}$/, `a view id: ${answer(r)}`);
    assert.equal(a.handle, `@tool:${r.ids[0]}`);
    const rows = await rowsOf(r);
    assert.equal(rows.length, 1, "one row: the body is kept once");
    assert.equal(rows[0].format, "text", "the same format an over-preview text body is kept in");
    assert.equal(rows[0].source, HOTELS);
    assert.equal(rows[0].bytes, KEPT.length, "the pretty-printed body, not the model's copy with its head");
});

test("a piped JSON fetch, and a short text body, are kept as before (not at all), and a compile over them answers that they hold text", T, async () => {
    const piped = await compileFrom({ pipe: "head -3" });
    assert.match(answer(piped), /holds text, not JSON/, answer(piped));
    assert.deepEqual(await rowsOf(piped), [], "a piped body under the preview is not kept");
    // A pipe that passes the WHOLE body through: its output still parses, so only the pipe check keeps it from being kept
    // as JSON; a JSON pointer is the unpiped body's alone.
    const whole = await compileFrom({ pipe: "head -100" });
    assert.match(answer(whole), /holds text, not JSON/, answer(whole));
    assert.deepEqual(await rowsOf(whole), [], "a piped body that parses whole is not kept either");
    const notes = await runOn("userScripts", [(id) => `return await ml.view.compile(${JSON.stringify(TEMPLATE)}, "@tool:${id}")`], {
        fetches: [{ url: NOTES, token: "notes" }], bodies: { [NOTES]: "short notes" }, types: { [NOTES]: "text/plain" },
    });
    assert.match(answer(notes), /holds text, not JSON/, answer(notes));
    assert.deepEqual(await rowsOf(notes), [], "a short text body is not kept");
});

// --- the bound: the value store's budget, whole or not at all ---

test("a JSON body exactly at the store's budget is kept and compiles; one byte over, it is refused and the pointer stays text, never half-kept", T, async () => {
    const mb = (bytes) => bytes / (1024 * 1024);
    const at = await compileFrom({}, { configExtra: { valueStoreBudgetMB: mb(KEPT.length) } });
    assert.match(answer(at), /"view":"@view:/, `at the bound: ${answer(at)}`);
    assert.equal((await rowsOf(at))[0]?.bytes, KEPT.length);
    const over = await compileFrom({}, { configExtra: { valueStoreBudgetMB: mb(KEPT.length - 1) } });
    assert.match(answer(over), /holds text, not JSON/, `over the bound: ${answer(over)}`);
    assert.deepEqual(await rowsOf(over), [], "nothing of it is stored");
});

// --- the kept body is read and scrubbed as an over-preview text body is ---

test("a registered secret in a kept JSON body reaches code faked, exactly as one in an over-preview text body does", T, async () => {
    const SECRET = `ghp_${"k3Y".repeat(12)}`;
    const json = JSON.stringify({ hotels: [{ name: `Harbour ${SECRET}`, stars: 4 }] });
    const text = `${"padding line\n".repeat(400)}marker ${SECRET}\n`;   // past the 4,000-character preview
    const read = (label) => `const t = await ml.dereference('@tool:"${label}"'); return { secret: String(t).includes(${JSON.stringify(SECRET)}), marker: /Harbour|marker/.test(String(t)) };`;
    const r = await runOn("userScripts", [() => `${read("hotels")}`, () => `${read("notes")}`], {
        fetches: [{ url: HOTELS, token: "hotels" }, { url: NOTES, token: "notes" }],
        bodies: { [HOTELS]: json, [NOTES]: text }, types: { [HOTELS]: "application/json", [NOTES]: "text/plain" },
        localExtra: { ml_secret_registry: [{ name: "gh", value: SECRET }] },
    });
    const [hotels, notes] = r.results.map((x) => JSON.parse(x.split("\n\n(Ran in an isolated world")[0]));
    assert.deepEqual(notes, { secret: false, marker: true }, "control: the over-preview text body's read is faked");
    assert.deepEqual(hotels, notes, "the kept JSON body's read is faked the same way");
    const rows = await rowsOf(r);
    assert.deepEqual(rows.map((x) => [x.source, x.format]).sort(), [[HOTELS, "text"], [NOTES, "text"]], "one row each, in the one store and format");
});

// --- the upgrade: a pointer minted before this change ---

test("UPGRADE: an old fetch_url pointer typed text, whose stored whole is JSON, still reads, and compile still answers that it holds text", async () => {
    // What the old code wrote for a JSON body past the preview: a text pointer naming the kept body, kind by the copy's head.
    const store = new TokenStore();
    const old = { id: "a1b2c3d", tool: "fetch_url", kind: "text", out: HEAD + KEPT.slice(0, 40), value: "vold", in: JSON.stringify({ url: HOTELS }), t: 0, step: 1, seq: 1 };
    store.note(old);
    const readStored = async (key) => { if (key !== "vold") throw new Error("not held"); return KEPT; };
    const r = await viewCallFor({ runHash: RUN, seq: 3 }, heldValues(store, readStored, NO_FORMS))(TEMPLATE, "@tool:a1b2c3d");
    assert.ok(!compiled(r));
    assert.match(r.errors[0].text, /^@tool:a1b2c3d holds text, not JSON/);
    assert.equal(await readStored(store.get("a1b2c3d").value), KEPT, "its stored whole still reads");
    assert.match(describeToken({ ...store.get("a1b2c3d"), full: KEPT }), /^text, /, "and is still described as text");
});

// --- what the model reads about the pointer: before and after ---

test("the model-facing description of the same kept body: text before, JSON after", () => {
    const before = { id: "a1b2c3d", tool: "fetch_url", kind: "text", out: HEAD + KEPT, full: KEPT, t: 0, step: 1 };
    const after = { ...before, kind: "json" };
    const lines = KEPT.split("\n").length;
    assert.equal(describeToken(before), `text, ${KEPT.length} chars / ${lines} lines`);
    assert.equal(describeToken(after), `JSON, ${KEPT.length} chars`);
    // A candidate list shows the pointer as the store has it, without the whole read in: the model's copy's length.
    const { full: _b, ...listedBefore } = before, { full: _a, ...listedAfter } = after;
    assert.equal(shortType(listedBefore), `text ${(HEAD + KEPT).length.toLocaleString()} chars`);
    assert.equal(shortType(listedAfter), "json");
});

/** The real fetch_url tool, FETCH_URL answering `answer`, with a keep that records what it was asked; then one loop step
 *  over its result with the fields the run host passes for a worker-run tool. */
async function toolThroughLoop(answer) {
    const world = loadPageWorld({ config: { model: "m" }, onRuntimeMessage: (m) => m.type === "FETCH_URL" ? answer : undefined });
    const asked = [];
    world.ml._keepText = async (text, source, o) => { asked.push(JSON.parse(JSON.stringify({ source, o: o ?? null }))); return `vk${asked.length}`; };
    const out = await world.ml.fetchTool().run({ url: HOTELS });
    const content = typeof out === "string" ? out : out.content;
    const p = await mintFrom({ result: content, ...(typeof out === "object" && out.textValue ? { textValue: out.textValue, textChars: out.textChars, ...(out.textKind ? { textKind: out.textKind } : {}) } : {}) });
    return { asked, content, p, out };
}

// --- a fetch the privacy gate refuses keeps nothing ---

test("PRIVACY: a fetch gate 8 refuses keeps nothing and mints no pointer; the same JSON fetched is kept (positive control)", async () => {
    // Under "all tabs" a run cannot use a tab at all, so the refusal is driven at the one place the tool meets it: ml.fetch
    // answering the gate's error (sw-fetch.ts fetchUrlFor, privacy-mode-gates.test.mjs gate 8). A keep moved before the
    // fetch's answer would be asked here.
    const refused = await toolThroughLoop({ error: PRIVACY_REFUSAL });
    assert.match(refused.content, /^Error: Privacy mode is on/, refused.content);
    assert.deepEqual(refused.asked, [], "the keep was never asked");
    assert.equal(refused.p, undefined, "a refused fetch mints no pointer");
    const open = await toolThroughLoop({ data: { url: HOTELS, status: 200, ok: true, type: "json", text: BODY, json: VALUE } });
    assert.deepEqual(open.asked, [{ source: HOTELS, o: { json: true } }]);
    assert.equal(open.p.kind, "json");
});

// --- a body the fetch cut at its read cap is never kept as JSON ---

test("TRUNCATED: a body cut at the read cap is never kept as JSON, even when the cut text parses", async () => {
    // At the tool: a fetch result saying truncated, even one carrying a parsed `json`, is not kept.
    const cut = await toolThroughLoop({ data: { url: HOTELS, status: 200, ok: true, type: "json", text: BODY, json: VALUE, truncated: true } });
    assert.deepEqual(cut.asked, [], "the keep was never asked");
    assert.equal(cut.p.kind, "text");
    assert.equal(cut.p.value, undefined);
});

test("TRUNCATED, the real worker: JSON padded past the 8,000,000-character read cap, whose cut prefix parses, is kept nowhere and compiles as text", T, async () => {
    const padded = BODY + " ".repeat(8_000_100);   // the cut keeps BODY and spaces: valid JSON, and still not whole
    assert.doesNotThrow(() => JSON.parse(padded.slice(0, 8_000_000)), "control: the cut text parses");
    const r = await compileFrom({}, { bodies: { [HOTELS]: padded } });
    assert.match(answer(r), /holds text, not JSON/, answer(r).slice(0, 300));
    assert.deepEqual(await rowsOf(r), [], "nothing kept");
});

// --- the dereference header, small JSON: before and after ---

test("an unpiped dereference of a small fetched JSON: the header names the tool and label (never the URL) before and after; the read is the body without the Fetched head", async () => {
    const PRETTY = JSON.stringify(VALUE, null, 2);
    const content = `${HEAD}${PRETTY}`;
    const derefOf = async (tr) => {
        const store = new TokenStore();
        const msgs = [];
        let turn = 0;
        await runAgentLoop("t", { tools: [{ name: "fetch_url", description: "", parameters: { type: "object", properties: {} } }, { name: "dereference", description: "", parameters: { type: "object", properties: {} } }], maxSteps: () => 4, toolTokens: true, runHash: RUN, tokenStore: store, claimValue: () => {}, readText: async (k) => { if (k !== "vsmall") throw new Error("not held"); return PRETTY; } }, {
            callModel: async () => [
                { content: "", tool_calls: [{ id: "c1", name: "fetch_url", arguments: { url: HOTELS, token: "hotels" } }] },
                { content: "", tool_calls: [{ id: "c2", name: "dereference", arguments: { token: '@tool:"hotels"' } }] },
            ][turn++] ?? { content: "done", tool_calls: [] },
            runTool: async (name) => name === "fetch_url" ? tr : { result: "" },
            autoApprove: () => "readonly",
            buildMessages: (task) => [{ role: "user", content: task }],
            pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
            pushToolResult: (m, c, result) => { msgs.push(result); m.push({ role: "tool", content: result }); },
        });
        return msgs[1];
    };
    const before = await derefOf({ result: content });
    const after = await derefOf({ result: content, textValue: "vsmall", textChars: PRETTY.length, textKind: "json" });
    const head = (t) => t.split("\n")[0];
    assert.match(head(before), /^@tool:[0-9a-f]{7} \(fetch_url: "hotels"\) — text, \d+ chars \/ \d+ lines, /, before);
    assert.match(head(after), /^@tool:[0-9a-f]{7} \(fetch_url: "hotels"\) — JSON, \d+ chars, /, after);
    assert.ok(!head(before).includes(HOTELS) && !head(after).includes(HOTELS), "neither header names the URL");
    assert.ok(before.includes("Fetched "), "before: the read is the step's copy, head included");
    assert.ok(!after.includes("Fetched "), "after: the read is the body alone");
    assert.ok(after.includes(PRETTY.split("\n")[1]), "after: the body is there");
    console.log(`BEFORE_AFTER ${JSON.stringify({ before: before.slice(0, 400), after: after.slice(0, 400) })}`);
});
