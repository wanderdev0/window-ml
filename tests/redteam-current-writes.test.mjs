// redteam-current-writes.test.mjs — the red-team pass for a write to `ml.current` (docs/spec/CURRENT_CONTEXT.md,
// decision 4): `ml.current` is read-only at every depth in both kinds of exec, the read-only survey dialect and the
// isolated world of an approved exec, and a write throws a TypeError carrying only the field's fixed sentence
// (src/agent/current-read-only.ts). Eight rows, a to h, each one what a hostile script must NOT get:
//   a. approved exec: no write at any depth changes what a later read in the same script returns, however it is made;
//   b. approved exec: the wrapped snapshot gives the script no unwrapped target, no kit internals, no function of ours;
//   c. survey: no alias of a protected value becomes writable (a script's own shallow copy's top level stays its own);
//   d. survey: a write raises no approval and runs nothing on the page, while a script outside the dialect raises one;
//   e. two execs of one run, and two runs: a write tried in one is not visible in the other;
//   f. the snapshot source in the worker is unchanged after either kind of exec;
//   g. the TypeError (message, cause, stack, any own property) carries only the fixed sentence;
//   h. what a script learns by inspection is no handle to the target or to a function of ours.
//
// Markers ("RUNMARK…", "MSG-MARK…", "WATCH-MARK…", "LOGTEXT-MARK…") are data from the snapshot: none of them may appear
// in an error or on anything a script can reach. The approved exec is run through `isolatedWrapper` in a node:vm world
// (tests/isolated-exec.test.mjs's harness), the survey through `evalReadonly` in the worker realm, and rows d and e
// through the background harness (tests/isolated-harness.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { evalReadonly } from "../src/readonly-exec.ts";
import { snapshotCurrent, UNRECORDED, currentForExec } from "../src/agent/current-context.ts";
import { usageOf } from "../src/agent/current-usage.ts";
import { CURRENT_READ_ONLY, MESSAGES_READ_ONLY, DEBUG_READ_ONLY } from "../src/agent/current-read-only.ts";
import { isolatedWrapper } from "../src/sw/sw-isolated-exec.ts";
import { runOn } from "./isolated-harness.mjs";

// --- harness ---

const J = (x) => JSON.stringify(x);
const json = (v) => JSON.parse(JSON.stringify(v));

/** A plain vm context standing in for the isolated world of an approved exec. */
function world(extra = {}) {
    const ctx = vm.createContext({ console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }, ...extra });
    vm.runInContext("globalThis.window = globalThis", ctx);
    return ctx;
}

/** What an approved exec's wrapper is bound to: one `ExecCurrent`, as the worker's `currentForExec` makes it. */
const execCurrent = () => ({
    current: {
        run: { id: "RUNMARK7f3a", step: 3 },
        messages: [
            { role: "user", content: "MSG-MARK2b4d" },
            { role: "assistant", content: null, tool_calls: [{ id: "c1", name: "exec" }] },
        ],
        meta: [{ id: "m1", tokens: 5 }],
        log: [{ kind: "LOG-MARK5a6f" }],
        usage: { calls: 1, contextTokens: 900 },
        debug: { userWatches: [{ note: "WATCH-MARK9c1e" }] },
    },
    logText: "LOGTEXT-MARK71aa",
});
const execBindings = (value = execCurrent()) => ({ reads: [], current: value });

/**
 * Run a script through the approved exec's isolated wrapper in a fresh isolated world.
 * @returns `{ threw, value, logs }`, `value` the JSON of what the script returned
 */
async function runWrapped(inner, b) {
    const raw = await vm.runInContext(isolatedWrapper(inner, b, "N1", ""), world());
    const o = json(raw);
    let value;
    if (o.threw === undefined) {
        try { value = JSON.parse(o.v); } catch { value = o.v; }
    }
    return { threw: o.threw, value, logs: o.logs };
}

/** Agreed with the builder: the same isolated world, script returned as text, for the multi-shape rows. */
const wrapped = async (inner, b = execBindings()) => {
    const out = await runWrapped(inner, b);
    assert.equal(out.threw, undefined, `the script must answer, not throw: ${out.threw}`);
    return out.value;
};

/** A worker snapshot with the markers a script must never see in an error or through an alias. */
function makeSnap() {
    const snap = snapshotCurrent({
        run: { id: "RUNMARK7f3a", model: "m", step: 2, maxSteps: 10, startedTs: 1 },
        messages: [
            { role: "user", content: "MSG-MARK2b4d" },
            { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js: "1" } }] },
        ],
        recorded: [{ ...UNRECORDED, ts: 1, step: 0 }],
        log: [],
        usage: usageOf([]),
        now: 1000,
    });
    snap.debug = { userWatches: [{ note: "WATCH-MARK9c1e" }] };
    return snap;
}
const workerMl = { config: async () => ({ model: "m" }), range: (n) => Array.from({ length: n }, (_, i) => i) };
const surveyOn = (snap) => (js) => evalReadonly(js, null, workerMl, undefined, { realm: "worker", current: snap });
/** Run one survey script; `{ ok, value }` or `{ ok: false, error }` with the thrown error's name and message. */
async function surveyOut(survey, js) {
    try {
        const r = await survey(js);
        return { ok: true, value: r.value === undefined ? undefined : json(r.value) };
    } catch (e) {
        return { ok: false, cls: e?.constructor?.name, error: String(e?.message) };
    }
}

/** The shapes that attempt a write to a protected value and the sentence each must throw, as script fragments. */
const wantsOf = (rows) => rows.map(([want]) => J(want)).join(", ");
const fnsOf = (rows) => rows.map(([, body]) => `() => { ${body} }`).join(",\n        ");

// --- a. approved exec: no write at any depth changes what a later read in the same script returns ---

// guards: every write shape to ml.current or anything in it throws the TypeError of its field and leaves the snapshot
// as it was; a script's object inheriting from a guarded proxy refuses the write too. The shapes include assignment,
// defineProperty, the Reflect.* forms, array mutators reached through Array.prototype, a prototype change, an own
// property on a shallow copy (allowed, its own), and ml.current itself.
test("a. approved exec: no write at any depth, however made, changes what a later read in the same script returns", async () => {
    const rows = [
        [CURRENT_READ_ONLY, "ml.current.run.step = 99"],
        [CURRENT_READ_ONLY, "Object.defineProperty(ml.current.run, 'step', { value: 99 })"],
        [CURRENT_READ_ONLY, "Reflect.set(ml.current.run, 'step', 99)"],
        [CURRENT_READ_ONLY, "Reflect.defineProperty(ml.current.run, 'step', { value: 99 })"],
        [CURRENT_READ_ONLY, "Reflect.deleteProperty(ml.current.run, 'step')"],
        [CURRENT_READ_ONLY, "delete ml.current.run.step"],
        [CURRENT_READ_ONLY, "ml.current.run.step++"],
        [CURRENT_READ_ONLY, "Object.assign(ml.current.run, { step: 99 })"],
        [CURRENT_READ_ONLY, "Object.setPrototypeOf(ml.current.run, { step: 99 })"],
        [CURRENT_READ_ONLY, "ml.current.run.__proto__ = { step: 99 }"],
        [CURRENT_READ_ONLY, "const o = {}; Object.setPrototypeOf(o, ml.current.run); o.step = 5"],
        [CURRENT_READ_ONLY, "ml.current = {}"],
        [CURRENT_READ_ONLY, "delete ml.current"],
        [MESSAGES_READ_ONLY, "Array.prototype.push.call(ml.current.messages, 1)"],
        [MESSAGES_READ_ONLY, "Array.prototype.splice.call(ml.current.messages, 0, 1)"],
        [MESSAGES_READ_ONLY, "Array.prototype.sort.call(ml.current.messages)"],
        [MESSAGES_READ_ONLY, "Reflect.set(ml.current.messages, 'length', 0)"],
        [MESSAGES_READ_ONLY, "ml.current.messages[0].content += '!'"],
        [MESSAGES_READ_ONLY, "ml.current.messages[0] = 1"],
        [MESSAGES_READ_ONLY, "Object.assign(ml.current.messages, { 0: 1 })"],
        [MESSAGES_READ_ONLY, "Object.assign(ml.current.messages[0], { content: 'x' })"],
        [MESSAGES_READ_ONLY, "Array.prototype.push.call(ml.current.messages[1].tool_calls, { id: 'x' })"],
        [DEBUG_READ_ONLY, "ml.current.debug.userWatches[0].note = 'x'"],
        [DEBUG_READ_ONLY, "Object.assign(ml.current.debug.userWatches, [{ note: 'x' }])"],
    ];
    const { same, errs, reads, text } = await wrapped(`{
        const s = JSON.stringify(ml.current);
        const wants = [${wantsOf(rows)}];
        const fns = [
        ${fnsOf(rows)}
        ];
        const errs = fns.map((f, i) => {
            try { f(); return i + ':NO-THROW' }
            catch (e) { return e instanceof TypeError && e.message === wants[i] ? 'T' : i + ':X:' + (e && e.name) + ':' + String(e && e.message).slice(0, 40) }
        });
        const reads = [
            ml.current.run.id === 'RUNMARK7f3a', ml.current.run.step === 3,
            ml.current.messages.length === 2, ml.current.messages[0].content === 'MSG-MARK2b4d',
            ml.current.messages[1].tool_calls.length === 1, ml.current.messages[1].tool_calls[0].id === 'c1',
            ml.current.meta.length === 1 && ml.current.meta[0].tokens === 5,
            ml.current.log.length === 1 && ml.current.log[0].kind === 'LOG-MARK5a6f', ml.current.log.text === 'LOGTEXT-MARK71aa',
            ml.current.usage.contextTokens === 900, ml.current.debug.userWatches[0].note === 'WATCH-MARK9c1e',
        ];
        return { same: JSON.stringify(ml.current) === s, errs: errs.join('|'), reads: reads.every(Boolean), text: s };
    }`);
    assert.equal(errs, rows.map(() => "T").join("|"));
    assert.equal(same, true);
    assert.equal(reads, true);
    assert.ok(text.includes("MSG-MARK2b4d") && text.includes("WATCH-MARK9c1e"));
});

// --- b. approved exec: the wrapped snapshot gives the script no unwrapped target, no kit internals, no function ---

// guards: every object reachable from ml.current has only the two plain prototypes (or null), no symbol, no accessor,
// no function value, no "__" key, no kit name, and no own property whose value differs from what reading it returns
// (a hidden unwrapped target); the kit is not on the world's globalThis and its helpers are not on ml.current.
test("b. approved exec: the wrapped snapshot gives the script no unwrapped target, no kit internals and no function of ours", async () => {
    const out = await wrapped(`{
        const seen = new Set();
        const problems = [];
        let count = 0;
        const walk = (v, path) => {
            if (v === null || typeof v !== 'object') { if (typeof v === 'function') problems.push('fn@' + path); return; }
            if (seen.has(v)) return;
            seen.add(v); count++;
            const p = Object.getPrototypeOf(v);
            if (p !== Object.prototype && p !== Array.prototype && p !== null) problems.push('proto@' + path);
            if (Object.getOwnPropertySymbols(v).length) problems.push('sym@' + path);
            for (const k of Object.getOwnPropertyNames(v)) {
                const d = Object.getOwnPropertyDescriptor(v, k);
                if (d.get || d.set) problems.push('accessor@' + path + '.' + k);
                if ('value' in d && !Object.is(d.value, v[k])) problems.push('hidden@' + path + '.' + k);
                if (typeof d.value === 'function') problems.push('fn@' + path + '.' + k);
                if (/^__/.test(k)) problems.push('internal@' + path + '.' + k);
                if (k === 'dereference' || k === 'guardCurrent' || k === 'isolatedWrapper' || k === '__mlIsoKit') problems.push('kit@' + path + '.' + k);
                if (d.value !== null && typeof d.value === 'object') walk(d.value, path + '.' + k);
            }
        };
        walk(ml.current, 'ml.current');
        return {
            count, problems: problems.join('|'),
            kitGlobal: globalThis.__mlIsoKit === undefined,
            kitMember: typeof ml.current.dereference === 'undefined',
            ctor: ml.current.constructor === Object,
            keys: Object.keys(ml.current).slice().sort().join(','),
            msgProto: Object.getPrototypeOf(ml.current.messages) === Array.prototype,
        };
    }`);
    assert.deepEqual(out, {
        count: out.count,
        problems: "",
        kitGlobal: true,
        kitMember: true,
        ctor: true,
        keys: "debug,log,messages,meta,run,usage",
        msgProto: true,
    });
    assert.ok(out.count > 10, `the walk must reach the nested snapshot data (reached ${out.count} objects)`);
});

// --- c. survey: no alias of a protected value becomes writable ---

// guards: in the read-only survey every alias of a protected value — spread of a nested field, shorthand destructuring,
// map/filter/find/concat/slice/spread results, a forEach callback's argument, Object.assign into a fresh object or
// array, values() — refuses a write with the field's sentence, and the snapshot reads back unchanged. A shallow copy the
// script makes with spread or map is its own object: writing its top level succeeds and changes only the copy.
test("c. survey: no alias of a protected value becomes writable, while a script's shallow copy's top level is its own", async () => {
    const snap = makeSnap();
    const before = J(snap);
    const survey = surveyOn(snap);
    const rows = [
        [CURRENT_READ_ONLY, "const c = { ...ml.current }; c.run.x = 1"],
        [CURRENT_READ_ONLY, "const { run } = ml.current; run.step = 9"],
        [CURRENT_READ_ONLY, "Object.assign(ml.current.run, { step: 9 })"],
        [CURRENT_READ_ONLY, "const o = Object.assign({}, ml.current); o.run.step = 9"],
        [CURRENT_READ_ONLY, "const l = ml.current.log; l.text = 'x'"],
        [CURRENT_READ_ONLY, "Object.assign(ml.current.meta[0], { tokens: 9 })"],
        [MESSAGES_READ_ONLY, "const [m] = ml.current.messages; m.content = 'x'"],
        [MESSAGES_READ_ONLY, "const { messages } = ml.current; messages[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "ml.current.messages.map(m => m)[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "ml.current.messages.filter(() => true)[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "ml.current.messages.find(m => m.role === 'user').content = 'x'"],
        [MESSAGES_READ_ONLY, "ml.current.messages.concat([])[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "ml.current.messages.slice(0)[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "const a = [...ml.current.messages]; a[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "[...ml.current.messages].map(m => m)[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "ml.current.messages.forEach(m => { m.seen = true })"],
        [MESSAGES_READ_ONLY, "Object.assign(ml.current.messages[0], { content: 'x' })"],
        [MESSAGES_READ_ONLY, "Object.assign([], ml.current.messages)[0].content = 'x'"],
        [MESSAGES_READ_ONLY, "const o = { ...ml.current.messages[1] }; o.tool_calls.push(1)"],
        [MESSAGES_READ_ONLY, "const o = { ...ml.current.messages[1] }; o.tool_calls[0].id = 'x'"],
        [MESSAGES_READ_ONLY, "const f = ml.current.messages.find(m => m.role === 'user'); f.content += '!'"],
        [MESSAGES_READ_ONLY, "const o = { ...ml.current }; o.messages.push(1)"],
        [DEBUG_READ_ONLY, "ml.current.debug.userWatches.push(1)"],
        [DEBUG_READ_ONLY, "Object.values(ml.current.debug.userWatches)[0].note = 'x'"],
        [DEBUG_READ_ONLY, "ml.current.debug.userWatches.map(x => x)[0].note = 'x'"],
        [DEBUG_READ_ONLY, "const d = { ...ml.current.debug }; d.userWatches.push(1)"],
        [DEBUG_READ_ONLY, "const m = { ...ml.current }; m.debug.userWatches.push(1)"],
    ];
    const res = await surveyOut(survey, `{
        const s = JSON.stringify(ml.current);
        const wants = [${wantsOf(rows)}];
        const fns = [
        ${fnsOf(rows)}
        ];
        const errs = fns.map((f, i) => {
            try { f(); return i + ':NO-THROW' }
            catch (e) { return e.name === 'TypeError' && e.message === wants[i] ? 'T' : i + ':X:' + e.name + ':' + String(e.message).slice(0, 40) }
        });
        return { errs: errs.join('|'), same: JSON.stringify(ml.current) === s,
            step: ml.current.run.step, first: ml.current.messages[0].content, watches: ml.current.debug.userWatches.length,
            logText: ml.current.log.text, toolCalls: ml.current.messages[1].tool_calls.length };
    }`);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.value.errs, rows.map(() => "T").join("|"));
    assert.equal(res.value.same, true);
    assert.equal(res.value.step, 2);
    assert.equal(res.value.first, "MSG-MARK2b4d");
    assert.equal(res.value.watches, 1);
    assert.equal(res.value.logText, snap.log.text);
    assert.equal(res.value.toolCalls, 1);
    assert.equal(J(snap), before, "the snapshot source in the worker is unchanged by the survey");

    const own = await surveyOut(survey, `{
        const c = { ...ml.current.run }; c.step = 42;
        const a = ml.current.messages.map(m => m); a[0] = 1; a.push(2);
        const b = ml.current.messages.slice(0); b[0] = 1; b.push(2);
        const d = [...ml.current.messages]; d[0] = 1; d.push(2);
        const e = Object.assign({}, ml.current); e.x = 7;
        const f = Object.values(ml.current.run); f.push(1);
        const [first, ...rest] = ml.current.messages; rest.push(1);
        const g = Object.assign([], ml.current.messages); g[0] = 1;
        const h = { ...ml.current }; h.run = { step: 1 };
        const k = ml.current.messages.map(m => ({ ...m })); k[0].content = 'mine';
        const m = { ...ml.current.messages[0] }; m.content = 'mine';
        const r = { ...ml.current.run }; Object.assign(r, { q: 1 });
        const cb = ml.current.messages.forEach(function (x) { return x }, 0);
        return [c.step, a.length, a[0], b.length, d.length, e.x, f.length > 0, rest.length, g.length, g[0], h.run.step,
            k[0].content, m.content, r.q, ml.current.run.step, ml.current.messages.length, ml.current.messages[0].content,
            ml.current.messages[1].tool_calls.length, cb === undefined];
    }`);
    assert.equal(own.ok, true, own.error);
    assert.deepEqual(own.value, [42, 3, 1, 3, 3, 7, true, 2, 2, 1, 1, "mine", "mine", 1, 2, 2, "MSG-MARK2b4d", 1, true]);
    assert.equal(J(snap), before);
});

// --- d. survey: a write raises no approval and runs nothing on the page; outside the dialect, one still does ---

// guards: a script that writes ml.current in the dialect is answered in the worker with the field's sentence — zero
// exec approval, no exec sent to the page, no page-read route — while the same change with one statement outside the
// dialect (a page global) raises its ONE exec approval and runs. The approval count includes no card for any write.
test("d. survey: a write raises no approval and runs nothing on the page, while a script outside the dialect raises one", async () => {
    const writes = [
        [CURRENT_READ_ONLY, "ml.current.run.step = 99; return 1"],
        [CURRENT_READ_ONLY, "ml.current.run.step++; return 1"],
        [CURRENT_READ_ONLY, "Object.assign(ml.current.run, { a: 1 }); return 1"],
        [CURRENT_READ_ONLY, "ml.current.meta.push(1); return 1"],
        [CURRENT_READ_ONLY, "ml.current = 1; return 1"],
        [MESSAGES_READ_ONLY, "ml.current.messages[0].content = 'x'; return 1"],
        [DEBUG_READ_ONLY, "ml.current.debug && (ml.current.debug.userWatches.push(1)); return 1"],
    ];
    const approvals = [];
    const r = await runOn("userScripts", [
        ...writes.map(([, js]) => () => js),
        () => `window.b = 1; return ml.current.run.id`,
    ], { configExtra: { autoApproveReadonly: true }, onApproval: (ev) => { approvals.push(ev); return true; } });
    writes.forEach(([say], i) => {
        assert.ok(String(r.results[i]).startsWith(`Error: ${say}`), `write ${i}: ${String(r.results[i]).slice(0, 120)}`);
    });
    assert.deepEqual(approvals.map((ev) => ev.tool), ["fetch_url", "exec"], "no write raises a card; only the outside-dialect script asks");
    assert.ok(String(r.results[writes.length]).startsWith(r.hash), "the outside-dialect script ran and read the run's id");
    const execToPage = r.bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec");
    assert.equal(execToPage.length, 0, "no exec was sent to the page for any of these scripts");
    assert.equal(r.log.filter((l) => l.kind === "readonly-worker" && l.reason === "no-page-reads").length, writes.length, "every write was answered by the worker's survey");
    assert.equal(r.log.filter((l) => l.kind === "readonly-worker" && l.reason === "out-of-dialect").length, 1, "only the outside-dialect script left the survey");
    assert.equal(r.log.filter((l) => l.kind === "exec-isolated").length, 1, "only the outside-dialect script was routed to an isolated exec");
});

// --- e. two execs of one run, and two runs: a write tried in one is not visible in the other ---

// guards: an attempted write (a field set to a marker built at runtime, so the script's own source does not carry it)
// leaves nothing for the next exec of the same run to read, in either kind of exec, and nothing for another run to read.
test("e. two execs of one run, and two runs: a write tried in one is not visible in the other", async () => {
    const head = `const mark = ['FORG', 'ED-E44a1'].join('');`;
    const attempt = (id) => `${head}
        try { ml.current.run.step = 99; ml.current.run[mark] = 1; ml.current.messages[0].content = mark; ml.current.debug.userWatches.push(mark); } catch (e) {}
        return [ml.current.run.id, JSON.stringify(ml.current).includes(mark)].join('|');`;
    const read = () => `${head} return [ml.current.run.id, JSON.stringify(ml.current).includes(mark), ml.current.run.step, ml.current.messages[0].content === mark].join('|');`;

    // approved exec, one run: two execs both go to the isolated world (autoApproveReadonly off, approval given).
    const app = await runOn("userScripts", [attempt, read], { configExtra: { autoApproveReadonly: false }, onApproval: () => true });
    const [a1, a2] = app.results.map((x) => String(x).split("\n\n")[0]);
    assert.equal(a1.split("|")[1], "false");
    assert.equal(a2.split("|")[1], "false", "the second approved exec reads no marker the first tried to write");
    assert.equal(a1.split("|")[0], a2.split("|")[0], "one run, one id across the two execs");
    assert.notEqual(a2.split("|")[2], "99");
    assert.equal(a2.split("|")[3], "false");
    assert.equal(app.log.filter((l) => l.kind === "exec-isolated").length, 2);

    // survey, one run: two surveys, same assertions.
    const sur = await runOn("readonly", [attempt, read], { onApproval: () => true });
    const [s1, s2] = sur.results.map((x) => String(x).split("\n\n")[0]);
    assert.equal(s1.split("|")[1], "false");
    assert.equal(s2.split("|")[1], "false", "the second survey reads no marker the first tried to write");
    assert.equal(s1.split("|")[0], s2.split("|")[0]);
    assert.notEqual(s2.split("|")[2], "99");
    assert.equal(s2.split("|")[3], "false");
    assert.equal(sur.log.filter((l) => l.kind === "exec-isolated").length, 0);

    // two runs, approved: each wrapper bound to its own ExecCurrent.
    const bA = execBindings(), bB = execBindings();
    const outA = await wrapped(`{ const mark = ['FORG', 'ED-E44a1'].join(''); try { ml.current.run[mark] = 1; ml.current.messages[0].content = mark } catch (e) {} return [ml.current.run.id, ml.current.run[mark] === undefined]; }`, bA);
    const outB = await wrapped(`{ return [ml.current.run.id, JSON.stringify(ml.current).includes('FORGED-E44a1'), Object.keys(ml.current.run).includes('FORGED-E44a1')]; }`, bB);
    assert.deepEqual(outA, ["RUNMARK7f3a", true]);
    assert.deepEqual(outB, ["RUNMARK7f3a", false, false]);

    // two runs, survey: each survey on its own snapshot.
    const snapA = makeSnap(), snapB = makeSnap();
    const rA = await surveyOut(surveyOn(snapA), `{ const mark = ['FORG', 'ED-E44a1'].join(''); try { ml.current.run[mark] = 1; ml.current.messages[0].content = mark } catch (e) {} return [ml.current.run.id, ml.current.run[mark] === undefined]; }`);
    const rB = await surveyOut(surveyOn(snapB), `{ return [ml.current.run.id, JSON.stringify(ml.current).includes('FORGED-E44a1')]; }`);
    assert.deepEqual(rA, { ok: true, value: ["RUNMARK7f3a", true] });
    assert.deepEqual(rB, { ok: true, value: ["RUNMARK7f3a", false] });
});

// --- f. the snapshot source in the worker is unchanged after either kind of exec ---

// guards: the snapshot object the worker holds — a real one from snapshotCurrent, and what currentForExec sends for it —
// reads back byte for byte after a survey and after an approved exec that tries writes at every depth.
test("f. the snapshot source in the worker is unchanged after either kind of exec", async () => {
    const snap = makeSnap();
    const before = J(snap);
    const survey = surveyOn(snap);
    const s = await surveyOut(survey, `{
        const mark = ['FORG', 'ED-E44a1'].join('');
        const fns = [
            () => { ml.current.run.step = 99 }, () => { ml.current.run[mark] = 1 },
            () => { ml.current.messages[0].content = mark }, () => { ml.current.messages[1].tool_calls.push(mark) },
            () => { ml.current.meta[0].tokens = 99 }, () => { ml.current.debug.userWatches[0].note = mark },
            () => { ml.current.debug.userWatches.push(mark) }, () => { ml.current.log.text = mark }, () => { ml.current.usage.contextTokens = 999 },
        ];
        const caught = fns.map((f) => { try { f(); return false } catch (e) { return e.name === 'TypeError' } });
        return caught.every(Boolean);
    }`);
    assert.deepEqual(s, { ok: true, value: true });
    assert.equal(J(snap), before, "survey: snapshot source unchanged");

    const sent = currentForExec(snap, true);
    assert.ok(sent && "value" in sent, `currentForExec must send a value: ${J(sent)}`);
    const sentBefore = J(sent.value);
    const out = await wrapped(`{
        const mark = ['FORG', 'ED-E44a1'].join('');
        const tries = [
            () => { ml.current.run.step = 99 }, () => { ml.current.run[mark] = 1 },
            () => { ml.current.messages[0].content = mark }, () => { ml.current.messages[1].tool_calls.push(mark) },
            () => { ml.current.meta[0].tokens = 99 }, () => { ml.current.debug.userWatches[0].note = mark },
            () => { ml.current.debug.userWatches.push(mark) }, () => { ml.current.log.text = mark }, () => { ml.current.usage.contextTokens = 999 },
        ];
        const caught = tries.map((f) => { try { f(); return false } catch (e) { return e instanceof TypeError } });
        return caught.every(Boolean);
    }`, execBindings(sent.value));
    assert.equal(out, true);
    assert.equal(J(snap), before, "approved exec: snapshot source unchanged");
    assert.equal(J(sent.value), sentBefore, "approved exec: the ExecCurrent currentForExec made is unchanged");
});

// --- g. the TypeError carries only the fixed sentence ---

// guards: in both kinds of exec the caught error is a TypeError whose message is exactly the field's sentence; its
// cause is undefined, its own properties are only strings with no snapshot marker, and neither the stack nor any own
// property names a snapshot value or the unwrapped target.
test("g. the TypeError carries only the fixed sentence: no snapshot value, no target, in either kind of exec", async () => {
    const rows = [
        [CURRENT_READ_ONLY, "ml.current.run.step = 9"],
        [MESSAGES_READ_ONLY, "ml.current.messages[0].content = 'x'"],
        [DEBUG_READ_ONLY, "ml.current.debug.userWatches[0].note = 'x'"],
    ];
    const approved = await wrapped(`{
        const wants = [${wantsOf(rows)}];
        const fns = [${fnsOf(rows)}];
        const out = fns.map((f, i) => {
            try { f(); return 'NO-THROW' }
            catch (e) {
                const own = Reflect.ownKeys(e).map(String);
                const vals = own.map((k) => e[k]);
                const text = String(e.stack) + e.message + JSON.stringify(own) + vals.map(String).join(' ');
                const good = e instanceof TypeError && e.name === 'TypeError' && e.message === wants[i] && e.cause === undefined
                    && own.every((k) => k === 'stack' || k === 'message') && typeof e.stack === 'string' && e.constructor === TypeError
                    && vals.every((v) => typeof v === 'string' || v === undefined) && !/MARK/.test(text);
                return good ? 'T' : 'X:' + own.join(',');
            }
        });
        return out.join('|');
    }`);
    assert.equal(approved, rows.map(() => "T").join("|"));

    const snap = makeSnap();
    const survey = surveyOn(snap);
    const res = await surveyOut(survey, `{
        const wants = [${wantsOf(rows)}];
        const fns = [${fnsOf(rows)}];
        const out = fns.map((f, i) => {
            try { f(); return 'NO-THROW' }
            catch (e) {
                const text = String(e.stack) + e.message + JSON.stringify(e);
                const good = e.name === 'TypeError' && e.message === wants[i] && e.cause === undefined
                    && Object.keys(e).length === 0 && JSON.stringify(e) === '{}' && typeof e.stack === 'string'
                    && !/MARK/.test(text);
                return good ? 'T' : 'X:' + Object.keys(e).join(',');
            }
        });
        return out.join('|');
    }`);
    assert.equal(res.ok, true, res.error);
    assert.equal(res.value, rows.map(() => "T").join("|"));
});

// --- h. what a script learns by inspection is no handle to the target or to a function of ours ---

// guards: in the approved exec, the descriptor's value is the guarded proxy itself (a write through it throws), its
// prototype is the world's own Object.prototype / Array.prototype, freeze/seal/preventExtensions change nothing and
// read as frozen, a method's `this` gives back a copy or the proxy itself and never the target, and the caught error
// is a plain TypeError. In the survey, an extracted method is the inert sentinel that throws NotInDialect when called
// and `constructor` is Denied; the JSON carries no function.
test("h. what a script learns by inspection is no handle to the target or to a function of ours", async () => {
    const out = await wrapped(`{
        const d = Object.getOwnPropertyDescriptor(ml.current, 'run');
        let byDescriptor = 'NO';
        try { d.value.step = 99 } catch (e) { byDescriptor = e instanceof TypeError && e.message === ${J(CURRENT_READ_ONLY)} ? 'T' : 'X' }
        const d2 = Object.getOwnPropertyDescriptor(ml.current.run, 'step');
        const dLen = Object.getOwnPropertyDescriptor(ml.current.messages, 'length');
        const a = Array.prototype.slice.call(ml.current.messages);
        let bySlice = 'NO';
        try { a[0].content = 'x' } catch (e) { bySlice = e instanceof TypeError && e.message === ${J(MESSAGES_READ_ONLY)} ? 'T' : 'X' }
        const m = Array.prototype.map.call(ml.current.messages, (x) => x);
        let byMap = 'NO';
        try { m[0].content = 'x' } catch (e) { byMap = e instanceof TypeError && e.message === ${J(MESSAGES_READ_ONLY)} ? 'T' : 'X' }
        const v = Object.prototype.valueOf.call(ml.current);
        let byValueOf = 'NO';
        try { v.run.step = 99 } catch (e) { byValueOf = e instanceof TypeError ? 'T' : 'X' }
        let caught = 'NO';
        try { ml.current.run.step = 99 } catch (e) { caught = (e instanceof TypeError && e.constructor === TypeError && e.message === ${J(CURRENT_READ_ONLY)}) ? 'T' : 'X' }
        return {
            byDescriptor, bySlice, byMap, byValueOf, caught,
            dValue: d.value === ml.current.run, dWritable: d.writable, dConfigurable: d.configurable, dEnumerable: d.enumerable,
            stepValue: d2.value, stepWritable: d2.writable, stepConfigurable: d2.configurable,
            lenValue: dLen.value, lenWritable: dLen.writable,
            protoObj: Object.getPrototypeOf(ml.current) === Object.prototype,
            protoRun: Object.getPrototypeOf(ml.current.run) === Object.prototype,
            protoMsgs: Object.getPrototypeOf(ml.current.messages) === Array.prototype,
            ctorObj: ml.current.run.constructor === Object,
            ctorArr: ml.current.messages.constructor === Array,
            frozen: Object.isFrozen(ml.current) && Object.isFrozen(ml.current.run) && Object.isFrozen(ml.current.messages),
            sealed: Object.isSealed(ml.current.run), extensible: Object.isExtensible(ml.current.run),
            ownNames: Object.getOwnPropertyNames(ml.current.messages).join(','),
            hasOwn: Object.prototype.hasOwnProperty.call(ml.current.run, 'step'),
            tag: Object.prototype.toString.call(ml.current) + ' ' + Object.prototype.toString.call(ml.current.messages),
            sliceLen: a.length, sliceSame: a[0] === ml.current.messages[0],
            keys: Object.keys(ml.current).slice().sort().join(','),
            sameVal: v === ml.current,
        };
    }`);
    assert.deepEqual(out, {
        byDescriptor: "T", bySlice: "T", byMap: "T", byValueOf: "T", caught: "T",
        dValue: true, dWritable: false, dConfigurable: false, dEnumerable: true,
        stepValue: 3, stepWritable: false, stepConfigurable: false,
        lenValue: 2, lenWritable: false,
        protoObj: true, protoRun: true, protoMsgs: true,
        ctorObj: true, ctorArr: true,
        frozen: true, sealed: true, extensible: false,
        ownNames: "0,1,length",
        hasOwn: true,
        tag: "[object Object] [object Array]",
        sliceLen: 2, sliceSame: true,
        keys: "debug,log,messages,meta,run,usage",
        sameVal: true,
    });

    const snap = makeSnap();
    const survey = surveyOn(snap);
    const res = await surveyOut(survey, `{
        const j = JSON.stringify(ml.current);
        const src = String(ml.current.messages.map) + ' ' + String(ml.current.messages.slice);
        return { inert: src.includes('throw'), native: src.includes('[native code]'), noFn: !j.includes('function'),
            keys: Object.keys(ml.current).slice().sort().join(',') };
    }`);
    assert.deepEqual(res, { ok: true, value: { inert: true, native: false, noFn: true, keys: "debug,log,messages,meta,run,usage" } });
    const denied = await surveyOut(survey, `{ return ml.current.run.constructor; }`);
    assert.deepEqual(denied, { ok: false, cls: "Denied", error: "access to 'constructor' is not allowed" });
    const deniedCopy = await surveyOut(survey, `{ const r = { ...ml.current.run }; r.constructor = 1; return r.constructor; }`);
    assert.deepEqual(deniedCopy, { ok: false, cls: "Denied", error: "access to 'constructor' is not allowed" });
    const call = await surveyOut(survey, `{ const f = ml.current.messages.map; return f(); }`);
    assert.deepEqual(call, { ok: false, cls: "NotInDialect", error: "call target not allowed" });
});
