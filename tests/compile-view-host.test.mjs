// compile-view-host.test.mjs — `compile_view` in a whole worker-built run (isolated-harness runOn over the built
// worker): offered by default (OFFER_COMPILE_VIEW), kept out of a resumed run whose stored tools lack it; with the
// bundle's offer patched off, a name outside the run's tools whose text no call pays; offered, answered by the run host at its own step with the same compile
// `ml.view.compile` reaches (docs/spec/PROVENANCE_TEMPLATES.md, "The function form", "The compile step", "How the model
// learns of it"). The tool's own rows are in compile-view-tool.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

// The built worker reads OFFER_COMPILE_VIEW = true; `offer` sets it per test, before the run's worker is loaded (null:
// the bundle as built).
const realRead = fs.readFileSync;
let offer = null;
fs.readFileSync = function (p, ...rest) {
    const text = realRead.call(this, p, ...rest);
    if (offer !== null && typeof text === "string" && String(p).endsWith(path.join("dist", "background.js"))) {
        const patched = text.replace(/var OFFER_COMPILE_VIEW = (true|false);/, `var OFFER_COMPILE_VIEW = ${offer};`);
        if (patched === text && !text.includes(`var OFFER_COMPILE_VIEW = ${offer};`)) throw new Error("compile-view-host.test: dist/background.js has no `var OFFER_COMPILE_VIEW = ...;` (rebuild dist/)");
        return patched;
    }
    return text;
};

const { runOn } = await import("./isolated-harness.mjs");
const { COMPILE_VIEW_ONE_HANDLE, COMPILE_VIEW_BARE_HANDLE } = await import("../src/tools/compile-view-tool.ts");

const HT = { timeout: 60000 };
/** The ceiling on compile_view's definition, ~tokens per call as sent (the loop's own `title` parameter included; the
 *  schema with empty texts is ~67 of it). PROPOSED to the coordinator in place of the plan's 80, which no text fits;
 *  150 before the optional `name`, whose schema and text are ~23. */
const BUDGET = 175;
const DATA = "https://data.example/v.json";
const T = "({ data }) => <Text>{data.a}</Text>";
/** A secret-free marker in the value: an answer that carries it carries a value. */
const MARK = "ZQXVALUE";
/** An exec's answer: its returned value, the isolated-world note after it dropped. */
const answerOf = (text) => JSON.parse(String(text).split("\n\n(Ran in an isolated world")[0]);
/** A whole run with the offer set to `on` (null: as built): fetch `value` as JSON, then `steps` (a tool step's `args` may be a function of the fetch's id). */
async function run(on, value, steps, opts = {}, path = "userScripts") {
    offer = on;
    try {
        return await runOn(path, steps, { fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: JSON.stringify(value) }, types: { [DATA]: "application/json" }, ...opts });
    } finally { offer = null; }
}
/** The names of the tools each model request of a run offered. */
const offers = (r) => r.bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => (c.body.tools ?? []).map((t) => t.function?.name ?? t.name));
/** The tool definitions the run's first model call carried. */
const toolsSent = (r) => r.bg.calls.find((c) => c.url.includes("/chat/completions")).body.tools ?? [];
const cv = (args) => ({ name: "compile_view", args });

// --- the default, and the upgrade: offered to a run built now, never added to one built without it ---

test("DEFAULT: a worker-built run from the bundle as built offers compile_view, and agent_api_docs beside it, on either exec path", HT, async () => {
    for (const path of ["userScripts", "readonly"]) {
        const names = offers(await run(null, { a: MARK }, [], {}, path))[0];
        assert.ok(names.includes("compile_view"), `${path}: compile_view is offered: ${names}`);
        // Its description points at agent_api_docs for the components (#2523): a run offered it always holds the docs.
        assert.ok(names.includes("agent_api_docs"), `${path}: agent_api_docs is offered beside it: ${names}`);
    }
});

test("UPGRADE: a run stored without compile_view, restored after a worker restart, is not offered it on its next turn; the same run built now is", HT, async () => {
    // What a run built before the offer went on stored: its tools without compile_view. Put back as the turn's snapshot
    // (a settled turn drops it), the worker evicted, then the person's follow-up resumes it from what was stored.
    let snap;
    const between = (i, { bg }) => { if (!snap) snap = structuredClone(Object.entries(bg.localStore).find(([k]) => k.startsWith("ml_bgrun_"))); };
    const onEnd = async (bg, hash) => {
        assert.equal(snap?.[0], `ml_bgrun_${hash}`, "the run's snapshot was stored while it ran");
        for (let i = 0; i < 4000 && bg.localStore[snap[0]]; i++) await new Promise((r) => setTimeout(r, 0));
        const old = snap[1].p.tools;
        assert.ok(old.some((t) => t.name === "compile_view"), "positive control: the snapshot holds the tool before it is taken out");
        bg.localStore[snap[0]] = { ...snap[1], p: { ...snap[1].p, tools: old.filter((t) => t.name !== "compile_view") }, ts: Date.now() };
        await bg.context.__mlEvictForTest();
    };
    const steps = [() => "return 0;", { end: true }, cv((id) => ({ template: T, tokens: [`@tool:${id}`] }))];
    const r = await run(null, { a: MARK }, steps, { between, onEnd });
    const o = offers(r);
    assert.ok(o[0].includes("compile_view"), "the first turn, built now, is offered it");
    assert.ok(!o.at(-1).includes("compile_view"), `the resumed turn is offered what was stored: ${o.at(-1)}`);
    assert.equal(r.results.at(-1), 'Error: no tool named "compile_view".');
    assert.ok(!r.results.join("\n").includes("@view:"), "no view was minted");
});

// --- not offered (the bundle's offer patched off): the name is outside the run's tools, and no call pays its text ---

test("NOT OFFERED: a worker-built run with the offer off's model calls carry no compile_view text: 0 tokens added per call", HT, async () => {
    const r = await run(false, { a: MARK }, []);
    const sent = toolsSent(r);
    assert.ok(sent.length > 0, "the run's call carried its tools");
    assert.ok(!JSON.stringify(sent).includes("compile_view"), "no definition, and no other tool's text, names compile_view");
    assert.ok(!sent.some((t) => (t.function?.name ?? t.name) === "compile_view"));
});

test("NOT OFFERED: a model naming compile_view is answered the loop's own 'no tool named' and nothing is compiled", HT, async () => {
    const r = await run(false, { a: MARK }, [cv((id) => ({ template: T, tokens: [`@tool:${id}`] }))]);
    assert.equal(r.results[0], 'Error: no tool named "compile_view".');
    assert.ok(!r.results.join("\n").includes("@view:"), "no view was minted");
});

// --- offered: the run host answers, at the call's own step ---

test("OFFERED: the would-be figure: compile_view's definition adds at most BUDGET tokens to every call", HT, async () => {
    const r = await run(true, { a: MARK }, []);
    const def = toolsSent(r).find((t) => (t.function?.name ?? t.name) === "compile_view");
    assert.ok(def, "offered, the definition is sent");
    const est = (t) => Math.ceil(JSON.stringify(t).length / 4);   // the repo's ~4 characters per token (estTokens, export.ts)
    const tokens = est(def);
    // For the record the PR reports: every offered tool's figure beside it.
    console.log(`tool definitions, ~tokens per call: ${toolsSent(r).map((t) => `${t.function?.name ?? t.name} ${est(t)}`).join(", ")}`);
    assert.ok(tokens <= BUDGET, `~${tokens} tokens: over the budget of ${BUDGET}`);
});

test("OFFERED: the tool compiles the fetch's JSON pointer and answers the same shape and outline as ml.view.compile, at another id", HT, async () => {
    const r = await run(true, { a: MARK }, [
        cv((id) => ({ template: T, tokens: [`@tool:${id}`] })),
        (id) => `const r = await ml.view.compile(${JSON.stringify(T)}, "@tool:${id}"); return r;`,
        cv((id) => ({ template: T, tokens: [`@tool:${id}`] })),
    ]);
    const [first, fromCode, again] = r.results;
    const lines = String(first).split("\n");
    assert.match(lines[0], new RegExp(`^compiled @view:[0-9a-f]{7} for @tool:${r.id}$`), first);
    const fn = answerOf(fromCode);
    assert.equal(lines[1], `requires ${fn.requires}`, "the same required shape");
    assert.equal(lines[2], `draws ${fn.draws}`, "the same outline");
    const toolId = lines[0].split(" ")[1];
    assert.notEqual(toolId, fn.view, "another step, another place: another id");
    assert.notEqual(String(again).split("\n")[0].split(" ")[1], toolId, "a later step's same compile mints at its own place");
    for (const t of [first, again]) assert.ok(!String(t).includes(MARK), "no value in the answer");
});

test("OFFERED: the refusals reach the model through the host, and a handle the run does not hold answers 'unknown handle'", HT, async () => {
    const forged = "@tool:abc1234";
    const r = await run(true, { a: MARK }, [
        cv(() => ({ template: T, tokens: [] })),
        cv((id) => ({ template: T, tokens: [`@tool:${id}`, `@tool:${id}`] })),
        cv((id) => ({ template: T, tokens: [`@tool:${id} | head -1`] })),
        cv((id) => ({ template: T, tokens: [`@view:${id}`] })),
        cv(() => ({ template: T, tokens: [forged] })),
    ]);
    assert.deepEqual(r.results.slice(0, 4), [COMPILE_VIEW_ONE_HANDLE, COMPILE_VIEW_ONE_HANDLE, COMPILE_VIEW_BARE_HANDLE, COMPILE_VIEW_BARE_HANDLE]);
    assert.match(String(r.results[4]), new RegExp(`^not compiled, \\d+ errors?\\n.*unknown handle ${forged}`, "s"));
});

test("OFFERED: two compiles in two turns, each its turn's second step, mint two ids: the mint's seq carries the run's seq base", HT, async () => {
    // Turn 1: the fetch, then the compile. Turn 2 restarts the per-turn count: a refusal, then the same compile. Only the
    // seq base keeps the second compile from the first one's place, and so from its id.
    const compile = cv((id) => ({ template: T, tokens: [`@tool:${id}`] }));
    const r = await run(true, { a: MARK }, [compile, { end: true }, cv(() => ({ template: T, tokens: [] })), compile]);
    const ids = r.results.filter((t) => /^compiled @view:/.test(String(t))).map((t) => String(t).split(" ")[1]);
    assert.equal(ids.length, 2, `two compiles answered: ${JSON.stringify(r.results).slice(0, 2000)}`);
    for (const v of ids) assert.match(v, /^@view:[0-9a-f]{7}$/);
    assert.notEqual(ids[0], ids[1], "the second turn's compile is at another place");
});

test("OFFERED: a compile that throws with the server URL, the API key and the model filter in its message answers the model with none of them", HT, async () => {
    const KEY = `sk-live-${"Rt5".repeat(10)}`, FILTER = "^default-mo.*$";   // a key long enough to be a key (MIN_KEY); a filter the run's model passes
    // The double of view-from-code.test.mjs's scrub row: the worker realm's Object.keys throws for the one value marked
    // `__boom`, which only the compile's faking walks. This pins that the host's catch scrubs what reaches the model.
    // armed when the compile step is scripted, after the fetch: the fetch's own reading of the value must not throw
    let armed = false;
    const r = await run(true, { __boom: 1 }, [cv((id) => { armed = true; return { template: "({ data }) => <Text>{data.__boom}</Text>", tokens: [`@tool:${id}`] }; })], {
        configExtra: { apiKey: KEY, modelFilter: FILTER },
        // before the run starts: a tool call is no exec script, so `between` does not fire for it
        onBg: (bg) => {
            // A registered value, so the compile's faking walks the value (with no forms there is nothing to fake).
            bg.setLocal({ ml_secret_registry: [{ name: "OTHER", value: `sk_live_${"Qw9".repeat(10)}` }] });
            const RealmObject = vm.runInContext("Object", bg.context), keys = RealmObject.keys;
            RealmObject.keys = function (o) { if (armed && o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, "__boom")) throw new Error(`boom at http://host/api/chat/completions with ${KEY} under ${FILTER}`); return keys(o); };
        },
    });
    const text = String(r.results[0]);
    assert.match(text, /^Error: .*boom/s, text);
    for (const secret of ["http://host", KEY, FILTER]) assert.ok(!text.includes(secret), `the answer carries ${secret}: ${text}`);
    // Every result is scrubbed again where it crosses into the model's context (forModel, which logs a `scrubbed` record
    // when it cuts). The catch's own scrub hands that layer clean text, so no such record names compile_view: a catch that
    // passed the raw message on would still be cut there, and would log it.
    const scrubbed = (await r.bg.context.__mlRunLog.all()).filter((x) => x.run === r.hash && x.subsystem === "tool" && x.kind === "scrubbed" && x.detail?.tool === "compile_view");
    assert.deepEqual(JSON.parse(JSON.stringify(scrubbed)), [], "the catch scrubbed the message before the model layer had to");
});

// --- the step's record of a view (6a): written by this host only, and only what the id is minted from ---

/** The finished step events the run's tab heard, by seq (the last one heard for a seq is the step as it ended). */
const stepsHeard = () => { const by = new Map(); return { onStep: (_bg, ev) => { if (!ev.pending && ev.seq != null) by.set(ev.seq, JSON.parse(JSON.stringify(ev))); }, steps: () => [...by.values()] }; };

test("RECORD: a compile_view step and an exec step that compiled carry their views, each with the id that step's result names and that viewId mints from it", HT, async () => {
    const { viewId } = await import("../src/view/view-id.ts");
    const heard = stepsHeard();
    const r = await run(true, { a: MARK }, [
        cv((id) => ({ template: T, tokens: [`@tool:${id}`] })),
        (id) => `const a = await ml.view.compile(${JSON.stringify(T)}, "@tool:${id}"); const b = await ml.view.compile("({ data }) => <Stack><Text>{data.a}</Text></Stack>", "@tool:${id}"); return [a.view, b.view];`,
        cv(() => ({ template: T, tokens: [] })),
    ], { onStep: heard.onStep });
    const byTool = (t) => heard.steps().filter((e) => e.tool === t);
    const [cvStep, refused] = byTool("compile_view");
    assert.equal(cvStep.views.length, 1);
    const [rec] = cvStep.views;
    assert.deepEqual({ template: rec.template, handle: rec.handle, n: rec.n }, { template: T, handle: `@tool:${r.id}`, n: 0 });
    assert.equal(rec.view, String(r.results[0]).split(" ")[1], "the id the model was answered");
    assert.equal(viewId({ runHash: r.hash, seq: cvStep.seq, n: 0 }, rec.template, rec.handle), rec.view);
    const execStep = byTool("exec").at(-1);
    assert.deepEqual(execStep.views.map((v) => v.n), [0, 1]);
    assert.deepEqual(execStep.views.map((v) => v.view), answerOf(r.results[1]));
    for (const v of execStep.views) assert.equal(viewId({ runHash: r.hash, seq: execStep.seq, n: v.n }, v.template, v.handle), v.view);
    assert.equal(refused.views, undefined, "a refused compile records nothing");
    assert.ok(!JSON.stringify(heard.steps().map((e) => e.views ?? [])).includes(MARK), "no value in any record");
});

test("RECORD: a template holding a registered value is compiled but recorded nowhere, so its embed can only draw as plain output", HT, async () => {
    const SECRET = `sk_live_${"Pz7".repeat(10)}`;
    const heard = stepsHeard();
    const tpl = `({ data }) => <Text>${SECRET} {data.a}</Text>`;
    await run(true, { a: MARK }, [cv((id) => ({ template: tpl, tokens: [`@tool:${id}`] }))], {
        onStep: heard.onStep, onBg: (bg) => bg.setLocal({ ml_secret_registry: [{ name: "PAY", value: SECRET }] }),
    });
    const step = heard.steps().find((e) => e.tool === "compile_view");
    assert.ok(step, "the compile ran");
    assert.equal(step.views, undefined);
});

// --- a tool's name as the handle: bound to that tool's latest output, and the record keeps the id ---

test("ALIAS: compile_view over `@tool:fetch_url` binds the latest fetch, answers its id, and records that id; a later fetch moves only a new compile", HT, async () => {
    const DATA2 = "https://data.example/w.json";
    const heard = stepsHeard();
    offer = true;
    let r;
    try {
        r = await runOn("userScripts", [
            cv(() => ({ template: T, tokens: ["@tool:fetch_url"] })),
            { name: "fetch_url", args: { url: DATA2, token: "w" } },
            cv(() => ({ template: T, tokens: ["@tool:fetch_url"] })),
            cv(() => ({ template: T, tokens: ["@tool:python_exec"] })),
        ], { fetches: [{ url: DATA, token: "v" }], bodies: { [DATA]: JSON.stringify({ a: MARK }), [DATA2]: JSON.stringify({ a: "later" }) }, types: { [DATA]: "application/json", [DATA2]: "application/json" }, onStep: heard.onStep });
    } finally { offer = false; }
    const [first, fetched, second, none] = r.results.map(String);
    const laterId = /@tool:([0-9a-f]{7})/.exec(fetched)?.[1];
    assert.ok(laterId && laterId !== r.id, fetched);
    assert.match(first, new RegExp(`^compiled @view:[0-9a-f]{7} for @tool:${r.id}\n`), first);
    assert.match(second, new RegExp(`^compiled @view:[0-9a-f]{7} for @tool:${laterId}\n`), second);
    const recs = heard.steps().filter((e) => e.tool === "compile_view" && e.views).map((e) => e.views[0]);
    assert.deepEqual(recs.map((v) => v.handle), [`@tool:${r.id}`, `@tool:${laterId}`], "each record names the id it was bound to, never the tool's name");
    assert.match(none, /unknown handle @tool:python_exec/, "a tool with no output");
});

// --- the docs: served only to a run that has the tool ---

test("DOCS: agent_api_docs serves no Views section and no compile_view reference to a run without the tool, and both to one with it", HT, async () => {
    const asks = [{ name: "agent_api_docs", args: {} }, { name: "agent_api_docs", args: { tool: "compile_view" } }];
    const off = await run(false, { a: MARK }, asks), on = await run(true, { a: MARK }, asks);
    assert.ok(!String(off.results[0]).includes("## Views") && !String(off.results[0]).includes("compile_view"), "the default view names nothing of it");
    assert.match(String(off.results[1]), /^No tool reference for `compile_view`\./);
    assert.ok(!String(off.results[1]).includes("A view is"));
    assert.match(String(on.results[0]), /Views/, "the default view lists the Views section");
    assert.match(String(on.results[1]), /^## Tool reference: `compile_view`/);
    // Image is not documented yet (VIEW_DOCUMENTED): what the model reads of views names no image, tag or photo of it.
    const { viewsSection, viewComponentSections } = await import("../src/tools/api-docs-tool.ts");
    const comps = viewComponentSections(() => true);
    assert.ok(viewsSection(() => true).startsWith("## Views") && comps.length > 3, "positive control: a run with the tool is served both");
    for (const [what, text] of [["the Views section", viewsSection(() => true)], ...comps.map((c) => [c.name, c.body]), ["the compile_view reference", String(on.results[1])]]) {
        assert.ok(!/\bImage\b|<img|photo/i.test(text), `${what} names an image: ${text.match(/.{0,60}(\bImage\b|<img|photo).{0,60}/i)?.[0]}`);
    }
});
