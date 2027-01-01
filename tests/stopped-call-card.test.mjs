// stopped-call-card.test.mjs — a call that was stopped puts up no approval card, and an answer sent to it keeps nothing:
// each gated tool, at each wait of its card's preparation (sw-run-host.ts, `approve`). The gates themselves:
// stopped-call-gates.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { wireRun, SITE, APPROVED_RUN_ID } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { builtinTools } from "../src/tools/tool-registry.ts";
import { onDebug, forgetSessionReduced } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";
import { hasPendingGate } from "../src/sidebar/card/card-state.ts";
import { approvalAlert, approvalCounts } from "../src/chat/reminders.ts";
import { stopAtWait, quietStores, eachWait, lateYes, sleep } from "./stop-at-waits.mjs";

const T = { timeout: 120000 };
const OTHER = "https://other.example/a";
const REFUSED = { ok: false, stdout: "", notInDialect: "not in dialect: a call (line 1)" };
const MANIFEST = { program: "mytool", version: { range: "*", args: [], pattern: "" }, command: { effects: ["read"], paths: "operands", flags: {} } };
const CALLS = {
    click: { name: "click", args: { selector: "#a" } },
    type: { name: "type", args: { selector: "#a", text: "x" } },
    "a Python cell": { card: "python-in", name: "python_exec", args: { code: "print(1)" } },
    "an exec that fetches": { card: "code", name: "exec", args: { js: `document.title = "x"; await ml.fetch("${OTHER}")` } },
    "an exec that names a world": { card: "code", name: "exec", args: { js: 'document.title = "x"', world: "page" } },
    navigate: { name: "navigate", args: { url: "https://other.example/" } },
    fetch_url: { name: "fetch_url", args: { url: OTHER } },
    "a fetch_url as the person": { name: "fetch_url", args: { url: OTHER, credentials: true } },
    "a fetch_url an ask policy cannot judge": { name: "fetch_url", args: { url: OTHER }, policy: { label: "mine", consumer: "fetch", effect: "ask", source: "(c) => c.nope === 1", origin: "person", id: "p1", scope: "global", created: 1 } },
    propose_policy: { card: "code", name: "propose_policy", args: { effect: "allow", when: '(c) => c.host === "other.example" && !c.credentials', label: "Read other.example" } },
    change_setting: { card: "setting", name: "change_setting", args: { key: "theme", value: "dark" } },
    propose_files_rule: { card: "files-rule", name: "propose_files_rule", args: { effect: "show", pattern: "/files/agent/.env.local", reason: "the task needs it" } },
    propose_manifest: { card: "code", name: "propose_manifest", args: { manifest: MANIFEST, scope: "global" } },
    python_install: { card: "packages", name: "python_install", args: { name: "jedi" } },
    "a python_install the lock lacks": { card: "packages", name: "python_install", args: { name: "tabulate" } },
};

/** The In a page draws for a call the worker draws none for. */
const PAGE_CARDS = { action: { type: "action", verb: "Click" }, "python-in": { type: "python-in", mode: "script", code: "print(1)" } };

/** The render kinds that are a result or a stage of one, never the In of a gated call. */
const RESULTS = ["image", "table", "keyval", "elements", "locate", "python-out", "exec-out", "look"];

// The core's lock file, which the worker reads from its own origin for an install; absent in a clone with no core.
const LOCK = ["pyodide-core/pyodide-lock.json", "dist/pyodide/pyodide-lock.json"].map((f) => path.join(import.meta.dirname, "..", f)).find((f) => fs.existsSync(f));
const NO_LOCK = LOCK && fs.existsSync(path.join(import.meta.dirname, "../pyodide-wheels")) ? false : "no Pyodide core or wheels here (npm run fetch-pyodide)";

/** What pypi.org answers: a wheel the lock lacks that needs a second one, so a check makes two requests. */
const INDEX = Object.fromEntries([["tabulate", ["wcwidth9"]], ["wcwidth9", null]].map(([name, requires_dist]) => {
    const filename = `${name}-1.0-py3-none-any.whl`, file = { filename, size: 10, digests: { sha256: "a".repeat(64) }, url: `https://files.pythonhosted.org/packages/ab/cd/${filename}`, yanked: false };
    return [`https://pypi.org/pypi/${name}/json`, JSON.stringify({ info: { name, version: "1.0", requires_python: null, requires_dist }, urls: [file], releases: { "1.0": [file] } })];
}));

/** Serve the lock file from the worker's own origin, which the harness refuses, and the package index. */
function serveLock(bg) {
    const real = bg.context.fetch, text = fs.readFileSync(LOCK, "utf8");
    bg.context.fetch = async (url, ...rest) => INDEX[url] ? new Response(INDEX[url], { headers: { "content-type": "application/json" } }) : String(url).endsWith("/pyodide/pyodide-lock.json")
        ? { ok: true, status: 200, url: String(url), headers: { get: () => "application/json" }, text: async () => text, json: async () => JSON.parse(text) } : real(url, ...rest);
}

/** What a yes to an install carries: the rows its card showed, made in the worker's realm as a message's are. */
const rowsShown = (bg, card) => card.files ? { files: vm.runInContext("JSON.parse", bg.context)(card.files) } : {};

const ORIGIN = "https://site.example";
const SITE_START = { runId: APPROVED_RUN_ID, tabId: SITE.id, origin: ORIGIN, scope: "agent", budget: 8, pageTurns: { allowed: 4, used: 0 }, bound: { budget: 8, gated: [], tools: {} }, ts: Date.now() };
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } };

/** How many approval notifications the chat page makes of the session rows it was sent, with nobody looking at it. */
function noticesOf(messages) {
    let rows = new Map(), n = 0;
    for (const m of messages) {
        const next = new Map(rows);
        JSON.stringify(m, (_, v) => { if (v && typeof v === "object" && typeof v.pendingApprovals === "number") next.set(v.hash, v); return v; });
        if (approvalAlert(approvalCounts(rows), approvalCounts(next), false)) n++;
        rows = next;
    }
    return n;
}

/** Whether the corner card asks for an answer at any point of the events the page was sent, by the sidebar's own reducer. */
function cornerAsks(events) {
    const hashes = new Set(events.map((e) => e.session?.hash).filter(Boolean));
    const clear = () => { for (const h of hashes) { forgetSessionReduced(h); sessionMap.delete(h); } };
    clear();
    for (const h of hashes) onDebug({ kind: "agent", id: h, ts: 1, session: { hash: h, turn: 0 }, task: "x", model: "m", maxSteps: 5, config: {} });
    const asked = events.filter((e) => { onDebug(e); return [...hashes].some((h) => sessionMap.has(h) && hasPendingGate(sessionMap.get(h))); }).length;
    clear();
    return asked;
}

/** What each surface shows as waiting: the DevTools panel, the chat page's session row and its notification, the external approver's list. */
function surfaces(bg) {
    const panel = bg.connect("ml-devtools"), chat = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    panel.send({ type: "ml-devtools-init", tabId: SITE.id });
    chat.send({ type: "sessions" });
    return () => ({
        panel: panel.messages.filter((m) => /"awaitingApproval":true/.test(JSON.stringify(m))).length,
        chat: chat.messages.filter((m) => /"pendingApprovals":[1-9]|"awaitingApproval":true/.test(JSON.stringify(m))).length,
        notices: noticesOf(chat.messages),
        gates: bg.context.__mlRunStateForTest().pendingApprovals,
    });
}

/** One run of `call`, stopped at its `nth` wait after the model's reply (0: never), then answered yes as `card` was. `site`: a page started the run. */
async function stoppedAt(call, nth, card, site = false) {
    const w = stopAtWait(nth);
    let worker, shown, end = false, ran = 0;
    const host = fakeNativeHost({ landlockAbi: null });
    const run = wireRun(async () => { ran++; }, {
        onNative: w.native(host.onNative), configExtra: { shellEnabled: true, shellRoots: ["/w/proj"] },
        local: { ...(site ? SITE_LISTS : { ml_site_always: [ORIGIN] }), ...(call.policy ? { ml_policies_global: [call.policy] } : {}) }, ...(site ? { approveRun: { ...SITE_START } } : {}), calls: [{ name: call.name, args: call.args }], insideAnswer: async () => REFUSED, holdGates: () => true,
        beforeModel: async (n, bg) => { if (!worker) { worker = bg; shown = surfaces(bg); if (call.name === "python_install") serveLock(bg); w.on(bg); w.arm(); } },
        pageAnswer: async ({ payload: q }) => { if (!q?.renderOnly && !q?.precheck && !q?.readonlyTry && !q?.finish) ran++; return q?.renderOnly ? { renderIn: PAGE_CARDS[call.card ?? "action"] } : q?.precheck || q?.readonlyTry ? {} : { result: "" }; },
        stopped: () => end,
    });
    for (let i = 0; i < 400 && !(w.seen.cards.length || w.seen.stopped); i++) await sleep(5);
    const live = () => worker.context.__mlRunStateForTest().controllers.length;
    for (let i = 0; i < 1000 && w.seen.stopped && live(); i++) await sleep(5);
    assert.ok(!w.seen.stopped || !live(), "the stopped run ended");
    await quietStores(worker);
    const to = card ?? w.seen.cards[0], id = w.seen.cards[0]?.id ?? (await runIdOf(worker));   // read first: reading the run log saves it
    const { gates: open, ...surf } = { ...shown(), corner: cornerAsks(w.seen.events) }, held = await heldSetting(worker, id), logged = await cardRecords(worker, w.seen.stoppedAt);
    const before = await quietStores(worker), sent = worker.calls.length, hadRun = ran;
    if (to) lateYes(worker, { ...to, id }, rowsShown(worker, to));
    await sleep(20);
    const after = await quietStores(worker);
    const out = { ...w.seen, held, logged, open, shown: surf, kept: after !== before, ran: ran - hadRun, sent: worker.calls.length - sent };
    end = true;
    await worker.context.__mlCancelAllRunsForTest();
    await run;
    return out;
}

/** The stopped run's id, from the run log: no card of it names one. */
async function runIdOf(bg) {
    const id = (await bg.context.__mlRunLog.all()).at(-1)?.run;
    assert.ok(id, "the run log names the stopped run");
    return id;
}

/** Whether the run holds a setting change for its write, as the Run state panel reads it. */
async function heldSetting(bg, run) {
    const { data } = await bg.send({ type: "DUMP_RUN_STATE", payload: { run } }, { url: "chrome-extension://test/chat.html" });
    return data.entries.some((e) => e.id === "run.setting-judged");
}

/** The kinds of the run-log records a card's preparation made more than 2 ms after `since`; of all of them with no `since`. */
async function cardRecords(bg, since = 0) {
    return (await bg.context.__mlRunLog.all()).filter((r) => r.t > since + 2 && (/^pkg-/.test(r.kind) || r.kind === "broken-policy")).map((r) => r.kind);
}

// --- a step's own card, at each wait of its preparation ---

test("every gated tool of the registry has a call here", () => {
    const gated = builtinTools().filter((t) => t.gated).map((t) => t.name).sort();
    assert.ok(gated.length > 0);
    assert.deepEqual(gated.filter((n) => !Object.values(CALLS).some((c) => c.name === n)), []);
});

test("every render kind in the contract is the card of a call here or a result", () => {
    // Read off the whole file, so a kind declared outside the union's own lines counts too.
    const kinds = [...new Set(fs.readFileSync(path.join(import.meta.dirname, "../src/contract/contract-render.ts"), "utf8").match(/(?<=\btype: ")[a-z-]+(?=")/g))];
    // A new kind of card needs a call above whose card it is, so its waits are taken in turn too.
    assert.deepEqual(kinds.sort(), [...new Set([...RESULTS, ...Object.values(CALLS).map((c) => c.card ?? "action")])].sort());
});

for (const site of [false, true]) for (const [what, call] of Object.entries(CALLS)) test(`${what}${site ? ", in a run a page started" : ""}: a call that was stopped puts up no approval card on any surface, and a yes sent to it keeps nothing, at each wait of its preparation`, { ...T, skip: call.name === "python_install" && NO_LOCK }, async () => {
    const control = await stoppedAt(call, 0, undefined, site);
    assert.equal(control.cards.length, 1, "control: with no Stop the card is drawn");
    assert.equal(control.open, 1, "control: and its gate waits");
    assert.ok(control.shown.panel && control.shown.chat && control.shown.corner, `control: the panel, the chat page and the corner card show it waiting ${JSON.stringify(control.shown)}`);
    assert.equal(control.shown.notices, 1, "control: and one notification is made for it");
    assert.equal(control.cards[0].card, call.card ?? "action", "control: the kind of its card");
    assert.ok(control.kept || control.ran || control.sent, "control: and a yes to it is acted on");
    assert.ok(control.waits >= 1, "control: its preparation waits");
    if (call.name === "change_setting") assert.ok(control.held, "control: the change on the card is held");
    if (call.name === "python_install") assert.ok(control.logged.includes("pkg-card"), "control: the check is in the run log");
    if (call.args.name === "tabulate") assert.equal(control.logged.filter((k) => k === "pkg-index").length, 2, "control: with both its requests to the index");
    if (call.policy) assert.ok(control.logged.includes("broken-policy"), "control: the policy is in the run log");
    const all = await eachWait(control.waits, (nth) => stoppedAt(call, nth, control.cards[0], site));
    // guards: a call that was stopped puts up no approval card. A call that was stopped writes nothing after its stop.
    assert.deepEqual(all.map((r, i) => ({ wait: i + 1, at: r.at, stopped: r.stopped, late: r.cards.filter((c) => c.late).length, ...r.shown, open: r.open, held: r.held, logged: r.logged.length, drawn: r.drawn, asked: r.asked, kept: r.kept, ran: r.ran, sent: r.sent }))
        .filter((r) => !r.stopped || r.late || r.panel || r.chat || r.notices || r.corner || r.open || r.held || r.logged || r.drawn || r.asked || r.kept || r.ran || r.sent), []);
});

test("a guarded setting's card closed by the stop of every run is not kept as declined", async () => {
    for (const stop of [false, true]) {
        const w = stopAtWait(0);
        let worker, end = false;
        const run = wireRun(async () => {}, { local: { ml_site_always: [ORIGIN] }, calls: [{ name: "change_setting", args: { key: "functionSurface", value: true } }], holdGates: () => true,
            beforeModel: async (n, bg) => { if (!worker) { worker = bg; w.on(bg); w.arm(); } }, pageAnswer: async () => ({ result: "" }), stopped: () => end });
        for (let i = 0; i < 400 && !w.seen.cards.length; i++) await sleep(5);
        const [card] = w.seen.cards;
        assert.ok(card, "the card is drawn");
        if (stop) void worker.send({ type: "CANCEL_ALL_RUNS" }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
        else lateYes(worker, card, { decision: false, persist: false });
        await sleep(20);
        await quietStores(worker);
        const kept = JSON.stringify(await worker.context.chrome.storage.session.get(null));
        // guards: an answer to a call that was stopped keeps nothing.
        assert.equal(/"ml_[a-z_]*declined[a-z_]*":\{[^}]*functionSurface/.test(kept), !stop, stop ? "stopped" : "control: the person's no is kept");
        end = true;
        await worker.context.__mlCancelAllRunsForTest();
        await run;
    }
});
