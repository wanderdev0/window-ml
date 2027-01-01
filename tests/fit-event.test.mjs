// fitEvent (src/session/fit-event.ts): a session event slimmed to a byte budget for the hub's wire, the one function
// both the live stream and session.backfill go through. Bytes are UTF-8 of the JSON; pictures go first, then the largest
// other fields, the text last; an approval card is whole or replaced by a stub that says it waits on the computer.
import { test } from "node:test";
import assert from "node:assert/strict";

const { fitEvent, jsonBytes, CARD_FIELDS } = await import("../src/session/fit-event.ts");

const base = (kind, over = {}) => ({ kind, id: "aaaa0001", ts: 5, save: true, session: { hash: "aaaa0001", turn: 0 }, ...over });
const img = (n) => `data:image/png;base64,${"A".repeat(n)}`;

// --- measured in bytes ---

test("jsonBytes is the UTF-8 length of the JSON, not its character count", () => {
    assert.equal(jsonBytes({ t: "é" }), Buffer.byteLength(JSON.stringify({ t: "é" }), "utf8"));
    assert.equal(jsonBytes({ t: "😀" }), 12);
});

test("an event that fits by characters but not by bytes is slimmed", () => {
    const ev = base("agent-say", { text: "hi", result: "é".repeat(600) });
    const chars = JSON.stringify(ev).length;
    assert.ok(jsonBytes(ev) > chars);
    const budget = chars + 10;
    const out = fitEvent(ev, budget);
    assert.ok(jsonBytes(out) <= budget, `${jsonBytes(out)} > ${budget}`);
    assert.deepEqual(out.omitted, ["result"]);
});

test("an event that fits is returned as it is, the same object, with no omitted", () => {
    const ev = base("agent-say", { text: "hi" });
    assert.equal(fitEvent(ev, 10_000), ev);
});

// --- pictures first, the text last ---

test("a say with a picture too large keeps its text and loses the picture", () => {
    const ev = base("agent-say", { text: "look at this", images: [img(50_000)] });
    const out = fitEvent(ev, 2_000);
    assert.equal(out.text, "look at this");
    assert.equal(out.images, undefined);
    assert.deepEqual(out.omitted, ["images"]);
    assert.equal(ev.images.length, 1, "the original is untouched");
});

test("pictures nested anywhere (a chat request's messages, a step's render) are dropped before any field", () => {
    const chat = base("chat", { streaming: false, config: {}, request: { model: "m", messages: [{ role: "user", content: "what is this", images: [img(40_000)] }] } });
    const out = fitEvent(chat, 2_000);
    assert.equal(out.request.messages[0].content, "what is this");
    assert.equal(out.request.messages[0].images, undefined, "a property that held only pictures is removed, as at the top");
    assert.deepEqual(out.omitted, ["images"]);
    const step = base("agent-step", { step: 2, seq: 2, tool: "look", thought: "checking", renderOut: { kind: "image", src: img(40_000) }, result: "ok" });
    const s = fitEvent(step, 2_000);
    assert.equal(s.thought, "checking");
    assert.equal(s.result, "ok");
    assert.equal(s.renderOut.src, undefined);
    assert.deepEqual(s.omitted, ["images"]);
});

test("with the pictures gone and still too large, the largest other fields go first and the text last", () => {
    const ev = base("agent-step", { step: 3, seq: 3, tool: "exec", thought: "t".repeat(800), result: "r".repeat(3_000), modelResult: "m".repeat(2_000), reasoning: "z".repeat(500) });
    const out = fitEvent(ev, 1_500);
    assert.ok(jsonBytes(out) <= 1_500);
    assert.deepEqual(out.omitted, ["result", "modelResult"], "the largest first, and only as many as it takes");
    assert.equal(out.thought, ev.thought, "the text is kept while anything else can go");
    const tight = fitEvent(ev, 700);
    assert.deepEqual(tight.omitted, ["result", "modelResult", "reasoning", "thought"], "the text goes only after everything else");
});

// --- an approval is answerable whole, or says it waits on the computer ---

test("a pending gate keeps every field its card needs, whatever else goes", () => {
    const gate = base("agent-step", { step: 4, seq: 4, pending: true, awaitingApproval: true, tool: "exec", arguments: { code: "document.title" }, askWhy: { kind: "policy", text: "why" }, result: "r".repeat(5_000), thought: "x".repeat(2_000) });
    const out = fitEvent(gate, 900);
    for (const k of ["seq", "step", "pending", "awaitingApproval", "tool", "arguments", "askWhy"]) assert.deepEqual(out[k], gate[k], k);
    assert.notEqual(out.omitted, "all");
});

test("a gate whose card alone is over the budget becomes the stub: no arguments, omitted all, still pending at its seq", () => {
    const gate = base("agent-step", { step: 4, seq: 4, pending: true, awaitingApproval: true, tool: "exec", arguments: { code: "x".repeat(5_000) } });
    const out = fitEvent(gate, 600);
    assert.equal(out.omitted, "all");
    assert.equal(out.arguments, undefined, "never a card with SOME of its arguments");
    assert.equal(out.awaitingApproval, undefined, "an app too old to know `omitted` must not read an answerable gate");
    assert.equal(out.approvalOnComputer, true);
    assert.equal(out.pending, true);
    assert.equal(out.seq, 4);
    assert.equal(out.tool, "exec");
});

test("fields kept for the card are never in omitted unless the whole payload went", () => {
    const gate = base("agent-step", { step: 4, seq: 4, pending: true, awaitingApproval: true, tool: "exec", arguments: { code: "a" }, result: "r".repeat(5_000) });
    for (let budget = 300; budget < 6_000; budget += 97) {
        const out = fitEvent(gate, budget);
        if (out === null || out.omitted === "all" || out.omitted === undefined) continue;
        for (const k of CARD_FIELDS) assert.ok(!out.omitted.includes(k), `${k} dropped at ${budget}`);
    }
});

test("a decision's card never loses a picture while its buttons stay: every card field holding one, in a gate and in a start ask, is whole or the stub", () => {
    const pic = img(50_000);
    const gates = ["arguments", "askWhy", "asks", "argIssues"].map((k) => base("agent-step", { step: 4, seq: 4, pending: true, awaitingApproval: true, tool: "exec", arguments: { code: "x" }, [k]: { shown: pic } }));
    const ask = base("agent-start-ask", { ask: { requestId: "r1", kind: "start", origin: "https://a.example", task: "read it", lines: [{ text: "l", icon: pic }], model: "m" } });
    for (const ev of [...gates, ask]) {
        for (const budget of [1_500, 10_000, 60_000]) {
            const out = fitEvent(ev, budget);
            if (out === null) continue;
            const answerable = out.awaitingApproval === true || (out.ask !== undefined && out.approvalOnComputer !== true);
            if (!answerable) { assert.ok(out.omitted === "all" || out.approvalOnComputer === true, `${ev.kind} at ${budget}: neither answerable nor on the computer`); continue; }
            for (const k of [...CARD_FIELDS, "ask"]) assert.deepEqual(out[k], ev[k], `${ev.kind} at ${budget}: ${k} answerable but changed`);
        }
    }
    const done = fitEvent(base("agent-step", { step: 5, seq: 5, tool: "look", arguments: { ref: pic }, result: "ok" }), 1_500);
    assert.deepEqual(done.omitted, ["images"], "a step that asks nothing still loses its pictures first");
    assert.equal(done.result, "ok");
});

test("a waiting step keeps its render's page words when it fits and when its pictures are dropped, and its arguments when the render goes", () => {
    const page = { kind: "button", name: "Search" };
    const gate = base("agent-step", { step: 4, seq: 4, pending: true, awaitingApproval: true, tool: "click", arguments: { selector: "#go" }, renderIn: { type: "action", verb: "Click", selector: "#go", page } });
    assert.deepEqual(fitEvent(gate, 4_000).renderIn.page, page);
    const pictured = fitEvent({ ...gate, renderOut: { type: "image", src: img(9_000) } }, 4_000);
    assert.deepEqual(pictured.omitted, ["images"], "the control: the picture-dropping path");
    assert.deepEqual(pictured.renderIn.page, page);
    const cut = fitEvent({ ...gate, renderIn: { ...gate.renderIn, note: "n".repeat(9_000) } }, 4_000);
    assert.deepEqual(cut.omitted, ["renderIn"]);
    assert.deepEqual(cut.arguments, gate.arguments);
    assert.equal(cut.awaitingApproval, true);
});

// --- every kind, never over ---

const KINDS = ["agent", "agent-cap", "agent-config", "agent-note", "agent-notice-say", "agent-person", "agent-result", "agent-say", "agent-say-seen", "agent-site", "agent-site-say", "agent-spend", "agent-start-ask", "agent-start-decided", "agent-step", "agent-stream", "agent-task-say", "agent-tasks", "agent-turn", "agent-wait", "chat", "chat-error", "chat-result", "chat-stream", "session-resumed"];

test("every event kind the contract defines, padded far past the budget in every field, comes out within it", () => {
    const BUDGET = 1_000;
    for (const kind of KINDS) {
        const huge = base(kind, { step: 1, seq: 1, tool: "exec", pending: true, awaitingApproval: true, text: "t".repeat(20_000), task: "k".repeat(20_000), result: "r".repeat(20_000), arguments: { a: "a".repeat(20_000) }, images: [img(20_000)], request: { messages: [{ content: "c".repeat(20_000) }] }, extra: { deep: "e".repeat(20_000) } });
        const out = fitEvent(huge, BUDGET);
        assert.notEqual(out, null, kind);
        assert.ok(jsonBytes(out) <= BUDGET, `${kind}: ${jsonBytes(out)}`);
        assert.equal(out.kind, kind);
        assert.equal(out.id, "aaaa0001");
        assert.deepEqual(out.session, huge.session);
    }
});

test("the same event and budget give the same answer every time, so a live copy and a backfilled copy agree", () => {
    const ev = base("agent-step", { step: 2, seq: 2, tool: "look", thought: "t", renderOut: { src: img(9_000) }, result: "r".repeat(4_000) });
    assert.deepEqual(fitEvent(ev, 1_200), fitEvent(structuredClone(ev), 1_200));
});

test("an event whose bare identity is over the budget cannot be fitted, and says so with null", () => {
    assert.equal(fitEvent(base("agent", { id: "x".repeat(5_000) }), 1_000), null);
});

// --- what every reader, old ones included, dereferences ---

test("a chat event's request is reduced to a skeleton of the same shape, never removed, in a slim copy and in the stub", () => {
    const chat = base("chat", { streaming: false, config: { c: "c".repeat(3_000) }, request: { model: "m", messages: [{ role: "user", content: "x".repeat(5_000) }] } });
    const slim = fitEvent(chat, 800);
    assert.equal(slim.request.model, "m");
    assert.deepEqual(slim.request.messages, []);
    const stub = fitEvent({ ...chat, arguments: { a: "y".repeat(2_000) } }, 650);
    assert.equal(stub.omitted, "all");
    assert.deepEqual(stub.request, { model: "m", messages: [] });
});

test("a site's start ask over the budget keeps its kind and the ask's shape, its site's words cut, and is answered on the computer", () => {
    const ask = { requestId: "r1", kind: "start", origin: "https://a.example", task: "t".repeat(5_000), instructions: "i".repeat(5_000), lines: [{ text: "l".repeat(3_000) }], model: "m", budget: 5, pageTurns: 3, since: 1, expiresMs: 60_000 };
    const out = fitEvent(base("agent-start-ask", { ask }), 1_000);
    assert.equal(out.kind, "agent-start-ask");
    assert.deepEqual(out.ask, { requestId: "r1", kind: "start", origin: "https://a.example", task: "", lines: [], model: "m", budget: 5, pageTurns: 3, since: 1, expiresMs: 60_000 });
    assert.equal(out.approvalOnComputer, true);
    assert.deepEqual(out.omitted, ["ask"]);
    const small = { requestId: "r2", kind: "start", origin: "https://a.example", task: "read it", lines: [], model: "m", budget: 5, pageTurns: 3, since: 1, expiresMs: 60_000 };
    const whole = fitEvent(base("agent-start-ask", { ask: small, extra: "e".repeat(5_000) }), 1_000);
    assert.deepEqual(whole.ask, small, "with room for its ask, the ask is whole and something else goes");
    assert.deepEqual(whole.omitted, ["extra"]);
    assert.equal(whole.approvalOnComputer, undefined, "whole, it is the ordinary event");
});

// --- the exact boundary, and the room HUB_EVENT_ROOM leaves, measured through a real seal ---

const { HUB_EVENT_ROOM, hubEventBudget } = await import("../src/session/fit-event.ts");

test("an event of exactly the budget is returned as it is: the bound is inclusive", () => {
    const ev = base("agent-say", { text: "é".repeat(500) });
    assert.equal(fitEvent(ev, jsonBytes(ev)), ev, "at the budget: whole, the same object");
    assert.notEqual(fitEvent(ev, jsonBytes(ev) - 1), ev, "one byte under: slimmed");
});

test("an event filled to exactly hubEventBudget(limit), sealed by SessionPublisher, is a frame within the limit: HUB_EVENT_ROOM is enough, measured", async () => {
    const { device } = await import("./fixtures/hub-harness.mjs");
    const { generateIdentity } = await import("../src/hub/keys.ts");
    const { ChannelKey } = await import("../src/hub/seal.ts");
    const { Role } = await import("../src/hub/wire.ts");
    const { FrameTooLarge } = await import("../src/hub/client.ts");
    const { SessionPublisher } = await import("../src/hub/runtime/session-publisher.ts");
    const LIMIT = 64 * 1024;
    const rt = await device(await generateIdentity(), Role.ROLE_RUNTIME, [], "laptop");
    const frames = [], drops = [];
    // The hub's own rule, as HubClient.publish applies it: over the limit is refused.
    const hub = { maxPayloadBytes: LIMIT, sender: () => ({ identity: rt.identity, chain: rt.chain }), publish: (_c, p) => { if (p.length > LIMIT) throw new FrameTooLarge(p.length, LIMIT); frames.push(p); } };
    const pub = new SessionPublisher(hub, await ChannelKey.generate(), rt.principal, Date.now, (h, r) => drops.push([h, r]));
    const event = base("agent-say", { text: "" });
    event.text = "é".repeat(Math.floor((hubEventBudget(LIMIT) - jsonBytes(event)) / 2));
    assert.ok(jsonBytes(event) <= hubEventBudget(LIMIT) && jsonBytes(event) > hubEventBudget(LIMIT) - 2, "the event is at the budget");
    await pub.publish("aaaa0001", { type: "event", v: 1, session: { runtime: "rt", hash: "aaaa0001" }, epoch: "w1.0", cursor: 1, event });
    assert.deepEqual(drops, [], "sent, not dropped");
    assert.equal(frames.length, 1);
    assert.ok(frames[0].length <= LIMIT, `${frames[0].length} of ${LIMIT}`);
    const overhead = frames[0].length - jsonBytes(event);
    assert.ok(overhead > 0 && overhead * 4 < HUB_EVENT_ROOM, `the seal and the stream message add ${overhead} bytes; the room is ${HUB_EVENT_ROOM}`);
});

// --- a step's nested asks cross the hub as they are: a site, and a field this build does not know ---

test("a step's asks keep their site and any field a newer runtime adds, whole, whatever else goes", () => {
    const ask = { id: "a0123456789abcdef01234567", kind: "sh", facts: { argv: ["ls"] }, state: "pending", raisedAt: 1, site: { line: 3, col: 14, endLine: 3, endCol: 38 }, futureField: { nested: [1, 2] } };
    const step = base("agent-step", { step: 4, seq: 4, pending: true, tool: "python_exec", arguments: { code: "x = 1" }, asks: [ask], result: "r".repeat(5_000) });
    assert.deepEqual(fitEvent(step, 1_000_000).asks, [ask], "under the budget the event is the same");
    const slim = fitEvent(step, 900);
    assert.deepEqual(slim.asks, [ask], "over it, the asks are card fields: whole or not at all");
});

// --- the picture on a background task's result ---

test("a task result's picture is the first thing dropped from an event too large: the text, the task and how it ended stay", () => {
    const ev = base("agent-task-say", { text: "[task t1 done after 5 s: Returned an image.]", task: "t1", status: "done", ms: 5_000, code: null, image: img(40_000) });
    const out = fitEvent(ev, 2_000);
    const { image: _image, ...rest } = ev;
    assert.deepEqual(out, { ...rest, omitted: ["images"] });
});
