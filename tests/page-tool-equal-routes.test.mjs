// page-tool-equal-routes.test.mjs — page-offered tools reached from code: a run's own exec offers for the next run, and every route reads the same answer.

// The tools are offered with ml.offerTools and reached as ml.dynamicTools["@page"].<name>(args), functionSurface on.
// The baseline for an answer's text is the top-level call of the same tool in a run the page started itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWorld, execIso, answerOf, probeScript, offerInPage, ptCalls, toolMessages, runToEnd, T } from "./redteam-page-tool-harness.mjs";
import { gen, plain, until, flush, SITE_ORIGIN } from "./offer-tools-harness.mjs";
import { wireCall } from "./ml-wire-harness.mjs";
import { pagePromptLine } from "../src/sw/page-tool-text.ts";
import { PAGE_ASK_KIND } from "../src/page-ask.ts";

/** The answers a tool gives, by the `k` it is called with: plain, multi-line with unicode and quotes, an object, and one with a text `content`. */
const ANSWERS = {
    plain: "forty-two fares",
    lines: 'first "quoted" line\nsecond \'line\'\n\ttabbed — ñ 漢字 😀 \\n literal </tool>',
    object: { total: 42, rows: ["a\nb", 'c "d"'], nested: { ok: true, none: null } },
    content: { content: 'the "content" text\nalone', total: 42 },
};
/** The text the model reads for each of ANSWERS. */
const TEXTS = { plain: ANSWERS.plain, lines: ANSWERS.lines, object: "[object Object]", content: ANSWERS.content.content };
const KINDS = Object.keys(ANSWERS);

/** A handler body that answers by `args.k` from ANSWERS. */
const BODY = `return (${JSON.stringify(ANSWERS)})[args.k];`;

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

// --- one answer, the same text on every route ---

/**
 * A world whose page offers one tool and has already had it called, at top level, by a run the page started itself.
 * @param script the model's steps after that run's
 * @param opts more for `isoWorld`
 * @returns the world, the tool's name, and `baseline`: the text the model read for each of KINDS
 */
async function pageStartedBaseline(script, opts = {}) {
    const name = `fares_${gen(6)}`;
    const top = KINDS.map((k) => ({ name, args: { k } }));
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
    page.pageRun(`(async () => await window.ml.agent("read the fares", { maxSteps: 8, tools: [window.ml.defineTool({
        name: ${JSON.stringify(name)}, description: "Reads fares.", parameters: { type: "object", properties: { k: { type: "string" } } }, capabilities: [],
        run: async (args) => {
            globalThis.__ptCalls.push({ name: ${JSON.stringify(name)}, args: JSON.parse(JSON.stringify(args)) });
            ${BODY}
        },
    })] }))()`).then(() => { settled = true; }, (e) => { failed = e; settled = true; });
    assert.ok(await until(() => settled, 10000), "the page's own run ended");
    assert.equal(failed, undefined, `the page's own run failed: ${failed?.message}`);
    await flush(12);
    assert.deepEqual(ptCalls(page), top.map((c) => ({ name, args: c.args })), "the page's handler ran for each top-level call");
    const baseline = toolMessages(w);
    assert.equal(baseline.length, KINDS.length, JSON.stringify(baseline));
    // The baseline is the handler's answer, not a stand-in's.
    for (const [i, k] of KINDS.entries()) assert.equal(baseline[i], TEXTS[k], `the ${k} answer at top level`);
    return { w, page, name, baseline };
}

test("an isolated exec reads from ml.dynamicTools the text the model reads from a page-started top-level call", T, async () => {
    const step = { name: "exec", args: { js: "", world: "isolated" } };
    const { w, page, name, baseline } = await pageStartedBaseline([step, null]);
    step.args.js = probeScript(Object.fromEntries(KINDS.map((k) => [k, `ml.dynamicTools["@page"][${JSON.stringify(name)}]({ k: ${JSON.stringify(k)} })`])));
    const run = await runToEnd(w);
    assert.ok(run.ended, "the person's run ended");
    assert.deepEqual(ptCalls(page).slice(KINDS.length), KINDS.map((k) => ({ name, args: { k } })), "the page's offered handler ran for each call from code");
    const got = answerOf(toolMessages(w).at(-1));
    for (const [i, k] of KINDS.entries()) assert.equal(got[k]?.ok, baseline[i], `the ${k} answer differs: ${JSON.stringify(got[k])}`);
});

test("a python_exec cell's dynamicTools call reads the text the model reads from a page-started top-level call", T, async () => {
    const answers = [];
    let made;
    // The sandbox is the mocked offscreen document: while its cell "runs" it calls the worker as the real one does.
    const onPyRun = async (msg) => {
        if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
        for (const k of KINDS) answers.push(await wireCall(made.w.bg, msg.wire, "dynamicTools", ["@page", made.name, { k }]));
        return { ok: true, value: "cell ran", stdout: "" };
    };
    const step = { name: "python_exec", args: { code: "await ml.dynamicTools['@page']", mode: "full" } };
    made = await pageStartedBaseline([step, null], { backgroundOpts: { onPyRun } });
    const { w, name } = made;
    const run = await runToEnd(w);
    assert.ok(run.ended, "the person's run ended");
    assert.deepEqual(ptCalls(made.page).slice(KINDS.length), KINDS.map((k) => ({ name, args: { k } })), `the page's offered handler ran for each call from the cell: ${JSON.stringify(answers)} ${toolMessages(w).at(-1)}`);
    assert.equal(answers.length, KINDS.length);
    for (const [i, k] of KINDS.entries()) assert.equal(answers[i].value, made.baseline[i], `the ${k} answer differs: ${JSON.stringify(answers[i])}`);
});
