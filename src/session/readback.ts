// readback.ts — the wait for a new worker's start: its saved session rows and its runs are read back from storage, and until
// then a session it holds reads as one that does not exist (docs/spec/SESSION_CONTRACT.md, "A command that arrives while the
// runtime starts").
//
// Pure over the promise it is handed; tests hand it their own and a short bound.
import type { CommandType } from "./session-host";

/** How long a command waits for the read-back before it is answered that the worker is still starting. */
export const READBACK_WAIT_MS = 10_000;

/** What a command past the bound is answered. It was not run. */
export const STILL_STARTING = "the extension's worker is still starting";

/** What a command on a session is answered when the saved sessions could not be read, and this worker does not hold it. */
export const SESSIONS_UNREAD = "this browser's saved sessions could not be read";

/**
 * Does a command read which sessions or runs this runtime holds, and so wait for the read-back? Total over the commands,
 * so a new one does not compile until it is classed.
 */
export const WAITS_FOR_READBACK: { readonly [C in CommandType]: boolean } = {
    "session.send": true, "session.cancel": true, "session.continue": true, "session.delete": true, "session.release": true,
    "session.pin": true, "session.rename": true, "session.model": true, "session.unarchive": true, "session.resume": true,
    "session.backfill": true, "sessions.list": true, "sessions.search": true, "approval.answer": true,
    "tab.screenshot": true,   // its target may be a session
    "chat.start": true, "agent.start": true, "side.call": true, "page.highlight": true, "policy.files": true,
    "files.list": true, "files.thumbnail": true, "files.image": true, "files.preview": true, "files.delete": true, "files.rename": true, "files.read": true,
    // The runtime, its tabs, its models, its devices and an upload's bytes: no session id is taken, and neither the index
    // nor the runs are read. An upload and the devices are the hub client's (hub-runtime.ts), which answers them itself.
    "runtime.info": false, "tabs.list": false, "tab.focus": false, "models.list": false, "storage.stats": false,
    "file.put": false, "file.have": false,
    "device.list": false, "device.renew": false, "device.revoke": false, "device.scopes": false,
};

/** How a wait ended: the read-back settled (read or not), or the bound passed first. */
export type ReadbackState = "settled" | "late";

/** The read-back of one worker's start. */
export interface Readback {
    /** null once it has settled (nothing to wait for), else a promise of how the wait ended */
    wait(): Promise<ReadbackState> | null;
    /** the same without the bound, for a caller with no answer to give meanwhile (a subscription) */
    settling(): Promise<ReadbackState> | null;
}

/**
 * Follow one start's read-back.
 * @param done settles when the rows and the runs are read back, or could not be
 * @param ms the bound of one wait
 * @returns the wait
 */
export function createReadback(done: Promise<unknown>, ms = READBACK_WAIT_MS): Readback {
    let over = false;   // state: plumbing — this worker's start, once
    const settled = done.catch(() => undefined).then((): ReadbackState => { over = true; return "settled"; });
    return {
        wait() {
            if (over) return null;
            return new Promise((answer) => {
                const timer = setTimeout(() => answer("late"), ms);
                void settled.then((s) => { clearTimeout(timer); answer(s); });
            });
        },
        settling: () => (over ? null : settled),
    };
}
