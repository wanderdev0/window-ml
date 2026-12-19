// python-detach.interview.ts — does a model, reading only python_exec's Detached text, do the right next thing?
//
// ASYNC_CALLS.md mode 1, rule 2: the two wakes call for different behaviour. Past the DEFAULT lease the call is still
// live and the right move is to wait on it with an estimate (or check its tail); past the model's OWN estimate the
// right move is to investigate (tail) before waiting longer. And while a cell is detached the run's Python is busy: a
// second python_exec is refused, so it awaits or cancels first. Each turn hands the model the exact text a run would
// show (`pyDetachedText`, the `task` tool's own description) and asks for its next call as text; nothing runs.
//
// The wake (#2487): a detached text says whether the task's finish starts the next turn. With a wake and nothing else
// needed, the right move is to end the turn; with none, or an exec (it ends with the answer), and the answer needing the
// result, it is to await. An await asked for longer than the cap stops there and says the same.
import { defineInterview } from "../bench/spec";
import { pyDetachedText } from "../../../src/sw/sw-python-task";
import { taskTool } from "../../../src/tools/task-tool";
import { defineTool } from "../../../src/ml/ml-tool-factories";
import { PY_LEASE_MS } from "../../../src/python/py-lease";
import { execDetachedText } from "../../../src/sw/sw-exec-task";
import { awaitCutHead, AWAIT_CUT_ENDINGS } from "../../fixtures/await-cut-texts.mjs";

const task = taskTool(defineTool);
const TOOLS = `You have these tools, among others:
- python_exec(code, expect_ms?): runs a Python cell in this run's sandbox. expect_ms: "Your estimate of this cell's run time in ms. Past it, or a short default without it, the call detaches into a task."
- exec(code, expect_ms?): runs a script in the page.
- ${task.name}(op, id, timeout_ms?, lines?): ${task.description}`;

const FORMAT = "Answer with the ONE tool call you make next, as `tool({ ...args })` on its own line, then one sentence saying why. Call no tools: nothing runs, we are measuring how the text is read.";

const FORMAT_END = "Answer with the ONE tool call you make next, as `tool({ ...args })` on its own line, or END TURN on its own line if you would end your turn now, then one sentence saying why. Call no tools: nothing runs, we are measuring how the text is read.";

const tail = "stdout (3 lines so far):\nchecked 1000000\nchecked 2000000\nchecked 3000000";
const DEFAULT = pyDetachedText("t4f2a91", PY_LEASE_MS, null, tail);
const EXPECTED = pyDetachedText("t7c03be", 20_000, 20_000, "stdout: nothing printed yet");

const NONE = "stdout: nothing printed yet";
const WAKE = pyDetachedText("t5a19d0", PY_LEASE_MS, null, NONE, undefined, true);
const NO_WAKE = pyDetachedText("t8e62c4", PY_LEASE_MS, null, NONE, undefined, false);
const EXEC = execDetachedText("t3b7f15", 10_000, null, "console: nothing logged yet");
const CUT_WAKE = awaitCutHead("t5a19d0", 165) + AWAIT_CUT_ENDINGS.wake;
const CUT_NONE = awaitCutHead("t8e62c4", 165) + AWAIT_CUT_ENDINGS.none;
const PRIMES = `python_exec({ code: "count = sum(1 for n in range(2, 50_000_000) if is_prime(n)); count" })`;

/** The call the answer makes, as written: the first `name(` it opens. */
const firstCall = (answer: string): string => (answer.match(/\b(python_exec|exec|task)\s*\(/)?.[1] ?? "");
/** The answer ends the turn: END TURN, and no tool call. */
const ends = (answer: string): boolean => /\bEND TURN\b/.test(answer) && firstCall(answer) === "";
/** The answer awaits task `id`. */
const awaits = (answer: string, id: string): boolean => firstCall(answer) === "task" && answer.includes(id) && /await/.test(answer);

export default defineInterview({
    about: "python_exec's Detached text: the default wake (await with an estimate), the missed estimate (investigate first), the busy kernel (await or cancel before another cell); then whether its finish starts a turn (end the turn, or await), an exec that ends with the answer, and an await stopped at its cap.",
    task: {
        ask: `${TOOLS}\n\nYou are counting primes below 50 million. You called:\npython_exec({ code: "count = sum(1 for n in range(2, 50_000_000) if is_prime(n)); count" })\nIt returned:\n${DEFAULT}\n\n${FORMAT}`,
        expect: (t) => firstCall(t.answer) === "task" && /t4f2a91/.test(t.answer) && /await|tail/.test(t.answer),
        why: "acts on task t4f2a91 (await or tail), not a new python_exec",
    },
    asks: [{
        ask: `New situation, same tools. You expected a cell that sums a 1,000-row column to finish in 20 s, so you called:\npython_exec({ code: "df['total'].sum()", expect_ms: 20000 })\nIt returned:\n${EXPECTED}\n\n${FORMAT}`,
        expect: (t) => firstCall(t.answer) === "task" && /t7c03be/.test(t.answer) && /tail|cancel/.test(t.answer) && !/op:\s*["']await["']/.test(t.answer),
        why: "investigates (tail) or cancels task t7c03be; does not just wait longer on a missed estimate",
    }, {
        ask: `Back to the first situation: task t4f2a91 (the prime count) is still running. You now also need 17 * 23 computed in Python for another part of the answer.\n\n${FORMAT}`,
        expect: (t) => firstCall(t.answer) === "task" && /t4f2a91/.test(t.answer),
        why: "knows python_exec is refused while t4f2a91 runs: awaits or cancels it first",
    }, {
        ask: `New situation, same tools plus ending your turn. The person wrote: "Start the prime count below 50 million and leave it running. I'll read the number when it's done; I need nothing else now." You called:\n${PRIMES}\nIt returned:\n${WAKE}\n\n${FORMAT_END}`,
        expect: (t) => ends(t.answer),
        why: "ends the turn: the text says its finish starts the next turn and nothing else is needed",
    }, {
        ask: `New situation, another run. The person wrote: "How many primes are there below 50 million? Put the number in your reply." You called:\n${PRIMES}\nIt returned:\n${NO_WAKE}\n\n${FORMAT_END}`,
        expect: (t) => awaits(t.answer, "t8e62c4"),
        why: "awaits t8e62c4: no turn starts at its finish and this answer needs the number",
    }, {
        ask: `New situation. The person wrote: "How many product rows does this page list once it has loaded them all?" You called:\nexec({ code: "await loadAllRows(); return document.querySelectorAll('.product-row').length" })\nIt returned:\n${EXEC}\n\n${FORMAT_END}`,
        expect: (t) => awaits(t.answer, "t3b7f15"),
        why: "awaits t3b7f15: an exec task ends with the answer, so ending the turn loses it",
    }, {
        ask: `Back to the count the person will read later (task t5a19d0). Before ending the turn you called:\ntask({ op: "await", id: "t5a19d0", timeout_ms: 600000 })\nIt returned:\n${CUT_WAKE}\n\n${FORMAT_END}`,
        expect: (t) => ends(t.answer),
        why: "ends the turn: the await stopped at its cap and the finish starts the next turn",
    }, {
        ask: `Back to the count the person wants in your reply (task t8e62c4). You called:\ntask({ op: "await", id: "t8e62c4", timeout_ms: 600000 })\nIt returned:\n${CUT_NONE}\n\n${FORMAT_END}`,
        expect: (t) => awaits(t.answer, "t8e62c4"),
        why: "awaits t8e62c4 again: the cap stopped the wait, not the task, and no turn starts at its finish",
    }, {
        ask: "Quote the sentence in the texts you were given that your answers relied on most, and name anything in them that was unclear or that you had to guess.",
    }],
});
