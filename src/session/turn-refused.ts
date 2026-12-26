// turn-refused.ts — the error of a person's message or Continue whose turn was refused before it was hosted, with the reason the person reads.

/** A turn refused before it was hosted: nothing of it arrived, so the command can be sent again. Its message is the reason. */
export class TurnRefused extends Error {
    constructor(reason: string) { super(reason); this.name = "TurnRefused"; }
}

/** The sentence for a message sent from the chat page, which is on no tab of the run's, when the run changed tabs while
 *  the message was on its way. */
export const RUN_CHANGED_TABS = "This session changed tabs while your message was being sent, so the message was not sent. Send it again.";

/** The same for the chat page's Continue, which carries no message. */
export const RUN_CHANGED_TABS_CONTINUE = "This session changed tabs before it could go on. Press Continue again.";

/** The sentence for a message or a Continue a Stop took back while it was on its way, by which Stop and what it took. */
export const STOPPED = {
    all: { send: "Your message was not sent: you stopped all runs.", continue: "The run was not continued: you stopped all runs." },
    session: { send: "Your message was not sent: you stopped this session.", continue: "The run was not continued: you stopped this session." },
} as const;

/** The refusals that are whole sentences by themselves: the chat page shows one of exactly these with nothing before it. */
export const WHOLE_REFUSALS: ReadonlySet<string> = new Set([RUN_CHANGED_TABS, RUN_CHANGED_TABS_CONTINUE, ...Object.values(STOPPED.all), ...Object.values(STOPPED.session)]);
