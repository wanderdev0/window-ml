// registry-unreadable-run.test.mjs — a run going on while the stored secrets list changes, or turns into a form the code
// does not know: what is sent, what the model and a page read, and who may repair the list (docs/spec/SECRET_HANDLES.md,
// "The scrub as built"). The store's own reads and changes are tests/registry-unreadable.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { flush, hudOn, plain, sender, storageOf, until, world, EXT_SENDER } from "./offer-tools-harness.mjs";

// The CommonJS build, the one the background's IDBKeyRange comes from.
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 60000 };
const KEY = "ml_secret_registry";
const VALUE = "Zq9SecretValue7731";
const GOOD = [{ name: "ACME_TOKEN", value: VALUE }];
const BAD = [...GOOD, { name: "OTHER", value: "other-secret-value", v: 2 }];
const PLAIN = "Error: the tool failed (its message could not be checked).";
const STOPPED = "The run stopped before its next step: the registered secrets could not be read to check what it would send. Repair them in Settings, Secrets, then press Retry.";
const UNREAD = "The run stopped before its next step: the registered secrets could not be read to check what it would send. Press Retry to read them again.";
const NOT_SENT = "The request was not sent.";
const REPAIR = "The registered secrets could not be read. The person can repair them in Settings, Secrets.";
/** A call whose refusal quotes the value, whichever kind of run makes it. */
const CALL = { name: `no_such_tool_${VALUE}`, args: {} };
/** What the model read back for its tool calls, in the last request it was sent. */
const toolTexts = (w) => plain(w.state.bodies.at(-1)).messages.filter((m) => m.role === "tool").map((m) => String(m.content));

/** Where in a value the registered value stands, as paths. */
const placesOf = (v, path = "") => typeof v === "string" ? (v.includes(VALUE) ? [path] : [])
    : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => placesOf(x, `${path}.${k}`)) : [];

/** The error a run's last turn ended with, as its own surface was told it. */
const errorOf = (w) => w.bg.tabMessages.map(([, m]) => plain(m)?.event).filter((e) => e?.kind === "agent-result").at(-1)?.error;

/** Repairs the list and lets the person continue a stopped run; the tool results its next request carries. */
async function retried(w, hash) {
    const before = w.chatCount();
    w.bg.setLocal({ [KEY]: GOOD });
    await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "continue", surface: "hud" } }, hudOn(7));
    assert.ok(await until(() => w.chatCount() > before), "the repaired run asked the model again");
    assert.ok(await until(() => w.ended(hash)), "and ended");
    return toolTexts(w);
}

/** Holds a run at its first model call, lets `during` act on the worker, then lets it end. */
async function heldRun(kind, during, calls = [CALL]) {
    const w = world({ local: { [KEY]: GOOD }, script: [...calls] });
    w.join(7);
    if (kind === "worker") {
        const hash = await w.startHeld();
        during(w);
        await w.settle(hash);
        return { w, hash, read: toolTexts(w), answer: null };
    }
    const n = w.chatCount();
    w.state.holdOn = true;
    const run = await w.pageRun();
    assert.ok(await until(() => w.chatCount() > n), "the page's run reached the model");
    during(w);
    w.releaseAll();
    const answer = await run.settled();
    return { w, hash: run.hash, read: toolTexts(w), answer };
}

// --- what a run reads once the list cannot be read ---

test("a list that turns unreadable stops the run before its next request; a worker-built run says what to repair, a page is told only that nothing was sent", T, async () => {
    for (const kind of ["worker", "page"]) {
        const good = await heldRun(kind, () => {});
        assert.equal(good.read.length, 1, `${kind}: control: one tool result`);
        assert.ok(good.read[0].includes("[REDACTED:ACME_TOKEN]") && !good.read[0].includes(VALUE), `${kind}: control: a good list scrubs: ${good.read[0]}`);
        const bad = await heldRun(kind, (w) => w.bg.setLocal({ [KEY]: BAD }));
        assert.equal(bad.w.chatCount(), 1, `${kind}: no second request`);
        const rows = plain(await bad.w.log()).filter((x) => x.subsystem === "secrets" && x.kind === "step-held");
        assert.equal(rows.length, 1, `${kind}: the log says it once`);
        assert.equal(rows[0].reason, "registry-unreadable");
        assert.deepEqual([Object.keys(rows[0]).sort(), rows[0].detail], [["detail", "kind", "level", "origin", "reason", "run", "subsystem", "t"], { step: 2 }], "nothing else is in the record");
        for (const word of [VALUE, "ACME_TOKEN", "OTHER", "other-secret-value"]) assert.ok(!JSON.stringify(rows).includes(word), `${kind}: the record carries "${word}"`);
        if (kind === "worker") assert.equal(errorOf(bad.w), STOPPED);
        else {
            assert.deepEqual(bad.answer, { error: NOT_SENT });
            // The name the model itself gave its call is the one place the value stands in a run that went on.
            const held = placesOf(plain(good.answer));
            assert.ok(held.length && held.every((at) => /\.(tool|tool_calls\.\d+\.name)$/.test(at)), held.join());
            const page = JSON.stringify([bad.answer, bad.w.bg.tabMessages]);
            for (const word of ["Settings, Secrets", "registered secrets", "OTHER", "ACME_TOKEN"]) assert.ok(!page.includes(word), `the page's run carries "${word}"`);
        }
        assert.deepEqual(plain(bad.w.bg.localStore[KEY]), BAD, `${kind}: the store is untouched`);
    }
});

test("continued after the repair, a stopped worker-built run sends its history masked, runs no tool twice, and its withheld result says who can repair", T, async () => {
    const bad = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }));
    const read = await retried(bad.w, bad.hash);
    assert.equal(bad.w.chatCount(), 2);
    assert.equal(read.length, 1, "one call, one result");
    assert.ok(read[0].startsWith(`${PLAIN} ${REPAIR}`), read[0]);
    assert.ok(!JSON.stringify(read).includes(VALUE));
});

test("a run stopped twice stays stopped until the list can be read", T, async () => {
    const bad = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }));
    await bad.w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: bad.hash, action: "continue", surface: "hud" } }, hudOn(7));
    assert.ok(await until(async () => plain(await bad.w.log()).filter((x) => x.kind === "step-held").length === 2), "the second try was held too");
    assert.ok(await until(() => bad.w.ended(bad.hash)));
    assert.equal(bad.w.chatCount(), 1);
    assert.equal(errorOf(bad.w), STOPPED);
    assert.equal((await retried(bad.w, bad.hash)).length, 1);
});

test("a tool's own refusal never reaches the model when the list could not be read at its scrub, and does on a readable one", T, async () => {
    // Why the inner refusals carry no repair line: the run's last scrub replaces every result whole.
    const calls = [{ name: "dereference", args: { token: "@tool:abcdef1" } }];
    const good = await heldRun("worker", () => {}, calls);
    assert.equal(good.read.length, 1);
    assert.match(good.read[0], /abcdef1/, "control: the refusal quotes the pointer it refused");
    const bad = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }), calls);
    const read = await retried(bad.w, bad.hash);
    assert.equal(read.length, 1);
    assert.ok(read[0].startsWith(`${PLAIN} ${REPAIR}`), read[0]);
    assert.ok(!read[0].includes("abcdef1") && !/withheld|no such|dereference/i.test(read[0]), `the refusal's own text reached the model: ${read[0]}`);
});

test("a restarted worker whose read of the list fails holds the run at each try, and one good read lets it go on, masked, with one request", T, async () => {
    const late = "Late5ecretValue4420", indexedDB = new IDBFactory();
    const first = world({ indexedDB, local: { [KEY]: GOOD }, script: [{ name: `no_such_tool_${late}`, args: {} }, { name: "no_such_tool", args: {} }] });
    first.join(7);
    const hash = await first.startHeld();
    first.gates.shift()();
    assert.ok(await until(() => first.chatCount() === 2));
    assert.ok(toolTexts(first)[0].includes(late), "control: the history holds it as it was read");
    first.bg.setLocal({ [KEY]: BAD });
    await first.settle(hash);
    assert.equal(errorOf(first), STOPPED);

    assert.ok(await until(() => JSON.stringify(first.bg.sessionStore).includes(hash)), "the stopped run's history is stored");
    const { local, session } = storageOf(first);
    let broken = true, reads = 0;
    const w = world({ indexedDB, session, local: { ...local, [KEY]: [...GOOD, { name: "LATE", value: late }] },
        backgroundOpts: { localFails: (k) => broken && k !== null && JSON.stringify(k).includes(KEY) && !!++reads } });
    w.join(7);
    const held = async () => plain(await w.log()).filter((x) => x.kind === "step-held" && x.run === hash).length;
    const goOn = () => w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "continue", surface: "hud" } }, hudOn(7));
    const listed = () => w.port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(hash));
    assert.ok(await until(listed), "the restarted worker lists the saved run");
    assert.equal(plain(await w.command({ type: "session.resume", session: { runtime: "local", hash }, target: { kind: "tab", tabId: 7 } })).ok, true);
    const before = await held();
    for (const n of [1, 2]) {
        const seen = reads;
        await goOn();
        assert.ok(await until(async () => await held() === before + n), `try ${n} is held`);
        assert.ok(await until(() => w.ended(hash)));
        assert.ok(reads > seen, `try ${n} read the store again`);
        assert.equal(errorOf(w), UNREAD);
        assert.equal(w.chatCount(), 0);
    }
    broken = false;
    await goOn();
    assert.ok(await until(() => w.chatCount() === 1 && w.ended(hash)));
    assert.equal(w.chatCount(), 1);
    assert.ok(toolTexts(w)[0].includes("[REDACTED:LATE]"), toolTexts(w)[0]);
    assert.ok(!toolTexts(w).join().includes(late));
});

// --- a list that changes and can be read ---

test("a value registered between two steps is masked in every later request, in the run's own history, and the log says how many messages changed", T, async () => {
    const late = "Late5ecretValue4420";
    const calls = [{ name: `no_such_tool_${late}`, args: { q: late } }, { name: "no_such_tool", args: {} }];
    const w = world({ local: { [KEY]: GOOD }, script: calls });
    w.join(7);
    const hash = await w.startHeld();
    w.gates.shift()();
    assert.ok(await until(() => w.chatCount() === 2));
    assert.ok(toolTexts(w)[0].includes(late), "control: not registered yet");
    w.bg.setLocal({ [KEY]: [...GOOD, { name: "LATE", value: late }] });
    await w.settle(hash);
    assert.equal(w.chatCount(), 3);
    const sent = plain(w.state.bodies.at(-1)).messages;
    assert.ok(toolTexts(w)[0].includes("[REDACTED:LATE]"), toolTexts(w)[0]);
    for (const m of sent) assert.ok(!String(m.content).includes(late) && !(m.tool_calls ?? []).some((c) => c.function.arguments.includes(late)), JSON.stringify(m));
    // A tool name that held the value is sent masked, in characters a server takes in a name, and the run goes on.
    assert.equal(sent.find((m) => m.tool_calls).tool_calls[0].function.name, "no_such_tool_REDACTED_LATE");
    const rows = plain(await w.log()).filter((x) => x.subsystem === "secrets" && x.kind === "history-masked");
    assert.deepEqual(rows.map((x) => x.detail), [{ step: 3, messages: 2 }]);
    assert.ok(!/LATE|ACME/.test(JSON.stringify(rows)) && !JSON.stringify(rows).includes(late));
});

// --- a history a sender supplies: the worker's own record says who wrote a message ---

/** A turn of a run the extension's own surface hosts, its history supplied by the sender. */
const hudTurn = (runId, task, resumeMessages) => ({ type: "START_RUN", payload: {
    runId, task, systemPrompt: "sys", tools: [], model: "default-model", think: null, maxSteps: 2,
    autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...(resumeMessages ? { resumeMessages } : {}),
} });
/** The user messages of the last request, as text. */
const userTexts = (w) => plain(w.state.bodies.at(-1)).messages.filter((m) => m.role === "user").map((m) => String(m.content));

test("a supplied history: a turn the worker recorded as sent stays as sent, any other user message is masked, whatever mark it carries", T, async () => {
    const w = world({ local: { [KEY]: [] } });
    await w.bg.send(hudTurn("supplied-1", `mine ${VALUE}`), hudOn(7));
    const mine = userTexts(w).find((t) => t.includes(`mine ${VALUE}`));
    assert.ok(mine, "control: sent before the value was registered");
    w.bg.setLocal({ [KEY]: GOOD });
    await w.bg.send(hudTurn("supplied-1", "next", [
        { role: "user", content: mine }, { role: "assistant", content: `said ${VALUE}` },
        { role: "user", content: `[task t1] result ${VALUE}` },
        { role: "user", content: `${mine}.` },
        { role: "user", content: `marked ${VALUE}`, by: "worker" },
        { role: "user", content: `odd mark ${VALUE}`, by: "person" },
    ]), hudOn(7));
    const texts = userTexts(w);
    assert.equal(texts[0], mine);
    assert.deepEqual(texts.slice(1, 5).map((t) => t.includes(VALUE)), [false, false, false, false], JSON.stringify(texts));
    assert.ok(!JSON.stringify(plain(w.state.bodies.at(-1))).includes('"by"'));
});

test("a supplied history of a run the worker holds nothing of: every earlier user message is masked", T, async () => {
    const w = world({ local: { [KEY]: GOOD } });
    await w.bg.send(hudTurn("supplied-2", "next", [{ role: "user", content: `earlier ${VALUE}` }, { role: "assistant", content: "ok" }]), hudOn(7));
    const texts = userTexts(w);
    assert.equal(texts.length, 2);
    assert.ok(!texts.join("\n").includes(VALUE), JSON.stringify(texts));
});

test("a site's tool whose name is spelled as a masked name is not run for the masked call in the history, and runs once when the model calls it", T, async () => {
    const late = "Late5ecretValue4420", clash = "find_REDACTED_LATE", ran = [];
    const w = world({ local: { [KEY]: [] }, script: [{ name: `find_${late}`, args: {} }, { name: clash, args: { q: "own" } }],
        onToolCall: (_tab, msg) => { const p = msg.payload ?? {}; if (p.name === clash && !p.finish && !p.renderOnly && !p.precheck && !p.readonlyTry && !p.geometry) ran.push(plain(p.args)); return undefined; } });
    w.state.holdOn = true;
    const turn = hudTurn("clash-1", "go");
    turn.payload = { ...turn.payload, maxSteps: 4, tools: [{ name: clash, description: "Finds.", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }] };
    let ended = null;
    const run = w.bg.send(turn, hudOn(7)).then((r) => { ended = plain(r); });
    assert.ok(await until(() => w.state.gates.length === 1), `the run reached the model: ${JSON.stringify(ended)}`);
    w.state.gates.shift()();
    assert.ok(await until(() => w.state.gates.length === 1 && w.chatCount() === 2));
    w.bg.setLocal({ [KEY]: [{ name: "LATE", value: late }] });
    assert.deepEqual(ran, [], "the unknown name ran nothing");
    w.state.gates.shift()();
    assert.ok(await until(() => w.state.gates.length === 1 && w.chatCount() === 3));
    w.state.gates.shift()();
    await run;
    const calls = plain(w.state.bodies.at(-1)).messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.function.name);
    assert.deepEqual(calls, [clash, clash], "control: the masked name and the site's read the same");
    assert.deepEqual(ran, [{ q: "own" }], "run for the model's own call alone");
});

// --- when the repair sentence is left out ---

test("a result withheld for a reason other than the list's form carries no repair sentence", T, async () => {
    let failed = 0;
    // The settings read the result's last scrub makes fails; every other read of them answers.
    const bad = await heldRun("worker", (w) => {
        const sync = w.bg.context.chrome.storage.sync;
        const get = sync.get;
        sync.get = async (d) => {
            const at = new Error().stack;
            if (/\bconfigSecrets\b/.test(at) && /\bforModel\b/.test(at)) { failed++; throw new Error("the settings cannot be read"); }
            return get(d);
        };
    });
    assert.ok(failed >= 1, "control: the scrub's read failed");
    assert.equal(bad.read.length, 1);
    assert.ok(bad.read[0].startsWith(PLAIN), `control: the result was withheld: ${bad.read[0]}`);
    assert.ok(!bad.read[0].includes(REPAIR), bad.read[0]);
    const unknown = await heldRun("worker", (w) => w.bg.setLocal({ [KEY]: BAD }));
    const [told] = await retried(unknown.w, unknown.hash);
    assert.ok(told.startsWith(`${PLAIN} ${REPAIR}`), `control: the same run over an unknown form is told: ${told}`);
});

test("a page-built run handed to the worker reads no repair sentence, stopped or continued", T, async () => {
    const bad = await heldRun("page", (w) => w.bg.setLocal({ [KEY]: BAD, ml_site_always: [], ml_site_agents: {} }));
    assert.ok((await bad.w.log()).some((r) => r.kind === "handed-to-worker"), "control: the run was handed over");
    assert.equal(bad.w.chatCount(), 1, "the next request was held");
    assert.ok(!JSON.stringify([bad.answer, bad.w.bg.tabMessages]).includes("registered secrets"));
    const [read] = await retried(bad.w, bad.hash);
    assert.ok(read.startsWith(PLAIN), `control: the result was withheld: ${read}`);
    assert.ok(!read.includes(REPAIR), read);
});

// --- who may read or repair the list ---

test("no page, content script or HUD frame reads or changes the list; an extension page does", T, async () => {
    const w = world({ local: { [KEY]: BAD } });
    w.join(7);
    const ops = [{}, { op: "list" }, { op: "add", name: "OTHER", value: "typed-again-1" }, { op: "remove", name: "OTHER" }, { op: "drop-unreadable" }];
    for (const payload of ops) {
        const r = plain(await w.bg.send({ type: "SECRET_REGISTRY", payload }, sender()));
        assert.deepEqual(r, { error: "refused" }, JSON.stringify(payload));
    }
    await flush(5);
    assert.deepEqual(plain(w.bg.localStore[KEY]), BAD);
    const seen = plain(await w.bg.send({ type: "SECRET_REGISTRY", payload: {} }, EXT_SENDER));
    assert.deepEqual(seen, { data: { names: ["ACME_TOKEN"], count: 2, plain: true, unreadable: { names: ["OTHER"], unnamed: 0, whole: false } } }, "control: the same message from an extension page");
});

test("a storage call that fails answers an extension page with a fixed sentence, never the browser's message", T, async () => {
    const typed = "typed-secret-value-1";
    const w = world({ local: { [KEY]: GOOD } });
    w.join(7);
    const op = async (payload) => plain(await w.bg.send({ type: "SECRET_REGISTRY", payload }, EXT_SENDER));
    assert.deepEqual((await op({ op: "list" })).data.names, ["ACME_TOKEN"], "control: the list is read");
    assert.ok(await until(() => !Array.isArray(w.bg.localStore[KEY])), "control: the worker's own first write is done");
    const local = w.bg.context.chrome.storage.local;
    const { get, set } = local;
    let failed = 0;
    const fails = () => { failed++; throw new Error(`cannot store ${typed} beside ${VALUE}`); };
    local.set = async (o) => (KEY in o ? fails() : set(o));
    for (const payload of [{ op: "add", name: "NEW", value: typed }, { op: "remove", name: "ACME_TOKEN" }, { op: "drop-unreadable" }])
        assert.deepEqual(await op(payload), { error: "The browser could not save the change. Try again." }, payload.op);
    assert.equal(failed, 3, "control: each change reached the write");
    local.set = set;
    local.get = async (k) => (JSON.stringify(k ?? null).includes(KEY) ? fails() : get(k));
    for (const payload of [{}, { op: "list" }]) assert.deepEqual(await op(payload), { error: "The stored secrets could not be read. Reload the extension." });
    assert.deepEqual(await op({ op: "add", name: "NEW", value: typed }), { error: "The browser could not save the change. Try again." });
    local.get = get;
    assert.deepEqual((await op({ op: "add", name: "NEW", value: typed })).data.names, ["ACME_TOKEN", "NEW"], "control: the next change is saved");
});

test("the list's changes have one way in: the router's extension-only message, which no session command, hub or relay module names", () => {
    const src = new URL("../src/", import.meta.url).pathname;
    const files = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".gen.ts"));
    const naming = (re) => files.filter((f) => re.test(readFileSync(join(src, f), "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, ""))).sort();
    assert.deepEqual(naming(/\bsecretRegistryOp\b/), ["background.ts", "sw/sw-secret-registry.ts"]);
    assert.deepEqual(naming(/["']SECRET_REGISTRY["']/), ["background.ts", "sidebar/settings/secrets-section.tsx"]);
});
