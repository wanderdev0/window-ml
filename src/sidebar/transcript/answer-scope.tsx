// answer-scope.tsx — whether this device may answer a session's approvals, and the line a card draws where it may not.

import type { ComponentChildren } from "preact";
import { services } from "../services";
import { VisibleText } from "../visible-text";

/**
 * Whether this surface draws the answers of a session's approvals. A host without the member draws them.
 * @param session the run, absent where it cannot be answered from here at all
 * @returns true, or the name of the runtime this device may only watch
 */
export const answersHere = (session: string | undefined): true | { runtime: string } => (session && services().answersApprovals?.(session)) || true;

/**
 * Whether an answer pressed now is taken. Asked at the press: the grant can go between the drawing and the press, and an
 * answer that is not taken marks nothing decided, folds nothing and sends nothing. The redraw puts the line in place.
 * @param session the run
 * @returns false on a device that may now only watch
 */
export const mayAnswerNow = (session: string | undefined): boolean => answersHere(session) === true;

/**
 * An approval card's answers or, for a device that may only watch the runtime, the line that says so in their place.
 * Presentation only: the runtime refuses such an answer itself. With no answers to replace it draws nothing.
 * @gallery none draws its children, or one line only on a host that says the device may only watch
 * @param session the run
 * @param children the answers
 */
export function AnswerScope({ session, children }: { session: string | undefined; children?: ComponentChildren }) {
    const may = answersHere(session);
    if (may === true || !children) return <>{children}</>;
    return <span class="appr-dead appr-watch">This device may watch sessions on <VisibleText text={may.runtime} line />, not answer their calls.</span>;
}
