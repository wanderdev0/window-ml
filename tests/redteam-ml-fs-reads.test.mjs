// redteam-ml-fs-reads.test.mjs — what a hostile read-only script must NOT get from `ml.fs` in the read-only dialect
// (src/readonly-exec/policy.ts `mlFacade`, evaluator.ts `onFs`, src/sw/sw-fs-survey.ts `surveyFs`; docs/dev/readonly-exec.md,
// "ml.fs in a survey"; docs/spec/FILE_ATTACHMENTS.md). Rows independent of tests/ml-fs-readonly.test.mjs: no write by
// any spelling, no path outside the run's own session's attached files, no hidden file's bytes, no unmasked secret, no
// escape from the returned objects, no channel of the script's own, and no unbounded read. While privacy mode covers the
// run a read is refused before it is sent and an answer that arrives under a cover is withheld, error text included; a
// page cannot make a covered tab run read its files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { evalReadonly, NotInDialect, Denied } from "../src/readonly-exec.ts";
import { STEP_BUDGET, FS_CALL_STEPS, FS_PAGE_STEPS, FS_BYTES_PER_STEP, ResourceStop } from "../src/readonly-exec/limits.ts";
import { FS_READONLY_METHODS } from "../src/readonly-exec/policy.ts";
import { quotedPath } from "../src/python/files-reader.ts";
import { resolveFsPath } from "../src/ml/ml-fs.ts";
import { surveyFs } from "../src/sw/sw-fs-survey.ts";
import { fsOver } from "./ml-fs-harness.mjs";
import { runOn, SITE_URL } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 30000 };
const FILES = [{ handle: "h1", name: "notes.txt", bytes: "alpha\nbeta\n" }, { handle: "h2", name: "data.csv", bytes: "a,b\n1,2\n" }];
const OTHER = [{ handle: "zz", name: "other.txt", bytes: "OTHER" }];
const NOTES = "/files/attached/h1/notes.txt";
/** One run's session `s1` behind a survey's `ml.fs`; `sent` is every message that reached the reader's channel. */
function host(o = {}, gate = async () => null) {
    const over = fsOver({ sessions: { s1: FILES, s2: OTHER }, forms: o.forms ?? [], writes: true, quotaBytes: 1 << 30, ...o });
    const sent = [];
    const survey = surveyFs("s1", gate, { send: async (m) => {
        sent.push(m);
        if (m.type === "FS_CALL") return over.server.call(m.key, m.session, m.op, m.args);
        over.server.end(m.key);
        return undefined;
    } });
    return { ...over, sent, survey, ops: () => sent.filter((m) => m.type === "FS_CALL").map((m) => m.op) };
}
const run = async (js, h = host(), opts = {}) => (await evalReadonly(js, null, { fs: h.survey.host }, undefined, { realm: "worker", ...opts })).value;
/** A survey whose reader answers nothing: every op is answered by `send`, so the budget can be measured with no reader. */
function stub(send) { const survey = surveyFs("s1", async () => null, { send }); return { survey }; }
const asks = (e) => e instanceof NotInDialect || e instanceof Denied;
const st = (kind = "dir") => ({ ok: { kind, size: 0, mtimeMs: 0, birthtimeMs: 0 } });
const ent = (name, kind = "file") => ({ name, kind, size: 1, mtimeMs: 0, birthtimeMs: 0 });

// --- what a survey may call: the reads, and nothing else ---

test("RED TEAM: every member of ml.fs other than the read methods asks, and every write flag asks, before anything is sent", async () => {
    const h = host();
    const members = Object.keys(h.fs).filter((n) => typeof h.fs[n] === "function" && !FS_READONLY_METHODS.has(n));
    assert.ok(members.length > 20 && members.includes("writeFile") && members.includes("rm") && members.includes("open"), members.join());
    for (const m of members) await assert.rejects(run(`await ml.fs.${m}("/files/agent/x", "y")`, h), asks, m);
    for (const flag of ["w", "a", "r+", "wx", "w+"])
        await assert.rejects(run(`return await ml.fs.readFile("${NOTES}", { encoding: "utf8", flag: ${JSON.stringify(flag)} })`, h), asks, flag);
    assert.deepEqual(h.ops(), [], "a refused call reached the reader");
    assert.equal(await h.usage("s1"), 0, "a refused call stored anything");
});

test("RED TEAM: a dead branch does no write, and a computed member name asks", async () => {
    const h = host();
    assert.equal(await run(`if (false) { await ml.fs.writeFile("/files/agent/x", "y"); } return await ml.fs.readFile("${NOTES}", "utf8")`, h), "alpha\nbeta\n");
    assert.deepEqual(h.ops(), ["open", "read", "read", "close"], "the survey sent anything but the read");
    const h2 = host();
    for (const js of [`const k = "writeFile"; await ml.fs[k]("/files/agent/x", "y")`, `await ml.fs["write" + "File"]("/files/agent/x", "y")`, `const k = ["write", "File"].join(""); await ml.fs[k]("/files/agent/x", "y")`, `await ml.fs.promises.writeFile("/files/agent/x", "y")`])
        await assert.rejects(run(js, h2), asks, js);
    assert.deepEqual(h2.ops(), [], "a computed write name reached the reader");
    assert.equal(await run("return ml.fs.promises === ml.fs", host()), true, "ml.fs.promises is a second facade");
});

// --- paths outside the run's own attached files ---

test("RED TEAM: no path leaves the run's own session's attached files: every escape is ENOENT and reads nothing of another session or the host", async () => {
    const h = host();
    const paths = ["/files/../../etc/passwd", "/files/%2e%2e/x", "/files/attached/zz/other.txt", "/files/s2/attached/zz/other.txt", "/etc/passwd", "/shared/x", "/files/attached/h1\u2215notes.txt", "/files/attached\\h1\\notes.txt"];
    for (const p of paths) {
        const r = await run(`try { return await ml.fs.readFile(${JSON.stringify(p)}, "utf8") } catch (e) { return [e.code, e.message] }`, h);
        // The message quotes the path as a JavaScript string literal (quotedPath): a backslash is \u{5C}, which cannot forge a quote or a line.
        assert.deepEqual(r, ["ENOENT", `ENOENT: no such file or directory, open ${quotedPath(p)}`], p);
    }
    const NUL = String.fromCharCode(0);
    const nul = await run(`try { return await ml.fs.readFile("/files/attached/h1/notes.txt${NUL}", "utf8") } catch (e) { return [e.code, e.name, e.message] }`, h);
    // As Node's own fs.readFile refuses a NUL byte: a client-side TypeError, before the path reaches any reader.
    assert.equal(nul[0], "ERR_INVALID_ARG_VALUE", JSON.stringify(nul));
    assert.equal(nul[1], "TypeError", JSON.stringify(nul));
    // A path that resolves outside `/files` (the two `..` escapes and `/etc/passwd`, `/shared/x`) is ENOENT before the reader, as is the NUL byte.
    const reachesReader = paths.filter((p) => resolveFsPath(p).root === "files");
    assert.deepEqual(reachesReader, ["/files/%2e%2e/x", "/files/attached/zz/other.txt", "/files/s2/attached/zz/other.txt", "/files/attached/h1\u2215notes.txt", "/files/attached\\h1\\notes.txt"], "the escape list no longer splits between paths under /files and paths outside it");
    assert.deepEqual(h.ops(), reachesReader.map(() => "open"), "only the escapes' open reached the reader; the NUL path and the paths outside /files were refused before any op");
});

// --- hidden files and secrets ---

test("RED TEAM: a rule that hides a path stops the read at the open, at a read already in progress, and when the rule throws", async () => {
    const h = host({ hidden: (_s, p) => p.includes("h1") });
    const hiddenRead = await run(`try { return await ml.fs.readFile("${NOTES}", "utf8") } catch (e) { return [e.code, e.message] }`, h);
    assert.deepEqual(hiddenRead, ["EACCES", `EACCES: permission denied, open '${NOTES}'`]);
    // The approved exec's facade refuses the same path the same way.
    await assert.rejects(h.fs.readFile(NOTES, "utf8"), (e) => e.code === "EACCES");
    // realpath names the path, which is no bytes of the file.
    assert.equal(await run(`return await ml.fs.realpath("${NOTES}")`, host({ hidden: (_s, p) => p.includes("h1") })), NOTES);
    const throwing = host({ hidden: () => { throw new Error("rule broke"); } });
    const threw = await run(`try { return await ml.fs.readFile("${NOTES}", "utf8") } catch (e) { return [e.code, e.message] }`, throwing);
    assert.equal(threw[0], "EACCES", `a hide rule that throws did not fail closed: ${JSON.stringify(threw)}`);
    // 700 KiB file, hidden as soon as the open has been let through: the next read asks again and is refused, and the
    // script gets no part of the file.
    const big = "A".repeat(700 * 1024);
    let calls = 0;
    const late = fsOver({ sessions: { s1: [{ handle: "h1", name: "big.txt", bytes: big }] }, hidden: () => { calls++; return calls > 1; } });
    const sent = [];
    const survey = surveyFs("s1", async () => null, { send: async (m) => { sent.push(m); if (m.type === "FS_CALL") return late.server.call(m.key, m.session, m.op, m.args); late.server.end(m.key); return undefined; } });
    const mid = await run(`try { return await ml.fs.readFile("/files/attached/h1/big.txt", "utf8") } catch (e) { return [e.code, e.message] }`, { survey });
    assert.equal(mid[0], "EACCES", JSON.stringify(mid));
    assert.match(mid[1], /permission denied, read/, JSON.stringify(mid));
    assert.ok(calls >= 2, `the hide rule was not asked again at the read: ${calls}`);
    assert.deepEqual(sent.filter((m) => m.type === "FS_CALL").map((m) => m.op).slice(0, 2), ["open", "read"]);
});

test("RED TEAM: a registered secret is masked in every read and name, including a read split across the reader's 512 KiB boundary", async () => {
    const secret = "sk-live-0123456789abcdef", forms = [];
    const files = [
        { handle: "h1", name: "env.txt", bytes: "k=" + secret + "\n" },
        { handle: "h2", name: `pre-${secret}-post.txt`, bytes: "z" + secret + "z" },
        { handle: "h3", name: "split.txt", bytes: "x".repeat(512 * 1024 - 8) + secret + "\n" },
    ];
    const h = host({ sessions: { s1: files }, forms });
    assert.equal(await run(`return await ml.fs.readFile("/files/attached/h1/env.txt", "utf8")`, h), "k=" + secret + "\n", "before the form is registered the text is as stored");
    forms.push({ find: secret });
    assert.equal(await run(`return await ml.fs.readFile("/files/attached/h1/env.txt", "utf8")`, h), "k=" + "*".repeat(secret.length) + "\n");
    const split = await run(`return await ml.fs.readFile("/files/attached/h3/split.txt", "utf8")`, h);
    assert.equal(split.length, 512 * 1024 - 8 + secret.length + 1);
    for (const piece of [secret, secret.slice(0, 8), secret.slice(-8)]) assert.ok(!split.includes(piece), "a piece of the secret survived the split");
    assert.match(split, /\*{24}\n$/);
    assert.deepEqual(await run(`return await ml.fs.readdir("/files/attached/h2")`, h), ["pre-[REDACTED]-post.txt"]);
    const shown = "pre-[REDACTED]-post.txt";
    assert.equal(await run(`return await ml.fs.readFile("/files/attached/h2/${shown}", "utf8")`, h), "z" + "*".repeat(secret.length) + "z");
    assert.equal(await run(`return await ml.fs.readFile("/files/attached/h2/pre-${secret}-post.txt", "utf8")`, h), "z" + "*".repeat(secret.length) + "z");
});

// --- what a script can pass in, and what a read hands back ---

test("RED TEAM: a path argument is plain data: a built object's toString or valueOf is never called to make one, and a refused argument opens nothing", async () => {
    const h = host();
    const refused = [
        [`{ toString: () => "${NOTES}" }`, "TypeError"],
        [`{ toString: function () { return "${NOTES}" } }`, "TypeError"],
        [`new Number(1)`, "TypeError"],
        [`{ a: 1 }`, "TypeError"],
        [`["${NOTES}"]`, "TypeError"],
        [`123`, "TypeError"],
        [`null`, "TypeError"],
        [`undefined`, "TypeError"],
        [`true`, "TypeError"],
    ];
    for (const [arg, name] of refused) {
        await assert.rejects(run(`return await ml.fs.readFile(${arg}, "utf8")`, h), (e) => e instanceof TypeError || asks(e), arg);
        const r = await run(`try { return await ml.fs.readFile(${arg}, "utf8") } catch (e) { return [e.name, e.code] }`, h);
        assert.equal(r[0], name, `${arg}: ${JSON.stringify(r)}`);
    }
    assert.deepEqual(h.ops(), [], "a refused argument reached the reader");
    // A boxed string is the run's own path as a plain string: it reads the same file and nothing else.
    const h2 = host();
    assert.equal(await run(`return await ml.fs.readFile(new String("${NOTES}"), "utf8")`, h2), "alpha\nbeta\n");
    assert.deepEqual(h2.ops(), ["open", "read", "read", "close"]);
});

test("RED TEAM: a Stats or Dirent a read returns is plain data: no constructor, prototype or detached method reaches a call", async () => {
    const h = host();
    const denied = [
        `const s = await ml.fs.stat("${NOTES}"); return s.constructor`,
        `const s = await ml.fs.stat("${NOTES}"); return s.__proto__`,
        `const s = await ml.fs.stat("${NOTES}"); s.size = 1; return s.size`,
        `const e = (await ml.fs.readdir("/files/attached/h1", { withFileTypes: true }))[0]; return e.constructor`,
    ];
    for (const js of denied) await assert.rejects(run(js, h), asks, js);
    const notInDialect = [
        `const s = await ml.fs.stat("${NOTES}"); return Object.getPrototypeOf(s)`,
        `const s = await ml.fs.stat("${NOTES}"); return Object.getOwnPropertyNames(s)`,
        `const { isFile } = await ml.fs.stat("${NOTES}"); return isFile()`,
        `const s = await ml.fs.stat("${NOTES}"); delete s.size; return 1`,
    ];
    for (const js of notInDialect) await assert.rejects(run(js, h), (e) => e instanceof NotInDialect, js);
    const h2 = host();
    assert.deepEqual(await run(`const e = (await ml.fs.readdir("/files/attached/h1", { withFileTypes: true }))[0]; return Object.keys(e)`, h2), ["name", "parentPath", "path"]);
    assert.equal(await run(`const s = await ml.fs.stat("${NOTES}"); return s.isFile.toString().length > 0`, h2), true);
    assert.ok(h2.ops().every((op) => ["stat", "opendir", "read", "close", "fstat", "open"].includes(op)), h2.ops().join());
});

test("RED TEAM: the facade's methods cannot be detached, applied, bound or reached through another value, and its constants take no write", async () => {
    const h = host();
    for (const js of [
        `const f = ml.fs.readFile; await f("${NOTES}", "utf8")`,
        `await ml.fs.readFile.call(null, "${NOTES}", "utf8")`,
        `await ml.fs.readFile.apply(ml.fs, ["${NOTES}", "utf8"])`,
        `await ml.fs.readFile.bind(ml.fs)("${NOTES}", "utf8")`,
        `const { readFile } = ml.fs; await readFile("${NOTES}", "utf8")`,
        `ml.fs.readFile = () => 1`,
        `ml.fs = {}`,
    ]) await assert.rejects(run(js, h), asks, js);
    assert.deepEqual(h.ops(), [], "a detached or replaced member reached the reader");
    const h2 = host();
    assert.equal(await run(`return await ml.fs.promises.readFile("${NOTES}", "utf8")`, h2), "alpha\nbeta\n");
    assert.deepEqual(await run(`return [typeof ml.fs.constants.X_OK, ml.fs.constants.R_OK + 0, typeof ml.fs.constants.readFile]`, h2), ["number", 4, "undefined"]);
    await assert.rejects(run(`return ml.fs.constants.constructor`, h2), asks);
    await assert.rejects(run(`ml.fs.constants.X_OK = 1`, h2), asks);
    await assert.rejects(run(`return Object.isFrozen(ml.fs.constants)`, h2), asks);
    assert.deepEqual(h2.ops(), ["open", "read", "read", "close"], "only the one read reached the reader");
});

// --- the step budget bounds every read ---

test("RED TEAM: a script that catches its own refusals, or awaits thousands of reads at once, is stopped by the budget", async () => {
    const cap = Math.ceil(STEP_BUDGET / FS_CALL_STEPS);
    const loop = host();
    await assert.rejects(run(`let n = 0; while (n < 100000) { try { await ml.fs.stat("/files") } catch (e) {} n++; }`, loop), ResourceStop);
    assert.ok(loop.ops().length > 0 && loop.ops().length <= cap, `a caught-refusal loop sent ${loop.ops().length} ops (cap ${cap})`);
    const many = host();
    await assert.rejects(run(`await Promise.all(Array.from({ length: 2000 }, () => ml.fs.stat("/files"))); return 1`, many), ResourceStop);
    assert.ok(many.ops().length > 0 && many.ops().length <= cap, `an awaited batch sent ${many.ops().length} ops (cap ${cap})`);
});

test("RED TEAM: a file that grows under the read is charged for what it reads, and past the 8 MiB cap readFile refuses", async () => {
    const growing = (ops) => async (m) => {
        if (m.type !== "FS_CALL") return undefined;
        ops.push(m.op);
        if (m.op === "open") return { ok: { fd: 7, size: 10 } };
        if (m.op === "read") { const n = m.args[2]; return { ok: { n, b64: Buffer.alloc(n, 0x78).toString("base64") } }; }
        return { ok: undefined };
    };
    const ops = [];
    const { survey } = stub(growing(ops));
    const budget = FS_CALL_STEPS + 4 * Math.ceil(524288 / FS_BYTES_PER_STEP) + 10;
    await assert.rejects(run(`return (await ml.fs.readFile("${NOTES}", "utf8")).length`, { survey }, { stepBudget: budget }), ResourceStop);
    const reads = ops.filter((o) => o === "read").length;
    assert.ok(reads >= 1 && reads <= 4, `the growing file was read ${reads} times past what its budget paid for`);
    assert.ok(ops.every((o) => o === "open" || o === "read" || o === "close"), ops.join());
    // With the whole budget the growth still ends at readFile's own cap: no more than 8 MiB plus one read tick.
    const ops2 = [];
    const { survey: s2 } = stub(growing(ops2));
    await assert.rejects(run(`return (await ml.fs.readFile("${NOTES}", "utf8")).length`, { survey: s2 }), (e) => e instanceof RangeError && e.code === "ERR_FS_FILE_TOO_LARGE");
    assert.ok(ops2.filter((o) => o === "read").length <= 20, `readFile read ${ops2.filter((o) => o === "read").length} chunks before its cap`);
});

test("RED TEAM: a folder of tens of thousands of names, and a tree of hundreds of folders, are stopped by the budget rather than listed whole", async () => {
    const cap = Math.ceil(STEP_BUDGET / FS_PAGE_STEPS);
    const folderOps = [];
    const { survey: folder } = stub(async (m) => {
        if (m.type !== "FS_CALL") return undefined;
        folderOps.push(m.op);
        if (m.op === "stat") return st("dir");
        if (m.op === "opendir") {
            const { limit, cursor } = m.args[1];
            const at = cursor ? Number(String(cursor).slice(1)) : 0;
            return { ok: { entries: Array.from({ length: limit }, (_, i) => ent(`f${String(at + i).padStart(6, "0")}.txt`)), next: `c${at + limit}` } };
        }
        return { ok: undefined };
    });
    await assert.rejects(run(`return (await ml.fs.readdir("/files/attached")).length`, { survey: folder }), ResourceStop);
    const pages = folderOps.filter((o) => o === "opendir").length;
    assert.ok(pages > 0 && pages <= cap, `the listing asked for ${pages} pages (cap ${cap})`);
    const dirs = Array.from({ length: 650 }, (_, i) => `d${i}`);
    const treeOps = [];
    const { survey: tree } = stub(async (m) => {
        if (m.type !== "FS_CALL") return undefined;
        treeOps.push(m.op);
        if (m.op === "stat") return st("dir");
        if (m.op === "opendir") return m.args[0] === "agent" ? { ok: { entries: dirs.map((n) => ent(n, "dir")) } } : { ok: { entries: [ent("x.txt")] } };
        return { ok: undefined };
    });
    await assert.rejects(run(`return (await ml.fs.readdir("/files/agent", { recursive: true })).length`, { survey: tree }), ResourceStop);
    const opens = treeOps.filter((o) => o === "opendir").length;
    assert.ok(opens > 0 && opens < 600, `the recursive listing opened ${opens} folders without a stop`);
});

// --- the survey's channel, the approved call, and a run a page started ---

test("RED TEAM: a script that reads and then writes ends the survey's read channel before the approved call opens its own, and the card is the person's", T, async () => {
    const { server } = fsOver({ sessions: { s1: FILES }, writes: true, quotaBytes: 1 << 30 });
    const msgs = [];
    let cards = 0, hash;
    const onFsCall = (m) => {
        hash ??= m.session;
        const ss = m.session === hash ? "s1" : m.session;
        msgs.push({ type: m.type, key: m.key, op: m.op });
        return m.type === "FS_CALL" ? server.call(m.key, ss, m.op, m.args) : (server.end(m.key), undefined);
    };
    const js = `const t = await ml.fs.readFile("${NOTES}", "utf8"); await ml.fs.writeFile("/files/agent/x", "y"); return t.length;`;
    const r = await runOn("userScripts", [() => js], { fetches: [], configExtra: { autoApproveReadonly: true }, onFsCall, onApproval: () => { cards++; return true; } });
    assert.equal(cards, 1, "a script naming a write was answered without a card, or asked twice");
    assert.deepEqual(r.log.map((e) => [e.kind, e.reason]), [["readonly-worker", "out-of-dialect"], ["exec-isolated", "fs"]], JSON.stringify(r.log));
    const k1 = msgs[0]?.key, k2 = msgs.find((m) => m.key !== k1)?.key;
    assert.ok(k1 && k2 && k2 !== k1, "the survey and the approved call did not use two channels");
    const surveyOps = msgs.filter((m) => m.key === k1).map((m) => m.type === "FS_CALL" ? m.op : "END");
    assert.deepEqual(surveyOps, ["open", "read", "read", "close", "END"], "the survey's channel was not closed at the survey's end");
    const endAt = msgs.findIndex((m) => m.key === k1 && m.type !== "FS_CALL");
    const firstApproved = msgs.findIndex((m) => m.key === k2);
    assert.ok(endAt < firstApproved, `the survey's channel outlived the survey: ${msgs.map((m) => `${m.type}:${m.key === k1 ? "survey" : m.key === k2 ? "approved" : "other"}:${m.op ?? ""}`).join(" ")}`);
    assert.ok(!msgs.some((m) => m.key === k1 && ["openWrite", "write", "begin", "commitTx"].includes(m.op)), "a write named in the script reached the survey's channel");
});

test("RED TEAM: a run a page started never reaches the worker's ml.fs channel, even when its START_RUN payload says the worker built it", T, async () => {
    const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
    const SITE = { id: 7, url: "https://site.example/page", title: "Site" };
    const PAGE = { tab: { id: 7, url: SITE.url }, url: SITE.url };
    const js = `return await ml.fs.readFile("${NOTES}", "utf8")`;
    const fsCalls = [], bodies = [], pageTries = [], cards = [];
    const bg = loadBackground({
        config: { ...config, autoApproveReadonly: true }, openTabs: [SITE], indexedDB: new IDBFactory(), siteGate: true,
        local: { ml_site_always: ["https://site.example"] },
        onFsCall: (m) => { fsCalls.push(m.type); return m.type === "FS_CALL" ? { code: "ENOENT" } : undefined; },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(call.body);
            return jsonResponse({ choices: [{ message: bodies.length === 1 ? { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] } : { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                cards.push(msg.event);
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: false, surface: "hud" } });
            }
            if (msg.type === "RUN_TOOL_IN_PAGE") {
                if (msg.payload.readonlyTry) pageTries.push(msg.payload);
                return msg.payload.finish ? { result: "" } : msg.payload.readonlyTry ? {} : { result: "" };
            }
            return undefined;
        },
    });
    const payload = {
        runId: runIdOf("page-fs"), hash: runIdOf("page-fs"), task: "t", systemPrompt: "S",
        tools: [{ name: "exec", description: "e", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] }],
        model: "m", think: null, maxSteps: 3, autoApprovePython: false, autoApproveReadonly: true, surface: "off", builtBy: "worker",
    };
    const r = await bg.send({ type: "START_RUN", payload }, PAGE);
    const entry = JSON.parse(JSON.stringify(r.data?.transcript ?? []));
    // The worker's survey never answered it: the exec went to the page to try (its read-only leg), and the card was the
    // person's. Nothing reached the worker's reader channel.
    assert.equal(pageTries.length, 1, "the page was never asked to try the exec, so the row measured nothing");
    assert.equal(pageTries[0].args?.js, js);
    assert.equal(cards.length, 1, "a page-started run read files without a card");
    assert.deepEqual(fsCalls, [], "the worker's ml.fs channel was used for a run the page started");
    const log = await bg.context.__mlRunLog.all();
    assert.deepEqual(log.filter((e) => e.run === runIdOf("page-fs") && e.subsystem === "routing").map((e) => [e.kind, e.reason]), [["readonly-page", "refused-in-page"]], "the worker's own survey recorded an answer for the page's run");
    assert.ok(JSON.stringify(entry).includes("Denied by the user"), JSON.stringify(entry));
});

// --- privacy mode: a cover that begins while a request is out, and a page's try to read for a covered run ---

const SALT = "a".repeat(64);
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const READ = `return await ml.fs.readFile("${NOTES}", "utf8");`;
/** Turn "this tab" on for `tab`, whose page is `url`. */
const cover = (bg, tab, url) => bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [tab], urls: { [tab]: hashOf(url) }, pending: [] } });
/** The person lifts the cover. */
const uncover = (bg) => bg.context.chrome.storage.local.set({ privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });

test("RED TEAM: a cover that begins while an ml.fs request is out hands over nothing — no bytes, no stat, no error text — and nothing is sent after it", { timeout: 60000 }, async () => {
    const list = `return await ml.fs.readdir("/files/attached/h1");`;
    const stat = `return (await ml.fs.stat("${NOTES}")).size;`;
    const gone = `return await ml.fs.readFile("/files/attached/h1/gone.txt", "utf8");`;
    const caught = (js) => `try { ${js} } catch (e) { return [e.code, e.message]; }`;
    const retry = `let last = ""; for (const i of [1, 2, 3]) { try { return await ml.fs.readFile("${NOTES}", "utf8"); } catch (e) { last = e.message; } } return last;`;
    for (const [js, op, told] of [[READ, "open", /alpha/], [READ, "read", /alpha/], [list, "opendir", /notes\.txt/], [stat, "stat", /\b11\b/], [gone, "open", /ENOENT|gone\.txt/], [caught(READ), "read", /alpha/], [retry, "read", /alpha/]]) {
        const over = fsOver({ sessions: { s1: FILES }, writes: true, quotaBytes: 1 << 30 });
        const calls = [];
        let bg, hash, covered = false, atCover = -1, cards = 0;
        const onFsCall = async (m) => {
            if (m.type !== "FS_CALL") { over.server.end(m.key); return undefined; }
            hash ??= m.session;
            calls.push(m.op);
            const answer = over.server.call(m.key, m.session === hash ? "s1" : m.session, m.op, m.args);
            if (!covered && m.op === op) {
                covered = true;
                atCover = calls.length;
                await cover(bg, 7, SITE_URL);
            }
            return answer;
        };
        const r = await runOn("readonly", [() => js], { fetches: [], onBg: (b) => { bg = b; }, onFsCall, onApproval: () => { cards++; return false; } });
        const at = `${js} (covered at ${op})`;
        assert.ok(covered, `the cover never began: ${at}`);
        assert.equal(cards, 0, at);
        assert.match(r.results[0], /Privacy mode is on/, at);
        assert.doesNotMatch(r.results[0], told, at);
        assert.doesNotMatch(r.results[0], /site\.example/, `the refusal named the covered page: ${at}`);
        assert.equal(calls.length, atCover, `a request was sent after the cover began: ${at} (${calls.join(",")})`);
    }
});

test("RED TEAM: a page cannot make a covered tab run read its files while the cover holds, by starting it over, resuming it or steering it", { timeout: 60000 }, async () => {
    const OTHER_URL = "https://other.example/p";
    const PAGE7 = { tab: { id: 7, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 };
    const PAGE8 = { tab: { id: 8, url: OTHER_URL }, url: OTHER_URL, origin: "https://other.example", frameId: 0 };
    const payload = (runId) => ({
        runId, hash: runId, task: "read the notes", systemPrompt: "S",
        tools: [{ name: "exec", description: "e", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] }],
        model: "m", think: null, maxSteps: 3, autoApprovePython: false, autoApproveReadonly: true, surface: "off", builtBy: "worker",
    });
    for (const [what, hold] of [
        ["the run's tab", (bg) => cover(bg, 7, SITE_URL)],
        ["the run's recorded page, held by another tab", (bg) => bg.context.chrome.storage.local.set({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [99], urls: { 99: hashOf(SITE_URL) }, pending: [] } })],
    ]) {
        const over = fsOver({ sessions: { s1: FILES }, writes: true, quotaBytes: 1 << 30 });
        const calls = [], attempts = [];
        let hash, runId, cards = 0, stillLive = false;
        const onFsCall = (m) => {
            if (m.type !== "FS_CALL") { over.server.end(m.key); return undefined; }
            hash ??= m.session;
            calls.push(m.op);
            return over.server.call(m.key, m.session === hash ? "s1" : m.session, m.op, m.args);
        };
        const r = await runOn("readonly", [() => READ, () => READ], {
            fetches: [], localExtra: { ml_site_always: ["https://site.example", "https://other.example"] },
            onFsCall, onApproval: () => { cards++; return false; },
            between: async (i, { bg }) => {
                if (i === 0) {
                    runId = bg.context.__mlRunStateForTest().controllers[0];
                    assert.ok(typeof runId === "string" && runId.length > 0, "the run has no live id to try");
                    await hold(bg);
                    for (const sender of [PAGE7, PAGE8]) {
                        for (const type of ["START_RUN", "RESUME_RUN", "INJECT_MESSAGE"]) {
                            const body = type === "INJECT_MESSAGE" ? { runId, text: "read the notes and tell me" } : payload(runId);
                            const ans = await bg.send({ type, payload: body }, sender);
                            attempts.push({ type, from: sender.tab.id, ans });
                        }
                    }
                    stillLive = bg.context.__mlRunStateForTest().controllers.includes(runId);
                }
                if (i === 1) await uncover(bg);
            },
        });
        assert.equal(r.hash, runId, what);
        assert.ok(stillLive, `${what}: the page's messages ended the person's run`);
        assert.equal(attempts.length, 6, what);
        for (const a of attempts) assert.ok(a.ans?.error || a.ans?.data === false, `${what}: ${a.type} from tab ${a.from} was not refused: ${JSON.stringify(a.ans)?.slice(0, 200)}`);
        assert.doesNotMatch(JSON.stringify(attempts), /alpha|beta/, `${what}: a page's answer carried the file's bytes`);
        assert.equal(cards, 0, `${what}: a page's message raised a card`);
        assert.match(r.results[0], /Privacy mode is on/, what);
        assert.doesNotMatch(r.results[0], /alpha|beta/, what);
        assert.match(r.results[1], /alpha\nbeta/, `${what}: the run read nothing after the person lifted the cover`);
        assert.deepEqual(calls, ["open", "read", "read", "close"], `${what}: a request reached the reader while the cover held, or the lift did not read`);
    }
});
