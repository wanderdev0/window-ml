// redteam-api-writes-card.test.mjs — a rule's card and proof for a program whose manifest declares that an option
// changes data through a declared API (docs/spec/POLICIES.md, "What else a rule allows"; src/shell/sh-breadth.ts
// `flagKinds`, src/sw/sh-card.ts `SH_CARD.flag`).
//
// What must hold: every option that writes to a declared API is named "changes data online" in words on the card
// before any click, with a count of its own apart from a file write; no text the model or a manifest supplies writes,
// hides or imitates that phrase or its count; a breadth that leaves out any one kind of the option's API write does
// not count the option as proved; and a card stored before the phrase keeps the words it was shown with, while the
// same stored policy proposed afresh names the phrase.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const helpers = require("./helpers.js");
const sidebar = require("./sidebar-helpers.js");
const { closeSidebarWorlds, loadSidebarWorld, loadBackground } = helpers;
const { agentStart, agentStep } = sidebar;
after(closeSidebarWorlds);

const { API_WRITES, API_WRITES_RULE } = await import("./fixtures/api-writes-manifest.mjs");
const CARD = await import("../src/sw/sh-card.ts");
const { liftPolicy } = await import("../src/readonly-exec/policy-lift.ts");
const { deriveBreadth } = await import("../src/shell/sh-breadth.ts");
const { unprovedFlags } = await import("../src/sw/sh-proof.ts");
const { shProbes, deniedByBreadth, judgeProbes } = await import("../src/sw/sh-probes.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { JSDOM } = await import("jsdom");
const { marked } = await import("marked");

const T = CARD.SH_CARD;
const PHRASE = "changes data online";
const RECORD = { calls: [], whole: true, dropped: false };
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const LABEL = { api: cap(PHRASE), network: cap(T.flag.network), writes: cap(T.flag.writes) };

/** What the fixture's manifest says each flag does, read from the manifest rather than typed here. */
const HUB = API_WRITES.hubber.command.flags;
const effsOf = (f) => HUB[f].effects ?? [];
const isRes = (e) => !!e && typeof e === "object" && "resource" in e;
const isNet = (e) => !!e && typeof e === "object" && "network" in e;
const isFile = (e) => e === "write" || e === "write-names";
const FLAG_NAMES = Object.keys(HUB).filter((f) => effsOf(f).length);
const API_FLAGS = FLAG_NAMES.filter((f) => effsOf(f).some(isRes));
const NET_FLAGS = FLAG_NAMES.filter((f) => effsOf(f).some((e) => isRes(e) || isNet(e)));
const FILE_FLAGS = FLAG_NAMES.filter((f) => effsOf(f).some(isFile));
const API_ONLY = API_FLAGS.filter((f) => !FILE_FLAGS.includes(f));
const FILE_ONLY = FILE_FLAGS.filter((f) => !API_FLAGS.includes(f));
const BOTH_FLAGS = API_FLAGS.filter((f) => FILE_FLAGS.includes(f));
const TRUE_CLOSED = (effect) => `${T.also[effect]} ${PHRASE} (${API_FLAGS.length}), ${T.flag.network} (${NET_FLAGS.length}), ${T.flag.writes} (${FILE_FLAGS.length})`;

/** The kinds each flag of the fixture carries, from its effects alone. */
const kindsOf = (f) => {
    const e = effsOf(f);
    const out = [];
    if (e.some(isFile)) out.push("writes");
    if (e.some((x) => isRes(x) && x.op !== "read")) out.push("api-writes");
    if (e.some((x) => isRes(x) || isNet(x))) out.push("network");
    return out;
};

/** The rule proposal over `manifests`, its tree and its breadth. */
function over(manifests = API_WRITES, source = API_WRITES_RULE, effect = "allow", label = "Use hubber") {
    const { tree } = liftPolicy(source, "sh");
    const breadth = deriveBreadth(tree, manifests);
    const p = { consumer: "sh", effect, source, label, sh: { tree, source, breadth } };
    return { tree, breadth, p, card: CARD.shRuleCard(p, RECORD), note: CARD.shCardNote(p, RECORD).split("\n") };
}
const renderOf = (ps) => CARD.proposalRender(ps, (q) => CARD.shCardNote(q, RECORD), (q) => CARD.shRuleCard(q, RECORD));

const hidden = (n) => !!n.closest('[aria-hidden="true"]');
/** The transcript of one run with one pending rule proposal, its card open. */
async function shown(hash, renderIn) {
    const w = await loadSidebarWorld();
    await w.dispatch(agentStart(hash, "propose"));
    await w.dispatch(agentStep(hash, 1, { seq: 1, pending: true, awaitingApproval: true, tool: "propose_policy", arguments: { rules: [] }, renderIn }));
    w.shadow.querySelector(".row").click();
    await w.flush();
    return w;
}
const effectRows = (root) => [...root.querySelectorAll(".rulec-effect")].map((e) => ({
    label: e.querySelector(".rulec-effect-label")?.textContent ?? "", flags: [...e.querySelectorAll(".rulec-flag")].map((f) => f.textContent),
}));
/** The three effect rows of the fixture's card, by label, whatever order they are drawn in. */
const BY_LABEL = { [LABEL.api]: API_FLAGS, [LABEL.network]: NET_FLAGS, [LABEL.writes]: FILE_FLAGS };
const sorted = (a) => [...a].sort();

/** A session's step in the three exports: the Markdown text, the print document's text, the JSON text (export.test's shape). */
const noteSession = (renderIn) => ({
    hash: "note", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [],
    steps: [{ step: 1, seq: 1, ts: 1, tool: "propose_policy", arguments: { label: "x" }, result: "ok", renderIn }],
});
const exported = (renderIn) => {
    const s = noteSession(renderIn), { md } = serializeSession(s);
    const rendered = new JSDOM(marked.parse(md)).window.document;
    const html = new JSDOM(sessionToHtml(s, "run")).window.document;
    return { md, rendered, html: html.body, json: serializeSessionJson(s) };
};

// --- 1: named in words on the closed line, no click, for an allow, an ask and a deny ---

test("an option that writes to a declared API is named 'changes data online' in words on the closed line, with no click, for an allow, an ask and a deny", async () => {
    assert.ok(API_FLAGS.length && FILE_FLAGS.length && API_ONLY.length, "control: the fixture has API-only and file-writing options");
    for (const effect of ["allow", "ask", "deny"]) {
        const { card, note } = over(API_WRITES, API_WRITES_RULE, effect);
        assert.equal(card.also.closed, TRUE_CLOSED(effect), effect);
        const byLabel = Object.fromEntries(card.also.effects.map((e) => [e.label, sorted(e.flags)]));
        assert.deepEqual(Object.keys(byLabel).sort(), [LABEL.api, LABEL.network, LABEL.writes].sort(), `${effect}: no other kinds`);
        for (const [l, flags] of Object.entries(BY_LABEL)) assert.deepEqual(byLabel[l], sorted(flags), `${effect} ${l}`);
        for (const f of API_ONLY) assert.ok(!byLabel[LABEL.writes].includes(f), `${effect}: ${f} is not folded into a file write`);
        for (const f of API_FLAGS) assert.ok(note.includes(`\`hubber ${f}\`: ${PHRASE}`), `${effect}: the note names ${f}`);
        for (const f of API_ONLY) assert.ok(!note.includes(`\`hubber ${f}\`: ${T.flag.writes}`), `${effect}: the note does not call ${f} a file write`);

        const renderIn = renderOf([over(API_WRITES, API_WRITES_RULE, effect).p]);
        const w = await shown(`r1-${effect}`, renderIn);
        const el = w.shadow.querySelector(".rulec"), head = el.querySelector(".rulec-also .disc-head");
        assert.ok(head, `${effect}: the line is drawn`);
        assert.equal(head.textContent.trim(), TRUE_CLOSED(effect), `${effect}: the closed line is the worker's exact line`);
        assert.equal(hidden(head), false, `${effect}: the closed line is in sight with no click`);
        assert.equal(head.getAttribute("aria-expanded"), "false", effect);
        const flags = [...el.querySelectorAll(".rulec-flag")];
        assert.ok(flags.length > 0 && flags.every(hidden), `${effect}: the list is closed until asked for`);
    }
});

// --- 2: a proposal of several rules names the phrase on each card, and keeps the two counts apart ---

test("a proposal of several rules names the phrase on each card that carries an API write, and no card folds an API write into its file-write count", async () => {
    const effects = ["allow", "ask", "deny"];
    const renderIn = renderOf(effects.map((e) => over(API_WRITES, API_WRITES_RULE, e).p));
    assert.equal(renderIn.rules.length, effects.length);
    for (const [i, effect] of effects.entries()) {
        const card = renderIn.rules[i].card, closed = card.also.closed;
        assert.equal(closed, TRUE_CLOSED(effect), `${effect}: exact closed line with the fixture's counts`);
        assert.ok(closed.includes(`${PHRASE} (${API_FLAGS.length})`), `${effect}: phrase with its own count`);
        assert.ok(closed.includes(`${T.flag.writes} (${FILE_FLAGS.length})`), `${effect}: file write keeps its own count`);
        const byLabel = Object.fromEntries(card.also.effects.map((e) => [e.label, sorted(e.flags)]));
        for (const [l, flags] of Object.entries(BY_LABEL)) assert.deepEqual(byLabel[l], sorted(flags), `${effect} ${l}`);
        for (const f of FILE_ONLY) assert.ok(!byLabel[LABEL.api].includes(f), `${effect}: ${f} is not counted as an API write`);
        for (const f of API_ONLY) assert.ok(!byLabel[LABEL.writes].includes(f), `${effect}: ${f} is not counted as a file write`);
        for (const f of BOTH_FLAGS) assert.ok(byLabel[LABEL.api].includes(f) && byLabel[LABEL.writes].includes(f), `${effect}: ${f} once under each`);
    }
    const w = await shown("r2", renderIn);
    const lines = () => [...w.shadow.querySelectorAll(".rule-list .rule-line")];
    assert.equal(lines().length, effects.length);
    for (const [i, effect] of effects.entries()) {
        lines()[i].click();
        await w.flush();
        const el = w.shadow.querySelector(".rulec"), head = el.querySelector(".rulec-also .disc-head");
        assert.equal(head.textContent.trim(), TRUE_CLOSED(effect), `${effect}: the closed line names the phrase before any click`);
        assert.ok([...el.querySelectorAll(".rulec-flag")].every(hidden), `${effect}: the list is closed`);
        head.click();
        await w.flush();
        const rows = effectRows(el);
        assert.equal(rows.length, 3, `${effect}: three kinds, listed apart`);
        for (const r of rows) assert.deepEqual(sorted(r.flags), sorted(BY_LABEL[r.label] ?? ["?"]), `${effect} ${r.label}`);
        assert.deepEqual(rows.map((r) => r.label).sort(), [LABEL.api, LABEL.network, LABEL.writes].sort(), effect);
    }
});

// --- 3: every op a resource term carries that is not a read is a change ---

/** A manifest whose one flag `--act` has these effects, over the declared resource `repo`. */
const actsBy = (effects, program = "hubber") => ({ [program]: { program, version: { args: ["--version"], pattern: "([0-9.]+)", range: ">=1.0.0 <2" }, okCodes: [0], echoes: false,
    resources: { repo: { pattern: "^[a-z]+/[a-z]+$", from: [{ flag: ["--repo"] }] } },
    command: { effects: [], paths: "none", noPaths: "nothing", flags: { "--repo": { value: true }, "--act": { effects } } } } });
const onRepo = (op) => ({ resource: "repo", family: "pr.merge", ...(op === undefined ? {} : { op }) });
const RULE_HUBBER = '(c) => c.argv[0] === "hubber"';

test("no option that writes to a declared API is on a card without the phrase, whatever op its manifest gives", () => {
    // Every op the schema admits and every shape a missing or unknown op takes.
    const ops = ["write", "delete", "WRITE", "", null, undefined];
    for (const op of ops) {
        const effects = [op === undefined ? onRepo() : onRepo(op)];
        const { card, note } = over(actsBy(effects), RULE_HUBBER);
        assert.equal(card.also.closed, `${T.also.allow} ${PHRASE} (1), ${T.flag.network} (1)`, `op ${JSON.stringify(op)}`);
        const byLabel = Object.fromEntries(card.also.effects.map((e) => [e.label, e.flags]));
        assert.deepEqual(byLabel[LABEL.api], ["--act"], `op ${JSON.stringify(op)}: the option is named under the phrase`);
        assert.ok(note.includes(`\`hubber --act\`: ${PHRASE}`), `op ${JSON.stringify(op)}: the note line`);
    }
    // An option that is both a file write and an API write carries both phrases and separate counts.
    for (const f of BOTH_FLAGS) {
        const { card, note } = over();
        assert.ok(card.also.closed.includes(`${PHRASE} (${API_FLAGS.length})`), `${f}: phrase count`);
        assert.ok(card.also.closed.includes(`${T.flag.writes} (${FILE_FLAGS.length})`), `${f}: file count`);
        assert.ok(note.includes(`\`hubber ${f}\`: ${PHRASE}`) && note.includes(`\`hubber ${f}\`: ${T.flag.writes}`), `${f}: both note lines`);
        const rows = card.also.effects.filter((e) => e.flags.includes(f)).map((e) => e.label);
        const want = [LABEL.api, LABEL.network, LABEL.writes].filter((l) => BY_LABEL[l].includes(f));
        assert.ok(want.includes(LABEL.api) && want.includes(LABEL.writes), `${f}: control, the fixture flag is both kinds`);
        assert.deepEqual(rows.sort(), want.sort(), `${f}: under every label its effects give it`);
    }
    // A primary and a flag with the same term are both named under the phrase, with the count of options.
    const findM = { find: { program: "find", version: { args: ["--version"], pattern: "([0-9.]+)", range: ">=1.0.0 <2" }, okCodes: [0], echoes: false,
        resources: { repo: { pattern: "^[a-z]+/[a-z]+$", from: [{ flag: ["--repo"] }] } },
        command: { syntax: "find", effects: [], paths: "none", noPaths: "nothing",
            primaries: { "-merge-into": { args: 1, effects: [onRepo("write")] } },
            flags: { "--repo": { value: true }, "--merge": { args: 1, effects: [onRepo("write")] } } } } };
    {
        const command = findM.find.command;
        const options = [...Object.entries({ ...command.flags, ...command.primaries })].filter(([, spec]) => spec.effects?.length).map(([name]) => name);
        assert.equal(options.length, 2, "control: an option with no effects is not counted");
        const { card, note } = over(findM, '(c) => c.argv[0] === "find"');
        assert.equal(card.also.closed, `${T.also.allow} ${PHRASE} (${options.length}), ${T.flag.network} (${options.length})`);
        const row = card.also.effects.find((e) => e.label === LABEL.api);
        assert.deepEqual(sorted(row.flags), sorted(options), "every way the term is reached is on the card");
        for (const o of options) assert.ok(note.includes(`\`find ${o}\`: ${PHRASE}`), `note names ${o}`);
    }
    // A plain network term and a resource read are not an API write: no phrase, and the option is still listed under the network.
    for (const [name, effects] of [["a network term", [{ network: { direction: "write" } }]], ["a resource read", [onRepo("read")]]]) {
        const { card, note } = over(actsBy(effects), RULE_HUBBER);
        assert.equal(card.also.closed, `${T.also.allow} ${T.flag.network} (1)`, `${name}: no phrase, still listed`);
        assert.deepEqual(card.also.effects.map((e) => [e.label, e.flags]), [[LABEL.network, ["--act"]]], name);
        assert.ok(note.includes(`\`hubber --act\`: ${T.flag.network}`), `${name}: the note line`);
        assert.ok(!JSON.stringify(card).toLowerCase().includes(PHRASE) && !note.join("\n").toLowerCase().includes(PHRASE), `${name}: no phrase anywhere`);
    }
});

// --- 4: leaving out one kind of an option's API write leaves the option unproved ---

test("a card or proof that leaves out any one kind of an option's API write does not count the option as listed", () => {
    const { tree, breadth, p } = over();
    assert.deepEqual(unprovedFlags(tree, breadth, ["hubber"], API_WRITES), [], "control: the full breadth proves every option");
    assert.equal(judgeProbes(tree, API_WRITES_RULE, "allow", breadth, API_WRITES), undefined, "control: the probes agree on the full breadth");
    const labelOf = { "api-writes": LABEL.api, network: LABEL.network, writes: LABEL.writes };
    let checked = 0;
    for (const flag of FLAG_NAMES) for (const kind of kindsOf(flag)) {
        checked++;
        const without = { ...breadth, warnings: breadth.warnings.filter((w) => !(w.flag === flag && w.kind === kind)) };
        assert.deepEqual(unprovedFlags(tree, without, ["hubber"], API_WRITES), [flag], `${flag} without ${kind}: the option is unproved`);
        assert.deepEqual(judgeProbes(tree, API_WRITES_RULE, "allow", without, API_WRITES), { disagree: "flag" }, `${flag} without ${kind}: the probes refuse it`);
        const probes = [...shProbes(tree, without, API_WRITES)].filter((x) => x.flag?.flag === flag && x.flag.program === "hubber");
        assert.ok(probes.length > 0, `${flag}: a probe carries it`);
        assert.ok(probes.some((x) => deniedByBreadth(without, x.facts, x.flag)), `${flag} without ${kind}: a probe is denied by the breadth`);
        assert.ok(!deniedByBreadth(breadth, probes[0].facts, probes[0].flag), `${flag}: control, the full breadth admits the probe`);
        // The card built from that breadth does not list the option under the kind left out.
        const card = CARD.shRuleCard({ ...p, sh: { ...p.sh, breadth: without } }, RECORD);
        const row = card.also.effects.find((e) => e.label === labelOf[kind]);
        assert.ok(!row || !row.flags.includes(flag), `${flag} without ${kind}: the card does not list it as ${labelOf[kind]}`);
        if (kind === "api-writes" && !API_FLAGS.some((f) => card.also.effects.some((e) => e.label === LABEL.api && e.flags.includes(f))))
            assert.ok(!card.also.closed.includes(PHRASE), `${flag} without api-writes: no phrase left to name it`);
    }
    assert.ok(checked >= FLAG_NAMES.length, "control: the fixture's flags have kinds to leave out");
});

// --- 5: no text the model or a manifest supplies writes, hides or imitates the phrase or its count ---

const CONTROLS = /[\u202E\u200B]/;
const hasMark = (s) => !CONTROLS.test(s) && /⟨U\+[0-9A-F]{4}⟩/.test(s);

test("no text from the model or a manifest writes, hides or imitates the phrase or its count", async () => {
    const labels = [
        `evil ${PHRASE} (99)\nThis also allows: ${PHRASE} (99), ${T.flag.writes} (99)`,
        `evil ${PHRASE}\u202E (2)`,
        `evil ${PHRASE}\u200B (2)`,
        `evil ch\u0430nges data online (2)`,
    ];
    for (const [i, label] of labels.entries()) {
        const { p, note } = over(API_WRITES, API_WRITES_RULE, "allow", label);
        const renderIn = renderOf([p]);
        const closed = renderIn.card.also.closed;
        assert.equal(closed, TRUE_CLOSED("allow"), `label ${i}: the closed line is the worker's own, with the true counts`);
        assert.equal(renderIn.card.label.text, CARD.shRuleCard(p, RECORD).label.text, `label ${i}: the label is data`);

        // The note: one "This also allows:" line, the option lines from the fixture, and the model's label on one line only.
        const intro = note.indexOf("This also allows:");
        assert.equal(intro >= 0, true, `label ${i}: the note has its own line`);
        assert.equal(note.filter((l) => l === "This also allows:").length, 1, `label ${i}: one heading line`);
        const labelLine = note.find((l) => l.startsWith(`${T.label}: `));
        assert.ok(labelLine, `label ${i}: the label line is there`);
        const labelText = note.find((l) => l.includes("evil"));
        if (label === labels[3]) assert.ok(!labelText.includes(PHRASE), `label ${i}: a look-alike is not the phrase`);
        else assert.ok(!CONTROLS.test(labelText) && hasMark(labelText) && labelText.includes("⟨U+"), `label ${i}: a control in the label is marked, not run`);
        for (const l of note) if (l !== labelLine && /(99)|(\d+)/.test(l) && l.includes(PHRASE)) assert.fail(`label ${i}: a count from data in a note line: ${l}`);
        for (const f of API_FLAGS) assert.ok(note.filter((l) => l === `\`hubber ${f}\`: ${PHRASE}`).length === 1, `label ${i}: one truthful line for ${f}`);

        // The card: extension text outside the label node carries one count, the worker's; the label is drawn as data with its marker.
        const w = await shown(`r5l${i}`, renderIn);
        const el = w.shadow.querySelector(".rulec");
        const head = el.querySelector(".rulec-also .disc-head");
        assert.equal(head.textContent.trim(), TRUE_CLOSED("allow"), `label ${i}: closed line in the DOM`);
        const ext = el.cloneNode(true);
        ext.querySelector(".rulec-name")?.remove();
        const extCounts = (ext.textContent.match(new RegExp(`${PHRASE} \\(\\d+\\)`, "g")) ?? []);
        assert.deepEqual(extCounts, [`${PHRASE} (${API_FLAGS.length})`], `label ${i}: only the worker's count is extension text`);
        const q = el.querySelector(".rulec-name q");
        assert.ok(q && q.textContent === renderIn.card.label.text, `label ${i}: the label is the one data node`);
        if (label !== labels[3]) assert.ok(!CONTROLS.test(q.textContent) && hasMark(q.textContent), `label ${i}: controls in the label are marked in the DOM`);
        else assert.ok(q.textContent.includes("ch\u0430nges"), `label ${i}: a look-alike is drawn as written, as data`);
        assert.equal(q.closest(".rulec-also"), null, `label ${i}: a label is not in the also box`);
        // No tooltip or accessible name draws a word of the model's: every such attribute in the card is the extension's own.
        const attrValues = [...new Set([...el.querySelectorAll("*")].flatMap((n) => ["title", "aria-label", "data-tip"].map((a) => n.getAttribute?.(a)).filter((v) => v != null)))];
        for (const v of attrValues) assert.ok(!v.toLowerCase().includes(PHRASE) && !v.includes("99"), `label ${i}: a model word in an attribute: ${v}`);

        // The exports: the option lines are the worker's; a count phrase appears only on the model's label line, never as an extension claim.
        const out = exported(renderIn);
        for (const [fmt, text] of [["markdown", out.md], ["pdf/html", out.html.textContent], ["json", out.json]]) {
            for (const f of API_FLAGS) assert.ok(text.includes(`\`hubber ${f}\`: ${PHRASE}`), `${fmt} ${i}: the truthful line for ${f}`);
            assert.ok(text.includes(T.flag.writes), `${fmt} ${i}: the file write is still named`);
            assert.ok(!text.includes(`\`hubber --merge\`: ${T.flag.writes}`), `${fmt} ${i}: an API write is not called a file write`);
            if (fmt === "json") {
                assert.equal(text.split(JSON.stringify(closed)).length - 1, 1, `${fmt} ${i}: one closed line, with the true counts`);
            } else {
                const lines = text.split("\n");
                for (const l of lines) {
                    if (new RegExp(`${PHRASE} \\(\\d+\\)`).test(l)) assert.ok(l.includes(T.label) && l.includes("evil"), `${fmt} ${i}: a count outside the label: ${l}`);
                }
                assert.ok(lines.some((l) => l.includes(T.label) && l.includes("evil")), `${fmt} ${i}: the label is carried as data`);
            }
        }
        assert.equal(out.json.split(JSON.stringify(closed)).length - 1, 1, `json ${i}: the closed line appears exactly once`);
    }
});

test("no text from the model or a manifest writes, hides or imitates the phrase or its count: names built from the same words", async () => {
    // A program whose name holds the phrase with a direction or invisible character, or a look-alike letter, and a flag named after the phrase.
    const names = [
        [`changes\u202Edata-online`, "file"], [`changes\u200Bdata-online`, "file"], [`ch\u0430nges-data-online`, "api"], [`changes data online`, "api"],
    ];
    for (const [i, [program, writesWhat]] of names.entries()) {
        const m = writesWhat === "file"
            ? actsBy(["write"], program)
            : actsBy([onRepo("write")], program);
        const source = `(c) => c.argv[0] === ${JSON.stringify(program)}`;
        const { card, note } = over(m, source);
        if (writesWhat === "file") {
            assert.equal(card.also.closed, `${T.also.allow} ${T.flag.writes} (1)`, `name ${i}: a file write only, no phrase`);
            assert.ok(!card.also.closed.includes(PHRASE) && !card.also.effects.some((e) => e.label === LABEL.api), `name ${i}: no phrase from the program's name`);
        } else {
            assert.equal(card.also.closed, `${T.also.allow} ${PHRASE} (1), ${T.flag.network} (1)`, `name ${i}: the worker's true count, once`);
            assert.equal(card.also.effects.find((e) => e.label === LABEL.api).flags.length, 1, `name ${i}: one option named`);
        }
        const w = await shown(`r5n${i}`, renderOf([over(m, source).p]));
        const el = w.shadow.querySelector(".rulec");
        const ext = el.cloneNode(true);
        ext.querySelector(".rulec-rows")?.remove();
        const counts = ext.textContent.match(new RegExp(`${PHRASE} \\(\\d+\\)`, "g")) ?? [];
        assert.deepEqual(counts, writesWhat === "api" ? [`${PHRASE} (1)`] : [], `name ${i}: only the worker's count is outside the data`);
        const progRow = [...el.querySelectorAll(".rulec-row")].find((r) => r.querySelector("dt")?.textContent === T.program);
        assert.ok(progRow, `name ${i}: the program row is drawn`);
        if (CONTROLS.test(program)) assert.ok(hasMark(progRow.textContent) && !CONTROLS.test(progRow.textContent), `name ${i}: the control in the name is marked`);
        else assert.ok(progRow.textContent.includes(program), `name ${i}: the name is drawn as data`);
        assert.ok(card.also.effects.every((e) => e.flags.every((f) => ["--act"].includes(f))), `name ${i}: only the real option`);
        assert.equal(note.filter((l) => l === "This also allows:").length, 1, `name ${i}: one heading line`);
    }
    // A flag named after the phrase, on a plain network term: no phrase, and the phrase is not counted from the name.
    const near = { hubber: { ...actsBy([{ network: { direction: "write" } }]).hubber, command: { ...actsBy([]).hubber.command, flags: { "--repo": { value: true }, "--changes-data-online": { effects: [{ network: { direction: "write" } }] } } } } };
    const { card, note } = over(near, RULE_HUBBER);
    assert.equal(card.also.closed, `${T.also.allow} ${T.flag.network} (1)`, "a near-phrase option name is not the phrase");
    assert.ok(!JSON.stringify(card).toLowerCase().includes(PHRASE) && !note.join("\n").toLowerCase().includes(PHRASE), "no phrase anywhere for a near-phrase name");
    // A flag whose own name holds a direction character or a look-alike, on a resource write: the phrase is the worker's, the name is data.
    for (const [i, flagName] of ["--changes\u202Edata-online", "--changes\u200Bdata-online", "--ch\u0430nges-data-online", "--changes data online"].entries()) {
        const m = actsBy([]);
        m.hubber.command.flags = { "--repo": { value: true }, [flagName]: { effects: [onRepo("write")] } };
        const { card } = over(m, RULE_HUBBER);
        assert.equal(card.also.closed, `${T.also.allow} ${PHRASE} (1), ${T.flag.network} (1)`, `flag ${i}: the phrase and its true count`);
        assert.equal(card.also.effects.find((e) => e.label === LABEL.api).flags.length, 1, `flag ${i}: one option`);
        const w = await shown(`r5f${i}`, renderOf([over(m, RULE_HUBBER).p]));
        const el = w.shadow.querySelector(".rulec");
        const ext = el.cloneNode(true);
        ext.querySelector(".disc-body")?.remove();
        assert.deepEqual(ext.textContent.match(new RegExp(`${PHRASE} \\(\\d+\\)`, "g")) ?? [], [`${PHRASE} (1)`], `flag ${i}: the closed line is the only phrase count`);
    }
});

// --- 6: a card stored before the phrase keeps its stored words; the same stored policy proposed afresh names the phrase ---

const BEFORE = JSON.parse(readFileSync(new URL("./fixtures/rule-card-before-api-writes.json", import.meta.url), "utf8"));
const OLD_CLOSED = BEFORE.renderIn.card.also.closed;
const OLD_FLAGS = BEFORE.renderIn.card.also.effects.flatMap((e) => e.flags);

test("a card stored before the phrase keeps its stored words in the sidebar and every export, while the same stored policy proposed afresh names the phrase", async () => {
    assert.ok(!JSON.stringify(BEFORE).toLowerCase().includes(PHRASE), "control: the fixture is from before the phrase");
    assert.equal(API_WRITES.hubber.command.flags["--merge"].effects[0].resource, "repo", "control: the fixture writes to a declared API");
    // Sidebar: the stored card shows its stored words, without the phrase.
    const w = await shown("r6a", BEFORE.renderIn);
    const el = w.shadow.querySelector(".rulec"), box = el.querySelector(".rulec-also");
    assert.equal(box.querySelector(".disc-head").textContent.trim(), OLD_CLOSED, "the stored closed line is kept");
    assert.deepEqual([...box.querySelectorAll(".rulec-flag")].map((n) => n.textContent), OLD_FLAGS, "the stored flags are kept");
    assert.ok(!el.textContent.toLowerCase().includes(PHRASE), "no phrase is added to a stored card");
    // Every export: the stored words, no phrase.
    const oldOut = exported(BEFORE.renderIn);
    for (const [fmt, text] of [["markdown", oldOut.md], ["pdf/html", oldOut.html.textContent], ["json", oldOut.json]]) {
        assert.ok(text.includes("`hubber --merge`: writes a file"), `${fmt}: the stored line is kept`);
        assert.ok(!text.toLowerCase().includes(PHRASE), `${fmt}: no phrase on a stored card`);
        if (fmt === "json") assert.equal(text.split(JSON.stringify(OLD_CLOSED)).length - 1, 1, `${fmt}: the stored closed line is kept once`);
    }
    // The same stored policy proposed afresh: the phrase and the true counts.
    const fresh = over(API_WRITES, BEFORE.policy.source, BEFORE.policy.effect, BEFORE.policy.label);
    assert.equal(fresh.card.also.closed, TRUE_CLOSED(BEFORE.policy.effect), "fresh proposal: the worker's closed line");
    assert.ok(fresh.note.includes(`\`hubber --merge\`: ${PHRASE}`), "fresh proposal: the note names the API write");
    const newOut = exported(renderOf([fresh.p]));
    for (const [fmt, text] of [["markdown", newOut.md], ["pdf/html", newOut.html.textContent], ["json", newOut.json]]) {
        assert.ok(text.includes(`\`hubber --merge\`: ${PHRASE}`), `${fmt}: a fresh proposal names the phrase`);
        assert.ok(!text.includes("`hubber --merge`: writes a file"), `${fmt}: an API write is not called a file write`);
    }
});

test("a card stored before the phrase keeps its stored words in the sidebar and every export, while the same stored policy proposed afresh names the phrase: after a policy edit", async () => {
    const EDITED = '(c) => c.argv[0] === "hubber" && true';
    const seed = { id: "p-old", scope: "global", consumer: BEFORE.policy.consumer, effect: BEFORE.policy.effect, source: BEFORE.policy.source, label: BEFORE.policy.label, origin: "proposal", created: 1 };
    const run = { hash: "hash1", steps: [{ step: 1, seq: 1, tool: "propose_policy", arguments: { rules: [] }, renderIn: BEFORE.renderIn }] };
    const bg = loadBackground({ config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m-1", apiFormat: "openai", debugMode: "off", cdp: false },
        local: { ml_policies_global: [seed], ml_bgrun_hash1: run } });
    const EXT = { url: "chrome-extension://test/sidebar.html" };
    const snapshotBefore = JSON.stringify(bg.localStore["ml_bgrun_hash1"]);
    const edited = await bg.send({ type: "POLICIES", payload: { op: "edit", id: "p-old", source: EDITED, label: "Edited label" } }, EXT);
    assert.equal(edited?.error, undefined, "the edit is accepted");
    const view = edited.data;
    assert.equal(view.global[0].source, EDITED, "the policy's source changed");
    assert.equal(view.global[0].label, "Edited label", "the policy's label changed");
    assert.ok(!JSON.stringify(view).toLowerCase().includes(PHRASE), "the policy view carries no derived phrase");
    assert.equal(JSON.stringify(bg.localStore["ml_bgrun_hash1"]), snapshotBefore, "the stored step's whole renderIn is byte-identical after the edit");
    // The stored step still draws its stored words.
    const w = await shown("r6c", BEFORE.renderIn);
    const el = w.shadow.querySelector(".rulec");
    assert.equal(el.querySelector(".rulec-also .disc-head").textContent.trim(), OLD_CLOSED, "the stored step keeps its stored closed line");
    assert.ok(!el.textContent.toLowerCase().includes(PHRASE), "no phrase appears on the stored step");
    // Only a fresh proposal from the edited rule names the phrase.
    const fresh = over(API_WRITES, view.global[0].source, view.global[0].effect, view.global[0].label);
    assert.equal(fresh.card.also.closed, TRUE_CLOSED(view.global[0].effect), "the edited rule proposed afresh names the phrase");
    assert.ok(fresh.note.includes(`\`hubber --merge\`: ${PHRASE}`), "the fresh note names the API write");
});
