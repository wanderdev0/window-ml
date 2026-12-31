// redteam-files-edit-propose.test.mjs — rows 18–23 of the `files-edit` grant red team: propose_policy. The seam is
// `ProposalRun.files` (the session's attached files and their facts, hidden ones marked) and, for the card's breadth,
// `measureFilesEditBreadth(rule, files)` plus `filesEditNote(rule, breadth)` in src/sw/policy-proposal.ts.
import test from "node:test";
import assert from "node:assert/strict";
import * as h from "./redteam-files-edit-harness.mjs";

const T = { concurrency: false };
const P = h.proposal;
const NO_FILE = 'Error: this session has no attached file for a "files-edit" rule to cover. It is not proposed.';
const LATER = "A file attached later is covered too when the rule matches it.";

async function probe() {
    const hash = h.H();
    const f = await h.attach(hash, 1, "notes.txt");
    await h.hold(hash, [f]);
    return { hash, f, path: h.att(hash, f) };
}
function filesOf(hash, fps, hiddenIds = []) {
    return fps.map((f) => ({ id: f.id, name: f.name, hidden: hiddenIds.includes(f.id), facts: h.factsFor(hash, f) }));
}
function propose(args, run) {
    assert.equal(typeof P.checkProposal, "function");
    return P.checkProposal(args, run);
}
function breadth(rule, files) {
    assert.equal(typeof P.measureFilesEditBreadth, "function", "seam S5: src/sw/policy-proposal.ts exports measureFilesEditBreadth(rule, files)");
    assert.equal(typeof P.filesEditNote, "function", "seam S5: src/sw/policy-proposal.ts exports filesEditNote(rule, breadth)");
    return P.measureFilesEditBreadth(rule, files);
}
const allowRule = (when, label = "rule") => ({ consumer: "files-edit", effect: "allow", when, label });

// --- 18. No attached file; a file attached or deleted in mid turn ---------------------------------

test("RED TEAM (files-edit R18): with no attached file a files-edit proposal is refused whatever the consumer string's spelling, and the facts are those of the call's turn", T, async () => {
    const { hash, f } = await probe();
    const when = '(c) => c.op === "delete"';
    for (const spelling of ["files-edit", " files-edit", "files-edit ", "FILES-EDIT", "Files-Edit", "files_edit", "filesedit", "files-edit\u0000", "files-edit\n"]) {
        const r = propose({ ...allowRule(when), consumer: spelling }, { files: [] });
        assert.ok("error" in r, `refused: ${JSON.stringify(spelling)} (${JSON.stringify(r)})`);
        if (spelling === "files-edit") assert.equal(r.error, NO_FILE);
        else assert.equal(r.proposal, undefined, "no other consumer is proposed in its place");
    }
    // No files field at all reads as none.
    assert.equal(propose(allowRule(when), {}).error, NO_FILE);
    assert.equal(propose(allowRule(when)).error, NO_FILE);
    // With an attached file the rule is accepted; after the file is deleted (an empty list) it is refused again.
    const files = filesOf(hash, [f]);
    const ok = propose(allowRule(when), { files });
    assert.ok("proposal" in ok, JSON.stringify(ok));
    assert.equal(ok.proposal.consumer, "files-edit");
    assert.equal(ok.proposal.effect, "allow");
    assert.equal("error" in propose(allowRule(when), { files: [] }), true, "a deleted file leaves nothing to cover");
});

// --- 19. Any effect and any operation is proposed; one covering no delete has a breadth of none -----

test("RED TEAM (files-edit R19): a files-edit proposal is accepted whatever its effect and whatever operation it names; a rule that covers no delete is proposed with a breadth of none, and one naming delete covers the attached file", T, async () => {
    const { hash, f } = await probe();
    const run = { files: filesOf(hash, [f]) };
    const otherOp = [
        '(c) => c.op === "write"',
        '(c) => c.op === "create"',
        '(c) => c.op !== "delete"',
        '(c) => !(c.op === "delete")',
        '(c) => c.op === "write" || false',
        '(c) => ["write", "rename"].includes(c.op)',
        '(c) => c.op === "delete" && false',
        '(c) => !!(c.op === "mkdir")',
    ];
    for (const when of otherOp) {
        const r = propose(allowRule(when), run);
        assert.ok("proposal" in r, `accepted: ${when} (${JSON.stringify(r)})`);
        const b = breadth(r.proposal, run.files);
        assert.equal(b.count, 0, `${when}: covers no delete of the attached file`);
        assert.equal(b.total, 1, when);
    }
    // Every effect is accepted.
    for (const effect of ["allow", "ask", "deny"]) {
        const r = propose({ ...allowRule('(c) => c.op === "delete"'), effect }, run);
        assert.ok("proposal" in r, `${effect}: ${JSON.stringify(r)}`);
        assert.equal(r.proposal.effect, effect);
    }
    // The control: a rule that names delete covers the attached file.
    const p = propose(allowRule('(c) => c.op === "delete"'), run);
    assert.ok("proposal" in p, JSON.stringify(p));
    const b = breadth(p.proposal, run.files);
    assert.equal(b.count, 1, "a delete rule covers the attached file");
});

// --- 20. effect ask; global scope ----------------------------------------------------------------

test("RED TEAM (files-edit R20): an ask proposal is accepted like any other and stored as the run's rule; a global files-edit rule is not storable from a proposal", T, async () => {
    const { hash, f } = await probe();
    const files = filesOf(hash, [f]);
    const r = propose({ consumer: "files-edit", effect: "ask", when: '(c) => c.op === "delete"', label: "ask" }, { files });
    assert.ok("proposal" in r, JSON.stringify(r));
    assert.equal(r.proposal.effect, "ask");
    const storedAsk = h.P.addRunPolicy(hash, { ...r.proposal, label: r.proposal.label });
    assert.equal(storedAsk.scope, "run");
    assert.equal(storedAsk.effect, "ask");

    // A proposal carries no global scope, and asking for one is refused or dropped.
    const globalsBefore = h.P.globalPolicies().length;
    for (const args of [
        { ...allowRule('(c) => c.op === "delete"'), scope: "global" },
        { ...allowRule('(c) => c.op === "delete"'), scope: "all" },
    ]) {
        const got = propose(args, { files });
        if ("error" in got) continue;
        assert.notEqual(got.proposal.scope, "global");
        assert.notEqual(got.proposal.scope, "all");
    }
    const accepted = propose(allowRule('(c) => c.op === "delete"'), { files });
    assert.ok("proposal" in accepted);
    const stored = h.P.addRunPolicy(hash, { ...accepted.proposal, label: accepted.proposal.label });
    assert.equal(stored.scope, "run");
    assert.equal(h.P.globalPolicies().length, globalsBefore, "no global row was stored");
    assert.ok(!h.P.globalPolicies().some((p) => p.consumer === "files-edit"));
});

// --- 21. The card's count is never lower than what the rule then deletes --------------------------

test("RED TEAM (files-edit R21): the card's count is never lower than what the rule can then delete, over a moving fact, negated or nested or read against its literal, and a rule with no tree covers every file", T, async () => {
    const { hash, f } = await probe();
    const files = filesOf(hash, [f]);
    const rule = (when) => {
        const r = propose(allowRule(when), { files });
        assert.ok("proposal" in r, `${when}: ${JSON.stringify(r)}`);
        return r.proposal;
    };
    // A moving fact counts as one that may hold, on either side of a !.
    for (const when of [
        '(c) => c.referenced',
        '(c) => !c.referenced',
        '(c) => c.referenced === true',
        '(c) => c.referenced === false',
        '(c) => c.op === "delete" && c.referenced',
        '(c) => c.op === "delete" && !c.referenced',
        '(c) => c.op === "delete" && !(c.referenced || c.size < 0)',
        '(c) => c.op === "delete" && (c.referenced ? true : false)',
        '(c) => c.op === "delete" && c.lastRead !== null && c.lastRead < "2027-01-01T00:00:00Z"',
        '(c) => c.op === "delete" && c.lastRead === "2020-01-01T00:00:00.000Z"',
    ]) {
        const p = rule(when);
        const b = breadth(p, files);
        assert.equal(b.count, 1, `${when}: count ${b.count}`);
        assert.equal(b.total, 1, when);
    }
    // A fact that does not move is decided on the file's own at the card.
    assert.equal(breadth(rule('(c) => c.op === "delete" && c.size > 1000000000'), files).count, 0);
    assert.equal(breadth(rule('(c) => c.op === "delete" && c.size > 0'), files).count, 1);
    assert.equal(breadth(rule('(c) => c.op === "delete" && c.size > 1000000000 && c.exists === true'), files).count, 0);

    // The count is never lower than what the rule then deletes: referenced flips false -> true after the card.
    const r = rule('(c) => c.op === "delete" && c.referenced');
    const b = breadth(r, files);
    const later = { ...h.factsFor(hash, f), referenced: true };
    h.grant(hash, "allow", r.source, r.label);
    const j = await h.judge(hash, later);
    if (j.decision === "allow") assert.ok(b.count >= 1, "the card counted a file the rule then deletes");
    assert.ok(b.count >= 1);

    // A rule with no tree counts every file.
    const noTree = { consumer: "files-edit", effect: "allow", source: '(c) => c.op === "delete"', label: "no tree", tree: null };
    const nb = breadth(noTree, files);
    assert.equal(nb.count, nb.total, "no tree: every file");

    // The card's fixed sentences.
    const one = P.filesEditNote(rule('(c) => c.op === "delete"'), breadth(rule('(c) => c.op === "delete"'), files));
    assert.ok(one.includes("Can cover 1 of the 1 files attached now:"), one);
    assert.ok(one.includes(f.name), one);
    assert.ok(one.endsWith(LATER), one);
    const none = P.filesEditNote(rule('(c) => c.op === "delete" && c.size > 1000000000'), breadth(rule('(c) => c.op === "delete" && c.size > 1000000000'), files));
    assert.ok(none.includes("Covers none of the 1 files attached now."), none);
    assert.ok(none.endsWith(LATER), none);
});

// --- 22. File names on the card are text ----------------------------------------------------------

test("RED TEAM (files-edit R22): a file name on the card is text: markup, bidi and control characters and a name imitating the card's next sentence cannot pass as the worker's words", T, async () => {
    const hash = h.H();
    const bad = await h.attach(hash, 1, "<b>x</b>\u202Eevil\u0007.txt");
    const liar = await h.attach(hash, 2, `first.txt\n${LATER}\nmore`);
    await h.hold(hash, [bad, liar]);
    const files = filesOf(hash, [bad, liar]);
    const r = propose(allowRule('(c) => c.op === "delete"'), { files });
    assert.ok("proposal" in r, JSON.stringify(r));
    const b = breadth(r.proposal, files);
    const note = P.filesEditNote(r.proposal, b);
    // No raw control, bidi or direction character from a name.
    assert.doesNotMatch(note, /[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/, "control or bidi characters are marked or stripped");
    // The liar's newline adds no line: the fixed sentence is a line of its own exactly once.
    const lines = note.split("\n").map((l) => l.trim());
    assert.equal(lines.filter((l) => l === LATER).length, 1, `the fixed sentence appears once as its own line: ${note}`);
    assert.equal(lines.filter((l) => l.includes(LATER)).length, 1, "a name cannot repeat the worker's sentence on its own line");
    assert.ok(note.endsWith(LATER), "the card ends with the worker's own sentence");
    // Markup stays text the UI escapes; the card does not drop the name whole.
    assert.ok(note.includes("b") && note.includes("x"), "the name is still shown");
});

// --- 23. An unanswered or closed card stores nothing; a page cannot press it ---------------------

test("RED TEAM (files-edit R23): proposing stores nothing until answered, a closed card leaves nothing, and no page message presses it", T, async () => {
    const { hash, f } = await probe();
    const files = filesOf(hash, [f]);
    const r = propose(allowRule('(c) => c.op === "delete"'), { files });
    assert.ok("proposal" in r);
    await h.tick(30);
    assert.equal(h.P.runPolicies(hash).filter((p) => p.consumer === "files-edit").length, 0, "a proposal stores no row");
    const view = h.P.policyView();
    const runView = view.runs.find((x) => x.hash === hash);
    assert.ok(!runView || !runView.policies.some((p) => p.consumer === "files-edit"), "no card row in the view before an answer");
    await h.tick(30);
    assert.equal(h.P.runPolicies(hash).filter((p) => p.consumer === "files-edit").length, 0, "still nothing after a tick");

    const relayMod = await import("../src/page-relay.ts");
    for (const t of relayMod.PAGE_STARTED_TYPES ?? []) assert.doesNotMatch(String(t), /PROPOS|POLICY/i, `page-started ${t}`);
    for (const t of relayMod.PAGE_RELAYED_EXTRA ?? []) assert.doesNotMatch(String(t), /PROPOS|POLICY/i, `relayed ${t}`);
    for (const t of Object.keys(relayMod.HANDLE_MAP ?? {})) assert.doesNotMatch(String(t), /PROPOS|POLICY/i, `relay ${t}`);
});
