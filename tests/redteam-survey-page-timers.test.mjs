// redteam-survey-page-timers.test.mjs — a page that gives a read-only survey its own stalled or frozen timers: what the worker's silence cap must still do.

// The read-only interpreter takes setTimeout, clearTimeout and performance.now once, as its module loads in the page
// bundle (wait-clock.ts). A page that replaces them before injected.js runs gives the survey the page's versions, so the
// survey's own wait limit never fires. The worker's silence cap must still bound the step: ask the person once, tell the
// one survey, run the approved tool, and record the page as silent. The positive control is a page whose timers are
// intact (its survey limit shortened): the survey is refused at the page's own limit and the worker's cap never fires.
// A page that blocks its main thread cannot be driven in node (the page and the test share one thread), and the built
// worker's silence cap has no override; the stalled-timer rows cover the worker-side bound.
import { test } from "node:test";
import assert from "node:assert/strict";
import { world } from "./offer-tools-harness.mjs";
import { TAB_PROBE_MS } from "../src/sw/page-reachable.ts";
import { SURVEY_WAIT_MS } from "../src/readonly-exec/limits.ts";

const T = { timeout: 60000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
/** The approved tool's value, produced only on the page's second read of `document.late`. */
const APPROVED = "APPROVED-E4-VALUE";

// The page's own timers, set before injected.js loads. `asked` records every delay the shared context's scripts ask for:
// the page's interpreter and the content script's relay both run in it here.
const TIMERS = {
    // The page's timers are intact; only the survey's limit is shortened so the page's own refusal comes at once.
    intact: `{
        const t = setTimeout;
        globalThis.__asked = [];
        globalThis.setTimeout = (f, ms, ...a) => { globalThis.__asked.push(ms); return t(f, ms === ${SURVEY_WAIT_MS} ? 20 : ms, ...a); };
    }`,
    // The page took setTimeout and clearTimeout first, and its timer never fires.
    stalled: `{
        globalThis.__asked = [];
        globalThis.setTimeout = (f, ms) => { globalThis.__asked.push(ms); return 0; };
        globalThis.clearTimeout = () => {};
    }`,
    // The page took the clock first: performance.now reads 0 forever, so a wait that ends by its timer never ends.
    frozen: `{
        const t = setTimeout;
        globalThis.__asked = [];
        globalThis.setTimeout = (f, ms, ...a) => { globalThis.__asked.push(ms); const h = t(f, ms, ...a); h.unref?.(); return h; };
        let reads = 0;
        globalThis.__clockReads = () => reads;
        globalThis.performance = { now: () => { reads++; return 0; } };
    }`,
};

/**
 * The person's run of one read-only exec survey on a page whose timers are as `mode` says. The worker's probe delay is
 * shortened to 2 ms until the tell goes out, never the cap it adds up (PAGE_SILENCE_CAP_MS / TAB_PROBE_MS probes).
 * `document.late` is a thenable whose first read never resolves (the survey's wait) and whose second resolves to
 * APPROVED (the approved tool's run of the same script).
 * @returns what the worker sent and told, what the run asked and produced, and the page's own timer requests
 */
async function pageTimerRun(mode) {
    const told = [], events = [];
    let w;
    w = world({
        script: [{ name: "exec", args: { js: "return document.late" } }],
        onDebug: (_tabId, msg) => { if (msg?.event) events.push(plain(msg.event)); },
        onAdopt: async (tabId, msg) => plain(await w.state.pages.get(tabId).fireRuntimeMessage(plain(msg), {})),
        onToolCall: async (tabId, msg) => {
            const p = msg.payload ?? {};
            if (p.name !== "exec" || p.precheck || p.renderOnly) return undefined;
            return plain(await w.state.pages.get(tabId).fireRuntimeMessage(plain(msg), {}));
        },
    });
    const page = w.join(7, { beforeInjected: TIMERS[mode] });
    page.pageRun(`document.late = { used: false, then(ok) { if (this.used) ok(${JSON.stringify(APPROVED)}); this.used = true; } };`);
    // pin: only the worker's probe delay is shortened to 2 ms until the tell goes out; the cap is the sum of the probes and is not shortened.
    const set = w.bg.context.setTimeout, tabs = w.bg.context.chrome.tabs, send = tabs.sendMessage;
    w.bg.context.setTimeout = (fn, ms, ...a) => set(fn, ms === TAB_PROBE_MS && told.length === 0 ? 2 : ms, ...a);
    tabs.sendMessage = async (id, msg, ...rest) => {
        if (msg?.type === "CANCEL_TOOL_IN_PAGE") told.push(plain(msg.payload));
        return send.call(tabs, id, msg, ...rest);
    };
    const t0 = Date.now();
    const hash = await w.personRun();
    const elapsed = Date.now() - t0;
    const asked = JSON.parse(page.pageRun("JSON.stringify(globalThis.__asked ?? [])"));
    const clockReads = mode === "frozen" ? Number(page.pageRun("globalThis.__clockReads()")) : 0;
    const routing = (await w.log()).filter((r) => r.run === hash && r.subsystem === "routing" && r.kind === "readonly-page").map((r) => r.reason);
    const bodies = JSON.stringify(plain(w.state.bodies));
    const surveys = w.state.toolSends.map((t) => plain(t.msg.payload ?? {})).filter((p) => p.readonlyTry === true && p.name === "exec").map((p) => p.survey);
    return {
        hash, elapsed, told, asked, clockReads, routing, bodies, surveys,
        asks: events.filter((e) => e.awaitingApproval).length,
    };
}

// --- the worker's silence cap: a page that owns its timers ---

test("control: with the page's timers intact its own survey limit refuses the survey, and the worker's cap never fires", T, async () => {
    const r = await pageTimerRun("intact");
    assert.ok(r.asked.includes(SURVEY_WAIT_MS), `the survey asked the page for its wait limit: ${JSON.stringify(r.asked)}`);
    assert.deepEqual(r.told, [], "the page answered at its own limit, so no tell was sent");
    assert.deepEqual(r.routing, ["refused-in-page"], "the refusal came from the page, not the silence cap");
    assert.equal(r.asks, 1, "the person was asked once, for the approved run");
    assert.ok(r.bodies.includes(APPROVED), "the approved tool ran and its value reached the model");
});

test("a page that stalled setTimeout before injected.js loaded cannot hold the step past the worker's cap", T, async () => {
    const r = await pageTimerRun("stalled");
    assert.ok(r.asked.includes(SURVEY_WAIT_MS), `the survey's wait asked the page's stalled timer for its limit: ${JSON.stringify(r.asked)}`);
    assert.equal(r.surveys.length, 1, "the worker sent one survey");
    assert.equal(typeof r.surveys[0], "string");
    assert.ok(r.surveys[0].length > 0 && r.surveys[0] !== r.hash, "the survey id is its own string");
    assert.deepEqual(r.told, [{ runId: r.hash, survey: r.surveys[0] }], "the cap told exactly the one survey it sent");
    assert.equal(r.asks, 1, "the person was asked once at the cap");
    assert.deepEqual(r.routing, ["page-silent"], "the call is recorded as a page that did not answer");
    assert.ok(r.bodies.includes(APPROVED), "the approved tool ran and its value reached the model");
    assert.ok(r.elapsed < 20_000, `the step ended at the shortened cap, not at the page's stalled limit (${r.elapsed} ms)`);
});

test("a page that froze performance.now before injected.js loaded cannot hold the step past the worker's cap", T, async () => {
    const r = await pageTimerRun("frozen");
    assert.ok(r.clockReads > 0, "the survey read the page's frozen clock");
    assert.ok(r.asked.includes(SURVEY_WAIT_MS), `the survey's wait asked for its limit: ${JSON.stringify(r.asked)}`);
    assert.equal(r.surveys.length, 1, "the worker sent one survey");
    assert.deepEqual(r.told, [{ runId: r.hash, survey: r.surveys[0] }], "the cap told exactly the one survey it sent");
    assert.equal(r.asks, 1, "the person was asked once at the cap");
    assert.deepEqual(r.routing, ["page-silent"], "the call is recorded as a page that did not answer");
    assert.ok(r.bodies.includes(APPROVED), "the approved tool ran and its value reached the model");
    assert.ok(r.elapsed < 20_000, `the step ended at the shortened cap, not at the page's frozen clock (${r.elapsed} ms)`);
});
