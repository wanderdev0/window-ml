// files-preview.ts — the fixed sentences `files.preview` answers with, for the shelf's half and a mount's alike.

/** Every refusal `files.preview` may carry: fixed text, never a path, a name, a size or a byte of the file. */
export const PREVIEW_SENTENCE = {
    hidden: "this file is hidden",
    noSuchFile: "no such file",
    notAFile: "not a file",
    shared: "this file cannot be read: its name is shared by two entries",
    hub: "previews are shown only on the device that holds the files",
    noRuntime: "this runtime shows no previews",
    busy: "busy reading previews, try again",
} as const;
