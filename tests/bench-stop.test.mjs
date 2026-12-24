// A sweep told to stop (tests/e2e/bench/stop.mjs): it ends with the signal's exit status even though Playwright's own
// SIGTERM listener keeps Node alive, gives the running cells a moment to unwind and no longer, and says so in the done
// line and status.md. The whole sweep under a real signal is in tests/e2e/bench-selftest.spec.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { listenForStop, stopExit, SETTLE_MS, STOP_DEADLINE_MS } from "../tests/e2e/bench/stop.mjs";
import { KILL_GRACE_MS } from "../scripts/test-slot.mjs";
import { doneLine } from "../tests/e2e/bench/sinks.mjs";
import { statusText } from "../tests/e2e/bench/status.mjs";

/** A stand-in process: emits signals, records exits. */
const fake = (opts = {}) => {
    const proc = new EventEmitter(), exits = [], heard = [];
    return { proc, exits, heard, stop: listenForStop({ proc, exit: (c) => exits.push(c), onStop: (s) => heard.push(s), ...opts }) };
};

// --- the signal ---

test("each stop signal is named, told once, and has the exit status a shell gives it", () => {
    for (const [sig, code] of [["SIGTERM", 143], ["SIGHUP", 129], ["SIGINT", 130]]) {
        const f = fake();
        assert.equal(f.stop.stopped(), null);
        f.proc.emit(sig);
        assert.equal(f.stop.stopped(), sig);
        assert.deepEqual(f.heard, [sig]);
        assert.deepEqual(f.exits, [], "the first signal does not exit by itself: the sweep writes its report first");
        assert.equal(stopExit(sig), code);
    }
});

test("a second signal exits at once", () => {
    const f = fake();
    f.proc.emit("SIGTERM");
    f.proc.emit("SIGTERM");
    assert.deepEqual(f.exits, [143]);
    assert.deepEqual(f.heard, ["SIGTERM"]);
});

test("the race returns the work when it ends, and gives up on work that never does only after a signal", async () => {
    const f = fake({ settleMs: 20 });
    assert.equal(await f.stop.race(Promise.resolve("done")), "done");
    let over = false;
    const hung = f.stop.race(new Promise(() => {})).then(() => { over = true; });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(over, false, "no signal, no cut");
    f.proc.emit("SIGTERM");
    await Promise.all([hung, new Promise((r) => setTimeout(r, 60))]);   // the second holds the loop open: the cut's timer is unref'd
    assert.equal(over, true);
});

test("a stop that hangs in its own cleanup exits at the deadline, inside the test queue's grace", async () => {
    const f = fake({ deadlineMs: 20 });
    f.proc.emit("SIGHUP");
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(f.exits, [129]);
    assert.ok(SETTLE_MS < STOP_DEADLINE_MS && STOP_DEADLINE_MS < KILL_GRACE_MS, "SIGKILL must not come first");
});

test("a real process with a listener like Playwright's, which never exits, still ends 143", async () => {
    const src = `import { listenForStop, stopExit } from ${JSON.stringify(new URL("../tests/e2e/bench/stop.mjs", import.meta.url).href)};
        const stop = listenForStop({ settleMs: 50 });
        process.on("SIGTERM", () => {});
        setInterval(() => {}, 1000);
        console.log("up");
        await stop.race(new Promise(() => {}));
        process.exit(stopExit(stop.stopped()));`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", src], { stdio: ["ignore", "pipe", "inherit"] });
    await once(child.stdout, "data");
    child.kill("SIGTERM");
    assert.deepEqual(await once(child, "exit"), [143, null]);
});

// --- what the sweep says afterwards ---

test("the done line and status.md say a sweep was stopped, and by what; neither does otherwise", () => {
    const d = { name: "s", runs: 2, ran: 0, cached: 0, ok: 0, errors: 0, correct: 0, wrong: 0, report: "r.md" };
    assert.match(doneLine({ ...d, stopped: "SIGTERM" }), / stopped=SIGTERM$/);
    assert.doesNotMatch(doneLine(d), /stopped/);
    const s = { name: "s", finished: 1, runs: [{ state: "pending" }] };
    const md = statusText({ ...s, stopped: { signal: "SIGTERM", resume: "node run.mjs s.ts" } }, 1);
    assert.match(md, /0 of 1 runs done; STOPPED by SIGTERM\./);
    assert.match(md, /not recorded\.\nResume: node run\.mjs s\.ts/);
    assert.doesNotMatch(statusText(s, 1), /STOPPED|Resume/);
});
