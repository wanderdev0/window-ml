// survey-hints.test.mjs — the result hints that name a survey tool (src/tools/survey-hints.ts, slice 1b of
// docs/spec/FUNCTION_SURFACE.md): with every tool offered each reads as it did before, byte for byte; with a survey
// tool missing it names only what the run has; and every site that words one asks the run's offer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { SURVEY_HINTS, OFFERS_ALL, offerOf } = await import("../src/tools/survey-hints.ts");
const { builtinTools, hasFunctionForm } = await import("../src/tools/tool-registry.ts");
const { toolContext } = await import("../src/tools/tool-exec.ts");
const { assembleRun } = await import("../src/agent/run-assembly.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");

/** The names a hint checks against the offer: every builtin with a function form, read from the registry. */
const DROPPABLE = builtinTools().filter((d) => d.fn).map((d) => d.name);
const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

/** Each kind as the sites call it, with the tools its text names. */
const KINDS = [
    { kind: "resee", names: ["look", "findByText"], call: (has) => SURVEY_HINTS.resee("the result", has) },
    { kind: "resee (scroll)", names: ["look", "countMatches", "findByText"], call: (has) => SURVEY_HINTS.resee("any newly loaded content", has, ["look", "countMatches", "findByText"]) },
    { kind: "readNext", names: ["look", "findByText"], call: (has) => SURVEY_HINTS.readNext(has) },
    { kind: "where", names: ["pageInfo"], call: (has) => SURVEY_HINTS.where(has) },
    { kind: "afterNav", names: ["look", "findByText"], call: (has) => SURVEY_HINTS.afterNav(has) },
    { kind: "legend", names: ["click", "type", "findByText"], call: (has) => SURVEY_HINTS.legend(has) },
];

/** Every subset of a list. */
const subsets = (xs) => xs.reduce((acc, x) => acc.concat(acc.map((s) => [...s, x])), [[]]);

// --- every tool offered: today's text, byte for byte ---

test("with every tool offered, each kind reads as the literal it replaced", () => {
    // The literals as they stood on main before slice 1b, written out.
    assert.equal(SURVEY_HINTS.resee("the result", OFFERS_ALL), "Re-run look/findByText to see the result.");
    assert.equal(SURVEY_HINTS.resee("the updated page", OFFERS_ALL), "Re-run look/findByText to see the updated page.");
    assert.equal(SURVEY_HINTS.resee("any updates", OFFERS_ALL), "Re-run look/findByText to see any updates.");
    assert.equal(SURVEY_HINTS.resee("any newly loaded content", OFFERS_ALL, ["look", "countMatches", "findByText"]), "Re-run look/countMatches/findByText to see any newly loaded content.");
    assert.equal(SURVEY_HINTS.readNext(OFFERS_ALL), " — read it with look/findByText next");
    assert.equal(SURVEY_HINTS.where(OFFERS_ALL), "check where you are (pageInfo) before acting");
    assert.equal(SURVEY_HINTS.afterNav(OFFERS_ALL), "Verify the CURRENT page (look / findByText)");
    assert.equal(SURVEY_HINTS.legend(OFFERS_ALL), "(use these selectors with click/type/findByText)");
});

test("a context with no offer words every hint as if everything were offered", () => {
    assert.equal(offerOf(undefined), OFFERS_ALL);
    assert.equal(offerOf({}), OFFERS_ALL);
    assert.equal(offerOf({ hasTool: () => false })("findByText"), false);
    assert.equal(offerOf({ hasTool: () => false, offers: () => true })("findByText"), true, "the run's whole offer wins over the realm's toolset");
});

// --- enumerated: each kind over the has-states of the droppable tools it names, with exec offered or not ---

test("each kind, over every has-state of its droppable names × exec: names only what the run has, exec only when offered", () => {
    let states = 0;
    for (const k of KINDS) {
        const droppable = k.names.filter(hasFunctionForm);
        assert.ok(droppable.length, `${k.kind} names a droppable tool`);
        for (const present of subsets(droppable)) for (const exec of [false, true]) {
            const has = (n) => (n === "exec" ? exec : !droppable.includes(n) || present.includes(n));
            const text = k.call(has);
            const label = `${k.kind} with ${JSON.stringify(present)}, exec ${exec}`;
            for (const n of DROPPABLE) if (!has(n)) assert.ok(!new RegExp(`\\b${n}\\b`).test(text), `${label}: names ${n}: ${text}`);
            for (const n of k.names) if (!hasFunctionForm(n)) assert.ok(text.includes(n), `${label}: ${n} is not droppable and stays verbatim: ${text}`);
            const lacks = present.length < droppable.length;
            assert.equal(/\bexec\b/.test(text), lacks && exec, `${label}: exec named exactly when it stands in: ${text}`);
            if (!lacks) assert.equal(text, k.call(OFFERS_ALL), `${label}: all offered → today's text`);
            assert.doesNotMatch(text, / {2}/, `${label}: no padding`);
            states++;
        }
    }
    assert.equal(states, 2 * (2 + 4 + 2 + 2 + 2 + 2));
});

test("the accepted code forms, with every survey tool absent and exec offered", () => {
    const has = (n) => !hasFunctionForm(n);
    assert.equal(SURVEY_HINTS.resee("the result", has), "Re-run look or survey again in exec to see the result.");
    assert.equal(SURVEY_HINTS.resee("any newly loaded content", has, ["look", "countMatches", "findByText"]), "Re-run look or survey again in exec to see any newly loaded content.");
    assert.equal(SURVEY_HINTS.readNext(has), " — read it with look or an exec survey next");
    assert.equal(SURVEY_HINTS.afterNav(has), "Verify the CURRENT page (look, or survey it in exec)");
    assert.equal(SURVEY_HINTS.legend(has), "(use these selectors with click/type, or in exec)");
    assert.match(SURVEY_HINTS.where(has), /^check where you are \(`[^`]+` in exec\) before acting$/);
});

test("exec absent too: resee reads \"Re-run look to see {X}.\", and no assembled run reaches that state", async () => {
    const none = (n) => !hasFunctionForm(n) && n !== "exec";
    assert.equal(SURVEY_HINTS.resee("the result", none), "Re-run look to see the result.");
    // The function surface drops a tool only when exec is offered (dropsFromOffer), so a run lacking a survey tool
    // has exec: over every composition the switch can meet, none lacks both.
    const ml = workerMl("https://example.com/");
    const all = [...ml.domTools, ml.clickTool(), ml.typeTool(), ml.pythonTool(), ml.chatMetaTool(), ml.fetchTool(), ml.navigateTool({ crossOrigin: true })];
    let runs = 0;
    for (const functionSurface of [false, true]) for (const autoRO of [false, true]) for (const unattended of [false, true]) for (const answer of [false, true]) {
        const m = { ...ml, config: async () => ({ autoApproveReadonly: autoRO }), _modelVision: async () => null, _resolveVisionModel: async () => null };
        const asm = await assembleRun(m, "t", { tools: all, toolTokens: true, unattended, answer, functionSurface, navigate: true });
        const offered = new Set(asm.toolset.map((t) => t.name));
        const lacksSurvey = DROPPABLE.some((n) => !offered.has(n));
        assert.ok(!(lacksSurvey && !offered.has("exec")), `a survey tool and exec both absent: ${JSON.stringify({ functionSurface, autoRO, unattended, answer })}`);
        runs++;
    }
    assert.equal(runs, 16);
});

// --- the offer reaches the hint at every site ---

test("the delegated page leg words its hints from the filtered toolset", async () => {
    const ml = workerMl("https://example.com/");
    const all = [...ml.domTools, ml.clickTool(), ml.typeTool(), ml.pythonTool(), ml.chatMetaTool(), ml.fetchTool(), ml.navigateTool({ crossOrigin: true })];
    const m = { ...ml, config: async () => ({ autoApproveReadonly: true }), _modelVision: async () => null, _resolveVisionModel: async () => null };
    for (const functionSurface of [false, true]) {
        const asm = await assembleRun(m, "t", { tools: all, toolTokens: true, functionSurface, navigate: true });
        // The page leg's context is built from the run's byName (run-delegation.ts toolContext), which slice 1 pins to
        // the assembled toolset (rebuildFor → toolNames).
        const ctx = toolContext(Object.fromEntries(asm.toolset.map((t) => [t.name, t])));
        const text = SURVEY_HINTS.resee("the result", offerOf(ctx));
        assert.equal(text, functionSurface ? "Re-run look or survey again in exec to see the result." : "Re-run look/findByText to see the result.");
    }
});

test("a worker-run tool's context carries the run's whole offer, not only the tools the worker runs", () => {
    const local = src("src/sw/sw-local-tools.ts");
    assert.match(local, /offered: p\.tools\.map\(\(t\) => t\.name\)/, "a resumed run registers its whole offer");
    assert.match(local, /offers: \(n: string\) => offered\.includes\(n\)/, "the worker's context answers from it");
    assert.match(src("src/sw/sw-run-start.ts"), /visionModel: asm\.runVisionModel, offered: names \}/, "a fresh run registers its whole offer");
    assert.match(src("src/sw/sw-run-host.ts"), /const offered = \(name: string\): boolean => p\.tools\.some/, "the run host reads the run's tools");
    assert.match(src("src/sw/sw-run-host.ts"), /hasTool: offered \}, tabUrlNow\)/, "the worker's verify gets them");
});

test("every site that words a hint asks the run's offer", () => {
    const at = [
        ["src/tools/builtin-tools.ts", /SURVEY_HINTS\.resee\("the result", offerOf\(ctx\)\)/g, 2],
        ["src/tools/builtin-tools.ts", /SURVEY_HINTS\.readNext\(offerOf\(ctx\)\)/g, 2],
        ["src/tools/builtin-tools.ts", /offerOf\(ctx\)\);/g, 3],   // the legend of look, locate and a verify
        ["src/tools/tools.ts", /SURVEY_HINTS\.resee\("[a-z ]+", offerOf\(ctx\)/g, 3],
        ["src/sw/worker-verify.ts", /SURVEY_HINTS\.resee\("the result", offerOf\(ctx\)\)/g, 1],
        ["src/sw/sw-run-host.ts", /SURVEY_HINTS\.(afterNav|where)\(offered\)/g, 2],
        ["src/dom/legend.ts", /SURVEY_HINTS\.legend\(has\)/g, 1],
    ];
    for (const [f, re, n] of at) assert.equal((src(f).match(re) || []).length, n, `${f}: ${re}`);
});
