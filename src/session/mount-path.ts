// mount-path.ts — the shape of a path inside a session's `/files/` mount as a client may name one, shared by the commands that take a path (`files.list`, `files.thumbnail`).

/** Is `p` a path inside the mount: "" or segments with no empty, `.` or `..` one, no leading or trailing slash, no NUL. */
export function inMount(p: unknown): p is string {
    if (typeof p !== "string" || p.length > 4096 || p.includes("\0")) return false;
    return p === "" || p.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/** Is `p` the reserved `system` folder or in it: what window.ml keeps for the session, which a command that reads bytes
 *  refuses by the path alone (PYTHON_SNAPSHOT.md, "Deleting it"). */
export const isSystemPath = (p: string): boolean => p === "system" || p.startsWith("system/");

/** Is `p` the path of a FILE inside the mount: `inMount`, not the root, with no backslash and no `~` segment
 *  (FILE_THUMBNAILS.md, red-team property 3). A file a run named with either is still listed; it draws no picture. */
export function isFilePath(p: unknown): p is string {
    return inMount(p) && p !== "" && !p.includes("\\") && !p.split("/").includes("~");
}
