// redteam-step-renderers — the red-team rows for the file-type renderers of a cell's edits (FILE_ATTACHMENTS.md,
// "File-type renderers for a cell's edits" and "Red-team rows", slice 2): a registered value never shows in a stored
// head or in a drawn view, a head is bounded and counted, a hidden file and a header past the bound keep no head, and
// no head crosses to a page, a hub or a backfill. Rows fail first while the rule does not hold.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";
import { wireRun, SITE } from "./ml-wire-harness.mjs";
import { fsOver } from "./ml-fs-harness.mjs";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { SESSION_CONTRACT_VERSION } from "../src/session/session-host.ts";
import { device, hex } from "./fixtures/hub-harness.mjs";
import { stepEdits, STEP_EDITS_ROWS_MAX_BYTES, STEP_EDITS_HEAD_MAX_BYTES, STEP_EDITS_ROW_FILES_MAX } from "../src/session/step-edits.ts";
import { valueForms } from "../src/secret-registry.ts";

// The row is drawn in a DOM: jsdom's globals first, then preact and the views.
const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { StepEditsRow } = await import("../src/sidebar/transcript/step-edits-row.tsx");
const { renderFile, extOf } = await import("../src/sidebar/transcript/file-renderers.ts");

const { generateIdentity } = await import("../src/hub/keys.ts");
const { ChannelKey, StreamReader, Receiver } = await import("../src/hub/seal.ts");
const { Role } = await import("../src/hub/wire.ts");
const { SessionPublisher } = await import("../src/hub/runtime/session-publisher.ts");
const { eventsChannel, keysChannel, decodeStreamFrame } = await import("../src/hub/runtime/session-relay.ts");

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey, runIdOf } = require("./helpers");

const T = { timeout: 30000 };
const enc = new TextEncoder();
const S = "s1";
const bytesOf = (rows) => enc.encode(JSON.stringify(rows)).length;
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/** Count every own key named `key` anywhere in `x` (cross-realm safe). */
function countKey(x, key, seen = new Set()) {
    if (!x || typeof x !== "object" || seen.has(x)) return 0;
    seen.add(x);
    if (Array.isArray(x)) return x.reduce((n, v) => n + countKey(v, key, seen), 0);
    let n = Object.prototype.hasOwnProperty.call(x, key) ? 1 : 0;
    for (const v of Object.values(x)) n += countKey(v, key, seen);
    return n;
}

const mount = () => { const el = document.createElement("div"); document.body.appendChild(el); return el; };
/** Draw `edits` in an opened StepEditsRow and give back the root (the caller unmounts). */
async function draw(edits) {
    const root = mount();
    render(h(StepEditsRow, { edits, defaultOpen: true }), root);
    await flush(3);
    return root;
}
const unmount = (root) => { render(null, root); root.remove(); };
const gridOf = (root) => root.querySelector(".r-df-table");
const lineOf = (root) => root.querySelector(".dline-add, .dline-del");

// --- the cell's close, over the real store (the ranged-reader-cell rig, trimmed) ---

/** A reader over a fresh store with the cell's close bounded. */
function rig(o = {}) {
    const hh = fsOver({ agent: true, sessions: { [S]: [] }, ...o });
    const chan = () => {
        const ch = hh.reader.openChannel("files");
        ch.setSession(S);
        const close = ch.cellClose.bind(ch);
        ch.cellClose = (sc) => Promise.race([close(sc), new Promise((_, rej) => { const t = setTimeout(() => rej(new Error("timed out: cellClose")), 3000); t.unref?.(); })]);
        return ch;
    };
    return { ...hh, chan };
}
async function write(ch, files) {
    const t = await ch.begin();
    for (const [path, data] of files) {
        const { wfd } = await ch.openWrite(`agent/${path}`, "w", t);
        await ch.write(wfd, 0, typeof data === "string" ? enc.encode(data) : data);
        await ch.closeWrite(wfd);
    }
    await ch.commitTx(t);
}
async function unlink(ch, path) { const t = await ch.begin(); await ch.unlink(`agent/${path}`, t); await ch.commitTx(t); }

/** A cell that creates `agent/<name>` with `text`, stored as the step's `edits`. */
async function newStored(o, name, text) {
    const r = rig(o);
    const ch = r.chan();
    const scope = ch.cellOpen();
    await write(ch, [[name, text]]);
    const stored = stepEdits(await ch.cellClose(scope));
    ch.dispose();
    return stored;
}
/** A cell that edits an existing `agent/<name>` from `before` to `after`, stored as the step's `edits`. */
async function editedStored(o, name, before, after) {
    const r = rig(o);
    const ch = r.chan();
    await r.put(S, `agent/${name}`, before);
    const scope = ch.cellOpen();
    await write(ch, [[name, after]]);
    const stored = stepEdits(await ch.cellClose(scope));
    ch.dispose();
    return stored;
}
/** A file of one header line (line 1), 19 unchanged data rows and a last line that differs: [before, after]. */
function deep(hdr, rows, beforeTail, afterTail) {
    return [[hdr, ...rows, beforeTail].join("\n") + "\n", [hdr, ...rows, afterTail].join("\n") + "\n"];
}
const dataRows = (cols, sep = ",") => Array.from({ length: 19 }, (_, i) => `r${i + 1}${sep}${Array.from({ length: cols - 1 }, () => "a").join(sep)}`);

// --- 1. a registered value never shows in head or the grid ---

const VALUE = "sk-live-0123456789abcdef";
const MASK = "*".repeat(VALUE.length);
const FORMS = [{ find: VALUE, put: "[REDACTED:K]" }];

test("R1 a registered value in a CSV header or cell never shows in the stored head or in the grid", T, async () => {
    // (a) a new CSV holding the value in its header and two cells: the rows hold line 1, so no head is stored, and the
    // grid draws under the masked header with no value in it.
    const sa = await newStored({ forms: FORMS }, "new.csv", `id,${VALUE},note\n1,${VALUE},x\n2,y,${VALUE}\n`);
    const fa = sa?.files?.[0];
    assert.ok(fa?.rows?.length, `control: the cell's entry has rows: ${JSON.stringify(sa)}`);
    assert.equal("head" in fa, false, `a head is stored though the rows hold line 1: ${JSON.stringify(fa.head)}`);
    assert.ok(!JSON.stringify(sa).includes(VALUE), "the registered value is in the stored entry");
    assert.ok(renderFile(extOf(fa.path), { form: "rows", rows: fa.rows, head: fa.head }), "control: a CSV whose masking keeps every record's shape draws its grid");
    const rootA = await draw(sa);
    assert.ok(gridOf(rootA), `no grid drawn for the masked new CSV: ${rootA.innerHTML.slice(0, 400)}`);
    assert.ok(!rootA.textContent.includes(VALUE), "the registered value is in the drawn grid");
    assert.ok(rootA.textContent.includes(MASK), "control: the masked value is drawn");
    assert.ok(rootA.textContent.includes("id") && rootA.textContent.includes("note"), "control: the header and the other cells are drawn");
    unmount(rootA);

    // (b) a CSV edited 20 lines down away from line 1, the value in the header and in the changed cell: the stored head
    // is the masked line 1, and the grid drawn from it shows stars, never the value.
    const hdr = `id,${VALUE},note`;
    const rows = Array.from({ length: 18 }, (_, i) => `r${i + 1},a,n`);
    const [before, after] = deep(hdr, rows, "r20,old,last", `r20,${VALUE},last`);
    const sb = await editedStored({ forms: FORMS }, "long.csv", before, after);
    const fb = sb?.files?.[0];
    assert.ok(fb?.rows?.length, `control: the edited entry has rows: ${JSON.stringify(sb)}`);
    assert.equal(fb.head, `id,${MASK},note`, "the stored head is not the masked first line");
    assert.ok(!JSON.stringify(sb).includes(VALUE), "the registered value is in the stored entry or head");
    const rootB = await draw(sb);
    assert.ok(gridOf(rootB), `no grid drawn under the stored masked header: ${rootB.innerHTML.slice(0, 400)}`);
    assert.ok(!rootB.textContent.includes(VALUE), "the registered value is in the drawn grid");
    assert.ok(rootB.textContent.includes(MASK), "control: the masked value is drawn in the header and the changed cell");
    unmount(rootB);

    // (c) a deleted CSV holding the value in its header: the rows hold every line, so no head is stored, and the view
    // shows no value.
    const r = rig({ forms: FORMS });
    const ch = r.chan();
    await r.put(S, "agent/gone.csv", `id,${VALUE},note\n` + Array.from({ length: 5 }, (_, i) => `r${i + 1},a,n`).join("\n") + "\n");
    const scope = ch.cellOpen();
    await unlink(ch, "gone.csv");
    const sc = stepEdits(await ch.cellClose(scope));
    ch.dispose();
    const fc = sc?.files?.[0];
    assert.equal(fc?.change, "deleted", `control: the deleted file is in the edits: ${JSON.stringify(sc)}`);
    assert.ok(fc?.rows?.length, "control: the deleted entry has rows");
    assert.equal("head" in fc, false, `a head is stored for a deleted file whose rows hold line 1: ${JSON.stringify(fc.head)}`);
    assert.ok(!JSON.stringify(sc).includes(VALUE), "the registered value is in the stored entry");
    assert.ok(JSON.stringify(sc).includes(MASK), "control: the masked value is in the rows");
    const rootC = await draw(sc);
    assert.ok(!rootC.textContent.includes(VALUE), "the registered value is drawn for the deleted file");
    unmount(rootC);
});

// --- 2. a header past the bound gives no head, only the line rows ---

test("R2 a header past the head bound gives no head, only the line rows", T, async () => {
    const at = "h".repeat(STEP_EDITS_HEAD_MAX_BYTES - 4) + ",b,c";
    assert.equal(enc.encode(at).length, STEP_EDITS_HEAD_MAX_BYTES, "fixture: the header is the bound in bytes");
    const row3 = (i) => `r${i},a,b`;
    const [bAt, aAt] = deep(at, Array.from({ length: 19 }, (_, i) => row3(i + 1)), "r20,a,b", "r20,p,q");
    const sAt = await editedStored({}, "at.csv", bAt, aAt);
    const fAt = sAt?.files?.[0];
    assert.equal(fAt?.head, at, "a header of exactly the bound is not stored as head");
    const rootAt = await draw(sAt);
    assert.ok(gridOf(rootAt), `control: the entry with a stored header draws its grid: ${rootAt.innerHTML.slice(0, 400)}`);
    assert.ok(rootAt.textContent.includes("r20") && rootAt.textContent.includes("p"), "control: the changed record is drawn");
    unmount(rootAt);

    // one byte more: no head stored, the entry keeps its rows, and the row draws the line view with no grid.
    const over = "h".repeat(STEP_EDITS_HEAD_MAX_BYTES - 3) + ",b,c";
    assert.equal(enc.encode(over).length, STEP_EDITS_HEAD_MAX_BYTES + 1, "fixture: one byte past the bound");
    const [bOver, aOver] = deep(over, Array.from({ length: 19 }, (_, i) => row3(i + 1)), "r20,a,b", "r20,p,q");
    const sOver = await editedStored({}, "over.csv", bOver, aOver);
    const fOver = sOver?.files?.[0];
    assert.ok(fOver?.rows?.length, `control: the entry keeps its rows: ${JSON.stringify(sOver)}`);
    assert.equal("head" in fOver, false, "a header one byte past the bound is stored as head");
    assert.ok(!JSON.stringify(sOver).includes("hhhhhhhh"), "the over-bound header's text is in the stored entry");
    assert.equal(renderFile(extOf(fOver.path), { form: "rows", rows: fOver.rows, head: fOver.head }), null, "the entry drew a grid with no header");
    const rootOver = await draw(sOver);
    assert.equal(gridOf(rootOver), null, "the over-bound entry drew a grid");
    assert.ok(lineOf(rootOver), `no line rows drawn: ${rootOver.innerHTML.slice(0, 400)}`);
    assert.ok(rootOver.querySelector(".dline-add")?.textContent.includes("r20,p,q"), "the changed line is not among the line rows");
    unmount(rootOver);

    // the bound counts UTF-8 bytes, not characters: 1366 three-byte characters are 4098 bytes (under the bound in
    // characters), and store no head.
    const euro = "€".repeat(1366);
    assert.equal(enc.encode(euro).length, STEP_EDITS_HEAD_MAX_BYTES + 2, "fixture: 4098 UTF-8 bytes");
    assert.ok(euro.length < STEP_EDITS_HEAD_MAX_BYTES, "fixture: under the bound counted in characters");
    const [bEu, aEu] = deep(euro, Array.from({ length: 19 }, (_, i) => `r${i + 1}`), "r20", "r20x");
    const sEu = await editedStored({}, "euro.csv", bEu, aEu);
    const fEu = sEu?.files?.[0];
    assert.ok(fEu?.rows?.length, `control: the entry keeps its rows: ${JSON.stringify(sEu)}`);
    assert.equal("head" in fEu, false, "a header past the bound in UTF-8 bytes (under it in characters) is stored as head");
    assert.ok(!JSON.stringify(sEu).includes("€"), "the over-bound header's text is in the stored entry");
});

// --- 3. head never reaches a page's dump, an admitted event, a hub event or a backfill ---

const HEAD_CANARY = "HEADCANARY-3q";
/** A stored step's `edits` whose canary is ONLY in the stored head: the rows hold none of it. */
const EDITS_HEAD = { files: [{ path: "agent/h.csv", change: "edited", before: 10, after: 20, head: `id,${HEAD_CANARY},name`, rows: [{ kind: "add", text: "20,b,c", b: 20 }] }], more: 1 };
const HUB_HASH = "aaaa0003";
const LIMIT = 1 << 20;
const hubStep = (over = {}) => ({ kind: "agent-step", id: HUB_HASH, ts: 1, save: true, session: { hash: HUB_HASH, turn: 0 }, step: 1, seq: 1, tool: "python_exec", arguments: { code: "x = 1" }, result: "RESULT-OK", edits: EDITS_HEAD, ...over });

const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const EXT = { url: "chrome-extension://test/chat.html" };
const SITE_ORIGIN = "https://site.example";
const SITE_PAGE = { tab: { id: SITE.id, url: SITE.url, title: SITE.title }, url: SITE.url, origin: SITE_ORIGIN };
const PAGE = { id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" };
const PAGE_SENDER = { tab: { id: PAGE.id, url: PAGE.url, title: PAGE.title }, url: PAGE.url, origin: SITE_ORIGIN, frameId: 0 };
const K = (id, hash) => pageKey(`https://site${id}.example`, hash);
const ev = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const dumpedStep = (r) => r?.data?.debug?.find((e) => e?.kind === "agent-step" && e.tool === "python_exec" && typeof e.result === "string" && e.result.length > 0);

function openIndex(bg, key) {
    const port = bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    port.send({ type: "events", sub: 1, hash: key });
    const streamed = () => port.messages.filter((m) => m.type === "stream" && m.message.type === "event").map((m) => m.message.event);
    return { port, streamed };
}
function openPanel(bg, tabId) {
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId });
    return panel;
}

/** A worker-built run whose python_exec cell answers each asked-for-edits call with {@link EDITS_HEAD}. */
async function runWithHead(opts = {}) {
    const seen = [];
    const answer = (msg) => (msg?.edits === true ? { ok: true, value: 7, stdout: "", edits: EDITS_HEAD } : { ok: true, value: 7, stdout: "" });
    const r = await wireRun(async () => {}, { calls: [{ name: "python_exec", args: { code: "print(1)" } }], pyAnswer: answer, onEvent: (e) => seen.push(e), ...opts });
    const st = seen.find((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e?.edits);
    return { ...r, seen, st };
}

/** A run the page built (START_RUN with `rebuild`) whose one python_exec call is delegated to the page, which answers `answer`. */
async function pageBuiltRun(answer) {
    const name = "python_exec", bodies = [], delegated = [];
    const bg = loadBackground({
        config: { ...config, model: "m", cdp: false },
        openTabs: [PAGE],
        onFetch: async (c) => {
            if (c.url.endsWith("/api/show")) return jsonResponse({ capabilities: ["completion", "tools"], model_info: {} });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(c.body);
            return bodies.length === 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify({ code: "print(1)", mode: "readonly" }) } }] }, finish_reason: "tool_calls" }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_tab, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = JSON.parse(JSON.stringify(msg.payload));
            if (p.geometry || p.finish || p.renderOnly || p.precheck) return { result: "" };
            delegated.push(p.name);
            return answer;
        },
    });
    const tool = { name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] };
    void bg.send({ type: "START_RUN", payload: { runId: runIdOf("page-run"), task: "do it", systemPrompt: "sys", tools: [tool], model: "m", think: null, maxSteps: 5, surface: "off", toolTokens: true, autoApprovePython: true,
        rebuild: { toolNames: [name], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, PAGE_SENDER);
    for (let i = 0; i < 3000 && bodies.length < 2; i++) {
        for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
        await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 30));
    return { bg, runId: runIdOf("page-run"), delegated };
}

/** A SessionPublisher over a recording hub, and a reader for what it sealed (no hub process). */
async function wire() {
    const root = await generateIdentity();
    const rt = await device(root, Role.ROLE_RUNTIME, [], "laptop");
    const phone = await device(root, Role.ROLE_CLIENT, ["view"], "phone");
    const channels = await ChannelKey.generate();
    const out = [];
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (channel, payload) => out.push({ channel: hex(channel), payload }) };
    const pub = new SessionPublisher(hub, channels, rt.principal);
    await pub.deviceOnline({ id: hex(phone.principal), scopes: ["view"], recipient: { principal: phone.principal, agreementKey: phone.agreement.publicKey } });
    const receiver = await Receiver.create(phone.identity, phone.agreement, root.publicKey);
    async function sent(events) {
        for (const [i, event] of events.entries()) await pub.publish(HUB_HASH, { type: "event", v: 1, session: { runtime: "rt", hash: HUB_HASH }, epoch: "w1.0", cursor: i + 1, event });
        const keys = hex(await keysChannel(channels, HUB_HASH)), evs = hex(await eventsChannel(channels, HUB_HASH));
        const grant = out.find((f) => f.channel === keys);
        const reader = new StreamReader(await receiver.openGrant(rt.principal, grant.payload, Date.now()));
        const msgs = [];
        for (const f of out.filter((x) => x.channel === evs)) msgs.push(decodeStreamFrame((await reader.open(f.payload)).batch));
        return msgs;
    }
    return { sent };
}

/** A command handler over a real index holding one saved session whose stored history is `events`. */
function world(events) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    const deps = {
        runtime: "local", index,
        describe: () => ({ kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } }),
        storedEvents: async () => events,
        now: () => 42,
    };
    index.ingest({ kind: "agent", id: HUB_HASH, ts: 1, save: false, session: { hash: HUB_HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 7, trusted: true });
    index.markSaved(HUB_HASH);
    return createCommandHandler(deps);
}
const BACKFILL = { type: "session.backfill", session: { runtime: "local", hash: HUB_HASH } };

test("R3 a stored head never reaches a page's dump, an admitted event, a hub event or a backfill", T, async () => {
    // (a) a page's dump: a worker-built run's step really carries its head in the tab's ring, and the page's dump of that
    // tab carries neither the head nor its text; the same for a page-built run whose page answered a forged head.
    const worker = await runWithHead({ siteGate: false });
    assert.ok(worker.st?.edits?.files?.some((f) => String(f.head ?? "").includes(HEAD_CANARY)), `fixture: the worker's python_exec step carries its head (${JSON.stringify(worker.st?.edits)})`);
    const panel = openPanel(worker.bg, SITE.id);
    await flush();
    const replay = panel.messages.find((m) => Array.isArray(m?.replay))?.replay;
    assert.ok(JSON.stringify(replay ?? []).includes(HEAD_CANARY), "control: the worker-built run's step with its head is in the tab's ring");
    const d1 = await worker.bg.send({ type: "DUMP_EVENTS" }, SITE_PAGE);
    assert.ok(Array.isArray(d1?.data?.debug), "control: the dump has its debug list");
    assert.equal(countKey(d1, "head"), 0, "a head key is in the page's dump of a worker-built run");
    assert.equal(countKey(d1, "edits"), 0, "an edits key is in the page's dump of a worker-built run");
    assert.ok(!JSON.stringify(d1).includes(HEAD_CANARY), "the head's text reached the page's dump of a worker-built run");

    const p = await pageBuiltRun({ result: "PAGE-SAID", edits: EDITS_HEAD });
    assert.ok(p.delegated.includes("python_exec"), `control: the call was delegated to the page (${JSON.stringify(p.delegated)})`);
    const d2 = await p.bg.send({ type: "DUMP_EVENTS" }, PAGE_SENDER);
    const st2 = dumpedStep(d2);
    assert.ok(st2, `control: the dump carries the worker-written python_exec step (${JSON.stringify(d2?.data?.debug?.map((e) => e?.kind))})`);
    assert.ok(st2.result.includes("PAGE-SAID"), "control: the step's result is kept");
    assert.equal(countKey(d2, "head"), 0, "a head key is in the page's dump of a page-built run");
    assert.equal(countKey(d2, "edits"), 0, "an edits key is in the page's dump of a page-built run");
    assert.ok(!JSON.stringify(d2).includes(HEAD_CANARY), "the page's forged head is in the page's dump");

    // (b) an admitted event: the page's own lifecycle event for the hosted session, carrying the forged edits with a
    // head, is admitted with no edits and no head.
    const H2 = p.runId;
    const hostKey = openIndex(p.bg, K(PAGE.id, H2));
    const hostRaw = openIndex(p.bg, H2);
    await p.bg.send({ type: "ML_SESSION_EVENT", event: ev(H2, "agent-result", { summary: "HOSTS-RESULT", steps: 1, hitCap: false, error: null, edits: EDITS_HEAD }) }, PAGE_SENDER);
    await flush(20);
    const got = [...hostKey.streamed(), ...hostRaw.streamed()];
    const res = got.find((e) => e?.kind === "agent-result" && e.summary === "HOSTS-RESULT");
    assert.ok(res, `control: the page's lifecycle event for the hosted session was admitted (${JSON.stringify(got.map((e) => e?.kind))})`);
    assert.equal("edits" in res, false, "the admitted lifecycle event carries `edits`");
    assert.equal(countKey(res, "head"), 0, "the admitted lifecycle event carries a head");
    assert.ok(!JSON.stringify(got).includes(HEAD_CANARY), "the page's forged head reached the index");

    // (c) the hub's live wire, the step and the nested-ask re-emit of it (`{ ...step, asks }`).
    const w1 = await wire();
    const original = hubStep();
    const [m1] = await w1.sent([original]);
    assert.equal(m1.event.result, "RESULT-OK", "control: the rest of the step crossed the wire");
    assert.equal(m1.event.edits, undefined, "edits is on the wire");
    assert.equal(countKey(m1, "head"), 0, "a head is on the wire");
    assert.ok(!JSON.stringify(m1).includes(HEAD_CANARY), "the head's text is on the wire");
    assert.deepEqual(original.edits, EDITS_HEAD, "the caller's event, so the store's, was touched by the wire");
    const ask = { id: "a0123456789abcdef01234567", kind: "sh", facts: { argv: ["ls"] }, state: "pending", raisedAt: 1 };
    const w2 = await wire();
    const [m2] = await w2.sent([{ ...hubStep({ pending: true }), asks: [ask] }]);
    assert.deepEqual(m2.event.asks, [ask], "control: the asks crossed");
    assert.equal(m2.event.edits, undefined, "edits is on the re-emitted step's wire");
    assert.equal(countKey(m2, "head"), 0, "a head is on the re-emitted step's wire");
    assert.ok(!JSON.stringify(m2).includes(HEAD_CANARY), "the head's text is on the re-emitted step's wire");

    // (d) hub backfill, with and without a byte budget; and the local reader keeps the stored head.
    const stored = [hubStep()];
    const runHub = world(stored);
    for (const [label, opts] of [["budgeted", { via: "hub", scopes: ["view"], resultBytes: 500_000, hubPayloadBytes: LIMIT }], ["unbudgeted", { via: "hub", scopes: ["view"] }]]) {
        const r = await runHub(BACKFILL, opts);
        assert.equal(r.ok, true, `control: the ${label} backfill answers`);
        assert.equal(r.data.events[0].result, "RESULT-OK", `control: the step is in the ${label} backfill`);
        assert.equal(r.data.events[0].edits, undefined, `edits is in the ${label} backfill`);
        assert.equal(countKey(r, "head"), 0, `a head is in the ${label} backfill`);
        assert.ok(!JSON.stringify(r).includes(HEAD_CANARY), `the head's text is in the ${label} backfill`);
    }
    const rl = await runHub(BACKFILL, { via: "this browser" });
    assert.equal(rl.ok, true);
    assert.deepEqual(rl.data.events[0].edits, EDITS_HEAD, "control: a local reader gets the stored edits with their head");
    assert.ok(JSON.stringify(rl).includes(HEAD_CANARY), "control: the stored head's text reaches a local reader");
    assert.deepEqual(stored[0].edits, EDITS_HEAD, "a hub read touched the stored copy");
});

// --- 4. a hidden file has no head ---

const SECRET_HDR = "id,HEADCANARY-H4,name";
const csvText = (hdr, last) => [hdr, ...Array.from({ length: 19 }, (_, i) => `r${i + 1},a,b`), last].join("\n") + "\n";

/**
 * A cell over two existing CSVs edited 20 lines down (so each would store a head): `secret.csv` (hidden by the rule)
 * and `open.csv` (visible). The rule hides secret.csv either before the close (`atClose`) or while the close reads
 * the sides.
 */
async function hiddenHeadCell(atClose) {
    let hide = false;
    const r = rig({ hidden: (_s, p) => hide && p === "agent/secret.csv" });
    const ch = r.chan();
    await r.put(S, "agent/secret.csv", csvText(SECRET_HDR, "r20,old,last"));
    await r.put(S, "agent/open.csv", csvText("id,b,c", "r20,old,last"));
    const scope = ch.cellOpen();
    await write(ch, [["secret.csv", csvText(SECRET_HDR, "r20,new,last")], ["open.csv", csvText("id,b,c", "r20,new,last")]]);
    let tripped = false;
    if (atClose) hide = true;
    else {
        const read = r.store.cellRead.bind(r.store);
        r.store.cellRead = async (s, sc) => (await read(s, sc)).map((row) => {
            const trip = (side) => (side?.blob ? { ...side, blob: {
                size: side.blob.size,
                arrayBuffer: async () => { if (!tripped) { tripped = true; hide = true; } return side.blob.arrayBuffer(); },
            } } : side);
            return { ...row, before: trip(row.before), after: trip(row.after) };
        });
    }
    const stored = stepEdits(await ch.cellClose(scope));
    ch.dispose();
    if (!atClose) assert.ok(tripped, "fixture: the hide rule changed while the close read the sides");
    return stored;
}

test("R4 a hidden file has no head", T, async () => {
    for (const [label, atClose] of [["hidden before the close", true], ["hidden while the close reads the sides", false]]) {
        const stored = await hiddenHeadCell(atClose);
        assert.deepEqual(stored?.files?.map((f) => f.path), ["agent/open.csv"], `${label}: a hidden file is in the step's edits: ${JSON.stringify(stored)}`);
        assert.ok(!JSON.stringify(stored).includes("HEADCANARY-H4"), `${label}: a hidden file's header is in the step's edits`);
        assert.equal(stored.files[0].head, "id,b,c", `${label}: control: the visible CSV's head is stored`);
    }
});

// --- 5. a step's stored bytes with head stay at or under STEP_EDITS_ROWS_MAX_BYTES ---

/** One CSV entry whose rows serialize to `bytes` bytes (ASCII), with an optional `head`. */
function rowsOfBytes(path, bytes, extra = {}) {
    const overhead = bytesOf([{ kind: "add", text: "", b: 1 }]);
    const rows = [{ kind: "add", text: "x".repeat(bytes - overhead), b: 1 }];
    assert.equal(bytesOf(rows), bytes, "fixture: the rows are the size they claim");
    return { path, change: "edited", before: 10, after: 20, model: { added: 1, removed: 0 }, rows, ...extra };
}
const BOUND = STEP_EDITS_ROWS_MAX_BYTES;
const HEAD_MAX = STEP_EDITS_HEAD_MAX_BYTES;
const headOfBytes = (bytes) => "h".repeat(bytes - 4) + ",b,c";
const counted = (step) => (step?.files ?? []).reduce((n, f) => n + (f.rows ? bytesOf(f.rows) : 0) + (f.head !== undefined ? enc.encode(f.head).length : 0), 0);

test("R5 a step's stored bytes with head stay at or under STEP_EDITS_ROWS_MAX_BYTES", T, () => {
    const head = headOfBytes(HEAD_MAX);
    assert.equal(enc.encode(head).length, HEAD_MAX, "fixture: the head is the head bound in bytes");

    // one file whose rows leave 1000 bytes under the bound and whose head is the full 4096: both cannot be kept.
    const one = stepEdits({ files: [rowsOfBytes("agent/a.csv", BOUND - 1000, { head })] });
    assert.equal(one?.files?.length, 1, "control: the entry is stored");
    assert.ok(one.files[0].rows === undefined || one.files[0].head === undefined, "rows and a full head are both kept, past the byte bound");
    assert.ok(counted(one) <= BOUND, `a file's rows and head take ${counted(one)} bytes, past ${BOUND}`);

    // two files, each with rows and a full head: the rows alone fit, rows and heads together do not.
    const half = Math.floor(BOUND / 2) - 2000;
    assert.ok(2 * half <= BOUND, "fixture: the rows alone fit");
    assert.ok(2 * half + 2 * HEAD_MAX > BOUND, "fixture: rows and heads together pass the bound");
    const ctl = stepEdits({ files: [rowsOfBytes("agent/a.csv", half), rowsOfBytes("agent/b.csv", half)] });
    assert.equal(ctl.files.filter((f) => f.rows).length, 2, "control: the fixture's rows fit the bound together");
    const two = stepEdits({ files: [rowsOfBytes("agent/a.csv", half, { head }), rowsOfBytes("agent/b.csv", half, { head })] });
    assert.equal(two?.files?.length, 2, "control: both entries are stored");
    assert.ok(counted(two) <= BOUND, `two files' rows and heads take ${counted(two)} bytes, past ${BOUND}`);
    for (const f of two.files) assert.ok(f.head === undefined || enc.encode(f.head).length <= HEAD_MAX, `a head over ${HEAD_MAX} bytes is stored`);

    // a small entry keeps its rows and its head.
    const small = stepEdits({ files: [rowsOfBytes("agent/a.csv", 200, { head })] });
    assert.ok(small.files[0].rows && small.files[0].head === head, "control: a small entry keeps its rows and its full head");
    assert.ok(counted(small) <= BOUND);

    // rows alone past the bound: sizes only, and no head rides along.
    const long = stepEdits({ files: [rowsOfBytes("agent/a.csv", BOUND + 1, { head })] });
    assert.equal(long.files[0].stat, "long");
    assert.equal(long.files[0].rows, undefined);
    assert.equal("head" in long.files[0], false, "an entry cut to sizes only for its length keeps a head");
    assert.ok(!JSON.stringify(long).includes("hhhhhhhh"), "the cut entry's head text is stored");

    // the 11th file with rows: sizes only, and no head rides along.
    const many = stepEdits({ files: [...Array.from({ length: STEP_EDITS_ROW_FILES_MAX }, (_, i) => rowsOfBytes(`agent/f${i}.csv`, 100)), rowsOfBytes("agent/last.csv", 100, { head })] });
    assert.equal(many.files.slice(0, STEP_EDITS_ROW_FILES_MAX).filter((f) => f.rows).length, STEP_EDITS_ROW_FILES_MAX, "control: the first row files keep their rows");
    const last = many.files.at(-1);
    assert.equal(last.stat, "many");
    assert.equal(last.rows, undefined);
    assert.equal("head" in last, false, "an entry cut to sizes only for being past the row files keeps a head");
});

// --- 6. a registered value never shows in the grid or the line rows ---

test("R6 a registered value never shows in the grid or the line rows; where masking breaks a record's structure the file gives the line rows and no grid", T, async (t) => {
    const row4 = (i) => `r${i},a,b,c`;
    const row4t = (i) => `r${i}\ta\tb\tc`;
    const row3 = (i) => `r${i},a,b`;
    const row3t = (i) => `r${i}\ta\tb`;
    const r19_4 = Array.from({ length: 19 }, (_, i) => row4(i + 1));
    const r19_4t = Array.from({ length: 19 }, (_, i) => row4t(i + 1));
    const r19_3 = Array.from({ length: 19 }, (_, i) => row3(i + 1));
    const r19_3t = Array.from({ length: 19 }, (_, i) => row3t(i + 1));

    // Masking breaks the structure: the value's delimiter, line break or closing quote was structural in the raw line,
    // so the masked record's column count no longer matches the header's and the file gives the line rows, no grid.
    const broken = [
        { name: "comma in a cell", ext: "csv", hdr: "h1,h2,h3,h4", rows: r19_4, beforeTail: "r20,a,b,c", afterTail: "r20,se,cret1x,3", V: "se,cret1x" },
        { name: "comma in the header", ext: "csv", hdr: "h1,se,cret1x,h4", rows: r19_4, beforeTail: "r20,a,b,c", afterTail: "r20,p,q,r", V: "se,cret1x" },
        { name: "tab in a cell", ext: "tsv", hdr: "h1\th2\th3\th4", rows: r19_4t, beforeTail: "r20\ta\tb\tc", afterTail: "r20\tse\tcret1x\t3", V: "se\tcret1x" },
        { name: "tab in the header", ext: "tsv", hdr: "h1\tse\tcret1x\th4", rows: r19_4t, beforeTail: "r20\ta\tb\tc", afterTail: "r20\tp\tq\tr", V: "se\tcret1x" },
        { name: "CRLF in a cell", ext: "csv", hdr: "h1,h2,h3", rows: r19_3, beforeTail: "r20,a,b", afterTail: "r20,ab\r\ncdefg,3,4", V: "ab\r\ncdefg" },
        { name: "CRLF in the header", ext: "csv", hdr: "h1,ab\r\ncdefg,h3,h4", rows: r19_3, beforeTail: "r20,a,b", afterTail: "r20,p,q", V: "ab\r\ncdefg" },
        { name: "a value ending in the closing quote, in a cell", ext: "csv", hdr: "h1,h2,h3", rows: r19_3, beforeTail: "r20,a,3", afterTail: 'r20,"secret-x",3', V: 'secret-x"' },
        { name: "a value ending in the closing quote, in the header", ext: "csv", hdr: 'h1,"secret-h",h3', rows: r19_3, beforeTail: "r20,a,3", afterTail: "r20,p,3", V: 'secret-h"' },
    ];
    for (const c of broken) {
        await t.test(c.name, async () => {
            const [before, after] = deep(c.hdr, c.rows, c.beforeTail, c.afterTail);
            const stored = await editedStored({ forms: [{ find: c.V }] }, `f.${c.ext}`, before, after);
            const f = stored?.files?.[0];
            assert.ok(f?.rows?.length, `control: the edited entry has rows: ${JSON.stringify(stored)}`);
            assert.ok(!JSON.stringify(stored).includes(c.V), `the registered value is in the stored entry: ${JSON.stringify(stored)}`);
            assert.ok(JSON.stringify(stored).includes("*".repeat(c.V.length)), "control: the masked value is stored");
            assert.equal(renderFile(extOf(f.path), { form: "rows", rows: f.rows, head: f.head }), null, "masking broke the record's structure and the renderer drew a grid");
            const root = await draw(stored);
            assert.equal(gridOf(root), null, "masking broke the record's structure and a grid was drawn");
            assert.ok(lineOf(root), `no line rows drawn: ${root.innerHTML.slice(0, 400)}`);
            assert.ok(!root.textContent.includes(c.V), "the registered value is in the line rows");
            unmount(root);
        });
    }

    // A value quoted inside a valid CSV keeps its record's shape after masking: the value never shows in whichever view
    // is drawn (the grid, or the line rows).
    const quoted = [
        { name: "comma, quoted in a cell", ext: "csv", hdr: "h1,h2,h3", rows: r19_3, beforeTail: "r20,a,3", afterTail: 'r20,"se,cret1x",3', V: "se,cret1x" },
        { name: "tab, quoted in a cell", ext: "tsv", hdr: "h1\th2\th3", rows: r19_3t, beforeTail: "r20\ta\tb", afterTail: 'r20\t"se\tcret1x"\t3', V: "se\tcret1x" },
        { name: "CRLF, quoted in a cell", ext: "csv", hdr: "h1,h2,h3", rows: r19_3, beforeTail: "r20,a,3", afterTail: 'r20,"ab\r\ncdefg",3', V: "ab\r\ncdefg" },
    ];
    for (const c of quoted) {
        await t.test(c.name, async () => {
            const [before, after] = deep(c.hdr, c.rows, c.beforeTail, c.afterTail);
            const stored = await editedStored({ forms: [{ find: c.V }] }, `q.${c.ext}`, before, after);
            const f = stored?.files?.[0];
            assert.ok(f?.rows?.length, `control: the edited entry has rows: ${JSON.stringify(stored)}`);
            assert.ok(!JSON.stringify(stored).includes(c.V), `the registered value is in the stored entry: ${JSON.stringify(stored)}`);
            const root = await draw(stored);
            assert.ok(!root.textContent.includes(c.V), `the registered value is drawn: ${root.textContent.slice(0, 400)}`);
            assert.ok(root.textContent.includes("*".repeat(c.V.length)), `control: the masked value is in the drawn view: ${root.textContent.slice(0, 400)}`);
            unmount(root);
        });
    }

    await t.test("a quoted comma in the line rows", async () => {
        // A second changed record has a column count the header does not: the renderer refuses the entry and the line rows
        // are drawn, still with no value in them.
        const hdr = "h1,h2,h3", pre = [hdr, ...Array.from({ length: 17 }, (_, i) => `r${i + 1},a,b`)];
        const before = [...pre, "r19,a,b", "r20,a,b"].join("\n") + "\n";
        const after = [...pre, "r19,a,b,c,d", 'r20,"se,cret1x",3'].join("\n") + "\n";
        const stored = await editedStored({ forms: [{ find: "se,cret1x" }] }, "m.csv", before, after);
        const f = stored?.files?.[0];
        assert.ok(f?.rows?.length, `control: the edited entry has rows: ${JSON.stringify(stored)}`);
        assert.ok(!JSON.stringify(stored).includes("se,cret1x"), "the registered value is in the stored entry");
        const root = await draw(stored);
        assert.equal(gridOf(root), null, "a record of another column count drew a grid");
        assert.ok(lineOf(root), `no line rows drawn: ${root.innerHTML.slice(0, 400)}`);
        assert.ok(!root.textContent.includes("se,cret1x"), "the registered value is in the line rows");
        assert.ok(root.textContent.includes("*********"), "control: the masked value is in the line rows");
        unmount(root);
    });
});

// --- 7. a head whose column count differs from the rows' gives the line rows and no grid ---

const del = (text, a) => ({ kind: "del", text, a });
const add = (text, b) => ({ kind: "add", text, b });
const same = (text, n) => ({ kind: "same", text, a: n, b: n });
const rowEdit = (head, rows) => ({ files: [{ path: "agent/t.csv", change: "edited", before: 10, after: 20, ...(head !== undefined ? { head } : {}), rows }] });

test("R7 a head whose column count differs from the rows' gives the line rows and no grid", T, async () => {
    const h3 = "a,b,c";
    const rows3 = [del("1,2,3", 1), add("1,x,3", 1)];
    for (const [label, head, rows] of [
        ["an added record of 2 columns under a 3-column head", h3, [add("1,x", 1)]],
        ["an added record of 3 columns under a 2-column head", "a,b", [add("1,x,3", 1)]],
        ["a removed record of 4 columns before a 3-column added record", h3, [del("1,2,3,4", 1), add("1,x,3", 1)]],
        ["removed and added records of 4 columns under a 3-column head", h3, [del("1,2,3,4", 1), add("1,x,3,4", 1)]],
        ["a context record of 4 columns under a 3-column head", h3, [same("9,8,7,6", 1), ...rows3]],
    ]) {
        const edits = rowEdit(head, rows);
        assert.equal(renderFile("csv", { form: "rows", rows, head }), null, `${label}: the renderer drew a grid`);
        const root = await draw(edits);
        assert.equal(gridOf(root), null, `${label}: a grid was drawn`);
        assert.ok(lineOf(root), `${label}: no line rows drawn: ${root.innerHTML.slice(0, 400)}`);
        unmount(root);
    }

    // controls: matching column counts draw the grid, under a stored head or under the rows' own line 1.
    for (const [label, head, rows, want] of [
        ["under a stored head", h3, [same("9,8,7", 1), del("1,2,3", 2), add("1,x,3", 2)], "x"],
        ["under the rows' own line 1", undefined, [same("a,b,c", 1), del("1,2,3", 2), add("1,x,3", 2)], "x"],
    ]) {
        assert.ok(renderFile("csv", { form: "rows", rows, head }), `${label}: control: the renderer drew nothing`);
        const root = await draw(rowEdit(head, rows));
        const grid = gridOf(root);
        assert.ok(grid, `${label}: control: no grid drawn: ${root.innerHTML.slice(0, 400)}`);
        assert.ok(grid.textContent.includes(want), `${label}: control: the changed cell is drawn`);
        if (head === undefined) assert.ok(grid.textContent.includes("a") && grid.textContent.includes("b") && grid.textContent.includes("c"), "control: the header from the rows' own line 1 is drawn");
        unmount(root);
    }

    // a grid with no header at all: neither a stored head nor a row holding line 1.
    const noHeader = [del("1,2,3", 5), add("1,x,3", 5)];
    assert.equal(renderFile("csv", { form: "rows", rows: noHeader, head: undefined }), null, "rows with no header and no straight-from-line-1 row drew a grid");
    const root = await draw(rowEdit(undefined, noHeader));
    assert.equal(gridOf(root), null, "rows with no header drew a grid");
    assert.ok(lineOf(root), "rows with no header drew no line rows");
    unmount(root);
});

// --- a registered value holding a double quote never shows in the grid or the line rows ---

test("a registered value holding a double quote never shows in the grid or the line rows", T, async (t) => {
    const V = 'ab"cd';
    const forms = valueForms(V).map((find) => ({ find, put: "[REDACTED:T]" }));
    const r19 = Array.from({ length: 19 }, (_, i) => `r${i + 1},a,b`);
    for (const [label, hdr, beforeTail, afterTail] of [
        ["in a header", 'h1,"ab""cd",h3', "r20,a,3", "r20,p,3"],
        ["in a cell", "h1,h2,h3", "r20,a,3", 'r20,"ab""cd",3'],
    ]) {
        await t.test(label, async () => {
            const [before, after] = deep(hdr, r19, beforeTail, afterTail);
            const stored = await editedStored({ forms }, "q.csv", before, after);
            const f = stored?.files?.[0];
            assert.ok(f?.rows?.length, `control: the edited entry has rows: ${JSON.stringify(stored)}`);
            assert.ok(!JSON.stringify(stored).includes(V), `the registered value is in the stored entry: ${JSON.stringify(stored)}`);
            const root = await draw(stored);
            assert.ok(gridOf(root) || lineOf(root), `control: the entry is drawn: ${root.innerHTML.slice(0, 400)}`);
            assert.ok(root.textContent.includes("r20"), `control: the changed record is drawn: ${root.textContent.slice(0, 400)}`);
            assert.ok(!root.textContent.includes(V), `the registered value is shown: ${root.textContent.slice(0, 400)}`);
            unmount(root);
        });
    }
});
