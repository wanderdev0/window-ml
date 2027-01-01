// view-compile-readonly.test.mjs — `ml.view.compile` in the read-only dialect: what a survey gets from it, that it equals the approved exec's answer and record, and the adversarial, halting and failure probes the dialect's rule asks for (docs/dev/readonly-exec.md, "ml.view.compile in the worker's survey").

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { runOn, SITE_URL } from "./isolated-harness.mjs";
import { evalReadonly, NotInDialect, Denied, NeedsPage } from "../src/readonly-exec.ts";
import { ResourceStop, STEP_BUDGET, VIEW_SURVEY_CALLS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_COMPILE_STEPS } from "../src/readonly-exec/limits.ts";
import { viewCallArgs } from "../src/view/view-call.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";
import { ISO_ASK_MAX, ISO_REFUSED } from "../src/sw/iso-channel.ts";
import { boundSize, compileView, heldValues, refuseLongValue, viewTooLong } from "../src/sw/sw-view-compile.ts";
import { TokenStore } from "../src/pointers/token-pipe.ts";
import { UI_OUT_CAP } from "../src/contract/contract-chat.ts";

const H = "@tool:a1b2c3d", TPL = "({ data }) => <Text>{data.a}</Text>";

/** An `ml` whose `view` records what reached the host; a refusal reaches it as its key, as the real host's does. */
function host(size = 10) {
    const calls = [];
    return { calls, ml: { view: {
        compile: async (c) => { calls.push(c); if ("refused" in c) throw new Error("told"); return { view: "@view:1234567", handle: c.args[1], requires: "{ a }", draws: "text" }; },
        size: () => size, refusals: ISO_REFUSED, notAwaited: ISO_REFUSED.viewAwait, mint: () => { calls.push("mint"); },
    }, range: (n) => Array.from({ length: n }, (_, i) => i) } };
}
const run = (js, h = host(), opts = { realm: "worker" }) => evalReadonly(js, null, h.ml, undefined, opts);
const asks = (e) => (e instanceof NotInDialect || e instanceof Denied) && !(e instanceof NeedsPage);

// --- what a survey reads with it ---

test("every calling form an approved exec takes reaches the host as the same strings", async () => {
    const t = JSON.stringify(TPL), plain = { args: [TPL, H] }, named = { args: [TPL, H, "n"] };
    for (const [js, want] of [
        [`ml.view.compile(${t}, "${H}")`, plain], [`ml.view.compile(${t}, ["${H}"])`, plain], [`ml.view.compile(${t}, { token: "${H}" })`, plain],
        [`ml.view.compile(${t}, "${H}", { name: "n" })`, named], [`ml.view.compile({ template: ${t}, tokens: ["${H}"], name: "n" })`, named],
        [`ml.view.compile({ template: ${t}, token: "${H}" })`, plain], [`ml.view.compile({ template: ${t}, data: "${H}" })`, plain],
        [`ml.view["compile"](${t}, "${H}")`, plain], [`ml.view.compile(${t}, "${H}", { name: 7 })`, { args: [TPL, H, "7"] }],
        [`ml.view.compile(${t}, "${H}", { name: {} })`, { args: [TPL, H, false] }], [`ml.view.compile(${t}, { rows: [1] })`, { args: [TPL, null] }],
    ]) {
        const h = host();
        assert.equal((await run(`const r = await ${js}; return r.view`, h)).value, "@view:1234567", js);
        assert.deepEqual(h.calls, [want], js);
    }
});

test("several at once each reach the host, and an alias of ml or of ml.view is the same member", async () => {
    const h = host();
    assert.equal((await run(`return (await Promise.all(["a", "b"].map(x => ml.view.compile("t", x)))).length`, h)).value, 2);
    await run(`const m = ml; const v = m.view; return await v.compile("t", "c")`, h);
    await run(`const { view } = ml; return await view.compile("t", "d")`, h);
    assert.deepEqual(h.calls.map((c) => c.args[1]), ["a", "b", "c", "d"]);
});

test("a refused form throws the approved route's sentence, catchable, and the host is told which refusal it was", async () => {
    for (const [args, key] of [[`x => x, "${H}"`, "viewTemplate"], [`"t", ["${H}", "${H}"]`, "viewOneHandle"], [`"t", []`, "viewOneHandle"]]) {
        const h = host();
        const { value } = await run(`try { await ml.view.compile(${args}) } catch (e) { return [e.name, e.message] }`, h);
        assert.deepEqual([...value], ["TypeError", ISO_REFUSED[key]], args);
        assert.deepEqual(h.calls, [{ refused: key }], args);
    }
});

test("one nobody awaited prints that it was not awaited, as in an approved exec", async () => {
    assert.equal(JSON.stringify((await run(`const v = ml.view.compile("t", "${H}"); return { v }`)).value), JSON.stringify({ v: ISO_REFUSED.viewAwait }));
});

test("one nobody awaited is written inside the script too, and only its own answer is let through", async () => {
    const got = await run(`const v = ml.view.compile("t", "${H}"); return [JSON.stringify(v), JSON.stringify([v])]`);
    assert.equal(JSON.stringify(got.value), JSON.stringify([JSON.stringify(ISO_REFUSED.viewAwait), JSON.stringify([ISO_REFUSED.viewAwait])]));
    await assert.rejects(run(`const v = ml.view.compile("t", "${H}"); return { v, toJSON: () => 1 }`), /its own toJSON/);
});

// --- one reader of the calling forms for both routes ---

test("the reader of the calling forms uses nothing outside itself: its source runs alone in a bare world and answers the same", () => {
    const alone = vm.runInContext(`(${viewCallArgs.toString()})`, vm.createContext({}));
    const forms = [[TPL, H], [TPL, [H]], [TPL, [H, H]], [TPL, []], [TPL, { token: H }], [TPL, H, { name: "x" }], [{ template: TPL, tokens: [H], name: 4 }], [{ template: 1 }], [null, H], [() => 1, H], [TPL, [[1]]], [TPL, null, null], [TPL]];
    for (const f of forms) assert.equal(JSON.stringify(alone(...f)), JSON.stringify(viewCallArgs(...f)), JSON.stringify(f));
});

test("no accessor of an argument is run, and an inherited field is no field", () => {
    let ran = 0;
    const get = { enumerable: true, get() { ran++; return H; } };
    assert.deepEqual(viewCallArgs("t", Object.defineProperty({}, "token", get)), { args: ["t", null] });
    assert.deepEqual(viewCallArgs("t", Object.defineProperty(["x"], "0", get)), { args: ["t", null] });
    assert.deepEqual(viewCallArgs("t", H, Object.defineProperty({}, "name", get)), { args: ["t", H, false] });
    assert.deepEqual(viewCallArgs(Object.defineProperty({ tokens: H }, "template", get)), { refused: "viewTemplate" });
    assert.deepEqual(viewCallArgs("t", Object.create({ token: H })), { args: ["t", null] });
    assert.equal(ran, 0);
    assert.equal(Object.defineProperty({}, "token", get).token, H);
    assert.equal(ran, 1, "control: the accessor counts when it is read");
});

// --- what a hostile script does not get from it ---

test("the member is not replaced, extended, detached, called indirectly or walked past, and the host is never reached", async () => {
    for (const js of [
        `ml.view.compile = () => 1`, `ml.view.x = 1`, `ml.view = {}`, `delete ml.view.compile`, `Object.assign(ml.view, { compile: 1 })`,
        `const f = ml.view.compile; return await f("t", "a")`, `const { compile } = ml.view; return await compile("t", "a")`,
        `const { view: { compile } } = ml; return await compile("t", "a")`, `return await ml.view.compile.call(null, "t", "a")`,
        `return await ml.view.compile.apply(null, ["t", "a"])`, `return ml.view.compile.bind(null)("t", "a")`, `return ["t"].map(ml.view.compile)`,
        `return ml.view.constructor`, `return ml.view.compile.constructor("return 1")()`, `return ml.view.__proto__`,
        `const o = { ...ml.view }; return await o.compile("t", "a")`, `return await ml.view.mint()`, `return await ml.view["mi" + "nt"]("t")`,
    ]) {
        const h = host();
        await assert.rejects(run(js, h), asks, js);
        assert.deepEqual(h.calls, [], js);
    }
});

test("the member read as a value is inert, and only compile is there", async () => {
    const h = host();
    assert.equal(JSON.stringify((await run(`return [ml.view.compile]`, h)).value), "[null]", "the inert reference");
    assert.throws((await run(`return ml.view.compile`, h)).value, asks, "which refuses when anything calls it");
    assert.deepEqual([...(await run(`return Object.keys(ml.view)`, h)).value], ["compile"], "nothing else of the host's object");
    assert.equal((await run(`return ml.view.mint`, h)).value, undefined);
    assert.deepEqual(h.calls, []);
});

test("the page's realm has no ml.view even when its ml carries one, and a worker without it defers", async () => {
    const h = host();
    await assert.rejects(run(`return await ml.view.compile("t", "a")`, h, { realm: "page" }));
    assert.deepEqual(h.calls, []);
    await assert.rejects(run(`return await ml.view.compile("t", "a")`, { ml: { range: h.ml.range } }), NeedsPage);
});

test("the answer is not the script's to write", async () => {
    await assert.rejects(run(`const r = await ml.view.compile("t", "a"); r.view = "@view:0000000"; return r`), asks);
});

// --- halting: counted before the host is reached ---

test("a survey makes as many calls as an approved exec may ask, refused ones counted, and one more puts the script to the person", async () => {
    assert.equal(VIEW_SURVEY_CALLS, ISO_ASK_MAX);
    const h = host();
    await run(`for (const i of ml.range(${VIEW_SURVEY_CALLS})) await ml.view.compile("t", "a"); return 1`, h);
    assert.equal(h.calls.length, VIEW_SURVEY_CALLS);
    for (const arg of [`"t"`, `1`]) {
        const g = host();
        await assert.rejects(run(`for (const i of ml.range(1000)) { try { await ml.view.compile(${arg}, "a") } catch (e) {} } return 1`, g), asks);
        assert.equal(g.calls.length, VIEW_SURVEY_CALLS, arg);
    }
});

test("each call is charged by its template and by the value it binds before the host is reached, and a loop of them stops at the budget", async () => {
    const most = (chars, size) => Math.floor(STEP_BUDGET / (VIEW_COMPILE_STEPS + Math.min(chars, VIEW_MAX_CHARS) * VIEW_STEPS_PER_TEMPLATE_CHAR + Math.ceil(size / 64)));
    // The longest template, a longer one (refused unparsed, so charged as the longest), and the largest table's text.
    for (const [chars, size] of [[VIEW_MAX_CHARS, 0], [VIEW_MAX_CHARS * 4, 0], [10, 8_000_000]]) {
        const h = host(size), n = most(chars, size);
        assert.ok(n >= 5 && n < VIEW_SURVEY_CALLS, `a bound the count does not reach first: ${n}`);
        await assert.rejects(run(`const t = "x".repeat(${chars}); for (const i of ml.range(1000)) { try { await ml.view.compile(t, "a") } catch (e) {} } return 1`, h), ResourceStop);
        assert.ok(h.calls.length <= n && h.calls.length >= n - 1, `${h.calls.length} of ${n}`);
    }
});

test("the value's size is known without reading it: a stored whole counts as the longest a view binds, what the run does not hold as nothing", () => {
    const P = { t: 0, step: 1, tool: "fetch_url" };
    const of = (p) => boundSize(H, { pointer: () => p, readStored: () => assert.fail("read"), forms: () => assert.fail("read") });
    assert.equal(of({ ...P, kind: "json", out: "x".repeat(5), full: "x".repeat(50) }), 50);
    assert.equal(of({ ...P, kind: "json", out: "x", value: "k" }), UI_OUT_CAP);
    assert.equal(of({ ...P, kind: "table", out: "", table: { columns: ["a", "b"], rows: Array.from({ length: 5000 }, () => ["12345", 1]) } }), 200 * (6 + 8), "the rows a view binds");
    assert.equal(of({ ...P, kind: "text", out: "x".repeat(50) }), 0);
    assert.equal(of(null), 0);
    assert.equal(boundSize("orders", { pointer: () => assert.fail("asked") }), 0);
});

test("a stored whole that is certainly too long is refused on its byte count, unread, in the sentence one read whole gets", async () => {
    refuseLongValue(3 * UI_OUT_CAP);
    assert.throws(() => refuseLongValue(3 * UI_OUT_CAP + 1));
    const store = new TokenStore();
    const answer = async (readStored) => compileView(TPL, H, { runHash: "r", seq: 1, n: 0 }, { ...heldValues(store, readStored, async () => []), pointer: () => ({ id: "a1b2c3d", tool: "fetch_url", kind: "json", out: "[", value: "k", t: 0, step: 1 }) });
    const unread = await answer(async () => { refuseLongValue(3 * UI_OUT_CAP + 1); return assert.fail("read"); });
    const read = await answer(async () => JSON.stringify("x".repeat(UI_OUT_CAP)));
    assert.equal(unread.errors[0].text, viewTooLong(H));
    assert.deepEqual(unread, read);
});

// --- a whole run: the same answer and the same record on both routes, and no card ---

const HT = { timeout: 60000 }, DATA = "https://data.example/d.json";
/** A whole run on `path` ("readonly": the survey; "userScripts": the approved exec) that fetches `{ a, items }` and then runs
 *  `scripts`: the exec steps' events, their cards, the results and the routing records. */
async function over(path, scripts, opts = {}) {
    const cards = [], steps = new Map(), { onApproval, ...rest } = opts;
    const r = await runOn(path, scripts.map((s) => (id) => s(`@tool:${id}`)), {
        fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: JSON.stringify({ a: "x", items: [{ n: "one" }, { n: "two" }] }) }, types: { [DATA]: "application/json" },
        onApproval: (ev) => { if (ev.tool !== "exec") return true; cards.push(ev); return onApproval ? onApproval(ev) : true; },
        onStep: (_bg, ev) => { if (ev.tool === "exec" && ev.result !== undefined) steps.set(ev.seq, ev); }, ...rest,
    });
    return { ...r, cards, steps: [...steps.values()].sort((a, b) => a.seq - b.seq), via: r.log.map((x) => [x.kind, x.reason]) };
}
/** The ids in a record are the run's own, so two runs compare with each id written as its place of first use. */
const sameIds = (v) => { const seen = []; return JSON.parse(JSON.stringify(v ?? null).replace(/@(tool|view):[0-9a-f]{7}/g, (id) => { if (!seen.includes(id)) seen.push(id); return `#${seen.indexOf(id)}`; })); };
const valueIn = (text) => text.replace(/^value: /, "").split("\n\n(")[0];
const q = JSON.stringify;

test("HOST: each script gets the same answer and the same step record from the survey as from an approved exec, and the survey raises no card", HT, async () => {
    const LIST = "({ data }) => <Stack>{data.items.map(i => <Text>{i.n}</Text>)}</Stack>", BAD = "({ data }) => <Text>{data.missing}</Text>";
    const scripts = [
        (h) => `return await ml.view.compile(${q(TPL)}, "${h}");`,
        (h) => `return await ml.view.compile(${q(LIST)}, ["${h}"], { name: "Hotel List" });`,
        (h) => `return await ml.view.compile({ template: ${q(LIST)}, tokens: ["${h}"], name: "again" });`,
        (h) => `const r = await Promise.all([ml.view.compile(${q(TPL)}, "${h}"), ml.view.compile(${q(BAD)}, "${h}"), ml.view.compile(${q(LIST)}, "${h}", { name: "two" })]); return r;`,
        (h) => `return await ml.view.compile(({ data }) => <Text>{data.a}</Text>, "${h}", { name: "bare" });`,
        (h) => `const made = await ml.view.compile(({ data }) => <Text>{data.a}</Text>, "${h}"); await ml.view.compile(${q(BAD)}, "${h}"); return made.view;`,
        () => `return await ml.view.compile(${q(TPL)}, "@tool:0000000");`,
        (h) => `await ml.view.compile(${q(BAD)}, "${h}"); return "made it";`,
        (h) => `ml.view.compile(${q(TPL)}, "${h}", { name: "unwaited" }); return "made it";`,
        (h) => `ml.view.compile(${q(TPL)}, ["${h}", "${h}"]); return "made it";`,
    ];
    const [free, approved] = await Promise.all([over("readonly", scripts), over("userScripts", scripts)]);
    assert.equal(free.cards.length, 0, "no card");
    assert.equal(approved.cards.length, scripts.length, "control: the approved route asks for each");
    assert.deepEqual(free.via.filter(([k]) => k === "readonly-worker").length, scripts.length);
    assert.equal(free.steps.length, scripts.length);
    scripts.forEach((s, i) => {
        const at = s("@tool:id").slice(0, 90), notes = (r) => r.results[i].split("\n").filter((l) => /^\((An|\d+) ml\.view|^\(ml\.view/.test(l));
        assert.deepEqual(sameIds(free.steps[i].views), sameIds(approved.steps[i].views), at);
        assert.equal(q(sameIds(valueIn(free.results[i]))), q(sameIds(valueIn(approved.results[i]))), at);
        assert.deepEqual(notes(free), notes(approved), at);
    });
    assert.equal(q(free.steps.map((s) => (s.views ?? []).map((v) => [v.n, v.name ?? ""]))), q([[[0, ""]], [[0, "hotel-list"]], [[0, "again"]], [[0, ""], [2, "two"]], [[0, "bare"]], [[0, ""]], [], [], [[0, "unwaited"]], []]));
});

test("HOST: a script that compiles and then leaves the dialect records nothing until it is approved, and then exactly one view", HT, async () => {
    const leaves = (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}", { name: "once" }); document.title = "x"; return r.view;`;
    const no = await over("readonly", [leaves], { onApproval: () => false });
    assert.equal(no.cards.length, 1);
    assert.ok(no.steps.every((s) => !s.views), "declined: no record, so no name and no id to embed");
    const only = await over("readonly", [(h) => leaves(h).replace('document.title = "x"; ', "")]);
    assert.equal(only.cards.length, 0);
    assert.equal(q(only.steps.map((s) => s.views?.map((v) => v.name))), q([["once"]]), "control: the same script without the write leaves one");
});

test("HOST: a survey that compiles keeps its names, its view and its note, and the next exec reads what the compile answered", HT, async () => {
    const BAD = "({ data }) => <Text>{data.missing}</Text>";
    const r = await over("readonly", [
        (h) => `const made = await ml.view.compile(${q(TPL)}, "${h}", { name: "kept" }); await ml.view.compile(${q(BAD)}, "${h}"); return made.view;`,
        () => "made.view",
        () => "delete made; return 1;",
        () => "made.view",
    ]);
    assert.deepEqual(r.cards.map((c) => c.arguments?.js), ["made.view"], "only the read of the deleted name asks");
    assert.equal(q(r.steps.map((s) => s.views?.map((v) => v.name) ?? null)), q([["kept"], null, null, null]));
    const id = r.steps[0].views[0].view;
    assert.match(id, /^@view:/);
    assert.ok(valueIn(r.results[0]).startsWith(id), r.results[0]);
    assert.match(r.results[0], /An ml\.view\.compile call in this exec did not compile/);
    assert.ok(valueIn(r.results[1]).startsWith(id), r.results[1]);
    assert.match(r.results[3], /^Error: /, "control: a deleted name is gone");
});

test("HOST: a script a budget stopped leaves no view, though calls before the stop compiled", HT, async () => {
    const r = await over("readonly", [(h) => `const t = ${q(TPL)}.padEnd(${VIEW_MAX_CHARS}, " "); for (const i of ml.range(100)) await ml.view.compile(t, "${h}"); return 1;`]);
    assert.equal(r.cards.length, 0);
    assert.match(r.results[0], /^Error: /);
    assert.deepEqual(r.steps.map((s) => s.views), [undefined]);
});

test("HOST: a script that reads the page too, and any script with the setting off, is put to the person", HT, async () => {
    const steps = [];
    // Either order: a page read met first compiles nothing, and one met after a compile that worked drops what it made.
    for (const js of [(h) => `const n = document.title; return await ml.view.compile(${q(TPL)}, "${h}");`,
        (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}"); return [r.view, document.title];`]) {
        const page = await over("readonly", [js], { onApproval: () => false });
        assert.equal(page.cards.length, 1);
        steps.push(...page.steps);
    }
    const off = await over("userScripts", [(h) => `return await ml.view.compile(${q(TPL)}, "${h}");`], { onApproval: () => false });
    assert.equal(off.cards.length, 1);
    assert.ok([...steps, ...off.steps].every((s) => !s.views));
});

test("HOST: a run privacy mode covers compiles nothing, on either route", HT, async () => {
    const salt = "a".repeat(64), hash = (url) => createHash("sha256").update(`${salt}\n${url}`).digest("hex");
    const js = (h) => `return (await ml.view.compile(${q(TPL)}, "${h}")).view;`;
    for (const path of ["readonly", "userScripts"]) for (const [held, compiles] of [[SITE_URL, false], ["https://other.example/x", true]]) {
        const privacyMode = { all: false, tabs: [77], urls: { 77: hash(held) }, pending: [] };
        const r = await over(path, [js], { between: async (_i, { bg }) => { await bg.setLocal({ privacyModeSalt: salt, privacyMode }); } });
        assert.equal(r.steps[0].views?.length ?? 0, compiles ? 1 : 0, `${path}, ${held}: ${r.results[0]}`);
        if (!compiles) assert.match(r.results[0], /Privacy mode is on: the person has paused your access/, path);
    }
});

/** Runs `body` with every whole read of a stored value noted by its size, `onRead` called as each has been read. */
async function noting(body, onRead) {
    const sizes = [], text = Blob.prototype.text;
    Blob.prototype.text = async function () { sizes.push(this.size); const t = await text.call(this); onRead?.(); return t; };
    try { return { r: await body(sizes), sizes }; } finally { Blob.prototype.text = text; }
}

test("HOST: a stored whole past three bytes a character is refused unread, on either route, and a shorter one is read", HT, async () => {
    const js = (h) => `try { return (await ml.view.compile(${q(TPL)}, "${h}")).errors[0].text; } catch (e) { return e.message; }`;
    for (const path of ["readonly", "userScripts"]) for (const chars of [2 * UI_OUT_CAP, 4 * UI_OUT_CAP]) {
        const { r, sizes } = await noting((seen) => over(path, [js], { bodies: { [DATA]: q({ a: "x".repeat(chars) }) }, between: async () => { seen.length = 0; } }));
        assert.match(r.results[0], /is longer than a view draws/, path);
        assert.equal(sizes.filter((n) => n > chars).length, chars > 3 * UI_OUT_CAP ? 0 : 1, `${path}, ${chars}: ${sizes}`);
    }
});

test("HOST: a survey that answers in the moment a Stop lands leaves no view", HT, async () => {
    const js = (h) => `ml.view.compile(${q(TPL)}, "${h}"); return 1;`;
    for (const stop of [true, false]) {
        let bg, armed = false, stopped = false;
        const events = [];
        await noting(() => over("readonly", [js], {
            bodies: { [DATA]: q({ a: "x".repeat(UI_OUT_CAP - 100) }) }, ticks: 400, between: async () => { armed = true; }, onEvent: (e) => events.push(e),
            // The loop gives up a stopped call one timer late: held back here, so the survey always answers first.
            onBg: (b) => { bg = b; const later = b.context.setTimeout; b.context.setTimeout = (f, ms, ...a) => later(f, stopped && !ms ? 100 : ms, ...a); },
        }), () => { if (armed && stop && !stopped) { stopped = true; void bg.context.__mlCancelAllRunsForTest(); } });
        const [end] = events.filter((e) => e.tool === "exec" && !e.pending);
        assert.deepEqual([stopped, end.result, end.stoppedMidCall, end.views?.length], [stop, "1", undefined, stop ? undefined : 1]);
    }
});
