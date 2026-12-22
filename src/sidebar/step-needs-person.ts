// step-needs-person.ts — whether a tool step is waiting on a person: its own gate, or an ask raised by a call inside it.

import type { AgentStep } from "./store";

/** Whether the step's OWN approval gate is open HERE: it is running, has said it awaits approval, and this surface holds
 *  the whole card. A gate a hub sent as the stub (`omitted: "all"`, fit-event.ts) has no arguments to judge, so it is
 *  not answerable here: {@link gateOnComputer}. */
export const ownGateWaiting = (st: AgentStep): boolean => !!st.awaitingApproval && !!st.pending && st.omitted !== "all";

/** Whether the step's gate is open but arrived as the hub's stub (`approvalOnComputer`, fit-event.ts): it waits on the
 *  computer, and no buttons are drawn. */
export const gateOnComputer = (st: AgentStep): boolean => !!st.approvalOnComputer && !!st.pending && st.omitted === "all";

/**
 * Whether a person is needed for this step RIGHT NOW, as the run reports it: its own gate is waiting, or a call it is making raised an ask that is.
 *
 * This is the transcript's reading (what folds and what settles, `step-streak.tsx`, `step-settle.ts`) and it is deliberately the widest:
 * it ignores which surface answers and what this surface has already decided. The approval card (`isPendingGate`, `card-state.ts`) is narrower
 * on purpose (decided here, external, malformed id), so a step can need a person and show no card.
 *
 * The second half is the one that was missed. A step's own gate clears when it is approved, and the step then runs;
 * the `ml.sh` call inside it asks again, on the step's `asks`, with the step no longer `awaitingApproval`. Looking only
 * at the gate folded the step the moment it was approved, and the card the person had to answer next was inside a
 * closed group. A decision is never hidden, so it stays out until it is answered.
 */
export const stepNeedsPerson = (st: AgentStep): boolean => ownGateWaiting(st) || !!st.asks?.some((a) => a.state === "pending");
