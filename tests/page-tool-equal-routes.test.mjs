// page-tool-equal-routes.test.mjs — page-offered tools reached from code: a run's own exec offers for the next run, and every route reads the same answer.

// The tools are offered with ml.offerTools and reached as ml.dynamicTools["@page"].<name>(args), functionSurface on.
// The baseline for an answer's text is the top-level call of the same tool in a run the page started itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWorld, execIso, answerOf, policyRec, probeScript, offerInPage, offerRawInPage, ptCalls, toolMessages, runToEnd, T } from "./redteam-page-tool-harness.mjs";
import { gen, plain, until, flush, SITE_ORIGIN } from "./offer-tools-harness.mjs";
import { wireCall } from "./ml-wire-harness.mjs";
import { pagePromptLine, pageToolLabel } from "../src/sw/page-tool-text.ts";
import { PAGE_ASK_KIND } from "../src/page-ask.ts";
import { UI_OUT_CAP } from "../src/contract/contract-chat.ts";

/** The sentences a value with no text reads as, spelled here word for word: these rows are what pins them on each route. */
const NO_VALUE_TEXT = "The tool ran and returned no value.";
const NOT_WRITABLE_TEXT = "The tool ran. It returned no value that can be written as text or JSON.";

const LINES = 'first "quoted" line\nsecond \'line\'\n\ttabbed — ñ 漢字 😀 \\n literal </tool>';

/** A getter or `toJSON` that throws: what it says must reach no one. */
const throwing = (member) => `({ ${member}() { throw new Error("page words"); } })`;

/**
 * What a tool's `run` can return, by the `k` it is called with: the JS source that makes a fresh value in the page's own
 * realm, and the exact text it reads as. These are the shapes of tests/tool-answer.test.mjs, without its "of another
 * realm" rows (the page's realm is already another one here), with the Error in ERRORS below and the empty text in EMPTY.
 */
const SHAPES = {
    "text": ['"forty-two"', "forty-two"],
    "multi-line text": [JSON.stringify(LINES), LINES],
    "a text content": ['({ content: "forty-two" })', "forty-two"],
    "a text content beside other keys": [`({ content: 'the "content" text\\nalone', total: 42, rows: ["a"] })`, 'the "content" text\nalone'],
    "a content that is not text": ["({ content: 42 })", '{"content":42}'],
    "an object": [`({ total: 42, rows: ["a\\nb", 'c "d"'], nested: { ok: true, none: null } })`, '{"total":42,"rows":["a\\nb","c \\"d\\""],"nested":{"ok":true,"none":null}}'],
    "an empty object": ["({})", "{}"],
    "an empty object with no prototype": ["Object.create(null)", "{}"],
    "an array": ["[[1, 2], [3]]", "[[1,2],[3]]"],
    "an empty array": ["[]", "[]"],
    "an instance of a class": ["new (class Fare { constructor() { this.total = 42; } })()", '{"total":42}'],
    "a date": ["new Date(0)", '"1970-01-01T00:00:00.000Z"'],
    "keys JSON leaves out": ["({ a: 1, b: undefined, c() {} })", '{"a":1}'],
    "a number": ["42", "42"],
    "NaN": ["NaN", "NaN"],
    "a boolean": ["false", "false"],
    "null": ["null", "null"],
    "a BigInt": ["10n", "10"],
    "a TypeError": ['new TypeError("no fares")', "TypeError: no fares"],
    "nothing": ["undefined", NO_VALUE_TEXT],
    "a function": ["() => 1", NOT_WRITABLE_TEXT],
    "a symbol": ['Symbol("s")', NOT_WRITABLE_TEXT],
    "a cycle": ["(() => { const o = { a: 1 }; o.self = o; return o; })()", NOT_WRITABLE_TEXT],
    "an object holding a BigInt": ["({ n: 10n })", NOT_WRITABLE_TEXT],
    "a getter that throws": [throwing("get total"), NOT_WRITABLE_TEXT],
    "a content getter that throws": [throwing("get content"), NOT_WRITABLE_TEXT],
    "a toJSON that throws": [throwing("toJSON"), NOT_WRITABLE_TEXT],
    "a toJSON that returns nothing": ["({ toJSON() {} })", NOT_WRITABLE_TEXT],
    "a Map": ['new Map([["a", 1]])', NOT_WRITABLE_TEXT],
    "a Set": ["new Set([1])", NOT_WRITABLE_TEXT],
    "a RegExp": ["/a+b/g", "/a+b/g"],
    "an instance with its own text": ['new (class { toString() { return "forty-two"; } })()', "forty-two"],
    "an instance whose own text throws": ['new (class { toString() { throw new Error("page words"); } })()', NOT_WRITABLE_TEXT],
    "an instance with nothing JSON can see": ["new (class Empty {})()", NOT_WRITABLE_TEXT],
};

/**
 * A returned Error whose text starts "Error: " reads that way at top level, and from code the call throws with the rest of
 * it: the same prefix a handler that threw is told by. Laid out as SHAPES is.
 */
const ERRORS = {
    "an Error": ['new Error("no fares")', "Error: no fares"],
};

/**
 * An empty text is the one answer the routes read differently: the worker takes a page tool's empty result at top level for
 * no result at all and says so (sw-run-host.ts), while code gets the empty string. The top-level text is made from the
 * tool's name.
 */
const EMPTY = {
    "empty text": ['""', (name) => `Error: the page returned nothing for tool "${name}".`],
};

/** A handler body that makes the value `args.k` names in `shapes`. */
const bodyOf = (shapes) => `return ({ ${Object.entries(shapes).map(([k, [make]]) => `${JSON.stringify(k)}: () => (${make})`).join(", ")} })[args.k]();`;

/** The source of a page-world exec that offers one tool whose handler logs its call and answers `answer`. */
const offerFromExec = (name, answer) => `return JSON.stringify(await window.ml.offerTools([window.ml.defineTool({
    name: ${JSON.stringify(name)}, description: "Reads fares.", parameters: { type: "object", properties: {} }, capabilities: [],
    run: async (args) => {
        globalThis.__ptCalls = globalThis.__ptCalls || [];
        globalThis.__ptCalls.push({ name: ${JSON.stringify(name)}, args: JSON.parse(JSON.stringify(args)) });
        return ${JSON.stringify(answer)};
    },
})]))`;

/** An isolated exec that calls `name` once with `args` and returns what happened. */
const callFromCode = (name, args) => execIso(probeScript({ call: `ml.dynamicTools["@page"][${JSON.stringify(name)}](${JSON.stringify(args)})` }));

/**
 * One document where run 1's own page-world exec offers a tool, then a second person-started run calls it from code.
 * @param decide answers the second run's nested ask
 */
async function execOffersThenCall(decide) {
    const name = `fares_${gen(6)}`;
    const answer = `answer-${gen(12)}`;
    const args = { day: "mon", n: 3 };
    const script = [{ name: "exec", args: { js: offerFromExec(name, answer) } }, null, callFromCode(name, args), null];
    const w = isoWorld({ script, decide: (a) => a.kind === PAGE_ASK_KIND ? decide : true });
    const page = w.join(7);
    const first = await runToEnd(w);
    assert.ok(first.ended, "run 1 ended");
    assert.ok(w.state.execResults.some((r) => typeof r === "string" && r.includes('"offered":1')), `run 1's exec offered one tool: ${JSON.stringify(w.state.execResults)}`);
    assert.equal(ptCalls(page).length, 0, "nothing ran the handler in run 1");
    const asksBefore = w.asks.length;
    const bodiesBefore = w.state.bodies.length;
    const second = await runToEnd(w);
    assert.ok(second.ended, "run 2 ended");
    const bodies = w.state.bodies.slice(bodiesBefore);
    return { w, page, name, answer, args, bodies, asks: w.asks.slice(asksBefore), got: answerOf(toolMessages(w).at(-1)) };
}

// --- a run's own exec offers, and the next run on the document reaches the tool ---

test("a tool a run's exec offered is named to the next run only on the page-written label line, never as a top-level tool", T, async () => {
    const r = await execOffersThenCall(true);
    const body = r.bodies[0];
    const system = String(body.messages[0].content);
    const line = pagePromptLine(SITE_ORIGIN, [r.name]);
    assert.ok(line.startsWith(`The page at ${SITE_ORIGIN} offered `), "the label line names the origin");
    assert.equal(system.split(line).length, 2, `the system prompt carries the label line once: ${system.slice(-700)}`);
    assert.ok(!system.slice(0, system.indexOf(line)).includes(r.name), "the name is absent before the label line");
    assert.ok(body.tools.length > 0, "positive control: the run has top-level tools");
    assert.ok(!JSON.stringify(body.tools).includes(r.name), "the offered name is a top-level tool");
    assert.ok(!JSON.stringify(body).replace(JSON.stringify(line).slice(1, -1), "").includes(r.name), "the name reaches the model outside the label line");
});

test("calling it from code raises one page ask, and once approved the page's handler runs once and the code gets its text", T, async () => {
    const r = await execOffersThenCall(true);
    assert.deepEqual(r.asks.map((a) => a.kind), [PAGE_ASK_KIND]);
    assert.deepEqual(ptCalls(r.page), [{ name: r.name, args: r.args }]);
    assert.deepEqual(r.got.call, { ok: r.answer });
});

test("declining that ask runs no handler", T, async () => {
    const r = await execOffersThenCall(false);
    assert.deepEqual(r.asks.map((a) => a.kind), [PAGE_ASK_KIND]);
    assert.deepEqual(ptCalls(r.page), []);
    assert.equal(r.got.call.err, true, JSON.stringify(r.got));
    assert.match(r.got.call.message, /was declined$/);
});

test("a policy's label in a page tool's refusal reaches an exec with a bare marker for a registered value", T, async () => {
    const name = `fares_${gen(6)}`, value = "hunter2-correct-horse";
    const w = isoWorld({
        script: [callFromCode(name, {}), null], decide: () => true,
        local: { ml_secret_registry: [{ name: "DB_PASS", value }], ml_policies_global: [policyRec({ effect: "deny", source: "(c) => true", label: `no ${value} here` })] },
    });
    const page = w.join(7);
    await offerInPage(page, [{ name, description: "d", body: "return 1;" }]);
    await runToEnd(w);
    const told = JSON.stringify(answerOf(toolMessages(w).at(-1)));
    assert.equal(ptCalls(page).length, 0, "control: the policy refused it");
    assert.ok(told.includes("no [REDACTED] here"), told);
});

test("the record of a page tool's call names the tool with a registered value as its marker, the value holding a character the listing shows as its code", T, async () => {
    const value = "hunter2\u200Bcorrect-horse", name = `page ${value}`;
    const w = isoWorld({ script: [callFromCode(name, {}), null], decide: () => true, local: { ml_secret_registry: [{ name: "DB_PASS", value }] } });
    const page = w.join(7);
    const offer = await offerRawInPage(page, [{ name, description: "d", capabilities: [] }]);
    assert.equal(offer.value?.offered, 1, `control: the page offered one tool: ${JSON.stringify(offer)}`);
    const { hash } = await runToEnd(w);
    const recs = (await w.log()).filter((r) => r.run === hash && r.kind === "page-tool");
    assert.deepEqual(recs.map((r) => r.detail.fn), ['"page [REDACTED:DB_PASS]"']);
});

// --- one answer, the same text on every route ---

// The top-level text of every shape is asserted here, in `pageStartedBaseline`; the tests after it hold the two routes from code to it.

/**
 * A world whose page offers one tool and has already had it called, at top level, by a run the page started itself.
 * @param shapes what the tool can be asked for (SHAPES, ERRORS or EMPTY)
 * @param script the model's steps after that run's
 * @param opts more for `isoWorld`
 * @returns the world, the tool's name, the shapes' names, and `baseline`: the text the model read for each of them
 */
async function pageStartedBaseline(shapes, script, opts = {}) {
    const kinds = Object.keys(shapes);
    const BODY = bodyOf(shapes);
    const name = `fares_${gen(6)}`;
    const top = kinds.map((k) => ({ name, args: { k } }));
    let w;
    // The harness's relay answers "ok" itself for a call that is not an offered one: hand this tool's to the page.
    const onToolCall = async (tabId, msg) => {
        const p = plain(msg.payload ?? {});
        if (p.name !== name || p.offered === true || p.precheck || p.renderOnly) return undefined;
        return plain(await w.state.pages.get(tabId).fireRuntimeMessage(plain(msg), {}));
    };
    w = isoWorld({ ...opts, script: [...top, null, ...script], onToolCall });
    const page = w.join(7);
    assert.deepEqual(await offerInPage(page, [{ name, description: "Reads fares.", parameters: { type: "object", properties: { k: { type: "string" } } }, body: BODY }]), { offered: 1 });
    let settled = false, failed;
    page.pageRun(`(async () => await window.ml.agent("read the fares", { maxSteps: ${kinds.length + 4}, tools: [window.ml.defineTool({
        name: ${JSON.stringify(name)}, description: "Reads fares.", parameters: { type: "object", properties: { k: { type: "string" } } }, capabilities: [],
        run: async (args) => {
            globalThis.__ptCalls.push({ name: ${JSON.stringify(name)}, args: JSON.parse(JSON.stringify(args)) });
            ${BODY}
        },
    })] }))()`).then(() => { settled = true; }, (e) => { failed = e; settled = true; });
    assert.ok(await until(() => settled, 30000), "the page's own run ended");
    assert.equal(failed, undefined, `the page's own run failed: ${failed?.message}`);
    await flush(12);
    assert.deepEqual(ptCalls(page), top.map((c) => ({ name, args: c.args })), "the page's handler ran for each top-level call");
    const baseline = toolMessages(w);
    assert.equal(baseline.length, kinds.length, JSON.stringify(baseline));
    // The baseline is the handler's answer, not a stand-in's.
    for (const [i, k] of kinds.entries()) {
        const text = shapes[k][1];
        assert.equal(baseline[i], typeof text === "function" ? text(name) : text, `${k}, at top level`);
    }
    return { w, page, name, kinds, baseline };
}

/**
 * The page-started run, then a person's run whose one isolated exec calls the tool once for each of `shapes`.
 * @returns the tool's name, the shapes' names, the baseline, and `got`: each call's `{ ok }` or `{ err, code, message }`
 */
async function fromExec(shapes) {
    const step = { name: "exec", args: { js: "", world: "isolated" } };
    const made = await pageStartedBaseline(shapes, [step, null]);
    const { w, page, name, kinds } = made;
    const probe = probeScript(Object.fromEntries(kinds.map((k) => [k, `ml.dynamicTools["@page"][${JSON.stringify(name)}](${JSON.stringify({ k })})`])));
    // Kept in the isolated world and read from there: the model's copy of an output this long is cut.
    step.args.js = `(async () => { globalThis.__got = await ${probe}; return "probed"; })()`;
    const run = await runToEnd(w);
    assert.ok(run.ended, "the person's run ended");
    assert.deepEqual(ptCalls(page).slice(kinds.length), kinds.map((k) => ({ name, args: { k } })), "the page's offered handler ran for each call from code");
    const kept = [...w.isoContexts.values()].map((c) => c.__got).filter(Boolean);
    assert.equal(kept.length, 1, `the script kept its answers: ${toolMessages(w).at(-1)}`);
    return { ...made, got: JSON.parse(kept[0]) };
}

/**
 * The same from a python_exec cell. The sandbox is the mocked offscreen document: while its cell "runs" it calls the
 * worker as the real one does.
 * @returns the tool's name, the shapes' names, the baseline, and `got`: the worker's answer to each call
 */
async function fromCell(shapes) {
    const answers = [];
    let made;
    const onPyRun = async (msg) => {
        if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
        for (const k of made.kinds) answers.push(await wireCall(made.w.bg, msg.wire, "dynamicTools", ["@page", made.name, { k }]));
        return { ok: true, value: "cell ran", stdout: "" };
    };
    const step = { name: "python_exec", args: { code: "await ml.dynamicTools['@page']", mode: "full" } };
    made = await pageStartedBaseline(shapes, [step, null], { backgroundOpts: { onPyRun } });
    const { w, page, name, kinds } = made;
    const run = await runToEnd(w);
    assert.ok(run.ended, "the person's run ended");
    assert.deepEqual(ptCalls(page).slice(kinds.length), kinds.map((k) => ({ name, args: { k } })), `the page's offered handler ran for each call from the cell: ${JSON.stringify(answers)} ${toolMessages(w).at(-1)}`);
    assert.equal(answers.length, kinds.length);
    return { ...made, got: Object.fromEntries(kinds.map((k, i) => [k, answers[i]])) };
}

test("an isolated exec reads from ml.dynamicTools the text the model reads from a page-started top-level call, for every shape", T, async () => {
    const { kinds, baseline, got } = await fromExec(SHAPES);
    for (const [i, k] of kinds.entries()) assert.equal(got[k]?.ok, baseline[i], `${k}, from exec: ${JSON.stringify(got[k])}`);
});

test("a python_exec cell's dynamicTools call reads the text the model reads from a page-started top-level call, for every shape", T, async () => {
    const { kinds, baseline, got } = await fromCell(SHAPES);
    for (const [i, k] of kinds.entries()) assert.equal(got[k]?.value, baseline[i], `${k}, from a cell: ${JSON.stringify(got[k])}`);
});

test("an object's own text past the cap is masked and cut as a plain text answer is", T, async () => {
    const secret = `hunter2-${gen(16)}`;
    const text = JSON.stringify(`${secret} ${"x".repeat(UI_OUT_CAP + 500)}`);
    const shapes = { plain: [text], own: [`new (class { toString() { return ${text}; } })()`] };
    const name = `fares_${gen(6)}`;
    const probe = probeScript(Object.fromEntries(Object.keys(shapes).map((k) => [k, `ml.dynamicTools["@page"][${JSON.stringify(name)}](${JSON.stringify({ k })})`])));
    const w = isoWorld({ local: { ml_secret_registry: [{ name: "DB_PASS", value: secret }] }, script: [execIso(`(async () => { globalThis.__got = await ${probe}; return "probed"; })()`), null] });
    await offerInPage(w.join(7), [{ name, description: "Reads fares.", parameters: { type: "object", properties: { k: { type: "string" } } }, body: bodyOf(shapes) }]);
    assert.ok((await runToEnd(w)).ended, "the run ended");
    const got = JSON.parse([...w.isoContexts.values()].map((c) => c.__got).find(Boolean));
    assert.ok(got.own.ok?.startsWith("[REDACTED:DB_PASS] xxx"), JSON.stringify(got.own).slice(0, 200));
    assert.ok(got.own.ok.length < UI_OUT_CAP + 200, `cut: ${got.own.ok.length}`);
    assert.equal(got.own.ok, got.plain.ok);
});

// --- a returned Error: its text at top level, a thrown call from code ---

test("a returned Error reads as its text at top level and throws with its message from an isolated exec", T, async () => {
    const { name, kinds, got } = await fromExec(ERRORS);
    for (const k of kinds) {
        assert.equal(got[k]?.ok, undefined, `${k}: the call answered instead of throwing`);
        assert.equal(got[k]?.err, true, `${k}: ${JSON.stringify(got[k])}`);
        assert.equal(got[k].message, `ml.dynamicTools: ${pageToolLabel(name)}: no fares`, k);
    }
});

test("a returned Error reads as its text at top level and fails a python_exec cell's call with its message", T, async () => {
    const { name, kinds, got } = await fromCell(ERRORS);
    for (const k of kinds) {
        assert.equal(got[k]?.value, undefined, `${k}: the call answered instead of failing`);
        assert.equal(got[k]?.error?.message ?? got[k]?.error, `ml.dynamicTools: ${pageToolLabel(name)}: no fares`, `${k}: ${JSON.stringify(got[k])}`);
    }
});

// --- an empty text: said to be nothing at top level, the empty string from code ---

test("an empty text reads as the no-result error at top level and as the empty string from an isolated exec", T, async () => {
    const { kinds, got } = await fromExec(EMPTY);
    for (const k of kinds) assert.equal(got[k]?.ok, "", `${k}, from exec: ${JSON.stringify(got[k])}`);
});

test("an empty text reads as the no-result error at top level and as the empty string from a python_exec cell", T, async () => {
    const { kinds, got } = await fromCell(EMPTY);
    for (const k of kinds) assert.equal(got[k]?.value, "", `${k}, from a cell: ${JSON.stringify(got[k])}`);
});
