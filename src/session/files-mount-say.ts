// files-mount-say.ts — the fixed sentences `files.list`, `files.thumbnail` and `files.preview` answer about a folder on disk, apart from the code that reads one, so the chat page can tell them apart without bundling it.

/** The fixed sentences of the mount half: never a path, a name, a size or a byte of a file. */
export const MOUNT_SENTENCE = {
    unknown: "no such folder: list the roots again",
    cursor: "this cursor is not one this listing gave",
    notConnected: "the folder's host is not connected",
    busy: "the folder could not be opened now, try again",
    notAFolder: "not a folder",
    noSuchFolder: "no such folder",
    pageFull: "too many previews for one page: list the folder again",
    protected: "this file is protected",
    unavailable: "the folder could not be read",
} as const;
