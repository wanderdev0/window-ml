// task-ask-deck.ts — the task-ask deck's pure rules: which task's card is in front and the order behind it, when a press on a card's button may send, and the time left a card shows.

// The deck (docs/spec/ASYNC_CALLS.md, "The card") holds one card per task with a waiting ask, at the bottom of the run.
// The front card never changes under the person's pointer: an arrival goes to the back, the front keeps its place while
// it still waits, and only when it leaves does the least time left pick the new front. Every rule here is a function of
// the worker's events and the clock, plus the one piece of ui state `prevFront`, which a reloaded panel rebuilds by
// passing `undefined`.

import type { HeldTaskAsk } from "./task-asks";

/** How long the deck's buttons ignore input after its front card changes by anything other than the person's own move. */
export const DECK_INPUT_HOLD_MS = 400;

const expiryOf = (a: HeldTaskAsk): number => (typeof a.expiresAt === "number" && Number.isFinite(a.expiresAt) ? a.expiresAt : Infinity);
const raisedOf = (a: HeldTaskAsk): number => (typeof a.raisedAt === "number" && Number.isFinite(a.raisedAt) ? a.raisedAt : Infinity);
/** Raise order: raisedAt, then id. */
const byRaise = (x: HeldTaskAsk, y: HeldTaskAsk): number => raisedOf(x) - raisedOf(y) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/**
 * The deck's cards, front first: one per task, that task's earliest-raised waiting ask (a later one waits behind it in
 * the worker and takes the same card when it settles). The task `prevFront` stays in front while it still has a waiting
 * ask; otherwise the front is the least `expiresAt` (one with none sorts last), ties by raise order. Behind the front,
 * raise order, so an arrival goes to the back.
 * @param asks the run's held task asks, in any order
 * @param prevFront the task id in front before this change; `undefined` for a new deck or a reloaded panel
 * @returns the cards' asks, front first
 */
export function deckOrder(asks: readonly HeldTaskAsk[], prevFront: string | undefined): HeldTaskAsk[] {
    const firstOfTask = new Map<string, HeldTaskAsk>();
    for (const a of [...asks].filter((a) => a.state === "pending" && !a.refused).sort(byRaise)) {
        if (!firstOfTask.has(a.task.id)) firstOfTask.set(a.task.id, a);
    }
    const cards = [...firstOfTask.values()];   // in raise order
    if (!cards.length) return [];
    const front = (prevFront !== undefined ? firstOfTask.get(prevFront) : undefined)
        ?? cards.reduce((best, a) => (expiryOf(a) < expiryOf(best) ? a : best));   // reduce keeps the earlier on a tie: raise order
    return [front, ...cards.filter((a) => a !== front)];
}

/** The deck's front card as the hold reads it: which ask, when it became the front, and whether the person moved it there. */
export interface DeckFront { askId: string; changedAt: number; byPerson: boolean }

/**
 * Whether a click on a card's button may send its answer: it must have begun (pointerdown) on the card that is still in
 * front, and, when that card came to the front by anything other than the person's own move, at least
 * {@link DECK_INPUT_HOLD_MS} after it did.
 * @param click the ask id captured at pointerdown (`undefined` for a click with none) and when the click landed
 * @param front the deck's front now
 */
export function deckAccepts(click: { askId: string | undefined; at: number }, front: DeckFront): boolean {
    if (click.askId === undefined || click.askId !== front.askId) return false;
    return front.byPerson || click.at - front.changedAt >= DECK_INPUT_HOLD_MS;
}

/**
 * The time left a card shows: whole minutes rounded up from a minute up, whole seconds rounded up under it, and `null`
 * at or past `expiresAt` (the card has no buttons then) or when `expiresAt` is not a finite number.
 * @param expiresAt the ask's own expiry
 * @param now the clock
 */
export function deckTimeLeft(expiresAt: unknown, now: number): string | null {
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
    const ms = expiresAt - now;
    if (ms <= 0) return null;
    return ms >= 60_000 ? `${Math.ceil(ms / 60_000)} min left` : `${Math.ceil(ms / 1000)} s left`;
}
