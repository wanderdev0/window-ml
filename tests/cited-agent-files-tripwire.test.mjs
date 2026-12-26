// cited-agent-files-tripwire.test.mjs — the pin behind the ruling that nothing cites a file under /files/agent/ today, so
// rm, unlink and rename of one take no frozen version. Each row enumerates a site where the transcript could come to
// cite an agent/ file, and fails when that site changes, pointing at the ruling: the change that first cites an agent/
// file takes the frozen version at the cite, in the same PR (FILE_ATTACHMENTS.md, "Cited under `agent/`", in "Open").

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { FileShelf } from "../src/pointers/file-pointer.ts";
import { parseShPut } from "../src/shell/sh-put.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const RULING = 'docs/spec/FILE_ATTACHMENTS.md, "Cited under `agent/`" (in "Open"; "Mutable, frozen when cited"): a change that lets the transcript cite a file under agent/ takes its frozen version at the cite and keeps it through rm, unlink, rename and overwrite, in the same PR; then update this pin';
const src = (rel) => readFileSync(join(ROOT, rel), "utf8");

/** Every source file under src/, relative to the repo root. */
function sources(dir = join(ROOT, "src")) {
    const out = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) out.push(...sources(p));
        else if (/\.(ts|tsx|mts|mjs|js)$/.test(e.name)) out.push(relative(ROOT, p));
    }
    return out.sort();
}

/** The text from `start` up to the first `end` after it. */
function slice(text, start, end) {
    const i = text.indexOf(start);
    assert.ok(i >= 0, `not found: ${start}\n${RULING}`);
    const j = text.indexOf(end, i);
    assert.ok(j > i, `no end after: ${start}\n${RULING}`);
    return text.slice(i, j);
}

/** The lines of `body` that use `name` as a value, a `${name}` inside a message's text not counted. */
const usesOf = (body, name) => body.replace(new RegExp(`\\$\\{${name.replace(/[.?]/g, "\\$&")}\\}`, "g"), "")
    .split("\n").map((l) => l.trim()).filter((l) => l.includes(name));

// --- the one maker of an @file: reference, and who calls it ---

test("every fileRef( call in src/, by file and count: each names an attachment on the shelf", () => {
    const calls = {};
    for (const f of sources()) {
        const n = (src(f).match(/(?<![\w$.])fileRef\(/g) ?? []).length;
        if (n) calls[f] = n;
    }
    assert.deepEqual(calls, {
        "src/agent/agent-loop.ts": 9,
        "src/pointers/file-pointer.ts": 10,
        "src/sw/sw-attach.ts": 5,
    }, `a fileRef( call was added, moved or removed.\n${RULING}`);
});

test("fileRef is imported, under any name, by agent-loop.ts and sw-attach.ts only", () => {
    const importers = sources().filter((f) => /import\s*\{[^}]*\bfileRef\b[^}]*\}\s*from/.test(src(f)));
    assert.deepEqual(importers, ["src/agent/agent-loop.ts", "src/sw/sw-attach.ts"], `a file began or stopped importing fileRef.\n${RULING}`);
});

// --- what a FilePointer is: an attachment, with no agent/ origin ---

test("FilePointer's fields are exactly an attachment's: none says where under /files it came from", () => {
    const body = slice(src("src/pointers/file-pointer.ts"), "export interface FilePointer {", "\n}\n");
    const fields = [...body.matchAll(/^ {4}(\w+)\??:/gm)].map((m) => m[1]);
    assert.deepEqual(fields, ["id", "name", "type", "bytes", "lines", "pages", "read", "turn", "doc", "data", "sha256", "chars", "figures", "scans", "truncated"],
        `FilePointer gained or lost a field.\n${RULING}`);
    assert.doesNotMatch(body, /agent\//, `FilePointer names agent/.\n${RULING}`);
});

test("the shelf resolves no agent/ path, in any form an @file: can take", () => {
    const shelf = new FileShelf();
    shelf.note({ id: "3fa91c2", name: "report.pdf", type: "application/pdf", bytes: 10, pages: 1, read: 1, turn: 1, doc: "d", data: "b", sha256: "ab".repeat(32), chars: 1, figures: [], scans: [] });
    for (const ref of ["/files/agent/a.txt", "agent/a.txt", "@file:/files/agent/a.txt", "@file:agent/a.txt", '@file:"agent/a.txt"', '@file:"/files/agent/a.txt"', "@file:a.txt"])
        assert.equal(shelf.resolve(ref).file, undefined, `${ref} resolved on the shelf.\n${RULING}`);
    assert.equal(shelf.resolve("@file:3fa91c2").file?.name, "report.pdf");
});

// --- look: its `doc` resolves on the shelf only ---

test("look's doc goes to the shelf and nowhere else", () => {
    const body = slice(src("src/agent/agent-loop.ts"), "const resolveLookDoc = async", "\n    };\n");
    assert.deepEqual(usesOf(body, "args.doc").concat(usesOf(body, "args?.doc")), [
        "const r = tokenStore.files.resolve(String(args.doc));",
        "if (args?.doc == null) return null;",
    ], `look's doc is read somewhere new.\n${RULING}`);
    assert.equal((body.match(/\.resolve\(/g) ?? []).length, 1, `look's doc resolves through something besides the shelf.\n${RULING}`);
});

// --- ml.sh.put: its handle resolves on the shelf only ---

test("ml.sh.put takes an @file: handle only: a path under /files/agent/ is BadRequest", () => {
    for (const ref of ["/files/agent/a.txt", "agent/a.txt", "files/agent/a.txt"])
        assert.throws(() => parseShPut([ref, "out/a.txt"]), (e) => e.code === "BadRequest", `${ref} passed parseShPut.\n${RULING}`);
});

test("ml.sh.put's handle goes to the shelf and nowhere else", () => {
    const body = slice(src("src/sw/sw-shell-call.ts"), "export async function shPut(", "\n}\n");
    assert.deepEqual(usesOf(body, "req.ref"), [
        "const found = ctx.tokens.files.resolve(req.ref), file = found.file;",
        'argv: ["ml.sh.put", req.ref, done.rel], outcome: { put: { path: done.rel, size: done.size, sha256: done.sha256 } } };',
    ],
        `ml.sh.put's handle is read somewhere new.\n${RULING}`);
    assert.equal((body.match(/\.resolve\(/g) ?? []).length, 1, `ml.sh.put's handle resolves through something besides the shelf.\n${RULING}`);
});
