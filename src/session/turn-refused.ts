// turn-refused.ts — the error of a person's message or Continue whose turn was refused before it was hosted, with the reason the person reads.

/** A turn refused before it was hosted: nothing of it arrived, so the command can be sent again. Its message is the reason. */
export class TurnRefused extends Error {
    constructor(reason: string) { super(reason); this.name = "TurnRefused"; }
}
