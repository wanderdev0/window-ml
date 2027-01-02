// live-history-mask.test.mjs — what a request is sent of a live history when the registered secrets change: the check itself (sw-scrub.ts `historyCheck`), the send that runs it (sw-llm.ts), a worker chat's turns (sw-chat.ts), and the mark on a message the worker wrote (message-author.ts).

import { test } from "node:test";
import assert from "node:assert/strict";

const T = { timeout: 15000 };
const area = (store) => ({
    get: async (keys) => {
        const list = keys == null ? Object.keys(store) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return { ...(keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {}), ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])) };
    },
    set: async (o) => { Object.assign(store, structuredClone(o)); },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
const listeners = [], local = {}, area0 = area(local);
let broken = true;   // the first read of the store fails, as a browser's can
const sync = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m1", apiFormat: "openai" };
globalThis.chrome = {
    storage: { local: { ...area0, get: async (keys) => { if (broken) throw new Error("no storage"); return area0.get(keys); } }, session: area({}), sync: area(sync), onChanged: { addListener: (fn) => listeners.push(fn) } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};
const { forCurrent, forHistory, forPage, historyCheck, REQUEST_HELD, stepHeld, turnHeld, STEP_HELD, TURN_HELD } = await import("../src/sw/sw-scrub.ts");
const { _setRegistryForTest: register, registryStateNow, registryReady, SECRET_REGISTRY_KEY } = await import("../src/sw/sw-secret-registry.ts");
const { fetchLLM, streamAgentTurn } = await import("../src/sw/sw-llm.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");
const { authoredFrom, withoutAuthor } = await import("../src/agent/message-author.ts");
const chat = await import("../src/sw/sw-chat.ts");

const VALUE = "hunter2-db-secret", MARK = "[REDACTED:DB_PASSWORD]", SECRET = { name: "DB_PASSWORD", value: VALUE };
const OTHER = { name: "TOKEN_B", value: "other-secret-9911" };
const PIXEL = `data:image/png;base64,${VALUE}`;   // an image's bytes are never read, whatever they hold
/** One message of every kind, each holding the value. */
const history = () => [
    { role: "system", content: `S ${VALUE}` },
    { role: "user", content: `person ${VALUE}`, images: [PIXEL] },
    { role: "assistant", content: `said ${VALUE}`, reasoning: `thought ${VALUE}`, tool_calls: [{ id: "c1", name: "exec", arguments: { code: `x("${VALUE}")` } }] },
    { role: "tool", tool_call_id: "c1", content: `result ${VALUE}` },
    { role: "user", content: `task result ${VALUE}`, images: [PIXEL], by: "worker" },
];
/** The store as another tab's or a newer build's write leaves it, heard as the browser tells it. */
const store = (v) => { local[SECRET_REGISTRY_KEY] = v; for (const fn of listeners) fn({ [SECRET_REGISTRY_KEY]: { newValue: v } }, "local"); };
const BAD = { v: 99, unknown: OTHER.value };
const others = new Set();
/** Runs `f` with fetch answered by `answer(body, n)`, and gives every chat request's body, as text. */
async function wire(answer, f) {
    const sent = [], was = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if (String(url) !== sync.chatUrl) { others.add(String(url)); return new Response("", { status: 404 }); }   // a question about the model, asked once a process
        sent.push(init.body);
        return await answer(JSON.parse(init.body), sent.length);
    };
    try { await f(); } finally { globalThis.fetch = was; }
    return sent;
}
const ok = (message = { content: "done" }) => new Response(JSON.stringify({ choices: [{ message }] }), { headers: { "content-type": "application/json" } });
const limited = () => new Response("slow down", { status: 429, headers: { "retry-after": "0" } });

// --- the check: what one mask changes ---

test("a script reading its run's messages while the registry was never read is handed none of their text", () => {
    assert.equal(registryStateNow().ready, false, "control: not read");
    const got = JSON.stringify(forCurrent(history().map(({ images, ...m }) => m)));
    assert.ok(!got.includes(VALUE) && !/person|said|thought|result/.test(got), got);
    assert.match(got, /not read yet/);
});

test("a registry that was never read holds the send, for a history begun in that state too", async () => {
    await assert.rejects(registryReady());
    const cold = registryStateNow();
    assert.deepEqual([cold.ready, cold.bad], [false, null], "control: not read, and nothing unreadable was stored");
    assert.throws(() => historyCheck(cold)(history()), { message: REQUEST_HELD });
    // Nothing stored needs a repair, so the person is told that trying again reads the list again.
    assert.equal(stepHeld(), "The run stopped before its next step: the registered secrets could not be read to check what it would send. Press Retry to read them again.");
    assert.equal(turnHeld(), "This turn stopped: the registered secrets could not be read to check what it would send. Try sending your message again.");
    broken = false;
    await registryReady();
    assert.equal(historyCheck(registryStateNow())(history()), false, "read: nothing is registered, and the send goes");
});

test("a changed registry masks every message but the person's turn: content, reasoning, call arguments; images are as they were", () => {
    register([]);
    const check = historyCheck(registryStateNow()), messages = history(), before = structuredClone(messages), objects = [...messages];
    register([SECRET]);
    assert.equal(check(messages), true);
    assert.deepEqual(messages[1], before[1], "the person's turn");
    assert.equal(messages[1], objects[1], "not even copied");
    for (const i of [0, 2, 3, 4]) assert.ok(!JSON.stringify({ ...messages[i], images: undefined }).includes(VALUE), `message ${i}`);
    assert.equal(messages[2].reasoning, `thought ${MARK}`);
    assert.deepEqual(messages[2].tool_calls, [{ id: "c1", name: "exec", arguments: { code: `x("${MARK}")` } }]);
    assert.deepEqual(messages[4], { role: "user", content: `task result ${MARK}`, images: [PIXEL], by: "worker" });
    assert.deepEqual(objects, before, "the messages it was given are replaced, not edited");
});

test("call arguments given as JSON text are masked and still parse", () => {
    register([]);
    const check = historyCheck(registryStateNow());
    const messages = [{ role: "assistant", content: "", tool_calls: [{ id: "c", name: "exec", arguments: JSON.stringify({ code: `a\n${VALUE}` }) }] }];
    register([SECRET]);
    check(messages);
    assert.deepEqual(JSON.parse(messages[0].tool_calls[0].arguments), { code: `a\n${MARK}` });
});

test("the same list changes nothing, a list not known masks at once, and each change is told once with its count", () => {
    register([SECRET]);
    const told = [], same = historyCheck(registryStateNow(), { masked: (n) => told.push(n) }), messages = history(), before = structuredClone(messages);
    assert.equal(same(messages), false);
    assert.deepEqual(messages, before);
    assert.deepEqual(told, []);
    const unknown = historyCheck(null, { masked: (n) => told.push(n) });
    assert.equal(unknown(messages), true);
    assert.equal(unknown(messages), false, "the second time the list is the same");
    assert.deepEqual(told, [4]);
    register([SECRET, OTHER]);
    assert.equal(unknown(messages), false);
    assert.deepEqual(told, [4], "a change that alters no message is not told");
    // Checked once under a list, the history is not read again under the same one.
    const sealed = messages.map((m) => new Proxy(m, { get() { throw new Error("read again"); } }));
    assert.equal(unknown(sealed), false);
});

test("a value registered before the first send stays masked in a second form of the same request", T, async () => {
    register([]);
    sync.chatUrl = "http://host-early/api/chat/completions";
    try {
        const messages = history(), real = historyCheck(registryStateNow());
        let asked = 0;
        // Registered after the request was built and before its first send: only that send's check changes anything.
        const check = Object.assign((m) => { if (!asked++) register([SECRET]); return real(m); }, { onHeld: real.onHeld });
        const sent = await wire((b) => b.stream_options || b.stream_metrics
            ? new Response("stream_options is not supported", { status: 400 })
            : new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "done" } }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }),
        () => streamAgentTurn({ messages }, () => {}, undefined, check));
        assert.ok(sent.length >= 2);
        for (const body of sent) assert.ok(!JSON.stringify(JSON.parse(body).messages[3]).includes(VALUE));
    } finally { sync.chatUrl = "http://host/api/chat/completions"; }
});

test("two registrations between two sends are both masked, and removing one restores nothing", () => {
    register([]);
    const check = historyCheck(registryStateNow()), messages = [{ role: "tool", tool_call_id: "c", content: `${VALUE} ${OTHER.value}` }];
    register([SECRET]);
    register([SECRET, OTHER]);
    check(messages);
    assert.equal(messages[0].content, `${MARK} [REDACTED:TOKEN_B]`);
    register([]);
    assert.equal(check(messages), false);
    assert.equal(messages[0].content, `${MARK} [REDACTED:TOKEN_B]`);
});

// --- the send: nothing between the check and the fetch ---

for (const apiFormat of ["openai", "ollama"]) test(`a value registered while a rate limit is waited out is masked in the retry (${apiFormat})`, T, async () => {
    sync.apiFormat = apiFormat;
    try {
        register([]);
        const messages = history(), check = historyCheck(registryStateNow());
        const sent = await wire((_b, n) => { if (n === 1) { register([SECRET]); return limited(); } return apiFormat === "ollama" ? new Response(JSON.stringify({ message: { content: "done" } })) : ok(); },
            () => fetchLLM({ messages, raw: true }, undefined, check));
        assert.equal(sent.length, 2);
        const [first, second] = sent.map((s) => JSON.parse(s));
        assert.ok(JSON.stringify(first.messages[3]).includes(VALUE), "the first request was made before the registration");
        assert.deepEqual(second.messages[1], first.messages[1], "the person's turn and its image");
        for (const i of [0, 2, 3]) assert.ok(!JSON.stringify(second.messages[i]).includes(VALUE), `message ${i}`);
        assert.ok(JSON.stringify(second.messages[4]).includes(`task result ${MARK}`));
        assert.deepEqual({ ...second, messages: 0 }, { ...first, messages: 0 }, "nothing else of the request changed");
        assert.ok(!sent.join("").includes('"by"'), "the worker's mark is in no request");
    } finally { sync.apiFormat = "openai"; }
});

test("the thinking put back for a server that asks for it is the masked one", T, async () => {
    register([]);
    const messages = history(), check = historyCheck(registryStateNow());
    const sent = await wire((_b, n) => {
        if (n === 1) return new Response("reasoning_content must be passed back", { status: 400 });
        if (n === 2) { register([SECRET]); return limited(); }
        return ok();
    }, () => fetchLLM({ messages, raw: true }, undefined, check));
    assert.equal(JSON.parse(sent[1]).messages[2].reasoning_content, `thought ${VALUE}`);
    assert.equal(JSON.parse(sent[2]).messages[2].reasoning_content, `thought ${MARK}`);
});

test("a streamed step whose first form the server refuses sends the masked history in the second", T, async () => {
    register([]);
    sync.chatUrl = "http://host-live/api/chat/completions";
    try {
        const messages = history(), check = historyCheck(registryStateNow());
        const sent = await wire((b) => {
            if (b.stream_options || b.stream_metrics) { register([SECRET]); return new Response("stream_options is not supported", { status: 400 }); }
            return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "done" } }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
        }, () => streamAgentTurn({ messages }, () => {}, undefined, check));
        assert.ok(sent.length >= 2);
        assert.ok(!JSON.stringify(JSON.parse(sent.at(-1)).messages[3]).includes(VALUE));
    } finally { sync.chatUrl = "http://host/api/chat/completions"; }
});

test("with no change of the registry a request and its retry are the same bytes, with the check and without one", T, async () => {
    register([SECRET]);
    const run = (check) => wire((_b, n) => (n === 1 ? limited() : ok()), () => fetchLLM({ messages: history(), raw: true, hint: { use: "agent" } }, undefined, check));
    const strip = (s) => s.replace(/"request":"[^"]*"/g, "");   // each call's own id
    const checked = await run(historyCheck(registryStateNow())), plain = await run();
    assert.equal(checked[0], checked[1]);
    assert.equal(plain[0], plain[1]);
    assert.equal(strip(checked[0]), strip(plain[0]));
});

test("no field of a payload is read as a check", T, async () => {
    register([SECRET]);
    let called = 0;
    const sent = await wire(() => ok(), () => fetchLLM({ messages: history(), raw: true, check: () => { called++; return true; } }));
    assert.equal(called, 0);
    assert.ok(sent[0].includes(`result ${VALUE}`), "a call with no check goes as it was given");
});

// --- a registry that cannot be read ---

test("a registry that became unreadable holds the send, again and again, and leaves the history alone; read again, the send is masked", () => {
    store([]);
    let held = 0;
    const check = historyCheck(registryStateNow(), { held: () => `held ${++held}` }), messages = history(), before = structuredClone(messages);
    store(BAD);
    assert.deepEqual([stepHeld(), turnHeld()], [STEP_HELD, TURN_HELD], "a stored list that cannot be read is the person's to repair");
    assert.throws(() => check(messages), { message: "held 1" });
    assert.throws(() => check(messages), { message: "held 2" });
    assert.throws(() => historyCheck(null)(messages), { message: REQUEST_HELD }, "a history of unknown standing is held too");
    assert.deepEqual(messages, before);
    store([SECRET]);
    assert.equal(check(messages), true);
    assert.equal(messages[3].content, `result ${MARK}`);
});

test("a registry already unreadable when the history was last masked holds nothing, read again or not; other unreadable content does", async () => {
    store([SECRET]);
    store(BAD);
    const messages = history(), check = historyCheck(registryStateNow());
    await assert.rejects(registryReady());   // a crossing reads the store again and finds the same content
    assert.equal(check(messages), false);
    store({ v: 100 });
    assert.throws(() => check(messages), { message: REQUEST_HELD });
    store([]);
});

test("while the registry cannot be read a page is told that a held request was not sent, by that sentence alone; any other error stays closed", async () => {
    store(BAD);
    assert.deepEqual(await forPage({ error: REQUEST_HELD, detail: "x" }), { error: REQUEST_HELD });
    for (const error of [`${REQUEST_HELD} `, `${REQUEST_HELD} ${OTHER.value}`, `a ${REQUEST_HELD}`, OTHER.value, [REQUEST_HELD], { REQUEST_HELD }, null]) assert.deepEqual(await forPage({ error }), { error: "The request failed." });
    // The error a held send throws, with a cause that holds a value: its message is the sentence and nothing of the cause; the object itself stays closed.
    const thrown = new Error(REQUEST_HELD, { cause: new Error(OTHER.value) });
    assert.deepEqual(await forPage({ error: thrown.message }), { error: REQUEST_HELD });
    assert.deepEqual(await forPage({ error: thrown }), { error: "The request failed." });
    store([]);
});

test("entries that can still be read beside one that cannot do not let a changed store through", () => {
    store([]);
    const check = historyCheck(registryStateNow());
    store([SECRET, { name: 7 }]);
    assert.throws(() => check(history()), { message: REQUEST_HELD });
    store([]);
});

test("a retry's wait ends when the registry becomes one that holds the request: nothing more is sent and no value is in the error", T, async () => {
    store([]);
    const check = historyCheck(registryStateNow()), t0 = Date.now();
    let error;
    const sent = await wire(() => { setTimeout(() => store(BAD), 20); return new Response("", { status: 429, headers: { "retry-after": "20" } }); },
        () => fetchLLM({ messages: history(), raw: true }, undefined, check).catch((e) => { error = e; }));
    assert.equal(sent.length, 1);
    assert.equal(error?.message, REQUEST_HELD);
    assert.ok(Date.now() - t0 < 5000, "the 20 s wait was cut short");
    store([]);
});

test("a change that can be read does not end a retry's wait early", T, async () => {
    store([]);
    const check = historyCheck(registryStateNow()), at = [];
    await wire((_b, n) => { at.push(Date.now()); if (n === 1) { setTimeout(() => store([SECRET]), 20); return new Response("", { status: 429, headers: { "retry-after": "0.6" } }); } return ok(); },
        () => fetchLLM({ messages: history(), raw: true }, undefined, check));
    assert.ok(at[1] - at[0] >= 600);
    store([]);
});

test("a call's id and name are masked in characters and lengths a server takes, and a call still pairs with its result", () => {
    register([]);
    const check = historyCheck(registryStateNow());
    const long = (tail) => `call-${VALUE}-${"x".repeat(15)}${tail}`;   // within 40 as it is, past it once masked
    const ids = [`id-${VALUE}`, long("1"), long("2"), `${"y".repeat(60)}${VALUE}`];
    const names = [`t_${VALUE}`, `${"n".repeat(64 - VALUE.length)}${VALUE}`, "plain", "plain"];
    assert.ok(ids[1].length <= 40 && names[1].length === 64, "control: both within their limit before");
    const messages = [
        { role: "assistant", content: "", tool_calls: ids.map((id, i) => ({ id, name: names[i], arguments: {} })) },
        ...ids.map((id) => ({ role: "tool", tool_call_id: id, content: "ok" })),
    ];
    register([SECRET]);
    assert.equal(check(messages), true);
    const calls = messages[0].tool_calls, out = calls.map((c) => c.id);
    assert.deepEqual(messages.slice(1).map((m) => m.tool_call_id), out, "each call pairs with its result");
    assert.equal(new Set(out).size, ids.length, "no two became one");
    assert.equal(out[0], "id-REDACTED_DB_PASSWORD");
    assert.equal(calls[0].name, "t_REDACTED_DB_PASSWORD");
    for (const [i, c] of calls.entries()) {
        assert.match(c.id + c.name, /^[A-Za-z0-9_-]+$/);
        assert.ok(c.id.length <= Math.max(40, ids[i].length) && c.name.length <= 64, `${c.id} ${c.name}`);
        assert.ok(!(c.id + c.name).includes(VALUE));
    }
    register([]);
});

/** One call's id as the mask leaves it, with `value` registered under the one name. */
const maskedId = (id, value) => {
    register([]);
    const check = historyCheck(registryStateNow()), messages = [{ role: "assistant", content: "", tool_calls: [{ id, name: "plain", arguments: {} }] }];
    register([{ name: SECRET.name, value }]);
    check(messages);
    register([]);
    return messages[0].tool_calls[0].id;
};

test("an id that was already longer than the limit is cut to its own length, not to the limit", () => {
    const id = `${"y".repeat(60)}${VALUE}`, out = maskedId(id, VALUE);
    assert.equal(out.length, id.length);
    assert.ok(out.startsWith("y".repeat(60)), out);
    assert.equal(maskedId(`a-${VALUE}`, VALUE), "a-REDACTED_DB_PASSWORD", "one within the limit once masked is whole");
});

test("the tag of a cut id comes from the masked text: two values of one name give the same id, so it says nothing of the value", () => {
    const other = "X".repeat(VALUE.length), id = (v) => `call-${v}-${"x".repeat(16)}`;
    const one = maskedId(id(VALUE), VALUE), two = maskedId(id(other), other);
    assert.match(one, /_[0-9a-f]{8}$/, "control: it was cut");
    assert.equal(one, two);
    assert.notEqual(maskedId(`${id(VALUE).slice(0, -1)}y`, VALUE), one, "control: another id has another tag");
});

test("call arguments are masked as decoded text, and a field in them named like a call's id or name is no identifier", () => {
    register([]);
    const check = historyCheck(registryStateNow());
    const escaped = `{"q":"\\u0068${VALUE.slice(1)}"}`;
    assert.equal(JSON.parse(escaped).q, VALUE, "control: the value, spelled with an escape");
    const messages = [{ role: "assistant", content: "", tool_calls: [
        { id: "c1", name: "plain", arguments: escaped },
        { id: "c2", name: "plain", arguments: { id: VALUE, name: `n ${VALUE}`, tool_call_id: [VALUE] } },
    ] }];
    register([SECRET]);
    check(messages);
    assert.deepEqual(messages[0].tool_calls.map((c) => c.arguments), [JSON.stringify({ q: MARK }), { id: MARK, name: `n ${MARK}`, tool_call_id: [MARK] }]);
    register([]);
});

test("a call stored in the older wire shape is masked in its name and its JSON-text arguments", () => {
    register([]);
    const check = historyCheck(registryStateNow());
    const messages = [{ role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: `t_${VALUE}`, arguments: JSON.stringify({ q: VALUE }) } }] }];
    register([SECRET]);
    check(messages);
    assert.deepEqual(messages[0].tool_calls[0], { id: "c1", type: "function", function: { name: "t_REDACTED_DB_PASSWORD", arguments: JSON.stringify({ q: MARK }) } });
    register([]);
});

test("a message's field names are masked like its other strings, at every depth, and of two that mask to one the later stays", () => {
    register([]);
    const check = historyCheck(registryStateNow());
    const messages = [
        { role: "assistant", content: "x", [`key_${VALUE}`]: `val ${VALUE}`, meta: { [`in_${VALUE}`]: [{ [VALUE]: 1 }] } },
        { role: "tool", tool_call_id: "c1", content: "plain", [`only_the_name_${VALUE}`]: 1 },
        { role: "tool", tool_call_id: "c2", content: "plain", [VALUE]: "first", [MARK]: "second", nested: { [VALUE]: "first", [MARK]: "second" } },
    ];
    register([SECRET]);
    assert.equal(check(messages), true);
    assert.deepEqual(messages, [
        { role: "assistant", content: "x", [`key_${MARK}`]: `val ${MARK}`, meta: { [`in_${MARK}`]: [{ [MARK]: 1 }] } },
        { role: "tool", tool_call_id: "c1", content: "plain", [`only_the_name_${MARK}`]: 1 },
        { role: "tool", tool_call_id: "c2", content: "plain", [MARK]: "second", nested: { [MARK]: "second" } },
    ]);
    register([]);
});

test("a field whose name holds a value never takes the place of a field the code reads: a masked name always holds the marker", () => {
    register([]);
    const check = historyCheck(registryStateNow());
    const messages = [{ role: "assistant", content: "said", [`${VALUE}content`]: "a", [`ro${VALUE}le`]: "b", tool_calls: [{ id: "c1", name: "exec", arguments: "{}", [`name${VALUE}`]: "c" }] }];
    register([SECRET]);
    check(messages);
    assert.deepEqual(messages, [{ role: "assistant", content: "said", [`${MARK}content`]: "a", [`ro${MARK}le`]: "b", tool_calls: [{ id: "c1", name: "exec", arguments: "{}", [`name${MARK}`]: "c" }] }]);
    register([]);
});

test("a field name the code reads, a message's or a call's, is never renamed, also when it is a registered value", () => {
    const names = ["content", "images", "tool_calls", "tool_call_id", "reasoning", "sources", "arguments"];
    const call = { role: "assistant", content: "said", reasoning: "thought", sources: [{ url: "u" }], tool_calls: [{ id: "c1", name: "exec", arguments: { code: "1" } }] };
    const result = { role: "tool", tool_call_id: "c1", content: "result" }, shown = { role: "user", content: "picture", images: [PIXEL], by: "worker" };
    for (const value of names) {
        register([]);
        const check = historyCheck(registryStateNow()), messages = [{ role: "assistant", content: `it is ${value}` }, call, result, shown].map((m) => structuredClone(m));
        register([{ name: "WORD", value }]);
        assert.equal(check(messages), true);
        assert.equal(messages[0].content, "it is [REDACTED:WORD]", `control: "${value}" is masked as text`);
        assert.deepEqual(messages.slice(1), [call, result, shown], value);
    }
    register([]);
});

test("every wait hears one change, also when the first stops hearing as it is told", () => {
    store([]);
    const heard = [], check = historyCheck(registryStateNow());
    const first = check.onHeld(() => { heard.push("first"); first(); });
    const second = check.onHeld(() => { heard.push("second"); second(); });
    store(BAD);
    assert.deepEqual(heard, ["first", "second"]);
    store([]);
});

test("a wait that ended hears of no later change", () => {
    store([]);
    let heard = 0;
    const stop = historyCheck(registryStateNow()).onHeld(() => heard++);
    store(BAD);
    assert.equal(heard, 1, "control: heard while it waits");
    store([]);
    stop();
    store(BAD);
    assert.equal(heard, 1);
    store([]);
});

// --- a worker chat: copies, and the event holds what is sent ---

test("a chat's turns after a registration send masked replies, the stored chat stays as it was, and each event holds what was sent", T, async () => {
    register([]);
    const events = [], requests = [], stored = new Map();
    chat.configureBackgroundChats({
        emit: (e) => events.push(e), now: () => 1000,
        call: async (req, _signal, check) => { check(req.messages); requests.push(structuredClone(req.messages)); return { content: `answer ${VALUE}`, model: "m1" }; },
        load: async (hash) => stored.get(hash) ?? null, save: async (hash, s) => { stored.set(hash, structuredClone(s)); },
        images: async () => ({ route: "model" }), read: async () => "",
        scrub: async () => ({ text: (s) => s, again: (s) => s, prior: (s) => s, deep: (v) => v, note: () => "", sentAsIs: () => [], cutsOf: () => [] }),
        masking: { now: registryStateNow, since: (under) => historyCheck(under, { held: turnHeld }) },
    });
    const settled = async (n) => { for (let i = 0; i < 400 && events.filter((e) => e.kind === "chat-result").length < n; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(events.filter((e) => e.kind === "chat-result").length, n); };
    const hash = await chat.startBackgroundChat({ text: `mine ${VALUE}` });
    await settled(1);
    await chat.sendBackgroundChat(hash, "two");
    await settled(2);
    assert.equal(requests[1][1].content, `answer ${VALUE}`, "nothing is registered yet: as stored");
    register([SECRET]);
    for (const n of [3, 4]) {   // the second turn after the change as well: the stored replies are still as they were
        await chat.sendBackgroundChat(hash, "again");
        await settled(n);
        const sent = requests[n - 1];
        assert.equal(sent[0].content, `mine ${VALUE}`, "the person's turn");
        assert.ok(sent.filter((m) => m.role === "assistant").every((m) => m.content === `answer ${MARK}`), `turn ${n}`);
        assert.deepEqual(events.filter((e) => e.kind === "chat")[n - 1].request.messages, sent);
    }
    assert.ok(stored.get(hash).messages.filter((m) => m.role === "assistant").every((m) => m.content === `answer ${VALUE}`), "the stored chat is not rewritten");
    // A registry that cannot be read holds the turn, and the person reads what to repair; read again, the next turn is masked.
    store(BAD);
    await chat.sendBackgroundChat(hash, "held");
    for (let i = 0; i < 400 && !events.some((e) => e.kind === "chat-error"); i++) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(events.filter((e) => e.kind === "chat-error").map((e) => e.error), [TURN_HELD]);
    assert.equal(requests.length, 4, "nothing was sent");
    assert.equal(events.filter((e) => e.kind === "chat").at(-1).request.messages.at(-1).content, "held", "the message stays in the transcript, to send again");
    store([SECRET]);
    await chat.sendBackgroundChat(hash, "after");
    await settled(5);
    assert.ok(requests[4].filter((m) => m.role === "assistant").every((m) => m.content === `answer ${MARK}`));
    chat.forgetBackgroundChat(hash);
    store([]);
});

test("a chat begun after a registration sends its replies as they are while the list does not change", T, async () => {
    register([SECRET]);
    const events = [], requests = [];
    chat.configureBackgroundChats({
        emit: (e) => events.push(e), now: () => 1000,
        call: async (req, _signal, check) => { check(req.messages); requests.push(structuredClone(req.messages)); return { content: `answer ${VALUE}`, model: "m1" }; },
        load: async () => null, save: async () => {}, images: async () => ({ route: "model" }), read: async () => "",
        scrub: async () => ({ text: (s) => s, again: (s) => s, prior: (s) => s, deep: (v) => v, note: () => "", sentAsIs: () => [], cutsOf: () => [] }),
        masking: { now: registryStateNow, since: (under) => historyCheck(under, { held: turnHeld }) },
    });
    const settled = async (n) => { for (let i = 0; i < 400 && events.filter((e) => e.kind === "chat-result").length < n; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(events.filter((e) => e.kind === "chat-result").length, n); };
    const hash = await chat.startBackgroundChat({ text: "one" });
    await settled(1);
    await chat.sendBackgroundChat(hash, "two");
    await settled(2);
    assert.equal(requests[1][1].content, `answer ${VALUE}`, "the list is the one the chat began under");
    register([SECRET, OTHER]);
    await chat.sendBackgroundChat(hash, "three");
    await settled(3);
    assert.ok(requests[2].filter((m) => m.role === "assistant").every((m) => m.content === `answer ${MARK}`), "control: a changed list masks them");
    chat.forgetBackgroundChat(hash);
    store([]);
});

test("a chat's system text is masked like its history, from the first request on", T, async () => {
    register([SECRET]);
    const events = [], requests = [];
    chat.configureBackgroundChats({
        emit: (e) => events.push(e), now: () => 1000,
        call: async (req, _signal, check) => { check(req.messages); requests.push(structuredClone(req.messages)); return { content: "fine", model: "m1" }; },
        load: async () => null, save: async () => {}, images: async () => ({ route: "model" }), read: async () => "",
        scrub: async () => ({ text: (s) => s, again: (s) => s, prior: (s) => s, deep: (v) => v, note: () => "", sentAsIs: () => [], cutsOf: () => [] }),
        masking: { now: registryStateNow, since: (under) => historyCheck(under, { held: turnHeld }) },
    });
    const settled = async (n) => { for (let i = 0; i < 400 && events.filter((e) => e.kind === "chat-result").length < n; i++) await new Promise((r) => setTimeout(r, 5)); assert.equal(events.filter((e) => e.kind === "chat-result").length, n); };
    const hash = await chat.startBackgroundChat({ text: `mine ${VALUE}`, system: `rules ${VALUE}` });
    await settled(1);
    await chat.sendBackgroundChat(hash, "two");
    await settled(2);
    for (const [i, sent] of requests.entries()) {
        assert.deepEqual(sent.slice(0, 2).map((m) => [m.role, m.content]), [["system", `rules ${MARK}`], ["user", `mine ${VALUE}`]], `request ${i + 1}; the person's turn is as its own scrub left it`);
        assert.deepEqual(events.filter((e) => e.kind === "chat")[i].request.messages, sent);
    }
    chat.forgetBackgroundChat(hash);
    store([]);
});

// --- the mark on what the worker wrote ---

test("a history stored before the mark existed keeps its user-role messages and has the rest masked", () => {
    register([SECRET]);
    const messages = history().map(withoutAuthor), before = structuredClone(messages);
    historyCheck(null)(messages);
    assert.deepEqual([messages[1], messages[4]], [before[1], before[4]]);
    for (const i of [0, 2, 3]) assert.ok(!JSON.stringify(messages[i]).includes(VALUE), `message ${i}`);
});

test("a task's result, a notice and a tool's images carry the mark; what a person sends, at the start or on the way, does not", async () => {
    const { runBackgroundAgent } = await import("../src/agent/agent-host.ts");
    let step = 0, seen;
    const inbox = [{ text: "task done", task: "t1" }, { text: "two writes were lost", notice: "files" }, { text: "typed on the way", origin: { surface: "hud" } }, "a plain line"];
    await runBackgroundAgent({ task: "typed first", systemPrompt: "SYS", tools: [{ name: "look", capabilities: ["vision"] }] }, {
        callModel: async (messages) => { seen = structuredClone(messages); return step++ ? { content: "done", tool_calls: [] } : { content: "", tool_calls: [{ id: "c1", name: "look", arguments: {} }] }; },
        delegateTool: async () => ({ result: "captured", image: "data:image/png;base64,iVBORw0KGgoAAAAN", imageLabel: "viewport" }),
        approve: async () => true,
        drainInbox: () => inbox.splice(0),
    });
    const users = seen.filter((m) => m.role === "user");
    assert.deepEqual(users.map((m) => [m.by ?? null, m.images ? "[image]" : m.content]),
        [[null, "typed first"], ["worker", "task done"], ["worker", "two writes were lost"], [null, "typed on the way"], [null, "a plain line"], ["worker", "[image]"]]);
});

test("a task's result and a notice are masked as they join the history; what a person or a page sent is left as it is", () => {
    register([SECRET]);
    const [task, notice, typed, bare] = [{ text: `got ${VALUE}`, task: "t1", value: "v1" }, { text: `lost ${VALUE}`, notice: "files" }, { text: `typed ${VALUE}`, origin: { surface: "hud" } }, { text: `said ${VALUE}` }];
    assert.deepEqual([task, notice].map(forHistory), [{ text: `got ${MARK}`, task: "t1", value: "v1" }, { text: `lost ${MARK}`, notice: "files" }]);
    assert.equal(forHistory(typed), typed);
    assert.equal(forHistory(bare), bare);
    store([]);
});

test("the mark a sender supplies decides nothing: a turn the worker holds as sent stays that turn, any other message has only the worker's mark", () => {
    const held = [{ role: "user", content: "mine" }, { role: "user", content: "a notice", by: "worker" }];
    assert.deepEqual(authoredFrom([
        { role: "user", content: "mine", by: "worker" }, { role: "user", content: "mine", by: "person" },
        { role: "user", content: "a notice", by: "person" }, { role: "user", content: "new" }, { role: "assistant", content: "said", by: "person" },
    ], held), [
        { role: "user", content: "mine" }, { role: "user", content: "mine" },
        { role: "user", content: "a notice", by: "worker" }, { role: "user", content: "new", by: "worker" }, { role: "assistant", content: "said" },
    ]);
});

test("the mark is in no snapshot a script reads and in no message given to a page", () => {
    const messages = history();
    const snap = snapshotCurrent({ run: { id: "r" }, messages, recorded: [], now: 1 });
    assert.ok(snap.messages.every((m) => !("by" in m)));
    assert.deepEqual(withoutAuthor(messages[4]), { role: "user", content: `task result ${VALUE}`, images: [PIXEL] });
    assert.equal(messages[4].by, "worker", "the run's own copy keeps it");
});

test("control: what the sends above asked besides chat requests were questions about the model", () => {
    for (const url of others) assert.match(url, /\/api\/(models|show|ps|info|v1\/models)|\/tokenize$/);
});

// --- a page is shown a bare marker, whichever mask wrote it ---

test("an error bound for a page shows every marker bare: one an earlier mask wrote, one a cut left short, and one of its own", async () => {
    const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
    _setRegistryForTest([{ name: "DB_PASS", value: "hunter2-correct-horse" }]);
    try {
        const said = async (error) => (await forPage({ error })).error;
        assert.equal(await said('the policy "reads [REDACTED:DB_PASS]" refuses it'), 'the policy "reads [REDACTED]" refuses it');
        assert.equal(await said("[REDACTED:DB_PASS] and hunter2-correct-horse"), "[REDACTED] and [REDACTED]");
        assert.equal(await said('the policy "nnn [REDACTED:DB_P…" refuses it'), 'the policy "nnn [REDACTED]…" refuses it');
        assert.deepEqual(await forPage({ data: "[REDACTED:DB_PASS]" }), { data: "[REDACTED:DB_PASS]" }, "an answer that is no error is left as it is");
        const { forRunError } = await import("../src/sw/sw-scrub.ts");
        assert.deepEqual(await forRunError({ error: "[REDACTED:DB_PASS] and hunter2-correct-horse" }), { error: "[REDACTED:DB_PASS] and [REDACTED]" }, "control: an error for the run's own cell keeps the name a mask wrote, and holds no value");
        const { forCodeError } = await import("../src/sw/sw-scrub.ts");
        const at = async (code) => (await forCodeError({ error: "[REDACTED:DB_PASS]" }, code)).error;
        assert.deepEqual([await at("Denied"), await at("Failed"), await at(undefined)], ["[REDACTED]", "[REDACTED:DB_PASS]", "[REDACTED:DB_PASS]"], "a refusal thrown into a script is the page's form, any other error the run's");
    } finally { _setRegistryForTest([]); }
});
