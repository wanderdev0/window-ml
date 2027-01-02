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
import { createHash } from "node:crypto";
import { runOn, SITE_URL } from "./isolated-harness.mjs";

const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");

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
    "kept-name": "never",       // a name an earlier exec left (`ask.keptName`): run isolated or refused, never the page's world
};
/** A never whose reason cannot be read off the script: no script alone carries it, so the rows that hold it pass the name. */
const PASSED_IN = new Set(["kept-name"]);
const PLAIN = "return document.title.length";
/** How the worker's own survey accounted for each: the reason its record gives, on the worker, never the page. */
// `settings`: #2050 made the member free in the worker realm of a run the worker built, so the worker's own survey now
// ANSWERS a script naming it and never needs the page — the record moves from `script-isolated` to `no-page-reads`. The
// property this file holds is unchanged and still measured: the page is asked nothing (0 tries, asserted above).
// `fs`: the worker's own survey binds `ml.fs` for a script that names it (sw-run-host.ts, over sw-fs-survey.ts
// `surveyFs`), and the read is answered on the worker through the reader's own channel (sw-fs-call.ts), so, like
// `settings` and `vars`, a script naming it is answered on the worker and never needs the page: `no-page-reads`. The leg
// is closed by the SCRIPT too (DUTY.fs "never"): the page is asked nothing.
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
const RECORD = { sh: "no-page-reads", pointer: "no-page-reads", current: "no-page-reads", settings: "no-page-reads", tasks: "no-page-reads", vars: "no-page-reads", fs: "no-page-reads", view: "no-page-reads", "dynamic-tools": "out-of-dialect" };
/** What the model read for each, where the survey answered it. Only the sh gate can answer an `ml.sh` call, so the
 *  settings-off sentence (`src/sw/sw-shell.ts`) is how this row sees the call was JUDGED, not skipped. `fs`: the
 *  worker's survey sent the read to the reader's channel and took the reader's ENOENT for the path the run does not
 *  hold (the row's `onFsCall` plays the reader), so the ENOENT is how this row sees the call was JUDGED, not skipped.
 *  `dynamic-tools` is refused by the exec's own route: no isolated world is available to this survey's tab. */
const ANSWERED = {
    sh: /Running programs \(ml\.sh\) is turned off in Settings/,
    fs: /^Error: ENOENT: no such file or directory, open '\/files\/attached\/h1\/env\.txt'/,
    view: /^0\n\n\(An ml\.view\.compile call in this exec did not compile and made no view: unknown handle @tool:a1b2c3d\. Use return await ml\.view\.compile\(\.\.\.\) to see its answer\.\)$/,
    "dynamic-tools": /calls tools through ml\.dynamicTools, which only an isolated world is given, and none is available/,
};
/** The reader the page-leg harness plays for an `fs` survey: a path the run does not hold answers ENOENT. */
const readerMissing = (m) => m.type === "FS_CALL" ? { code: "ENOENT" } : undefined;

/** Run one survey: what the page was asked to evaluate, and what routing recorded. `surface`: the function surface on. */
async function survey(js, { approved = true, surface = false, onFsCall } = {}) {
    const r = await runOn("readonly", [() => js], { localExtra: approved ? {} : { ml_site_always: [] }, ...(surface ? { configExtra: { functionSurface: true } } : {}), ...(onFsCall ? { onFsCall } : {}) });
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
        const r = await survey(js, { surface: reason === "dynamic-tools", ...(reason === "fs" ? { onFsCall: readerMissing } : {}) });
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
    // `surveyMayEnterPage(js, surface, keptName)`: the function surface is the second argument, the kept name the third.
    for (const [name, js] of Object.entries(scripts))
        for (const surface of [false, true]) {
            assert.equal(surveyMayEnterPage(js, surface, "kept"), false, `${name} surface=${surface}: a kept name let the survey enter the page's world`);
            // A script naming `ml.dynamicTools` is a member only with the function surface on: with it off the script is plain.
            const page = name === "plain" || (name === "dynamic-tools" && !surface);
            assert.equal(surveyMayEnterPage(js, surface), page, `${name} surface=${surface}: without a kept name the survey's page leg changed`);
            assert.equal(surveyMayEnterPage(js, surface, undefined), page, `${name} surface=${surface}: an undefined kept name must read as absent`);
        }
});

test("RED TEAM: with the function surface on a kept name still closes the survey's page leg to every script, ml.dynamicTools included", T, async () => {
    const { surveyMayEnterPage } = await import("../src/sw/exec-routing.ts");
    for (const [name, js] of Object.entries({ plain: PLAIN, ...SCRIPT_NAMED }))
        assert.equal(surveyMayEnterPage(js, true, "kept"), false, `${name}: the function surface on with a kept name let a survey into the page's world`);
    assert.equal(surveyMayEnterPage(SCRIPT_NAMED["dynamic-tools"], true), false, "the function surface on: a survey naming ml.dynamicTools reached the page without even a kept name");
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
        // `ml.dynamicTools` is a member only in a run with the function surface on (#2959): off, the script is plain.
        const r = routeExec(js, true, any, name === "dynamic-tools" ? { surface: true } : {});
        assert.deepEqual([r.where, r.reason], ["isolated", name], `${name}: with a world offered and no kept name: ${JSON.stringify(r)}`);
        if (name === "dynamic-tools") {
            const off = routeExec(js, true, any, {});
            assert.deepEqual([off.where, off.reason], ["main", "plain"], `dynamic-tools with the function surface off: ${JSON.stringify(off)}`);
        }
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

// --- privacy mode: a run covered only by a recorded page reads no kept name ---

/** The switch holds the run's page URL (SITE_URL) under tab 77; the run's own tab (7) is not listed. */
const COVER_SALT = "a".repeat(64);
const COVER_HASH = (url) => createHash("sha256").update(`${COVER_SALT}\n${url}`).digest("hex");
const HELD_RUN_PAGE = { privacyModeSalt: COVER_SALT, privacyMode: { all: false, tabs: [77], urls: { 77: COVER_HASH(SITE_URL) }, pending: [] } };
const PRIVACY_OFF = { all: false, tabs: [], urls: {}, pending: [] };
/** Count the debugger evaluates in the tab: the CDP route's only way into the page. */
const countEvals = (bg, counts) => {
    const send = bg.context.chrome.debugger.sendCommand;
    bg.context.chrome.debugger.sendCommand = async (t, m, p) => { if (m === "Runtime.evaluate") counts.evals++; return send(t, m, p); };
};

for (const path of ["userScripts", "cdp"]) {
    test(`RED TEAM: a run covered only by a recorded page reads no kept name: an isolated exec, a read-only exec answered in the worker, and one that would change it (${path})`, T, async () => {
        // guards: namesFor (src/sw/sw-run-host.ts) returns no record for a covered run, so the worker's survey is given no
        // kept name; runIsolatedExec's `before` check and the tool gate (sw-isolated-exec.ts / sw-run-host.ts, runCovered)
        // refuse before the world runs or the page is asked. The even scripts are the controls: uncovered, the kept name
        // `rows` is read and is unchanged.
        const counts = { evals: 0, injected: 0 };
        const marks = [];
        const r = await runOn(path, [
            pageCall("const rows = [1, 2]; rows.length"),   // 0: the worker's read-only survey answers it and keeps `rows`
            pageCall("rows.length"),                         // 1: covered, a read-only exec naming the kept name
            pageCall("const kept = rows.length; kept"),      // 2: uncovered control: the name is read
            pageCall("rows.push(9); rows.length"),           // 3: covered, a read-only exec that would change the name
            pageCall("rows.length"),                         // 4: uncovered control: unchanged (2)
            isoCall("rows.length"),                           // 5: covered, an exec asking for the isolated world
            isoCall("rows.length"),                           // 6: uncovered control
        ], {
            fetches: [], ticks: 8000, configExtra: { autoApproveReadonly: true },
            onExecute: () => { counts.injected++; },
            onBg: (bg) => { if (path === "cdp") countEvals(bg, counts); },
            between: (i, { bg }) => {
                if (i === 0) return;
                // Covered for the odd scripts (1, 3, 5); off for the even control scripts (2, 4, 6).
                bg.setLocal(i % 2 === 1 ? HELD_RUN_PAGE : { privacyMode: PRIVACY_OFF });
                marks[i] = { ...counts };
            },
        });
        const { results, log } = r;
        assert.equal(plainValue(results[0]), "2", `the survey seed did not keep the name: ${results[0]}`);
        assert.equal(results[1], PRIVACY_REFUSAL, `covered read-only exec naming the kept name: ${results[1]}`);
        assert.equal(plainValue(results[2]), "2", `uncovered control after the refused read: ${results[2]}`);
        assert.equal(results[3], PRIVACY_REFUSAL, `covered read-only exec that would change the kept name: ${results[3]}`);
        assert.equal(plainValue(results[4]), "2", `the covered write changed the kept name: ${results[4]}`);
        assert.equal(results[5], PRIVACY_REFUSAL, `covered isolated exec naming the kept name: ${results[5]}`);
        assert.equal(plainValue(results[6]), "2", `uncovered control after the refused isolated exec: ${results[6]}`);
        // The covered scripts ran no world and evaluated nothing in the tab: the counts stand still across each of them.
        const end = { ...counts };
        for (const [i, next] of [[1, 2], [3, 4], [5, 6]]) {
            const then = marks[next] ?? end, was = marks[i];
            assert.equal(then.injected - was.injected, 0, `step ${i}: a user script was injected for a covered script`);
            assert.equal(then.evals - was.evals, 0, `step ${i}: the debugger evaluated in the tab for a covered script`);
        }
        // The survey answered the four uncovered scripts in the worker; the covered scripts' exec routes are the record.
        assert.equal(log.filter((l) => l.kind === "readonly-worker" && l.reason === "no-page-reads").length, 4, `a covered script was answered by the worker's survey: ${JSON.stringify(log.map((l) => `${l.kind}:${l.reason}`))}`);
        assert.deepEqual(log.filter((l) => /^exec-/.test(l.kind)).map((l) => `${l.kind}:${l.reason}`), ["exec-main:plain", "exec-main:plain", "exec-isolated:requested"], JSON.stringify(log.map((l) => `${l.kind}:${l.reason}`)));
    });
}
