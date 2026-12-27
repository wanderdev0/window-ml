// task-feed.test.mjs — the person's background-task list from the worker's side (CHAT_PAGE.md, "Background tasks";
// ASYNC_CALLS.md, ruling b): TASK_LIST answers every run's task table as TaskRows, TASK_CANCEL is the person's Stop, and
// both are for extension pages only. In the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`).
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");
const { HANDLE_MAP } = await import("../src/page-relay.ts");
const { COMMAND_SCOPE } = await import("../src/session/session-host.ts");

const SITE_URL = "https://site.example/page";
const T = { timeout: 30000 };
const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const SECRET = { name: "PLUG_PASSWORD", value: "REALSECRET-alpha-77" };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await tick(); };

/** A worker-built run on tab 7 whose first turn has ended, with its task feed and the person's Stop. */
async function settled(more = {}) {
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test-key-0123456789abcdef0123", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        local: { ml_secret_registry: [SECRET] },
        ...more,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 });
    const events = () => bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event);
    const turns = () => events().filter((e) => e?.kind === "agent-result" && e.id === hash).length;
    const completions = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash) || bg.context.__mlRunStateForTest().starting.includes(hash);
    const idle = (n) => () => turns() >= n && !live();
    assert.ok(await until(idle(1)), "the first turn settles");
    const feed = async () => (await bg.send({ type: "TASK_LIST" }, EXT)).data;
    const stop = (id, at = {}) => bg.send({ type: "TASK_CANCEL", payload: { session: `local:${hash}`, run: hash, id, ...at } }, EXT).then((r) => r.data ?? r);
    const detach = (tool = "ml.sh", extra = {}) => bg.context.__mlDetachTaskForTest(hash, tool, undefined, extra);
    const logOf = async () => (await bg.context.__mlRunLog.all()).filter((e) => e.run === hash);
    const userTexts = () => (completions().at(-1)?.body?.messages ?? []).filter((m) => m.role === "user").map((m) => String(m.content));
    return { bg, hash, feed, stop, detach, turns, completions, idle, live, logOf, userTexts };
}

/** A task table as an earlier build stored it: v1 rows with none of the task list's fields. */
const V1_ROWS = (now) => [
    { v: 1, id: "told1", tool: "ml.sh", startedMs: now - 60_000, leaseMs: 15_000, expectMs: null, status: "done", result: null, text: "built", delivered: false, endedMs: now - 30_000, code: 0 },
    { v: 1, id: "told2", tool: "python_exec", startedMs: now - 90_000, leaseMs: 15_000, expectMs: 4000, status: "failed", result: null, text: "boom", delivered: true, endedMs: now - 80_000, code: null },
];

// --- the feed ---

test("TASK_LIST answers one row per task with its kind, status, owner and Stop's cost, and never the task's text, result or tail", T, async () => {
    const r = await settled();
    const sh = r.detach("ml.sh", { what: "make   all\n  -j4", step: 3 });
    const py = r.detach("python_exec", { what: "import time" });
    const ex = r.detach("exec", { stopCost: "kills-process" });
    py.finish({ text: "the result text RESULT-MARKER", result: "@tool:abc123" });
    await until(async () => (await r.feed()).rows.some((x) => x.id === py.id && x.status === "done"));
    const { rows, at } = await r.feed();
    assert.ok(Math.abs(at - Date.now()) < 5000, "the worker's clock");
    const by = Object.fromEntries(rows.map((x) => [x.id, x]));
    assert.deepEqual({ kind: by[sh.id].kind, status: by[sh.id].status, summary: by[sh.id].summary, stopCost: by[sh.id].stopCost, waiting: by[sh.id].waiting, lifetime: by[sh.id].lifetime },
        { kind: "sh", status: "running", summary: "make all -j4", stopCost: "kills-process", waiting: false, lifetime: "overran" });
    assert.deepEqual(by[sh.id].owner, { session: `local:${r.hash}`, run: r.hash, step: 3, gone: false, title: by[sh.id].owner.title });
    assert.equal(by[py.id].kind, "python");
    assert.equal(by[py.id].stopCost, "may-reset-python");
    assert.equal(by[ex.id].kind, "exec");
    assert.equal(by[ex.id].stopCost, "kills-process", "the executor's own stop cost wins over the tool's");
    assert.equal(by[ex.id].owner.step, null, "no step given reads null");
    assert.equal("end" in by[sh.id], false, "a running row has no end");
    assert.ok(by[py.id].end && typeof by[py.id].end.ms === "number" && by[py.id].end.ms >= by[py.id].startedMs, "an ended row's end is its epoch time");
    const text = JSON.stringify(rows);
    assert.ok(!text.includes("RESULT-MARKER") && !text.includes("@tool:abc123"), `the feed carries a task's text or result: ${text}`);
    for (const x of rows) assert.deepEqual(Object.keys(x).sort(), ["id", "kind", "lifetime", "owner", "startedMs", "status", "stopCost", "summary", "waiting", ...(x.end ? ["end"] : [])].sort(), "no field beyond TaskRow's");
});

test("a row is waiting while its result has not reached the model, and not once a turn read it", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh", { what: "sleep 1" });
    t.finish({ text: "ok" });
    // An ended task starts a turn, which reads it: waiting until then, not after.
    assert.ok(await until(r.idle(2)), "the started turn ran");
    const row = (await r.feed()).rows.find((x) => x.id === t.id);
    assert.equal(row.waiting, false, "a delivered result is not waiting");
});

test("a summary is cut of a registered value and of the server's key and URL, whitespace collapsed, and at most 120 characters", T, async () => {
    const r = await settled();
    const a = r.detach("ml.sh", { what: `curl -H 'X: ${SECRET.value}' http://host/api/chat/completions -H 'Authorization: Bearer sk-test-key-0123456789abcdef0123'` });
    const b = r.detach("ml.sh", { what: "x".repeat(300) });
    await until(async () => (await r.feed()).rows.find((x) => x.id === a.id)?.summary !== "");
    const rows = (await r.feed()).rows;
    const sa = rows.find((x) => x.id === a.id).summary, sb = rows.find((x) => x.id === b.id).summary;
    assert.ok(!sa.includes(SECRET.value), `a registered value reached the summary: ${sa}`);
    assert.ok(!sa.includes("sk-test-key-0123456789abcdef0123"), `the API key reached the summary: ${sa}`);
    assert.ok(!sa.includes("http://host"), `the server URL reached the summary: ${sa}`);
    assert.ok(sa.startsWith("curl -H"), `control: the rest of the line is kept: ${sa}`);
    assert.equal(sb.length, 120);
    assert.ok(sb.endsWith("…"));
    // Stored the same way: the session-storage copy never holds the raw line.
    const stored = JSON.stringify(r.bg.sessionStore[`ml_tasks:${r.hash}`]);
    assert.ok(!stored.includes(SECRET.value) && !stored.includes("sk-test-key-0123456789abcdef0123"), `the stored row holds the raw line: ${stored.slice(0, 300)}`);
});

test("a task of a run on a tab privacy mode covers lists with no summary and no title", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh", { what: "git status" });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary === "git status");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await flush();
    const row = (await r.feed()).rows.find((x) => x.id === t.id);
    assert.equal(row.summary, "", `a covered run's row carries its summary: ${row.summary}`);
    assert.equal(row.owner.title, null, "a covered run's row carries a title");
    assert.equal(row.status, "running", "control: the row itself is listed");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });
    await flush();
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).summary, "git status", "control: uncovered, the summary is back");
});

test("rows are sorted by session, then newest start first", T, async () => {
    const r = await settled();
    const a = r.detach("ml.sh");
    await new Promise((res) => setTimeout(res, 5));
    const b = r.detach("ml.sh");
    const now = Date.now();
    r.bg.sessionStore["ml_tasks:00000000"] = V1_ROWS(now);
    const ids = (await r.feed()).rows.map((x) => x.id);
    const mine = ids.filter((id) => id === a.id || id === b.id);
    assert.deepEqual(mine, [b.id, a.id], "newest first inside a session");
    assert.ok(ids.indexOf("told1") < ids.indexOf(b.id), "session local:00000000 sorts before the run's");
});

/** Rename the run's session through the sessions port, as the chat page does, and wait for the new title to be in the index. */
async function renamed(r, title) {
    const port = r.bg.connect("ml-sessions", EXT);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 501, command: { type: "session.rename", session: { runtime: "local", hash: r.hash }, title } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 501)), "the rename was answered");
    return port;
}

test("a registered value that starts near character 110 is scrubbed BEFORE the cut: no prefix of it reaches the summary or the stored row", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh", { what: `${"x".repeat(108)} ${SECRET.value} and more after it` });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary !== "");
    const summary = (await r.feed()).rows.find((x) => x.id === t.id).summary;
    const stored = JSON.stringify(r.bg.sessionStore[`ml_tasks:${r.hash}`]);
    for (let k = 6; k <= SECRET.value.length; k++) {
        const prefix = SECRET.value.slice(0, k);
        assert.ok(!summary.includes(prefix), `a ${k}-character prefix of the registered value reached the summary: ${summary}`);
        assert.ok(!stored.includes(prefix), `a ${k}-character prefix of the registered value reached the stored row: ${stored.slice(0, 400)}`);
    }
    assert.ok(summary.startsWith("xxxxxxxx") && summary.length === 120 && summary.endsWith("…"), `control: the line is kept and cut at 120: ${summary}`);
    assert.ok(summary.includes("[REDACTED"), `control: the value was cut out, not the line dropped: ${summary}`);
});

test("a session title holding a registered value and the server's key is scrubbed in the stored row and in the feed's owner title", T, async () => {
    const KEY = "sk-test-key-0123456789abcdef0123";
    const r = await settled();
    await renamed(r, `Plan for ${SECRET.value} with ${KEY}`);
    const t = r.detach("ml.sh", { what: "ls" });
    await until(() => r.bg.sessionStore[`ml_tasks:${r.hash}`]?.find((x) => x.id === t.id)?.title !== undefined);
    const stored = JSON.stringify(r.bg.sessionStore[`ml_tasks:${r.hash}`]);
    assert.ok(stored.includes("Plan for"), `control: the title was kept on the row: ${stored.slice(0, 300)}`);
    assert.ok(!stored.includes(SECRET.value) && !stored.includes(KEY), `the stored row holds the raw title: ${stored.slice(0, 400)}`);
    const owner = (await r.feed()).rows.find((x) => x.id === t.id).owner;
    assert.ok(typeof owner.title === "string" && owner.title.startsWith("Plan for"), `control: the feed names the title: ${owner.title}`);
    assert.ok(!owner.title.includes(SECRET.value) && !owner.title.includes(KEY), `the owner title holds the raw title: ${owner.title}`);
});

test("a run's session title is shown while its tab is uncovered and is null while privacy mode covers it, and shown again after", T, async () => {
    const r = await settled();
    await renamed(r, "Flights to Lisbon");
    const t = r.detach("ml.sh", { what: "git status" });
    const title = async () => (await r.feed()).rows.find((x) => x.id === t.id).owner.title;
    assert.equal(await title(), "Flights to Lisbon", "control: uncovered, the title is shown");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await flush();
    assert.equal(await title(), null, "a covered run's row carries its session title");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });
    await flush();
    assert.equal(await title(), "Flights to Lisbon", "control: uncovered again, the title is back");
});

// --- what the list says each real executor runs: the summary through the real call, not through the test seam ---

test("a really detached isolated exec lists with its script's first line as the summary, cut of a registered value, and the stored row never holds the raw line", T, async () => {
    let turns = 0, bg, hung = 0;
    const releases = [];
    const code = `const pw = "${SECRET.value}"; return ml.current ? pw : 0`;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test-key-0123456789abcdef0123", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: false, cdp: true },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        local: { ml_secret_registry: [SECRET], ml_site_always: ["https://site.example"] },
        onDebuggerCommand: (method) => { if (method === "Runtime.evaluate") { hung++; return new Promise((res) => releases.push(res)); } if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } }; if (method === "Page.createIsolatedWorld") return { executionContextId: 11 }; return undefined; },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (turns++ === 0) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: code, expect_ms: 30 }) } }] } }] });
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM THE PAGE" };
        },
    });
    // The helper's chrome has no removeListener on onDetach, which the exec's debugger hold calls when its task ends.
    bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "run it", hud: "quiet", surface: "hud", maxSteps: 5 });
    const rowsOf = async () => (await bg.send({ type: "TASK_LIST" }, EXT)).data.rows.filter((x) => x.owner.run === hash);
    assert.ok(await until(async () => (await rowsOf()).some((x) => x.kind === "exec")), `the exec detached (the world was reached ${hung} times)`);
    assert.ok(await until(async () => (await rowsOf()).find((x) => x.kind === "exec")?.summary !== ""), "the summary was written");
    const row = (await rowsOf()).find((x) => x.kind === "exec");
    assert.equal(row.summary, `const pw = "[REDACTED:PLUG_PASSWORD]"; return ml.current ? pw : 0`);
    assert.equal(row.stopCost, "kills-process", "through the debugger, Stop kills the script");
    assert.ok(!JSON.stringify(bg.sessionStore[`ml_tasks:${hash}`]).includes(SECRET.value), "the stored row holds the registered value");
    for (const res of releases) res(undefined);
    await bg.context.__mlCancelAllRunsForTest();
});

test("a really detached fetch_url lists as a fetch, with its address", T, async () => {
    let turns = 0, bg;
    const releases = [];
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test-key-0123456789abcdef0123", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }],
        local: { ml_site_always: ["https://site.example"] },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (call.url.startsWith("https://slow.example/")) return new Promise((res) => releases.push(() => res(jsonResponse({}))));
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (turns++ === 0) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "fetch_url", arguments: JSON.stringify({ url: "https://slow.example/fares", expect_ms: 30 }) } }] } }] });
            // The turn stays open, so its end does not cancel the fetch before the list is read.
            return new Promise((res) => releases.push(() => res(jsonResponse({ choices: [{ message: { content: "done" } }] }))));
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            return msg.type === "RUN_TOOL_IN_PAGE" ? {} : undefined;
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "fetch it", hud: "quiet", surface: "hud", maxSteps: 5 });
    const rowsOf = async () => (await bg.send({ type: "TASK_LIST" }, EXT)).data.rows.filter((x) => x.owner.run === hash);
    assert.ok(await until(async () => (await rowsOf()).length === 1), "the fetch detached");
    const [row] = await rowsOf();
    assert.deepEqual({ kind: row.kind, status: row.status, stopCost: row.stopCost }, { kind: "fetch", status: "running", stopCost: "aborts-request" });
    assert.match(row.summary, /https:\/\/slow\.example\/fares/);
    for (const release of releases) release();
    await bg.context.__mlCancelAllRunsForTest();
});

// --- a run no tab holds, and a covered session's title ---

const SALT = "0123456789abcdef0123456789abcdef0123";
const urlHashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");

test("a run with no tab whose page URL privacy mode holds lists with no summary and no title; with the URL not held, both are shown", T, async () => {
    const r = await settled({ local: { ml_secret_registry: [SECRET], privacyModeSalt: SALT } });
    const port = await renamed(r, "Flights to Lisbon");
    const t = r.detach("ml.sh", { what: "git status" });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary === "git status");
    port.send({ type: "cmd", id: 502, command: { type: "session.resume", session: { runtime: "local", hash: r.hash }, target: { kind: "detached", fromTab: true } } });
    assert.ok(await until(() => port.messages.some((m) => m.type === "result" && m.id === 502)), "the detach was answered");
    assert.equal(port.messages.find((m) => m.type === "result" && m.id === 502).result?.ok, true, JSON.stringify(port.messages.find((m) => m.type === "result" && m.id === 502)));
    await flush();
    const row = async () => (await r.feed()).rows.find((x) => x.id === t.id);
    const free = await row();
    assert.deepEqual({ summary: free.summary, title: free.owner.title }, { summary: "git status", title: "Flights to Lisbon" }, "control: the run's tab is gone and its page is not held");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf("https://other.example/")] } });
    await flush();
    const other = await row();
    assert.deepEqual({ summary: other.summary, title: other.owner.title }, { summary: "git status", title: "Flights to Lisbon" }, "control: another URL being held covers nothing here");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf(SITE_URL)] } });
    await flush();
    const held = await row();
    assert.deepEqual({ summary: held.summary, title: held.owner.title, status: held.status }, { summary: "", title: null, status: "running" }, "a held page's run still lists its row, with nothing it says");
});

test("a run naming a real tab id that privacy mode no longer lists (the tab is gone), on a page privacy mode holds by URL, lists with no summary and no title", T, async () => {
    const r = await settled({ local: { ml_secret_registry: [SECRET], privacyModeSalt: SALT } });
    await renamed(r, "Flights to Lisbon");
    const t = r.detach("ml.sh", { what: "git status" });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary === "git status");
    // The worker was not told the tab closed (it slept through the event): the run still names tab 7, which privacy mode no
    // longer lists (a restart's match leaves a closed tab's entry as a pending hash of its URL).
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf("https://other.example/")] } });
    await flush();
    const free = (await r.feed()).rows.find((x) => x.id === t.id);
    assert.deepEqual({ summary: free.summary, title: free.owner.title }, { summary: "git status", title: "Flights to Lisbon" }, "control: another URL being held covers nothing here");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf(SITE_URL)] } });
    await flush();
    const row = (await r.feed()).rows.find((x) => x.id === t.id);
    assert.deepEqual({ summary: row.summary, title: row.owner.title, status: row.status }, { summary: "", title: null, status: "running" }, "a run naming a tab that is gone, on a held page, lists what it says");
});

test("a covered tab's run whose session title holds a registered value lists the title as null: hidden wins over the scrubbed title", T, async () => {
    const r = await settled();
    await renamed(r, `Plan for ${SECRET.value}`);
    const t = r.detach("ml.sh", { what: "git status" });
    await until(() => r.bg.sessionStore[`ml_tasks:${r.hash}`]?.find((x) => x.id === t.id)?.title !== undefined);
    const shown = (await r.feed()).rows.find((x) => x.id === t.id).owner.title;
    assert.ok(typeof shown === "string" && shown.startsWith("Plan for"), `control: uncovered, the (scrubbed) title is shown: ${shown}`);
    r.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await flush();
    const row = (await r.feed()).rows.find((x) => x.id === t.id);
    assert.equal(row.owner.title, null, "a covered run's row carries its session title");
    assert.ok(!JSON.stringify(row).includes(SECRET.value), "the registered value is in a covered run's row");
});

test("INTENDED SIDE EFFECT: a run on a live, uncovered tab whose session row's page URL privacy mode holds lists hidden", T, async () => {
    // Privacy mode holds the URL, not the tab: another tab (or this one, before the switch is matched again) on the same
    // page is the same page to the person, so the run reading it is hidden whichever tab it names. Hiding is the safe side.
    const r = await settled({ local: { ml_secret_registry: [SECRET], privacyModeSalt: SALT } });
    await renamed(r, "Flights to Lisbon");
    const t = r.detach("ml.sh", { what: "git status" });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary === "git status");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf(SITE_URL)] } });
    await flush();
    const row = (await r.feed()).rows.find((x) => x.id === t.id);
    assert.deepEqual({ summary: row.summary, title: row.owner.title }, { summary: "", title: null });
});

test("UPGRADE: privacy mode as a restart leaves it (the run keeps its old tab id, which is no longer listed; the page is a pending hash) lists the run hidden, and a different pending page leaves it shown", T, async () => {
    const r = await settled({ local: { ml_secret_registry: [SECRET], privacyModeSalt: SALT } });
    const t = r.detach("ml.sh", { what: "git status" });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary === "git status");
    const row = async () => (await r.feed()).rows.find((x) => x.id === t.id);
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf("https://other.example/")] } });
    await flush();
    assert.equal((await row()).summary, "git status", "control: another page pending, nothing hidden");
    r.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [urlHashOf(SITE_URL)] } });
    await flush();
    const hidden = await row();
    assert.deepEqual({ summary: hidden.summary, title: hidden.owner.title, status: hidden.status }, { summary: "", title: null, status: "running" }, "a run on the held page lists what it says");
});

test("the task list's whole answer for a live, an ended and an orphaned row holds no registered value and no key, in any string at any depth", T, async () => {
    const KEY = "sk-test-key-0123456789abcdef0123";
    const r = await settled();
    await renamed(r, `Plan ${SECRET.value} ${KEY}`);
    const what = `deploy --token ${SECRET.value} --key ${KEY}`;
    const live = r.detach("ml.sh", { what, step: 2 });
    const ended = r.detach("python_exec", { what });
    ended.finish({ text: `the result ${SECRET.value} ${KEY}`, result: "@tool:abc123" });
    const orphan = r.detach("ml.sh", { what, unconfirmed: true });
    assert.deepEqual(await r.stop(orphan.id), { confirmed: false });
    await until(async () => { const rows = (await r.feed()).rows; return [live, ended, orphan].every((t) => rows.find((x) => x.id === t.id)?.summary) && rows.find((x) => x.id === ended.id).status === "done"; });
    const answer = (await r.bg.send({ type: "TASK_LIST" }, EXT)).data;
    const by = Object.fromEntries(answer.rows.map((x) => [x.id, x]));
    assert.deepEqual([by[live.id].status, by[ended.id].status, by[orphan.id].status], ["running", "done", "orphaned"], "control: the three states are listed");
    assert.ok(by[live.id].summary.includes("deploy --token"), `control: the line is kept: ${by[live.id].summary}`);
    assert.ok(typeof by[live.id].owner.title === "string" && by[live.id].owner.title.startsWith("Plan"), `control: the live row's owner title is shown, scrubbed: ${by[live.id].owner.title}`);
    const strings = [];
    const walk = (v) => { if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { strings.push(k); walk(x); } };
    walk(answer);
    assert.ok(strings.length > 20, "control: the walk read the answer");
    for (const str of strings) {
        assert.ok(!str.includes(SECRET.value) && !str.includes(KEY), `a string of the answer holds a registered value or the key: ${str}`);
        for (let k = 6; k <= SECRET.value.length; k++) assert.ok(!str.includes(SECRET.value.slice(0, k)), `a prefix of the registered value is in: ${str}`);
    }
});

test("a gone run (no index entry) whose STORED title holds a registered value and the key lists the title scrubbed, never raw", T, async () => {
    const KEY = "sk-test-key-0123456789abcdef0123";
    const r = await settled();
    r.bg.sessionStore["ml_tasks:beef0005"] = [{ ...V1_ROWS(Date.now())[0], id: "tgone01", title: `Plan ${SECRET.value} with ${KEY}` }];
    const row = (await r.feed()).rows.find((x) => x.id === "tgone01");
    assert.equal(row.owner.gone, true, "control: no index entry holds the run");
    assert.ok(typeof row.owner.title === "string" && row.owner.title.startsWith("Plan"), `control: the kept title is shown: ${row.owner.title}`);
    assert.ok(!row.owner.title.includes(SECRET.value) && !row.owner.title.includes(KEY), `the stored title reached the list raw: ${row.owner.title}`);
});

test("a covered tab with no URL hash written yet (the switch lists the tab only) lists the run hidden, on a URL nothing holds", T, async () => {
    const r = await settled();
    await renamed(r, "Flights to Lisbon");
    const t = r.detach("ml.sh", { what: "git status" });
    await until(async () => (await r.feed()).rows.find((x) => x.id === t.id)?.summary === "git status");
    // The switch's own fill of the tab's URL hash is held back: until it lands, only the tab list says the tab is covered.
    const get = r.bg.context.chrome.tabs.get;
    r.bg.context.chrome.tabs.get = async () => { throw new Error("No tab with id"); };   // the fill reads the tab's URL from it
    r.bg.setLocal({ privacyMode: { all: false, tabs: [7], urls: {}, pending: [] } });
    await flush();
    const row = (await r.feed()).rows.find((x) => x.id === t.id);
    r.bg.context.chrome.tabs.get = get;
    assert.deepEqual({ summary: row.summary, title: row.owner.title, status: row.status }, { summary: "", title: null, status: "running" }, "a run on a covered tab lists what it says");
});

// --- what an earlier build stored ---

test("UPGRADE: a task table stored before the task list (no summary, step or title) lists from session storage alone, and Stop on it answers without throwing", T, async () => {
    const r = await settled();
    const now = Date.now();
    r.bg.sessionStore["ml_tasks:beef0001"] = V1_ROWS(now);
    const rows = (await r.feed()).rows.filter((x) => x.owner.run === "beef0001");
    assert.equal(rows.length, 2, "both stored rows are listed");
    const old = rows.find((x) => x.id === "told1");
    assert.deepEqual({ summary: old.summary, step: old.owner.step, gone: old.owner.gone, title: old.owner.title, waiting: old.waiting, kind: old.kind },
        { summary: "", step: null, gone: true, title: null, waiting: true, kind: "sh" });
    assert.equal(rows.find((x) => x.id === "told2").waiting, false, "a delivered row is not waiting");
    const s = await r.bg.send({ type: "TASK_CANCEL", payload: { session: "local:beef0001", run: "beef0001", id: "told1" } }, EXT);
    assert.deepEqual(s.data, { confirmed: true }, "an ended row's Stop stops nothing and says so");
    assert.equal((await r.feed()).rows.find((x) => x.id === "told1").status, "done", "its status stands");
});

test("UPGRADE: a stored row with a field this build does not know lists, and a gone session's header uses the title kept on its rows", T, async () => {
    const r = await settled();
    const now = Date.now();
    r.bg.sessionStore["ml_tasks:beef0002"] = [{ ...V1_ROWS(now)[0], futureField: { nested: [1, 2] }, title: "Flights to Lisbon", summary: "make", step: 4 }];
    const row = (await r.feed()).rows.find((x) => x.owner.run === "beef0002");
    assert.ok(row, "the row lists");
    assert.equal(row.owner.gone, true);
    assert.equal(row.owner.title, "Flights to Lisbon", "a gone session's kept title");
    assert.equal(row.summary, "make");
    assert.equal(row.owner.step, 4);
    assert.equal("futureField" in row, false);
});

test("UPGRADE: a stored stopCost, step and title are read back in the shape they were written, and a bad one is dropped for the tool's default", T, async () => {
    const r = await settled();
    const now = Date.now();
    const base = { ...V1_ROWS(now)[0], tool: "python_exec" };
    r.bg.sessionStore["ml_tasks:beef0003"] = [
        { ...base, id: "tkeep01", stopCost: "kills-process", step: 5 },
        { ...base, id: "tkeep02", tool: "ml.sh", stopCost: "stops-waiting", step: 0 },
        { ...base, id: "tbad001", stopCost: "bogus-cost", step: "3" },
        { ...base, id: "tbad002", stopCost: 7, step: 2.5 },
        { ...base, id: "tnone01" },
    ];
    const by = Object.fromEntries((await r.feed()).rows.filter((x) => x.owner.run === "beef0003").map((x) => [x.id, x]));
    assert.equal(Object.keys(by).length, 5, "every stored row is listed");
    assert.equal(by.tkeep01.stopCost, "kills-process", "a stored stopCost wins over the tool's default (may-reset-python)");
    assert.equal(by.tkeep01.owner.step, 5);
    assert.equal(by.tkeep02.stopCost, "stops-waiting", "a stored stopCost wins over ml.sh's default (kills-process)");
    assert.equal(by.tkeep02.owner.step, 0, "step 0 is an integer and is kept");
    assert.equal(by.tbad001.stopCost, "may-reset-python", "an unknown stopCost string is dropped for the tool's default");
    assert.equal(by.tbad001.owner.step, null, "a step that is a string is dropped");
    assert.equal(by.tbad002.stopCost, "may-reset-python", "a stopCost that is not a string is dropped");
    assert.equal(by.tbad002.owner.step, null, "a step that is not an integer is dropped");
    assert.equal(by.tnone01.stopCost, "may-reset-python", "no stored stopCost reads the tool's default");
});

test("UPGRADE: a stored row that ended orphaned answers a Stop as not confirmed, and its status stands", T, async () => {
    const r = await settled();
    const now = Date.now();
    r.bg.sessionStore["ml_tasks:beef0004"] = [{ ...V1_ROWS(now)[0], id: "torph01", status: "orphaned", text: "the service worker restarted" }];
    const s = await r.bg.send({ type: "TASK_CANCEL", payload: { session: "local:beef0004", run: "beef0004", id: "torph01" } }, EXT);
    assert.deepEqual(s.data, { confirmed: false }, "a Stop on an orphaned row claims no stop");
    assert.equal((await r.feed()).rows.find((x) => x.id === "torph01").status, "orphaned", "its status stands");
});

// --- the person's Stop ---

test("Stop cancels through the executor, ends the task cancelled, starts no turn, and the next turn reads the person's line", T, async () => {
    const r = await settled();
    const cancels = [];
    const t = r.detach("ml.sh", { cancels });
    const before = r.completions().length;
    assert.deepEqual(await r.stop(t.id), { confirmed: true });
    assert.equal(cancels.length, 1, "the executor's cancel ran once");
    await flush(200);
    assert.equal(r.completions().length, before, "a person's Stop started a turn");
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).status, "cancelled");
    assert.ok((await r.logOf()).some((e) => e.kind === "cancelled" && e.reason === "person" && e.detail?.id === t.id), "the run log names the person");
    // Positive control: a task that ends on its own starts a turn, and that turn reads both lines.
    const other = r.detach("ml.sh");
    other.finish({ text: "built" });
    assert.ok(await until(r.idle(2)), "control: an executor's own end starts a turn");
    const read = r.userTexts().join("\n");
    const line = r.userTexts().flatMap((x) => x.split("\n")).find((x) => x.startsWith(`[task ${t.id} `));
    assert.match(line ?? "", new RegExp(`^\\[task ${t.id} cancelled after \\d+ s: the person stopped it from the task list\\]$`), `the next turn did not read the person's stop: ${read}`);
});

test("a Stop the executor does not confirm leaves the task orphaned, says so to the model, and starts no turn", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh", { unconfirmed: true });
    const before = r.completions().length;
    assert.deepEqual(await r.stop(t.id), { confirmed: false });
    await flush(200);
    assert.equal(r.completions().length, before);
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).status, "orphaned");
    const other = r.detach("ml.sh");
    other.finish({ text: "built" });
    assert.ok(await until(r.idle(2)));
    const line = r.userTexts().flatMap((x) => x.split("\n")).find((x) => x.startsWith(`[task ${t.id} `));
    assert.match(line ?? "", new RegExp(`^\\[task ${t.id} orphaned after \\d+ s: the person stopped it from the task list, and its cancel was not confirmed\\]$`));
});

test("the executor's end after a person's Stop is dropped: the status stays cancelled and no turn starts", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh");
    const before = r.completions().length;
    await r.stop(t.id);
    t.finish({ text: "late result" });
    await flush(200);
    assert.equal(r.completions().length, before, "the late end started a turn");
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).status, "cancelled");
    assert.ok((await r.logOf()).some((e) => e.kind === "dropped" && e.reason === "claimed" && e.detail?.id === t.id));
});

test("two Stops at once cancel once, answer alike, and end in one state with no turn", T, async () => {
    const r = await settled();
    const cancels = [];
    const t = r.detach("ml.sh", { cancels });
    const before = r.completions().length;
    const [a, b] = await Promise.all([r.stop(t.id), r.stop(t.id)]);
    assert.deepEqual(a, { confirmed: true });
    assert.deepEqual(b, a);
    assert.equal(cancels.length, 1, "the executor's cancel ran twice");
    await flush(200);
    assert.equal(r.completions().length, before);
    assert.equal((await r.logOf()).filter((e) => e.kind === "cancelled" && e.detail?.id === t.id).length, 1, "one end record");
    assert.deepEqual(await r.stop(t.id), { confirmed: true }, "a third Stop after the end answers the end");
});

test("two Stops at once on a cancel the executor does not confirm both answer not confirmed", T, async () => {
    const r = await settled();
    const cancels = [];
    const t = r.detach("ml.sh", { unconfirmed: true, cancels });
    const [a, b] = await Promise.all([r.stop(t.id), r.stop(t.id)]);
    assert.deepEqual(a, { confirmed: false });
    assert.deepEqual(b, { confirmed: false }, "the second Stop reported a stop nobody confirmed");
    assert.equal(cancels.length, 1);
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).status, "orphaned");
});

test("a Stop racing the task's own end ends it in one state and starts no turn", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh");
    const before = r.completions().length;
    t.finish({ text: "finished on its own" });
    await r.stop(t.id);
    await flush(200);
    assert.equal(r.completions().length, before, "a turn started for a task the person stopped");
    const ends = (await r.logOf()).filter((e) => (e.kind === "ended" || e.kind === "cancelled") && e.detail?.id === t.id);
    assert.equal(ends.length, 1, `one end, not ${ends.map((e) => e.kind)}`);
    assert.ok(["done", "cancelled"].includes((await r.feed()).rows.find((x) => x.id === t.id).status));
});

test("an await waiting on the task is answered with the person's stop", T, async () => {
    const r = await settled();
    const t = r.detach("ml.sh");
    const read = t.read();
    await flush();
    await r.stop(t.id);
    const got = await read;
    assert.match(String(got?.content ?? got), new RegExp(`^task ${t.id} cancelled after \\d+ s: the person stopped it from the task list$`));
});

test("a Stop naming another run's or session's task, another runtime, a made-up id or a malformed payload cancels nothing", T, async () => {
    const r = await settled();
    const cancels = [];
    const t = r.detach("ml.sh", { cancels });
    const bad = [
        { session: "local:ffff0000", run: "ffff0000", id: t.id },
        { session: `local:${r.hash}`, run: "ffff0000", id: t.id },
        { session: "local:ffff0000", run: r.hash, id: t.id },
        { session: `hub-device:${r.hash}`, run: r.hash, id: t.id },
        { session: r.hash, run: r.hash, id: t.id },
        { session: `local:${r.hash}`, run: r.hash, id: "t000000" },
        { session: `local:${r.hash}`, run: r.hash, id: { toString: () => t.id } },
        { session: `local:${r.hash}`, run: r.hash },
    ];
    for (const payload of bad) {
        const a = await r.bg.send({ type: "TASK_CANCEL", payload }, EXT);
        assert.equal(a.data?.confirmed ?? false, false, `${JSON.stringify(payload)} stopped something: ${JSON.stringify(a)}`);
    }
    assert.equal((await r.bg.send({ type: "TASK_CANCEL" }, EXT)).data?.confirmed, false, "no payload");
    assert.equal(cancels.length, 0, "an executor's cancel ran");
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).status, "running");
    assert.deepEqual(await r.stop(t.id), { confirmed: true }, "control: the right owner stops it");
});

// --- one task's output (TASK_TAIL): read-only, for the person's detail ---

/** A task of the run whose tail reads as `output`, by the test seam (`r.detach` has no output to give). */
const detachOut = (r, output, tool = "ml.sh") => r.bg.context.__mlDetachTaskForTest(r.hash, tool, output);

/** TASK_TAIL as the detail's service sends it. */
const tailOf = (r, id, at = {}) => r.bg.send({ type: "TASK_TAIL", payload: { session: `local:${r.hash}`, run: r.hash, id, ...at } }, EXT);

test("TASK_TAIL answers a running task's tail, an ended task's stored text, and the executor's own sentence where there is no output", T, async () => {
    const r = await settled();
    const run = detachOut(r, "line one\nline two");
    const quiet = r.detach("ml.sh");
    const ended = detachOut(r, "never read once ended");
    ended.finish({ status: "done", text: "the stored result", result: null });
    await until(async () => (await r.feed()).rows.some((x) => x.id === ended.id && x.status === "done"));
    assert.deepEqual((await tailOf(r, run.id)).data, { status: "running", text: "line one\nline two" });
    assert.deepEqual((await tailOf(r, quiet.id)).data, { status: "running", text: null, absent: "no tail" }, "the executor's own sentence");
    assert.deepEqual((await tailOf(r, ended.id)).data, { status: "done", text: "the stored result" }, "the stored result, not the tail");
});

test("TASK_TAIL: an unknown id, another session's task named by its id, and a triple that does not belong together all answer UnknownTask", T, async () => {
    const r = await settled();
    const t = detachOut(r, "mine");
    const other = await settled();
    const theirs = detachOut(other, "THEIRS");
    for (const [what, a] of [
        ["an unknown id", await tailOf(r, "tnope01")],
        ["another run's id", await tailOf(r, theirs.id)],
        ["a run that is not the session's", await tailOf(r, t.id, { run: "beef0099" })],
        ["a session that is not the run's", await tailOf(r, t.id, { session: "local:beef0099" })],
        ["a runtime that is not this browser's", await tailOf(r, t.id, { session: `elsewhere:${r.hash}` })],
        ["a session with no runtime", await tailOf(r, t.id, { session: r.hash })],
        ["a non-string id", await tailOf(r, t.id, { id: 7 })],
    ]) { assert.equal("data" in a, false, `${what}: no data`); assert.ok(a.error, `${what}: an error`); }
    assert.equal((await tailOf(r, "tnope01")).error, (await tailOf(r, theirs.id)).error, "an unknown id and another run's read the same");
    assert.equal(JSON.stringify(await tailOf(r, theirs.id)).includes("THEIRS"), false);
});

test("TASK_TAIL after a worker restart: a stored ended row answers its text, and a stored running row it cannot reach answers as ended", T, async () => {
    const r = await settled();
    const now = Date.now();
    r.bg.sessionStore["ml_tasks:beef0010"] = [V1_ROWS(now)[0], { ...V1_ROWS(now)[0], id: "tlost01", status: "running", text: null, endedMs: undefined }];
    const done = (await tailOf(r, "told1", { session: "local:beef0010", run: "beef0010" })).data;
    assert.deepEqual(done, { status: "done", text: "built" }, "read from storage alone");
    const lost = (await tailOf(r, "tlost01", { session: "local:beef0010", run: "beef0010" })).data;
    assert.equal(lost.status, "orphaned", "the worker lost the call");
    assert.ok(typeof lost.text === "string" && lost.text.length > 0, "and its stored words are what the model reads");
});

test("TASK_TAIL: a registered value in a running tail and in an ended result arrives faked", T, async () => {
    const r = await settled();
    const run = detachOut(r, `token=${SECRET.value} ok`);
    const ended = r.detach("ml.sh");
    ended.finish({ status: "done", text: `result ${SECRET.value}`, result: null });
    await until(async () => (await r.feed()).rows.some((x) => x.id === ended.id && x.status === "done"));
    for (const id of [run.id, ended.id]) {
        const a = await tailOf(r, id);
        assert.equal(JSON.stringify(a).includes(SECRET.value), false, "the value is never sent");
        assert.ok(a.data.text.includes("PLUG_PASSWORD") || /redact|\[/.test(a.data.text), `the person sees what the model reads: ${a.data.text}`);
    }
});

test("TASK_TAIL is read-only: a stored result stays waiting and unread, its row is byte for byte as it was, and a running task is not claimed", T, async () => {
    const r = await settled();
    const run = detachOut(r, "going");
    const now = Date.now();
    r.bg.sessionStore["ml_tasks:beef0020"] = [V1_ROWS(now)[0]];
    const at = { session: "local:beef0020", run: "beef0020" };
    const key = "ml_tasks:beef0020";
    const rowsOf = async () => (await r.feed()).rows.map(({ id, status, waiting, lifetime, startedMs, end }) => ({ id, status, waiting, lifetime, startedMs, end }));
    await rowsOf();   // the first read hydrates the stored table and may write it back; what follows is the baseline
    await flush();
    const before = { stored: JSON.stringify(r.bg.sessionStore[key]), runStored: JSON.stringify(r.bg.sessionStore[`ml_tasks:${r.hash}`]), rows: await rowsOf(), turns: r.turns(), calls: r.completions().length };
    assert.equal(before.rows.find((x) => x.id === "told1").waiting, true, "control: a result waits");
    for (let i = 0; i < 3; i++) { await tailOf(r, run.id); await tailOf(r, "told1", at); }
    await flush();
    assert.equal(JSON.stringify(r.bg.sessionStore[key]), before.stored, "an ended row's storage is untouched: no read mark, lifetime or release changes");
    assert.equal(JSON.stringify(r.bg.sessionStore[`ml_tasks:${r.hash}`]), before.runStored, "and so is a running one's");
    assert.deepEqual(await rowsOf(), before.rows);
    assert.equal(r.turns(), before.turns, "no turn started");
    assert.equal(r.completions().length, before.calls, "no model call");
    assert.equal(JSON.stringify(r.bg.sessionStore[key]).includes('"delivered":true'), false, "nothing was claimed or delivered");
});

test("TASK_TAIL is refused for a page and a relayed content script before the payload is read, and is not page-started, relayed or a hub command", T, async () => {
    const r = await settled();
    const t = detachOut(r, "SECRET-OUTPUT");
    for (const sender of [{ tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example" }, { tab: { id: 7, url: SITE_URL }, url: `chrome-extension://ext/content.js?page=${SITE_URL}`, origin: "https://site.example" }]) {
        const payload = {};
        for (const k of ["session", "run", "id"]) Object.defineProperty(payload, k, { get() { throw new Error("the payload was read before the sender was judged"); } });
        const a = await r.bg.send({ type: "TASK_TAIL", payload }, sender);
        assert.equal(a.error, "refused");
        assert.equal("data" in a, false);
        const named = await r.bg.send({ type: "TASK_TAIL", payload: { session: `local:${r.hash}`, run: r.hash, id: t.id } }, sender);
        assert.equal(JSON.stringify(named).includes("SECRET-OUTPUT"), false);
    }
    assert.ok(!PAGE_STARTED_TYPES.has("TASK_TAIL"));
    assert.ok(!("TASK_TAIL" in HANDLE_MAP));
    assert.ok(!Object.values(HANDLE_MAP).some((v) => v?.type === "TASK_TAIL"));
});

// --- who may ask ---

test("TASK_LIST and TASK_CANCEL are refused for a page and a relayed content script before the payload is read, and change nothing", T, async () => {
    const r = await settled();
    const cancels = [];
    const t = r.detach("ml.sh", { cancels });
    for (const sender of [{ tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example" }, { tab: { id: 7, url: SITE_URL }, url: `chrome-extension://ext/content.js?page=${SITE_URL}`, origin: "https://site.example" }]) {
        for (const type of ["TASK_LIST", "TASK_CANCEL"]) {
            const payload = {};
            for (const k of ["session", "run", "id"]) Object.defineProperty(payload, k, { get() { throw new Error("the payload was read before the sender was judged"); } });
            const a = await r.bg.send({ type, payload }, sender);
            assert.equal(a.error, "refused", `${type} from ${sender.url} got ${JSON.stringify(a)}`);
            assert.equal("data" in a, false);
        }
    }
    assert.equal(cancels.length, 0);
    assert.equal((await r.feed()).rows.find((x) => x.id === t.id).status, "running", "control: the extension page still lists it running");
});

test("neither type is page-started or relayed, and no hub command is a task's list or Stop", () => {
    for (const type of ["TASK_LIST", "TASK_CANCEL", "TASK_TAIL"]) {
        assert.ok(!PAGE_STARTED_TYPES.has(type), `${type} is a page-started type`);
        assert.ok(!(type in HANDLE_MAP), `${type} is relayed for a page`);
        assert.ok(!Object.values(HANDLE_MAP).some((v) => v?.type === type), `a page type relays to ${type}`);
    }
    // A phone cannot list or stop a task yet: a remote Stop is a new command, with its own red-team pass.
    const commands = Object.keys(COMMAND_SCOPE);
    assert.ok(commands.length > 0, "control: the command table is read");
    assert.deepEqual(commands.filter((c) => /task/i.test(c)), [], "a hub command names a task");
});
