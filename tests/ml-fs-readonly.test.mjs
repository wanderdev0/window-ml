// ml-fs-readonly.test.mjs — `ml.fs`'s reads in the read-only dialect (src/readonly-exec/policy.ts `mlFacade`, evaluator.ts `onFs`) over the worker's
// channel for one survey (src/sw/sw-fs-survey.ts) and the real reader: what a survey reads, what it is charged, and the adversarial probes the
// dialect's rule asks for (docs/dev/readonly-exec.md, "The rule for extending the dialect").

import { test } from "node:test";
import assert from "node:assert/strict";
import { evalReadonly, NotInDialect, Denied, NeedsPage } from "../src/readonly-exec.ts";
import { STEP_BUDGET, FS_CALL_STEPS, FS_PAGE_STEPS, FS_SPACE_STEPS, FS_BYTES_PER_STEP, HOST_CHARS_PER_STEP, MAX_STRING, ResourceStop } from "../src/readonly-exec/limits.ts";
import { FS_READONLY_METHODS, FS_READONLY_ROOTS } from "../src/readonly-exec/policy.ts";
import { surveyFs } from "../src/sw/sw-fs-survey.ts";
import { noTabExecFsReads } from "../src/sw/no-tab.ts";
import { ML_FS_READFILE_MAX } from "../src/ml/ml-fs.ts";
import { fsOver } from "./ml-fs-harness.mjs";
import { runOn, SITE_URL } from "./isolated-harness.mjs";
import { resolveHidden } from "../src/files-hide.ts";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const FILES = [{ handle: "h1", name: "notes.txt", bytes: "alpha\nbeta\n" }, { handle: "h2", name: "data.csv", bytes: "a,b\n1,2\n" }];
/** One run's files behind a survey's `ml.fs`; `sent` is every message that reached the reader's server. */
function host(o = {}, gate = async () => null) {
    const over = fsOver({ sessions: { s1: FILES, s2: [{ handle: "zz", name: "other.txt", bytes: "OTHER" }] }, writes: true, quotaBytes: 1 << 30, ...o });
    const sent = [];
    const survey = surveyFs("s1", gate, { send: async (m) => {
        sent.push(m);
        if (m.type === "FS_CALL") return over.server.call(m.key, m.session, m.op, m.args);
        over.server.end(m.key);
    } });
    return { ...over, sent, survey, ops: () => sent.filter((m) => m.type === "FS_CALL").map((m) => m.op) };
}
const run = async (js, h = host(), opts = {}) => (await evalReadonly(js, null, { fs: h.survey.host }, undefined, { realm: "worker", ...opts })).value;
const asks = (e) => (e instanceof NotInDialect || e instanceof Denied) && !(e instanceof NeedsPage);
const NOTES = "/files/attached/h1/notes.txt";

// --- what a survey reads ---

test("a survey reads text, lists, and asks what a path is, as an approved exec does", async () => {
    const h = host();
    await h.fs.mkdir("/files/agent/out"); await h.fs.writeFile("/files/agent/out/a.txt", "made");
    assert.equal(await run(`return await ml.fs.readFile("${NOTES}", "utf8")`, h), "alpha\nbeta\n");
    assert.equal(await run(`return await ml.fs.readFile("${NOTES}", { encoding: "base64" })`, h), btoa("alpha\nbeta\n"));
    assert.deepEqual(await run(`return await ml.fs.readdir("/files/agent", { recursive: true })`, h), await h.fs.readdir("/files/agent", { recursive: true }));
    assert.equal(await run(`return await ml.fs.realpath("out/a.txt")`, h), "/files/agent/out/a.txt");
    assert.equal(await run(`return await ml.fs.access("${NOTES}", ml.fs.constants.R_OK)`, h), undefined);
    for (const p of ["/", "/files", NOTES, "/files/agent/out/a.txt"]) assert.deepEqual({ ...await run(`return await ml.fs.stat("${p}")`, h) }, { ...await h.fs.stat(p) }, p);
    assert.deepEqual(await run(`return await ml.fs.statfs("/files")`, h), await h.fs.statfs("/files"));
    assert.equal(await run(`return await ml.fs.promises.readFile("${NOTES}", "latin1")`, h), "alpha\nbeta\n");
});

test("a listing is the script's own to change, and its entries answer what they are and take no write", async () => {
    const js = `const l = await ml.fs.readdir("/files/attached/h1", { withFileTypes: true }); l.push(1); const [e] = l; const s = await ml.fs.stat("/files");
        return [e.name, e.parentPath, e.isFile(), e.isDirectory(), e.isSymbolicLink(), s.isDirectory(), s.isFile(), Object.keys(e), l.length];`;
    assert.deepEqual(await run(js), ["notes.txt", "/files/attached/h1", true, false, false, true, false, ["name", "parentPath", "path"], 2]);
    for (const w of ["s.size = 1", "s.isFile = () => 1", "delete s.size", "Object.assign(s, { size: 1 })", "s.constructor", "s.__proto__", "s.isFile.constructor", "s.isFile.call({})", "const { isFile } = s; isFile()", "({ ...s }).isFile()", "s.mode()"])
        await assert.rejects(run(`const s = await ml.fs.stat("${NOTES}"); return ${w.startsWith("const") || w.startsWith("delete") ? `(() => { ${w} })()` : w}`), undefined, w);
});

test("files are read together inside a callback, and an error is caught with Node's code", async () => {
    assert.deepEqual(await run(`const l = await ml.fs.readdir("/files/attached"); return (await Promise.all(["${NOTES}", "/files/attached/h2/data.csv"].map((p) => ml.fs.readFile(p, "utf8")))).map((t) => t.length)`), [11, 8]);
    assert.deepEqual(await run(`try { await ml.fs.readFile("/files/none", "utf8") } catch (e) { return [e.code, e.message] }`), ["ENOENT", "ENOENT: no such file or directory, open '/files/none'"]);
    assert.equal(await run(`try { await ml.fs.readFile("/files", "utf8") } catch (e) { return e.code }`), "EISDIR");
});

// --- what asks ---

test("every member but the reads asks, by whatever spelling, and nothing reaches the reader", async () => {
    const h = host(), members = Object.keys(h.fs).filter((n) => typeof h.fs[n] === "function" && !FS_READONLY_METHODS.has(n));
    assert.ok(members.includes("writeFile") && members.includes("open") && members.includes("rm") && members.length > 20, members.join());
    for (const m of members) for (const js of [`await ml.fs.${m}("/files/agent/x", "y")`, `await ml.fs.promises.${m}("/files/agent/x")`, `const { ${m} } = ml.fs; await ${m}("/files/agent/x", "y")`, `const k = "${m}"; await ml.fs[k]("/files/agent/x", "y")`])
        await assert.rejects(run(js, h), asks, js);
    for (const js of [`ml.fs.readFileSync("${NOTES}")`, `ml.fs.nothing()`, `await ml.fs.readFile("${NOTES}")`, `await ml.fs.readFile("${NOTES}", {})`, `await ml.fs.readFile("${NOTES}", "buffer")`,
        ...["w", "a", "r+", "wx", "rs", 2].map((f) => `await ml.fs.readFile("${NOTES}", { encoding: "utf8", flag: ${JSON.stringify(f)} })`), `await ml.fs.statfs("/files", { bigint: true })`])
        await assert.rejects(run(js, h), asks, js);
    assert.deepEqual(h.ops(), []);
});

test("the members are not replaced, detached or called indirectly", async () => {
    for (const js of [`ml.fs.readFile = () => 1`, `ml.fs.x = 1`, `delete ml.fs.stat`, `ml.fs = {}`, `Object.assign(ml.fs, { stat: 1 })`, `ml.fs.constants.R_OK = 9`,
        `const f = ml.fs.readFile; await f("${NOTES}", "utf8")`, `await ml.fs.readFile.call(null, "${NOTES}", "utf8")`, `await ml.fs.readFile.bind(ml.fs)("${NOTES}", "utf8")`,
        `await ["${NOTES}"].map(ml.fs.stat)`, `const o = { ...ml.fs }; await o.stat("${NOTES}")`, `return ml.fs.constructor`, `return ml.fs.__proto__`, `await ml.fs.stat.constructor("return 1")()`]) {
        const h = host();
        await assert.rejects(run(js, h), undefined, js);
        assert.deepEqual(h.ops(), [], js);
    }
});

test("the page's realm has no ml.fs", async () => {
    const h = host();
    await assert.rejects(run(`return await ml.fs.stat("/files")`, h, { realm: "page" }));
    assert.deepEqual(h.ops(), []);
});

test("a root the survey's own list does not name asks, a listing of everything under / included", async () => {
    FS_READONLY_ROOTS.delete("files");
    try {
        const h = host();
        for (const js of [`await ml.fs.stat("/files")`, `await ml.fs.readdir("x/..")`, `await ml.fs.readFile("/a/../files/agent/x", "utf8")`, `await ml.fs.readdir("/", { recursive: true })`]) await assert.rejects(run(js, h), asks, js);
        assert.deepEqual(h.ops(), []);
    } finally { FS_READONLY_ROOTS.add("files"); }
});

// --- whose files, and what is hidden ---

test("a path outside the session's files is the ENOENT a missing file gets", async () => {
    const h = host();
    for (const p of ["/shared/x", "/etc/passwd", "/files/../../etc/passwd", "/files/attached/zz/other.txt", "/files/s2/attached/zz/other.txt", "/files/%2e%2e/x"])
        assert.equal(await run(`try { return await ml.fs.readFile(${JSON.stringify(p)}, "utf8") } catch (e) { return e.code }`, h), "ENOENT", p);
    assert.ok(h.sent.every((m) => m.type === "FS_END" || m.session === "s1"));
});

test("a hidden file is listed by name, and its content refused, as for an approved exec", async () => {
    const h = host({ hidden: (_s, p) => p.includes("h1") });
    const got = await run(`const l = await ml.fs.readdir("/files/attached", { recursive: true }); let e = null; try { await ml.fs.readFile("${NOTES}", "utf8") } catch (x) { e = x } return [l, e.code, e.message, await ml.fs.stat("${NOTES}")];`, h);
    assert.deepEqual(got[0], await h.fs.readdir("/files/attached", { recursive: true }));
    assert.ok(got[0].includes("h1/notes.txt"));
    const theirs = await h.fs.readFile(NOTES, "utf8").catch((e) => e);
    assert.deepEqual([got[1], got[2]], ["EACCES", theirs.message]);
    assert.deepEqual({ ...got[3] }, { ...await h.fs.stat(NOTES) });
    assert.doesNotMatch(JSON.stringify(got), /alpha|beta/);
});

test("an argument that is not plain data is refused before anything is asked", async () => {
    const h = host();
    for (const a of ["() => 1", `{ toString() { return "${NOTES}" } }`, "new Map()", `"${NOTES}", { get encoding() { return "utf8" } }`, `"${NOTES}", { encoding: "utf8", signal: () => 1 }`]) await assert.rejects(run(`return await ml.fs.readFile(${a})`, h), undefined, a);
    assert.deepEqual(h.ops(), []);
});

// --- what it is charged, and its end ---

test("a file too large for what is left of the budget is stopped before its first byte is read", async () => {
    const size = 1 << 20, h = host({ sessions: { s1: [{ handle: "b", name: "big.txt", bytes: "x".repeat(size) }] } });
    const js = `try { return (await ml.fs.readFile("/files/attached/b/big.txt", "utf8")).length } catch (e) { return "caught" }`;
    await assert.rejects(run(js, h, { stepBudget: FS_CALL_STEPS + size / FS_BYTES_PER_STEP - 10 }), (e) => e instanceof ResourceStop);
    assert.deepEqual(h.ops().filter((o) => o !== "close"), ["open"]);
    assert.equal(await run(js, h), size);
});

/** A survey's host holding one file of `size` bytes, at BIG. */
const withBig = (size) => host({ sessions: { s1: [{ handle: "b", name: "big.txt", bytes: "x".repeat(size) }] } });
const BIG = "/files/attached/b/big.txt";
/** The least step budget a script finishes on. */
async function least(js, h) {
    let no = 0, yes = STEP_BUDGET;
    while (yes - no > 1) {
        const mid = (no + yes) >> 1;
        try { await run(js, h, { stepBudget: mid }); yes = mid; } catch (e) { if (!(e instanceof ResourceStop)) throw e; no = mid; }
    }
    return yes;
}

test("a hex or base64 read is charged for the text it answers, whatever the encoding's spelling", async () => {
    const size = 1 << 16, h = withBig(size);
    const read = (enc) => `return (await ml.fs.readFile("${BIG}", ${enc})).length`;
    const plain = await least(read(`"utf8"`), h);
    for (const [enc, chars, others] of [["hex", size * 2, ["HEX", "Hex"]], ["base64", Math.ceil(size / 3) * 4, ["Base64", "BASE64"]]]) {
        const cost = await least(read(`"${enc}"`), h);
        assert.ok(cost >= plain + chars / HOST_CHARS_PER_STEP, `${enc}: ${cost}, utf8: ${plain}`);
        await assert.rejects(run(read(`"${enc}"`), h, { stepBudget: plain + 100 }), (e) => e instanceof ResourceStop, enc);
        for (const o of others) assert.equal(await least(read(`"${o}"`), h), cost, o);
        assert.equal(await least(read(`{ encoding: "${others[0]}" }`), h), await least(read(`{ encoding: "${enc}" }`), h), `${others[0]} in an options object`);
        assert.ok(await least(read(`{ encoding: ["${enc}"] }`), h) >= plain + chars / HOST_CHARS_PER_STEP, `${enc} in a list, which the reader takes as its text`);
    }
});

test("a hex read whose text is over the string cap ends the script", async () => {
    const h = withBig(MAX_STRING / 2 + 1);
    await assert.rejects(run(`try { return (await ml.fs.readFile("${BIG}", "hex")).length } catch (e) { return "caught" }`, h), (e) => e instanceof ResourceStop && e.kind === "string");
    assert.equal(await run(`return (await ml.fs.readFile("${BIG}", "utf8")).length`, h), MAX_STRING / 2 + 1);
});

test("a file over what readFile returns whole is refused by that limit, not by the budget its size would cost", async () => {
    const size = ML_FS_READFILE_MAX + 1, h = withBig(size), stepBudget = FS_CALL_STEPS * 6;
    assert.ok(stepBudget < size / FS_BYTES_PER_STEP);
    const [code, message] = await run(`try { await ml.fs.readFile("${BIG}", "utf8") } catch (e) { return [e.code, e.message] }`, h, { stepBudget });
    assert.equal(code, "ERR_FS_FILE_TOO_LARGE");
    assert.match(message, /read it by range/);
    assert.ok(!h.ops().includes("read"), h.ops().join());
});

test("statfs is paid for at its own price before it is asked for", async () => {
    const h = host();
    await assert.rejects(run(`return await ml.fs.statfs("/files")`, h, { stepBudget: FS_CALL_STEPS + FS_SPACE_STEPS - 1 }), (e) => e instanceof ResourceStop);
    assert.deepEqual(h.ops(), ["stat"]);
    assert.ok(await run(`return await ml.fs.statfs("/files")`, h, { stepBudget: FS_SPACE_STEPS + 2 * FS_CALL_STEPS }));
});

test("a loop of reads that catches its own refusal, and a deep tree, end by the budget", async () => {
    const h = host();
    await assert.rejects(run(`let n = 0; while (n < 100000) { n++; try { await ml.fs.stat("/files") } catch (e) {} } return n;`, h), (e) => e instanceof ResourceStop);
    assert.ok(h.ops().length <= STEP_BUDGET / FS_CALL_STEPS, String(h.ops().length));
    const all = host();
    await assert.rejects(run(`return await Promise.all(Array.from({ length: 5000 }, () => ml.fs.stat("/files")))`, all), (e) => e instanceof ResourceStop);
    assert.ok(all.ops().length <= STEP_BUDGET / FS_CALL_STEPS, String(all.ops().length));
});

test("a page of names is paid for whole before it is asked for, and settled by what it held", async () => {
    const h = host();
    await assert.rejects(run(`return await ml.fs.readdir("/files/attached")`, h, { stepBudget: FS_CALL_STEPS + FS_PAGE_STEPS - 1 }), (e) => e instanceof ResourceStop);
    assert.ok(!h.ops().includes("opendir"), h.ops().join());
    const folders = `["/files/attached/h1", "/files/attached/h2"]`, n = 120;
    const js = `const l = await Promise.all(Array.from({ length: ${n} }, (_, i) => ml.fs.readdir(${folders}[i % 2]))); return l.flat().length;`;
    assert.equal(await run(js, h), n);
    assert.ok(n * FS_PAGE_STEPS > STEP_BUDGET, "unsettled, these folders would not fit the budget");
});

test("after its end, or while a stand-in gate refuses, nothing more is asked for", async () => {
    const h = host();
    h.survey.end();
    await assert.rejects(run(`return await ml.fs.stat("/files")`, h), /has ended/);
    const covered = host({}, async () => "covered");
    await assert.rejects(run(`return await ml.fs.readFile("${NOTES}", "utf8")`, covered), /covered/);
    assert.deepEqual([...h.ops(), ...covered.ops()], []);
});

// --- in a whole run ---

const HT = { timeout: 60000 };
/** Whole runs whose files are served by the real reader; `cards` counts what was put to the person, all of it declined. */
async function runs(scripts, { files, onServed, ...over } = {}) {
    let hash; const { server } = fsOver({ sessions: { s1: FILES }, ...files, writes: true, quotaBytes: 1 << 30 }), msgs = [], state = { cards: 0 };
    const onFsCall = async (m) => { msgs.push(m); await onServed?.(m); hash ??= m.session; return m.type === "FS_CALL" ? server.call(m.key, m.session === hash ? "s1" : m.session, m.op, m.args) : (server.end(m.key), undefined); };
    const r = await runOn("userScripts", scripts.map((s) => (typeof s === "string" ? () => s : s)), { fetches: [], configExtra: { autoApproveReadonly: true }, onFsCall, onApproval: () => { state.cards++; return false; }, ...over });
    return { ...r, msgs, state };
}

test("a script that only reads files raises no card, and its channel is closed; one that also writes, or reads bytes, asks", HT, async () => {
    const r = await runs([`return await ml.fs.readFile("${NOTES}", "utf8");`, `return await ml.fs.readdir("/files/attached");`]);
    assert.match(r.results[0], /alpha\nbeta/);
    assert.match(r.results[1], /h1/);
    assert.deepEqual([r.state.cards, r.log.map((x) => x.kind)], [0, ["readonly-worker", "readonly-worker"]]);
    const keys = new Set(r.msgs.map((m) => m.key));
    assert.deepEqual([keys.size, r.msgs.filter((m) => m.type === "FS_END").length], [2, 2], "one channel a script, each closed");
    const w = await runs([`await ml.fs.writeFile("/files/agent/a.txt", "x"); return 1;`, `return (await ml.fs.readFile("${NOTES}")).length;`]);
    assert.deepEqual([w.state.cards, w.msgs.filter((m) => m.type === "FS_CALL").length], [2, 0]);
});

test("each read the contract names as free is answered with no card, and readFile without an encoding asks", HT, async () => {
    const free = {
        readFile: `(await ml.fs.readFile("${NOTES}", "utf8")).length > 0`, readdir: `(await ml.fs.readdir("/files/attached")).length > 0`,
        stat: `(await ml.fs.stat("${NOTES}")).isFile()`, access: `(await ml.fs.access("${NOTES}")) === undefined`,
        realpath: `(await ml.fs.realpath("${NOTES}")) === "${NOTES}"`, statfs: `(await ml.fs.statfs("/files")).bsize > 0`,
    };
    // The members come from the text itself, so one it gains or loses has to be answered for here.
    const said = readFileSync(new URL("../src/contract.ts", import.meta.url), "utf8").match(/script that only reads \(([^)]*)\) needs no/)[1];
    assert.deepEqual([...said.matchAll(/`(\w+)`/g)].map((m) => m[1]), Object.keys(free));
    const r = await runs(Object.values(free).map((js) => `return ${js};`));
    assert.deepEqual(r.results.map((x) => /true/.test(x)), Object.keys(free).map(() => true), JSON.stringify(r.results));
    assert.equal(r.state.cards, 0);
    const bytes = await runs([`return (await ml.fs.readFile("${NOTES}")).length;`]);
    assert.equal(bytes.state.cards, 1);
});

test("a registered secret in a file reaches a survey masked, split over two ranges or not", HT, async () => {
    const secret = "sk-live-0123456789abcdef", at = (n) => "x".repeat(n) + secret + "\n";
    const h = host({ forms: [{ find: secret }], sessions: { s1: [{ handle: "h1", name: "env.txt", bytes: at(4) }, { handle: "h2", name: "split.txt", bytes: at(512 * 1024 - 8) }] } });
    for (const [p, n] of [["h1/env.txt", 4], ["h2/split.txt", 512 * 1024 - 8]]) {
        const got = await run(`return await ml.fs.readFile("/files/attached/${p}", "utf8")`, h);
        assert.equal(got, await h.fs.readFile(`/files/attached/${p}`, "utf8"), p);
        assert.deepEqual([got.length, got.includes(secret), got.includes(secret.slice(0, 8)), got.includes(secret.slice(-8))], [n + secret.length + 1, false, false, false], p);
    }
});

test("a read of a file the person deleted says so, as an approved exec's result does", HT, async () => {
    const id = "0a1b2c3d4e5f", said = `'/files/attached/${id}/gone.txt' was deleted by the user.`;
    const onFsCall = (m) => m.type === "FS_CALL" ? { code: "ENOENT", hint: said } : undefined;
    const r = await runs([`return await ml.fs.readFile("/files/attached/${id}/gone.txt", "utf8");`], { onFsCall });
    assert.equal(r.state.cards, 0);
    assert.match(r.results[0], /^Error: ENOENT/);
    assert.ok(r.results[0].includes(said), r.results[0]);
});

test("an unattended run with exec alone reads its own session's files, and nothing of another's", HT, async () => {
    const require = createRequire(import.meta.url), { jsonResponse, loadBackground } = require("./helpers"), { IDBFactory } = require("fake-indexeddb");
    const site = { id: 7, url: "https://site.example/p", title: "Site" }, runId = "fs-unattended", bodies = [], asked = [], cards = [];
    const { server } = fsOver({ sessions: { [runId]: FILES, other: [{ handle: "zz", name: "other.txt", bytes: "OTHER" }] }, writes: true, quotaBytes: 1 << 30 });
    const scripts = [`return await ml.fs.readFile("${NOTES}", "utf8");`, `return await ml.fs.readdir("/files/attached");`, `return await ml.fs.readFile("/files/attached/zz/other.txt", "utf8");`, `await ml.fs.writeFile("/files/agent/x", "y"); return 1;`];
    const rebuild = { toolNames: ["exec"], model: "default-model", driverSees: true, visionModel: "default-model", groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: true, crossOrigin: true };
    const p = { runId, task: "t", systemPrompt: "S", model: "default-model", think: null, maxSteps: 10, surface: "off", crossOrigin: true, approvalRouting: "both", rebuild, tools: [{ name: "exec", description: "e", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] }], autoApproveReadonly: true, pageUrl: site.url, pageOrigin: "https://site.example", builtBy: "worker", unattended: true };
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", debugMode: "off", autoApproveReadonly: true }, openTabs: [site], siteGate: true, indexedDB: new IDBFactory(),
        local: { ml_site_always: ["https://site.example"], [`ml_bgrun_${runId}`]: { p, tabId: site.id, messages: [{ role: "user", content: "t" }, { role: "assistant", content: "ok" }], version: "9.9.9", ts: Date.now() }, ml_handed_to_worker: [runId] },
        onFsCall: (m) => { asked.push(m); return m.type === "FS_CALL" ? server.call(m.key, m.session, m.op, m.args) : (server.end(m.key), undefined); },
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(c.body);
            const js = scripts[bodies.length - 1];
            return jsonResponse({ choices: [{ message: js ? { content: null, tool_calls: [{ id: `c${bodies.length}`, type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] } : { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => { if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" }; if (msg.event?.awaitingApproval) cards.push(msg.event); return msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined; },
    });
    let sent;
    const until = async (f, what) => { for (let i = 0; !(await f()); i++) { assert.ok(i < 1500, `timed out waiting for ${what} (the send answered ${sent})`); await new Promise((r) => setTimeout(r, 5)); } };
    try {
        await until(async () => (sent = await bg.context.__mlUserRunActionForTest(runId, "send", { text: "more", surface: "hud" }).catch((e) => e.message)) === "turn", "the turn");
        await until(() => bodies.length > scripts.length, "the scripts");
        const got = bodies.at(-1).messages.filter((m) => m.role === "tool").map((m) => String(m.content));
        assert.equal(got.length, scripts.length, JSON.stringify(got));
        assert.match(got[0], /alpha/);
        assert.match(got[1], /h1/);
        assert.match(got[2], /^Error: ENOENT/);
        assert.doesNotMatch(got.join(), /OTHER|zz"/);
        assert.doesNotMatch(got[3], /^1/, "a write is refused");
        assert.deepEqual([...new Set(asked.filter((m) => m.type === "FS_CALL").map((m) => m.session))], [runId]);
        assert.ok(asked.every((m) => m.type === "FS_END" || !["begin", "openWrite"].includes(m.op)));
        assert.equal(cards.length, 0);
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
});

test("with no tab, a script that tries one folder after another and keeps each error is answered with no card", HT, async () => {
    const js = `const out = {}; for (const r of ["/", "/files", "/files/agent", "/files/attached", "/files/mounted", "/mnt", "/tmp", "/home"]) { try { out[r] = await ml.fs.readdir(r) } catch (e) { out[r] = String(e.message || e) } } return out;`;
    const w = await runs(["return 1;", js], { between: (i, { bg }) => { if (i === 0) bg.closeTab(7); } });
    assert.doesNotMatch(w.results[1], /has no tab|no `document`/);
    assert.match(w.results[1], /attached/);
    assert.match(w.results[1], /ENOENT: no such file or directory, [a-z]+ '\/tmp'/);
    assert.equal(w.state.cards, 0);
});

// --- privacy mode, through the worker's own check ---

const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** Turn "this tab" on for `tab`, whose page is `url`. */
const cover = (bg, tab, url) => bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [tab], urls: { [tab]: hashOf(url) }, pending: [] } });
const READ = `return await ml.fs.readFile("${NOTES}", "utf8");`;
const OTHER = "https://other.example/x";
/** A run whose third argument says what is covered before its first script, and whether its tab is closed first. */
const coveredRuns = (scripts, { tab, url, closed, ...over }) => runs(scripts, { ...over, between: async (i, { bg }) => { if (i !== 0) return; if (closed) bg.closeTab(7); await cover(bg, tab, url); } });
const calls = (r) => r.msgs.filter((m) => m.type === "FS_CALL").map((m) => m.op);

test("while the run's tab, or a page recorded for the run, is covered, a survey asks the reader for nothing; another page's cover changes nothing", HT, async () => {
    for (const [what, tab, url] of [["its tab", 7, SITE_URL], ["its recorded page, held by another tab", 99, SITE_URL]]) {
        const r = await coveredRuns([READ], { tab, url });
        assert.match(r.results[0], /Privacy mode is on/, what);
        assert.doesNotMatch(r.results[0], /alpha|beta/, what);
        assert.deepEqual([calls(r), r.state.cards], [[], 0], what);
    }
    const other = await coveredRuns([READ], { tab: 99, url: OTHER });
    assert.match(other.results[0], /alpha\nbeta/);
});

test("a cover that begins while a request is out withholds its answer, whichever request it is, and an error's text with it", HT, async () => {
    const list = `return await ml.fs.readdir("/files/attached/h1");`, stat = `return (await ml.fs.stat("${NOTES}")).size;`, none = `return await ml.fs.readFile("/files/attached/h1/gone.txt", "utf8");`;
    const caught = (js) => `try { ${js} } catch (e) { return [e.code, e.message]; }`;
    for (const [js, op, told] of [[READ, "open", /alpha/], [READ, "read", /alpha/], [list, "opendir", /notes\.txt/], [stat, null, /11/], [none, null, /ENOENT/], [caught(READ), "read", /alpha/], [caught(none), null, /ENOENT/]]) {
        for (const covers of [true, false]) {
            let bg, done = false;
            const r = await runs([js], { onBg: (b) => { bg = b; }, onServed: async (m) => { if (covers && !done && m.type === "FS_CALL" && (op === null || m.op === op)) { done = true; await cover(bg, 7, SITE_URL); } } });
            const at = `${js} at ${op}, ${covers ? "covered" : "not covered"}`;
            assert.equal(r.state.cards, 0, at);
            if (!covers) { assert.match(r.results[0], told, at); continue; }
            assert.ok(done, at);
            assert.match(r.results[0], /Privacy mode is on/, at);
            assert.doesNotMatch(r.results[0], told, at);
            assert.equal(calls(r).filter((o) => o !== "close").at(-1), op ?? calls(r)[0], `nothing is asked after it: ${at}`);
        }
    }
});

test("with no tab, a run whose recorded page is covered reads its session's files, as a Python cell that did not wait for the kernel has them", HT, async () => {
    for (const url of [SITE_URL, OTHER]) {
        const r = await coveredRuns([READ, { name: "python_exec", args: { code: `open("${NOTES}").read()` } }], { tab: 99, url, closed: true, configExtra: { autoApproveReadonly: true, autoApprovePython: true }, pyInside: () => ({ ok: true, stdout: "", result: "1" }) });
        assert.match(r.results[0], /alpha\nbeta/, url);
        const cells = [...r.bg.pyInsideRuns, ...r.bg.pyRuns].filter((m) => m.type === "PY_RUN" && m.code.includes(NOTES));
        assert.deepEqual(cells.map((m) => m.principal), [`run:${r.hash}`], `${url}: ${r.results[1]}`);
        assert.doesNotMatch(r.results[1], /Privacy mode is on/, url);
    }
});

test("a hidden .env answers stat and refuses readFile with no card", HT, async () => {
    const env = "/files/attached/h3/.env";
    const files = { sessions: { s1: [...FILES, { handle: "h3", name: ".env", bytes: "KEY=swordfish\n" }] }, hidden: (_s, p) => resolveHidden(`/files/${p}`, []).hidden };
    const r = await runs([`const s = await ml.fs.stat("${env}"); return [s.isFile(), s.size];`, `return await ml.fs.readFile("${env}", "utf8");`, READ], { files });
    assert.match(r.results[0], /true[\s\S]*14/);
    assert.match(r.results[1], /^Error: EACCES: permission denied/);
    assert.doesNotMatch(r.results.join(), /swordfish/);
    assert.match(r.results[2], /alpha/);
    assert.equal(r.state.cards, 0);
});

// --- with no tab ---

const closesTab = { between: (i, { bg }) => { if (i === 0) bg.closeTab(7); } };
const ONLY_READS = "Error: this run has no tab, so `ml.fs` only reads, and only in a read-only script. Nothing ran.";

test("with no tab the reads are answered, and a script that writes or is outside the dialect is told why, with no card, no write and one record", HT, async () => {
    const outside = [`await ml.fs.writeFile("/files/agent/a.txt", "x"); return 1;`, `class A {} return (await ml.fs.readFile("${NOTES}", "utf8")).length;`];
    const w = await runs([`return (await ml.fs.readFile("${NOTES}", "utf8")).length;`, ...outside], closesTab);
    assert.doesNotMatch(w.results[0], /Error/);
    assert.match(w.results[0], /\d/);
    assert.deepEqual(w.results.slice(1), outside.map(() => `${ONLY_READS} To write a file, use \`python_exec\`.`));
    assert.equal(w.state.cards, 0);
    assert.ok(w.msgs.every((m) => m.type === "FS_END" || !["begin", "openWrite"].includes(m.op)));
    assert.deepEqual(w.log.filter((r) => r.kind === "no-tab-fs").map((r) => [r.reason, r.detail]), outside.map(() => ["sandbox-lacks", { tool: "exec" }]));
});

test("with no tab, a script that names ml.fs and also the page, or a name the sandbox lacks, keeps the text for that", HT, async () => {
    const write = `await ml.fs.writeFile("/files/agent/a.txt", "x");`;
    const w = await runs(["return 1;", `${write} return document.title;`, `${write} return new URL("https://a.example/").host;`], closesTab);
    assert.match(w.results[1], /^Error: this run has no tab, so a script here has no `document` or page/);
    assert.match(w.results[2], /^Error: this run has no tab, so this script would run in a sandbox that has no `URL`/);
    assert.equal(w.state.cards, 0);
});

test("the text names python_exec only for a run that has it, and is not padded", () => {
    assert.equal(noTabExecFsReads({ python: false }), ONLY_READS);
    for (const python of [true, false]) assert.doesNotMatch(noTabExecFsReads({ python }), / {2}/);
});
