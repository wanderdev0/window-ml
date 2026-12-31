// exec-names-host.test.mjs — names that last across a run's execs, through the real worker on one worker-built run per
// path (isolated-harness.mjs): the route, the refusals and what the model reads (docs/spec/ONE_EXECUTOR.md section 9).

import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { runOn, SITE_URL } from "./isolated-harness.mjs";
import { withoutPageWhy } from "../src/event-admission.ts";
import { endNamesCode } from "../src/sw/js-scope.ts";
import { evalReadonly } from "../src/readonly-exec.ts";
import { leftFromPage, namesInPage } from "../src/readonly-exec/names-wire.ts";

const T = { timeout: 30000 };
const NONE = { fetches: [] };
const iso = (js) => ({ name: "exec", script: () => js, world: "isolated" });
const plain = (js) => ({ name: "exec", script: () => js });
const page = (js) => ({ name: "exec", script: () => js, world: "page" });
const value = (r) => r.split("\n\n(Ran in")[0];

// --- names persist ---

for (const path of ["userScripts", "cdp"]) {
    test(`${path}: a later exec uses, changes and deletes an earlier one's names, and runs isolated for it with no world named`, T, async () => {
        const { results, log } = await runOn(path, [
            iso("let rows = [1, 2]; const add = (x) => rows.push(x); rows.length"),
            plain("add(3); rows.length"),
            plain("rows = [9]; rows[0]"),
            plain("delete add; typeof add"),
            plain("typeof rows"),
        ], NONE);
        assert.deepEqual(results.map(value), ["2", "3", "9", "undefined", "object"], results.join("\n---\n"));
        assert.deepEqual(log.map((l) => `${l.kind}:${l.reason}`), ["exec-isolated:requested", ...Array(4).fill("exec-isolated:kept-name")]);
    });

    test(`${path}: a script that throws leaves what it had set`, T, async () => {
        const { results } = await runOn(path, [iso("const a = 1; null.x; const b = 2"), plain("a")], NONE);
        assert.match(results[0], /TypeError/);
        assert.equal(value(results[1]), "1");
    });
}

// --- refused before it runs ---

test("a kept name with world page, a delete of a name nobody left and one the script declares are refused, and nothing ran", T, async () => {
    const { results, log } = await runOn("userScripts", [
        iso("const rows = [1]"),
        page("rows.push(2)"),
        plain("delete cols"),
        plain("rows.push(3); { const x = 1 } const y = 1; delete y"),
        plain("rows.length"),
    ], NONE);
    assert.match(results[1], /^Error: `rows` is kept from an earlier exec, and world: "page" has no such names\. Nothing ran\./);
    assert.match(results[2], /^Error: `delete cols`: no earlier exec left a name `cols`\. Nothing ran\./);
    assert.match(results[3], /^Error: `delete y`: this script declares `y`/);
    assert.equal(value(results[4]), "1");
    assert.equal(log.filter((l) => l.kind === "exec-main").length, 0);
});

test("after a navigation the next exec is told once, and one that uses a lost name is refused until it is declared again", T, async () => {
    const { results } = await runOn("userScripts", [
        iso("const rows = [1], el = 2"),
        iso("1 + 1"),
        plain("rows.length"),
        iso("typeof rows"),
        iso("const rows = [1, 2, 3]"),
        plain("rows.length"),
    ], { ...NONE, between: (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); } });
    assert.match(results[1], /^2\n/);
    assert.match(results[1], /The page changed: names from earlier execs are gone \(`rows`, `el`\)\./);
    assert.match(results[2], /^Error: `rows` from an earlier exec is gone: the page changed\. Nothing ran\. Declare it again\./);
    for (const r of results.slice(2)) assert.doesNotMatch(r, /names from earlier execs are gone/);
    assert.equal(value(results[5]), "3");
});

// --- the page's world and read-only scripts ---

test("a plain exec on an approved page runs in the page's world, and a name it declared is hinted at when it is missing", T, async () => {
    const { results, log } = await runOn("userScripts", [plain("const total = 5; return total"), plain("return total"), iso("total"), plain("return other")], NONE);
    const hint = /`total` was declared in the page's world, which keeps no names\. Declare it again\./;
    assert.equal(results[0], "value: 5");
    assert.match(results[1], /^Error: total is not defined/);
    assert.match(results[1], hint);
    assert.match(results[2], hint, "an isolated exec that looks for it is told the same");
    assert.doesNotMatch(results[3], /was declared in the page's world/);
    assert.deepEqual(log.map((l) => l.kind), ["exec-main", "exec-main", "exec-isolated", "exec-main"]);
});

test("a page-world exec that declares a kept name is told it did not change, each name once; one that declares another is told nothing", T, async () => {
    const { results } = await runOn("userScripts", [
        iso("let rows = [1, 2]; const n = 1; rows.length"),
        plain("var rows = [99]; var rows = [98]; const other = 1; return rows[0]"),
        plain("const rows = 3, n = 4; return rows + n"),
        plain("const third = 5; return third"),
        plain("rows.length"),
    ], NONE);
    const one = "`rows` from an earlier exec is unchanged: this script ran in the page's world, which keeps no names.";
    assert.equal(results[1], `value: 98\n\n${one}`);
    assert.equal(results[2], "value: 7\n\n`rows`, `n` from an earlier exec are unchanged: this script ran in the page's world, which keeps no names.");
    assert.equal(results[3], "value: 5");
    assert.equal(value(results[4]), "2");
});

/** A run whose read-only execs are answered with no prompt, on a browser that has an isolated world: every survey the
 *  page is sent, and every script a person was asked about. The first script is outside the dialect, so it is asked. */
async function surveyed(scripts, between) {
    const asked = [];
    const out = await runOn("userScripts", [iso("const rows = [1, 2]; globalThis.mark = 1; rows.length"), ...scripts],
        { ...NONE, between, configExtra: { autoApproveReadonly: true }, onApproval: (e) => { asked.push(e.arguments?.js); return true; } });
    const pageSurveys = out.log.filter((l) => l.kind === "readonly-page").length;
    return { ...out, asked: asked.length, pageSurveys };
}

/** The page's side of a survey (run-delegation.ts), over a small document. What it was sent goes to `sent`. */
const pageSurvey = (sent = [], html = "<title>Site</title><ul><li>a</li><li>b</li></ul><table id='rows'></table>") => {
    const { document } = new JSDOM(html).window;
    return async (payload) => {
        sent.push(payload);
        const names = payload.names && namesInPage(JSON.parse(JSON.stringify(payload.names)));
        try {
            const ro = await evalReadonly(payload.args.js, document, null, undefined, { names });
            return { result: String(ro.value), readonly: true, ...(names?.left ? { names: JSON.parse(JSON.stringify(leftFromPage(names.left))) } : {}) };
        } catch { return { result: "", readonly: false }; }
    };
};

/** A run with read-only execs on, its scripts as given: what each answered, what was asked, what the page was sent. */
async function mixed(path, scripts, opts = {}) {
    const asked = [], sent = [], cards = [];
    const out = await runOn(path, scripts, { ...NONE, onSurvey: pageSurvey(sent), ...opts, configExtra: { autoApproveReadonly: true, ...opts.configExtra }, onApproval: (e) => { asked.push(e.arguments?.js); cards.push(JSON.parse(JSON.stringify(e.usesNames ?? []))); return true; } });
    return { ...out, asked, cards, sent, values: out.results.map(value) };
}

for (const path of ["userScripts", "cdp"]) {
    test(`${path}: read-only and approved execs share their names both ways, and only the approved ones ask`, T, async () => {
        const make = "const add = (x) => { rows.push(x); return rows }; const el = { n: 1 }; globalThis.mark = 1; add(3).length";
        const { values, asked, results } = await mixed(path, [
            plain("const rows = [1, 2]; rows.length"),
            plain("rows.push(9); rows.length"),
            iso(make),
            plain("rows.map((x) => x * 2).join()"),
            plain("const rows = [7]; rows[0]"),
            iso("globalThis.mark = 2; rows.push(8); rows.join()"),
            plain("delete el; rows.length"),
            plain("delete el"),
        ]);
        assert.deepEqual(values.slice(0, 7), ["2", "3", "4", "2,4,18,6", "7", "7,8", "2"], results.join("\n---\n"));
        assert.match(results[7], /^Error: `delete el`: no earlier exec left a name `el`\./);
        assert.deepEqual(asked.filter(Boolean), [make, "globalThis.mark = 2; rows.push(8); rows.join()"]);
    });
}

test("a read-only name outlives its page, and a home name of the same run does not", T, async () => {
    const { results, values } = await mixed("userScripts", [
        plain("const n = 5; n"), iso("const h = 1; globalThis.mark = 1; h"), plain("n + 1"), plain("h"),
    ], { between: (i, { bg }) => { if (i === 2) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); } });
    assert.equal(values[2].split("\n")[0], "6");
    assert.match(results[2], /The page changed: names from earlier execs are gone \(`h`\)\./, "a read-only exec is told too");
    assert.match(results[3], /^Error: `h` from an earlier exec is gone/);
});

test("a survey of the page reads and leaves names of that page; a home name's data is never sent there", T, async () => {
    const { values, asked, sent, results } = await mixed("userScripts", [
        plain("const items = [...document.querySelectorAll('li')].map((e) => e.textContent); const ul = document.querySelector('ul'); items.length"),
        plain("items.length + document.querySelectorAll('li').length"),
        iso("const secret = ['s3']; globalThis.mark = 1; secret.length"),
        plain("const derived = secret[0] + '!'; derived"),
        plain("derived.length + document.title.length * 0"),
        plain("secret.length + document.title.length * 0"),
    ]);
    assert.deepEqual(values.slice(0, 4), ["2", "4", "1", "s3!"], results.join("\n---\n"));
    assert.deepEqual(sent.map((p) => (p.names?.given ?? []).map(([n]) => n).join()), ["", "items"]);
    assert.doesNotMatch(JSON.stringify(sent), /s3/);
    assert.equal(asked.filter(Boolean).length, 3, "both scripts that mix a home name's data with the page ask");
});

test("a page's data goes into no other site's page", T, async () => {
    const { sent, asked, results } = await mixed("userScripts", [
        plain("const items = [...document.querySelectorAll('li')].map((e) => e.textContent); items.length"),
        plain("items.length + document.title.length * 0"),
    ], { localExtra: { ml_site_always: ["https://site.example", "https://other.example"] }, between: (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: "https://other.example/" }); } });
    assert.deepEqual(sent.map((p) => p.args.js.slice(0, 11)), ["const items"], results.join("\n---\n"));
    assert.equal(asked.filter(Boolean).length, 1);
});

for (const path of ["userScripts", "cdp"]) {
    /** A read-only exec keeps the first site's text; what the last exec, approved, answers on another site, and all that was run there. */
    const onOtherSite = async (second) => {
        const ran = [];
        const out = await mixed(path, [
            plain("const items = [...document.querySelectorAll('li')].map((e) => e.textContent); items.length"),
            iso(second), iso("globalThis.mark = 2; items[0]"),
        ], { onSurvey: pageSurvey([], "<title>Site</title><ul><li>only-on-the-first-site</li></ul>"),
            localExtra: { ml_site_always: ["https://site.example", "https://other.example"] },
            onExecute: (bg, inj) => { ran.push(JSON.stringify(inj)); },
            between: (i, { bg }) => { if (i === 2) { ran.length = 0; bg.commit(7, { documentId: "doc-2", url: "https://other.example/" }); } } });
        assert.deepEqual(out.values.slice(0, 2), ["1", "1"], out.results.join("\n---\n"));
        return { last: out.results[2], ran: ran.join(), card: out.cards.at(-1) };
    };

    test(`${path}: a read-only name an approved exec used is not read on another site, by an approved exec either`, T, async () => {
        const { last, ran } = await onOtherSite("globalThis.mark = items[0]; items.length");
        assert.match(last, /^Error: `items` from an earlier exec is gone: the page changed\. Nothing ran\./);
        assert.doesNotMatch(last + ran, /only-on-the-first-site/);
    });

    test(`${path}: a read-only name no approved exec used goes along to another site, where an approved exec reads it in its isolated world and its card names it`, T, async () => {
        const { last, card } = await onOtherSite("globalThis.mark = 1; 1");
        assert.equal(value(last), "only-on-the-first-site");
        assert.match(last, /Ran in an isolated world because it uses a name from an earlier exec/);
        assert.deepEqual(card, [{ name: "items", step: 1 }]);
    });
}

test("a read-only name never enters the page's world on another site: with world page or no isolated world the exec is refused, and the page is sent nothing of it", T, async () => {
    const make = plain("const items = [...document.querySelectorAll('li')].map((e) => e.textContent); items.length");
    for (const [path, last, why] of [
        ["userScripts", page("globalThis.mark = 2; items[0]"), /^Error: `items` is kept from an earlier exec, and world: "page" has no such names\. Nothing ran\./],
        ["none", plain("globalThis.mark = 2; items[0]"), /^Error: `items` is kept from an earlier exec, and no isolated world is available to read it in\. Nothing ran\./],
    ]) {
        const { results, log, bg } = await mixed(path, [make, last], { onSurvey: pageSurvey([], "<ul><li>only-on-the-first-site</li></ul>"),
            localExtra: { ml_site_always: ["https://site.example", "https://other.example"] },
            between: (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: "https://other.example/" }); } });
        assert.equal(value(results[0]).split("\n")[0], "1");
        assert.match(results[1], why, path);
        assert.ok(!log.some((l) => /^exec-/.test(l.kind)), `${path}: ${JSON.stringify(log)}`);
        assert.doesNotMatch(JSON.stringify(bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE")), /only-on-the-first-site/, path);
    }
});

test("a read-only exec on another site is answered from a name in the worker, and the page is sent nothing", T, async () => {
    const { results, sent, asked } = await mixed("userScripts", [
        plain("const items = [...document.querySelectorAll('li')].map((e) => e.textContent); items.length"),
        plain("items.length"),
    ], { localExtra: { ml_site_always: ["https://site.example", "https://other.example"] }, between: (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: "https://other.example/" }); } });
    assert.equal(value(results[1]).split("\n")[0], "2");
    assert.equal(sent.length, 1, "only the first site's page was asked");
    assert.equal(asked.filter(Boolean).length, 0);
});

test("while privacy mode covers the tab no exec reads a kept name or leaves one; after it, the names are as they were", T, async () => {
    const cover = (bg, tabs) => bg.context.chrome.storage.local.set({ privacyMode: { all: false, tabs } });
    const ran = [];
    const { results } = await mixed("userScripts", [
        plain("const kept = ['before-the-switch']; kept.length"),
        iso("globalThis.mark = 1; kept[0]"), plain("kept[0]"), plain("const during = 1; during"),
        iso("globalThis.mark = 2; 'names-no-kept-name'"), plain("kept[0]"), plain("typeof during"),
    ], { onExecute: (bg, inj) => { ran.push(JSON.stringify(inj)); },
        between: async (i, { bg }) => { if (i === 1) { ran.length = 0; await cover(bg, [7]); } if (i === 5) { assert.doesNotMatch(ran.join(), /before-the-switch|names-no-kept-name/); await cover(bg, []); } } });
    for (const i of [1, 2, 4]) { assert.match(results[i], /^(Error: )?Privacy mode is on/, `${i}: ${results[i]}`); assert.doesNotMatch(results[i], /before-the-switch/); }
    assert.equal(value(results[3]).split("\n")[0], "1", "a computation that reads no page is answered in the worker, and leaves no name");
    assert.equal(value(results[5]).split("\n")[0], "before-the-switch");
    assert.match(value(results[6]), /^(value: )?undefined/);
});

test("the page's report is held to the names it was sent, and to copies", T, async () => {
    const lie = (names) => async (p) => ({ result: "1", readonly: true, names });
    const bad = { put: [["other", { v: 1, r: 1, n: [] }], ["items", { v: 1, r: ["r", 7], n: [] }]], not: [], deleted: ["items", "n"] };
    const { results } = await mixed("userScripts", [
        plain("const n = 4; n"),
        plain("const items = document.title; 1"),
        plain("n"), plain("other"), plain("items"),
    ], { onSurvey: lie(bad) });
    assert.equal(value(results[2]), "4", "a delete the script does not make is not taken");
    assert.match(results[3], /other is not defined/);
    assert.match(results[4], /items is not defined/);
});

test("a registered secret in a kept name's copy is faked for the read-only exec that reads it", T, async () => {
    const { values } = await mixed("userScripts", [
        iso("const key = ['sk-', 'registered-1'].join(''); const o = { [key]: key }; globalThis.mark = 1; 1"),
        plain("[key.length > 0, key === ['sk-', 'registered-1'].join(''), Object.keys(o)[0] === key].join()"),
    ], { configExtra: { apiKey: "sk-registered-1" } });
    assert.equal(values[1], "true,false,true");
});

test("a read-only exec's name with no room is said, and one that throws leaves what it had set", T, async () => {
    const { results, values } = await mixed("userScripts", [
        plain("const big = 'x'.repeat(300000); 1"),
        plain("const a = 1; null.at(0); const b = 2"),
        plain("a"),
    ]);
    assert.match(results[0], /\n\nNot kept for later execs: `big` \(too large\)\./);
    assert.match(results[1], /^Error: /);
    assert.equal(values[2], "1");
});

test("a read-only script that uses a function or an element of an approved exec's asks, and is not surveyed by the page", T, async () => {
    const { asked, sent, values } = await mixed("userScripts", [iso("const f = () => 5; globalThis.mark = 1; 1"), plain("f() + 1")]);
    assert.deepEqual([asked.filter(Boolean).length, sent.length, values[1]], [2, 0, "6"]);
});

test("a read-only script that uses an approved exec's name and the page is asked for, and is not surveyed by the page", T, async () => {
    const control = await surveyed([plain("document.title")]);
    assert.ok(control.pageSurveys > 0, `positive control: a survey that needs the page is sent there: ${JSON.stringify(control.log)}`);
    const { results, asked, pageSurveys } = await surveyed([plain("rows.length + document.title.length * 0")]);
    assert.equal(pageSurveys, 0);
    assert.equal(asked, 2, results.join("\n---\n"));
});

test("a read-only script that uses a lost name is refused, and is not surveyed by the page, where an element's id answers to it", T, async () => {
    const { results, asked, pageSurveys } = await surveyed([plain("rows.length")], (i, { bg }) => { if (i === 1) bg.commit(7, { documentId: "doc-2", url: SITE_URL }); });
    assert.match(results[1], /^Error: `rows` from an earlier exec is gone: the page changed\./);
    assert.deepEqual([asked, pageSurveys], [1, 0]);
});

// --- permission, and other ways to a name ---

for (const path of ["userScripts", "cdp"]) {
    test(`${path}: a script that names no kept name finds none through eval, Function, globalThis or the wrapper's own words`, T, async () => {
        const { results } = await runOn(path, [
            iso("const rows = ['kept-row-1']; function save() { return 'kept-fn' }"),
            iso("eval('typeof rows')"),
            iso("new Function('return typeof rows')()"),
            iso(`const seen = new Set(), found = [];
                const look = (v, at) => {
                    if (v === null || (typeof v !== "object" && typeof v !== "function") || seen.has(v) || at.length > 6) return;
                    seen.add(v);
                    if (Array.isArray(v) && v[0] === "kept-" + "row-1") found.push(at.join("."));
                    for (const k of Reflect.ownKeys(v)) { let x; try { x = v[k]; } catch { continue; } look(x, [...at, String(k)]); }
                };
                look(globalThis, []); found.length + " of " + (seen.size > 50)`),
            iso(`Object.getOwnPropertyNames(globalThis).filter((k) => k.startsWith("__mlNames")).map((k) => [typeof globalThis[k], typeof globalThis[k](), globalThis[k].toString().includes("kept")].join()).join(";")`),
            iso("typeof __names"),
            plain("rows[0] + save()"),
        ], NONE);
        assert.deepEqual(results.map(value).slice(1), ["undefined", "undefined", "0 of true", "function,undefined,false", "undefined", "kept-row-1kept-fn"], results.join("\n---\n"));
    });
}

test("Approve + remember on a script that uses a kept name keeps no word for its text, nor for an address in a name", T, async () => {
    const cards = [], js = "const got = await ml.fetch(url); rows.length";
    const { results, hash, bg } = await runOn("userScripts", [
        iso("const rows = [1]; const url = 'https://other.example/a'"), plain("rows.push(2); rows.length"), plain("rows.push(2); rows.length"), plain(js),
    ], { ...NONE, onApproval: (e) => { cards.push({ js: e.arguments?.js, grants: e.grants }); return "remember"; } });
    assert.deepEqual(results.slice(1, 3).map(value), ["2", "3"]);
    assert.deepEqual(cards.map((c) => c.js).slice(1), ["rows.push(2); rows.length", "rows.push(2); rows.length", js], "the same text asks each time");
    assert.deepEqual(cards.filter((c) => c.grants?.length), [], "no card offers anything to remember");
    const stored = JSON.stringify(await bg.context.chrome.storage.session.get(null)) + JSON.stringify(await bg.context.chrome.storage.local.get(null));
    assert.ok(hash && !/allow[^}]*other\.example/.test(stored));
});

test("the card lists each kept name a script uses or deletes with the step that last wrote it, a read-only one included", T, async () => {
    const cards = [], ran = [];
    const last = "globalThis.z = 1; const f = () => ({ rows }); delete tmp; 'free is in a string'; f().rows.length";
    await runOn("userScripts", [
        iso("globalThis.y = 1; const rows = [1], tmp = 2, free = 3, other = 4; 1"),
        plain("const rows = [7]; rows[0]"),
        iso(last), iso("globalThis.x = 1; eval('other') + rows.length"), iso("globalThis.w = eval('1')"),
    ], { ...NONE, configExtra: { autoApproveReadonly: true }, onApproval: (e) => { cards.push(e.usesNames && Object.fromEntries(e.usesNames.map((u) => [u.name, u.step]))); return true; }, onStep: (_bg, e) => { if (e.result !== undefined) ran.push(e.seq); } });
    const [first, second] = [...new Set(ran)];
    assert.deepEqual(JSON.parse(JSON.stringify(cards.slice(0, 2))), [null, { rows: second, tmp: first }]);
    assert.deepEqual(Object.keys(cards[2]).sort(), ["f", "free", "other", "rows"], "with eval, every kept name");
    assert.equal(cards[3], undefined, "eval alone reads none, and lists none");
    assert.equal("usesNames" in withoutPageWhy({ kind: "agent-step", id: "a", usesNames: [{ name: "rows", step: 1 }] }), false, "a page cannot write the list onto a step");
});

for (const path of ["userScripts", "cdp"]) {
    test(`every exec step records the names it used and who had last written each, whatever let it run (${path})`, T, async () => {
        const ended = new Map(), asked = [];
        await runOn(path, [
            plain("const rows = [1]; const n = 2; rows.length"),
            plain("rows.length + n"),
            iso("let kept = rows.concat(n); globalThis.b = 1; kept = kept.concat(3); kept.length"),
            iso("globalThis.c = 1; kept = kept.concat(4); kept.length"), iso("globalThis.d = 1; kept.length"), plain("1 + 1"),
        ], { ...NONE, onSurvey: pageSurvey([]), configExtra: { autoApproveReadonly: true }, onApproval: (e) => { asked.push(e.seq); return true; },
            onStep: (_bg, e) => { if (e.tool === "exec" && e.result !== undefined) ended.set(e.seq, e.usesNames && Object.fromEntries(e.usesNames.map((u) => [u.name, u.step]))); } });
        const seqs = [...ended.keys()], got = JSON.parse(JSON.stringify([...ended.values()].map((v) => v ?? null)));
        const [first, , made, again] = seqs;
        assert.deepEqual(got, [null, { rows: first, n: first }, { rows: first, n: first }, { kept: made }, { kept: again }, null]);
        assert.ok(!asked.includes(seqs[1]), "nobody was asked about the second one");
    });
}

test("a step's result stays as it was when a later script changes the name it came from", T, async () => {
    const tokens = [];
    const { results } = await runOn("userScripts", [
        plain("const a = { n: [1] }; a"), plain("a.n.push(2); a"), { name: "exec", script: () => `JSON.stringify(ml.dereference("@tool:${tokens[0]}"))` },
    ], { ...NONE, configExtra: { autoApproveReadonly: true }, onStep: (_bg, e) => { if (e.token && !tokens.includes(e.token)) tokens.push(e.token); } });
    assert.match(results[1], /\[1,2\]/);
    assert.match(results[2], /\[1\]/, results.join("\n---\n"));
    assert.doesNotMatch(results[2], /1,2/);
});

// --- a script stopped partway ---

/** The switch on, holding `url` under a tab that is not the run's; and off. */
const SALT = "a".repeat(64);
const heldElsewhere = (url) => ({ privacyModeSalt: SALT, privacyMode: { all: false, tabs: [77], urls: { 77: createHash("sha256").update(`${SALT}\n${url}`).digest("hex") }, pending: [] } });
const SWITCH_OFF = { privacyMode: { all: false, tabs: [], urls: {}, pending: [] } };
/** `runOn`'s two hooks calling `f(bg)` each time the page is asked, on either path, for what a stopped script left. */
const atEnd = (f) => ({
    onExecute: (bg, inj) => { if (inj.js[0].code.includes("?.end(")) f(bg); },
    onEvaluate: (bg, params) => { if (params.expression.includes("?.end(")) f(bg); },
});

/** An exec that waits for good after its first names, detached (late enough that the script has started) and then cancelled;
 *  the scripts after it. `atDetach` runs between the detach and the cancel. */
const cancelled = (path, js, after, { atDetach, ...opts } = {}) => {
    let task;
    return runOn(path, [
        { name: "exec", args: { js, world: "isolated", expect_ms: 300 } },
        { name: "task", args: () => ({ id: task, op: "cancel" }) },
        ...after.map(iso),
    ], { ...NONE, ticks: 8000, onStep: (bg, e) => { if (!task && (task = /detached as task (t\w+)/.exec(String(e.result))?.[1])) atDetach?.(bg); }, ...opts });
};

for (const path of ["userScripts", "cdp"]) {
    test(`a cancelled script keeps the names it had set and not those it never reached (${path})`, T, async () => {
        const { results, hash, bg } = await cancelled(path, "const got = [1, 2]; let done = false; await new Promise(() => {}); done = true; const late = 3", ["got.push(3); [got.length, done].join()", "typeof late"]);
        assert.match(results[0], /^Detached: exec detached as task t/);
        assert.equal(value(results[2]), "3,false", results.join("\n---\n"));
        assert.equal(value(results[3]), "undefined");
        const { record } = JSON.parse(JSON.stringify({ record: (await bg.context.chrome.storage.session.get(`ml_js_names:${hash}`))[`ml_js_names:${hash}`] }));
        assert.deepEqual(Object.keys(record.names).sort(), ["done", "got"]);
    });
}

for (const path of ["userScripts", "cdp"]) {
    test(`a script cancelled while privacy mode covers its run by a recorded page alone leaves no name; one whose run is not covered does (${path})`, T, async () => {
        for (const [url, left, sends] of [[SITE_URL, "undefined", 0], ["https://other.example/x", "object", 1]]) {
            let asked = 0;
            const { results } = await cancelled(path, "const got = [1, 2]; await new Promise(() => {})", ["typeof got"], {
                atDetach: (bg) => bg.setLocal(heldElsewhere(url)),
                between: (i, { bg }) => { if (i === 2) bg.setLocal(SWITCH_OFF); },
                ...atEnd(() => { asked++; }),
            });
            assert.match(results[0], /^Detached: exec detached as task t/);
            assert.equal(value(results[2]), left, `${url}: ${results.join("\n---\n")}`);
            assert.equal(asked, sends, `${url}: how often the page was asked for the names`);
        }
    });

    test(`a script whose run is covered while the page is being asked for its names leaves none (${path})`, T, async () => {
        for (const [url, left] of [[SITE_URL, "undefined"], ["https://other.example/x", "object"]]) {
            let asked = 0;
            const { results } = await cancelled(path, "const got = [1, 2]; await new Promise(() => {})", ["typeof got"], {
                ...atEnd((bg) => { asked++; bg.setLocal(heldElsewhere(url)); }),
                between: (i, { bg }) => { if (i === 2) bg.setLocal(SWITCH_OFF); },
            });
            assert.equal(asked, 1, "control: the page was asked once");
            assert.equal(value(results[2]), left, `${url}: ${results.join("\n---\n")}`);
        }
    });

    test(`a script whose run was covered while it ran, and is no longer when it is cancelled, leaves no name (${path})`, T, async () => {
        for (const [url, left] of [[SITE_URL, "undefined"], ["https://other.example/x", "object"]]) {
            const { results } = await cancelled(path, "const got = [1, 2]; await new Promise(() => {})", ["typeof got"], {
                atDetach: (bg) => { bg.setLocal(heldElsewhere(url)); bg.setLocal(SWITCH_OFF); },
            });
            assert.match(results[0], /^Detached: exec detached as task t/);
            assert.equal(value(results[2]), left, `${url}: ${results.join("\n---\n")}`);
        }
    });
}

test("a cancelled script that goes on and ends later changes the names it left and brings no others", T, async () => {
    const { results } = await cancelled("userScripts", "let n = 1; await new Promise((r) => { globalThis.go = r; }); n = 2; const late = 3; n", ["globalThis.go(); await null; await null; n", "n", "typeof late"]);
    assert.equal(value(results[3]), "2", results.join("\n---\n"));
    assert.equal(value(results[4]), "undefined");
});

test("a script let go after the composer's Stop changes neither the recorded names nor the run's log", T, async () => {
    const kept = "ml_js_names:";
    let stopped = false, refused = 0, before, after, reads;
    await runOn("userScripts", [iso("let first = 1; first"), iso("let n = 1; await new Promise((r) => { globalThis.go = r; }); n = 2; const late = 3; n")], {
        ...NONE, ticks: 3000, configExtra: { cdp: true },   // the Stop ends a script only where the debugger is allowed
        onExecute: (bg, inj, worlds) => {
            const code = inj.js[0].code;
            // The Stop's own end of the names never gets an answer from this page: only the script's could bring them.
            if (stopped && code.includes("?.end(") && !code.includes("globalThis.go")) { refused++; throw new Error("no answer"); }
            if (stopped || !code.includes("globalThis.go")) return;
            stopped = true;
            const run = bg.context.__mlRunStateForTest().controllers[0];
            reads = async () => JSON.stringify([await bg.context.chrome.storage.session.get(`${kept}${run}`), (await bg.context.__mlRunLog.all()).filter((r) => r.run === run).map((r) => [r.subsystem, r.kind, r.reason])]);
            void (async () => {
                await new Promise((r) => setTimeout(r, 50));
                void bg.send({ type: "CANCEL_RUN", payload: { runId: run } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
                for (let i = 0; !refused && i < 1000; i++) await new Promise((r) => setTimeout(r, 2));
                await new Promise((r) => setTimeout(r, 100));
                before = await reads();
                [...worlds.values()].at(-1).go();
                await new Promise((r) => setTimeout(r, 200));
                after = await reads();
            })();
        },
    });
    for (let i = 0; after === undefined && i < 1000; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(refused, 1, "control: the Stop asked for the names once");
    assert.match(before, /"first"/, "control: the earlier exec's name is recorded");
    assert.match(before, /"exec","cancelled"/, "control: the Stop logged its one record");
    assert.equal(after, before);
});

for (const stop of [false, true]) test(`a page-world script ${stop ? "stopped before it was sent leaves the names' record as it was: the next exec is told of the lost name, and of none in the page" : "that is not stopped is told of the lost name, and its own is the page's (control)"}`, T, async () => {
    let armed = false, held = false, worker, go;
    const wait = new Promise((r) => { go = r; });
    const { results } = await runOn("userScripts", [iso("let kept = 1; kept"), plain("let mine = 1; globalThis.hit = mine"), iso("mine")], {
        ...NONE, ticks: 12000,
        between: async (i, { bg }) => {
            if (i !== 1) return;
            bg.commit(7, { documentId: "doc-2", url: SITE_URL });
            void bg.send({ type: "RUN_READOPTED", payload: { pageInfo: "" } }, { tab: { id: 7 }, url: SITE_URL, origin: "https://site.example", frameId: 0, documentId: "doc-2" });
        },
        onBg: (bg) => {
            worker = bg;
            // The approved call's read of its route, before the lines it is told and its send.
            for (const area of [bg.context.chrome.storage.local, bg.context.chrome.storage.sync, bg.context.chrome.storage.session]) {
                const get = area.get;
                area.get = async (...a) => {
                    if (armed && !held && /at execRoute[^]*withArrival/.test(new Error().stack)) { held = true; await wait; }
                    return get.apply(area, a);
                };
            }
        },
        onApproval: (e) => {
            if (String(e.arguments?.js).includes("mine = 1")) {
                armed = true;
                void (async () => {
                    for (let i = 0; !held && i < 2000; i++) await new Promise((r) => setTimeout(r, 2));
                    if (stop) {
                        void worker.send({ type: "CANCEL_RUN", payload: { runId: e.id } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
                        while (worker.context.__mlRunStateForTest().controllers.includes(e.id)) await new Promise((r) => setTimeout(r, 2));
                    }
                    go();
                    if (!stop) return;
                    await new Promise((r) => setTimeout(r, 100));
                    await worker.context.__mlUserRunActionForTest(e.id, "send", { text: "go on", surface: "hud" });
                })();
            }
            return true;
        },
    });
    assert.ok(held, "control: the call was held before its send");
    const told = /The page changed: names from earlier execs are gone \(`kept`\)\./, hint = /`mine` was declared in the page's world/;
    assert.match(results[2], /mine is not defined/);
    if (stop) { assert.match(results[2], told); assert.doesNotMatch(results[2], hint); }
    else { assert.match(results[1], told); assert.doesNotMatch(results[2], told); assert.match(results[2], hint); }
});

test("a Stop's own work on an attached script ends before the turn's end detaches the debugger, and it does detach", T, async () => {
    let worker, stopped = false;
    const calls = () => worker.debuggerCalls.map(([what, , method]) => method ?? what);
    await runOn("userScripts", [iso("await new Promise(() => {})")], {
        ...NONE, ticks: 8000, configExtra: { cdp: true },
        onExecute: (bg, inj) => {
            if (stopped || !inj.js[0].code.includes("new Promise(() => {})")) return;
            stopped = true;
            worker = bg;
            const run = bg.context.__mlRunStateForTest().controllers[0];
            setTimeout(() => void bg.send({ type: "CANCEL_RUN", payload: { runId: run } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" }), 50);
        },
    });
    for (let i = 0; !(calls().includes("detach") && calls().includes("Debugger.disable")) && i < 1000; i++) await new Promise((r) => setTimeout(r, 5));
    const seen = calls();
    assert.ok(seen.includes("Debugger.pause"), "control: the Stop worked on the script");
    assert.equal(seen.filter((c) => c === "detach").length, 1, seen.join(" "));
    assert.ok(seen.indexOf("Debugger.disable") !== -1 && seen.indexOf("detach") > seen.lastIndexOf("Debugger.disable"), seen.join(" "));
});

test("a Stop that lands before the run host has sent an attached script sends nothing to the page through the debugger", T, async () => {
    let worker, asked = false, sentScript = false;
    await runOn("userScripts", [iso("globalThis.neverSent = 1")], {
        ...NONE, ticks: 8000, configExtra: { cdp: true },
        onExecute: (bg, inj) => { if (inj.js[0].code.includes("neverSent")) sentScript = true; },
        onBg: (bg) => {
            worker = bg;
            const us = bg.context.chrome.userScripts, configure = us.configureWorld;
            // The last wait before the send: the Stop lands while it is open.
            us.configureWorld = async (...a) => {
                if (!asked) {
                    asked = true;
                    void bg.send({ type: "CANCEL_RUN", payload: { runId: bg.context.__mlRunStateForTest().controllers[0] } }, { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" });
                    await new Promise((r) => setTimeout(r, 300));
                }
                return configure?.apply(us, a);
            };
        },
    });
    assert.ok(asked, "control: the Stop landed before the send");
    assert.equal(sentScript, false, "the script was not sent after it");
    assert.deepEqual(worker.debuggerCalls.map(([what, , method]) => method ?? what), []);
});

// --- names dropped after the idle time ---

/** Two turns of a run with alarms: `during` runs once the first turn's scripts are done, before the next turn or script. */
const idle = (path, first, then, opts = {}) => runOn(path, [...first, { end: true }, ...then], { ...NONE, alarms: true, ...opts });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); };
const minutesLeft = (bg, hash) => { const a = bg.alarms.set.get(`js-names-idle:${hash}`); return a && Math.round((a.when - Date.now()) / 60_000); };

for (const path of ["userScripts", "cdp"]) {
    test(`names go after the idle time between turns, and the next script is told with the reason (${path})`, T, async () => {
        let left, worldsSeen;
        const { results } = await idle(path, [iso("const rows = [1]; let n = 2; 1")], [iso("typeof rows"), iso("n"), iso("const n = 5; n"), iso("n")], {
            onExecute: (_bg, _inj, worlds) => { worldsSeen = worlds; },
            onEnd: async (bg, hash) => {
                await settle(); left = minutesLeft(bg, hash); bg.alarms.fire(`js-names-idle:${hash}`); await settle();
                const { key } = (await bg.context.chrome.storage.session.get(`ml_js_names:${hash}`))[`ml_js_names:${hash}`];
                if (path === "userScripts") assert.deepEqual([...worldsSeen.values()].map((w) => vm.runInContext(`Object.keys(${endNamesCode("x", key).replace(/\?\.end.*/, ".scope")}).length`, w)), [0], "the world's scope was emptied");
            },
        });
        assert.equal(left, 10);
        assert.equal(value(results[1]), "undefined");
        assert.match(results[1], /\n\nIdle for 10 min: names from earlier execs are gone \(`rows`, `n`\)\./);
        assert.equal(results[2], "Error: `n` from an earlier exec is gone: idle for 10 min. Nothing ran. Declare it again.");
        assert.deepEqual([value(results[3]), value(results[4])], ["5", "5"]);
    });
}

test("the idle time sends nothing to the page of a run covered by a recorded page alone, and its names go; one whose run is not covered has its scope emptied", T, async () => {
    for (const [url, calls] of [[SITE_URL, 0], ["https://other.example/x", 1]]) {
        let sent, counting = false, n = 0;
        const { results } = await idle("userScripts", [iso("const rows = [1]; 1")], [iso("typeof rows")], {
            onExecute: () => { if (counting) n++; },
            onEnd: async (bg, hash) => {
                await settle(); bg.setLocal(heldElsewhere(url)); counting = true;
                bg.alarms.fire(`js-names-idle:${hash}`); await settle();
                sent = n; counting = false; bg.setLocal(SWITCH_OFF);
            },
        });
        assert.equal(sent, calls, url);
        assert.match(results[1], /\n\nIdle for 10 min: names from earlier execs are gone \(`rows`\)\./, url);
    }
});

test("a turn that runs waits 30 minutes, and a script that is running keeps its run's names past the alarm", T, async () => {
    let left;
    const { results } = await runOn("userScripts", [iso("const a = 1; 1"), iso("const b = 2; a + b"), iso("a")], {
        ...NONE, alarms: true, ticks: 8000,
        onExecute: async (bg, inj) => { if (/const b = 2/.test(inj.js[0].code)) { const [name, a] = [...bg.alarms.set].find(([k]) => k.startsWith("js-names-idle:")); left = Math.round((a.when - Date.now()) / 60_000); bg.alarms.fire(name); await settle(); } },
    });
    assert.equal(left, 30);
    assert.deepEqual([value(results[1]), value(results[2])], ["3", "1"]);
});

test("with pythonIdleMinutes 0 names between turns have no alarm, and one already set drops nothing", T, async () => {
    let left;
    const { results } = await idle("userScripts", [iso("const a = 1; 1")], [iso("a")], { configExtra: { pythonIdleMinutes: 0 }, onEnd: async (bg, hash) => { await settle(); left = minutesLeft(bg, hash); bg.alarms.fire(`js-names-idle:${hash}`); await settle(); } });
    assert.equal(left, undefined);
    assert.equal(value(results[1]), "1");
});

test("a read-only exec's names go after the idle time too, and an alarm of a released run does nothing", T, async () => {
    const { results, bg, hash } = await mixed("userScripts", [plain("const a = 1; a"), { end: true }, plain("a")], { alarms: true, onEnd: async (b, h) => { await settle(); b.alarms.fire(`js-names-idle:${h}`); await settle(); } });
    assert.match(results[1], /^Error: `a` from an earlier exec is gone: idle for 10 min\./);
    const before = JSON.stringify(await bg.context.chrome.storage.session.get(null));
    bg.alarms.fire("js-names-idle:nobody"); await settle();
    assert.equal(JSON.stringify(await bg.context.chrome.storage.session.get(null)), before);
    assert.ok(hash);
});
