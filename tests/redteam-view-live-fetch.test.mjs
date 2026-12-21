// redteam-view-live-fetch.test.mjs — RED TEAM for the view copy of a live fetch_url JSON step and a live piped
// dereference of an exec pointer (fix/view-fetch-draw): a live fetch_url JSON step's view draws VERBATIM from the
// stored JSON body, and a live piped dereference of an exec pointer draws, COMPUTED, from the pointer's text. Both
// draws render their leaves, not a fallback.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { runOn } from "./isolated-harness.mjs";

const require = createRequire(import.meta.url);
const { closeSidebarWorlds, loadSidebarWorld } = require("./helpers.js");
const { agentStart, agentResult, openRun } = require("./sidebar-helpers.js");

after(closeSidebarWorlds);

const TPL = "({ data }) => <Text>{data.total}</Text>";
const DATA = "https://data.example/d.json";
const tick = () => new Promise((r) => setTimeout(r, 0));

function liveEvents(hash, evs, answer) {
    const steps = [...evs].sort((a, b) => (a.seq ?? a.step ?? 0) - (b.seq ?? b.step ?? 0));
    const last = Math.max(...steps.map((e) => e.seq ?? e.step ?? 1), steps.length);
    return [agentStart(hash, "task"), ...steps.map((e) => ({ ...e, save: false })), agentResult(hash, answer, last)];
}

async function liveSidebar(events) {
    const w = await loadSidebarWorld();
    for (const ev of events) await w.dispatch(ev);
    await w.flush();
    await openRun(w);
    for (let i = 0; i < 4; i++) await tick();
    const a = [...w.shadow.querySelectorAll(".answer-rendered")].at(-1);
    assert.ok(a, `the sidebar draws the answer: ${w.shadow.body.textContent.slice(-600)}`);
    return a;
}

test("RED TEAM (view fetch draw): a live fetch_url JSON step's view draws VERBATIM", { timeout: 60000 }, async () => {
    let fetchId = "";
    let compileEvent = null;
    const evs = [];
    const r = await runOn("userScripts", [
        (id) => `return await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${id}");`,
    ], {
        fetches: [{ url: DATA, token: true }],
        bodies: { [DATA]: JSON.stringify({ total: "Fetch value" }) },
        types: { [DATA]: "application/json" },
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "fetch_url" && ev.token && !fetchId) fetchId = ev.token;
            if (ev.views?.length) compileEvent = ev;
        },
    });
    assert.match(fetchId, /^[0-9a-f]{7}$/, "the live fetch step minted a pointer");
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    const answer = `![h](@tool:${fetchId} | view:${rec.view.slice(6)})`;
    const a = await liveSidebar(liveEvents(r.hash, evs, answer));
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn, `the view draws, not a fallback: ${a.innerHTML.slice(0, 800)}`);
    assert.deepEqual([...drawn.querySelectorAll(".view-v")].map((e) => e.textContent), ["Fetch value"]);
    assert.equal(drawn.querySelectorAll(".view-c").length, 0);
});

test("RED TEAM (view fetch draw): a live piped dereference of an exec pointer draws, COMPUTED", { timeout: 60000 }, async () => {
    let execId = "";
    let derefId = "";
    let compileEvent = null;
    const evs = [];
    const r = await runOn("userScripts", [
        { name: "exec", args: () => ({ js: "return { total: 'Refund approved' };", world: "isolated" }) },
        { name: "dereference", args: () => ({ token: `@tool:${execId}`, pipe: "head 1" }) },
        { name: "exec", args: () => ({ js: `return await ml.view.compile(${JSON.stringify(TPL)}, "@tool:${derefId}");`, world: "isolated" }) },
    ], {
        fetches: [],
        onStep: (_bg, ev) => {
            if (ev.pending || ev.kind !== "agent-step") return;
            evs.push(ev);
            if (ev.tool === "exec" && ev.token && !ev.views && !execId) execId = ev.token;
            if (ev.tool === "dereference" && ev.token && !derefId) derefId = ev.token;
            if (ev.views?.length) compileEvent = ev;
        },
    });
    assert.match(execId, /^[0-9a-f]{7}$/, "the exec step minted a pointer");
    assert.match(derefId, /^[0-9a-f]{7}$/, "the piped dereference minted its own pointer");
    assert.ok(compileEvent, `the compile step recorded a view: ${JSON.stringify(evs.map((e) => ({ tool: e.tool, views: e.views })))}`);
    const rec = compileEvent.views[0];
    assert.equal(rec.handle, `@tool:${derefId}`, "the view binds the dereference's pointer");
    const answer = `![h](@tool:${derefId} | view:${rec.view.slice(6)})`;
    const a = await liveSidebar(liveEvents(r.hash, evs, answer));
    const drawn = a.querySelector(".view-drawn");
    assert.ok(drawn, `the dereference view draws, not a fallback: ${a.innerHTML.slice(0, 800)}`);
    assert.deepEqual([...drawn.querySelectorAll(".view-c")].map((e) => e.textContent), ["Refund approved"]);
    assert.equal(drawn.querySelectorAll(".view-v").length, 0, "a piped dereference of an exec pointer is COMPUTED");
    assert.match(drawn.querySelector(".view-frame").textContent, /· dereference · step 2$/, "the frame names the dereference step");
});
