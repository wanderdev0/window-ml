// stop-send-sites.test.mjs — every place the worker sends a run's call to a page reads its turn's stop: a walk over the source, so a new route without the check fails.
//
// The rule (docs/spec/ASYNC_CALLS.md): a call does not start once its turn is stopped. What each route does at a Stop is
// in stopped-turn-routes.test.mjs; this says that no route is missing.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { scan } from "../scripts/js-scan.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
/** Every worker source file, the router included. */
const FILES = ["src/background.ts", ...fs.readdirSync(path.join(ROOT, "src/sw")).filter((f) => f.endsWith(".ts")).map((f) => `src/sw/${f}`)];
const SOURCE = new Map(FILES.map((f) => [f, scan(fs.readFileSync(path.join(ROOT, f), "utf8")).code]));

/** Every call of a callee in the worker's source, its declaration left out: its file, its line, its arguments and the last of
 *  them. `member` takes a call through an object too (`deps.name(`), a method's signature left out. */
function callsOf(name, { member = false } = {}) {
    const out = [];
    for (const [file, code] of SOURCE) for (const m of code.matchAll(new RegExp(`(?<![\\w$${member ? "" : "."}])${name}\\(`, "g"))) {
        if (/function\s+$/.test(code.slice(0, m.index))) continue;
        const args = [];
        let depth = 1, from = m.index + m[0].length, i = from;
        for (; depth && i < code.length; i++) {
            if ("([{".includes(code[i])) depth++;
            else if (")]}".includes(code[i])) depth--;
            else if (code[i] === "," && depth === 1) { args.push(code.slice(from, i).trim()); from = i + 1; }
        }
        args.push(code.slice(from, i - 1).trim());
        if (member && /^\w+\??:/.test(args[0])) continue;
        out.push({ file, line: code.slice(0, m.index).split("\n").length, args, last: args.at(-1) });
    }
    return out;
}

// --- the senders: each call names its turn's check, or is listed as one a Stop does not hold back ---

/** The functions that reach a page for a call, which take the check last, each with the title (as its test writes it) of a row
 *  that lands a Stop right before its send. */
const SENDERS = {
    delegateSend: "Stop between a ${name} call's dispatch and its send: nothing is sent to the page",
    cdpClick: "Stop ${when}, before a debugger ${what}: no input is dispatched",
    cdpKeyType: "Stop between a debugger type's focusing click and its keys: no key is dispatched",
    cdpEval: "Stop ${when}, before a debugger exec: the script is not evaluated",
    cdpShadowResolve: "Stop while the page answers, before a describe inside a sealed shadow root: the selector is not resolved",
    cdpScreenshot: "Stop ${when}: a look takes no picture",
    captureOwnTab: "Stop while the browser says whether the tab is showing, with the debugger off: a look takes no picture",
    ensureDebuggerAttached: "Stop right before the debugger attaches for ${what}: it is not attached",
    navigateFromNoTab: "Stop between an approved navigate from no tab and its open: no tab is opened",
    workerLook: "Stop between two of a look's questions: the page is asked no more",
    workerLocate: "Stop before a locate's first question: the page is asked nothing",
    workerVerify: "Stop between a verify's questions: the page is asked no more",
    workerAnswerMedia: "Stop while the page answers an answer's selector: no picture of the element is asked for",
    workerPythonImage: "Stop between a python_exec's image and its first question: the page is not asked",
    workerMint: "Stop between a python_exec's cast and its mint: the page mints no token",
    workerPageTable: "Stop between a cell's ml.table and its send: the page is not asked for the table",
    workerPageDocument: "Stop between a fetch of the page the run is on and its send: the page is not asked for its document",
};
/** The files those rows are in. */
const ROW_FILES = ["tests/stopped-turn-routes.test.mjs", "tests/redteam-stopped-turn-routes.test.mjs", "tests/no-tab-run.test.mjs"];

test("each sender names a row that exists", () => {
    // A title is a whole string literal that starts a row: `test("…"`, or the first item of a table's line.
    const rows = ROW_FILES.map((f) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
    const isRow = (title) => ["test(", "["].some((open) => ['"', "`"].some((q) => new RegExp(`^\\s*(for .*|\\]\\) )?${RegExp.escape(open + q + title + q)}`, "m").test(rows)));
    assert.equal(isRow("Stop at a moment no row has"), false, "control");
    for (const [sender, title] of Object.entries(SENDERS)) assert.ok(isRow(title), `${sender} names no row: "${title}"`);
});

/** The sends that pass no check, by file and sender: how many, and why a Stop does not hold them back. */
const UNHELD = {
    "src/background.ts cdpClick": [1, "no page can send it (it is never relayed: tests/redteam.test.js, a forged CDP click); only an extension page could"],
    "src/background.ts cdpScreenshot": [1, "a page's own capture request: it names no run, so no turn's Stop is read, also when a page-built run's look or an approved script makes it; the origin and privacy gates apply"],
    "src/background.ts captureOwnTab": [1, "a page's own capture request: it names no run, so no turn's Stop is read, also when a page-built run's look or an approved script makes it; the origin and privacy gates apply"],
    "src/sw/sw-sessions.ts captureOwnTab": [1, "the person's own look at the tab"],
    "src/sw/move-run.ts delegateSend": [3, "a turn's finish on the page it leaves, or on one the run does not stay on"],
    "src/sw/sw-run-host.ts delegateSend": [1, "a turn's finish"],
};

test("each send of a run's call to a page is given its turn's stop, and the ones that are not are the listed ones", () => {
    const unheld = {};
    for (const s of Object.keys(SENDERS)) {
        const sites = callsOf(s);
        assert.ok(sites.length, `${s} is called somewhere: a renamed sender is renamed here`);
        for (const c of sites) {
            if (/\b(stopped|turnStopped)\b/.test(c.last)) continue;
            assert.equal(c.last, "null", `${c.file}:${c.line} calls ${s} without its turn's stop`);
            unheld[`${c.file} ${s}`] = (unheld[`${c.file} ${s}`] ?? 0) + 1;
        }
    }
    assert.deepEqual(unheld, Object.fromEntries(Object.entries(UNHELD).map(([k, [n]]) => [k, n])));
});

// --- placing a run on a page: its send takes the caller's stop, so each caller that gives none is listed ---

/** The calls of `adoptOnTab` that give no stop, or give one only sometimes, by file and by what they give: how many, and why. */
const ADOPT_UNHELD = {
    "src/sw/sw-run-start.ts none": [2, "a run's start, and a later turn's: the turn is not hosted yet, so it has no stop to read"],
    "src/sw/sw-run-host.ts none": [1, "a navigate's arrival the person allowed: the run is registered on the page it is on, and each call after reads its turn's stop at its own send"],
    "src/sw/sw-sessions.ts null": [2, "the person's resume of a held or saved session: no turn of it is running"],
    "src/sw/move-run.ts nav ? null : turn.stopped": [1, "a navigate's own move; a move the person asked for gives its turn's stop. The stop is read again once the page has answered"],
};

test("each caller that places a run on a page gives its turn's stop, and the ones that do not are the listed ones", () => {
    const STOPPED = 5;   // adoptOnTab(tabId, runId, rebuild, judge, site, stopped, picked)
    const code = SOURCE.get("src/sw/adopt-run.ts"), at = code.indexOf("function adoptOnTab(");
    assert.match(code.slice(at, code.indexOf("{", at)).split(",")[STOPPED], /^\s*stopped\b/, "control: the stop is the argument read here");
    const calls = callsOf("adoptOnTab", { member: true }), unheld = {};
    assert.ok(calls.length >= 6, `control: the callers are found (${calls.length})`);
    for (const c of calls) {
        const gives = c.args[STOPPED] ?? "none";
        if (/\b(stopped|turnStopped)\b/.test(gives) && !/\b(null|undefined)\b/.test(gives)) continue;
        const key = `${c.file} ${gives}`;
        unheld[key] = (unheld[key] ?? 0) + 1;
    }
    assert.deepEqual(unheld, Object.fromEntries(Object.entries(ADOPT_UNHELD).map(([k, [n]]) => [k, n])));
    // Handed on under another name, a caller would not be seen above: only the router's deps for the session store do that.
    const handed = {};
    for (const [file, src] of SOURCE) for (const line of src.split("\n")) {
        if (/^import\b/.test(line)) continue;
        const n = [...line.matchAll(/(?<!typeof )\badoptOnTab\b(?!\()/g)].length;
        if (n) handed[file] = (handed[file] ?? 0) + n;
    }
    assert.deepEqual(handed, { "src/background.ts": 1 });
});

// --- the browser's own APIs: a new direct use is a new route ---

const RAW = /\b(tabs\??\.(sendMessage|create|update|reload|captureVisibleTab)|scripting\??\.executeScript|debugger\??\.sendCommand|userScripts\??\.execute)\b/g;
/** How many direct uses each worker file has. A changed count is a route to look at: one a run's call takes reads its
 *  turn's stop in the synchronous step of the send, and has a row in stopped-turn-routes.test.mjs. */
const DIRECT = {
    "src/background.ts": 10,           // the router's: the person's highlights, settings and print tabs
    "src/sw/delegate-send.ts": 4,      // the call's send (checked), the ping, the rebuild of a discarded tab (checked)
    "src/sw/no-tab-nav.ts": 1,         // the open (checked)
    "src/sw/page-tools-read.ts": 1,    // the list of the page's own tools
    "src/sw/sw-capture.ts": 2,         // a tab's own capture (checked), and an extension page's of the tab showing
    "src/sw/sw-cdp.ts": 11,            // the debugger's input, evaluate and resolve (checked), its lookups and its cleanup
    "src/sw/sw-crash-reload.ts": 1,
    "src/sw/sw-exec-task.ts": 1,       // halting an exec
    "src/sw/sw-fetch.ts": 8,           // a rendered fetch's own tab, which the fetch's abort ends
    "src/sw/sw-isolated-exec.ts": 8,   // the isolated world's evaluate (checked), its setup, its answers and its cleanup (a cancelled script's names ended)
    "src/sw/sw-js-idle.ts": 1,         // our own code emptying a run's idle scope in its world: never while a call of the run is attached
    "src/sw/sw-open-chat.ts": 2,
    "src/sw/sw-page-restore.ts": 2,
    "src/sw/sw-presence.ts": 8,
    "src/sw/sw-python.ts": 1,          // a page-started cell's live output
    "src/sw/sw-run-host.ts": 1,        // telling a survey to stop
    "src/sw/sw-run-state.ts": 1,
    "src/sw/sw-runs.ts": 2,            // whether the browser may discard the tab
    "src/sw/sw-sessions.ts": 7,        // the person's session commands; the highlight is one send in two forms, to one document or to the tab
    "src/sw/sw-side-panel.ts": 1,
    "src/sw/trusted-window.ts": 2,     // the mark sent to our own documents and shell in the tab, which carries only its number
    "src/sw/worker-vision.ts": 2,      // a shot's watch: its start (checked) and its end
};

test("no worker file gains a direct way to a tab without this list being looked at", () => {
    const found = {};
    for (const [file, code] of SOURCE) { const n = [...code.matchAll(RAW)].length; if (n) found[file] = n; }
    assert.deepEqual(found, DIRECT);
});
