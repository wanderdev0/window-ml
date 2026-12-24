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

/** Every call of a callee in the worker's source, its declaration left out: its file, its line and its last argument. */
function callsOf(name) {
    const out = [];
    for (const [file, code] of SOURCE) for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${name}\\(`, "g"))) {
        if (/function\s+$/.test(code.slice(0, m.index))) continue;
        let depth = 1, from = m.index + m[0].length, i = from;
        for (; depth && i < code.length; i++) {
            if ("([{".includes(code[i])) depth++;
            else if (")]}".includes(code[i])) depth--;
            else if (code[i] === "," && depth === 1) from = i + 1;
        }
        out.push({ file, line: code.slice(0, m.index).split("\n").length, last: code.slice(from, i - 1).trim() });
    }
    return out;
}

// --- the senders: each call names its turn's check, or is listed as one a Stop does not hold back ---

/** The functions that reach a page for a call, which take the check last. */
const SENDERS = ["delegateSend", "cdpClick", "cdpKeyType", "cdpEval", "cdpShadowResolve", "cdpScreenshot", "captureOwnTab", "ensureDebuggerAttached", "navigateFromNoTab", "workerLook", "workerLocate",
    "workerVerify", "workerAnswerMedia", "workerPythonImage", "workerMint", "workerPageTable", "workerPageDocument"];
/** The sends that pass no check, by file and sender: how many, and why a Stop does not hold them back. */
const UNHELD = {
    "src/background.ts cdpClick": [1, "no page can send it (it is never relayed: tests/redteam.test.js, a forged CDP click); only an extension page could"],
    "src/background.ts cdpShadowResolve": [1, "a page's own read, which names no run and is not a run's to stop: it answers the same with no run, a live one and a stopped one (stopped-turn-routes.test.mjs)"],
    "src/background.ts cdpScreenshot": [1, "a page's own capture request, which names no run"],
    "src/background.ts captureOwnTab": [1, "the same request, with the debugger off"],
    "src/sw/sw-sessions.ts captureOwnTab": [1, "the person's own look at the tab"],
    "src/sw/adopt-run.ts delegateSend": [1, "an adopt: the run is placed, no call is made"],
    "src/sw/move-run.ts delegateSend": [2, "a turn's finish on the page it leaves"],
    "src/sw/sw-run-host.ts delegateSend": [1, "a turn's finish"],
};

test("each send of a run's call to a page is given its turn's stop, and the ones that are not are the listed ones", () => {
    const unheld = {};
    for (const s of SENDERS) {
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

// --- the browser's own APIs: a new direct use is a new route ---

const RAW = /\b(tabs\??\.(sendMessage|create|update|reload)|scripting\??\.executeScript|debugger\??\.sendCommand|userScripts\??\.execute)\b/g;
/** How many direct uses each worker file has. A changed count is a route to look at: one a run's call takes reads its
 *  turn's stop in the synchronous step of the send, and has a row in stopped-turn-routes.test.mjs. */
const DIRECT = {
    "src/background.ts": 10,           // the router's: the person's highlights, settings and print tabs
    "src/sw/delegate-send.ts": 4,      // the call's send (checked), the ping, the rebuild of a discarded tab (checked)
    "src/sw/no-tab-nav.ts": 1,         // the open (checked)
    "src/sw/page-tools-read.ts": 1,    // the list of the page's own tools
    "src/sw/sw-cdp.ts": 11,            // the debugger's input, evaluate and resolve (checked), its lookups and its cleanup
    "src/sw/sw-crash-reload.ts": 1,
    "src/sw/sw-exec-task.ts": 1,       // halting an exec
    "src/sw/sw-fetch.ts": 8,           // a rendered fetch's own tab, which the fetch's abort ends
    "src/sw/sw-isolated-exec.ts": 7,   // the isolated world's evaluate (checked), its setup, its answers and its cleanup
    "src/sw/sw-open-chat.ts": 2,
    "src/sw/sw-page-restore.ts": 2,
    "src/sw/sw-presence.ts": 8,
    "src/sw/sw-python.ts": 1,          // a page-started cell's live output
    "src/sw/sw-run-host.ts": 1,        // telling a survey to stop
    "src/sw/sw-run-state.ts": 1,
    "src/sw/sw-runs.ts": 2,            // whether the browser may discard the tab
    "src/sw/sw-sessions.ts": 6,        // the person's session commands
    "src/sw/sw-side-panel.ts": 1,
    "src/sw/worker-vision.ts": 2,      // a shot's watch: its start (checked) and its end
};

test("no worker file gains a direct way to a tab without this list being looked at", () => {
    const found = {};
    for (const [file, code] of SOURCE) { const n = [...code.matchAll(RAW)].length; if (n) found[file] = n; }
    assert.deepEqual(found, DIRECT);
});
