// cited-earlier-turn.test.mjs — what a page is handed when its run's answer cites a call of an EARLIER turn: the cited
// call's render and nothing else, only on the site the call ran for (docs/spec/TOOL_TOKENS.md, "Citing an output").
//
// The built worker in node:vm (tests/helpers.js `loadBackground`, with the real origin gate). An approved page starts each
// turn with START_RUN, the page's tools are played by `onTabMessage`, and the assertions read the answer the page gets.
// A page-held run is injected.js in `loadPageWorld`, and a reused pointer is the loop alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("page-run");

const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { earlierRenders, resolveOutputs } = await import("../src/pointers/answer-set.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOME = "https://builder.example/start", FRIEND = "https://friend.example/landing";

/** A page on tab 7 whose run `page-run` takes turns. A script's text comes back as its output, so each call is told apart. */
function session({ tools = ["python_exec", "exec"] } = {}) {
    const tab = { id: 7, windowId: 3, active: true, url: HOME, title: "Builder", documentId: "doc-1" };
    let seqBase = 0, stepBase = 0, docN = 1, script = [], final = "done", atAnswer = null, atTool = null;
    const asked = [], told = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "text-driver", apiFormat: "openai", debugMode: "off", cdp: false },
        siteGate: true, local: { ml_site_always: ["https://builder.example", "https://friend.example"] },
        openTabs: [tab],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "text-driver" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            asked.push(plain(call.body.messages));
            const next = script.shift();
            if (next) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: "tool_calls" }] });
            await atAnswer?.();
            return jsonResponse({ choices: [{ message: { content: final } }] });
        },
        onTabMessage: async (_tabId, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.kind === "agent-result") told.push(plain(msg.event));
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name) return { result: "" };
            const out = String(p.args.code ?? p.args.js ?? p.args.text ?? "");
            atTool?.(out);
            return { result: out, renderOut: { type: "code", text: out } };
        },
    });
    const sender = () => ({ tab: { id: 7, url: tab.url }, url: tab.url, origin: new URL(tab.url).origin, frameId: 0, documentId: `doc-${docN}` });
    const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] });
    return {
        bg,
        /** The ends of turns the worker has told the tab itself, in order. */
        told,
        /** The last user message each model call carried. */
        lastAsked: () => String(asked.at(-1).filter((m) => m.role === "user").at(-1).content),
        modelCalls: () => asked.length,
        /** The person's message to the run, typed in the extension's own card on the tab. */
        person: (text) => bg.send({ type: "USER_RUN_ACTION", payload: { hash: PAGE_RUN, action: "send", text, surface: "hud" } }, { tab: { id: 7, url: tab.url }, url: bg.context.chrome.runtime.getURL("sidebar.html"), frameId: 3 }),
        /** The answer the model gives next, when no page's turn sets it. */
        script: (calls, answer) => { script = [...calls]; final = answer; atAnswer = null; },
        /** The tab's document is replaced: the same page again, or another. */
        load: (url = tab.url) => { tab.url = url; docN++; bg.commit(7, { documentId: `doc-${docN}`, url }); },
        /** One turn from the page: `calls`, then `answer`. Resolves to what the page is answered. */
        turn: async (calls, answer, { during = null, onTool = null, type = "START_RUN", task = "do it" } = {}) => {
            script = [...calls]; final = answer; atAnswer = during; atTool = onTool;
            let reply;
            const payload = type === "START_RUN"
                ? { runId: PAGE_RUN, task, systemPrompt: "sys", tools: tools.map(tool), model: "text-driver", think: null, maxSteps: 20, surface: "off", crossOrigin: true, toolTokens: true, seqBase, stepBase, approvalRouting: "both",
                    rebuild: { toolNames: tools, model: "text-driver", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } }
                : { runId: PAGE_RUN, task };
            void bg.send({ type, payload }, sender()).then((r) => { reply = plain(r) ?? {}; });
            for (let i = 0; i < 12000 && !reply; i++) {
                for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
                await sleep(2);
            }
            assert.ok(reply, "the turn was answered");
            seqBase += reply.seqCount ?? 0; stepBase += reply.stepCount ?? 0;   // as the page's handle does
            return reply;
        },
    };
}
const py = (code) => ({ name: "python_exec", args: { code } });
const tool0 = (name) => ({ name, description: "", parameters: { type: "object", properties: {} } });
/** The first line of each render's result a page was handed, in order (the worker adds a note under a cell's own output). */
const handed = (reply) => (reply.data?.tokenRenders ?? []).map((r) => r.result.split("\n")[0]);

const CITE = "Again: ![t](@tool:python_exec)";

// --- the cited call, and nothing else ---

test("an answer that names a tool only an earlier turn called hands the page that one call: not the tool's older call, not another tool's", T, async () => {
    const s = session();
    const one = await s.turn([py("OLDER"), py("CITED"), { name: "exec", args: { js: "OTHER-TOOL" } }], "first");
    assert.deepEqual(handed(one), ["OLDER", "CITED", "OTHER-TOOL"], "positive control: the calls ran, and their own turn hands them all to the page");
    const two = await s.turn([], CITE);
    assert.deepEqual(handed(two), ["CITED"]);
    assert.ok(!JSON.stringify(two.data.tokenRenders).includes("OLDER") && !JSON.stringify(two.data.tokenRenders).includes("OTHER-TOOL"));
});

test("an answer that cites nothing hands the page nothing of an earlier turn", T, async () => {
    const s = session();
    await s.turn([py("CITED")], "first");
    assert.deepEqual(handed(await s.turn([], "I used python_exec before.")), []);
    assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "positive control: a citation on the same route does");
});

test("a tool this turn called itself is that call, and the earlier one stays in the worker", T, async () => {
    const s = session();
    await s.turn([py("EARLIER")], "first");
    assert.deepEqual(handed(await s.turn([py("NOW")], CITE)), ["NOW"]);
});

test("an earlier call cited by its own id is handed over alone, whatever ran since", T, async () => {
    const s = session();
    const one = await s.turn([py("FIRST"), py("SECOND")], "first");
    const id = one.data.tokenRenders[0].id;
    assert.deepEqual(handed(await s.turn([py("THIRD")], `See ![t](@tool:${id})`)), ["FIRST", "THIRD"]);
});

// --- a citation added through the `answer` tool ---

test("a call cited through the `answer` tool is handed over as one the reply cites is, by name and by id", T, async () => {
    const s = session({ tools: ["python_exec", "exec", "answer"] });
    const one = await s.turn([py("OLDER"), py("CITED")], "first");
    const added = (text) => s.turn([{ name: "answer", args: { text } }], "done");
    const kept = (reply) => handed(reply).filter((x) => x === "OLDER" || x === "CITED");
    assert.deepEqual(kept(await added("nothing cited")), [], "control: an `answer` call that cites nothing");
    assert.deepEqual(kept(await added("@tool:python_exec")), ["CITED"]);
    assert.deepEqual(kept(await added(`@tool:${one.data.tokenRenders[0].id}`)), ["OLDER"]);
});

// --- a citation that is left out ---

test("a cited call the asker may not have leaves no trace in the outputs: they are those of an answer that cites nothing", () => {
    const ID = "a1b2c3f", store = new TokenStore();
    store.note({ id: ID, tool: "python_exec", kind: "text", out: "CITED" });
    store.noteRender({ id: ID, tool: "python_exec", render: { type: "code", text: "CITED" }, result: "CITED" }, "https://builder.example");
    const now = [{ id: "d4e5f6b", tool: "exec", render: { type: "code", text: "NOW" }, result: "NOW" }];
    const outputs = (text, asker) => {
        const renders = [...earlierRenders(store, [text], now, (site) => site === asker), ...now];
        return plain({ renders, outputs: resolveOutputs("", text, renders) });
    };
    const none = outputs("Now: ![t](@tool:exec)", "https://builder.example");
    for (const ref of ["python_exec", ID]) {
        const text = `Now: ![t](@tool:exec) and ![t](@tool:${ref})`;
        assert.deepEqual(outputs(text, "https://friend.example"), none, `${ref}, left out`);
        assert.deepEqual(outputs(text, "https://builder.example").outputs.length, none.outputs.length + 1, `${ref}, control: the site the call ran for gets it by the same route`);
    }
});

// --- who may be handed it, cited by the tool's name and by the call's own id ---

/** The two ways an answer cites the call of the first turn, given that turn's reply. */
const FORMS = {
    "by name": () => CITE,
    "by id": (one) => `Again: ![t](@tool:${one.data.tokenRenders.find((r) => r.result.startsWith("CITED")).id})`,
};
for (const [form, cite] of Object.entries(FORMS)) {
    test(`${form}: a reload of the same site in between changes nothing`, T, async () => {
        const s = session();
        const CITE = cite(await s.turn([py("CITED")], "first"));
        s.load();
        const two = await s.turn([], CITE);
        assert.equal(two.error, undefined);
        assert.deepEqual(handed(two), ["CITED"]);
    });

    test(`${form}: a page of another site on the same tab is handed nothing of the run`, T, async () => {
        const s = session();
        const CITE = cite(await s.turn([py("CITED")], "first"));
        assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "positive control: the run's own site is");
        s.load(FRIEND);
        for (const type of ["START_RUN", "RESUME_RUN"]) {
            const other = await s.turn([], CITE, { type });
            assert.ok(other.error, `${type} from the other site is refused`);
            assert.ok(!JSON.stringify(other).includes("CITED"));
        }
    });

    test(`${form}: a site whose approval is gone by the time of the answer is handed nothing of an earlier turn`, T, async () => {
        const s = session();
        const CITE = cite(await s.turn([py("CITED")], "first"));
        assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "positive control: approved, it is");
        // Written straight into storage, with no storage event, while the model is answering.
        const two = await s.turn([], CITE, { during: () => { s.bg.localStore.ml_site_always = ["https://friend.example"]; } });
        // The whole reply is refused: the revoke hands the run to the worker, so the check of the asker's site is not what
        // withholds the call here (the row below, a covered tab, is the one that needs it).
        assert.ok(two.error && two.data === undefined, `the page was answered: ${Object.keys(two)}`);
        assert.ok(!JSON.stringify(two).includes("CITED"));
    });

    test(`${form}: a tab privacy mode covers by the time of the answer is handed nothing of an earlier turn`, T, async () => {
        const s = session();
        const CITE = cite(await s.turn([py("CITED")], "first"));
        assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "positive control: uncovered, it is");
        const two = await s.turn([], CITE, { during: () => s.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } }) });
        assert.deepEqual(handed(two), [], `the outputs: ${JSON.stringify(Object.entries({ ...two, ...two.data }).filter(([, v]) => JSON.stringify(v)?.includes("CITED")).map(([k]) => k))} name the call`);
    });

    test(`${form}: a person's turn in between, relayed by the page, changes nothing: the page is handed the call it ran`, T, async () => {
        const s = session();
        const CITE = cite(await s.turn([py("CITED")], "first"));
        assert.ok(s.lastAsked().includes("builder.example"), "the control for the marker: a page's own turn is marked as the site's");
        await s.person("my question");
        const theirs = await s.turn([], CITE, { task: "my question" });
        assert.ok(!s.lastAsked().includes("builder.example"), "the turn in between was the person's");
        assert.deepEqual(handed(theirs), ["CITED"], "the person's own turn cites it");
        assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "and the page's next one");
    });

    test(`${form}: a run handed to the worker answers its old page with a refusal and nothing of the run`, T, async () => {
        const s = session();
        const CITE = cite(await s.turn([py("CITED")], "first"));
        assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "positive control: before the hand-over it is");
        s.load(FRIEND);
        const n = s.modelCalls();
        s.script([], CITE);
        void s.person("go on");
        for (let i = 0; i < 2000 && s.modelCalls() === n; i++) await sleep(2);
        assert.equal(s.modelCalls(), n + 1, "the worker drove the person's turn off the builder's page");
        await sleep(50);
        s.load(HOME);
        for (const type of ["START_RUN", "RESUME_RUN"]) {
            const back = await s.turn([], CITE, { type });
            assert.ok(back.error, `${type} is refused`);
            assert.ok(!JSON.stringify(back).includes("CITED"));
        }
    });
}

// --- a call's own site, when the tab moved during the turn ---
for (const [what, cite] of [["began on another site and ended on the run's own", "python_exec"], ["ran wholly on another site", "exec"]])
    test(`a call that ${what} is handed to nobody`, { timeout: 60000 }, async () => {
        const s = session(), ran = [];
        const onTool = (out) => { ran.push(out); if (out === "OUT") s.load(FRIEND); if (out === "BACK") s.load(HOME); };
        await s.turn([py("OUT"), { name: "exec", args: { js: "AWAY" } }, py("BACK")], "first", { onTool });
        assert.deepEqual(ran, ["OUT", "AWAY", "BACK"]);
        assert.deepEqual(handed(await s.turn([], `Again: ![t](@tool:${cite})`)), []);
    });

// --- the answer a worker-held run keeps: an earlier turn's call, cited by its tool's name ---
test("the answer the worker keeps does not repeat an earlier turn's call that the reply shows by its tool's name", T, async () => {
    const s = session({ tools: ["report", "answer"] });
    await s.turn([{ name: "report", args: { code: "EARLIER", token: true } }], "first");
    s.load(FRIEND);   // off the builder's page: the person's next turns are the worker's
    const kept = async (reply) => {
        const n = s.told.length;
        s.script([{ name: "answer", args: { text: "@tool:report" } }], reply);
        void s.person("go on");
        for (let i = 0; i < 4000 && s.told.length === n; i++) await sleep(2);
        assert.equal(s.told.length, n + 1, "the worker told the turn's end");
        assert.equal(s.told.at(-1).summary, reply);
        return s.told.at(-1).answer;
    };
    assert.match(await kept("Nothing cited."), /@tool:report/, "control: what the reply does not show stays in the answer");
    assert.equal(await kept("See ![r](@tool:report)"), undefined);
});

// --- a page-held run: an earlier turn's call, cited by its tool's name ---

/** A run the page holds: the second turn of one whose first turn ran `python_exec`. Resolves to what that turn's caller is handed as outputs. */
async function pageHeld(second) {
    const call = (name, args, id) => ({ content: "", tool_calls: [{ id, name, arguments: args }] });
    const reply = (content) => ({ content, tool_calls: [] });
    const turns = [call("python_exec", {}, "c1"), reply("first"), ...second(call, reply)];
    const world = loadPageWorld({ onRuntimeMessage: (m) => m.type === "GET_CONFIG" || m.type === "MODEL_CAPS" ? undefined : { data: turns.shift() } });
    const py = world.ml.defineTool({ name: "python_exec", run: () => ({ content: "done", render: { type: "python-out", value: "EARLIER" } }) });
    const agent = world.ml.createAgent({ tools: [py, world.ml.domTools.find((t) => t.name === "answer")], vision: false, toolTokens: true, maxSteps: 4 });
    const values = (res) => plain((res.outputs ?? []).map((o) => o.value));
    assert.deepEqual(values(await agent.run("one")), [], "control: the first turn cites nothing");
    const res = await agent.run("two");
    assert.equal(turns.length, 0, "the script ran to its end");
    return values(res);
}

test("a page-held run whose reply cites an earlier turn's call hands the caller that output", T, async () => {
    assert.deepEqual(await pageHeld((_call, reply) => [reply(CITE)]), ["EARLIER"]);
});

test("a page-held run that cites an earlier turn's call only in its answer set hands the caller that output", T, async () => {
    assert.deepEqual(await pageHeld((call, reply) => [call("answer", { text: "@tool:python_exec" }, "c2"), reply("done")]), ["EARLIER"]);
});

// --- a later turn cites a view or a reused pointer by its tool's name ---
test("a piped dereference view is handed to a later turn's answer that cites it by name", T, async () => {
    const s = session({ tools: ["python_exec", "dereference"] });
    const one = await s.turn([py("VIEWED\nrest"), { name: "dereference", args: { token: "python_exec", pipe: "head -1" } }], "first");
    assert.deepEqual(one.data.tokenRenders.map((r) => r.tool), ["python_exec", "dereference"], "control: the view was minted");
    const two = await s.turn([], "Again: ![t](@tool:dereference)");
    assert.deepEqual((two.data?.tokenRenders ?? []).map((r) => r.tool), ["dereference"]);
});

test("a result that reused an earlier pointer is what its tool's name means to a later turn", T, async () => {
    const store = new TokenStore(), SITE = "https://builder.example";
    const tails = [["t000001", "SAME"], ["t000002", "OTHER"], ["t000001", "SAME"]];
    let i = 0;
    await runAgentLoop("t", { tools: [tool0("task")], maxSteps: () => 6, toolTokens: true, runHash: "abcdef", tokenStore: store, renderSite: () => SITE }, {
        callModel: async () => i < tails.length ? { content: "", tool_calls: [{ id: `c${i}`, name: "task", arguments: { op: "tail", id: tails[i][0] } }] } : { content: "done", tool_calls: [] },
        runTool: async () => { const [cite, result] = tails[i++]; return { result, cite }; },
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => m.push({ role: "tool", content: result }),
    });
    assert.equal(store.all().length, 2, "control: the third result reused the first one's pointer");
    assert.deepEqual(earlierRenders(store, ["![t](@tool:task)"], [], (site) => site === SITE).map((r) => r.result), ["SAME"]);
});
