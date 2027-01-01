// refused-approval.test.mjs — a step's `approval` reads `refused` where the call did not run and no person's Deny decided
// it, and `denied` only for a person's or the approvals channel's answer: each writer of the value, every reader of it,
// what the worker emits before the loop does, and how a run stored before the value existed still reads.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import "./stub-css.mjs";   // export.ts imports a bundled .css (hljs theme)

const require = createRequire(import.meta.url);
const { loadBackground, jsonResponse } = require("./helpers.js");

// --- a scripted chrome for the modules imported straight into this process ---
const area = () => { const m = {}; return { get: async (k) => (typeof k === "string" ? { [k]: m[k] } : Array.isArray(k) ? Object.fromEntries(k.filter((x) => x in m).map((x) => [x, m[x]])) : k && typeof k === "object" ? Object.fromEntries(Object.keys(k).map((x) => [x, x in m ? m[x] : k[x]])) : { ...m }), set: async (o) => { Object.assign(m, o); }, remove: async () => {} }; };
globalThis.chrome = {
    storage: { session: area(), local: area(), sync: area(), onChanged: { addListener() {}, removeListener() {} } },
    runtime: { getManifest: () => ({ version: "0" }), onMessage: { addListener() {} }, id: "x" },
    tabs: { get: async () => ({}), sendMessage: async () => {} },
};

const { runBackgroundAgent } = await import("../src/agent/agent-host.ts");
const { addGlobalPolicy, removePolicy } = await import("../src/sw/sw-policies.ts");
const { settingBeforeCard } = await import("../src/sw/sw-change-setting.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");

// --- each writer of the value: the result beside it names the cause ---

/** Runs one call through the worker's host with `deps` and `cfg` on top of a scripted model; resolves the finished step and the result. */
async function oneCall(name, args, deps = {}, cfg = {}) {
    const turns = [{ content: "", tool_calls: [{ id: "c1", name, arguments: args }] }, { content: "done", tool_calls: [] }];
    let i = 0, done;
    const ran = [];
    const { result } = await runBackgroundAgent({ task: "t", systemPrompt: "S", tools: [{ name, requiresApproval: true }], ...cfg }, {
        callModel: async () => turns[i++] || { content: "done" },
        delegateTool: async (n) => { ran.push(n); return { result: "ran" }; },
        approve: async () => false,
        emit: (ev) => { if (ev && ev.tool === name && !ev.pending) done = ev; },
        ...deps,
    });
    return { approval: done?.approval, said: result.transcript[0].result, ran };
}

const deny = { decision: "deny", label: "no way" };
const setting = (args) => ({ name: "change_setting", args, deps: { settingPolicy: (a) => settingBeforeCard("refused-rows", a) } });

const REFUSALS = [
    { cause: "a policy denies the page the run arrived on", name: "exec", args: { js: "1" }, deps: { arrivalRefused: () => 'Refused: the policy "no way" denies this page.' }, says: /the policy "no way" denies this page/ },
    { cause: "an act policy denies a click", name: "click", args: { selector: "b" }, deps: { actPolicy: async () => deny }, says: /policy "no way"/ },
    { cause: "an act policy denies a type", name: "type", args: { selector: "b", text: "x" }, deps: { actPolicy: async () => deny }, says: /policy "no way"/ },
    { cause: "change_setting: a malformed setting", ...setting({ value: "dark" }), says: /^Error: .*key/ },
    { cause: "change_setting: an unknown setting", ...setting({ key: "noSuchSetting", value: "x" }), says: /noSuchSetting/ },
    { cause: "change_setting: not offered in this run", name: "change_setting", args: { key: "theme", value: "dark" }, deps: { settingPolicy: async () => ({ refused: "Error: change_setting is not offered in this run." }) }, says: /not offered in this run/ },
    { cause: "a navigate policy denies", name: "navigate", args: { url: "https://a.example/" }, deps: { navPolicy: () => deny }, says: /Refused by the policy "no way".*Do not navigate/ },
    { cause: "a fetch policy denies", name: "fetch_url", args: { url: "https://a.example/" }, deps: { fetchPolicy: () => deny }, says: /Refused by the policy "no way".*Do not retry this fetch/ },
    { cause: "an unattended run and a call that would need a card", name: "exec", args: { js: "1" }, cfg: { unattended: true }, says: /unattended/i },
    { cause: "a gate answered by a policy", name: "exec", args: { js: "1" }, deps: { approve: async () => ({ approved: false, source: "policy", feedback: 'the policy "no way" refuses it' }) }, says: /^Denied by a policy the person set while the card was showing/ },
    { cause: "a gate closed by the worker", name: "exec", args: { js: "1" }, deps: { approve: async () => ({ approved: false, source: "worker" }) }, says: /^Denied by the extension, before the person answered/ },
    { cause: "an approval the worker turned down", name: "exec", args: { js: "1" }, deps: { approve: async () => ({ approved: false, source: "mismatch", feedback: "Not what the card showed." }) }, says: /^Not what the card showed\.$/ },
    { cause: "an answer of that source that says approved", name: "exec", args: { js: "1" }, deps: { approve: async () => ({ approved: true, source: "mismatch" }) }, says: /^Refused by the extension after the call was approved\. It did not run\.$/ },
];

for (const r of REFUSALS) {
    test(`refused: ${r.cause}`, async () => {
        const o = await oneCall(r.name, r.args, r.deps, r.cfg);
        assert.deepEqual(o.ran, [], "the call did not run");
        assert.equal(o.approval, "refused");
        assert.match(o.said, r.says, "the result names the cause");
    });
}

test("refused: a change_setting a setting policy denies", async () => {
    const p = addGlobalPolicy({ consumer: "setting", effect: "deny", source: `(c) => c.key === "theme"`, label: "theme stays" });
    try {
        const o = await oneCall("change_setting", { key: "theme", value: "dark" }, { settingPolicy: (a) => settingBeforeCard("refused-deny", a) });
        assert.deepEqual(o.ran, []);
        assert.equal(o.approval, "refused");
        assert.match(o.said, /theme stays/);
    } finally { removePolicy(p.id); }
});

for (const [who, answer, says] of [
    ["a card's Deny", false, /^Denied by the user\./],
    ["a person's Deny with a comment", { approved: false, source: "user", feedback: "no" }, /^Denied by the user: no/],
    ["the approvals channel's Deny", { approved: false, source: "external" }, /^Denied by an external approver/],
]) {
    test(`denied: ${who}`, async () => {
        const o = await oneCall("exec", { js: "1" }, { approve: async () => answer });
        assert.deepEqual(o.ran, []);
        assert.equal(o.approval, "denied");
        assert.match(o.said, says);
    });
}

// --- the step the worker emits as soon as a gate is answered, before the loop's own ---

const SITE = { id: 7, url: "https://site.example/page", title: "Site" };
const EXT_PAGE = { url: "chrome-extension://test/sidebar.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };

/** One worker-built run making one call; `answer(bg, event)` answers its card. Resolves the step's `approval` as each event carried it. */
async function gatedRun(call, answer) {
    let turns = 0, bg;
    bg = loadBackground({
        config, openTabs: [SITE], siteGate: true, local: { ml_site_always: ["https://site.example"] },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse(turns++ === 0
                ? { choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] }
                : { choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) { await answer(bg, msg.event); return undefined; }
            return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined;
        },
    });
    await bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud" }, { approvalRouting: "both" });
    const steps = () => bg.tabMessages.map(([, m]) => m).filter((m) => m.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-step" && m.event.tool === call.name).map((m) => m.event);
    for (let i = 0; i < 2000 && !steps().some((e) => !e.pending); i++) await new Promise((r) => setTimeout(r, 1));
    return { early: steps().find((e) => e.pending && e.approval !== undefined)?.approval, done: steps().find((e) => !e.pending)?.approval };
}

const FETCH = { name: "fetch_url", args: { url: "https://other.example/x" } };
const click = (decision) => (bg, ev) => { void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, decision } }); };
const channel = (decision) => (bg) => { for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, decision); };
const policy = (effect) => async (bg) => { await bg.send({ type: "POLICIES", payload: { op: "add", effect, label: `${effect} other`, source: '(c) => c.host === "other.example"' } }, EXT_PAGE); };

for (const [who, answer, approval] of [
    ["a card's Approve", click(true), "user"],
    ["a card's Deny", click(false), "denied"],
    ["the approvals channel's Approve", channel(true), "user"],
    ["the approvals channel's Deny", channel(false), "denied"],
    ["a policy that denies while the card shows", policy("deny"), "refused"],
    ["a policy that allows while the card shows", policy("allow"), "consented"],
]) {
    test(`the early emit and the loop agree: ${who} is ${approval}`, { timeout: 20000 }, async () => {
        const got = await gatedRun(FETCH, answer);
        assert.equal(got.early, got.done, "the two events of the one gate");
        assert.equal(got.done, approval);
    });
}

test("the early emit and the loop agree: a card the worker closes is refused", { timeout: 20000 }, async () => {
    const got = await gatedRun({ name: "change_setting", args: { key: "theme", value: "dark" } }, (bg) => { bg.setSync({ theme: "light" }); });
    assert.equal(got.early, got.done, "the two events of the one gate");
    assert.equal(got.done, "refused");
});

// --- every reader of the value handles both answers that say no ---

/** The brace block around `at` in `src`. */
function blockAround(src, at) {
    let open = at, depth = 0;
    while (open >= 0 && !(src[open] === "{" && depth === 0)) { if (src[open] === "}") depth++; else if (src[open] === "{") depth--; open--; }
    let end = open + 1;
    for (depth = 1; end < src.length && depth; end++) depth += src[end] === "{" ? 1 : src[end] === "}" ? -1 : 0;
    return src.slice(open, end);
}

const sources = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [])
    .flatMap((e) => e.name === "node_modules" ? [] : e.isDirectory() ? sources(join(dir, e.name)) : /\.(ts|tsx|css)$/.test(e.name) && !/\.gen\.ts$/.test(e.name) ? [join(dir, e.name)] : []);

test("every place in src/ and mobile/src that compares or maps an approval value handles `refused` wherever it handles `denied`", () => {
    const root = new URL("..", import.meta.url).pathname;
    const found = { comparison: [], map: [], union: [], css: [] }, missing = [];
    const note = (kind, file, text, ok) => { found[kind].push(file); if (!ok) missing.push(`${file}: ${text.trim().slice(0, 160)}`); };
    const compares = /\b\w*[aA]pproval\w*(?:\?\.\w+)?\s*[!=]==?\s*["']denied["']|["']denied["']\s*[!=]==?\s*\w*(?:\.|\?\.)?approval\b/;
    for (const path of [...sources(join(root, "src")), ...sources(join(root, "mobile", "src"))]) {
        const src = readFileSync(path, "utf8"), file = path.slice(root.length);
        for (const line of src.split("\n")) {
            if (file.endsWith(".css")) { if (/^[^:/]*\.appr-denied\b[^{]*\{/.test(line)) note("css", file, line, /\.appr-refused\b/.test(line)); continue; }
            if (compares.test(line)) note("comparison", file, line, /["']refused["']/.test(line));
            if (/"self-source"\s*\|/.test(line)) for (const u of line.match(/(?:"[a-z-]+"\s*\|\s*)+"[a-z-]+"/g) ?? []) if (u.includes('"self-source"') && u.includes('"denied"')) note("union", file, u, u.includes('"refused"'));
        }
        for (const m of src.matchAll(/^\s*["']self-source["']\s*:/gm)) { const b = blockAround(src, m.index); if (/\bdenied\s*:/.test(b)) note("map", file, b.split("\n")[0] || file, /\brefused\s*:/.test(b)); }
    }
    for (const [kind, files] of Object.entries(found)) assert.ok(files.length, `the scan found no ${kind}: it no longer sees the readers`);
    assert.deepEqual(missing, []);
});

// --- a run stored before `refused` existed ---

// What the code before wrote for a policy's refusal, as the panel stored it.
const STORED = {
    hash: "old", kind: "agent", task: "t", status: "done", summary: "stopped", startTs: 1, lastTs: 2,
    steps: [{ step: 1, seq: 1, ts: 1, tool: "navigate", arguments: { url: "https://a.example/" }, approval: "denied", result: 'Refused by the policy "no way", without asking. Do not navigate there; the person set this rule.' }],
};

test("UPGRADE: a policy refusal stored as `denied` exports as it did, in Markdown and JSON", () => {
    const { md } = serializeSession(STORED);
    assert.match(md, /denied by user/);
    assert.doesNotMatch(md, /not by the user|navigated to/);
    assert.equal(JSON.parse(serializeSessionJson(STORED)).session.steps[0].approval, "denied");
});

test("a refused step exports as `refused (not by the user)`, with no navigation divider", () => {
    const s = { ...STORED, steps: [{ ...STORED.steps[0], approval: "refused", result: "turned away" }] };
    const { md } = serializeSession(s);
    assert.match(md, /refused \(not by the user\)/);
    assert.doesNotMatch(md, /denied by user|navigated to/);
    assert.equal(JSON.parse(serializeSessionJson(s)).session.steps[0].approval, "refused");
});

// Four navigates as a panel stored them. None of the results starts with "Error", so only the approval says which ran.
const NAVIGATES = [
    ["cancelled", "https://cancelled.example/", "The user cancelled the run. Stop here and wait for their next instructions — do not retry this call."],
    ["skipped", "https://skipped.example/", "No element matches the target."],
    ["refused", "https://refused.example/", 'Refused by the policy "no way", without asking.'],
    ["user", "https://ran.example/", "Navigated."],
].map(([approval, url, result], i) => ({ step: i + 1, seq: i + 1, ts: i + 1, tool: "navigate", arguments: { url }, approval, result }));

test("UPGRADE: of four stored navigates only the one that ran gets the navigation line, and every call stays in both exports", () => {
    const s = { ...STORED, steps: NAVIGATES };
    const { md } = serializeSession(s);
    assert.deepEqual([...md.matchAll(/navigated to (\S+) · session resumed/g)].map((m) => m[1]), ["https://ran.example/"]);
    const steps = JSON.parse(serializeSessionJson(s)).session.steps;
    for (const [i, st] of NAVIGATES.entries()) {
        assert.ok(md.includes(st.arguments.url), `Markdown: the arguments of the ${st.approval} call`);
        assert.ok(md.includes(st.result), `Markdown: the result of the ${st.approval} call`);
        assert.deepEqual([steps[i].arguments, steps[i].result], [st.arguments, st.result], `JSON: the ${st.approval} call`);
    }
});
