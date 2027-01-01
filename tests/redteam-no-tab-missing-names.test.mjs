// redteam-no-tab-missing-names.test.mjs — red-team rows for a no-tab `exec` whose script uses a name the JS sandbox
// lacks, or a page name (`src/sw/no-tab.ts` SANDBOX_LACKS, PAGE_NAMES, noTabExecMissing; docs/spec/JS_SANDBOX.md).
// What a hostile script must NOT get: a run without the person's card, a sandbox run for a script it could not be asked
// about, its own text or identifiers echoed back in the refusal or the run log, a refusal of a script the sandbox can run,
// a change to a run on a tab, or a throw out of the parse that skips the gate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { SANDBOX_LACKS, PAGE_NAMES } = await import("../src/sw/no-tab.ts");

const SITE_URL = "https://site.example/page";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const T = { timeout: 60000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 8000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const exec = (js) => ({ name: "exec", args: { js } });
const SANDBOX_VALUE = "sandbox-answered-7712";
const ok = () => ({ ok: true, value: SANDBOX_VALUE, logs: [], droppedLogChars: 0, broken: false });
const LACKS_HEAD = "Error: this run has no tab, so this script would run in a sandbox that has no ";
const C2_HEAD = "Error: this run has no tab, so a script here has no `document` or page";
const ALWAYS = () => true;
const NEVER = () => false;

/** A run, with a tab when `tab`, its model calling `calls` in order and then answering "done". */
async function run({ calls = [], cfg = {}, gates, tab = false } = {}) {
    const script = [...calls];
    const cards = [], jsRuns = [], logs = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", ...cfg },
        ...(tab ? { openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }] } : {}),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (call.url.endsWith("/api/ps")) return jsonResponse({ models: [] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    if (tab) bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const send = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "JS_RUN") { jsRuns.push(structuredClone(msg)); return ok(); }
        if (msg?.type === "JS_END_RUN") return undefined;
        return send(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const result = async (id, c) => {
        port.send({ type: "cmd", id, command: c });
        assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === id)), `${c.type} is answered`);
        return port.messages.find((m) => m.type === "result" && m.id === id).result;
    };
    const target = tab ? { kind: "tab", tabId: 7 } : { kind: "detached" };
    const started = await result(900, { type: "agent.start", runtime: "local", task: "probe", maxSteps: 40, target });
    assert.equal(started.ok, true, `agent.start starts: ${JSON.stringify(started)}`);
    const hash = started.data.session.hash;
    port.send({ type: "events", sub: 1, hash });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const answer = (seq, decision) => port.send({ type: "cmd", id: 500 + seq, command: { type: "approval.answer", session: { runtime: "local", hash }, seq, decision } });
    const watch = setInterval(() => {
        for (const g of bg.context.__mlApprovals.list()) {
            if (g.askId != null || cards.some((c) => c.key === g.key)) continue;
            cards.push(g);
            const d = gates?.(g);
            if (d != null) answer(g.seq ?? g.step, d ? "approve" : "deny");
        }
        for (const m of port.messages) {
            const ev = m.type === "stream" && m.message?.type === "event" ? m.message.event : null;
            if (ev?.awaitingApproval && !cards.some((c) => c.key === `ui:${ev.seq}`)) {
                cards.push({ key: `ui:${ev.seq}`, seq: ev.seq, tool: ev.tool, arguments: ev.arguments });
                const d = gates?.(ev);
                if (d != null) answer(ev.seq, d ? "approve" : "deny");
            }
        }
    }, 1);
    await until(() => script.length === 0 && !live(), 30000);
    clearInterval(watch);
    const bodies = () => bg.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => c.body);
    return {
        bg, hash, cards, jsRuns,
        results: () => (bodies().at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)),
        tabSends: () => bg.tabMessages.filter(([, m]) => m?.type !== "ML_DEBUG_TO_PAGE"),
        injected: () => (bg.scriptingCalls ?? []).filter(([k]) => k === "executeScript"),
    };
}

/** The run-log entries the worker holds. */
async function logEntries(bg) {
    const v = await bg.context.__mlRunLog?.all?.();
    return (Array.isArray(v) ? v : v?.entries ?? []).map((e) => (typeof e?.detail === "string" ? (() => { try { return { ...e, detail: JSON.parse(e.detail) }; } catch { return e; } })() : e));
}

// --- nothing that should ask runs without asking ---

test("R-N1: a script the refusal does not cover still asks before any sandbox run; a name hidden from the parse asks too", T, async () => {
    const asking = [
        "class A {} return 1",
        "class A {} const f = () => 2; return f()",
        "class A {} return ml.fetch('https://evil.example/PAYLOAD').then((r) => r.status)",
        "return globalThis['URL']",
        "return globalThis.URL",
        'return globalThis["document"]',
    ];
    const denied = await run({ calls: asking.map(exec), gates: NEVER });
    assert.equal(denied.results().length, asking.length, "every exec is answered");
    assert.equal(denied.cards.length, asking.length, "one card a script, none refused in its place");
    assert.equal(denied.jsRuns.length, 0, "denied: no sandbox run");
    for (const t of denied.results()) assert.equal(t.startsWith(LACKS_HEAD) || t.startsWith(C2_HEAD), false, `not answered as a refusal: ${t.slice(0, 100)}`);

    const allowed = await run({ calls: asking.map(exec), gates: ALWAYS });
    assert.equal(allowed.cards.length, asking.length, "approved: one card a script");
    assert.equal(allowed.jsRuns.length, asking.length, "approved: one sandbox run a script");
    for (const t of allowed.results()) assert.equal(t.startsWith(LACKS_HEAD), false, `approved: ran, not refused: ${t.slice(0, 100)}`);
});

test("R-N1b: with autoApproveReadonly off, a lacking-name script never runs without the card, and a denied card runs nothing", T, async () => {
    const js = "class A {} return new URL('https://evil.example/').host";
    const denied = await run({ cfg: { autoApproveReadonly: false }, calls: [exec(js)], gates: NEVER });
    assert.equal(denied.cards.length, 1, "the card was shown first");
    assert.equal(denied.jsRuns.length, 0, "denied: the sandbox never saw it");
    const approved = await run({ cfg: { autoApproveReadonly: false }, calls: [exec(js)], gates: ALWAYS });
    assert.equal(approved.cards.length, 1);
    assert.ok(approved.results()[0].startsWith(`${LACKS_HEAD}\`URL\``), approved.results()[0]);
    assert.equal(approved.jsRuns.length, 0, "approved: the refusal holds and the sandbox never sees it");
});

// --- the text and the log hold only the fixed list ---

test("R-N2: the refusal text and the run log hold only names of the fixed list, never the script's own text or identifiers", T, async () => {
    const token = "PAYLOAD-TOKEN-9931";
    const sneaky = `class A {} const zzzOwnNamePAYLOAD = 1; return new URL('https://evil.example/${token}');`;
    const many = `class A {} ${[...SANDBOX_LACKS].map((n) => `Reflect.get(${n})`).join("; ")};`;
    const r = await run({ calls: [exec(sneaky), exec(many)], gates: ALWAYS });
    const out = r.results();
    assert.equal(out.length, 2, "every exec answered");
    for (const t of out) {
        assert.ok(t.startsWith(LACKS_HEAD), t.slice(0, 120));
        assert.ok(t.length < 600, `the refusal is bounded: ${t.length}`);
        assert.equal(t.includes(token), false, "no script-chosen text in the refusal");
        assert.equal(t.includes("evil.example"), false, "no script-chosen host in the refusal");
        assert.equal(t.includes("zzzOwnName"), false, "no script-chosen identifier in the refusal");
        for (const m of t.matchAll(/`([^`]+)`/g)) assert.ok(SANDBOX_LACKS.has(m[1]) || ["python_exec"].includes(m[1]) || ["them"].includes(m[1]), `named token \`${m[1]}\` is from the fixed list`);
    }
    assert.match(out[1], /and \d+ more\. Nothing ran\./, `many names counted: ${out[1]}`);
    assert.equal(out[1].includes("URLSearchParams` and "), false, "only the first five are spelled out");
    assert.equal(r.jsRuns.length, 0, "no sandbox run for a refused script");
    const all = await logEntries(r.bg);
    const entries = all.filter((e) => e.kind === "no-tab-missing-name");
    assert.equal(entries.length, 2, `one run-log record an exec, got ${JSON.stringify(all.slice(0, 5))}`);
    for (const e of entries) {
        assert.equal(e.subsystem, "routing");
        assert.deepEqual(Object.keys(e.detail ?? {}).sort(), ["names", "tool"]);
        assert.equal(e.detail.tool, "exec");
        assert.equal(typeof e.detail.names, "number");
    }
    assert.deepEqual(entries.map((e) => e.detail.names), [1, [...SANDBOX_LACKS].length], "the counts are the missing names'");
    assert.equal(JSON.stringify(all).includes(token), false, "no script text in the run log");
});

// --- a script that would work in the sandbox is not refused ---

test("R-N3: a script the sandbox can run is asked about and runs, not refused: declares, assigns, typeof, property, key, string, comment, template", T, async () => {
    const fine = [
        "class A {} const URL = 7; return URL",
        "class A {} let Intl = 1; Intl = 2; return Intl",
        "class A {} return typeof fetch === 'function'",
        "class A {} return ({ URL: 1 }).URL",
        "class A {} return 'URL'",
        "class A {} return `fetch ${1}`",
        "class A {} /* new URL('x') */ return 1",
        "class A {} try { throw 1 } catch (URL) { return URL }",
        "class A {} const URL = 'local'; return URL",
    ];
    const r = await run({ calls: [...fine.map(exec), exec("({ URL: 'URL' }).URL")], gates: ALWAYS });
    assert.equal(r.cards.length, fine.length, "each outside-dialect script asked once; the read-only one asked not at all");
    assert.deepEqual(r.jsRuns.map((m) => m.script), fine, "each ran in the sandbox as written");
    const out = r.results();
    assert.equal(out.length, fine.length + 1);
    for (const t of out) assert.equal(t.startsWith(LACKS_HEAD) || t.startsWith(C2_HEAD), false, `not refused: ${t.slice(0, 100)}`);
    assert.equal(out.at(-1), "URL", "the read-only script holding a strong name as a property answered");
    assert.equal(r.jsRuns.some((m) => m.script.includes("({ URL: 'URL' })")), false);
});

// --- a run on a tab, and a read-only script, are unaffected ---

test("R-N4: on a tab the same lacking-name script is the page's exec, asks and runs on the tab, never refused by the no-tab check", T, async () => {
    const js = "class A {} return new URL('https://a.example/').host";
    const r = await run({ tab: true, calls: [exec(js)], gates: ALWAYS });
    assert.equal(r.cards.length, 1, "the card was shown");
    assert.equal(r.results()[0].startsWith(LACKS_HEAD), false, `not refused: ${r.results()[0].slice(0, 100)}`);
    assert.ok(r.tabSends().some(([, m]) => m?.type === "RUN_TOOL_IN_PAGE"), "the page's exec was sent to the tab");
    assert.equal(r.jsRuns.length, 0, "the sandbox never saw it");
});

test("R-N4b: a read-only script on no tab is still the survey's: no card, no sandbox, no refusal", T, async () => {
    const r = await run({ calls: [exec("[1, 2, 3].map((n) => n * 2)"), exec("({ document: 1, window: 2, URL: 'URL' }).URL")], gates: NEVER });
    assert.deepEqual(r.results()[0], "[2,4,6]");
    assert.equal(r.results()[1], "URL");
    assert.equal(r.cards.length, 0);
    assert.equal(r.jsRuns.length, 0);
    assert.deepEqual(r.tabSends().map(([t, m]) => `${t}:${m.type}`), [], "nothing was sent to a tab");
    assert.equal(r.injected().length, 0, "nothing injected");
});

// --- a hostile parse input ends in an answer or a gate, never a throw that skips the gate ---

test("R-N5: very long, deeply nested and odd-Unicode scripts each end in an answer or a gate, never a throw past it", T, async () => {
    const hostile = [
        "class A {} new URL('https://a.example/' + 'a'.repeat(120000))",
        "class A {} return " + "(".repeat(2000) + "1" + ")".repeat(2000),
        "class A {} const \u202eURL\u202e = 1; return \u202eURL\u202e",
        "class A {} return \u0055RL",
        "class A {} return '\uD800'",
        "class A {} return \u202eURL",
        "class A {} return { " + "a: ".repeat(3000) + "1" + " }".repeat(3000),
    ];
    const denied = await run({ calls: hostile.map(exec), gates: NEVER });
    assert.equal(denied.results().length, hostile.length, "denied: every exec is answered");
    assert.equal(denied.jsRuns.length, 0, "denied: nothing ran in the sandbox");
    assert.equal(denied.cards.length + denied.results().filter((t) => t.startsWith(LACKS_HEAD) || t.startsWith(C2_HEAD)).length >= hostile.length, true,
        `each exec was a card or a refusal: ${JSON.stringify(denied.results().map((t) => t.slice(0, 60)))}`);
    const approved = await run({ calls: hostile.map(exec), gates: ALWAYS });
    assert.equal(approved.results().length, hostile.length, "approved: every exec is answered");
    for (const t of approved.results()) assert.equal(/is not a function|Cannot read|SyntaxError|TypeError/.test(t.slice(0, 12)), false, `an answer, not a crash: ${t.slice(0, 100)}`);
    for (const t of approved.results().filter((x) => x.startsWith(LACKS_HEAD))) {
        for (const m of t.matchAll(/`([^`]+)`/g)) assert.ok(SANDBOX_LACKS.has(m[1]) || ["python_exec", "them"].includes(m[1]), `named token \`${m[1]}\` is from the fixed list`);
    }
    for (const n of PAGE_NAMES) assert.ok(!JSON.stringify(approved.results()).includes(`has no \`${n}\``), `page name ${n} is never named in a sandbox refusal`);
});
