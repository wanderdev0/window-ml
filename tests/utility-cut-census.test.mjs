// utility-cut-census.test.mjs — every prompt a surface writes for the utility model, enumerated: a text cut to fit one ends with `…`, the mark the worker reads as a cut (sw-scrub.ts `cutsHeld`).

import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
globalThis.chrome = { runtime: { lastError: null, sendMessage: () => {} }, storage: { local: { get: () => {}, set: () => {} }, sync: { get: () => {}, set: () => {} } } };

let reducer, summaries, annotate, title, host;
const asked = [];

before(async () => {
    const store = await import("../src/sidebar/store.ts");
    const services = await import("../src/sidebar/services.ts");
    const { extensionServices } = await import("../src/sidebar/services-ext.ts");
    services.installServices({ ...extensionServices, sideCalls: () => true, sideCall: async (req) => { asked.push(req); return { ok: false, error: "not asked here" }; } });
    store.config.value = { ...store.config.value, autoTitles: true, utilityModel: "tiny" };
    reducer = await import("../src/sidebar/debug-reducer.ts");
    summaries = await import("../src/sidebar/transcript/summaries.tsx");
    annotate = await import("../src/sidebar/code/annotate.ts");
    title = await import("../src/session/session-title.ts");
    host = await import("../src/chat/host-services.ts");
});
beforeEach(() => { asked.length = 0; });

const LONG = 20000;
const long = (c) => c.repeat(LONG);

/** Each writer of a utility prompt, given texts longer than any cap: the letters are the texts it quotes. */
const WRITERS = {
    "a title": () => reducer.genTitle("cen0001", long("A")),
    "a title from a task the row cut at its cap": () => reducer.genTitle("cen0002", "A".repeat(title.TASK_CAP)),
    "a block summary": () => reducer.ensureBlockSummary("cen0003", 0, long("A"), long("B")),
    "a code summary before the run": () => summaries.fetchCodeSummary("cen0004", 1, "python", long("A")),
    "a code summary with its output": () => summaries.fetchCodeSummary("cen0004", 2, "python", long("A"), long("B")),
    "an action summary": () => summaries.ensureActionSummary("cen0005", 1, "custom_tool", { text: long("A") }),
    "Explain's notes": () => summaries.fetchLineNotes("cen0006:1", "python", "print(1)", long("B")),
};

// --- the writers: every cut ends with the mark ---

test("CENSUS: every text a utility prompt quotes in part ends with `…` at the end of its line", () => {
    for (const [name, write] of Object.entries(WRITERS)) {
        asked.length = 0;
        write();
        assert.equal(asked.length, 1, `control: ${name} asks the utility model once`);
        const text = asked[0].messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
        const runs = [...text.matchAll(/([AB])\1{99,}/g)];
        assert.ok(runs.length, `control: ${name} quotes its text`);
        for (const r of runs) {
            assert.ok(r[0].length < LONG, `control: ${name} cuts what it quotes`);
            assert.match(text.slice(r.index + r[0].length), /^…(\n|$)/, `${name}: a cut without the mark`);
        }
    }
});

// --- the call sites: a new writer is added to the list above ---

test("CENSUS: the places that write or pass on a utility prompt are the ones listed here", () => {
    const CALL = /(?<!function )\b(?:sideCall|utilityCall|titleMessages|notesMessages|fetchUtilityLine)\((?!req: |\{ messages, schema)/g;
    const found = {};
    for (const f of readdirSync("src", { recursive: true }).map(String).filter((n) => /\.tsx?$/.test(n) && !n.endsWith(".gen.ts"))) {
        const code = readFileSync(`src/${f}`, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n");
        const calls = [...code.matchAll(CALL)].map((m) => m[0].slice(0, -1)).sort();
        if (calls.length) found[f] = calls;
    }
    assert.deepEqual(found, {
        "session/session-commands.ts": ["sideCall"],                                                          // passes a client's prompt on
        "sidebar/debug-reducer.ts": ["sideCall", "sideCall", "titleMessages"],                                // the title, the block summary
        "sidebar/transcript/summaries.tsx": ["fetchUtilityLine", "fetchUtilityLine", "notesMessages", "sideCall", "sideCall"],   // code, action, Explain
        "sw/sw-sessions.ts": ["titleMessages", "utilityCall"],                                                // the worker's own title, from a row's task
    }, "a new writer of a utility prompt joins WRITERS, and marks what it cuts with `…`");
});

// --- the chat page: the same prompts, passed on as written ---

test("the chat page's side call carries the prompt as its writer made it", async () => {
    const sent = [];
    const store = { runtimes: { value: [] }, runtime: () => undefined, sessions: { value: [] }, index: { value: new Map() }, host: { self: null }, attachments: { value: new Map() },
        send: async (c) => { sent.push(c); return { ok: true, data: { content: "" } }; } };
    WRITERS["a title"]();
    const { messages } = asked[0];
    await host.hostServices(store, { kind: "web" }).sideCall({ purpose: "title", session: "local:cen0001", messages, maxTokens: 32 });
    assert.deepEqual(sent.map((c) => c.messages), [messages]);
});
