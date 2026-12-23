// fs-state-child.mjs — one Pyodide process of the python-snapshot filesystem measurement (section 8 of the README).
// Run by measure-snapshot.mjs (item fs-state), never by hand: `node --import tsx fs-state-child.mjs '<job json>'`. The job
// names the measurement (fs, mounts, lazy), the role (make, restore, norepl, replay), the core, the image's path and the
// result path. A make writes the whole HEAP8 as the image (no hiwire, table or fd repair: those are sections 1 to 5) and
// what it saw as the result; a restore boots the same core with the same hash seed in a fresh process, writes the image
// over memory and reports what the filesystem now holds. Nothing in the core is changed.

import fs from "node:fs";
import crypto from "node:crypto";

const job = JSON.parse(process.argv[2]);
const out = { job: { ...job }, ok: true };
const save = () => fs.writeFileSync(job.out, JSON.stringify(out, null, 1));
process.on("uncaughtException", (e) => { out.ok = false; out.uncaught = String(e?.stack || e).slice(0, 2000); save(); process.exit(3); });

const { loadPyodide } = await import(job.core + "/pyodide.mjs");
const py = await loadPyodide({ indexURL: job.core + "/", packageBaseUrl: job.core + "/", env: { PYTHONHASHSEED: "0" } });
const M = py._module, FS = M.FS;
const quiet = { messageCallback: () => {}, errorCallback: () => {} };
/** A Python expression's value as text, or the exception's last line. */
const tryp = (c) => { try { return "OK " + String(py.runPython(c)); } catch (e) { return "EXC " + String(e.message).split("\n").filter(Boolean).slice(-1)[0]; } };
/** Write the whole linear memory as the image. */
const writeImage = () => fs.writeFileSync(job.image, M.HEAP8);
/** Read the image over memory, growing it first when the image is larger. */
function overwriteMemory() {
    const img = fs.readFileSync(job.image);
    if (img.length > M.HEAP8.length) M.growMemory(img.length);
    M.HEAP8.set(new Uint8Array(img.buffer, img.byteOffset, img.length));
}
/** How many times `needle` occurs in the linear memory. */
function heapHits(needle) {
    const hay = Buffer.from(M.HEAP8.buffer, M.HEAP8.byteOffset, M.HEAP8.length);
    let n = 0, i = -1;
    while ((i = hay.indexOf(needle, i + 1)) >= 0) n++;
    return n;
}
/** Every directory, file and symlink under `p`, with the file's bytes (base64) so a restore can recreate it. */
function walk(p, acc) {
    for (const n of FS.readdir(p)) {
        if (n === "." || n === "..") continue;
        const q = (p === "/" ? "" : p) + "/" + n, st = FS.lstat(q);
        if (FS.isLink(st.mode)) acc.push({ p: q, t: "link", to: FS.readlink(q) });
        else if (FS.isDir(st.mode)) { acc.push({ p: q, t: "dir", mode: st.mode & 0o7777 }); walk(q, acc); }
        else if (FS.isFile(st.mode)) acc.push({ p: q, t: "file", mode: st.mode & 0o7777, b64: Buffer.from(FS.readFile(q)).toString("base64") });
    }
}
const probe = (p) => { const a = FS.analyzePath(p); return a.exists ? `present, ${FS.readFile(p).length} bytes` : "absent"; };

if (job.measure === "fs") {
    if (job.role === "make") {
        const marker = crypto.randomBytes(65536);
        out.mountsAtBoot = FS.mounts.map((m) => m.mountpoint);
        py.runPython(`
import os, json
os.makedirs("/tmp/sub", exist_ok=True)
os.chdir("/tmp/sub")
os.umask(0o027)
os.symlink("/tmp/r.txt", "/tmp/lnk")
with open("/tmp/r.txt", "w") as f: f.write("".join(f"line{i:04d}\\n" for i in range(2000)))
open("/tmp/a.txt", "wb").write(b"base-")
rf = open("/tmp/r.txt", "r"); head = [rf.readline() for _ in range(3)]; rf.read(5000)
rb = open("/tmp/r.txt", "rb"); rb.seek(1234); rb.read(10)
af = open("/tmp/a.txt", "ab"); af.write(b"flushed-"); af.flush(); af.write(b"UNFLUSHED-TAIL")
`);
        // The marker goes in through Python from a hex literal that is dropped again, so no Python object keeps its bytes.
        py.runPython(`open("/tmp/marker.bin", "wb").write(bytes.fromhex("${marker.toString("hex")}"))`);
        out.markerBytes = marker.length;
        out.heapBytes = M.HEAP8.length;
        out.heapHitsAfterWrite = heapHits(marker);
        out.heapHitsFirst32Bytes = heapHits(marker.subarray(0, 32));
        py.runPython(`KEEP = bytes.fromhex("${marker.toString("hex")}")`);
        out.heapHitsControlPythonHoldsCopy = heapHits(marker);
        out.markerReadsBackFromMemfs = Buffer.compare(Buffer.from(FS.readFile("/tmp/marker.bin")), marker) === 0;
        out.nodeContentsIsHeapBuffer = FS.lookupPath("/tmp/marker.bin").node.contents.buffer === M.HEAP8.buffer;
        out.cwd = FS.cwd();
        out.pyUmaskOctal = py.runPython("m = os.umask(0o027); oct(m)");
        out.streams = FS.streams.map((s, fd) => s && { fd, path: s.path, flags: s.flags, position: s.position }).filter((s) => s && s.fd >= 3);
        out.pyFds = JSON.parse(py.runPython("json.dumps({'rf': rf.fileno(), 'rb': rb.fileno(), 'af': af.fileno()})"));
        out.nextFd = FS.nextfd();
        const acc = [];
        walk("/tmp", acc); walk("/home/pyodide", acc);
        out.files = acc;
        out.tree = acc.map(({ b64, ...a }) => ({ ...a, bytes: b64 === undefined ? undefined : Buffer.from(b64, "base64").length }));
        writeImage();
        // The maker goes on: what the open files would read next, the truth a restore is compared with.
        out.expected = JSON.parse(py.runPython(`json.dumps({"rf_next": rf.readline(), "rb_read": rb.read(8).decode(), "rf_tell": rf.tell()})`));
    } else {
        const made = JSON.parse(fs.readFileSync(job.meta, "utf8"));
        out.before = { tmp: FS.readdir("/tmp").filter((n) => n !== "." && n !== ".."), cwd: FS.cwd(), nextFd: FS.nextfd(), mounts: FS.mounts.map((m) => m.mountpoint) };
        overwriteMemory();
        out.after = {
            markerFile: probe("/tmp/marker.bin"), tmp: FS.readdir("/tmp").filter((n) => n !== "." && n !== ".."), cwd: FS.cwd(), nextFd: FS.nextfd(),
            symlinkExists: FS.analyzePath("/tmp/lnk", true).exists,
            pyCwd: String(py.runPython("import os; os.getcwd()")), pyUmaskOctal: String(py.runPython("m = os.umask(0o022); os.umask(m); oct(m)")),
            pyFds: tryp("(rf.fileno(), rb.fileno(), af.fileno())"),
            // The file objects' buffers are in the heap; the streams under them are not.
            reads: { rf: tryp("rf.readline()"), rb: tryp("rb.read(8)"), af: tryp("af.write(b'x'); af.flush(); 'ok'") },
        };
        // The repair: recreate directories, files and links from the maker's walk, then reopen each descriptor at its
        // number and position, and put the working directory back.
        for (const a of made.files) if (a.t === "dir" && !FS.analyzePath(a.p).exists) FS.mkdir(a.p, a.mode);
        for (const a of made.files) {
            if (a.t === "file") { FS.writeFile(a.p, Buffer.from(a.b64, "base64")); FS.chmod(a.p, a.mode); }
            if (a.t === "link" && !FS.analyzePath(a.p, false).exists) FS.symlink(a.to, a.p);
        }
        const O_CREAT = 64, O_TRUNC = 512, O_EXCL = 128;
        for (const s of made.streams) {
            FS.closeStream(s.fd);
            const st = FS.open(s.path, s.flags & ~(O_CREAT | O_TRUNC | O_EXCL));
            FS.closeStream(st.fd); st.fd = s.fd; FS.streams[s.fd] = st; st.position = s.position;
        }
        FS.chdir(made.cwd);
        out.repaired = {
            cwd: FS.cwd(),
            rf_next: tryp("rf.readline()"), rb_read: tryp("rb.read(8).decode()"), rf_tell: tryp("rf.tell()"),
            rf_rest: tryp("len(rf.read())"), rb_rest: tryp("len(rb.read())"),
            af_write_close: tryp("af.write(b'+AFTER'); af.close(); 'closed'"), a_txt: tryp("open('/tmp/a.txt','rb').read().decode()"),
            r_txt_chars: tryp("len(open('/tmp/r.txt').read())"), close_rest: tryp("rf.close(); rb.close(); 'closed'"),
        };
        out.expected = made.expected;
    }
} else if (job.measure === "mounts") {
    const paths = ["/tmp/m.txt", "/home/pyodide/m.txt", "/m-root.txt"];
    if (job.role === "make") {
        for (const p of paths) py.runPython(`open(${JSON.stringify(p)}, "w").write("payload-${p}")`);
        out.mountsAtBoot = FS.mounts.map((m) => m.mountpoint);
        out.before = Object.fromEntries(paths.map((p) => [p, probe(p)]));
        writeImage();
    } else {
        overwriteMemory();
        out.after = Object.fromEntries(paths.map((p) => [p, probe(p)]));
    }
} else if (job.measure === "lazy") {
    const layout = () => ({ table: M.wasmTable.length, libs: Object.entries(M.LDSO.loadedLibsByHandle).map(([h, d]) => [d.name, M.HEAPU32[(+h + 12) >> 2], M.HEAPU32[(+h + 20) >> 2]]), main: Number(py.runPython("import __main__; id(__main__.__dict__)")) });
    if (job.role === "make") {
        await py.loadPackage(["pytz"], quiet);
        py.runPython("import pytz");
        const lay = layout();
        out.loadedPackages = Object.keys(py.loadedPackages);
        out.libs = lay.libs.length;
        fs.writeFileSync(job.meta + ".layout", JSON.stringify(lay));
        writeImage();
    } else {
        // norepl: the restoring boot never loads pytz. replay: it loads pytz after boot, as the maker did, before the overwrite.
        if (job.role === "replay") await py.loadPackage(["pytz"], quiet);
        const made = JSON.parse(fs.readFileSync(job.meta + ".layout", "utf8"));
        out.layoutIdentical = JSON.stringify(made) === JSON.stringify(layout());
        overwriteMemory();
        out.loadedPackagesAfter = Object.keys(py.loadedPackages);
        out.importPytz = tryp("import pytz; pytz.__version__");
        out.timezoneLookup = tryp("import pytz; str(pytz.timezone('Pacific/Auckland'))");
        out.importSubmodule = tryp("import pytz.reference; 'imported'");
        out.sitePackagesPytz = FS.analyzePath("/lib/python3.14/site-packages/pytz").exists;
    }
}
save();
