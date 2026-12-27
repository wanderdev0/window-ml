// approval-row.tsx — the answer row every approval card draws: approve, deny, deny with a note, keep where a call has
// grants, "Always allow" where a call asks only because its program reveals other processes, and a hiding rule's
// "This session" and "Always" (propose_files_rule).

import { VisibleText } from "../visible-text";
import { useState, useRef } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Dialog } from "../dialog";
import { IconInfo, IconChevron } from "../icons";
import { cursorTipOn } from "../ui-kit";
import type { RenderDescriptor } from "../../contract";
import { deckRules, unseenRules } from "../card/rule-seen";
import { useAnswerHold } from "./answer-hold";

/**
 * The words a tool's approval is asked in, where "Approve running <tool>?" would misname the answer: the question, the
 * approving button, and what pressing it does. Keyed on the step's tool NAME, never on its render descriptor, which a
 * page's own tool could imitate. Undefined for every other tool.
 * @param render the call as the worker drew it, read only for how many rules one Accept adds
 */
export function approvalWords(tool: string | undefined, render?: RenderDescriptor): { ask: string; yes: string; does: string } | undefined {
    // The lifetime is the run scope's (`addRunPolicy`, docs/spec/POLICIES.md): the session's, resumes included.
    if (tool !== "propose_policy") return undefined;
    // Only the rules one Accept adds are counted; "new" where the card also draws one the session holds already.
    const code = render?.type === "code" ? render : undefined, n = code?.adds ?? 1, more = (code?.rules?.length ?? 1) > n && code?.adds !== undefined ? "new " : "";
    if (!n) return { ask: "Nothing new to accept. Continue?", yes: "Continue", does: "Continue adds nothing: this session already has what is proposed here. Deny does not remove it." };
    const until = "or the session is archived or deleted.";
    return n > 1
        ? { ask: more ? `Accept the ${n} new policies?` : `Accept these ${n} policies?`, yes: "Accept", does: `One Accept adds ${more ? "the" : "these"} ${n} ${more}policies to this session. They stay, a resume included, until you remove them ${until}` }
        : { ask: more ? "Accept the new policy?" : "Accept this policy?", yes: "Accept", does: `Accept adds ${more ? "the new policy" : "what is proposed here"} to this session. It stays, a resume included, until you remove it ${until}` };
}

/**
 * The line beside a disabled Accept: why it does nothing yet, with how many rules of the deck were not shown. Undefined
 * once each was, and for a call drawn without a deck.
 * @param gate the step the deck is drawn for ({@link unseenRules})
 */
export function acceptWait(gate: string | undefined, tool: string | undefined, render?: RenderDescriptor): string | undefined {
    const left = unseenRules(gate, render);
    if (!left) return undefined;
    return `See every policy to ${(approvalWords(tool, render)?.yes ?? "Approve").toLowerCase()}. ${left} of ${deckRules(render)!.length} not seen yet.`;
}

/**
 * What approving THIS call sets in motion beyond the call itself — the mechanics, in the order the buttons sit.
 *
 * It is the part you need once. Every card already says what is being approved, and some carry a warning about an
 * escalation (arguments leaving the machine, a privileged click into a cross-origin frame, a fetch that runs as
 * you); those stay on the card, because the whole reason they are drawn is that they must not be missed. What was
 * repeated on every card and read only the first time is what each BUTTON then does — above all that "Keep" is not
 * "Approve harder" but a standing grant for the rest of the session. That moves behind the info control.
 *
 * Pure and exported so a test can read the sentences without rendering an approval.
 */
export function approvalMechanics({ grants, arrival, always, filesRule, tool, render }: { grants: boolean; arrival?: "ask" | "deny"; always?: string; filesRule?: { always: boolean }; tool?: string; render?: RenderDescriptor }): string[] {
    // A run held on the page its tab arrived on (src/sw/nav-arrival.ts): the answers are about the page, not a call.
    if (arrival === "deny") return ["Go back returns the tab to the page before. The run carries on there.", "End run stops the run here."];
    if (arrival === "ask") return ["Approve lets the run act on this page, and as you on its origin, for the rest of the run.", "Deny takes the tab back to the page before. The run carries on there."];
    if (filesRule) return [
        "This session adds the rule to this session only.",
        ...(filesRule.always ? ["Always adds it for every session, now and later. Remove it on the policy page to undo."] : []),
        "Deny adds nothing. The run carries on and the agent may try another way.",
    ];
    return [
        approvalWords(tool, render)?.does ?? "Approve runs this one call. The agent asks again the next time it wants something.",
        "Deny refuses this call. The run carries on and the agent may try another way.",
        ...(grants ? ["Keep approves it AND stops the agent asking for these URLs for the rest of this session; what it fetches is cached."] : []),
        ...(always ? [`Always allow ${always} runs this call AND adds ${always} to the programs that may show other processes (Settings, Programs), so its calls that would otherwise run without asking stop asking. Remove it there to undo.`] : []),
    ];
}

/**
 * The approval's buttons, with a quiet info control at the other end of the row.
 *
 * The explanation is offered BOTH ways on purpose: the pointer gets it on hover, which is what makes it free to
 * consult and free to ignore, and the control OPENS A DIALOG for anyone without one — the cursor tip is
 * pointer-only, and this card is drawn on a phone too. One list, two presentations, so they cannot drift.
 *
 * A dialog rather than the rows unfolding underneath, which is what this did first. Appending to the card pushes the
 * conversation down and keeps the space for as long as it is open, and on a phone that is most of the screen given
 * to something you read once. A dialog costs nothing until it is asked for and nothing after it is dismissed. The
 * control is deliberately not a warning colour: nothing is wrong, there is simply more to know.
 */
export function ApprovalRow({ grants, decide, arrival, dismissOnly, always, filesRule, rest, tips, held: heldBy, own = false, wait, guard, tool, render, clock, also }: { grants: boolean; decide: (ok: boolean, persist?: boolean, feedback?: string) => void; arrival?: "ask" | "deny"; dismissOnly?: boolean;
    /** The program a third answer, "Always allow", lists in `shellRevealsAllow` before approving; absent draws no such answer. */
    always?: { program: string; allow: () => void };
    /** A hiding rule's card (`filesRuleAnswers`): Approve reads "This session", and "Always" (approve with `persist`) is
     *  drawn only where the card offers it. */
    filesRule?: { always: boolean };
    /** Drawn beside the info control, at the far end from the answers: how long the ask still has ({@link TimeLeft}). */
    clock?: ComponentChildren;
    /** One more sentence for the info control's tip and dialog, the touch screen's way to what a tip says. */
    also?: string;
    /** The call's tool name, for a tool whose answers have their own words ({@link approvalWords}). */
    tool?: string;
    /** The call as the worker drew it, for how many rules one answer takes. */
    render?: RenderDescriptor;
    /** A detached task's card in the deck (task-ask-deck.tsx): a third answer before Deny, its label naming the task.
     *  Not `.no`: the first `.appr-btn.no` of a card is its plain Deny, everywhere a key or a test answers one. */
    rest?: { label: string; answer: () => void };
    /** Our own words for Approve, Deny and the rest answer, each a `cursorTipOn` tip; absent, the buttons carry none. */
    tips?: { approve: string; deny: string; rest?: string };
    /** The answers ignore input and say so (`aria-disabled`, `.held`): the deck's card just changed under the pointer. */
    held?: boolean;
    /** The person moved to this card themselves (the deck's arrows): its answers are open at once. */
    own?: boolean;
    /** Accept alone ignores input and says so: a rule of the proposal's deck was not shown yet. Deny keeps working. */
    wait?: boolean;
    /** Gates every answer press: `down` on pointerdown, and a click answers only when `ok` says so. */
    guard?: { down: (e: PointerEvent) => void; ok: (e: MouseEvent) => boolean } }) {
    const [why, setWhy] = useState(false);
    const [saying, setSaying] = useState(false);
    const note = useRef<HTMLTextAreaElement>(null);
    const lines = approvalMechanics({ grants, arrival, ...(always ? { always: always.program } : {}), ...(filesRule ? { filesRule } : {}), ...(tool ? { tool } : {}), ...(render ? { render } : {}) });
    if (also) lines.push(also);
    const list = <ul class="appr-why-list">{lines.map((l) => <li key={l}>{l}</li>)}</ul>;
    const hold = useAnswerHold(own);
    const held = heldBy || hold.held;
    // An answer button's gate, for EVERY answer of the row: held, or refused by the hold or the guard, a press does nothing.
    const gated = (extra: string, tip: string | undefined, act: () => void, off = held) => ({
        class: `appr-btn ${extra}${off ? " held" : ""}${held ? " hold" : ""}`,
        ...(off ? { "aria-disabled": "true" as const } : {}),
        ...(tip ? cursorTipOn(tip) : {}),
        onPointerDown: (e: PointerEvent) => { hold.down(e); guard?.down(e); },
        onClick: (e: MouseEvent) => {
            const begun = !guard || guard.ok(e), open = hold.ok(e);   // both forget the press, whichever refuses it
            if (off || !begun || !open) return;
            act();
        },
    });
    return (
        <>
            <div class="appr-row" ref={hold.row}>
                <button class="appr-info" aria-label="What these choices do" aria-haspopup="dialog" aria-expanded={why}
                    {...cursorTipOn(list)} onClick={() => setWhy(true)}><IconInfo /></button>
                {clock}
                <span class="sp" />
                {/* DENY SPLITS, the way Continue does: the plain press is the common answer and stays one click, and
                    the chevron is where the rarer, wordier one lives. A bare refusal tells the model nothing, so it
                    guesses — often by trying the same thing a slightly different way. A sentence is what turns a
                    denial into a redirection, and the contract has carried `feedback` the whole time. */}
                {/* A card that can only be refused (a python_install the verdict refused) offers no approving control. */}
                {dismissOnly ? <button {...gated("no pkg-dismiss", undefined, () => decide(false))} aria-label="Dismiss">Dismiss</button>
                : arrival === "deny" ? <>
                    <button {...gated("no", undefined, () => decide(false))}>End run</button>
                    <button {...gated("yes", undefined, () => decide(true))}>Go back</button>
                </> : <>
                {rest ? <button {...gated("task-ask-rest", tips?.rest, rest.answer)}>{rest.label}</button> : null}
                <span class="appr-deny-wrap">
                    <button {...gated("no", tips?.deny, () => decide(false))}>Deny</button>
                    <button {...gated("no appr-deny-more", undefined, () => setSaying(true))} aria-label="Deny with a message" aria-haspopup="dialog"><IconChevron /></button>
                </span>
                <button {...gated("yes", tips?.approve, () => decide(true), held || wait)}>{filesRule ? "This session" : approvalWords(tool, render)?.yes ?? "Approve"}</button>
                {filesRule?.always ? <button {...gated("yes remember appr-always", undefined, () => decide(true, true), held || wait)}>Always</button> : null}
                {grants ? <button {...gated("yes remember", undefined, () => decide(true, true), held || wait)}>Keep</button> : null}
                {always ? <button {...gated("yes remember appr-always", undefined, always.allow, held || wait)}>Always allow <VisibleText text={always.program} line /></button> : null}
                </>}
            </div>
            {saying ? (
                <Dialog onClose={() => setSaying(false)} labelledBy="appr-say-h" initialFocus={note}
                    onSubmit={() => { const t = note.current?.value.trim(); setSaying(false); decide(false, false, t || undefined); }}>
                    <h2 id="appr-say-h">Deny, and say why</h2>
                    <p>The run carries on, and the model is told this instead of only that it was refused — so it can try
                        something else rather than guess at a bare no.</p>
                    <textarea ref={note} class="chat-dialog-field appr-say" rows={3}
                        placeholder="Not that site — use the fare rules page on the airline's own domain." />
                    <div class="chat-dialog-actions">
                        <button type="button" class="btn" onClick={() => setSaying(false)}>Cancel</button>
                        <button type="submit" class="btn primary">Deny with this</button>
                    </div>
                </Dialog>
            ) : null}
            {why ? (
                <Dialog onClose={() => setWhy(false)} labelledBy="appr-why-h">
                    <h2 id="appr-why-h">What these choices do</h2>
                    <div class="appr-why">{list}</div>
                    <div class="chat-dialog-actions">
                        <button type="button" class="btn" onClick={() => setWhy(false)}>Close</button>
                    </div>
                </Dialog>
            ) : null}
        </>
    );
}
