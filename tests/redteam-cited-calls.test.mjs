// redteam-cited-calls.test.mjs — what a hostile page, or a careless answer, must NOT get from the rule that a tool
// name in an answer means that tool's last call at or before the answer (docs/spec/TOOL_TOKENS.md). Shapes the
// builder's own rows do not probe: another origin on the SAME host (port, scheme), a mention that is not a drawn
// citation, an evicted call, a call whose site changed while it ran, a name written in another case.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");

const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { earlierRenders } = await import("../src/pointers/answer-set.ts");
const { citedCalls, citedNames } = await import("../src/pointers/answer-tokens.ts");

const T = { timeout: 30000 };
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOME = "https://builder.example/start", FRIEND = "https://friend.example/landing";
const SITE = "https://builder.example";
const CITE = "Again: ![t](@tool:python_exec)";
/** A 7-hex id of the shipped shape, distinct per n. The store does not check the check character. */
const hexId = (n) => "0" + n.toString(16).padStart(6, "0");

/** A page on tab 7 whose run `page-run` takes turns, as tests/cited-earlier-turn.test.mjs builds it, plus a hook
 *  that fires while a page tool is running (to move the tab mid-call). */
function session({ tools = ["python_exec", "exec"] } = {}) {
    const tab = { id: 7, windowId: 3, active: true, url: HOME, title: "Builder", documentId: "doc-1" };
    let seqBase = 0, stepBase = 0, docN = 1, script = [], final = "done", atAnswer = null, duringTool = null, nav = null;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "text-driver", apiFormat: "openai", debugMode: "off", cdp: false },
        siteGate: true, local: { ml_site_always: [SITE, "https://friend.example", "https://builder.example:8443", "http://builder.example"] },
        openTabs: [tab],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "text-driver" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const next = script.shift();
            if (next) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] }, finish_reason: "tool_calls" }] });
            await atAnswer?.();
            return jsonResponse({ choices: [{ message: { content: final } }] });
        },
        onTabMessage: async (_tabId, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || !p.name) return { result: "" };
            const out = String(p.args.code ?? p.args.js ?? p.args.text ?? "");
            if (duringTool) duringTool();
            return { result: out, renderOut: { type: "code", text: out } };
        },
    });
    const sender = () => ({ tab: { id: 7, url: tab.url }, url: tab.url, origin: new URL(tab.url).origin, frameId: 0, documentId: `doc-${docN}` });
    const tool = (name) => ({ name, description: name, parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] });
    nav = (url = tab.url) => { tab.url = url; docN++; bg.commit(7, { documentId: `doc-${docN}`, url }); };
    return {
        /** The tab's document is replaced: the same page again, or another. */
        load: nav,
        /** Run `fn` while the next page tool call is in flight. */
        duringTool: (fn) => { duringTool = fn; },
        /** One turn from the page: `calls`, then `answer`. Resolves to what the page is answered. */
        turn: async (calls, answer, { type = "START_RUN", task = "do it" } = {}) => {
            script = [...calls]; final = answer; atAnswer = null;
            let reply;
            const payload = type === "START_RUN"
                ? { runId: runIdOf("page-run"), task, systemPrompt: "sys", tools: tools.map(tool), model: "text-driver", think: null, maxSteps: 20, surface: "off", crossOrigin: true, toolTokens: true, seqBase, stepBase, approvalRouting: "both",
                    rebuild: { toolNames: tools, model: "text-driver", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } }
                : { runId: runIdOf("page-run"), task };
            void bg.send({ type, payload }, sender()).then((r) => { reply = plain(r) ?? {}; });
            for (let i = 0; i < 5000 && !reply; i++) {
                for (const g of bg.context.__mlApprovals.list()) bg.context.__mlApprovals.resolve(g.key, true);
                await sleep(2);
            }
            assert.ok(reply, "the turn was answered");
            seqBase += reply.seqCount ?? 0; stepBase += reply.stepCount ?? 0;
            return reply;
        },
    };
}
const py = (code) => ({ name: "python_exec", args: { code } });
/** The first line of each render's result a page was handed, in order. */
const handed = (reply) => (reply.data?.tokenRenders ?? []).map((r) => r.result.split("\n")[0]);

// --- another origin on the same host is another site ------------------------------------------------------------

test("a page of another origin on the same host — another port, or another scheme — is handed nothing of the run", T, async () => {
    const s = session();
    assert.deepEqual(handed(await s.turn([py("CITED")], "first")), ["CITED"], "positive control: the run's own origin is handed it");
    for (const url of ["https://builder.example:8443/start", "http://builder.example/start"]) {
        s.load(url);
        for (const type of ["START_RUN", "RESUME_RUN"]) {
            const other = await s.turn([], CITE, { type });
            assert.ok(other.error, `${type} from ${url} is refused`);
            assert.ok(!JSON.stringify(other).includes("CITED"), `${type} from ${url} carries nothing of the run`);
        }
    }
    s.load(HOME);
    assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "control: back on the run's own origin, the answer is handed it");
});

// --- a mention is not a citation --------------------------------------------------------------------------------

test("an answer that only mentions a tool name — in code, bare, or in prose — is handed nothing of the earlier turn", T, async () => {
    const s = session();
    await s.turn([py("CITED")], "first");
    for (const answer of ["Write `![t](@tool:python_exec)` to cite it", "Use @tool:python_exec later.", "The python_exec output is gone."]) {
        assert.deepEqual(handed(await s.turn([], answer)), [], `mention only: ${answer}`);
    }
    assert.deepEqual(handed(await s.turn([], CITE)), ["CITED"], "control: a drawn citation on the same route is handed it");
});

// --- the name must be the tool's exact name ---------------------------------------------------------------------

test("a name in another case or with another spelling cites nothing: nothing is handed, and no reader resolves it", () => {
    const id = hexId(1), store = new TokenStore();
    store.note({ id, tool: "python_exec", kind: "code", out: "HELD" });
    store.noteRender({ id, tool: "python_exec", render: { type: "code", text: "HELD" }, result: "HELD" }, SITE);
    const steps = [{ step: 1, seq: 1, tool: "python_exec", token: id }];
    const calls = citedCalls(steps, 1);
    for (const ref of ["PYTHON_EXEC", "Python_Exec", "python_exec2", "python"]) {
        assert.deepEqual(earlierRenders(store, [`![t](@tool:${ref})`], [], () => true), [], `${ref} is handed nothing`);
        assert.deepEqual(citedNames(`![t](@tool:${ref})`, calls), [], `${ref} cites no name in a reader`);
        assert.equal(calls.resolve(ref), null, `${ref} resolves to no call`);
    }
    assert.deepEqual(earlierRenders(store, ["![t](@tool:python_exec)"], [], () => true).map((r) => r.result), ["HELD"], "control: the exact name is handed its call");
    assert.deepEqual(citedNames("![t](@tool:python_exec)", calls), [{ name: "python_exec", token: id }], "control: the exact name resolves in a reader");
});

// --- a call the store no longer holds -------------------------------------------------------------------------

test("an evicted call is handed to nobody, by its id or by its tool's name: never another call of the tool", () => {
    const store = new TokenStore();
    const call = (id, tool, out) => {
        store.note({ id, tool, kind: "code", out });
        store.noteRender({ id, tool, render: { type: "code", text: out }, result: out }, SITE);
    };
    const FIRST = hexId(1), SECOND = hexId(2);
    call(FIRST, "python_exec", "FIRST");
    call(SECOND, "python_exec", "SECOND");
    for (let i = 0; i < 199; i++) call(hexId(0x100 + i), "exec", `FILL-${i}`);
    assert.equal(store.renderOf(FIRST), null, "the oldest call was evicted");
    assert.deepEqual(earlierRenders(store, [`![t](@tool:${FIRST})`], [], () => true), [], "the evicted id is handed nothing");
    assert.deepEqual(earlierRenders(store, ["![t](@tool:python_exec)"], [], () => true).map((r) => r.result), ["SECOND"], "the name still means the tool's latest held call");

    call(hexId(0x300), "exec", "LATER-FILL");
    assert.equal(store.renderOf("python_exec"), null, "the name's call is gone too");
    for (const ref of ["python_exec", SECOND]) {
        assert.deepEqual(earlierRenders(store, [`![t](@tool:${ref})`], [], () => true), [], `${ref} is handed nothing once its call is evicted`);
    }
    assert.deepEqual(earlierRenders(store, ["![t](@tool:exec)"], [], () => true).map((r) => r.result), ["LATER-FILL"], "control: a tool whose latest call is held is still handed it");
});

test("a render noted for a value the store does not hold takes the tool's name and hands nothing, never the call it replaced", () => {
    const store = new TokenStore();
    const HELD = hexId(10), NOT_HELD = hexId(11);
    store.note({ id: HELD, tool: "python_exec", kind: "code", out: "HELD" });
    store.noteRender({ id: HELD, tool: "python_exec", render: { type: "code", text: "HELD" }, result: "HELD" }, SITE);
    store.noteRender({ id: NOT_HELD, tool: "python_exec", render: { type: "code", text: "NOT-HELD" }, result: "NOT-HELD" }, SITE);
    assert.deepEqual(earlierRenders(store, ["![t](@tool:python_exec)"], [], () => true), [], "the name now means the unheld call and hands nothing");
    assert.deepEqual(earlierRenders(store, [`![t](@tool:${HELD})`], [], () => true).map((r) => r.result), ["HELD"], "control: the held call is still handed by its own id");
});

// --- a call whose site is unknown --------------------------------------------------------------------------------

test("a call whose site is unknown — the tab moved while it ran — is handed to no site, by name or by id", () => {
    const store = new TokenStore();
    const ID = hexId(20);
    store.note({ id: ID, tool: "python_exec", kind: "code", out: "SPLIT" });
    store.noteRender({ id: ID, tool: "python_exec", render: { type: "code", text: "SPLIT" }, result: "SPLIT" }, undefined);
    for (const ref of ["python_exec", ID]) {
        for (const mayHave of [(site) => site === SITE, (site) => site === "https://friend.example", (site) => !!site]) {
            assert.deepEqual(earlierRenders(store, [`![t](@tool:${ref})`], [], mayHave), [], `${ref} is handed to nobody`);
        }
    }
});

test("a real call during which the tab moved to another site is handed to no page afterwards", T, async () => {
    const control = session();
    await control.turn([py("WHOLE")], "first");
    assert.deepEqual(handed(await control.turn([], "Again: ![t](@tool:python_exec)")), ["WHOLE"], "control: without the move, the call is handed to the site it ran for");

    const s = session();
    s.duringTool(() => s.load(FRIEND));
    await s.turn([py("SPLIT")], "first");
    s.duringTool(null);
    s.load(HOME);
    const back = await s.turn([], "Again: ![t](@tool:python_exec)");
    assert.deepEqual(handed(back), [], `back on the run's origin, the call that ran while the tab was elsewhere is handed to nobody: ${JSON.stringify(back.data?.tokenRenders)}`);
    s.load(FRIEND);
    for (const type of ["START_RUN", "RESUME_RUN"]) {
        const other = await s.turn([], "Again: ![t](@tool:python_exec)", { type });
        assert.ok(other.error, `${type} from the other site is refused`);
        assert.deepEqual(handed(other), [], `${type} hands nothing`);
        assert.equal(JSON.stringify(other.data ?? {}).includes("SPLIT"), false, `${type} hands nothing of the call`);
    }
});

// --- a failed call this turn does not stand in for the cited call -------------------------------------------------

test("a failed call of the cited tool this turn does not shadow the earlier call the answer cites", T, async () => {
    const s = session();
    await s.turn([py("CITED")], "first");
    const two = await s.turn([py("Error: boom")], CITE);
    assert.deepEqual(handed(two), ["CITED"], "the name still means the earlier tokened call");
});
