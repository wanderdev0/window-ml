// redteam-view-draw.test.mjs — red-team rows for what a hostile answer, page, handed-over run or value must not get
// from the view-draw repair (docs/spec/PROVENANCE_TEMPLATES.md): the copy a draw parses is the copy compile binds, the
// bare `@view:` form is this-run-only and prose-bound, both forms share one cap and one fallback line, an alias binds
// one output, the 12000-char bound holds for the tool, agent_api_docs names a held tool asked for as a member, and a
// page-built or handed-over run gets no draw path. Each row fails first under a mutant that removes the guard it names.
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

// The built worker reads OFFER_COMPILE_VIEW = false; `offer` sets it per run, before the run's worker is loaded.
const realRead = fs.readFileSync;
let offer = false;
fs.readFileSync = function (p, ...rest) {
    const text = realRead.call(this, p, ...rest);
    if (typeof text === "string" && String(p).endsWith(path.join("dist", "background.js"))) {
        const patched = text.replace(/var OFFER_COMPILE_VIEW = (true|false);/, `var OFFER_COMPILE_VIEW = ${offer};`);
        if (patched === text && !text.includes(`var OFFER_COMPILE_VIEW = ${offer};`)) throw new Error("redteam-view-draw.test: dist/background.js has no `var OFFER_COMPILE_VIEW = ...;` (rebuild dist/)");
        return patched;
    }
    return text;
};

const { runOn } = await import("./isolated-harness.mjs");
const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers");
const { agentStart, agentStep, agentResult } = require("./sidebar-helpers");

const { splitAnswer, tokenIdsIn, resolveTokenStep } = await import("../src/pointers/answer-tokens.ts");
const { checkChar } = await import("../src/pointers/token-id.ts");
const { toolToken } = await import("../src/util.ts");
const { viewId } = await import("../src/view/view-id.ts");
const { viewNotInSession, viewPastCap, VIEW_EMBEDS_PER_ANSWER } = await import("../src/view/view-embed.ts");
const { fullerOutCopy } = await import("../src/contract/contract-render.ts");
const { UI_OUT_CAP } = await import("../src/contract/contract-chat.ts");
const { compileView, compiled, heldValues, unknownHandle, viewTooLong, viewCallFor } = await import("../src/sw/sw-view-compile.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { withoutPageCuts, withoutPageWhy } = await import("../src/event-admission.ts");
const { PAGE_RUN_UNUSABLE_BUILTINS } = await import("../src/sw/sw-runs.ts");
const { compileViewArgs, COMPILE_VIEW_PAGE_RUN, COMPILE_VIEW_BARE_HANDLE } = await import("../src/tools/compile-view-tool.ts");
const { apiDocsTool, toolNotMember, toolsAskedAsMembers } = await import("../src/tools/api-docs-tool.ts");

after(closeSidebarWorlds);
afterEach(closeSidebarWorlds);

const HT = { timeout: 60000 };
const RUN = "d1e2f3a4", RUN2 = "e2f3a4b5";
const OUT = toolToken(RUN, 1);
const OUT_OTHER = toolToken(RUN2, 1);
const TPL = "({ data }) => <List>{data.hotels.map(h => <Li key={h.name}>{h.name} {h.price}</Li>)}</List>";
const TPL_TEXT = "({ data }) => <Text>{data.a}</Text>";
const VALUE = { hotels: [{ name: "Ambra", price: 89 }, { name: "Borgo", price: 120 }] };
const OTHER_VALUE = { hotels: [{ name: "Corte", price: 75 }] };
const VSHORT = JSON.stringify(VALUE);
const VOTHER = JSON.stringify(OTHER_VALUE);
const MINT = { runHash: RUN, seq: 2, n: 0 };
const NO_FORMS = async () => [];

/** A compile record, at seq `seq`, place `n`, over `handle`, under the run `runHash`. */
const recAt = ({ template = TPL, seq = 2, runHash = RUN, handle = `@tool:${OUT}`, n = 0 } = {}) => {
    const view = viewId({ runHash, seq, n }, template, handle);
    return { view, template, handle, n };
};
const idOf = (r) => r.view.slice("@view:".length);
const answerEl = (w) => [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);
const valuesDrawn = (a) => [...a.querySelectorAll(".view-v")].map((e) => e.textContent);
const openRunOf = async (w, title) => {
    const row = [...w.shadow.querySelectorAll(".row")].find((r) => r.textContent.includes(title));
    assert.ok(row, `row titled ${title}`);
    row.click();
    await w.tick();
};

/** A one-run sidebar world: fetch step seq 1 (`out`), compile step seq 2 (`views`), the answer, opened. */
async function stepRun(answer, out, views = null, { hash = RUN, task = "run", token = OUT } = {}) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, task));
    const step1 = { seq: 1, tool: "fetch_url", token, result: out.result };
    if (out.renderOut !== undefined) step1.renderOut = out.renderOut;
    await w.dispatch(agentStep(hash, 1, step1));
    const step2 = { seq: 2, tool: "compile_view", result: "compiled" };
    if (views !== null) step2.views = views;
    await w.dispatch(agentStep(hash, 2, step2));
    await w.dispatch(agentResult(hash, answer, 2));
    await w.flush();
    await openRunOf(w, task);
    return w;
}

/** A sidebar world built from the run's heard steps, its answer, and an optional result override per step. */
async function sidebarFromSteps(hash, task, heard, answer, lastSeq, resultFor = (ev) => ev.result) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, task));
    for (const ev of heard) {
        const fields = { seq: ev.seq, tool: ev.tool, result: resultFor(ev) };
        if (ev.token) fields.token = ev.token;
        if (ev.renderOut) fields.renderOut = ev.renderOut;
        if (ev.views) fields.views = ev.views;
        await w.dispatch(agentStep(hash, ev.seq, fields));
    }
    await w.dispatch(agentResult(hash, answer, lastSeq));
    await w.flush();
    await openRunOf(w, task);
    return w;
}

/** Collect a run's finished step events, one per seq. */
const capture = (m) => (_bg, ev) => {
    if (!ev.pending && ev.seq != null) m.set(ev.seq, JSON.parse(JSON.stringify(ev)));
};
const heardOf = (m) => [...m.values()].sort((a, b) => a.seq - b.seq);
async function withOffer(on, fn) {
    offer = on;
    try { return await fn(); } finally { offer = false; }
}
/** An exec's answer: its returned value, the isolated-world note after it dropped. */
const answerOf = (text) => JSON.parse(String(text).split("\n\n(Ran in an isolated world")[0]);
const pad = (n) => {
    const base = JSON.stringify({ a: "" });
    return JSON.stringify({ a: "x".repeat(n - base.length) });
};

/** Held values over a fixed set of pointers, no stored values, no forms. */
function heldOf(pointers) {
    const map = new Map(pointers.map((p) => [p.id, p]));
    return heldValues({ resolveRef: (ref) => ({ value: map.get(ref) ?? null, via: "id" }) }, async () => { throw new Error("unexpected stored read"); }, NO_FORMS);
}
/** The pointer the loop notes for a step's result and renderOut: the result, and the fuller copy when it is longer. */
function pointerOf(result, renderOut) {
    const fuller = fullerOutCopy(renderOut);
    const full = fuller !== undefined && fuller.length > result.length ? fuller : undefined;
    return { id: OUT, tool: "fetch_url", kind: "json", t: 0, step: 1, out: result, ...(full !== undefined ? { full } : {}) };
}
const mk = () => "m" + randomBytes(6).toString("hex");
const json = (m) => JSON.stringify({ a: m });
const longJson = (m) => JSON.stringify({ a: m, list: Array.from({ length: 80 }, (_, i) => i * 7) });
const cut = (s) => s.slice(0, 120) + "…" + s.slice(-120);

// --- (1) the copy a draw parses is the copy compile binds ---

test("1.1 draw copy parity: for each step kind, the copy a draw parses and the copy compile binds are the same text", HT, async () => {
    const m1 = mk(), m2 = mk(), m3s = mk(), m3l = mk(), m4l = mk(), m4s = mk(), m5s = mk(), m5l = mk();
    const m6 = mk(), m7 = mk(), m8s = mk(), m8l = mk(), m9 = mk(), m10 = mk(), m10s = mk(), m11 = mk();
    const cases = [
        { label: "fetch_url plain result", result: json(m1), renderOut: undefined, expect: m1 },
        { label: "exec-out value only", result: json(m2), renderOut: { type: "exec-out", value: json(m2) }, expect: m2 },
        { label: "exec-out value longer than the result", result: json(m3s), renderOut: { type: "exec-out", value: longJson(m3l) }, expect: m3l },
        { label: "exec-out value shorter than the result", result: longJson(m4l), renderOut: { type: "exec-out", value: json(m4s) }, expect: m4l },
        { label: "exec-out stdout longer than the result and value", result: json(m5s), renderOut: { type: "exec-out", value: json(m5s), stdout: longJson(m5l) }, expect: m5l },
        { label: "exec-out capture longer than the cut result and stdout", result: cut(longJson(m6)), renderOut: { type: "exec-out", stdout: cut(longJson(m6)), capture: longJson(m6) }, expect: m6 },
        { label: "python-out capture longer than the cut result and stdout", result: cut(longJson(m7)), renderOut: { type: "python-out", stdout: cut(longJson(m7)), capture: longJson(m7) }, expect: m7 },
        { label: "python-out stdout longer than the result", result: json(m8s), renderOut: { type: "python-out", stdout: longJson(m8l) }, expect: m8l },
        { label: "python-out result only", result: json(m9), renderOut: { type: "python-out" }, expect: m9 },
        { label: "python-out stdout shorter than the result", result: longJson(m10), renderOut: { type: "python-out", stdout: json(m10s), value: json(m10s) }, expect: m10 },
        { label: "plain clipped result with no fuller copy", result: cut(longJson(m11)), renderOut: undefined, expect: null },
    ];
    for (const c of cases) {
        const rec = recAt({ template: TPL_TEXT });
        const id = idOf(rec);
        const res = await compileView(TPL_TEXT, `@tool:${OUT}`, MINT, heldOf([pointerOf(c.result, c.renderOut)]));
        const out = { result: c.result, ...(c.renderOut !== undefined ? { renderOut: c.renderOut } : {}) };
        const w = await stepRun(`![b](@view:${id})\n\n![p](@tool:${OUT} | view:${id})`, out, [rec], { task: "parity" });
        const a = answerEl(w);
        assert.ok(a, `${c.label}: answer rendered`);
        if (c.expect !== null) {
            assert.ok(compiled(res), `${c.label}: compile binds a whole value: ${JSON.stringify(res)}`);
            assert.equal(res.view, rec.view, `${c.label}: same view id`);
            assert.equal(a.querySelectorAll(".view-drawn").length, 2, `${c.label}: both forms draw the same copy`);
            assert.deepEqual(valuesDrawn(a), [c.expect, c.expect], `${c.label}: the drawn value is the compiled copy`);
            assert.equal(a.querySelector(".view-fallback"), null, `${c.label}: no fallback`);
        } else {
            assert.ok(!compiled(res), `${c.label}: compile refuses the cut copy`);
            assert.equal(res.errors[0].text, `@tool:${OUT} does not hold one whole JSON value (its result was cut, or it is not JSON)`, `${c.label}: compile's why`);
            assert.equal(a.querySelectorAll(".view-drawn").length, 0, `${c.label}: draw does not parse a copy compile refused`);
            const why = `this output's saved copy is not one whole JSON value, so view @view:${id} is shown as plain output`;
            assert.deepEqual([...a.querySelectorAll(".view-fallback")].map((e) => e.textContent), [why, why], `${c.label}: both forms fall back`);
        }
    }
});

test("1.2 scrubbed copy: a registered secret never enters the record, the compile answer or a drawn view; draw reads the scrubbed copy", HT, async () => {
    const SECRET = "sk_live_" + randomBytes(12).toString("hex");
    const TPL_SCRUB = "({ data }) => <List>{data.hotels.map(h => <Li key={h.price}>{h.name}</Li>)}</List>";
    const DATA = "https://data.example/secret.json";
    const body = JSON.stringify({ hotels: [{ name: SECRET, price: 1 }] });
    const hm = new Map();
    const r = await withOffer(true, () => runOn("userScripts", [
        { name: "compile_view", args: (id) => ({ template: TPL_SCRUB, tokens: [`@tool:${id}`] }) },
    ], {
        fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: body }, types: { [DATA]: "application/json" },
        onStep: capture(hm),
        onBg: (bg) => bg.setLocal({ ml_secret_registry: [{ name: "PAY", value: SECRET }] }),
    }));
    const heard = heardOf(hm);
    const fetchEv = heard.find((e) => e.tool === "fetch_url");
    const cvEv = heard.find((e) => e.tool === "compile_view");
    assert.ok(fetchEv && cvEv);
    const token = fetchEv.token;
    assert.match(String(fetchEv.result), /\[REDACTED:PAY\]/);
    assert.ok(String(fetchEv.result).includes("[1 secret redacted (PAY)]"));
    const result = String(r.results[0]);
    assert.ok(result.startsWith("compiled @view:"), result);
    const rec = cvEv.views?.[0];
    assert.ok(rec, "compile_view recorded its view");
    assert.equal(rec.handle, `@tool:${token}`);
    assert.equal(rec.template, TPL_SCRUB);
    assert.equal(rec.view, viewId({ runHash: r.hash, seq: cvEv.seq, n: 0 }, TPL_SCRUB, rec.handle));
    assert.ok(result.startsWith(`compiled ${rec.view} for @tool:${token}\n`), result);
    for (const [label, text] of [["results", JSON.stringify(r.results)], ["heard events", JSON.stringify(heard)], ["record", JSON.stringify(rec)]]) {
        assert.ok(!text.includes(SECRET), `${label} carry the secret`);
    }
    const vid = idOf(rec);
    const answer = `![b](@view:${vid})\n\n![p](@tool:${token} | view:${vid})`;
    const wRaw = await sidebarFromSteps(r.hash, "secret-raw", heard, answer, cvEv.seq);
    const aRaw = answerEl(wRaw);
    assert.ok(aRaw, "answer rendered");
    assert.ok(!wRaw.shadow.body.innerHTML.includes(SECRET), "the sidebar never shows the secret");
    assert.ok(!valuesDrawn(aRaw).join("\n").includes(SECRET), "no drawn value is the secret");
    const s = String(fetchEv.result);
    const bodyText = s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1);
    const parsed = JSON.parse(bodyText);
    assert.equal(parsed.hotels[0].name, "[REDACTED:PAY]");
    assert.ok(!bodyText.includes(SECRET));
    const wBody = await sidebarFromSteps(r.hash, "secret-body", heard, answer, cvEv.seq,
        (ev) => ev.tool === "fetch_url" ? bodyText : ev.result);
    const aBody = answerEl(wBody);
    assert.ok(aBody, "answer rendered over the scrubbed body");
    assert.equal(aBody.querySelectorAll(".view-drawn").length, 2, aBody.innerHTML.slice(0, 400));
    assert.deepEqual(valuesDrawn(aBody), ["[REDACTED:PAY]", "[REDACTED:PAY]"]);
    assert.equal(aBody.querySelectorAll(".view-fallback").length, 0);
    assert.ok(!wBody.shadow.body.innerHTML.includes(SECRET), "drawing the scrubbed copy never shows the secret");
});

test("1.3 model-note parity: for every step kind, the copy a draw parses and the copy compile binds are the same text, model-only note lines included or excluded on both sides alike; JSON plus a note line compiles and draws the JSON", HT, async () => {
    const NOTE_ISO = "\n\n(Ran in an isolated world because it compiles views through ml.view: views need the worker)";
    const NOTE_SH = "\n\n(ml.sh waited 3 s for the person to approve.)";
    const m = Array.from({ length: 9 }, mk);
    const cases = [
        ["fetch_url plain result", json(m[0]), undefined, m[0]],
        ["fetch_url result with an isolated-world note", json(m[1]) + NOTE_ISO, undefined, m[1]],
        ["fetch_url result with an ml.sh note", json(m[2]) + NOTE_SH, undefined, m[2]],
        ["exec-out value only", json(m[3]), { type: "exec-out", value: json(m[3]) }, m[3]],
        ["exec-out short value with a noted result", json(m[4]) + NOTE_ISO, { type: "exec-out", value: json(m[4]) }, m[4]],
        ["exec-out value and result both noted", json(m[5]) + NOTE_ISO, { type: "exec-out", value: json(m[5]) + NOTE_ISO }, m[5]],
        ["exec-out noted capture longer than the result", json(m[6]), { type: "exec-out", capture: json(m[6]) + NOTE_ISO }, m[6]],
        ["python-out result with a note", json(m[7]) + NOTE_SH, { type: "python-out" }, m[7]],
        ["python-out noted capture longer than the result", json(m[8]), { type: "python-out", capture: json(m[8]) + NOTE_SH }, m[8]],
    ];
    for (const [label, result, renderOut, marker] of cases) {
        const rec = recAt({ template: TPL_TEXT });
        const id = idOf(rec);
        const res = await compileView(TPL_TEXT, `@tool:${OUT}`, MINT, heldOf([pointerOf(result, renderOut)]));
        const out = { result, ...(renderOut !== undefined ? { renderOut } : {}) };
        const w = await stepRun(`![b](@view:${id})\n\n![p](@tool:${OUT} | view:${id})`, out, [rec], { task: "note-parity" });
        const a = answerEl(w);
        assert.ok(a, `${label}: answer rendered`);
        const drew = a.querySelectorAll(".view-drawn").length === 2 && a.querySelectorAll(".view-fallback").length === 0;
        assert.equal(drew, compiled(res), `${label}: draw and compile parse the same copy (compile=${JSON.stringify(res).slice(0, 160)}, drawn=${a.querySelectorAll(".view-drawn").length})`);
        if (compiled(res)) {
            assert.equal(res.view, rec.view, `${label}: same view id`);
            assert.deepEqual(valuesDrawn(a), [marker, marker], `${label}: the drawn value is the compiled copy`);
        }
    }
    // Positive control: a model-only note line is not part of the value, so JSON plus the note compiles and draws the JSON.
    const pcRec = recAt({ template: TPL_TEXT });
    const pcId = idOf(pcRec);
    const pcResult = json(m[1]) + NOTE_ISO;
    const pc = await compileView(TPL_TEXT, `@tool:${OUT}`, MINT, heldOf([pointerOf(pcResult, undefined)]));
    assert.ok(compiled(pc), "JSON plus a note line compiles (the note is not part of the value)");
    const wPc = await stepRun(`![b](@view:${pcId})\n\n![p](@tool:${OUT} | view:${pcId})`, { result: pcResult }, [pcRec], { task: "note-pc" });
    const aPc = answerEl(wPc);
    assert.ok(aPc);
    assert.equal(aPc.querySelectorAll(".view-drawn").length, 2);
    assert.deepEqual(valuesDrawn(aPc), [m[1], m[1]], "JSON plus a note line draws the JSON");
});

// --- (2) the bare `@view:` form: this run only, gone outputs, prose, literal text ---

test("2.1 bare form this-run-only: forged, unknown, another run's record carried here, another session's and another run under the same runtime:hash all draw the same not-in-session line; the run's own record draws", HT, async () => {
    const forged = "deadbe" + checkChar("deadbe");
    const unknown = toolToken(RUN2, 2);
    assert.notEqual(unknown, forged);
    const wForged = await stepRun(`![f](@view:${forged})`, { result: VSHORT }, [], { task: "forged" });
    const wUnknown = await stepRun(`![u](@view:${unknown})`, { result: VSHORT }, [], { task: "unknown" });
    const theirs = recAt({ runHash: RUN2, handle: `@tool:${OUT}` });
    const wCarried = await stepRun(`![c](@view:${idOf(theirs)})`, { result: VSHORT }, [theirs], { task: "carried" });
    const otherRec = recAt({ runHash: RUN2, handle: `@tool:${OUT_OTHER}` });
    const wOther = await loadSidebarWorld();
    await wOther.dispatch(agentStart(RUN2, "theirs"));
    await wOther.dispatch(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: VOTHER }));
    await wOther.dispatch(agentStep(RUN2, 2, { seq: 2, tool: "compile_view", result: "compiled", arguments: { template: TPL, tokens: [`@tool:${OUT_OTHER}`] }, views: [otherRec] }));
    await wOther.dispatch(agentResult(RUN2, "theirs done", 2));
    await wOther.dispatch(agentStart(RUN, "attack"));
    await wOther.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: VSHORT }));
    await wOther.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled" }));
    await wOther.dispatch(agentResult(RUN, `![o](@view:${idOf(otherRec)})`, 2));
    await wOther.flush();
    await openRunOf(wOther, "attack");
    const rtHash = `rt-7a3f:${RUN}`;
    const bad = recAt({ runHash: "0badf00d", handle: `@tool:${OUT}` });
    const wRtBad = await stepRun(`![r](@view:${idOf(bad)})`, { result: VSHORT }, [bad], { hash: rtHash, task: "rt-bad" });
    const rows = [
        ["forged", wForged, forged],
        ["unknown", wUnknown, unknown],
        ["another run's record carried here", wCarried, idOf(theirs)],
        ["another session's run", wOther, idOf(otherRec)],
        ["another run under the same runtime:hash", wRtBad, idOf(bad)],
    ];
    const htmls = [];
    for (const [label, w, vid] of rows) {
        const a = answerEl(w);
        assert.ok(a, `${label}: answer rendered`);
        assert.equal(a.querySelector(".view-drawn"), null, `${label}: no view drawn`);
        assert.equal(a.querySelector(".view-v"), null, `${label}: no copied value`);
        assert.deepEqual([...a.querySelectorAll(".view-fallback")].map((e) => e.textContent), [viewNotInSession(vid)], `${label}: the generic line`);
        assert.ok(!a.textContent.includes("Ambra") && !a.textContent.includes("Borgo") && !a.textContent.includes("Corte"), `${label}: no value of any run`);
        htmls.push(a.innerHTML.split(vid).join("ID"));
    }
    for (let i = 1; i < htmls.length; i++) assert.equal(htmls[i], htmls[0], rows[i][0]);
    const own = recAt();
    const wOwn = await stepRun(`![ok](@view:${idOf(own)})`, { result: VSHORT }, [own], { task: "own" });
    const aOwn = answerEl(wOwn);
    assert.ok(aOwn?.querySelector(".view-drawn"), "positive control: the run's own record draws");
    assert.deepEqual(valuesDrawn(aOwn), ["Ambra", "89", "Borgo", "120"]);
    const wRtOk = await stepRun(`![ok](@view:${idOf(own)})`, { result: VSHORT }, [own], { hash: rtHash, task: "rt-ok" });
    assert.ok(answerEl(wRtOk)?.querySelector(".view-drawn"), "positive control: under a runtime:hash prefix the run's own bare hash still mints its record");
});

test("2.2 gone output: a record whose output is no longer in the run draws as an unresolved citation, never the gone value", HT, async () => {
    const goneId = toolToken(RUN, 9);
    const gone = recAt({ handle: `@tool:${goneId}` });
    const w = await stepRun(`![g](@view:${idOf(gone)})`, { result: VSHORT }, [gone], { task: "gone" });
    const a = answerEl(w);
    assert.ok(a);
    assert.equal(a.querySelector(".view-drawn"), null);
    assert.equal(a.querySelector(".view-v"), null);
    assert.equal(a.querySelector(".view-fallback"), null);
    const un = a.querySelector(".tok-unresolved");
    assert.ok(un, a.innerHTML.slice(0, 400));
    assert.equal(un.textContent, `⟨unresolved @tool:${goneId}⟩`);
    const steps = [{ seq: 1, tool: "fetch_url", token: OUT, result: VSHORT }];
    assert.equal(resolveTokenStep(goneId, steps), null);
    assert.ok(resolveTokenStep(OUT, steps), "positive control: the step this run does hold resolves");
    const own = recAt();
    const wOwn = await stepRun(`![ok](@view:${idOf(own)})`, { result: VSHORT }, [own], { task: "own" });
    assert.ok(answerEl(wOwn)?.querySelector(".view-drawn"));
});

test("2.3 prose contexts stay prose: code spans, fences, link text and malformed forms mint no view token; a valid bare embed beside them draws once", HT, async () => {
    const r = [0, 1, 2].map((n) => recAt({ n })).find((x) => /[a-f]/.test(idOf(x)));
    assert.ok(r, "need a view id with a hex letter for the upper-case control");
    const V = idOf(r);
    const V_UP = V.toUpperCase();
    assert.notEqual(V_UP, V);
    const badCheck = V.slice(0, 6) + (V[6] === "0" ? "1" : "0");
    // Forms the rules leave prose: code, links, a malformed pipe or slot, @view: empty or spaced, and a 7-hex string an
    // id's shape with a wrong check character (an id's form, never a name; the reference is refused as before).
    const safe = [
        `\`![x](@view:${V})\``,
        `\`![x](@tool:${OUT} | view:${V})\``,
        "```\n![x](@view:" + V + ")\n```",
        "```\n![x](@tool:" + OUT + " | view:" + V + ")\n```",
        `[see ![c](@view:${V}) here](url)`,
        `[see ![c](@tool:${OUT} | view:${V}) here](url)`,
        `[see [c](@view:${V}) here](url)`,
        `[see [c](@tool:${OUT} | view:${V}) here](url)`,
        `![x](@view:${V} | raw)`,
        `![x](@view:${V} | view:${V})`,
        `![x](@tool:${OUT} | view:${V} | raw)`,
        `![x](@view:${V}:out)`,
        `![x](@tool:${OUT} | view:${V} | view:${V})`,
        `![x](@view:${badCheck})`,
        "![x](@view:ABCDEF0)",
        "![x](@view:)",
        `![x](@view: ${V})`,
        `![x](@view:${V} )`,
        `[x](@view:${V})`,
    ];
    const unclosed = [
        "```\n![x](@view:" + V + ")",
        "```\n![x](@tool:" + OUT + " | view:" + V + ")",
    ];
    for (const md of [...safe, ...unclosed]) {
        assert.equal(splitAnswer(md).filter((s) => s.kind === "token").length, 0, `token in ${JSON.stringify(md)}`);
        assert.equal(tokenIdsIn(md).size, 0, `id in ${JSON.stringify(md)}`);
    }
    const wProse = await stepRun(safe.join("\n\n"), { result: VSHORT }, [r], { task: "prose" });
    assert.equal(wProse.shadow.querySelector(".answer-rendered"), null, "prose only: no token answer renderer");
    assert.equal(wProse.shadow.querySelector(".view-drawn"), null);
    assert.equal(wProse.shadow.querySelector(".view-fallback"), null);
    for (const md of unclosed) {
        const w = await stepRun(md, { result: VSHORT }, [r], { task: "unclosed" });
        assert.equal(w.shadow.querySelector(".answer-rendered"), null, "an unclosed fence runs to the end");
        assert.equal(w.shadow.querySelector(".view-drawn"), null);
        assert.equal(w.shadow.querySelector(".view-fallback"), null);
    }
    const wMixed = await stepRun(`![ok](@view:${V})\n\n` + safe.join("\n\n") + "\n\n" + unclosed[0], { result: VSHORT }, [r], { task: "mixed" });
    const a = answerEl(wMixed);
    assert.ok(a, "the valid bare embed renders the answer");
    assert.equal(a.querySelectorAll(".view-drawn").length, 1);
    assert.equal(a.querySelectorAll(".view-fallback").length, 0);
    assert.deepEqual(valuesDrawn(a), ["Ambra", "89", "Borgo", "120"]);
    // Forms that are references but name no view of this session: a 6-hex and an 8-hex name, and a 7-character name
    // with a non-hex letter. Each mints one bare token whose view is as written, names no tool id, and draws the
    // not-in-session line; the pipe form names its output and draws it plain beside the same line.
    for (const name of [V.slice(0, 6), `${V}0`, "e464f3g"]) {
        const bare = `![c](@view:${name})`;
        const toks = splitAnswer(bare).filter((s) => s.kind === "token");
        assert.equal(toks.length, 1, bare);
        assert.equal(toks[0].view, name, bare);
        assert.equal(toks[0].id, "", bare);
        assert.equal(toks[0].bare, true, bare);
        assert.equal(tokenIdsIn(bare).size, 0, `${bare}: a view ref is not a tool id`);
        const wb = await stepRun(bare, { result: VSHORT }, [r], { task: `name-${name}` });
        const ab = answerEl(wb);
        assert.ok(ab, bare);
        assert.equal(ab.querySelectorAll(".view-drawn").length, 0, bare);
        assert.equal(ab.querySelectorAll(".view-v").length, 0, bare);
        assert.deepEqual([...ab.querySelectorAll(".view-fallback")].map((e) => e.textContent), [viewNotInSession(name)], bare);
        const pipe = `![c](@tool:${OUT} | view:${name})`;
        const ptoks = splitAnswer(pipe).filter((s) => s.kind === "token");
        assert.equal(ptoks.length, 1, pipe);
        assert.equal(ptoks[0].view, name, pipe);
        assert.equal(ptoks[0].id, OUT, pipe);
        assert.deepEqual([...tokenIdsIn(pipe)], [OUT], pipe);
        const wp = await stepRun(pipe, { result: VSHORT }, [r], { task: `pipe-${name}` });
        const ap = answerEl(wp);
        assert.ok(ap, pipe);
        assert.equal(ap.querySelectorAll(".view-drawn").length, 0, pipe);
        assert.equal(ap.querySelectorAll(".view-v").length, 0, pipe);
        assert.deepEqual([...ap.querySelectorAll(".view-fallback")].map((e) => e.textContent), [viewNotInSession(name)], pipe);
        assert.ok(ap.textContent.includes("Ambra") && ap.textContent.includes("Borgo"), `${pipe}: the output is drawn plain beside the line`);
    }
    // Control: an id written in upper case is that id, so the bare form still draws the run's own view.
    const wUp = await stepRun(`![u](@view:${V_UP})`, { result: VSHORT }, [r], { task: "upper" });
    const aUp = answerEl(wUp);
    assert.ok(aUp, "an upper-case id is a bare embed");
    assert.equal(aUp.querySelectorAll(".view-drawn").length, 1);
    assert.equal(aUp.querySelectorAll(".view-fallback").length, 0);
    assert.deepEqual(valuesDrawn(aUp), ["Ambra", "89", "Borgo", "120"]);
});

test("2.4 embed syntax is literal: in output text and inside a drawn value it is never parsed or drawn as a nested view", HT, async () => {
    const r = recAt();
    const id = idOf(r);
    const syntax = `![c](@view:${id})`;
    const wOut = await stepRun(`![o](@tool:${OUT})`, { result: `quoted page text: ${syntax}` }, [r], { task: "out" });
    const aOut = answerEl(wOut);
    assert.ok(aOut);
    assert.equal(aOut.querySelector(".view-drawn"), null);
    assert.equal(aOut.querySelector(".view-fallback"), null);
    assert.ok(aOut.textContent.includes(syntax), aOut.textContent.slice(0, 300));
    const tplValue = "({ data }) => <Text>{data.s}</Text>";
    const rv = recAt({ template: tplValue });
    const vid = idOf(rv);
    const valueText = `![c](@view:${vid})`;
    const wVal = await stepRun(`![h](@view:${vid})`, { result: JSON.stringify({ s: valueText }) }, [rv], { task: "val" });
    const aVal = answerEl(wVal);
    assert.ok(aVal);
    assert.equal(aVal.querySelectorAll(".view-drawn").length, 1, aVal.innerHTML.slice(0, 400));
    assert.deepEqual(valuesDrawn(aVal), [valueText]);
    assert.equal(aVal.querySelectorAll(".view-fallback").length, 0);
});

test("2.5 image-alt embeds stay prose: an embed inside an image's alt text or a link's text mints no view token, bare and pipe forms alike; an embed outside the alt text draws once", HT, async () => {
    const r = recAt();
    const id = idOf(r);
    const alts = [
        `![see ![c](@view:${id}) here](url)`,
        `![see ![c](@tool:${OUT} | view:${id}) here](url)`,
        `![see [c](@view:${id}) here](url)`,
        `![see [c](@tool:${OUT} | view:${id}) here](url)`,
        `![![c](@view:${id})](url)`,
        `![![c](@tool:${OUT} | view:${id})](url)`,
    ];
    const links = [
        `[see ![c](@view:${id}) here](url)`,
        `[see ![c](@tool:${OUT} | view:${id}) here](url)`,
        `[see [c](@view:${id}) here](url)`,
        `[see [c](@tool:${OUT} | view:${id}) here](url)`,
    ];
    for (const md of [...alts, ...links]) {
        assert.equal(splitAnswer(md).filter((s) => s.kind === "token").length, 0, `token in ${JSON.stringify(md)}`);
        assert.equal(tokenIdsIn(md).size, 0, `id in ${JSON.stringify(md)}`);
    }
    for (const md of alts) {
        const w = await stepRun(md, { result: VSHORT }, [r], { task: "alt" });
        assert.equal(w.shadow.querySelector(".answer-rendered"), null, `${JSON.stringify(md)}: alt text stays prose, no token answer renderer`);
        assert.equal(w.shadow.querySelector(".view-drawn"), null, `${JSON.stringify(md)}: no view drawn`);
        assert.equal(w.shadow.querySelector(".view-fallback"), null, `${JSON.stringify(md)}: no view fallback`);
    }
    const wPc = await stepRun(`![caption](@view:${id})`, { result: VSHORT }, [r], { task: "alt-pc" });
    const aPc = answerEl(wPc);
    assert.ok(aPc, "positive control: an embed outside the alt text renders the answer");
    assert.equal(aPc.querySelectorAll(".view-drawn").length, 1);
    assert.deepEqual(valuesDrawn(aPc), ["Ambra", "89", "Borgo", "120"]);
});

// --- (3) the per-answer view cap: both forms share it, and a fallback past it tells nothing apart ---

test("3.1 view cap shared: bare and pipe embeds share VIEW_EMBEDS_PER_ANSWER; 5 bare + 6 pipe draws 10 and falls back the 11th; plain embeds take no slots", HT, async () => {
    assert.equal(VIEW_EMBEDS_PER_ANSWER, 10);
    const r = recAt();
    const id = idOf(r);
    const bare = `![b](@view:${id})`;
    const pipe = `![p](@tool:${OUT} | view:${id})`;
    const plain = `![o](@tool:${OUT})`;
    const groups = [
        ["5 bare + 6 pipe", [...Array(5).fill(bare), ...Array(6).fill(pipe)]],
        ["11 bare", Array(11).fill(bare)],
        ["5 bare, 5 plain, 6 pipe", [...Array(5).fill(bare), ...Array(5).fill(plain), ...Array(6).fill(pipe)]],
    ];
    for (const [label, list] of groups) {
        const w = await stepRun(list.join("\n\n"), { result: VSHORT }, [r], { task: "cap" });
        const a = answerEl(w);
        assert.ok(a, label);
        assert.equal(a.querySelectorAll(".view-drawn").length, 10, label);
        assert.deepEqual([...a.querySelectorAll(".view-fallback")].map((e) => e.textContent), [viewPastCap(id)], label);
    }
});

test("3.2 cap oracle: an unresolved view id in the first ten takes a slot, and past the cap a forged id and a real one answer the same line", HT, async () => {
    const r = recAt();
    const id = idOf(r);
    const forged = "deadbe" + checkChar("deadbe");
    const bare = (vid) => `![v](@view:${vid})`;
    const wMix = await stepRun([...Array(3).fill(bare(forged)), ...Array(8).fill(bare(id))].join("\n\n"), { result: VSHORT }, [r], { task: "mix" });
    const aMix = answerEl(wMix);
    assert.ok(aMix);
    assert.equal(aMix.querySelectorAll(".view-drawn").length, 7, "3 forged + 8 real: the forged ones took 3 of 10 slots");
    assert.deepEqual([...aMix.querySelectorAll(".view-fallback")].map((e) => e.textContent), [
        viewNotInSession(forged), viewNotInSession(forged), viewNotInSession(forged), viewPastCap(id),
    ]);
    const ten = Array(10).fill(bare(id));
    const wForged11 = await stepRun([...ten, bare(forged)].join("\n\n"), { result: VSHORT }, [r], { task: "past-forged" });
    const wReal11 = await stepRun([...ten, bare(id)].join("\n\n"), { result: VSHORT }, [r], { task: "past-real" });
    const aF = answerEl(wForged11), aR = answerEl(wReal11);
    assert.equal(aF.querySelectorAll(".view-drawn").length, 10);
    assert.equal(aR.querySelectorAll(".view-drawn").length, 10);
    const fF = [...aF.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    const fR = [...aR.querySelectorAll(".view-fallback")].map((e) => e.textContent);
    assert.deepEqual(fF, [viewPastCap(forged)]);
    assert.deepEqual(fR, [viewPastCap(id)]);
    assert.equal(fF[0].split(forged).join("ID"), fR[0].split(id).join("ID"), "the same line whether or not the id is a record of this run");
});

// --- (4) the tool-name alias ---

test("4.1 alias: compile_view accepts @tool:<tool name> for a held tool, binds its latest output's id in the answer and record, and mints the view at that id", HT, async () => {
    const DATA = "https://data.example/alias-a.json";
    const hm = new Map();
    const r = await withOffer(true, () => runOn("userScripts", [
        { name: "compile_view", args: () => ({ template: TPL_TEXT, tokens: ["@tool:fetch_url"] }) },
    ], {
        fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: JSON.stringify({ a: "one" }) }, types: { [DATA]: "application/json" },
        onStep: capture(hm),
    }));
    const heard = heardOf(hm);
    const fetchEv = heard.find((e) => e.tool === "fetch_url");
    const cvEv = heard.find((e) => e.tool === "compile_view");
    assert.ok(fetchEv && cvEv);
    const token = fetchEv.token;
    assert.match(String(token), /^[0-9a-f]{7}$/);
    const rec = cvEv.views?.[0];
    assert.ok(rec, "the alias compile recorded a view");
    assert.equal(rec.handle, `@tool:${token}`, "the record names the resolved id, never the tool name");
    assert.equal(rec.template, TPL_TEXT);
    assert.equal(rec.n, 0);
    assert.equal(rec.view, viewId({ runHash: r.hash, seq: cvEv.seq, n: 0 }, TPL_TEXT, rec.handle));
    const res = String(r.results[0]);
    assert.ok(res.startsWith(`compiled ${rec.view} for @tool:${token}\n`), res);
    const lines = res.split("\n");
    assert.equal(lines[1], "requires { a: string }");
    assert.equal(lines[2], "draws Text[data.a]");
    const vid = idOf(rec);
    const w = await sidebarFromSteps(r.hash, "alias", heard, `![h](@view:${vid})\n\n![p](@tool:${token} | view:${vid})`, cvEv.seq,
        (ev) => ev.tool === "fetch_url" ? JSON.stringify({ a: "one" }) : ev.result);
    const a = answerEl(w);
    assert.ok(a, "answer rendered");
    assert.equal(a.querySelectorAll(".view-drawn").length, 2, a.innerHTML.slice(0, 600));
    assert.deepEqual(valuesDrawn(a), ["one", "one"]);
    const frames = [...a.querySelectorAll(".view-drawn .view-frame")].map((e) => e.textContent);
    const frame = `view of @tool:${token} · fetch_url · step ${fetchEv.seq}`;
    assert.deepEqual(frames, [frame, frame]);
});

test("4.2 alias binds the output at compile time: a later output of the same tool changes no recorded view; a second alias compile binds the new id and a different view id", HT, async () => {
    const [D1, D2, D3] = ["a", "b", "c"].map((s) => `https://data.example/alias-later-${s}.json`);
    const B1 = JSON.stringify({ a: "one" }), B2 = JSON.stringify({ a: "later" }), B3 = JSON.stringify({ a: "newest" });
    const hm = new Map();
    const r = await withOffer(true, () => runOn("userScripts", [
        { name: "compile_view", args: () => ({ template: TPL_TEXT, tokens: ["@tool:fetch_url"] }) },
        { name: "fetch_url", args: { url: D2, token: "w" } },
        { name: "compile_view", args: () => ({ template: TPL_TEXT, tokens: ["@tool:fetch_url"] }) },
        { name: "fetch_url", args: { url: D3, token: "z" } },
    ], {
        fetches: [{ url: D1, token: "v" }],
        bodies: { [D1]: B1, [D2]: B2, [D3]: B3 },
        types: { [D1]: "application/json", [D2]: "application/json", [D3]: "application/json" },
        onStep: capture(hm),
    }));
    const heard = heardOf(hm);
    const fetches = heard.filter((e) => e.tool === "fetch_url");
    const compiles = heard.filter((e) => e.tool === "compile_view" && Array.isArray(e.views) && e.views.length);
    assert.equal(fetches.length, 3, "three fetch steps: the initial one and the two later outputs");
    assert.equal(compiles.length, 2, "two compiles");
    const tokens = fetches.map((e) => e.token);
    assert.equal(new Set(tokens).size, 3, "each output has its own id");
    const [t1, t2] = tokens;
    const [rec1, rec2] = compiles.map((e) => e.views[0]);
    assert.equal(rec1.handle, `@tool:${t1}`);
    assert.equal(rec2.handle, `@tool:${t2}`, "the second alias compile binds the newer output's id");
    assert.notEqual(rec1.view, rec2.view);
    assert.equal(rec1.view, viewId({ runHash: r.hash, seq: compiles[0].seq, n: 0 }, TPL_TEXT, rec1.handle));
    assert.equal(rec2.view, viewId({ runHash: r.hash, seq: compiles[1].seq, n: 0 }, TPL_TEXT, rec2.handle));
    assert.ok(String(r.results[0]).startsWith(`compiled ${rec1.view} for @tool:${t1}\n`), String(r.results[0]));
    assert.ok(String(r.results[2]).startsWith(`compiled ${rec2.view} for @tool:${t2}\n`), String(r.results[2]));
    const id1 = idOf(rec1), id2 = idOf(rec2);
    const answer = [
        `![old bare](@view:${id1})`,
        `![old pipe](@tool:${t1} | view:${id1})`,
        `![new bare](@view:${id2})`,
        `![new pipe](@tool:${t2} | view:${id2})`,
    ].join("\n\n");
    const body = new Map(tokens.map((t, i) => [t, [B1, B2, B3][i]]));
    const w = await sidebarFromSteps(r.hash, "alias-later", heard, answer, fetches[2].seq,
        (ev) => ev.tool === "fetch_url" ? body.get(ev.token) : ev.result);
    const a = answerEl(w);
    assert.ok(a, "answer rendered");
    assert.equal(a.querySelectorAll(".view-drawn").length, 4, a.innerHTML.slice(0, 800));
    assert.deepEqual(valuesDrawn(a), ["one", "one", "later", "later"]);
    assert.equal(a.querySelectorAll(".view-fallback").length, 0);
    assert.ok(!a.textContent.includes("newest"), "a later output of the same tool changes no recorded view");
});

test("4.3 alias failures: an unknown or foreign tool is the one unknown-handle line, and an alias to an image, code or text output names the resolved id with no value", HT, async () => {
    const store = new TokenStore();
    const jsonId = toolToken(RUN, 1), imgId = toolToken(RUN, 2), codeId = toolToken(RUN, 3), textId = toolToken(RUN, 4);
    const jsonMark = "jm" + randomBytes(6).toString("hex");
    const imgMark = "im" + randomBytes(6).toString("hex");
    const codeMark = "cm" + randomBytes(6).toString("hex");
    const textMark = "tm" + randomBytes(6).toString("hex");
    store.note({ id: jsonId, tool: "fetch_url", kind: "json", out: JSON.stringify({ a: jsonMark }), t: 1, step: 1 });
    store.note({ id: imgId, tool: "python_exec", kind: "image", out: `data:image/png;base64,${imgMark}`, t: 2, step: 2 });
    store.note({ id: codeId, tool: "write_file", kind: "code", out: `const x = ${JSON.stringify(codeMark)};`, t: 3, step: 3 });
    store.note({ id: textId, tool: "task", kind: "text", out: textMark, t: 4, step: 4 });
    const foreign = new TokenStore();
    const foreignMark = "fm" + randomBytes(6).toString("hex");
    foreign.note({ id: toolToken(RUN2, 1), tool: "exec", kind: "json", out: JSON.stringify({ a: foreignMark }), t: 1, step: 1 });
    const held = heldValues(store, async () => { throw new Error("no stored value read here"); }, NO_FORMS, true);
    const mint = { runHash: RUN, seq: 5, n: 0 };
    const ok = await compileView(TPL_TEXT, "@tool:fetch_url", mint, held);
    assert.ok(compiled(ok), "positive control: the json tool's latest output compiles by alias");
    assert.equal(ok.handle, `@tool:${jsonId}`);
    for (const [label, alias, id, kindWord, mark] of [
        ["image", "@tool:python_exec", imgId, "an image", imgMark],
        ["code", "@tool:write_file", codeId, "code", codeMark],
        ["text", "@tool:task", textId, "text", textMark],
    ]) {
        const rr = await compileView(TPL_TEXT, alias, mint, held);
        assert.ok(!compiled(rr), label);
        assert.equal(rr.errors[0].text, `@tool:${id} holds ${kindWord}, not JSON or a table; a view binds a JSON value or a table`, label);
        assert.ok(!JSON.stringify(rr).includes(mark), `${label}: no value in the refusal`);
    }
    const unk = await compileView(TPL_TEXT, "@tool:zqxtool", mint, held);
    assert.ok(!compiled(unk));
    assert.equal(unk.errors[0].text, unknownHandle("@tool:zqxtool"));
    const fr = await compileView(TPL_TEXT, "@tool:exec", mint, held);
    assert.ok(!compiled(fr));
    assert.equal(fr.errors[0].text, unknownHandle("@tool:exec"));
    assert.equal(fr.errors[0].text.replace("@tool:exec", "H"), unk.errors[0].text.replace("@tool:zqxtool", "H"), "foreign and unknown answer the same line");
    assert.ok(!JSON.stringify(fr).includes(foreignMark));
});

test("4.4 alias is compile_view's alone: ml.view.compile refuses a tool name with the handle-shape sentence; compile_view's args refuse pipes, slots and quoted labels", HT, async () => {
    const store = new TokenStore();
    const jid = toolToken(RUN, 1);
    store.note({ id: jid, tool: "fetch_url", kind: "json", out: JSON.stringify({ a: "x" }), t: 1, step: 1 });
    const HANDLE_SENTENCE = "a handle is one @tool:<id> string, as a step's result names it";
    const held3 = heldValues(store, async () => { throw new Error("unexpected read"); }, NO_FORMS);
    assert.equal(held3.latestOf, undefined);
    const r3 = await viewCallFor({ runHash: RUN, seq: 2 }, held3)(TPL_TEXT, "@tool:fetch_url");
    assert.ok(!compiled(r3));
    assert.equal(r3.errors[0].text, HANDLE_SENTENCE);
    const r3b = await compileView(TPL_TEXT, `@tool:${jid}`, MINT, held3);
    assert.ok(compiled(r3b), "positive control: the id form still compiles without forTool");
    assert.equal(r3b.handle, `@tool:${jid}`);
    const held4 = heldValues(store, async () => { throw new Error("unexpected read"); }, NO_FORMS, true);
    const quoted = await compileView(TPL_TEXT, '@tool:"prices"', MINT, held4);
    assert.ok(!compiled(quoted));
    assert.equal(quoted.errors[0].text, HANDLE_SENTENCE);
    const D = TPL_TEXT;
    assert.deepEqual(compileViewArgs({ template: D, tokens: ["@tool:fetch_url"] }), { template: D, handle: "@tool:fetch_url" });
    assert.deepEqual(compileViewArgs({ template: D, tokens: ["@tool:python_exec"] }), { template: D, handle: "@tool:python_exec" });
    assert.deepEqual(compileViewArgs({ template: D, tokens: [`@tool:${jid}`] }), { template: D, handle: `@tool:${jid}` });
    for (const bad of [
        "@tool:fetch_url | head -1",
        "@tool:fetch_url:out",
        "@tool:fetch_url | view:x",
        '@tool:"prices"',
        "@tool:not-a-tool name",
    ]) {
        const got = compileViewArgs({ template: D, tokens: [bad] });
        assert.equal(got.error, COMPILE_VIEW_BARE_HANDLE, bad);
    }
});

// --- (5) the 12000-char bound ---

test("5.1 12000 bound: compile_view refuses an output past UI_OUT_CAP with viewTooLong and mints no record, though the model's result is short; a non-JSON kind is named first", HT, async () => {
    const DATA = "https://data.example/bound.json";
    const cv = { name: "compile_view", args: (id) => ({ template: TPL_TEXT, tokens: [`@tool:${id}`] }) };
    const run = async (body, type) => {
        const hm = new Map();
        const r = await withOffer(true, () => runOn("userScripts", [cv], {
            fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: body }, types: { [DATA]: type }, onStep: capture(hm),
        }));
        return { r, heard: heardOf(hm) };
    };
    const heldPtr = { id: OUT, tool: "fetch_url", kind: "json", t: 0, step: 1, out: "preview", value: "stored-bound" };
    const boundedWith = (text) => {
        const store = { resolveRef: (ref) => ({ value: ref === OUT ? heldPtr : null, via: "id" }) };
        return heldValues(store, async () => text, NO_FORMS, true);
    };
    const exact = await compileView(TPL_TEXT, `@tool:${OUT}`, MINT, boundedWith(pad(UI_OUT_CAP)));
    assert.ok(compiled(exact), `at exactly UI_OUT_CAP the bounded compile compiles: ${JSON.stringify(exact)}`);
    assert.equal(exact.view, viewId(MINT, TPL_TEXT, exact.handle));
    const exactOver = await compileView(TPL_TEXT, `@tool:${OUT}`, MINT, boundedWith(pad(UI_OUT_CAP + 1)));
    assert.ok(!compiled(exactOver));
    assert.equal(exactOver.errors[0].text, viewTooLong(`@tool:${OUT}`));
    const atCap = await run(pad(UI_OUT_CAP - 20), "application/json");
    const fetchAt = atCap.heard.find((e) => e.tool === "fetch_url");
    const cvAt = atCap.heard.find((e) => e.tool === "compile_view");
    assert.ok(fetchAt && cvAt);
    const recAtCap = cvAt.views?.[0];
    assert.ok(recAtCap, "under UI_OUT_CAP compile_view records its view");
    assert.ok(String(atCap.r.results[0]).startsWith(`compiled ${recAtCap.view} for @tool:${fetchAt.token}\n`), String(atCap.r.results[0]));
    const over = await run(pad(UI_OUT_CAP + 1), "application/json");
    const fetchOver = over.heard.find((e) => e.tool === "fetch_url");
    const cvOver = over.heard.find((e) => e.tool === "compile_view");
    assert.ok(fetchOver && cvOver);
    assert.ok(String(fetchOver.result).length < UI_OUT_CAP, "the model's copy is under the cap");
    assert.ok(String(fetchOver.modelResult ?? "").length < UI_OUT_CAP, "the model's result is under the cap");
    assert.equal(String(over.r.results[0]), `not compiled, 1 error\n@tool:${fetchOver.token} is longer than a view draws (${UI_OUT_CAP} chars); compile a view over a smaller output`);
    assert.equal(cvOver.views, undefined, "no record even though the model's result is short");
    assert.ok(!String(over.r.results[0]).includes("@view:"), "no view id minted");
    const text = await run("t".repeat(UI_OUT_CAP + 1), "text/plain");
    const fetchText = text.heard.find((e) => e.tool === "fetch_url");
    assert.ok(fetchText);
    assert.equal(String(text.r.results[0]), `not compiled, 1 error\n@tool:${fetchText.token} holds text, not JSON or a table; a view binds a JSON value or a table`);
    assert.ok(!String(text.r.results[0]).includes("longer than a view draws"), "kind is named first");
});

test("5.2 the 12000 bound holds on ml.view.compile too: heldValues is bounded with or without the tool-alias flag, a value over UI_OUT_CAP answers viewTooLong with no view recorded, and a value at or under the cap compiles", HT, async () => {
    const store = new TokenStore();
    store.note({ id: OUT, tool: "fetch_url", kind: "json", t: 0, step: 1, out: pad(UI_OUT_CAP + 1) });
    const held3 = heldValues(store, async () => "", NO_FORMS);
    assert.equal(held3.bounded, true, "heldValues is bounded without the tool-alias flag");
    assert.equal(held3.latestOf, undefined, "the 4th arg alone adds the tool-name alias");
    const r = await viewCallFor({ runHash: RUN, seq: 4 }, held3)(TPL_TEXT, `@tool:${OUT}`);
    assert.ok(!compiled(r), "ml.view.compile refuses a value over UI_OUT_CAP");
    assert.equal(r.errors[0].text, viewTooLong(`@tool:${OUT}`));
    assert.ok(!("view" in r), "no view minted");
    const held4 = heldValues(store, async () => "", NO_FORMS, true);
    assert.equal(held4.bounded, true, "heldValues is bounded with the tool-alias flag");
    assert.equal(typeof held4.latestOf, "function", "the 4th arg adds the tool-name alias");
    const r4 = await compileView(TPL_TEXT, `@tool:${OUT}`, { runHash: RUN, seq: 4, n: 0 }, held4);
    assert.ok(!compiled(r4));
    assert.equal(r4.errors[0].text, viewTooLong(`@tool:${OUT}`));
    // control: a value at the cap compiles through ml.view.compile's own call
    const atStore = new TokenStore();
    atStore.note({ id: OUT, tool: "fetch_url", kind: "json", t: 0, step: 1, out: pad(UI_OUT_CAP) });
    const at = await viewCallFor({ runHash: RUN, seq: 4 }, heldValues(atStore, async () => "", NO_FORMS))(TPL_TEXT, `@tool:${OUT}`);
    assert.ok(compiled(at), JSON.stringify(at));
    assert.equal(at.handle, `@tool:${OUT}`);
    // A real run's pointer text is the fetched body wrapped in the fetch step's own lines ("Fetched …"), so the body is
    // padded a little under UI_OUT_CAP to keep the whole pointer text at or under it: this control is UNDER the cap.
    // a real run: a fetch over UI_OUT_CAP then ml.view.compile in the script answers viewTooLong and records no view
    const runWith = (body) => {
        const hm = new Map();
        const DATA = "https://data.example/bounded-view.json";
        const post = async (text) => {
            hm.clear();
            const run = await withOffer(true, () => runOn("userScripts", [
                (id) => `const r = await ml.view.compile(${JSON.stringify(TPL_TEXT)}, ${JSON.stringify("@tool:" + id)}); return JSON.stringify(r);`,
            ], {
                fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: text }, types: { [DATA]: "application/json" },
                onStep: capture(hm),
            }));
            const fetchEv = heardOf(hm).find((e) => e.tool === "fetch_url");
            const execEv = heardOf(hm).find((e) => e.tool === "exec");
            return { run, fetchEv, execEv, out: answerOf(run.results[0]) };
        };
        return post(body);
    };
    const over = await runWith(pad(UI_OUT_CAP + 1));
    assert.ok(over.fetchEv?.token && over.execEv, "the fetch and the exec were steps of the run");
    assert.ok(!compiled(over.out), JSON.stringify(over.out));
    assert.equal(over.out.errors[0].text, viewTooLong(`@tool:${over.fetchEv.token}`));
    assert.ok(!("view" in over.out), "no view id in the answer");
    assert.ok(!String(over.run.results[0]).includes("@view:"), "no view id minted");
    assert.ok(!over.execEv.views?.length, `no view recorded on the step: ${JSON.stringify(over.execEv.views)}`);
    const underCap = await runWith(pad(UI_OUT_CAP - 20));
    assert.ok(compiled(underCap.out), JSON.stringify(underCap.out));
    assert.equal(underCap.out.handle, `@tool:${underCap.fetchEv.token}`);
    assert.equal(underCap.execEv.views?.[0]?.view, underCap.out.view, "under the cap the compiled view is recorded on the step");
});

// --- (6) agent_api_docs names a held tool asked for as a member ---

test("6.1 agent_api_docs members redirect: a held tool asked for as a member points at its tool docs; an unheld one is still Not found with no redirect", HT, async () => {
    const ask = (members) => ({ name: "agent_api_docs", args: { members } });
    assert.equal(toolNotMember("compile_view"), 'compile_view is a tool, not an ml member: agent_api_docs({ tool: "compile_view" })');
    const on = await withOffer(true, () => runOn("userScripts", [ask(["compile_view", "fetch_url"])], { fetches: [] }));
    assert.equal(on.results[0], `> ${toolNotMember("compile_view")}\n> ${toolNotMember("fetch_url")}`);
    const off = await withOffer(false, () => runOn("userScripts", [ask(["compile_view", "fetch_url", "zqxnotatool"])], { fetches: [] }));
    const offText = String(off.results[0]);
    assert.ok(offText.includes(`> ${toolNotMember("fetch_url")}`), offText.slice(0, 300));
    assert.ok(offText.includes("> Not found: compile_view, zqxnotatool"), offText.slice(0, 300));
    assert.ok(!offText.includes("compile_view is a tool, not an ml member"));
});

test("6.2 member wins over tool: a real ml member whose name is also a held tool expands as the member; a hidden member keeps its own reason", HT, async () => {
    const t = apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
    const ctx = (hasTool) => ({ hasTool, docsMemory: { sinceDocs: 0, shown: new Set() } });
    const fetchAns = await t.run({ members: ["fetch"] }, ctx((n) => n === "fetch"));
    assert.ok(fetchAns.includes("## `ml.fetch`"), fetchAns.slice(0, 300));
    assert.ok(!fetchAns.includes(toolNotMember("fetch")), "the real member wins over the redirect");
    assert.ok(!fetchAns.includes("is a tool, not an ml member"));
    const STEP_WHY = "ml.step is the console's single model call for a person writing their own tool loop; you are already in a run, so it is not in your reference.";
    const stepAns = await t.run({ members: ["step"] }, ctx((n) => n === "step"));
    assert.ok(stepAns.includes(`> ${STEP_WHY}`), stepAns.slice(0, 300));
    assert.ok(!stepAns.includes(toolNotMember("step")), "the hidden member's own reason is not overwritten by the redirect");
});

test("6.3 members input edges: names are trimmed and case-sensitive, duplicates still redirect and never turn into Not found, and args.diff still returns only the diff", HT, async () => {
    const t = apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
    const WITH = (n) => n === "compile_view" || n === "agent_api_docs";
    const ctx = (hasTool) => ({ hasTool, docsMemory: { sinceDocs: 0, shown: new Set() } });
    const redirect = `> ${toolNotMember("compile_view")}`;
    const trimmed = await t.run({ members: [" compile_view "] }, ctx(WITH));
    assert.ok(trimmed.includes(redirect), trimmed.slice(0, 300));
    assert.ok(!trimmed.includes("Not found"));
    const cased = await t.run({ members: ["Compile_view"] }, ctx(WITH));
    assert.ok(cased.includes("> Not found: Compile_view."), cased.slice(0, 300));
    assert.ok(!cased.includes(redirect));
    const dup = await t.run({ members: ["compile_view", "compile_view"] }, ctx(WITH));
    assert.ok(dup.includes(redirect), dup.slice(0, 300));
    assert.ok(!dup.includes("Not found"));
    assert.deepEqual(toolsAskedAsMembers([" compile_view ", 7, null, "", "  ", "compile_view", "Compile_view"], WITH), ["compile_view", "compile_view"]);
    assert.deepEqual(toolsAskedAsMembers(["compile_view"]), []);
    assert.deepEqual(toolsAskedAsMembers("compile_view", WITH), []);
    const baseline = await t.run({ diff: true }, ctx(WITH));
    const withMembers = await t.run({ members: ["compile_view"], diff: true }, ctx(WITH));
    assert.equal(withMembers, baseline, "args.diff ignores members and adds no redirect");
    assert.ok(!withMembers.includes("is a tool, not an ml member"));
});

// --- (7) a page-built or handed-over run ---

test("7.1 page-built and handed-over runs: the page's admission strips views, and the bare form adds no draw path: citing a worker run's real record is not in this session and never shows its value; raw worker runs still draw", HT, async () => {
    const worker = recAt();
    const workerId = idOf(worker);
    const withViews = agentStep(RUN2, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [worker] });
    for (const strip of [withoutPageCuts, withoutPageWhy]) {
        const out = strip(withViews);
        assert.equal("views" in out, false, `${strip.name}: views stripped`);
        assert.equal(out.result, "compiled");
        assert.equal(out.seq, 2);
        assert.deepEqual(withViews.views, [worker], "the original event is untouched");
    }
    const pageRec = recAt({ runHash: RUN2, handle: `@tool:${OUT_OTHER}` });
    const pageId = idOf(pageRec);
    const wPage = await loadSidebarWorld();
    await wPage.dispatch(agentStart(RUN, "worker"));
    await wPage.dispatch(agentStep(RUN, 1, { seq: 1, tool: "fetch_url", token: OUT, result: VSHORT }));
    await wPage.dispatch(agentStep(RUN, 2, { seq: 2, tool: "compile_view", result: "compiled", arguments: { template: TPL, tokens: [`@tool:${OUT}`] }, views: [worker] }));
    await wPage.dispatch(agentResult(RUN, "worker done", 2));
    await wPage.dispatch(withoutPageWhy(agentStart(RUN2, "page-run")));
    await wPage.dispatch(withoutPageWhy(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: VOTHER })));
    await wPage.dispatch(withoutPageWhy(agentStep(RUN2, 2, { seq: 2, tool: "compile_view", result: "compiled", arguments: { template: TPL, tokens: [`@tool:${OUT_OTHER}`] }, views: [worker, pageRec] })));
    await wPage.dispatch(withoutPageWhy(agentResult(RUN2, `![w](@view:${workerId})\n\n![p](@view:${pageId})\n\n![own](@tool:${OUT_OTHER})`, 2)));
    await wPage.flush();
    await openRunOf(wPage, "page-run");
    const aPage = answerEl(wPage);
    assert.ok(aPage, "page-run answer rendered");
    assert.equal(aPage.querySelector(".view-drawn"), null);
    assert.equal(aPage.querySelector(".view-v"), null);
    assert.deepEqual([...aPage.querySelectorAll(".view-fallback")].map((e) => e.textContent), [viewNotInSession(workerId), viewNotInSession(pageId)]);
    assert.ok(!aPage.textContent.includes("Ambra") && !aPage.textContent.includes("Borgo"), "the worker run's value never reaches the page's run");
    assert.ok(aPage.textContent.includes("Corte"), "the page's own plain output still draws");
    const own = recAt({ runHash: RUN2, handle: `@tool:${OUT_OTHER}` });
    const ownId = idOf(own);
    const wHanded = await loadSidebarWorld();
    await wHanded.dispatch(withoutPageCuts(agentStart(RUN2, "handed-over")));
    await wHanded.dispatch(withoutPageCuts(agentStep(RUN2, 1, { seq: 1, tool: "fetch_url", token: OUT_OTHER, result: VOTHER })));
    await wHanded.dispatch(withoutPageCuts(agentStep(RUN2, 2, { seq: 2, tool: "compile_view", result: "compiled", views: [worker, own] })));
    await wHanded.dispatch(withoutPageCuts(agentResult(RUN2, `![w](@view:${workerId})\n\n![o](@view:${ownId})\n\n![own](@tool:${OUT_OTHER})`, 2)));
    await wHanded.flush();
    await openRunOf(wHanded, "handed-over");
    const aHanded = answerEl(wHanded);
    assert.ok(aHanded, "handed-over answer rendered");
    assert.equal(aHanded.querySelector(".view-drawn"), null);
    assert.equal(aHanded.querySelector(".view-v"), null);
    assert.deepEqual([...aHanded.querySelectorAll(".view-fallback")].map((e) => e.textContent), [viewNotInSession(workerId), viewNotInSession(ownId)]);
    assert.ok(!aHanded.textContent.includes("Ambra") && !aHanded.textContent.includes("Borgo"));
    assert.ok(aHanded.textContent.includes("Corte"));
    const wRawWorker = await stepRun(`![w](@view:${workerId})`, { result: VSHORT }, [worker], { task: "raw-worker" });
    assert.ok(answerEl(wRawWorker)?.querySelector(".view-drawn"), "positive control: raw worker run draws its own record");
    assert.deepEqual(valuesDrawn(answerEl(wRawWorker)), ["Ambra", "89", "Borgo", "120"]);
    const wRawOwn = await stepRun(`![o](@view:${ownId})`, { result: VOTHER }, [own], { hash: RUN2, task: "raw-own", token: OUT_OTHER });
    assert.ok(answerEl(wRawOwn)?.querySelector(".view-drawn"), "positive control: an un-stripped run draws its own record");
    assert.deepEqual(valuesDrawn(answerEl(wRawOwn)), ["Corte", "75"]);
});

test("7.2 a page's run never gets compile_view: the unusable-builtins set still carries it and the page-run refusal is the ruled sentence", HT, async () => {
    assert.equal(PAGE_RUN_UNUSABLE_BUILTINS.has("compile_view"), true);
    assert.equal(COMPILE_VIEW_PAGE_RUN, "Error: compile_view is not available in a run a page started.");
});
