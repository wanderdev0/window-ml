// function-surface.test.mjs — the function surface switch (docs/spec/FUNCTION_SURFACE.md): which builtins leave a
// worker-built run's offer, what the model reads with the switch on, that nothing changes with it off, and the guard
// that no model-facing text of a run names a droppable tool the run is not offered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const { DEFAULT_CONFIG, SETTING_PLACES } = await import("../src/contract/contract-config.ts");
const { builtinTools, dropsFromOffer, isBuiltinTool } = await import("../src/tools/tool-registry.ts");
const { assembleRun, composeSystemPrompt, modelFacing } = await import("../src/agent/run-assembly.ts");
const { AGENT_SYSTEM, STEP2_TOOLS, STEP2_CODE } = await import("../src/agent/prompts.ts");
const { EXEC_PREFER_TOOL, EXEC_SURVEY_NOTE } = await import("../src/tools/tool-details.ts");
const { CODE_SURVEY_REWORDS, withCodeSurvey } = await import("../src/tools/tools.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");

/** The tools slice 1 drops (Shane, option A). Written out, so a change to the registry's data changes this row too. */
const SEVEN = ["findByText", "interactives", "describeElement", "ancestors", "countMatches", "sampleText", "pageInfo"].sort();
/** Leaves only where the run can read `ml.current`: its form is that, not a page survey. */
const META = "chat_metadata";
/** The names the guard checks: every builtin with a function form, read from the registry. */
const DROPPABLE = builtinTools().filter((d) => d.fn).map((d) => d.name).sort();

/** The real builtin tools a worker-built run is assembled from. */
function realTools() {
    const ml = workerMl("https://example.com/");
    const tools = [...ml.domTools, ml.clickTool(), ml.typeTool(), ml.pythonTool(), ml.chatMetaTool(), ml.fetchTool(), ml.navigateTool({ crossOrigin: true })];
    return { ml, tools };
}

/** A run assembled the way the worker assembles one, over the given facts. */
async function assemble({ functionSurface, autoRO, toolTokens = true, unattended = false, answer = false, shell = false, selfIntrospection = true, current = true, tools }) {
    const { ml, tools: all } = realTools();
    const m = { ...ml, config: async () => ({ autoApproveReadonly: autoRO, selfIntrospection }), _modelVision: async () => null, _resolveVisionModel: async () => null };
    return assembleRun(m, "t", { tools: tools ? all.filter((t) => tools.includes(t.name)) : all, toolTokens, unattended, answer, shell, current, functionSurface, navigate: true });
}

// --- the switch: default, place, upgrade ---

test("functionSurface defaults OFF, and lives in DevTools Settings (Advanced → JavaScript)", () => {
    assert.equal(DEFAULT_CONFIG.functionSurface, false);
    assert.deepEqual(SETTING_PLACES.functionSurface, { tab: "advanced", section: "javascript" });
    const panel = readFileSync(new URL("../src/sidebar/settings/settings.tsx", import.meta.url), "utf8");
    assert.match(panel, /data-setting="functionSurface"/);
});

test("upgrade: settings stored before the switch existed read it as off, and assemble byte-identical text to a run without it", async () => {
    const old = JSON.parse(readFileSync(new URL("./fixtures/backup/settings-every-key-v1.json", import.meta.url), "utf8")).sync;
    assert.equal("functionSurface" in old, false, "the fixture predates the key");
    // chrome.storage.sync.get(DEFAULT_CONFIG) (getConfig) fills a missing key from the defaults; sw-run-start reads it so.
    const cfg = { ...DEFAULT_CONFIG, ...old };
    assert.equal(cfg.functionSurface === true, false);
    const { ml, tools } = realTools();
    const m = { ...ml, config: async () => ({ autoApproveReadonly: true }), _modelVision: async () => null, _resolveVisionModel: async () => null };
    const upgraded = await assembleRun(m, "t", { tools, toolTokens: true, navigate: true, functionSurface: cfg.functionSurface === true });
    const before = await assembleRun(m, "t", { tools, toolTokens: true, navigate: true });   // no such option at all: main's call
    assert.equal(upgraded.systemPrompt, before.systemPrompt);
    assert.equal(JSON.stringify(upgraded.toolDefs), JSON.stringify(before.toolDefs));
    for (const n of SEVEN) assert.ok(upgraded.byName[n], `${n} offered`);
});

// --- which builtins leave the offer (enumerated) ---

test("every builtin × switch × autoApproveReadonly × exec offered: the seven and chat_metadata drop, each only with its own conditions", () => {
    assert.deepEqual(DROPPABLE, [...SEVEN, META].sort(), "the registry's function forms are the seven and chat_metadata");
    let rows = 0;
    for (const d of builtinTools()) for (const functionSurface of [false, true]) for (const autoApproveReadonly of [false, true]) for (const exec of [false, true]) for (const hasCurrent of [false, true]) {
        const names = exec ? ["exec", d.name] : [d.name];
        const want = functionSurface && exec && ((autoApproveReadonly && SEVEN.includes(d.name)) || (hasCurrent && d.name === META));
        assert.equal(dropsFromOffer(d.name, { functionSurface, names, autoApproveReadonly, hasCurrent }), want, JSON.stringify({ name: d.name, functionSurface, autoApproveReadonly, exec, hasCurrent }));
        rows++;
    }
    assert.equal(rows, builtinTools().length * 16);
});

test("the default (switch off) drops nothing, whatever else holds", () => {
    const names = builtinTools().map((d) => d.name);
    for (const autoApproveReadonly of [false, true]) for (const n of names) {
        assert.equal(dropsFromOffer(n, { functionSurface: DEFAULT_CONFIG.functionSurface, names, autoApproveReadonly, hasCurrent: true }), false, n);
    }
});

test("a tool with no declaration (a site's own) never drops, whatever its name", () => {
    for (const n of ["myTool", "findByText2", "FindByText", "find_by_text", "", "exec "]) {
        assert.equal(isBuiltinTool(n), false, n);
        assert.equal(dropsFromOffer(n, { functionSurface: true, names: ["exec", n], autoApproveReadonly: true, hasCurrent: true }), false, n);
    }
});

test("an assembled run: the seven and chat_metadata leave only with the switch on and read-only exec auto-approved; the rest are untouched", async () => {
    const base = (await assemble({ functionSurface: false, autoRO: true })).toolset.map((t) => t.name);
    for (const functionSurface of [false, true]) for (const autoRO of [false, true]) {
        const got = (await assemble({ functionSurface, autoRO })).toolset.map((t) => t.name);
        const want = functionSurface && autoRO ? base.filter((n) => !DROPPABLE.includes(n)) : base;
        assert.deepEqual(got, want, JSON.stringify({ functionSurface, autoRO }));
    }
    // An unattended run with read-only exec off has no exec: nothing to survey with, so nothing drops.
    const noExec = await assemble({ functionSurface: true, autoRO: false, unattended: true });
    assert.equal(noExec.byName.exec, undefined);
    for (const n of DROPPABLE) assert.ok(noExec.byName[n], n);
});

test("chat_metadata stays offered when any one of its conditions is off, and leaves with the prompt naming ml.current", async () => {
    const on = { functionSurface: true, autoRO: true };
    const has = async (over, facts = {}) => { const a = await assemble({ ...on, ...over, ...facts }); return [!!a.byName[META], a.systemPrompt.includes("`ml.current`")]; };
    assert.deepEqual(await has({}), [false, true], "all hold");
    assert.equal((await has({ functionSurface: false }))[0], true, "the switch off");
    assert.equal((await has({ autoRO: false }))[0], true, "read-only exec asks");
    assert.deepEqual(await has({ selfIntrospection: false }), [true, false], "the run has no ml.current, and the prompt names none");
    assert.deepEqual(await has({ current: false }), [true, false], "the run was not given ml.current, and the prompt names none");
    assert.equal((await has({ tools: ["python_exec", META] }))[0], true, "no exec: Python has no ml.current");
});

test("chat_metadata leaving alone does not say the run surveys the page in code", async () => {
    const a = await assemble({ functionSurface: true, autoRO: true, tools: ["exec", META] });
    assert.equal(a.byName[META], undefined);
    assert.ok(!a.systemPrompt.includes(STEP2_CODE));
});

// --- switch off: byte-identical to main ---

test("switch off: step 2 and exec's last sentence are main's words, and the stock prompt holds step 2 once", () => {
    assert.equal(STEP2_TOOLS, [
        "2. LOCATE — anchor on a known bit of visible text (findByText). For a control",
        "   with NO visible text (icon buttons, toolbar/row actions like edit/like/menu),",
        "   use `interactives` — it lists the controls by accessible name, like a screen",
        "   reader, so you pick from the list instead of guessing selectors in exec.",
    ].join("\n"));
    assert.equal(EXEC_PREFER_TOOL, "Prefer a dedicated tool when one fits; exec is for what none does (a custom filter, a computation).");
    assert.equal(AGENT_SYSTEM.split(STEP2_TOOLS).length, 2);
    assert.equal(composeSystemPrompt({ names: ["exec"] }), composeSystemPrompt({ names: ["exec"], codeSurvey: false }));
});

test("switch off: modelFacing's texts are the same with codeSurvey false as without it", () => {
    const { tools } = realTools();
    for (const f of [{}, { toolTokens: true }, { unattended: true, autoRO: true }]) {
        assert.deepEqual(modelFacing(tools, { ...f, codeSurvey: false }), modelFacing(tools, f), JSON.stringify(f));
    }
});

// --- switch on: what the model reads ---

test("switch on: step 2 says exec, exec carries the survey note in place of 'prefer a dedicated tool', and each rewording occurs once", async () => {
    const asm = await assemble({ functionSurface: true, autoRO: true });
    assert.ok(asm.systemPrompt.includes(STEP2_CODE));
    assert.ok(!asm.systemPrompt.includes(STEP2_TOOLS));
    const exec = asm.byName.exec.description;
    assert.ok(exec.includes(EXEC_SURVEY_NOTE) && !exec.includes(EXEC_PREFER_TOOL));
    const { tools } = realTools();
    for (const [name, swaps] of Object.entries(CODE_SURVEY_REWORDS)) {
        const built = tools.find((t) => t.name === name);
        assert.ok(built, `${name} is a built tool`);
        for (const [from, to] of swaps) {
            assert.equal(built.description.split(from).length, 2, `${name}: "${from}" occurs once`);
            assert.ok(asm.byName[name].description.includes(to), `${name} reads "${to}"`);
        }
    }
    assert.deepEqual(withCodeSurvey([{ name: "x", description: "d" }]), [{ name: "x", description: "d" }]);
});

// --- the guard: no model-facing text names a droppable tool the run lacks ---

/** Exact strings allowed to hold a droppable name in a run's text, each with why it is not a tool reference.
 *  An entry that no longer occurs in any composition fails the row. */
const ALLOWED = [
    { text: "UP through its ancestors", why: "step 3: the DOM concept, not the tool" },
];

test("no model-facing string of an assembled run names a droppable builtin the run is not offered, in either switch state", async () => {
    const used = new Set();
    let runs = 0;
    for (const functionSurface of [false, true]) for (const autoRO of [false, true]) for (const toolTokens of [false, true])
        for (const unattended of [false, true]) for (const answer of [false, true]) for (const shell of [false, true]) {
            const asm = await assemble({ functionSurface, autoRO, toolTokens, unattended, answer, shell });
            const offered = new Set(asm.toolset.map((t) => t.name));
            const texts = [["system prompt", asm.systemPrompt], ...asm.toolDefs.map((d) => [d.function.name, JSON.stringify(d.function)])];
            for (const name of DROPPABLE) if (!offered.has(name)) for (const [where, raw] of texts) {
                let text = raw;
                for (const a of ALLOWED) if (text.includes(a.text)) { used.add(a.text); text = text.split(a.text).join(""); }
                assert.ok(!new RegExp(`\\b${name}\\b`).test(text), `${where} names ${name}, not offered: ${JSON.stringify({ functionSurface, autoRO, toolTokens, unattended, answer, shell })}`);
            }
            runs++;
        }
    assert.equal(runs, 64);
    for (const a of ALLOWED) assert.ok(used.has(a.text), `allowed string no longer occurs: "${a.text}"`);
});

// --- the ratchet: result text in src/ that names a droppable tool (switched in slice 1b) ---

/** Every string literal in src/ naming a droppable tool, by file and the literal's start, each with the standing
 *  reason it may name one: slice 1b moved every result hint into survey-hints.ts, so none is "not yet switched". */
const LITERALS = [
    ["src/agent/prompts.ts", "2. LOCATE — anchor on a known bit of visible text (findByText)", "step 2 for a run offered the tools; swapped with the switch on"],
    ["src/agent/prompts.ts", "   use `interactives` — it lists the controls", "step 2 for a run offered the tools; swapped with the switch on"],
    ["src/agent/prompts.ts", "   and UP through its ancestors", "the DOM concept, not the tool (ALLOWED)"],
    ["src/agent/prompts.ts", "\\nYou can act on this element directly with its selector", "framed before the run's offer exists (userRunOptions runs before assembleRun): a stated loss"],
    ["src/contract/contract-config.ts", "Where you are (chat_metadata)", "a settings section's title, read by the person, not the model"],
    ["src/content.ts", "Error: the page didn't respond while running", "the content script's timeout knows no offer: a stated loss"],
    ["src/dom/dom.ts", "\\n${indent}  › ${shadowKids.length} element", "describeElement's own result (describeSkeleton); ml._describeSkeleton from an approved exec is a stated case"],
    ["src/dom/dom.ts", "\\n${indent}  › ${kids.length} element", "describeElement's own result (describeSkeleton); ml._describeSkeleton from an approved exec is a stated case"],
    ["src/setting-text.ts", "Default OFF. An experiment.", "the setting's tip, read by the person, not the model"],
    ["src/setting-text.ts", "Default ON. When you are not on the agent's tab", "the setting's tip, read by the person, not the model"],
    ["src/sidebar/settings/settings.tsx", "s tab, <code>chat_metadata</code> tells it so", "a setting's note, read by the person, not the model"],
    ["src/sidebar/settings/settings.tsx", "Where you are (chat_metadata)", "a settings section's title, read by the person, not the model"],
    ["src/ml/ml-tool-factories.ts", "(chat_metadata is answered by the agent loop)", "the tool's own stub, which never runs"],
    ["src/ml/ml-member-tools.ts", "ml.current is not available in this run.", "names the tool only when the run offers it (noCurrentText's hasTool)"],
    ["src/tools/builtin-tools.ts", "say so if it's illegible, and use sampleText/findByText", "look's prompt to the vision model, not the driver"],
    ["src/tools/builtin-tools.ts", "badges, prices, delivery text) I could search for with findByText", "look's prompt to the vision model, not the driver"],
    ["src/tools/builtin-tools.ts", "pass it VERBATIM to click that coordinate. Orient with scroll/look/findByText", "click's description; reworded with the switch on (CODE_SURVEY_REWORDS)"],
    ["src/tools/survey-hints.ts", " — read it with look/findByText next", "the hint's tool form, read only when the run offers findByText"],
    ["src/tools/survey-hints.ts", "check where you are (pageInfo) before acting", "the hint's tool form, read only when the run offers pageInfo"],
    ["src/tools/survey-hints.ts", "Verify the CURRENT page (look / findByText)", "the hint's tool form, read only when the run offers findByText"],
    ["src/tools/survey-hints.ts", "(use these selectors with click/type/findByText)", "the hint's tool form, read only when the run offers findByText"],
    ["src/tools/tool-details.ts", "`ml.a11y(el)` → `{ role, name, state, selector }`, the same accessible-name cascade `interactives`", "agent_api_docs: names the tool as the cascade's source"],
    ["src/tools/tools.ts", "⚠ \"${selector}\" matched ${count} elements", "firstOfNote: in describeElement's and ancestors' own results only"],
    ["src/tools/tools.ts", "re-run look/countMatches/findByText to see", "CODE_SURVEY_REWORDS: the words it rewords"],
    ["src/tools/tools.ts", "Orient with scroll/look/findByText FIRST", "CODE_SURVEY_REWORDS: the words it rewords"],
    ["src/tools/tools.ts", "\\n\\n⚠ ${elLine(el)} is a SEALED shadow host", "the dropped tool's own result: a run without the tool never reads it (describeElement)"],
    ["src/tools/tools.ts", "counterpart to describeElement (which goes DOWN)", "ancestors' own description"],
    ["src/tools/tools.ts", "CSS selector; the first match's ancestors are listed.", "ancestors' own description"],
    ["src/tools/tools.ts", "re-run look/countMatches/findByText to see what appeared.", "scroll's description; reworded with the switch on (CODE_SURVEY_REWORDS)"],
];

/** Every string literal in src/ naming a droppable tool. A name read as a property (`x.pageInfo`, code inside a
 *  template's substitution) is not text; text inside a substitution (`${v ? "" : " Re-run …"}`) is. */
function literalsNaming(names) {
    const re = new RegExp(`(?<![.\\w])(${names.join("|")})\\b`);
    const LIT = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
    const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8", cwd: new URL("..", import.meta.url) }).trim().split("\n")
        .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".gen.ts"));
    const out = [];
    for (const f of files) {
        const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
        if (!re.test(src)) continue;
        for (const line of src.split("\n")) {
            const s = line.trim();
            if (s.startsWith("//") || s.startsWith("*") || s.startsWith("/*")) continue;
            for (const m of line.matchAll(LIT)) {
                const body = m[0].slice(1, -1);
                if (names.includes(body)) continue;   // a bare name: a tool's own `name`, a key, a lookup
                if (re.test(body)) out.push([f, body]);
            }
        }
    }
    return out;
}

test("ratchet: every string literal in src/ naming a droppable tool is listed with a standing reason", () => {
    for (const [, , why] of LITERALS) assert.ok(why && why !== "not-yet", "every entry carries a standing reason, never \"not-yet\"");
    const found = literalsNaming(DROPPABLE);
    const left = [...LITERALS];
    for (const [f, body] of found) {
        const i = left.findIndex(([lf, start]) => lf === f && body.startsWith(start));
        assert.ok(i >= 0, `unlisted: ${f}: ${body.slice(0, 100)}`);
        left.splice(i, 1);
    }
    assert.deepEqual(left, [], "listed literals that no longer occur");
});
