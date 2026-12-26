// card-answers.tsx — the corner card's answer row: its buttons under the shared hold (transcript/answer-hold.ts), and the line that says how its keys are reached.

import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { InvocationInfo } from "../../contract/contract-server";
import { useAnswerHold } from "../transcript/answer-hold";
import { toHost } from "../parent-channel";
import { cardActed, cardReached } from "./card-acted";
import { composerOpen, isPendingGate, selectedRun } from "./card-state";

/** The attributes of one answer button: its class, whether it is held, and what a press of it does. */
export type AnswerButton = (kind: string, act: () => void, off?: boolean) => {
    class: string; "aria-disabled"?: "true"; onPointerDown: (e: PointerEvent) => void; onClick: (e: MouseEvent) => void;
};

/**
 * The row, its hold starting when it is drawn: give it a key of the approval's, so that the next one starts its own.
 * @param children draws the buttons, each with the attributes `button` returns for it
 */
export function CardAnswers({ children }: { children: (button: AnswerButton) => ComponentChildren }) {
    const hold = useAnswerHold(false);
    const button: AnswerButton = (kind, act, off = false) => ({
        class: `appr-btn ${kind}${off || hold.held ? " held" : ""}${hold.held ? " hold" : ""}`,
        ...(off || hold.held ? { "aria-disabled": "true" as const } : {}),
        onPointerDown: hold.down,
        onClick: (e) => {
            const open = hold.ok(e);   // forgets the press, whichever refuses it
            if (!off && open) act();
        },
    });
    return <div class="card-foot-row" ref={hold.row}>{children(button)}</div>;
}

/** Whether an answer row of the card is held now: its keys then answer nothing either. */
export const answersHeld = (): boolean => !!document.querySelector(".card-app .appr-btn.hold");

/**
 * The command shortcut was pressed. With an approval on the card that the person has not come to yet it brings them there
 * and answers nothing; otherwise it is the command bar's.
 * @returns whether it was the card's
 */
export function cardKeyTaken(): boolean {
    const run = selectedRun();
    if (composerOpen.value || cardActed.value || !run?.steps?.some((st) => isPendingGate(run.hash, st))) return false;
    cardReached();
    toHost({ __mlSidebarCardFocus: true });   // the focus is here already: the shell remembers whose it was
    return true;
}

/** The shortcut that brings the person to the card, as bound in this browser; "" when none is, or not known yet. */
function useCardShortcut(): string {
    const [key, setKey] = useState("");
    useEffect(() => {
        let gone = false;
        try {
            chrome.runtime.sendMessage({ type: "GET_INVOCATION", payload: {} }, (r: { data?: InvocationInfo } | undefined) => {
                void chrome.runtime.lastError;
                if (!gone && typeof r?.data?.shortcut === "string") setKey(r.data.shortcut);
            });
        } catch { /* context gone */ }
        return () => { gone = true; };
    }, []);
    return key;
}

/**
 * A key's hint, seen only while the key works. Its room is kept, or a press that makes the keys work would move the button
 * under it, and a button that moves starts its hold again.
 */
export function KeyHint({ on, children }: { on: boolean; children: ComponentChildren }) {
    return <kbd class={`kb${on ? "" : " off"}`} aria-hidden={on ? undefined : "true"}>{children}</kbd>;
}

/** While the card's keys accept nothing yet: which key brings the person to it. Read out when the card appears, too. */
export function CardKeysLine() {
    const key = useCardShortcut();
    return (
        <>
            <span class="appr-said" role="status">{key ? `Approval needed. Press ${key} to answer with the keyboard.` : "Approval needed."}</span>
            {key ? <span class={`appr-keys${cardActed.value ? " off" : ""}`} aria-hidden="true"><kbd class="kb">{key}</kbd> to use keys</span> : null}
        </>
    );
}
