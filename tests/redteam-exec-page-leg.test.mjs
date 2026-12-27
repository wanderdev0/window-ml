// redteam-exec-page-leg.test.mjs — a read-only survey's PAGE leg (src/sw/sw-run-host.ts `tryReadonly`, `pageLegOk`): a
// script policy keeps out of the page's main world — one naming `ml.current`, `ml.settings`, `ml.sh`, `ml.tasks`, `ml.fs`, `ml.vars`, `ml.view`, a pointer, or
// `ml.dynamicTools` (with the function surface on) — is never handed to
// the page to evaluate, even when the worker's own survey comes back `needs-page` (docs/spec/SITE_ACCESS.md, part 4;
// docs/spec/SHELL.md; docs/spec/FILE_ATTACHMENTS.md, "`ml.fs`"; docs/spec/ONE_EXECUTOR.md, section 4, "`ml.vars`"; docs/spec/FUNCTION_SURFACE.md, "`ml.dynamicTools`"). The page leg is decided on the SCRIPT alone, so only a script that names none of them has one.
// A page the person has not approved is decided by the SITE, not the script: a survey their own run makes there keeps
// its page leg (the site-access invariant), which is the positive row below.
//
// The survey is the one path that runs a script for the page to see: the page's mediated interpreter lives in its main
// world, so a call that reaches it hands over whatever the script names. Every reason the routing module exports is
// placed in one of the duties below, so a reason added later fails the last row until somebody says which it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runOn } from "./isolated-harness.mjs";

const T = { timeout: 30000 };

/** One script per reason the page's world must never see: what a model would write for each mechanism. */
const SCRIPT_NAMED = {
    sh: 'return (await ml.sh.run(["ls"])).code',
    // A bogus id: the leg is decided on the script alone, before any task is looked up.
    tasks: 'return (await ml.tasks.tail("t1")).text.length',
    // A bogus id: the WORKER answers the fault, which is the point — the leg is decided before the read is resolved.
    pointer: "return @tool:probe.length",
    current: "return ml.current.messages.length",
    settings: "return Object.keys(ml.settings()).length",
    // A path the run does not even hold: the leg is decided before the read is resolved, as for the pointer.
    fs: "return (await ml.fs.readFile('/files/attached/h1/env.txt', 'utf8')).length",
    // The run's kept values: no name is set in a fresh run's store, and the leg is decided on the script alone.
    vars: "return (await ml.vars.keys()).length",
    // A forged handle: the leg is decided before the handle is resolved, as for the pointer.
    view: 'return (await ml.view.compile("({ data }) => <Text>{data.a}</Text>", "@tool:a1b2c3d")).more',
    // A bundle the survey's run does not hold: the leg is decided on the script alone, as for the pointer.
    "dynamic-tools": 'return await ml.dynamicTools.srv1.search({ q: "x" })',
};
/** Each reason's duty for the page leg. A reason not named here reds the last row: place it, do not sample it. */
const DUTY = {
    plain: "page",              // nothing forced: the page surveys it, which is the whole point of the leg
    sh: "never",
    tasks: "never",             // the run's tasks, read and ended only in a world of the run's own (ASYNC_CALLS.md "(b)")
    current: "never",
    settings: "never",          // the person's settings, read only in a world of the run's own (change-setting-2)
    pointer: "never",
    view: "never",              // compiling a view, only in a world of the run's own (PROVENANCE_TEMPLATES.md, "Where it is reachable")
    fs: "never",                // the session's files, read only in a world of the run's own (FILE_ATTACHMENTS.md, "`ml.fs`")
    vars: "never",              // the run's kept values, read and set only in a world of the run's own (ONE_EXECUTOR.md, section 4)
    "dynamic-tools": "never",   // the function surface on: the member is one only an isolated world is given (FUNCTION_SURFACE.md, "`ml.dynamicTools`")
    requested: "call",          // the call's `world`, decided by the call not the script (exec-world.test.mjs)
    default: "setting",         // the stored default world (exec-world.test.mjs)
    "unapproved-page": "site",  // the page's approval: a user-started run's survey keeps its leg there
};
const PLAIN = "return document.title.length";
/** How the worker's own survey accounted for each: the reason its record gives, on the worker, never the page. */
// `settings`: #2050 made the member free in the worker realm of a run the worker built, so the worker's own survey now
// ANSWERS a script naming it and never needs the page — the record moves from `script-isolated` to `no-page-reads`. The
// property this file holds is unchanged and still measured: the page is asked nothing (0 tries, asserted above).
// `fs`: the worker's survey has no `ml.fs` at all (the files live in the offscreen document behind an isolated exec's
// own channel), so it comes back `needs-page` and the leg is closed by the SCRIPT, not answered: `script-isolated`.
// `view`: the worker's survey answers `ml.view.compile` itself (sw-view-exec.ts: views are compiled in the worker
// and served to any world, never evaluated by the page), so, like `settings` and `tasks`, a script naming it is answered
// on the worker and never needs the page: `no-page-reads`. The leg is closed by the SCRIPT too (DUTY.view "never").
// `vars`: the worker's own survey binds `ml.vars` for a script that names it (sw-run-host.ts, over sw-vars-door.ts
// `surveyVars`), so, like `settings`, a script naming it is answered on the worker and never needs the page:
// `no-page-reads`. Its changes wait in the worker's buffer until the script has ended, so a script put to the page would
// have carried the values there; the leg is closed by the SCRIPT.
// `tasks`: the worker's own survey answers `ml.tasks.tail` (sw-run-host.ts, bound to its run through sw-ml-tasks.ts),
// so, like `settings`, a script naming it is answered on the worker and never needs the page: `no-page-reads`. The leg is
// closed by the SCRIPT too (DUTY.tasks "never"): `tail` is the one member a survey has, and a script naming `wait` or
// `cancel` is refused on the worker, never handed to the page.
// `dynamic-tools`: with the function surface on (`survey()`'s surface option), the worker's own survey puts the member
// to the person (`asking`, src/readonly-exec/evaluator.ts), so it answers `out-of-dialect` and never needs the page.
const RECORD = { sh: "no-page-reads", pointer: "no-page-reads", current: "no-page-reads", settings: "no-page-reads", tasks: "no-page-reads", vars: "no-page-reads", fs: "script-isolated", view: "no-page-reads", "dynamic-tools": "out-of-dialect" };
/** What the model read for each, where the survey answered it. Only the sh gate can answer an `ml.sh` call, so the
 *  settings-off sentence (`src/sw/sw-shell.ts`) is how this row sees the call was JUDGED, not skipped. `fs` is refused
 *  by the exec's own route (`src/sw/exec-routing.ts`), whose sentence names the remedy: the same script through
 *  `python_exec`, at `/files`. `dynamic-tools` is refused by the exec's own route too: no isolated world is available to
 *  this survey's tab. */
const ANSWERED = {
    sh: /Running programs \(ml\.sh\) is turned off in Settings/,
    fs: /reads the session's files through ml\.fs, which only an isolated world is given.*python_exec reads them at \/files/,
    view: /^0\n\n\(An ml\.view\.compile call in this exec did not compile and made no view: unknown handle @tool:a1b2c3d\. Use return await ml\.view\.compile\(\.\.\.\) to see its answer\.\)$/,
    "dynamic-tools": /calls tools through ml\.dynamicTools, which only an isolated world is given, and none is available/,
};

/** Run one survey: what the page was asked to evaluate, and what routing recorded. `surface`: the function surface on. */
async function survey(js, { approved = true, surface = false } = {}) {
    const r = await runOn("readonly", [() => js], { localExtra: approved ? {} : { ml_site_always: [] }, ...(surface ? { configExtra: { functionSurface: true } } : {}) });
    const tries = r.bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload.readonlyTry).map(([, m]) => JSON.parse(JSON.stringify(m.payload)));
    return { tries, results: r.results, ro: r.log.filter((e) => /^readonly-/.test(e.kind)).map((e) => [e.kind, e.reason]), log: r.log.map((e) => [e.kind, e.reason]) };
}

// --- the instrument, and the leg the page is supposed to take ---

test("CONTROL: a plain survey reaches the page's leg, which evaluates it, and no gate is asked", T, async () => {
    const r = await survey(PLAIN);
    assert.equal(r.tries.length, 1, "the page was never asked to survey: the instrument cannot see the page leg at all");
    // The fake page refuses the try, so the record is `refused-in-page`; a page that answered would record `reads-page`.
    assert.deepEqual(r.ro, [["readonly-page", "refused-in-page"]], "the run log does not say the page surveyed it");
});

// --- a script the policy isolates never reaches the page ---

for (const [reason, js] of Object.entries(SCRIPT_NAMED)) {
    // The `sh` row was the hole twice. On the page default the worker's survey came back `needs-page` (its `ml` had no
    // `ml.sh`) and the page leg ran, so the page's main world evaluated a script that reaches the process host (the
    // records were `readonly-page / refused-in-page` then `exec-refused / sh`): the leg is decided on the script. And the
    // worker now answers an `ml.sh` survey itself, the gate bound on the worker (`sw-survey-sh.ts`), so its record is
    // `no-page-reads` — `script-isolated` is only the fallback for a survey the worker could not answer.
    test(`RED TEAM: a survey naming ${reason} is never handed to the page to evaluate`, T, async () => {
        const r = await survey(js, { surface: reason === "dynamic-tools" });
        assert.equal(r.tries.length, 0, `the page was asked to evaluate a script policy isolates for ${reason}: ${JSON.stringify(r.tries.map((p) => p.args))}`);
        assert.deepEqual(r.ro.filter(([k]) => k === "readonly-page"), [], `the run log says the page surveyed it: ${JSON.stringify(r.ro)}`);
        // The call was JUDGED where it ran: an `ml.sh` script answered by the worker carries the gate's own refusal, so
        // nothing of it ran unjudged for a page to see.
        if (ANSWERED[reason]) assert.match(r.results[0] ?? "", ANSWERED[reason], `${reason}: the script's call was not answered by the worker's own gate: ${JSON.stringify(r.results)}`);
        // And the worker's own survey says so: the decision is the script's, recorded where the run log keeps it.
        assert.deepEqual(r.ro, [["readonly-worker", RECORD[reason]]], `${reason}: the survey is not recorded as the worker's: ${JSON.stringify(r.ro)}`);
    });
}

// --- the page's own approval is the SITE's decision, not the script's ---

test("RED TEAM: a survey on an unapproved page keeps its page leg: the run is the person's, and the site is what is unapproved", T, async () => {
    const r = await survey(PLAIN, { approved: false });
    assert.equal(r.tries.length, 1, "an unapproved page lost the read-only leg its own run is allowed");
    assert.deepEqual(r.ro.map(([k]) => k), ["readonly-page"]);
    assert.ok(r.log.some(([k, why]) => k === "exec-refused" && why === "unapproved-page"), `the exec's own route is not the site's: ${JSON.stringify(r.log)}`);
});

// --- every reason: placed, or this row fails ---

test("RED TEAM: every reason the routing module exports is placed, and each script-named one is one of the rows above", async () => {
    const route = await import("../src/sw/exec-routing.ts");
    const reasons = route.EXEC_REASONS;
    assert.ok(Array.isArray(reasons) && reasons.length, "exec-routing.ts does not export EXEC_REASONS as a runtime list");
    assert.deepEqual([...reasons].sort(), Object.keys(DUTY).sort(), `a reason has no duty here: ${JSON.stringify(reasons.filter((r) => !(r in DUTY)))}`);
    // What `routeExec` reads off a script is what the page leg is decided on: a name there is a `never` above.
    const names = Object.keys(route.execNames('return (await ml.sh.run(["ls"])).code + (await ml.tasks.tail("t1")).text.length + ml.current.messages.length + @tool:x.length + Object.keys(ml.settings()).length + (await ml.fs.readFile("/files/x")).length + (await ml.vars.keys()).length + (await ml.view.compile("x", "@tool:a1b2c3d")).more')).sort();
    const byName = { current: "current", pointers: "pointer", sh: "sh", tasks: "tasks", settings: "settings", fs: "fs", vars: "vars", view: "view" };
    assert.deepEqual(names, Object.keys(byName).sort(), "execNames gained a name whose reason is not placed");
    for (const n of names) assert.equal(DUTY[byName[n]], "never", `execNames reads ${JSON.stringify(n)}, whose reason is not a never`);
    for (const [reason, duty] of Object.entries(DUTY)) if (duty === "never") assert.ok(reason in SCRIPT_NAMED, `${reason} is a never with no script above`);
});
