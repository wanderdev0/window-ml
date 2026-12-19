// Both exports of a detached task's asks (docs/spec/ASYNC_CALLS.md, "Where a task ask is stored" and "Readers without
// the sweep"): one entry per ask id, the latest, on the session and never on a step; in Markdown, drawn at the step the
// cell was detached from and named by its task, a waiting one drawn lost (an export is read later, with no sweep).
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below

const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { taskAskLine, TASK_ASK_LOST, KNOWN_TASK_ENDS } = await import("../src/task-asks.ts");

const SECRET = "tok-9f8e7d6c5b4a3210";
const task = (id, step = 1) => ({ id, step, localStep: step, detachedAt: 1_700_000_000_000 });
const ask = (over = {}) => ({ id: "q1", kind: "sh", facts: { argv: ["git", "status"] }, state: "allowed", raisedAt: 1_700_000_001_000, answeredAt: 1_700_000_004_000, task: task("t1"), ...over });

/** A finished agent session with one tool step (1) and a thought step (2), holding `taskAsks`. */
function session(taskAsks, over = {}) {
    return {
        hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1_700_000_000_000, lastTs: 1_700_000_009_000, status: "ok", turns: [], task: "t", answers: [],
        steps: [
            { step: 1, seq: 1, ts: 1_700_000_000_500, tool: "python_exec", arguments: { code: "x" }, result: "detached", approval: "readonly" },
            { step: 2, seq: 2, ts: 1_700_000_008_000, thought: "done" },
        ],
        ...(taskAsks ? { taskAsks } : {}),
        ...over,
    };
}

// --- the JSON export: one entry per ask id, on the session, never on a step ---

test("a session's task asks export on the session, as held, in first-arrival order; no step carries them", () => {
    const held = [ask({ id: "q1" }), ask({ id: "q2", state: "denied", note: "no", task: task("t2", 1) })];
    const doc = sessionToJson(session(held));
    assert.deepEqual(doc.session.taskAsks, held);
    for (const st of doc.session.steps) {
        assert.equal("taskAsks" in st, false);
        assert.equal("asks" in st, false, "a task ask is never written on the step it is marked at");
    }
});

test("a session with no task asks carries no field", () => {
    assert.equal("taskAsks" in sessionToJson(session(undefined)).session, false);
    assert.equal("taskAsks" in sessionToJson(session([])).session, false);
});

test("a waiting task ask exports without its facts, and without its site, as a nested ask does; the session is not changed", () => {
    const raw = { argv: ["curl", "-H", `Authorization: Bearer ${SECRET}`] };
    const held = [ask({ state: "pending", answeredAt: undefined, facts: raw, expiresAt: 1_700_000_301_000, site: { line: 3 } })];
    const out = sessionToJson(session(held)).session.taskAsks;
    assert.doesNotMatch(JSON.stringify(out), new RegExp(SECRET));
    assert.deepEqual(out[0].facts, { withheld: "the ask is waiting for the person; its facts are exported once it is answered" });
    assert.equal("site" in out[0], false);
    assert.equal(out[0].expiresAt, 1_700_000_301_000, "the deadline stays: a reader derives lost from it");
    assert.equal(held[0].facts, raw);
});

test("the task-ask fields export verbatim, an unknown taskEnd included: nothing is invented or normalised", () => {
    const held = [
        ask({ id: "q1", state: "ended", answeredAt: 5, taskEnd: "from-the-future" }),
        ask({ id: "q2", state: "denied", refused: "limit", refusedCount: 12, note: "refused: the task asked too often" }),
        ask({ id: "q3", state: "denied", rest: true }),
        ask({ id: "q4", state: "ended", taskEnd: "ask-lost" }),
    ];
    assert.deepEqual(sessionToJson(session(held)).session.taskAsks, held);
});

// --- the Markdown export: at the detach step, named by its task ---

test("a task ask is drawn under the step it was detached from, after that step's own asks, named by its task", () => {
    const nested = { id: "n1", kind: "sh", facts: { argv: ["ls"] }, state: "allowed", raisedAt: 1, answeredAt: 2 };
    const s = session([ask()]);
    s.steps[0] = { ...s.steps[0], asks: [nested] };
    const { md } = serializeSession(s);
    const step1 = md.indexOf("Step 1"), nestedAt = md.indexOf("asked (sh: ls)"), taskAt = md.indexOf("Task t1 asked (sh: git status): Approved.");
    assert.ok(step1 >= 0 && nestedAt > step1 && taskAt > nestedAt, md);
    assert.ok(taskAt < md.indexOf("Step 2"), "drawn at step 1, before step 2");
    assert.match(md, /"argv": \[\s*"git",\s*"status"\s*\]/, "its facts are beside it");
});

test("a task ask is placed by the run's cumulative step, never the per-turn number: an ask detached at turn 2's first step is drawn under Step 18, not Step 1", () => {
    // Turn 2 starts at step 18, its own first step (localStep 1), as turn 1's step 1 is. Only the cumulative number tells them apart.
    const s = session([ask({ task: { id: "t2", step: 18, localStep: 1, detachedAt: 1_700_000_005_000 } })]);
    s.steps = [
        { step: 1, localStep: 1, seq: 1, ts: 1_700_000_000_500, tool: "python_exec", arguments: { code: "x" }, result: "turn 1", approval: "readonly" },
        { step: 2, localStep: 2, seq: 2, ts: 1_700_000_001_000, thought: "turn 1 done" },
        { step: 18, localStep: 1, seq: 3, ts: 1_700_000_005_000, tool: "python_exec", arguments: { code: "y" }, result: "turn 2", approval: "readonly" },
        { step: 19, localStep: 2, seq: 4, ts: 1_700_000_008_000, thought: "turn 2 done" },
    ];
    const { md } = serializeSession(s);
    const step1 = md.indexOf("Step 1 ·"), step2 = md.indexOf("Step 2 ·"), step18 = md.indexOf("Step 18 ·"), step19 = md.indexOf("Step 19 ·");
    assert.ok(step1 >= 0 && step2 > step1 && step18 > step2 && step19 > step18, md);
    // The note ("Task t2 asked (") and its facts' disclosure ("Task t2 asked · sh · the facts") both sit under Step 18.
    const at = md.indexOf("Task t2 asked (");
    assert.ok(at > step18 && at < step19, `drawn under Step 18:\n${md}`);
    assert.equal(at, md.lastIndexOf("Task t2 asked ("), "drawn once");
    assert.ok(!md.slice(0, step18).includes("Task t2"), "nothing of it under turn 1's Step 1");
    assert.ok(!md.includes("Task asks at steps not in this export"), "placed, so not under the closing heading");
});

test("two task asks at one step keep their first-arrival order", () => {
    const { md } = serializeSession(session([ask({ id: "q1", task: task("tB") }), ask({ id: "q2", task: task("tA") })]));
    assert.ok(md.indexOf("Task tB asked") < md.indexOf("Task tA asked"));
});

test("a waiting task ask reads lost in an export, whatever its deadline: no one can answer a file; its facts are withheld", () => {
    for (const expiresAt of [undefined, 1_700_000_301_000, Date.now() + 3_600_000]) {
        const { md } = serializeSession(session([ask({ state: "pending", answeredAt: undefined, expiresAt, facts: { argv: ["curl", SECRET] } })]));
        assert.match(md, new RegExp(`Task t1 asked \\(sh[^\\n]*\\): ${TASK_ASK_LOST.replace(/\./g, "\\.")}`));
        assert.doesNotMatch(md, new RegExp(SECRET));
        assert.doesNotMatch(md, /: waiting for the person/, "an export never says a question is still open (the withheld facts' placeholder may)");
    }
});

test("a task ask whose step is not in the export appears under the closing heading once, and nowhere else", () => {
    const { md } = serializeSession(session([ask({ id: "q9", task: task("t9", 7) })]));
    const head = md.indexOf("## Task asks at steps not in this export");
    assert.ok(head > md.indexOf("Step 2"), md);
    assert.equal(md.split("Task t9 asked (").length - 1, 1);
    assert.ok(md.indexOf("Task t9 asked (") > head);
});

test("a task ask at a drawn step is not drawn again at the end", () => {
    const { md } = serializeSession(session([ask()]));
    assert.equal(md.split("Task t1 asked (").length - 1, 1);
    assert.doesNotMatch(md, /Task asks at steps not in this export/);
});

// --- the settled lines: the spec's card lines, shared by the card and the Markdown export ---

test("each settled task ask has its line, verbatim from the spec", () => {
    const line = (over) => taskAskLine(ask(over), "settled");
    assert.equal(line({ state: "allowed" }), "Approved.");
    assert.equal(line({ state: "denied" }), "Denied.");
    assert.equal(line({ state: "denied", rest: true }), "You denied this cell's remaining asks. Calls your policies allow were not affected.");
    assert.equal(line({ state: "timeout" }), "No one answered in time: denied.");
    assert.equal(line({ state: "ended", taskEnd: "finished" }), "The cell ended before you answered: it finished.");
    assert.equal(line({ state: "ended", taskEnd: "cancelled" }), "The cell ended before you answered: it was cancelled.");
    assert.equal(line({ state: "ended", taskEnd: "run-ended" }), "The cell ended before you answered: it stopped with the run.");
    assert.equal(line({ state: "ended", taskEnd: "page-left" }), "The cell ended before you answered: it was stopped when the run left the page it was using.");
    assert.equal(line({ state: "ended", taskEnd: "restart" }), "The extension restarted, and this cell's task did not survive it.");
    assert.equal(line({ state: "ended", taskEnd: "ask-lost" }), "The extension restarted while this waited, and the question was lost. The cell kept running; this call was refused.");
});

test("every known taskEnd has its own line, and none is the bare Ended.", () => {
    const lines = [...KNOWN_TASK_ENDS].map((taskEnd) => taskAskLine(ask({ state: "ended", taskEnd }), "settled"));
    assert.equal(new Set(lines).size, KNOWN_TASK_ENDS.size);
    for (const l of lines) assert.notEqual(l, "Ended.");
});

test("an ended task ask whose taskEnd this reader does not know, or that has none, reads Ended., with nothing invented", () => {
    for (const taskEnd of [undefined, "from-the-future", "toString", ""]) assert.equal(taskAskLine(ask({ state: "ended", taskEnd }), "ended"), "Ended.");
});

test("a lost task ask reads the lost line, whatever its state says", () => {
    assert.equal(taskAskLine(ask({ state: "pending" }), "lost"), "This question can no longer be answered.");
    assert.equal(TASK_ASK_LOST, "This question can no longer be answered.");
});

test("a waiting task ask has no settled line: its card draws the buttons", () => {
    assert.equal(taskAskLine(ask({ state: "pending" }), "waiting"), null);
});

test("a call refused without a card reads as refused, with the reason the cell received, in the Markdown export", () => {
    const { md } = serializeSession(session([ask({ state: "denied", refused: "option", answeredAt: undefined, note: "refused without asking: this task was detached with on_ask \"refuse\"" })]));
    assert.match(md, /Task t1 asked \(sh: git status\): refused without a card — “refused without asking: this task was detached with on_ask "refuse"”/);
});

test("a closing record past the task's limit says how many calls it stands for, from refusedCount only: none for 0 or absent, its own form for 1", () => {
    const md = (refusedCount) => serializeSession(session([ask({ state: "denied", refused: "limit", refusedCount, note: "x" })])).md;
    assert.match(md(2), /refused without a card — “x” · stands for 2 refused calls(?![a-z])/);
    assert.match(md(1), /refused without a card — “x” · stands for 1 refused call(?![a-z])/);
    for (const n of [0, undefined]) assert.doesNotMatch(md(n), /stands for/, String(n));
});

test("the refusal's note is written in the form the nested-ask note uses, the worker's sentence verbatim", async () => {
    const { askNote } = await import("../src/sidebar/export/export.ts");
    const note = "refused: the person denied this task's remaining calls that need approval";
    const nested = askNote({ id: "n", kind: "sh", facts: { argv: ["git", "status"] }, state: "denied", raisedAt: 1, note });
    const tail = nested.slice(nested.indexOf(" — "));
    assert.equal(tail, ` — “${note}”`);
    assert.ok(serializeSession(session([ask({ state: "denied", refused: "rest", note })])).md.includes(`refused without a card${tail}`));
});

// --- what is masked or left out: as for a nested ask, by the same code ---

test("a registered value in a waiting task ask's argv is in neither export", () => {
    const held = [ask({ state: "pending", answeredAt: undefined, facts: { argv: ["curl", "-H", `Authorization: Bearer ${SECRET}`] } })];
    assert.doesNotMatch(JSON.stringify(sessionToJson(session(held))), new RegExp(SECRET));
    assert.doesNotMatch(serializeSession(session(held)).md, new RegExp(SECRET));
});

test("a task ask's subject is the nested-ask note's, by the same code: a put names its file, not an argv", async () => {
    const { askNote } = await import("../src/sidebar/export/export.ts");
    for (const a of [ask(), ask({ kind: "put", facts: { put: { file: "notes.txt", path: "/w/notes.txt" } } }), ask({ kind: "sheet", facts: { url: "https://x.example/" } })]) {
        const nested = askNote({ ...a, task: undefined });
        const subject = nested.slice("asked ".length, nested.indexOf("): ") + 1);
        if (a.kind === "put") assert.equal(subject, "(put: notes.txt to /w/notes.txt)", "control: the fixture is the shape putSubject reads");
        assert.ok(serializeSession(session([a])).md.includes(`Task t1 asked ${subject}: `), `${a.kind}: ${subject}`);
    }
});

test("a task ask's site is handled as a nested ask's in each export: in neither, waiting or settled", async () => {
    const { exportedAsks } = await import("../src/sidebar/export/export-json.ts");
    const SITE = { line: 41, col: 7, marker: "SITE-MARK-41" };
    for (const state of ["pending", "allowed"]) {
        const a = ask({ state, site: SITE });
        const out = sessionToJson(session([a])).session.taskAsks[0];
        assert.deepEqual(out, exportedAsks([a])[0], state);
        assert.equal("site" in out, false, state);
        assert.doesNotMatch(serializeSession(session([a])).md, /SITE-MARK-41|"site"/, state);
    }
});

// --- the upgrade: an export from before the field, and one with it, both validate ---

test("an export without taskAsks (as every export before the field) still validates and reads; one with them validates", async () => {
    const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
    const { validate } = await import("./helpers-validate.mjs");
    const schema = buildSchema();
    const before = sessionToJson(session(undefined));
    assert.deepEqual(validate(before, schema), []);
    assert.equal("taskAsks" in before.session, false);
    assert.match(serializeSession(session(undefined)).md, /## Step 1 · python_exec/);
    // As a file holds it: a key whose value is undefined is not written.
    const held = [ask(), ask({ id: "q2", state: "pending", answeredAt: undefined, expiresAt: 5 }), ask({ id: "q3", state: "ended", taskEnd: "ask-lost" }), ask({ id: "q4", state: "denied", refused: "limit", refusedCount: 3 })];
    assert.deepEqual(validate(JSON.parse(JSON.stringify(sessionToJson(session(held)))), schema), []);
});

// StepAsk.taskEnd is the named @unstable TaskAskEnd, so the schema keeps its enum open: a value a newer runtime adds,
// which the spec says a reader shows as "Ended.", still validates.
test("an export carrying a taskEnd this schema does not know still validates", async () => {
    const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
    const { validate } = await import("./helpers-validate.mjs");
    const doc = JSON.parse(JSON.stringify(sessionToJson(session([ask({ state: "ended", taskEnd: "from-the-future" })]))));
    assert.deepEqual(validate(doc, buildSchema()), []);
});

// AskState is @unstable, so the schema keeps its enum open: a state a newer runtime adds, which a reader shows as
// "Ended.", still validates.
test("an export carrying an ask state this schema does not know still validates", async () => {
    const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
    const { validate } = await import("./helpers-validate.mjs");
    const doc = JSON.parse(JSON.stringify(sessionToJson(session([ask({ state: "withdrawn" })]))));
    assert.equal(doc.session.taskAsks[0].state, "withdrawn", "positive control: the record reached the export");
    assert.deepEqual(validate(doc, buildSchema()), []);
});

test("the states the spec gives a task ask no line for have none, and the Markdown export falls back to the nested ask's words", () => {
    for (const state of ["unattended", "cancelled", "limit"]) assert.equal(taskAskLine(ask({ state }), "settled"), null, state);
    const { md } = serializeSession(session([ask({ state: "unattended", answeredAt: undefined })]));
    assert.match(md, /Task t1 asked \(sh: git status\): refused: nobody to ask in this run \(never ran\)/);
});

// --- `by`: an ask a policy answered while it waited (ASYNC_CALLS.md, "Re-judged when a policy changes") ---

// What main wrote before `by` existed: the same asks with no such field. Each reads exactly as before.
const BEFORE_BY = {
    taskAllowed: ask({ state: "allowed" }),
    taskDenied: ask({ id: "q2", state: "denied", note: "the policy \"no git\" refuses it" }),
    nestedAllowed: { id: "n1", kind: "sh", facts: { argv: ["git", "status"] }, state: "allowed", raisedAt: 1000, answeredAt: 4000 },
    nestedDenied: { id: "n2", kind: "sh", facts: { argv: ["git", "status"] }, state: "denied", raisedAt: 1000, answeredAt: 4000, note: "the policy \"no git\" refuses it" },
};
const MALFORMED_BY = [null, "no git", 7, true, [], ["no git"], {}, { policy: 7 }, { policy: null }, { policy: {} }, { policy: ["no git"] }, { label: "no git" }];

test("by: a task ask a policy answered reads the spec's line, allowed and denied", () => {
    assert.equal(taskAskLine(ask({ state: "allowed", by: { policy: "every fetch" } }), "settled"), "Answered by a policy: the policy \"every fetch\" allows it.");
    assert.equal(taskAskLine(ask({ state: "denied", by: { policy: "no git" }, note: "the policy \"no git\" refuses it" }), "settled"), "Answered by a policy: the policy \"no git\" refuses it.");
});

test("by: a policy's denial of a task ask prints its sentence once in the Markdown export: no note tail; the JSON export keeps note and by both", () => {
    const a = ask({ state: "denied", by: { policy: "no git" }, note: "the policy \"no git\" refuses it" });
    const { md } = serializeSession(session([a]));
    assert.ok(md.includes("Task t1 asked (sh: git status): Answered by a policy: the policy \"no git\" refuses it."), md);
    assert.equal(md.split("refuses it").length - 1, 1, "the sentence once");
    const out = sessionToJson(session([a])).session.taskAsks[0];
    assert.deepEqual([out.note, out.by], [a.note, { policy: "no git" }]);
});

test("by: an attached ask a policy allowed names it in the Markdown export; a policy's denial keeps today's line; the JSON export keeps by", async () => {
    const { askNote } = await import("../src/sidebar/export/export.ts");
    const { exportedAsks } = await import("../src/sidebar/export/export-json.ts");
    assert.equal(askNote({ ...BEFORE_BY.nestedAllowed, by: { policy: "git is fine" } }), "asked (sh: git status): allowed by the policy \"git is fine\" after 3 s");
    assert.equal(askNote({ ...BEFORE_BY.nestedDenied, by: { policy: "no git" } }), askNote(BEFORE_BY.nestedDenied), "no second naming of the policy");
    assert.deepEqual(exportedAsks([{ ...BEFORE_BY.nestedAllowed, by: { policy: "git is fine" } }])[0].by, { policy: "git is fine" });
});

test("by, the upgrade: an ask saved before `by` existed reads exactly as it did, task and attached, line and export", async () => {
    const { askNote } = await import("../src/sidebar/export/export.ts");
    assert.equal(taskAskLine(BEFORE_BY.taskAllowed, "settled"), "Approved.");
    assert.equal(taskAskLine(BEFORE_BY.taskDenied, "settled"), "Denied.");
    assert.equal(askNote(BEFORE_BY.nestedAllowed), "asked (sh: git status): allowed by user after 3 s");
    assert.equal(askNote(BEFORE_BY.nestedDenied), "asked (sh: git status): denied by user after 3 s — “the policy \"no git\" refuses it”");
    const { md } = serializeSession(session([BEFORE_BY.taskAllowed, BEFORE_BY.taskDenied]));
    assert.ok(md.includes("Task t1 asked (sh: git status): Approved."));
    assert.ok(md.includes("Task t1 asked (sh: git status): Denied. — “the policy \"no git\" refuses it”"), "the note tail, as before");
    const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
    const { validate } = await import("./helpers-validate.mjs");
    assert.deepEqual(validate(JSON.parse(JSON.stringify(sessionToJson(session([BEFORE_BY.taskAllowed])))), buildSchema()), []);
    assert.deepEqual(validate(JSON.parse(JSON.stringify(sessionToJson(session([ask({ state: "allowed", by: { policy: "every fetch" } })])))), buildSchema()), [], "and one with by validates");
});

test("by: one that is not an object with a string policy is ignored by every reader: the line is today's", async () => {
    const { askNote } = await import("../src/sidebar/export/export.ts");
    const { saidOf } = await import("../src/shell/sh-entries.ts");
    for (const by of MALFORMED_BY) {
        const w = JSON.stringify(by);
        assert.equal(taskAskLine(ask({ state: "allowed", by }), "settled"), "Approved.", w);
        assert.equal(taskAskLine(ask({ state: "denied", by, note: "x" }), "settled"), "Denied.", w);
        assert.equal(askNote({ ...BEFORE_BY.nestedAllowed, by }), askNote(BEFORE_BY.nestedAllowed), w);
        assert.equal(saidOf({ state: "allowed", by }), "allowed", w);
        assert.ok(serializeSession(session([ask({ state: "denied", by, note: "kept" })])).md.includes("Denied. — “kept”"), `${w}: the note tail stays`);
    }
});

test("by on a state no policy answers (a timeout, an end) changes nothing: only allowed and denied name a policy", () => {
    assert.equal(taskAskLine(ask({ state: "timeout", by: { policy: "p" } }), "settled"), "No one answered in time: denied.");
    assert.equal(taskAskLine(ask({ state: "ended", taskEnd: "finished", by: { policy: "p" } }), "settled"), "The cell ended before you answered: it finished.");
});

test("by: the label is never markup in the HTML export", async () => {
    const { sessionToHtml } = await import("../src/sidebar/export/export.ts");
    const label = "<img src=x onerror=alert(1)> **bold** [l](javascript:x)";
    const html = sessionToHtml(session([ask({ state: "allowed", by: { policy: label } })]), "t");
    assert.ok(!html.includes("<img src=x"), "no element from the label");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"), "drawn as text");
});

// --- the export joins each task ask to its task (row 30) ---

/** The reader's join (ASYNC_CALLS.md, "Each task ask joins to its task"): of the first message carrying `task: <id>` and the first `task` tool step whose `arguments.id` is that id, the earlier one; `null` when neither exists. A message's `atStep` is the step count when it arrived, so it comes after that step. */
function joinTaskAsk(doc, taskAsk) {
    const id = taskAsk.task.id;
    const hits = [];
    const msg = (doc.session.messages ?? []).find((m) => m.task === id && Number.isFinite(m.atStep));
    if (msg) hits.push({ via: "message", step: msg.atStep, at: msg.atStep + 0.5, text: msg.text });
    const st = (doc.session.steps ?? []).find((s) => s.tool === "task" && s.arguments?.id === id);
    if (st) hits.push({ via: "step", step: st.step, at: st.step });
    hits.sort((a, b) => a.at - b.at);
    if (!hits[0]) return null;
    const { at, ...hit } = hits[0];
    return hit;
}
/** A session with one `task` step per id of `taskIds` from step 2, and whose task results are `says`. */
const joined = (taskIds, says, held = [ask({ task: task("t1", 1) })]) => session(held, {
    steps: [
        { step: 1, seq: 1, ts: 1_700_000_000_500, tool: "python_exec", arguments: { code: "x" }, result: "detached", approval: "readonly" },
        ...taskIds.map((id, i) => ({ step: 2 + i, seq: 2 + i, ts: 1_700_000_001_000 + i, tool: "task", arguments: { op: "await", id }, result: "ok", approval: "readonly" })),
    ],
    says,
});

test("an ask joins to the first message carrying its task id, through the exported message task and atStep", () => {
    const doc = sessionToJson(joined([], [{ text: "unrelated", ts: 2, atStep: 1 }, { text: "ml.sh exit 0", ts: 3, atStep: 3, seen: true, task: "t1" }, { text: "again", ts: 4, atStep: 4, task: "t1" }]));
    const m = doc.session.messages.find((x) => x.task === "t1" && x.text === "ml.sh exit 0");
    assert.equal(m.atStep, 3, "the export carries message.task and message.atStep");
    assert.deepEqual(joinTaskAsk(doc, doc.session.taskAsks[0]), { via: "message", step: 3, text: "ml.sh exit 0" });
});

test("an ask joins to the task tool step naming it, when that step comes before any message", () => {
    const doc = sessionToJson(joined(["t1"], [{ text: "later", ts: 5, atStep: 5, task: "t1" }]));
    const st = doc.session.steps.find((s) => s.tool === "task");
    assert.equal(st.arguments.id, "t1", "the export carries step.arguments.id");
    assert.deepEqual(joinTaskAsk(doc, doc.session.taskAsks[0]), { via: "step", step: 2 });
});

test("when both a message and a task step name it, the earlier by step order wins", () => {
    const early = sessionToJson(joined(["t1"], [{ text: "first", ts: 2, atStep: 1, task: "t1" }]));
    assert.equal(joinTaskAsk(early, early.session.taskAsks[0]).via, "message", "the message at step 1 precedes the task step at 2");
    const late = sessionToJson(joined(["t1"], [{ text: "last", ts: 9, atStep: 4, task: "t1" }]));
    assert.equal(joinTaskAsk(late, late.session.taskAsks[0]).via, "step", "the task step at 2 precedes the message at 4");
    const tie = sessionToJson(joined(["t1"], [{ text: "after step 2", ts: 9, atStep: 2, task: "t1" }]));
    assert.equal(joinTaskAsk(tie, tie.session.taskAsks[0]).via, "step", "a message with atStep 2 arrived after step 2");
});

test("another task's message or step does not join; an ask whose task has neither joins to nothing", () => {
    // A task read from code through ml.current.tasks is not tagged: its result carries no task id and no task step names it (a stated limit, ASYNC_CALLS.md).
    const doc = sessionToJson(joined(["t9"], [{ text: "result of t9", ts: 2, atStep: 2, task: "t9" }, { text: "untagged", ts: 3, atStep: 3 }]));
    assert.equal(joinTaskAsk(doc, doc.session.taskAsks[0]), null);
});
