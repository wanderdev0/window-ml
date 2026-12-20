// state-human-readers.test.mjs — the guard on `readState` with the audience "human": a state entry whose audience is "human"
// (session.files lists the paths a run kept under /files/agent/) is read by the person's own panels alone. Row 1 is the
// tripwire on who may call it; row 2 is the behaviour: neither the run's `ml.current` nor a page's DUMP_RUN_STATE carries
// the stored paths, while the extension page's DUMP_RUN_STATE does (the positive control, so the row proves the data exists).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const T = { timeout: 60000 };

// --- who may read the human-only state: the callers are a closed set ---

/** Every .ts/.tsx file under `dir`, as a repo-relative path. */
function sourcesUnder(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...sourcesUnder(p));
        else if (/\.tsx?$/.test(e.name)) out.push(path.relative(ROOT, p).split(path.sep).join("/"));
    }
    return out;
}

test("tripwire: readState is called from two files only, each passing the audience \"human\"", T, () => {
    const allowed = ["src/agent/run-delegation.ts", "src/sw/sw-run-state.ts"];
    const callers = new Map();
    for (const f of sourcesUnder(path.join(ROOT, "src"))) {
        if (f === "src/state-registry.ts") continue;
        const text = fs.readFileSync(path.join(ROOT, f), "utf8");
        // Comments and docstrings are not calls: strip them before looking for `readState(`.
        const code = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/.*$/gm, "");
        const calls = [...code.matchAll(/(?<![\w.])readState\(([^;]*)/g)].map((m) => m[1]);
        if (calls.length) callers.set(f, calls);
    }
    const found = [...callers.keys()].sort();
    assert.deepEqual(found, allowed, `readState callers are ${JSON.stringify(found)}: a new readState caller must prove no model or page reads its result`);
    for (const [f, calls] of callers) for (const c of calls) assert.match(c, /,\s*"human"\s*,/, `${f} calls readState without the audience "human": ${c.slice(0, 120)}`);
});

// --- a run's files at rest reach the person's panel and no one else ---

const VALUE = "pw-fixture-7Qm2xR";   // a fixed fake string, never a credential
const SITE = "https://site.example/page";
const EXT = { url: "chrome-extension://test/sidebar.html" };
const PAGE = { tab: { id: 7, url: SITE }, url: SITE, frameId: 0, origin: "https://site.example", documentId: "doc-7" };
const SECRET_NAMED = `agent/app/backup-${VALUE}.txt`;   // a file whose NAME holds a registered value
const HIDDEN = "agent/app/.env";                        // the built-in hide rule hides it
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-SECRET-KEY", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sendOrTimeout = (bg, msg, sender) => Promise.race([bg.send(msg, sender), new Promise((r) => setTimeout(() => r({ __timeout: true }), 300))]);

/**
 * A worker-built run on tab 7 with the two files seeded under its session's agent/ folder and the value registered; its
 * model runs one read-only survey that reports, over the whole of `ml.current`, whether any stored path or the value is in it.
 */
async function runWithFiles() {
    // The probes are built by concatenation: the script is itself in ml.current.messages, so a literal would find itself.
    // Split in the middle, which falls inside the value for the named path, so the script never holds the value whole.
    const lit = (str) => { const h = str.length >> 1; return `${JSON.stringify(str.slice(0, h))} + ${JSON.stringify(str.slice(h))}`; };
    const survey = `const s = JSON.stringify(ml.current); [s.includes(${lit(SECRET_NAMED)}), s.includes(${lit(HIDDEN)}), s.includes(${lit(VALUE)}), s.length > 200].join()`;
    const bg = loadBackground({
        indexedDB: new IDBFactory(), config, openTabs: [{ id: 7, url: SITE, title: "S" }], local: { ml_site_always: ["https://site.example"], ml_secret_registry: [{ name: "BACKUP_PW", value: VALUE }] },
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const n = call.body.messages.filter((m) => m.role === "tool").length;
            return n === 0
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: survey }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined,
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "task-7", surface: "hud" }, { agentFiles: { [SECRET_NAMED]: "x", [HIDDEN]: `K=${VALUE}\n` } });
    const chat = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    for (let i = 0; i < 600 && !chat().some((c) => c.body.messages.some((m) => m.role === "tool")); i++) await new Promise((r) => setTimeout(r, 0));
    await flush(30);
    const results = chat().at(-1)?.body.messages.filter((m) => m.role === "tool").map((m) => m.content) ?? [];
    return { bg, hash, results };
}

test("session.files: the run's ml.current and a page's DUMP_RUN_STATE carry no stored path; the extension page's DUMP_RUN_STATE lists both files", T, async () => {
    const { bg, hash, results } = await runWithFiles();
    // (c) first, the positive control: the files exist in the store and the person's panel reads them.
    const dump = plain(await bg.send({ type: "DUMP_RUN_STATE", payload: { run: hash } }, EXT));
    const entry = dump.data?.entries?.find((e) => e.id === "session.files");
    assert.ok(entry, `the extension page's dump has no session.files entry: ${JSON.stringify(dump).slice(0, 300)}`);
    const listed = (entry.value?.files ?? []).filter((f) => f.kind === "file").map((f) => f.path).sort();
    assert.deepEqual(listed, [HIDDEN, SECRET_NAMED].sort(), "the panel lists both stored files");
    // (a) the run's ml.current, serialised whole, in the worker's survey: [secret-named path, hidden path, value, non-trivial].
    assert.equal(results.length, 1, `the survey ran: ${JSON.stringify(results)}`);
    assert.match(results[0], /false,false,false,true/, `ml.current carried a stored path or the value (named path, hidden path, value, size>200): ${results[0]}`);
    // (b) a page asking for the same dump.
    const asked = await sendOrTimeout(bg, { type: "DUMP_RUN_STATE", payload: { run: hash }, requestId: "r1" }, PAGE);
    const text = JSON.stringify(plain(asked));
    assert.ok(!asked.__timeout, "the page's DUMP_RUN_STATE got an answer");
    assert.equal(typeof asked.error, "string", `the page was not refused: ${text.slice(0, 300)}`);
    assert.ok(!asked.data && !/session\.files|backup-|\.env/.test(text), `the refusal carried state: ${text.slice(0, 300)}`);
});
