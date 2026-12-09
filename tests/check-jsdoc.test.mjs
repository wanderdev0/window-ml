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
    const fx = fixture({ "src/a.ts": base });
    const git = (...a) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a],
        { cwd: fx.root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    const sha = git("rev-parse", "HEAD");
    return { fx, git, sha, newSince: () => spawnSync(process.execPath, ["scripts/check-jsdoc.mjs", "--new", sha],
        { cwd: fx.root, encoding: "utf8" }) };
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
