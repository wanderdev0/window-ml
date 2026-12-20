// policy-refusal.ts — the one sentence a call refused by the person's policy is answered with, for the model to read.

/**
 * The sentence for a call a `deny` policy refused without asking.
 * @param label the policy's label, as the person wrote it
 * @param what what was not made, as a noun phrase ("the click", `the call to the page tool "add"`)
 */
export function policyRefusal(label: string, what: string): string {
    return `Refused by the policy "${label}", without asking: ${what} was not made. Do not retry it; the person set this rule.`;
}
