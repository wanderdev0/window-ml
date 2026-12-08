// shared-packages.ts — `/shared/packages`, the installed packages' one copy, read-only to every cell.
//
// FILE_ATTACHMENTS.md, "`/shared/packages/`": site-packages becomes `/shared/packages`, with the old path a link to it,
// so a traceback names the path `ml.fs` and the viewer open. In the readonly worker the tree, `/shared` and the link
// are then MARKED: a write, create, rename, delete, mode change, time change or truncate there fails with EROFS, and
// `stat` reports 0444 files in 0555 directories, so the listing and the refusal agree. The one writer is `put`, which
// opens a window, writes files a wheel was already unpacked to in memory (pkg-archive.ts `unpackWheel`), and closes it.
// The window runs no Python: its body is Emscripten FS calls only, with no await, so no cell, gc callback, audit hook
// or patched module can run while it is open, and it holds no fd when it closes. It takes bytes, never a function, so
// no caller can put Python inside it.

/** Where the installed packages live once `sharePackages` has run. */
export const SHARED_PACKAGES = "/shared/packages";

/** The marks and the writer window, kept on FS itself: one per Emscripten instance, however often this runs. */
type ReadOnlyState = { marked: WeakSet<object>; writing: number };

/**
 * Wrap the FS's permission checks once: a write on a marked node is EROFS, a marked node cannot be removed or renamed
 * from its directory, and inside the writer window a marked node may be written, created in and truncated.
 * @param FS Emscripten's FS
 * @param EROFS the errno to answer
 * @returns the state the wrappers read
 */
function readOnlyState(FS: any, EROFS: number): ReadOnlyState {
    if (FS.__wmlReadOnly) return FS.__wmlReadOnly;
    // state: plumbing — the marked nodes die with the FS, as the files they mark do.
    const state: ReadOnlyState = FS.__wmlReadOnly = { marked: new WeakSet(), writing: 0 };
    const nodePermissions = FS.nodePermissions;
    // Every permission check goes through `FS.nodePermissions` (open for write, create, delete, rename onto or out of a
    // directory, truncate, `access`). A marked node's mode lacks its write bits, so without this the answer is EACCES.
    FS.nodePermissions = function (node: any, perms: string) {
        if (state.marked.has(node) && perms.includes("w")) return state.writing ? 0 : EROFS;
        return nodePermissions.call(this, node, perms);
    };
    // A rename within one directory, and the removal of a directory's entry, check only the directory: `/shared` and the
    // old path's link sit in directories that are not marked, so the entry itself is pinned here. `put` deletes nothing,
    // so a marked node is never removed, inside the window or out of it.
    const mayDelete = FS.mayDelete;
    FS.mayDelete = function (dir: any, name: string, isdir: boolean) {
        let node: any = null;
        try { node = FS.lookupNode(dir, name); } catch { /* its own errno comes from the real check */ }
        if (node && state.marked.has(node)) return EROFS;
        return mayDelete.call(this, dir, name, isdir);
    };
    return state;
}

/** Each node_ops table, and the read-only copy of it a marked node gets. */
const readOnlyOps = new WeakMap<object, object>(); // state: cache — derived from the ops tables, rebuilt on demand

/**
 * The read-only copy of a node's ops: `setattr` (chmod, chown, utime, truncate) checks no permission, so it refuses here.
 * @param ops the node's own ops
 * @param state the marks and the window
 * @param FS Emscripten's FS
 * @param EROFS the errno
 * @returns ops that inherit everything else from `ops`
 */
function opsFor(ops: any, state: ReadOnlyState, FS: any, EROFS: number): any {
    let ro: any = readOnlyOps.get(ops);
    if (ro) return ro;
    ro = Object.create(ops);
    if (ops.setattr) ro.setattr = function (node: any, attr: unknown) {
        if (!state.writing) throw new FS.ErrnoError(EROFS);
        return ops.setattr.call(this, node, attr);
    };
    readOnlyOps.set(ops, ro);
    return ro;
}

/**
 * Mark a node and everything under it read-only: files 0444, directories 0555, a link kept as it is. Nodes already
 * marked are passed over, so marking again after an install costs the new files only.
 * @param FS Emscripten's FS
 * @param EROFS the errno
 * @param node the top of the tree
 * @returns how many nodes it marked
 */
function markTree(FS: any, EROFS: number, node: any): number {
    const state = readOnlyState(FS, EROFS);
    let n = 0;
    const stack = [node];
    while (stack.length) {
        const nd = stack.pop();
        if (FS.isDir(nd.mode)) for (const k of Object.keys(nd.contents ?? {})) stack.push(nd.contents[k]);
        if (state.marked.has(nd)) continue;
        if (FS.isDir(nd.mode)) nd.mode = (nd.mode & ~0o777) | 0o555;
        else if (FS.isFile(nd.mode)) nd.mode = (nd.mode & ~0o777) | 0o444;
        nd.node_ops = opsFor(nd.node_ops, state, FS, EROFS);
        state.marked.add(nd);
        n++;
    }
    return n;
}

/**
 * Give every compiled library `loadPackage` already loaded its new path too. Emscripten finds a loaded or preloaded
 * library by the path string it was loaded under (`LDSO.loadedLibsByName`, `preloadedWasm`), never by the file, so an
 * import from `/shared/packages` would compile it again: pandas took twice as long to import (measured 2026-12-05).
 * @param mod Pyodide's Emscripten module
 * @param sitePackages the old path
 */
function aliasLoadedLibraries(mod: any, sitePackages: string): void {
    const from = sitePackages + "/";
    for (const table of [mod?.LDSO?.loadedLibsByName, mod?.preloadedWasm]) {
        if (!table) continue;
        for (const k of Object.keys(table)) if (k.startsWith(from)) table[SHARED_PACKAGES + "/" + k.slice(from.length)] ??= table[k];
    }
}

/** What `sharePackages` hands the worker. */
export type SharedPackages = {
    /** Where the packages are now: `/shared/packages`. */
    root: string;
    /**
     * Write `files` (paths relative to `root`, as `unpackWheel` gives them) with the tree writable, then mark what was
     * added; a file already there is written over. The window's only body: see the header. A throw from an FS call
     * leaves the files written before it in place, and they are marked as the window closes.
     */
    put(files: ReadonlyArray<readonly [string, Uint8Array]>): void;
};

/**
 * Move site-packages to `/shared/packages`, link the old path to it, point `sys.path` at the new one, and in the
 * readonly worker mark the tree, `/shared` and the link read-only. Run after every boot `loadPackage` and before any
 * import from the tree (a module keeps the path it was imported from).
 * @param py the Pyodide instance
 * @param sitePackages `site.getsitepackages()[0]`
 * @param readOnly mark it (the readonly worker); a full worker's cells hold `js` and with it the FS, so its marks would
 *   claim nothing
 * @returns the new root and the one writer
 */
export function sharePackages(py: any, sitePackages: string, readOnly: boolean): SharedPackages {
    const FS = py.FS;
    const EROFS: number = py.ERRNO_CODES.EROFS;
    FS.mkdir("/shared");   // writable until the move; the mark makes it 0555
    FS.rename(sitePackages, SHARED_PACKAGES);
    FS.symlink(SHARED_PACKAGES, sitePackages);
    aliasLoadedLibraries(py._module, sitePackages);
    py.runPython(`import sys, importlib\nsys.path[:] = [${JSON.stringify(SHARED_PACKAGES)} if p == ${JSON.stringify(sitePackages)} else p for p in sys.path]\nimportlib.invalidate_caches()`);
    const mark = () => {
        if (!readOnly) return;
        markTree(FS, EROFS, FS.lookupPath("/shared").node);
        markTree(FS, EROFS, FS.lookupPath(sitePackages, { follow: false }).node);
    };
    mark();
    return {
        root: SHARED_PACKAGES,
        put(files) {
            const state = readOnly ? readOnlyState(FS, EROFS) : null;
            if (state) state.writing++;
            try {
                for (const [rel, data] of files) {
                    const at = `${SHARED_PACKAGES}/${rel}`;
                    FS.mkdirTree(at.slice(0, at.lastIndexOf("/")));
                    // Not `FS.writeFile`: it has no `finally`, so a write that throws would leave its stream open after
                    // the window closes, an fd a cell could write the marked file through.
                    const stream = FS.open(at, "w");
                    try { FS.write(stream, data, 0, data.length); } finally { FS.close(stream); }
                }
            } finally {
                if (state) { state.writing--; mark(); }
            }
        },
    };
}
