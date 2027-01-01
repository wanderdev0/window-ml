// gallery.test.mjs — the component gallery's generator (scripts/gallery-gen.mjs): which components it finds, how it
// reads props from the checker (enum-like unions resolved to their members), the `@group` / `@gallery` tags, the
// placeholder values; and the page's URL state (src/gallery/gallery-url.ts). docs/spec/COMPONENT_GALLERY.md.
import { test } from "node:test";
import assert from "node:assert";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { galleryManifest, parseTags, placeholder, customEntryFiles } from "../scripts/gallery-gen.mjs";
import { parseHash, formatHash, encodeJson, decodeJson, DEFAULT_STATE } from "../src/gallery/gallery-url.ts";

// One manifest for the file: building the checker is the slow part (~2 s).
const manifest = galleryManifest({ only: /^(ReplyBubble|PointerChip|CopyBtn|FilterChips|Stepper|ComponentTile|SessionList|SpendBadge)$/ });
const byName = (n) => manifest.components.find((c) => c.name === n);

const ROOT = path.resolve(import.meta.dirname, "..");
const { chromium } = await import("@playwright/test");
/** The unit job has no browser; the `tools` job installs one on code changes and runs this file. */
const HAVE_BROWSER = existsSync(chromium.executablePath());

// --- discovery ------------------------------------------------------------------------------------------------------

test("components are found through the code index, and the gallery's own are not listed", () => {
    for (const n of ["ReplyBubble", "PointerChip", "CopyBtn", "Stepper", "SpendBadge"]) assert.ok(byName(n), `${n} missing`);
    assert.strictEqual(byName("ComponentTile"), undefined);
});

test("the whole manifest is built within 1.2 GB of heap: the checker is not given the tests", () => {
    // A process of its own, as a heap that runs out ends the process. With the tests loaded it took over 2 GB.
    const code = 'import("./scripts/gallery-gen.mjs").then((m) => console.log("components " + m.galleryManifest().components.length))';
    const r = spawnSync(process.execPath, ["--max-old-space-size=1200", "-e", code], { cwd: ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `status ${r.status}, signal ${r.signal}: ${r.stderr.slice(0, 600)}`);
    assert.ok(Number(/^components (\d+)$/m.exec(r.stdout)?.[1]) > 300, r.stdout);
});

test("custom entry modules are found by their file name, the gradient's among them", () => {
    assert.ok(customEntryFiles().includes("src/gallery/gradient.gallery.ts"));
});

test("an untagged component is grouped by its folder; a tagged one by its @group", () => {
    const c = byName("SessionList");
    assert.strictEqual(c.tagged, false);
    assert.deepStrictEqual(c.groups, ["chat"]);
    const t = byName("CopyBtn");
    assert.strictEqual(t.tagged, true);
    assert.deepStrictEqual(t.groups, ["primitives", "controls"]);
    assert.deepStrictEqual(t.variants.map((v) => v.source), ["example"]);
});

// --- props, from the checker ---------------------------------------------------------------------------------------

test("an enum-like union resolves to its members, through an imported alias, and becomes one variant per member", () => {
    const c = byName("ReplyBubble");
    const status = c.props.fields.find((f) => f.name === "status");
    assert.strictEqual(status.schema.kind, "enum");
    assert.deepStrictEqual([...status.schema.members].sort(), ["err", "ok", "pending"]);
    assert.deepStrictEqual(c.variants.map((v) => v.name).sort(), ["status: err", "status: ok", "status: pending"]);
    assert.ok(c.variants.every((v) => v.source === "inferred"));
});

test("an object type naming ComponentChildren is still an object; the children-typed props are nodes", () => {
    const c = byName("PointerChip");
    assert.strictEqual(c.props.kind, "object");
    const kinds = Object.fromEntries(c.props.fields.map((f) => [f.name, f.schema.kind]));
    assert.deepStrictEqual(kinds, { label: "node", tip: "node", onClick: "function", cls: "string", trailing: "node" });
    // Required props only, functions left to the page.
    assert.deepStrictEqual(c.inferred, { label: "label", tip: "tip" });
});

test("a ReadonlySet prop is a set, which the page builds from an array", () => {
    const hidden = byName("FilterChips").props.fields.find((f) => f.name === "hidden");
    assert.strictEqual(hidden.schema.kind, "set");
    assert.deepStrictEqual(placeholder(hidden.schema), []);
});

test("placeholders: a string is its name, a number 1, an enum its first member, optional fields left out", () => {
    assert.strictEqual(placeholder({ kind: "string" }, "label"), "label");
    assert.strictEqual(placeholder({ kind: "number" }), 1);
    assert.strictEqual(placeholder({ kind: "enum", members: ["a", "b"] }), "a");
    assert.deepStrictEqual(placeholder({ kind: "array", of: { kind: "boolean" } }), [false]);
    assert.deepStrictEqual(placeholder({ kind: "object", fields: [
        { name: "a", optional: false, schema: { kind: "string" } },
        { name: "b", optional: true, schema: { kind: "string" } },
        { name: "f", optional: false, schema: { kind: "function" } },
    ] }), { a: "a" });
});

// --- the JSDoc tags ------------------------------------------------------------------------------------------------

test("@group takes a comma list; @gallery takes an optional name and JSON, over several lines", () => {
    const doc = `A status dot.\n@group status, chips\n@gallery {"status": "ok"}\n@gallery stopped short {\n  "status": "ok",\n  "warn": "stopped"\n}\n@param x ignored`;
    const { groups, examples } = parseTags(doc);
    assert.deepStrictEqual(groups, ["status", "chips"]);
    assert.deepStrictEqual(examples, [
        { name: "example 1", props: { status: "ok" } },
        { name: "stopped short", props: { status: "ok", warn: "stopped" } },
    ]);
});

test("a malformed @gallery is kept as an error, not dropped", () => {
    const { examples } = parseTags(`@gallery broken {"status": ok}`);
    assert.strictEqual(examples.length, 1);
    assert.strictEqual(examples[0].name, "broken");
    assert.match(examples[0].error, /not JSON/);
});

test("@gallery-flow names a committed flow file, with optional JSON; @gallery none carries its reason", () => {
    const { examples, none } = parseTags(`@gallery-flow open tests/gallery-flows/ContextMenu.mjs\n@gallery-flow with items tests/gallery-flows/X.mjs {"n": 2}\n@gallery none a line over a chart: nothing to read alone`);
    assert.deepStrictEqual(examples, [
        { name: "open", flow: "tests/gallery-flows/ContextMenu.mjs" },
        { name: "with items", flow: "tests/gallery-flows/X.mjs", props: { n: 2 } },
    ]);
    assert.strictEqual(none, "a line over a chart: nothing to read alone");
    assert.match(parseTags("@gallery-flow just-a-name").examples[0].error, /wants: <name> <file\.mjs>/);
});

test("the tagged layers carry their flows, the crosshair its reason, and every flow file exists", () => {
    const m = galleryManifest({ only: /^(ContextMenu|CursorTipLayer|Crosshair)$/ });
    const get = (n) => m.components.find((c) => c.name === n);
    for (const n of ["ContextMenu", "CursorTipLayer"]) {
        const [v] = get(n).variants;
        assert.strictEqual(v.source, "example");
        assert.ok(existsSync(new URL(`../${v.flow}`, import.meta.url)), `${n}'s flow ${v.flow} is missing`);
    }
    const [v] = get("Crosshair").variants;
    assert.strictEqual(v.source, "none");
    assert.match(v.reason, /one-pixel line/);
});

// --- the URL state ------------------------------------------------------------------------------------------------

test("every toggle round-trips through the hash, and defaults are left out of it", () => {
    const s = { ...DEFAULT_STATE, id: "Stepper", variant: "status: ok", props: { label: "ünïcode ✓", n: [1, 2] }, theme: "light", view: "calm", width: "phone", tokens: { "--bg": "#fff" }, tab: "tokens", q: "chip|pill" };
    assert.deepStrictEqual(parseHash(formatHash(s)), s);
    assert.strictEqual(formatHash({ ...DEFAULT_STATE, id: "CopyBtn" }), "#/CopyBtn");
});

test("a malformed hash falls back to the defaults, toggle by toggle", () => {
    const s = parseHash("#/X?theme=purple&props=!!!&width=phone");
    assert.strictEqual(s.theme, DEFAULT_STATE.theme);
    assert.strictEqual(s.props, null);
    assert.strictEqual(s.width, "phone");
    assert.deepStrictEqual(parseHash(""), DEFAULT_STATE);
    assert.strictEqual(decodeJson(encodeJson({ a: "é" })).a, "é");
});

// --- the CLI's shot ------------------------------------------------------------------------------------------------

test("shot --variant screenshots the named variant's tile, not the first", { skip: !HAVE_BROWSER && "no Playwright Chromium here (the gallery CI job runs it)" }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gallery-variant-"));
    try {
        const shot = (variant) => {
            const out = path.join(dir, `${variant}.png`);
            execFileSync("node", ["scripts/gallery.mjs", "shot", "Disclosure", "--variant", variant, "--out", out], { cwd: ROOT, stdio: "pipe", timeout: 180_000 });
            return readFileSync(out);
        };
        const closed = shot("closed"), open = shot("open");
        assert.ok(!closed.equals(open), "the closed and open variants of Disclosure rendered the same PNG");
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the theme toggle drives the code theme too: dark code blocks under dark, light under light", { skip: !HAVE_BROWSER && "no Playwright Chromium here (the gallery CI job runs it)" }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gallery-codetheme-"));
    try {
        const probe = (theme) => {
            const r = execFileSync("node", ["scripts/gallery.mjs", "shot", "DiffLines", "--theme", theme, "--out", path.join(dir, `${theme}.png`),
                "--eval", "[document.documentElement.dataset.theme, getComputedStyle(document.documentElement).getPropertyValue('--code-bg').trim()]"],
            { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 });
            return JSON.parse(/^eval: (.*)$/m.exec(r)[1]);
        };
        const [dt, dbg] = probe("dark"), [lt, lbg] = probe("light");
        assert.deepStrictEqual([dt, lt], ["dark", "light"]);
        assert.ok(dbg && lbg && dbg !== lbg, `--code-bg is ${JSON.stringify(dbg)} under dark and ${JSON.stringify(lbg)} under light: the code theme did not follow the gallery's theme`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--theme system follows --color-scheme, on shot and on flow", { skip: !HAVE_BROWSER && "no Playwright Chromium here (the gallery CI job runs it)" }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gallery-scheme-"));
    try {
        const file = path.join(dir, "nothing.mjs");
        writeFileSync(file, "export default async () => {};\n");
        const probe = (cmd, ...flags) => {
            const r = execFileSync("node", ["scripts/gallery.mjs", cmd, "DiffLines", ...flags, ...(cmd === "flow" ? ["--file", file] : []), "--out", path.join(dir, "shot.png"),
                "--eval", "[document.documentElement.dataset.theme, getComputedStyle(document.documentElement).getPropertyValue('--code-bg').trim()]"],
            { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 });
            return JSON.parse(/^eval: (.*)$/m.exec(r)[1]);
        };
        // What each fixed theme draws, so "follows" means the whole pair and not only that the two differ.
        const dark = probe("shot", "--theme", "dark"), light = probe("shot", "--theme", "light");
        assert.notDeepStrictEqual(dark, light);
        for (const cmd of ["shot", "flow"]) {
            assert.deepStrictEqual(probe(cmd, "--theme", "system", "--color-scheme", "dark"), dark, `${cmd}: system under a dark scheme`);
            assert.deepStrictEqual(probe(cmd, "--theme", "system", "--color-scheme", "light"), light, `${cmd}: system under a light scheme`);
        }
        assert.deepStrictEqual(probe("shot", "--theme", "system"), light, "the scheme is light when the flag is left out");
        assert.deepStrictEqual(probe("shot", "--theme", "light", "--color-scheme", "dark"), light, "a fixed theme does not follow the scheme");
    } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--color-scheme takes light or dark and nothing else", () => {
    for (const cmd of ["shot", "flow"]) for (const bad of [["--color-scheme", "sepia"], ["--color-scheme"], ["--color-scheme", "--page"]]) {
        // An id no entry has and a flow file that is not there: the refusal comes before either is looked at.
        const file = path.join(tmpdir(), "gallery-no-such-flow.mjs");
        const r = spawnSync("node", ["scripts/gallery.mjs", cmd, "NoSuchEntry", "--file", file, ...bad], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
        assert.strictEqual(r.status, 2, `${cmd} ${bad.join(" ")}: ${r.stderr}`);
        assert.match(r.stderr, /--color-scheme takes light or dark/);
        assert.strictEqual(existsSync(file), false, "a refused flow writes no template");
    }
});

// Text meant to be in the code font and drawn in the BROWSER's `monospace` instead, two ways. A `<code>` with no family
// of its own takes it from the UA stylesheet, which names it on code/pre/kbd/samp, so inheriting from a mono `<pre>`
// does not reach the `<code>` in it. And Chromium does not resolve `ui-monospace`, so a rule saying only
// `ui-monospace, monospace` draws the same face on any element. Both are read off the computed family, which holds on
// every platform, on drawn components: highlighted blocks, inline code in prose, a citation chip and a file's path.
test("no text in a component is left in the browser's own monospace", { skip: !HAVE_BROWSER && "no Playwright Chromium here (the gallery CI job runs it)" }, () => {
    const ids = ["ToolStep", "LocalBackup", "LibraryRow", "GrantCard", "CodeDiff", "StepEditsRow"];
    // The component's own tile, or what it drew outside the gallery's markup (a dialog is portalled to the body). The
    // gallery's own prose around the tiles has `<code>` too, and is not what is checked here.
    const expr = "[...document.querySelectorAll('body *')].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())"
        + " && (e.closest('.gl-frame') || !e.closest('[class^=\"gl-\"], [class*=\" gl-\"]')))"
        + ".map((e) => [e.parentElement.className + ' > ' + e.tagName.toLowerCase() + '.' + e.className, getComputedStyle(e).fontFamily])"
        + ".filter(([, family]) => family.includes('monospace'))";
    const r = execFileSync("node", ["scripts/gallery.mjs", "shot", ...ids, "--eval", expr], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 });
    const perId = [...r.matchAll(/^eval: (.*)$/gm)].map((m) => JSON.parse(m[1]));
    assert.strictEqual(perId.length, ids.length, r);
    const bare = [];
    perId.forEach((found, i) => {
        assert.ok(found.length, `${ids[i]} drew no monospaced text, so it checks nothing`);
        for (const [where, family] of found) if (/^(ui-monospace, )?monospace$/.test(family)) bare.push(`${ids[i]}: ${where}`);
    });
    assert.deepStrictEqual([...new Set(bare)], []);
});

// The same two faults read off the source, for the rules no gallery component draws: a short stack in a standalone
// page's own stylesheet, and a rule in the panel or chat sheets that spells the stack out instead of naming --mono.
test("every monospaced declaration names the whole code font stack, through --mono where sidebar.css is loaded", () => {
    const whole = "ui-monospace, SFMono-Regular, Menlo, monospace";
    const bad = [];
    for (const rel of readdirSync(path.join(ROOT, "src"), { recursive: true })) {
        const file = rel.split(path.sep).join("/");
        if (!/\.(css|html|tsx?)$/.test(file) || /^gallery\/|\.gen\.ts$/.test(file)) continue;
        const themed = file === "sidebar/sidebar.css" || file === "chat/chat.css" || file === "sidebar/cm-editor.ts";
        readFileSync(path.join(ROOT, "src", file), "utf8").split("\n").forEach((line, i) => {
            let rest = line.replaceAll(`--mono: ${whole};`, ""); if (!themed) rest = rest.replaceAll(whole, "");
            if (/ui-monospace,|(font|font-family|fontFamily)\s*:[^;{}]*\bmonospace\b/.test(rest)) bad.push(`${file}:${i + 1}`);
        });
    }
    assert.deepStrictEqual(bad, []);
});

// The code font's metrics differ from the UI face's, so a row that CENTRES its items draws a mono word higher than the
// words beside it. Each item's baseline is read off an empty inline-block put before its first text.
test("a standalone page gives its <code> the code font itself", () => {
    const pages = readdirSync(path.join(ROOT, "src"), { recursive: true }).filter((f) => f.endsWith(".html"))
        .map((f) => [f, readFileSync(path.join(ROOT, "src", f), "utf8")])
        .filter(([, html]) => /<code[ >]/.test(html) && !html.includes('rel="stylesheet"'));
    assert.ok(pages.length > 1, "no page has a <code>, so it checks nothing");
    const bare = pages.filter(([, html]) => !/^\s*code \{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace;/m.test(html)).map(([f]) => f);
    assert.deepStrictEqual(bare, []);
});

test("a turn chip's name and a diff header's cited chip share a baseline with the words beside them", { skip: !HAVE_BROWSER && "no Playwright Chromium here (the gallery CI job runs it)" }, () => {
    const expr = "[...document.querySelectorAll('.gl-frame :is(.tchip, .r-diff-head)')].map((row) => [...row.querySelectorAll('.tchip-name, .tchip-as, .r-diff-lbl, .r-diff-ref code, .r-diff-stat')].map((el) => {"
        + " const probe = document.createElement('wml-probe'); probe.style.cssText = 'display:inline-block;width:0;height:0';"
        + " const span = document.createElement('wml-text'), text = [...el.childNodes].find((n) => n.textContent.trim()); text.replaceWith(span); span.append(probe, text);"
        + " return probe.getBoundingClientRect().bottom; }))";
    const r = execFileSync("node", ["scripts/gallery.mjs", "shot", "TurnChips", "CodeDiff", "--eval", expr], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 });
    const perId = [...r.matchAll(/^eval: (.*)$/gm)].map((m) => JSON.parse(m[1]));
    assert.strictEqual(perId.length, 2, r);
    for (const rows of perId) {
        assert.ok(rows.length, "no row drawn, so it checks nothing");
        for (const baselines of rows) {
            assert.ok(baselines.length > 1, r);
            assert.ok(Math.max(...baselines) - Math.min(...baselines) < 0.5, `baselines ${baselines.join(", ")}`);
        }
    }
});

test("shot fails when a custom entry draws something other than its props ask for (the stage's ready contract)", { skip: !HAVE_BROWSER && "no Playwright Chromium here (the gallery CI job runs it)" }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gallery-mismatch-"));
    try {
        const r = spawnSync("node", ["scripts/gallery.mjs", "shot", "files-panel-demo", "--props", '{"folder":"agent/nope"}', "--out", path.join(dir, "x.png")], { cwd: ROOT, encoding: "utf8", timeout: 180_000 });
        assert.notStrictEqual(r.status, 0, "a folder that does not exist was screenshotted as ok");
        assert.match(r.stdout + r.stderr, /asked for the tree view of \/agent\/nope/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
