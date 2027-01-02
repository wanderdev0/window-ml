// secrets-docs-arm.test.mjs — the bench-only "Secrets" section of agent_api_docs and its count-line pointer
// (src/tools/secrets-docs-arm.ts, the arms of specs/secrets-arms.bench.ts): the text is the accepted file byte for
// byte, what ships is unchanged (`none`), and a `search` or `pointer` build adds exactly the section and the pointer.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "..");
const arm = await import("../src/tools/secrets-docs-arm.ts");
const { apiDocsTool } = await import("../src/tools/api-docs-tool.ts");
const MD = fs.readFileSync(path.join(ROOT, "tests/e2e/bench/secrets-arm-texts.md"), "utf8");

const WITH_DOCS = [{ name: "exec" }, { name: "agent_api_docs" }], WITHOUT_DOCS = [{ name: "exec" }, { name: "fetch_url" }];
const docs = () => apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });

// --- the text is the accepted file's ---

test("the section, its gloss and the pointer are the accepted file's text, byte for byte", () => {
    const body = MD.match(/between the fences:\n\n```\n([\s\S]*?)\n```\n/)[1];
    assert.equal(arm.secretsSection(), body);
    assert.equal(arm.SECRETS_GLOSS, MD.match(/\ngloss \(65 chars[^\n]*\n\n {4}([^\n]+)\n/)[1]);
    const today = MD.match(/ Today:\n\n {4}([^\n]+)\n/)[1], pointed = MD.match(/\nPointer arm:\n\n {4}([^\n]+)\n/)[1];
    assert.equal(arm.withSecretsPointer(`\n${today}`, WITH_DOCS, "pointer"), `\n${pointed}`);
    assert.equal(arm.SECRETS_GLOSS.length, 65);
    assert.equal(body.length, 2329, "the length the file states");
});

test("the two edits the coordinator asked for are in, and the text is model-facing: no run of two spaces", () => {
    const body = arm.secretsSection();
    assert.match(body, /- `\[REDACTED:NAME\]`: the value registered as NAME\. A tool result/);
    assert.match(body, /A run of `\*` is part of a hidden value too\./);
    assert.doesNotMatch(body, /JSON-escaped|percent-encoded|too cut up/);
    for (const t of [body, arm.SECRETS_GLOSS, arm.SECRETS_POINTER]) assert.doesNotMatch(t, / {2}/);
});

// --- what ships ---

test("the shipped build is `none`: agent_api_docs has no Secrets section, by name, gloss or search", async () => {
    assert.equal(arm.SECRETS_DOCS_ARM, "none");
    assert.equal(arm.secretsSectionInBuild(), "");
    const view = await docs().run({});
    assert.doesNotMatch(view, /"Secrets"/);
    assert.ok(!view.includes(arm.SECRETS_GLOSS));
    assert.doesNotMatch(await docs().run({ search: "Secrets" }), /^## Secrets$/m);
    assert.ok(!(await docs().run({ search: "RDCT" })).includes("a fake of the same length"), "nor any line of it");
});

test("the count line is unchanged outside the `pointer` arm, without agent_api_docs, and when nothing was cut", () => {
    const note = "\n[1 secret redacted (PLUG_PASSWORD)]";
    assert.equal(arm.withSecretsPointer(note, WITH_DOCS), note, "what ships");
    assert.equal(arm.withSecretsPointer(note, WITH_DOCS, "search"), note);
    assert.equal(arm.withSecretsPointer(note, WITHOUT_DOCS, "pointer"), note, "no agent_api_docs in the toolset");
    assert.equal(arm.withSecretsPointer(note, [], "pointer"), note, "an empty toolset");
    assert.equal(arm.withSecretsPointer("", WITH_DOCS, "pointer"), "");
    assert.equal(arm.withSecretsPointer(note, WITH_DOCS, "pointer"), '\n[1 secret redacted (PLUG_PASSWORD); what this means: agent_api_docs({search: "Secrets"})]');
});

test("the worker passes the run's own toolset, so a `pointer` run without agent_api_docs gets no pointer", () => {
    // sw-run-host.ts builds the count line of every tool result bound for the model; the toolset it passes decides
    // what the `pointer` arm measures. `modelTools` is the list the model is offered (the same one sent as its tools).
    const host = fs.readFileSync(path.join(ROOT, "src/sw/sw-run-host.ts"), "utf8");
    assert.equal(host.split("withSecretsPointer(").length - 1, 1, "one call");
    assert.deepEqual([...host.matchAll(/withSecretsPointer\(redactedNote\(\w+(?:\.\w+)?\), (\w+)\)/g)].map((m) => m[1]), ["modelTools"]);
    // The offer is re-read when the worker takes the run mid-turn (`reoffer`), so the defs are reassigned, always from modelTools.
    assert.match(host, /const defsOf = \(tools[^)]*\) => tools\.map\(/, "the defs are built from a toolset by one function");
    assert.deepEqual([...host.matchAll(/toolDefs = (\w+\([^)]*\))/g)].map((m) => m[1]), ["defsOf(modelTools)", "defsOf(modelTools)"], "modelTools is what the model is offered");
});

test("the build refuses an arm it does not know, before building anything", () => {
    const r = spawnSync(process.execPath, ["build.mjs", "--outdir", "dist-never", "--define", '__SECRETS_DOCS__="pointers"'], { cwd: ROOT, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /__SECRETS_DOCS__ must be "none", "search", "pointer", "system" or "atmark", got "pointers"/);
    assert.ok(!fs.existsSync(path.join(ROOT, "dist-never")) && !fs.existsSync(path.join(ROOT, "dist-never.stage")));
});

// --- a `search` build ---

test("a `search` or `pointer` build names the section by its gloss in the default view, a search returns it, and only a `pointer` build with agent_api_docs points at it", () => {
    const script = `
        globalThis.__SECRETS_DOCS__ = process.env.ARM;
        const { apiDocsTool } = await import(${JSON.stringify(path.join(ROOT, "src/tools/api-docs-tool.ts"))});
        const { secretsSection, SECRETS_DOCS_ARM } = await import(${JSON.stringify(path.join(ROOT, "src/tools/secrets-docs-arm.ts"))});
        const t = apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
        const { withSecretsPointer } = await import(${JSON.stringify(path.join(ROOT, "src/tools/secrets-docs-arm.ts"))});
        const note = "\\n[1 secret redacted (PLUG_PASSWORD)]";
        const pointed = { withDocs: withSecretsPointer(note, [{ name: "exec" }, { name: "agent_api_docs" }]), withoutDocs: withSecretsPointer(note, [{ name: "exec" }]) };
        const out = { arm: SECRETS_DOCS_ARM, view: await t.run({}), search: await t.run({ search: "Secrets" }), body: secretsSection(), pointed };
        console.log(JSON.stringify(out));`;
    for (const which of ["search", "pointer"]) {
        const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ARM: which } });
        assert.equal(r.status, 0, r.stderr);
        const out = JSON.parse(r.stdout.trim().split("\n").at(-1));
        assert.equal(out.arm, which);
        assert.ok(out.view.includes(`"Secrets" (${arm.SECRETS_GLOSS})`), "the default view names it by its gloss");
        assert.ok(out.search.includes(out.body), "the search returns the whole section");
        assert.equal(out.pointed.withoutDocs, "\n[1 secret redacted (PLUG_PASSWORD)]", `${which} build: no agent_api_docs, no pointer`);
        assert.equal(out.pointed.withDocs.includes(arm.SECRETS_POINTER), which === "pointer", `${which} build: the pointer with agent_api_docs`);
    }
});

// --- the `system` and `atmark` arms (the secrets-exposure sweep) ---

const GOLDEN_PROMPTS = [
    "1307f958a11bc90a747480825441ec65a205d63455d75c2ea7810e4926a3d0be", "794e15526236b8bf951b249f80d99ee348d67051584742a17df637df2131a4b8",
    "ad3a9254bcfd161d7613caa0a9d79f909f2854d7d2f4001e8015a7a2b1027b7a", "17b5a5eed8b66d9de9d291cf37a260c8cae717dab42e8338da361e28c6f0c9bf",
];
const NAMES = ["exec", "python_exec", "agent_api_docs", "findByText", "fetch_url"];
const FACTS = [
    { names: NAMES }, { names: NAMES, vision: true, toolTokens: true, answer: true, pipe: true, current: true, shell: true, systemAppend: "Task-specific." },
    { names: ["exec"], unattended: true, navigate: false }, { names: NAMES, system: "custom system" },
];
const sha = (t) => createHash("sha256").update(t).digest("hex");
/** The `ml.current` clause as it read before it named the tokens used and `focus` (2026-12-24). */
const CURRENT_CLAUSE_WAS = "\n\n`ml.current`, in a read-only `exec`, is your own run as data (messages and their cost, the step, the " +
    "execution log, your environment, what the user shared); `agent_api_docs` documents it. A shared watch " +
    "(`ml.current.debug.userWatches`) is re-evaluated on every read, so its value is now; its `note` is the user's " +
    "question to answer.";

test("shipped build, define off: the system prompt is byte for byte what origin/main (100cd44f) composed, in four compositions", async () => {
    // The hashes were computed on a checkout of main before the arms existed (the same facts, the same function).
    // The first three recomputed 2026-12-16 when the lifetimes list's fetch sentence became "A fetch task: until you
    // answer, or 5 min." (fetch_url's lease); the fourth, a custom system prompt, carries no lifetimes list. The first
    // three recomputed again 2026-12-21 when the default prompt gained MSG_LINKS_CLAUSE (LINKS.md, "Slice 3"); the
    // fourth is unchanged, since a site's own prompt gets none of our clauses. The first two recomputed 2026-12-23 when
    // FILE_LINKS_CLAUSE joined them (LINKS.md, "Slice 4a"); taken out, each still gives the hash it had before. The second
    // alone recomputed 2026-12-24 for HEAVY_COMPUTE_CLAUSE, which needs both the shell and python_exec; taken out, likewise.
    // The second alone recomputed again 2026-12-24 when the `ml.current` clause named the tokens used and `focus`; with
    // the clause put back as it read, it gives the hash it had, and the rows below it are unchanged.
    // The third, an unattended run with exec alone, recomputed when FILE_LINKS_CLAUSE joined it (its dialect reads files through
    // `ml.fs`); taken out, it gives the hash it had.
    const { composeSystemPrompt } = await import("../src/agent/run-assembly.ts");
    assert.equal(arm.SECRETS_DOCS_ARM, "none");
    assert.equal(arm.secretsSystemSection(), "");
    assert.deepEqual(FACTS.map((f) => sha(composeSystemPrompt(f))), GOLDEN_PROMPTS);
    const { FILE_LINKS_CLAUSE, HEAVY_COMPUTE_CLAUSE, currentClause } = await import("../src/agent/prompts.ts");
    assert.equal(sha(composeSystemPrompt(FACTS[2]).replace(FILE_LINKS_CLAUSE, "")), "be2f726bbffcc2bef82cad9237dfad9c469b891947876e9e783910f52825c891");
    const before = FACTS.slice(0, 2).map((f) => composeSystemPrompt(f).replace(currentClause(true), CURRENT_CLAUSE_WAS));
    assert.deepEqual(before.map(sha), [GOLDEN_PROMPTS[0], "ec65c76cb22d9572e337b469ed55bfe17ab986fd544a9d31f0dc409036876cc3"]);
    const withoutHeavy = before.map((p) => p.replace(HEAVY_COMPUTE_CLAUSE, ""));
    assert.deepEqual(withoutHeavy.map(sha), [GOLDEN_PROMPTS[0], "471848e56164111e3bbad18f58064032bd4d4b239b65fb5459fd06e1caf8278d"]);
    assert.deepEqual(withoutHeavy.map((p) => sha(p.replace(FILE_LINKS_CLAUSE, ""))),
        ["192481ff0bbbd9becbcd882e6a89f21aed4f9854d43c442cd3f17c7495bfc38f", "897e718c5ae4c7d2d8146d475fab01f26b13df1a7b39e27cfc51ab58ccaa79dc"]);
});

test("shipped build, define off: a tool result and the person's turn end as they did, and the hidden-file refusal's wording is the reader's own", () => {
    const refusal = "PermissionError: [Errno 2] EACCES: 'agent/app/.env' is hidden: '/files/agent/app/.env'";
    const note = "\n[1 secret redacted (DB_PASSWORD)]";
    assert.equal(arm.withSecretsAtMark(refusal, "", WITH_DOCS, "python_exec"), "");
    assert.equal(arm.withSecretsAtMark("password: [REDACTED:DB_PASSWORD]", note, WITH_DOCS, "exec"), note);
    assert.equal(arm.withSecretsAtTurn(note, WITH_DOCS), note);
    const reader = fs.readFileSync(path.join(ROOT, "src/session/ranged-reader.ts"), "utf8");
    // The path is quoted by quotedPath (files-reader.ts) since #2316; the BUILT text of a plain path is unchanged (the row below).
    assert.ok(reader.includes("`EACCES: ${quotedPath(p)} is hidden`"), "the refusal's text is built where it was, and nothing in the arms edits it");
    for (const f of ["src/python/files-mount.ts", "src/python/table-answer.ts", "src/files-hide.ts", "src/session/ranged-reader.ts", "src/session/files-volume.ts", "src/session/files-txn.ts", "src/ml/ml-fs.ts"]) {
        assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), "utf8"), /secrets-docs-arm|SECRETS_ATMARK/, `${f} is not touched by an arm: the line is added where the result crosses into the model`);
    }
});

test("`system` appends the section's own bytes as its own section, to every composition; the other arms leave the prompt alone", () => {
    assert.equal(arm.secretsSystemSection("system"), `\n\n${arm.secretsSection()}`);
    for (const a of ["none", "search", "pointer", "atmark"]) assert.equal(arm.secretsSystemSection(a), "", a);
    // Sweep 1's section plus text (a), the two edits to "Writing one back" that came with ml.fs's writes (Shane,
    // 2026-12-18): undoing exactly those two gives sweep 1's bytes back, so nothing else in the section moved.
    const textA = ["by a Python cell or `ml.fs` (at the file's close; `ml.fs.writeFile` closes it at once) or by renaming a file onto it.", "by a Python cell (at the file's close) or by renaming a file onto it."];
    const textA2 = [" Written anywhere else, it stays text. A program", " Written anywhere else, it stays text. `ml.fs` cannot write yet. A program"];
    // Text (b), 2026-12-23: a saved policy can answer a credentialed gh call (POLICIES.md, "A call that sends the person's credential").
    const textB = ["that call asks them unless a policy they saved allows it.", "that call always asks them."];
    assert.equal(arm.secretsSection().split(textB[0]).length - 1, 1, "text (b) is in exactly once, so the undo below hides no edit of it");
    assert.ok(!arm.secretsSection().includes(textB[1]), "and the sentence it replaced is gone");
    const sweep1 = arm.secretsSection().replace(textA[0], textA[1]).replace(textA2[0], textA2[1]).replace(textB[0], textB[1]);
    assert.equal(sha(sweep1), "5353d1bce6d88f27713f1c8b0e518f988b8ba03de4489802586fd864227022cc", "sweep 1's section, byte for byte, once texts (a) and (b) are undone");
    assert.notEqual(sweep1, arm.secretsSection(), "text (a) is in");
});

test("the hidden-file refusal as BUILT is byte for byte main's before #2316 for a plain path, and the atmark arm still sees it", async () => {
    const { RangedReader } = await import("../src/session/ranged-reader.ts");
    const { makeHideRule } = await import("../src/session/files-hide-rule.ts");
    const bytes = new TextEncoder().encode("TOKEN=abc");
    const rows = [
        { handle: "h1", name: ".env", key: "k1", bytes: bytes.length, sha256: "s1", attachedMs: 1 },
        { handle: "h3", name: ".env.prod café", key: "k3", bytes: bytes.length, sha256: "s3", attachedMs: 1 },
    ];
    const source = { attached: async () => rows, blob: async () => new Blob([bytes]), secretForms: async () => [] };
    const ch = new RangedReader({ source, hidden: makeHideRule(async () => [], () => 0).rule }).openChannel("files");
    ch.setSession("sess");
    // The expected strings are main's output at 92819c53 (before the path was quoted), not the new code's.
    for (const [p, main] of [
        ["attached/h1/.env", "EACCES: 'attached/h1/.env' is hidden"],
        ["attached/h3/.env.prod café", "EACCES: 'attached/h3/.env.prod café' is hidden"], // a space and a non-ASCII letter
    ]) {
        const got = await ch.open(p).then(() => null, (e) => e.message);
        assert.equal(got, main, p);
        assert.equal(arm.withSecretsAtMark(got, "", WITH_DOCS, "python_exec", "atmark"), `\n${arm.SECRETS_ATMARK_LINE}`, `the arm's matcher sees ${p}`);
    }
    ch.dispose();
});

test("the atmark arm sees the hidden-file refusal as BUILT for a short name with an escaped character, a long plain name and a cut one", async () => {
    const { RangedReader } = await import("../src/session/ranged-reader.ts");
    const { makeHideRule } = await import("../src/session/files-hide-rule.ts");
    const bytes = new TextEncoder().encode("TOKEN=abc");
    const names = {
        h2: `.env.${"​".repeat(8)}`, // 25 code points as a path; 8 characters each once escaped (reviews-3, 7692282575)
        h4: `.env.${"x".repeat(60)}`, // plain, past main's 80-character window
        h5: `.env.${"y".repeat(250)}`, // past PATH_SHOWN_MAX: cut, with its count
        h6: ".env.it's", // a quote, escaped
    };
    const rows = Object.entries(names).map(([handle, name], i) => ({ handle, name, key: `k${i}`, bytes: bytes.length, sha256: `s${i}`, attachedMs: 1 }));
    const source = { attached: async () => rows, blob: async () => new Blob([bytes]), secretForms: async () => [] };
    const ch = new RangedReader({ source, hidden: makeHideRule(async () => [], () => 0).rule }).openChannel("files");
    ch.setSession("sess");
    const MAIN_HIDDEN_SEEN = /EACCES[^\n]{0,80}is hidden/; // main's detector before #2316, for the record of what changed
    for (const [handle, name] of Object.entries(names)) {
        const p = `attached/${handle}/${name}`;
        const got = await ch.open(p).then(() => null, (e) => e.message);
        assert.match(got ?? "", /^EACCES: '.*is hidden$/, `${handle} is refused as hidden`);
        const python = `PermissionError: [Errno 13] ${got}: '/files/${p}'`;
        for (const text of [got, python]) assert.equal(arm.withSecretsAtMark(text, "", WITH_DOCS, "python_exec", "atmark"), `\n${arm.SECRETS_ATMARK_LINE}`, `the arm sees ${handle}: ${JSON.stringify(text.slice(0, 60))}`);
        if (handle === "h2" || handle === "h4" || handle === "h5") assert.doesNotMatch(got, MAIN_HIDDEN_SEEN, `${handle} is one main's 80-character window missed (a detector change, stated in #2316)`);
    }
    ch.dispose();
    // The quoted form still needs both quotes and "is hidden" right after them: prose that merely names the two words is not seen.
    for (const text of ["EACCES: permission denied, and the file is hidden", "EACCES: 'a\nb' is hidden", "EACCES: 'a' and 'b' is hidden"]) {
        assert.equal(arm.withSecretsAtMark(text, "", WITH_DOCS, "python_exec", "atmark"), "", JSON.stringify(text));
    }
});

test("quotedPath is main's `'${p}'` byte for byte exactly when p has at most PATH_SHOWN_MAX code points and none it escapes: every code point enumerated", async () => {
    const { quotedPath, PATH_SHOWN_MAX } = await import("../src/python/files-reader.ts");
    const { INVISIBLE } = await import("../src/agent/security.ts");
    const invisible = new RegExp(INVISIBLE.source, "u");
    // The escaped set, written out here from the ruling, not read from files-reader.ts.
    const escaped = (cp) => cp === 0x27 || cp === 0x5c || cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029
        || (cp >= 0xd800 && cp <= 0xdfff) || invisible.test(String.fromCodePoint(cp));
    let differ = 0;
    for (let cp = 0; cp <= 0x10ffff; cp++) {
        const p = `attached/h1/a${String.fromCodePoint(cp)}b`;
        const same = quotedPath(p) === `'${p}'`;
        if (same === escaped(cp)) assert.fail(`U+${cp.toString(16).toUpperCase()}: ${same ? "shown as main showed it, but it is escaped" : "differs from main, but it is not escaped"}`);
        if (!same) differ++;
    }
    assert.ok(differ > 2048 && differ < 0x10ffff / 2, `the escaped set is the surrogates, the controls and the invisibles, not most of Unicode (${differ})`);
    const at = (n) => "x".repeat(n);
    assert.equal(quotedPath(at(PATH_SHOWN_MAX)), `'${at(PATH_SHOWN_MAX)}'`, "a plain path of PATH_SHOWN_MAX code points is main's");
    assert.notEqual(quotedPath(at(PATH_SHOWN_MAX + 1)), `'${at(PATH_SHOWN_MAX + 1)}'`, "one more and it is cut");
    assert.equal(quotedPath("\u{1D4B3}".repeat(PATH_SHOWN_MAX)), `'${"\u{1D4B3}".repeat(PATH_SHOWN_MAX)}'`, "counted in code points, not UTF-16 units or bytes (each is two units)");
});

test("`atmark`: the pointer line at a mark, a GitHub token, a count line or either hidden-file refusal, once, and nowhere else", () => {
    const L = arm.SECRETS_ATMARK_LINE, a = "atmark";
    assert.equal(L, '[what this means: agent_api_docs({search: "Secrets"})]');
    const note = "\n[1 secret redacted (DB_PASSWORD)]";
    assert.equal(arm.withSecretsAtMark("x", note, WITH_DOCS, "exec", a), `${note}\n${L}`, "after the count line");
    assert.equal(arm.withSecretsAtMark("x: [REDACTED:A]", "", WITH_DOCS, "exec", a), `\n${L}`);
    assert.equal(arm.withSecretsAtMark("t [a GitHub token]", "", WITH_DOCS, "exec", a), `\n${L}`);
    assert.equal(arm.withSecretsAtMark("EACCES: 'agent/app/.env' is hidden: '/files/agent/app/.env'", "", WITH_DOCS, "python_exec", a), `\n${L}`, "python's refusal");
    assert.equal(arm.withSecretsAtMark("Error: EACCES: permission denied, open '/files/agent/app/.env'", "", WITH_DOCS, "exec", a), `\n${L}`, "ml.fs's wording of the same refusal");
    assert.equal(arm.withSecretsAtMark("a plain result", "", WITH_DOCS, "exec", a), "", "no mark, no line");
    assert.equal(arm.withSecretsAtMark("EACCES: permission denied, open '/etc/passwd'", "", WITH_DOCS, "exec", a), "", "not under /files");
    assert.equal(arm.withSecretsAtMark(arm.secretsSection(), "", WITH_DOCS, "agent_api_docs", a), "", "the section's own text names every mark and is never pointed at");
    assert.equal(arm.withSecretsAtMark("x", note, WITHOUT_DOCS, "exec", a), note, "no agent_api_docs in the toolset, nothing to name");
    assert.equal(arm.withSecretsAtTurn(note, WITH_DOCS, a), `${note}\n${L}`);
    assert.equal(arm.withSecretsAtTurn("", WITH_DOCS, a), "", "a turn nothing was cut from");
    assert.equal(arm.withSecretsAtTurn(note, WITHOUT_DOCS, a), note);
    for (const other of ["none", "search", "pointer", "system"]) assert.equal(arm.withSecretsAtMark("EACCES: 'x' is hidden", note, WITH_DOCS, "exec", other), note, other);
});

test("`atmark` and `system` builds: the system prompt, the docs and the pointer as each arm says (a build per arm)", () => {
    const script = `
        globalThis.__SECRETS_DOCS__ = process.env.ARM;
        const { apiDocsTool } = await import(${JSON.stringify(path.join(ROOT, "src/tools/api-docs-tool.ts"))});
        const { composeSystemPrompt } = await import(${JSON.stringify(path.join(ROOT, "src/agent/run-assembly.ts"))});
        const a = await import(${JSON.stringify(path.join(ROOT, "src/tools/secrets-docs-arm.ts"))});
        const t = apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
        console.log(JSON.stringify({ arm: a.SECRETS_DOCS_ARM, search: await t.run({ search: "Secrets" }), prompt: composeSystemPrompt({ names: ["exec", "agent_api_docs"] }), body: a.secretsSection() }));`;
    const base = JSON.parse(spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ARM: "none" } }).stdout.trim().split("\n").at(-1));
    for (const which of ["system", "atmark"]) {
        const r = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: ROOT, encoding: "utf8", env: { ...process.env, ARM: which } });
        assert.equal(r.status, 0, r.stderr);
        const out = JSON.parse(r.stdout.trim().split("\n").at(-1));
        assert.equal(out.arm, which);
        if (which === "system") {
            assert.equal(out.prompt, `${base.prompt}\n\n${out.body}`, "the only difference from none is the section at the end of the system prompt");
            assert.ok(!out.search.includes(out.body), "agent_api_docs is as in none");
            assert.equal(out.search, base.search);
        } else {
            assert.equal(out.prompt, base.prompt, "atmark leaves the system prompt alone");
            assert.ok(out.search.includes(out.body), "the pointer's call returns the section");
        }
    }
});
