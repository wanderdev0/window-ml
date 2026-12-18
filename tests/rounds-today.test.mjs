// rounds-today.test.mjs — what a ROUND (one model reply with several tool calls) does in a worker-built run TODAY, seen from
// the built worker: the calls run one at a time in call order, so a later call meets the page an earlier one left, and each
// tool event carries a finish stamp and no start stamp. Pinned before the overlap change (docs/spec/ASYNC_CALLS.md,
// "Concurrent rounds", "How it is built, in order" step 1); the loop's own rows are in tests/agent-loop.test.mjs.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`), in the style of tests/nav-arrival-host.test.mjs: a run
// on tab 7 whose model is scripted, with one reply carrying every call of the round.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const START = "https://site.example/page";
const OTHER = "https://b.example/docs";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };

/**
 * A run on tab 7 whose model answers its first turn with ONE reply carrying `round` (a list of { name, args }), then "done".
 * Every tool the page is asked to run is recorded with the tab's URL at that moment (`toPage`) and answers `ran <name>`;
 * a `navigate` moves the tab to its url, as the browser's commit does. `events` are the run's tool events as a surface
 * receives them, in arrival order; `results` are the tool messages the model's second call carried.
 */
async function roundRun(round) {
    const tab = { id: 7, windowId: 3, active: true, url: START, title: "Site" };
    let turns = 0, docN = 1, bg;
    const seen = [], toPage = [], events = [], cards = [];
    const answered = new Set();
    const sender = () => ({ tab: { id: 7, url: tab.url }, url: tab.url, origin: new URL(tab.url).origin, frameId: 0, documentId: `doc-${docN}` });
    const ready = async (url) => {
        const r = plain(await bg.send({ type: "CONTENT_READY" }, sender()));
        for (const a of r?.adopt ?? []) void bg.send({ type: "RUN_READOPTED", payload: { runId: a.runId, pageInfo: `You are on ${url}` } }, sender());
    };
    bg = loadBackground({
        config, openTabs: [tab], siteGate: true, local: { ml_site_always: ["https://site.example", "https://b.example"] },
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            const first = turns++ === 0;
            return first
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: round.map((c, k) => ({ id: `c${k + 1}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.kind === "agent-step" && e.tool) events.push(plain(e));
                // The person approves each card, once.
                if (e?.awaitingApproval && !answered.has(`${e.id}:${e.seq}`)) {
                    answered.add(`${e.id}:${e.seq}`);
                    cards.push(e.tool);
                    void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                }
                return undefined;
            }
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish) return { result: "" };
            if (p.precheck) return { result: "", precheckFailed: false };
            if (p.renderOnly || p.readonlyTry || p.geometry) return { result: "" };
            toPage.push({ name: p.name, url: tab.url });
            if (p.name === "wait") await sleep(Number(p.args.ms) || 0);
            if (p.name === "navigate") {
                const to = p.args.url;
                tab.url = to; docN++; bg.commit(7, { documentId: `doc-${docN}`, url: to });
                setTimeout(() => void ready(to), 5);
                return { result: `Navigating to ${to}` };
            }
            return { result: `ran ${p.name} on ${tab.url}` };
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "work on the site", surface: "hud" });
    for (let i = 0; i < 800 && turns < 2; i++) await sleep(1);
    await sleep(40);
    const results = (seen.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    return { bg, toPage, events, cards, results, turns: () => turns };
}

// --- concurrent rounds: today's order (tests only, before the change) ---

test("a round whose first call navigates: the later tab call runs on the page the navigation left, and results come in call order (the spec keeps this order: tab calls stay serial)", T, async () => {
    const r = await roundRun([{ name: "navigate", args: { url: OTHER } }, { name: "scroll", args: { direction: "down" } }, { name: "scroll", args: { direction: "up" } }]);
    assert.equal(r.turns(), 2, "the round ended and the model was called again");
    assert.deepEqual(r.toPage.map((x) => x.name), ["navigate", "scroll", "scroll"], "the page was asked in call order");
    assert.equal(r.toPage[0].url, START, "the navigation ran on the page the run started on, and moved the tab");
    assert.deepEqual(r.cards, ["navigate"], "only the navigation asked (a new origin); the calls after it ran without a card");
    assert.deepEqual(r.toPage.slice(1).map((x) => x.url), [OTHER, OTHER], "each later call saw the NEW page");
    assert.equal(r.results.length, 3);
    assert.match(r.results[0], /Navigating to https:\/\/b\.example\/docs/);
    assert.match(r.results[1], /ran scroll on https:\/\/b\.example\/docs/);
    assert.match(r.results[2], /ran scroll on https:\/\/b\.example\/docs/);
});

test("a round's tool events: START and DONE alternate call by call, each DONE carries a finish stamp (ts) and no start stamp (flips under concurrent rounds: the STARTs come together and a start stamp is added)", T, async () => {
    const r = await roundRun([{ name: "wait", args: { ms: 30 } }, { name: "scroll", args: { direction: "down" } }]);
    const shape = r.events.map((e) => `${e.pending ? "start" : "done"}:${e.seq}`);
    // A DONE may be fanned more than once (the card's asks); drop repeats of the same row.
    const seq = shape.filter((s, k) => s !== shape[k - 1]);
    assert.deepEqual(seq, ["start:1", "done:1", "start:2", "done:2"], "the second call has no pending row until the first is done");
    for (const e of r.events) {
        assert.equal(typeof e.ts, "number", "a finish (event) stamp: ts");
        for (const f of ["startedAt", "startTs", "start", "startMs", "t0"]) assert.equal(f in e, false, `no ${f} on seq ${e.seq}`);
    }
    const doneAt = (n) => r.events.find((e) => !e.pending && e.seq === n).ts;
    const startAt = (n) => r.events.find((e) => e.pending && e.seq === n).ts;
    assert.ok(startAt(2) >= doneAt(1), "the second call's START stamp is not before the first call's DONE stamp");
});
