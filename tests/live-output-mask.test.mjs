// A running call's live output, long enough to be cut for the panel: masked as a whole, then cut (sw-scrub.ts `forLive`).
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";   // imported before anything that reaches a bundled .css

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const L = await import("../src/agent/agent-loop.ts");
const S = await import("../src/sw/sw-scrub.ts");
const R = await import("../src/sw/sw-secret-registry.ts");

const VALUE = "hunter2-dbpass-9f31";
const MARK = "[REDACTED:DB]";
const CAP = 12000;
const only = (value) => R._setRegistryForTest([{ name: "DB", value }]);
/** No run of 6 characters of the value is in the text. */
const clean = (text, value = VALUE) => { for (let i = 0; i + 6 <= value.length; i++) assert.ok(!text.includes(value.slice(i, i + 6)), `characters ${i} to ${i + 6} of the value are shown`); };

/** Every live text one call's prints draw. `scrub: false` draws them unmasked, for the control. */
async function live(chunks, { tool = "python_exec", scrub = true } = {}) {
    const emits = [];
    let n = 0;
    await L.runAgentLoop("x", { tools: [{ name: tool }], stream: true }, {
        callModel: async () => n++ ? { content: "done" } : { content: "", tool_calls: [{ id: "c1", name: tool, arguments: {} }] },
        runTool: async (_n, _a, onStream) => { for (const c of chunks) Array.isArray(c) ? onStream(...c) : onStream(c); await wait(130); return { result: "ok" }; },
        approve: async () => true, autoApprove: () => null, buildMessages: () => [], pushAssistant() {}, pushToolResult() {},
        emit: (e) => { if (e.streamOutput != null) emits.push(e.streamOutput); },
        ...(scrub ? { scrubText: (t, isLive, printed) => isLive ? S.forLive(t, printed) : S.forPerson(t) } : {}),
    });
    return emits;
}
const last = (texts) => texts.at(-1);
/** How much of the start the view of `tool` keeps, read from an unmasked run. */
const headOf = async (tool) => last(await live(["a".repeat(40000)], { tool, scrub: false })).indexOf("\n…");

// --- where a cut falls ---

test("a value at either cut of the view is never shown in part, wherever it lies across it", async () => {
    // guards: the head and the tail of a cut view are each clipped off a registered value
    only(VALUE);
    for (const tool of ["python_exec", "slow"]) {
        const h = await headOf(tool), total = 30000;
        const texts = await Promise.all([h, total - (CAP - h)].flatMap((cut) => Array.from({ length: VALUE.length + 1 }, (_, i) => cut - i).filter((at) => at >= 0)
            .map((at) => live([`${"-".repeat(at)}${VALUE}${"-".repeat(total - at - VALUE.length)}`], { tool }))));
        assert.ok(texts.length > VALUE.length);
        for (const t of texts) { assert.match(last(t), /dropped here/); t.forEach((x) => clean(x)); }
    }
    R._setRegistryForTest([]);
});

test("a text a few characters over the cap, whose two parts meet, is cut off a value too", async () => {
    // guards: with nothing missing between the parts, both cuts are read on one text
    only(VALUE);
    const h = await headOf("python_exec");
    const texts = await Promise.all([1, 5, 12, 19, 200].flatMap((over) => Array.from({ length: 40 }, (_, i) => h - 20 + i)
        .map((at) => live([`${"-".repeat(at)}${VALUE}${"-".repeat(CAP + over - at - VALUE.length)}`]))));
    for (const t of texts) { assert.match(last(t), /dropped here/); t.forEach((x) => clean(x)); }
    R._setRegistryForTest([]);
});

test("a value longer than either part of the view, and one of several lines, is never shown in part", async () => {
    // guards: the characters held before the view are as many as a value's longest form
    const long = Array.from({ length: 512 }, (_, i) => "abcdefghijklmnopqrstuvwxyz0123456789"[(i * 7 + (i >> 3)) % 36]).join("");
    const lines = "first-key-line\nsecond-key-line\nthird-key-line";
    const h = await headOf("python_exec");
    for (const value of [long, lines]) {
        only(value);
        const texts = await Promise.all([h, 30000 - (CAP - h)].flatMap((cut) => [1, 9, 20, 30, value.length - 1].map((i) => cut - i))
            .map((at) => live([`${"-".repeat(at)}${value}${"-".repeat(30000 - at - value.length)}`])));
        for (const t of texts) t.forEach((x) => clean(x, value));
    }
    R._setRegistryForTest([]);
});

test("a value whose front the sender left out is not shown by what follows", async () => {
    // guards: with the front gone, as many characters as a value can have are left out of the tail
    only(VALUE);
    const texts = await live(["x".repeat(14000), [`${VALUE.slice(7)}${"-".repeat(11000)}END`, undefined, 50000]], { tool: "slow" });   // no kept start: the tail begins at the skipped text
    assert.match(last(texts), /END$/);
    texts.forEach((x) => clean(x));
    R._setRegistryForTest([]);
});

// --- what stays as it was ---

test("a view with no registered value in it is the same text as before, and a value inside a kept part is a marker", async () => {
    // guards: the mask changes only what a value touches
    const rows = Array.from({ length: 5000 }, (_, i) => `line ${i}\n`);
    const plain = last(await live(rows, { scrub: false }));
    only(VALUE);
    assert.equal(last(await live(rows)), plain);
    const marked = last(await live([`${VALUE}\n`, ...rows, `${VALUE}\nEND\n`]));
    assert.ok(marked.startsWith(`${MARK}\n`) && marked.endsWith(`${MARK}\nEND\n`));
    clean(marked);
    R._setRegistryForTest([]);
});

test("the gap line and what is shown count every character that was printed", async () => {
    only(VALUE);
    const h = await headOf("python_exec");
    const t = last(await live([`${"-".repeat(h - 5)}${VALUE}${"-".repeat(20000)}`]));
    const m = /\n… \[(\d+) chars dropped here\] …\n/.exec(t);
    assert.equal(t.length - m[0].length + Number(m[1]), h - 5 + VALUE.length + 20000);
    R._setRegistryForTest([]);
});
