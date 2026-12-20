// held-notice.ts — what Settings says when the process host is not keeping its record of hidden files (`hello.held`).

// window-ml-host 0.13.1 (src/held.rs) keeps a record of the files a call hid, so that a hidden file stays hidden after
// the host restarts even when the link or name that hid it was renamed, removed or pointed elsewhere. `hello.held` says
// whether that record is kept. This module turns it into the one line Settings shows; the strings live only here.
import type { HostHello } from "./host-protocol";

/** The first sentence, by the host's `held.why`. */
const HELD_WHY: Readonly<Record<string, string>> = Object.freeze({
    unreadable: "The host can't save its record of hidden files.",
    corrupt: "The host's record of hidden files is damaged and was left alone.",
    newer: "The host's record of hidden files was written by a newer host and was left alone.",
});

/** The first sentence when `held.why` is `null`: there is no state folder (no HOME and no WMLHOST_STATE_DIR). */
export const HELD_NO_FOLDER = "The host has no folder to save its record of hidden files in.";

/** The first sentence for any other shape: a `why` this build does not know, or a `held` that is not the record's shape. */
export const HELD_DEFAULT = "The host is not keeping its record of hidden files.";

/** The second sentence, always: what not keeping the record means for the person. */
export const HELD_CONSEQUENCE = "A hidden file can become readable after the host restarts if a link or name that hid it was renamed, removed or pointed elsewhere.";

/**
 * The Settings notice for a host that is not keeping its record of hidden files, or `null` when there is nothing to say:
 * `held` absent (a host older than 0.13.1, which has no record) or exactly `{ kept: true }`. Every other shape gives the
 * notice, the default sentence included: a host that says anything but "kept" is not believed to keep it.
 * @param hello the host's hello, or nothing when none was received
 */
export function heldNotice(hello: Pick<HostHello, "held"> | null | undefined): string | null {
    if (!hello || !("held" in hello) || hello.held === undefined) return null;
    const held: unknown = hello.held;
    if (held && typeof held === "object" && (held as { kept?: unknown }).kept === true) return null;
    const why = held && typeof held === "object" ? (held as { why?: unknown }).why : undefined;
    const first = why === null ? HELD_NO_FOLDER : typeof why === "string" && Object.hasOwn(HELD_WHY, why) ? HELD_WHY[why] : HELD_DEFAULT;
    return `${first} ${HELD_CONSEQUENCE}`;
}
