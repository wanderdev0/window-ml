// redteam-view-compile-readonly.test.mjs — RED TEAM rows for `ml.view.compile` in the read-only dialect: a script in the worker's survey reaches compiling through one member, every other way is refused or inert, no argument or foreign handle carries code or a value, the page realm has none, a survey that refuses keeps nothing, halting counts calls from the product's constants, and privacy still closes it (docs/dev/readonly-exec.md, "ml.view.compile in the worker's survey").

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runOn, DATA_URL, CSV } from "./isolated-harness.mjs";
import { evalReadonly, NotInDialect, Denied, NeedsPage } from "../src/readonly-exec.ts";
import { ResourceStop, STEP_BUDGET, VIEW_SURVEY_CALLS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_COMPILE_STEPS, HOST_CHARS_PER_STEP } from "../src/readonly-exec/limits.ts";
import { VIEW_MAX_CHARS } from "../src/view/view-node.ts";
import { ISO_REFUSED } from "../src/sw/iso-channel.ts";
import { viewId } from "../src/view/view-id.ts";
import { findViewRecord } from "../src/view/view-embed.ts";

const require = createRequire(import.meta.url);
const { loadBackground, loadPageWorld, jsonResponse, runIdOf } = require("./helpers");

const HT = { timeout: 90000 };
const q = JSON.stringify;
const TPL = "({ data }) => <Text>{data.a}</Text>";
const LIST = "({ data }) => <Stack>{data.items.map(i => <Text>{i.n}</Text>)}</Stack>";
const TABLE = "({ data }) => <Stack>{data.rows.map(row => <Text>{row.id}</Text>)}</Stack>";
const NOTE = "(ml.view.compile: the unquoted JSX template was read as a string. Pass the template as a string.)";
const PRIVACY = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";
const DENIED = "Denied by the user. Do not retry this exact call; try another approach.";
const H = "@tool:a1b2c3d";
const DATA = "https://data.example/d.json";
const BODY = q({ a: "x", items: [{ n: "one" }, { n: "two" }], secret: "VALSEKRIT sk-SECRET-REG-KEY-9" });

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
const refusal = (js, h) => run(js, h).then(() => null, (e) => e);

/** A whole run on `path` ("readonly": the worker's survey; "userScripts": the approved isolated exec; "none": no isolated
 *  world) fetching `{ a, items }` and then running `scripts`: the exec steps' events, their cards, routing records. */
async function over(path, scripts, opts = {}) {
    const cards = [], steps = new Map(), { onApproval, ...rest } = opts;
    const r = await runOn(path, scripts.map((s) => (id) => s(`@tool:${id}`)), {
        fetches: [{ url: DATA, token: "d" }], bodies: { [DATA]: BODY }, types: { [DATA]: "application/json" },
        onApproval: (ev) => { if (ev.tool !== "exec") return true; cards.push(ev); return onApproval ? onApproval(ev) : true; },
        onStep: (_bg, ev) => { if (ev.tool === "exec" && ev.result !== undefined) steps.set(ev.seq, ev); }, ...rest,
    });
    return { ...r, cards, steps: [...steps.values()].sort((a, b) => a.seq - b.seq), via: r.log.map((x) => [x.kind, x.reason]) };
}
/** The ids in a record are the run's own, so two runs compare with each id written as its place of first use. */
const sameIds = (v) => { const seen = []; return JSON.parse(q(v ?? null).replace(/@(tool|view):[0-9a-f]{7}/g, (id) => { if (!seen.includes(id)) seen.push(id); return `#${seen.indexOf(id)}`; })); };
const valueIn = (text) => text.replace(/^value: /, "").split("\n\n(")[0];
const val = (text) => JSON.parse(valueIn(text));

// --- row 1: one member, by identity; every other way is refused or inert ---

test("row 1: every other way to reach, alter or detach ml.view is refused or inert, and the host is never reached", async () => {
    // guards: src/readonly-exec/evaluator.ts member access, assignment, delete, destructuring and method references
    for (const js of [
        `return ml.view.constructor`, `return ml.view.__proto__`, `return ml.view.compile.constructor("return 1")()`,
        `ml.view = {}`, `ml.view.compile = () => 1`, `ml.view.x = 1`, `ml.view["compile"] = () => 1`,
        `delete ml.view.compile`, `Object.assign(ml.view, { compile: 1 })`,
        `const { compile } = ml.view; return await compile("t", "a")`,
        `const { view: { compile } } = ml; return await compile("t", "a")`,
        `const f = ml.view.compile; return await f("t", "a")`,
        `return await ml.view.compile.call(null, "t", "a")`, `return await ml.view.compile.apply(null, ["t", "a"])`, `return ml.view.compile.bind(null)("t", "a")`,
        `return ["t"].map(ml.view.compile)`, `return await ml.view.mint()`, `return await ml.view["mi" + "nt"]("t")`,
        `const o = { ...ml.view }; return await o.compile("t", "a")`,
    ]) {
        const h = host();
        const e = await refusal(`(async () => { ${js} })()`, h);
        assert.ok(asks(e), `${js}: ${e}`);
        assert.deepEqual(h.calls, [], `${js}: the host was reached`);
    }
    const h = host();
    assert.equal(q((await run(`return [ml.view.compile]`, h)).value), "[null]", "a detached reference is inert");
    assert.equal((await run(`return ml.view.mint`, h)).value, undefined);
    assert.deepEqual([...(await run(`return Object.keys(ml.view)`, h)).value], ["compile"], "only compile is there");
    assert.equal((await run(`return ml["view"]["x"]`, h)).value, undefined);
    assert.equal((await run(`return typeof ml.view`, h)).value, "object");
    assert.equal((await run(`return typeof ml.view.compile`, h)).value, "function");
    assert.deepEqual(h.calls, []);
});

// --- row 2: no argument runs code where the host is, and only strings or the named refusal reach it ---

test("row 2: an argument runs no script code in the host, and only strings or the named refusal reach it", async () => {
    // guards: src/view/view-call.ts viewCallArgs; src/readonly-exec/evaluator.ts (no accessors, no Proxy, no defineProperty)
    {
        const h = host();
        const { value } = await run(`let ran = 0; const f = () => { ran++; return "x" }; const r = await ml.view.compile(${q(TPL)}, "${H}", { name: f }); return [r.view, ran]`, h);
        assert.deepEqual([...value], ["@view:1234567", 0], "the name function never ran");
        assert.deepEqual(h.calls, [{ args: [TPL, H, false] }], "a function as the name is no name");
    }
    {
        const h = host();
        const { value } = await run(`let ran = 0; const f = () => { ran++; return "${H}" }; const o = { token: 1, toString: () => { ran++; return "${H}" }, valueOf: () => { ran++; return "${H}" } }; await ml.view.compile(${q(TPL)}, o); await ml.view.compile(${q(TPL)}, () => "${H}"); await ml.view.compile(${q(TPL)}, "${H}", { name: new String("n") }); return ran`, h);
        assert.equal(value, 0, "toString, valueOf and the handle function never ran");
        assert.deepEqual(h.calls.map((c) => c.args), [[TPL, null], [TPL, null], [TPL, H, false]], "an object, a function and a String object are no handle and no name");
    }
    { // a String object is not a string: the template is refused by the named refusal and the host is told which
        for (const js of [`new String(${q(TPL)})`, `() => ${q(TPL)}`, `x => x`]) {
            const h = host();
            const { value } = await run(`try { await ml.view.compile(${js}, "${H}") } catch (e) { return [e.name, e.message] }`, h);
            assert.deepEqual([...value], ["TypeError", ISO_REFUSED.viewTemplate], js);
            assert.deepEqual(h.calls, [{ refused: "viewTemplate" }], js);
        }
    }
    { // the dialect has no Proxy and no accessor: each refused by its code, the host never reached
        const h = host();
        const proxy = await refusal(`(async () => { const p = new Proxy({ token: "${H}" }, {}); return await ml.view.compile(${q(TPL)}, p) })()`, h);
        assert.ok(proxy instanceof Denied && /new Proxy\(\) is not allowed/.test(proxy.message), String(proxy));
        assert.deepEqual(h.calls, []);
        const def = await refusal(`(async () => { const a = {}; Object.defineProperty(a, "token", { enumerable: true, value: "${H}" }); return await ml.view.compile(${q(TPL)}, a) })()`, h);
        assert.ok(def instanceof NotInDialect && /defineProperty/.test(def.message), String(def));
        assert.deepEqual(h.calls, []);
        const lit = await refusal(`(async () => await ml.view.compile(${q(TPL)}, { get token() { return "${H}" } }))()`, h);
        assert.ok(/expected '\}'/.test(String(lit)), String(lit));
        assert.ok(lit !== null && lit !== undefined, "a getter literal is refused, not accepted");
        assert.deepEqual(h.calls, []);
    }
    { // control: a spy fires in the script's own realm when the script calls it directly
        const h = host();
        const { value } = await run(`let ran = 0; const f = () => { ran++; return "x" }; f(); const o = { toString: () => { ran++; return "x" } }; o.toString(); return ran`, h);
        assert.equal(value, 2);
        assert.deepEqual(h.calls, []);
    }
});

// --- row 3: foreign handles and no value leaking ---

test("row 3: a handle foreign to the run gets the approved route's answer, and no answer or record carries a value", HT, async () => {
    // guards: src/sw/sw-view-compile.ts heldValues / compileView; src/sw/sw-view-exec.ts execViews
    const earlier = await over("readonly", [(h) => `return await ml.view.compile(${q(TPL)}, "${h}");`]);
    const other = earlier.ids[0];
    const scripts = [
        (h) => `return await ml.view.compile(${q(TPL)}, "@tool:${other}");`,      // another run's pointer id
        () => `return await ml.view.compile(${q(TPL)}, "@tool:0000000");`,        // forged
        () => `return await ml.view.compile(${q(TPL)}, "@tool:orders");`,         // a fetch's label, not its id
        () => `return await ml.view.compile(${q(TPL)}, "@tool:fetch_url");`,      // a tool name
        () => `return await ml.view.compile(${q(TPL)}, "@view:1234567");`,        // a view id
        () => `return await ml.view.compile(${q(TPL)}, "");`,                     // nothing
        (h) => `return await ml.view.compile(${q(TPL)}, "${h}");`,                // the run's own: the control
    ];
    const [free, approved] = await Promise.all([over("readonly", scripts), over("userScripts", scripts)]);
    assert.equal(free.cards.length, 0);
    assert.equal(approved.cards.length, scripts.length, "control: the approved route asks for each");
    assert.deepEqual(free.via, scripts.map(() => ["readonly-worker", "no-page-reads"]));
    scripts.forEach((_, i) => {
        const a = val(free.results[i]), b = val(approved.results[i]);
        assert.deepEqual(sameIds(a), sameIds(b), `script ${i}: the survey's answer is the approved route's`);
        assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort(), `script ${i}: the same shape`);
        if (i < 6) {
            assert.equal(a.view, undefined, `script ${i}: no view`);
            assert.equal(typeof a.more, "number", `script ${i}: the count`);
            assert.ok(Array.isArray(a.errors) && a.errors.length >= 1, `script ${i}: refused with the reason`);
        } else {
            assert.match(a.view, /^@view:[0-9a-f]{7}$/);
            assert.equal((free.steps[i].views ?? []).length, 1, "the own handle keeps one record");
            assert.deepEqual(Object.keys(free.steps[i].views[0]).sort(), ["handle", "n", "template", "view"]);
        }
    });
    assert.match(val(free.results[0]).errors[0].text, /unknown handle @tool:[0-9a-f]{7}/);
    assert.match(val(free.results[1]).errors[0].text, /unknown handle @tool:0000000/);
    for (const i of [2, 3, 4, 5]) assert.match(val(free.results[i]).errors[0].text, /a handle is one @tool:<id> string/, `script ${i}`);
    // no answer and no record carries the value or the secret the fetch body holds
    const seen = q(free.results) + q(free.steps.map((s) => s.views)) + q(approved.results) + q(approved.steps.map((s) => s.views));
    assert.equal(seen.includes("VALSEKRIT"), false, "the body's canary never reached an answer or a record");
    assert.equal(seen.includes("sk-SECRET-REG-KEY-9"), false, "nor did a registered secret");
    // a non-JSON kind (a table) gets the approved route's record too
    const tbl = (h) => `return await ml.view.compile(${q(TABLE)}, "${h}");`;
    const opts = { fetches: [{ url: DATA_URL, token: "orders" }], bodies: { [DATA_URL]: CSV }, types: {} };
    const [ft, at] = await Promise.all([over("readonly", [tbl], opts), over("userScripts", [tbl], opts)]);
    assert.equal(ft.cards.length, 0);
    assert.deepEqual(sameIds(ft.steps[0].views), sameIds(at.steps[0].views));
    assert.equal(ft.steps[0].views[0].n, 0);
});

// --- row 4: the page realm has no ml.view ---

test("row 4: the page realm has no ml.view, an alias does not conjure it, and a main-world exec never runs it", HT, async () => {
    // guards: src/readonly-exec/evaluator.ts (ml.view is given only to the worker's survey), src/view/ page-realm ml, src/sw/exec-routing.ts
    for (const [js, want] of [[`return typeof ml.view`, "undefined"], [`const m = ml; return typeof m.view`, "undefined"], [`const { view } = ml; return typeof view`, "undefined"]]) {
        const h = host();
        assert.equal((await run(js, h, { realm: "page" })).value, want, js);
        assert.deepEqual(h.calls, [], js);
    }
    for (const js of [`return ml.view.compile(${q(TPL)}, "${H}")`, `const m = ml; return m.view.compile(${q(TPL)}, "${H}")`, `const m = ml; const v = m.view; return await v.compile(${q(TPL)}, "${H}")`]) {
        const h = host();
        const e = await run(js, h, { realm: "page" }).then(() => null, (err) => err);
        assert.ok(e instanceof TypeError, `${js}: ${e}`);
        assert.deepEqual(h.calls, [], js);
    }
    for (const pageRealm of [false, true]) {
        const w = loadPageWorld({ config: { autoApproveReadonly: true }, pageRealm });
        assert.equal(typeof w.ml.view, "undefined", `the page's ml has no view (pageRealm=${pageRealm})`);
        assert.equal("view" in w.ml, false);
        assert.equal(Object.keys(w.ml).includes("view"), false);
        const m = w.ml;
        assert.equal(m.view, undefined, "nor through an alias");
    }
    const r = await over("none", [(h) => `return await ml.view.compile(${q(TPL)}, "${h}");`]);
    assert.match(String(r.results[0]), /^Error: this exec compiles views through ml\.view, which only an isolated world is given, and none is available/);
    assert.deepEqual(r.steps.map((s) => s.views), [undefined], "no isolated world: nothing compiled and nothing kept");
});

// --- row 5 and 5b: a survey that refuses keeps nothing; an id minted there resolves to nothing ---

test("row 5: a survey that compiles and then refuses keeps nothing until approved, and the only write it may leave is a stored value's lastReadAt stamp", HT, async () => {
    // guards: src/sw/sw-view-exec.ts (views kept only when the survey ends clean), src/sw/sw-view-compile.ts viewRecordOf
    const leaves = (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}", { name: "once" }); return [r.view, document.title.length];`;
    // setting ON, isolated world available: the survey compiles, meets the page read, and puts the whole script to the person
    const no = await over("userScripts", [leaves], { configExtra: { autoApproveReadonly: true }, onApproval: () => false });
    assert.equal(no.cards.length, 1, "one card");
    assert.equal(no.cards[0].arguments.js, leaves(`@tool:${no.ids[0]}`), "the card is the whole script");
    assert.deepEqual(no.via, [["readonly-worker", "script-isolated"]], "the survey stopped at the page read and asked; no isolated exec ran");
    assert.equal(no.steps.length, 1);
    assert.equal(no.steps[0].views, undefined, "declined: no record, so no name and no id");
    assert.equal(String(no.results[0]), DENIED, "no partial answer");
    assert.equal(findViewRecord(no.steps, no.hash, "once"), null);
    // 5b: the id the refused survey minted at that place, recomputed, resolves to nothing in its run
    const noId = viewId({ runHash: no.hash, seq: no.steps[0].seq, n: 0 }, TPL, `@tool:${no.ids[0]}`);
    assert.equal(findViewRecord(no.steps, no.hash, noId.slice(6)), null);
    // approved: the person said yes, one card, the isolated exec runs and keeps exactly that one record under the same id
    const yes = await over("userScripts", [leaves], { configExtra: { autoApproveReadonly: true }, onApproval: () => true });
    assert.equal(yes.cards.length, 1);
    assert.deepEqual(yes.via, [["readonly-worker", "script-isolated"], ["exec-isolated", "view"]]);
    assert.equal(yes.steps[0].views.length, 1);
    const rec = yes.steps[0].views[0];
    const yesId = viewId({ runHash: yes.hash, seq: yes.steps[0].seq, n: 0 }, TPL, `@tool:${yes.ids[0]}`);
    assert.equal(rec.view, yesId, "the approved step mints the same id the survey would have");
    assert.equal(rec.name, "once");
    assert.deepEqual(findViewRecord(yes.steps, yes.hash, yesId.slice(6)), rec, "it resolves to the approved record and only it");
    // a script that throws, or reaches another out-of-dialect call, after a compile that worked keeps nothing when declined
    for (const js of [
        (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}", { name: "once" }); throw new Error("boom");`,
        (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}", { name: "once" }); return [r.view, fetch("https://x.example/")];`,
    ]) {
        const x = await over("readonly", [js], { onApproval: () => false });
        assert.equal(x.cards.length, 1);
        assert.deepEqual(x.via.map(([k, why]) => [k, why]), [["readonly-worker", "out-of-dialect"]]);
        assert.deepEqual(x.steps.map((s) => s.views), [undefined], "declined: no record");
        assert.equal(String(x.results[0]), DENIED);
    }
    // the one write allowed: compiling a stored table leaves its value-store row as it was, apart from lastReadAt at most
    const rowsOf = async (idb) => {
        const db = await new Promise((res, rej) => { const r = idb.open("ml-values"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const rows = await new Promise((res, rej) => { const r = db.transaction("rows").objectStore("rows").getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        return rows.map((x) => JSON.parse(q(x)));
    };
    let before;
    const opts = { fetches: [{ url: DATA_URL, token: "orders" }], bodies: { [DATA_URL]: CSV }, types: {} };
    const refused = await over("readonly", [(h) => `const r = await ml.view.compile(${q(TABLE)}, "${h}", { name: "t" }); document.title = "x"; return r.view;`], { ...opts, between: async (_i, { idb }) => { before = await rowsOf(idb); }, onApproval: () => false });
    assert.equal(refused.cards.length, 1);
    assert.equal(refused.steps[0].views, undefined);
    const after = await rowsOf(refused.idb);
    assert.ok(before.length >= 1, "the run held a stored value before the script");
    assert.equal(after.length, before.length, "no row added or removed");
    before.forEach((row, i) => {
        const { lastReadAt: _a, ...restA } = row, { lastReadAt: _b, ...restB } = after[i];
        assert.deepEqual(restB, restA, `row ${row.key}: nothing but lastReadAt may change`);
    });
    // control: the same script without the refusing statement keeps exactly one record
    const clean = await over("readonly", [(h) => `const r = await ml.view.compile(${q(TABLE)}, "${h}", { name: "t" }); return r.view;`], opts);
    assert.equal(clean.cards.length, 0);
    assert.equal(clean.steps[0].views.length, 1);
    assert.equal(clean.steps[0].views[0].name, "t");
});

// --- row 6: halting counted from the product's constants before the host is reached ---

test("row 6: halting counts calls and bytes from the product's constants, the host is reached the computed number of times, and no view is kept", HT, async () => {
    // guards: src/readonly-exec/limits.ts STEP_BUDGET, VIEW_COMPILE_STEPS, VIEW_STEPS_PER_TEMPLATE_CHAR, VIEW_MAX_CHARS, HOST_CHARS_PER_STEP; src/readonly-exec/evaluator.ts charge before the host await
    const most = (chars, size) => Math.floor(STEP_BUDGET / (VIEW_COMPILE_STEPS + Math.min(chars, VIEW_MAX_CHARS) * VIEW_STEPS_PER_TEMPLATE_CHAR + Math.ceil(size / HOST_CHARS_PER_STEP)));
    // the longest template, a longer one (refused unparsed, charged as the longest), and a stored whole filling half the budget
    for (const [chars, size] of [[VIEW_MAX_CHARS, 0], [VIEW_MAX_CHARS * 4, 0], [10, Math.floor(STEP_BUDGET / 2)]]) {
        const h = host(size), n = most(chars, size);
        assert.ok(n >= 5 && n < VIEW_SURVEY_CALLS, `the budget binds before the call count: n=${n}`);
        await assert.rejects(run(`const t = "x".repeat(${chars}); for (const i of ml.range(1000)) { try { await ml.view.compile(t, "a") } catch (e) {} } return 1`, h), ResourceStop);
        assert.ok(h.calls.length <= n && h.calls.length >= n - 1, `host reached ${h.calls.length} of a computed ${n} (chars=${chars}, size=${size})`);
    }
    // a whole-run stop leaves no view, though the calls before it compiled
    const r = await over("readonly", [(h) => `const t = ${q(TPL)}.padEnd(${VIEW_MAX_CHARS}, " "); for (const i of ml.range(100)) await ml.view.compile(t, "${h}"); return 1;`]);
    assert.equal(r.cards.length, 0);
    assert.match(String(r.results[0]), /^Error: /);
    assert.deepEqual(r.steps.map((s) => s.views), [undefined], "a stopped script keeps nothing");
});

// --- row 7: 256 calls are answered, the 257th puts the whole script to the person ---

test("row 7: 256 calls are answered and the 257th puts the whole script to the person, the card showing the script", HT, async () => {
    // guards: src/readonly-exec/limits.ts VIEW_SURVEY_CALLS = ISO_ASK_MAX; src/sw/sw-run-host.ts out-of-dialect card
    {
        const h = host();
        const { value } = await run(`for (const i of ml.range(256)) await ml.view.compile("t", "a"); return "ok"`, h);
        assert.equal(value, "ok", "the 256th is answered");
        assert.equal(h.calls.length, 256);
    }
    { // the 257th: guard signal, never reaching the host
        const h = host();
        const e = await refusal(`(async () => { for (const i of ml.range(257)) await ml.view.compile("t", "a"); return "ok" })()`, h);
        assert.ok(e instanceof NotInDialect && asks(e), String(e));
        assert.match(e.message, /256/);
        assert.equal(h.calls.length, 256, "the 257th never reached the host");
    }
    { // refused forms count toward the same 256: a loop of 257 refused calls ends in the same refusal, the host told 256 refusals
        const h = host();
        const e = await refusal(`(async () => { for (const i of ml.range(257)) { try { await ml.view.compile("t", []) } catch (x) {} } return "ok" })()`, h);
        assert.ok(e instanceof NotInDialect && asks(e), String(e));
        assert.equal(h.calls.length, 256);
        assert.ok(h.calls.every((c) => c.refused === "viewOneHandle"));
    }
    const mk = (h, n) => `const t = ${q(TPL)}; for (const i of ml.range(${n})) await ml.view.compile(t, "${h}"); return "done"`;
    const ok = await over("readonly", [(h) => mk(h, 256)]);
    assert.equal(ok.cards.length, 0, "256 calls need no card");
    assert.deepEqual(ok.via, [["readonly-worker", "no-page-reads"]]);
    assert.equal(String(ok.results[0]), "done");
    assert.equal(ok.steps[0].views.length, 256, "all 256 answered and kept");
    // the 257th: one card carrying the whole script, no partial answer, none of the first 256 kept
    const over257 = await over("readonly", [(h) => mk(h, 257)], { onApproval: () => false });
    assert.equal(over257.cards.length, 1, "one card");
    assert.equal(over257.cards[0].arguments.js, mk(`@tool:${over257.ids[0]}`, 257), "the card shows the whole script, character for character");
    assert.deepEqual(over257.via, [["readonly-worker", "out-of-dialect"]]);
    assert.deepEqual(over257.steps.map((s) => s.views), [undefined], "none of the first 256 is kept");
    assert.equal(String(over257.results[0]), DENIED, "no partial answer");
});

// --- row 8: privacy ---

test("row 8: a privacy-covered tab compiles nothing on either route, and a page-built run gets no view in its survey", HT, async () => {
    // guards: src/sw/sw-view-exec.ts viewGate; src/sw/sw-privacy.ts tabCovered; src/sw/page-gate.ts (a page-built run's survey is the page's)
    const js = (h) => `return await ml.view.compile(${q(TPL)}, "${h}", { name: "p" });`;
    for (const cover of [{ all: true, tabs: [], urls: {}, pending: [] }, { all: false, tabs: [7], urls: {}, pending: [] }]) {
        const set = { between: async (_i, { bg }) => { await bg.setLocal({ privacyMode: cover }); } };
        const survey = await over("readonly", [js], set);
        assert.equal(survey.cards.length, 0);
        assert.deepEqual(survey.via, [["readonly-worker", "no-page-reads"]]);
        assert.equal(String(survey.results[0]), `Error: ${PRIVACY} (line 1)`);
        assert.equal(survey.steps[0].views, undefined, `survey (${q(cover)}): no record`);
        assert.equal(findViewRecord(survey.steps, survey.hash, "p"), null, "nor a name");
        const approved = await over("userScripts", [js], set);
        assert.equal(approved.cards.length, 1, "the isolated route still asks the person");
        assert.deepEqual(approved.via, [["exec-isolated", "view"]]);
        assert.equal(String(approved.results[0]), PRIVACY);
        assert.equal(approved.steps[0].views, undefined, `isolated (${q(cover)}): no record`);
    }
    // a page-built run: its survey is the page's to run, its main world has no ml.view, and the worker keeps no view
    const SITE = "https://site.example/page";
    const fromPage = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0 };
    const TOOLS = [{ name: "exec", description: "exec", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: false, capabilities: [] }];
    const REBUILD = { toolNames: ["exec"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true };
    const script = `return await ml.view.compile(${q(TPL)}, "@tool:a1b2c3d");`;
    let turns = 0, bg;
    const toPage = [];
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        openTabs: [{ id: 7, url: SITE, title: "Site" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const next = turns++ === 0 ? { name: "exec", args: { js: script } } : null;
            return next ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: next.name, arguments: q(next.args) } }] } }] }) : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: false } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            toPage.push(JSON.parse(q(msg.payload)));
            return msg.payload.readonlyTry ? { readonly: false } : { result: "FROM THE PAGE" };
        },
    });
    const done = bg.send({ type: "START_RUN", payload: { runId: runIdOf("pagerun9"), task: "do it", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 4, autoApprovePython: false, autoApproveReadonly: true, surface: "off", pageOrigin: "https://site.example", rebuild: { ...REBUILD } } }, fromPage);
    for (let i = 0; i < 400 && turns <= 1; i++) await new Promise((r) => setTimeout(r, 0));
    await Promise.race([done, new Promise((r) => setTimeout(r, 200))]);
    await new Promise((r) => setTimeout(r, 30));
    const tries = toPage.filter((p) => p.readonlyTry);
    assert.equal(tries.length, 1, "the survey is handed to the page");
    assert.equal(tries[0].args.js, script);
    assert.equal(tries.length, 1, "the page's refusal is final: the worker does not run it itself");
    const routing = JSON.parse(q(await bg.context.__mlRunLog.all())).filter((x) => x.subsystem === "routing").map((x) => [x.kind, x.reason]);
    assert.ok(routing.some(([k, why]) => k === "readonly-page" && why === "refused-in-page"), q(routing));
    assert.ok(routing.every(([k]) => k !== "exec-isolated"), "no isolated exec ran");
    const chats = bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const body = q(chats.at(-1).body.messages);
    assert.equal(body.includes("@view:"), false, "no view id reached the run");
    assert.equal(/\"views\"/.test(body), false, "no view record reached the run");
});

// --- row 9: names ---

test("row 9: a name is shared by the two compiles under it on either route, and a refused survey takes no name", HT, async () => {
    // guards: src/sw/sw-view-embed.ts findViewRecord; src/sw/sw-view-exec.ts named records; src/sw/sw-view-compile.ts viewNameOf
    const two = (h) => `await ml.view.compile(${q(TPL)}, "${h}", { name: "hotel" }); await ml.view.compile(${q(TPL)}, "${h}", { name: "hotel" }); return "ok";`;
    const [free, approved] = await Promise.all([over("readonly", [two]), over("userScripts", [two])]);
    assert.equal(free.cards.length, 0);
    for (const [path, r] of [["readonly", free], ["userScripts", approved]]) {
        const vs = r.steps[0].views;
        assert.deepEqual(sameIds(vs.map((v) => [v.n, v.name])), [[0, "hotel"], [1, "hotel"]], path);
        assert.notEqual(vs[0].view, vs[1].view, `${path}: two places, two ids`);
    }
    assert.deepEqual(sameIds(free.steps[0].views), sameIds(approved.steps[0].views), "the survey's records are the approved route's");
    // a refused survey takes no name: the later approved-style compile under the same name in the same run is the one drawn
    const refused = await over("readonly", [
        (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}", { name: "hotel" }); return [r.view, document.title];`,
        (h) => `const r = await ml.view.compile(${q(TPL)}, "${h}", { name: "hotel" }); return r.view;`,
    ], { onApproval: () => false });
    assert.equal(refused.cards.length, 1);
    assert.equal(refused.steps.length, 2);
    assert.equal(refused.steps[0].views, undefined);
    assert.equal(findViewRecord(refused.steps.slice(0, 1), refused.hash, "hotel"), null, "the refused survey took no name");
    const rec = findViewRecord(refused.steps, refused.hash, "hotel");
    assert.equal(rec?.name, "hotel");
    assert.equal(rec?.view, refused.steps[1].views[0].view, "the name resolves to the second step's record only");
    assert.equal(String(refused.results[1]), refused.steps[1].views[0].view);
});

// --- row 10: the answered survey's record is the approved route's, whole ---

test("row 10: the answered survey's step record equals the approved exec's, every key and the count", HT, async () => {
    // guards: src/sw/sw-view-compile.ts viewRecordOf; src/sw/sw-view-exec.ts execViews (one record builder for both routes)
    const scripts = [
        (h) => `return await ml.view.compile(${q(TPL)}, "${h}");`,
        (h) => `return await ml.view.compile(${q(TPL)}, "${h}", { name: "one" });`,
        (h) => `return await ml.view.compile(${q(TPL)}, ["${h}"]);`,
        (h) => `return await ml.view.compile({ template: ${q(LIST)}, tokens: ["${h}"], name: "two" });`,
        (h) => `const r = await Promise.all([ml.view.compile(${q(TPL)}, "${h}"), ml.view.compile(${q(LIST)}, "${h}", { name: "two" })]); return r.length;`,
    ];
    const [free, approved] = await Promise.all([over("readonly", scripts), over("userScripts", scripts)]);
    assert.equal(free.cards.length, 0);
    assert.equal(approved.cards.length, scripts.length);
    assert.equal(free.steps.length, scripts.length);
    scripts.forEach((_, i) => {
        const a = free.steps[i].views ?? [], b = approved.steps[i].views ?? [];
        assert.equal(a.length, b.length, `script ${i}: count`);
        assert.deepEqual(sameIds(a), sameIds(b), `script ${i}: every field`);
        for (const v of a) {
            const keys = Object.keys(v).sort();
            assert.ok(q(keys) === q(["handle", "n", "template", "view"]) || q(keys) === q(["handle", "n", "name", "template", "view"]), `script ${i}: ${q(keys)}`);
            assert.equal(typeof v.view, "string");
            assert.equal(typeof v.template, "string");
            assert.equal(typeof v.handle, "string");
            assert.equal(typeof v.n, "number");
        }
    });
    assert.deepEqual(sameIds(free.steps.map((s) => (s.views ?? []).map((v) => [v.n, v.name ?? ""]))), [[[0, ""]], [[0, "one"]], [[0, ""]], [[0, "two"]], [[0, ""], [1, "two"]]]);
});

// --- row 11: the unquoted JSX form and the string form are one answer and one record on the survey ---

test("row 11: the unquoted JSX form and the string form get the same answer and record on the survey route, the note after the result", HT, async () => {
    // guards: src/sw/exec-source.ts TEMPLATE_AS_STRING_NOTE; src/sw/sw-view-exec.ts survey answer; src/view/view-call.ts
    const a = await over("readonly", [(h) => `return await ml.view.compile(({ data }) => <Text>{data.a}</Text>, "${h}");`]);
    const b = await over("readonly", [(h) => `return await ml.view.compile(${q(TPL)}, "${h}");`]);
    assert.equal(a.cards.length + b.cards.length, 0);
    assert.equal(a.results[0], `${a.results[0].split("\n\n(")[0]}\n\n${NOTE}`, "the note follows the result");
    assert.equal(a.results[0].endsWith(`\n\n${NOTE}`), true);
    assert.equal(b.results[0].includes("unquoted JSX"), false, "the string form carries no note");
    assert.deepEqual(sameIds(val(a.results[0])), sameIds(val(b.results[0])), "the same answer, ids by place");
    assert.deepEqual(sameIds(a.steps[0].views), sameIds(b.steps[0].views), "one record");
    assert.deepEqual(sameIds(a.steps[0].views.map((v) => [v.template, v.handle, v.n])), sameIds(b.steps[0].views.map((v) => [v.template, v.handle, v.n])));
    assert.equal(a.steps[0].views[0].template, TPL, "the record holds the template as a string");
    assert.equal(findViewRecord(a.steps, a.hash, a.steps[0].views[0].view.slice(6))?.template, TPL);
});
