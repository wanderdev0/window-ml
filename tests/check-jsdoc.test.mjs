// The JSDoc drift check (scripts/check-jsdoc.mjs). Run against FIXTURE sources, never this repo, so a test
// never asserts a fact about a file someone is editing.
//
// The thing under test is a judgement call as much as a parser: a MISSING @param is fine and must never be
// reported, because AGENTS.md asks for them "where useful". What is never fine is documentation that
// CONTRADICTS the code — and the reason this repo cares more than most is that contract.ts's JSDoc is lifted
// verbatim into what the model reads, so a wrong @param there ships a wrong API reference.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "check-jsdoc.mjs");

function fixture(files) {
    const root = mkdtempSync(join(tmpdir(), "jsdoc-"));
    mkdirSync(join(root, "src"), { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
        mkdirSync(join(root, dirname(rel)), { recursive: true });
        writeFileSync(join(root, rel), body);
    }
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts", "check-jsdoc.mjs"), readFileSync(SCRIPT, "utf8"));
    return {
        root,
        /** stdout as split fields; the script exits 0 without --strict, so this never throws on findings. */
        run: (...args) => execFileSync(process.execPath, [join(root, "scripts", "check-jsdoc.mjs"), ...args],
            { cwd: root, encoding: "utf8" }).trim().split("\n").filter(Boolean).map((l) => l.split("\t")),
        stop: () => rmSync(root, { recursive: true, force: true }),
    };
}

// --- what the check reports, and what it leaves alone ---

test("check-jsdoc: a @param naming something the function does not take is reported", async () => {
    const fx = fixture({
        "src/a.ts": `/**
 * Do a thing.
 * @param count how many
 */
export function doIt(amount: number) { return amount; }
`,
    });
    try {
        const hits = fx.run().filter((r) => r[1] === "UNKNOWN");
        assert.equal(hits.length, 1);
        assert.match(hits[0][2], /@param count/);
    } finally { fx.stop(); }
});

test("check-jsdoc: a MISSING @param is never reported — a subset misleads nobody", async () => {
    const fx = fixture({
        "src/a.ts": `/**
 * Do a thing.
 * @param first the one that mattered enough to explain
 */
export function doIt(first: number, second: string, third: boolean) { return first; }
`,
    });
    try {
        assert.deepEqual(fx.run().filter((r) => r[1]), [], "documenting one of three arguments is a choice");
    } finally { fx.stop(); }
});

test("check-jsdoc: a DESTRUCTURED options object is matched on its properties, not its name", async () => {
    const fx = fixture({
        "src/a.ts": `/**
 * Chat.
 * @param prompt the prompt
 * @param options the options
 * @param options.think whether to think
 * @param options.gone a setting that was removed
 */
export function chat(prompt: string, { think = false }: { think?: boolean } = {}) { return think; }
`,
    });
    try {
        const hits = fx.run().filter((r) => r[1] === "UNKNOWN");
        // `options` has no name of its own in the signature, so it is never the finding; `options.gone` is.
        assert.equal(hits.length, 1, `expected only options.gone, got ${JSON.stringify(hits)}`);
        assert.match(hits[0][2], /options\.gone/);
    } finally { fx.stop(); }
});

test("check-jsdoc: a doc block documenting NOTHING is reported (the failure that started this)", async () => {
    // Found on main the day the check was written: `__loads`'s block sat above `__housekeeping`'s, so one
    // documented nothing and the other advertised an option it does not take.
    const fx = fixture({
        "src/a.ts": `/**
 * The older copy of this documentation.
 * @param opts.clear empty the store after reading
 */
/** The one that is actually attached. */
export function dump(opts?: { download?: boolean }) { return opts; }
`,
    });
    try {
        const hits = fx.run().filter((r) => r[1] === "ORPHANED");
        assert.equal(hits.length, 1);
        assert.match(hits[0][2], /documents nothing/);
    } finally { fx.stop(); }
});

test("check-jsdoc: a contradicting primitive type is reported, a vaguer JSDoc spelling is not", async () => {
    const fx = fixture({
        "src/a.ts": `/**
 * @param {string} id the identifier
 */
export function byId(id: number) { return id; }

/**
 * @param {Object} opts the options
 * @param {Function} cb what to call
 */
export function run(opts: Record<string, unknown>, cb: () => void) { return [opts, cb]; }
`,
    });
    try {
        const hits = fx.run().filter((r) => r[1] === "TYPE");
        assert.equal(hits.length, 1, `{Object} for a Record and {Function} for a function are JSDoc's own`
            + ` vaguer spellings, not drift — flagging them is how a check gets suppressed. Got ${JSON.stringify(hits)}`);
        assert.match(hits[0][2], /@param \{string\} id — declared number/);
    } finally { fx.stop(); }
});

test("check-jsdoc: a comment between the doc and the declaration does not defeat it", async () => {
    const fx = fixture({
        "src/a.ts": `/**
 * Do a thing.
 * @param count how many
 */
// an aside about the implementation, which is common in this repo
export function doIt(amount: number) { return amount; }
`,
    });
    try {
        assert.equal(fx.run().filter((r) => r[1] === "UNKNOWN").length, 1, "the declaration is still found");
    } finally { fx.stop(); }
});

// --- a stranded doc block: another doc block next, only whitespace between ---

const orphans = (fx) => fx.run().filter((r) => r[1] === "ORPHANED");

test("check-jsdoc: a stranded block with no @param is reported, and the repaired shape is clean (the MlFs shape)", async () => {
    const stranded = `/** The full surface. */
/** \`ml.fs\`: files. */
export interface MlFs { readFile(p: string): Promise<string>; }

export interface MlApi { readonly fs?: MlFs; }
`;
    const repaired = `/** \`ml.fs\`: files. */
export interface MlFs { readFile(p: string): Promise<string>; }

/** The full surface. */
export interface MlApi { readonly fs?: MlFs; }
`;
    const fx = fixture({ "src/a.ts": stranded });
    const ok = fixture({ "src/a.ts": repaired });
    try {
        const hits = orphans(fx);
        assert.equal(hits.length, 1);
        assert.match(hits[0][0], /^src\/a\.ts:1$/);
        assert.match(hits[0][2], /stranded/);
        assert.match(hits[0][2], /fold it back/);
        assert.deepEqual(ok.run().filter((r) => r[1]), []);
    } finally { fx.stop(); ok.stop(); }
});

test("check-jsdoc: the module header is exempt: a first block, then a blank line", async () => {
    const fx = fixture({
        "src/file.ts": `/** @file the module header */

/** A documented thing. */
export const A = 1;
`,
        "src/opfs.ts": `// opfs.ts — what it is for.

/** Prose about the module. */

/** A documented thing. */
export const B = 2;
`,
    });
    try {
        assert.deepEqual(orphans(fx), []);
    } finally { fx.stop(); }
});

test("check-jsdoc: a non-first block, blank line, another block is reported (the deleted-constant shape)", async () => {
    const fx = fixture({
        "src/a.ts": `/** The first. */
export const A = 1;

/** Its constant was deleted. */

/** The next. */
export const B = 2;
`,
    });
    try {
        const hits = orphans(fx);
        assert.equal(hits.length, 1);
        assert.match(hits[0][0], /^src\/a\.ts:4$/);
    } finally { fx.stop(); }
});

test("check-jsdoc: a `//` or `/* */` line between two blocks leaves a no-@param block alone", async () => {
    const fx = fixture({
        "src/a.ts": `/** First. */
// an aside
/** Second. */
export const A = 1;
`,
        "src/b.ts": `/** First. */
/* an aside */
/** Second. */
export const B = 1;
`,
    });
    try {
        assert.deepEqual(orphans(fx), []);
    } finally { fx.stop(); }
});

test("check-jsdoc: overload signatures each with their own doc block are not stranded", async () => {
    const fx = fixture({
        "src/a.ts": `/** a */
export function f(x: string): void;
/** b */
export function f(x: number): void;
export function f(x: string | number): void { void x; }
`,
    });
    try {
        assert.deepEqual(orphans(fx), []);
    } finally { fx.stop(); }
});

// The ratchet is by LINE for a stranded block without @param: a change counts it only when it ADDED a line
// inside the span, so editing a file that already holds one is not a failure.
function gitFixture(base) {
    const fx = fixture(typeof base === "string" ? { "src/a.ts": base } : base);
    const git = (...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a],
        { cwd: fx.root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    const sha = git("rev-parse", "HEAD");
    return { fx, git, sha, newSince: () => spawnSync(process.execPath, ["scripts/check-jsdoc.mjs", "--new", sha],
        { cwd: fx.root, encoding: "utf8" }) };
}

/**
 * Commit `base`, then commit `change` (each a map of path to body) on top, and return what `--new <base>` says.
 */
function newAfter(base, change) {
    const g = gitFixture(base);
    try {
        for (const [rel, body] of Object.entries(change)) writeFileSync(join(g.fx.root, rel), body);
        g.git("commit", "-q", "-am", "change");
        const r = g.newSince();
        return { status: r.status, out: r.stdout + r.stderr };
    } finally { g.fx.stop(); }
}

test("check-jsdoc: --new counts a stranded block only when the change adds a line inside its span", async () => {
    const base = `/** Stranded. */
/** Documented. */
export const A = 1;

export const MID = 0;
`;
    const far = gitFixture(base);
    try {
        writeFileSync(join(far.fx.root, "src/a.ts"), base + "\n/** A new function. */\nexport function g() { return 1; }\n");
        far.git("commit", "-q", "-am", "far");
        const r = far.newSince();
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.doesNotMatch(r.stdout, /stranded/);
    } finally { far.fx.stop(); }

    const near = gitFixture(`/** Doc for A. */
export const A = 1;

export const MID = 0;
`);
    try {
        writeFileSync(join(near.fx.root, "src/a.ts"), `/** Doc for A. */
/** A new one. */
export const NEW = 1;
export const A = 1;

export const MID = 0;
`);
        near.git("commit", "-q", "-am", "near");
        const r = near.newSince();
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stdout, /src\/a\.ts:1\tORPHANED\tstranded/);
    } finally { near.fx.stop(); }
});

test("check-jsdoc: the first block after code is not a module header (an import, a block, a blank, a block)", async () => {
    const fx = fixture({
        "src/a.ts": `import { x } from "./x";
/** Prose that lost its declaration. */

/** A. */
export const A = x;
`,
    });
    try {
        const hits = orphans(fx);
        assert.equal(hits.length, 1);
        assert.match(hits[0][0], /^src\/a\.ts:2$/);
    } finally { fx.stop(); }
});

test("check-jsdoc: a `//` line that mentions `/**` above the module header does not cost it the exemption", async () => {
    // The `//` line is read as a block of its own; the header after it is still preceded only by `//` and blanks.
    const fx = fixture({
        "src/a.ts": `// a.ts — what it is for; its blocks open with /** and close with */.

/** Prose about the module. */

/** A. */
export const A = 1;
`,
    });
    try {
        assert.deepEqual(orphans(fx), []);
    } finally { fx.stop(); }
});

test("check-jsdoc: a one-line block with code after its `*/` documents that code, so the block below is not stranding it", async () => {
    const fx = fixture({
        "src/a.ts": `/** a */ export const x = 1;
/** b */
export const y = 2;
`,
    });
    try {
        assert.deepEqual(orphans(fx), []);
    } finally { fx.stop(); }
});

test("check-jsdoc: end of file: blank lines after a block are not a next block, and a next block that ends the file is", async () => {
    const fx = fixture({
        "src/a.ts": `/** A. */
export const A = 1;

/** Trailing prose. */


`,
        "src/b.ts": `/** Stranded. */
/** The last thing in the file. */`,
    });
    try {
        assert.deepEqual(orphans(fx).map((r) => r[0]), ["src/b.ts:1"]);
    } finally { fx.stop(); }
});

// --- --new: which added lines count against a stranded block ---

test("check-jsdoc: --new reads every hunk of a file: only the SECOND hunk touches the span, and it counts", async () => {
    const base = `export const TOP = 0;

export const P1 = 1;
export const P2 = 2;
export const P3 = 3;

/** Doc for A. */
export const A = 1;
`;
    const r = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base.replace("export const TOP = 0;\n", "export const TOP = 0;\nexport const TOP2 = 0;\n")
            .replace("/** Doc for A. */\n", "/** Doc for A. */\n/** New. */\nexport const NEW = 1;\n"),
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /src\/a\.ts:8\tORPHANED\tstranded/);
});

test("check-jsdoc: --new reads every file of a diff: the span is in the SECOND file, and it counts", async () => {
    const b = `export const B = 0;\n`;
    const c = `/** Doc for C. */
export const C = 1;
`;
    const r = newAfter({ "src/b.ts": b, "src/c.ts": c }, {
        "src/b.ts": b + "export const B2 = 0;\n",
        "src/c.ts": `/** Doc for C. */
/** New. */
export const NEW = 1;
export const C = 1;
`,
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /src\/c\.ts:1\tORPHANED\tstranded/);
    assert.doesNotMatch(r.out, /src\/b\.ts/);
});

test("check-jsdoc: --new counts the hunk's later added lines: the only one inside the span is not the hunk's first", async () => {
    const base = `export const Z = 0;
/** Doc for A. */
export const A = 1;
`;
    const r = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base.replace("export const Z = 0;\n", "export const Z = 0;\nexport const Y = 0;\n/** New. */\n"),
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /src\/a\.ts:3\tORPHANED\tstranded/);
});

test("check-jsdoc: --new span's lower bound: a line added just above the stranded block does not count, one ON its first line does", async () => {
    const base = `export const Z = 0;
/** Stranded. */
/** Documented. */
export const A = 1;
`;
    const above = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base.replace("export const Z = 0;\n", "export const Z = 0;\nexport const Y = 0;\n"),
    });
    assert.equal(above.status, 0, above.out);
    assert.doesNotMatch(above.out, /stranded/);
    const on = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base.replace("/** Stranded. */", "/** Stranded, and edited. */"),
    });
    assert.equal(on.status, 1, on.out);
    assert.match(on.out, /src\/a\.ts:2\tORPHANED\tstranded/);
});

test("check-jsdoc: --new span's upper bound is the next block's LAST line: a multi-line next block edited only there counts", async () => {
    const base = `/** Stranded. */
/**
 * Documented.
 */
export const A = 1;
`;
    const r = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base.replace(" */\nexport", " * More. */\nexport"),
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /src\/a\.ts:1\tORPHANED\tstranded/);
});

test("check-jsdoc: --new counts an added line whose own text starts with `++`, so the lines after it keep their numbers", async () => {
    const base = `let i = 0;
/** Doc for A. */
export const A = i;
`;
    const r = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base.replace("let i = 0;\n", "let i = 0;\n++i;\n/** New. */\n"),
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /src\/a\.ts:3\tORPHANED\tstranded/);
});

test("check-jsdoc: --new keeps the FILE rule for a stranded block with @param: a doc added far away in that file counts it", async () => {
    const base = `/** @param x the x */
/** Documented. */
export function f(x: number) { return x; }

export const MID = 0;
`;
    const r = newAfter({ "src/a.ts": base }, {
        "src/a.ts": base + "\n/** A new function. */\nexport function g() { return 1; }\n",
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /src\/a\.ts:1\tORPHANED\tstranded/);
});

test("check-jsdoc: --new FILE rule for a stranded block with @param: a plain edit far away passes, a doc added there fails", async () => {
    const base = `/** @param x the x */
/** Documented. */
export function f(x: number) { return x; }

export const MID = 0;
`;
    const plain = newAfter({ "src/a.ts": base }, { "src/a.ts": base + "\nexport const FAR = 1;\n" });
    assert.equal(plain.status, 0, plain.out);
    assert.doesNotMatch(plain.out, /stranded/);
    const doc = newAfter({ "src/a.ts": base }, { "src/a.ts": base + "\n/** Far. */\nexport const FAR = 1;\n" });
    assert.equal(doc.status, 1, doc.out);
    assert.match(doc.out, /src\/a\.ts:1\tORPHANED\tstranded/);
});
