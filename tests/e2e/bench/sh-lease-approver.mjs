// sh-lease-approver.mjs — the ONE approval rule of every ml.sh bench run: approve the run's own exec step (and its
// python_exec cell where the task names it) and nothing else. ml.sh runs as the person's user and its host reads everything but credential stores, so an unattended yes to an
// ml.sh ask would hand the model any file the user can read; only a call the built-in default lets run without asking
// (inside the temp workspace) may run. A UI-started run carries the person's kit, so this rule, not the tool set, is
// what keeps python_exec (in any mode) and every other gated tool from running.

/**
 * Whether the bench approves one gate from `__mlApprovals.list()`: only the own gate of a step whose tool is in `own`
 * (`exec` unless a task names more), never a nested ask raised under a running step (`askId`, which every ml.sh ask
 * carries as `tool: "sh"`) or by a detached task (`task`, which carries `askId` too), never any other tool.
 * @param {{ tool?: unknown, askId?: unknown }} gate
 * @param {readonly string[]} [own] the step tools whose own gate is approved
 * @returns {boolean}
 */
export function shLeaseDecide(gate, own = SH_OWN_TOOLS) {
    return typeof gate?.tool === "string" && own.includes(gate.tool) && (gate.askId === undefined || gate.askId === null);
}

/** The run's own steps an ml.sh bench run may approve: `exec` by default; `python_exec` too where a task names it, which a
 *  run with no tab needs (its only way to ml.sh is a Python cell outside the dialect, over the wire). Nothing else ever. */
export const SH_OWN_TOOLS = Object.freeze(["exec"]);

/**
 * The gate rule of one ml.sh run: {@link shLeaseDecide} over the task's `shell.approve` (`exec` when it names none).
 * @param {{ approve?: readonly string[] } | null | undefined} shell the task's `shell`
 * @returns {(gate: any) => boolean} whether to approve a gate
 */
export const shellGate = (shell) => {
    const own = shell?.approve ?? SH_OWN_TOOLS;
    return (gate) => shLeaseDecide(gate, own);
};

/** Every tool a task may name in `shell.approve`: the two that reach ml.sh from a step. */
export const SH_APPROVABLE = Object.freeze(["exec", "python_exec"]);
