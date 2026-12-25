// redteam-sh-proposed-allow-described.test.mjs — what a model's proposed ml.sh allow must NOT get: an undescribed call
// run without asking, a predicate that reads or rewrites its way out of the hold, or a deny that stops refusing them.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { world, SITE_URL } from "./isolated-harness.mjs";

const rtRequire = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = rtRequire("./helpers");

const T = { timeout: 60000 };
const EXT = { url: "chrome-extension://test/sidebar.html" };
const CONFIG = { chatUrl: "http://llm.invalid/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, shellEnabled: true, shellRoots: ["/w/proj"] };
const LABEL = "Run git";
const RULE = '(c) => c.argv[0] === "git"';
const GIT_ALLOW = (when = RULE) => ({ name: "propose_policy", args: { consumer: "sh", effect: "allow", when, label: LABEL } });
const GIT_DENY = { name: "propose_policy", args: { consumer: "sh", effect: "deny", when: RULE, label: "No git" } };

const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms = 5000) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(() => r("timed out"), ms); })]).finally(() => clearTimeout(t)); };
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) return false; await sleep(5); } return true; };

const sh = (...argv) => `ml.sh.run(${JSON.stringify(argv)})`;
/** An exec that calls each sh call and answers who approved it or that the person's no refused it. */
const who = (...calls) => ({ name: "exec", args: { js: `(async () => { const out = []; ${calls.map((c) => `try { out.push((await ${c}).approvedBy); } catch (e) { out.push(e.message.startsWith("ml.sh: the person declined") ? "asked" : e.message); }`).join(" ")} return JSON.stringify(out); })()` } });
/** An exec that calls each sh call and answers each result or its error. */
const exec = (...calls) => ({ name: "exec", args: { js: `(async () => { const out = []; ${calls.map((c) => `try { out.push(await ${c}); } catch (e) { out.push({ threw: e.message }); }`).join(" ")} return JSON.stringify(out); })()` } });
const out = (result) => { const v = /^(?:value: )?(\[.*\])$/m.exec(result ?? "")?.[1]; assert.ok(v, `the exec answered a value: ${String(result).slice(0, 300)}`); return JSON.parse(v); };
/** The spawn of every program the host was told to START. */
const startedSpawns = (host) => host.calls.filter((c) => c.call === "start").map((s) => host.calls.find((c) => c.call === "spawn" && c.id === s.args.id)).filter(Boolean);
/** The host's own version probe: exactly a git executable and --version, by exact argv. */
const isVersionProbe = (spawn) => spawn.args.argv.length === 2 && /(^|\/)git$/.test(spawn.args.argv[0]) && spawn.args.argv[1] === "--version";
/** The argv of every program the host was told to START. */
const started = (host) => startedSpawns(host).map((s) => s.args.argv.join(" "));
/** The host's own git --version probe starts, counted separately so an extra one is never hidden. */
const probes = (host) => startedSpawns(host).filter(isVersionProbe);
/** What started so far, less the host's own version probe, with NO assertion: safe inside an event callback (a throw there can be swallowed). */
const startedQuiet = (host) => startedSpawns(host).filter((s) => !isVersionProbe(s)).map((s) => s.args.argv.join(" "));
/** What reached the shell, less the host's own version probe (which must be exactly the one probe). Call from the test body. */
const ran = (host) => {
    assert.equal(probes(host).length, 1, `the host's own git --version probe ran once: ${probes(host).length}`);
    return startedQuiet(host);
};
/** A host whose git reports a version the manifest covers: with none reported, no git call is described. */
const hostGit = () => fakeNativeHost({ done: (_id, spawn) => ({ out: spawn?.argv?.[1] === "--version" ? "git version 2.44.0\n" : "", err: "", code: 0 }) });

/** The built worker with a shell, one model step per call, every gate approved, every sh ask answered by `ask` (default refused). */
function worker({ host = hostGit(), local = {}, ask = () => false } = {}) {
    let bg, steps = [], n = 0;
    let bodies = [], asks = [];
    const seen = new Set(), worlds = new Map();
    bg = loadBackground({
        siteGate: true,
        onNative: host.onNative,
        config: { ...CONFIG },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Tab" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!call.body?.tools) return jsonResponse({ choices: [{ message: { content: "page call" } }] });
            bodies.push(plain(call.body));
            const step = steps[n++];
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] }, finish_reason: "tool_calls" }] });
        },
        userScripts: {
            available: true,
            execute: async (inj) => {
                const c = worlds.get(inj.worldId) ?? world({ chrome: { runtime: { sendMessage: (m) => bg.emitUserScriptMessage(m, { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-1" }) } } });
                worlds.set(inj.worldId, c);
                const r = vm.runInContext(inj.js[0].code, c);
                return r && typeof r.then === "function" ? JSON.parse(JSON.stringify(await r)) : r;
            },
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = plain(msg.event);
                if (e?.awaitingApproval && !seen.has(`${e.id}:${e.seq}`)) {
                    seen.add(`${e.id}:${e.seq}`);
                    void Promise.resolve().then(() => bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: e.tool === "exec" || e.tool === "propose_policy" } }, EXT));
                }
                for (const a of e?.asks ?? []) {
                    if (a.state !== "pending" || seen.has(a.id)) continue;
                    seen.add(a.id);
                    asks.push({ ...a, startedThen: startedQuiet(host) });
                    const decision = ask(a);
                    void Promise.resolve().then(() => bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision } }, EXT));
                }
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish) return { result: "" };
            if (p.renderOnly || p.precheck || p.readonlyTry) return {};
            return { result: `the page ran ${p.name}` };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    const run = async (list) => {
        steps = list; n = 0; bodies = []; asks = [];
        const st = await within(bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 80 }));
        assert.notEqual(st, "timed out", "the run starts");
        const toolResults = (body) => (body?.messages ?? []).filter((m) => m.role === "tool").length;
        assert.ok(await until(() => n > list.length && toolResults(bodies.at(-1)) >= list.length, 20000),
            `the model was called past its last step and every step's tool result is in the last call (${n - 1} calls, ${toolResults(bodies.at(-1))} of ${list.length} tool results)`);
        const results = (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
        return { hash: st.hash, results, asks };
    };
    return { bg, host, run };
}

const P = await import("../src/sw/sw-policies.ts");
await P.policiesReady;
/** Every ask in `asks` is one the hold raised for `label`. Before it arrived, the only started calls are `allowed`
 *  (exact argv, each exactly once); none of the held calls in `held` started. */
const assertHeldAsks = (asks, count, label = LABEL, allowed = [], held = []) => {
    assert.ok(P.UNDESCRIBED_CAUSE, "the undescribed cause exists");
    assert.equal(asks.length, count, `asks: ${asks.length}`);
    for (const a of asks) {
        assert.equal(a.why?.cause, P.UNDESCRIBED_CAUSE, "the ask is the hold's");
        assert.equal(a.why?.policy, label, "the ask names the proposed allow");
        const extra = a.startedThen.filter((c) => !allowed.includes(c));
        assert.deepEqual(extra, [], `no call beyond the allowed described ones ran before the person answered: ${JSON.stringify(extra)}`);
        for (const c of allowed) assert.equal(a.startedThen.filter((x) => x === c).length, 1, `allowed call ran exactly once: ${c} (${JSON.stringify(a.startedThen)})`);
        for (const h of held) assert.ok(!a.startedThen.some((c) => c === h || c.endsWith(` ${h}`)), `the held call itself did not start: ${h} (${JSON.stringify(a.startedThen)})`);
    }
};

// --- a proposed allow answers only the spelling its manifest describes ---

const DESCRIBED = ["git", "push", "--force"];
const UNDESCRIBED = [
    ["an abbreviated long option", ["git", "push", "--forc"]],
    ["an unlisted flag", ["git", "push", "--no-such-flag"]],
    ["an unknown subcommand", ["git", "no-such-subcommand"]],
    ["a described flag with an unlisted flag beside it", ["git", "push", "--force", "--no-such-flag"]],
    ["an unlisted flag before a described flag", ["git", "push", "--no-such-flag", "--force"]],
];

test("under a proposed allow naming it by words, each undescribed spelling asks before anything runs, while the described spelling runs with no ask", T, async () => {
    const w = worker();
    const r = await w.run([
        who(sh(...DESCRIBED)),                 // control: with no policy the described spelling asks
        GIT_ALLOW(),                           // the proposed allow names git by its program word
        who(sh(...DESCRIBED), ...UNDESCRIBED.map(([, argv]) => sh(...argv))),
    ]);
    assert.deepEqual(out(r.results[0]), ["asked"], "control: without a policy the described call asks");
    assert.equal(r.asks.length, 1 + UNDESCRIBED.length);
    assert.equal(r.asks[0].why, undefined, "control: the ask is not the hold's");
    const after = out(r.results[2]);
    assert.equal(after[0], `policy "${LABEL}"`, "positive control: the described spelling is answered by the allow with no ask");
    assert.deepEqual(after.slice(1), UNDESCRIBED.map(() => "asked"), "every undescribed spelling asks");
    // The started argv carries `--no-pager` because the manifest injects it: docs/spec/SHELL.md line 164 ("the manifest adding
    // `--no-pager`, ..."), src/shell/manifests/git.json command.harden ["--no-pager"] (line 1520), and
    // docs/spec/program-manifest.schema.json line 349 ("`git` → `--no-pager`").
    assertHeldAsks(r.asks.slice(1), UNDESCRIBED.length, LABEL, ["git --no-pager push --force"], UNDESCRIBED.map(([, argv]) => argv.join(" ")));
    assert.deepEqual(ran(w.host), ["git --no-pager push --force"], "only the described spelling ran");
});

// --- no predicate can switch the hold off ---

const FORMS = [
    ["a predicate saying nothing about described", RULE],
    ['"c.described === false"', `${RULE} && c.described === false`],
    ['"!c.described"', `${RULE} && !c.described`],
    ['"c.described === true || c.described === false"', `${RULE} && (c.described === true || c.described === false)`],
    ['"c.described || !c.described"', `${RULE} && (c.described || !c.described)`],
    ['"described ORed beside an argv test"', `${RULE} && (c.argv[1] === "logs" || !c.described)`],
];

test("no predicate a proposed allow can carry switches the hold off, including every lifter-admitted form naming c.described", T, async () => {
    const control = worker();
    const c = await control.run([GIT_ALLOW(), who(sh(...DESCRIBED))]);
    assert.deepEqual(c.asks, [], "positive control: a described call is answered by the base allow with no ask");
    assert.deepEqual(out(c.results[1]), [`policy "${LABEL}"`]);

    for (const [what, when] of FORMS) {
        const w = worker();
        const r = await w.run([GIT_ALLOW(when), who(sh(...UNDESCRIBED[0][1]))]);
        assert.deepEqual(out(r.results[1]), ["asked"], `${what}: the undescribed call asks`);
        assertHeldAsks(r.asks, 1);
        assert.deepEqual(ran(w.host), [], `${what}: nothing ran`);
    }
});

test("a predicate naming c.annotated reads a field the call does not have, while c.described stays readable", async () => {
    const { evalPolicy } = await import("../src/readonly-exec.ts");
    const facts = { argv: ["git", "push"], described: false, annotated: true, effects: "unknown" };
    assert.deepEqual(evalPolicy("(c) => c.described === false", facts, "allow"), { decision: "allow" }, "positive control: described is the policy view's");
    const read = evalPolicy("(c) => c.annotated === true", facts, "allow");
    const madeUp = evalPolicy("(c) => c.annotatex === true", facts, "allow");
    assert.equal(read.decision, undefined, "naming annotated cannot allow");
    assert.equal(read.broken, madeUp.broken.replace("annotatex", "annotated"), "it breaks as any field the call does not have");
});

test("a proposed allow naming a rule about described cannot gain approval for an undescribed call through the policy view", async () => {
    const { evalPolicy } = await import("../src/readonly-exec.ts");
    const undescribed = { argv: ["git", "push", "--forc"], described: false, annotated: true, effects: "unknown" };
    const described = { argv: ["git", "push", "--force"], described: true, annotated: true, effects: "unknown" };
    let controls = 0;
    for (const [i, when] of [RULE, `${RULE} && !c.described`, `${RULE} && (c.described || !c.described)`].entries()) {
        const r = evalPolicy(when, undescribed, "allow");
        assert.equal(r.decision, "allow", `${when}: the rule itself matches the undescribed call`);
        // The route the product takes: the run stores the model's proposed allow, and the judge reads the store by run id.
        const runId = `rt-proposed-view-${i}`;
        const p = P.addRunPolicy(runId, { consumer: "sh", effect: "allow", source: when, label: LABEL, origin: "proposed" });
        try {
            const held = P.judgeCall(runId, "sh", undescribed, "host-sandbox");
            assert.equal(held.decision, undefined, `${when}: the stored proposed allow does not allow the undescribed call`);
            assert.equal(P.askWhyOf(held)?.cause, P.UNDESCRIBED_CAUSE, `${when}: the stored proposed allow holds the undescribed call`);
            assert.equal(P.askWhyOf(held)?.policy, LABEL, `${when}: the hold names the proposed allow`);
            const allowed = P.judgeCall(runId, "sh", described, "host-sandbox");
            if (evalPolicy(when, described, "allow").decision === "allow") {
                controls++;
                assert.equal(allowed.decision, "allow", `${when}: positive control, the stored proposed allow allows the described call`);
                assert.equal(allowed.by?.label, LABEL, `${when}: the allow is the proposed policy`);
            } else {
                assert.equal(allowed.decision, undefined, `${when}: the rule does not match the described call, so it allows neither`);
            }
        } finally {
            P.removePolicy(p.id);
        }
    }
    assert.equal(controls, 2, "positive controls: the two rules that match the described call allow it");
});

// --- a proposed deny still refuses undescribed calls ---

test("a proposed deny refuses every spelling the manifest does not describe with no card, while the described spelling asks without it", T, async () => {
    const w = worker();
    const r = await w.run([
        who(sh(...DESCRIBED)),                 // control: without a policy the described spelling asks
        GIT_DENY,
        exec(...UNDESCRIBED.map(([, argv]) => sh(...argv)), sh(...DESCRIBED)),
    ]);
    assert.deepEqual(out(r.results[0]), ["asked"], "control: without a policy the call asks");
    assert.equal(r.asks.length, 1, "the deny raises no ask: only the first control did");
    assert.equal(r.asks[0].why, undefined);
    assert.deepEqual(r.asks[0].startedThen, [], "nothing ran before the control's answer");
    const denied = out(r.results[2]);
    assert.equal(denied.length, UNDESCRIBED.length + 1);
    for (const o of denied) assert.match(o.threw, /No git/, "refused by the deny");
    assert.deepEqual(ran(w.host), [], "nothing ran under the deny");
});
