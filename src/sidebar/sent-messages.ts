// sent-messages.ts — the messages a box of ours sent and emptied itself for, so one the worker does not take comes back.

// The host answers a message only when the worker refused it (`__mlNotTaken`), so nothing says one was taken: the last few
// are kept, by the number each went out with, and the oldest goes when a new one comes.

const KEPT = 8;
const kept = new Map<number, (reason: string) => void>();   // state: ui — until newer messages push it out
let next = 0;   // state: plumbing — the number of the last message

/**
 * Keep how a message goes back into its box.
 * @param putBack puts the text and what was attached back where the person can send it again, with the reason it came back
 * @returns the number to send with the message, as `sent`
 */
export function messageSent(putBack: (reason: string) => void): number {
    kept.set(++next, putBack);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
    return next;
}

/** The worker did not take the message sent as `sent`: put it back, once. */
export function messageRefused(sent: unknown, reason: string): void {
    const putBack = typeof sent === "number" ? kept.get(sent) : undefined;
    if (!putBack) return;
    kept.delete(sent as number);
    putBack(reason);
}
