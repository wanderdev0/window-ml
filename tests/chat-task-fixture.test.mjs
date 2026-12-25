// chat-task-fixture.test.mjs — the web demo's task feed (src/chat/task-fixture.ts) answers a tail in the worker's words. Apart from
// task-rows.test.mjs because importing the worker's modules beside its jsdom page leaves a handle that keeps the file from
// ending. docs/spec/CHAT_PAGE.md, "Background tasks".
"use strict";
import { test } from "node:test";
import assert from "node:assert/strict";

const T = await import("../src/chat/task-rows.ts");
const { fixtureTaskService, DEMO_TASK_OUTPUTS } = await import("../src/chat/task-fixture.ts");

const KEY = "laptop:3f9a0c21";
const row = (over = {}) => ({ id: "t1", kind: "sh", lifetime: "background", summary: "x", status: "running", startedMs: 0,
    owner: { session: KEY, run: "r1", step: 2, gone: false, title: null }, waiting: false, stopCost: "kills-process", ...over });

// --- the fixture feed's tails, in the worker's words ---

test("fixture tails: a running row with no line answers as the worker does for its kind", async () => {
    const { SH_TAIL_ABSENT } = await import("../src/sw/sw-shell-call.ts");
    const { EXEC_TAIL_ABSENT } = await import("../src/sw/sw-exec-task.ts");
    const { FETCH_TAIL_ABSENT } = await import("../src/agent/fetch-lease.ts");
    const { pyTailText } = await import("../src/sw/sw-python-task.ts");
    const want = {
        sh: { text: null, absent: SH_TAIL_ABSENT }, python: { text: pyTailText("", 20, 500).text },
        exec: { text: null, absent: EXEC_TAIL_ABSENT }, fetch: { text: null, absent: FETCH_TAIL_ABSENT },
    };
    for (const kind of Object.keys(T.TASK_TOOL)) {
        const svc = fixtureTaskService("laptop", [row({ kind })]);
        assert.deepEqual(await svc.tail(KEY, "r1", "t1"), { status: "running", ...want[kind] }, kind);
    }
});

test("fixture tails: the demo's sample outputs have the form the worker sends", async () => {
    const { peekDetail } = await import("../src/shell/sh-tail.ts");
    const { pyTailText } = await import("../src/sw/sw-python-task.ts");
    const lines = (t, from, to) => `${t.split("\n").slice(from, to).join("\n")}\n`;
    const sh = lines(DEMO_TASK_OUTPUTS.t1.text, 1, -1);
    const stream = (s) => ({ size: Buffer.byteLength(s), truncated: false, data: { $bytes: Buffer.from(s).toString("base64") } });
    assert.equal(DEMO_TASK_OUTPUTS.t1.text, peekDetail({ id: "t1", stdout: stream(sh), stderr: stream("") }, 20).text);
    assert.equal(DEMO_TASK_OUTPUTS.t2.text, pyTailText(lines(DEMO_TASK_OUTPUTS.t2.text, 1), 20, 500).text);
});
