// snap-page.ts — slice 0's host page in the scratch extension: spawns one snap-worker per job, serves its /files, keeps the images.
//
// Stands where offscreen.ts stands for the product worker: the interrupt buffer posted first, then `/files` (the
// product's own `serveFiles` over a channel of GENERATED files, never a real session's), then the job. The images stay
// in this page's memory between a make and its restores; the Node driver (chrome-harness.mjs) reads only the results.

import { allocFilesShared, serveFiles } from "../../../src/python/files-wire";
import type { FilesChannel, FileStat } from "../../../src/python/files-reader";

const te = new TextEncoder();
/** The generated tree the mount serves: an attachment and a file the run made. */
function fixtureFiles(): Map<string, Uint8Array> {
    const rows = ["k,v", ...Array.from({ length: 200 }, (_, i) => `${i % 7},${i * 1.5}`)].join("\n") + "\n";
    return new Map([["attached/h1/data.csv", te.encode(rows)], ["agent/notes.txt", te.encode("generated fixture\n")]]);
}

/** A channel over an in-memory tree: enough of FilesChannel for the mount to list, stat, open and read, and to write under agent/. */
function memChannel(): FilesChannel {
    const files = fixtureFiles();
    const fds = new Map<number, string>(), writes = new Map<number, { path: string; buf: Uint8Array }>();
    let next = 3, txn = 1;
    const dirs = () => { const d = new Set([""]); for (const p of files.keys()) { const parts = p.split("/"); for (let i = 1; i < parts.length; i++) d.add(parts.slice(0, i).join("/")); } return d; };
    const st = (path: string): FileStat => {
        const f = files.get(path);
        if (f) return { kind: "file", size: f.length, mtimeMs: 0, birthtimeMs: 0, hidden: false, readonly: !path.startsWith("agent/") };
        if (dirs().has(path)) return { kind: "dir", size: 0, mtimeMs: 0, birthtimeMs: 0, hidden: false, readonly: path !== "agent" && !path.startsWith("agent/") };
        throw { code: "ENOENT", syscall: "stat", path, message: `no such file '${path}'` };
    };
    return {
        home: "/files/agent",
        setSession() {},
        async stat(p) { return st(p); },
        async opendir(p) {
            if (st(p).kind !== "dir") throw { code: "ENOTDIR", syscall: "opendir", path: p, message: "not a directory" };
            const pre = p ? p + "/" : "", names = new Set<string>();
            for (const k of [...files.keys(), ...dirs()]) if (k.startsWith(pre) && k !== p) names.add(k.slice(pre.length).split("/")[0]);
            return { entries: [...names].sort().map((name) => ({ name, ...st(pre + name) })) };
        },
        async open(p) { st(p); const fd = next++; fds.set(fd, p); return { fd, size: files.get(p)!.length, version: "1" }; },
        async read(fd, position, length, dest) { const f = files.get(fds.get(fd) ?? writes.get(fd)?.path ?? ""); if (!f) throw { code: "EBADF", syscall: "read", message: "bad fd" }; const s = f.subarray(position, position + length); dest.set(s); return s.length; },
        async fstat(fd) { return st(fds.get(fd) ?? writes.get(fd)!.path); },
        async close(fd) { fds.delete(fd); },
        async statfs() { return { quota: 64 << 20, used: 0, browserFree: null }; },
        async begin() { return txn++; },
        async openWrite(path) { const wfd = next++; writes.set(wfd, { path, buf: new Uint8Array(0) }); return { wfd, size: 0 }; },
        async write(wfd, position, bytes) { const w = writes.get(wfd)!; const n = new Uint8Array(Math.max(w.buf.length, position + bytes.length)); n.set(w.buf); n.set(bytes, position); w.buf = n; },
        async truncate(wfd, length) { const w = writes.get(wfd)!; w.buf = w.buf.slice(0, length); },
        async closeWrite(wfd) { const w = writes.get(wfd)!; files.set(w.path, w.buf); writes.delete(wfd); },
        async rename(from, to) { const f = files.get(from); if (f) { files.set(to, f); files.delete(from); } },
        async unlink(p) { files.delete(p); },
        async mkdir() {},
        async rmdir() {},
        async commitTx() {},
        async abortTx() {},
        dispose() {},
    } as FilesChannel;
}

/** Images by key, compressed as the worker made them. */
const images = new Map<string, Uint8Array>();
/** The marks the worker posted (take and restore start and end, wall clock), for the driver's memory samples. */
const marks: Array<{ mark: string; at: number; key: string }> = [];

/**
 * One job in a fresh worker. `keep` names the image a make produces; `image` names the one a restore reads.
 * @returns the worker's result, without image bytes
 */
async function snap(job: Record<string, any>, keep?: string, image?: string): Promise<unknown> {
    const w = new Worker(new URL("snap-worker.js", location.href), { name: "readonly" });
    const ended = new Promise<any>((resolve) => {
        let served: ReturnType<typeof serveFiles> | null = null;
        if (job.files) {
            const shared = allocFilesShared();
            served = serveFiles(shared, memChannel());
            w.postMessage({ filesShared: shared, filesHome: "/files/agent" });
        }
        w.onmessage = (e) => {
            const d = e.data;
            if (served?.handle(d)) return;
            if (d?.mark) { marks.push({ mark: d.mark, at: d.at, key: keep ?? image ?? "" }); return; }
            if (d?.done) resolve(d);
        };
        w.onerror = (e) => resolve({ out: { ok: false, workerError: String(e.message) } });
    });
    if (typeof SharedArrayBuffer === "function") w.postMessage({ interruptBuffer: new Int32Array(new SharedArrayBuffer(8)) });
    const sent = { ...job } as Record<string, any>;
    if (image) { const img = images.get(image); if (!img) return { ok: false, error: `no image ${image}` }; sent.image = img.slice(); }
    w.postMessage({ job: sent });
    const d = await ended;
    w.terminate();
    if (keep && d.image) images.set(keep, d.image);
    return d.out;
}

/** The restart item: an image's bytes in IndexedDB, so a second browser launch on the same profile can read them. */
const idb = () => new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open("snap-restart", 1); r.onupgradeneeded = () => r.result.createObjectStore("i"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function saveImage(k: string) { const img = images.get(k); if (!img) throw new Error(`no image ${k}`); const db = await idb(); await new Promise<void>((res, rej) => { const t = db.transaction("i", "readwrite", { durability: "strict" }); t.objectStore("i").put(img, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); }); db.close(); return img.length; }
async function loadImage(k: string) { const db = await idb(); const v = await new Promise<Uint8Array>((res, rej) => { const r = db.transaction("i").objectStore("i").get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); db.close(); if (!v) throw new Error(`no stored image ${k}`); images.set(k, v); return v.length; }
Object.assign(globalThis, { saveImage, loadImage });

Object.assign(globalThis, {
    snap,
    dropImage: (k: string) => images.delete(k),
    takeMarks: () => marks.splice(0),
    env: () => ({ ua: navigator.userAgent, coi: (globalThis as any).crossOriginIsolated, sab: typeof SharedArrayBuffer === "function", cores: navigator.hardwareConcurrency, deviceMemory: (navigator as any).deviceMemory ?? null }),
});
document.title = "snap-ready";
