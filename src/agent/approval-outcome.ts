// approval-outcome.ts — what a step's `approval` value says about its call, and which value a gate's answer is written as.

import type { Approval } from "./agent-loop";

/**
 * The `approval` a gate's answer is written as, by who answered. An answer from a policy or from the worker (a
 * card it closed, an approval that does not match its card) is no person's Deny, so a refusal from either reads `refused`; a person's or the approvals channel's reads `denied`.
 * @param approved whether the answer lets the call run
 * @param source the answer's `source` (ApprovalDecision); absent is a person's
 */
export function gateApproval(approved: boolean, source: string | undefined): Extract<Approval, "consented" | "user" | "refused" | "denied"> {
    if (approved) return source === "policy" ? "consented" : "user";
    return source === "policy" || source === "worker" || source === "mismatch" ? "refused" : "denied";
}

/**
 * Whether the call was answered with a no, whoever gave it.
 * @param approval the step's approval provenance
 */
export const isNo = (approval: string | undefined): boolean => approval === "denied" || approval === "refused";

/**
 * Whether the step's approval says its call did not run. An absent approval is not one: a tool that never asks has none.
 * @param approval the step's approval provenance
 */
export const didNotRun = (approval: string | undefined): boolean => isNo(approval) || approval === "skipped" || approval === "cancelled";
