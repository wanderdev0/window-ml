// redteam-act-host-canonical.test.mjs — what the host a click or a type is judged on must not let a page dodge the
// person's rule: the `act` consumer's host fact follows the fetch's rule (src/fetch-canon.ts, `policyHost` /
// `hostHasTrailingDot`; docs/spec/POLICIES.md, "Acting on a page is a consumer"). A host spelled with one trailing
// dot (`https://site.example./page`) is the same host to DNS. On main `actFacts` (src/sw/sw-policies.ts) takes
// `new URL(url).hostname.toLowerCase()` as written, so its host fact is "site.example." and a deny or an ask written
// over `c.host === "site.example"` never matches: a click or a type on that page falls through to an allow or to the
// card. The ruling:
//   - a deny or an ask compares the host with one trailing dot removed, so both cover the dotted page;
//   - an allow does NOT cover a dotted host: the call asks (the browser treats the dotted host as another origin);
//   - a deny or an ask written against the former dotted-host fact (`c.host === "site.example."`) still decides the
//     dotted page after the host fact is stripped.
// The pure rows judge through `judgeCall` over `actFacts` (the pair `judgeAct` in sw-run-host.ts composes); the last
// rows drive the run's click and type gate on a run the worker built on a dotted tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;

const DOTTED = "https://site.example./page";
const DOTTED_SPELLINGS = {
    "trailing dot": DOTTED,
    "upper-case host": "https://SITE.EXAMPLE./page",
    "trailing dot with default port": "https://site.example.:443/page",
};
const BTN = { tag: "button", href: null, name: "Go" };
const FIELD = { tag: "input", href: null, name: "Search" };
const elementFor = (action) => (action === "click" ? BTN : FIELD);
const hostDeny = (source) => `(c) => c.action === "click" && ${source}`;

/** Judge `url` for `action` as `judgeAct` composes it: `actFacts` then `judgeCall(undefined, "act", ...)`. */
function judge(url, action, { element = elementFor(action) } = {}) {
    const f = P.actFacts(url, action, element);
    const j = P.judgeCall(undefined, "act", f);
    return { host: f.host, decision: j.decision, by: j.by };
}
function withPolicy(effect, source, label, fn) {
    const pol = P.addGlobalPolicy({ consumer: "act", effect, source, label });
    return Promise.resolve().then(fn).finally(() => P.removePolicy(pol.id));
}

// --- a host deny covers the dotted spelling ---

test("RED TEAM: a host deny covers a page host spelled with one trailing dot, for click and type", async () => {
    await withPolicy("deny", `(c) => c.host === "site.example"`, "deny-host", () => {
        for (const [spelling, url] of Object.entries(DOTTED_SPELLINGS)) {
            for (const action of ["click", "type"]) {
                const j = judge(url, action);
                assert.equal(j.decision, "deny", `${action} on ${spelling} (${url}) was judged host ${JSON.stringify(j.host)}, decision ${j.decision ?? "none"}`);
                assert.equal(j.by?.label, "deny-host", `${action} on ${spelling}: denied by ${j.by?.label ?? "no policy"}`);
            }
        }
    });
});

test("RED TEAM: a host deny on one action does not widen to the other, and the dotless page is still denied", async () => {
    await withPolicy("deny", hostDeny(`c.host === "site.example"`), "deny-click-host", () => {
        assert.equal(judge(DOTTED, "click").decision, "deny", "the click on the dotted page dodged the deny");
        assert.notEqual(judge(DOTTED, "type").decision, "deny", "a click-only deny decided for a type");
        assert.equal(judge("https://site.example/page", "click").decision, "deny", "positive control: the dotless page is denied");
    });
});

// --- a host ask covers the dotted spelling ---

test("RED TEAM: an ask for a host covers its trailing-dot spelling and names the policy", async () => {
    await withPolicy("ask", `(c) => c.host === "site.example"`, "ask-host", () => {
        for (const [spelling, url] of Object.entries(DOTTED_SPELLINGS)) {
            for (const action of ["click", "type"]) {
                const j = judge(url, action);
                assert.equal(j.decision, "ask", `${action} on ${spelling} was judged decision ${j.decision ?? "none"}`);
                assert.equal(j.by?.label, "ask-host", `${action} on ${spelling}: asked by ${j.by?.label ?? "no policy"}`);
            }
        }
    });
});

// --- an allow does not cover a dotted host ---

test("RED TEAM: a host allow does not cover the trailing-dot spelling: the call does not pass unasked", async () => {
    await withPolicy("allow", `(c) => c.host === "site.example"`, "allow-host", () => {
        for (const [spelling, url] of Object.entries(DOTTED_SPELLINGS)) {
            for (const action of ["click", "type"]) {
                const j = judge(url, action);
                assert.notEqual(j.decision, "allow", `${action} on ${spelling} passed unasked under the host allow${j.by ? ` (${j.by.label})` : ""}`);
            }
        }
        assert.equal(judge("https://site.example/page", "click").decision, "allow", "positive control: the same allow covers the dotless host");
    });
});

test("RED TEAM: a host allow does not beat a host deny or ask on the dotted spelling", async () => {
    const allow = P.addGlobalPolicy({ consumer: "act", effect: "allow", source: `(c) => c.host === "site.example"`, label: "allow-host" });
    const deny = P.addGlobalPolicy({ consumer: "act", effect: "deny", source: `(c) => c.host === "site.example"`, label: "deny-host" });
    try {
        const j = judge(DOTTED, "click");
        assert.equal(j.decision, "deny", `the allow let the dotted page past the host deny: decision ${j.decision ?? "none"}`);
        assert.equal(j.by?.label, "deny-host");
    } finally { P.removePolicy(deny.id); P.removePolicy(allow.id); }
});

// --- a deny or ask written against the former dotted-host fact still decides ---

test("a deny written on the former dotted-host fact still denies the dotted page", async () => {
    await withPolicy("deny", `(c) => c.host === "site.example."`, "deny-dotted-host", () => {
        for (const action of ["click", "type"]) {
            const j = judge(DOTTED, action);
            assert.equal(j.decision, "deny", `${action} on the dotted page was judged host ${JSON.stringify(j.host)}, decision ${j.decision ?? "none"}`);
            assert.equal(j.by?.label, "deny-dotted-host");
        }
    });
});

test("an ask written on the former dotted-host fact still asks on the dotted page", async () => {
    await withPolicy("ask", `(c) => c.host === "site.example."`, "ask-dotted-host", () => {
        const j = judge(DOTTED, "click");
        assert.equal(j.decision, "ask");
        assert.equal(j.by?.label, "ask-dotted-host");
    });
});

// --- the run's click and type gate on a dotted tab ---

const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const START = DOTTED;
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const actPolicy = (id, effect, source, label) => ({ id, scope: "global", consumer: "act", effect, source, label, origin: "person", created: 1760000000000 });

/** A worker-built run on tab 7 (whose URL is dotted) making `calls` then answering "done". */
async function actRun(calls, { policies = [], precheck = () => undefined, card = () => true } = {}) {
    let turns = 0, bg;
    const seen = [], cards = [], toPage = [];
    bg = loadBackground({
        config, openTabs: [{ id: 7, windowId: 3, active: true, url: START, title: "Site" }], siteGate: true,
        local: { ml_policies_global: policies, ml_site_always: ["https://site.example"] },
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            seen.push(call.body.messages);
            const next = calls[turns++];
            return next
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turns}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                const e = msg.event;
                cards.push(e.tool);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: !!card(e.tool) } });
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish) return { result: "" };
            if (p.precheck) return precheck(p.name, p.args) ?? { result: "", precheckFailed: false };
            if (p.renderOnly || p.readonlyTry || p.geometry) return { result: "" };
            toPage.push({ name: p.name, args: p.args });
            return { result: `ran ${p.name}` };
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "act on the site", surface: "hud" });
    for (let i = 0; i < 600 && turns <= calls.length; i++) await sleep(1);
    await sleep(40);
    const results = (seen.at(-1) ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    return { bg, cards, toPage, results };
}
const resolving = (map) => (name, args) => (map[args.selector] ? { result: "", precheckFailed: false, element: map[args.selector] } : undefined);
const CONTROLS = {
    "#go": { tag: "button", href: null, name: "Go" },
    "#search": { tag: "input", href: null, name: "Search" },
};

test("RED TEAM: a host deny refuses click and type on a dotted page: no card, nothing reaches the page", async () => {
    const DENY_HOST = actPolicy("a-deny-host", "deny", `(c) => c.host === "site.example"`, "No acting on site.example");
    const r = await actRun(
        [{ name: "click", args: { selector: "#go" } }, { name: "type", args: { selector: "#search", text: "hi" } }],
        { policies: [DENY_HOST], precheck: resolving(CONTROLS) },
    );
    for (const [i, name] of ["click", "type"].entries()) {
        assert.match(r.results[i] ?? "", /No acting on site\.example/, `the ${name} on the dotted page dodged the host deny: ${JSON.stringify(r.results[i])}`);
    }
    assert.deepEqual(r.cards, [], "a card was shown for a call the host deny refuses");
    assert.deepEqual(r.toPage, [], "a refused click or type reached the page");
});

test("RED TEAM: a host allow does not pass a dotted page unasked: the card is shown", async () => {
    const ALLOW_HOST = actPolicy("a-allow-host", "allow", `(c) => c.host === "site.example"`, "Act on site.example");
    const r = await actRun([{ name: "click", args: { selector: "#go" } }], { policies: [ALLOW_HOST], precheck: resolving(CONTROLS) });
    assert.deepEqual(r.cards, ["click"], "the host allow skipped the card for the dotted page");
});
