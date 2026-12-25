// records-paths.test.mjs — a JSON list of records through the paths that reach its reader: the run's loop, the worker's `ml.table` member and a JS cell.

// records-sources.test.mjs hands each reader its inputs. Here the loop, the wire client and the JS sandbox's sender set
// them, under a mocked `chrome`.
import { test } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, sendMessage: async () => ({ ok: true }), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} }, onChanged: { addListener() {} },
    },
    tabs: {},
};
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { tableMemberFor } = await import("../src/sw/sw-ml-table.ts");
const { buildWorkerTools, tableCtxOf } = await import("../src/sw/worker-tools.ts");
const { workerRunsStarting, derefByRun } = await import("../src/sw/sw-runs.ts");
const { openWireClient, wireClient, serveWireCall } = await import("../src/sw/ml-wire-serve.ts");
const { wireFake } = await import("../src/sw/sw-ml-wire.ts");
const { runJsCell } = await import("../src/sw/sw-js-run.ts");
const { tableAnswerBytes } = await import("../src/python/table-answer.ts");
const { fetchKey } = await import("../src/fetch-canon.ts");

const TEXT = '[{"id":1,"name":"a"},{"id":2,"ok":true}]';
const COLUMNS = ["id", "name", "ok"], ROWS = [[1, "a", null], [2, null, true]];
const LONG = '[{"id":9007199254740993}]';
const NOTE = "\n\n(ml.sh waited 12 s for the person to approve.)";
const OPTIONS = "it is JSON, which names its own fields and types, so raw, delimiter and header do not apply. Drop them.";

// --- the run's loop resolves a JSON pointer for a page-hosted cell ---

const TOOLS = ["exec", "python_exec"].map((name) => ({ name, description: "", parameters: { type: "object", properties: {} } }));
const call = (name, args, id) => ({ content: "", tool_calls: [{ id, name, arguments: args }] });

/** Run the loop over scripted turns and give the `_tablePointers` its python_exec was handed. */
async function resolved(turns, { exec = "", inbox = [] } = {}) {
    let turn = 0, pointers, waiting = inbox;
    await runAgentLoop("t", { tools: TOOLS, maxSteps: () => turns.length + 2, toolTokens: true, runHash: "abcdef", tokenStore: new TokenStore(), claimValue: () => {} }, {
        callModel: async () => turns[turn++] ?? { content: "done", tool_calls: [] },
        runTool: async (name, args) => { if (name === "python_exec") pointers = args._tablePointers; return { result: name === "exec" ? exec : "1" }; },
        autoApprove: () => null,
        approve: async () => true,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => m.push({ role: "tool", content: result }),
        drainInbox: () => { const items = waiting; waiting = []; return items; },
        pushUser: (m, text) => m.push({ role: "user", content: text }),
    });
    return pointers;
}

const READ_ROWS = `df = ml.table('@tool:"the rows"')`;
const fromExec = (result) => resolved([call("exec", { js: "x", token: "the rows" }, "c1"), call("python_exec", { code: READ_ROWS }, "c2")], { exec: result });

test("the loop hands a cell the table of a pointer to a JSON list of records", async () => {
    const got = (await fromExec(TEXT))[`@tool:"the rows"`];
    assert.equal(got.error, undefined);
    assert.deepEqual([got.columns, got.rows], [COLUMNS, ROWS]);
    assert.match(got.pointer, /^@tool:[0-9a-f]{7} \("the rows"\)$/);
});

test("the loop reads a JSON pointer's value without the note written to the model after it", async () => {
    const got = (await fromExec(`${TEXT}${NOTE}`))[`@tool:"the rows"`];
    assert.equal(got.error, undefined);
    assert.deepEqual([got.columns, got.rows], [COLUMNS, ROWS]);
});

test("the loop does not read the preview of a stored value as the whole list", async () => {
    // A task's result cut on the way in: the pointer's text is the preview, and the whole is in the value store.
    const ref = `@tool:"task t1a2b3c result"`;
    const got = (await resolved([call("python_exec", { code: `df = ml.table('${ref}')` }, "c1")],
        { inbox: [{ text: '[{"id":1}]', task: "t1a2b3c", value: "k-whole", chars: 9000, kind: "json" }] }))[ref];
    assert.equal(got.rows, undefined);
    assert.match(got.error, /^@tool:[0-9a-f]{7} is JSON, \d+ chars, not a table, so ml\.table cannot read it as a DataFrame\./);
});

// --- the worker's member, for a run it built ---

let runs = 0;
/** A worker-built run holding one fetched JSON body, and the `ml.table` member a client of `realm` has for it. */
function workerRun(body = TEXT, realm = "full") {
    const run = `records-run-${++runs}`;
    workerRunsStarting.add(run);
    buildWorkerTools(run, 7, () => "https://x.example/", ["python_exec"]);
    const url = `https://data.example/${runs}.json`;
    tableCtxOf(run, undefined).cache.set(fetchKey(url), { url, status: 200, ok: true, type: "json", contentType: "application/json", text: body, json: JSON.parse(body) });
    const wire = openWireClient({ from: { kind: "offscreen" }, run, realm });
    return { run, url, member: tableMemberFor(wireClient(wire.handle)) };
}

test("a run's cell is refused options on a JSON URL and on a JSON pointer", async () => {
    const { run, url, member } = workerRun();
    await assert.rejects(member.run(url, { raw: true }), { message: `ml.table("${url}"): ${OPTIONS}` });
    derefByRun.set(run, () => ({ value: TEXT, meta: { id: "abc1234", tool: "exec", kind: "json", step: 1 } }));
    await assert.rejects(member.run("@tool:abc1234", { delimiter: "," }), { message: `ml.table("@tool:abc1234"): ${OPTIONS}` });
});

const PATH = "/files/attached/f1/s.json";
/** What a cell of `realm` is told when the `/files/` file it names holds a long number: the member's answer, then the reader's. */
async function fileRefusal(realm) {
    const answer = await workerRun(TEXT, realm).member.run(PATH);
    const read = await tableAnswerBytes({ seq: 1, value: answer }, { file: async () => new TextEncoder().encode(LONG).buffer, stored: async () => { throw new Error("no"); }, forms: async () => [] });
    return read.answer.error.message;
}
const REASON = `ml.table("${PATH}"): it was not read, because "id" holds a whole number too large to keep exactly here.`;

test("a cell inside the dialect is not told to open a file, having no open", async () => {
    assert.equal(await fileRefusal("readonly"), REASON);
});

test("an approved cell is told how to open the file and keep every digit", async () => {
    assert.equal(await fileRefusal("full"), `${REASON} After \`import json\`, use pd.DataFrame(json.loads(open("${PATH}").read())), which keeps every digit.`);
});

// --- what a cell receives over the wire is masked after parsing ---

test("a registered value in a fetched body or a pointer reaches the cell masked, in a cell and a column, in either language", async () => {
    const held = "sesame-registered-1", fake = "RDCTabcdefghijklmno";
    const spelled = [...held].map((c, i) => (i % 3 ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)).join("");
    const body = `[{"${spelled}":"${spelled}"}]`;
    let served = 0;
    for (const lang of ["python", "js"]) {
        const { run, url } = workerRun(body);
        derefByRun.set(run, () => ({ value: body, meta: { id: "abc1234", tool: "exec", kind: "json", step: 1 } }));
        const wire = openWireClient({ from: { kind: "offscreen" }, run, realm: "full", lang });
        for (const src of [url, "@tool:abc1234"]) {
            const got = await serveWireCall({ seq: 1, call: "table", args: [src], run }, {
                run, members: { table: tableMemberFor(wireClient(wire.handle)) }, later() {}, isOpen: () => true, scrub: async (t) => t,
                fake: wireFake([{ name: "REG", index: 0, find: held, fake }]),
            });
            assert.deepEqual(got.value?.data, { kind: "rows", columns: [fake], rows: [[fake]] }, JSON.stringify(got));
            served++;
        }
    }
    assert.equal(served, 4);
});

// --- a JS cell of a run with no page ---

test("a JS cell's refusal of a long number ends at the reason, with no Python in it", async () => {
    const { run, url } = workerRun(LONG);
    let said;
    const send = async (m) => {
        said = await tableMemberFor(wireClient(m.wire.client)).run(url).then(() => "read", (e) => e.message);
        return { ok: true, value: null, logs: [], droppedLogChars: 0, broken: false };
    };
    await runJsCell({ run, script: `return ml.table("${url}")` }, { send, ensure: async () => {}, forget() {}, open: openWireClient });
    assert.equal(said, `ml.table("${url}"): it was not read, because "id" holds a whole number too large to keep exactly here.`);
});
