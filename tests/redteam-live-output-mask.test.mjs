// A call's live output is masked as a whole, then cut.
// A cut never divides a registered secret's value.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";   // imported before anything that reaches a bundled .css

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
};
const L = await import("../src/agent/agent-loop.ts");
const S = await import("../src/sw/sw-scrub.ts");
const R = await import("../src/sw/sw-secret-registry.ts");
const J = await import("../src/sidebar/export/export-json.ts");
const { gapNote } = await import("../src/agent/output-clip.ts");

/** A deterministic value, never a literal that looks like a secret. */
const gen = (n, seed) => Array.from({ length: n }, (_, i) => "abcdefghijklmnopqrstuvwxyz0123456789"[(i * 7 + seed * 11) % 36]).join("");
const VALUE = gen(19, 1);
const OTHER = gen(19, 2);
const LONG = gen(512, 3);
const LINES = [gen(11, 4), gen(12, 5), gen(10, 6)].join("\n");
const MARK = "[REDACTED:DB]";
const only = (...entries) => R._setRegistryForTest(entries.map(([name, value]) => ({ name, value })));
const none = () => R._setRegistryForTest([]);

/** No run of 6 characters of the value is in the text. */
function clean(text, value) {
    for (let i = 0; i + 6 <= value.length; i++) assert.ok(!text.includes(value.slice(i, i + 6)), `characters ${i} to ${i + 6} of the value are shown`);
}

/** Whether any run of 6 characters of the value is in the text. */
function anyRun(text, value) {
    for (let i = 0; i + 6 <= value.length; i++) if (text.includes(value.slice(i, i + 6))) return true;
    return false;
}

/** Every string in a JSON export, keys included. */
function stringsOf(v, out = []) {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); stringsOf(x, out); }
    return out;
}

/** A single-call step in a session, as the exports read it. */
const session = (st) => ({ hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [], steps: [{ step: 1, localStep: 1, ...st }] });
const jsonOf = (end) => J.serializeSessionJson(session(end));

/** The count in the gap line, and what the text shows plus what was dropped. */
function wholeOf(text) {
    const m = /\n… \[(\d+) chars dropped here\] …\n/.exec(text);
    return m ? text.length - gapNote(Number(m[1])).length + Number(m[1]) : text.length;
}

/** A body of `total` characters with `body` at `offset`, filled with dashes: no line break anywhere. */
const at = (total, offset, body) => `${"-".repeat(offset)}${body}${"-".repeat(total - offset - body.length)}`;

/**
 * One run of a single tool call that prints `chunks` and returns `ok`. A chunk that is a function runs at that point
 * (to register a value mid-print). `stop` aborts five milliseconds after the last chunk, so the call never gets its end.
 * Returns the live texts the panel was sent (a delta emit), the step's DONE event, and every emit.
 */
async function call({ chunks, tool = "python_exec", stop = false, scrub = true } = {}) {
    const emits = [], ctl = new AbortController();
    let n = 0;
    await L.runAgentLoop("x", { tools: [{ name: tool }], stream: true, signal: ctl.signal }, {
        callModel: async () => n++ ? { content: "done" } : { content: "", tool_calls: [{ id: "c1", name: tool, arguments: {} }] },
        runTool: (_n, _a, onStream) => {
            for (const c of chunks) { if (typeof c === "function") c(); else if (Array.isArray(c)) onStream?.(...c); else onStream?.(c); }
            if (stop) { setTimeout(() => ctl.abort(), 5); return new Promise(() => {}); }
            return new Promise((r) => setTimeout(() => r({ result: "ok" }), 130));
        },
        approve: async () => true, autoApprove: () => null, buildMessages: () => [], pushAssistant() {}, pushToolResult() {},
        emit: (e) => emits.push(e),
        ...(scrub ? { scrubText: (t, live, printed) => live ? S.forLive(t, printed) : S.forPerson(t), keepOutput: (p) => S.forKeptOutput(p) } : {}),
    });
    const live = emits.filter((e) => e.streamOutput != null && e.tool == null).map((e) => e.streamOutput);
    const ends = emits.filter((e) => e.tool != null && e.result != null);
    assert.equal(ends.length, 1, "one end for the call");
    return { live, end: ends[0], emits };
}

/** Every live text, the stopped step's kept text and every string in its JSON export show no part of any value. */
function cleanCall(c, ...values) {
    assert.ok(c.live.length > 0, "control: the call drew live text");
    for (const t of c.live) for (const v of values) clean(t, v);
    cleanStep(c, ...values);
}

/** The stopped step's kept text and every string in its JSON export show no part of any value (not the live text). */
function cleanStep(c, ...values) {
    if (c.end.streamOutput != null) {
        for (const v of values) clean(c.end.streamOutput, v);
        for (const s of stringsOf(JSON.parse(jsonOf(c.end)))) for (const v of values) clean(s, v);
    }
}

/** The same output in a call that finished and in one Stop landed on: both draw live text, the stopped one keeps its step. */
async function both(chunks, tool, total, ...values) {
    const done = await call({ chunks, tool });
    assert.equal(done.end.stoppedMidCall, undefined);
    assert.equal("streamOutput" in done.end, false, "a finished call's step keeps no live text");
    assert.equal("streamMarks" in done.end, false, "a finished call's step carries no live marks");
    assert.ok(!jsonOf(done.end).includes("streamOutput"), "a finished call's JSON export carries no live text");
    cleanCall(done, ...values);
    const stopped = await call({ chunks, tool, stop: true });
    assert.equal(stopped.end.stoppedMidCall, true);
    assert.equal(typeof stopped.end.streamOutput, "string", "control: the stopped call's step keeps its text");
    cleanCall(stopped, ...values);
    assert.ok(stringsOf(JSON.parse(jsonOf(stopped.end))).includes(stopped.end.streamOutput), "control: the JSON export carries the stored step's text");
    if (total != null) assert.equal(wholeOf(stopped.end.streamOutput), total, "the gap line and what is shown count every character printed");
    return { done, stopped };
}

/** Where a tool's view of a long output cuts: the kept start, the room of the latest part, and their cap. */
async function cutOf(tool) {
    const { live } = await call({ chunks: ["a".repeat(40000)], tool, scrub: false });
    const text = live.at(-1);
    const m = /\n… \[(\d+) chars dropped here\] …\n/.exec(text);
    assert.ok(m, `control: the view of ${tool} has a gap line`);
    const h = m.index, kept = text.length - m.index - m[0].length, cap = h + kept;
    assert.equal(cap, 40000 - Number(m[1]), "control: what is shown plus what was dropped is the whole text");
    return { h, room: cap - h, cap };
}

// --- the cut at each end of the view ---

test("1. a value across the end of the kept start is shown in no part, in the live text, the stopped step or the JSON export", async () => {
    // guards: A cut never divides a registered secret's value.
    const { h } = await cutOf("python_exec");
    const total = 30000;
    none();
    try {
        const control = await call({ chunks: [at(total, h - 10, VALUE)], scrub: false });
        assert.ok(control.live.at(-1).includes(VALUE.slice(0, 6)), "control: unmasked, the value's front is drawn");
        only(["DB", VALUE]);
        for (let front = 1; front < VALUE.length; front++) await both([at(total, h - front, VALUE)], "python_exec", total, VALUE);
    } finally { none(); }
});

test("2. a value at the front of the latest part, with no line break in that part, is shown in no part", async () => {
    // guards: A cut never divides a registered secret's value.
    const { room } = await cutOf("python_exec");
    const total = 30000;
    none();
    try {
        const control = await call({ chunks: [at(total, total - room - 10, VALUE)], scrub: false });
        assert.ok(control.live.at(-1).includes(VALUE.slice(10, 16)), "control: unmasked, the value's back is drawn at the front of the latest part");
        only(["DB", VALUE]);
        for (let gone = 1; gone < VALUE.length; gone++) await both([at(total, total - room - gone, VALUE)], "python_exec", total, VALUE);
    } finally { none(); }
});

test("3. a value longer than the kept start, and a multi-line value, are shown in no part at either cut", async () => {
    // guards: A cut never divides a registered secret's value.
    const exec = await cutOf("exec"), py = await cutOf("python_exec");
    assert.ok(exec.h < LONG.length, `control: the kept start of exec (${exec.h}) is shorter than the value (${LONG.length})`);
    const total = 30000;
    const cases = [
        ["exec", LONG, exec.h - 10], ["exec", LONG, total - exec.room - 10],
        ["exec", LINES, exec.h - 10], ["exec", LINES, total - exec.room - 10],
        ["python_exec", LONG, py.h - 10], ["python_exec", LONG, total - py.room - 10],
        ["python_exec", LINES, py.h - 10], ["python_exec", LINES, total - py.room - 10],
    ];
    none();
    try {
        for (const [tool, value, offset] of cases) {
            only(["DB", value]);
            const control = await call({ chunks: [at(total, offset, value)], tool, scrub: false });
            assert.ok(anyRun(control.live.at(-1), value), "control: unmasked, a part of the value is drawn");
            await both([at(total, offset, value)], tool, total, value);
        }
    } finally { none(); }
});

test("4. two values, one at each cut, are both shown in no part", async () => {
    // guards: A cut never divides a registered secret's value.
    const { h, room } = await cutOf("python_exec");
    const total = 30000;
    const head = h - 10, tail = total - room - 10;
    const payload = `${"-".repeat(head)}${VALUE}${"-".repeat(tail - head - VALUE.length)}${OTHER}${"-".repeat(total - tail - OTHER.length)}`;
    assert.equal(payload.length, total);
    none();
    try {
        const control = await call({ chunks: [payload], scrub: false });
        assert.ok(control.live.at(-1).includes(VALUE.slice(0, 6)) && control.live.at(-1).includes(OTHER.slice(10, 16)), "control: unmasked, both values are drawn in part");
        only(["DB", VALUE], ["KEY", OTHER]);
        await both([payload], "python_exec", total, VALUE, OTHER);
    } finally { none(); }
});

// --- what a step keeps ---

test("a finished call's step keeps no live text; only a step that never got its end keeps it", async () => {
    // guards: A call's live output is masked as a whole, then cut.
    none();
    try {
        for (const total of [100, 30000]) {
            const chunks = [at(total, Math.max(0, total - 30), VALUE)];
            only(["DB", VALUE]);
            const done = await call({ chunks });
            assert.ok(done.live.length > 0, "control: the call drew live text");
            assert.equal(done.end.stoppedMidCall, undefined);
            assert.equal("streamOutput" in done.end, false);
            assert.equal("streamMarks" in done.end, false);
            assert.ok(!jsonOf(done.end).includes("streamOutput"));
            cleanCall(done, VALUE);
            const stopped = await call({ chunks, stop: true });
            assert.ok(stopped.live.length > 0);
            assert.equal(stopped.end.stoppedMidCall, true);
            assert.equal(typeof stopped.end.streamOutput, "string");
            assert.ok(Array.isArray(stopped.end.streamMarks));
            assert.ok(stringsOf(JSON.parse(jsonOf(stopped.end))).includes(stopped.end.streamOutput));
            cleanCall(stopped, VALUE);
        }
    } finally { none(); }
});

// --- where the two parts of a view meet ---

test("where the parts of a view meet at any distance, both cuts are read as one text; at the cap exactly a value is a marker", async () => {
    // guards: A call's live output is masked as a whole, then cut.
    const { h, room, cap } = await cutOf("python_exec");
    none();
    try {
        only(["DB", VALUE], ["KEY", OTHER]);
        const exact = await call({ chunks: [at(cap, h - 10, VALUE)] });
        assert.ok(!exact.live.at(-1).includes("dropped here"), "control: at the cap the view has one text");
        assert.ok(exact.live.at(-1).includes(MARK), "control: a value inside that text is a marker");
        cleanCall(exact, VALUE);
        // 1 to 6144 characters over the cap the parts meet; 6145 leaves characters missing between them.
        for (const over of [1, 9, 1000, 6144, 6145]) {
            const tot = cap + over;
            await both([at(tot, h - 10, VALUE)], "python_exec", tot, VALUE);
            if (tot - room - 10 >= h + VALUE.length + 10) {
                await both([at(tot, tot - room - 10, OTHER)], "python_exec", tot, OTHER);
                const payload = `${"-".repeat(h - 10)}${VALUE}${"-".repeat(tot - room - 10 - (h - 10) - VALUE.length)}${OTHER}${"-".repeat(room + 10 - OTHER.length)}`;
                assert.equal(payload.length, tot);
                await both([payload], "python_exec", tot, VALUE, OTHER);
            }
        }
    } finally { none(); }
});

// --- what the sender left out, and when the value was registered ---

test("characters the sender left out are never joined to what follows: a value whose front they held is shown in no part", async () => {
    // guards: A cut never divides a registered secret's value.
    const skipped = 50000;
    none();
    try {
        only(["DB", VALUE]);
        for (const tailLen of [3000, 11000, 16144, 20050]) {
            const sent = `${VALUE.slice(7)}${"-".repeat(tailLen - VALUE.slice(7).length)}` + (tailLen === 11000 ? "END" : "");
            const chunks = ["x".repeat(14000), [sent, undefined, skipped]];
            const total = 14000 + skipped + sent.length;
            if (tailLen === 3000) {
                const control = await call({ chunks, scrub: false });
                assert.ok(control.live.at(-1).includes(VALUE.slice(7, 13)), "control: unmasked, the value's back is drawn after the gap");
            }
            await both(chunks, "python_exec", total, VALUE);
        }
    } finally { none(); }
});

test("a value registered while a call prints is masked in the live text that follows and in the stopped step", async () => {
    // guards: A call's live output is masked as a whole, then cut.
    const { h, room } = await cutOf("python_exec");
    const total = 30000;
    none();
    try {
        for (const place of [h - 10, total - room - 10]) {
            const chunks = ["-".repeat(place), () => only(["DB", VALUE]), `${VALUE}${"-".repeat(total - place - VALUE.length)}`];
            for (const stop of [false, true]) {
                none();
                const c = await call({ chunks, stop });
                cleanCall(c, VALUE);
                if (stop) {
                    assert.equal(c.end.stoppedMidCall, true);
                    assert.equal(typeof c.end.streamOutput, "string");
                    assert.equal(wholeOf(c.end.streamOutput), total);
                }
            }
        }
    } finally { none(); }
});

test("a value half printed when Stop landed, or one registered only as it stopped, is held back in the stored step and its JSON export", async () => {
    // guards: A cut never divides a registered secret's value.
    const { h } = await cutOf("python_exec");
    none();
    try {
        // Printed with nothing registered, then registered as the call stops: its live text was drawn before the value existed.
        const lateReg = await call({ chunks: [at(30000, h - 10, VALUE), () => only(["DB", VALUE])], stop: true });
        assert.equal(lateReg.end.stoppedMidCall, true);
        assert.equal(typeof lateReg.end.streamOutput, "string");
        cleanStep(lateReg, VALUE);
        none();
        only(["DB", VALUE]);
        const half = `row 1\n${"-".repeat(h)}${VALUE.slice(0, 12)}`;
        const c = await call({ chunks: [half], stop: true });
        assert.equal(c.end.stoppedMidCall, true);
        assert.equal(typeof c.end.streamOutput, "string");
        cleanCall(c, VALUE);
        assert.equal(c.end.streamOutput, half.slice(0, half.length - 12), "the half printed value is held back whole, not shown or marked in part");
        assert.ok(c.end.streamOutput.startsWith("row 1\n"));
    } finally { none(); }
});
