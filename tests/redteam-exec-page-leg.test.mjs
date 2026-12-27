// redteam-exec-page-leg.test.mjs — a read-only survey's PAGE leg (src/sw/sw-run-host.ts `tryReadonly`, `pageLegOk`): a
// script policy keeps out of the page's main world — one naming `ml.current`, `ml.settings`, `ml.sh`, `ml.tasks`, `ml.fs`, `ml.view`, a pointer, or
// `ml.dynamicTools` (with the function surface on) — is never handed to
// the page to evaluate, even when the worker's own survey comes back `needs-page` (docs/spec/SITE_ACCESS.md, part 4;
// docs/spec/SHELL.md; docs/spec/FILE_ATTACHMENTS.md, "`ml.fs`"; docs/spec/FUNCTION_SURFACE.md, "`ml.dynamicTools`"). The page leg is decided on the SCRIPT alone, so only a script that names none of them has one.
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
    "dynamic-tools": "never",   // the function surface on: the member is one only an isolated world is given (FUNCTION_SURFACE.md, "`ml.dynamicTools`")
    requested: "call",          // the call's `world`, decided by the call not the script (exec-world.test.mjs)
    default: "setting",         // the stored default world (exec-world.test.mjs)
    "unapproved-page": "site",  // the page's approval: a user-started run's survey keeps its leg there
    "kept-name": "never",       // a name an earlier exec left (`ask.keptName`): run isolated or refused, never the page's world
};
/** A never whose reason cannot be read off the script: no script alone carries it, so the rows that hold it pass the name. */
const PASSED_IN = new Set(["kept-name"]);
const PLAIN = "return document.title.length";
/** How the worker's own survey accounted for each: the reason its record gives, on the worker, never the page. */
// `settings`: #2050 made the member free in the worker realm of a run the worker built, so the worker's own survey now
// ANSWERS a script naming it and never needs the page — the record moves from `script-isolated` to `no-page-reads`. The
// property this file holds is unchanged and still measured: the page is asked nothing (0 tries, asserted above).
// `fs`: the worker's survey has no `ml.fs` at all (the files live in the offscreen document behind an isolated exec's
// own channel), so it comes back `needs-page` and the leg is closed by the SCRIPT, not answered: `script-isolated`.
// `view`: as `fs`, the worker's survey has no `ml.view`, so the SCRIPT closes the leg.
// `tasks`: the worker's own survey answers `ml.tasks.tail` (sw-run-host.ts, bound to its run through sw-ml-tasks.ts),
// so, like `settings`, a script naming it is answered on the worker and never needs the page: `no-page-reads`. The leg is
// closed by the SCRIPT too (DUTY.tasks "never"): `tail` is the one member a survey has, and a script naming `wait` or
// `cancel` is refused on the worker, never handed to the page.
// `dynamic-tools`: with the function surface on (`survey()`'s surface option), the worker's own survey puts the member
// to the person (`asking`, src/readonly-exec/evaluator.ts), so it answers `out-of-dialect` and never needs the page.
const RECORD = { sh: "no-page-reads", pointer: "no-page-reads", current: "no-page-reads", settings: "no-page-reads", tasks: "no-page-reads", fs: "script-isolated", view: "script-isolated", "dynamic-tools": "out-of-dialect" };
/** What the model read for each, where the survey answered it. Only the sh gate can answer an `ml.sh` call, so the
 *  settings-off sentence (`src/sw/sw-shell.ts`) is how this row sees the call was JUDGED, not skipped. `fs` is refused
 *  by the exec's own route (`src/sw/exec-routing.ts`), whose sentence names the remedy: the same script through
 *  `python_exec`, at `/files`. `dynamic-tools` is refused by the exec's own route too: no isolated world is available to
 *  this survey's tab. */
const ANSWERED = {
    sh: /Running programs \(ml\.sh\) is turned off in Settings/,
    fs: /reads the session's files through ml\.fs, which only an isolated world is given.*python_exec reads them at \/files/,
    view: /compiles views through ml\.view, which only an isolated world is given/,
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
    const names = Object.keys(route.execNames('return (await ml.sh.run(["ls"])).code + (await ml.tasks.tail("t1")).text.length + ml.current.messages.length + @tool:x.length + Object.keys(ml.settings()).length + (await ml.fs.readFile("/files/x")).length + (await ml.view.compile("x", "@tool:a1b2c3d")).more')).sort();
    const byName = { current: "current", pointers: "pointer", sh: "sh", tasks: "tasks", settings: "settings", fs: "fs", view: "view" };
    assert.deepEqual(names, Object.keys(byName).sort(), "execNames gained a name whose reason is not placed");
    for (const n of names) assert.equal(DUTY[byName[n]], "never", `execNames reads ${JSON.stringify(n)}, whose reason is not a never`);
    for (const [reason, duty] of Object.entries(DUTY)) if (duty === "never" && !PASSED_IN.has(reason)) assert.ok(reason in SCRIPT_NAMED, `${reason} is a never with no script above`);
    for (const reason of PASSED_IN) assert.equal(DUTY[reason], "never", `${reason} is passed in, not read off a script, and not placed as never`);
});

// --- a kept name from an earlier exec: the one reason the script alone cannot tell ---

/** Every isolation the browser can offer, plus none. */
const ISOLATIONS = { userScripts: { userScripts: true, cdp: false }, cdp: { userScripts: false, cdp: true }, none: { userScripts: false, cdp: false } };
const WORLDS = [undefined, null, "page", "isolated"];
const DEFAULTS = [undefined, "page", "isolated"];

test("RED TEAM: with a kept name no route input lets any script reach the page's world: approved or unapproved, every world and default, with or without an isolated world", T, async () => {
    const { routeExec } = await import("../src/sw/exec-routing.ts");
    const scripts = { plain: PLAIN, ...SCRIPT_NAMED };
    let seen = 0;
    for (const [sname, js] of Object.entries(scripts))
        for (const approved of [true, false])
            for (const world of WORLDS)
                for (const defaultWorld of DEFAULTS)
                    for (const [isoName, iso] of Object.entries(ISOLATIONS)) {
                        const tag = `${sname} approved=${approved} world=${world} default=${defaultWorld} iso=${isoName}`;
                        const r = routeExec(js, approved, iso, { world, defaultWorld, keptName: "kept" });
                        seen++;
                        assert.notEqual(r.where, "main", `${tag}: a kept name reached the page's world: ${JSON.stringify(r)}`);
                        if (r.where === "isolated") {
                            assert.equal(r.how, isoName === "none" ? "none" : isoName, `${tag}: ran isolated by a mechanism not offered`);
                            assert.ok(r.reason === "kept-name" || r.reason in SCRIPT_NAMED || (r.reason === "unapproved-page" && !approved), `${tag}: isolated for a reason that is neither kept-name nor the script's or the site's: ${r.reason}`);
                        } else {
                            assert.equal(r.where, "refused", `${tag}: a kept name gave a route other than isolated or refused: ${JSON.stringify(r)}`);
                        }
                    }
    assert.equal(seen, Object.keys(scripts).length * 2 * WORLDS.length * DEFAULTS.length * Object.keys(ISOLATIONS).length, "every route input was enumerated");
});

test("RED TEAM: a plain script with a kept name runs isolated (kept-name) when a world is offered and is refused (kept-name) when none is, for every world input", T, async () => {
    const { routeExec } = await import("../src/sw/exec-routing.ts");
    for (const world of WORLDS) {
        const any = { userScripts: true, cdp: true };
        for (const [isoName, iso] of Object.entries(ISOLATIONS)) {
            const r = routeExec(PLAIN, true, iso, { world, keptName: "kept" });
            if (world === "page" || isoName === "none") {
                assert.deepEqual([r.where, r.reason], ["refused", "kept-name"], `world=${world} iso=${isoName}: a kept name asked for the page's world, or with no isolated world, must be refused: ${JSON.stringify(r)}`);
                assert.match(r.result, /kept from an earlier exec/, `world=${world} iso=${isoName}: the refusal does not say why: ${JSON.stringify(r)}`);
            } else {
                assert.deepEqual([r.where, r.reason, r.how], ["isolated", "kept-name", isoName], `world=${world} iso=${isoName}: a kept name with a world must run isolated: ${JSON.stringify(r)}`);
            }
        }
        const page = routeExec(PLAIN, true, any, { world: "page", keptName: "kept" });
        assert.deepEqual([page.where, page.reason], ["refused", "kept-name"], `world: "page" with a kept name must be refused: ${JSON.stringify(page)}`);
    }
});

test("RED TEAM: a pointer script with a kept name and no isolated world is refused (kept-name), not run in the page's world; without the kept name it keeps its page fallback", T, async () => {
    const { routeExec } = await import("../src/sw/exec-routing.ts");
    const none = { userScripts: false, cdp: false };
    for (const world of [undefined, "page", "isolated"]) {
        const r = routeExec(SCRIPT_NAMED.pointer, true, none, { world, keptName: "kept" });
        assert.equal(r.where, "refused", `world=${world}: a pointer script with a kept name and no isolated world ran somewhere: ${JSON.stringify(r)}`);
        assert.equal(r.reason, world === undefined ? "kept-name" : "pointer", `world=${world}: the refusal does not name the kept name or the pointer policy: ${JSON.stringify(r)}`);
    }
    const kept = routeExec(SCRIPT_NAMED.pointer, true, none, { keptName: "kept" });
    assert.equal(kept.reason, "kept-name", `the pointer fallback was not closed by the kept name: ${JSON.stringify(kept)}`);
    const before = routeExec(SCRIPT_NAMED.pointer, true, none, {});
    assert.deepEqual([before.where, before.reason], ["main", "pointer"], `without a kept name the pointer fallback changed: ${JSON.stringify(before)}`);
});

test("RED TEAM: surveyMayEnterPage is false for every script once a kept name is set, and unchanged without one", T, async () => {
    const { surveyMayEnterPage } = await import("../src/sw/exec-routing.ts");
    const scripts = { plain: PLAIN, ...SCRIPT_NAMED };
    for (const [name, js] of Object.entries(scripts)) {
        assert.equal(surveyMayEnterPage(js, "kept"), false, `${name}: a kept name let the survey enter the page's world`);
        assert.equal(surveyMayEnterPage(js), name === "plain", `${name}: without a kept name the survey's page leg changed`);
        assert.equal(surveyMayEnterPage(js, undefined), name === "plain", `${name}: an undefined kept name must read as absent`);
    }
});

test("RED TEAM: without a kept name the same scripts route as before", T, async () => {
    const { routeExec } = await import("../src/sw/exec-routing.ts");
    const any = { userScripts: true, cdp: true }, none = { userScripts: false, cdp: false };
    assert.deepEqual(routeExec(PLAIN, true, any, {}), { where: "main", reason: "plain" }, "a plain script on an approved page with a world offered");
    assert.deepEqual(routeExec(PLAIN, false, any, {}).reason, "unapproved-page", "an unapproved page: the site's reason, unchanged");
    assert.deepEqual([routeExec(PLAIN, true, any, { world: "page" }).where, routeExec(PLAIN, true, any, { world: "page" }).reason], ["main", "requested"], "world: page");
    assert.deepEqual([routeExec(PLAIN, true, any, { world: "isolated" }).where, routeExec(PLAIN, true, any, { world: "isolated" }).reason], ["isolated", "requested"], "world: isolated with a world offered");
    assert.deepEqual([routeExec(PLAIN, true, none, { world: "isolated" }).where, routeExec(PLAIN, true, none, { world: "isolated" }).reason], ["refused", "requested"], "world: isolated with none offered");
    for (const [name, js] of Object.entries(SCRIPT_NAMED)) {
        if (name === "pointer") continue;
        const r = routeExec(js, true, any, {});
        assert.deepEqual([r.where, r.reason], ["isolated", name], `${name}: with a world offered and no kept name: ${JSON.stringify(r)}`);
    }
});

// --- the host: keptName comes from the worker's own record, never from what a page writes or a call says ---

const isoCall = (js) => ({ name: "exec", script: () => js, world: "isolated" });
const pageCall = (js) => ({ name: "exec", script: () => js });
const plainValue = (r) => r.split("\n\n(Ran in")[0];

test("RED TEAM: a name the page's world declares neither becomes nor clears a kept name: a later exec that uses the run's kept name still runs isolated and reads the isolated value", T, async () => {
    // The page's own world keeps no names: an exec there that declares `rows` (as a page script does) cannot alter the
    // run's record of kept names, so a later exec using `rows` still routes isolated and reads the isolated value.
    const { results, log } = await runOn("userScripts", [
        isoCall("let rows = [1, 2]; rows.length"),
        pageCall("let rows = [99]"),
        pageCall("return rows[0] + rows.length"),
    ], { fetches: [] });
    assert.equal(plainValue(results[0]), "2", results.join("\n---\n"));
    assert.equal(plainValue(results[2]), "3", `the plain exec must read the isolated world's rows (1 + 2), not the page's: ${results[2]}`);
    assert.deepEqual(log.map((l) => `${l.kind}:${l.reason}`), ["exec-isolated:requested", "exec-main:plain", "exec-isolated:kept-name"], JSON.stringify(log));
});

test("RED TEAM: a call's arguments cannot set keptName: with no record a call carrying it still runs in the page's world", T, async () => {
    // The route reads keptName from the worker's record alone (`namesFor`); a field of the same name in the model's or
    // the page's arguments is ignored: with no earlier isolated exec it neither refuses the call nor isolates it.
    const { results, log } = await runOn("userScripts", [
        { name: "exec", args: () => ({ js: "return 'page-leg'", keptName: "rows", names: ["rows"], world: "page" }) },
        { name: "exec", args: () => ({ js: "return 'also-page'", keptName: "rows" }) },
    ], { fetches: [] });
    assert.match(results[0], /^value: page-leg/, `world: page with an argument keptName must still run in the page's world: ${results[0]}`);
    assert.match(results[1], /^value: also-page/, `no world with an argument keptName must still route plain: ${results[1]}`);
    assert.deepEqual(log.map((l) => `${l.kind}:${l.reason}`), ["exec-main:requested", "exec-main:plain"], JSON.stringify(log));
});
