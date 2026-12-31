// policy-name.tsx — a policy's name in a transcript or an approval card, as a button that shows that policy.

// The policy is found by the id the record holds, never by its label, which two policies may share. Where the record holds
// no id, or the surface cannot show a policy (`services().policyOpener`), the name is plain text.

import { services } from "./services";
import { cursorTipOn } from "./ui-kit";
import { VisibleText } from "./visible-text";
import { visibleControlsLine } from "../agent/security";

/**
 * A policy's name: a button that opens the policy where this surface can, else the name alone.
 * @gallery none draws as a button only where the installed services have a policy opener; tests/policy-name.test.mjs draws it
 * @param session the key of the session whose transcript or card names the policy
 * @param id the policy's id, where the record holds one
 * @param label the name to draw, as the record has it
 */
export function PolicyName({ session, id, label }: { session?: string; id?: string; label: string }) {
    const opener = id && session ? services().policyOpener?.(session) : null;
    if (!opener) return <VisibleText text={label} line />;
    const tip = cursorTipOn(opener.where === "access" ? "Shows this policy on the session's Access tab" : "Shows this policy in Settings, Permissions, Policies");
    // The line around the name may have a tip of its own: the pointer's move stops here, so this one is the one shown.
    return <button type="button" class="policy-name" data-inline-target aria-label={visibleControlsLine(`Show policy ${label}`)} {...tip}
        onPointerMove={(e) => { e.stopPropagation(); tip.onPointerMove(e); }}
        onClick={(e) => { e.stopPropagation(); opener.open(id!); }}><VisibleText text={label} line /></button>;
}

/**
 * {@link PolicyName} between its quotes, kept as one piece so a narrow line never leaves a quote on its own.
 * @gallery none text alone, as `PolicyName` draws inside it
 */
export const QuotedPolicyName = (p: { session?: string; id?: string; label: string }) => <span class="policy-quoted">"<PolicyName {...p} />"</span>;

/**
 * A "why it asks" sentence with the policy it quotes drawn as {@link PolicyName}, where it carries that policy's id.
 * @gallery none text alone, as `PolicyName` draws inside it
 * @param why the ask's reason
 * @param session the key of the session it is in
 */
export function WhyText({ why, session }: { why: import("../contract").AskWhy; session?: string }) {
    const quoted = why.policyId && why.policy !== undefined ? `"${why.policy}"` : "";
    const at = quoted ? why.line.indexOf(quoted) : -1;
    if (at < 0) return <VisibleText text={why.line} line />;
    return <>
        <VisibleText text={why.line.slice(0, at)} line />
        <QuotedPolicyName session={session} id={why.policyId} label={why.policy!} />
        <VisibleText text={why.line.slice(at + quoted.length)} line />
    </>;
}
