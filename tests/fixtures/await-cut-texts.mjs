// await-cut-texts.mjs — what `task await` says, word for word, when an await asked for longer than its cap stops there with the task still running.

// The literals are the pin: tests/task-turn.test.mjs asserts taskAction's answer equals each one exactly, and the panel
// interview (tests/e2e/panel/python-detach.interview.ts) shows models these same strings, so a change to the text in
// src/sw/sw-tasks.ts fails that row until this file, and with it the interview, follows.

/**
 * The opening every cut answer shares.
 * @param {string} id the task's id
 * @param {number} elapsedS whole seconds since the task started
 * @returns {string}
 */
export const awaitCutHead = (id, elapsedS) => `task ${id} is still running, ${elapsedS} s after it started; an await waits at most 150 s, so this one stopped there. `;

/** The ending for each case: the task ends with the answer (an exec), its finish starts the next turn, or neither. */
export const AWAIT_CUT_ENDINGS = {
    turnBound: "It ends when you answer: await again if you need its result.",
    wake: "If you need nothing else from this turn, end it: while this tab stays open its finish starts your next turn.",
    none: "Its finish does not start a turn in this run: await again if this answer needs it.",
};
