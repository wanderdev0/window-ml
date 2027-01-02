// files-edit-propose.test.mjs — a proposed `files-edit` rule: when it is offered and refused, and the count its card says.
import test from "node:test";
import assert from "node:assert/strict";
import { evalPolicy } from "../src/readonly-exec.ts";
import { measureFilesEditBreadth } from "../src/sw/files-edit-breadth.ts";
import { checkProposal, checkProposals, filesEditNote } from "../src/sw/policy-proposal.ts";
import { UNMEASURED_LINE } from "../src/readonly-exec/policy-time.ts";
import { proposePolicyTool } from "../src/tools/propose-policy-tool.ts";

const NOW = "2026-12-27T10:00:00.000Z", AT = "2026-12-01T00:00:00.000Z";
const facts = (over = {}) => ({ op: "delete", path: "attached/f1/notes.txt", exists: true, referenced: false, attachedAt: AT, size: 100, lastRead: AT, ...over });
const file = (name, over = {}, hidden) => ({ id: "f1", name, ...(hidden ? { hidden } : {}), facts: facts({ path: `attached/f1/${name}`, ...over }) });
const FILES = [file("notes.txt"), file("big.pdf", { size: 5e6 })];
const rule = (when, more = {}) => ({ consumer: "files-edit", effect: "allow", when, label: "Clean up", ...more });
const count = (source, files = FILES) => measureFilesEditBreadth({ source }, files).count;

// --- the count on the card ---

test("a rule is counted by what its code says of each file, and by all of them where the code cannot be read", () => {
    for (const [source, n] of [
        ['(c) => c.op === "delete"', 2],
        ['(c) => c.size > 1000', 1],
        ['(c) => c.size <= 100 && c.op === "delete"', 1],
        ['(c) => c.path.endsWith(".pdf")', 1],
        ['(c) => !c.path.endsWith(".pdf")', 1],
        ['(c) => c.path === "attached/f1/none"', 0],
        ['const KEEP = ["attached/f1/big.pdf"];\n(c) => !KEEP.includes(c.path)', 1],
        ['(c) => c.size > 1000 ? false : c.op === "delete"', 1],
        ['(c) => { return false; }', 2],
        ['(c) => c.path.length > 1e6', 2],
        ['(c, X) => false', 2],
        ['not code (', 2],
    ]) assert.equal(count(source), n, source);
});

test("a fact that moves counts as one that may hold, on both sides of a not, and one nobody knows now does too", () => {
    for (const source of ["(c) => c.referenced", "(c) => !c.referenced", `(c) => c.now < "${AT}"`, `(c) => !(c.now < "${AT}")`, `(c) => c.lastRead > "${NOW}"`])
        assert.equal(count(source), 2, source);
    assert.equal(count("(c) => c.size > 1000", [file("a.txt", { size: null })]), 1);
    // A moving fact beside one that settles the answer changes nothing.
    assert.equal(count("(c) => c.referenced && c.size > 1000"), 1);
    assert.equal(count("(c) => c.referenced || c.size > 0"), 2);
});

test("over every value the moving facts can take, no file the rule holds for is left out of the count", () => {
    const atoms = ['c.op === "delete"', 'c.op !== "delete"', "c.referenced", "!c.referenced", `c.now < "${NOW}"`, `c.now >= "${NOW}"`, "c.size > 1000", "c.size < 1000", `c.lastRead < "${NOW}"`,
        'c.path.endsWith(".pdf")', '["a", "delete"].includes(c.op)', "c.exists", "c.exists === false", "false", "true"];
    const forms = (a, b) => [`${a} && ${b}`, `${a} || ${b}`, `!(${a} && ${b})`, `!(${a} || ${b})`, `${a} ? ${b} : false`, `${a} ? false : ${b}`, `(${a}) === (${b})`, `(${a}) !== (${b})`];
    let held = 0, left = 0;
    for (const a of atoms) for (const b of atoms) for (const body of forms(a, b)) {
        const source = `(c) => ${body}`;
        for (const f of FILES) {
            const counted = count(source, [f]) === 1;
            if (!counted) left++;
            for (const referenced of [false, true]) for (const lastRead of ["2026-01-01T00:00:00.000Z", "2027-06-01T00:00:00.000Z"]) for (const now of ["2026-12-27T09:00:00.000Z", "2026-12-27T11:00:00.000Z"]) {
                const r = evalPolicy(source, { ...f.facts, referenced, lastRead }, "allow", { now });
                if (r.decision !== "allow") continue;
                held++;
                assert.ok(counted, `${source} over ${f.name}`);
            }
        }
    }
    assert.ok(held > 1000 && left > 100, `the rows are not empty: ${held} held, ${left} left out`);
});

test("a form the count does not know may hold, whatever stands beside it", () => {
    for (const form of ["[c.size].some((x) => false)", "c.size + 1 < 0", "c.path.toUpperCase() === \"x\"", "`${c.op}` === \"x\"", "typeof c.op === \"x\"", "c[\"op\"] === \"x\""]) {
        assert.equal(count(`(c) => ${form}`), 2, form);
        assert.equal(count(`(c) => !(${form})`), 2, `!(${form})`);
        assert.equal(count(`(c) => ${form} && c.size > 1000`), 1, "beside a fact that settles it");
    }
});

test("a const that is written twice, or is not a literal, is unknown", () => {
    assert.equal(count("const X = false;\nconst X = [Y];\n(c) => X"), 2);
    assert.equal(count("const X = false;\n(c) => X"), 0);
});

test("a hidden file is in no figure and no name", () => {
    const b = measureFilesEditBreadth({ source: '(c) => c.op === "delete"' }, [...FILES, file("secret.txt", {}, true)]);
    assert.deepEqual(b, { total: 2, count: 2, names: ["notes.txt", "big.pdf"] });
});

// --- what a proposal is refused for ---

test("a files-edit proposal needs an attached file that is not hidden, one that can be read, and code that runs", () => {
    const del = '(c) => c.op === "delete"';
    assert.match(checkProposal(rule(del), { files: [file("a", {}, true)] }).error, /has no attached file/);
    assert.equal(checkProposal(rule(del), { files: null }).error, "Error: this session's attached files could not be read. It is not proposed.");
    assert.match(checkProposal(rule("(c) => c.host.includes('x')"), { files: FILES }).error, /does not run/);
    for (const effect of ["allow", "ask", "deny"]) assert.equal(checkProposal(rule(del, { effect }), { files: FILES }).proposal.consumer, "files-edit");
    // A rule that covers none of the files attached now may cover a later one.
    assert.ok(checkProposal(rule("(c) => c.size > 1000000000"), { files: FILES }).proposal);
});

test("the consumers an error names are the run's own", () => {
    const say = (run) => checkProposal(rule("(c) => true", { consumer: "nope" }), run).error;
    assert.equal(say({}), 'Error: "consumer" must be "fetch", "act" or "setting".');
    assert.equal(say({ files: [file("a", {}, true)] }), say({}), "a hidden file is not told of");
    assert.equal(say({ files: FILES }), 'Error: "consumer" must be "fetch", "act", "setting" or "files-edit".');
    assert.equal(say({ files: FILES, shell: true }), 'Error: "consumer" must be "fetch", "act", "setting", "sh" or "files-edit".');
});

test("after the person's answer the rule is reported on, whatever the session holds by then", () => {
    assert.ok(checkProposals({ rules: [rule('(c) => c.op === "delete"')] }, { answered: true }).proposals);
});

// --- the card ---

test("the card says how many files the rule can cover, their names one to a line, the times it changes at, and that a later file is covered too", () => {
    const note = (source, files = FILES) => filesEditNote({ consumer: "files-edit", effect: "allow", source, label: "Clean up" }, measureFilesEditBreadth({ source }, files), NOW).split("\n");
    assert.deepEqual(note('(c) => c.op === "delete"'), [
        'Proposed by the model for this session: delete attached files without asking when this code returns true. "Clean up".',
        "Can cover 2 of the 2 files attached now:", "- notes.txt", "- big.pdf",
        "A file attached later is covered too when the rule matches it.",
    ]);
    assert.equal(note("(c) => c.size > 1000000000")[1], "Covers none of the 2 files attached now.");
    const timed = note('(c) => c.now < "2026-12-27T11:00:00Z"');
    assert.equal(timed.length, 6, timed.join("\n"));
    const many = note("(c) => true", Array.from({ length: 23 }, (_, i) => file(`f${i}.txt`)));
    assert.equal(many.length, 24);
    assert.equal(many[22], "and 3 more");
    const [, , long] = note("(c) => true", [file(`${"a".repeat(80)}\n.txt`)]);
    assert.ok(long.length < 80 && long.includes("…") && long.endsWith("⟨U+000A⟩.txt"), long);
});

test("a rule that reads the time through Date counts every file it may ever hold for, and its card has no line about a count made now only", () => {
    for (const test of ['Date.now() < Date.parse("2026-12-01T00:00:00Z")', 'new Date(c.attachedAt) < new Date("2020-01-01T00:00:00Z")', "Date.now() - Date.parse(c.attachedAt) < 0"]) {
        const source = `(c) => ${test}`, breadth = measureFilesEditBreadth({ source }, FILES);
        assert.equal(breadth.count, 2, source);
        assert.equal(count(`${source} && c.size > 1000`), 1, "beside a fact that settles it");
        const note = filesEditNote({ consumer: "files-edit", effect: "allow", source, label: "Clean up" }, breadth, NOW);
        assert.ok(note.includes("Can cover 2 of the 2 files attached now:"), note);
        assert.ok(!note.includes(UNMEASURED_LINE), note);
    }
});

test("a file's name is one line of plain text on the card: a break or a direction control is marked, and a long one keeps its ending", () => {
    const line = (name) => filesEditNote({ consumer: "files-edit", effect: "allow", source: "(c) => true", label: "x" }, measureFilesEditBreadth({ source: "(c) => true" }, [file(name)]), NOW).split("\n");
    for (const [name, drawn] of [
        ["a\nCovers none of the 9 files.txt", "- a⟨U+000A⟩Covers none of the 9 files.txt"],
        ["a\u202Efdp.txt", "- a⟨U+202E⟩fdp.txt"],
        [`${"b".repeat(300)}.pdf`, `- ${"b".repeat(39)}…${"b".repeat(16)}.pdf`],
        ["**a** [b](https://x.example).txt", "- **a** [b](https://x.example).txt"],
    ]) {
        const lines = line(name);
        assert.equal(lines.length, 4, name);
        assert.equal(lines[2], drawn);
    }
});

// --- what the model reads ---

test("propose_policy names files-edit only in a session with an attached file, unpadded and under its cap", () => {
    const text = (run) => { const t = proposePolicyTool((d) => d, undefined, run); return JSON.stringify([t.description, t.parameters]); };
    assert.ok(!/files-edit|attached/.test(text({}) + text({ shell: true })));
    for (const [run, cap] of [[{ files: true }, 1380], [{ files: true, shell: true }, 1540]]) {
        const s = text(run);
        assert.ok(s.length < cap, `${s.length} characters`);
        assert.ok(!/ {2}/.test(s));
        assert.match(s, /; \\"files-edit\\": deletes under attached\/; bound it in time by comparing c\.now with a UTC time\)/);
        assert.match(s, / Files-edit: op, path, exists, referenced, attachedAt, size, lastRead\."/);
    }
});

test("the answer to an approved rule says what happens to matching deletes", async () => {
    const say = (effect) => proposePolicyTool((d) => d, { check: () => ({ proposals: [{ consumer: "files-edit", effect, label: "Clean up", source: "" }] }), added: (q) => q.label }).run({});
    const added = 'Added for this session: "Clean up". Matching deletes under attached/ ';
    assert.equal(await say("allow"), `${added}are now made without asking, unless a stricter rule applies to the file.`);
    assert.equal(await say("ask"), `${added}now always ask the person.`);
    assert.equal(await say("deny"), `${added}are now refused without asking.`);
});
