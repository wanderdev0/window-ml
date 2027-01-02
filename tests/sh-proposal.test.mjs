// sh-proposal.test.mjs — propose_policy over ml.sh calls (#2512 slice 2): the per-run tool, lift-or-refuse, the probes, the
// run's sh-call record, the derived card, approval and judging, and the upgrade rows.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { createHash } from "node:crypto";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { world, SITE_URL } from "./isolated-harness.mjs";
import { wireRun, wireCall, OFFSCREEN } from "./ml-wire-harness.mjs";

// --- the built worker with a shell: what the rows about approving, judging and upgrading drive ---

const wkRequire = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadSidebarWorld, closeSidebarWorlds } = wkRequire("./helpers");
const { openSettings: wkOpenSettings } = wkRequire("./sidebar-helpers");
const { IDBFactory: WkIDBFactory } = wkRequire("fake-indexeddb");
const { fileId: wkFileId } = await import("../src/pointers/file-pointer.ts");

const WK_T = { timeout: 60000 };
const WK_EXT = { url: "chrome-extension://test/sidebar.html" };
/** The hash a `wkWorker({ fixedRun: true })` mints for its runs, so a stored run policy can be seeded under it. */
const WK_RUN = "5a".repeat(16);
const WK_CONFIG = { chatUrl: "http://llm.invalid/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false, shellEnabled: true, shellRoots: ["/w/proj"] };
const WK_PDF = { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7 WK").toString("base64") };
const WK_PDF_DOC = { pageCount: 1, pages: [{ n: 1, text: "Report", kind: "text", measure: {} }] };
const wkPlain = (x) => JSON.parse(JSON.stringify(x ?? null));
const wkSleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** `p`, or the sentence `timed out` after `ms`: no row waits for ever. */
const wkWithin = (p, ms = 5000) => { let t; return Promise.race([p, new Promise((r) => { t = setTimeout(() => r("timed out"), ms); })]).finally(() => clearTimeout(t)); };
const wkUntil = async (f, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) return false; await wkSleep(5); } return true; };

/** The model's propose_policy call for one sh rule. */
const wkPropose = (effect, when, label) => ({ name: "propose_policy", args: { consumer: "sh", effect, when, label } });
/** An exec that makes each call in turn and answers a JSON list: each result, or `{ threw }`. */
const wkExec = (...calls) => ({ name: "exec", args: { js: `(async () => { const out = []; ${calls.map((c) => `try { out.push(await ${c}); } catch (e) { out.push({ threw: e.message }); }`).join(" ")} return JSON.stringify(out); })()` } });
const wkSh = (...argv) => `ml.sh.run(${JSON.stringify(argv)})`;
/** The list a `wkExec` answered, as the model read it. */
const wkOut = (result) => { const v = /^(?:value: )?(\[.*\])$/m.exec(result ?? "")?.[1]; assert.ok(v, `the exec answered a value: ${String(result).slice(0, 300)}`); return JSON.parse(v); };

/** The argv of every program the host was told to START, joined: what reached the shell. */
const wkStarted = (host) => host.calls.filter((c) => c.call === "start").map((s) => host.calls.find((c) => c.call === "spawn" && c.id === s.args.id)?.args.argv.join(" "));

/** fakeNativeHost that also speaks `put`/`write`/`commit`; a path holding "old" already exists. */
function wkPutHost() {
    const host = fakeNativeHost();
    const inner = host.onNative;
    host.onNative = (name, e) => {
        const recv = inner(name, { send: (m) => e.send(m?.value?.host === "window-ml-host" ? { ...m, value: { ...m.value, put: { max: 1 << 20 } } } : m), close: (why) => e.close(why) });
        if (!recv) return null;
        const rels = new Map();
        let n = 0;
        return (m) => {
            const { seq, call } = m, a = m.args ?? {};
            if (call === "put") {
                host.calls.push(m);
                const id = `p${++n}`, exists = String(a.path).includes("old");
                rels.set(id, a.path);
                return e.send({ seq, value: { id, path: `/w/proj/${a.path}`, root: "/w/proj", rel: a.path, exists, existingSize: exists ? 7 : null, size: a.size, tilde: [], expiresInMs: 600000 } });
            }
            if (call === "write") { host.calls.push(m); return e.send({ seq, value: { id: a.id, received: a.offset } }); }
            if (call === "commit") { host.calls.push(m); return e.send({ seq, value: { id: a.id, path: rels.get(a.id), rel: rels.get(a.id), size: 11, sha256: "0".repeat(64) } }); }
            if (call === "discard" && rels.has(a.id)) { host.calls.push(m); return e.send({ seq, value: {} }); }
            return recv(m);
        };
    };
    return host;
}

/**
 * The built worker with a shell. `run(steps)` is one run whose model makes one tool call per step, then answers "done".
 * Every gate and every ask is answered at once, so nothing is left waiting: a gate by `card(event)` (default: exec and
 * propose_policy approved, anything else denied), a shell ask by `ask(ask)` (default: denied).
 */
function wkWorker({ host = fakeNativeHost(), local = {}, fixedRun = false, files, card = (e) => e.tool === "exec" || e.tool === "propose_policy", ask = () => false, element } = {}) {
    let bg, steps = [], n = 0;
    let bodies = [], cards = [], asks = [], events = [], ran = [];
    const seen = new Set();
    const worlds = new Map();
    bg = loadBackground({
        siteGate: true,
        onNative: host.onNative,
        config: { ...WK_CONFIG },
        local: { ml_site_always: ["https://site.example"], ...local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Tab" }],
        ...(files ? { indexedDB: new WkIDBFactory(), onPdfRead: () => ({ ok: true, doc: WK_PDF_DOC }) } : {}),
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!call.body?.tools) return jsonResponse({ choices: [{ message: { content: "page call" } }] });
            bodies.push(wkPlain(call.body));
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
                const e = wkPlain(msg.event);
                if (e?.kind === "agent-step") events.push(e);
                if (e?.awaitingApproval && !seen.has(`${e.id}:${e.seq}`)) {
                    seen.add(`${e.id}:${e.seq}`);
                    cards.push(e);
                    const decision = card(e);
                    void Promise.resolve().then(() => bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision } }, WK_EXT));
                }
                for (const a of e?.asks ?? []) {
                    if (a.state !== "pending" || seen.has(a.id)) continue;
                    seen.add(a.id);
                    asks.push({ ...a, startedThen: wkStarted(host) });
                    const decision = ask(a);
                    void Promise.resolve().then(() => bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, ask: a.id, decision } }, WK_EXT));
                }
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = wkPlain(msg.payload);
            if (p.finish) return { result: "" };
            if (p.precheck && element) return { element: element(p.args) };
            if (p.renderOnly || p.precheck || p.readonlyTry) return {};
            ran.push({ name: p.name, args: p.args });
            return { result: `the page ran ${p.name}` };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: SITE_URL });
    if (fixedRun) {
        const real = bg.context.crypto;
        bg.context.crypto = { getRandomValues: (b) => { if (b.length === 16) { b.fill(0x5a); return b; } return real.getRandomValues(b); }, randomUUID: () => real.randomUUID(), subtle: real.subtle };
    }
    /** One turn of the model's steps: a new run, or with `resumed` (a hash) the person's next message to that session. */
    const run = async (list, resumed) => {
        steps = list; n = 0; bodies = []; cards = []; asks = []; events = []; ran = [];
        const started = resumed
            ? { hash: resumed, turn: await wkWithin(bg.context.__mlUserRunActionForTest(resumed, "send", { text: "go on", surface: "hud" })) }
            : await wkWithin(bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 80, ...(files ? { files } : {}) }));
        assert.notEqual(started, "timed out", "the run starts");
        if (resumed) assert.equal(started.turn, "turn", "the message starts a turn of the session");
        assert.ok(await wkUntil(() => n > list.length, 20000), `the model was called past its last step (${n - 1} of ${list.length} calls made)`);
        await wkSleep(50);
        const results = (bodies.at(-1)?.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
        return { hash: started.hash, results, cards, asks, events, ran };
    };
    return {
        bg, host, run,
        view: async () => wkPlain((await bg.send({ type: "POLICIES", payload: {} }, WK_EXT)).data),
        stored: async () => wkPlain(await bg.context.chrome.storage.local.get(["ml_policies_run"])).ml_policies_run ?? {},
        runLog: async () => wkPlain(await bg.context.__mlRunLog.all()),
    };
}

// --- the tool, per run ---

const { proposePolicyTool } = await import("../src/tools/propose-policy-tool.ts");
const PP = await import("../src/sw/policy-proposal.ts");
/** What the tool says of itself: the summary (the step's tooltip), and the description and parameters the model reads. */
const facing = (t) => JSON.stringify({ summary: t.summary, description: t.description, parameters: t.parameters });

test("without the shell, propose_policy's description and parameters are byte-identical to main's and name no sh", () => {
    for (const t of [proposePolicyTool((d) => d), proposePolicyTool((d) => d, undefined, { shell: false })]) {
        // The description and parameters of main at 1071269d3, with the summary of 2026-12-26.
        assert.equal(createHash("sha256").update(facing(t)).digest("hex"), "3afeab134fdb8b937f4193f4098294c4a1053ae8f3d3c2e803d9933ed498c984");
        assert.ok(!/"sh"|ml\.sh|argv/.test(facing(t)));
    }
});

test("with the shell, the consumer enum holds sh, the description its sh clause, and `when` names argv, program.path, cwd and paths, under 1,360 characters", () => {
    const t = proposePolicyTool((d) => d, undefined, { shell: true });
    const p = t.parameters.properties;
    assert.equal(p.consumer, undefined, "the one-rule form names no consumer field, as on main");
    assert.deepEqual(p.rules.items.properties.consumer.enum, ["fetch", "act", "setting", "sh"]);
    assert.match(t.description, /"sh": ml\.sh calls, put to the person only when the rule lifts/);
    assert.match(p.when.description, /Use === only\. Sh: .*\.includes and \.startsWith\.$/, "the sh forms stand after the rule for the other consumers");
    for (const f of ["argv", "program.path", "cwd", "paths"]) assert.ok(p.when.description.includes(f), f);
    const text = JSON.stringify([t.description, t.parameters]);
    assert.ok(!/ {2}/.test(text), "no run of two spaces");
    assert.ok(text.length < 1360, `${text.length} characters`);
});

test("the answer to an approved sh rule names ml.sh calls, for each effect", async () => {
    const say = (effect) => proposePolicyTool((d) => d, { check: () => ({ proposals: [{ consumer: "sh", effect, label: "Run git", source: "" }] }), added: (q) => q.label }, { shell: true }).run({});
    assert.equal(await say("allow"), 'Added for this session: "Run git". Matching ml.sh calls are now run without asking, unless a stricter rule applies to the call.');
    assert.equal(await say("deny"), 'Added for this session: "Run git". Matching ml.sh calls are now refused without asking.');
    assert.equal(await say("ask"), 'Added for this session: "Run git". Matching ml.sh calls now always ask the person.');
});

test("in a run without the shell, an sh proposal is refused with the sentence that names the run's consumers", () => {
    const rule = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
    for (const opts of [undefined, { shell: false }]) {
        assert.deepEqual(PP.checkProposal(rule, opts), { error: 'Error: "consumer" must be "fetch", "act" or "setting".' });
        assert.deepEqual(PP.checkProposals({ rules: [rule] }, opts), { error: 'Error: rule 1: "consumer" must be "fetch", "act" or "setting".' });
    }
    assert.deepEqual(PP.checkProposal({ ...rule, consumer: "shell" }, { shell: true }), { error: 'Error: "consumer" must be "fetch", "act", "setting" or "sh".' });
});
test("the tool the worker runs is built with the run's own shell flag, so what the model read and what checks the call agree", async () => {
    const W = await import("../src/sw/worker-tools.ts");
    const L = await import("../src/sw/sw-local-tools.ts");
    const rule = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
    for (const shell of [false, true]) {
        const id = `run-shp-${shell}`;
        const [read] = W.workerToolTexts(id, ["propose_policy"], shell);
        const [runs] = W.buildWorkerTools(id, 5, () => "https://x.example/", ["propose_policy"], undefined, shell);
        const shown = L.workerTexts(id, { tools: [{ name: "propose_policy" }], ...(shell ? { shell: true } : {}) }).get("propose_policy");
        assert.equal(facing(read), facing(proposePolicyTool((d) => d, undefined, { shell })));
        assert.equal(facing(runs), facing(read), "the tool that runs is the tool the model read");
        // What the model is shown adds the shared `title` field; the rest is the tool's own.
        const { title: _t, ...rest } = shown.parameters.properties;
        assert.equal(JSON.stringify(rest), JSON.stringify(read.parameters.properties));
        assert.equal(shown.description.includes('"sh": ml.sh calls'), shell);
        const out = String(await runs.run(rule));
        assert.equal(out.includes('"consumer" must be "fetch", "act" or "setting".'), !shell, out);
        W.dropWorkerTools(id);
    }
});

// --- lift or refuse ---

const LIFT = await import("../src/readonly-exec/policy-lift.ts");
const TREE = await import("../src/readonly-exec/policy-tree.ts");
const SHP = await import("../src/sw/sh-proposal.ts");
const { BREADTH_ATOM_CAP, BREADTH_REACH_CAP, deriveBreadth } = await import("../src/shell/sh-breadth.ts");
const SH_RULE = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
const SHELL = { shell: true };

test("for each shape refusal 1 lists, a minimal pinned rule of exactly that shape lifts and reaches a card", WK_T, async () => {
    const git = (x) => `(c) => c.argv[0] === "git" && ${x}`;
    // [the words of refusal 1's list, a minimal pinned rule of that shape]
    const shapes = [
        ['c.argv[k] === "x"', '(c) => c.argv[0] === "git"'],
        ['["x","y"].includes(c.argv[k])', '(c) => ["git","rg"].includes(c.argv[0])'],
        ['c.argv[k].startsWith("--x=")', git('c.argv[1].startsWith("--x=")')],
        ["c.argv.length === n", git("c.argv.length === 2")],
        ["c.program.path", git('c.program.path === "/usr/bin/git"')],
        ["c.cwd.path", git('c.cwd.path === "/w/proj"')],
        ["c.cwd.inRoot", git("c.cwd.inRoot")],
        ["c.repoConfigRunsCode === false", git("c.repoConfigRunsCode === false")],
        ["c.placement", git('c.placement === "host-sandbox"')],
        ["c.mode", git('c.mode === "host"')],
        ["c.paths.every(p => p.inRoot && !p.secret)", git("c.paths.every((p) => p.inRoot && !p.secret)")],
        [".some(…)", git("c.paths.some((p) => p.inRoot && !p.secret)")],
        ["after `const` literals only", 'const SUBS = ["log"];\n(c) => c.argv[0] === "git" && SUBS.includes(c.argv[1])'],
        ["`||`", git('(c.argv[1] === "log" || c.argv[1] === "show")')],
        ["`!`", git('!(c.argv[1] === "push")')],
    ];
    const listed = SHP.SH_REFUSAL_LIFT("it does not parse");
    for (const [words, when] of shapes) {
        assert.ok(listed.includes(words), `refusal 1 lists ${words}`);
        assert.ok(LIFT.liftPolicy(when, "sh").tree, `lifts: ${when}`);
    }
    const w = wkWorker({ card: () => false });
    const r = await w.run(shapes.map(([, when]) => wkPropose("allow", when, "A shape")));
    const drawn = r.cards.filter((c) => c.tool === "propose_policy").map((c) => c.renderIn?.text);
    assert.deepEqual(drawn, shapes.map(([, when]) => TREE.renderPredicate(LIFT.liftPolicy(when, "sh").tree, "sh")), `results: ${JSON.stringify(r.results).slice(0, 600)}`);
});
test("a rule that does not lift is refused with refusal 1, giving one listed reason for the lifter's, and no proposal", () => {
    for (const when of ["(c) => SEQ_SECRET_TOKEN", '(c) => c.argv[0] === "git" && c.argv[1] > "a"', "function f() {}", '(c) => c.argv[0] === "git" &&', "(c) => c.argv[0].toUpperCase() === \"GIT\""]) {
        const l = LIFT.liftPolicy(when, "sh");
        assert.ok(!l.tree, `control: ${when} does not lift`);
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.ok(!("proposal" in r), when);
        assert.ok(SHP.SH_LIFT_REASONS.includes(SHP.liftWhy(l.why)), l.why);
        assert.equal(r.error, SHP.SH_REFUSAL_LIFT(SHP.liftWhy(l.why)));
        assert.equal(SHP.SH_LIFT_REASONS.filter((x) => r.error === SHP.SH_REFUSAL_LIFT(x)).length, 1, "exactly one listed reason");
    }
    // The rules form names the row, and carries the same listed sentence after it.
    const r = PP.checkProposals({ rules: [{ ...SH_RULE, when: "(c) => X" }] }, SHELL);
    assert.equal(r.error, SHP.SH_REFUSAL_LIFT(SHP.liftWhy(LIFT.liftPolicy("(c) => X", "sh").why)).replace(/^Error: /, "Error: rule 1: "));
});
test("the reason for .includes on a list fact names only forms that lift: argv has its own, and a list of objects is given no form", () => {
    const why = (body) => {
        const l = LIFT.liftPolicy(`(c) => ${body}`, "sh");
        assert.ok(!l.tree, `control: ${body} does not lift`);
        const r = PP.checkProposal({ ...SH_RULE, when: `(c) => ${body}` }, SHELL);
        assert.equal(r.error, SHP.SH_REFUSAL_LIFT(SHP.liftWhy(l.why)));
        return SHP.liftWhy(l.why);
    };
    const lifts = (body) => assert.ok(LIFT.liftPolicy(`(c) => ${body}`, "sh").tree, `lifts: ${body}`);
    const argv = why('c.argv.includes("--force")');
    assert.equal(argv, '.includes(…) on argv (no exact test for a word anywhere in it; test one place, c.argv[1] === "…", or a prefix, c.argv.some((x) => x.startsWith("…")), which also admits longer words)');
    // The two forms are read out of the reason itself, so a reworded reason is tested as it is written.
    const forms = [...argv.matchAll(/c\.argv(?:\[1\] === "…"|\.some\(\(x\) => x\.startsWith\("…"\)\))/g)].map((m) => m[0].replace("…", "--force"));
    assert.equal(forms.length, 2, "control: both forms were read");
    for (const f of forms) lifts(f);
});
test("every list fact of an sh call gets a reason for .includes that is true of it: a form that lifts, or no form", async () => {
    const { readFileSync } = await import("node:fs");
    // Read from the lifter's own table, so a list fact added later is in this row without being typed here.
    const lists = [];
    const walk = (type, path) => {
        if (type.t === "obj") for (const [k, t] of Object.entries(type.fields)) walk(t, [...path, k]);
        else if (type.t === "list" || type.t === "argv") lists.push({ path: path.join("."), type });
        else if (type.t === "effects") {
            const members = readFileSync(new URL("../src/readonly-exec/policy-lift.ts", import.meta.url), "utf8").match(/t\.t === "effects"\) ft = \(\{(.*)\} as Record/);
            assert.ok(members, "control: the effect set's members were read");
            for (const m of members[1].matchAll(/(\w+): \{ t: "list"/g)) lists.push({ path: [...path, m[1]].join("."), type: { t: "list" } });
        }
    };
    walk(LIFT.CONSUMER_FIELDS.sh, []);
    for (const known of ["argv", "secrets", "env.set", "paths", "effects.pairs"]) assert.ok(lists.some((l) => l.path === known), `control: the walk found ${known}`);
    const OLD = ".includes(…) on a list fact (write it as .some((x) => x === …))", NONE = "a method call the rule language does not have";
    const seen = { old: 0, none: 0, argv: 0 };
    for (const { path, type } of lists) {
        const l = LIFT.liftPolicy(`(c) => c.${path}.includes("A")`, "sh");
        assert.ok(!l.tree, `control: ${path}.includes does not lift`);
        const reason = SHP.liftWhy(l.why);
        const equality = LIFT.liftPolicy(`(c) => c.${path}.some((x) => x === "A")`, "sh");
        if (reason === OLD) { seen.old++; assert.ok(equality.tree, `${path}: the form its reason names does not lift (${equality.why})`); }
        else if (type.t === "argv") { seen.argv++; assert.match(reason, /^\.includes\(…\) on argv \(no exact test/); }
        else { seen.none++; assert.equal(reason, NONE, path); assert.ok(!equality.tree, `${path}: equality on an element lifts, so its reason should name that form`); }
    }
    assert.ok(seen.old && seen.none && seen.argv === 1, `control: each of the three reasons was met: ${JSON.stringify(seen)}`);
});
test("a proposal that names the resource kind api is refused with its own reason, in an allow and in a deny", () => {
    const rule = (kind) => `(c) => c.argv[0] === "jq" && !c.effects.writes.some((r) => r.kind === "${kind}")`;
    for (const effect of ["allow", "deny"]) {
        assert.equal(SHP.checkShRule(rule("api"), effect).error, SHP.SH_REFUSAL_LIFT("the resource kind api, which the rule language does not have"));
        assert.equal(SHP.checkShRule(rule("net"), effect).error, undefined, "control");
    }
});
test("for every reason the lifter returns, refusal 1 carries no identifier, string literal or non-ASCII character of the source", async () => {
    const { readFileSync } = await import("node:fs");
    const lifter = readFileSync(new URL("../src/readonly-exec/policy-lift.ts", import.meta.url), "utf8");
    // Every fixed reason is a listed one, said whole.
    const fixed = [...lifter.matchAll(/\bno\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse(`"${m[1]}"`));
    assert.ok(fixed.length >= 25, `control: the lifter's fixed reasons were read (${fixed.length})`);
    // Two are reworded for the model (the coordinator's ruling); the rest are said whole.
    const REWORDED = { "a call the fragment does not have": "a call the rule language does not have", "has of an operation or kind outside the algebra": "has of an operation or kind the rule language does not know" };
    for (const w of fixed) assert.equal(SHP.liftWhy(w), REWORDED[w] ?? w, `a fixed reason is listed: ${w}`);
    for (const r of SHP.SH_LIFT_REASONS) assert.ok(!/fragment|algebra/.test(r), `listed: ${r}`);
    assert.equal(SHP.SH_LIFT_REASONS.length, 51);
    // Every reason it builds from the source is mapped to a listed one whatever it quotes: each site's text with a token.
    const built = [...lifter.matchAll(/\bno\(`((?:[^`\\]|\\.)*)`\)/g)].map((m) => m[1]);
    assert.ok(built.length >= 12, `control: the lifter's built reasons were read (${built.length})`);
    const TOKEN = "SECRET_Ü_7f3a";
    for (const t of built) {
        const w = t.replace(/\$\{[^}]*\}/g, TOKEN);
        const r = SHP.liftWhy(w);
        assert.ok(SHP.SH_LIFT_REASONS.includes(r) && !r.includes(TOKEN), `a built reason is mapped: ${t}`);
    }
    // The one reason passed through from a field type (no(ft.why)) is built only by MAYBE.
    assert.equal([...lifter.matchAll(/\bno\((?![`"])/g)].length, 1, "no other reason reaches no() but its fixed and built ones and ft.why");
    assert.equal(SHP.liftWhy("lifter error: SECRET"), "the rule could not be read");
    assert.equal(SHP.liftWhy("anything else SECRET"), "a shape the rule language does not have");
    // And through the whole check, for sources whose lifter reason quotes them.
    for (const [when, tokens] of [["(c) => SEQ_SECRET_TOKEN", ["SEQ_SECRET_TOKEN"]], ['(c) => c.argv[0] === "git" && SECRET_FIELD === 1', ["SECRET_FIELD"]], ['(c) => c.argv[0] === "git" ééTOKENÜ', ["é", "Ü", "TOKEN"]], ["(c) => c.argv[0].zzSECRET()", ["zzSECRET"]], ['(c) => c.argv[0] === "git" && c.argv[1] === 7', ["7"]]]) {
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.match(r.error, /^Error: Not proposed: /, when);
        const why = r.error.match(/did not lift \((.*?)\), so/)[1];
        for (const t of tokens) assert.ok(!why.includes(t), `${t} in ${why}`);
        assert.ok(!/[^\x20-\x7e…]/.test(r.error), "no non-ASCII character but the ellipsis");
    }
});
test("a tree past the atom cap is refused with refusal 2, byte-identical whatever the source; the run log records over-cap with the atom count only", () => {
    const over = (prog, n, tok) => `(c) => c.argv[0] === "${prog}" && ` + Array.from({ length: n - 1 }, (_, i) => `c.argv[${i + 1}] === "${tok}${i}"`).join(" && ");
    const a = PP.checkProposal({ ...SH_RULE, when: over("git", BREADTH_ATOM_CAP + 6, "SECRET_A") }, SHELL);
    const b = PP.checkProposal({ ...SH_RULE, when: over("cat", BREADTH_ATOM_CAP + 9, "q") }, SHELL);
    assert.equal(a.error, SHP.SH_REFUSAL_BREADTH);
    assert.equal(b.error, SHP.SH_REFUSAL_BREADTH);
    assert.deepEqual(a.log, { kind: "over-cap", detail: { atoms: BREADTH_ATOM_CAP + 6 } });
    assert.deepEqual(b.log, { kind: "over-cap", detail: { atoms: BREADTH_ATOM_CAP + 9 } });
    // The rules form keeps the log beside the row's error.
    assert.deepEqual(PP.checkProposals({ rules: [{ ...SH_RULE, when: over("git", BREADTH_ATOM_CAP + 1, "x") }] }, SHELL).log, { kind: "over-cap", detail: { atoms: BREADTH_ATOM_CAP + 1 } });
    // At the cap, it is not refused for its size.
    assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when: over("git", BREADTH_ATOM_CAP, "x") }, SHELL));
});
test("a rule naming an argument position or count past the reach cap is refused at once with its own listed reason, however large the number", () => {
    const at = (n) => [`(c) => c.argv[0] === "gh" && c.argv.length === ${n}`, `(c) => c.argv[0] === "gh" && c.argv[${n}] === "SECRET_X"`];
    for (const when of at(BREADTH_REACH_CAP)) assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when }, SHELL), `control, at the cap: ${when}`);
    // Smallest first: a derivation that walks every position fails here before it reaches the numbers it would hang on.
    for (const n of [BREADTH_REACH_CAP + 1, 1024, 1e9, Number.MAX_SAFE_INTEGER]) for (const when of at(n)) {
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.equal(r.error, SHP.SH_REFUSAL_LIFT("an argument position or count past 24"), when);
        assert.ok(SHP.SH_LIFT_REASONS.includes("an argument position or count past 24"), "a listed reason");
        assert.deepEqual(r.log, { kind: "over-cap", detail: { atoms: 2 } });
    }
});
test("a tree that leaves the program open, or pins it to the empty string, is refused with refusal 3, byte-identical whatever the source", () => {
    for (const when of ["(c) => true", '(c) => c.argv[0] === ""', '(c) => c.argv[1] === "SECRET_SUB"', '(c) => c.argv[0] !== "rm"', '(c) => c.argv[0] === "git" || c.argv[1] === "log"']) {
        const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
        assert.equal(r.error, SHP.SH_REFUSAL_PIN, when);
        assert.equal(r.log, undefined, "nothing for the run log");
    }
    for (const when of ['(c) => c.argv[0] === "git"', '(c) => ["git","rg"].includes(c.argv[0])', '(c) => c.argv[0] === "git" && c.argv[1] === "log"'])
        assert.ok("proposal" in PP.checkProposal({ ...SH_RULE, when }, SHELL), when);
});
test("the proposal carries the rendered predicate as its source, never the model's text, and lifting it gives back the tree", () => {
    const when = 'const SUBS_SECRET = ["log", "show"];\n(c) => c.argv[0] === "git" /* SECRET_NOTE */ && SUBS_SECRET.includes(c.argv[1])';
    const r = PP.checkProposal({ ...SH_RULE, when }, SHELL);
    const { proposal: q } = r;
    const tree = LIFT.liftPolicy(when, "sh").tree;
    assert.equal(q.source, TREE.renderPredicate(tree, "sh"));
    assert.ok(!/SECRET/.test(q.source), q.source);
    assert.deepEqual(LIFT.liftPolicy(q.source, "sh").tree, tree);
    assert.deepEqual(q.sh.tree, tree);
    assert.equal(q.sh.breadth.overCap, false);
    assert.equal(q.consumer, "sh");
    assert.equal(q.label, "Run git");
});
/** The refusal for a constant with a character that is not visible. */
const HIDDEN = SHP.SH_REFUSAL_LIFT(SHP.SH_LIFT_REASONS[46]);
test("a rule with an invisible, control or line-separator character in a constant is refused with a reason of its own that says how to repair the rule, never put to the person", () => {
    for (const cp of [0x0000, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066]) {
        const when = `(c) => c.argv[0] === "git" && c.argv[1] === "a${String.fromCodePoint(cp)}b"`;
        assert.ok(LIFT.liftPolicy(when, "sh").tree, `control: U+${cp.toString(16)} lifts`);
        assert.deepEqual(PP.checkProposal({ ...SH_RULE, when }, SHELL), { error: HIDDEN }, `U+${cp.toString(16)}`);
        // In a list and in a prefix too: every constant is written by the same check.
        for (const c of [`["a", "a${String.fromCodePoint(cp)}b"].includes(c.argv[1])`, `c.argv[1].startsWith("--x${String.fromCodePoint(cp)}=")`])
            assert.equal(SHP.checkShRule(`(c) => c.argv[0] === "git" && ${c}`).error, HIDDEN, `U+${cp.toString(16)}: ${c.slice(0, 12)}`);
    }
    // It names the class of character and quotes nothing of the rule.
    assert.match(HIDDEN, /an invisible, control or text-direction character/);
    assert.equal(SHP.SH_LIFT_REASONS.indexOf(SHP.SH_LIFT_REASONS.find((x) => HIDDEN === SHP.SH_REFUSAL_LIFT(x))), 46);
    // The three the dialect can escape are written, visibly.
    const { proposal } = PP.checkProposal({ ...SH_RULE, when: '(c) => c.argv[0] === "git" && c.argv[1] === "a\\n\\r\\tb"' }, SHELL);
    assert.ok(proposal.source.includes('"a\\n\\r\\tb"'), proposal.source);
});

// --- the probes ---

const PROBES = await import("../src/sw/sh-probes.ts");
const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
const SHIPPED_DESCRIBE = await import("../src/shell/program-manifest.ts");
const { DEEP_MANIFESTS } = await import("./fixtures/deep-manifest.mjs");
const { effectSet } = await import("../src/effects.ts");
/** A rule as checkShRule has it when its probes are judged. */
const ruleOf = (when) => {
    const tree = LIFT.liftPolicy(when, "sh").tree;
    return { tree, source: TREE.renderPredicate(tree, "sh"), breadth: deriveBreadth(tree, SHIPPED_MANIFESTS) };
};
const probesOf = (when) => { const r = ruleOf(when); return [...PROBES.shProbes(r.tree, r.breadth)]; };
const holds = (tree, facts) => TREE.evalTree(tree, { ...facts, effects: effectSet(facts.effects) }, LIFT.CONSUMER_FIELDS.sh);
const GIT = '(c) => c.argv[0] === "git"';
/** Every flag, primary and subcommand of a manifest, as "under/token". */
const tokens = (cmd, under = []) => [...Object.keys(cmd.flags ?? {}), ...Object.keys(cmd.primaries ?? {})].map((t) => [...under, t].join("/"))
    .concat(Object.entries(cmd.subcommands ?? {}).flatMap(([n, c]) => [[...under, n].join("/"), ...tokens(c, [...under, n])]));

test("a probe the tree admits that the derivation said it cannot admit refuses the proposal with refusal 2; the run log records derive-disagree with no argv, path or source", () => {
    const good = ruleOf(GIT);
    assert.equal(SHP.probeShRule(good, "allow"), undefined, "control: the true derivation agrees");
    // Each dimension of the derivation, narrowed as a defect in it would be, is found by a probe of the kind that varies it.
    const b = good.breadth;
    const defects = [
        [{ paths: { ...b.paths, outsideRoot: false } }, ["path", "flag"]],
        [{ paths: { ...b.paths, secret: false } }, ["path"]],
        [{ paths: { some: false, outsideRoot: false, secret: false } }, ["path", "flag"]],
        [{ cwd: { ...b.cwd, outsideRoot: false } }, ["context"]],
        [{ cwd: { ...b.cwd, path: { values: ["/w"], prefixes: [], other: false } } }, ["flag", "path", "context"]],
        [{ repoConfigRunsCode: [false, null] }, ["context"]],
        [{ repoConfigRunsCode: [true, false] }, ["context"]],
        [{ placement: ["host-sandbox", "container"] }, ["context"]],
        [{ mode: ["host"] }, ["context"]],
        [{ argCount: { values: [1, 2, 3], more: false } }, ["flag", "path"]],
        [{ programPath: { values: [], prefixes: ["/usr/bin/"], other: false } }, ["program"]],
        ...b.warnings.filter((w) => w.kind === "runner" || w.kind === "writes" || w.kind === "network" || w.kind === "path-flag").map((w) => [{ warnings: b.warnings.filter((x) => x !== w) }, ["flag"]]),
    ];
    assert.ok(defects.length > 30, `control: every one of git's flag warnings is dropped in turn (${defects.length})`);
    for (const [change, kinds] of defects) {
        const r = SHP.probeShRule({ ...good, breadth: { ...b, ...change } }, "allow");
        assert.equal(r?.error, SHP.SH_REFUSAL_BREADTH, JSON.stringify(change).slice(0, 200));
        assert.equal(r.log.kind, "derive-disagree");
        assert.deepEqual(Object.keys(r.log.detail).sort(), ["atoms", "probe"]);
        assert.equal(r.log.detail.atoms, 1);
        assert.ok(kinds.includes(r.log.detail.probe), `${r.log.detail.probe}, not ${kinds}`);
    }
    // One argument the rule names, narrowed.
    const two = ruleOf('(c) => c.argv[0] === "git" && ["log", "show"].includes(c.argv[1])');
    assert.equal(SHP.probeShRule(two, "allow"), undefined);
    const narrowed = { ...two.breadth, args: [{ index: 1, admitted: { values: ["log"], prefixes: [], other: false } }] };
    assert.equal(SHP.probeShRule({ ...two, breadth: narrowed }, "allow")?.log.kind, "derive-disagree");
});
test("a flag probe speaks for the level describeCall reads its flag at: a dropped warning is found whether the subcommand is pinned or open, and git's own -c is never claimed for git log -c", () => {
    const { describePre } = SHIPPED_DESCRIBE;
    const G = 'c.argv[0] === "git"', own = (w) => w.flag !== undefined && w.under.length === 0, log = (w) => w.flag !== undefined && w.under.join(" ") === "log";
    // [rule, the warnings to drop in turn, whether git's own options are among what it derives]
    for (const [when, which, open] of [
        [`(c) => ${G} && c.argv[1] === "log"`, log, false],
        [`(c) => ${G} && ["log", "push"].includes(c.argv[1])`, log, false],
        [`(c) => ${G} && c.argv[1] !== "push"`, own, true],
        [`(c) => ${G} && !c.argv[1].startsWith("pu")`, own, true],
        [`(c) => ${G} && (c.argv[1] === "log" || c.argv[1].startsWith("-"))`, own, true],
    ]) {
        const r = ruleOf(when), ws = r.breadth.warnings;
        assert.equal(SHP.probeShRule(r, "allow"), undefined, `control: ${when}`);
        assert.equal(ws.some(own), open, `control: ${when}`);
        const drops = ws.filter(which);
        assert.ok(drops.length >= 3, `control: ${when}: ${drops.length} warnings to drop`);
        for (const w of drops) {
            const got = SHP.probeShRule({ ...r, breadth: { ...r.breadth, warnings: ws.filter((x) => x !== w) } }, "allow");
            assert.equal(got?.log.detail.probe, "flag", `${when}: ${JSON.stringify(w)}`);
        }
        let claimed = 0;
        for (const p of PROBES.shProbes(r.tree, r.breadth)) {
            if (!p.flag || !holds(r.tree, p.facts)) continue;
            claimed++;
            const i = p.facts.argv.findIndex((x, k) => k > p.flag.under.length && x.startsWith(p.flag.flag));
            assert.deepEqual(describePre(p.facts.argv.slice(0, i), SHIPPED_MANIFESTS.git).description.subcommand, p.flag.under, p.facts.argv.join(" "));
        }
        assert.ok(claimed > 3, `control: ${when}: ${claimed} admitted probes carry a flag`);
    }
});
test("a rule that does not pin the subcommand has a probe credited to its own level for every flag of every level it admits", () => {
    const G = 'c.argv[0] === "git"';
    for (const [when, admitted] of [
        [GIT, () => true],
        // `git --no-pager push` passes both: the word they rule out is the first one, not the subcommand.
        [`(c) => ${G} && c.argv[1] !== "push"`, () => true],
        [`(c) => ${G} && !c.argv[1].startsWith("pu")`, () => true],
        ['(c) => c.program.path === "/usr/bin/git"', () => true],
    ]) {
        const r = ruleOf(when), got = {}, want = {};
        for (const p of PROBES.shProbes(r.tree, r.breadth)) if (p.flag?.program === "git" && holds(r.tree, p.facts)) { const u = p.flag.under.join(" "); (got[u] ??= new Set()).add(p.flag.flag); }
        const count = (cmd, under) => { if (admitted(under[0] ?? "")) { const n = Object.keys(cmd.flags ?? {}).length; if (n) want[under.join(" ")] = n; } for (const [n, s] of Object.entries(cmd.subcommands ?? {})) count(s, [...under, n]); };
        count(SHIPPED_MANIFESTS.git.command, []);
        assert.ok(want[""] > 10 && want.log > 10, "control: git's own level and log's both have flags");
        assert.deepEqual(Object.fromEntries(Object.entries(got).map(([u, s]) => [u, s.size]).sort()), Object.fromEntries(Object.entries(want).sort()), when);
    }
});
/** A rule over the made-up three-level program, and the judge's answer to it with `breadth` in place of its own. */
const deepRule = (rest) => { const tree = LIFT.liftPolicy(`(c) => c.argv[0] === "deep" && ${rest}`, "sh").tree; return { tree, source: TREE.renderPredicate(tree, "sh"), breadth: deriveBreadth(tree, DEEP_MANIFESTS) }; };
const deepJudge = (r, drop = () => false) => PROBES.judgeProbes(r.tree, r.source, "allow", { ...r.breadth, warnings: r.breadth.warnings.filter((w) => !drop(w)) }, DEEP_MANIFESTS);
/** That the judge refuses: a probe disagreed with the card, or a flag the card leaves out has no proof that it is absent. */
const refuses = (got, message) => assert.ok(got?.disagree === "flag" || got?.overCap === true, `${message ?? "refused"}: ${JSON.stringify(got)}`);
test("a spelling two levels share is judged as what describeCall says it is after the subcommand: the lower level's effect is on the card, and a card without it is refused", () => {
    // `-s` runs a program for `deep` and writes for `deep a`; `-t` reaches the network for `deep a` and runs a program for `deep a x`.
    for (const [rest, flag, line] of [['c.argv[1] === "a"', "-s", "writes a"], ['c.argv[1] === "a" && c.argv[2] === "x"', "-t", "runner a x"]]) {
        const r = deepRule(rest), own = (w) => w.flag === flag;
        assert.deepEqual(r.breadth.warnings.filter(own).map((w) => `${w.kind} ${w.under.join(" ")}`).filter((l) => !/ [a-z] [a-z]$/.test(l) || l === line), [line], "the lower level's meaning, and not the upper's");
        assert.equal(deepJudge(r), undefined, "control: the true derivation agrees");
        refuses(deepJudge(r, (w) => own(w) && `${w.kind} ${w.under.join(" ")}` === line), `${line} ${flag} left out is found`);
    }
});
/** `c.argv[i] === word` for each given place. */
const at = (words) => Object.entries(words).map(([i, w]) => `c.argv[${i}] === "${w}"`).join(" && ");
/** Rules that hold options of an upper level, and their values, before the subcommand they pin or leave open; and the
 *  levels whose flags a call each admits can carry. At any other level the card warns of flags that are proved
 *  absent, so leaving one of those out passes. */
const UNDER_A = ["a", "a x", "a y"], UNDER_AB = [...UNDER_A, "b", "b x", "b y"];
const OPTIONS_FIRST = [
    [at({ 1: "--v0", 2: "V", 3: "a" }), UNDER_A],
    [at({ 1: "--v0", 2: "V" }), ["", ...UNDER_AB]],
    [at({ 1: "--p0", 2: "a" }), UNDER_A],
    [at({ 1: "--v0", 2: "V", 3: "--v0", 4: "V", 5: "a" }), UNDER_A],
    [at({ 1: "--v0", 2: "V", 3: "--v0", 4: "V", 5: "a", 6: "-s", 7: "--e1" }), UNDER_A],
    [at({ 1: "a", 2: "--v1", 3: "V" }), UNDER_A],
    [at({ 1: "a", 2: "--v1", 3: "V", 4: "x" }), ["a x"]],
    [at({ 1: "a", 2: "--v1", 3: "V", 4: "x", 6: "--e2" }), ["a x"]],
    [at({ 1: "--v0", 2: "V", 3: "a", 4: "--v1", 5: "V", 6: "x" }), ["a x"]],
    [at({ 1: "--v0", 2: "a", 3: "a" }), UNDER_A],
    ['!(c.argv[1] === "a") && c.argv[3] === "a"', ["", ...UNDER_AB]],
    ['c.argv[1].startsWith("--v0") && c.argv[2] === "V" && ["a", "b"].includes(c.argv[3])', ["", ...UNDER_AB]],   // `--v0=<value> V`: V is then an argument, and no subcommand follows
];
for (const [rest, levels] of OPTIONS_FIRST) test(`options before a subcommand, ${rest}: every warning a call can show, left out, is found`, () => {
    const r = deepRule(rest);
    const flags = r.breadth.warnings.filter((w) => w.flag !== undefined), under = (w) => w.under.join(" ");
    for (const l of levels) assert.ok(flags.some((w) => under(w) === l), `control: the card warns of flags at "${l}"`);
    assert.equal(deepJudge(r), undefined, "control: the true derivation agrees");
    const found = flags.filter((w) => deepJudge(r, (x) => x === w) !== undefined);
    assert.deepEqual(flags.filter((w) => !found.includes(w)).map((w) => `${under(w)} ${w.flag}`), flags.filter((w) => !levels.includes(under(w))).map((w) => `${under(w)} ${w.flag}`));
});
/** Whether the rule admits `deep <words>`, over plain facts. */
const deepHolds = (r, words) => TREE.evalTree(r.tree, { argv: ["deep", ...words.split(" ")], described: true, paths: [] }, LIFT.CONSUMER_FIELDS.sh);
/** No word is one of `deep`'s plain options, nor `-s`; `--v0` stays allowed. */
const NO_OPTIONS = 'c.argv.every((v) => !(v.startsWith("--p") || v.startsWith("--e") || v.startsWith("-s")))';
/** A rule that holds the subcommand `a` back to the 19th word, with every option but the one that takes a value ruled
 *  out: only `--v0 V` nine times over leads to it, and no word before it may be `a`. */
const HELD_BACK = `${Array.from({ length: 18 }, (_, k) => `!(c.argv[${k + 1}] === "a")`).join(" && ")} && c.argv[19] === "a" && ${NO_OPTIONS}`;
test("a subcommand held back to the 19th word: the rule passes with its own card, and a card without a flag of it does not", () => {
    const r = deepRule(HELD_BACK), own = (w) => w.flag === "-t" && w.under.join(" ") === "a";
    assert.ok(deepHolds(r, `${"--v0 V ".repeat(9)}a -t`), "control: a call it admits has the flag");
    assert.ok(r.breadth.warnings.some(own), "control: the card warns of it");
    assert.equal(deepJudge(r), undefined, "control: the true derivation agrees");
    refuses(deepJudge(r, own));
});
/** Rules whose only calls with one flag need more words than the rule names, or a word it fixes twice; and such a call. */
const LONGER = [
    ["a word is needed before the flag", 'c.argv[1] === "a" && c.argv.every((v) => !v.startsWith("--v")) && !(c.argv[2] === "-s")', "a", "-s", "a -t -s"],
    ["one place of many admits the flag", 'c.argv[1] === "a" && c.argv[2] === "--e1" && c.argv.every((v) => !v.startsWith("--p")) && c.argv[4] === "w" && c.argv[5].startsWith("a")', "a x", "--e2", "a --e1 x w a --e2"],
    ["one place has an exact word and a prefix", 'c.argv[6] === "--e0" && c.argv[1] === "--v0" && c.argv[2] === "--e2" && c.argv[1].startsWith("--")', "", "--e0", "--v0 --e2 -s -s -s --e0"],
    ["an option's value comes after the last word named", '!(c.argv[1] === "-t") && c.argv[1] === "--v0"', "a", "-s", "--v0 V a -s"],
    ["a word needed somewhere, in a call of a fixed length", 'c.argv.some((v) => v.startsWith("--e")) && c.argv.length === 3', "a", "--e1", "a --e1"],
    ["two words needed somewhere, in a call of a fixed length", 'c.argv.some((v) => v.startsWith("--e")) && c.argv.some((v) => v.startsWith("--v1")) && c.argv.length === 5', "a x", "--e2", "a --v1=V x --e2"],
    ["an exact option with its value and a prefix, at one place", 'c.argv[2] === "--v0=V" && c.argv[2].startsWith("--") && !(c.argv[6] === "--v0=")', "", "-s", "-s --v0=V"],
];
/** Rules whose words have no value among the constants of their own places: it is one an `every` names (as "a word that begins with --e begins with --e0"). */
const E0 = 'c.argv.every((v) => !v.startsWith("--e") || v.startsWith("--e0"))';
const ELSEWHERE = [
    ["a prefix an every narrows, beside a word ruled out", `!(c.argv[2] === "--v0") && c.argv[2].startsWith("--e") && ${E0} && c.argv[2].startsWith("-")`, "", "--e0", "--e0 --e0"],
    ["a prefix an every narrows, and a listed word later", `["-s", "x", "--p0"].includes(c.argv[3]) && c.argv[1].startsWith("--e") && ${E0}`, "a", "-s", "--e0 a -s --v1 V"],
    ["a prefix an every narrows, needed at a place and somewhere", `c.argv[1].startsWith("--e") && ${E0} && c.argv.some((v) => v.startsWith("--e"))`, "", "-s", "--e0 -s a -s"],
    ["a word needed somewhere that an every narrows", `c.argv.some((v) => v.startsWith("--v")) && !(c.argv[1] === "y") && c.argv.every((v) => !v.startsWith("--v") || v.startsWith("--v0"))`, "", "-s", "-s --v0=V"],
    ["every word begins with one of a few", 'c.argv.every((v) => v.startsWith("deep") || v.startsWith("a") || v.startsWith("-s")) && c.argv.length === 4', "a", "-s", "a -s -s"],
];
for (const [name, rest, under, flag, call] of [...LONGER, ...ELSEWHERE]) test(`${name}: a card without that flag's warning does not pass`, () => {
    const r = deepRule(rest), own = (w) => w.flag === flag && w.under.join(" ") === under;
    assert.ok(deepHolds(r, call), "control: the rule admits the call");
    assert.ok(r.breadth.warnings.some(own), "control: the card warns of it");
    assert.equal(deepJudge(r), undefined, "control: the true derivation agrees");
    refuses(deepJudge(r, own));
});
test("a flag a rule admits only in another spelling, among others in one word or with a value the rule names: a card without its warning does not pass", () => {
    const seen = { cluster: 0, value: 0 };
    const check = (kind, program, under, flag, every) => {
        const when = `(c) => c.argv[0] === "${program}" && ${under.map((w, i) => `c.argv[${i + 1}] === "${w}" && `).join("")}${every}`;
        const r = ruleOf(when), own = (w) => w.flag === flag && w.under.join(" ") === under.join(" ");
        if (r.breadth.overCap || !r.breadth.warnings.some(own)) return;
        seen[kind]++;
        assert.equal(PROBES.judgeProbes(r.tree, r.source, "allow", r.breadth), undefined, `control: the true derivation agrees: ${when}`);
        refuses(PROBES.judgeProbes(r.tree, r.source, "allow", { ...r.breadth, warnings: r.breadth.warnings.filter((w) => !own(w)) }), when);
    };
    const walk = (program, cmd, under) => {
        for (const [flag, spec] of Object.entries(cmd.flags ?? {})) {
            // `-rf` carries `-f` and does not begin with it.
            if (cmd.clusters && /^-[^-]$/.test(flag)) check("cluster", program, under, flag, `c.argv.every((v) => !v.startsWith("${flag}"))`);
            // Only one value, attached; and only the flag bare, with the value the next word.
            if (spec.value && flag.startsWith("--")) {
                check("value", program, under, flag, `c.argv.every((v) => !v.startsWith("${flag}") || v.startsWith("${flag}=q"))`);
                check("value", program, under, flag, `c.argv.every((v) => !v.startsWith("${flag}=")) && c.argv[${under.length + 2}] === "q" && c.argv.length === ${under.length + 3}`);
            }
        }
        for (const [name, sub] of Object.entries(cmd.subcommands ?? {})) walk(program, sub, [...under, name]);
    };
    for (const [program, m] of Object.entries(SHIPPED_MANIFESTS)) walk(program, m.command, []);
    assert.ok(seen.cluster >= 10 && seen.value >= 6, `control: rules of both kinds were judged: ${JSON.stringify(seen)}`);
});
/** `n` alternatives, each a word at its own place from `from` on. */
const oneOfPlaces = (from, n) => `(${Array.from({ length: n }, (_, k) => `c.argv[${from + k}] === "w"`).join(" || ")})`;
test("a rule that lists several options for one word, or a call length, passes with its own card", () => {
    for (const rest of ['["-s","--v0"].includes(c.argv[1]) && c.argv.length === 5 && c.argv[4] === "-s"', 'c.argv.length === 4 && c.argv.some((v) => v.startsWith("--p0") || v.startsWith("--v0")) && c.argv[3] === "-s"'])
        assert.equal(deepJudge(deepRule(rest)), undefined, rest);
});
test("a rule with more ways of satisfying it than are read is refused when the card leaves a flag out, and one within that number too", () => {
    const either = '(c.argv[1] === "b" || c.argv[1] === "a" && !(c.argv[2] === "q"))', own = (w) => w.flag === "-s" && w.under.join(" ") === "a";
    const within = deepRule(`${either} && ${oneOfPlaces(3, 8)}`), past = deepRule(`${either} && ${oneOfPlaces(3, 8)} && ${oneOfPlaces(11, 8)}`);
    for (const r of [within, past]) { assert.ok(r.breadth.warnings.some(own), "control: the card warns of it"); refuses(deepJudge(r, own)); }
    assert.equal(deepJudge(within), undefined, "control: the true derivation agrees");
    // Its own card leaves out the options of `deep` itself, rightly, and past the bound that cannot be told from wrongly.
    assert.deepEqual(deepJudge(past), { overCap: true });
    // A flag of `deep` itself, which `a x` rules out and the card does not list: only the count of ways can refuse the rule.
    const pinned = (n) => deepRule(`c.argv[1] === "a" && c.argv[2] === "x" && ${oneOfPlaces(3, 8)}${n ? ` && ${oneOfPlaces(11, 8)}` : ""}`);
    const noCard = (r) => PROBES.judgeProbes(r.tree, r.source, "allow", r.breadth, { deep: { ...DEEP_MANIFESTS.deep, command: { ...DEEP_MANIFESTS.deep.command, flags: { ...DEEP_MANIFESTS.deep.command.flags, "--unlisted": { effects: ["write"] } } } } });
    assert.equal(noCard(pinned(false)), undefined, "control: within the bound the first words prove the flag absent");
    assert.deepEqual(noCard(pinned(true)), { overCap: true }, "past it nothing is proved");
});
test("a rule whose own words give no call it admits is refused when the card leaves a flag out, and so is one with one such branch", () => {
    // No shipped manifest describes `deep`, so no call of it has `described`.
    const own = (w) => w.flag === "-s" && w.under.join(" ") === "a";
    for (const rest of ['c.argv[1] === "a" && c.described', '(c.argv[1] === "b" || c.argv[1] === "a" && c.described)']) {
        const r = deepRule(rest);
        assert.ok(r.breadth.warnings.some(own), `control: the card warns of it: ${rest}`);
        assert.deepEqual(deepJudge(r, own), { overCap: true }, rest);
    }
});
test("ordinary rules over the shipped programs pass with their own cards, one of nine alternatives included", () => {
    const nine = ["status", "log", "diff", "show", "branch", "add", "commit", "fetch", "tag"];
    for (const rest of ['c.argv[1] === "log"', nine.map((n) => `c.argv[1] === "${n}"`).join(" || "), 'c.argv[1] === "-C" && c.argv[2] === "/w" && c.argv[3] === "log"', 'c.argv[1] === "remote" && c.argv[2] === "add"']) {
        const tree = LIFT.liftPolicy(`(c) => c.argv[0] === "git" && (${rest})`, "sh").tree;
        assert.equal(PROBES.judgeProbes(tree, TREE.renderPredicate(tree, "sh"), "allow", deriveBreadth(tree, SHIPPED_MANIFESTS)), undefined, rest);
    }
});

test("the judge finds a nested level's dropped option when the word after it is open, and asks for none when it is pinned", () => {
    const mid = (w) => w.flag === "--e1";
    const pinned = deepRule('c.argv[1] === "a" && c.argv[2] === "x"');
    assert.equal(pinned.breadth.warnings.some(mid), false);
    assert.equal(deepJudge(pinned), undefined);
    for (const rest of ['c.argv[1] === "a"', 'c.argv[1] === "a" && c.argv[2].startsWith("--")', 'c.argv[1] === "a" && c.argv[3] === "x"']) {
        const r = deepRule(rest);
        assert.equal(r.breadth.warnings.some(mid), true, rest);
        assert.equal(deepJudge(r), undefined, `control: ${rest}`);
        refuses(deepJudge(r, mid), rest);
    }
});
test("the programs probed are the rule's own, so a derivation that leaves one out is found", () => {
    const none = { values: [], prefixes: [], other: false };
    for (const [when, change] of [[GIT, { program: none }], ['(c) => ["git", "rm"].includes(c.argv[0])', { program: { ...none, values: ["git"] } }], ['(c) => c.program.path === "/usr/bin/git"', { programPath: none }]]) {
        const r = ruleOf(when);
        assert.equal(SHP.probeShRule(r, "allow"), undefined, `control: ${when}`);
        assert.equal(SHP.probeShRule({ ...r, breadth: { ...r.breadth, ...change } }, "allow")?.log.kind, "derive-disagree", when);
    }
});
test("every probe is judged by the tree's evaluator and by the policy realm on the rendered predicate, and the two agree", () => {
    const shapes = [GIT, '(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.paths.every((p) => p.inRoot && !p.secret)', '(c) => c.argv[0] === "gh" && !c.effects.has("write") && !c.effects.unknown',
        '(c) => c.argv[0] === "git" && c.cwd.inRoot && c.repoConfigRunsCode === false', '(c) => c.argv[0] === "cat" && c.paths.some((p) => p.path.startsWith("/w/src/"))',
        '(c) => c.program.path === "/usr/bin/git" && c.argv[1] === "status"', '(c) => c.argv[0] === "rg" && !(c.argv[1] === "--pre") && c.argv.length === 3', '(c) => c.argv[0] === "nosuchprogram"',
        '(c) => c.argv[0] === "git" && c.argv.every((v) => !v.startsWith("-")) && c.argv.length === 3', '(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.argv.some((v) => v.startsWith("-x"))'];
    for (const when of shapes) for (const effect of ["allow", "deny", "ask"]) {
        const r = ruleOf(when);
        assert.equal(PROBES.judgeProbes(r.tree, r.source, effect, r.breadth), undefined, `${effect} ${when}`);
        assert.ok([...PROBES.shProbes(r.tree, r.breadth)].some((p) => holds(r.tree, p.facts)), `${when}: some probe is admitted, so the derivation is tested`);
    }
    // A stored source that says more, or less, than the tree is found.
    const r = ruleOf('(c) => c.argv[0] === "git" && c.cwd.inRoot');
    for (const source of [GIT, '(c) => c.argv[0] === "git" && c.cwd.inRoot && c.placement === "container"'])
        assert.ok("disagree" in PROBES.judgeProbes(r.tree, source, "allow", r.breadth), source);
});
test("program probes: every other manifest program, a program no manifest knows with a random name, and the same name at a program.path outside the root and inside it", () => {
    const ps = probesOf(GIT).filter((p) => p.kind === "program").map((p) => p.facts);
    const names = ps.map((f) => f.argv[0]);
    for (const p of Object.keys(SHIPPED_MANIFESTS)) assert.ok(names.includes(p), p);
    assert.equal(names.filter((n) => !(n in SHIPPED_MANIFESTS)).length, 1, "one unknown name");
    const same = ps.filter((f) => f.argv[0] === "git");
    assert.deepEqual(same.map((f) => f.program.inRoot).sort(), [false, true]);
    assert.ok(same.every((f) => f.program.path.endsWith("/git") && f.program.path !== "/usr/bin/git"));
});
test("flag probes: every flag, primary and subcommand of each admitted program at every admitted depth, each carrying it, with a value when it takes one", () => {
    for (const program of ["git", "gh", "find", "rg"]) {
        const ps = probesOf(`(c) => c.argv[0] === "${program}"`).filter((p) => p.kind === "flag");
        const want = tokens(SHIPPED_MANIFESTS[program].command);
        assert.equal(ps.length, want.length, `${program}: one probe a token`);
        const flags = new Set(ps.filter((p) => p.flag).map((p) => [...p.flag.under, p.flag.flag].join("/")));
        const subs = new Set(ps.filter((p) => !p.flag).map((p) => p.facts.argv.slice(1).join("/")));
        for (const t of want) assert.ok(flags.has(t) || subs.has(t), `${program} ${t}`);
        for (const p of ps.filter((p) => p.flag)) {
            const i = p.facts.argv.findIndex((a, k) => k > p.flag.under.length && a.startsWith(p.flag.flag));
            assert.ok(i > 0, `${program} ${p.flag.flag} is in ${JSON.stringify(p.facts.argv)}`);
            if (p.flag.spec.value) assert.ok(p.facts.argv[i] !== p.flag.flag || p.facts.argv.length > i + 1, `${program} ${p.flag.flag} has a value`);
        }
    }
    // A rule only the attached form meets is tried in that form.
    const at = probesOf('(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.argv[2].startsWith("--format=")');
    assert.ok(at.some((p) => p.kind === "flag" && p.flag?.flag === "--format" && /^--format=./.test(p.facts.argv[2])));
});
test("awk and sed, whose manifests are outside SHIPPED_MANIFESTS, get no flag probes", () => {
    for (const p of ["awk", "sed"]) {
        assert.ok(!(p in SHIPPED_MANIFESTS), "control");
        assert.equal(probesOf(`(c) => c.argv[0] === "${p}"`).filter((x) => x.kind === "flag").length, 0);
    }
});
test("path probes: a sibling at every component depth, an outside-root path, a secret path, a .. form that leaves the root, and an extra operand", () => {
    const ps = probesOf('(c) => c.argv[0] === "cat" && c.paths.some((p) => p.path === "/w/src/a/b.ts")').filter((p) => p.kind === "path").map((p) => p.facts);
    const paths = ps.flatMap((f) => f.paths);
    for (const re of [/^\/w\/src\/a\/[^/]+$/, /^\/w\/src\/[^/]+$/, /^\/w\/[^/]+$/, /^\/[^/]+$/]) assert.ok(paths.some((p) => re.test(p.path) && p.path !== "/w/src/a/b.ts"), String(re));
    assert.ok(paths.some((p) => !p.inRoot && !p.given.startsWith("..")), "outside");
    assert.ok(paths.some((p) => p.secret && p.path.endsWith("/.env")), "secret");
    assert.ok(paths.some((p) => p.given.startsWith("../") && !p.inRoot), "left through ..");
    const git = probesOf(GIT).filter((p) => p.kind === "path").map((p) => p.facts);
    assert.ok(git.some((f) => f.argv.length === 2 && f.paths.length === 0), "an extra operand");
});
test("context probes: a sibling and an outside-root cwd, repoConfigRunsCode true and null, env.free false, an env.set name, and the other placement, mode and sandboxed values", () => {
    const ps = probesOf(GIT).filter((p) => p.kind === "context").map((p) => p.facts);
    const [base] = ps;
    const dir = (p) => p.split("/").slice(0, -1).join("/");
    assert.ok(ps.some((f) => f.cwd.path !== base.cwd.path && dir(f.cwd.path) === dir(base.cwd.path)), "sibling cwd");
    assert.ok(ps.some((f) => !f.cwd.inRoot && dir(f.cwd.path) !== dir(base.cwd.path)), "outside cwd");
    for (const v of [true, false, null]) assert.ok(ps.some((f) => f.repoConfigRunsCode === v), `repoConfigRunsCode ${v}`);
    assert.ok(ps.some((f) => f.env.free === false) && ps.some((f) => f.env.free && f.env.set.length === 1));
    for (const v of ["host-sandbox", "host-plain", "container"]) assert.ok(ps.some((f) => f.placement === v), v);
    for (const v of ["host", "container"]) assert.ok(ps.some((f) => f.mode === v), v);
    for (const v of [true, false]) assert.ok(ps.some((f) => f.sandboxed === v), `sandboxed ${v}`);
    assert.ok(ps.some((f) => f.program.version === null) && ps.some((f) => f.program.version !== null), "the version read and not read");
});
test("put probes (a new file, an existing file, a secret path, a nested rel) are admitted by no pinned tree, and one that is counts as a disagreement", () => {
    for (const when of [GIT, '(c) => c.program.path === "/usr/bin/git"', '(c) => ["git", "rm"].includes(c.argv[0]) && !c.effects.unknown', '(c) => c.argv[0] === "git" || c.program.path === "/bin/cp"']) {
        const r = ruleOf(when), puts = [...PROBES.shProbes(r.tree, r.breadth)].filter((p) => p.kind === "put");
        assert.equal(puts.length, 4);
        for (const p of puts) assert.equal(holds(r.tree, p.facts), false, when);
    }
    const put = probesOf(GIT).filter((p) => p.kind === "put").map((p) => p.facts.put);
    assert.deepEqual(put.map((p) => [p.exists, p.rel === ".env", p.rel.includes("/")]), [[false, false, false], [true, false, false], [false, true, false], [false, false, true]]);
    // An open tree, which the pin refuses before this, would be caught here too.
    const open = LIFT.liftPolicy("(c) => c.cwd.inRoot", "sh").tree;
    const wide = deriveBreadth(open, SHIPPED_MANIFESTS);
    assert.deepEqual(PROBES.judgeProbes(open, TREE.renderPredicate(open, "sh"), "allow", wide), { disagree: "put" });
});
test("probes carry no fixed marker: two draws share no random name", () => {
    const names = () => new Set(probesOf(GIT).flatMap((p) => [p.facts.cwd.path, ...(p.kind === "program" && !(p.facts.argv[0] in SHIPPED_MANIFESTS) ? [p.facts.argv[0]] : []), ...p.facts.paths.map((x) => x.path)]));
    const a = names(), b = names();
    assert.ok(a.size > 10, "control: names were drawn");
    assert.deepEqual([...a].filter((n) => b.has(n)), []);
});
test("a rule's probes are counted, not sampled: past the cap it is refused as over-cap, and the shipped programs each fit", () => {
    for (const p of Object.keys(SHIPPED_MANIFESTS)) assert.ok(probesOf(`(c) => c.argv[0] === "${p}"`).length <= PROBES.SH_PROBE_CAP, p);
    const many = `(c) => [${Array.from({ length: 700 }, (_, i) => `"SECRET_P${i}"`).join(",")}].includes(c.argv[0])`;
    const r = PP.checkProposal({ ...SH_RULE, when: many }, SHELL);
    assert.deepEqual(r, { error: SHP.SH_REFUSAL_BREADTH, log: { kind: "over-cap", detail: { atoms: 1 } } });
});
/** The tree with every node counting the times it is looked at: the size of a check, the same on any machine. */
const countedTree = (tree, seen) => {
    const node = (t) => (Array.isArray(t) ? t.map(node) : t && typeof t === "object"
        ? Object.defineProperties({}, Object.fromEntries(Object.entries(t).map(([k, v]) => { const x = node(v); return [k, { enumerable: true, get: () => { if (k === "op") seen.n++; return x; } }]; })))
        : t);
    return node(tree);
};

test("a rule pinned to gh with any subcommand is checked in a bounded number of node visits, and so is one written so that no flag of it is ever admitted", async () => {
    const { judgeProbes } = await import("../src/sw/sh-probes.ts");
    const { deriveBreadth } = await import("../src/shell/sh-breadth.ts");
    const { liftPolicy } = await import("../src/readonly-exec/policy-lift.ts");
    const { SHIPPED_MANIFESTS } = await import("../src/shell/sh-call.ts");
    for (const [when, most] of [['(c) => c.argv[0] === "gh"', 10_000], ['(c) => c.argv[0] === "gh" && c.argv.length === 24 && c.argv.every((x) => !(/^-/.test(x)))', 2_000_000]]) {
        const { tree } = liftPolicy(when, "sh"), seen = { n: 0 };
        assert.equal(judgeProbes(countedTree(tree, seen), when, "allow", deriveBreadth(tree, SHIPPED_MANIFESTS), SHIPPED_MANIFESTS), undefined, `control: accepted: ${when}`);
        assert.ok(seen.n > 0 && seen.n < most, `${seen.n} visits: ${when}`);
    }
});


// --- the run's sh calls ---

const REC = await import("../src/sw/sh-calls.ts");
const CARD = await import("../src/sw/sh-card.ts");
const { declaredState, readState } = await import("../src/state-registry.ts");
const { decide, decidePut } = await import("../src/sw/sw-shell-call.ts");

/** One judged call's facts, as the shell call path hands them to the judge. */
const callOf = (argv, over = {}) => ({
    argv, program: { path: "/usr/bin/" + (argv[0] ?? ""), inRoot: false, fingerprint: "1:2:3:4" }, cwd: { path: "/w/proj", inRoot: true },
    env: { set: [], secrets: [], free: true }, repo: null, repoConfigRunsCode: false, paths: [], credential: null, hiddenSecrets: [], tilde: [], files: [],
    effects: [], mode: "host", sandboxed: true, placement: "host-sandbox", ...over,
});
let runs = 0;
const newRun = () => `sh-calls-${++runs}`;

test("a judged sh call's facts are kept for its run, capped at the act record's cap", async () => {
    const run = newRun(), other = newRun();
    REC.openShCalls(run);
    for (let i = 0; i < REC.SH_CALLS_PER_RUN + 5; i++) REC.noteShCall(run, callOf(["git", "log", String(i)]));
    const r = REC.shCallsOf(run);
    assert.equal(REC.SH_CALLS_PER_RUN, 100);
    assert.equal(r.calls.length, REC.SH_CALLS_PER_RUN);
    assert.equal(r.calls.at(-1).argv[2], String(REC.SH_CALLS_PER_RUN + 4), "the latest are the ones kept");
    assert.deepEqual([r.whole, r.dropped], [true, true], "it says calls were dropped");
    assert.deepEqual(REC.shCallsOf(other), { calls: [], whole: false, dropped: false }, "another run's record is its own");
    const facts = callOf(["git", "log"]);
    REC.noteShCall(other, facts);
    facts.argv[1] = "push";
    assert.equal(REC.shCallsOf(other).calls[0].argv[1], "log", "the record holds a copy");
});

test("the judge's own two entries feed the record: a call and a put, once each", async () => {
    const run = newRun();
    // No process host and no policy: a call with no effects is the built-in default's, so nothing asks.
    await Promise.race([decide({ runId: run, seq: 1, signal: new AbortController().signal }, callOf(["ls"])), new Promise((r) => setTimeout(r, 200))]);
    assert.deepEqual(REC.shCallsOf(run).calls.map((c) => c.argv), [["ls"]]);
    const put = callOf([], { program: { path: "", inRoot: false }, put: { exists: false, rel: "a.txt" } });
    await Promise.race([decidePut({ runId: run, seq: 2, signal: new AbortController().signal }, put), new Promise((r) => setTimeout(r, 200))]);
    assert.equal(REC.shCallsOf(run).calls.length, 2);
});

test("the record is worker-only in the state registry, and no reader of a run's state gets it", async () => {
    const d = declaredState().find((x) => x.id === "run.shCalls");
    assert.ok(d, "declared");
    assert.deepEqual([d.realm, d.audience, d.read], ["worker", "never", undefined]);
    const run = newRun();
    REC.noteShCall(run, callOf(["git", "RECORD_ONLY_TOKEN"]));
    for (const who of ["model", "human"]) assert.ok(!JSON.stringify(await readState({ runId: run }, who)).includes("RECORD_ONLY_TOKEN"), who);
});

/** The card's note for a rule, over `calls` recorded for its run. */
const cardOf = (when, { effect = "allow", label = "A label", calls = [], whole = true, dropped = false } = {}) => {
    const r = SHP.checkShRule(when, effect);
    assert.equal(r.error, undefined, r.error);
    return CARD.shCardNote({ consumer: "sh", effect, source: r.source, label, sh: r }, { calls, whole, dropped });
};
const line = (note, head) => note.split("\n").find((l) => l.startsWith(head + ": "))?.slice(head.length + 2);

test("the card reads only counts from the record, never an argv or a path; after a worker restart it counts the calls since the restart", () => {
    const calls = [callOf(["git", "log", "SECRET_ARG"]), callOf(["git", "push"], { cwd: { path: "/w/SECRET_DIR", inRoot: true } }), callOf(["ls"])];
    const when = '(c) => c.argv[0] === "git" && c.argv[1] === "log"';
    const note = cardOf(when, { calls });
    assert.ok(note.split("\n").includes("Matches 1 of this run's 3 ml.sh calls."), note);
    assert.ok(!/SECRET_/.test(note));
    assert.ok(cardOf(when, { calls, whole: false }).includes("Matches 1 of the 3 ml.sh calls this run made since the extension last restarted."));
    assert.ok(cardOf(when, { calls, dropped: true }).includes("Matches 1 of this run's last 3 ml.sh calls."), "a capped record is not called the whole run");
    assert.ok(cardOf(when, { calls, effect: "deny" }).includes("Matches 1 of this run's 3 ml.sh calls."), "a deny's matches are the calls it would refuse");
    assert.ok(cardOf(when).split("\n").includes("No ml.sh calls in this run yet."), "with no call there is no count");
    assert.ok(cardOf(when, { whole: false }).split("\n").includes("No ml.sh calls in this run since the extension last restarted."));
});

test("a recorded call the rule admits and its derivation says it cannot refuses the proposal", () => {
    const r = SHP.checkShRule('(c) => c.argv[0] === "git"');
    const calls = [callOf(["git", "status"], { cwd: { path: "/else", inRoot: false } })];
    assert.equal(SHP.probeRecordedCalls(r, calls), undefined, "control: they agree");
    const bad = { ...r, breadth: { ...r.breadth, cwd: { ...r.breadth.cwd, outsideRoot: false } } };
    const got = SHP.probeRecordedCalls(bad, calls);
    assert.equal(got.error, SHP.SH_REFUSAL_BREADTH);
    assert.deepEqual(got.log, { kind: "derive-disagree", detail: { probe: "call", atoms: 1 } });
});

// --- the card ---

const { SETTING_TEXT } = await import("../src/setting-text.ts");
const HEADS = ["Program", "Subcommand", "Arguments", "Paths", "Working folder", "Repositories whose config can run a program", "Runs"];

test("an sh proposal's card says what is proposed, then the derived block, the count, the label line, and the sentence rendered from the tree", () => {
    const when = '/* MODEL_TEXT */ (c) => c.argv[0] === "git" && c.argv[1] === "log"';
    const note = cardOf(when, { label: "Read the log", calls: [callOf(["git", "log"])] });
    const at = (t) => { const i = note.indexOf(t); assert.ok(i >= 0, `${t} in:\n${note}`); return i; };
    const order = [CARD.SH_CARD.does.allow, "Program: git", "Runs: ", "Matches ", "This also allows:", "The model calls this rule: Read the log", TREE.renderSentence(SHP.checkShRule(when).tree, "sh")].map(at);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.ok(!note.includes("MODEL_TEXT"));
});

test("the card says what each effect does, and only an allow says it also allows", () => {
    const when = '(c) => c.argv[0] === "git"';
    for (const e of ["allow", "ask", "deny"]) assert.ok(cardOf(when, { effect: e }).startsWith(CARD.SH_CARD.does[e]), e);
    assert.equal(new Set(Object.values(CARD.SH_CARD.does)).size, 3);
    for (const e of ["ask", "deny"]) { const n = cardOf(when, { effect: e }); assert.ok(!n.includes("This also allows:")); assert.ok(n.includes("This also covers:")); }
});

test("the derived block has one line per dimension, in the accepted words", () => {
    const T = CARD.SH_CARD, folders = T.folders;
    const open = cardOf('(c) => c.argv[0] === "git"');
    assert.equal(line(open, "Program"), "git");
    assert.equal(line(open, "Subcommand"), "any subcommand");
    assert.equal(line(open, "Arguments"), "0 or more");
    assert.equal(line(open, "Paths"), `also outside your ${folders}, also secret files`);
    assert.equal(line(open, "Working folder"), "anywhere");
    assert.equal(line(open, "Repositories whose config can run a program"), "matched, also when the config could not be read");
    assert.equal(line(open, "Runs"), "in the sandbox on this computer, on this computer without the sandbox or in a container");
    const tight = cardOf('(c) => c.argv[0] === "git" && ["log","show"].includes(c.argv[1]) && c.argv[2].startsWith("--format=") && c.argv.length === 3 && c.cwd.inRoot && c.repoConfigRunsCode === false && c.placement === "host-sandbox" && c.paths.every((p) => p.inRoot && !p.secret)');
    assert.equal(line(tight, "Subcommand"), "log or show");
    assert.equal(line(tight, "Argument 2"), "starts with --format=");
    assert.equal(line(tight, "Arguments"), "2");
    assert.equal(line(tight, "Paths"), `only inside your ${folders}, never a secret file`);
    assert.equal(line(tight, "Working folder"), `inside your ${folders}`);
    assert.equal(line(tight, "Repositories whose config can run a program"), "not matched");
    assert.equal(line(tight, "Runs"), "in the sandbox on this computer");
    assert.equal(line(cardOf('(c) => ["git","rg"].includes(c.argv[0]) && !c.paths.some((p) => p.inRoot || !p.inRoot)'), "Program"), "git or rg");
    assert.equal(line(cardOf('(c) => c.argv[0] === "git" && c.cwd.path === "/w/proj"'), "Working folder"), "/w/proj");
    // A program with no subcommands, and an option where a subcommand would be, name the position, not a subcommand.
    for (const [when, v] of [['(c) => c.argv[0] === "rg" && c.argv[1] === "TODO"', "TODO"], ['(c) => c.argv[0] === "git" && c.argv[1] === "-C"', "-C"]]) {
        assert.equal(line(cardOf(when), "Subcommand"), "any subcommand");
        assert.equal(line(cardOf(when), "Argument 1"), v);
    }
    assert.equal(line(cardOf('(c) => c.argv[0] === "git" && c.argv[1] === "log" && c.argv[1] === "show"'), "Subcommand"), "none", "an empty list is said");
});

test("the warning lines name a runner flag, a writing or network flag, a path-valued flag, a path outside the folders, a secret path and an unannotated program, one per line", () => {
    const git = cardOf('(c) => c.argv[0] === "git"').split("\n"), gh = cardOf('(c) => c.argv[0] === "gh"').split("\n");
    const foo = cardOf('(c) => c.argv[0] === "foo"').split("\n");
    for (const l of ["`git -c`: runs a program", "`git diff --output`: writes a file", "`git -C`: names a path", `a path outside your ${CARD.SH_CARD.folders}`, "a secret file"]) assert.ok(git.includes(l), l);
    assert.ok(gh.includes("`gh api --method`: reaches the network"));
    assert.ok(foo.includes("`foo`: no manifest describes this program, so what it can do is unknown"));
    // Every warning of the derivation is on the card, none cut.
    for (const p of ["git", "gh", "rg"]) {
        const r = SHP.checkShRule(`(c) => c.argv[0] === "${p}"`), ls = cardOf(`(c) => c.argv[0] === "${p}"`).split("\n");
        for (const w of r.breadth.warnings) if (w.flag) assert.ok(ls.some((l) => l.startsWith("`" + [p, ...w.under, w.flag].join(" ") + "`: ")), `${p} ${w.flag}`);
    }
    const none = cardOf('(c) => c.argv[0] === "git" && c.argv.length === 1 && c.cwd.inRoot && c.paths.every((p) => p.inRoot && !p.secret)');
    assert.ok(!none.includes("This also allows:"), "nothing to warn of, no warning line");
});

test("a proposal of an sh rule and a fetch rule draws each rule in its own section with its own note", async () => {
    const c = PP.checkProposals({ rules: [
        { consumer: "sh", effect: "allow", when: SH_RULE.when, label: "Run git" },
        { effect: "deny", when: '(c) => c.url.startsWith("https://x.example/")', label: "No x" },
    ] }, SHELL);
    assert.equal(c.error, undefined);
    const card = CARD.proposalRender(c.proposals, (q) => (q.consumer === "sh" ? CARD.shCardNote(q, { calls: [], whole: true, dropped: false }) : "FETCH NOTE"));
    assert.equal(card.rules.length, 2);
    assert.deepEqual(card.rules.map((r) => r.effect), ["allow", "deny"]);
    assert.ok(card.rules[0].note.includes("Program: git"));
    assert.equal(card.rules[1].note, "FETCH NOTE");
    assert.equal(card.rules[0].source, c.proposals[0].source);
});

test("the card names the roots with the words Settings uses for them, read from the same text Settings draws", () => {
    assert.equal(CARD.SH_CARD.folders, SETTING_TEXT.shellRoots.name.toLowerCase());
});

test("every derived part of the card and the label is plain text: control and format characters visible, no markup, each part capped with the cut marker", () => {
    const cp = (n) => String.fromCodePoint(n);
    const label = `a${cp(0x202e)}b [x](https://e.example) <img src=x> \`code\``;
    const n = cardOf('(c) => c.argv[0] === "git" && c.argv[1] === "[y](https://e.example)<b>\\n`z"', { label });
    for (const raw of [cp(0x202e), "](", "<img", "<b>"]) assert.ok(!n.includes(raw), JSON.stringify(raw));
    assert.ok(n.includes("a⟨U+202E⟩b"));
    assert.ok(line(n, "Subcommand").includes("⟨U+000A⟩"), "a newline of a constant never starts a line of the card");
    assert.ok(line(n, "Subcommand").includes("⟨U+0060⟩"), "a backtick cannot end a code span");
    const long = "a".repeat(5000);
    const l = line(cardOf(`(c) => c.argv[0] === "git" && c.argv[1] === "${long}"`), "Subcommand");
    assert.ok(l.length < 400 && l.includes("…(+"), l.slice(0, 80));
});

test("a dimension whose list is cut says \"and N more\", and no warning item is ever dropped by a cap", () => {
    const names = Array.from({ length: 20 }, (_, i) => `sub${i}`);
    const s = line(cardOf(`(c) => c.argv[0] === "git" && ${JSON.stringify(names)}.includes(c.argv[1])`), "Subcommand");
    assert.ok(s.startsWith("sub0, sub1, ") && s.endsWith(` and ${20 - CARD.LIST_MAX} more`), s);
    const progs = Array.from({ length: 20 }, (_, i) => `prog${i}`);
    const n = cardOf(`(c) => ${JSON.stringify(progs)}.includes(c.argv[0])`);
    for (const p of progs) assert.ok(n.includes("`" + p + "`: no manifest describes this program"), p);
});

test("an ask's card speaks to the person reading it", () => {
    assert.equal(cardOf('(c) => c.argv[0] === "git"', { effect: "ask" }).split("\n")[0], "Proposed by the model for this session: ask before an ml.sh call this rule matches.");
});

test("a rule that names program.path shows the whole path in its sentence, however long it or the rest of the rule is", () => {
    const path = `/opt/${"d".repeat(6000)}/bin/git`, last = (when) => cardOf(when).split("\n").at(-1);
    assert.equal(last(`(c) => c.program.path === "${path}"`), `program.path is "${path}"`);
    const after = last(`(c) => c.argv[1] === "${"x".repeat(6000)}" && c.program.path === "/usr/bin/git"`);
    assert.ok(after.endsWith('program.path is "/usr/bin/git"'), "a long part before it does not push it past a cut");
    for (const w of [`["${path}", "/usr/bin/git"].includes(c.program.path)`, `c.argv[0] === "git" && !(c.program.path === "${path}")`]) assert.ok(last(`(c) => ${w}`).includes(path), w.slice(0, 40));
    // Control: a sentence naming no program.path is still cut, and says so.
    const cut = last(`(c) => c.argv[0] === "git" && c.argv[1] === "${"x".repeat(6000)}"`);
    assert.ok(cut.length < 2200 && cut.includes("…(+"), cut.slice(-60));
});

test("a program.path with a character that draws nothing or reorders the text is refused, and one that only looks blank is named where it stands", () => {
    const at = (c) => `(c) => c.program.path === ${JSON.stringify(`/usr/bin/g${String.fromCodePoint(c)}it`)}`;
    for (const c of [0x202e, 0x200b, 0x2028]) assert.equal(SHP.checkShRule(at(c)).error, HIDDEN, `U+${c.toString(16)}`);
    for (const c of [0x3164, 0x115f]) {
        const note = cardOf(at(c)), hex = c.toString(16).toUpperCase();
        assert.ok(!note.includes(String.fromCodePoint(c)), `U+${hex} is not drawn raw`);
        assert.equal(note.split("\n").at(-1), `program.path is "/usr/bin/g⟨U+${hex}⟩it"`);
    }
});

test("a dimension the reader could not derive says \"not known\" and adds a warning item, never the narrow value", () => {
    const r = SHP.checkShRule('(c) => c.argv[0] === "git" && c.placement === "host-sandbox"');
    const n = CARD.shCardNote({ consumer: "sh", effect: "allow", source: r.source, label: "x", sh: { ...r, breadth: { ...r.breadth, placement: ["host-sandbox", "elsewhere"] } } }, { calls: [], whole: true, dropped: false });
    assert.equal(line(n, "Runs"), "not known");
    assert.ok(n.slice(n.indexOf("This also allows:")).split("\n").includes("Runs: not known"));
});

test("every dimension is always present, in a fixed order, so two cards compare line by line", () => {
    for (const when of ['(c) => c.argv[0] === "git"', '(c) => c.argv[0] === "foo" && c.argv.length === 1', '(c) => c.argv[0] === "gh" && c.argv[1] === "api" && c.cwd.inRoot']) {
        const at = HEADS.map((h) => cardOf(when).split("\n").findIndex((l) => l.startsWith(h + ": ")));
        assert.ok(at.every((i) => i > 0), `${when}: ${at}`);
        assert.deepEqual(at, [...at].sort((a, b) => a - b));
    }
});

test("the model's own text of a rule is drawn only as its arguments: labelled as what the model sent, outside the card's derived block", WK_T, async () => {
    const { agentStart, agentStep } = wkRequire("./sidebar-helpers");
    const when = '/* MODEL_TEXT\u202e\u200b */ (c) => c.argv[0] === "git"', r = SHP.checkShRule(when);
    const renderIn = CARD.proposalRender([{ consumer: "sh", effect: "allow", source: r.source, label: "Run git", sh: r }], (q) => CARD.shCardNote(q, { calls: [], whole: true, dropped: false }));
    try {
        const w = await loadSidebarWorld();
        await w.dispatch(agentStart("shraw", "propose"));
        w.shadow.querySelector(".row").click();
        await w.tick();
        await w.dispatch(agentStep("shraw", 1, { seq: 1, tool: "propose_policy", arguments: { consumer: "sh", effect: "allow", when, label: "Run git" }, result: "Added.", renderIn }));
        await w.tick();
        for (const h of w.shadow.querySelectorAll(".astep.tool .astep-head")) h.click();
        await w.tick();
        const io = w.shadow.querySelector(".rp-note")?.closest(".io");
        assert.ok(io, "control: the step draws the card in its In block");
        assert.ok(io.querySelector(".rp-note").textContent.includes("Program: git"), "control: the derived block");
        // Everywhere the text is, before and after the switch to raw: the labelled preview, then the raw view as well.
        const holders = () => [...w.shadow.querySelectorAll("*")].filter((e) => !/^(STYLE|SCRIPT)$/.test(e.tagName) && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.includes("MODEL_TEXT")));
        const preview = io.querySelector(":scope > summary.io-label");
        assert.match(preview.textContent, /^In: /);
        // A hidden character of the model's text is drawn as a marker in an element of its own, in the preview and the raw view alike.
        const marked = (el, where) => {
            assert.ok(!/[\u202e\u200b]/.test(el.textContent), `${where} draws a hidden character raw`);
            assert.deepEqual([...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["\\u202e", "\\u200b"], where);
        };
        marked(preview, "the preview");
        assert.ok(holders().length > 0 && holders().every((e) => preview.contains(e)), holders().map((e) => e.outerHTML.slice(0, 120)).join("\n"));
        const SENT = CARD.SH_CARD.raw;
        assert.ok(SENT);
        assert.ok(!io.textContent.includes(SENT), "the derived view does not carry the raw view's line");
        const raw = [...io.querySelectorAll(".rr-toggle button")].find((b) => b.textContent === "raw");
        assert.match(raw.parentElement.querySelector(".tt-pop").textContent, /^Exactly what the model sent/);
        raw.click();
        await w.tick();
        const view = io.querySelector(".io-raw");
        assert.ok(view?.textContent.includes("MODEL_TEXT"), "the raw view shows it");
        marked(view, "the raw view");
        assert.equal(view.previousElementSibling?.textContent, SENT, "the line stands directly above the raw view, visible without a hover");
        sameNode(io.querySelector(".rp-note"), null, "the raw view stands in the derived block's place, never beside or inside it");
        assert.ok(holders().every((e) => preview.contains(e) || view.contains(e)));
        [...io.querySelectorAll(".rr-toggle button")].find((b) => b.textContent === "rendered").click();
        await w.tick();
        assert.ok(io.querySelector(".rp-note") && !io.textContent.includes(SENT), "and it goes with the raw view");
        // Another tool's step has no such line over its raw view.
        await w.dispatch(agentStep("shraw", 2, { seq: 2, tool: "exec", arguments: { code: "1" }, result: "1", renderIn: { type: "code", text: "1", lang: "javascript" } }));
        await w.tick();
        const other = [...w.shadow.querySelectorAll(".astep.tool")].at(-1);
        other.querySelector(".astep-head").click();
        await w.tick();
        const rawOther = [...other.querySelectorAll(".io .rr-toggle button")].find((b) => b.textContent === "raw");
        rawOther.click();
        await w.tick();
        assert.ok(other.querySelector(".io-raw") && !other.textContent.includes(SENT), "control: another tool's raw view is drawn without the line");
    } finally { closeSidebarWorlds(); }
});

// --- approval and judging ---

const WK_BUILD = '/* MODEL_TEXT */ (c) => c.argv[0] === "mytool" && c.argv[1] === "build"';

test("an approved sh proposal is a run policy of origin proposed whose source is the rendered predicate, and the next matching sh call runs without asking", WK_T, async () => {
    const w = wkWorker();
    const r = await w.run([
        wkExec(wkSh("mytool", "build")),   // control: with no policy it asks (denied here)
        wkPropose("allow", WK_BUILD, "Build with mytool"),
        wkExec(wkSh("mytool", "build")),
        wkExec(wkSh("mytool", "deploy")),
    ]);
    assert.equal(r.asks.length, 2, `the control and the non-matching call ask, the matching one does not: ${JSON.stringify(r.results).slice(0, 600)}`);
    assert.deepEqual(r.asks.map((a) => a.kind), ["sh", "sh"]);
    assert.deepEqual(wkStarted(w.host), ["mytool build"], "the matching call alone reached the host's start");
    assert.equal(wkOut(r.results[2])[0].approvedBy, 'policy "Build with mytool"');
    const { runs: held, global } = await w.view();
    assert.deepEqual(global, []);
    assert.deepEqual(held.map((x) => x.hash), [r.hash]);
    assert.equal(held[0].policies.length, 1);
    const [p] = held[0].policies;
    assert.deepEqual([p.scope, p.consumer, p.effect, p.origin, p.label], ["run", "sh", "allow", "proposed", "Build with mytool"]);
    assert.equal(p.source, TREE.renderPredicate(LIFT.liftPolicy(WK_BUILD, "sh").tree, "sh"));
    assert.ok(!p.source.includes("MODEL_TEXT"));
});

test("an approved sh deny refuses a matching call of this run, and the person sees which rule stopped it", WK_T, async () => {
    const w = wkWorker();
    const label = "Never wipe with mytool";
    const r = await w.run([
        wkPropose("deny", '(c) => c.argv[0] === "mytool" && c.argv[1] === "wipe"', label),
        { name: "exec", args: { js: `(async () => JSON.stringify(await ${wkSh("mytool", "wipe")}))()` } },
    ]);
    assert.equal((await w.view()).runs[0]?.policies[0]?.effect, "deny", "control: the deny was added");
    assert.deepEqual(r.asks, [], "refused without asking");
    assert.equal(w.host.calls.filter((c) => c.call === "start").length, 0, "nothing reached the shell host");
    assert.ok(r.results[1].includes(label), `the model reads the rule's name: ${r.results[1]}`);
    // What the person sees of the call: the events of its step, which every surface draws.
    assert.ok(r.events.some((e) => e.tool === "exec" && JSON.stringify(e).includes(label)), "the exec step the person sees names the rule");
});

test("an approved sh ask puts every matching call of this run to the person", WK_T, async () => {
    const w = wkWorker();
    const label = "Ask before ls";
    const r = await w.run([
        wkExec(wkSh("ls")),   // control: free under the built-in default
        wkPropose("ask", '(c) => c.argv[0] === "ls"', label),
        wkExec(wkSh("ls"), wkSh("ls", "src")),
        wkExec(wkSh("ls")),
    ]);
    assert.equal((await w.view()).runs[0]?.policies[0]?.effect, "ask", "control: the ask was added");
    assert.deepEqual(wkOut(r.results[0]).map((x) => x.approvedBy), ["builtin"], "control: ls ran unasked before the rule");
    assert.deepEqual(r.asks.map((a) => a.kind), ["sh", "sh", "sh"], JSON.stringify(r.results).slice(0, 600));
    for (const a of r.asks) assert.ok(JSON.stringify(a.why ?? {}).includes(label), `the card names the rule: ${JSON.stringify(a.why)}`);
    assert.deepEqual(wkStarted(w.host), ["ls"], "only the control reached the host: every later call was put to the person, who declined");
});

test("with an approved cp allow in the root, an ml.sh.put to an existing file still asks with kind put, and to a new file the built-in default decides", WK_T, async () => {
    const w = wkWorker({ host: wkPutHost(), fixedRun: true, files: [WK_PDF] });
    const put = (path) => `ml.sh.put(${JSON.stringify(`@file:${wkFileId(WK_RUN, 1)}`)}, ${JSON.stringify(path)})`;
    const r = await w.run([
        wkPropose("allow", '(c) => c.argv[0] === "cp" && c.cwd.inRoot && c.paths.every((p) => p.inRoot && !p.secret)', "Copy inside the folders"),
        wkExec(wkSh("cp", "a.txt", "b.txt")),
        wkExec(put("inbox/old.pdf")),
        wkExec(put("inbox/new.pdf")),
    ]);
    assert.equal(r.hash, WK_RUN, "control: the handle names this run");
    assert.equal(wkOut(r.results[1])[0].approvedBy, 'policy "Copy inside the folders"', "control: the cp allow is live");
    assert.deepEqual(r.asks.map((a) => a.kind), ["put"], `only the existing file asks: ${JSON.stringify(r.results).slice(0, 600)}`);
    assert.equal(r.asks[0].facts.put.rel, "inbox/old.pdf");
    assert.ok(wkOut(r.results[2])[0].threw, "declined, the existing file is not written");
    const made = wkOut(r.results[3])[0];
    assert.deepEqual([made.path, made.replaced], ["inbox/new.pdf", false], JSON.stringify(made));
    const commits = w.host.calls.filter((c) => c.call === "commit");
    assert.deepEqual(commits.map((c) => [c.args.id, c.args.replace]), [["p2", false]], "one commit: the new file's, replacing nothing");
    assert.ok(w.host.calls.filter((c) => c.call === "write").every((c) => c.args.id === "p2"), "no byte of the existing file's put was sent");
    const logged = (await w.runLog()).filter((e) => e.subsystem === "shell" && e.kind === "put");
    assert.deepEqual(logged.map((e) => e.reason), ["builtin"], "the built-in default let the new file through, no policy");
});

test("an approved sh proposal clears a waiting sh ask through rejudgePending", WK_T, async () => {
    // A detached cell's ask is the one that can wait while the model goes on to propose (the model's calls run one at a time).
    const host = fakeNativeHost(), label = "Build with mytool";
    let release, first, sh, answer, bgSeen;
    const held = new Promise((r) => { release = r; });
    const events = [];
    const taskAsks = () => events.filter((e) => e.kind === "agent-task-ask" && e.ask.kind === "sh");
    try {
        const run = await wireRun(async (wire, bg, msg) => {
            if (first) return;
            first = wire;
            await bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await held;
        }, {
            calls: [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } }, wkPropose("allow", WK_BUILD, label)],
            configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
            onNative: host.onNative,
            onEvent: (e) => { events.push(wkPlain(e)); },
            beforeModel: async (n, bg) => {
                bgSeen = bg;
                if (n === 1) {
                    sh = wireCall(bg, first, "sh.run", [["mytool", "build"]]);
                    await wkUntil(() => taskAsks().some((e) => e.ask.state === "pending"), 3000);
                    assert.deepEqual(wkStarted(host), [], "control: nothing ran while the ask waits");
                }
                if (n === 2) answer = await wkWithin(sh, 3000);
            },
        });
        assert.ok(run.hash);
        assert.ok(await wkUntil(() => answer !== undefined, 8000), "the model reached its third answer");
        assert.equal(taskAsks()[0]?.ask.state, "pending", "control: an sh ask was waiting before the proposal");
        assert.notEqual(answer, "timed out", "the approved rule answered the waiting ask");
        const last = taskAsks().at(-1).ask;
        assert.deepEqual([last.state, last.by], ["allowed", { policy: label }], JSON.stringify(last));
        assert.equal(answer.error, undefined, JSON.stringify(answer));
        assert.deepEqual(wkStarted(host), ["mytool build"]);
    } finally {
        const a = taskAsks().at(-1);
        if (a?.ask.state === "pending") await wkWithin(bgSeen.send({ type: "SET_APPROVAL", payload: { runId: a.id, seq: a.ask.task.seq, ask: a.ask.id, decision: false } }, WK_EXT), 1000);
        release();
        if (bgSeen) await wkWithin(bgSeen.context.__mlCancelAllRunsForTest(), 3000);
    }
});

test("an sh proposal is for its run only: another run does not hold it", WK_T, async () => {
    const w = wkWorker();
    const a = await w.run([wkPropose("allow", WK_BUILD, "Build with mytool"), wkExec(wkSh("mytool", "build"))]);
    assert.deepEqual(a.asks, [], `control: the run that proposed it runs the call unasked: ${JSON.stringify(a.results).slice(0, 600)}`);
    const b = await w.run([wkExec(wkSh("mytool", "build"))]);
    assert.notEqual(b.hash, a.hash, "control: a second run");
    assert.deepEqual(b.asks.map((x) => x.kind), ["sh"]);
    assert.deepEqual(wkStarted(w.host), ["mytool build"], "the second run's call never started");
    const view = await w.view();
    assert.deepEqual(view.global, []);
    assert.deepEqual(view.runs.map((x) => x.hash), [a.hash]);
});

// --- a proposed allow answers only a call the manifest describes ---

/** An exec that makes each call and answers only who approved it, or that the person's no refused it: whole messages would pass the length the model is shown. */
const wkWho = (...calls) => ({ name: "exec", args: { js: `(async () => { const out = []; ${calls.map((c) => `try { out.push((await ${c}).approvedBy); } catch (e) { out.push(e.message.startsWith("ml.sh: the person declined") ? "asked" : e.message); }`).join(" ")} return JSON.stringify(out); })()` } });
/** What reached the shell, less the host's own version probe. */
const wkRan = (host) => wkStarted(host).filter((c) => !/(^|\/)git --version$/.test(c));
/** A host whose git reports a version the manifest covers: with none reported, no git call is described. */
const wkGit = (o = {}) => wkWorker({ host: fakeNativeHost({ done: (_id, spawn) => ({ out: spawn?.argv?.[1] === "--version" ? "git version 2.44.0\n" : "", err: "", code: 0 }) }), ...o });
const GIT_ALLOW = wkPropose("allow", '(c) => c.argv[0] === "git"', "Run git");
const NOT_DESCRIBED = [["git", "push", "--forc"], ["git", "push", "--no-such-flag"], ["git", "no-such-subcommand"]];
const DESCRIBED = ["git", "push", "--force"];

test("a proposed allow leaves an abbreviated option, an unlisted flag and an unknown subcommand to the person, and answers the described spelling", WK_T, async () => {
    const w = wkGit();
    const r = await w.run([
        wkWho(wkSh(...DESCRIBED)),   // control: with no policy it asks
        GIT_ALLOW,
        wkWho(...NOT_DESCRIBED.map((a) => wkSh(...a)), wkSh(...DESCRIBED)),
        wkExec(wkSh(...NOT_DESCRIBED[0])),
    ]);
    assert.deepEqual(wkOut(r.results[0]), ["asked"]);
    assert.deepEqual(wkOut(r.results[2]), ["asked", "asked", "asked", 'policy "Run git"']);
    assert.deepEqual(wkRan(w.host), ["git --no-pager push --force"]);
    assert.equal(r.asks.length, 5);
    for (const [i, a] of r.asks.slice(1).entries())
        assert.equal(a.why?.line, 'Asking because the policy "Run git" allows only a call its program\'s manifest describes, and this one is not.', `call ${i}`);
    const [{ threw }] = wkOut(r.results[3]);
    assert.ok(threw.endsWith('This call needed approval because its program\'s manifest does not describe it, and the policy "Run git" allows only calls a manifest describes.'), threw);
});

test("the hold follows the policy's origin through an edit, a removed proposed allow is not named as the reason, and a name is drawn on one line", async () => {
    (await import("../src/sw/sw-secret-registry.ts"))._setRegistryForTest([]);   // read, and none registered
    const { shFacts } = await import("../src/shell/sh-call.ts");
    const P = await import("../src/sw/sw-policies.ts");
    await P.policiesReady;
    const git = (word) => shFacts({ argv: ["git", word], program: { path: "/usr/bin/git", inRoot: false, fingerprint: "1:2:3:4" }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], secrets: [], free: true },
        paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false, mode: "host", sandboxed: true, placement: "host-sandbox" }, "2.50.0", { roots: ["/w/proj"] });
    const judge = (run, f) => P.judgeCall(run, "sh", f, "host-sandbox");
    const RULE = '(c) => c.argv[0] === "git"', odd = git("no-such-subcommand");
    assert.deepEqual([git("push").described, git("push").annotated, odd.described, odd.annotated], [true, true, false, true]);

    const run = newRun();
    const p = P.addRunPolicy(run, { consumer: "sh", effect: "allow", source: RULE, label: 'Run "git"\nand more', origin: "proposed" });
    assert.equal(judge(run, git("push")).decision, "allow");
    const why = P.askWhyOf(judge(run, odd));
    assert.equal(why.line, `Asking because the policy "Run 'git'and more" allows only a call its program's manifest describes, and this one is not.`);
    assert.equal(why.detail, `This call needed approval because its program's manifest does not describe it, and the policy "Run 'git'and more" allows only calls a manifest describes.`);

    P.editPolicy(p.id, { source: `${RULE} && true`, label: "Edited" });
    assert.equal(judge(run, git("push")).decision, "allow");
    assert.equal(judge(run, odd).undescribed?.label, "Edited");
    const { annotated: _a, ...silent } = odd, { described: _d, ...unsaid } = odd;
    for (const f of [silent, unsaid]) assert.equal(judge(run, f).decision, undefined, "facts that do not say count as not described");

    await new Promise((res) => setTimeout(res, 2));   // the latest change is the one named: not in the edit's own millisecond
    P.removePolicy(p.id);
    assert.equal(P.askWhyOf(judge(run, git("push")))?.cause, "removed", "control: a call it answered names it");
    assert.equal(P.askWhyOf(judge(run, odd)), undefined);
});

test("no policy can read whether the program has a manifest: a hand-written rule that asks is broken by it, as by any field a call does not have", async () => {
    const { evalPolicy } = await import("../src/readonly-exec.ts");
    const facts = { argv: ["git"], described: false, annotated: true, effects: "unknown" };
    assert.deepEqual(evalPolicy("(c) => c.described === false", facts, "allow"), { decision: "allow" });
    const read = evalPolicy("(c) => c.annotated === true", facts, "allow"), madeUp = evalPolicy("(c) => c.annotatex === true", facts, "allow");
    assert.equal(read.decision, undefined);
    assert.equal(read.broken, madeUp.broken.replace("annotatex", "annotated"));
    assert.deepEqual(evalPolicy('(c) => Object.keys(c).includes("annotated")', facts, "allow").decision, undefined);
    // What the broken rule does to a call: an allow answers nothing, and a deny makes it ask, naming the rule.
    const { shFacts } = await import("../src/shell/sh-call.ts");
    const P = await import("../src/sw/sw-policies.ts");
    await P.policiesReady;
    const push = shFacts({ argv: ["git", "push"], program: { path: "/usr/bin/git", inRoot: false, fingerprint: "1:2:3:4" }, cwd: { path: "/w/proj", inRoot: true }, env: { set: [], secrets: [], free: true },
        paths: [], repo: { root: "/w/proj", reasons: [] }, repoConfigRunsCode: false, mode: "host", sandboxed: true, placement: "host-sandbox" }, "2.50.0", { roots: ["/w/proj"] });
    const judged = (effect) => { const run = newRun(); P.addRunPolicy(run, { consumer: "sh", effect, source: "(c) => c.annotated === true", label: "Reads it" }); return P.judgeCall(run, "sh", push, "host-sandbox"); };
    const allow = judged("allow"), deny = judged("deny");
    assert.deepEqual([allow.decision, allow.broken.map((b) => b.policy.label)], [undefined, ["Reads it"]]);
    assert.deepEqual([deny.decision, P.askWhyOf(deny)?.cause, P.askWhyOf(deny)?.policy], ["ask", P.BROKEN_POLICY_CAUSE, "Reads it"]);
});

test("an accepted rule answers in the session's next turn too, and once the person removes it the same call asks", WK_T, async () => {
    const w = wkGit(), PUSH = wkExec(wkSh("git", "push"));
    assert.equal((await wkGit().run([PUSH])).asks.length, 1, "control: with no rule the call asks");
    const first = await w.run([GIT_ALLOW, PUSH]);
    assert.equal(first.asks.length, 0, "control: the accepted rule answers in the turn it was accepted in");
    const second = await w.run([PUSH], first.hash);
    assert.deepEqual([second.asks.length, wkRan(w.host).length], [0, 2], "after the resume the call runs with no ask");
    const [rule] = (await w.stored())[first.hash];
    assert.equal((await w.bg.send({ type: "POLICIES", payload: { op: "remove", id: rule.id } }, WK_EXT)).error, undefined);
    const third = await w.run([PUSH], first.hash);
    assert.deepEqual([third.asks.length, wkRan(w.host).length], [1, 2], "with the rule removed the call asks, and denied it does not run");
});

test("the question counts the rules one Accept adds: two, the most a call may send, and a repeated or held one not at all; Deny adds none", WK_T, async () => {
    const { approvalWords } = await import("../src/sidebar/transcript/approval-row.tsx");
    const { PROPOSAL_ROWS_MAX } = await import("../src/sw/policy-valid.ts");
    const rule = (i) => ({ consumer: "sh", effect: "deny", when: `(c) => c.argv[0] === "tool${i}"`, label: `No tool${i}` });
    const many = (n) => Array.from({ length: n }, (_, i) => rule(i));
    const of = (rules) => ({ name: "propose_policy", args: { rules } });
    const asked = (card) => approvalWords("propose_policy", card.renderIn).ask;
    for (const [rules, adds] of [[many(2), 2], [many(PROPOSAL_ROWS_MAX), PROPOSAL_ROWS_MAX], [[rule(0), rule(1), rule(0)], 2], [[rule(0), rule(0)], 1]]) {
        const w = wkGit(), r = await w.run([of(rules)]);
        assert.equal(((await w.stored())[r.hash] ?? []).length, adds, "the store's own count");
        assert.equal(asked(r.cards[0]), adds > 1 ? `Accept these ${adds} policies?` : "Accept this policy?");
        const drawn = r.cards[0].renderIn.rules ?? [r.cards[0].renderIn];
        assert.equal(drawn.length, adds, "every rule keeps its own section, a repeat drawn once");
        assert.ok(drawn.every((x) => x.card?.rows.length > 0 && !x.note.includes(CARD.HELD_RULE)), "and its own card");
        if (rules.length !== 2 || adds !== 2) continue;
        const next = await w.run([of([rule(1), rule(2), rule(3)])], r.hash);
        assert.equal(asked(next.cards[0]), "Accept the 2 new policies?", "a rule the session holds is not counted");
        const one = await w.run([of([rule(3), rule(4)])], r.hash);
        assert.equal(asked(one.cards[0]), "Accept the new policy?");
        assert.deepEqual(next.cards[0].renderIn.rules.map((x) => [x.note.startsWith(`${CARD.HELD_RULE}\n`), x.card.under[0] === CARD.HELD_RULE]), [[true, true], [false, false], [false, false]], "and says so on its own card");
        assert.equal((await w.stored())[r.hash].length, 5);
        assert.deepEqual((await w.runLog()).filter((e) => e.subsystem === "policy" && e.kind === "added").map((e) => e.detail.policy), (await w.stored())[r.hash].map((p) => p.id), "one record per rule added, none for a held one");
        assert.deepEqual((await w.runLog()).filter((e) => e.subsystem === "policy" && e.kind === "added").map((e) => [e.detail.label, "reason" in e]), (await w.stored())[r.hash].map((p) => [p.label, false]), "each names its rule by the label, in detail");
    }
    const no = wkGit({ card: () => false }), refused = await no.run([of(many(2))]);
    assert.equal(refused.cards.length, 1, "control: the card was shown");
    assert.deepEqual((await no.stored())[refused.hash] ?? [], []);
});

test("a call whose every rule the session holds: the card says so, and neither answer stores anything", WK_T, async () => {
    const { approvalWords, approvalMechanics } = await import("../src/sidebar/transcript/approval-row.tsx");
    const rule = (i, label) => ({ consumer: "sh", effect: "deny", when: `(c) => c.argv[0] === "tool${i}"`, label });
    let yes = true;
    const w = wkGit({ card: () => yes }), first = await w.run([{ name: "propose_policy", args: { rules: [rule(0, "A"), rule(1, "B")] } }]);
    const added = async () => (await w.runLog()).filter((e) => e.subsystem === "policy" && e.kind === "added").length;
    const before = (await w.stored())[first.hash];
    assert.deepEqual([before.length, await added()], [2, 2], "control: the first call stored and logged both");
    for (const [args, told] of [[{ rules: [rule(0, "C"), rule(1, "D")] }, /already held the rule "A", so "C" was not kept.*already held the rule "B", so "D" was not kept/], [rule(0, "C"), /already held the rule "A", so "C" was not kept/]]) {
        const r = await w.run([{ name: "propose_policy", args }], first.hash);
        const { renderIn } = r.cards[0], words = approvalWords("propose_policy", renderIn);
        assert.ok((renderIn.rules ?? [renderIn]).every((x) => x.note.startsWith(CARD.HELD_RULE) && x.card.under[0] === CARD.HELD_RULE), "every drawn rule says it");
        assert.equal(CARD.HELD_RULE, "Already in this session, so nothing is added for this one.");
        assert.deepEqual([words.ask, words.yes], ["Nothing new to accept. Continue?", "Continue"]);
        assert.match(approvalMechanics({ grants: false, tool: "propose_policy", render: renderIn })[0], /^Continue adds nothing: .* Deny does not remove it\.$/);
        assert.match(r.results.at(-1), told);
        assert.deepEqual([(await w.stored())[first.hash], await added()], [before, 2], "Continue leaves every stored field as it was, and logs no rule as added");
        yes = false;
        const no = await w.run([{ name: "propose_policy", args }], first.hash);
        yes = true;
        assert.equal(no.cards.length, 1, "control: the card was shown and denied");
        assert.deepEqual([(await w.stored())[first.hash], await added()], [before, 2], "Deny too");
    }
});

test("a rule added between the card and the answer: the count on the card is stale, and the result says what the store did", async () => {
    const P = await import("../src/sw/sw-policies.ts");
    await P.policiesReady;
    const run = newRun(), of = (i) => ({ consumer: "sh", effect: "deny", source: `(c) => c.argv[0] === "tool${i}"`, label: `No tool${i}` }), rules = [of(0), of(1)];
    assert.deepEqual(P.newToRun(run, rules).map((d) => d.held), [false, false], "the card counts two");
    P.addRunPolicy(run, { ...of(1), label: "Mine", origin: "card" });
    for (const q of rules) P.addRunPolicy(run, { ...q, origin: "proposed" });
    assert.deepEqual(P.runPolicies(run).map((p) => p.label), ["Mine", "No tool0"]);
    const tool = proposePolicyTool((d) => d, { check: () => ({ proposals: rules }), added: (q) => P.runPolicies(run).find((r) => r.source === q.source && r.effect === q.effect)?.label }, { shell: true });
    assert.match(await tool.run({}), /deny "No tool0"; deny "Mine" \(this session already held the rule "Mine", so "No tool1" was not kept\)/);
});

test("one source proposed with two effects is two rules, and holding one says nothing of the other", async () => {
    const P = await import("../src/sw/sw-policies.ts");
    await P.policiesReady;
    const run = newRun(), of = (effect) => ({ consumer: "sh", effect, source: '(c) => c.argv[0] === "tool"', label: effect }), rules = [of("deny"), of("ask")];
    assert.deepEqual(P.newToRun(run, rules).map((d) => d.held), [false, false]);
    P.addRunPolicy(run, { ...of("deny"), origin: "proposed" });
    assert.deepEqual(P.newToRun(run, rules).map((d) => [d.rule.effect, d.held]), [["deny", true], ["ask", false]]);
});

test("a proposed deny refuses calls the manifest does not describe, with no card", WK_T, async () => {
    const w = wkGit();
    const r = await w.run([wkPropose("deny", '(c) => c.argv[0] === "git"', "No git"), wkExec(...NOT_DESCRIBED.map((a) => wkSh(...a)))]);
    assert.deepEqual(r.asks, []);
    assert.equal(wkOut(r.results[1]).length, 3);
    for (const o of wkOut(r.results[1])) assert.match(o.threw, /the policy "No git"/);
    assert.deepEqual(wkRan(w.host), []);
});

test("a hand-written allow answers calls the manifest does not describe, also beside a proposed one with the same rule", WK_T, async () => {
    const w = wkGit({ local: { ml_policies_global: [wkRec("hand", "global", "sh", "allow", '(c) => c.argv[0] === "git"', "Mine", "person")] } });
    const r = await w.run([GIT_ALLOW, wkWho(...NOT_DESCRIBED.map((a) => wkSh(...a)))]);
    assert.deepEqual(r.asks, []);
    assert.deepEqual(wkOut(r.results[1]), ['policy "Mine"', 'policy "Mine"', 'policy "Mine"']);
});

test("a proposed allow for a program with no manifest answers its calls", WK_T, async () => {
    const w = wkWorker();
    const r = await w.run([wkPropose("allow", '(c) => c.argv[0] === "mytool"', "Run mytool"), wkWho(wkSh("mytool", "--anything"))]);
    assert.deepEqual(r.asks, []);
    assert.deepEqual(wkOut(r.results[1]), ['policy "Run mytool"']);
});

test("the card of an allow for a program with a manifest says a call it does not describe still asks, as its second line; no other card does", () => {
    const LINE = "A call its program's manifest does not describe still asks.";
    const of = (when, effect) => cardOf(when, { effect }).split("\n");
    for (const when of ['(c) => c.argv[0] === "git"', '(c) => c.argv[0] === "git" && c.argv[1] === "log"', '(c) => c.argv[0] === "git" || c.argv[0] === "mytool"'])
        assert.equal(of(when, "allow").indexOf(LINE), 1, when);
    for (const effect of ["ask", "deny"]) assert.ok(!of('(c) => c.argv[0] === "git"', effect).includes(LINE), effect);
    assert.ok(!of('(c) => c.argv[0] === "mytool"', "allow").includes(LINE), "no manifest: the unannotated line speaks instead");
});

// --- upgrade ---

// The record shape main writes (origin/main: src/sw/sw-policies.ts `StoredPolicy`, `addGlobalPolicy`, `addRunPolicy`;
// keys `ml_policies_global`, `ml_policies_run`). A single-rule proposal stores no `proposal` key.
const wkRec = (id, scope, consumer, effect, source, label, origin) => ({ id, scope, consumer, effect, source, label, origin, created: 1760000000000 });

test("the store as main writes it (a global sh person policy, a run fetch proposed policy, an act policy) judges every call as before", WK_T, async () => {
    const globals = [
        wkRec("pol-old-g1", "global", "sh", "allow", '(c) => c.argv[0] === "mytool"', "mytool", "person"),
        wkRec("pol-old-g2", "global", "act", "deny", '(c) => c.action === "click" && c.element.name === "Delete"', "never Delete", "person"),
    ];
    const mine = [
        wkRec("pol-old-r1", "run", "fetch", "allow", '(c) => c.url === "https://data.example/x"', "Read x", "proposed"),
        wkRec("pol-old-r2", "run", "act", "allow", '(c) => c.action === "click" && c.element.name === "Go"', "Click Go", "proposed"),
    ];
    const names = { "#go": "Go", "#other": "Other", "#delete": "Delete" };
    const w = wkWorker({ fixedRun: true, local: { ml_policies_global: structuredClone(globals), ml_policies_run: { [WK_RUN]: structuredClone(mine) } }, element: (args) => ({ tag: "button", href: null, name: names[args.selector] ?? "" }) });
    const r = await w.run([
        wkExec(wkSh("mytool", "build"), wkSh("othertool")),
        { name: "fetch_url", args: { url: "https://data.example/x" } },
        { name: "fetch_url", args: { url: "https://data.example/y" } },
        { name: "click", args: { selector: "#go" } },
        { name: "click", args: { selector: "#other" } },
        { name: "click", args: { selector: "#delete" } },
    ]);
    const why = JSON.stringify(r.results).slice(0, 900);
    assert.equal(r.hash, WK_RUN, "control: the run is the one the stored policies name");
    assert.deepEqual(wkStarted(w.host), ["mytool build"], why);
    assert.deepEqual(r.asks.map((a) => a.kind), ["sh"], "only the program no policy names asks");
    assert.deepEqual(r.cards.filter((c) => c.tool === "fetch_url").map((c) => c.arguments.url), ["https://data.example/y"], why);
    assert.deepEqual(r.cards.filter((c) => c.tool === "click").map((c) => c.arguments.selector), ["#other"], why);
    assert.deepEqual(r.ran.filter((x) => x.name === "click").map((x) => x.args.selector), ["#go"], why);
    assert.ok(r.results[5].includes("never Delete"), `refused by the rule: ${r.results[5]}`);
    const view = await w.view();
    assert.deepEqual(view.global, globals, "no field added, none dropped");
    assert.deepEqual(view.runs, [{ hash: WK_RUN, policies: mine }]);
});

test("an sh proposed record, which adds no field, is kept by main's validList and judged by its source", WK_T, async () => {
    // validList and effectFits exactly as origin/main has them (src/sw/policy-valid.ts).
    const MAIN_CONSUMERS = new Set(["fetch", "sh", "act", "setting", "files", "page"]);
    const mainEffectFits = (consumer, effect) => (consumer === "files" ? effect === "hide" || effect === "show" : effect === "allow" || effect === "deny" || effect === "ask");
    const mainValidList = (v, scope) => (!Array.isArray(v) ? [] : v.filter((p) => !!p && typeof p === "object"
        && typeof p.id === "string" && typeof p.source === "string" && typeof p.label === "string"
        && mainEffectFits(p.consumer, p.effect) && MAIN_CONSUMERS.has(p.consumer) && p.scope === scope));

    const a = wkWorker({ fixedRun: true });
    await a.run([wkPropose("allow", WK_BUILD, "Build with mytool")]);
    const written = (await a.stored())[WK_RUN];
    assert.equal(written?.length, 1, "control: the proposal was stored");
    assert.deepEqual(Object.keys(written[0]).sort(), Object.keys(wkRec()).sort(), "main's fields and no other");
    assert.deepEqual(mainValidList(written, "run"), written);

    // A second worker reads what the first wrote.
    const b = wkWorker({ fixedRun: true, local: { ml_policies_run: { [WK_RUN]: written } } });
    const r = await b.run([wkExec(wkSh("mytool", "build"), wkSh("mytool", "deploy"))]);
    assert.deepEqual(wkStarted(b.host), ["mytool build"], JSON.stringify(r.results).slice(0, 600));
    assert.deepEqual(r.asks.map((x) => x.kind), ["sh"]);
    assert.deepEqual((await b.view()).runs, [{ hash: WK_RUN, policies: written }]);
});

/** A stored proposed allow over `mytool build` alone, which the lifter refuses: judged by its source, and on the policies page as code, marked not derived. */
async function storedUnderived(source) {
    assert.ok(!LIFT.liftPolicy(source, "sh").tree, "control: the lifter refuses this source");
    const record = wkRec("pol-old-sh", "run", "sh", "allow", source, "Build with mytool", "proposed");
    const w = wkWorker({ fixedRun: true, local: { ml_policies_run: { [WK_RUN]: [structuredClone(record)] } } });
    const r = await w.run([wkExec(wkSh("mytool", "build"), wkSh("mytool", "deploy"))]);
    assert.deepEqual(wkStarted(w.host), ["mytool build"], `judged by its source: ${JSON.stringify(r.results).slice(0, 600)}`);
    assert.deepEqual(r.asks.map((x) => x.kind), ["sh"]);

    // The policies page, drawing the worker's own answer.
    const view = await w.view();
    try {
        const page = await loadSidebarWorld();
        const send = page.window.chrome.runtime.sendMessage;
        page.window.chrome.runtime.sendMessage = (msg, cb) => (msg?.type === "POLICIES" ? cb?.({ data: view }) : send(msg, cb));
        await wkOpenSettings(page, "Permissions");
        await page.flush();
        const row = page.shadow.querySelector('[data-policy-id="pol-old-sh"]');
        assert.ok(row, "the record has a row");
        assert.equal(row.querySelector("pre.code code")?.textContent, source, "shown as code");
        assert.match(row.textContent, /not derived/i, "marked not derived");
        assert.ok(row.textContent.includes(CARD.SH_CARD.describedOnly), "the row says how far the allow reaches");
    } finally { closeSidebarWorlds(); }
}
test("a stored sh proposed record whose source the current lifter refuses is judged by its source and shown on the policies page as code, marked not derived", WK_T, () =>
    storedUnderived('(c) => c.argv.join(" ") === "mytool build"'));
test("upgrade: a stored sh proposed record that names the resource kind api is judged by its source and marked not derived", WK_T, () =>
    storedUnderived('(c) => c.argv[0] === "mytool" && (c.argv[1] === "build" || c.effects.writes.some((r) => r.kind === "api"))'));

test("upgrade: a run policy whose stored label ends in a cut is read as it was stored", WK_T, async () => {
    const url = `https://card.example/${"n".repeat(300)}`, label = `${`fetch ${url}`.slice(0, 199)}…`;
    const old = wkRec("r-old", "run", "fetch", "allow", `(c) => c.url === ${JSON.stringify(url)}`, label, "card");
    const w = wkWorker({ fixedRun: true, local: { ml_policies_run: { [WK_RUN]: [old] } } });
    const r = await w.run([{ name: "exec", args: { js: "JSON.stringify(ml.current.policies.map((p) => [p.effect, p.label]))" } }]);
    assert.ok(r.results[0].startsWith(JSON.stringify([["allow", label]])), r.results[0].slice(0, 300));
});

// --- a call a policy refuses leaves a sign, whatever the script does with the error ---

const { shEntries: wkEntries } = await import("../src/shell/sh-entries.ts");
const WK_DENY = { id: "d1", scope: "global", consumer: "sh", effect: "deny", source: '(c) => c.argv?.[0] === "mytool" || !!c.put', label: "No mytool", origin: "person", createdAt: 1 };
const wkPutCall = (path) => `ml.sh.put(${JSON.stringify(`@file:${wkFileId(WK_RUN, 1)}`)}, ${JSON.stringify(path)})`;
/** An exec that makes one call and says nothing of its error, or (`caught` false) lets it end the script. */
const wkQuiet = (call, caught = true) => ({ name: "exec", args: { js: caught ? `(async () => { try { await ${call}; } catch (e) {} return "fine"; })()` : `(async () => { await ${call}; return "fine"; })()` } });
const wkDenied = async (w) => (await w.runLog()).filter((e) => e.subsystem === "policy" && e.kind === "deny");
const wkLast = (r) => r.events.filter((e) => e.tool === "exec" && !e.pending).at(-1);

test("a deny on ml.sh.run or ml.sh.put leaves one log record and one line under the step, whether or not the script catches the error", WK_T, async () => {
    for (const [tool, call, argv] of [["ml.sh", wkSh("mytool", "x"), ["mytool", "x"]], ["ml.sh.put", wkPutCall("sub/.env"), ["ml.sh.put", `@file:${wkFileId(WK_RUN, 1)}`, "sub/.env"]]]) for (const caught of [true, false]) {
        const at = `${tool}, ${caught ? "caught" : "not caught"}`;
        const w = wkWorker({ host: wkPutHost(), fixedRun: true, files: [WK_PDF], local: { ml_policies_global: [WK_DENY] } });
        const r = await w.run([wkQuiet(call, caught)]);
        assert.ok(!w.host.calls.some((c) => c.call === "start" || c.call === "commit"), `${at}: control: nothing ran`);
        assert.equal(r.results[0].includes("No mytool"), !caught, `${at}: control: only an uncaught refusal is in the result`);
        const log = await wkDenied(w);
        assert.deepEqual(log.map((e) => e.detail), [{ policy: "d1", label: "No mytool", scope: "global", tool }], `${at}: the record names the policy and nothing the call held`);
        const st = wkLast(r);
        assert.equal(st.shCalls, undefined, `${at}: it is not among the calls that ran`);
        assert.deepEqual(st.shRefused.map(({ at: t, ...x }) => [typeof t, x]), [["number", { call: tool, argv, policy: "No mytool", id: "d1", scope: "global" }]], at);
        assert.deepEqual(wkEntries(st).map((e) => [e.verdict, e.said]), [["denied", 'refused by the policy "No mytool"']], at);
    }
});

test("a deny that lands after the person allowed the call and before it starts leaves a record, and the ask reads as refused", WK_T, async () => {
    for (const [tool, call] of [["ml.sh", wkSh("mytool", "x")], ["ml.sh.put", wkPutCall("inbox/old.pdf")]]) for (const caught of [true, false]) {
        const at = `${tool}, ${caught ? "caught" : "not caught"}`;
        const { id: _i, scope: _s, origin: _o, createdAt: _c, ...rule } = WK_DENY;
        // The rule is saved one step after the answer: before it, the waiting card would be answered by the rule itself.
        const w = wkWorker({ host: wkPutHost(), fixedRun: true, files: [WK_PDF], ask: () => { void (async () => { await null; await w.bg.send({ type: "POLICIES", payload: { op: "add", ...rule } }, WK_EXT); })(); return true; } });
        const r = await w.run([wkQuiet(call, caught)]);
        const st = wkLast(r);
        assert.deepEqual(st.asks.map((a) => [a.state, a.answeredBy, a.by]), [["allowed", undefined, undefined]], `${at}: control: the person's answer stood`);
        assert.ok(!w.host.calls.some((c) => c.call === "start" || c.call === "commit"), `${at}: control: nothing ran`);
        assert.deepEqual((await wkDenied(w)).map((e) => [e.detail.label, e.detail.tool]), [["No mytool", tool]], at);
        assert.deepEqual(st.shRefused.map((x) => [x.call, x.ask, x.scope]), [[tool, st.asks[0].id, "global"]], at);
        assert.equal(st.shRefused[0].id, (await wkDenied(w))[0].detail.policy, `${at}: the id is the policy's own`);
        assert.deepEqual(wkEntries(st).map((e) => [e.verdict, e.said]), [["denied", 'allowed, then refused by the policy "No mytool"']], at);
    }
});

test("a script that tries a refused call in a loop lists the first 50 and counts the rest, each with its log record", WK_T, async () => {
    const w = wkWorker({ local: { ml_policies_global: [WK_DENY] } });
    const r = await w.run([{ name: "exec", args: { js: `(async () => { for (let i = 0; i < 53; i++) { try { await ml.sh.run(["mytool", String(i)]); } catch (e) {} } return "fine"; })()` } }, wkQuiet(wkSh("mytool", "next"))]);
    const [first, next] = r.events.filter((e) => e.tool === "exec" && !e.pending);
    assert.deepEqual([first.shRefused.length, first.shRefused.at(-1).argv[1], first.shRefusedMore], [50, "49", 3]);
    assert.deepEqual([next.shRefused.length, next.shRefusedMore], [1, undefined], "a later step holds its own alone");
    assert.equal((await wkDenied(w)).length, 54);
});

test("a call allowed and then refused is listed past the bound of 50, and is not counted among the ones left out", WK_T, async () => {
    const { id: _i, scope: _s, origin: _o, createdAt: _c, ...rule } = WK_DENY;
    // The first rule leaves one call to the person; the second lands one step after their answer.
    const w = wkWorker({ local: { ml_policies_global: [{ ...WK_DENY, source: '(c) => c.argv?.[0] === "mytool" && c.argv[1] !== "last"' }] },
        ask: () => { void (async () => { await null; await w.bg.send({ type: "POLICIES", payload: { op: "add", ...rule } }, WK_EXT); })(); return true; } });
    const r = await w.run([{ name: "exec", args: { js: `(async () => { for (const a of [...Array(50).keys(), "last"]) { try { await ml.sh.run(["mytool", String(a)]); } catch (e) {} } return "fine"; })()` } }]);
    const st = wkLast(r);
    assert.deepEqual(st.asks.map((a) => a.state), ["allowed"], "control: one call was asked about, and allowed");
    assert.deepEqual([st.shRefused.length, st.shRefused.at(-1).argv[1], st.shRefused.at(-1).ask, st.shRefusedMore], [51, "last", st.asks[0].id, undefined]);
});

test("a policy's label is recorded masked: a registered value in it is in neither the stored record, the step's line nor ml.current.log", WK_T, async () => {
    // The second value holds a quote, which the label's one-line form rewrites: it is masked before that.
    for (const value of ["hunter2-correct-horse", 'hunter2"correct"horse']) {
        const w = wkWorker({ local: { ml_secret_registry: [{ name: "DB_PASS", value }], ml_policies_global: [{ ...WK_DENY, label: `No ${value} here` }] } });
        const r = await w.run([wkQuiet(wkSh("mytool", "x")), { name: "exec", args: { js: 'JSON.stringify(ml.current.log.filter((e) => e.kind === "deny")).split("").join("~")' } }]);
        const [rec, ...more] = await wkDenied(w);
        assert.equal(more.length, 0);
        assert.equal(rec.detail.label, "No [REDACTED:DB_PASS] here");
        assert.equal(r.events.find((e) => e.shRefused).shRefused[0].policy, "No [REDACTED:DB_PASS] here");
        // Spaced out by the script, so what it held is read here and not what the scrub of its answer made of it.
        const held = r.results[1].replaceAll("~", "");
        assert.ok(held.includes("No [REDACTED:DB_PASS] here"), `the script read the record: ${r.results[1].slice(0, 300)}`);
        assert.ok(!/hunter2|horse/.test(held) && !/hunter2|horse/.test(JSON.stringify(rec)), held);
    }
});

test("a call refused before the registered secrets are read records the held-back sentence in the label's place", async () => {
    const { addGlobalPolicy, removePolicy, policiesReady } = await import("../src/sw/sw-policies.ts");
    const { _coldRegistryForTest, _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
    const { runLog } = await import("../src/sw/sw-run-log.ts");
    const { takeShRefusals } = await import("../src/sw/sw-shell-call.ts");
    await policiesReady;
    const p = addGlobalPolicy({ consumer: "sh", effect: "deny", source: "(c) => !!c.put", label: "No hunter2-correct-horse here" });
    try {
        const put = callOf([], { program: { path: "", inRoot: false }, put: { exists: false, rel: "a.txt" } });
        const seen = async (setUp) => {
            const run = newRun();
            setUp();
            const v = await decidePut({ runId: run, seq: 2, signal: new AbortController().signal }, put, "@file:abc");
            assert.ok(v.refused, "control: the policy refused it");
            const log = (await runLog.forRun(run)).filter((e) => e.kind === "deny");
            const taken = takeShRefusals(run, 2);
            assert.equal(takeShRefusals(run, 2), undefined, "taken once: a later step with the same seq does not show it again");
            return [log.map((e) => e.detail.label), taken.calls.map((c) => c.policy)];
        };
        const sentence = "[held back: the registered secrets are not read yet]";
        assert.deepEqual(await seen(() => _coldRegistryForTest()), [[sentence], [sentence]]);
        assert.deepEqual(await seen(() => _setRegistryForTest([])), [["No hunter2-correct-horse here"], ["No hunter2-correct-horse here"]], "control: once read, the label stands");
    } finally { removePolicy(p.id); _setRegistryForTest([]); }
});

test("a registered value the label's cut would run through leaves no first part in the record or the step's line", async () => {
    const { addGlobalPolicy, removePolicy, policiesReady, speakable } = await import("../src/sw/sw-policies.ts");
    const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
    const { runLog } = await import("../src/sw/sw-run-log.ts");
    const { takeShRefusals } = await import("../src/sw/sw-shell-call.ts");
    await policiesReady;
    const value = "hunter2-correct-horse", label = `${"n".repeat(190)} ${value}`;
    assert.ok(speakable(label).includes("hunter2") && !speakable(label).includes(value), "control: the cut runs through the value");
    const p = addGlobalPolicy({ consumer: "sh", effect: "deny", source: "(c) => !!c.put", label });
    try {
        _setRegistryForTest([{ name: "DB_PASS", value }]);
        const run = newRun(), put = callOf([], { program: { path: "", inRoot: false }, put: { exists: false, rel: "a.txt" } });
        assert.ok((await decidePut({ runId: run, seq: 3, signal: new AbortController().signal }, put, "@file:abc")).refused, "control: the policy refused it");
        const [rec] = (await runLog.forRun(run)).filter((e) => e.kind === "deny");
        for (const said of [rec.detail.label, takeShRefusals(run, 3).calls[0].policy]) {
            assert.ok(said.startsWith("nnn") && said.length <= 200, said);
            assert.ok(!said.includes("hunt"), `no first part: ${said.slice(185)}`);
        }
    } finally { removePolicy(p.id); _setRegistryForTest([]); }
});
