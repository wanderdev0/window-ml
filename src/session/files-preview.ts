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
    /** a mount's file over the host's fetch cap: no byte of it can be read, the start included (ruled 2026-12-21) */
    tooLarge: "too large to preview",
    path: "path is a file under /files/, written without a leading slash",
    max: "max is a whole number of bytes, at least 1",
    /** `sheet` that is no sheet of the file, whatever was sent; it repeats nothing from the request or the file */
    sheet: "there is no such sheet in this file",
    /** an element among a sheet's rows that the reader does not know: leaving it out could leave out values */
    sheetUnread: "this sheet holds something the preview does not read",
    unavailable: "the file could not be read",
} as const;
