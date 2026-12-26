// task-person-read.test.mjs — a running task's output as the person's detail is answered it (docs/spec/CHAT_PAGE.md, "The
// data: TASK_TAIL"): the buffer that keeps it, the front that is never shown, the line times and the revision.

import { test } from "node:test";
import assert from "node:assert/strict";

const sync = { chatUrl: "http://host.example/api/chat/completions", apiKey: "sk-config-key-0123456789" };
let syncFails = false;
const local = {};
const localListeners = [];
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d && typeof d === "object" && !Array.isArray(d) ? d : {}), ...structuredClone(local) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => { if (syncFails) throw new Error("no storage"); return { ...(d ?? {}), ...sync }; }, set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: (l) => { localListeners.push(l); } },
    },
};
const { KeptOutput, KEPT_MARKS_MAX, readMarks, shiftMarks } = await import("../src/agent/kept-output.ts");
const { ringAppend } = await import("../src/python/py-lease.ts");
const { REGISTRY_FORM_MAX, missingFront } = await import("../src/secret-registry.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { ExecTail } = await import("../src/sw/sw-exec-task.ts");
const { personRead, PERSON_TAIL_CHARS, PERSON_STREAM_CHARS } = await import("../src/sw/task-person-read.ts");
const { peekParts } = await import("../src/shell/sh-tail.ts");
const { bindTaskFeed, personTail } = await import("../src/sw/sw-task-feed.ts");
const { detachTask, endTasks, taskAction, withTasks } = await import("../src/sw/sw-tasks.ts");

/** The characters every value below is made of, and nothing else in an output is: any of them in an answer is a fragment. */
const ALPHABET = "§¶¤¦©®°±µ";
const leaks = (text) => [...text].some((c) => ALPHABET.includes(c));
const VALUE = "§¶¤¦©®°±µ§¶¤¦©®°";
const VALUE_NL = "§¶¤¦©®\n°±µ§¶¤";
_setRegistryForTest([{ name: "SEC", value: VALUE }, { name: "SEC_NL", value: VALUE_NL }]);

/** The answer for one kept output, as a Python cell's or an exec's executor gives it. */
const ask = (kept, { cap = PERSON_TAIL_CHARS, rev, key = "run:t1", total } = {}) =>
    personRead(() => ({ rev: String(total ?? kept.text.length), parts: [{ marks: [], dropped: false, label: "stdout", cap, ...kept }] }), key, rev);
/** What the time gutter would put on each line of an answer: the mark in force where the line starts. */
const timesOf = (a) => {
    const out = {};
    let at = 0;
    for (const line of a.text.split("\n")) { out[line] = (a.marks ?? []).filter(([o]) => o <= at).at(-1)?.[1] ?? null; at += line.length + 1; }
    return out;
};

// --- the buffer: the text the model's tail reads stays what it was, and the times follow their text ---

test("a KeptOutput over ringAppend, and an ExecTail, keep the same text as the plain buffers did, chunk by chunk", () => {
    const chunks = ["one\n", "two", " more\n", "x".repeat(50), "\n\u{1F600}\u{1F600}", "\u{1F600}tail\n", "", "end"];
    let ring = "", exec = "";
    const py = new KeptOutput((t, c) => ringAppend(t, c, 41)), ex = new ExecTail(41);
    for (const c of chunks) {
        ring = ringAppend(ring, c, 41);
        exec += c;
        if (exec.length > 41) { exec = exec.slice(-41); if ((exec.charCodeAt(0) & 0xFC00) === 0xDC00) exec = exec.slice(1); }
        py.push(c, 1); ex.push(c, 1);
        assert.equal(py.text, ring);
        assert.equal(ex.read().text, exec);
    }
    assert.equal(py.read().dropped, true);
    assert.equal(py.read().total, chunks.join("").length, "every character ever printed, not only the kept ones");
});

test("a line has the time it was printed at after the buffer dropped its front, and one whose mark was dropped with its text has the mark in force at the cut", () => {
    const k = new KeptOutput((t, c) => (t + c).slice(-12));
    k.push("aaaa\n", 1); k.push("bbbb\nbb", 2); k.push("b\ncccc\n", 3);
    const r = k.read();
    assert.equal(r.text, "bbb\nbbb\ncccc\n".slice(-12));
    assert.deepEqual(r.marks, [[0, 2], [5, 3]]);
    assert.equal(r.text.slice(5), "b\ncccc\n".slice(0));
});

test("a chunk with no finite time drops the marks before it, so no line shows an earlier line's time", () => {
    for (const bad of [undefined, NaN, Infinity, "7", null]) {
        const k = new KeptOutput((t, c) => t + c);
        k.push("a\n", 5); k.push("b\n", bad);
        assert.deepEqual(k.read().marks, [], String(bad));
        k.push("c\n", 6);
        assert.deepEqual(k.read().marks, [[4, 6]], "control: a later timed chunk has its own");
    }
});

test("past the most marks kept the oldest go and the newest stay on their own text", () => {
    const k = new KeptOutput((t, c) => t + c);
    for (let i = 0; i < KEPT_MARKS_MAX + 10; i++) k.push("x\n", i + 1);
    const { marks } = k.read();
    assert.equal(marks.length, KEPT_MARKS_MAX);
    assert.deepEqual(marks[0], [20, 11]);
    assert.deepEqual(marks.at(-1), [(KEPT_MARKS_MAX + 9) * 2, KEPT_MARKS_MAX + 10]);
});

test("what a reader took is not changed by a later chunk", () => {
    const k = new KeptOutput((t, c) => (t + c).slice(-4));
    k.push("ab", 1);
    const before = k.read(), copy = structuredClone(before);
    k.push("cdef", 2);
    assert.deepEqual(before, copy);
});

// --- the front that is gone ---

test("a value the missing front was cut in shows no part, however much of it is left, and one wholly inside the shown part arrives as its marker", async () => {
    for (const v of [VALUE, VALUE_NL]) for (let left = 1; left < v.length; left++) {
        const text = `${v.slice(-left)} ${"q".repeat(REGISTRY_FORM_MAX)}\nshown ${VALUE} end\n`;
        const a = await ask({ text, dropped: true });
        assert.equal(leaks(a.text), false, `${left} characters left of a value`);
        assert.ok(a.text.includes("shown [REDACTED:SEC] end"), "control");
        assert.equal(a.earlier, true);
    }
});

test("an output that does start at its beginning is shown from its first character", async () => {
    const a = await ask({ text: "first\nsecond\n" });
    assert.equal(a.text, "stdout (2 lines so far):\nfirst\nsecond");
    assert.equal("earlier" in a, false);
});

test("with the front gone, a kept part of the never-shown length or one less shows nothing and says earlier output is missing; one more shows one character", async () => {
    const M = missingFront([], []);
    assert.equal(M, REGISTRY_FORM_MAX);
    for (const n of [0, 1, M - 1, M]) assert.deepEqual({ ...(await ask({ text: "q".repeat(n), dropped: true })), rev: 0 }, { text: "", earlier: true, rev: 0 }, String(n));
    const a = await ask({ text: `${"q".repeat(M)}Z`, dropped: true });
    assert.equal(a.text, "stdout (last 1 lines so far):\nZ");
});

test("a configured value longer than any registered form widens what is never shown", async () => {
    const was = sync.chatUrl;
    sync.chatUrl = `http://host.example/${"p".repeat(REGISTRY_FORM_MAX * 2)}`;
    try {
        const text = "q".repeat(REGISTRY_FORM_MAX + 100);
        assert.equal((await ask({ text, dropped: true })).text, "", "less than the longest value is kept");
    } finally { sync.chatUrl = was; }
    assert.notEqual((await ask({ text: "q".repeat(REGISTRY_FORM_MAX + 100), dropped: true })).text, "", "control: with the short one it shows");
});

test("a value across the read's own cut shows no part, at every position, and the answer holds at most its bound under the heading", async () => {
    for (const v of [VALUE, VALUE_NL]) for (let over = 0; over <= v.length; over++) {
        const a = await ask({ text: `${"q".repeat(9000)}${v}${"w".repeat(300 - over)}` }, { cap: 300 });
        assert.equal(leaks(a.text), false, `${over}`);
        assert.ok(a.text.slice(a.text.indexOf("\n") + 1).length <= 300);
        assert.equal(a.earlier, true);
    }
});

test("our cut inside an emoji with no line start near it does not begin the shown text with half of one, and the marks still fit", async () => {
    const emoji = "\u{1F600}".repeat(200);
    const a = await ask({ text: `${emoji}\nlast\n`, marks: [[0, 1], [emoji.length + 1, 2]] }, { cap: 307 });
    const shown = a.text.slice(a.text.indexOf("\n") + 1);
    assert.equal(shown, `${"\u{1F600}".repeat(150)}\nlast`, "no lone half at the front");
    assert.ok(readMarks(a.marks, a.text), "the page's reader accepts them");
    assert.deepEqual(timesOf(a).last, 2);
    assert.equal(a.marks[0][0], a.text.indexOf("\n") + 1, "the first mark is on the first shown character");
});

// --- the line times of an answer ---

test("each line has its own time after our cut, the line start it moved to and the heading; an answer whose text was masked anywhere carries no times", async () => {
    const k = new KeptOutput((t, c) => t + c);
    for (let i = 0; i < 100; i++) k.push(`line ${i}\n`, 1000 + i);
    const a = await ask(k.read(), { cap: 100 });
    const at = timesOf(a);
    assert.equal(at["line 99"], 1099);
    assert.equal(at["line 95"], 1095);
    const first = a.text.split("\n")[1];
    assert.match(first, /^line \d+$/, "the shown text starts at a line start");
    assert.equal(at[first], 1000 + Number(first.slice(5)));
    assert.equal(at[a.text.split("\n")[0]], null, "the heading has none");
    assert.ok(readMarks(a.marks, a.text), "the page's reader accepts them");
    k.push(`key ${VALUE}\n`, 2000);
    const b = await ask(k.read(), { cap: 200 });
    assert.ok(b.text.includes("key [REDACTED:SEC]"));
    assert.equal("marks" in b, false);
});

test("readMarks takes nothing unless every entry is a finite pair, ascending and inside the text", () => {
    assert.deepEqual(readMarks([[0, 5], [3, 6]], "abcdef"), [[0, 5], [3, 6]]);
    for (const bad of [undefined, null, [], {}, "x", [[0, 5], [6, 6]], [[0, 5], [0, 6]], [[3, 5], [1, 6]], [[-1, 5]], [[0.5, 5]], [[0, NaN]], [[0, Infinity]], [[0, "5"]], [["0", 5]], [[0]], [[0, 1, 2]], [null], [[0, 5], 7]])
        assert.equal(readMarks(bad, "abcdef"), null, JSON.stringify(bad));
});

test("shiftMarks keeps one mark at a cut, the last one in force there, and drops any at or past the end", () => {
    assert.deepEqual(shiftMarks([[0, 1], [2, 2], [4, 3], [9, 4]], -4, 5), [[0, 3]]);
    assert.deepEqual(shiftMarks([[0, 1], [2, 2]], 7, 20), [[7, 1], [9, 2]]);
});

// --- the revision ---

test("the same revision answers only `same`; new output, another task, a changed secret and secrets that cannot be read each answer in full", async () => {
    const kept = { text: "a\n" };
    const a = await ask(kept);
    assert.deepEqual(await ask(kept, { rev: a.rev }), { same: true });
    assert.equal((await ask({ text: "a\nb\n" }, { rev: a.rev })).text, "stdout (2 lines so far):\na\nb");
    assert.ok((await ask(kept, { rev: a.rev, key: "other:t1" })).text);
    for (const odd of [undefined, null, 7, {}, "", [a.rev]]) assert.ok((await ask(kept, { rev: odd })).text, JSON.stringify(odd));
    _setRegistryForTest([{ name: "SEC", value: VALUE }, { name: "SEC_NL", value: VALUE_NL }, { name: "NEW", value: "newvalue-1" }]);
    const b = await ask(kept, { rev: a.rev });
    assert.ok(b.text, "a registered value with no new output");
    const was = sync.apiKey;
    sync.apiKey = "sk-another-key-9876543210";
    assert.ok((await ask(kept, { rev: b.rev })).text, "a configured one");
    sync.apiKey = was;
});

test("secrets that cannot be read: none of the output, no times, and a revision of the same form that never answers `same`", async () => {
    const good = await ask({ text: "PLAIN\n", marks: [[0, 5]] });
    syncFails = true;
    let a, b;
    try { a = await ask({ text: "PLAIN\n", marks: [[0, 5]] }, { rev: good.rev }); b = await ask({ text: "PLAIN\n" }, { rev: a.rev }); } finally { syncFails = false; }
    for (const x of [a, b]) {
        assert.equal(x.text.includes("PLAIN"), false);
        assert.deepEqual(Object.keys(x).sort(), ["rev", "text"]);
        assert.equal(x.rev.length, good.rev.length);
        assert.notEqual(x.rev, good.rev);
    }
    assert.notEqual(a.rev, b.rev);
});

// --- an ml.sh call's two streams ---

const stream = (text, size) => { const b = Buffer.from(text); return { size: size ?? b.length, truncated: false, data: { $bytes: b.toString("base64") } }; };
const sh = (stdout, stderr) => personRead(() => ({ rev: "1", parts: peekParts({ id: "c1", stdout, stderr }, PERSON_STREAM_CHARS) }), "run:t2");

test("each stream has its own bound, its own missing front and its heading; there are no times", async () => {
    const long = "o".repeat(99) + "\n";
    const a = await sh(stream(`${VALUE.slice(5)}\n${long.repeat(400)}`, 90_000), stream(`${VALUE_NL.slice(4)}${"e".repeat(REGISTRY_FORM_MAX)}\nlast words\n`, 70_000));
    assert.equal(leaks(a.text), false);
    assert.match(a.text, /^stdout \(90000 B so far, last \d+ lines\):\no{99}\n/);
    assert.match(a.text, /\nstderr \(70000 B so far, last \d+ lines\):\n/);
    assert.ok(a.text.endsWith("last words"));
    const out = a.text.slice(0, a.text.indexOf("\nstderr"));
    assert.ok(out.length > PERSON_STREAM_CHARS - 300 && out.length <= PERSON_STREAM_CHARS + 60, `${out.length}`);
    assert.equal(a.earlier, true);
    assert.equal("marks" in a, false);
});

test("a stream read whole, an empty one and a piped one each say so; one with nothing left to show beside one that has keeps its heading", async () => {
    assert.equal((await sh(stream("a\nb\n"), stream(""))).text, "stdout (4 B so far):\na\nb\nstderr: empty");
    assert.match((await sh(null, stream("w\n"))).text, /^stdout: feeds the next pipeline stage, not readable\nstderr \(2 B so far\):\nw$/);
    const a = await sh(stream("part", 9000), stream("w\n"));
    assert.equal(a.text, "stdout (9000 B so far, last 0 lines):\n\nstderr (2 B so far):\nw");
    assert.equal(a.earlier, true);
});

test("an executor with nothing to read answers null, and one that says why is shown its words", async () => {
    assert.equal(await personRead(() => null, "run:t3"), null);
    assert.equal((await personRead(() => ({ rev: "x", parts: [{ notice: "It has just ended." }] }), "run:t3")).text, "It has just ended.");
    assert.equal((await ask({ text: "" })).text, "stdout: nothing printed yet");
});

// --- through TASK_TAIL: what the detail is sent, and what the model's own reads are not ---

/** Turn privacy mode on for these tabs, as the switch stores it. */
const coverTabs = (tabs) => {
    const newValue = { all: false, tabs, urls: {}, pending: [] };
    local.privacyMode = newValue;
    for (const l of localListeners) l({ privacyMode: { newValue } }, "local");
};
/** A running task of run `hash` on tab 7, whose kept output is `out` and whose model tail is `small`. */
function feedTask(hash, out, small = "console (1 line so far):\nsmall", during = () => {}, { keeps = true } = {}) {
    bindTaskFeed({ index: { list: () => [{ id: { runtime: "laptop", hash }, title: "t", page: { tabId: 7, url: "https://a.example/" } }], recordedUrls: () => [] } }, () => "laptop", (id) => id === "laptop");
    const asks = { kept: 0, tail: [] };
    let settle;
    const settled = new Promise((done) => { settle = done; });
    const id = detachTask(hash, { tool: "exec", startedMs: Date.now(), leaseMs: 1000, expectMs: null, exec: {
        cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: keeps ? (...a) => { asks.tail.push(a); return small; } : async (...a) => { asks.tail.push(a); await during(); return small; }, tailAbsent: "no tail", settled,
        ...(keeps ? { kept: async () => { asks.kept++; const k = out.read(); await during(); return { rev: String(k.total), parts: [{ ...k, label: "console", cap: PERSON_TAIL_CHARS }] }; } } : {}),
    } });
    /** End the task with this result, and wait until the table has it. */
    const end = async (text) => { settle({ status: "done", text, result: null }); await taskAction(hash, { op: "await", id }); };
    return { id, asks, end, read: (rev) => personTail({ session: `laptop:${hash}`, run: hash, id, ...(rev === undefined ? {} : { rev }) }) };
}

test("TASK_TAIL sends a running task's lines, times and revision; the same revision back is answered with the status and `same` alone, and new output in full", async () => {
    const out = new ExecTail(1000);
    out.push("one\n", 5);
    const t = feedTask("feed-rev", out);
    const a = await t.read();
    assert.deepEqual(Object.keys(a).sort(), ["marks", "rev", "status", "text"]);
    assert.equal(a.text, "console (1 lines so far):\none");
    assert.deepEqual(await t.read(a.rev), { status: "running", same: true });
    for (const wrong of ["", null, 1, {}, [a.rev], a.rev + "x"]) assert.equal((await t.read(wrong)).text, a.text, "anything but the held revision is answered in full");
    out.push("two\n", 6);
    const b = await t.read(a.rev);
    assert.equal(b.text, "console (2 lines so far):\none\ntwo");
    assert.notEqual(b.rev, a.rev);
    await endTasks("feed-rev");
});

test("a run privacy mode covers is answered its status and no text: no times, no revision, no `same`, and its output is not read", async () => {
    const out = new ExecTail(1000);
    out.push("private\n", 5);
    const t = feedTask("feed-covered", out);
    const open = await t.read();
    assert.ok(open.marks && open.rev, "control: uncovered, both are sent");
    const n = t.asks.kept;
    try {
        coverTabs([7]);
        assert.deepEqual(await t.read(), { status: "running", text: null });
        assert.deepEqual(await t.read(open.rev), { status: "running", text: null }, "the revision held from before the switch");
        assert.equal(t.asks.kept, n, "the executor was asked nothing");
    } finally { coverTabs([]); }
    assert.equal((await t.read()).text, open.text, "control: uncovered again");
    await endTasks("feed-covered");
});

test("a run covered while its output is being read is answered as a covered one, and a value registered meanwhile arrives as its marker", async () => {
    const out = new ExecTail(1000);
    out.push("private LATE-VALUE-0123456789\n", 5);
    let during = () => {};
    const t = feedTask("feed-during", out, undefined, () => during());
    try {
        during = () => { _setRegistryForTest([{ name: "LATE", value: "LATE-VALUE-0123456789" }]); };
        const a = await t.read();
        assert.ok(a.text.includes("private") && !a.text.includes("LATE-VALUE"), a.text);
        assert.equal("marks" in a, false, "a masked text has no times");
        during = () => coverTabs([7]);
        assert.deepEqual(await t.read(), { status: "running", text: null });
        assert.equal(t.asks.kept, 2, "control: the output had been read before the switch covered the run");
    } finally { coverTabs([]); _setRegistryForTest([{ name: "SEC", value: VALUE }, { name: "SEC_NL", value: VALUE_NL }]); await endTasks("feed-during"); }
});

test("a task that ends while its output is being read is answered its result and the ended status, with no revision, times or `same`", async () => {
    const out = new ExecTail(1000);
    out.push("old output\n", 5);
    const result = { status: "done", text: "the stored result" };
    for (const [hash, sendsRev, keeps] of [["feed-ends-rev", true, true], ["feed-ends-norev", false, true], ["feed-ends-tail", false, false]]) {
        let during = () => {};
        const t = feedTask(hash, out, undefined, () => during(), { keeps });
        const open = await t.read();
        assert.equal(open.status, "running");
        assert.equal(!!open.rev, keeps, "control: only a kept output has a revision");
        during = () => t.end(result.text);
        assert.deepEqual(await t.read(sendsRev ? open.rev : undefined), result, hash);
        await endTasks(hash);
    }
});

test("`task tail` and `ml.current.tasks` are made from the executor's `tail` alone, word for word, and never from what the person is shown", async () => {
    const out = new ExecTail(1000);
    out.push("only the person reads this\n", 5);
    const t = feedTask("feed-model", out);
    assert.match(await taskAction("feed-model", { op: "tail", id: t.id, lines: 3 }), /console \(1 line so far\):\nsmall$/);
    const cur = await withTasks({ messages: [], meta: [], log: [] }, "feed-model");
    const row = cur.tasks.rows[0], col = cur.tasks.columns.findIndex((c) => (c.name ?? c) === "tail");
    assert.equal(row[col], "console (1 line so far):\nsmall");
    assert.deepEqual(t.asks.tail, [[3, true], [20]]);
    assert.equal(t.asks.kept, 0);
    await endTasks("feed-model");
});
