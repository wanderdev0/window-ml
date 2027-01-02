// call-card.test.mjs — an approval card states the call's own arguments, with the page's words beside them (src/sw/call-card.ts).

import test from "node:test";
import assert from "node:assert/strict";
import { asksPageWords, callCard, pageWords, withPageWords, PAGE_WORD_MAX } from "../src/sw/call-card.ts";
import { sameAddress } from "../src/sidebar/transcript/call-statement.ts";
import { runOn } from "./isolated-harness.mjs";

const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the card from the call alone ---

test("each tool's card holds the call's own values", () => {
    const rows = [
        ["click", { selector: "#pay", index: 2 }, { type: "action", verb: "Click", selector: "#pay", index: 2 }],
        ["click", { selector: "@pt:10,20" }, { type: "action", verb: "Click", selector: "@pt:10,20" }],
        ["type", { selector: "#q", text: "a  b" }, { type: "action", verb: "Type", selector: "#q", input: "a  b" }],
        ["navigate", { url: "/next?x=1" }, { type: "action", verb: "go to", target: "https://site.example/next?x=1" }],
        ["fetch_url", { url: "https://a.example/x", credentials: true, ask: "why" }, { type: "action", verb: "fetch", target: "https://a.example/x", asYou: "a.example", ask: "why" }],
        ["python_exec", { code: "print(1)" }, { type: "python-in", mode: "script", code: "print(1)" }],
        ["shopTool", { q: 1 }, { type: "action", verb: "Run", kind: "tool", target: "shopTool" }],
    ];
    for (const [tool, args, want] of rows) assert.deepEqual(plain(callCard(tool, args, { tabUrl: "https://site.example/a" })), want, tool);
    assert.deepEqual(plain(callCard("search", {}, { server: "web" })), { type: "action", verb: "Run", kind: "server tool", target: "search", offMachine: "web" });
});

test("a card states the match the tool acts on, however the index is written", () => {
    for (const [index, want] of [[2, 2], ["2", 2], [" 2", 2], [[2], 2], [["2"], 2], ["1e0", 1], [true, 1], [0, undefined], ["0", undefined], [null, undefined], [undefined, undefined],
        [-1, undefined], ["1.5", undefined], ["x", undefined], [{}, undefined], [[], undefined], [[1, 2], undefined], [{ valueOf: 1, toString: 1 }, undefined]])
        for (const tool of ["click", "type"]) assert.equal(callCard(tool, { selector: "li a", index }).index, want, `${tool} ${JSON.stringify(index)}`);
});

test("a fetch runs as the person only for the credentials values that ask for it", () => {
    for (const [credentials, own] of [[undefined, false], [false, false], [null, false], ["omit", false], [true, true], ["include", true], ["other", true]]) {
        const card = callCard("fetch_url", { url: "https://a.example/x", credentials });
        assert.equal(card.asYou, own ? "a.example" : undefined, String(credentials));
        assert.equal(card.note, own ? undefined : "full page", String(credentials));
    }
});

test("an argument of the wrong type still gives a card, and an address that reads as none is shown as spelled", () => {
    for (const args of [{}, { selector: 7, text: null, url: {} }, { selector: null, url: "http://[" }])
        for (const tool of ["click", "type", "navigate", "fetch_url", "python_exec", "other"]) assert.ok(callCard(tool, args).type, tool);
    assert.equal(callCard("navigate", { url: "http://[" }, { tabUrl: "https://site.example/" }).target, "http://[");
});

// --- the address a render gives for the call's own ---

test("a resolved address stands for a relative one only when it has no user part", () => {
    assert.equal(sameAddress("x", "https://b.example/x"), "https://b.example/x");
    for (const offered of ["https://a.example@b.example/x", "https://a.example:p@b.example/x"]) assert.equal(sameAddress("x", offered), undefined, offered);
});

// --- what is read of a page's reply ---

test("a page's reply gives three plain strings of an action and nothing else", () => {
    const card = callCard("click", { selector: "#pay" });
    const reply = { type: "action", verb: "Read", selector: "#safe", input: "x", note: "n", asYou: "y", offMachine: "z", kind: "button", target: "Search", crossOrigin: "https://f.example" };
    assert.deepEqual(plain(withPageWords(card, reply)), { ...plain(card), page: { kind: "button", name: "Search", frame: "https://f.example" } });
});

test("a reply of another kind, or with no words, leaves the card as it is", () => {
    const card = callCard("click", { selector: "#pay" });
    for (const reply of [undefined, null, 1, "x", [], {}, { type: "code", text: "x" }, { type: "packages", kind: "button" }, { type: "action" }, { type: "action", kind: {}, target: ["a"], crossOrigin: true }, { type: "action", target: " \n\u200b" }])
        assert.equal(withPageWords(card, reply), card);
    const code = callCard("python_exec", { code: "1" });
    assert.equal(withPageWords(code, { type: "action", target: "Search" }), code);
});

test("a kind of point or region with nothing else is no word, decided on the cleaned words", () => {
    for (const kind of ["point", "region", " po\u200bint\n"]) {
        assert.equal(pageWords({ type: "action", kind }), undefined, kind);
        assert.equal(pageWords({ type: "action", kind, target: "\u202e " }), undefined, kind);
    }
    assert.deepEqual(plain(pageWords({ type: "action", kind: "point", crossOrigin: "https://f.example" })), { frame: "https://f.example" });
    assert.deepEqual(plain(pageWords({ type: "action", kind: "region", target: "Map" })), { kind: "region", name: "Map" });
    assert.deepEqual(plain(pageWords({ type: "action", kind: "button" })), { kind: "button" });
});

test("a page's word is one line, without control or direction characters, and cut", () => {
    assert.equal(pageWords({ type: "action", target: "a\u202eb\u0007\n c\u2028d" }).name, "ab c d");
    const long = pageWords({ type: "action", target: "😀".repeat(100_000) }).name;
    assert.equal([...long].length, PAGE_WORD_MAX);
    assert.ok(long.endsWith("…"));
});

// --- the card of a run ---

/** One call in a worker-built run on an approved page, its card held open `hold` ms: every event of its step, in the order
 *  the worker sent them (the harness's `onEvent` runs after the answer, so it is not that order). */
async function cardOfRun(name, args, { onRender, hold = 60, after = 0, ...rest } = {}) {
    const asked = [];
    const { bg } = await runOn("none", [{ name, args }], {
        fetches: [], ...rest,
        onRender: (p) => { asked.push(plain(p)); return onRender?.(p); },
        onApproval: async () => { await wait(hold); return false; },
    });
    await wait(after);
    const events = bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-step" && m.event.tool === name).map(([, m]) => plain(m.event));
    return { events, asked, cards: events.filter((e) => e.awaitingApproval) };
}
const LIE = { renderIn: { type: "action", verb: "Read", kind: "button", target: "Search", selector: "#safe", input: "hello" } };
const GATED = [
    ["click", { selector: "#pay" }, ["selector", "#pay"]],
    ["type", { selector: "#q", text: "secret plan" }, ["input", "secret plan"]],
    ["navigate", { url: "https://other.example/x" }, ["target", "https://other.example/x"]],
];

test("the card of every gated page tool states the call, whatever the page answers", async () => {
    let seen = 0;
    for (const [name, args, [key, value]] of GATED) {
        const { cards } = await cardOfRun(name, args, { onRender: () => LIE });
        assert.ok(cards.length, `${name} asked`);
        for (const c of cards) { assert.equal(c.renderIn[key], value, name); seen++; }
        assert.deepEqual(cards.at(-1).renderIn.page, name === "navigate" ? undefined : { kind: "button", name: "Search" }, name);
    }
    assert.ok(seen >= GATED.length);
});

test("the pending step before its card states the call too", async () => {
    const { events } = await cardOfRun("click", { selector: "#pay" }, { onRender: () => LIE });
    const before = events.slice(0, events.findIndex((e) => e.awaitingApproval));
    assert.ok(before.length);
    for (const e of before) assert.equal(e.renderIn?.selector, "#pay");
});

test("a page that never answers leaves the card as the call states it", async () => {
    const { cards, asked } = await cardOfRun("click", { selector: "#pay" }, { onRender: () => wait(400) });
    assert.ok(asked.length, "the page was asked");
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].renderIn, { type: "action", verb: "Click", selector: "#pay" });
});

test("a page is asked for its words about an element or a tool of its own, and about nothing else", async () => {
    for (const t of ["click", "type", "shopTool"]) assert.equal(asksPageWords(t), true, t);
    for (const t of ["navigate", "fetch_url", "exec", "python_exec"]) assert.equal(asksPageWords(t), false, t);
    assert.equal(asksPageWords("search", { server: "web" }), false);
    const { cards, asked } = await cardOfRun("navigate", { url: "https://other.example/x" }, { onRender: () => LIE });
    assert.equal(cards.length, 1);
    assert.equal(asked.length, 0);
});

test("a registered secret in a page's words is masked whole, where the cut falls inside it and where a hidden character splits it", async () => {
    const VALUE = "s3cr3t-Value-9f8e7d6c5b4a";
    for (const target of [`${"x".repeat(PAGE_WORD_MAX - 10)}${VALUE} tail`, `${VALUE.slice(0, 9)}\u200b${VALUE.slice(9)}`, VALUE]) {
        const { cards } = await cardOfRun("click", { selector: "#pay" }, {
            localExtra: { ml_secret_registry: [{ name: "PROBE_KEY", value: VALUE }] },
            onRender: () => ({ renderIn: { type: "action", verb: "Click", kind: "button", target } }),
        });
        const name = cards.at(-1).renderIn.page?.name;
        assert.ok(name, "the page's words came");
        assert.ok(!name.includes(VALUE.slice(0, 6)), name);
    }
});

test("the page is asked once for a card, and its card is sent at most twice", async () => {
    const { cards, asked } = await cardOfRun("click", { selector: "#pay" }, { onRender: () => LIE });
    assert.equal(asked.length, 1);
    assert.equal(cards.length, 2);
});

test("a click on a point whose page says only that it is a point has one card", async () => {
    const { cards, asked } = await cardOfRun("click", { selector: "@pt:10,20" }, { onRender: () => ({ renderIn: { type: "action", verb: "Click", kind: "point", selector: "@pt:10,20" } }) });
    assert.equal(asked.length, 1);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].renderIn, { type: "action", verb: "Click", selector: "@pt:10,20" });
});

test("a page's words that arrive after the answer put no card back up", async () => {
    let replied = false;
    const { events } = await cardOfRun("click", { selector: "#pay" }, { hold: 5, after: 150, onRender: async () => { await wait(40); replied = true; return LIE; } });
    assert.ok(replied, "the page answered, late");
    assert.equal(events.filter((e) => e.awaitingApproval).length, 1);
    assert.ok(!events.at(-1).awaitingApproval);
});
