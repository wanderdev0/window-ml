// deleted-slot.ts — whether the file a message shows was deleted since, and the line its place in the conversation and the exports say (docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows").
// Pure, with no `chrome` and no DOM: the transcript's file chip and the exports read this one copy.

import type { AttachedFileInfo } from "../contract/contract-run";
import type { DeletedFile } from "../pointers/file-pointer";

/** What an older message's file is matched by, of a file the session holds or held. */
export type SlotFile = Pick<DeletedFile, "id" | "name" | "size" | "turn">;

/**
 * The record of the deleted file a message's entry names, if it was deleted. An entry with an id is matched by it alone.
 * One stored before entries had ids is matched by turn, name and size over the held and the deleted files together, and
 * only when exactly one matches and that one is deleted: never a guess.
 * @param file the message's entry
 * @param turn the message's turn, 1-based
 * @param held the files the session still holds
 * @param deleted the records of the deleted ones
 * @param partial a list is not whole (`SessionAttachments.partial`): an entry without an id then matches nothing
 * @returns the record, or undefined when the file was not deleted or cannot be told
 */
export function slotDeleted(file: AttachedFileInfo, turn: number, held: readonly SlotFile[], deleted: readonly DeletedFile[], partial = false): DeletedFile | undefined {
    if (file.id !== undefined) return deleted.find((d) => d.id === file.id);
    if (partial) return undefined;
    const same = (f: SlotFile): boolean => f.turn === turn && f.name === file.name && f.size === file.bytes;
    const gone = deleted.filter(same);
    return gone.length === 1 && !held.some(same) ? gone[0] : undefined;
}

/** What a deleted file's place in the conversation says, in the reader's own time: "Deleted Dec 25, 2026, 3:03 PM by you." */
export const deletedLine = (d: Pick<DeletedFile, "at">): string =>
    `Deleted ${new Date(d.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} by you.`;
