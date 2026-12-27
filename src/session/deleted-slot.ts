// deleted-slot.ts — whether the file a message shows was deleted since, and the line its place in the conversation and the exports say (docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows").
// Pure, with no `chrome` and no DOM: the transcript's file chip and the exports read this one copy.

import type { AttachedFileInfo } from "../contract/contract-run";
import type { DeletedFile } from "../pointers/file-pointer";

/** Whether a message's number is known: a whole number from 1. */
export const isTurn = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 1;

/** What an older message's file is matched by, of a file the session holds or held. */
export type SlotFile = Pick<DeletedFile, "id" | "name" | "size" | "turn">;

/**
 * The record of the deleted file a message's entry names, if it was deleted. An entry with an id is matched by it alone.
 * One stored before entries had ids is matched by turn, name and size over the held and the deleted files together, and
 * only when exactly one matches and that one is deleted: never a guess. A turn that is not a whole number from 1 is not
 * known, on either side: a message of no known turn matches nothing, and a file of none could be any message's of its
 * name and size, so it is never the match and leaves the others uncertain.
 * @param file the message's entry
 * @param turn the message's turn, 1-based, or undefined when the caller does not know it
 * @param held the files the session still holds
 * @param deleted the records of the deleted ones
 * @param partial a list is not whole (`SessionAttachments.partial`): an entry without an id then matches nothing
 * @returns the record, or undefined when the file was not deleted or cannot be told
 */
export function slotDeleted(file: AttachedFileInfo, turn: number | undefined, held: readonly SlotFile[], deleted: readonly DeletedFile[], partial = false): DeletedFile | undefined {
    if (file.id !== undefined) return deleted.find((d) => d.id === file.id);
    if (partial || !isTurn(turn)) return undefined;
    const could = (f: SlotFile): boolean => f.name === file.name && f.size === file.bytes && (f.turn === turn || !isTurn(f.turn));
    const gone = deleted.filter(could);
    return gone.length === 1 && gone[0]!.turn === turn && !held.some(could) ? gone[0] : undefined;
}

/** What a deleted file's place in the conversation says, in the reader's own time: "Deleted Dec 25, 2026, 3:03 PM by you.", or "by this run." */
export const deletedLine = (d: Pick<DeletedFile, "at" | "by">): string =>
    `Deleted ${new Date(d.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} by ${d.by === "run" ? "this run" : "you"}.`;
