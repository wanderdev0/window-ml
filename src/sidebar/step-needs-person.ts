// step-needs-person.ts — whether a tool step is waiting on a person: its own gate, or an ask raised by a call inside it.

import type { AgentStep } from "./store";

/** Whether the step's OWN approval gate is open: it is running and has said it awaits approval. */
export const ownGateWaiting = (st: AgentStep): boolean => !!st.awaitingApproval && !!st.pending;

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
