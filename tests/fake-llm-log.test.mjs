// tests/fake-llm-log.test.mjs — the fake-LLM request log: what the fake records, and what fake-log.mjs attaches.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFakeLlm } from "./e2e/fake-llm.mjs";
import { buildFakeLog, shouldAttachFakeLog, drainTestWindow } from "./e2e/fake-log.mjs";
import { MARKED, markIndex, scan } from "../scripts/js-scan.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const E2E_DIR = path.join(ROOT, "tests", "e2e");
const FIXTURE_MODULE = path.join(E2E_DIR, "fake-log-fixture.mjs");

/** Relative paths of every .mjs file under `dir`, recursively, sorted; node_modules skipped. */
function mjsFilesUnder(dir) {
    const out = [];
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            if (e.name === "node_modules") continue;
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.isFile() && e.name.endsWith(".mjs")) out.push(path.relative(dir, p));
        }
    };
    walk(dir);
    return out.sort();
}

/** Relative paths of every file under `dir` that playwright.config's testMatch /.*\.spec\.mjs$/ keeps. */
function specFilesUnder(dir) {
    return mjsFilesUnder(dir).filter((rel) => /.*\.spec\.mjs$/.test(rel));
}

/** POST one chat request to the fake. */
async function chat(fake, content, tools = true) {
    await fetch(fake.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "fake-model", messages: [{ role: "user", content }], ...(tools ? { tools: [{ type: "function", function: { name: "t" } }] } : {}) }),
    });
}

// --- the fake's snapshot: arrival time, body, script step, side flag ---
test("snapshot records every request with its arrival time, and every chat call's body, script step and side flag", async () => {
    const fake = await startFakeLlm({ model: "fake-model" });
    try {
        fake.setScript([{ content: "one" }, { content: "two" }]);
        await chat(fake, "first");
        fake.setSide(() => ({ content: "side" }));
        await chat(fake, "side ask", false);
        await chat(fake, "second");
        const s = fake.snapshot();
        assert.deepEqual(s.calls.map((c) => [c.scriptIndex, c.side]), [[0, false], [null, true], [1, false]], "the script step each chat call took, and a side call takes none");
        assert.deepEqual(s.calls.map((c) => c.body.messages[0].content), ["first", "side ask", "second"]);
        assert.ok(s.calls.every((c) => typeof c.at === "number" && c.path.endsWith("/chat/completions")), "each chat call carries its arrival time and route");
        assert.equal(s.requests.length, 3);
        assert.ok(s.requests.every((r) => typeof r.at === "number" && r.method === "POST" && r.path.endsWith("/chat/completions")));
        assert.equal(fake.calls().length, 3, "calls() stays bodies only");
        assert.equal(fake.calls()[0].model, "fake-model");
    } finally { await fake.stop(); }
});

// --- buildFakeLog: the whole log plus the test's window ---
test("buildFakeLog names the test's outcome and marks this test's call and request window in the full log", () => {
    const snap = { calls: [{ at: 1 }, { at: 2 }, { at: 3 }], requests: [{ at: 1 }, { at: 2 }] };
    const out = buildFakeLog([{ origin: "http://x", snapshot: () => snap, mark: { calls: 1, requests: 1 } }], { title: "a row", status: "failed", expectedStatus: "passed", retry: 0 });
    assert.deepEqual(out, {
        test: "a row", status: "failed", expected: "passed", retry: 0,
        fakes: [{ origin: "http://x", window: { calls: [1, 3], requests: [1, 2] }, calls: snap.calls, requests: snap.requests }],
    });
});

// --- the per-test fake window: drain passes only on idle, fails late traffic and parked gates on the leaving test ---
test("drainTestWindow passes when no extension has a run and no fake reply is in flight", async () => {
    const log = { calls: [], requests: [] };
    const fake = { origin: "http://idle", snapshot: () => ({ calls: log.calls.slice(), requests: log.requests.slice() }), inFlight: () => 0 };
    await drainTestWindow([fake], [{ runState: async () => ({ active: 0, pendingApprovals: 0 }) }], "an idle row");
});

test("drainTestWindow waits on an in-flight fake reply until it is answered", async () => {
    let flight = 1;
    const fake = { origin: "http://busy", snapshot: () => ({ calls: [], requests: [] }), inFlight: () => flight };
    let checks = 0;
    const ext = { runState: async () => ({ active: 0, pendingApprovals: 0 }) };
    const orig = ext.runState;
    ext.runState = async () => { checks++; if (checks === 2) flight = 0; return orig(); };
    await drainTestWindow([fake], [ext], "an in-flight row");
    assert.ok(checks >= 2, "drain looked again after the reply settled");
});

test("drainTestWindow fails the leaving test on a late fake model call, naming its path and script step", async () => {
    const log = { calls: [], requests: [] };
    let polls = 0;
    const fake = { origin: "http://late", snapshot: () => ({ calls: log.calls.slice(), requests: log.requests.slice() }), inFlight: () => 0 };
    const ext = {
        runState: async () => {
            polls++;
            if (polls === 1) {
                log.requests.push({ at: Date.now(), method: "POST", path: "/api/chat/completions" });
                log.calls.push({ at: Date.now(), path: "/api/chat/completions", body: {}, scriptIndex: 1, side: false });
                return { active: 1 };
            }
            return { active: 0 };
        },
    };
    await assert.rejects(
        () => drainTestWindow([fake], [ext], "the leaving row"),
        (e) => /test "the leaving row" left a late model call after it ended: 1 chat call\(s\) on http:\/\/late \(first call: \/api\/chat\/completions, scriptIndex=1, side=false\)/.test(e.message),
    );
});

test("drainTestWindow does not fail a late non-chat health probe once the extension is idle", async () => {
    const log = { calls: [], requests: [] };
    let polls = 0;
    const fake = { origin: "http://probe", snapshot: () => ({ calls: log.calls.slice(), requests: log.requests.slice() }), inFlight: () => 0 };
    const ext = {
        runState: async () => {
            polls++;
            if (polls === 1) log.requests.push({ at: Date.now(), method: "GET", path: "/api/models" });
            return { active: 0, pendingApprovals: 0 };
        },
    };
    await drainTestWindow([fake], [ext], "the probing row");
    assert.ok(polls >= 1);
});

test("drainTestWindow fails a run left parked at an approval gate instead of waiting on it", async () => {
    const fake = { origin: "http://gate", snapshot: () => ({ calls: [], requests: [] }), inFlight: () => 0 };
    const ext = { runState: async () => ({ active: 1, pendingApprovals: 1 }) };
    await assert.rejects(
        () => drainTestWindow([fake], [ext], "the parked row"),
        (e) => /test "the parked row" left a run parked at an approval gate \(1 pending gate\(s\), 1 active run\(s\)\)/.test(e.message),
    );
});
test("drainTestWindow polls until an active run ends, even with no call or reply in flight", async () => {
    const fake = { origin: "http://active", snapshot: () => ({ calls: [], requests: [] }), inFlight: () => 0 };
    let polls = 0;
    const ext = { runState: async () => ({ active: ++polls < 4 ? 1 : 0, pendingApprovals: 0 }) };
    await drainTestWindow([fake], [ext], "the active row", 2000);
    assert.equal(polls, 4, "drain kept polling while the extension reported an active run");
});

test("drainTestWindow fails on its deadline when a run stays active, naming active runs and in-flight replies", { timeout: 2000 }, async () => {
    const fake = { origin: "http://stuck", snapshot: () => ({ calls: [], requests: [] }), inFlight: () => 0 };
    const ext = { runState: async () => ({ active: 1, pendingApprovals: 0 }) };
    await assert.rejects(
        () => drainTestWindow([fake], [ext], "the stuck row", 200),
        (e) => /test "the stuck row" left work running after it ended: 1 active run\(s\), 0 in-flight fake request\(s\)$/.test(e.message),
    );
});

test("drainTestWindow bounds a runState that never answers by its deadline and names the extension", { timeout: 2000 }, async () => {
    const fake = { origin: "http://hung", snapshot: () => ({ calls: [], requests: [] }), inFlight: () => 0 };
    const ext = { label: "hung-ext", runState: () => new Promise(() => {}) };
    await assert.rejects(
        () => drainTestWindow([fake], [ext], "the hung row", 200),
        (e) => /test "the hung row" left work running after it ended: 0 active run\(s\), 0 in-flight fake request\(s\) \(hung-ext runState did not answer within 200 ms\)$/.test(e.message),
    );
});


// --- shouldAttachFakeLog: every status Playwright can report ---
test("shouldAttachFakeLog writes nothing for a clean pass or expected failure, and attaches on any other status or a retry", () => {
    const PLAYWRIGHT_STATUSES = ["passed", "failed", "timedOut", "skipped", "interrupted"];
    const cases = [
        { status: "passed", expectedStatus: "passed", retry: 0, attach: false, why: "clean first-try pass" },
        { status: "failed", expectedStatus: "passed", retry: 0, attach: true, why: "failed first attempt" },
        { status: "timedOut", expectedStatus: "passed", retry: 0, attach: true, why: "timed-out first attempt" },
        { status: "skipped", expectedStatus: "passed", retry: 0, attach: true, why: "skipped when passed was expected" },
        { status: "interrupted", expectedStatus: "passed", retry: 0, attach: true, why: "interrupted first attempt" },
        { status: "failed", expectedStatus: "failed", retry: 0, attach: false, why: "expected failure (test.fail) on its first try" },
        { status: "passed", expectedStatus: "passed", retry: 1, attach: true, why: "retry that passes" },
        ...PLAYWRIGHT_STATUSES.map((status) => ({ status, expectedStatus: status, retry: 0, attach: false, why: `${status} matching its expected status on the first try` })),
        ...PLAYWRIGHT_STATUSES.map((status) => ({ status, expectedStatus: status, retry: 1, attach: true, why: `${status} on a retry` })),
    ];
    for (const c of cases) assert.equal(shouldAttachFakeLog(c), c.attach, c.why);
    assert.deepEqual(PLAYWRIGHT_STATUSES, ["passed", "failed", "timedOut", "skipped", "interrupted"], "every Playwright TestResult status has a row above");
});

// --- every e2e spec gets the hook: import it from the fixture module, never straight from @playwright/test ---
test("every file playwright.config's testMatch keeps under tests/e2e imports test from fake-log-fixture.mjs and none imports @playwright/test directly", () => {
    const files = specFilesUnder(E2E_DIR);
    assert.ok(files.includes("cross-page.spec.mjs"), "there are e2e spec files to check");
    for (const rel of files) {
        const file = path.join(E2E_DIR, rel);
        const src = fs.readFileSync(file, "utf8");
        const specifiers = [...src.matchAll(/from\s*["']([^"']+)["']/g)].map((m) => m[1]);
        const importsFixture = specifiers.some((s) => s.startsWith(".") && path.resolve(path.dirname(file), s) === FIXTURE_MODULE);
        assert.ok(importsFixture, `${rel} imports the Playwright test fixture, so its spec file gets the fake-log hook`);
        assert.doesNotMatch(src, /from\s*["']@playwright\/test["']/, `${rel} imports from @playwright/test, which skips the hooked test`);
    }
});

// --- no other e2e module can hand a spec Playwright's unhooked test ---
test("no tests/e2e .mjs other than fake-log-fixture.mjs imports or re-exports test from @playwright/test", () => {
    const files = mjsFilesUnder(E2E_DIR);
    assert.ok(files.includes("harness.mjs"), "there are tests/e2e .mjs files to check");
    for (const rel of files) {
        const file = path.join(E2E_DIR, rel);
        if (path.resolve(file) === FIXTURE_MODULE) continue;
        const { code, strings } = scan(fs.readFileSync(file, "utf8"));
        for (const m of code.matchAll(new RegExp(`\\b(?:import|export)\\b([^;]*?)\\bfrom\\s*${MARKED}`, "g"))) {
            if (strings[markIndex(m[2])]?.value !== "@playwright/test") continue;
            const clause = m[1].trim();
            if (/\btest\b/.test(clause) || clause.includes("*")) {
                assert.fail(`${rel} imports or re-exports test from @playwright/test (${clause}); import the hooked test from fake-log-fixture.mjs instead`);
            }
        }
        for (const m of code.matchAll(new RegExp(`\\bimport\\s*\\(\\s*${MARKED}\\s*\\)`, "g"))) {
            assert.notEqual(strings[markIndex(m[1])]?.value, "@playwright/test", `${rel} dynamically imports @playwright/test; import the hooked test from fake-log-fixture.mjs instead`);
        }
    }
});

// --- the two-file row: a worker's second spec file still attaches its fake's log ---
test("a second spec file in the same Playwright worker attaches fake-calls on both its failed attempt and its retry pass", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fake-log-twofile-"));
    try {
        const fixture = pathToFileURL(path.join(ROOT, "tests", "e2e", "fake-log-fixture.mjs")).href;
        const logMod = pathToFileURL(path.join(ROOT, "tests", "e2e", "fake-log.mjs")).href;
        for (const name of ["za", "zb"]) {
            fs.writeFileSync(path.join(tmp, `${name}.spec.mjs`), `import { test, expect } from ${JSON.stringify(fixture)};
import { registerFake } from ${JSON.stringify(logMod)};
test("fails first try, passes on retry (${name})", async ({}, testInfo) => {
    registerFake({ origin: "http://${name}", snapshot: () => ({ calls: [{ at: 1 }], requests: [] }) });
    if (testInfo.retry === 0) throw new Error("first attempt fails");
    expect(1).toBe(1);
});
`);
        }
        fs.writeFileSync(path.join(tmp, "playwright.config.mjs"), `export default { testDir: ".", testMatch: /\\.spec\\.mjs$/, workers: 1, retries: 1, timeout: 5000, reporter: [["json", { outputFile: "./report.json" }]] };\n`);
        const cli = path.join(ROOT, "node_modules", "@playwright", "test", "cli.js");
        const r = spawnSync(process.execPath, [cli, "test", "--config", path.join(tmp, "playwright.config.mjs")], { cwd: tmp, encoding: "utf8", timeout: 60_000 });
        assert.equal(r.status, 0, `playwright run failed (status=${r.status}, signal=${r.signal}, error=${r.error?.code}):\n${r.stdout}\n${r.stderr}`);
        const report = JSON.parse(fs.readFileSync(path.join(tmp, "report.json"), "utf8"));
        const results = [];
        const walk = (s) => {
            for (const sp of s.specs || []) for (const t of sp.tests || []) for (const res of t.results) results.push({ file: path.basename(sp.file), ...res });
            for (const c of s.suites || []) walk(c);
        };
        walk(report);
        for (const file of ["za.spec.mjs", "zb.spec.mjs"]) {
            const rs = results.filter((x) => x.file === file);
            assert.equal(rs.length, 2, `${file} ran a failed attempt and a retry pass`);
            for (const res of rs) {
                const att = (res.attachments || []).find((a) => a.name === "fake-calls");
                assert.ok(att, `${file} attempt retry=${res.retry} (${res.status}) attached fake-calls`);
            }
        }
        const zbRetry = results.find((x) => x.file === "zb.spec.mjs" && x.retry === 1);
        const att = zbRetry.attachments.find((a) => a.name === "fake-calls");
        const findFile = (dir, base) => {
            for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
                const p = path.join(dir, e.name);
                if (e.isDirectory()) { const hit = findFile(p, base); if (hit) return hit; }
                else if (e.name === base) return p;
            }
            return null;
        };
        const attPath = fs.existsSync(att.path) ? att.path : findFile(path.join(tmp, "test-results"), path.basename(att.path));
        assert.ok(attPath, `attachment file for fake-calls found (reported path: ${att.path})`);
        const body = JSON.parse(fs.readFileSync(attPath, "utf8"));
        assert.ok(body.fakes.some((f) => f.origin === "http://zb"), "the second file's attached log carries its own fake");
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
