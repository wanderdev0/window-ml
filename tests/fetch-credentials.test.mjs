// fetch-credentials.test.mjs — how `ml.fetch` and `fetch_url` read `credentials` (src/fetch-credentials.ts): every value at
// every entry, so what a gate asks about is what the fetch then sends.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { asPerson, credentialsRefusal } from "../src/fetch-credentials.ts";
import { fetchTool } from "../src/ml/ml-tool-factories.ts";
import { recordedFetches } from "../src/sw/policy-proposal.ts";
import { evalReadonly } from "../src/readonly-exec.ts";
import { Denied, NotInDialect } from "../src/readonly-exec/limits.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadDomWorld, loadPageWorld, ownRepo } = require("./helpers");

const T = { timeout: 30000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const YES = [true, "include"];
const NO = [undefined, null, false, "omit"];
/** Each refused value, and how the sentence names it. */
const REFUSED = [
    ["same-origin", '"same-origin"'], ["true", '"true"'], ["false", '"false"'], ["OMIT", '"OMIT"'], ["Include", '"Include"'], ["", '""'],
    ["x".repeat(41), "a string"], [1, "a number"], [0, "a number"], [{}, "an object"], [["omit"], "an array"],
];
const KEY = "sk-live-0123456789abcdef";
const sentence = (got) => `credentials must be true or "include" (fetch as the user, with their cookies), or false, "omit" or absent (no cookies). Got ${got}, so nothing was fetched.`;
const show = (v) => JSON.stringify(v) ?? "absent";
const withValue = (v) => (v === undefined ? {} : { credentials: v });

// --- the rule ---

test("the two ways to say yes, the four to say no, and everything else refused and read as yes", () => {
    for (const v of YES) assert.deepEqual([asPerson(v), credentialsRefusal(v)], [true, null], show(v));
    for (const v of NO) assert.deepEqual([asPerson(v), credentialsRefusal(v)], [false, null], show(v));
    for (const [v, got] of REFUSED) assert.deepEqual([asPerson(v), credentialsRefusal(v)], [true, sentence(got)], show(v));
    assert.deepEqual([asPerson(NaN), credentialsRefusal(NaN)], [true, sentence("a number")]);
    for (const v of [...REFUSED.map(([x]) => x), NaN, () => 1, Symbol("s"), 1n]) assert.doesNotMatch(credentialsRefusal(v), / {2}|\n/, "one line, single spaces");
});

// --- the page's ml.fetch ---

test("the page's ml.fetch sends the worker yes or no, and a refused value sends nothing", async () => {
    const w = loadDomWorld("<p>x</p>", { url: "https://site.example/page" });
    const sent = [];
    w.fromInjected((e) => { if (e.data?.type === "FETCH_URL_REQUEST") sent.push(e.data.payload.credentials); });
    for (const v of [...YES, ...NO]) void w.ml.fetch("https://other.example/x", withValue(v)).catch(() => {});
    for (const [v, got] of REFUSED) {
        const said = await Promise.race([w.ml.fetch("https://other.example/x", { credentials: v }).then(() => "a result", (e) => e.message), sleep(50).then(() => "nothing")]);
        assert.equal(said, sentence(got), show(v));
    }
    assert.deepEqual(sent, [true, true, false, false, false, false]);
});

// --- the worker's FETCH_URL, whatever posts it ---

test("the worker's FETCH_URL sends cookies only for a yes, and refuses the rest before any request", async () => {
    const sent = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", debugMode: "off", autoApproveSameOriginAuth: true },
        onFetch: async (call) => { sent.push(call.opts.credentials); return { ok: true, status: 200, url: call.url, headers: { get: () => "text/plain" }, text: async () => "body" }; },
    });
    const page = "https://site.example/page";
    const send = (v) => bg.send({ type: "FETCH_URL", payload: { url: "https://site.example/x", format: "html", ...withValue(v) } }, { tab: { id: 9, url: page }, url: page });
    for (const [v, want] of [...YES.map((x) => [x, "include"]), ...NO.map((x) => [x, "omit"])]) {
        sent.length = 0;
        const r = await send(v);
        assert.ok(r.data, show(v));
        assert.deepEqual([...new Set(sent)], [want], show(v));
    }
    sent.length = 0;
    for (const [v, got] of REFUSED) assert.equal((await send(v)).error, sentence(got), show(v));
    assert.deepEqual(sent, []);
});

// --- fetch_url, in a run the worker built ---

/** A worker-built run on tab 7 whose model calls fetch_url once with `args`, under `policies`. The person approves every
 *  card, `onCard` first; `before` runs ahead of the run. `cards` is each card's "as you" host, `whys` the policy it names. */
async function hostRun(args, { policies = [], before, onCard } = {}) {
    const tab = { id: 7, windowId: 3, active: true, url: "https://site.example/page", title: "Site" };
    let turns = 0, bg;
    const seen = [], cards = [], whys = [], sent = [], steps = [];
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: KEY, model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        openTabs: [tab], siteGate: true, local: { ml_site_always: ["https://site.example"], ml_policies_global: policies },
        onFetch: async (call) => {
            if (/^https:\/\/(data|site)\.example\//.test(call.url)) { sent.push(call.opts.credentials); return { ok: true, status: 200, url: call.url, headers: { get: () => "text/plain" }, text: async () => "body" }; }
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            return turns++ ? jsonResponse({ choices: [{ message: { content: "done" } }] })
                : jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "fetch_url", arguments: JSON.stringify(args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            const e = msg.type === "ML_DEBUG_TO_PAGE" ? msg.event : null;
            if (e?.tool === "fetch_url" && !e.pending) steps.push(e.approval);
            if (e?.awaitingApproval) {
                cards.push(e.renderIn?.asYou ?? null);
                whys.push(e.askWhy?.policy ?? null);
                await onCard?.(bg, sent);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
            }
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    await before?.(bg);
    await bg.context.__mlStartUserRunForTest(7, { task: "read it", surface: "hud" });
    for (let i = 0; i < 600 && turns < 2; i++) await sleep(1);
    await sleep(40);
    return { cards, whys, sent, steps, result: String((seen.at(-1) ?? []).findLast((m) => m.role === "tool")?.content) };
}

test("fetch_url's card says it runs as the person exactly when the fetch then sends their cookies", T, async () => {
    for (const [v, asYou, mode] of [...YES.map((x) => [x, "data.example", "include"]), ...NO.map((x) => [x, null, "omit"])]) {
        const r = await hostRun({ url: "https://data.example/x", format: "html", ...withValue(v) });
        assert.deepEqual(r.cards, [asYou], show(v));
        assert.deepEqual([...new Set(r.sent)], [mode], show(v));
        assert.match(r.result, /body/, show(v));
    }
});

test("fetch_url with a refused value: no card, no request, and the model reads which values it takes", T, async () => {
    for (const [v, got] of REFUSED) {
        const r = await hostRun({ url: "https://data.example/x", credentials: v });
        assert.deepEqual([r.cards, r.sent, r.steps.at(-1)], [[], [], "skipped"], show(v));
        assert.ok(r.result.startsWith(`Error: ${sentence(got)}`), `${show(v)}: ${r.result}`);
    }
});

/** A saved policy over fetch, as the policy page stores one. */
const policy = (effect, source, label) => ({ id: `p-${effect}`, scope: "global", consumer: "fetch", effect, source, label, origin: "person", created: 1760000000000 });

test("a policy reads the same yes or no the fetch sends: an allow for no-cookie reads covers a no and never a yes", T, async () => {
    const policies = [policy("allow", '(c) => c.host === "data.example" && !c.credentials', "plain reads")];
    for (const v of ["omit", null]) {
        const r = await hostRun({ url: "https://data.example/x", format: "html", credentials: v }, { policies });
        assert.deepEqual([r.cards, [...new Set(r.sent)]], [[], ["omit"]], show(v));
    }
    assert.deepEqual((await hostRun({ url: "https://data.example/x", format: "html", credentials: "include" }, { policies })).cards, ["data.example"]);
});

test("the card names the ask policy that matched a no", T, async () => {
    const policies = [policy("ask", '(c) => c.host === "data.example" && !c.credentials', "ask for plain reads")];
    for (const v of ["omit", null]) assert.deepEqual((await hostRun({ url: "https://data.example/x", format: "html", credentials: v }, { policies })).whys, ["ask for plain reads"], show(v));
});

test("the card names the allow policy that is gone for a no, and not for a yes, which it never covered", T, async () => {
    const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
    const before = async (bg) => {
        const { data } = await bg.send({ type: "POLICIES", payload: { op: "add", effect: "allow", source: '(c) => c.host === "data.example"', label: "data.example is fine" } }, EXT);
        await bg.send({ type: "POLICIES", payload: { op: "remove", id: data.global.at(-1).id } }, EXT);
    };
    for (const [v, why] of [...NO.map((x) => [x, "data.example is fine"]), ...YES.map((x) => [x, null])]) {
        assert.deepEqual((await hostRun({ url: "https://data.example/x", format: "html", ...withValue(v) }, { before })).whys, [why], show(v));
    }
});

test("an allow saved while the card is up answers it for a no, and leaves a yes to the person", T, async () => {
    const add = { type: "POLICIES", payload: { op: "add", effect: "allow", source: '(c) => c.host === "data.example"', label: "data.example is fine" } };
    const before = async (v) => {   // what was requested before the person answered
        let was;
        const onCard = async (bg, sent) => { await bg.send(add, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" }); for (let i = 0; i < 20 && !sent.length; i++) await sleep(3); was = [...new Set(sent)]; };
        await hostRun({ url: "https://data.example/x", format: "html", credentials: v }, { onCard });
        return was;
    };
    assert.deepEqual([await before("omit"), await before("include")], [["omit"], []]);
});

test("a refused value on the origin the run is on, where no card is needed, still sends nothing", T, async () => {
    for (const [v, got] of REFUSED) {
        const r = await hostRun({ url: "https://site.example/other", credentials: v });
        assert.deepEqual([r.cards, r.sent], [[], []], show(v));
        assert.ok(r.result.startsWith(`Error: ${sentence(got)}`), `${show(v)}: ${r.result}`);
    }
});

test("a registered secret given as the value is masked in the sentence the model reads", T, async () => {
    const { result } = await hostRun({ url: "https://data.example/x", credentials: KEY });
    assert.match(result, /^Error: credentials must be true/);
    assert.match(result, /so nothing was fetched\.$/m);
    assert.equal(result.includes(KEY), false, result);
});

// --- fetch_url as a tool, which a page-built run checks in the page ---

test("the tool's own check refuses what the rule refuses, and its card names the person's session only for a yes", () => {
    const tool = fetchTool.call({ defineTool: (t) => t });
    for (const v of [...YES, ...NO]) {
        const args = { url: "https://data.example/x", ...withValue(v) };
        assert.equal(tool.precheck(args), null, show(v));
        assert.equal(tool.render(null, args).asYou, asPerson(v) ? "data.example" : undefined, show(v));
        assert.equal(tool.render(null, { ...args, rendered: true }).note, asPerson(v) ? "rendered (runs the page's JS)" : "rendered privately (incognito — no cookies, runs the page's JS)", show(v));
    }
    for (const [v, got] of REFUSED) assert.equal(tool.precheck({ url: "https://data.example/x", credentials: v }), `Error: ${sentence(got)}`, show(v));
});

test("the result's note says the fetch ran as the person only for a yes", async () => {
    const tool = fetchTool.call({ defineTool: (t) => t, fetch: async (url) => ({ url, ok: true, status: 200, type: "text", text: "body" }) });
    const note = async (v, rendered) => (await tool.run({ url: "https://data.example/x", rendered, ...withValue(v) })).renderIn.note;
    for (const v of NO) assert.deepEqual([await note(v, false), await note(v, true)], [undefined, "rendered (ran the page's JS)"], show(v));
    for (const v of YES) assert.deepEqual([await note(v, false), await note(v, true)], Array(2).fill("as you (sends your cookies)"), show(v));
});

test("a page-built run's gate frees a read of the agent's own source for a no, asks for a yes, and skips a refused value", T, async () => {
    const url = `https://raw.githubusercontent.com/${ownRepo()}/main/injected.ts`;
    const run = async (v) => {
        let turn = 0, gates = 0;
        const world = loadPageWorld({
            config: { autoApproveSelfSource: true },
            onRuntimeMessage: (m) => m.type === "FETCH_URL" ? { data: { url, ok: true, status: 200, type: "text", text: "source" } }
                : m.type === "GET_CONFIG" || m.type === "MODEL_CAPS" ? undefined
                : { data: turn++ ? { content: "done", tool_calls: [] } : { content: "", tool_calls: [{ id: "c1", name: "fetch_url", arguments: { url, ...withValue(v) } }] } },
        });
        await world.ml.agent("read it", { tools: [world.ml.fetchTool()], vision: false, approve: () => { gates++; return true; } });
        return [gates, world.runtimeCalls.filter((c) => c.type === "FETCH_URL").map((c) => c.payload.credentials)];
    };
    for (const v of NO) assert.deepEqual(await run(v), [0, [false]], show(v));
    for (const v of YES) assert.deepEqual(await run(v), [1, [true]], show(v));
    for (const [v] of REFUSED) assert.deepEqual(await run(v), [0, []], show(v));
});

// --- a read-only survey, and a run's recorded calls ---

test("a read-only survey reads the cache for a no, and anything else is left to the person", async () => {
    const hit = { url: "https://x.test/a", status: 200, ok: true, type: "text", text: "kept" };
    const asked = [];
    const ml = { getModel: async () => "m", fetch: async () => { throw new Error("RAN: a real fetch"); }, _fetchCached: (_u, mode) => { asked.push(mode.credentials); return hit; } };
    const run = (opts) => evalReadonly(`ml.fetch("https://x.test/a", ${opts}).text`, {}, ml);
    for (const o of ["{}", "{ credentials: null }", "{ credentials: false }", '{ credentials: "omit" }', '{ credentials: "OMIT".toLowerCase() }']) assert.equal((await run(o)).value, "kept", o);
    assert.deepEqual([...new Set(asked)], [false]);
    // Adversarial: a value that only looks like a no, or turns into one when read as text, is no "omit".
    for (const o of ["{ credentials: true }", '{ credentials: "include" }', '{ credentials: "same-origin" }', '{ credentials: "" }', "{ credentials: 0 }", '{ credentials: ["omit"] }',
        '{ credentials: { toString: () => "omit" } }', '{ credentials: { valueOf: () => false } }', '{ credentials: () => "omit" }']) await assert.rejects(run(o), (e) => e instanceof Denied || e instanceof NotInDialect, o);
});

test("a run's recorded fetches count as the person's exactly when the call would send their cookies", () => {
    const of = (v) => recordedFetches([{ role: "assistant", content: "", tool_calls: [{ id: "c", name: "fetch_url", arguments: { url: "https://data.example/x", ...withValue(v) } }] }])[0].credentials;
    for (const v of [...YES, ...NO, ...REFUSED.map(([x]) => x)]) assert.equal(of(v), asPerson(v), show(v));
});
