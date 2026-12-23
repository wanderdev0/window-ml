// AGENT FILES' OWN HIDE CHECK (src/session/agent-files.ts, FILE_ATTACHMENTS.md "A hidden file"): `commit` asks a
// required hide predicate of every node it touches, inside its own transaction, as the commit's earlier changes left the
// tree. Every op of the AgentOp union x every kind of hide (a literal path, a folder, a pattern, a default hold) x both
// directions (leaving a hidden node, landing on one); the store alone, with no reader in front of it. A refused commit
// lands nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { AgentFiles, AgentFilesError } from "../src/session/agent-files.ts";
import { resolveHidden } from "../src/files-hide.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 10000 };
const S = "s";
const PASS = { hidden: () => false };

/** A store on its own factory. */
const fresh = () => new AgentFiles({ idb: new IDBFactory(), dbName: "t", now: () => 1000 });
const blob = (s) => new Blob([s]);
const put = (path, s = "x") => ({ op: "put", path, data: blob(s) });
const parentsOf = (p) => { const segs = p.split("/"); return segs.slice(0, -1).map((_, i) => segs.slice(0, i + 1).join("/")); };

/** Seed a store with pass-all: `dirs` made, `files` put (text by path), parents made first. */
async function seed(store, { dirs = [], files = {} } = {}) {
    const all = new Set();
    for (const p of [...dirs, ...Object.keys(files)]) for (const d of parentsOf(p)) all.add(d);
    for (const d of dirs) all.add(d);
    const mk = [...all].sort((a, b) => a.split("/").length - b.split("/").length).map((path) => ({ op: "mkdir", path }));
    const ops = [...mk, ...Object.entries(files).map(([p, t]) => put(p, t))];
    if (ops.length) await store.commit(S, ops, PASS);
}

/** Every node of the session with each file's bytes: what a refused commit must leave as it was. */
async function dump(store) {
    const out = [];
    for (const n of (await store.all(S)).sort((a, b) => a.path.localeCompare(b.path))) {
        out.push([n.path, n.kind, n.kind === "file" ? await (await store.blob(n.blob)).text() : null]);
    }
    return out;
}

/** The reader's predicate over a list, as the store sees it: a path relative to `agent/`. */
const over = (entries) => ({ hidden: (p) => resolveHidden(`/files/agent/${p}`, entries).hidden });
const hideAt = (sources) => sources.map((source, i) => ({ id: `h${i}`, effect: "hide", source, layer: "session" }));

/** Assert a commit is refused with `code` (and `path` when given, else a path the predicate hides), changing nothing. */
async function refusedClean(store, ops, pred, { code = "EACCES", path } = {}) {
    const before = await dump(store);
    let err;
    try { await store.commit(S, ops, pred); } catch (e) { err = e; }
    assert.ok(err instanceof AgentFilesError, `expected ${code}, got ${err}`);
    assert.equal(err.code, code);
    if (path !== undefined) assert.equal(err.path, path);
    else if (code === "EACCES") assert.ok(pred.hidden(err.path), `refusal names ${err.path}, which is not hidden`);
    assert.deepEqual(await dump(store), before, "a refused commit lands nothing");
    return err;
}

// Each kind gives a hidden file and a hidden folder name inside a folder `d` ("" for agent/ itself). The literal and
// folder kinds hide only under "", "lv/" and "to/", so a folder renamed from "ld/" to "to/" meets a hidden node only
// where it LANDS.
const DIRS = ["", "lv/", "to/"];
const KINDS = {
    literal: { file: (d) => `${d}secret.txt`, dir: (d) => `${d}secretdir`,
        pred: over(hideAt(DIRS.flatMap((d) => [`/files/agent/${d}secret.txt`, `/files/agent/${d}secretdir`]))) },
    folder: { file: (d) => `${d}vault/a.txt`, dir: (d) => `${d}vault`, pred: over(hideAt(DIRS.map((d) => `/files/agent/${d}vault`))) },
    pattern: { file: (d) => `${d}k.pem`, dir: (d) => `${d}x.pem`, pred: over(hideAt(["/files/agent/*.pem", "/files/agent/*/*.pem", "/files/agent/*/*/*.pem"])) },
    default: { file: (d) => `${d}.env`, dir: (d) => `${d}.env.d`, pred: over([]) },
};

// --- every op x every kind x both directions ---

for (const [kind, K] of Object.entries(KINDS)) {
    test(`store hide check, ${kind}: every op refuses a hidden node it leaves or lands on, and lands nothing`, T, async (t) => {
        const F = K.file(""), D = K.dir("");
        // The kind really hides what the rows use, and the landing row's source does not.
        for (const p of [F, D, K.file("lv/"), K.file("to/")]) assert.ok(K.pred.hidden(p), `${kind} hides ${p}`);
        assert.equal(K.pred.hidden("ok.txt"), false);
        const rows = [
            ["put, landing on a new path", { dirs: parentsOf(F) }, [put(F)]],
            ["put, landing over a hidden file", { files: { [F]: "SECRET" } }, [put(F, "new")]],
            ["copy, leaving: the stored source is hidden", { files: { [F]: "SECRET" } }, [{ ...put("plain.txt", "SECRET"), copyOf: F }]],
            ["copy, landing on a hidden path", { dirs: parentsOf(F), files: { "ok.txt": "ok" } }, [{ ...put(F, "ok"), copyOf: "ok.txt" }]],
            ["mkdir, landing", { dirs: parentsOf(D) }, [{ op: "mkdir", path: D }]],
            ["rmdir, leaving", { dirs: [D] }, [{ op: "rmdir", path: D }]],
            ["unlink, leaving", { files: { [F]: "SECRET" } }, [{ op: "unlink", path: F }]],
            ["rename of a file, leaving", { files: { [F]: "SECRET" } }, [{ op: "rename", from: F, to: "out.txt" }]],
            ["rename of a file, landing", { dirs: parentsOf(F), files: { "ok.txt": "ok" } }, [{ op: "rename", from: "ok.txt", to: F }]],
            ["rename of a folder, leaving: a node under it is hidden", { files: { [K.file("lv/")]: "SECRET", "lv/plain.txt": "p" } }, [{ op: "rename", from: "lv", to: "out" }]],
        ];
        // Landing by a folder's rename: a node under "ld/" that is hidden only once it is under "to/".
        const under = K.file("to/").slice("to/".length);
        if (!K.pred.hidden(`ld/${under}`)) rows.push(["rename of a folder, landing: a node under it lands hidden", { files: { [`ld/${under}`]: "x" } }, [{ op: "rename", from: "ld", to: "to" }]]);
        else assert.ok(kind === "pattern" || kind === "default", `${kind} is a by-name kind: the leaving check meets it first`);
        for (const [name, s, ops] of rows) {
            await t.test(name, async () => {
                const store = fresh();
                await seed(store, s);
                await refusedClean(store, ops, K.pred);
                // The same commit under pass-all lands, so the refusal above is the hide check and no other rule.
                await store.commit(S, ops, PASS);
            });
        }
    });
}

test("a recursive remove reaches the store one node at a time: rmdir of a folder that still holds a hidden file is ENOTEMPTY, and an unlink of that file is EACCES", T, async () => {
    const K = KINDS.literal, store = fresh();
    await seed(store, { files: { [K.file("lv/")]: "SECRET" } });
    await refusedClean(store, [{ op: "rmdir", path: "lv" }], K.pred, { code: "ENOTEMPTY", path: "lv" });
    await refusedClean(store, [{ op: "unlink", path: K.file("lv/") }, { op: "rmdir", path: "lv" }], K.pred, { path: K.file("lv/") });
});

// --- reviews-2's sequences: a later op of the same commit, against what the earlier ones left ---

test("(a) a file written under a stored folder, then the folder renamed onto a hidden destination: refused, nothing lands", T, async () => {
    const store = fresh(), pred = over(hideAt(["/files/agent/hid"]));
    await seed(store, { dirs: ["src"] });
    await refusedClean(store, [put("src/f.txt", "new"), { op: "rename", from: "src", to: "hid" }], pred);
});

test("(b) a folder made in the commit, a file put in it, then the folder renamed onto a hidden destination: refused, nothing lands", T, async () => {
    const store = fresh(), pred = over(hideAt(["/files/agent/hid"]));
    await refusedClean(store, [{ op: "mkdir", path: "m" }, put("m/k.txt", "k"), { op: "rename", from: "m", to: "hid" }], pred);
});

test("(c) a to b, then b to c, landing a/key.txt on the hidden c/key.txt: refused naming c/key.txt, nothing lands", T, async () => {
    const store = fresh(), pred = over(hideAt(["/files/agent/c/key.txt"]));
    await seed(store, { files: { "a/key.txt": "k" } });
    await refusedClean(store, [{ op: "rename", from: "a", to: "b" }, { op: "rename", from: "b", to: "c" }], pred, { path: "c/key.txt" });
});

test("(d) (c) with a hidden file already at the landing path: refused, its stored bytes unchanged (a file's rename and a folder's)", T, async () => {
    const pred = over(hideAt(["/files/agent/c/key.txt"]));
    const store = fresh();
    await seed(store, { files: { "a/key.txt": "k", "c/key.txt": "SECRET" } });
    await refusedClean(store, [{ op: "rename", from: "a/key.txt", to: "b.txt" }, { op: "rename", from: "b.txt", to: "c/key.txt" }], pred, { path: "c/key.txt" });
    const f = fresh();
    await seed(f, { files: { "a/key.txt": "k", "c/key.txt": "SECRET" } });
    const before = await dump(f);
    let err;
    try { await f.commit(S, [{ op: "rename", from: "a", to: "b" }, { op: "rename", from: "b", to: "c" }], pred); } catch (e) { err = e; }
    assert.ok(err instanceof AgentFilesError, String(err));
    assert.deepEqual(await dump(f), before);
    assert.equal((await dump(f)).find(([p]) => p === "c/key.txt")[2], "SECRET");
});

// --- the predicate: required, failing closed, and all the store learns ---

test("a commit with no hide predicate is refused before anything lands", T, async () => {
    const store = fresh();
    for (const opts of [undefined, {}, { maxBytes: 1e6 }, { hidden: "no" }]) {
        await assert.rejects(store.commit(S, [put("a.txt")], opts));
        assert.deepEqual(await dump(store), []);
    }
});

test("a predicate that throws counts as hidden: EACCES naming the path, nothing lands", T, async () => {
    const store = fresh();
    await refusedClean(store, [put("a.txt")], { hidden: () => { throw new Error("list unavailable"); } }, { path: "a.txt" });
});

test("the store asks the predicate of the nodes it touches, in order, as earlier ops left the tree", T, async () => {
    const store = fresh();
    await seed(store, { files: { "f/x.txt": "x", "f/y/z.txt": "z" } });
    const asked = [];
    await store.commit(S, [put("f/w.txt"), { op: "rename", from: "f", to: "g" }], { hidden: (p) => { asked.push(p); return false; } });
    for (const p of ["f/w.txt", "f", "g", "f/w.txt", "g/w.txt", "f/x.txt", "g/x.txt", "f/y", "g/y", "f/y/z.txt", "g/y/z.txt"]) assert.ok(asked.includes(p), `asked of ${p}: ${JSON.stringify(asked)}`);
});

test("a copy's source is a stored file under agent/: a path outside the store, or one it does not hold, is refused", T, async () => {
    const store = fresh();
    await seed(store, { dirs: ["d"], files: { "ok.txt": "ok" } });
    for (const copyOf of ["../x", "/abs", "attached/h1/a.txt", "a/../ok.txt", "./ok.txt", "", "nope.txt", "d", 7]) {
        const err = await refusedClean(store, [{ ...put("c.txt", "ok"), copyOf }], PASS, { code: copyOf === "d" ? "EISDIR" : copyOf === "nope.txt" || copyOf === "attached/h1/a.txt" ? "ENOENT" : "EINVAL" });
        assert.ok(err);
    }
    await store.commit(S, [{ ...put("c.txt", "ok"), copyOf: "ok.txt" }], PASS);
});

test("agent-files.ts stores and logs no hide list, pattern or value: it imports no hide rule and logs nothing", () => {
    const src = readFileSync(new URL("../src/session/agent-files.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /files-hide|resolveHidden|HideEntry|console\.|recordHousekeeping|noteRunMechanic|recordRunLog/);
});

// --- who may pass which predicate: the snapshot's, or the test seed's own hide-nothing ---

test("every AgentFiles.commit in src/ passes the reader's snapshot predicate, but for the test seed's hide-nothing kept inside it", () => {
    const { readdirSync } = createRequire(import.meta.url)("node:fs");
    const root = new URL("../src/", import.meta.url);
    const calls = [];
    for (const rel of readdirSync(root, { recursive: true })) {
        if (!/\.tsx?$/.test(rel)) continue;
        const text = readFileSync(new URL(rel, root), "utf8");
        // Every `.commit(` that is not an IndexedDB transaction's, the hub client's or the vision host's (other APIs).
        for (const m of text.matchAll(/^.*\.commit\(.*$/gm)) if (!/\btx\.commit\(\)|client\.commit\(|host\.commit\(\)/.test(m[0])) calls.push([rel, m[0].trim()]);
        if (rel !== "sw/sw-agent-files.ts") assert.doesNotMatch(text, /hideNothingForTestSeed|HIDE_NOTHING/, `${rel} names the seed's hide-nothing`);
    }
    assert.deepEqual(calls.map(([f, l]) => [f, (/\{ hidden: (\w+)/.exec(l) ?? [])[1]]).sort(), [
        ["session/ranged-reader.ts", "storeHidden"],
        ["session/ranged-reader.ts", "storeHidden"],   // the person's delete (`removeTree`), the one with `removeHidden`
        ["sw/sw-agent-files.ts", "hideNothingForTestSeed"],
    ]);
    // The seed's predicate is declared inside the seed function, so no other caller can reach it.
    const sw = readFileSync(new URL("sw/sw-agent-files.ts", root), "utf8");
    const seedFn = sw.slice(sw.indexOf("export async function seedAgentFilesForTest"));
    assert.match(seedFn, /const hideNothingForTestSeed = /);
    assert.equal(sw.indexOf("hideNothingForTestSeed"), sw.indexOf("const hideNothingForTestSeed = ") + "const ".length);
    // The reader's is the snapshot's: `storeHidden` reads `seen`, which is `hiddenAt`'s answer, at both.
    const rr = readFileSync(new URL("session/ranged-reader.ts", root), "utf8");
    assert.equal(rr.match(/const storeHidden = \(p: string\): boolean => seen\(`agent\/\$\{p\}`\);/g)?.length, 2);
});

test("only the person's delete may remove a hidden file: one commit passes removeHidden, on a channel only files.delete's server opens", () => {
    const { readdirSync } = createRequire(import.meta.url)("node:fs");
    const root = new URL("../src/", import.meta.url);
    const uses = { "removeHidden: true": [], "openPersonChannel()": [], ".removeTree(": [] };
    for (const rel of readdirSync(root, { recursive: true })) {
        if (!/\.tsx?$/.test(rel) || rel.endsWith(".gen.ts")) continue;
        const code = readFileSync(new URL(rel, root), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
        for (const [word, at] of Object.entries(uses)) for (let i = code.indexOf(word); i >= 0; i = code.indexOf(word, i + 1)) at.push(rel);
    }
    assert.deepEqual(uses, {
        "removeHidden: true": ["session/ranged-reader.ts"],
        "openPersonChannel()": ["offscreen.ts", "session/ranged-reader.ts"],   // the caller, and the declaration
        ".removeTree(": ["session/files-manage-serve.ts"],
    });
});
