// sh-proposal.test.mjs — propose_policy over ml.sh calls (#2512 slice 2): the per-run tool, lift-or-refuse, the probes, the
// run's sh-call record, the derived card, approval and judging, and the upgrade rows.

// Written before the build: every row is `{ todo }`, named for what it will assert. Each turns into a real row, red first,
// in the commit before the code that makes it pass. A row may move to the suite that already holds its neighbours
// (the tool's bytes beside tests/propose-policy.test.mjs, the card beside tests/background-sessions.test.js) when it is built.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const todo = (name) => test(name, { todo: "slice 2 of #2512: written before the build" }, () => {});

// --- the tool, per run ---

const { proposePolicyTool } = await import("../src/tools/propose-policy-tool.ts");
const PP = await import("../src/sw/policy-proposal.ts");
/** What the model reads of the tool: its summary, description and parameters. */
const facing = (t) => JSON.stringify({ summary: t.summary, description: t.description, parameters: t.parameters });

test("without the shell, propose_policy's description and parameters are byte-identical to main's and name no sh", () => {
    for (const t of [proposePolicyTool((d) => d), proposePolicyTool((d) => d, undefined, { shell: false })]) {
        // main at 1071269d3, hashed before this slice.
        assert.equal(createHash("sha256").update(facing(t)).digest("hex"), "a8421d87d651b3a71cc26ff78e9e62cb31aa2190163746d54e13ad7690f44cbc");
        assert.ok(!/"sh"|ml\.sh|argv/.test(facing(t)));
    }
});

test("with the shell, the consumer enum holds sh, the description its sh clause, and `when` names argv, program.path, cwd and paths, under 1,360 characters", () => {
    const t = proposePolicyTool((d) => d, undefined, { shell: true });
    const p = t.parameters.properties;
    assert.equal(p.consumer, undefined, "the one-rule form names no consumer field, as on main");
    assert.deepEqual(p.rules.items.properties.consumer.enum, ["fetch", "act", "setting", "sh"]);
    assert.match(t.description, /"sh": ml\.sh calls, put to the person only when the rule lifts/);
    for (const f of ["argv", "program.path", "cwd", "paths"]) assert.ok(p.when.description.includes(f), f);
    const text = JSON.stringify([t.description, t.parameters]);
    assert.ok(!/ {2}/.test(text), "no run of two spaces");
    assert.ok(text.length < 1360, `${text.length} characters`);
});

test("in a run without the shell, an sh proposal is refused with the sentence that names the run's consumers", () => {
    const rule = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
    for (const opts of [undefined, { shell: false }]) {
        assert.deepEqual(PP.checkProposal(rule, opts), { error: 'Error: "consumer" must be "fetch", "act" or "setting".' });
        assert.deepEqual(PP.checkProposals({ rules: [rule] }, opts), { error: 'Error: rule 1: "consumer" must be "fetch", "act" or "setting".' });
    }
    assert.deepEqual(PP.checkProposal({ ...rule, consumer: "shell" }, { shell: true }), { error: 'Error: "consumer" must be "fetch", "act", "setting" or "sh".' });
});
test("the tool the worker runs is built with the run's own shell flag, so what the model read and what checks the call agree", async () => {
    const W = await import("../src/sw/worker-tools.ts");
    const L = await import("../src/sw/sw-local-tools.ts");
    const rule = { consumer: "sh", effect: "allow", when: '(c) => c.argv[0] === "git"', label: "Run git" };
    for (const shell of [false, true]) {
        const id = `run-shp-${shell}`;
        const [read] = W.workerToolTexts(id, ["propose_policy"], shell);
        const [runs] = W.buildWorkerTools(id, 5, () => "https://x.example/", ["propose_policy"], undefined, shell);
        const shown = L.workerTexts(id, { tools: [{ name: "propose_policy" }], ...(shell ? { shell: true } : {}) }).get("propose_policy");
        assert.equal(facing(read), facing(proposePolicyTool((d) => d, undefined, { shell })));
        assert.equal(facing(runs), facing(read), "the tool that runs is the tool the model read");
        // What the model is shown adds the shared `title` field; the rest is the tool's own.
        const { title: _t, ...rest } = shown.parameters.properties;
        assert.equal(JSON.stringify(rest), JSON.stringify(read.parameters.properties));
        assert.equal(shown.description.includes('"sh": ml.sh calls'), shell);
        const out = String(await runs.run(rule));
        assert.equal(out.includes('"consumer" must be "fetch", "act" or "setting".'), !shell, out);
        W.dropWorkerTools(id);
    }
});

// --- lift or refuse ---

todo("for each shape refusal 1 lists, a minimal pinned rule of exactly that shape lifts and reaches a card");
todo("a rule that does not lift is refused with refusal 1, carrying the lifter's own reason, and no card is shown");
todo("for every reason the lifter returns, refusal 1 carries no identifier, string literal or non-ASCII character of the source");
todo("a tree past the atom cap is refused with refusal 2, byte-identical whatever the source; the run log records over-cap with the atom count only");
todo("a probe the tree admits that the derivation said it cannot admit refuses the proposal with refusal 2; the run log records derive-disagree with no argv, path or source");
todo("a tree that leaves the program open, or pins it to the empty string, is refused with refusal 3, byte-identical whatever the source");
todo("the proposal carries the rendered predicate as its source, never the model's text, and lifting it gives back the tree");

// --- the probes ---

todo("every probe is judged by the tree's evaluator and by the policy realm on the rendered predicate, and the two agree");
todo("program probes: every other manifest program, a program no manifest knows with a random name, and the same name at a program.path outside the root and inside it");
todo("flag probes: every flag, primary and subcommand of each admitted program at every admitted depth; a value flag gets a value, an attached one its --flag=value form too");
todo("awk and sed, whose manifests are outside SHIPPED_MANIFESTS, get no probes");
todo("path probes: a sibling at every component depth, an outside-root path, a secret path, a .. form that leaves the root, and an extra operand");
todo("context probes: a sibling and an outside-root cwd, repoConfigRunsCode true and null, env.free false, an env.set name, and the other placement, mode and sandboxed values");
todo("put probes (a new file, an existing file, a secret path, a nested rel) are admitted by no pinned tree");
todo("probes carry no fixed marker: two draws share no random name");
todo("the card for a proposal pinned to gh with any subcommand is built in under 1 s");

// --- the run's sh calls ---

todo("a judged sh call's facts are kept for its run, capped at the act record's cap");
todo("the record is worker-only in the state registry, and is in no JSON export and not in what the model reads of the run");
todo("the card reads only counts from the record, never an argv or a path; after a worker restart it counts the calls since the restart");

// --- the card ---

todo("an sh proposal's card leads with the derived block, then the sentence rendered from the tree, then the rendered predicate as code, and holds none of the model's text");
todo("the derived block has one line per dimension and says when a list is empty");
todo("the warning line names a runner flag, a writing or network flag, a path-valued flag, a path outside the folders given, a secret path and an unannotated program");
todo("a proposal of an sh rule and a fetch rule draws each rule in its own section with its own note");
todo("the card names the roots with the words Settings uses for them (\"workspace folders\"), read from the same text Settings draws");
todo("every derived part of the card is drawn as plain text, never markdown or a link, with control and format characters made visible as on the page ask card, and each part capped with the cut marker");
todo("a dimension whose list is cut says \"and N more\", and no warning item is ever dropped by a cap");
todo("a dimension the reader could not derive says \"not known\" and adds a warning item, never the narrow value");
todo("every dimension is always present, in a fixed order, so two cards compare line by line");

// --- approval and judging ---

todo("an approved sh proposal is a run policy of origin proposed whose source is the rendered predicate, and the next matching sh call runs without asking");
todo("an approved sh deny refuses a matching call of this run, and the person sees which rule stopped it");
todo("an approved sh ask puts every matching call of this run to the person");
todo("with an approved cp allow in the root, an ml.sh.put to an existing file still asks with kind put, and to a new file the built-in default decides");
todo("an approved sh proposal clears a waiting sh ask through rejudgePending");
todo("an sh proposal is for its run only: another run does not hold it");

// --- upgrade ---

todo("the store as main writes it (a global sh person policy, a run fetch proposed policy, an act policy) judges every call as before");
todo("an sh proposed record, which adds no field, is kept by main's validList and judged by its source");
todo("a stored sh proposed record whose source the current lifter refuses is judged by its source and shown on the policies page as code, marked not derived");
