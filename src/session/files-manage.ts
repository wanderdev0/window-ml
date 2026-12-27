// files-manage.ts — the fixed sentences and answer shapes of the person's file commands, `files.delete` and `files.rename` (docs/spec/FILE_MANAGE.md).

import { inMount, isFilePath } from "./mount-path";
import { NEW_NAME_SENTENCE } from "./new-name";

/** Every refusal `files.delete` and `files.rename` may carry: fixed text, never a path, a name or a reader's own words. */
export const MANAGE_SENTENCE = {
    hub: "This runtime manages files only from this browser.",
    noRuntime: "this runtime changes no files",
    path: "path is a file or folder under /files/agent/, written without a leading slash",
    missing: "no such file or folder",
    /** the no-replace refusal: a file, an empty folder or a folder with files is already at the new path */
    taken: "something is already at the new path",
    noFolder: "no such folder in this session's files",
    inside: "a folder cannot be moved into itself",
    hidden: "Show this file before you rename it: the rule that hides it would not follow the new name.",
    /** a new name with a character no new name may hold (new-name.ts); the model's own calls carry the same words */
    name: NEW_NAME_SENTENCE,
    reserved: "That name is reserved.",
    shared: "That name could be read as another file's.",
    changed: "the files changed while this ran; nothing was changed by it",
    unavailable: "The session's files could not be changed.",
} as const;

/** A failure kind the two commands answer with. */
export type ManageFail = "invalid" | "not-found" | "conflict" | "forbidden" | "unsupported" | "unavailable";
/** What a delete removed: files and folders, the named one included, and how many of the files were hidden. */
export interface FilesDeleted { files: number; folders: number; hidden: number }
/** An answer: what the command did, or its failure kind with its fixed sentence. */
export type ManageAnswer<T> = { ok: T } | { fail: ManageFail; message: string };

/** Is `p` one attachment, `attached/<handle>/<name>` and nothing shorter or longer: all the person may delete there. A name is
 *  as it was attached, so one no new file may take (a backslash in it) can still be deleted; it is only ever compared. */
export function isAttachedFilePath(p: unknown): p is string {
    return inMount(p) && p.startsWith("attached/") && p.split("/").length === 3;
}

/** Is `p` a path the person may change: a file or folder under `agent/`, never `agent/` itself. */
export function isAgentPath(p: unknown): p is string {
    return isFilePath(p) && p.startsWith("agent/");
}

/**
 * The answer to a model's change under `attached/` that is not the delete of one file: no grant gives it (FILE_MANAGE.md,
 * "The `files-edit` consumer").
 * @param op what the call asked for, one of a fixed set of words
 */
export const attachedOpRefusal = (op: string): { fail: "forbidden"; message: string } =>
    ({ fail: "forbidden", message: `${op} is not available under attached/; only a delete can be granted there.` });
